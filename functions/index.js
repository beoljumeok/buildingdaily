/**
 * 단지ON Cloud Functions — Phase 2
 * Custom Claims 관리 + 인프라 유틸
 */

const { setGlobalOptions } = require("firebase-functions");
const { onRequest } = require("firebase-functions/https");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");

// Admin SDK 초기화 — Cloud Functions 실행 환경에서 자동으로 서비스 계정 자격증명 사용
initializeApp();

// 비용 안전장치: 동시에 떠있을 수 있는 인스턴스 최대 10개
setGlobalOptions({ maxInstances: 10 });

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
