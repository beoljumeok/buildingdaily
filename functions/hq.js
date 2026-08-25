/**
 * 본사(HQ) 읽기 전용 뷰 — 산하 현장 목록 + 현장별 일지·민원 열람
 * ============================================================
 * 설계 원칙 (건드리기 전에 반드시 읽을 것):
 *
 * 1) 본사 계정에는 aptId claim을 주지 않는다.
 *    → 보안규칙(token.aptId == aptId)이 본사에게 아무것도 열지 않는다.
 *    → 본사는 Firestore SDK를 단 한 번도 호출하지 않고, 오직 이 함수만 부른다.
 *    → 이 함수가 죽거나 버그가 나도 최악은 "화면이 빔"이지 데이터 유출이 아니다.
 *    → 그래서 firestore.rules / storage.rules 를 한 글자도 안 바꾼다.
 *
 * 2) 소속의 진실원본은 orgs/{orgId}/buildings/{aptId} "문서 존재" 하나뿐이다.
 *    apartments/{aptId} 문서에 orgId 필드를 두지 않는다 — 소장(staff)이 자기 건물
 *    문서에 쓰기 권한이 있어서, 필드 방식이면 orgId를 임의로 써넣어 남의 본사에
 *    편입되는 공격이 성립한다. orgs/ 는 규칙에 match 블록이 없어 클라이언트 default-deny.
 *
 * 3) 읽기 전용. 쓰기 경로를 여기에 추가하지 말 것.
 *
 * 4) 노출 컬렉션은 workLogs / complaints 둘뿐.
 *    approvals·docs·meetings 는 저장된 HTML을 렌더해야 해서 본사 세션에 새 XSS
 *    신뢰경계를 만든다. 일지·민원은 순수 텍스트라 클라이언트의 html`` 이스케이프로 끝난다.
 *    여기에 컬렉션을 더하려면 그 데이터가 HTML이 아닌지부터 확인할 것.
 */

const { onRequest } = require("firebase-functions/https");
const logger = require("firebase-functions/logger");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");

const ALLOWED_ORIGINS = new Set([
  "https://buildingdaily-app.web.app",
  "https://buildingdaily-app.firebaseapp.com",
  "https://buildingdaily.co.kr",
  "https://www.buildingdaily.co.kr",
  "http://localhost:5000",
  "http://localhost:5599",
]);

// 사용자 화면에 그대로 뜨는 문구만. 상세는 logger로만 남긴다.
const AUTH_MSG = "로그인이 만료되었습니다. 다시 로그인해 주세요.";
const ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_LOGS = 60;      // 현장당 최근 일지 문서 수 (날짜당 1문서라 약 2개월치)
const MAX_COMPLAINTS = 80;

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.set("Access-Control-Allow-Methods", "POST");
  }
}

/**
 * ★유일한 보안 관문. role 과 orgId 를 반드시 AND 로 본다.
 * 어느 한쪽만 검사하는 코드를 만들지 말 것 — 소장 계정(role:'staff')이
 * orgId를 어쩌다 갖게 되어도 통과하면 안 되고, 그 반대도 안 된다.
 * @returns 검증된 토큰 payload, 실패 시 null (응답은 이미 보냄)
 */
async function verifyHq(req, res) {
  const idToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  if (!idToken) { res.status(401).json({ error: AUTH_MSG }); return null; }
  let decoded;
  try {
    // checkRevoked=true — 퇴사자 계정을 즉시 끊을 수 있어야 한다(revokeRefreshTokens).
    decoded = await getAuth().verifyIdToken(idToken, true);
  } catch (e) {
    res.status(401).json({ error: AUTH_MSG });
    return null;
  }
  // ★개발자(role:'dev')는 소속(orgId) 없이 전 현장을 본다 — 어느 현장에서 문제가 터져도
  //   그 현장 계정을 빌리지 않고 확인할 수 있어야 한다. 권한은 여전히 **읽기 전용**이다
  //   (이 파일에 쓰기 경로 자체가 없다). dev claim은 ADMIN_SECRET 함수로만 붙는다.
  if (decoded.role === "dev") return decoded;
  if (decoded.role !== "hq" || typeof decoded.orgId !== "string" || !ID_RE.test(decoded.orgId)) {
    logger.warn("hq_denied", { uid: decoded.uid, role: decoded.role, hasOrg: !!decoded.orgId });
    res.status(403).json({ error: AUTH_MSG });
    return null;
  }
  return decoded;
}

/** 이 본사가 이 건물을 볼 수 있나 — 문서 존재 여부가 유일한 판정 */
async function isOwnedByOrg(db, orgId, aptId) {
  if (orgId === "*") return true;   // 개발자 — 소속 개념 없음
  const snap = await db.collection("orgs").doc(orgId)
    .collection("buildings").doc(aptId).get();
  return snap.exists;
}

/** 서버는 UTC라 KST 기준 오늘 날짜를 직접 만든다 (앱이 저장하는 date 형식과 맞춤) */
function kstToday() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

// ── 1) 산하 현장 목록 ────────────────────────────────
// 건물명 + 요약(미해결 민원, 마지막 일지 날짜, 오늘 활동, 법정점검/결재/설비 상태)만. 일지·민원 원문은 안 내린다.
//
// 2026-08-14: 현장당 쿼리 3개를 던지던 구조(현장 수 × 3 쿼리)를
//   apartments/{aptId}/summary/main 문서 1개 읽기로 바꿨다. 그 문서는 소장 세션이 저장할 때마다
//   다시 계산해 쓴다(public/js/features/summary.js) — 여기는 그걸 그대로 읽어 내려줄 뿐, 집계 로직이 없다.
// ponytail: summary 문서가 아직 없는 현장(계정만 만들고 한 번도 저장 안 한 경우)은 null로 내려간다.
//   클라이언트(hqJudge.js classifySummary)가 그 경우를 "주의 — 아직 집계된 기록이 없어요"로 처리한다.
exports.hqSites = onRequest({ timeoutSeconds: 60, memory: "256MiB" }, async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const me = await verifyHq(req, res);
  if (!me) return;

  try {
    const db = getFirestore();
    const today = kstToday();
    const isDev = me.role === "dev";
    // 개발자는 소속이 없다 → apartments 전체를 대상으로 한다. 본사는 자기 org 산하만.
    const [orgSnap, bldgSnap] = isDev
      ? [null, await db.collection("apartments").get()]
      : await (async () => {
          const orgRef = db.collection("orgs").doc(me.orgId);
          return Promise.all([orgRef.get(), orgRef.collection("buildings").get()]);
        })();

    const sites = await Promise.all(bldgSnap.docs.map(async (b) => {
      const sumSnap = await db.collection("apartments").doc(b.id).collection("summary").doc("main").get();
      const s = sumSnap.exists ? sumSnap.data() : null;
      return {
        aptId: b.id,
        name: b.get("name") || b.id,
        type: b.get("type") || "",   // 상가/오피스텔/지식산업센터 등 — buildings 링크 문서에 저장
        openComplaints: s ? (s.openComplaints || 0) : 0,
        staleComplaints: s ? (s.staleComplaints || 0) : 0,
        lastLogDate: s ? (s.lastLogDate || null) : null,
        todayLogLines: s ? (s.todayLogLines || 0) : 0,
        todayComplaints: s ? (s.todayComplaints || 0) : 0,
        // ★제목만. 본문·주체·연락처는 내려보내지 않는다 — 본사가 내용을 보려면 현장을 열어야 한다.
        //   길이·개수 상한은 쓰는 쪽(summary.js)에서 이미 걸었고, 여기서 한 번 더 자른다.
        todayComplaintTitles: s && Array.isArray(s.todayComplaintTitles)
          ? s.todayComplaintTitles.slice(0, 3).map((t) => String(t).slice(0, 40)) : [],
        legalDueSoon: s ? (s.legalDueSoon || 0) : 0,
        legalOverdue: s ? (s.legalOverdue || 0) : 0,
        approvalPending: s ? (s.approvalPending || 0) : 0,
        approvalMaxWaitDays: s ? (s.approvalMaxWaitDays || 0) : 0,
        facilityBadDays: s ? (s.facilityBadDays || 0) : 0,
        hasSummary: !!s,
      };
    }));
    sites.sort((a, b) => a.name.localeCompare(b.name, "ko"));

    logger.info("hq_sites", { uid: me.uid, orgId: me.orgId || "dev", n: sites.length });
    res.json({
      org: isDev ? { id: "dev", name: "전체 관제" } : { id: me.orgId, name: orgSnap.get("name") || "" },
      today, sites,
    });
  } catch (e) {
    logger.error("hq_sites 오류", e);
    res.status(500).json({ error: "현장 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요." });
  }
});

// ── 2) 현장 상세 — 일지 + 민원 (읽기 전용) ──────────────
exports.hqSiteData = onRequest({ timeoutSeconds: 60, memory: "256MiB" }, async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const me = await verifyHq(req, res);
  if (!me) return;

  const aptId = String((req.body || {}).aptId || "");
  if (!ID_RE.test(aptId)) return res.status(400).json({ error: "현장 정보가 올바르지 않습니다." });

  try {
    const db = getFirestore();
    // ★IDOR 방어 — 클라이언트가 보낸 aptId를 믿지 않고 소속을 매번 확인한다.
    if (!(await isOwnedByOrg(db, me.role === "dev" ? "*" : me.orgId, aptId))) {
      logger.warn("hq_idor_blocked", { uid: me.uid, orgId: me.orgId, aptId });
      return res.status(403).json({ error: "열람 권한이 없는 현장입니다." });
    }

    const apt = db.collection("apartments").doc(aptId);
    const [logSnap, compSnap] = await Promise.all([
      apt.collection("workLogs").orderBy("date", "desc").limit(MAX_LOGS).get(),
      apt.collection("complaints").orderBy("date", "desc").limit(MAX_COMPLAINTS).get(),
    ]);

    // 사진은 내리지 않는다 — Storage 다운로드 URL은 토큰 내장이라 한 번 나가면 영구 유효.
    // 장수만 알려주고, 실물이 필요하면 소장에게 요청하는 흐름으로 둔다(v1 범위).
    const logs = logSnap.docs.map(d => ({
      date: d.get("date") || "",
      content: d.get("content") || "",
      photoCount: (d.get("workPhotos") || []).length,
    }));
    const complaints = compSnap.docs.map(d => ({
      date: d.get("date") || "",
      title: d.get("title") || "",
      content: d.get("content") || "",
      status: d.get("status") || "",
      photoCount: (d.get("photos") || []).length,
    }));

    logger.info("hq_site_data", { uid: me.uid, orgId: me.orgId, aptId, logs: logs.length, complaints: complaints.length });
    res.json({ aptId, logs, complaints });
  } catch (e) {
    logger.error("hq_siteData 오류", e);
    res.status(500).json({ error: "현장 기록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요." });
  }
});
