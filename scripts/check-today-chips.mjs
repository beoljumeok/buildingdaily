// '오늘 적기' 추천 입력 칩 자가검증 — node scripts/check-today-chips.mjs
// 확인하는 것: ① 상황 데이터 없으면 고정 칩만 ② 민원 있으면 그 호수가 들어간다
//              ③ 사용자 데이터(민원 제목·점검 이름)가 그대로 HTML로 새지 않는다
// 프레임워크 없음. todayChips.js 자체는 DOM/Firebase를 모듈 로드 시점에 만지지 않는다.
// ★다만 그것이 import 하는 utils/dom.js 가 로드 시점에 document 에 리스너를 건다(2756880, 사진 뷰어 좌우 키·스와이프).
//   Node 엔 document 가 없어 import 에서 죽으므로 addEventListener 만 흉내 낸다 — 검사하는 두 함수는 DOM 을 안 쓴다.
// ponytail: 흉내는 addEventListener 하나뿐. dom.js 최상위에 다른 DOM 호출이 생기면 여기서 다시 크게 죽는다
//   (조용히 통과하지는 않는다). 그때는 흉내를 늘리지 말고 check-today-empty.mjs 처럼 브라우저에서 돌릴 것.
import assert from 'node:assert/strict';
globalThis.document = { addEventListener() {} };
// 정적 import 는 끌어올려져 위 줄보다 먼저 평가되므로 동적 import 로 불러온다.
const { state } = await import('../public/js/store.js');
const { todayChipTexts, todayChipsHtml } = await import('../public/js/features/todayChips.js');

const FIXED = ['오늘 시설물 점검 다 정상이야', '관리원이랑 전기 검침 했어'];   // '업체 방문해서…'는 UX 검토로 제거(무엇을·어디서가 없어 증거값 0)
const dayStr = (delta) => {
    const d = new Date();
    d.setDate(d.getDate() + delta);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const setup = (complaints = [], safety = []) => { state.todayComplaints = complaints; state.todaySafety = safety; };

// ① 상황 데이터가 없으면 고정 칩만 — 빈 자리를 만들지 않는다
setup([], []);
assert.deepEqual(todayChipTexts(), FIXED, '민원·점검 없으면 고정 칩만 나와야 한다');

// ② 미해결 민원이 있으면 그 호수를 쓴 문장이 맨 앞에
setup([{ id: '1', title: '707호 붙박이장 결로로 벽면 확인 요청', status: '처리중' }], []);
let texts = todayChipTexts();
assert.equal(texts[0], '707호 다녀와서 조치했어', '민원의 호수가 칩 문구에 들어가야 한다');
assert.deepEqual(texts.slice(1), FIXED, '나머지는 고정 칩');
assert.ok(texts.length <= 4, '칩은 최대 4개');

// ②-b 호수를 못 읽는 민원뿐이면 그 칩은 생략(억지로 만들지 않음)
setup([{ id: '1', title: '옥상 방수 상태 확인 바람', status: '처리중' }], []);
assert.deepEqual(todayChipTexts(), FIXED, '호수가 없으면 민원 칩을 만들지 않는다');

// ②-c 법정점검은 코앞인 것만. 멀면 안 뜨고, 가까우면(기한 지난 것 포함) 뜬다
setup([], [{ name: '소방시설 자체점검', date: dayStr(60) }]);
assert.deepEqual(todayChipTexts(), FIXED, '두 달 뒤 점검은 오늘 적을 일이 아니다');
setup([], [{ name: '소방시설 자체점검', date: dayStr(3) }]);
assert.equal(todayChipTexts()[0], '소방시설 자체점검 업체에 일정 잡았어');
setup([], [{ name: '승강기 정기검사', date: dayStr(-5) }]);
assert.equal(todayChipTexts()[0], '승강기 정기검사 업체에 일정 잡았어', '기한 지난 점검도 대상');

// ②-e 이름이 긴 점검은 칩을 만들지 않는다(잘린 문장이 입력창에 들어가는 것 방지)
setup([], [{ name: '소방시설 자체점검(작동기능점검) 상반기', date: dayStr(1) }]);
assert.deepEqual(todayChipTexts(), FIXED, '이름이 길면 자르지 않고 생략한다');

// ②-d 민원 + 점검이 다 있어도 상한 4개를 넘지 않는다 (상황 칩이 앞)
setup([{ id: '1', title: '203호 주차 등록 요청', status: '처리중' }], [{ name: '전기안전점검', date: dayStr(1) }]);
texts = todayChipTexts();
assert.equal(texts.length, 4);
assert.deepEqual(texts.slice(0, 2), ['203호 다녀와서 조치했어', '전기안전점검 업체에 일정 잡았어']);

// ③ XSS — 점검 이름은 사용자 입력이고 칩 문구·data-text 양쪽에 들어간다.
//    ★페이로드는 SAFETY_NAME_MAX(14자) 안이어야 렌더 경로까지 도달한다. 길면 칩 자체가
//      생략돼 테스트가 조용히 무력화되므로 아래 두 개는 일부러 짧게 잡았다.
setup([], [{ name: '<img src=x>', date: dayStr(1) }]);
let markup = todayChipsHtml(todayChipTexts());
assert.ok(markup.includes('업체에 일정 잡았어'), '전제: 페이로드가 칩까지 도달해야 의미 있는 검사');
assert.ok(!markup.includes('<img'), '사용자 데이터의 태그가 raw HTML로 새면 안 된다');
assert.ok(markup.includes('&lt;img'), 'escape된 형태로는 남아 있어야 한다(문구 소실 아님)');

// ③-b 따옴표로 data-text 속성을 깨고 이벤트 핸들러를 붙이는 시도
setup([], [{ name: 'a" onerror="b', date: dayStr(1) }]);
markup = todayChipsHtml(todayChipTexts());
assert.ok(markup.includes('업체에 일정 잡았어'), '전제: 페이로드가 칩까지 도달해야 의미 있는 검사');
assert.ok(!/"\s*on\w+\s*=/.test(markup), '속성 경계를 깨고 on* 핸들러가 붙으면 안 된다');
assert.ok(markup.includes('&quot;'), '따옴표는 escape된 채로 들어가야 한다');

// ③-c 민원 경로는 제목 본문을 아예 쓰지 않는다 — 뽑아 쓰는 건 호수 숫자뿐
setup([{ id: '1', title: '<script>alert(1)</script> 302호 누수', status: '처리중' }], []);
markup = todayChipsHtml(todayChipTexts());
assert.ok(markup.includes('302호 다녀와서 조치했어'), '호수는 읽어야 한다');
assert.ok(!markup.includes('alert'), '민원 제목 본문은 칩 문구에 들어가지 않는다');

// ③-d 칩이 없으면 빈 문자열 (빈 껍데기 줄 방지)
assert.equal(todayChipsHtml([]), '');

console.log('check-today-chips: 전부 통과');
