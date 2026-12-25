// 2026-12-11 2차 묶음(백엔드·배포 위생 5건) 검증 + 머테이션(--mutate) 테스트
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const mutate = process.argv.includes('--mutate');
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        if (mutate) {
            failed++;
            console.error(`FAIL [mutate expected red] ${name}`);
        } else {
            console.log(`PASS ${name}`);
        }
    } catch (e) {
        if (mutate) {
            console.log(`PASS [mutate red] ${name} — ${e.message.slice(0, 80)}`);
        } else {
            failed++;
            console.error(`FAIL ${name}:`, e.message);
        }
    }
}

// 1. bulk.js & index.js: 재실행 시 기존 활성 사용자(mustChangePw 완료) 잠금 방지 + 신규 계정은 여전히 강제 변경
await test('1a. bulk.js provisionUser 재실행 시 기존 활성 사용자 mustChangePw 미설정 & 신규는 설정', async () => {
    let src = read('functions/bulk.js');
    if (mutate) {
        src = src.replace(
            /const needPwChange = [\s\S]*?const nextClaims = [^\n]+/,
            'const nextClaims = await withPwBase(user.uid, baseClaims);'
        );
    }
    const start = src.indexOf('async function provisionUser(');
    const end = src.indexOf('\n}\n', start) + 2;
    const fnSrc = src.slice(start, end);

    const claimsWritten = [];
    const runWith = async ({ existsInAuth, existingClaims, userDocExists }) => {
        claimsWritten.length = 0;
        const auth = {
            async getUserByEmail() {
                if (!existsInAuth) throw new Error('not-found');
                return { uid: 'u1', customClaims: existingClaims };
            },
            async createUser() { return { uid: 'u2', customClaims: {} }; },
            async setCustomUserClaims(uid, c) { claimsWritten.push({ uid, c }); },
        };
        const db = {
            collection: () => ({
                doc: () => ({
                    async get() { return { exists: userDocExists }; },
                    async set() {},
                }),
            }),
        };
        const withPwBase = async (uid, c) => ({ ...c, mustChangePw: true, pwBase: 12345 });
        const fn = new Function('withPwBase', 'genPassword', 'FieldValue', `${fnSrc} return provisionUser;`)(
            withPwBase, () => 'TmpPass1!', { serverTimestamp: () => 'TS' }
        );
        await fn(auth, db, 'apt-a', { email: 'a@test.com', role: 'staff', title: '소장' });
        return claimsWritten[0].c;
    };

    // 기존 활성 사용자(비번 변경 완료): mustChangePw가 다시 true로 잠기면 안 됨!
    const existing = await runWith({ existsInAuth: true, existingClaims: { aptId: 'apt-a', role: 'staff', mustChangePw: false }, userDocExists: true });
    assert.equal(existing.mustChangePw, false, '기존 활성 사용자가 재실행으로 잠겼음');
    assert.equal(existing.pwBase, undefined);

    // 신규 사용자: 반드시 mustChangePw: true + pwBase 세팅
    const fresh = await runWith({ existsInAuth: false, existingClaims: {}, userDocExists: false });
    assert.equal(fresh.mustChangePw, true);
    assert.equal(fresh.pwBase, 12345);
});

await test('1b. index.js provisionApartment 재실행 시 기존 활성 사용자 mustChangePw 미설정', () => {
    let src = read('functions/index.js');
    if (mutate) {
        src = src.replace(
            /const needPwChange = [^\n]+\n\s*const newClaims = [^\n]+/,
            'const newClaims = await require("./invite").withPwBase(user.uid, { ...existingClaims, aptId, role });'
        );
    }
    const body = src.slice(src.indexOf('exports.provisionApartment'), src.indexOf('exports.seedDemoData'));
    assert.ok(/const needPwChange = !userSnap\.exists/.test(body), 'provisionApartment에 !userSnap.exists 분기가 없음');
    assert.ok(/needPwChange \? await require\("\.\/invite"\)\.withPwBase/.test(body), '조건부 withPwBase가 없음');
});

// 2. dispute.js: 비JSON 503 응답에도 503 재시도 루프가 동작
await test('2. dispute.js 503 HTML(비JSON) 응답 시 재시도 루프 유지', async () => {
    let src = read('functions/dispute.js');
    if (mutate) src = src.replace('data = await gen.json().catch(() => ({}));', 'data = await gen.json();');
    const loopStart = src.indexOf('let gen, data;');
    const loopEnd = src.indexOf('if (!gen.ok) throw', loopStart);
    const loop = src.slice(loopStart, loopEnd).replace('5000', '1');
    let calls = 0;
    const fakeFetch = async () => {
        calls++;
        if (calls === 1) return { ok: false, status: 503, async json() { throw new SyntaxError('Unexpected token <'); } };
        return { ok: true, status: 200, async json() { return { candidates: [{ content: { parts: [{ text: '답변' }] } }] }; } };
    };
    const runner = new Function('fetch', 'CHAT_MODEL', 'key', 'REFERER', 'SYSTEM_PROMPT', 'refBlock', 'contents',
        `return (async () => { ${loop} return { calls: 0, gen, data }; })();`);
    const res = await runner(fakeFetch, 'm', 'k', 'r', 'sp', 'rb', []);
    assert.equal(calls, 2, '503 비JSON 응답 뒤 2회차 재시도가 실행돼야 함');
    assert.equal(res.gen.ok, true);
    assert.ok(src.includes('const data = await res.json().catch(() => ({}));'));
});

// 3. purge.js: recordRaw · hqInbox · kakaoLinks 인벤토리 및 삭제 포함
await test('3. purge.js recordRaw · hqInbox · kakaoLinks 인벤토리·파기·증빙 포함', () => {
    let src = read('functions/purge.js');
    if (mutate) {
        src = src.replace('await db.recursiveDelete(rawRef);', '');
    }
    const guardIdx = src.indexOf('if (confirm !== aptId)');
    assert.ok(guardIdx > 0);
    for (const [label, pat] of [
        ['recordRaw ref', /db\.collection\("recordRaw"\)\.doc\(aptId\)/],
        ['hqInbox ref', /db\.collection\("hqInbox"\)\.doc\(aptId\)/],
        ['kakaoLinks query', /db\.collection\("kakaoLinks"\)\.where\("aptId", "==", aptId\)/],
        ['kakaoLinks batch delete', /kakaoSnap\.docs\.forEach\(\(d\) => batch\.delete\(d\.ref\)\)/],
        ['recordRaw recursiveDelete', /await db\.recursiveDelete\(rawRef\);/],
        ['hqInbox recursiveDelete', /await db\.recursiveDelete\(inboxRef\);/],
    ]) {
        const m = pat.exec(src);
        assert.ok(m, `누락: ${label}`);
        if (label.includes('delete') || label.includes('recursiveDelete')) {
            assert.ok(m.index > guardIdx, `${label}가 confirm 가드 앞에 있음`);
        }
    }
});

// 4. firebase.json: *.bak · *.bat 배포 제외
await test('4. firebase.json hosting.ignore에 *.bak · *.bat 포함', () => {
    let raw = read('firebase.json');
    if (mutate) raw = raw.replace('"**/worktrees/**",', '"**/worktrees/**"').replace(/\s*"\*\*\/\*\.bak",\s*"\*\*\/\*\.bat"/, '');
    const cfg = JSON.parse(raw);
    const ig = cfg.hosting?.ignore || [];
    assert.ok(ig.includes('**/*.bak') && ig.includes('**/*.bat'), `ignore 누락: ${JSON.stringify(ig)}`);
});

// 5. public/sw.js: /manager-mobile.css · /config.js 포함 (config.js 는 12-15 오프라인 부팅 때문에 담기로 바꿈 · 812a4d3)
await test('5. public/sw.js STATIC_FILES에 /manager-mobile.css·/config.js 포함', () => {
    let src = read('public/sw.js');
    if (mutate) src = src.replace("'/manager-mobile.css', ", '');
    const m = src.match(/const STATIC_FILES = new Set\(\[([^\]]+)\]\);/);
    assert.ok(m);
    assert.ok(m[1].includes("'/manager-mobile.css'"), '/manager-mobile.css 누락');
    assert.ok(m[1].includes("'/config.js'"), '/config.js 누락 — 오프라인에서 앱이 켜지다 멈춘다');
});

process.exitCode = failed ? 1 : 0;
