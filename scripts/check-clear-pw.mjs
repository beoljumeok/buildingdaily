// 강제 비밀번호 변경 해제(clearMustChangePw) 검사 — 실행: node scripts/check-clear-pw.mjs
//   실서버로 판정 근거까지: CLEAR_PW_LIVE=1 node scripts/check-clear-pw.mjs
//     (일회용 계정 1개를 만들고 끝나면 Auth·users/{uid} 를 지운다. 메일은 보내지 않는다)
//   ★배포 뒤 관문: CLEAR_PW_LIVE=1 CLEAR_PW_PROD=1 node scripts/check-clear-pw.mjs
//     운영 함수가 비번 그대로면 403·플래그 유지, 실제 변경 뒤면 200·해제여야 한다(런타임 권한까지 여기서 증명).
//     배포 전에 켜면 운영이 아직 옛 코드라 FAIL 이 정상이다.
//
// 왜 필요한가 (2026-10-04 · 2-28): 예전 clearMustChangePw 는 토큰 auth_time 5분만 봤다.
//   '최근 로그인'은 '비밀번호 변경'의 증거가 아니라서, 임시 비번으로 막 로그인한 사람이 비번을 안 바꾸고
//   플래그를 지울 수 있었다 — 운영 배포본에서 HTTP 200 으로 재현했다.
//   지금은 서버 값 passwordUpdatedAt(ms) 가 플래그를 세운 순간의 값(pwBase)보다 뒤일 때만 푼다.
//
// ★문자열 일치로 끝내지 않는다(§8-4). functions/invite.js **원문 모듈을 통째로** 가짜 Auth·Firestore·fetch 위에서
//   불러 핸들러를 실제로 돌린다. 베낀 사본이 없으니 고치면 검사도 같이 본다.
//   플래그를 세우는 다른 경로(index.js·bulk.js·set-password.mjs)는 **그 함수 본문 안에서만** 배선을 본다(§8-12).
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as nodeCrypto from 'node:crypto';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const inviteSrc = read('functions/invite.js');

// ── invite.js 를 가짜 의존성 위에서 불러온다 ─────────────────────────
//   state: uid → { claims, pwUpdatedAt } · tokens: 토큰 문자열 → { uid, auth_time }
function loadInvite(state, tokens, { lookupFails = false } = {}) {
    const writes = [];
    const auth = {
        async verifyIdToken(t) { const d = tokens[t]; if (!d) throw new Error('bad token'); return { uid: d.uid, auth_time: d.auth_time }; },
        async getUser(uid) { return { uid, customClaims: { ...(state[uid].claims || {}) } }; },
        async setCustomUserClaims(uid, c) { state[uid].claims = { ...c }; },
    };
    const db = { collection: (c) => ({ doc: (id) => ({ async set(d, o) { writes.push({ path: `${c}/${id}`, d, o }); } }) }) };
    // ★서버가 실제로 거는 조건을 흉내 낸다(§8-4 가짜 의존성 규칙): lookup 은 uid 의 passwordUpdatedAt 을 **문자열 ms** 로 준다(실측 모양)
    const fakeFetch = async (url, opts) => {
        assert.ok(String(url).endsWith('/accounts:lookup'), `예상 밖 호출: ${url}`);
        if (lookupFails) return { ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }) };
        const uid = JSON.parse(opts.body).localId[0];
        return { ok: true, status: 200, json: async () => ({ users: [{ localId: uid, passwordUpdatedAt: String(state[uid].pwUpdatedAt) }] }) };
    };
    const fakes = {
        'firebase-functions/https': { onRequest: (_o, h) => h },
        'firebase-functions/logger': { info() {}, warn() {}, error() {} },
        'firebase-functions/params': { defineSecret: () => ({ value: () => 'x' }) },
        'firebase-admin/firestore': { getFirestore: () => db, FieldValue: { serverTimestamp: () => 'TS', increment: (n) => n } },
        'firebase-admin/auth': { getAuth: () => auth },
        'firebase-admin/app': { applicationDefault: () => ({ getAccessToken: async () => ({ access_token: 'T' }) }) },
        crypto: nodeCrypto,
    };
    const mod = { exports: {} };
    // 판정 함수는 export 되지 않으니(배포 표면을 늘리지 않는다) 검사 쪽에서만 끝에 덧붙여 꺼낸다
    new Function('require', 'exports', 'module', 'fetch', 'process',
        `${inviteSrc}\n;module.exports.__t = { pwChangedAfterFlag, passwordUpdatedAt };`)(
        (n) => { if (!(n in fakes)) throw new Error(`가짜 없음: ${n}`); return fakes[n]; },
        mod.exports, mod, fakeFetch, { env: { GCLOUD_PROJECT: 'p' } });
    return { m: mod.exports, writes };
}

async function call(handler, token) {
    const res = { code: 200, body: null, set() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, send() { return this; } };
    await handler({ method: 'POST', headers: { authorization: 'Bearer ' + token } }, res);
    return res;
}

async function offline() {
    const now = Math.floor(Date.now() / 1000);
    const BASE = 1_790_000_000_123;                       // 임시 비번이 설정된 시각(ms)
    const fresh = { uid: 'u', auth_time: now };          // 방금 로그인한 토큰
    const mk = (claims, pwUpdatedAt) => ({ u: { claims: { aptId: 'apt', role: 'staff', ...claims }, pwUpdatedAt } });

    // ① ★우회 재현 — 임시 비번 그대로(passwordUpdatedAt == pwBase), 방금 로그인한 토큰 → 거부
    let st = mk({ mustChangePw: true, pwBase: BASE }, BASE);
    let r = await call(loadInvite(st, { T: fresh }).m.clearMustChangePw, 'T');
    assert.strictEqual(r.code, 403, `★비번을 안 바꿨는데 해제된다(HTTP ${r.code}) — '최근 로그인'만 보는 옛 우회`);
    assert.strictEqual(st.u.claims.mustChangePw, true, '★거부했는데 플래그가 풀렸다');

    // ② revoke·claims 변경만으로는 passwordUpdatedAt 이 안 움직인다(실측) → ①과 같은 상태 → 거부. 같은 초 다른 ms 는 통과
    st = mk({ mustChangePw: true, pwBase: BASE }, BASE + 1);   // 1ms 뒤 = 같은 초 안의 실제 변경
    const L = loadInvite(st, { T: fresh });
    r = await call(L.m.clearMustChangePw, 'T');
    assert.strictEqual(r.code, 200, `★실제로 바꿨는데(같은 초, 1ms 뒤) 거부된다(HTTP ${r.code}) — 초 단위 비교로 정상 사용자를 가둔다`);
    assert.deepStrictEqual(st.u.claims, { aptId: 'apt', role: 'staff', mustChangePw: false },
        `★해제 뒤 claims 가 이상하다(기존 claims 보존 · pwBase 제거): ${JSON.stringify(st.u.claims)}`);
    assert.ok(L.writes.some((w) => w.path === 'users/u' && w.d.mustChangePw === false && w.o?.merge), 'users/{uid} 사본을 merge 로 안 내린다');

    // ③ 오래된 세션 — 바꿨더라도 auth_time 5분 초과면 거부(기존 몫 유지)
    st = mk({ mustChangePw: true, pwBase: BASE }, BASE + 5000);
    r = await call(loadInvite(st, { T: { uid: 'u', auth_time: now - 600 } }).m.clearMustChangePw, 'T');
    assert.strictEqual(r.code, 403, `오래된 토큰이 통과한다(HTTP ${r.code})`);

    // ④ lookup 실패 → 막는다(fail-closed). 여기서 열면 이 함수가 없는 것과 같다
    st = mk({ mustChangePw: true, pwBase: BASE }, BASE + 5000);
    r = await call(loadInvite(st, { T: fresh }, { lookupFails: true }).m.clearMustChangePw, 'T');
    assert.strictEqual(r.code, 503, `★비번 시각을 못 읽었는데 ${r.code} — fail-open 이면 우회가 돌아온다`);
    assert.strictEqual(st.u.claims.mustChangePw, true, '★lookup 실패인데 플래그가 풀렸다');

    // ⑤ 옛 계정(pwBase 없음) — 토큰 인증 초 이후에 설정됐을 때만
    const authMs = now * 1000;
    st = mk({ mustChangePw: true }, authMs - 60_000);          // 임시 비번이 로그인 1분 전에 설정됨 = 안 바꿈
    r = await call(loadInvite(st, { T: fresh }).m.clearMustChangePw, 'T');
    assert.strictEqual(r.code, 403, `★옛 계정에서 비번을 안 바꿨는데 해제된다(HTTP ${r.code})`);
    st = mk({ mustChangePw: true }, authMs + 400);              // updatePassword 토큰: auth_time = 변경 시각(초 내림)
    r = await call(loadInvite(st, { T: fresh }).m.clearMustChangePw, 'T');
    assert.strictEqual(r.code, 200, `★옛 계정에서 실제로 바꿨는데 거부된다(HTTP ${r.code})`);

    // ⑥ withPwBase — 기존 claims 보존 + 기준점은 서버 lookup 값 + 남은 옛 기준점은 버린다
    st = { u: { claims: {}, pwUpdatedAt: BASE + 777 } };
    const W = loadInvite(st, {});
    const c1 = await W.m.withPwBase('u', { aptId: 'apt', role: 'officer', pwBase: 1 });
    assert.deepStrictEqual(c1, { aptId: 'apt', role: 'officer', mustChangePw: true, pwBase: BASE + 777 },
        `withPwBase 결과가 이상하다: ${JSON.stringify(c1)}`);
    const c2 = await loadInvite(st, {}, { lookupFails: true }).m.withPwBase('u', { aptId: 'apt', pwBase: 1 });
    assert.deepStrictEqual(c2, { aptId: 'apt', mustChangePw: true },
        `★기준점을 못 읽었는데 옛 pwBase 가 남는다 — 그 뒤 어떤 변경도 '바꿨다'가 된다: ${JSON.stringify(c2)}`);

    // ⑦ 플래그를 세우는 경로 배선 — 그 함수 본문 안에서만 본다(§8-12)
    const body = (src, start, end) => {
        const i = src.indexOf(start); assert.ok(i >= 0, `${start} 를 못 찾았다 — 검사가 낡았다`);
        const j = end ? src.indexOf(end, i + start.length) : -1;
        return src.slice(i, j > i ? j : undefined);
    };
    const idx = read('functions/index.js'), bulk = read('functions/bulk.js'), sp = read('scripts/set-password.mjs');
    const sites = {
        provisionApartment: body(idx, 'exports.provisionApartment', 'exports.seedDemoData'),
        setMustChangePw: body(idx, 'exports.setMustChangePw'),
        provisionUser: body(bulk, 'async function provisionUser', '\n}'),
        resetUserPassword: body(bulk, 'exports.resetUserPassword', 'exports.provisionBulk'),
    };
    for (const [name, b] of Object.entries(sites)) {
        assert.ok(/withPwBase\(/.test(b), `★${name} 가 플래그를 withPwBase 없이 세운다 — 기준점이 없어 우회가 돌아온다`);
        assert.ok(!/setCustomUserClaims\([^;]*mustChangePw:\s*true/.test(b), `★${name} 에 mustChangePw:true 를 직접 박는 claims 쓰기가 남아 있다`);
    }
    const rs = sites.resetUserPassword;
    assert.ok(rs.indexOf('updateUser(user.uid, { password') >= 0 && rs.indexOf('updateUser(user.uid, { password') < rs.indexOf('withPwBase('),
        '★resetUserPassword 가 비밀번호를 바꾸기 **전에** 기준점을 읽는다 — 그 임시 비번이 \'바꾼 것\'으로 판정된다');
    const spMain = body(sp, 'async function main');
    assert.ok(/mustChangePw === true[\s\S]{0,400}pwBase: Number\(set\.passwordUpdatedAt\)/.test(spMain),
        '★set-password.mjs 가 강제 변경 대기 계정의 기준점을 안 옮긴다 — 관리자가 정한 비번이 \'사용자가 바꾼 것\'이 된다');

    console.log('check-clear-pw OK — 우회 거부(비번 그대로) · 같은 초 1ms 변경 통과 · claims 보존·pwBase 제거 · 오래된 세션 거부 ·'
        + ' lookup 실패 fail-closed · 옛 계정 판정 · withPwBase · 발급 경로 4곳 + set-password 배선');
}

// ── (선택) 실서버 — 판정에 쓰는 값이 실제로 그렇게 움직이는가 ─────────────
//   ★배포 전에도 돈다: 수정한 판정 함수(원문에서 꺼낸 것)에 **실제 lookup·실제 토큰** 값을 넣는다.
//   운영 함수도 한 번 불러 지금 배포본이 우회되는지 보고한다(배포 뒤엔 403 이어야 한다).
async function live() {
    const { execSync } = createRequire(import.meta.url)('node:child_process');
    const PROJECT = 'buildingdaily-app', IT = 'https://identitytoolkit.googleapis.com/v1', ADM = `${IT}/projects/${PROJECT}`;
    const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
    const REF = 'https://buildingdaily-app.web.app/';
    const apiKey = read('public/config.js').match(/apiKey:\s*["']([^"']+)/)[1];
    const token = execSync('gcloud auth print-access-token', { encoding: 'utf8' }).trim();
    const H = { Authorization: `Bearer ${token}`, 'x-goog-user-project': PROJECT, 'Content-Type': 'application/json' };
    const post = async (url, body, headers, refreshToken) => {
        const r = refreshToken   // securetoken 갱신은 폼 인코딩이다
            ? await fetch(url, { method: 'POST', signal: AbortSignal.timeout(20000),
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: REF },
                body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }) })
            : await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
        const j = await r.json(); if (j.error) throw new Error(`${url.split('/').pop().split('?')[0]}: ${j.error.message || JSON.stringify(j.error)}`); return j;
    };
    const PROD = process.env.CLEAR_PW_PROD === '1';
    const callProd = async (idToken) => (await fetch('https://us-central1-buildingdaily-app.cloudfunctions.net/clearMustChangePw',
        { method: 'POST', headers: { Authorization: 'Bearer ' + idToken }, signal: AbortSignal.timeout(30000) })).status;
    const claimsNow = async () => { const u = (await adm('accounts:lookup', { localId: [uid] })).users[0]; return u.customAttributes ? JSON.parse(u.customAttributes) : {}; };
    const adm = (p, b) => post(`${ADM}/${p}`, b, H);
    const cli = (p, b) => post(`${IT}/${p}?key=${apiKey}`, b, { 'Content-Type': 'application/json', Referer: REF });
    const authTime = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).auth_time;
    const pw = () => 'Tq' + nodeCrypto.randomBytes(12).toString('base64url') + '9!';   // 출력하지 않는다
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const { pwChangedAfterFlag } = loadInvite({}, {}).m.__t;

    let uid = null;
    const email = `security-clear-pw-${Date.now()}@example.invalid`;
    const pUA = async () => Number((await adm('accounts:lookup', { localId: [uid] })).users[0].passwordUpdatedAt);
    const flag = async (withBase) => {      // withPwBase 와 같은 일: 지금 비번 시각을 기준점으로
        const base = withBase ? await pUA() : undefined;
        await adm('accounts:update', { localId: uid, customAttributes: JSON.stringify(withBase ? { mustChangePw: true, pwBase: base } : { mustChangePw: true }) });
        return base;
    };
    const decide = async (base, t) => pwChangedAfterFlag({ pwUpdatedAt: await pUA(), pwBase: base, authTime: authTime(t) });
    const rows = [];
    const expect = async (label, base, t, want) => { const got = await decide(base, t); rows.push(`  ${got === want ? 'OK  ' : 'FAIL'} ${label} → ${got ? '해제' : '거부'}`); if (got !== want) process.exitCode = 1; };
    try {
        const t1 = pw();
        uid = (await adm('accounts', { email, password: t1 })).localId;     // 메일 발송 없음 · aptId 없음(현장 접근 불가)
        let base = await flag(true);
        const A = await cli('accounts:signInWithPassword', { email, password: t1, returnSecureToken: true });
        await expect('임시 비번 로그인 직후(비번 그대로)', base, A.idToken, false);
        const prod = await callProd(A.idToken);
        if (PROD) {   // 배포 뒤 관문: 운영 함수가 실제로 막아야 한다(런타임 서비스 계정 권한까지 이걸로 증명된다)
            const ok = prod === 403 && (await claimsNow()).mustChangePw === true;
            rows.push(`  ${ok ? 'OK  ' : 'FAIL'} ★운영 함수: 비번 그대로 → HTTP ${prod} (기대 403 · 플래그 유지)${prod === 503 ? ' ← 런타임이 lookup 을 못 함' : ''}`);
            if (!ok) process.exitCode = 1;
        } else {
            rows.push(`  ·    운영 배포본 clearMustChangePw 같은 토큰 → HTTP ${prod} ${prod === 200 ? '(★아직 우회됨 — 미배포)' : '(막힘)'}`);
        }
        base = await flag(true);                                             // 운영 호출이 풀었을 수 있으니 다시 세운다
        await adm('accounts:update', { localId: uid, validSince: String(Math.floor(Date.now() / 1000)) });
        await expect('revokeRefreshTokens 만', base, A.idToken, false);
        await sleep(1100);
        const t2 = pw();
        await adm('accounts:update', { localId: uid, password: t2 });       // resetUserPassword 와 같은 순서: 비번 → 기준점
        base = await flag(true);
        const B = await cli('accounts:signInWithPassword', { email, password: t2, returnSecureToken: true });
        await expect('관리자 재발급 → 로그인(비번 그대로)', base, B.idToken, false);
        const C = await cli('accounts:update', { idToken: B.idToken, password: pw(), returnSecureToken: true });
        await expect('★사용자 실제 변경(updatePassword 토큰)', base, C.idToken, true);
        if (PROD) {   // 앱과 같은 순서: 변경 → 강제 갱신(getIdToken(true)) → 운영 함수 호출
            const D = await post(`https://securetoken.googleapis.com/v1/token?key=${apiKey}`, null, null, C.refreshToken);
            const st = await callProd(D.id_token);
            const c = await claimsNow();
            const ok = st === 200 && c.mustChangePw === false && !('pwBase' in c);
            rows.push(`  ${ok ? 'OK  ' : 'FAIL'} ★운영 함수: 실제 변경 뒤 → HTTP ${st} (기대 200 · 플래그 해제 · pwBase 제거)`);
            if (!ok) process.exitCode = 1;
        }
        // 같은 초 — 재발급과 변경을 지연 없이
        const t3 = pw();
        await adm('accounts:update', { localId: uid, password: t3 });
        base = await flag(true);
        const E = await cli('accounts:signInWithPassword', { email, password: t3, returnSecureToken: true });
        await expect('같은 초: 재발급 → 즉시 로그인', base, E.idToken, false);
        const F = await cli('accounts:update', { idToken: E.idToken, password: pw(), returnSecureToken: true });
        await expect('같은 초: 즉시 변경', base, F.idToken, true);
        // 옛 계정(기준점 없음)
        await sleep(1100);
        const t4 = pw();
        await adm('accounts:update', { localId: uid, password: t4 });
        await flag(false);
        await sleep(1100);
        const G = await cli('accounts:signInWithPassword', { email, password: t4, returnSecureToken: true });
        await expect('옛 계정(pwBase 없음): 로그인(비번 그대로)', undefined, G.idToken, false);
        const K = await cli('accounts:update', { idToken: G.idToken, password: pw(), returnSecureToken: true });
        await expect('옛 계정(pwBase 없음): 실제 변경', undefined, K.idToken, true);
    } catch (e) {
        rows.push(`  ✗ 실서버 검사 중단: ${e.message}`); process.exitCode = 1;
    } finally {
        if (uid) {
            try { await adm('accounts:delete', { localId: uid }); } catch (e) { rows.push(`  ! Auth 삭제 실패: ${e.message}`); }
            await fetch(`${FS}/users/${uid}`, { method: 'DELETE', headers: H }).catch(() => {});
            const left = (await adm('accounts:lookup', { localId: [uid] })).users;
            const doc = (await fetch(`${FS}/users/${uid}`, { headers: H })).status;
            rows.push(`  · 정리: Auth ${left ? '★남음' : '삭제됨'} · users/${uid} ${doc === 404 ? '없음' : `★남음(HTTP ${doc})`}`);
            if (left || doc !== 404) process.exitCode = 1;
        }
        console.log('\n  실서버 판정(일회용 계정):\n' + rows.join('\n'));
    }
}

async function main() {
    await offline();
    if (process.env.CLEAR_PW_LIVE === '1') await live();
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; });
