/**
 * 사업장 분석(주변 시장) — 본사 청사진 §5-4 · 2026-12-25
 * 지번 주소 하나로 공공자료 세 가지를 모아 준다: 건축물대장(표제부) · 반경 500m 상가 업종 · 같은 동 상업용 매매 12개월.
 *
 * - DB 를 읽지도 쓰지도 않는다. 주소도 저장하지 않는다(현장 자료가 아니라 공개 자료라 소속 확인 대신 본사 계정인지만 본다).
 * - 칸마다 따로 실패한다 — 한 곳이 죽어도 나머지는 나간다. 못 받은 칸은 error 문구만(없는 값을 0 으로 채우지 않는다).
 * - ★이 건물의 임대료·공실률은 공공자료에 없다 → 만들지 않는다.
 * - ★포털 오류에는 serviceKey 가 든 주소가 섞일 수 있다 → 로그·응답에 원문을 넘기지 않는다.
 * 검사: node scripts/check-market.mjs (가짜 응답) · node scripts/check-market-live.mjs (실제 포털 · DATA_GO_KEY 필요)
 */
"use strict";
const { onRequest } = require("firebase-functions/https");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const { hqGuard } = require("./hq");
const { normalizeKey, ymd } = require("./elevator-parse");

const DATA_GO_KEY = defineSecret("DATA_GO_KEY");
const PORTAL = "https://apis.data.go.kr/", SHOP = "B553077/api/open/sdsc2/";
const RADIUS = 500, MONTHS = 12, MIN_FOR_MEDIAN = 5, MAX_TRADES = 6;   // 6건까지면 인쇄가 A4 한 장에 든다(check-hq-reports R7)
const CALL_MS = 7000;      // 한 번의 상한(본문까지). 평소 0.1~1초
const PARALLEL = 3;        // 매매 12개월을 한꺼번에 몇 개씩 부르나
// 상가 창구는 초당 한도가 낮고, 한 번 넘으면 몇 초 동안 계속 거절한다(2026-12-25 실측 — 업종별로 11번 부르다 막혔다).
//   그래서 업종별로 세지 않고 1,000곳씩 차례로 받아 여기서 센다(보통 1~3번 · 가장 빽빽한 강남역이 7번). 막히면 2초·4초 쉬고 다시.
const SHOP_PAGE = 1000, SHOP_PAGES = 10, WAITS = [2000, 4000];
// 상가 업종 대분류(소상공인시장진흥공단). 이름은 화면에 쓸 말로 줄였다
const SHOP_KINDS = [["I2", "음식"], ["G2", "소매"], ["S2", "수리·개인"], ["P1", "교육"], ["Q1", "보건·의료"], ["L1", "부동산"],
  ["M1", "과학·기술"], ["N1", "시설관리·임대"], ["R1", "예술·스포츠"], ["I1", "숙박"]];

// ── 주소 → 지번 코드 ──
// 시·도 코드는 상가 API 의 지역 목록과 같은 값(2026-12-25 실호출). 줄여 쓴 이름도 받는다
const SIDO = [["11", "서울"], ["26", "부산"], ["27", "대구"], ["28", "인천"], ["30", "대전"], ["31", "울산"], ["36", "세종"], ["41", "경기"], ["51", "강원"],
  ["43", "충청북도|충북"], ["44", "충청남도|충남"], ["52", "전라북도|전북"], ["12", "전남광주통합특별시|광주|전라남도|전남"], ["47", "경상북도|경북"], ["48", "경상남도|경남"], ["50", "제주"]]
  .map(([code, names]) => [code, new RegExp(`^\\s*(?:${names})(?:특별자치도|특별자치시|특별시|광역시|도|시)?(?=\\s|$)`)]);
class UserError extends Error {}   // 사용자에게 그대로 보여도 되는 문구
const NEED = "예: 서울특별시 중구 태평로1가 31";
const eat = (rest, name) => { const m = rest.match(new RegExp("^\\s*" + [...name.replace(/\s/g, "")].join("\\s*"))); return m ? rest.slice(m[0].length) : null; };
const longest = (rest, list, field) => list.map(x => ({ x, left: eat(rest, String(x[field] || "")) })).filter(m => m.x[field] && m.left !== null)
  .sort((a, b) => String(b.x[field]).length - String(a.x[field]).length)[0] || null;

/** 지번 주소 → { sigunguCd, bjdongCd, land(0 대지·1 산), bun, ji, dong, label, pnu }. areas(코드 종류, 조건) = 지역 목록 조회 */
async function resolveAddress(raw, areas) {
  const s = String(raw || "").replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  if (!s || s.length > 100) throw new UserError(`지번 주소를 입력해 주세요. ${NEED}`);
  const sido = SIDO.find(([, re]) => re.test(s));
  if (!sido) throw new UserError(`시·도부터 입력해 주세요. ${NEED}`);
  let rest = s.replace(sido[1], "");
  const cities = await areas("cty", { ctprvnCd: sido[0] });
  // 세종은 시·군·구가 하나라 주소에 안 적는다
  const city = longest(rest, cities, "signguNm") || (cities.length === 1 ? { x: cities[0], left: rest } : null);
  if (!city) throw new UserError(`시·군·구를 찾지 못했습니다. ${NEED}`);
  rest = city.left;
  const dong = longest(rest, await areas("zone", { signguCd: city.x.signguCd }), "ldongNm");
  if (dong && /[읍면]$/.test(dong.x.ldongNm)) throw new UserError("읍·면 지역은 아직 지원하지 않습니다.");   // 공공자료의 지역 목록에 '리' 이름이 없다
  if (!dong) throw new UserError(/[로길]\s*\d/.test(rest) ? `도로명 주소는 아직 지원하지 않습니다. 지번 주소를 입력해 주세요. ${NEED}` : `동 이름을 찾지 못했습니다. ${NEED}`);
  const lot = dong.left.match(/^\s*(산)?\s*(\d{1,4})(?:\s*-\s*(\d{1,4}))?(?=\s|번지|,|$)/);
  if (!lot) throw new UserError(`번지까지 입력해 주세요. ${NEED}`);
  const code = String(dong.x.ldongCd), land = lot[1] ? 1 : 0, pad = v => String(v || 0).padStart(4, "0");
  return {
    sigunguCd: code.slice(0, 5), bjdongCd: code.slice(5, 10), land, bun: pad(lot[2]), ji: pad(lot[3]), dong: dong.x.ldongNm,
    jibun: Number(lot[2]) + (Number(lot[3]) ? "-" + Number(lot[3]) : ""),
    label: `${dong.x.ctprvnNm} ${dong.x.signguNm} ${dong.x.ldongNm} ${land ? "산" : ""}${Number(lot[2])}${Number(lot[3]) ? "-" + Number(lot[3]) : ""}`.replace(/^(\S+) \1 /, "$1 "),
    pnu: code + (land ? "2" : "1") + pad(lot[2]) + pad(lot[3]),   // 지번 고유번호는 1 대지 · 2 산, 건축물대장은 0 · 1
  };
}

// ── 포털 호출 ──
/** 부르고, 한도 초과·끊김이면 쉬었다가 두 번까지 다시. 실패는 짧은 이름만 던진다(주소·키를 싣지 않는다) */
async function call(key, path, query, deadline) {
  const url = `${PORTAL}${path}?serviceKey=${encodeURIComponent(normalizeKey(key))}&${new URLSearchParams(query)}`;
  for (let tries = 0; ; tries++) {
    let why = "";
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(Math.max(1, Math.min(CALL_MS, deadline - Date.now()))) });
      const body = JSON.parse(await r.text());
      // 키 오류·한도 초과는 정상 JSON 봉투로 온다 — 빈 결과로 읽으면 '자료 없음'이 된다
      const env = body?.OpenAPI_ServiceResponse?.cmmMsgHeader;
      if (r.ok && !env) return body;
      why = env ? String(env.errMsg || env.returnAuthMsg || "envelope").slice(0, 60) : "HTTP " + r.status;
      if (/NOT_REGISTERED|ACCESS_DENIED/.test(why)) throw Object.assign(new Error(why), { final: true });
    } catch (e) {
      if (e.final) throw e;
      why = why || e.name;
    }
    if (tries >= WAITS.length || Date.now() + WAITS[tries] > deadline - 1500) throw new Error(why || "실패");
    await new Promise(r => setTimeout(r, WAITS[tries]));
  }
}
const many = v => (Array.isArray(v) ? v : v ? [v] : []);
/** 국토부 모양 { response: { header, body } }. 건수는 있는데 항목이 없으면 오류다(빈 결과로 읽지 않는다) */
function molit(json) {
  const h = json?.response?.header, b = json?.response?.body;
  if (!/^0+$/.test(String(h?.resultCode ?? "")) || !b) throw new Error("응답 " + String(h?.resultCode ?? "모양").slice(0, 20));
  const items = many(b.items?.item), total = Number(b.totalCount) || 0;
  if (total && !items.length) throw new Error("항목 빠짐");
  return { items, total };
}
/** 상가 모양 { header, body }. 03 = 자료 없음(정상) */
function shops(json) {
  const code = String(json?.header?.resultCode ?? "");
  if (code === "03") return { items: [], total: 0, month: "" };
  if (!/^0+$/.test(code) || !json.body) throw new Error("응답 " + (code || "모양").slice(0, 20));
  return { items: many(json.body.items), total: Number(json.body.totalCount) || 0, month: String(json.header.stdrYm || "") };
}
async function pool(jobs) {
  const out = []; let next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => { while (next < jobs.length) { const i = next++; out[i] = await jobs[i](); } }));
  return out;
}

// ── 칸별 계산(순수) ──
const word = v => String(v ?? "").trim();
const num = v => Number(String(v ?? "").replace(/,/g, "")) || 0;
/** 표제부 여러 동이면 연면적이 가장 큰 동을 대표로 */
function readBuilding({ items, total }) {
  if (!items.length) return { error: "이 지번의 건축물대장(표제부)이 없습니다. 지번을 확인해 주세요." };
  const b = [...items].sort((x, y) => num(y.totArea) - num(x.totArea))[0];
  return {
    name: word(b.bldNm), road: word(b.newPlatPlc), use: (word(b.etcPurps).includes(word(b.mainPurpsCdNm)) ? word(b.etcPurps) : [word(b.mainPurpsCdNm), word(b.etcPurps)].filter(Boolean).join(" · ")).slice(0, 120),
    structure: word(b.strctCdNm), up: num(b.grndFlrCnt), down: num(b.ugrndFlrCnt), area: num(b.totArea), approved: ymd(word(b.useAprDay)),
    lifts: num(b.rideUseElvtCnt) + num(b.emgenUseElvtCnt), parking: num(b.indrMechUtcnt) + num(b.oudrMechUtcnt) + num(b.indrAutoUtcnt) + num(b.oudrAutoUtcnt),
    households: num(b.hhldCnt), units: num(b.hoCnt), dongs: total,
  };
}
const kindName = item => SHOP_KINDS.find(([c]) => c === item.indsLclsCd)?.[1] || word(item.indsLclsNm) || "기타";
function countKinds(items) {
  const n = new Map();
  for (const i of items) n.set(kindName(i), (n.get(kindName(i)) || 0) + 1);
  return [...n].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}
/** 같은 동의 상업용 매매. months = [{ ym, items, total }] (최근 달부터) */
function readTrades(months, dong, jibun) {
  const got = months.filter(m => m.items), at = new Map(got.map((m, i) => [m.ym, i]));
  if (!got.length) return { error: "실거래 자료를 받지 못했습니다. 잠시 후 다시 분석해 주세요." };
  const rows = got.flatMap(m => m.items.filter(t => word(t.umdNm) === dong && word(t.cdealType) !== "O").map(t => {
    const price = num(t.dealAmount), area = num(t.buildingAr);
    return { ym: m.ym, date: `${t.dealYear}-${String(t.dealMonth).padStart(2, "0")}-${String(t.dealDay).padStart(2, "0")}`,
      use: word(t.buildingUse), kind: word(t.buildingType), jibun: word(t.jibun), floor: word(t.floor), area, price,
      perM2: price && area ? Math.round(price / area) : 0, share: !!word(t.shareDealingType), here: word(t.jibun) === jibun };
  })).sort((a, b) => b.date.localeCompare(a.date) || b.price - a.price);
  // 집합(호실) 거래만 ㎡당 값을 낸다 — 통건물·지분 거래는 땅값이 섞여 같은 자로 못 잰다
  const unit = rows.filter(r => r.kind === "집합" && !r.share && r.perM2).map(r => r.perM2).sort((a, b) => a - b);
  const mid = unit.length >> 1;
  // 시·군·구 전체가 0건인 달은 '거래 없음'인지 '행정구역이 바뀌어 옛 코드에 있음'인지 모른다 → 비교를 싣지 않는다
  const unknown = months.length - got.filter(m => m.total > 0).length, half = MONTHS / 2;
  const count = (a, b) => rows.filter(r => at.get(r.ym) >= a && at.get(r.ym) < b).length;
  return {
    dong, count: rows.length, from: months[months.length - 1].ym, to: months[0].ym, unknownMonths: unknown,
    cut: got.some(m => m.total > m.items.length),
    ...(unknown ? {} : { recent: count(0, half), before: count(half, MONTHS) }),
    ...(unit.length >= MIN_FOR_MEDIAN ? { median: unit.length % 2 ? unit[mid] : Math.round((unit[mid - 1] + unit[mid]) / 2), medianOf: unit.length } : {}),
    here: rows.filter(r => r.here).length,
    rows: rows.slice(0, MAX_TRADES).map(({ ym, ...r }) => r),
  };
}
/** 'YYYY-MM-DD' → 최근 달부터 n개의 'YYYYMM' */
function lastMonths(today, n) {
  const [y, m] = today.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7).replace("-", ""));
}

async function buildMarket(key, address, today, onFail = () => {}) {
  const deadline = Date.now() + 45000;   // 함수 상한 60초 안에 '일부만이라도' 답하려는 전체 예산
  const areas = async (catId, q) => shops(await call(key, SHOP + "baroApi", { resId: "dong", catId, type: "json", ...q }, deadline)).items;
  const at = await resolveAddress(address, areas);
  const part = (name, message, run) => run().catch(e => { onFail(name, e.message); return { error: message }; });
  const [building, market, trades] = await Promise.all([
    part("building", "건축물대장을 받지 못했습니다. 잠시 후 다시 분석해 주세요.", async () => readBuilding(molit(await call(key, "1613000/BldRgstHubService/getBrTitleInfo",
      { sigunguCd: at.sigunguCd, bjdongCd: at.bjdongCd, platGbCd: at.land, bun: at.bun, ji: at.ji, numOfRows: 100, pageNo: 1, _type: "json" }, deadline)))),
    part("shops", "주변 상가 자료를 받지 못했습니다. 잠시 후 다시 분석해 주세요.", async () => {
      const own = shops(await call(key, SHOP + "storeListInPnu", { key: at.pnu, numOfRows: 1000, pageNo: 1, type: "json" }, deadline));
      const spot = own.items.find(i => num(i.lon) && num(i.lat));
      // ponytail: 좌표는 그 지번에 등록된 상가에서 얻는다(주소→좌표 API 키가 없다). 상가가 하나도 없는 지번은 못 찾는다 — 필요하면 주소정보 승인키를 받을 것
      if (!spot) return { error: "이 지번에 등록된 상가가 없어 위치를 확인할 수 없습니다. 주변 상권은 생략합니다." };
      const near = []; let total = 0;
      for (let page = 1; page <= SHOP_PAGES; page++) {
        const r = shops(await call(key, SHOP + "storeListInRadius", { radius: RADIUS, cx: spot.lon, cy: spot.lat, numOfRows: SHOP_PAGE, pageNo: page, type: "json" }, deadline));
        near.push(...r.items); total = r.total;
        if (!r.items.length || near.length >= total) break;
      }
      // 다 못 받았으면 업종 비율이 틀린다 → 비율을 내지 않는다
      if (near.length < total) throw new Error(`상가 ${near.length}/${total}`);
      return { month: own.month, radius: RADIUS, total, kinds: countKinds(near), own: { total: own.total, kinds: countKinds(own.items) } };
    }),
    part("trades", "실거래 자료를 받지 못했습니다. 잠시 후 다시 분석해 주세요.", async () => readTrades(await pool(lastMonths(today, MONTHS).map(ym => async () => {
      try { return { ym, ...molit(await call(key, "1613000/RTMSDataSvcNrgTrade/getRTMSDataSvcNrgTrade", { LAWD_CD: at.sigunguCd, DEAL_YMD: ym, numOfRows: 1000, pageNo: 1, _type: "json" }, deadline)) }; }
      catch (e) { onFail("trades " + ym, e.message); return { ym, items: null, total: 0 }; }
    })), at.dong, at.jibun)),
  ]);
  return { address: at.label, today, building, market, trades };
}

exports.hqMarket = onRequest({ region: ["asia-northeast3"], invoker: "public", timeoutSeconds: 60, memory: "256MiB", secrets: [DATA_GO_KEY] }, async (req, res) => {
  hqGuard.cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const me = await hqGuard.verifyHq(req, res);
  if (!me) return;
  try {
    const out = await buildMarket(DATA_GO_KEY.value(), req.body?.address, hqGuard.kstToday(), (part, why) => logger.warn("hq_market_part", { part, why }));
    logger.info("hq_market", { uid: me.uid, orgId: me.orgId || "dev", ok: ["building", "market", "trades"].filter(k => !out[k].error) });
    return res.json(out);
  } catch (e) {
    if (e instanceof UserError) return res.status(400).json({ error: e.message });
    logger.error("hq_market 오류", { why: e.message });
    return res.status(502).json({ error: "공공자료 서버가 응답하지 않습니다. 잠시 후 다시 시도해 주세요." });
  }
});
exports.buildMarket = buildMarket;   // 실제 포털 점검 스크립트가 쓴다(index.js 는 hqMarket 만 내보낸다)
