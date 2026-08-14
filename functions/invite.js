/**
 * functions/invite.js — 초대코드로 현장 찾기
 *
 * 왜 있나: 로그인 화면이 현장·계정 목록을 소스에 하드코딩하고 있었다(login-multi.js).
 *   현장이 수십 곳이 되면 ① 현장 추가 절차가 "코드 수정 후 배포"가 되고
 *   ② 로그인 화면 소스가 고객사 직원 명부가 된다(계정 열거를 그냥 내주는 셈).
 *
 * 구조: 코드는 로그인 **전에** 필요하므로 클라이언트가 Firestore를 읽을 수 없다
 *   (보안규칙 default-deny). 그래서 이 함수가 admin SDK로 대신 읽어 내려준다.
 *   inviteCodes 컬렉션은 규칙에 match 블록이 없어 클라이언트에서 영원히 안 열린다 — 규칙 무변경.
 *
 * 노출 범위: 코드를 아는 사람에게만 그 현장 하나의 이름과 계정 목록을 준다.
 *   비밀번호는 여전히 필요하다. 코드는 "어느 현장인지"를 고르는 열쇠일 뿐 인증이 아니다.
 *
 * ponytail: 코드→현장 매핑을 문서 하나로 둔다. 만료·사용횟수 제한은 넣지 않았다.
 *   ★천장: 코드가 유출되면 그 현장의 계정 이메일이 노출된다(비번은 아님). 그게 문제가 되면
 *   inviteCodes 문서에 expiresAt을 넣고 여기서 거르는 것이 다음 단계다.
 */
const { onRequest } = require("firebase-functions/https");
const logger = require("firebase-functions/logger");
const { defineSecret } = require("firebase-functions/params");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");

const adminSecret = defineSecret("ADMIN_SECRET");

const ALLOWED_ORIGINS = new Set([
  "https://buildingdaily-app.web.app",
  "https://buildingdaily-app.firebaseapp.com",
  "https://buildingdaily.co.kr",
  "https://www.buildingdaily.co.kr",
  "http://localhost:5000",
  "http://localhost:5599",
]);

// 헷갈리는 글자(0/O, 1/I/L)를 뺀 32자 — 전화로 불러 주는 상황을 전제한다
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.set("Access-Control-Allow-Methods", "POST");
  }
}

// 소장 → 회장 → 부회장 순. 로그인 화면에서 제일 자주 쓰는 계정이 왼쪽에 오게 한다.
const ROLE_ORDER = { staff: 0, officer: 1, viewer: 2 };
const AVATAR = { staff: { av: "lp-av-teal", avt: "소장" }, officer: { av: "lp-av-blue", avt: "임원" } };

/**
 * 초대코드 → 현장 1곳 (로그인 화면이 쓸 최소 정보)
 * 인증 없음 — 코드 자체가 열쇠다. 비밀번호는 그다음 단계에서 검증된다.
 */
exports.resolveSite = onRequest({ timeoutSeconds: 30, memory: "256MiB" }, async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const code = String((req.body || {}).code || "").trim().toUpperCase();
  // 사용자에게는 실패 이유를 나누지 않는다 — "없는 코드"와 "형식 오류"를 구분해 주면
  // 코드 공간을 훑는 쪽에 힌트가 된다.
  const NOT_FOUND = "코드를 찾을 수 없습니다. 다시 확인해 주세요.";
  if (!CODE_RE.test(code)) return res.status(404).json({ error: NOT_FOUND });

  try {
    const db = getFirestore();
    const codeSnap = await db.collection("inviteCodes").doc(code).get();
    if (!codeSnap.exists) {
      logger.warn("invite_miss", { code });
      return res.status(404).json({ error: NOT_FOUND });
    }
    const aptId = codeSnap.get("aptId");
    if (!aptId) return res.status(404).json({ error: NOT_FOUND });
    if (codeSnap.get("revoked") === true) return res.status(404).json({ error: NOT_FOUND });

    const [aptSnap, userSnap] = await Promise.all([
      db.collection("apartments").doc(aptId).get(),
      db.collection("users").where("aptId", "==", aptId).get(),
    ]);
    if (!aptSnap.exists || aptSnap.get("active") === false) {
      return res.status(404).json({ error: NOT_FOUND });
    }

    // ★코드는 역할별로 나뉜다. 하나로 합치면 관리단에게 코드를 주는 순간 소장 카드가
    //   그들 로그인 화면에 놓인다(비밀번호는 여전히 필요하지만, 있어야 할 이유가 없다).
    //   role 없는 옛 문서는 'staff'로 본다 — 열어주는 쪽이 아니라 좁히는 쪽이 안전한 기본값이다.
    const codeRole = codeSnap.get("role") || "staff";
    const users = userSnap.docs
      .map((d) => ({ email: d.get("email") || "", role: d.get("role") || "", title: d.get("title") || "" }))
      .filter((u) => u.email)
      .filter((u) => codeRole === "all" || u.role === codeRole)
      .sort((a, b) => (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9))
      .map((u) => ({
        email: u.email,
        role: u.title || (u.role === "staff" ? "관리소장" : "관리단"),
        org: u.role === "staff" ? "관리사무소" : "관리단",
        ...(AVATAR[u.role] || AVATAR.officer),
        // 아바타 글자: 소장은 '소장' 고정(직함 '관리소장'을 자르면 '관리소'가 된다),
        // 관리단은 직함 그대로 써야 카드에서 회장/부회장이 구분된다.
        avt: u.role === 'staff' ? '소장' : (u.title ? u.title.slice(0, 3) : '임원'),
      }));

    logger.info("invite_ok", { code, aptId, users: users.length });
    res.json({
      site: {
        id: aptId,
        name: aptSnap.get("name") || aptId,
        sub: aptSnap.get("plan") === "demo" ? "데모 · 샘플 데이터" : "운영 중 · 관리사무소",
        kind: aptSnap.get("plan") === "demo" ? "demo" : "live",
        users,
      },
    });
  } catch (e) {
    logger.error("resolveSite 오류", e);
    res.status(500).json({ error: "잠시 후 다시 시도해 주세요." });
  }
});

/**
 * 초대코드 발급 (관리자 전용)
 *   curl -X POST -H "Authorization: Bearer <ADMIN_SECRET>" -H "Content-Type: application/json" \
 *        -d '{"aptId":"sample-site-1"}' \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/issueInviteCode
 * 같은 aptId로 다시 부르면 기존 코드를 그대로 돌려준다(멱등) — 재발급은 {"rotate":true}.
 */
// ★invoker를 명시한다 — index.js의 setGlobalOptions({invoker:"public"})가 자동 상속된다고
//   운영 가이드 §3.6에 적혀 있지만, 이 함수는 실제로 IAM 401(Google 단계)로 막혔다.
//   같은 파일의 resolveSite는 상속이 먹었다(차이는 secrets 옵션 유무). 상속에 기대지 말 것.
//   공개해도 되는 이유: 첫 줄에서 ADMIN_SECRET Bearer를 검증한다.
exports.issueInviteCode = onRequest({ secrets: [adminSecret], invoker: "public" }, async (req, res) => {
  const provided = (req.headers["authorization"] ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!adminSecret.value() || provided !== adminSecret.value()) {
    return res.status(401).json({ ok: false, error: "인증 실패" });
  }
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST만 허용" });

  const { aptId, rotate } = req.body ?? {};
  // role: staff(소장) | officer(관리단) | all(데모 시연용). 코드 하나가 현장 전체 계정을
  // 열지 않도록 역할별로 나눈다. 생략하면 소장 코드다.
  const role = String((req.body ?? {}).role || "staff");
  if (!aptId) return res.status(400).json({ ok: false, error: "aptId 필수" });
  if (!["staff", "officer", "all"].includes(role)) {
    return res.status(400).json({ ok: false, error: "role은 staff, officer, all 중 하나" });
  }

  try {
    const db = getFirestore();
    if (!(await db.collection("apartments").doc(aptId).get()).exists) {
      return res.status(404).json({ ok: false, error: `아파트 없음: ${aptId}` });
    }
    const sameApt = await db.collection("inviteCodes").where("aptId", "==", aptId).get();
    if (!rotate) {
      // 역할이 같은 코드가 이미 있으면 그대로 준다(멱등).
      const hit = sameApt.docs.find((d) => (d.get("role") || "staff") === role && d.get("revoked") !== true);
      if (hit) return res.json({ ok: true, code: hit.id, aptId, role, status: "exists" });
      // ★role이 아직 없는 옛 코드는 새로 뽑지 말고 역할만 박아 준다 —
      //   이미 사람에게 알려준 코드라, 새 코드를 발급하면 그걸 다시 전달해야 한다.
      const legacy = sameApt.docs.find((d) => !d.get("role") && d.get("revoked") !== true);
      if (legacy && role === "staff") {
        await legacy.ref.set({ role }, { merge: true });
        logger.info("invite_role_backfill", { code: legacy.id, aptId, role });
        return res.json({ ok: true, code: legacy.id, aptId, role, status: "role-set" });
      }
    } else {
      // 재발급이면 같은 역할의 옛 코드를 무효화한다. 남겨두면 그 코드로 계속 들어올 수 있다.
      await Promise.all(sameApt.docs
        .filter((d) => (d.get("role") || "staff") === role)
        .map((d) => d.ref.set({ revoked: true }, { merge: true })));
    }
    // 충돌하면 다시 뽑는다. 32^6 ≈ 10억이라 실제로 부딪힐 일은 거의 없다.
    let code = "";
    for (let i = 0; i < 5; i++) {
      code = Array.from({ length: 6 }, () =>
        CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join("");
      if (!(await db.collection("inviteCodes").doc(code).get()).exists) break;
      code = "";
    }
    if (!code) return res.status(500).json({ ok: false, error: "코드 생성 실패, 다시 시도해 주세요" });

    await db.collection("inviteCodes").doc(code).set({ aptId, role, createdAt: FieldValue.serverTimestamp() });
    logger.info("invite_issued", { code, aptId, role, rotate: !!rotate });
    res.json({ ok: true, code, aptId, role, status: "created" });
  } catch (e) {
    logger.error("issueInviteCode 오류", e);
    res.status(500).json({ ok: false, error: "발급 실패" });
  }
});
