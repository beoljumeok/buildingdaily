// P0-3 dual-write 검사 — 실행: node scripts/check-dualwrite.mjs   (로컬 서버 5599 필요)
//
// ★프로덕션에 시험 데이터를 넣지 않는다. 실사용 현장(sample-site-1)에 테스트 기록이
//   섞이면 그게 곧 데이터 오염이다. 가짜 Firestore 위에서 계약을 검증한다.
//   규칙(권한) 자체는 scripts/test-rules.mjs 가 Rules API 로 따로 본다.
//
// 두 가지를 본다:
//   [계약] records.js 가 약속대로 동작하는가 — 원문 분리 · 모양 · 실패 시 안 던짐 · 실패 관측
//   [배선] 생성 경로마다 dual-write 가 **기존 저장 뒤에** 걸려 있는가 (AST)
import { chromium } from 'playwright-core';
import { parse } from 'acorn';
import { readFileSync } from 'node:fs';
import { readTodaySrc } from './lib/today-src.mjs';

const fail = [];
const ok = (c, m) => { console.log((c ? '  OK   ' : '  FAIL ') + m); if (!c) fail.push(m); };

console.log('\n══════ P0-3 dual-write 검사 ══════\n');

// ══════════════════ [계약] ══════════════════
console.log('[계약] records.js — 원문 분리와 실패 처리');
const browser = await chromium.launch({ channel: 'msedge' });
const page = await (await browser.newContext()).newPage();
const logs = [];
page.on('console', (m) => logs.push(m.text()));
await page.goto('http://localhost:5599', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(800);

const r = await page.evaluate(async () => {
    const rec = await import('/js/api/records.js');
    const fb = await import('/js/api/firebase.js');

    // 가짜 Firestore — 컬렉션별 쓰기를 순서까지 기록한다
    const W = { records: [], recordRaw: [], recordFailures: [], order: [] };
    let mode = 'ok';
    let seq = 0;
    const mk = (name) => {
        const c = {
            doc: (id) => {
                const theId = id || ('gen' + (++seq));
                return {
                    id: theId,
                    set: async (d) => {
                        if (mode === 'failRecord' && name === 'records') throw new Error('시험용 실패');
                        if (mode === 'failRaw' && name === 'recordRaw') throw new Error('시험용 실패');
                        if (mode === 'failAll') throw new Error('시험용 실패');
                        W[name].push({ id: theId, ...d }); W.order.push(name);
                    },
                    collection: () => mk('recordRaw'),
                };
            },
            add: async (d) => {
                if (mode === 'failAll') throw new Error('시험용 실패');
                W[name] = W[name] || []; W[name].push(d); W.order.push(name);
                return { id: 'a' + (++seq) };
            },
        };
        return c;
    };
    window.firebase = window.firebase || {};
    window.firebase.firestore = window.firebase.firestore || {};
    window.firebase.firestore.FieldValue = { serverTimestamp: () => '__SV__' };
    fb.db.collection = (top) => (top === 'recordRaw'
        ? { doc: () => ({ collection: () => mk('recordRaw') }) }
        : { doc: () => ({ collection: (n) => mk(n) }) });
    fb.setAptId('test-apt');

    const out = {};
    const one = (over = {}) => rec.buildRecord({
        date: '2026-08-26', rawText: '자꾸 안 와서 한소리 했어',
        text: '요청분 미이행 확인, 방문 재요청', kind: '일지', aiStatus: 'ok', source: 'today', ...over,
    });

    // ① kind 기본값
    out.kindDefault = rec.buildRecord({ date: '2026-08-26', text: 'x', source: 'worklog' }).kind;

    // ② 정상 경로 — 원문 분리
    mode = 'ok';
    const res2 = await rec.dualWriteRecords([one()]);
    out.res2 = res2;
    out.recDoc = W.records[0] || null;
    out.rawDoc = W.recordRaw[0] || null;
    out.order = W.order.slice();

    // ③ records 실패 시 throw 하지 않는가 + 관측
    mode = 'failRecord'; W.recordFailures = [];
    let threw = false; let res3;
    try { res3 = await rec.dualWriteRecords([one()]); } catch (e) { threw = true; }
    out.threwOnFailure = threw; out.res3 = res3;
    out.failDoc = W.recordFailures[0] || null;

    // ④ 원문 저장이 실패해도 throw 하지 않는가
    mode = 'failRaw'; W.recordFailures = [];
    let threw4 = false;
    try { await rec.dualWriteRecords([one()]); } catch (e) { threw4 = true; }
    out.threwOnRawFailure = threw4;
    out.failDocRaw = W.recordFailures[0] || null;

    // ⑤ 전부 실패해도 throw 하지 않는가
    mode = 'failAll';
    let threw5 = false;
    try { await rec.dualWriteRecords([one()]); } catch (e) { threw5 = true; }
    out.threwOnAllFailure = threw5;

    // ⑥ 여러 건 — 1:1 로 원문이 붙는가
    mode = 'ok'; W.records = []; W.recordRaw = []; W.order = [];
    await rec.dualWriteRecords([one({ text: 'a' }), one({ text: 'b' })]);
    out.multi = { rec: W.records.length, raw: W.recordRaw.length };
    out.idsPaired = W.records.every((x) => W.recordRaw.some((y) => y.id === x.id));

    // ⑦ 빈 입력
    W.records = [];
    const res7 = await rec.dualWriteRecords([]);
    out.emptyWrote = W.records.length; out.res7 = res7;

    return out;
});

// ── 원문 분리 (이번 결정의 핵심) ──
ok(r.recDoc && !('rawText' in r.recDoc),
    `★records 문서에 rawText 가 없다 — 원문이 officer 에게 새지 않는다 [${r.recDoc ? Object.keys(r.recDoc).join(', ') : '없음'}]`);
ok(r.recDoc && typeof r.recDoc.rawRef === 'string' && r.recDoc.rawRef.startsWith('recordRaw/'),
    `records 에 rawRef 가 있다 (${r.recDoc?.rawRef})`);
ok(r.rawDoc && r.rawDoc.rawText === '자꾸 안 와서 한소리 했어',
    '원문은 recordRaw 에 그대로 보존된다');
ok(r.recDoc && r.rawDoc && r.recDoc.id === r.rawDoc.id && r.recDoc.rawRef === `recordRaw/${r.rawDoc.id}`,
    `★1:1 — 같은 ID 를 공유하고 rawRef 가 그것을 가리킨다 (${r.recDoc?.id})`);
ok(r.order[0] === 'recordRaw' && r.order[1] === 'records',
    `★원문을 먼저 쓴다 [${r.order.join(' → ')}] — 뒤집으면 원문 없는 기록이 남는다`);
ok(r.recDoc && r.recDoc.text === '요청분 미이행 확인, 방문 재요청',
    'records 에는 중화된 text 가 들어간다');

// ── v0.3 계약 ──
ok(r.kindDefault === null, `kind 기본값이 null 이다 — '일지'로 채우면 민원이 위장된다`);
ok(r.recDoc && !('facility' in r.recDoc) && !('loc' in r.recDoc),
    '빈 선택 필드는 문서에 안 넣는다');

// ── 실패 처리 (승인 조건) ──
ok(r.threwOnFailure === false, '★records 실패해도 throw 하지 않는다 (기존 저장을 막으면 안 됨)');
ok(r.threwOnRawFailure === false, '★원문 저장이 실패해도 throw 하지 않는다');
ok(r.threwOnAllFailure === false, 'recordFailures 마저 실패해도 throw 하지 않는다');
ok(r.res3 && r.res3.ok === false, `실패를 결과값으로 알린다 ${JSON.stringify(r.res3)}`);
ok(!!r.failDoc, '★실패가 recordFailures 에 남는다 — console.error 만으로 끝나지 않음');
ok(r.failDoc && !JSON.stringify(r.failDoc).includes('한소리'),
    '★실패 로그에 원문을 남기지 않는다 (officer 도 recordFailures 를 읽는다)');
ok(!!r.failDocRaw, '원문 저장 실패도 recordFailures 에 남는다');
ok(logs.some((l) => l.includes('records dual-write 실패')), '실패 시 콘솔에도 남는다');

// ── 다건 / 빈 입력 ──
ok(r.multi.rec === 2 && r.multi.raw === 2, `여러 건이면 원문도 그 수만큼 (기록 ${r.multi.rec} · 원문 ${r.multi.raw})`);
ok(r.idsPaired, '모든 기록이 자기 원문과 ID 로 짝지어진다');
ok(r.emptyWrote === 0 && r.res7.ok === true, '빈 입력은 아무것도 안 쓴다');

await browser.close();

// ══════════════════ [배선] ══════════════════
console.log('\n[배선] 생성 경로마다 dual-write 가 걸렸는가');
const read = (p) => readFileSync(p, 'utf8');
const today = readTodaySrc();
const worklog = read('public/js/features/worklog.js');
const recjs = read('public/js/api/records.js');

ok(/appendLogLines[\s\S]{0,2500}?dualWriteRecords/.test(today), '오늘 적기 일지(appendLogLines)');
ok(/async function addComplaint[\s\S]{0,1600}?commitComplaintCreate\(/.test(today), '오늘 적기 민원(addComplaint → commitComplaintCreate)');
ok(/await writeWorkLogDay\(date,[\s\S]{0,4200}?dualWriteRecords/.test(worklog),
    '★업무 기록 직접 입력(worklog.js) — meta 없는 87% 의 출처');

const orderOk = (src, re) => { const m = src.match(re); if (!m) return false; const oi = src.indexOf(m[0]); return src.indexOf('dualWriteRecords', oi) > oi; };
ok(orderOk(worklog, /await writeWorkLogDay\(date,/), 'worklog: 기존 저장이 dual-write 보다 앞선다');
// ★민원 생성은 2026-09-14 부터 dual-write 가 아니라 **batch 한 번**이다(api/records.js) —
//   '기존 저장이 먼저'라는 순서 자체가 사라졌다. 대신 민원·원문·기록이 한 커밋에 들어가는지 본다.
ok(/commitComplaintCreate[\s\S]{0,1200}?wb\.set\(ref, data\);[\s\S]{0,400}?rawCol\(\)\.doc\(rid\)[\s\S]{0,400}?aptCol\('records'\)\.doc\(rid\)/.test(recjs),
    'today 민원: 민원 문서·원문·기록이 같은 batch (원문이 기록보다 앞)');

// 기존 저장 객체에 records 전용 필드가 새지 않았는가 — 정규식 창이 아니라 AST 로
const RECORD_ONLY = new Set(['rawText', 'rawRef', 'aiStatus', 'schema', 'legacyRef', 'legacyCategory', 'inputId', 'workLogId']);
const leakedIn = [];
for (const [name, src] of [['today.js', today], ['worklog.js', worklog]]) {
    const ast = parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
    (function walk(n) {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) { n.forEach(walk); return; }
        if (!n.type) return;
        if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression'
            && ['add', 'update', 'set'].includes(n.callee.property?.name)) {
            const txt = src.slice(n.start, n.end);
            const isLegacy = /aptCol\((['"])(workLogs|complaints)\1\)/.test(txt) || /snap\.docs\[0\]\.ref|state\.editingLogId/.test(txt);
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
ok(leakedIn.length === 0, `★기존 컬렉션 저장 객체에 records 전용 필드가 안 섞였다${leakedIn.length ? ' — ' + leakedIn.join(', ') : ''}`);

// 원문 경로가 apartments/ 밖인가 (규칙이 성립하는 전제)
ok(/db\.collection\('recordRaw'\)/.test(recjs) && !/aptCol\('recordRaw'\)/.test(recjs),
    "★원문은 apartments/ 밖(top-level recordRaw)에 쓴다 — aptCol 을 쓰면 catch-all read 에 걸려 officer 가 읽는다");

for (const [n, s] of [['today.js', today], ['worklog.js', worklog], ['records.js', recjs]]) {
    try { parse(s, { ecmaVersion: 'latest', sourceType: 'module' }); ok(true, `${n} 파싱 OK`); }
    catch (e) { ok(false, `${n} 파싱 실패: ${e.message}`); }
}

ok(!/persistInspection[\s\S]{0,900}?dualWriteRecords/.test(today),
    'inspection 은 별도 record 를 만들지 않는다 (실측: inspection 문서는 전부 content 가 있음)');

console.log(fail.length ? `\n  ✗ ${fail.length}건 실패\n` : '\n  ✓ 전부 통과\n');
process.exit(fail.length ? 1 : 0);
