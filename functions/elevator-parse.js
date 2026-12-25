/**
 * functions/elevator-parse.js — syncElevatorCheckups의 순수 판정 로직만 분리.
 * firebase 의존이 없어 `node scripts/check-elevator-sync.mjs`로 단독 검증된다.
 * (여기 로직이 틀리면 소장 화면에 엉뚱한 날짜가 뜨거나, 눌러둔 완료가 되살아난다)
 */

/** YYYYMMDD → YYYY-MM-DD. legalCheckups.date 포맷과 diffFromToday(new Date) 파싱에 맞춘다.
 *  ★공단은 JSON 에서 applcEnDt 를 **숫자**(20270215)로 준다(2026-11-10 실측). 문자열로 가정하고
 *    .slice 를 부르면 TypeError 로 함수 전체가 500 이 된다 — 먼저 문자열로 바꾼다. */
function ymd(v) {
  const s = String(v ?? "");
  return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : "";
}

/**
 * 공공데이터포털 응답 해석. 429·키오류가 **정상 JSON 봉투**로 오는 게 핵심 함정이라
 * items가 비었다고 "데이터 없음"으로 단정하면 안 된다.
 * @returns {{items?:object[], fatal?:string, retry?:string}}
 */
function readEnvelope(json) {
  const env = json?.OpenAPI_ServiceResponse?.cmmMsgHeader;
  if (env) {
    const msg = env.errMsg || "unknown";
    // 키 미등록·접근거부는 재시도해도 같다 → 즉시 포기. 초당제한 등은 재시도 대상.
    return /NOT_REGISTERED|SERVICE_ACCESS_DENIED/.test(msg) ? { fatal: msg } : { retry: msg };
  }
  const raw = json?.response?.body?.items?.item ?? [];
  return { items: (Array.isArray(raw) ? raw : [raw]).filter(Boolean) };
}

/** 만료일이 유효한 첫 건. 여러 건이면 가장 이른 만료일(먼저 닥치는 기한)을 고른다. */
function pickExpiry(items) {
  const dated = (items || []).map((x) => ({ date: ymd(x?.applcEnDt), vendor: String(x?.companyNm || "").slice(0, 40) }))
    .filter((x) => x.date)
    .sort((a, b) => a.date.localeCompare(b.date));
  return dated[0] || null;
}

/**
 * 쓸지 말지. 만료일이 그대로면 건드리지 않는다 —
 * 소장이 눌러둔 completed:true를 매 동기화마다 false로 되살리면 알림이 영원히 안 꺼진다.
 */
function shouldWrite(before, date) {
  return !before || before.date !== date;
}

const API = "https://apis.data.go.kr/B553664/ElevatorInspctExpService/getInspctExpV1";

// data.go.kr 키는 '인코딩'(…%2F…)·'디코딩'(…/…) 두 형태다. 운영 DATA_GO_KEY 는 인코딩 키라
// 그대로 encodeURIComponent 하면 %2F 가 %252F 가 되어 SERVICE_KEY_IS_NOT_REGISTERED_ERROR 가 뜬다 —
// 활용신청 누락과 같은 메시지라 오진하기 딱 좋다(weather.js 2026-08-07 · 승강기 2026-11-09 실측).
// market.js(사업장 분석)도 여기 것을 쓴다. weather.js 에는 같은 두 줄이 따로 있다(돌아가는 코드라 그대로 둠).
function normalizeKey(raw) {
  const k = String(raw || "").trim();
  return /%[0-9A-Fa-f]{2}/.test(k) ? decodeURIComponent(k) : k;
}

/** 검사유효만료 조회 URL. 키는 정규화한 뒤 정확히 한 번만 인코딩한다. */
function expiryUrl(key, no) {
  return `${API}?serviceKey=${encodeURIComponent(normalizeKey(key))}&_type=json&pageNo=1&numOfRows=10`
    + `&elevator_no=${encodeURIComponent(no)}`;
}

module.exports = { ymd, readEnvelope, pickExpiry, shouldWrite, expiryUrl, normalizeKey };
