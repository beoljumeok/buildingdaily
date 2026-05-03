/**
 * 단지ON Cloud Functions — Phase 3
 * Custom Claims 관리 + 아파트 프로비저닝 + 인프라 유틸
 */

const { setGlobalOptions } = require("firebase-functions");
const { onRequest } = require("firebase-functions/https");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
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

// ── 계정→클레임 매핑 ────────────────────────────────────────────────────────
// role: 'staff'   = 소장 (앱 전체 기능 사용)
// role: 'officer' = 관리단 결재자 (결재함 전용)
const ACCOUNT_MAP = {
  "staff@example.com": { aptId: "sample-site-1", role: "staff" },
  "chair@example.com": { aptId: "sample-site-1", role: "officer" },
  "vice@example.com": { aptId: "sample-site-1", role: "officer" },
};

/**
 * 한빛프라자 3개 계정에 Custom Claims 일괄 설정.
 *
 * 사용법 (배포 후):
 *   curl -X POST \
 *        -H "Authorization: Bearer <ADMIN_SECRET값>" \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/assignInitialClaims
 *
 * 전제조건:
 *   firebase functions:secrets:set ADMIN_SECRET  (임의 긴 문자열 입력)
 *   firebase deploy --only functions
 *
 * 멱등성: 여러 번 호출해도 동일한 결과 (claims 덮어쓰기)
 * 완료 후: 이 함수는 삭제하거나 비활성화 권장
 */
exports.assignInitialClaims = onRequest(
  { secrets: [adminSecret] },
  async (req, res) => {
    // Bearer 토큰 검증
    const provided = (req.headers["authorization"] ?? "")
      .replace(/^Bearer\s+/i, "")
      .trim();
    const expected = adminSecret.value();

    if (!expected || provided !== expected) {
      logger.warn("assignInitialClaims: 인증 실패", { ip: req.ip });
      res.status(401).json({ ok: false, error: "인증 실패" });
      return;
    }

    const auth = getAuth();
    const results = [];

    for (const [email, claims] of Object.entries(ACCOUNT_MAP)) {
      try {
        const user = await auth.getUserByEmail(email);
        await auth.setCustomUserClaims(user.uid, claims);
        logger.info(`claims 설정 완료: ${email}`, claims);
        results.push({ email, uid: user.uid, claims, status: "ok" });
      } catch (err) {
        logger.error(`claims 설정 실패: ${email}`, err.message);
        results.push({ email, status: "error", error: err.message });
      }
    }

    const allOk = results.every((r) => r.status === "ok");
    res.status(allOk ? 200 : 207).json({ ok: allOk, results });
  }
);

// ── 공통 인증 헬퍼 ──────────────────────────────────────────────────────────
function checkAdminAuth(req, res) {
  const provided = (req.headers["authorization"] ?? "")
    .replace(/^Bearer\s+/i, "")
    .trim();
  if (!adminSecret.value() || provided !== adminSecret.value()) {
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
 *        -d '{"aptId":"demo-apt","name":"데모 아파트"}' \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/createApartment
 *
 * 멱등성: aptId가 이미 존재하면 409 반환 (중복 생성 방지)
 */
exports.createApartment = onRequest(
  { secrets: [adminSecret] },
  async (req, res) => {
    if (!checkAdminAuth(req, res)) return;
    if (req.method !== "POST") {
      res.status(405).json({ ok: false, error: "POST만 허용" });
      return;
    }

    const { name, aptId } = req.body ?? {};
    if (!name || !aptId) {
      res.status(400).json({ ok: false, error: "name, aptId 필수" });
      return;
    }
    // 경로 인젝션 방지 — 소문자 영숫자와 하이픈만
    if (!/^[a-z0-9-]+$/.test(aptId)) {
      res.status(400).json({ ok: false, error: "aptId는 소문자 영숫자와 하이픈만 허용" });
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
      plan: "standard",
      createdAt: FieldValue.serverTimestamp(),
    });

    logger.info(`아파트 생성: ${aptId} (${name})`);
    res.json({ ok: true, aptId, name });
  }
);

/**
 * 특정 사용자에게 Custom Claims 부여 (범용 — ACCOUNT_MAP 하드코딩 대체).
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
  { secrets: [adminSecret] },
  async (req, res) => {
    if (!checkAdminAuth(req, res)) return;
    if (req.method !== "POST") {
      res.status(405).json({ ok: false, error: "POST만 허용" });
      return;
    }

    const { email, aptId, role } = req.body ?? {};
    if (!email || !aptId || !role) {
      res.status(400).json({ ok: false, error: "email, aptId, role 필수" });
      return;
    }
    const VALID_ROLES = ["staff", "officer", "viewer"];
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
    const newClaims = { ...existingClaims, aptId, role };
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
  { secrets: [adminSecret] },
  async (req, res) => {
    if (!checkAdminAuth(req, res)) return;
    if (req.method !== "POST") {
      res.status(405).json({ ok: false, error: "POST만 허용" });
      return;
    }

    const { email, aptId, role, title } = req.body ?? {};
    if (!email || !aptId || !role || !title) {
      res.status(400).json({ ok: false, error: "email, aptId, role, title 필수" });
      return;
    }
    const VALID_ROLES = ["staff", "officer", "viewer"];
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

    await userRef.set({
      aptId,
      role,
      title,
      email,
      createdAt: FieldValue.serverTimestamp(),
    });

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
 *        -d '{"aptId":"demo-apt","name":"데모 아파트","email":"demo@example.com","role":"staff","title":"관리소장"}' \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/provisionApartment
 *
 * 응답 예: { ok: true, steps: { apartment: {status:"created"}, claims: {...}, userDoc: {status:"created"} } }
 */
exports.provisionApartment = onRequest(
  { secrets: [adminSecret] },
  async (req, res) => {
    if (!checkAdminAuth(req, res)) return;
    if (req.method !== "POST") {
      res.status(405).json({ ok: false, error: "POST만 허용" });
      return;
    }

    const { aptId, name, email, role, title } = req.body ?? {};
    if (!aptId || !name || !email || !role || !title) {
      res.status(400).json({ ok: false, error: "aptId, name, email, role, title 필수" });
      return;
    }
    if (!/^[a-z0-9-]+$/.test(aptId)) {
      res.status(400).json({ ok: false, error: "aptId는 소문자 영숫자와 하이픈만 허용" });
      return;
    }
    const VALID_ROLES = ["staff", "officer", "viewer"];
    if (!VALID_ROLES.includes(role)) {
      res.status(400).json({ ok: false, error: `role은 ${VALID_ROLES.join(", ")} 중 하나여야 함` });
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
      steps.apartment = { status: "exists", name: aptSnap.data().name };
    } else {
      await aptRef.set({
        name,
        active: true,
        plan: "standard",
        createdAt: FieldValue.serverTimestamp(),
      });
      steps.apartment = { status: "created", name };
    }

    // 2) Custom Claims merge — 항상 set (멱등, 같은 값이어도 OK)
    const existingClaims = (await auth.getUser(user.uid)).customClaims ?? {};
    const newClaims = { ...existingClaims, aptId, role };
    await auth.setCustomUserClaims(user.uid, newClaims);
    steps.claims = { status: "set", claims: newClaims };

    // 3) users/{uid} 문서 — 이미 있으면 스킵
    const userRef = db.collection("users").doc(user.uid);
    const userSnap = await userRef.get();
    if (userSnap.exists) {
      steps.userDoc = { status: "exists" };
    } else {
      await userRef.set({
        aptId,
        role,
        title,
        email,
        createdAt: FieldValue.serverTimestamp(),
      });
      steps.userDoc = { status: "created" };
    }

    logger.info(`프로비저닝 완료: ${aptId} ← ${email}`, steps);
    res.json({ ok: true, aptId, email, uid: user.uid, steps });
  }
);

// ── 배포 확인용 핑 (추후 삭제 예정) ────────────────────────────────────────
exports.ping = onRequest((req, res) => {
  logger.info("ping 호출됨");
  res.json({
    ok: true,
    message: "Cloud Functions 정상 작동",
    timestamp: new Date().toISOString(),
    node: process.version,
  });
});
