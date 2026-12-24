// 사건 B 회귀 검사 — 날짜가 바뀐 뒤 저장할 때 **옛 날짜 문서를 덮어쓰지 않는다**
//   실행: node scripts/check-log-edit-date.mjs        (운영 데이터 접근 없음. 전부 인메모리)
//
// 2026-08-27 실제 장애: 8/26 일지 6줄이 8/27 저장에 통째로 덮이고 문서째 삭제됐다.
//   records 에 6건이 남아 있어 복구 가능했지만, 그건 설계가 아니라 **날짜 불일치라는 우연**이었다.
//   같은 불일치가 8/27 의 멀쩡한 record 1건을 '지워진 줄'로 오인해 닫기도 했다.
//
// 세 겹을 각각 따로 잰다 — 한 겹이 무너져도 어느 겹인지 바로 알 수 있게:
//   ① record.js setRecordDate  : 날짜가 바뀌면 editingLogId 를 먼저 끊는다
//   ② worklog.js saveWorkLog   : 편집 대상의 date 가 폼 날짜와 다르면 신규 저장으로 강등
//   ③ worklog.js syncRecordsAfterEdit : 로드 날짜와 폼 날짜가 다르면 records 동기화 건너뜀
//
// ★함수를 베끼지 않는다. 원문에서 잘라 스텁 위에서 돌린다 — 베끼면 사본이 낡아
//   '검사만 통과'가 된다(운영 가이드 §8-4).
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const WORKLOG = read('public/js/features/worklog.js');
const RECORD = read('public/js/features/record.js');
const DATE = read('public/js/utils/date.js');
const FIREBASE = read('public/js/api/firebase.js');
const RECORDS = read('public/js/api/records.js');
const cut = (src, sig) => {
    const i = src.indexOf(sig);
    assert.ok(i >= 0, `못 찾음: ${sig} — 검사가 낡았다`);
    const m = /\r?\n\}/.exec(src.slice(i));            // ★CRLF (§9)
    assert.ok(m, `끝을 못 찾음: ${sig}`);
    return src.slice(i, i + m.index + m[0].length);
};

// ── 인메모리 workLogs ─────────────────────────────────────────────
const A = 'doc-8월26일', B = 'doc-8월27일';
const A_LINES = ['시설물 점검 결과 이상 없음', '건물 보험 갱신 견적 비교',
    '자전거 보관대 가격 알아봄', '3층 세무사무소 입주 완료',
    '자동문 업체 모레 방문한다고 연락옴', '종이컵, 건전지 구입'];
// ★8/26 과 8/27 에 **같은 문장**을 하나 둔다 — 잘못된 날짜로 닫는 사고가 여기서만 드러난다
let store, writes, softDeletes, alerts, DELAY, upload;
const reset = () => {
    store = {
        [A]: { date: '2026-08-26', content: A_LINES.join('\n'), meta: [], workPhotos: [], tags: [] },
        [B]: { date: '2026-08-27', content: '시설물 점검 결과 이상 없음\n209호 출입문 경첩 교체', meta: [], workPhotos: [], tags: [] },
    };
    writes = []; softDeletes = []; alerts = []; upload = async photos => photos;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const aptCol = (name) => {
    assert.strictEqual(name, 'workLogs', `예상 못 한 컬렉션: ${name}`);
    const ref = (id) => ({ id, get: async () => mk(id),
        set: async (o) => { store[id] = o; writes.push({ id, _new: true, ...o }); },
        update: async (o) => { writes.push({ id, ...o }); Object.assign(store[id], o); } });
    const mk = (id) => ({ id, data: () => structuredClone(store[id]), exists: !!store[id], ref: ref(id) });
    return {
        where: (f, op, v) => ({ limit: () => ({ get: async () => {
            await sleep(DELAY);
            const ids = Object.keys(store).filter((k) => store[k][f] === v);
            return { empty: !ids.length, docs: ids.map(mk) };
        } }) }),
        doc: ref,
    };
};
const els = {};
// 앱이 '저장됨' 표시를 querySelector 로 단다(12-14 ef3ef7f). 여기 없으면 첫 줄에서 죽어 아무것도 못 잰다.
globalThis.document = { querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => (els[id] ||= { value: '', innerHTML: '', style: {}, textContent: '' }) };
globalThis.window = {};

// ── 원문에서 잘라 온 실제 함수들 ──────────────────────────────────
const state = { selectedLogTags: [], currentWorkPhotos: [], logsData: [] };
const noop = () => {};
const { checkExistingLog, saveWorkLog } = new Function(
    'state', 'aptCol', 'uiAlert', 'uiConfirm', 'showLoading', 'hideLoading', 'uploadPhotosToStorage',
    'firebase', 'logChange', 'softDeleteRecords', 'dualWriteRecords', 'buildRecord', 'entryDone',
    'renderPhotos', 'setTags', 'loadLogs', 'refreshSiteSummary', 'escHtml', 'alerts', 'softDeletes',
    'uiToast', 'db', 'autoSaveToLocalStorage', 'clearLocalStorageDraft', `
    ${cut(DATE, 'function withTimeout(')}
    ${cut(FIREBASE, 'async function writeWorkLogDay(')}
    ${/const normLine = .*/.exec(RECORDS)[0]}
    ${/let logLoadSeq = \d+;/.exec(WORKLOG)[0]}
    ${/const LOG_LOAD_CAP_MS = \d+;/.exec(WORKLOG)[0]}
    ${cut(WORKLOG, 'function clearLogForm()')}
    ${/const logLines = .*/.exec(WORKLOG)[0]}
    ${/const metaKey = .*/.exec(WORKLOG)[0]}
    ${cut(WORKLOG, 'function carryLineMeta(')}
    ${cut(WORKLOG, 'async function checkExistingLog()')}
    ${cut(WORKLOG, 'async function syncRecordsAfterEdit(')}
    ${cut(WORKLOG, 'async function saveWorkLog()')}
    return { checkExistingLog, saveWorkLog };`)(
    state, aptCol, (m) => alerts.push(m), noop, noop, noop, photos => upload(photos),
    { firestore: { FieldValue: { serverTimestamp: () => 'TS' } } }, noop,
    async (a) => { softDeletes.push(a); return 0; }, async () => ({ ok: true }), (o) => o,
    noop, noop, noop, noop, async () => {}, (s) => s, [], [], noop,
    { runTransaction: fn => fn({ get: ref => ref.get(), set: (ref, data) => ref.set(data), update: (ref, data) => ref.update(data) }) }, noop, noop);
globalThis.window.checkExistingLog = checkExistingLog;

const setRecordDate = new Function('state', 'todayStr', 'WEEKDAYS', 'renderRecordComplaintList',
    'updateRecordCounts', 'updateHyphenOverlay', `
    ${cut(RECORD, 'function setRecordDate(')}
    return setRecordDate;`)(
    state, () => '2026-08-27', ['일', '월', '화', '수', '목', '금', '토'], noop, noop, noop);

// ── 시나리오 ──────────────────────────────────────────────────────
const openDay = async (d) => {
    document.getElementById('logDate').value = d;
    await checkExistingLog();
};
let fails = 0;
const check = (cond, msg) => { console.log(`  ${cond ? 'OK  ' : 'FAIL'} ${msg}`); if (!cond) fails++; };

// ①-0 조회 없이 날짜만 옮기는 길(기기 초안 복구 — worklog.js 의 skipLogLoad). 여기선 checkExistingLog 의 칸 비우기가
//   안 돌아 record.js 의 '먼저 끊기' 하나뿐이다. 아래 ①만 재면 칸 비우기가 대신 막아 줘서 그 줄을 지워도 초록이 된다(12-25).
{
    reset(); DELAY = 0;
    await openDay('2026-08-26');
    setRecordDate('2026-08-27', { skipLogLoad: true });
    console.log('\n[①-0 조회 없이 날짜만 옮길 때]');
    check(state.editingLogId === null, '★8/26 문서를 놓는다 (record.js 의 먼저 끊기 단독)');
}

// ① 경합: 날짜를 넘긴 직후, 조회가 끝나기 전에 저장
{
    reset(); DELAY = 50;
    await openDay('2026-08-26');
    assert.strictEqual(state.editingLogId, A, '준비 실패: 8/26 문서를 안 잡았다');
    const pending = setRecordDate('2026-08-27');   // ★checkExistingLog 를 await 하지 않는다(원본 그대로)
    // ★①을 **직접** 잰다. 아래 결과만 보면 ②가 대신 막아 줘서 ①을 지워도 초록이 된다.
    const clearedAtOnce = state.editingLogId === null;
    document.getElementById('logContent').value = '전기 정기점검 층별 확인 시 업체 동행';
    await saveWorkLog();
    await sleep(80); void pending;
    console.log('\n[① 날짜 넘긴 직후, 조회 완료 전에 저장]');
    check(clearedAtOnce, '★날짜를 넘긴 즉시 editingLogId 가 끊긴다 (①의 본체)');
    check(!writes.some((w) => w.id === A), '★8/26 문서를 덮어쓰지 않는다');
    check(store[A].content === A_LINES.join('\n'), '8/26 내용 6줄 그대로');
    check(store[A].date === '2026-08-26', '8/26 날짜 그대로');
    check(!softDeletes.length, `★records 를 하나도 닫지 않는다 (닫은 것: ${softDeletes.length}건)`);
    check(!softDeletes.some((s) => s.date === '2026-08-27' && A_LINES.includes(s.text)),
        '★8/26 문장을 8/27 날짜로 닫지 않는다 (같은 문장 record 오폐기)');
}

// ② ①을 우회했을 때 — 편집 대상이 다른 날짜면 강등되는가
{
    reset(); DELAY = 0;
    await openDay('2026-08-26');
    document.getElementById('logDate').value = '2026-08-27';   // ①을 건너뛰고 날짜만 바꿔치기
    document.getElementById('logContent').value = '전기 정기점검 층별 확인 시 업체 동행';
    await saveWorkLog();
    console.log('\n[② ①이 뚫렸을 때 — 편집 대상 date != 폼 date]');
    check(!writes.some((w) => w.id === A), '★8/26 문서를 덮어쓰지 않는다 (신규 저장으로 강등)');
    check(store[A].content === A_LINES.join('\n'), '8/26 내용 6줄 그대로');
    check(store[B].content === '시설물 점검 결과 이상 없음\n209호 출입문 경첩 교체\n전기 정기점검 층별 확인 시 업체 동행',
        '새 입력만 폼 날짜 일지에 추가되고 기존 두 줄도 남는다');
    check(!writes.some((w) => w._new), '이미 그 날짜의 일지가 있으면 두 번째 문서를 만들지 않는다');
    check(!softDeletes.length, '★records 를 하나도 닫지 않는다');
}

// ③ 같은 날짜의 정상 수정은 예전처럼 동작해야 한다 (과잉 차단 방지)
{
    reset(); DELAY = 0;
    await openDay('2026-08-27');
    document.getElementById('logContent').value = '시설물 점검 결과 이상 없음\n209호 출입문 경첩 교체 완료';
    await saveWorkLog();
    console.log('\n[③ 같은 날짜 정상 수정 — 막지 않아야 한다]');
    check(writes.some((w) => w.id === B), '8/27 문서를 정상 update 한다');
    check(softDeletes.some((s) => s.date === '2026-08-27' && s.text === '209호 출입문 경첩 교체'),
        '지워진 줄의 record 는 정상적으로 닫는다');
    check(!softDeletes.some((s) => s.text === '시설물 점검 결과 이상 없음'), '안 바뀐 줄은 건드리지 않는다');
}

// ④ ③ 단독 — 문서 날짜는 맞는데 기준선(logLoadedDate)만 낡은 경우.
//    ①②가 안 걸리는 자리라 여기서만 ③이 드러난다.
{
    reset(); DELAY = 0;
    await openDay('2026-08-27');
    state.logLoadedDate = '2026-08-26';   // 기준선만 낡게 만든다 (문서 date 는 8/27 이라 ②는 안 걸림)
    document.getElementById('logContent').value = '완전히 다른 내용으로 교체';
    await saveWorkLog();
    console.log('');
    console.log('[④ ③ 단독 — 로드 날짜만 낡았을 때]');
    check(writes.some((w) => w.id === B), '문서 저장 자체는 막지 않는다');
    check(!softDeletes.length,
        `★기준선이 낡으면 records 동기화를 건너뛴다 (닫은 것: ${softDeletes.length}건)`);
}

// ⑤ 수기 입력의 사진 업로드 도중 웹·카톡이 같은 날에 추가한 기록.
{
    reset(); DELAY = 0;
    store[B].workPhotos = ['소장이 지울 옛 사진'];
    await openDay('2026-08-27');
    const content = store[B].content;
    document.getElementById('logContent').value = content + '\n수기 추가';
    state.currentWorkPhotos = ['수기로 추가한 사진'];
    upload = async photos => {
        store[B].content += '\n다른 세션에서 추가';
        store[B].workPhotos.push('카톡에서 추가한 사진');
        return photos;
    };
    await saveWorkLog();
    console.log('\n[⑤ 사진 업로드 중 다른 세션의 같은 날짜 저장]');
    check(store[B].content === content + '\n다른 세션에서 추가\n수기 추가', '두 세션의 줄을 모두 보존한다');
    check(JSON.stringify(store[B].workPhotos) === JSON.stringify(['수기로 추가한 사진', '카톡에서 추가한 사진']),
        '명시적으로 지운 사진만 빠지고 양쪽의 새 사진은 남는다');
    check(softDeletes.length === 0, '다른 세션 기록을 삭제 동기화하지 않는다');
}

console.log(fails ? `\n✗ ${fails}건 실패` : '\n✓ 전부 통과 — 날짜 어긋남에 옛 문서·옛 record 가 안전하다');
process.exit(fails ? 1 : 0);
