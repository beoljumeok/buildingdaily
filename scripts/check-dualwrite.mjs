// P0-3 dual-write 검사 — 실행: node scripts/check-dualwrite.mjs   (로컬 서버 5599 필요)
//
// ★프로덕션에 시험 데이터를 넣지 않는다. 실사용 현장(sample-site-1)에 테스트 기록이
//   섞이면 그게 곧 데이터 오염이다. 가짜 Firestore 위에서 계약을 검증한다.
//
// 두 가지를 본다:
//   [계약] records.js 모듈이 약속대로 동작하는가 — 모양 · 실패 시 안 던짐 · 실패 관측
//   [배선] 생성 경로마다 dual-write 가 **기존 저장 뒤에** 걸려 있는가 (AST)
//
// 승인 조건(P0-3)과 1:1 로 대응한다:
//   · today.js 뿐 아니라 worklog.js 직접 입력 경로까지 포함  → 배선 검사
//   · 기존 저장 성공/records 실패를 독립 처리              → 계약 검사 ③④
//   · records 실패가 기존 저장을 막으면 안 됨               → 계약 검사 ③
//   · console.error 만으로 끝나면 안 됨                     → 계약 검사 ④
//   · 기존 컬렉션의 데이터 형태 무변경                       → 배선 검사 ③
import { chromium } from 'playwright-core';
import { parse } from 'acorn';
import { readFileSync } from 'node:fs';

const fail = [];
const ok = (c, m) => { console.log((c ? '  OK   ' : '  FAIL ') + m); if (!c) fail.push(m); };

console.log('\n══════ P0-3 dual-write 검사 ══════\n');

// ══════════════════ [계약] 브라우저에서 모듈을 실제로 돌린다 ══════════════════
console.log('[계약] records.js 모듈');
const browser = await chromium.launch({ channel: 'msedge' });
const page = await (await browser.newContext()).newPage();
const logs = [];
page.on('console', (m) => logs.push(m.text()));
await page.goto('http://localhost:5599', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(800);

const r = await page.evaluate(async () => {
    const rec = await import('/js/api/records.js');
    const fb = await import('/js/api/firebase.js');

    // 가짜 Firestore — 컬렉션별로 add 를 가로챈다
    const captured = { records: [], recordFailures: [] };
    let mode = 'ok';
    const chain = (name) => ({
        add: async (doc) => {
            if (mode === 'failRecords' && name === 'records') throw new Error('시험용 실패');
            if (mode === 'failBoth') throw new Error('시험용 실패');
            captured[name] = captured[name] || []; captured[name].push(doc);
            return { id: 'x' };
        },
        where: () => chain(name), limit: () => chain(name), get: async () => ({ empty: true, docs: [] }),
    });
    window.firebase = window.firebase || {};
    window.firebase.firestore = window.firebase.firestore || {};
    window.firebase.firestore.FieldValue = { serverTimestamp: () => '__SV__' };
    fb.db.collection = () => ({ doc: () => ({ collection: (n) => chain(n) }) });
    fb.setAptId('test-apt');

    const out = {};

    // ① 모양 — v0.3 필수 6개가 있고, 빈 선택 필드는 안 넣는다
    const built = rec.buildRecord({ date: '2026-08-26', rawText: '옥상 점검', text: '옥상 점검 완료', kind: '일지', aiStatus: 'ok', source: 'today' });
    out.built = built;
    out.builtKeys = Object.keys(built);

    // ② kind 를 안 주면 null 이어야 한다 (v0.3 ② — '일지'로 채우지 않는다)
    out.kindDefault = rec.buildRecord({ date: '2026-08-26', text: 'x', source: 'worklog' }).kind;

    // ③ records 실패 시 throw 하지 않는가
    mode = 'failRecords';
    let threw = false;
    let res3;
    try { res3 = await rec.dualWriteRecords([rec.buildRecord({ date: '2026-08-26', text: 'a', source: 'today' })]); }
    catch (e) { threw = true; }
    out.threwOnFailure = threw;
    out.resultOnFailure = res3;
    out.failuresLogged = (captured.recordFailures || []).length;
    out.failureDoc = (captured.recordFailures || [])[0] || null;

    // ④ recordFailures 마저 실패해도 throw 하지 않는가
    mode = 'failBoth';
    let threw2 = false;
    try { await rec.dualWriteRecords([rec.buildRecord({ date: '2026-08-26', text: 'b', source: 'today' })]); }
    catch (e) { threw2 = true; }
    out.threwOnDoubleFailure = threw2;

    // ⑤ 정상 경로 — 여러 건이 각각 쓰이는가
    mode = 'ok'; captured.records = [];
    const res5 = await rec.dualWriteRecords([
        rec.buildRecord({ date: '2026-08-26', text: 'a', source: 'today' }),
        rec.buildRecord({ date: '2026-08-26', text: 'b', source: 'today' }),
    ]);
    out.wroteCount = (captured.records || []).length;
    out.result5 = res5;

    // ⑥ 빈 입력은 아무것도 안 쓴다
    captured.records = [];
    const res6 = await rec.dualWriteRecords([]);
    out.emptyWrote = (captured.records || []).length;
    out.result6 = res6;

    return out;
});

const REQUIRED = ['date', 'rawText', 'text', 'kind', 'aiStatus', 'source', 'createdAt'];
ok(REQUIRED.every((k) => k in r.built), `v0.3 필수 필드가 다 있다 [${r.builtKeys.join(', ')}]`);
ok(!('facility' in r.built) && !('loc' in r.built) && !('photos' in r.built),
    '빈 선택 필드는 문서에 안 넣는다(불필요한 필드로 문서를 늘리지 않음)');
ok(r.kindDefault === null, `kind 기본값이 null 이다 (받은 값: ${JSON.stringify(r.kindDefault)}) — '일지'로 채우면 민원이 위장된다`);
ok(r.threwOnFailure === false, `★records 실패해도 throw 하지 않는다 (기존 저장을 막으면 안 됨)`);
ok(r.resultOnFailure && r.resultOnFailure.ok === false, `실패를 결과값으로 알린다 ${JSON.stringify(r.resultOnFailure)}`);
ok(r.failuresLogged === 1, `★실패가 recordFailures 에 남는다 (${r.failuresLogged}건) — console.error 만으로 끝나지 않음`);
ok(r.failureDoc && r.failureDoc.reason && r.failureDoc.dates && r.failureDoc.count,
    `실패 문서에 조회·집계용 필드가 있다 ${r.failureDoc ? JSON.stringify(Object.keys(r.failureDoc)) : ''}`);
ok(r.threwOnDoubleFailure === false, 'recordFailures 마저 실패해도 throw 하지 않는다');
ok(r.wroteCount === 2 && r.result5.written === 2, `정상 경로에서 2건이 각각 쓰인다 (${r.wroteCount})`);
ok(r.emptyWrote === 0 && r.result6.ok === true, '빈 입력은 아무것도 안 쓴다');
ok(logs.some((l) => l.includes('records dual-write 실패')), '실패 시 콘솔에도 남는다(개발 중 관측)');

await browser.close();

// ══════════════════ [배선] AST 로 호출 지점을 본다 ══════════════════
console.log('\n[배선] 생성 경로마다 dual-write 가 걸렸는가');

const read = (p) => readFileSync(p, 'utf8');
const today = read('public/js/features/today.js');
const worklog = read('public/js/features/worklog.js');

// ① 세 경로에 호출이 있는가
ok(/appendLogLines[\s\S]{0,2000}?dualWriteRecords/.test(today),
    '오늘 적기 일지(appendLogLines)에 dual-write 가 있다');
ok(/aptCol\('complaints'\)\.add\([\s\S]{0,1200}?dualWriteRecords/.test(today),
    '오늘 적기 민원(addComplaint)에 dual-write 가 있다');
ok(/aptCol\("workLogs"\)\.add\(logDataObj\)[\s\S]{0,900}?dualWriteRecords/.test(worklog),
    "★업무 기록 직접 입력(worklog.js)에 dual-write 가 있다 — meta 없는 87% 의 출처");

// ② 기존 저장 '뒤'인가 — 원본 write 가 dual-write 보다 앞서야 한다
const orderOk = (src, origRe) => {
    const m = src.match(origRe); if (!m) return false;
    const oi = src.indexOf(m[0]);
    const di = src.indexOf('dualWriteRecords', oi);
    return di > oi;
};
ok(orderOk(worklog, /aptCol\("workLogs"\)\.add\(logDataObj\)/), 'worklog: 기존 저장이 dual-write 보다 앞선다');
ok(orderOk(today, /aptCol\('complaints'\)\.add\(/), 'today 민원: 기존 저장이 dual-write 보다 앞선다');

// ③ 기존 저장 객체가 안 바뀌었나 — records 전용 필드가 기존 write 에 새지 않았는가
//   ★정규식으로 "aptCol('complaints') 뒤 400자"를 훑으면 안 된다.
//     바로 뒤에 오는 (올바른) dual-write 호출이 그 창에 들어와 rawText: 에 걸린다.
//     실제로 첫 판이 그렇게 오탐했다. 무엇이 '어느 객체 안에' 있는지는 AST 만 안다.
const RECORD_ONLY = new Set(['rawText', 'aiStatus', 'schema', 'legacyRef', 'legacyCategory', 'inputId']);
const leakedIn = [];
for (const [name, src] of [['today.js', today], ['worklog.js', worklog]]) {
    const ast = parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
    (function walk(n) {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) { n.forEach(walk); return; }
        if (!n.type) return;
        // aptCol('workLogs'|'complaints') … .add|.update|.set ( {…} )
        if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression'
            && ['add', 'update', 'set'].includes(n.callee.property?.name)) {
            const txt = src.slice(n.start, n.end);
            const isLegacy = /aptCol\((['"])(workLogs|complaints)\1\)/.test(txt)
                || /snap\.docs\[0\]\.ref|state\.editingLogId/.test(txt);
            const arg = n.arguments[0];
            if (isLegacy && arg && arg.type === 'ObjectExpression') {
                for (const p of arg.properties) {
                    const k = p.key?.name || p.key?.value;
                    if (RECORD_ONLY.has(k)) leakedIn.push(`${name}:${n.loc.start.line} → ${k}`);
                }
            }
        }
        for (const k in n) if (k !== 'type' && k !== 'loc' && k !== 'start' && k !== 'end') walk(n[k]);
    })(ast);
}
ok(leakedIn.length === 0,
    `★기존 컬렉션 저장 객체에 records 전용 필드가 섞이지 않았다${leakedIn.length ? ' — ' + leakedIn.join(', ') : ''}`);

// ④ 파싱이 되는가(문법)
for (const [n, s] of [['today.js', today], ['worklog.js', worklog], ['records.js', read('public/js/api/records.js')]]) {
    try { parse(s, { ecmaVersion: 'latest', sourceType: 'module' }); ok(true, `${n} 파싱 OK`); }
    catch (e) { ok(false, `${n} 파싱 실패: ${e.message}`); }
}

// ⑤ 설비 점검(inspection)은 별도 record 를 안 만든다 — 근거를 코드에 남긴다
ok(!/persistInspection[\s\S]{0,600}?dualWriteRecords/.test(today),
    'inspection 은 별도 record 를 만들지 않는다 (실측: inspection 문서 10건 전부 content 있음 → 그날 일지 줄이 이미 records 로 간다)');

console.log(fail.length ? `\n  ✗ ${fail.length}건 실패\n` : '\n  ✓ 전부 통과\n');
process.exit(fail.length ? 1 : 0);
