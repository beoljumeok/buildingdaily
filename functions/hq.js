/**
 * 본사(HQ) 읽기 전용 뷰 — 산하 현장 목록 + 현장별 일지·민원 열람
 * ============================================================
 * 설계 원칙 (건드리기 전에 반드시 읽을 것):
 *
 * 1) 본사 계정에는 aptId claim을 주지 않는다.
 *    본사 화면은 이 API를 경유해 현장 데이터를 읽는다. 서버의 Admin SDK는
 *    Firestore 규칙을 우회하므로 API에서 계정 역할과 현장 소속을 확인한다.
 *
 * 2) 소속의 원본은 orgs/{orgId}/buildings/{aptId} 연결 문서다.
 *    이 경로는 서버에서만 접근하며 집계, 수신함, 현장 메타데이터와 분리한다.
 *
 * 3) 읽기 전용. 쓰기 경로를 여기에 추가하지 말 것.
 *
 * 4) approvals는 allowlist로 고른 순수 텍스트/구조 필드만 반환한다.
 *    저장된 HTML·사진 URL·임시저장은 반환하지 않는다. 본사는 승인·반려하지 않는다.
 *    종류 = 지출품의(expense) · 공문(official) · 공고문(notice, 2-30 — 관리단 회장 명의라 결재로 온다).
 *
 * 5) 첨부(사진·PDF)는 주소를 내려보내지 않는다 — 저장된 다운로드 URL 은 토큰 내장이라 한 번 나가면
 *    영구 유효하다. hqFile 이 소속을 확인한 뒤 **바이트로** 돌려준다(본사 화면 안에서만 열린다 · 2-30).
 *
 * 6) hqWeekly(주간 취합 · 2026-11-17)는 읽은 일지·민원을 functions/weekly.js 로 **계산만** 한다.
 *    저장하지 않는다(원칙 3 그대로). 사진은 개수만 — 주소는 여기서도 안 나간다.
 *    hqForecast(문제 예측 · 2026-12-25)도 같다 — 관리 현장 전체의 최근 90일을 같은 파일로 계산만 한다.
 */

const { onRequest } = require("firebase-functions/https");
// 지역: 서울(asia-northeast3) — Firestore 와 같은 곳(12-07 사용자 "서울로 옮겨" · 미국 왕복 0.35초·잠든 뒤 첫 호출 3–4초 실측).
//   ponytail: us-central1 도 같이 둔다 — 옛 화면(캐시)이 아직 미국 주소를 부른다. 새 화면이 다 퍼지면 region 에서 빼고
//   `firebase functions:delete hqSites --region us-central1` 처럼 지운다(messages.js hqMessages 도 같이).
const logger = require("firebase-functions/logger");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldPath } = require("firebase-admin/firestore");
const { getStorage } = require("firebase-admin/storage");
const { isDocumentId, verifyRequestUser, isOrgAccount, isReadOnlyDeveloper, orgSites, authorizedHqSite } = require("./appAccess");
const { approvalWaitDays, readApprovalTotals } = require("./approvalTotals");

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
const MAX_LOGS = 60;      // 현장당 최근 일지 문서 수 (날짜당 1문서라 약 2개월치)
const MAX_COMPLAINTS = 80;
const MAX_APPROVALS = 50;
const MAX_FILE_BYTES = 15 * 1024 * 1024;
const text = value => typeof value === "string" ? value : "";
const list = value => Array.isArray(value) ? value : [];
const isoTimestamp = value => value && typeof value.toDate === "function" ? value.toDate().toISOString() : null;

// 첨부 목록 — hqFile 의 번호(idx)는 이 배열의 순서다. 목록 DTO 의 fileCount 와 같은 자를 쓴다.
function attachList(a) {
  const r = a.rawData || {};
  return list(r.expPhotos || r.docPhotos);
}

// 공문 본문 블록(2026-10-09) — 본문 사진은 '첨부'가 아니다. fileCount 에 넣지 않고(이중 집계 방지),
//   hqFile 번호만 첨부 뒤에 잇는다(fileIdx). 주소는 내보내지 않는다 — 바이트는 hqFile 로만.
//   ★bodyImages 와 bodyBlocks 의 사진 순서가 같아야 번호가 맞는다 — 둘 다 같은 걸러내기를 쓴다.
const isBodyImage = b => b?.type === "image" && typeof b.src === "string";
// 표의 합친 칸·정렬·굵게·열 폭 — 모양만 넘긴다(화면이 documentBlocks.js 의 같은 검사를 한 번 더 거친다)
//   ★열 수 60 은 documentBlocks.js LIMIT_COLS 와 한 쌍 — 여기만 작으면 본사 화면에서 표 오른쪽이 잘린다.
const tableShape = b => ({ widths: list(b.widths).slice(0, 60).map(Number).filter(Number.isFinite), merges: list(b.merges).slice(0, 2000).filter(m => Array.isArray(m) && m.length === 4 && m.every(Number.isInteger)),
  fmt: Object.fromEntries(Object.entries(b.fmt && typeof b.fmt === "object" ? b.fmt : {}).slice(0, 5000).map(([k, v]) => [String(k).slice(0, 9), { ...(["left", "center", "right"].includes(v?.a) ? { a: v.a } : {}), ...(v?.b === true ? { b: true } : {}) }])) });
const rawBodyBlocks = r => { const d = list(r.docBodyBlocks); return d.length ? d : list(r.bodyBlocks); };
const bodyImages = r => rawBodyBlocks(r).slice(0, 30).filter(isBodyImage).map(b => b.src);
function bodyBlocks(r) {
  const at = attachList({ rawData: r }).length;
  let k = 0;
  return rawBodyBlocks(r).slice(0, 30).flatMap(b => b?.type === "text" ? [{ type: "text", text: text(b.text).slice(0, 20000) }]
    : b?.type === "table" ? [{ type: "table", rows: list(b.rows).slice(0, 150).map(row => list(row).slice(0, 60).map(c => text(c).slice(0, 4000))), ...tableShape(b) }]
    : isBodyImage(b) ? [{ type: "image", caption: text(b.caption).slice(0, 500), fileIdx: at + k++ }] : []);
}

function approvalDto(d) {
  const a = d.data();
  const r = a.rawData || {};
  const expense = a.type === "expense" || !!r.expTitle;
  const notice = !expense && (a.type === "notice" || r.type === "notice");
  return {
    id: d.id, date: text(a.date), title: text(a.title),
    kind: expense ? "expense" : notice ? "notice" : "official", status: text(a.status),
    vpStatus: text(a.vpStatus) || "대기", presStatus: text(a.presStatus) || "대기",
    submittedAt: isoTimestamp(a.timestamp),
    // 2-30 — 승인 뒤 소장이 고친 문서(승인은 유지 · 이전 판은 approvalRevisions). 처리 이력이 아니라 '고쳐졌다'는 사실만.
    editedAfterApproval: a.editedAfterApproval === true,
    lastEditedAt: isoTimestamp(a.lastEditedAt),
    editCount: Number.isInteger(a.editCount) ? a.editCount : 0,
    fileCount: attachList(a).length,
    hasBody: expense ? !!(r.expTitle || r.expNote || typeof r.expAmount === "number")
      : notice ? !!(r.what || r.date || list(r.agenda).length || list(r.asks).length || list(r.bodyBlocks).length)
      : !!(r.docTitle || r.docPurpose || list(r.docBodyBlocks).length || list(r.docItems).length || list(r.docTableRows).length),
    body: expense ? {
      title: text(r.expTitle), note: text(r.expNote), photoCount: list(r.expPhotos).length, expDate: text(r.expDate),
      // 금액은 2-30 의 숫자 칸(expAmount)이 있을 때만 — 없으면 키를 안 둔다(모르는 금액을 0원으로 만들지 않는다)
      ...(typeof r.expAmount === "number" && Number.isFinite(r.expAmount) ? { amount: r.expAmount } : {}),
    } : notice ? {
      blocks: bodyBlocks(r),
      title: text(r.title), skeleton: text(r.sk), date: text(r.date), start: text(r.start), end: text(r.end),
      target: text(r.target), place: text(r.place), what: text(r.what),
      agenda: list(r.agenda).slice(0, 20).map(text), asks: list(r.asks).slice(0, 20).map(text),
      signer: text(r.signer), postDate: text(r.postDate), contact: text(r.contact),
    } : {
      blocks: bodyBlocks(r),
      title: text(r.docTitle), purpose: text(r.docPurpose), drafter: text(r.docDrafter),
      number: text(r.docNo), draftDate: text(r.docDraftDate), executeDate: text(r.docExecuteDate),
      retention: text(r.docRetention), attachment: text(r.docAttach), photoCount: list(r.docPhotos).length,
      items: list(r.docItems).map(i => ({ label: text(i?.label), value: text(i?.value), vatSeparate: i?.vatSeparate === true })),
      table: list(r.docTableRows).map(i => ({ name: text(i?.name), amount: text(i?.amt), note: text(i?.note), highlight: i?.highlight === true })),
    },
  };
}

// 현장 상세 조회에서 컬렉션·정렬·필드·응답을 함께 정의한다.
const SITE_RECORDS = {
  logs: {
    collection: "workLogs", order: "date", direction: "desc", limit: MAX_LOGS,
    fields: ["date", "content", "workPhotos", "inspection"],
    dto: d => ({
      id: d.id, date: text(d.get("date")), content: text(d.get("content")), photoCount: list(d.get("workPhotos")).length,
      inspection: list(d.get("inspection")).map(i => ({ facility: text(i?.facility), status: text(i?.status), note: text(i?.note) })),
    }),
  },
  complaints: {
    // 날짜 없는 옛 민원도 누락하지 않도록 문서 ID로 읽는다. 화면에서 날짜순으로 정렬한다.
    collection: "complaints", order: FieldPath.documentId(), direction: "asc", limit: MAX_COMPLAINTS,
    fields: ["date", "title", "content", "status", "memo", "photos"],
    dto: d => ({
      id: d.id, date: text(d.get("date")), title: text(d.get("title")), content: text(d.get("content")),
      status: text(d.get("status")), memo: text(d.get("memo")), photoCount: list(d.get("photos")).length,
    }),
  },
  approvals: {
    collection: "approvals", order: "timestamp", direction: "desc", limit: MAX_APPROVALS,
    fields: ["title", "date", "status", "vpStatus", "presStatus", "timestamp", "type", "rawData", "editedAfterApproval", "lastEditedAt", "editCount"],
    visible: d => d.get("status") !== "임시저장",
    dto: approvalDto,
  },
};

async function readSiteRecordPage(apt, { collection, order, direction, limit, fields, visible, dto }, cursor) {
  const records = apt.collection(collection);
  let query = records.orderBy(order, direction).select(...fields);
  if (cursor) {
    const boundary = await records.doc(cursor).get();
    if (!boundary.exists) return null;
    query = query.startAfter(boundary);
  }
  const snap = await query.limit(limit + 1).get();
  const docs = snap.docs.slice(0, limit);
  return {
    rows: (visible ? docs.filter(visible) : docs).map(dto),
    paging: { hasMore: snap.size > limit, cursor: docs.at(-1)?.id ?? null },
  };
}

function cors(req, res) {
  res.set("Cache-Control", "private, no-store");
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.set("Access-Control-Allow-Methods", "POST");
  }
}

/**
 * 본사 관제에 필요한 계정만 허용한다. 개별 현장은 DB에서 다시 확인한다.
 */
async function verifyHq(req, res) {
  const decoded = await verifyRequestUser(req, getAuth());
  if (!decoded) {
    res.status(401).json({ error: AUTH_MSG });
    return null;
  }
  if (!isOrgAccount(decoded) && !isReadOnlyDeveloper(decoded)) {
    logger.warn("hq_denied", { uid: decoded.uid, role: decoded.role, hasOrg: !!decoded.orgId });
    res.status(403).json({ error: AUTH_MSG });
    return null;
  }
  return decoded;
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
//   다시 계산해 쓴다(public/js/features/summary.js). 결재는 서버가 변경 시 갱신하고, 옛 요약만 원자료로 보완한다.
// ponytail: summary 문서가 아직 없는 현장(계정만 만들고 한 번도 저장 안 한 경우)은 null로 내려간다.
//   클라이언트(hqJudge.js classifySummary)가 그 경우를 "주의 — 아직 집계된 기록이 없어요"로 처리한다.
exports.hqSites = onRequest({ region: ["us-central1", "asia-northeast3"], invoker: "public", timeoutSeconds: 60, memory: "256MiB" }, async (req, res) => {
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
          return Promise.all([orgRef.get(), orgSites(db, me.orgId).get()]);
        })();

    const sites = await Promise.all(bldgSnap.docs.map(async (b) => {
      const apt = db.collection("apartments").doc(b.id);
      const sumSnap = await apt.collection("summary").doc("main").get();
      const s = sumSnap.exists ? sumSnap.data() : null;
      const cachedApproval = s && Object.hasOwn(s, "approvalOldestAt");
      const approval = cachedApproval ? s : s ? await readApprovalTotals(apt) : null;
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
        approvalPending: approval?.approvalPending || 0,
        approvalMaxWaitDays: approvalWaitDays(approval?.approvalOldestAt),
        approvalUpdatedAt: cachedApproval ? isoTimestamp(s.approvalUpdatedAt) : approval ? new Date().toISOString() : null,
        facilityBadDays: s ? (s.facilityBadDays || 0) : 0,
        facilityReviewCount: s ? Math.max(0, Math.min(4, Number(s.facilityReviewCount) || 0)) : 0,
        hasSummary: !!s,
        summaryUpdatedAt: s ? isoTimestamp(s.updatedAt) : null,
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
exports.hqSiteData = onRequest({ region: ["us-central1", "asia-northeast3"], invoker: "public", timeoutSeconds: 60, memory: "256MiB" }, async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const me = await verifyHq(req, res);
  if (!me) return;

  const aptId = req.body?.aptId;
  if (!isDocumentId(aptId)) return res.status(400).json({ error: "현장 정보가 올바르지 않습니다." });
  const kind = (req.body || {}).kind;
  const cursor = (req.body || {}).cursor;
  if ((kind !== undefined && (typeof kind !== "string" || !Object.hasOwn(SITE_RECORDS, kind))) ||
      (cursor !== undefined && (typeof cursor !== "string" || cursor === "." || cursor === ".." || !/^[^/]{1,1500}$/.test(cursor) || !kind))) {
    return res.status(400).json({ error: "조회 범위가 올바르지 않습니다." });
  }

  try {
    const db = getFirestore();
    // ★IDOR 방어 — 클라이언트가 보낸 aptId를 믿지 않고 소속을 매번 확인한다.
    const apt = await authorizedHqSite(db, me, aptId);
    if (!apt) {
      logger.warn("hq_idor_blocked", { uid: me.uid, orgId: me.orgId, aptId });
      return res.status(403).json({ error: "열람 권한이 없는 현장입니다." });
    }

    const result = { aptId, paging: {} };
    for (const key of kind ? [kind] : Object.keys(SITE_RECORDS)) {
      const page = await readSiteRecordPage(apt, SITE_RECORDS[key], cursor);
      if (!page) return res.status(409).json({ error: "조회 기준이 변경됐습니다. 새로고침해 주세요." });
      result[key] = page.rows;
      result.paging[key] = page.paging;
    }
    logger.info("hq_site_data", { uid: me.uid, orgId: me.orgId, aptId, kind: kind || "all" });
    res.json(result);
  } catch (e) {
    logger.error("hq_siteData 오류", e);
    res.status(500).json({ error: "현장 기록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요." });
  }
});

// 저장된 다운로드 URL → 버킷 안 경로. ★이 현장 폴더(apartments/{aptId}/) 밖이면 null —
//   소장이 남의 현장 파일 주소를 자기 문서에 적어 넣어도 본사 함수가 대신 열어 주지 않는다(대리 열람 방지).
function storagePathOf(url, bucketName, aptId) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (u.protocol !== "https:" || u.hostname !== "firebasestorage.googleapis.com") return null;
  const m = u.pathname.match(/^\/v0\/b\/([^/]+)\/o\/([^/]+)$/);
  if (!m) return null;
  let bucket, path;
  try { bucket = decodeURIComponent(m[1]); path = decodeURIComponent(m[2]); } catch { return null; }
  if (bucket !== bucketName) return null;
  if (!path.startsWith(`apartments/${aptId}/`) || path.split("/").includes("..")) return null;
  return path;
}

// ── 3) 첨부·사진 한 장 (읽기 전용) — 결재 2-30 · 일지·민원 사진 2026-11-16 ──────────────
// 주소 대신 바이트를 돌려준다(원칙 5). 같은 관문(verifyHq + 소속 확인 + 현장 폴더 확인)을 매번 지난다.
// 번호(idx)는 아래 배열의 순서 — 목록 DTO 의 fileCount(결재)·photoCount(일지·민원)와 같은 자다.
// hidden(d) 가 참인 문서는 없는 것으로 친다(임시저장 결재) — 종류를 더해도 차단이 같은 자리에 따라온다.
const FILE_SOURCES = {
  approvals: { collection: "approvals", urls: d => [...attachList(d), ...bodyImages(d.rawData || {})], hidden: d => d.status === "임시저장" },
  logs: { collection: "workLogs", urls: d => list(d.workPhotos) },
  complaints: { collection: "complaints", urls: d => list(d.photos) },
};
// ★SVG·HTML 은 안 된다 — 바이트가 본사 앱 주소의 blob 이 되면, 새 탭으로 열 때 그 속 스크립트가 앱 권한으로 돈다
//   (2026-11-17 보안 감사가 Edge 로 재현). 화면(features/hq.js SAFE_FILE)도 같은 목록으로 한 번 더 본다 — 한 쌍.
const FILE_TYPES = /^(?:image\/(?:jpe?g|png|gif|webp|heic|heif|avif|bmp)|application\/pdf)$/;
// ★invoker 를 직접 적는다(운영 가이드 §3.6 — 새 함수는 전역 상속을 믿지 않는다).
exports.hqFile = onRequest({ region: ["us-central1", "asia-northeast3"], invoker: "public", timeoutSeconds: 60, memory: "256MiB" }, async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const me = await verifyHq(req, res);
  if (!me) return;

  const body = req.body || {};
  const aptId = body.aptId;
  // 옛 요청 모양 { approvalId } 는 결재 첨부로 읽는다 — 운영 본사 화면이 아직 이 모양으로 부른다.
  //   키가 있으면 그 값만 쓴다(null 이어도 id 로 넘어가지 않는다 — 해석 규칙을 한 갈래로)
  const legacy = Object.hasOwn(body, "approvalId");
  const kind = legacy ? "approvals" : String(body.kind || "");
  const recordId = String(legacy ? body.approvalId : body.id ?? "");
  // ★hasOwn — 'constructor' 같은 이름으로 Object 의 것을 집어 오지 않게
  const source = Object.hasOwn(FILE_SOURCES, kind) ? FILE_SOURCES[kind] : null;
  const idx = Number(body.idx);
  // 첨부 + 본문 사진(최대 30) — 번호 상한을 그만큼 넓혔다
  if (!source || !isDocumentId(aptId) || !isDocumentId(recordId) || !Number.isInteger(idx) || idx < 0 || idx > 99) {
    return res.status(400).json({ error: "요청이 올바르지 않습니다." });
  }
  const NOT_FOUND = "파일을 찾을 수 없습니다.";   // 결재 첨부·일지 사진 칸에 같이 붙는다

  try {
    const db = getFirestore();
    const apt = await authorizedHqSite(db, me, aptId);
    if (!apt) {
      logger.warn("hq_idor_blocked", { uid: me.uid, orgId: me.orgId, aptId, fn: "hqFile" });
      return res.status(403).json({ error: "열람 권한이 없는 현장입니다." });
    }
    const snap = await apt.collection(source.collection).doc(recordId).get();
    if (!snap.exists || source.hidden?.(snap.data())) return res.status(404).json({ error: NOT_FOUND });
    const url = source.urls(snap.data())[idx];
    if (!url) return res.status(404).json({ error: NOT_FOUND });

    const bucket = getStorage().bucket();
    const path = storagePathOf(url, bucket.name, aptId);
    if (!path) {
      logger.warn("hq_file_foreign", { uid: me.uid, aptId, kind, recordId, idx });
      return res.status(404).json({ error: NOT_FOUND });
    }
    const [meta] = await bucket.file(path).getMetadata();
    const type = String(meta.contentType || "").split(";")[0].trim().toLowerCase();
    if (!FILE_TYPES.test(type)) return res.status(415).json({ error: "열 수 없는 형식입니다." });
    if (Number(meta.size) > MAX_FILE_BYTES) return res.status(413).json({ error: "파일이 너무 큽니다." });
    // 형식·크기를 확인한 그 판본(generation)만 받는다 — 사이에 덮어써도 확인 안 된 바이트가 나가지 않게
    const [buf] = await bucket.file(path, { generation: meta.generation }).download();

    logger.info("hq_file", { uid: me.uid, orgId: me.orgId, aptId, kind, recordId, idx, bytes: buf.length });
    res.set("Content-Type", type);
    res.set("X-Content-Type-Options", "nosniff");
    return res.status(200).send(buf);
  } catch (e) {
    logger.error("hq_file 오류", e);
    return res.status(500).json({ error: "첨부를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요." });
  }
});

// ── 4) 주간 취합 (읽기 전용 계산) — 본사 청사진 2단계 · 2026-11-17 ──────────────
// 한 현장 · 한 주(월~일)의 일지·민원을 날짜 범위로 읽어 weekly.js 로 업무표·다음 주 확인·반복을 계산한다.
// ponytail: 부를 때마다 계산하고 저장하지 않는다. 200곳 월요일 자동 실행과 스냅샷 저장은 청사진 §9-4 —
//   그때 이 계산(buildWeekly)을 그대로 쓴다. 반복을 보려고 앞 3주(21일)를 같이 읽는다.
const { buildWeekly, buildForecast, forecastOrder, FORECAST_DAYS } = require("./weekly");
const WEEKLY_LOOKBACK_DAYS = 21;
const MAX_WEEKLY_LOGS = 120;        // 날짜당 1문서라 28일치면 28 — 넉넉한 상한
const MAX_WEEKLY_COMPLAINTS = 300;
// 날짜 범위의 일지·민원 — 주간 취합과 문제 예측이 같은 자로 읽는다
async function readRecords(apt, from, to) {
  const [ls, cs] = await Promise.all([
    apt.collection("workLogs").where("date", ">=", from).where("date", "<=", to).select("date", "content", "workPhotos").limit(MAX_WEEKLY_LOGS).get(),
    apt.collection("complaints").where("date", ">=", from).where("date", "<=", to).select("date", "title", "content", "status").limit(MAX_WEEKLY_COMPLAINTS).get(),
  ]);
  return {
    logs: ls.docs.map(d => ({ id: d.id, date: text(d.get("date")), content: text(d.get("content")), photoCount: list(d.get("workPhotos")).length })),
    complaints: cs.docs.map(d => ({ id: d.id, date: text(d.get("date")), title: text(d.get("title")), content: text(d.get("content")), status: text(d.get("status")) })),
    truncated: ls.size >= MAX_WEEKLY_LOGS || cs.size >= MAX_WEEKLY_COMPLAINTS,
  };
}
// 화면이 보낸 예시 기록(데모 본사만) — 길이·개수를 자른다
function demoRecords(demo) {
  const cut = (v, n) => text(v).slice(0, n);
  return {
    logs: list(demo?.logs).slice(0, MAX_WEEKLY_LOGS).map(l => ({ id: cut(l?.id, 64), date: cut(l?.date, 10), content: cut(l?.content, 4000), photoCount: Math.min(Number(l?.photoCount) || 0, 20) })),
    complaints: list(demo?.complaints).slice(0, MAX_WEEKLY_COMPLAINTS).map(c => ({ id: cut(c?.id, 64), date: cut(c?.date, 10), title: cut(c?.title, 200), content: cut(c?.content, 4000), status: cut(c?.status, 20) })),
  };
}
exports.hqWeekly = onRequest({ region: ["us-central1", "asia-northeast3"], invoker: "public", timeoutSeconds: 60, memory: "256MiB" }, async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const me = await verifyHq(req, res);
  if (!me) return;

  const body = req.body || {};
  const aptId = body.aptId;
  const start = String(body.start || "");
  const t = Date.parse(start + "T00:00:00Z");
  if (!isDocumentId(aptId) || !/^\d{4}-\d{2}-\d{2}$/.test(start) || Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== start || new Date(t).getUTCDay() !== 1) {
    return res.status(400).json({ error: "현장이나 주(월요일)가 올바르지 않습니다." });
  }
  const day = n => new Date(t + n * 864e5).toISOString().slice(0, 10);
  const from = day(-WEEKLY_LOOKBACK_DAYS), to = day(6);

  try {
    // 데모 본사(demo-hq)는 현장이 앱 안 예시(demo-0…)라 DB 에 없다 — 화면이 보낸 예시 일지·민원으로 계산만 한다
    //   (DB 읽기·저장 없음 · 11-19). 다른 본사는 demo 를 보내도 무시하고 아래 실제 경로(소속 확인 → DB)로 간다.
    if (me.role === "hq" && me.orgId === "demo-hq" && body.demo) {
      const inRange = r => r.date >= from && r.date <= to, demo = demoRecords(body.demo);
      return res.json({ aptId, ...buildWeekly({ start }, demo.logs.filter(inRange), demo.complaints.filter(inRange)), truncated: false });
    }
    const db = getFirestore();
    const apt = await authorizedHqSite(db, me, aptId);
    if (!apt) {
      logger.warn("hq_idor_blocked", { uid: me.uid, orgId: me.orgId, aptId, fn: "hqWeekly" });
      return res.status(403).json({ error: "열람 권한이 없는 현장입니다." });
    }
    // date 는 'YYYY-MM-DD' 글자라 글자 순서 = 날짜 순서. date 가 없는 옛 문서는 범위 조회에서 빠진다(실서버 동작)
    const { logs, complaints, truncated } = await readRecords(apt, from, to);
    logger.info("hq_weekly", { uid: me.uid, orgId: me.orgId, aptId, start, logs: logs.length, complaints: complaints.length });
    // 상한에 걸렸으면 알린다 — 조용히 잘린 취합을 온전한 것처럼 보이지 않게
    res.json({ aptId, ...buildWeekly({ start }, logs, complaints), truncated });
  } catch (e) {
    logger.error("hq_weekly 오류", e);
    res.status(500).json({ error: "주간 취합을 만들지 못했습니다. 잠시 후 다시 시도해 주세요." });
  }
});

exports.hqGuard = { cors, verifyHq, kstToday };   // market.js(사업장 분석)가 같은 문지기를 쓴다 — 함수가 아니라 index.js 에서 안 내보낸다

// ── 5) 문제 예측 (읽기 전용 계산) — 2026-12-25 ──────────────
// 관리 현장 전체의 최근 90일 일지·민원에서 같은 곳·같은 증상이 되풀이된 것을 모아 차례를 매긴다(weekly.js buildForecast).
//   ★확률·예상 날짜를 만들지 않는다 — 몇 번·간격·고친 뒤인지와 근거 원문만 낸다. 저장하지 않는다.
// ponytail: 누를 때마다 전부 읽는다(현장 수 × 90일치 문서 · 한 번에 10원 안쪽). 자주 쓰면 밤에 한 번 계산해 저장하는 쪽으로.
const MAX_FORECAST = 30, FORECAST_BATCH = 20, MAX_FORECAST_SITES = 300;
exports.hqForecast = onRequest({ region: "asia-northeast3", invoker: "public", timeoutSeconds: 60, memory: "256MiB" }, async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const me = await verifyHq(req, res);
  if (!me) return;

  const today = kstToday();
  const from = new Date(Date.parse(today + "T00:00:00Z") - FORECAST_DAYS * 864e5).toISOString().slice(0, 10);
  const reply = (sites, items, truncated) => res.json({
    today, days: FORECAST_DAYS, sites, total: items.length, items: items.sort(forecastOrder).slice(0, MAX_FORECAST), truncated,
  });
  try {
    // 데모 본사는 현장이 앱 안 예시라 DB 에 없다 — hqWeekly 와 같은 길(다른 본사가 보내면 무시)
    const demo = req.body?.demo;
    if (me.role === "hq" && me.orgId === "demo-hq" && Array.isArray(demo)) {
      const sites = demo.slice(0, 20).filter(s => isDocumentId(s?.aptId));
      return reply(sites.length, sites.flatMap(s => {
        const r = demoRecords(s);
        return buildForecast(today, r.logs, r.complaints).map(x => ({ aptId: s.aptId, ...x }));
      }), false);
    }
    const db = getFirestore();
    // 소속 원본(orgs/{orgId}/buildings)에 있는 현장만 읽는다 — 개발자는 소속이 없어 전체(hqSites 와 같다)
    const snap = await (me.role === "dev" ? db.collection("apartments") : orgSites(db, me.orgId)).get();
    const ids = snap.docs.map(d => d.id).slice(0, MAX_FORECAST_SITES), items = [];
    let truncated = snap.docs.length > ids.length;
    for (let i = 0; i < ids.length; i += FORECAST_BATCH) {
      await Promise.all(ids.slice(i, i + FORECAST_BATCH).map(async aptId => {
        const r = await readRecords(db.collection("apartments").doc(aptId), from, today);
        truncated = truncated || r.truncated;
        items.push(...buildForecast(today, r.logs, r.complaints).map(x => ({ aptId, ...x })));
      }));
    }
    logger.info("hq_forecast", { uid: me.uid, orgId: me.orgId || "dev", sites: ids.length, items: items.length });
    return reply(ids.length, items, truncated);
  } catch (e) {
    logger.error("hq_forecast 오류", e);
    return res.status(500).json({ error: "문제 예측을 만들지 못했습니다. 잠시 후 다시 시도해 주세요." });
  }
});
