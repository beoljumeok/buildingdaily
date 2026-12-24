// 사건 C 회귀 검사 — 날짜를 넘기면 **옛 날짜 내용이 한 순간도 남지 않는다**
//   실행: node scripts/check-log-date-race.mjs      (운영 데이터 접근 없음. 전부 인메모리)
//
// 2026-09-08 실사용자 영상: `<` 로 9/8 → 9/6 → 9/5 → 9/3 → 9/1 을 넘기는 내내
//   헤더는 '9월 5일 · 업무일지 0건' 인데 일지 칸엔 9월 8일 5줄이 그대로 있고 버튼은 '수정 저장'.
//   한 화면이 서로 다른 날짜의 상태를 보여 준 것이다.
//   카운트(updateRecordCounts)는 state.logsData 에서 **동기로** 계산돼 늘 맞는데,
//   칸만 checkExistingLog 의 비동기 왕복에 매달려 있어서 생긴 어긋남이다.
//   ★§4.10 의 3중 가드는 이걸 못 막는다 — 그건 '남의 날짜를 덮어쓰는 것'을 막지,
//     '빈 날짜에 남의 내용을 새 문서로 쓰는 것'은 막지 않는다.
//
// 다섯을 각각 따로 잰다. 어느 겹이 무너졌는지 바로 알 수 있게:
//   ① 날짜가 바뀌는 **그 순간**(응답 전) 칸·버튼·editingLogId 가 이미 비어 있다
//   ② 늦게 온 응답이 새 날짜 화면을 덮지 않는다        ← 이번 버그의 핵심
//   ③ 조회가 실패하면 옛 내용을 조용히 남기지 않고 알린다
//   ④ 영원히 안 돌아오는 조회에도 천장(LOG_LOAD_CAP_MS)에서 풀린다
//   ⑤ 같은 날짜 재조회는 칸을 비우지 않는다 (과잉 차단 방지)
//   ⑥ 조회 중 빈 칸에 친 글은 서버본 뒤에 붙는다 · 기준선은 서버본 (2026-10-14 QA D01)
//   ⑦ 같은 날짜 재조회 중 고친 글은 그대로 · 기준선도 그대로
//   ⑧ 조회가 실패해도 그 사이 친 글은 남긴다
//
// ★①과 ②는 서로를 못 대신한다. 동기 비우기를 지워도 ②는 초록이 된다 —
//   결국엔 새 날짜 응답이 덮어 주기 때문이다. 그 사이의 모순된 창을 재는 건 ①뿐이다.
// ★함수를 베끼지 않는다. 원문에서 잘라 스텁 위에서 돌린다 (운영 가이드 §8-4).
// ★④ 는 천장을 실제로 재느라 약 8초 걸린다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const WORKLOG = read('public/js/features/worklog.js');
const RECORD = read('public/js/features/record.js');
const DATE = read('public/js/utils/date.js');
const cut = (src, sig) => {
    const i = src.indexOf(sig);
    assert.ok(i >= 0, `못 찾음: ${sig} — 검사가 낡았다`);
    const m = /\r?\n\}/.exec(src.slice(i));            // ★CRLF (§9)
    assert.ok(m, `끝을 못 찾음: ${sig}`);
    return src.slice(i, i + m.index + m[0].length);
};
const CAP_MS = Number(/const LOG_LOAD_CAP_MS = (\d+);/.exec(WORKLOG)?.[1]);
assert.ok(CAP_MS > 0, 'LOG_LOAD_CAP_MS 를 못 찾음 — 천장이 사라졌나?');

// ── 인메모리 workLogs ─────────────────────────────────────────────
const D8 = '2026-09-08', D7 = '2026-09-07', D6 = '2026-09-06', D5 = '2026-09-05';
const C8 = ['시설물 점검 결과 이상 없음', '아침 직원 회의 진행', '관리비 고지서 인쇄 맡김',
    '관리단에 8월 전기 사용량 자료 전달', '관리단 회장에게 지난주 도색 일정 전화로 알림'].join('\n');
const C7 = '늦게 도착하는 9월 7일 응답';
// 9/6 · 9/5 는 문서가 없다 — 영상에서 '업무일지 0건' 이던 그 날들
const store = {
    'doc-9-8': { date: D8, content: C8, workPhotos: [], tags: [] },
    'doc-9-7': { date: D7, content: C7, workPhotos: [], tags: [] },
};

let plan, toasts;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const snap = (date) => {
    const ids = Object.keys(store).filter((k) => store[k].date === date);
    return { empty: !ids.length, docs: ids.map((id) => ({ id, data: () => store[id] })) };
};
const aptCol = (name) => {
    assert.strictEqual(name, 'workLogs', `예상 못 한 컬렉션: ${name}`);
    return { where: (f, op, v) => ({ limit: () => ({ get: () => {
        const p = plan[v] || {};
        if (p.hang) return new Promise(() => {});                      // 영원히 안 돌아온다
        if (p.reject) return Promise.reject(new Error('offline'));
        return new Promise((r) => setTimeout(() => r(snap(v)), p.delay || 0));
    } }) }) };
};

const els = {};
// 앱이 '저장됨' 표시를 querySelector 로 단다(12-14 ef3ef7f). 여기 없으면 첫 줄에서 죽어 아무것도 못 잰다.
globalThis.document = { querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => (els[id] ||= { value: '', innerHTML: '', style: {}, textContent: '' }) };
globalThis.window = {};
const logContent = () => document.getElementById('logContent').value;
const saveBtn = () => document.getElementById('btnSaveLog').innerHTML;

// ── 원문에서 잘라 온 실제 함수들 ──────────────────────────────────
const state = { selectedLogTags: [], currentWorkPhotos: [], logsData: [] };
const noop = () => {};
const { checkExistingLog } = new Function(
    'state', 'aptCol', 'renderPhotos', 'setTags', 'uiToast', `
    ${cut(DATE, 'function withTimeout(')}
    ${/let logLoadSeq = \d+;/.exec(WORKLOG)[0]}
    ${/const LOG_LOAD_CAP_MS = \d+;/.exec(WORKLOG)[0]}
    ${cut(WORKLOG, 'function clearLogForm()')}
    ${cut(WORKLOG, 'async function checkExistingLog()')}
    return { checkExistingLog };`)(
    state, aptCol, noop, noop, (m) => toasts.push(m));
globalThis.window.checkExistingLog = checkExistingLog;

const setRecordDate = new Function('state', 'todayStr', 'WEEKDAYS', 'renderRecordComplaintList',
    'updateRecordCounts', 'updateHyphenOverlay', `
    ${cut(RECORD, 'function setRecordDate(')}
    return setRecordDate;`)(
    state, () => D8, ['일', '월', '화', '수', '목', '금', '토'], noop, noop, noop);

// ── 시나리오 ──────────────────────────────────────────────────────
let fails = 0;
const check = (cond, msg) => { console.log(`  ${cond ? 'OK  ' : 'FAIL'} ${msg}`); if (!cond) fails++; };
const reset = () => {
    toasts = []; plan = {};
    els.logDate = { value: '' }; els.logContent = { value: '' };
    els.btnSaveLog = { innerHTML: '저장', style: {} };
    state.editingLogId = null; state.logLoadedContent = ''; state.logLoadedDate = null;
};
const openDay = async (d) => { document.getElementById('logDate').value = d; await checkExistingLog(); };

async function main() {
    // ① 날짜가 바뀌는 그 순간 — 응답을 기다리지 않고 화면이 이미 비어 있는가
    {
        reset(); plan = { [D8]: {}, [D5]: { delay: 200 } };
        await openDay(D8);
        assert.strictEqual(logContent(), C8, '준비 실패: 9/8 을 못 불러왔다');
        assert.strictEqual(state.editingLogId, 'doc-9-8', '준비 실패: 9/8 문서를 안 잡았다');

        setRecordDate(D5);        // ★await 하지 않는다 — 원본도 안 한다
        console.log('\n[① 날짜를 넘긴 그 순간 — 조회 응답이 오기 전]');
        check(logContent() === '', '★칸이 즉시 빈다 (9/8 내용이 9/5 라벨 밑에 남지 않는다)');
        check(saveBtn() === '저장', "★버튼이 즉시 '저장' 으로 돌아간다 ('수정 저장' 아님)");
        check(state.editingLogId === null, '★editingLogId 가 즉시 끊긴다');
        check(state.logLoadedDate === null, '★기준선 날짜도 즉시 끊긴다');
        await sleep(260);
        check(logContent() === '' && state.logLoadedDate === D5, '응답 뒤엔 9/5(문서 없음) 상태로 정착');
    }

    // ② 늦게 온 응답이 새 날짜를 덮지 않는다 — 이번 버그의 핵심
    {
        reset(); plan = { [D8]: {}, [D7]: { delay: 150 }, [D6]: { delay: 0 } };
        await openDay(D8);
        document.getElementById('logDate').value = D7;
        const late = checkExistingLog();       // 9/7 조회 시작 (느리다)
        await sleep(20);
        await openDay(D6);                     // 그 사이 9/6 으로 이동 (문서 없음)
        const beforeLate = logContent();
        await late; await sleep(60);           // 늦은 9/7 응답 도착
        console.log('\n[② A(9/7) 조회 중 B(9/6) 로 이동 → A 응답이 늦게 도착]');
        check(beforeLate === '', '9/6 로 이동한 뒤 칸은 비어 있다');
        check(logContent() === '', `★늦은 9/7 응답이 9/6 화면을 덮지 않는다 (칸: ${JSON.stringify(logContent())})`);
        check(logContent() !== C7, '★9/7 내용이 9/6 자리에 나타나지 않는다');
        check(state.editingLogId === null, '★9/7 문서를 잡지 않는다 (그대로 저장하면 9/6 에 9/7 내용이 들어간다)');
        check(saveBtn() === '저장', "버튼도 '저장' 그대로");
        check(state.logLoadedDate === D6, '기준선 날짜는 9/6');
    }

    // ③ 조회 실패 — 옛 내용을 조용히 남기지 않는다
    {
        reset(); plan = { [D8]: {}, [D5]: { reject: true } };
        await openDay(D8);
        await openDay(D5);
        console.log('\n[③ 조회가 실패했을 때]');
        check(logContent() === '', '★옛 날짜 내용을 남기지 않는다');
        check(state.editingLogId === null, "★'수정 저장' 대상을 잡은 채로 두지 않는다");
        check(saveBtn() === '저장', "버튼이 '저장'");
        check(toasts.length === 1, `★사용자에게 알린다 (알림 ${toasts.length}건)`);
    }

    // ④ 영원히 안 돌아오는 조회 — 천장에서 풀리는가 (§4.13)
    {
        reset(); plan = { [D5]: { hang: true } };
        document.getElementById('logDate').value = D5;
        const t0 = Date.now();
        const settled = checkExistingLog().then(() => 'settled');
        const who = await Promise.race([settled, sleep(CAP_MS + 2000).then(() => 'hung')]);
        const took = Date.now() - t0;
        console.log(`\n[④ 조회가 영원히 안 돌아올 때 — 천장 ${CAP_MS}ms]`);
        check(who === 'settled', `★${CAP_MS}ms 천장에서 풀린다 (걸린 시간 ${took}ms)`);
        check(took >= CAP_MS * 0.9, `천장까지는 기다린다 (${took}ms)`);
        check(who !== 'settled' || toasts.length === 1, '★풀린 뒤 사용자에게 알린다');
    }

    // ⑤ 같은 날짜 재조회는 칸을 비우지 않는다 (탭 진입 새로고침이 깜빡이거나 내용을 날리면 안 됨)
    {
        reset(); plan = { [D8]: { delay: 50 } };
        await openDay(D8);
        const again = checkExistingLog();      // 같은 날짜 재조회
        console.log('\n[⑤ 같은 날짜 재조회 — 과잉 차단 방지]');
        check(logContent() === C8, '★재조회 중에도 칸이 비지 않는다');
        check(state.editingLogId === 'doc-9-8', '재조회 중에도 편집 대상을 놓지 않는다');
        await again;
        check(logContent() === C8, '재조회가 끝나도 내용 그대로');
    }

    // ⑥ 조회 중 빈 칸에 친 글 — 늦게 온 서버본이 덮지 않는다 (2026-10-14 QA D01)
    const TYPED = '조회 중에 새로 친 줄';
    {
        reset(); plan = { [D8]: { delay: 80 } };
        document.getElementById('logDate').value = D8;
        const p = checkExistingLog();
        els.logContent.value = TYPED;          // 응답 전에 친다
        await p;
        console.log('\n[⑥ 조회 중 빈 칸에 입력 → 응답 도착]');
        check(logContent() === C8 + '\n' + TYPED, `★친 글이 서버본 뒤에 남는다 (칸: ${JSON.stringify(logContent().slice(-20))})`);
        check(state.logLoadedContent === C8, '★기준선은 칸이 아니라 서버본 (저장 때 덧붙인 편집으로 읽힘)');
        check(state.editingLogId === 'doc-9-8' && state.logLoadedDate === D8, '편집 대상·날짜는 서버 문서');
    }

    // ⑦ 같은 날짜 재조회 중 고친 글 — 칸도 기준선도 건드리지 않는다
    {
        reset(); plan = { [D8]: {} };
        await openDay(D8);
        plan = { [D8]: { delay: 50 } };
        const p = checkExistingLog();
        els.logContent.value = C8 + '\n' + TYPED;
        await p;
        console.log('\n[⑦ 같은 날짜 재조회 중 수정]');
        check(logContent() === C8 + '\n' + TYPED, '★고친 글 그대로');
        check(state.logLoadedContent === C8, '기준선 그대로 (S1 대조가 서버 변경을 잡는다)');
    }

    // ⑧ 조회 실패 — 그 사이 친 글은 남긴다
    {
        reset(); plan = { [D8]: {}, [D5]: { reject: true } };
        await openDay(D8);
        document.getElementById('logDate').value = D5;
        const p = checkExistingLog();
        els.logContent.value = TYPED;
        await p;
        console.log('\n[⑧ 조회 실패 · 그 사이 입력]');
        check(logContent() === TYPED, '★친 글이 남는다');
        check(state.editingLogId === null, "'수정 저장' 대상은 여전히 비어 있다");
        check(toasts.length === 1, '실패는 알린다');
    }

    console.log(fails ? `\n✗ ${fails}건 실패` : '\n✓ 전부 통과 — 날짜를 넘길 때 옛 내용이 남지 않는다');
    process.exitCode = fails ? 1 : 0;          // ★process.exit() 금지 (§8-4)
}

main();
