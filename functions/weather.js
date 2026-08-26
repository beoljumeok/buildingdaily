/**
 * functions/weather.js — 기상청 ASOS 일자료 프록시 `getWeather`
 *
 * 왜 있나: 일지에 그날 날씨를 남기기 위함.
 *  - 누수·동파·정전은 기상과 직결된다. 보험 청구에서 "그날 폭우였다"가 인과관계다.
 *    실제 사례(모델 v3 §6 D군): 세대 누수 → 보험사가 업무일지 요구.
 *  - data.go.kr 키는 Secret Manager에만 있으므로 클라이언트가 직접 못 부른다 → 서버 경유.
 *
 * 계약: POST { date: 'YYYY-MM-DD' } → { weather: {summary, ta, taMin, taMax, rn, stn} | null }
 * 인증: Firebase ID 토큰 + aptId claim (geminiText와 동일)
 *
 * ⚠ 못 받아오면 null을 준다. 추측으로 채우지 않는다 — 증빙 문서라 추정이 들어가면 증거력이 무너진다.
 */
const { onRequest } = require("firebase-functions/https");
const { onSchedule } = require("firebase-functions/scheduler");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");

const dataGoKey = defineSecret("DATA_GO_KEY");

const BASE = "http://apis.data.go.kr/1360000/AsosDalyInfoService/getWthrDataList";
const ALLOWED_ORIGINS = new Set([
  "https://buildingdaily-app.web.app",
  "https://buildingdaily-app.firebaseapp.com",
  "https://buildingdaily.co.kr",
  "https://www.buildingdaily.co.kr",
  "http://localhost:5000",
  "http://localhost:5599",
]);

// ponytail: 현장 → ASOS 관측지점 매핑. 설정 문서에 없으면 이 표를 본다.
//   상한: 신규 현장마다 한 줄이 필요하다. 현장이 늘면 '주소 → 최근접 지점 자동 매핑'으로 승격할 것.
//   ASOS는 전국 100여 지점뿐이라 시·군 단위로 딱 떨어지지 않는다(예: 지점이 없는 시는 가까운 시의 것을 쓴다).
//   AWS(510지점)가 더 촘촘하지만 과거 일자료 OpenAPI가 없어 자동화가 불가능하다(2026-08-07 확인).
const DEFAULT_STN = { "sample-site-1": "108" };   // 108 = 서울

// data.go.kr은 인코딩/디코딩 두 형태를 준다. URLSearchParams가 다시 인코딩하므로 여기서는 디코딩 형태가 맞다.
// 인코딩 키를 그대로 넣으면 %2F가 %252F가 되어 SERVICE_KEY_IS_NOT_REGISTERED가 뜬다 —
// "신청이 안 됐나?"로 오진하기 딱 좋은 메시지다(2026-08-07 실측, 신청도 키도 멀쩡했다).
function normalizeKey(raw) {
  const k = String(raw || "").trim();
  return /%[0-9A-Fa-f]{2}/.test(k) ? decodeURIComponent(k) : k;
}

// 강수 0인 날은 sumRn이 "0"이 아니라 빈 문자열로 온다. 그대로 넘기면 서식에 빈칸이 찍힌다.
const num = (v) => {
  const t = String(v ?? "").trim();
  // ★빈 값은 0이 아니라 '없음'이다. Number("") 는 NaN 이 아니라 0 을 준다 —
  //   그래서 기상청이 기온을 빈 문자열로 주면 화면에 "0℃" 가 찍혔다(2026-08-26 실사용 신고:
  //   "어제 온도가 0도가 나오네"). 8월에 0℃ 는 명백히 거짓인데 형식은 멀쩡해서 안 걸렸다.
  //   강수(rn)만 호출부에서 `?? 0` 으로 '비 안 옴'을 명시한다 — 거기서만 빈 값 = 0 이 맞다.
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

function summarize(rn, ddMes) {
  if (ddMes !== null && ddMes > 0) return `눈 ${ddMes}cm`;
  if (rn === null || rn === 0) return "맑음/흐림";   // 강수 없음. 하늘 상태는 일자료에 없다
  if (rn >= 80) return `폭우 ${rn}mm`;
  if (rn >= 20) return `비 ${rn}mm`;
  return `비 ${rn}mm`;
}

// ASOS 일자료 한 건. 못 받으면 null — 추측으로 채우지 않는다(증빙 문서라 추정이 들어가면 증거력이 무너진다).
// getWeather(요청)와 backfillWeather(매일 자동)가 공유한다.
async function fetchAsos(rawKey, stn, date) {
  const q = new URLSearchParams({
    serviceKey: normalizeKey(rawKey),
    dataType: "JSON", dataCd: "ASOS", dateCd: "DAY",
    startDt: date.replace(/-/g, ""), endDt: date.replace(/-/g, ""),
    stnIds: stn, numOfRows: "1", pageNo: "1",
  });
  const r = await fetch(`${BASE}?${q}`, { signal: AbortSignal.timeout(15000) });
  const text = await r.text();
  // 에러는 XML 또는 OpenAPI_ServiceResponse JSON으로 온다 — 둘 다 여기서 걸러진다
  if (!text.trim().startsWith("{")) throw new Error("non-json: " + text.slice(0, 120));
  const j = JSON.parse(text);
  if (j.OpenAPI_ServiceResponse) throw new Error(JSON.stringify(j).slice(0, 160));
  const item = j?.response?.body?.items?.item?.[0];
  if (!item) return null;                          // 당일 자료는 아직 확정 전일 수 있다

  const rn = num(item.sumRn) ?? 0;                 // 빈 문자열 = 강수 없음
  const ddMes = num(item.ddMes);
  return {
    summary: summarize(rn, ddMes),
    ta: num(item.avgTa), taMin: num(item.minTa), taMax: num(item.maxTa),
    rn, stn,
  };
}

// 현장 → ASOS 관측지점. 설정 문서 우선, 없으면 기본표. 둘 다 없으면 날씨를 붙이지 않는다.
async function resolveStn(aptId) {
  let stn = DEFAULT_STN[aptId] || null;
  try {
    const snap = await admin.firestore().doc(`apartments/${aptId}/settings/stdlog`).get();
    if (snap.exists && snap.get("asosStn")) stn = String(snap.get("asosStn"));
  } catch (e) { console.error("관측지점 설정 읽기 실패:", aptId, e); }
  return stn;
}

exports.getWeather = onRequest({ secrets: [dataGoKey], timeoutSeconds: 30, memory: "256MiB" }, async (req, res) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.set("Access-Control-Allow-Methods", "POST");
  }
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  let aptId;
  try {
    const idToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const decoded = await admin.auth().verifyIdToken(idToken, true);
    if (!decoded.aptId) return res.status(403).json({ error: "권한이 없습니다." });
    aptId = decoded.aptId;
  } catch (e) {
    return res.status(401).json({ error: "로그인이 만료되었습니다. 새로고침 후 다시 로그인해 주세요." });
  }

  const date = String(req.body?.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "날짜 형식이 올바르지 않습니다." });

  const stn = await resolveStn(aptId);
  if (!stn) return res.json({ weather: null });

  try {
    return res.json({ weather: await fetchAsos(dataGoKey.value(), stn, date) });
  } catch (e) {
    // 날씨를 못 받아도 일지는 살아야 한다 — 무중단 원칙(§4.11). 화면은 빈칸으로 둔다.
    console.error("getWeather error:", e);
    return res.json({ weather: null });
  }
});

// ── 매일 자동 기록 ────────────────────────────────────────────────────────
// 왜: 예전엔 소장이 표준 관리일지를 '열어야' 날씨가 붙었다. 그래서 주말·공휴일·
//   담당자 부재일이 통째로 비었다. 증빙 문서에 "그날 비가 왔다"가 없으면
//   보험·분쟁에서 인과를 세울 수 없다 — 사람이 열었는지와 무관해야 한다.
// 언제: 매일 07:00 KST. ASOS 일자료는 익일 새벽에 확정되므로 전날치부터 받는다.
// 몇 일치: 최근 LOOKBACK_DAYS 중 '비어 있는 날'만. 한 번 실패해도 다음 날 스스로 메운다.
//   (별도 백필 도구를 두지 않는 이유 — 같은 코드가 복구도 겸한다)
// 어디에: apartments/{aptId}/weatherLog/{YYYY-MM-DD}. ★workLogs 에 넣지 않는다 —
//   내용 없는 일지 문서가 매일 생기면 '마지막 기록일' 같은 집계가 오염되고,
//   본사 관제뷰의 "N일째 기록 없음" 판정이 영구히 무력해진다.
const LOOKBACK_DAYS = 7;
// 저장본 형식 판. 읽는 규칙이 바뀌면 올린다 — 백필이 낡은 판을 다시 받아 스스로 고친다.
//   2 = 빈 값을 0 으로 읽던 버그를 고친 뒤(2026-08-26).
const WEATHER_V = 2;

// 백필 대상 날짜 — KST 기준 '어제'부터 거슬러 N일. 순수 함수라 검사에서 고정 시각으로 재현한다.
// ★UTC로 계산하면 안 된다: 07시 실행은 UTC로 전날 22시라 하루가 통째로 밀린다.
function lookbackDates(nowMs = Date.now(), days = LOOKBACK_DAYS) {
  const kstNow = new Date(nowMs + 9 * 3600000);
  const out = [];
  for (let i = 1; i <= days; i++) {
    out.push(new Date(kstNow.getTime() - i * 86400000).toISOString().slice(0, 10));
  }
  return out;
}
exports._lookbackDates = lookbackDates;   // 검사 전용. index.js가 이름으로만 내보내므로 배포되지 않는다

exports.backfillWeather = onSchedule({
  schedule: "0 7 * * *",
  timeZone: "Asia/Seoul",
  secrets: [dataGoKey],
  timeoutSeconds: 540,
  memory: "256MiB",
}, async () => {
  const db = admin.firestore();
  const key = dataGoKey.value();

  const dates = lookbackDates();

  const apts = await db.collection("apartments").get();
  let filled = 0, already = 0, noData = 0;
  const noStn = [];

  for (const a of apts.docs) {
    const aptId = a.id;
    const stn = await resolveStn(aptId);
    if (!stn) { noStn.push(aptId); continue; }   // 관측지점 미매핑 — 조용히 넘기지 말고 로그로 남긴다

    for (const date of dates) {
      const ref = db.doc(`apartments/${aptId}/weatherLog/${date}`);
      const snap = await ref.get();
      // ★v 가 낡은 문서는 다시 받는다 — 빈 값을 0으로 읽던 시절에 저장된 "0℃" 를 스스로 고친다.
      //   한 번 고쳐지면 v:2 가 찍혀 다음부터는 건너뛴다(재조회가 영원히 반복되지 않는다).
      if (snap.exists && snap.get("v") === WEATHER_V) { already++; continue; }

      let w = null;
      try {
        w = await fetchAsos(key, stn, date);
      } catch (e) {
        console.error(`[backfillWeather] ${aptId} ${date} 실패:`, e.message);
        continue;                                 // 한 날짜 실패가 나머지를 막지 않는다
      }
      if (!w) { noData++; continue; }             // 자료 없음 — 추측으로 채우지 않는다

      await ref.set({ ...w, date, v: WEATHER_V, fetchedAt: admin.firestore.FieldValue.serverTimestamp() });
      filled++;
    }
  }

  console.log(`[backfillWeather] 채움 ${filled} · 이미있음 ${already} · 자료없음 ${noData}` +
    (noStn.length ? ` · 관측지점 미매핑 ${noStn.length}곳: ${noStn.join(", ")}` : ""));
});
