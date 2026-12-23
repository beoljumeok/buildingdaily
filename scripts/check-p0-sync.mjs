// P0-4·5·6 검사 — 브라우저도 Firestore 도 없이 **동작을 재는** 쪽으로 짰다.
//
//   node scripts/check-p0-sync.mjs
//
// ★소스를 문자열로 훑어 "그 이름이 있다"까지만 보는 검사는 이 저장소에서 이미 한 번
//   헛돌았다(운영 가이드 §8-4: EXTRACT_TIMEOUT_MS 는 있었는데 아래층이 상한을 버렸다).
//   그래서 여기서는 두 가지를 나눠서 본다:
//     ① 뽑아서 진짜로 돌린다 — 줄 대조(syncRecordsAfterEdit)와 입력 큐(sendTodayMsg)는
//        함수 원문을 소스에서 잘라 stub 과 함께 실행하고 **호출 결과**를 확인한다
//     ② AST 로 호출 '순서'를 본다 — "AI 를 부르기 전에 원본을 저장한다"는 순서 자체가
//        요구사항이라, 순서를 뒤집으면 여기서 깨져야 한다(정규식 창이 아니라 구문 트리로)
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { readTodaySrc } from './lib/today-src.mjs';

const fail = [];
const ok = (c, m) => { console.log((c ? '  OK   ' : '  FAIL ') + m); if (!c) fail.push(m); };
const src = (f) => readFileSync(f, 'utf8');

const TODAY = readTodaySrc();
const WORKLOG = src('public/js/features/worklog.js');
const RECORDS = src('public/js/api/records.js');

const ast = (code) => parse(code, { ecmaVersion: 2022, sourceType: 'module' });
// 이름으로 함수 노드 찾기 (선언·const 화살표 둘 다)
function findFn(tree, name) {
    let hit = null;
    (function walk(node) {
        if (!node || typeof node !== 'object' || hit) return;
        if (node.type === 'FunctionDeclaration' && node.id?.name === name) { hit = node; return; }
        if (node.type === 'VariableDeclarator' && node.id?.name === name
            && /FunctionExpression|ArrowFunctionExpression/.test(node.init?.type || '')) { hit = node.init; return; }
        for (const k of Object.keys(node)) {
            const v = node[k];
            if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v.type === 'string') walk(v);
        }
    })(tree);
    return hit;
}
// 함수 안에서 특정 이름을 부르는 첫 지점의 위치
function callPos(fnNode, name) {
    let pos = Infinity;
    (function walk(node) {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'CallExpression') {
            const c = node.callee;
            const n = c?.type === 'Identifier' ? c.name : c?.property?.name;
            if (n === name) pos = Math.min(pos, node.start);
        }
        for (const k of Object.keys(node)) {
            const v = node[k];
            if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v.type === 'string') walk(v);
        }
    })(fnNode);
    return pos;
}
const cut = (code, node) => code.slice(node.start, node.end);
// ★"무엇이 없다"를 볼 때는 주석을 걷고 본다 — 설명 주석에 그 문자열이 들어 있어
//   검사가 자기 주석에 걸리는 사고가 이 저장소에서 실제로 났다(운영 가이드 §8-4).
//   이 저장소는 CRLF 라 \r?\n 으로 잘라야 줄 끝에 \r 이 안 남는다.
const stripComments = (code) => code.split(/\r?\n/).map((l) => l.replace(/\/\/.*$/, '')).join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');

console.log('\n══════ P0-4·5·6 검사 ══════\n');

// ─────────────────────────────────────────────────────────────────────
// ① 실행 검사 · 업무 기록 수정 시 줄 대조 (worklog.js syncRecordsAfterEdit)
//    하루치 content 가 통째로 덮이므로, 무엇이 빠지고 무엇이 늘었는지 줄로 재야 안다.
// ─────────────────────────────────────────────────────────────────────
{
    const tree = ast(WORKLOG);
    const fnNode = findFn(tree, 'syncRecordsAfterEdit');
    const linesNode = findFn(tree, 'logLines');
    if (!fnNode || !linesNode) {
        ok(false, '① syncRecordsAfterEdit / logLines 를 소스에서 못 찾음 — 이름이 바뀌었나');
    } else {
        const removed = []; const added = [];
        const harness = `
            // ★syncRecordsAfterEdit 는 state.logLoadedDate 로 '기준선이 어느 날짜에서 왔나'를 본다
            //   (사건 B, 2026-08-27). 여기서는 같은 날짜를 넣어 **줄 대조 자체**만 잰다 —
            //   날짜 어긋남 쪽은 scripts/check-log-edit-date.mjs 가 따로 맡는다.
            const state = { logLoadedDate: '2026-08-27' };
            const logLines = ${cut(WORKLOG, linesNode)};
            const normLine = ${cut(RECORDS, findFn(ast(RECORDS), 'normLine'))};
            const softDeleteRecords = async ({ text }) => { REM.push(text); };
            const dualWriteRecords = async (list) => { list.forEach(r => ADD.push(r.text)); };
            const buildRecord = (o) => o;
            const fn = ${cut(WORKLOG, fnNode)};
            return fn;`;
        // eslint-disable-next-line no-new-func
        const make = new Function('REM', 'ADD', harness);
        const run = async (before, after) => {
            removed.length = 0; added.length = 0;
            await make(removed, added)('2026-08-27', before, after, 'log-day');
            return { removed: [...removed], added: [...added] };
        };
        const eq = (a, b) => JSON.stringify(a.slice().sort()) === JSON.stringify(b.slice().sort());

        let r = await run('건물 순찰\n직원 회의\n관리비 수납', '건물 순찰\n관리비 수납\n보도블럭 작업');
        ok(eq(r.removed, ['직원 회의']) && eq(r.added, ['보도블럭 작업']),
            `① 줄 하나 빼고 하나 더하면 그대로 잡는다 (뺀 ${JSON.stringify(r.removed)} · 더한 ${JSON.stringify(r.added)})`);

        r = await run('건물 순찰\n건물 순찰', '건물 순찰');
        ok(r.removed.length === 1 && r.added.length === 0,
            `① ★같은 문장이 두 줄이다가 하나만 지워진 차이를 전달한다 (뺀 ${r.removed.length} · 더한 ${r.added.length})`);
        //   실제 records API는 같은 문장이 원본에 남으면 이 차이의 자동 반영을 보류한다.

        r = await run('- 건물 순찰\n- 직원 회의', '건물 순찰\n직원 회의');
        ok(r.removed.length === 0 && r.added.length === 0,
            `① ★'- ' 글머리만 떼는 편집은 변화로 안 센다 (뺀 ${r.removed.length} · 더한 ${r.added.length})`);
        //   records 는 글머리를 벗겨 저장하므로, 안 벗기고 대조하면 전 줄이 지워졌다 다시 생긴다

        r = await run('건물 순찰\n직원 회의', '직원 회의\n건물 순찰');
        ok(r.removed.length === 0 && r.added.length === 0,
            `① 순서만 바꾸면 아무 일도 안 일어난다 (뺀 ${r.removed.length} · 더한 ${r.added.length})`);

        r = await run('- - 건물 순찰', '- - 건물 순찰');
        ok(r.removed.length === 0 && r.added.length === 0, '① 두 번째 글머리까지 벗겨 새 줄로 오인하지 않는다');

        r = await run('건물 순찰', '');
        ok(eq(r.removed, ['건물 순찰']) && r.added.length === 0, '① 다 지우면 다 지운 것으로 잡는다');
    }
}

// ─────────────────────────────────────────────────────────────────────
// ② 실행 검사 · 입력 큐 (today.js sendTodayMsg)
//    이전 입력이 분류 중이어도 새 입력을 **버리지 않고 줄 세운다**.
//    예전엔 todayBusy 검사에 걸려 조용히 return 했다 — 버튼이 죽은 것처럼 보였다.
// ─────────────────────────────────────────────────────────────────────
{
    const fnNode = findFn(ast(TODAY), 'sendTodayMsg');
    if (!fnNode) ok(false, '② sendTodayMsg 를 소스에서 못 찾음');
    else {
        const log = [];
        const harness = `
            let sendInFlight = null;
            let seq = 0;
            const micTakeSend = () => false;   // 2-24 마이크 — 녹음 중이면 '적기'를 맡아 둔다. 이 검사(순서)와 무관해 늘 false

            const _sendTodayMsg = async () => {
                const me = ++seq;
                LOG.push('start' + me);
                await new Promise(r => setTimeout(r, 30 - me * 10));  // 뒤 건이 더 빨리 끝나게
                LOG.push('end' + me);
            };
            const fn = ${cut(TODAY, fnNode).replace(/^export\s+/, '')};
            return fn;`;
        // eslint-disable-next-line no-new-func
        const send = new Function('LOG', harness)(log);
        await Promise.all([send(), send(), send()]);
        ok(JSON.stringify(log) === JSON.stringify(['start1', 'end1', 'start2', 'end2', 'start3', 'end3']),
            `② 세 번 연달아 눌러도 순서대로 하나씩 처리한다 (${log.join(' ')})`);
        //   ★겹치면 초안이 뒤섞인다. 그래서 병렬이 아니라 직렬이어야 한다
    }
}

// ─────────────────────────────────────────────────────────────────────
// ③ 구문 검사 · AI 를 부르기 **전에** 원본을 저장한다 (P0-4의 전부)
//    순서가 요구사항 자체라 위치를 본다. 정규식 창이 아니라 AST 다.
// ─────────────────────────────────────────────────────────────────────
{
    const fnNode = findFn(ast(TODAY), '_sendTodayMsg');
    const open = fnNode ? callPos(fnNode, 'openPendingRecord') : Infinity;
    // ★AI 를 부르는 함수 이름을 하나로 박지 않는다. 2단 추출(2026-09-11)이 들어오면서
    //   _sendTodayMsg 는 extractItems 를 부르고, 그 안에서 extractDraft 를 부른다 —
    //   요구사항('AI 를 부르기 전에 원본을 저장한다')은 그대로인데 이름만 달라서 빨개졌다.
    //   둘 중 **먼저 나오는 쪽**을 AI 호출 자리로 본다. 새 경로가 생기면 여기 더할 것.
    const extract = fnNode
        ? Math.min(callPos(fnNode, 'extractDraft'), callPos(fnNode, 'extractItems'))
        : Infinity;
    ok(open < extract && Number.isFinite(open) && Number.isFinite(extract),
        `③ ★openPendingRecord 가 AI 호출보다 먼저 온다 (${open} < ${extract})`);
    //   뒤집으면 AI 가 죽거나 브라우저가 닫힐 때 소장이 친 문장이 통째로 사라진다
}

// ─────────────────────────────────────────────────────────────────────
// ④ 구문 검사 · 삭제·수정이 records 를 따라가는가
//    하나라도 빠지면 원본 없는 record(고아)가 다시 쌓인다 — P0-9 ①이 잡지만,
//    쌓인 뒤에 잡는 것보다 여기서 막는 편이 싸다.
// ─────────────────────────────────────────────────────────────────────
{
    const need = [
        ['today.js', TODAY, 'removeStored', 'softDeleteRecords'],
        ['today.js', TODAY, 'applyEdit', 'updateRecordText'],
        ['worklog.js', WORKLOG, 'deleteLogEntry', 'softDeleteRecords'],
        ['worklog.js', WORKLOG, 'syncRecordsAfterEdit', 'softDeleteRecords'],
        ['worklog.js', WORKLOG, 'syncRecordsAfterEdit', 'dualWriteRecords'],
    ];
    for (const [file, code, fn, call] of need) {
        const node = findFn(ast(code), fn);
        ok(!!node && Number.isFinite(callPos(node, call)), `④ ${file} ${fn}() 이 ${call}() 을 부른다`);
    }
}

// ─────────────────────────────────────────────────────────────────────
// ⑤ 실행 검사 · 줄 정규화가 세 곳에서 같은 자인가
//    한쪽만 글머리를 벗기면 같은 줄이 서로 다른 줄로 보여 대조가 조용히 어긋난다.
//    ★문자열이 같은지가 아니라 **같은 입력에 같은 답을 내는지**를 본다.
// ─────────────────────────────────────────────────────────────────────
{
    const pick = (code, name, file) => {
        const node = findFn(ast(code), name);
        if (!node) { ok(false, `⑤ ${file} 의 ${name} 을 못 찾음`); return null; }
        // eslint-disable-next-line no-new-func
        return new Function(`return ${cut(code, node)};`)();
    };
    const a = pick(RECORDS, 'normLine', 'records.js');
    const b = pick(src('scripts/verify-p0.mjs'), 'norm', 'verify-p0.mjs');
    const c = pick(src('scripts/backfill-records.mjs'), 'norm', 'backfill-records.mjs');
    if (a && b && c) {
        const cases = ['- 건물 순찰', '·직원 회의', '  띄어쓰기   많음  ', '* 별표 글머리', '보통 줄'];
        // backfill 의 norm 은 공백 접기를 안 한다(원문을 그대로 옮기는 자리라 의도적).
        // 그래서 '글머리 벗기기'까지만 같은지 본다 — 거기가 어긋나면 대조가 깨진다.
        const bulletSame = cases.every((s) => a(s).replace(/\s+/g, ' ') === b(s).replace(/\s+/g, ' ')
            && a(s).replace(/\s+/g, ' ') === c(s).replace(/\s+/g, ' '));
        ok(bulletSame, `⑤ records.js · verify-p0 · backfill 의 줄 정규화가 같은 답을 낸다`);
        cases.forEach((s) => { if (a(s).replace(/\s+/g, ' ') !== c(s).replace(/\s+/g, ' ')) console.log(`       "${s}" → records "${a(s)}" vs backfill "${c(s)}"`); });
    }
}

// ─────────────────────────────────────────────────────────────────────
// ⑥ 구문 검사 · P0-6 목록이 kind == null 을 빼지 않는가
//    ★aiStatus 만 보면 '분류 보류'가 어느 목록에도 안 걸려 조용한 유실이 된다.
// ─────────────────────────────────────────────────────────────────────
{
    const node = findFn(ast(RECORDS), 'unsortedQueries');
    const body = node ? cut(RECORDS, node) : '';
    ok(/'kind',\s*'==',\s*null/.test(body), `⑥ ★unsortedQueries 가 kind == null 도 읽는다`);
    ok(/'pending'/.test(body) && /'failed'/.test(body), '⑥ pending·failed 도 읽는다');
    ok(/keepUnsortedRecord/.test(TODAY) && /dropUnsortedRecord/.test(TODAY)
        && /keepUnsortedRecord/.test(src('public/js/main.js')),
        '⑥ 두 버튼이 있고 data-action 에 등록돼 있다');
}

// ─────────────────────────────────────────────────────────────────────
// ⑦ 구문 검사 · records 는 지우지 않는다 (소프트 삭제만)
// ─────────────────────────────────────────────────────────────────────
{
    const bad = stripComments(RECORDS).match(/records'\)[\s\S]{0,40}\.delete\(\)/g) || [];
    ok(bad.length === 0, `⑦ records.js 에 records 하드 삭제가 없다 (${bad.length}건)`);
    ok(/deletedAt/.test(RECORDS) && /supersededAt/.test(RECORDS),
        '⑦ deletedAt(사람이 지움) / supersededAt(분류돼 닫힘) 두 상태가 다 있다');
}

// -----------------------------------------------------------------
// (8) records.js 의 모든 대기에 천장이 있는가
//    Firestore compat SDK 의 set()/update() 는 **오프라인이면 거부하지 않고 매달린다.**
//    fetch 가 아니라 SDK 안이라 눈에 안 띄는데, 결과는 미팅 중 무한 로딩과 똑같다.
//    ★"cap( 이 몇 번 나온다"를 세지 않는다 — 구문 트리로 await 하나하나를 훑어
//      cap 으로 감싸였는지, 아니면 스스로 감싸는 지역 함수를 부르는지 본다.
{
    const code = RECORDS;
    const tree = ast(code);
    const safeLocal = new Set();
    let uncapped = [];
    for (let pass = 0; pass < 4; pass++) {
        uncapped = [];
        (function walk(node, stack, fnName) {
            if (!node || typeof node !== 'object') return;
            let name = fnName;
            if (node.type === 'FunctionDeclaration' && node.id) name = node.id.name;
            if (node.type === 'AwaitExpression') {
                const a = node.argument;
                const callee = a?.type === 'CallExpression' ? a.callee : null;
                const isCap = callee?.name === 'cap';
                const viaSafe = callee?.type === 'Identifier' && safeLocal.has(callee.name);
                const insideCap = stack.some((x) => x.type === 'CallExpression' && x.callee?.name === 'cap');
                if (!isCap && !viaSafe && !insideCap) {
                    uncapped.push({ fn: name, src: code.slice(node.start, Math.min(node.end, node.start + 60)).replace(/\s+/g, ' ') });
                }
            }
            const next = [...stack, node];
            for (const k of Object.keys(node)) {
                const v = node[k];
                if (Array.isArray(v)) v.forEach((x) => walk(x, next, name));
                else if (v && typeof v.type === 'string') walk(v, next, name);
            }
        })(tree, [], null);
        // 이번 판에서 문제없던 함수는 '스스로 천장을 씌우는 함수'로 인정하고 한 번 더 돈다
        const bad = new Set(uncapped.map((u) => u.fn));
        let grew = false;
        for (const fn of ['noteFailure', 'findRecords', 'isOnlyWorkLog', 'findWorkLogRecords', 'openPendingRecord', 'dualWriteRecords', 'lookupComplaintRecords', 'commitCapped']) {
            if (!bad.has(fn) && !safeLocal.has(fn)) { safeLocal.add(fn); grew = true; }
        }
        if (!grew) break;
    }
    ok(uncapped.length === 0, `(8) records.js 의 모든 await 에 천장이 있다 (없는 것 ${uncapped.length}건)`);
    uncapped.forEach((u) => console.log(`       ${u.fn}: ${u.src}`));
}

// -----------------------------------------------------------------
// (9) 실행 검사 · 실패가 실제로 recordFailures 에 남는가
//    "console.error 만으로 끝나면 안 된다"가 P0-3 승인 조건이었다. 조건을 코드로 확인한다.
// -----------------------------------------------------------------
{
    const tree = ast(RECORDS);
    const dw = findFn(tree, 'dualWriteRecords');
    const nf = findFn(tree, 'noteFailure');
    const op = findFn(tree, 'openPendingRecord');
    if (!dw || !nf || !op) ok(false, '(9) 함수를 소스에서 못 찾음');
    else {
        const harness = (fnSrc) => `
            const NOTED = [];
            const SCHEMA = 'v0.3';
            const cap = (p) => p;                       // 천장은 (10)에서 따로 잰다
            const sv = () => 'SV';
            const firebase = { firestore: { FieldValue: { serverTimestamp: () => 'SV' } } };
            const boom = () => { throw new Error('네트워크 끊김'); };
            const rawCol = () => ({ doc: () => ({ set: async () => boom() }) });
            const aptCol = (name) => ({
                doc: () => ({ id: 'x1', set: async () => boom(), update: async () => boom() }),
                add: async (d) => { if (name === 'recordFailures') NOTED.push(d); else boom(); },
            });
            const logChange = () => {};
            const noteFailure = ${cut(RECORDS, nf)};
            const fn = ${fnSrc.replace(/^export\s+/, '')};
            return { fn, NOTED };`;
        // eslint-disable-next-line no-new-func
        const a = new Function(harness(cut(RECORDS, dw)))();
        const quiet = console.error; console.error = () => {};   // 일부러 실패를 만드는 구간이라 시끄럽다
        const r1 = await a.fn([{ date: '2026-08-27', text: '건물 순찰', rawText: '순찰 돌았어', source: 'today' }]);
        ok(r1.ok === false && a.NOTED.length === 1 && a.NOTED[0].stage === 'record',
            `(9) dual-write 가 실패하면 recordFailures 에 남는다 (남은 ${a.NOTED.length}건 · stage=${a.NOTED[0]?.stage})`);
        ok(a.NOTED[0] && !('rawText' in a.NOTED[0]),
            '(9) ★실패 기록에 원문(rawText)을 안 남긴다 — 실패 로그가 원문 유출 경로가 되면 안 된다');

        // eslint-disable-next-line no-new-func
        const b = new Function(harness(cut(RECORDS, op)))();
        const r2 = await b.fn({ date: '2026-08-27', rawText: '순찰 돌았어', source: 'today' });
        ok(r2 === null && b.NOTED.length === 1 && b.NOTED[0].stage === 'pending',
            `(9) 원본 즉시 저장이 실패해도 null 만 돌려주고(흐름 안 막음) 실패는 남긴다 (${b.NOTED[0]?.stage})`);
        console.error = quiet;
    }
}

// -----------------------------------------------------------------
// (10) 실행 검사 · 천장이 진짜로 대기를 끊는가
//    ★"cap( 이 있다"가 아니라 **안 끝나는 약속을 실제로 걸어 본다.**
//    Firestore compat SDK 는 오프라인에서 거부하지 않고 매달린다 — 그때 이게 유일한 탈출구다.
//    운영 가이드 §8-4: 값이 있다는 검사는 이 저장소에서 이미 한 번 헛돌았다.
// -----------------------------------------------------------------
{
    const capNode = findFn(ast(RECORDS), 'cap');
    const capMs = Number((RECORDS.match(/const CAP_MS = (\d+)/) || [])[1] || 0);
    if (!capNode || !capMs) ok(false, '(10) cap / CAP_MS 를 못 찾음');
    else {
        // date.js 의 withTimeout 은 브라우저 전역에 안 기대는 순수 함수라 그대로 부를 수 있다
        const { withTimeout } = await import('../public/js/utils/date.js');
        // eslint-disable-next-line no-new-func
        const cap = new Function('withTimeout', 'CAP_MS', `return ${cut(RECORDS, capNode)};`)(withTimeout, capMs);
        const t0 = Date.now();
        let msg = '';
        // ★검사 자신에게도 천장을 씌운다 — cap 이 망가지면 이 줄이 영영 안 끝나서
        //   '실패'가 아니라 '멈춤'이 된다. CI 에서 그건 실패보다 나쁘다.
        try {
            await Promise.race([
                cap(new Promise(() => {}), '안 끝나는 쓰기'),
                new Promise((_, rej) => setTimeout(() => rej(new Error('__검사 자체 천장__')), capMs * 2)),
            ]);
        } catch (e) { msg = e.message; }
        const ms = Date.now() - t0;
        ok(msg !== '' && msg !== '__검사 자체 천장__' && ms >= capMs - 500 && ms <= capMs + 2000,
            `(10) ★안 끝나는 쓰기가 ${(ms / 1000).toFixed(1)}초에 끊긴다 (상한 ${capMs / 1000}초) — "${msg}"`);
    }
}

// -----------------------------------------------------------------
// (11) recordRaw 는 append-only 인가 — 원본성의 근거
//    규칙(firestore.rules)이 update/delete 를 막고 있지만, 코드가 부르면 조용히 실패한다.
//    실패가 조용하면 "원문을 고칠 수 있다"고 착각한 코드가 들어온다.
// -----------------------------------------------------------------
{
    const bad = stripComments(RECORDS).match(/rawCol\(\)[\s\S]{0,60}?\.(update|delete)\(/g) || [];
    ok(bad.length === 0, `(11) recordRaw 에 update/delete 호출이 없다 (${bad.length}건)`);
    const rulesTxt = src('firestore.rules');
    ok(/match \/recordRaw\/\{aptId\}\/items\/\{docId\}[\s\S]{0,220}allow update, delete: if false/.test(rulesTxt),
        '(11) 보안규칙도 recordRaw update/delete 를 막고 있다');
}

// -----------------------------------------------------------------
// (12) 실행 검사 · 느린 것과 실패한 것을 구별하는가
//    ★천장에 걸린 쓰기는 취소되지 않는다 — 연결이 돌아오면 그대로 반영된다.
//    그때 null 을 돌려주면 그 문서를 닫을 길이 없어져, 저장은 정상인데
//    '정리 안 된 기록'에 같은 내용이 하나 더 남는다(소장이 보기엔 중복이다).
//    그래서 **안 끝나는 쓰기를 실제로 걸어** ID 가 돌아오는지 본다.
{
    const tree = ast(RECORDS);
    const opNode = findFn(tree, 'openPendingRecord');
    const nfNode = findFn(tree, 'noteFailure');
    const capNode = findFn(tree, 'cap');
    const capMs = Number((RECORDS.match(/const CAP_MS = ([0-9]+)/) || [])[1] || 0);
    if (!opNode || !nfNode || !capNode || !capMs) ok(false, '(12) 함수를 소스에서 못 찾음');
    else {
        const { withTimeout } = await import('../public/js/utils/date.js');
        const mk = (writeImpl) => new Function('withTimeout', 'CAP_MS', 'WRITE', `
            const NOTED = [];
            const SCHEMA = 'v0.3';
            const sv = () => 'SV';
            const firebase = { firestore: { FieldValue: { serverTimestamp: () => 'SV' } } };
            const cap = ${cut(RECORDS, capNode)};
            const rawCol = () => ({ doc: () => ({ set: WRITE }) });
            const aptCol = (name) => ({
                doc: () => ({ id: 'zz-id-1', set: WRITE, update: WRITE }),
                add: async (d) => { NOTED.push(d); },
            });
            const noteFailure = ${cut(RECORDS, nfNode)};
            const fn = ${cut(RECORDS, opNode)};
            return { fn, NOTED };`)(withTimeout, capMs, writeImpl);

        const quiet = console.warn; console.warn = () => {};
        const hang = mk(() => new Promise(() => {}));          // 영영 안 끝나는 쓰기
        const t0 = Date.now();
        const got = await hang.fn({ date: '2026-08-27', rawText: '순찰 돌았어', source: 'today' });
        const ms = Date.now() - t0;
        console.warn = quiet;
        ok(got === 'zz-id-1',
            `(12) ★쓰기가 안 끝나도 ID 를 돌려준다 (받은 ${JSON.stringify(got)}) — null 이면 닫을 길이 없어 중복이 남는다`);
        ok(ms >= capMs - 500 && ms <= capMs + 2000,
            `(12) 그 판단이 천장 시간 안에 난다 (${(ms / 1000).toFixed(1)}초 / 상한 ${capMs / 1000}초)`);
        ok(hang.NOTED.length === 0,
            `(12) 느린 것은 recordFailures 에 안 남긴다 (남긴 ${hang.NOTED.length}건) — 느림은 실패가 아니다`);
    }
}

// -----------------------------------------------------------------
// (13) 실행 검사 · 고아 판정의 근거가 인과 순서를 지키는가
//    ★2026-08-27 실제로 틀렸다. 소장이 옛 기록을 지우고 **같은 문장을 다시 적자**,
//    새로 적은 기록이 1분 전의 삭제 사건에 걸려 '지워진 것'으로 지목됐다.
//    기록이 생기기 **전에** 일어난 삭제는 그 기록의 근거가 될 수 없다.
//    (그때는 근거 게이트가 막아 줘서 아무 일도 안 났지만, 게이트에 기대면 안 된다)
{
    const MARK = src('scripts/mark-orphan-records.mjs');
    const evNode = findFn(ast(MARK), 'evidenceOf');
    const lnNode = findFn(ast(MARK), 'lines');
    const nmNode = findFn(ast(MARK), 'norm');
    if (!evNode || !lnNode || !nmNode) ok(false, '(13) evidenceOf 를 소스에서 못 찾음');
    else {
        const DEL = [{ _id: 'h1', op: 'delete', date: '2026-08-27', at: '2026-08-27T03:41:28.000Z', before: '오전 직원회의 실시' }];
        const mk = new Function('DELETES', `
            const lines = ${cut(MARK, lnNode)};
            const norm = ${cut(MARK, nmNode)};
            const deletes = DELETES;
            return ${cut(MARK, evNode)};`);
        const evidenceOf = mk(DEL);

        const older = { date: '2026-08-27', text: '오전 직원회의 실시', _create: '2026-08-26T23:26:13.000Z' };
        const newer = { date: '2026-08-27', text: '오전 직원회의 실시', _create: '2026-08-27T03:42:24.000Z' };
        ok(!!evidenceOf(older), '(13) 삭제보다 먼저 생긴 기록은 그 삭제를 근거로 삼는다');
        ok(!evidenceOf(newer), '(13) ★삭제보다 나중에 생긴 기록은 그 삭제를 근거로 삼지 않는다');
    }
}

// -----------------------------------------------------------------
// (14) 고아 판정이 '닫힌 것'과 '정리 안 된 것'을 빼는가
//    P0-4 의 입력 기록은 supersededAt 이 찍힌 채 남는다. 안 빼면 입력마다 하나씩 고아가 된다.
{
    const MARK = src('scripts/mark-orphan-records.mjs');
    for (const [name, code] of [['mark-orphan-records.mjs', MARK], ['verify-p0.mjs', src('scripts/verify-p0.mjs')], ['verify-p0-flow.mjs', src('scripts/verify-p0-flow.mjs')]]) {
        const body = stripComments(code);
        ok(/!r\.deletedAt && !r\.supersededAt/.test(body), `(14) ${name} 이 deletedAt·supersededAt 둘 다 뺀다`);
        ok(/_create[d]? \|\| ''\)\.localeCompare/.test(body) || /localeCompare\(String\(a\._create/.test(body),
            `(14) ${name} 이 최신 기록부터 원본을 집는다(중복 시 누가 고아인지 뒤집히지 않게)`);
    }
}

console.log(fail.length ? `\n  ✗ ${fail.length}건 실패\n` : '\n  ✓ 전부 통과\n');
process.exitCode = fail.length ? 1 : 0;
