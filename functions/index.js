/**
 * 단지ON Cloud Functions — Phase 3
 * Custom Claims 관리 + 아파트 프로비저닝 + 인프라 유틸
 */

const { setGlobalOptions } = require("firebase-functions");
const { onRequest } = require("firebase-functions/https");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const crypto = require("crypto");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");

// Admin SDK 초기화 — Cloud Functions 실행 환경에서 자동으로 서비스 계정 자격증명 사용
initializeApp();

// 비용 안전장치: 동시에 떠있을 수 있는 인스턴스 최대 10개
// invoker: "public" — Gen2 기본은 비공개. HTTP 호출 자체를 받기 위해 공개.
//                     실제 보호는 각 함수 내부의 Bearer ADMIN_SECRET 검증이 담당.
setGlobalOptions({ maxInstances: 10, invoker: "public" });

// Firebase Secret Manager에 저장된 관리자 시크릿 참조
// 배포 전 반드시 먼저 생성: firebase functions:secrets:set ADMIN_SECRET
const adminSecret = defineSecret("ADMIN_SECRET");

// ── 상수 ────────────────────────────────────────────────────────────────────
// dev = 개발자 전체 관제(읽기 전용, functions/hq.js verifyHq 참고). aptId 없이 붙인다.
const VALID_ROLES = ["staff", "officer", "viewer", "dev"];
const VALID_PLANS = ["standard", "demo"];

// ── 공통 인증 헬퍼 ──────────────────────────────────────────────────────────
// 보안(F-6): 타이밍 공격 방지 상수시간 비교 — 길이가 다르면 즉시 false(길이 자체는 비밀 아님)
function timingSafeCompare(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function checkAdminAuth(req, res) {
  const provided = (req.headers["authorization"] ?? "")
    .replace(/^Bearer\s+/i, "")
    .trim();
  if (!adminSecret.value() || !timingSafeCompare(provided, adminSecret.value())) {
    logger.warn("인증 실패", { ip: req.ip, path: req.path });
    res.status(401).json({ ok: false, error: "인증 실패" });
    return false;
  }
  return true;
}

/**
 * 신규 아파트 문서 생성.
 *
 * 사용법:
 *   curl -X POST \
 *        -H "Authorization: Bearer <ADMIN_SECRET>" \
 *        -H "Content-Type: application/json" \
 *        -d '{"aptId":"demo-apt","name":"데모 아파트","plan":"demo"}' \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/createApartment
 *
 * plan: standard(기본) | demo. demo는 seedDemoData 함수가 시드 가능한 표시
 * 멱등성: aptId가 이미 존재하면 409 반환 (중복 생성 방지)
 */
exports.createApartment = onRequest(
  { invoker: "public", secrets: [adminSecret] },
  async (req, res) => {
    if (!checkAdminAuth(req, res)) return;
    if (req.method !== "POST") {
      res.status(405).json({ ok: false, error: "POST만 허용" });
      return;
    }

    const { name, aptId, plan } = req.body ?? {};
    if (!name || !aptId) {
      res.status(400).json({ ok: false, error: "name, aptId 필수" });
      return;
    }
    // 경로 인젝션 방지 — 소문자 영숫자와 하이픈만
    if (!/^[a-z0-9-]+$/.test(aptId)) {
      res.status(400).json({ ok: false, error: "aptId는 소문자 영숫자와 하이픈만 허용" });
      return;
    }
    const planValue = plan ?? "standard";
    if (!VALID_PLANS.includes(planValue)) {
      res.status(400).json({ ok: false, error: `plan은 ${VALID_PLANS.join(", ")} 중 하나여야 함` });
      return;
    }

    const db = getFirestore();
    const aptRef = db.collection("apartments").doc(aptId);
    const existing = await aptRef.get();
    if (existing.exists) {
      res.status(409).json({ ok: false, error: `이미 존재하는 aptId: ${aptId}` });
      return;
    }

    await aptRef.set({
      name,
      active: true,
      plan: planValue,
      createdAt: FieldValue.serverTimestamp(),
    });

    logger.info(`아파트 생성: ${aptId} (${name}, plan=${planValue})`);
    res.json({ ok: true, aptId, name, plan: planValue });
  }
);

/**
 * 특정 사용자에게 Custom Claims 부여 (범용).
 * 기존 claims는 merge됨 (setCustomUserClaims는 전체 교체이므로 먼저 읽어서 합침).
 *
 * 사용법:
 *   curl -X POST \
 *        -H "Authorization: Bearer <ADMIN_SECRET>" \
 *        -H "Content-Type: application/json" \
 *        -d '{"email":"user@example.com","aptId":"demo-apt","role":"staff"}' \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/assignUserClaims
 *
 * role 허용값: staff | officer | viewer
 * 완료 후: 사용자가 로그아웃 → 재로그인해야 토큰에 반영됨
 */
exports.assignUserClaims = onRequest(
  { invoker: "public", secrets: [adminSecret] },
  async (req, res) => {
    if (!checkAdminAuth(req, res)) return;
    if (req.method !== "POST") {
      res.status(405).json({ ok: false, error: "POST만 허용" });
      return;
    }

    const { email, aptId, role } = req.body ?? {};
    // ★dev(개발자 전체 관제)는 aptId를 주지 않는다 — 붙이는 순간 보안규칙이 그 아파트를
    //   실제로 열어준다. 본사 계정에 aptId를 안 주는 것과 같은 이유다(functions/hq.js 주석).
    const isDev = role === "dev";
    if (!email || !role || (!aptId && !isDev)) {
      res.status(400).json({ ok: false, error: "email, role 필수 (dev 외에는 aptId도 필수)" });
      return;
    }
    if (!VALID_ROLES.includes(role)) {
      res.status(400).json({ ok: false, error: `role은 ${VALID_ROLES.join(", ")} 중 하나여야 함` });
      return;
    }

    const auth = getAuth();
    let user;
    try {
      user = await auth.getUserByEmail(email);
    } catch (err) {
      res.status(404).json({ ok: false, error: `계정 없음: ${email}` });
      return;
    }

    // 기존 claims 읽어서 merge — setCustomUserClaims는 전체 교체이므로 필수
    const existingClaims = (await auth.getUser(user.uid)).customClaims ?? {};
    const newClaims = isDev
      ? { ...existingClaims, role, aptId: null, orgId: null }   // 소속 없음 — 규칙이 아무 아파트도 안 연다
      : { ...existingClaims, aptId, role };
    await auth.setCustomUserClaims(user.uid, newClaims);

    logger.info(`claims 설정: ${email}`, newClaims);
    res.json({ ok: true, email, uid: user.uid, claims: newClaims });
  }
);

/**
 * users/{uid} Firestore 문서 생성.
 * 클라이언트 auth.js가 로그인 시 이 문서를 읽어 role/title을 화면에 반영함.
 * 보안규칙상 클라이언트는 users/* write 불가 → Admin SDK로만 생성 가능.
 *
 * 사용법:
 *   curl -X POST \
 *        -H "Authorization: Bearer <ADMIN_SECRET>" \
 *        -H "Content-Type: application/json" \
 *        -d '{"email":"user@example.com","aptId":"demo-apt","role":"staff","title":"관리소장"}' \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/createUserDoc
 *
 * role 허용값: staff | officer | viewer
 * title: 자유 문자열 (예: 관리소장, 회장, 부회장, 감사)
 * 이미 존재하면 409 반환 (실수로 덮어쓰기 방지)
 */
exports.createUserDoc = onRequest(
  { invoker: "public", secrets: [adminSecret] },
  async (req, res) => {
    if (!checkAdminAuth(req, res)) return;
    if (req.method !== "POST") {
      res.status(405).json({ ok: false, error: "POST만 허용" });
      return;
    }

    const { email, aptId, role, title, name } = req.body ?? {};
    const isDevDoc = role === "dev";
    if (!email || !role || !title || (!aptId && !isDevDoc)) {
      res.status(400).json({ ok: false, error: "email, role, title 필수 (dev 외에는 aptId도 필수)" });
      return;
    }
    if (!VALID_ROLES.includes(role)) {
      res.status(400).json({ ok: false, error: `role은 ${VALID_ROLES.join(", ")} 중 하나여야 함` });
      return;
    }

    const auth = getAuth();
    let user;
    try {
      user = await auth.getUserByEmail(email);
    } catch (err) {
      res.status(404).json({ ok: false, error: `계정 없음: ${email}` });
      return;
    }

    const db = getFirestore();
    const userRef = db.collection("users").doc(user.uid);
    const existing = await userRef.get();
    if (existing.exists) {
      res.status(409).json({ ok: false, error: `이미 존재하는 user 문서: ${email}` });
      return;
    }

    // ★신규 계정은 최초 로그인 때 비밀번호를 반드시 바꾸게 한다.
    //   초기 비밀번호는 만든 사람(대표)이 알고 있다 — 안 바꾸면 그 사람이 계속 들어갈 수 있고,
    //   "기록은 사후에 조작되지 않는다"는 제품의 핵심 주장이 성립하지 않는다.
    // name = 실명. 공문 기안자란에 들어간다 — title(직책)은 이름을 대신할 수 없다.
    // 선택값이라 안 주면 필드를 아예 안 만든다(빈 문자열이 남으면 "있다"로 읽힌다).
    const doc = { role, title, email, mustChangePw: true, createdAt: FieldValue.serverTimestamp() };
    if (name) doc.name = String(name).trim().slice(0, 40);
    if (!isDevDoc) doc.aptId = aptId;    // dev는 소속이 없다
    await userRef.set(doc);

    logger.info(`user 문서 생성: ${email} (${user.uid})`, { aptId, role, title });
    res.json({ ok: true, email, uid: user.uid, aptId, role, title });
  }
);

/**
 * 데모/신규 아파트 셋업 한 방에 끝내는 묶음 함수.
 * createApartment + assignUserClaims + createUserDoc을 순차 실행.
 * 각 단계 멱등: 이미 처리된 상태면 스킵하고 다음으로 진행 (재시도 안전).
 *
 * 전제조건: Firebase Console에서 계정(email)이 이미 만들어져 있어야 함.
 *
 * 사용법:
 *   curl -X POST \
 *        -H "Authorization: Bearer <ADMIN_SECRET>" \
 *        -H "Content-Type: application/json" \
 *        -d '{"aptId":"demo-apt","name":"데모 아파트","email":"demo@example.com","role":"staff","title":"관리소장","plan":"demo"}' \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/provisionApartment
 *
 * plan: standard(기본) | demo. 데모 아파트면 "demo" 명시 → seedDemoData 호출 가능
 * 응답 예: { ok: true, steps: { apartment: {status:"created"}, claims: {...}, userDoc: {status:"created"} } }
 */
exports.provisionApartment = onRequest(
  { invoker: "public", secrets: [adminSecret] },
  async (req, res) => {
    if (!checkAdminAuth(req, res)) return;
    if (req.method !== "POST") {
      res.status(405).json({ ok: false, error: "POST만 허용" });
      return;
    }

    // ★name 은 아파트 이름이다(apartments/{aptId}.name). 사람 실명은 userName 으로 받는다 —
    //   같은 이름을 쓰면 현장명이 기안자란에 들어간다.
    const { aptId, name, email, role, title, plan, userName } = req.body ?? {};
    if (!aptId || !name || !email || !role || !title) {
      res.status(400).json({ ok: false, error: "aptId, name, email, role, title 필수" });
      return;
    }
    if (!/^[a-z0-9-]+$/.test(aptId)) {
      res.status(400).json({ ok: false, error: "aptId는 소문자 영숫자와 하이픈만 허용" });
      return;
    }
    const SITE_ROLES = ["staff", "officer", "viewer"];
    if (!SITE_ROLES.includes(role)) {
      res.status(400).json({ ok: false, error: `role은 ${SITE_ROLES.join(", ")} 중 하나여야 함` });
      return;
    }
    const planValue = plan ?? "standard";
    if (!VALID_PLANS.includes(planValue)) {
      res.status(400).json({ ok: false, error: `plan은 ${VALID_PLANS.join(", ")} 중 하나여야 함` });
      return;
    }

    const auth = getAuth();
    const db = getFirestore();

    // 0) 사용자 계정 사전 확인 — 없으면 다른 단계 시작 안 함
    let user;
    try {
      user = await auth.getUserByEmail(email);
    } catch (err) {
      res.status(404).json({
        ok: false,
        error: `계정 없음: ${email}. Firebase Console → Authentication에서 먼저 생성하세요.`,
      });
      return;
    }

    const steps = {};

    // 1) 아파트 문서 — 이미 있으면 스킵
    const aptRef = db.collection("apartments").doc(aptId);
    const aptSnap = await aptRef.get();
    if (aptSnap.exists) {
      steps.apartment = { status: "exists", name: aptSnap.data().name, plan: aptSnap.data().plan };
    } else {
      await aptRef.set({
        name,
        active: true,
        plan: planValue,
        createdAt: FieldValue.serverTimestamp(),
      });
      steps.apartment = { status: "created", name, plan: planValue };
    }

    // 2) Custom Claims merge — 항상 set (멱등, 같은 값이어도 OK)
    const userRef = db.collection("users").doc(user.uid);
    const userSnap = await userRef.get();
    const existingClaims = (await auth.getUser(user.uid)).customClaims ?? {};
    // 신규 계정(users 문서 없음)만 최초 로그인 비번 변경을 건다 — 이미 비번을 바꾼 기존 계정은 재실행해도 잠그지 않는다.
    const baseClaims = { ...existingClaims, aptId, role };
    const needPwChange = !userSnap.exists || (existingClaims.mustChangePw === true && !existingClaims.pwBase);
    const newClaims = needPwChange ? await require("./invite").withPwBase(user.uid, baseClaims) : baseClaims;
    await auth.setCustomUserClaims(user.uid, newClaims);
    steps.claims = { status: "set", claims: newClaims };

    // 3) users/{uid} 문서 — 이미 있으면 스킵
    if (userSnap.exists) {
      steps.userDoc = { status: "exists" };
    } else {
      await userRef.set({
        mustChangePw: true,   // 최초 로그인 시 비밀번호 변경 강제(createUserDoc 주석 참고)
        aptId,
        role,
        title,
        email,
        // 실명(공문 기안자란). 선택값이라 없으면 필드 자체를 만들지 않는다.
        ...(userName ? { name: String(userName).trim().slice(0, 40) } : {}),
        createdAt: FieldValue.serverTimestamp(),
      });
      steps.userDoc = { status: "created" };
    }

    logger.info(`프로비저닝 완료: ${aptId} ← ${email}`, steps);
    res.json({ ok: true, aptId, email, uid: user.uid, steps });
  }
);

/**
 * 데모 아파트에 영업 시연용 샘플 데이터 시드.
 *
 * 안전판:
 *   1) apartments/{aptId}.plan === "demo" 만 허용 (실 운영 데이터 보호)
 *   2) 컬렉션별 멱등 — 이미 데이터 있는 컬렉션은 스킵, 비어있는 컬렉션만 채움
 *      → 결재 데이터 추가하려고 재호출해도 기존 민원/업무일지/일정은 유지됨
 *   3) overwrite:true 옵션 — 기존 문서를 전부 삭제하고 새 시드로 교체 (데모 데이터 갱신용)
 *      → 시드 내용을 바꾼 뒤 재시드할 때 사용. 안전판 1(plan==demo)은 그대로 적용
 *
 * 시드 내용:
 *   - complaints 5건, workLogs 5건, events 5건
 *   - approvals 6건 (공문 3건 + 지출품의서 3건, 다양한 결재 상태)
 *   - meetings 2건
 *
 * 사용법:
 *   curl -X POST \
 *        -H "Authorization: Bearer <ADMIN_SECRET>" \
 *        -H "Content-Type: application/json" \
 *        -d '{"aptId":"demo-apt"}' \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/seedDemoData
 *
 * 응답: { ok: true, seeded: {...추가된 컬렉션}, skipped: {...이미 있어 건너뛴 컬렉션} }
 */
exports.seedDemoData = onRequest(
  { invoker: "public", secrets: [adminSecret] },
  async (req, res) => {
    if (!checkAdminAuth(req, res)) return;
    if (req.method !== "POST") {
      res.status(405).json({ ok: false, error: "POST만 허용" });
      return;
    }

    const { aptId, overwrite } = req.body ?? {};
    if (!aptId) {
      res.status(400).json({ ok: false, error: "aptId 필수" });
      return;
    }
    if (!/^[a-z0-9-]+$/.test(aptId)) {
      res.status(400).json({ ok: false, error: "aptId 형식 오류" });
      return;
    }

    const db = getFirestore();
    const aptRef = db.collection("apartments").doc(aptId);

    // 안전판 1: 아파트 존재 + plan === "demo"
    const aptSnap = await aptRef.get();
    if (!aptSnap.exists) {
      res.status(404).json({ ok: false, error: `아파트 없음: ${aptId}` });
      return;
    }
    const aptData = aptSnap.data();
    if (aptData.plan !== "demo") {
      res.status(403).json({
        ok: false,
        error: `plan이 "demo"인 아파트에만 시드 가능 (현재: ${aptData.plan}). 실 운영 데이터 보호용 안전장치.`,
      });
      return;
    }

    // 날짜 헬퍼 — KST 기준 YYYY-MM-DD
    const dayStr = (offset) => {
      const kst = new Date(Date.now() + 9 * 3600 * 1000 + offset * 86400 * 1000);
      return kst.toISOString().slice(0, 10);
    };

    // ── 시드 데이터 정의 ────────────────────────────────────────────────────
    const complaints = [
      { date: dayStr(-7),  title: "승강기 소음 민원",        content: "승강기 소음 민원\n2호기 운행 시 금속 마찰음 발생. 입점 매장에서 응대 중 소음 호소. 승강기 업체 점검 요청 예정.", status: "처리중", memo: "" },
      { date: dayStr(-5),  title: "공용화장실 누수 신고",     content: "공용화장실 누수 신고\n4층 공용화장실 천장에서 누수. 위층 5층 식당 바닥 배수관 문제로 추정. 임차인 입회하에 점검 완료.", status: "완료",   memo: "배수관 보수 종료" },
      { date: dayStr(-3),  title: "간판 무단 설치 신고",     content: "간판 무단 설치 신고\n3층 신규 입점 매장이 공용 외벽에 무단으로 돌출 간판 설치. 옥외광고물 신고 및 위치 조정 안내.", status: "완료",   memo: "" },
      { date: dayStr(-2),  title: "야간 영업 소음 분쟁",     content: "야간 영업 소음 분쟁\n1층 주점 야간 영업 소음으로 인근 입점주 항의. 영업시간·방음 관련 안내문 전달 후 경과 관찰.", status: "처리중", memo: "" },
      { date: dayStr(-1),  title: "주차 분쟁 민원",          content: "주차 분쟁 민원\n지하 주차장 상주 직원 구역에 방문 고객 차량 장시간 주차. 주차 구획·시간 안내 재공지 예정.", status: "처리중", memo: "" },
    ];

    const workLogs = [
      { date: dayStr(-7), content: "승강기 정기 점검 입회. 2호기 와이어 마모 발견 → 교체 견적 요청." },
      { date: dayStr(-5), content: "공용화장실 4개 층 청소 상태 점검 + 소모품 보충. 4층 배수관 누수 업체 접수." },
      { date: dayStr(-3), content: "공용부 LED 전등 12개 교체. 2~3층 복도 라인 완료." },
      { date: dayStr(-2), content: "옥상 방수 및 외벽 간판 안전 점검. 옥상 균열 1곳 발견, 보수 견적 의뢰." },
      { date: dayStr(-1), content: "공동현관 자동문 센서 점검. 관리단 회의 자료 정리 및 공실 매장 임대 문의 응대." },
    ];

    const events = [
      { date: dayStr(0),   text: "공용 관리비 고지서 발송일" },
      { date: dayStr(3),   text: "관리단 회의 (오후 7시)" },
      { date: dayStr(7),   text: "소방시설 종합점검 (오전 10시)" },
      { date: dayStr(14),  text: "승강기 정기검사" },
      { date: dayStr(28),  text: "정화조 청소 + 월간 안전점검 보고 마감" },
    ];

    // 결재 본문 HTML 헬퍼 — 양식 픽셀 정렬 흉내내지 않고 시연 가독성 우선
    const docHtml = (title, body) => `<div style="padding:30px; font-family:'Pretendard',sans-serif; line-height:1.8;">
  <h2 style="text-align:center; font-size:18pt; margin-bottom:30px; letter-spacing:5px;">${title}</h2>
  <div style="white-space:pre-line; font-size:14px;">${body}</div>
  <p style="text-align:right; margin-top:40px; font-weight:bold; letter-spacing:2px;">${aptData.name} 관리사무소</p>
</div>`;
    const expHtml = (title, amount, body) => `<div style="padding:30px; font-family:'Pretendard',sans-serif; line-height:1.8;">
  <h2 style="text-align:center; font-size:18pt; margin-bottom:24px;">지 출 품 의 서</h2>
  <table style="width:100%; border-collapse:collapse; margin-bottom:24px;">
    <tr><th style="border:1px solid #000; padding:8px; background:#F1F5F9; width:120px;">건명</th><td style="border:1px solid #000; padding:8px;">${title}</td></tr>
    <tr><th style="border:1px solid #000; padding:8px; background:#F1F5F9;">금액</th><td style="border:1px solid #000; padding:8px; font-weight:bold;">${amount}</td></tr>
  </table>
  <div style="white-space:pre-line; font-size:14px;">${body}</div>
  <p style="text-align:right; margin-top:40px; font-weight:bold;">${aptData.name} 관리사무소</p>
</div>`;

    const approvals = [
      // 1) 결재완료 — 공문
      {
        title: "공용 관리비 조정 안내 공문",
        date: dayStr(-15), status: "승인",
        vpStatus: "승인", presStatus: "승인",
        html: docHtml("공용 관리비 조정 안내", "입점주 및 임차인 여러분께 알려드립니다.\n\n2026년 6월부로 공용 관리비 단가가 일부 조정됩니다.\n공용 전기료 인상 및 청소·경비 용역비 변동에 따른 것으로,\n세부 산출 내역은 관리사무소에 비치된 자료를 참고해주시기 바랍니다.\n\n감사합니다."),
        rawData: {},
      },
      // 2) 결재중 (vp 승인, pres 대기) — 공문
      {
        title: "정기 방역소독 시행 안내",
        date: dayStr(-3), status: "대기",
        vpStatus: "승인", presStatus: "대기",
        html: docHtml("정기 방역소독 시행 안내", "다음과 같이 공용부 정기 방역소독을 시행합니다.\n\n- 일시: 매월 둘째 주 화요일 오전 10시 (영업 시작 전)\n- 대상: 공용부 전체 (계단, 복도, 공용화장실, 지하 주차장)\n- 식당가 입점 매장은 별도 일정 협의\n- 업체: (주)○○방역\n\n입점주 여러분의 협조 부탁드립니다."),
        rawData: {},
      },
      // 3) 새로 상신 (둘 다 대기) — 공문
      {
        title: "소방시설 종합점검 협조 공지",
        date: dayStr(-1), status: "대기",
        vpStatus: "대기", presStatus: "대기",
        html: docHtml("소방시설 종합점검 협조 공지", "법정 소방시설 종합점검을 다음과 같이 실시합니다.\n\n- 일시: 다음 주 월요일 오전 9시 ~ 오후 6시\n- 점검 중 일부 층 화재 셔터·스프링클러 작동 시험\n- 각 매장 내 소화기 및 피난통로 확보 점검 동반\n\n점검 시 입점 매장 출입이 필요하니 협조 부탁드립니다."),
        rawData: {},
      },
      // 4) 결재완료 — 지출품의
      {
        type: "expense",
        title: "[지출품의] 승강기 와이어 교체",
        date: dayStr(-10), status: "승인",
        vpStatus: "승인", presStatus: "승인",
        html: expHtml("승강기 2호기 와이어 교체", "₩ 2,800,000원", "정기 점검 시 와이어 마모 발견.\n입점 매장 이용객 안전 운행을 위해 교체가 필요합니다.\n\n- 업체: (주)○○승강기\n- 견적: 280만원 (부가세 포함)\n- 작업 일정: 다음 주 수요일 영업 시작 전"),
        rawData: { expDate: dayStr(-10), expTitle: "승강기 2호기 와이어 교체", expNote: "안전 점검 결과 즉시 교체 권장", expPhotos: [] },
      },
      // 5) 결재중 (vp 승인, pres 대기) — 지출품의
      {
        type: "expense",
        title: "[지출품의] 옥상 방수 보수 공사",
        date: dayStr(-2), status: "대기",
        vpStatus: "승인", presStatus: "대기",
        html: expHtml("옥상 방수 보수 공사", "₩ 5,500,000원", "옥상 균열 1곳 발견.\n장마철 최상층 매장 누수 방지를 위해 시급한 보수 필요.\n\n- 업체: (주)○○방수\n- 견적: 550만원\n- 작업 기간: 약 3일"),
        rawData: { expDate: dayStr(-2), expTitle: "옥상 방수 보수 공사", expNote: "장마 전 시급한 작업", expPhotos: [] },
      },
      // 6) 반려 — 지출품의
      {
        type: "expense",
        title: "[지출품의] 주차장 LED 전체 교체",
        date: dayStr(-8), status: "반려",
        vpStatus: "반려", presStatus: "대기",
        html: expHtml("지하 주차장 LED 전체 교체", "₩ 12,000,000원", "지하 주차장 형광등 노후로 LED로 전체 교체 제안.\n\n- 업체: (주)○○조명\n- 견적: 1,200만원"),
        rawData: { expDate: dayStr(-8), expTitle: "지하 주차장 LED 전체 교체", expNote: "단계적 교체로 변경 검토 필요 (반려 사유)", expPhotos: [] },
      },
    ];

    const meetings = [
      {
        title: "정기 관리단 회의록",
        date: dayStr(-7), status: "등록",
        html: `<div style="padding:30px; font-family:'Pretendard',sans-serif; line-height:1.8;"><h2 style="text-align:center; font-size:18pt; margin-bottom:24px;">정기 관리단 회의록</h2><p><b>일시:</b> ${dayStr(-7)} 오후 7시</p><p><b>장소:</b> 관리사무소 회의실</p><p><b>참석:</b> 구분소유자·입점주 대표 7명, 관리소장</p><h3 style="margin-top:20px;">안건</h3><ol style="padding-left:20px;"><li>공용 관리비 조정안 검토</li><li>옥상 방수 공사 일정 협의</li><li>지하 주차장 LED 교체 단계적 진행 결정</li></ol><p style="text-align:center; margin-top:40px; font-size:16pt; font-weight:bold; letter-spacing:5px;">${aptData.name}</p></div>`,
        rawData: {},
      },
      {
        title: "임시 회의록 — 식당가 누수 사고 대응",
        date: dayStr(-30), status: "등록",
        html: `<div style="padding:30px; font-family:'Pretendard',sans-serif; line-height:1.8;"><h2 style="text-align:center; font-size:18pt; margin-bottom:24px;">임시 회의록</h2><p><b>일시:</b> ${dayStr(-30)} 오후 8시</p><p><b>안건:</b> 5층 식당 → 4층 공용화장실 누수 사고 대응 방안</p><p>긴급 배수관 보수 후 추가 점검 일정 확정. 임차인 영업 피해 최소화 위해 야간 작업 진행.</p><p style="text-align:center; margin-top:40px; font-size:16pt; font-weight:bold; letter-spacing:5px;">${aptData.name}</p></div>`,
        rawData: {},
      },
    ];

    // ── 컬렉션별 멱등 시드 ──────────────────────────────────────────────────
    //   overwrite=true 면 기존 문서를 전부 삭제하고 새로 시드 (데모 데이터 교체용).
    //   안전판은 그대로 — plan === "demo" 아파트에만 동작하므로 실 운영 데이터는 영향 없음.
    const seeded = {};
    const skipped = {};
    const overwritten = {};

    async function clearCollection(colName) {
      const snap = await aptRef.collection(colName).get();
      if (snap.empty) return 0;
      // batch 최대 500 write 제한 대비 청크 분할
      let removed = 0;
      let batch = db.batch();
      let count = 0;
      for (const doc of snap.docs) {
        batch.delete(doc.ref);
        removed++; count++;
        if (count === 450) { await batch.commit(); batch = db.batch(); count = 0; }
      }
      if (count > 0) await batch.commit();
      return removed;
    }

    async function seedIfEmpty(colName, items, transform) {
      if (overwrite) {
        const removed = await clearCollection(colName);
        if (removed > 0) overwritten[colName] = removed;
      } else {
        const existing = await aptRef.collection(colName).limit(1).get();
        if (!existing.empty) {
          skipped[colName] = "already has data";
          return;
        }
      }
      const batch = db.batch();
      for (const item of items) {
        const ref = aptRef.collection(colName).doc();
        batch.set(ref, transform(item));
      }
      await batch.commit();
      seeded[colName] = items.length;
    }

    await seedIfEmpty("complaints", complaints, (c) => ({
      ...c, tags: [], photos: [],
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }));
    await seedIfEmpty("workLogs", workLogs, (w) => ({
      ...w, workPhotos: [], tags: [],
      timestamp: FieldValue.serverTimestamp(),
    }));
    await seedIfEmpty("events", events, (e) => e);
    await seedIfEmpty("approvals", approvals, (a) => ({
      ...a, timestamp: FieldValue.serverTimestamp(),
    }));
    await seedIfEmpty("meetings", meetings, (m) => ({
      ...m, timestamp: FieldValue.serverTimestamp(),
    }));

    logger.info(`데모 시드 완료: ${aptId}`, { seeded, skipped, overwritten });
    res.json({ ok: true, aptId, seeded, skipped, overwritten });
  }
);

// ── 배포 확인용 핑 (추후 삭제 예정) ────────────────────────────────────────
exports.ping = onRequest((req, res) => {
  logger.info("ping 호출됨");
  res.json({
    ok: true,
    message: "Cloud Functions 정상 작동",
    timestamp: new Date().toISOString(),
    // 보안(F-7): 무인증 엔드포인트에 런타임 버전 노출 금지 (핑거프린팅 방지)
  });
});

/**
 * 본사(HQ) 프로비저닝 — 조직 생성 + 산하 건물 연결 + 본사 계정 claims 발급
 *
 * ★이 함수는 반드시 checkAdminAuth로 시작한다.
 *   setGlobalOptions의 invoker:"public"(§3.6) 때문에 새 함수도 자동으로 인터넷에 열린다.
 *   admin 검증을 빠뜨리면 누구나 자기 계정에 hq claims를 발급받아 남의 건물을 열람할 수 있다.
 *
 * 사용:
 *   curl -X POST -H "Authorization: Bearer $ADMIN_SECRET" -H "Content-Type: application/json" \
 *        -d '{"orgId":"wm-hanul","name":"한울위탁관리","email":"hq@example.com","aptIds":["sample-site-1"]}' \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/provisionOrg
 *
 * 멱등성: 같은 값으로 다시 호출해도 안전(merge/set). 건물 연결은 추가만 하고 기존 것을 지우지 않는다.
 *   연결 해제는 orgs/{orgId}/buildings/{aptId} 문서를 콘솔에서 삭제.
 */
exports.provisionOrg = onRequest({ invoker: "public", secrets: [adminSecret] }, async (req, res) => {
  if (!checkAdminAuth(req, res)) return;   // ★첫 줄. 절대 빼지 말 것

  const { orgId, name, email, aptIds, types } = req.body ?? {};
  if (!orgId || !name) {
    res.status(400).json({ ok: false, error: "orgId, name 필수" });
    return;
  }
  if (!/^[a-z0-9-]+$/.test(orgId)) {
    res.status(400).json({ ok: false, error: "orgId는 소문자 영숫자와 하이픈만 허용" });
    return;
  }

  try {
    const db = getFirestore();
    const auth = getAuth();
    const orgRef = db.collection("orgs").doc(orgId);
    // demo:true 면 로그인 화면에 코드 없이 뜬다(listDemoSites) — 영업 시연용 조직에만 붙일 것
    const orgDoc = { name, updatedAt: FieldValue.serverTimestamp() };
    if (req.body?.demo === true) orgDoc.demo = true;
    await orgRef.set(orgDoc, { merge: true });

    // 산하 건물 연결 — 실재하는 아파트만. 오타로 없는 건물을 엮으면 조용히 빈 카드가 뜬다.
    const linked = [];
    const missing = [];
    for (const aptId of Array.isArray(aptIds) ? aptIds : []) {
      if (!/^[a-z0-9-]+$/.test(aptId)) { missing.push(aptId); continue; }
      const aptSnap = await db.collection("apartments").doc(aptId).get();
      if (!aptSnap.exists) { missing.push(aptId); continue; }
      await orgRef.collection("buildings").doc(aptId).set({
        aptId,
        name: aptSnap.get("name") || aptId,
        type: (types && types[aptId]) || "",   // 상가/오피스텔/지식산업센터 (본사 마스터뷰 라벨)
        linkedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      linked.push(aptId);
    }

    // 본사 계정 claims — ★aptId를 주지 않는다.
    //   주는 순간 보안규칙이 그 건물을 실제로 열어주고, auth.js가 단일건물 흐름으로 빠져
    //   마스터뷰가 아니라 소장 화면이 뜬다.
    let claimed = null;
    if (email) {
      const user = await auth.getUserByEmail(email);
      const existing = user.customClaims ?? {};
      // setCustomUserClaims는 전체 교체 — 기존 claims를 읽어 merge (§3.5)
      const next = { ...existing, orgId, role: "hq" };
      delete next.aptId;                      // 소장→본사 전환 시 잔존 aptId 제거
      await auth.setCustomUserClaims(user.uid, next);
      await db.collection("users").doc(user.uid).set({
        orgId, role: "hq", title: "본사", email, updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      claimed = user.uid;
    }

    logger.info(`본사 프로비저닝: ${orgId}`, { linked: linked.length, missing: missing.length, claimed });
    res.json({ ok: true, orgId, name, linked, missing, claimed,
      note: claimed ? "해당 계정은 로그아웃 후 재로그인해야 본사 화면이 뜹니다." : "계정 미지정(조직·건물만 생성)" });
  } catch (e) {
    logger.error("provisionOrg 오류", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 분쟁 도우미 (참고챗봇 → Firebase+Gemini 이식, functions/dispute.js) ──────
exports.disputeChat = require("./dispute").disputeChat;
// 앱 AI 공통 프록시 (공문 다듬기·회의 안건·간편기록 추출) — 클라이언트 키 노출 제거
exports.geminiText = require("./gemini").geminiText;
// 본사(HQ) 읽기 전용 뷰 — 규칙 변경 없이 함수가 유일 관문 (functions/hq.js)
exports.hqMessages = require("./messages").hqMessages;
exports.hqSites = require("./hq").hqSites;
exports.refreshApprovalSummary = require("./approvalSummary").refreshApprovalSummary;
exports.hqSiteData = require("./hq").hqSiteData;
exports.hqFile = require("./hq").hqFile;   // 2-30 결재 첨부 — 주소 대신 바이트(본사 화면 안에서만)
exports.hqWeekly = require("./hq").hqWeekly;   // 2026-11-17 주간 취합 — 읽기 전용 계산(저장 안 함)
exports.hqForecast = require("./hq").hqForecast;   // 2026-12-25 문제 예측 — 되풀이된 고장·누수(읽기 전용 계산)
exports.hqMarket = require("./market").hqMarket;   // 2026-12-25 사업장 분석 — 공공자료 조회(DB 를 읽지 않는다)
// 승강기 정기검사 만료일 → 법정점검 D-day 자동 등록 (functions/elevator.js)
exports.syncElevatorCheckups = require("./elevator").syncElevatorCheckups;
// 기상청 ASOS 일자료 → 관리일지 헤더 날씨 (functions/weather.js)
//   누수·동파 보험 청구에서 그날의 강수·한파가 인과관계 근거가 된다.
exports.getWeather = require("./weather").getWeather;
// 매일 07:00 KST — 전날 날씨를 자동 기록(사람이 화면을 열었는지와 무관)
exports.backfillWeather = require("./weather").backfillWeather;

// 초대코드 — 로그인 화면의 현장 하드코딩 제거(§invite.js 주석 참고)
exports.resolveSite = require("./invite").resolveSite;
exports.issueInviteCode = require("./invite").issueInviteCode;
exports.listDemoSites = require("./invite").listDemoSites;
exports.clearMustChangePw = require("./invite").clearMustChangePw;

// 현장·계정 일괄 개설 — 여러 현장 온보딩용 (판매 전 점검 D5, functions/bulk.js)
//   provisionApartment와 달리 Auth 계정 생성까지 한다. 전부 검사한 뒤에 하나라도 만든다.
exports.provisionBulk = require("./bulk").provisionBulk;
// 비밀번호 분실 복구 (판매 전 점검 B6) — 임시 비밀번호 재발급 + 강제 변경 + 세션 무효화
//   ★이게 있어야 B5의 서버 측 강제를 켤 수 있다(잠긴 계정을 푸는 유일한 수단)
exports.resetUserPassword = require("./bulk").resetUserPassword;

// 개인정보 파기 — 계약 종료 시 현장 하나를 통째로 (판매 전 점검 C4, functions/purge.js)
//   confirm 없이 부르면 목록만 세어 보여 준다. 되돌릴 수 없으니 반드시 먼저 그렇게 볼 것.
exports.purgeApartment = require("./purge").purgeApartment;

// 카카오톡 챗봇 — 스킬 서버(웹훅) + 앱에서 쓰는 연결코드 발급
exports.kakaoSkill = require("./kakao").kakaoSkill;
exports.issueKakaoLinkCode = require("./kakao").issueKakaoLinkCode;

/**
 * 기존 계정에 '최초 로그인 시 비밀번호 변경' 플래그를 붙인다 (관리자 전용).
 *
 * 신규 계정은 createUserDoc/provisionApartment가 자동으로 붙인다. 이 함수는 **이미 쓰고 있는
 * 계정**을 대상으로 한다 — 대표가 초기 비밀번호를 알고 있는 상태를 끊을 때.
 * 실사용자가 갑자기 변경 화면을 만나면 당황하므로, 언제 붙일지는 사람이 정한다(자동 아님).
 *
 *   curl -X POST -H "Authorization: Bearer <ADMIN_SECRET>" -H "Content-Type: application/json"  *        -d '{"email":"staff@example.com"}' .../setMustChangePw
 *   해제하려면 {"email":"...","value":false}
 */
exports.setMustChangePw = onRequest({ invoker: "public", secrets: [adminSecret] }, async (req, res) => {
  if (!checkAdminAuth(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST만 허용" });

  const { email, value } = req.body ?? {};
  if (!email) return res.status(400).json({ ok: false, error: "email 필수" });
  const flag = value !== false;

  try {
    const user = await getAuth().getUserByEmail(email);
    // ★플래그는 Custom Claims가 진실원본이다. users 문서는 관리자가 눈으로 보기 위한 사본.
    //   본사·개발자 계정은 aptId가 없어 보안규칙상 자기 users 문서를 읽지 못한다
    //   (users 규칙이 token.aptId is string을 요구) → 문서에만 두면 그 계정들엔 강제가 안 걸린다.
    const cur = (await getAuth().getUser(user.uid)).customClaims ?? {};
    // ★세울 때는 기준점(pwBase)을 같이 적고, 풀 때는 지운다(invite.js 2-28 — 남은 기준점은 오판의 씨앗)
    const { pwBase, ...rest } = cur;   // eslint-disable-line no-unused-vars
    await getAuth().setCustomUserClaims(user.uid,
      flag ? await require("./invite").withPwBase(user.uid, cur) : { ...rest, mustChangePw: false });
    await getFirestore().collection("users").doc(user.uid)
      .set({ mustChangePw: flag }, { merge: true });
    logger.info("set_must_change_pw", { email, uid: user.uid, flag });
    res.json({ ok: true, email, uid: user.uid, mustChangePw: flag });
  } catch (e) {
    logger.error("setMustChangePw 오류", e);
    res.status(404).json({ ok: false, error: `계정 없음 또는 실패: ${email}` });
  }
});
