/**
 * functions/elevator-parse.js — syncElevatorCheckups의 순수 판정 로직만 분리.
 * firebase 의존이 없어 `node scripts/check-elevator-sync.mjs`로 단독 검증된다.
 * (여기 로직이 틀리면 소장 화면에 엉뚱한 날짜가 뜨거나, 눌러둔 완료가 되살아난다)
 */

/** YYYYMMDD → YYYY-MM-DD. legalCheckups.date 포맷과 diffFromToday(new Date) 파싱에 맞춘다. */
function ymd(s) {
  return /^\d{8}$/.test(s || "") ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : "";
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

module.exports = { ymd, readEnvelope, pickExpiry, shouldWrite };
