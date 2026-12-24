// toDraft 의 날짜 판정 회귀 검사 — 2026-09-10 실사용 신고("10일부로"가 7월 10일이 됨)
// 실행: node scripts/check-draft-date.mjs
//
// ★사본을 두지 않는다. today.js 원문에서 toDraft 를 그대로 잘라 돌린다 —
//   베껴 두면 저쪽을 고쳤을 때 이쪽이 낡은 채로 초록불을 켠다(운영 가이드 §8-4).
// ★머테이션도 같이 잰다. 가드를 옛 규칙으로 되돌렸을 때 이 검사가 실제로 빨개지는지
//   확인하지 않으면, 통과가 '막고 있다'는 뜻인지 '아무것도 안 재고 있다'는 뜻인지 모른다.
import assert from 'node:assert';
import { readTodaySrc } from './lib/today-src.mjs';

const src = readTodaySrc();   // 이 저장소는 CRLF — 아래 정규식에 \r? 필수

// today.js 의 inputOffset · toDraft 를 통째로 잘라 온다. 참조하는 것은 전부 인자로 넣어 준다.
function sliceFn(text, name) {
    const m = text.match(new RegExp(`\\nfunction ${name}\\([^)]*\\) \\{\\r?\\n[\\s\\S]*?\\r?\\n\\}`));
    if (!m) throw new Error(`today.js 에서 ${name} 을 못 찾음 — 코드 구조가 바뀌었는지 확인`);
    return m[0];
}
// toDraft 가 부르는 설비 분류(12-18)도 원문 그대로 — 가짜를 넣으면 낱말표가 바뀌어도 모른다
function sliceConst(text, name) {
    const m = text.match(new RegExp(`\\nconst ${name} = \\[[\\s\\S]*?\\];\\r?\\n`));
    if (!m) throw new Error(`today 원문에서 ${name} 을 못 찾음`);
    return m[0];
}
function sliceToDraft(text) {
    const body = `${sliceConst(text, 'STD_FACILITIES')}${sliceConst(text, 'FACILITY_ALIAS')}${sliceFn(text, 'lineFacility')}
${sliceFn(text, 'textDates')}
${sliceFn(text, 'inputOffset')}\n${sliceFn(text, 'toDraft')}\nreturn toDraft(x, rawInput, inputId);`;
    // eslint-disable-next-line no-new-func
    return new Function('getTodayStr', 'diffFromToday', 'shiftDateStr', 'x', 'rawInput', 'inputId', body);
}

const pad2 = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

// 고정 기준일로 돌린다 — '오늘'에 따라 결과가 흔들리면 검사가 아니다.
function runner(body, todayStr) {
    const getTodayStr = () => todayStr;
    const diffFromToday = (s) => Math.round((new Date(s) - new Date(todayStr)) / 86400000);
    const shiftDateStr = (s, delta) => {
        const [y, m, d] = s.split('-').map(Number);
        return iso(new Date(y, m - 1, d + delta));
    };
    return (x, rawInput) => body(getTodayStr, diffFromToday, shiftDateStr, x, rawInput, null).date;
}

const TODAY = '2026-09-10';   // 신고가 들어온 날
const dateOf = runner(sliceToDraft(src), TODAY);

// 신고된 입력의 꼴. 소장은 "어제" 로 시작하는 한 덩어리를 쳤고 6번째 항목에 "10일부로" 가 있었다.
// 모델은 원문에 있지도 않은 7월을 붙였다 — 프롬프트 예시("7월 10일")를 베낀 것이다.
const 실사고 = '901호 월주차 1대 이사로 10일부로 취소요청함';
assert.equal(
    dateOf({ summary: 'x', dateISO: '2026-07-10', dateOffset: -1 }, 실사고), '2026-09-09',
    '① 원문에 없는 달을 그대로 받았다 — 두 달 전 남의 일지에 줄이 들어간다');

// 원문이 달을 말했으면 받는다. 이걸 막으면 "7월 10일 방수공사" 를 적을 길이 없어진다.
assert.equal(
    dateOf({ summary: 'x', dateISO: '2026-07-10', dateOffset: 0 }, '7월 10일 옥상 방수공사 함'), '2026-07-10',
    '② 원문이 밝힌 달까지 거부하면 과거 일지를 못 적는다');
assert.equal(
    dateOf({ summary: 'x', dateISO: '2026-09-03', dateOffset: 0 }, '09월 3일 소방점검'), '2026-09-03',
    '②-1 0 붙은 "09월" 표기를 놓쳤다');

// 모델이 "어제" 를 dateOffset 대신 dateISO 로 주는 꼴 — 사흘 이내라 그대로 받는다.
// ★이걸 같이 막으면 가드가 멀쩡한 어제 기록을 오늘로 끌어와 조용히 하루를 틀리게 만든다.
assert.equal(
    dateOf({ summary: 'x', dateISO: '2026-09-09', dateOffset: 0 }, '어제 순찰 돌았어'), '2026-09-09',
    '③ 사흘 이내 절대날짜까지 거부했다 — 어제 기록이 오늘로 밀린다');

// 앞으로 오는 날짜는 예나 지금이나 안 받는다(일지는 지나간 일의 증빙이다).
assert.equal(
    dateOf({ summary: 'x', dateISO: '2026-09-15', dateOffset: 0 }, '9월 15일 공사 예정'), TODAY,
    '④ 미래 날짜가 통과했다');

// dateISO 가 아예 없으면 예전 그대로 dateOffset 만 본다.
assert.equal(dateOf({ summary: 'x', dateISO: null, dateOffset: -2 }, '그저께 순찰'), '2026-09-08', '⑤ dateOffset 경로가 깨졌다');
assert.equal(dateOf({ summary: 'x', dateOffset: 0 }, '오늘 순찰'), TODAY, '⑥ 오늘 경로가 깨졌다');

// ── 한 입력 = 한 날짜 (이어짐) ────────────────────────────────────────────
// 모델은 "어제 A / B / C …" 에서 첫 항목만 -1 을 주고 나머지를 0 으로 흘린다(3회 연속 실측).
// 그래서 모델이 0 을 줘도 입력이 '어제' 하나만 말했으면 전부 어제다.
const 여섯줄 = `어제 오전 시설물 점검시 이상없음\n관리단 회장님과 견적서건 보고\n박 주임 민방위 훈련\n학원 주차요금 안내\n주차장 차단기 고장 문의\n${실사고}`;
for (const off of [0, -1]) {
    assert.equal(dateOf({ summary: 'x', dateOffset: off }, 여섯줄), '2026-09-09',
        `⑦ 모델이 dateOffset ${off} 을 줬다고 뒤 항목이 오늘로 흩어졌다`);
}
// 맨 끝에 써도 같다 — 소장은 앞에도 뒤에도 쓴다(2026-09-10 신고).
assert.equal(dateOf({ summary: 'x', dateOffset: 0 }, '순찰 돌고 형광등 갈았음 다 어제 일임'), '2026-09-09', '⑧ 끝에 쓴 날짜를 못 봤다');
assert.equal(dateOf({ summary: 'x', dateOffset: 0 }, '그저께 배수로 청소'), '2026-09-08', '⑨ 그저께를 못 봤다');
// ★섞인 입력에는 비켜선다. 여기서 못 박으면 '오늘' 건까지 어제로 끌고 간다.
assert.equal(dateOf({ summary: 'x', dateOffset: 0 }, '어제 순찰했고 오늘 형광등 갈았음'), TODAY, '⑩ 날짜가 섞였는데 한쪽으로 못 박았다');
assert.equal(dateOf({ summary: 'x', dateOffset: 0 }, '어제랑 그저께 이틀치 정리함'), TODAY, '⑪ 상대 날짜가 둘인데 한쪽으로 못 박았다');
// 월을 밝힌 날짜가 있으면 항목별 판단이 맞다 — 못 박지 않는다.
assert.equal(dateOf({ summary: 'x', dateISO: '2026-07-10', dateOffset: 0 }, '어제 정리하다 보니 7월 10일 방수공사 건'), '2026-07-10', '⑫ 월을 밝힌 날짜를 이어짐이 덮었다');

// ── 2026-12-02 · QA 501호: 원문이 밝힌 날짜('11/27'·'4일 전'·'지난주 목요일') ───────────
// 기준 = 12월 1일(화). 모델이 날짜를 맞게 줘도(iso) 비워도(null) 원문대로 가야 한다.
// ★반대 방향도 같이 잰다 — 12-01 배포는 '2.2kW'를 2월 2일로, 둘째 줄 '28일'을 27일로 묶었다.
const Q = '2026-12-01';
const qOf = runner(sliceToDraft(src), Q);
const QA = [
    ['11/27 발생한 건수인데 501호 화분 민원', null, 0, '2026-11-27'],
    ['11/27 발생한 건수인데 501호 화분 민원', '2026-11-27', -4, '2026-11-27'],
    ['지난주 목요일 501호 화분 민원', null, 0, '2026-11-26'],
    ['지난주 목요일 501호 화분 민원', '2026-11-26', -5, '2026-11-26'],
    ['저번주 금요일 501호 화분 민원', '2026-11-27', -4, '2026-11-27'],
    ['4일 전 501호 화분 민원', '2026-11-27', -4, '2026-11-27'],
    ['4일전에 501호 화분 민원', null, 0, '2026-11-27'],
    ['나흘 전 501호 화분 민원', null, -4, '2026-11-27'],
    ['어제 501호 화분 민원', null, 0, '2026-11-30'],
    ['그저께 501호 화분 민원', null, 0, '2026-11-29'],
    ['11월 27일 501호 화분 민원', null, 0, '2026-11-27'],
    ['11월 27일 501호 화분 민원', '2026-11-27', 0, '2026-11-27'],
    ['2026-11-27 발생한 501호 화분 민원', '2026-11-27', 0, '2026-11-27'],
    ['2.2kW 급수펌프 교체', null, 0, Q],
    ['2.2kW 급수펌프 교체', '2026-02-02', 0, Q],
    ['부품 3.5만 원 결제', null, 0, Q],
    ['부품 3.5만 원 결제', '2026-03-05', 0, Q],
    ['1-2라인 점검 완료', null, 0, Q],
    ['1-2라인 점검 완료', '2026-01-02', 0, Q],
    ['3일 전기 점검 완료', null, 0, Q],                 // '전기'는 '전'이 아니다
    ['12/5 단수 공사 예정', null, 0, Q],                // 앞으로 올 날은 일지 날짜가 아니다
    ['3/4 정도 진행', null, 0, Q],                      // 석 달 넘게 지난 날은 원문만으로 안 받는다
    ['901호 정기차량 10일부로 취소요청함', null, 0, Q], // 'D일'만 쓴 효력일(2026-09-10 사고)
];
for (const [raw, iso, off, want] of QA) {
    assert.equal(qOf({ summary: 'x', dateISO: iso, dateOffset: off }, raw), want, `QA "${raw}" (모델 ${iso}/${off})`);
}
// 'D일에 …했어' — 지난 일은 그 날짜다(대표 12-02). 효력일('부로'·'까지')·예정은 안 읽는다.
const D15 = runner(sliceToDraft(src), '2026-12-15'), D01 = qOf, D0909 = runner(sliceToDraft(src), '2026-09-09');
const DAYS = [
    [D15, '10일에 옥상 배수구 청소했어', null, '2026-12-10'],
    [D15, '10일에 옥상 배수구 청소했어', '2026-12-10', '2026-12-10'],
    [D15, '10일날 501호 민원 받았어', null, '2026-12-10'],
    [D15, '901호 정기차량 10일부로 취소요청함', null, '2026-12-15'],
    [D15, '10일까지 서류 제출', null, '2026-12-15'],
    [D15, '20일에 단수 공사 예정', null, '2026-12-15'],
    [D15, '10일에 승강기 점검 예정이었는데 오늘 함', null, '2026-12-15'],
    [D01, '28일에 501호 민원 받음', null, '2026-11-28'],     // 오늘보다 뒤 = 지난달
    [D01, '31일에 순찰함', null, '2026-12-01'],              // 11월 31일은 없다
    [D0909, '10일에 해지요청 들어옴', null, '2026-09-09'],   // 지난달 10일은 2주 밖 — 8/10 로 끌고 가지 않는다
];
for (const [f, raw, iso, want] of DAYS) assert.equal(f({ summary: 'x', dateISO: iso, dateOffset: 0 }, raw), want, `D일 "${raw}" (모델 ${iso})`);
const 두날 = '10일에 순찰하고 12일에 소방점검함';
assert.equal(D15({ summary: 'x', dateISO: '2026-12-12', dateOffset: 0 }, 두날), '2026-12-12', 'D일 둘 — 모델 날짜 확인');
assert.equal(D15({ summary: 'x', dateISO: null, dateOffset: 0 }, 두날), '2026-12-15', 'D일 둘 — 한쪽으로 못 박았다');
const 이틀줄 = `11/27 501호 민원${String.fromCharCode(10)}28일에 순찰`;
assert.equal(qOf({ summary: 'x', dateISO: '2026-11-28', dateOffset: 0 }, 이틀줄), '2026-11-28', 'D일 — 둘째 줄 28일에');
// 여러 건 — 한 줄의 날짜를 다른 줄로 번지게 하지 않는다.
const 두줄 = '11/27 501호 화분 민원\n28일 순찰';
assert.equal(qOf({ summary: 'x', dateISO: '2026-11-27', dateOffset: 0 }, 두줄), '2026-11-27', 'QA 두 줄 첫 건');
assert.notEqual(qOf({ summary: 'x', dateISO: '2026-11-28', dateOffset: 0 }, 두줄), '2026-11-27', 'QA 둘째 줄 28일이 27일로 묶였다');
const 예정 = '11/27 501호 민원 접수, 내일 방문 예정';
assert.equal(qOf({ summary: 'x', dateISO: '2026-11-27', dateOffset: 0 }, 예정), '2026-11-27', 'QA 접수일');
assert.equal(qOf({ summary: 'x', dateISO: null, dateOffset: 0 }, 예정), Q, 'QA 방문 예정이 접수일로 묶였다');
const 섞임 = '어제 순찰하고 4일 전 501호 민원 받은 거 정리';
assert.equal(qOf({ summary: 'x', dateISO: null, dateOffset: -4 }, 섞임), '2026-11-27', 'QA 섞임 — 4일 전 건');
assert.equal(qOf({ summary: 'x', dateISO: null, dateOffset: -1 }, 섞임), '2026-11-30', 'QA 섞임 — 어제 건이 4일 전으로 끌려갔다');
// 머테이션 — 새 두 길을 하나씩 빼면 실제로 빨개지는가.
const 원문하나없음 = src.replace(/\n\s*else if \(only\) date = only;/, '');
assert.notEqual(원문하나없음, src, '머테이션3이 아무것도 못 바꿨다');
assert.notEqual(runner(sliceToDraft(원문하나없음), Q)({ summary: 'x', dateISO: null, dateOffset: 0 }, '11/27 발생한 501호 민원'), '2026-11-27',
    '머테이션3(원문 하나뿐인 날짜 무시)이 안 잡혔다');
const 확인없음 = src.replace('seen.dates.includes(iso) || ', '');
assert.notEqual(확인없음, src, '머테이션4가 아무것도 못 바꿨다');
assert.notEqual(runner(sliceToDraft(확인없음), Q)({ summary: 'x', dateISO: '2026-11-26', dateOffset: 0 }, '어제랑 지난주 목요일 건 정리'), '2026-11-26',
    '머테이션4(모델 날짜를 원문으로 확인 안 함)가 안 잡혔다');

// ── 머테이션: 가드를 옛 규칙으로 되돌리면 ①이 실제로 빨개지는가 ──────────────
// 옛 규칙 = "형식만 맞고 과거이면 무조건 받는다". 이걸로 실사고가 재현되지 않으면
// 위 통과는 가드 덕분이 아니라 우연이다.
const 옛규칙 = src.replace(
    /const iso = [\s\S]*?console\.warn\('지어낸 날짜로 보여 무시함:'[^\n]*\n/,
    "const iso = String(x.dateISO || '');\n"
    + '    if (/^\\d{4}-\\d{2}-\\d{2}$/.test(iso) && diffFromToday(iso) <= 0) date = iso;\n'
    + '    else if (x.dateOffset === -1 || x.dateOffset === -2) date = shiftDateStr(date, x.dateOffset);\n');
assert.notEqual(옛규칙, src, '머테이션이 아무것도 못 바꿨다 — 가드 블록을 못 찾은 것이다');
assert.equal(
    runner(sliceToDraft(옛규칙), TODAY)({ summary: 'x', dateISO: '2026-07-10', dateOffset: -1 }, 실사고),
    '2026-07-10',
    '머테이션이 실사고를 재현하지 못했다 — 이 검사는 가드를 재고 있지 않다');

// 머테이션 2 — 이어짐을 못 박는 줄을 빼면 ⑦이 실제로 빨개지는가.
// (프롬프트만 믿던 시절이 정확히 이 상태였고, 그때 뒤 항목이 오늘로 흩어졌다)
const 이어짐없음 = src.replace(/\n\s*const forced = inputOffset\(raw[^)]*\);\r?\n\s*if \(forced !== null\)[^\n]*\n\s*else if/, '\n    if');
assert.notEqual(이어짐없음, src, '머테이션2가 아무것도 못 바꿨다 — forced 블록을 못 찾은 것이다');
assert.equal(
    runner(sliceToDraft(이어짐없음), TODAY)({ summary: 'x', dateOffset: 0 }, 여섯줄), TODAY,
    '머테이션2가 흩어짐을 재현하지 못했다 — ⑦은 이어짐을 재고 있지 않다');

// ── 프롬프트 쪽 한 짝도 같이 지킨다 (§9 '한 쌍') ────────────────────────────
// 가드는 마지막 자일 뿐이고, 애초에 안 새게 하는 건 기준일이다. 둘 중 하나만 남으면
// 다음 사람이 "왜 이런 게 있지" 하고 나머지 하나를 지운다.
assert.ok(/기준일은 \$\{today\}/.test(src), '프롬프트에서 기준일(${today})이 사라졌다 — 모델이 날짜를 셀 근거가 없어진다');
assert.ok(/const today = /.test(src), '${today} 를 채우는 코드가 없다 — 모델에 리터럴이 그대로 간다');
assert.ok(!/dateISO에 "20\d\d-\d\d-\d\d" 형식/.test(src), '프롬프트에 구체 날짜 예시가 돌아왔다 — 모델이 그 달을 베낀다');

console.log(`check-draft-date OK (본검사 13 · QA ${QA.length + 6} · D일 ${DAYS.length + 3} · 머테이션 4 · 한 쌍 3)`);
