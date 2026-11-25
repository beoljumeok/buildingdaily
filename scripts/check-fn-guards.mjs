// 서버 함수의 '멈춤·과금' 가드를 **함수를 실제로 띄워** 잰다 — node scripts/check-fn-guards.mjs
//   (2026-11-10 코드 리뷰 P1·P2 세 건. 네트워크·Firestore·시크릿은 가짜, 함수 코드는 진짜)
//
//   ① geminiText — lite 가 429(잔액·할당량)면 상위 모델을 **부르지 않는다**. 503 이면 부른다.
//   ② syncElevatorCheckups — 형식이 틀린 번호는 실패로 센다(동기화 시각을 안 찍는다)
//   ③ syncElevatorCheckups — 공단이 응답을 멈춰도 요청마다 끊고 재시도한다
//   ④ syncElevatorCheckups — 함수 마감(BUDGET_MS)을 넘기면 남은 승강기는 부르지 않고 실패로 센다
//
// ★가짜 fetch 는 signal 을 **지킨다**(실제 fetch 처럼). 멎은 서버는 signal 이 없으면 영영 안 끝난다 —
//   그래야 상한을 빼먹은 코드가 여기서 실제로 멈춘다(운영 가이드 §8-4 '가짜는 결함 조건까지 흉내').
// 머테이션: FN_DIR=<옛 코드 사본 폴더> 로 돌리면 그 폴더의 gemini.js·elevator.js 를 띄운다.
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const FN_DIR = process.env.FN_DIR ? path.resolve(process.env.FN_DIR)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../functions');
const req = createRequire(path.join(FN_DIR, 'index.js'));
const admin = req('firebase-admin');
process.env.GEMINI_KEY = 'test-gemini';
process.env.DATA_GO_KEY = 'test-datago';

// ── 가짜 Firebase ────────────────────────────────────────────────────────
let aptData = {};
const writes = [];   // [path, data]
let firestoreCalls = 0;
function docRef(p) {
    return { path: p,
        get: async () => (p === 'apartments/apt1'
            ? { exists: true, data: () => aptData }
            : { exists: false, data: () => undefined, get: () => undefined }),
        set: async (data) => { writes.push([p, data]); },
        collection: (c) => ({ doc: (id) => docRef(`${p}/${c}/${id}`) }),
    };
}
const fakeDb = {
    collection: (c) => ({ doc: (id) => docRef(`${c}/${id}`) }),
    runTransaction: async (fn) => fn({ get: async () => ({ exists: false }), set: (ref, data) => { writes.push([ref.path, data]); } }),
};
const fs = () => { firestoreCalls++; return fakeDb; };
fs.FieldValue = { serverTimestamp: () => 'TS' };
Object.defineProperty(admin, 'firestore', { value: fs, configurable: true });
let claims = { role: 'staff', aptId: 'apt1' };
Object.defineProperty(admin, 'auth', { value: () => ({ verifyIdToken: async () => claims }), configurable: true });

const { geminiText } = req('./gemini.js');
const { syncElevatorCheckups } = req('./elevator.js');

// ── 가짜 요청·응답 ───────────────────────────────────────────────────────
function call(fn, body = {}) {
    return new Promise((resolve, reject) => {
        const res = {
            code: 200,
            set() { return res; },
            status(n) { res.code = n; return res; },
            json(j) { resolve({ code: res.code, body: j }); return res; },
            send(s) { resolve({ code: res.code, body: s }); return res; },
        };
        Promise.resolve(fn({ method: 'POST', headers: { authorization: 'Bearer x' }, body }, res)).catch(reject);
    });
}
// 상한 없이 매달리는 코드를 잡는 바깥 천장
const within = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);

const realFetch = globalThis.fetch;
let fetched = [];
const stallUntilAbort = (opts) => new Promise((_, rej) => {
    if (!opts?.signal) return;                         // signal 이 없으면 영영 안 끝난다 = 멎은 서버
    opts.signal.addEventListener('abort', () => rej(opts.signal.reason || new Error('aborted')));
});
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const expiryOk = (date = 20270215) => json({ response: { header: { resultCode: '00' }, body: { items: { item: [
    { applcEnDt: date, companyNm: '(주)한울기전' }] } } } });

// 요청 하나의 상한을 100분의 1로 줄여 검사를 빨리 끝낸다(끊기는 사실은 같다). 넘긴 ms 는 기록해 둔다.
const realTimeout = AbortSignal.timeout.bind(AbortSignal);
const timeouts = [];
AbortSignal.timeout = (ms) => { timeouts.push(ms); return realTimeout(Math.max(1, Math.round(ms / 100))); };
const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;

async function main() {
    const fail = [];
    const t = async (name, fn) => {
        try { await fn(); console.log(`  OK   ${name}`); }
        catch (e) { console.log(`  FAIL ${name}\n       ${e.message}`); fail.push(name); }
    };
    const silence = (fn) => async () => {   // 함수가 남기는 console.error/warn 은 검사 출력에서 뺀다
        const [e, w] = [console.error, console.warn];
        console.error = console.warn = () => {};
        try { await fn(); } finally { console.error = e; console.warn = w; }
    };

    // ① geminiText
    const model = (u) => (String(u).match(/models\/([^:]+):/) || [])[1];
    await t('① lite 429 → 상위 모델 안 부름 · 500(고정 문구)', silence(async () => {
        fetched = [];
        globalThis.fetch = async (u) => { fetched.push(model(u)); return json({ error: { code: 429, status: 'RESOURCE_EXHAUSTED' } }, 429); };
        const r = await within(call(geminiText, { prompt: '테스트' }), 5000, 'geminiText 가 안 돌아온다');
        assert.equal(r.code, 500, `응답 ${r.code}`);
        assert.deepEqual(fetched, ['gemini-3.1-flash-lite'], `호출된 모델: ${fetched.join(', ')} — 429 뒤에 다른 모델을 불렀다`);
    }));
    await t('① lite 503 → 상위 모델로 한 번 더 · 성공', silence(async () => {
        fetched = [];
        globalThis.fetch = async (u) => {
            fetched.push(model(u));
            return model(u) === 'gemini-3.1-flash-lite' ? json({ error: { code: 503 } }, 503)
                : json({ candidates: [{ content: { parts: [{ text: '좋음' }] } }] });
        };
        const r = await within(call(geminiText, { prompt: '테스트' }), 5000, 'geminiText 가 안 돌아온다');
        assert.equal(r.code, 200, `응답 ${r.code} ${JSON.stringify(r.body)}`);
        assert.equal(r.body.text, '좋음');
        assert.ok(fetched.includes('gemini-3.5-flash'), `503 인데 상위 모델로 안 갔다: ${fetched.join(', ')}`);
    }));

    await t('승강기 쓰기는 자기 현장 소장만 허용하고 거부는 DB 접근 전에 끝난다', async () => {
        const before = firestoreCalls;
        const savedClaims = claims;
        try {
            for (const account of [
                { role: 'officer', aptId: 'apt1' },
                { role: 'viewer', aptId: 'apt1' },
                { role: 'staff', aptId: 'apt1', mustChangePw: true },
                { role: 'hq', orgId: 'company' },
                { role: 'staff' },
            ]) {
                claims = account;
                assert.equal((await call(syncElevatorCheckups)).code, 403);
            }
            assert.equal(firestoreCalls, before);
        } finally {
            claims = savedClaims;
        }
    });

    // ② 번호 형식 오류는 실패로 센다
    await t('② 틀린 번호 → partial · 동기화 시각 안 찍음 · 맞는 번호는 그대로 갱신', silence(async () => {
        aptData = { elevators: [{ no: 'abc', label: '1호기' }, { no: '9000002', label: '2호기' }] };
        writes.length = 0; fetched = [];
        globalThis.fetch = async (u) => { fetched.push(u); return expiryOk(); };
        const r = await within(call(syncElevatorCheckups), 5000, '승강기 동기화가 안 돌아온다');
        assert.equal(r.body.updated, 1, JSON.stringify(r.body));
        assert.equal(r.body.partial, 1, `틀린 번호를 실패로 안 셌다: ${JSON.stringify(r.body)}`);
        assert.ok(!writes.some(([p, d]) => p === 'apartments/apt1' && 'elevatorSyncedAt' in d), '일부 실패인데 동기화 시각을 찍었다');
    }));

    // ③ 멎은 공단 → 끊고 재시도
    await t('③ 첫 요청이 멎어도 끊고 재시도해서 갱신', silence(async () => {
        aptData = { elevators: [{ no: '9000002', label: '1호기' }] };
        writes.length = 0; timeouts.length = 0;
        let n = 0;
        globalThis.fetch = async (u, opts) => (++n === 1 ? stallUntilAbort(opts) : expiryOk());
        const r = await within(call(syncElevatorCheckups), 5000, '멎은 요청에 상한이 없다 — 함수가 안 돌아온다');
        assert.equal(r.body.updated, 1, JSON.stringify(r.body));
        assert.ok(timeouts.length >= 1 && timeouts.every((ms) => ms <= 8000), `요청 상한: ${timeouts.join(', ')}`);
    }));

    // ④ 마감을 넘기면 남은 승강기는 부르지 않는다
    await t('④ 마감 넘김 → 뒤 승강기는 안 부르고 실패로 셈', silence(async () => {
        aptData = { elevators: [{ no: '1', label: '1호기' }, { no: '2', label: '2호기' }] };
        writes.length = 0; fetched = []; skew = 0;
        globalThis.fetch = async (u) => { fetched.push(u); skew += 50000; return expiryOk(); };   // 첫 대가 50초를 먹었다
        const r = await within(call(syncElevatorCheckups), 5000, '승강기 동기화가 안 돌아온다');
        skew = 0;
        assert.equal(fetched.length, 1, `마감을 넘겼는데 ${fetched.length}번 불렀다`);
        assert.equal(r.body.updated, 1, JSON.stringify(r.body));
        assert.equal(r.body.partial, 1, `마감으로 못 한 승강기를 실패로 안 셌다: ${JSON.stringify(r.body)}`);
    }));

    await t('⑤ 분류 전용 지연 설정 · 기존 호출 불변 · 잘못된 옵션 거부', silence(async () => {
        const bodies = [];
        globalThis.fetch = async (u, options) => { bodies.push(JSON.parse(options.body)); return json({ candidates: [{ content: { parts: [{ text: '좋음' }] } }] }); };
        assert.equal((await call(geminiText, { prompt: '가상 분류', classification: true })).code, 200);
        assert.deepEqual(bodies.at(-1).generationConfig.thinkingConfig, { thinkingLevel: 'minimal' });
        const primary = bodies.at(-1).generationConfig.responseSchema;
        assert.equal(primary.type, 'OBJECT');assert.deepEqual(primary.required,['lines']);
        assert(primary.properties.lines.items.required.includes('events'));
        assert.equal((await call(geminiText, { prompt: '가상 독립 검토', classification: true, quality: 'high' })).code,200);
        const review = bodies.at(-1).generationConfig.responseSchema;
        assert(review.properties.lines.items.required.includes('events'));
        assert(review.properties.lines.items.properties.events.items.required.includes('evidence'));
        assert(review.properties.lines.items.properties.facilities.items.required.includes('role'));
        assert.equal((await call(geminiText, { prompt: '기존 호출' })).code, 200);
        assert.equal(bodies.at(-1).generationConfig.thinkingConfig, undefined);
        assert.equal(bodies.at(-1).generationConfig.responseSchema, undefined);
        const count = bodies.length;
        assert.equal((await call(geminiText, { prompt: '형식 검사', classification: 'true' })).code, 400);
        assert.equal(bodies.length, count);
    }));

    await t('⑥ 본사 계정(role hq + orgId)도 AI 를 쓴다 · 하루 상한은 회사 단위 · aptId 도 본사도 아니면 403', silence(async () => {
        globalThis.fetch = async () => json({ candidates: [{ content: { parts: [{ text: '요약' }] } }] });
        const day = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
        try {
            writes.length = 0; claims = { role: 'hq', orgId: 'org-1' };
            assert.equal((await call(geminiText, { prompt: '본사 요약' })).code, 200);
            assert(writes.some(([p]) => p === `aiUsage/org_org-1__${day}`), `회사 단위로 안 셌다: ${JSON.stringify(writes.map((w) => w[0]))}`);
            for (const bad of [{ role: 'officer' }, { role: 'hq' }, { role: 'hq', orgId: '../x' }, { role: 'hq', orgId: 'org-1', mustChangePw: true }, { role: 'staff' }]) {
                claims = bad; assert.equal((await call(geminiText, { prompt: '막혀야 함' })).code, 403, JSON.stringify(bad));
            }
        } finally { claims = { aptId: 'apt1' }; }
    }));

    globalThis.fetch = realFetch;
    Date.now = realNow;
    AbortSignal.timeout = realTimeout;
    console.log(`\n  ${fail.length ? '★' + fail.length + '건 실패' : '전부 통과'} (6묶음 · ${FN_DIR})`);
    process.exitCode = fail.length ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
