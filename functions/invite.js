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
 * 코드는 **일회성 기기 등록용**이다(영구 열쇠가 아니다):
 *   숫자 6자리 · 유효기간 7일 · 최대 5회 사용 · IP당 분당 10회 시도 제한.
 *   자릿수를 줄인 만큼(1백만 조합) 이 넷이 한 세트로 안전을 만든다. 하나라도 빼면
 *   무차별 대입이 현실적인 범위로 들어온다.
 *
 * ponytail: 코드→현장 매핑을 문서 하나로 둔다.
 *   ★천장: 시도 제한이 IP 단위라 여러 IP를 쓰면 우회된다. 그때의 실질 방어는 만료와
 *   사용횟수다. 그마저 부족해지면(현장 수백) 코드 자릿수를 늘리는 것이 다음 단계다.
 */
const { onRequest } = require("firebase-functions/https");
const logger = require("firebase-functions/logger");
const { defineSecret } = require("firebase-functions/params");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const { applicationDefault } = require("firebase-admin/app");
const crypto = require("crypto");

const adminSecret = defineSecret("ADMIN_SECRET");

// 타이밍 공격 방지 상수시간 비교 — 길이가 다르면 즉시 false(길이 자체는 비밀 아님).
// ponytail: index.js·purge.js와 같은 본문을 그대로 둔다. index.js가 이 파일을 require하므로
//   거기서 가져오면 순환 참조가 되고, 6줄짜리 stdlib 래퍼를 위해 공용 모듈을 새로 만들면
//   이미 잘 도는 admin 함수 두 개를 회귀 위험에 넣게 된다(운영 가이드 §8.1~8.2).
//   ★천장: 네 번째 사본이 생기면 그때 functions/ 공용 모듈로 뽑을 것.
function timingSafeCompare(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const ALLOWED_ORIGINS = new Set([
  "https://buildingdaily-app.web.app",
  "https://buildingdaily-app.firebaseapp.com",
  "https://buildingdaily.co.kr",
  "https://www.buildingdaily.co.kr",
  "http://localhost:5000",
  "http://localhost:5599",
]);

// 숫자 6자리 — 실사용자가 50대 이상이라 영문 대소문자 섞인 코드는 전화로 불러 주기도,
// 모바일에서 치기도 어렵다("티 오 아니고 숫자 오"). 숫자는 키패드로 바로 들어간다.
// ★1백만 조합뿐이라 **만료·사용횟수 제한과 한 세트여야만** 안전하다(SMS 인증번호와 같은 모델).
//   영구 코드로 쓰려면 자릿수를 늘리거나 문자셋을 되살릴 것.
const CODE_RE = /^[0-9]{6}$/;
const CODE_TTL_DAYS = 7;      // 기본 유효기간
const CODE_MAX_USES = 5;      // 폰·PC·예비 — 기기 등록용이라 이 정도면 충분하다

// resolveSite 무차별 대입 방어. 공개 함수라 상한이 없으면 코드 공간을 훑을 수 있고,
// 그보다 먼저 maxInstances(10)를 소진시켜 진짜 소장의 로그인을 막는다(사고에 가깝다).
// ponytail: IP+분 단위 카운터 문서 하나. geminiText의 일일 상한과 같은 패턴이다.
const ATTEMPTS_PER_MIN = 10;
// 전역 실패 상한 (IP 무관 · 분 단위). ★X-Forwarded-For 를 매 요청 바꿔 per-IP 를 우회해도
//   여기서 막힌다. 성공은 안 세고 **실패(없는 코드)만** 센다 — 정상 사용자(유효 코드)는
//   영향이 없다. resolveSite 는 '기기 첫 등록' 때만 부르는 저빈도 함수라 30/분이면 정상 폭주와
//   겹칠 일이 사실상 없다(로그인 화면의 잦은 호출은 listDemoSites 쪽이다).
//   ★천장: 실제 열거 방어의 본체는 코드 자릿수·만료(7일)·사용 5회다(1회성 아님). 이 상한은 '회전 우회'를
//   늦추는 보조선이다 — 수백 현장이 되면 코드 자릿수를 늘리는 것이 다음 단계다(위 발급 주석).
const GLOBAL_MISS_PER_MIN = 30;

// 신뢰 가능한 접속 IP. ★X-Forwarded-For 의 **첫 값**을 쓰지 않는다 — 앞쪽은 클라이언트가
//   위조할 수 있어 헤더만 바꾸면 per-IP 상한이 무력해진다. Cloud Run/CF2 는 GFE 가 관측한
//   실제 접속 IP 를 XFF **끝에** 덧붙이므로, 마지막 항목이 위조에 견딘다(앞에 가짜를 끼워도
//   바뀌지 않는다). 헤더가 없으면 소켓 IP(req.ip)로 떨어진다.
//   ★운영 미실측(10-04): 위 '끝에 덧붙인다'는 문서 기준이고 이 함수 주소에서 재 본 적은 없다.
//   ★천장: 신뢰 프록시 토폴로지가 다르면 마지막 값이 공유 IP 일 수 있다. 그 경우의 방어는
//   위 GLOBAL_MISS_PER_MIN(IP 무관)이다 — 그래서 둘을 함께 둔다.
function clientIp(req) {
  const xff = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  return xff.length ? xff[xff.length - 1] : String(req.ip || "unknown");
}

function cors(req, res) {
  const origin = req.headers.origin;
  res.set("Vary", "Origin");
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  }
}

// 전역 실패 1회 적립 — 상한에 쓰인다. 장애면 그냥 넘어간다(fail-open, §4.11).
//   ponytail: per-IP 와 같은 inviteAttempts 컬렉션을 재사용한다(새 컬렉션·규칙 변경 없음).
async function bumpGlobalMiss(db, bucket) {
  try {
    await db.collection("inviteAttempts").doc(`__global__${bucket}`)
      .set({ n: FieldValue.increment(1), at: FieldValue.serverTimestamp(), global: true }, { merge: true });
  } catch (e) {
    logger.error("invite global-miss bump (fail-open)", e);
  }
}

// 카드 순서: 회장 → 부회장 → 소장 (2026-08-18 사용자 요청으로 되돌림. 하드코딩 시절 순서다)
// ★순서를 바꿀 때는 반드시 클라이언트 기본 선택도 같이 본다. 기본 선택을 위치(0번이나
//   length-1)로 잡으면 순서를 건드릴 때마다 엉뚱한 카드가 기본이 된다 — 실제로 두 번 뒤집혔다.
//   그래서 아래에서 staff 플래그를 함께 내려보내고, 클라이언트는 그걸로 소장 카드를 찾는다.
const ROLE_ORDER = { officer: 0, staff: 1, viewer: 2 };
// 같은 officer 안에서의 순서. 직함이 이 표에 없으면 뒤로 밀린다(9)
const TITLE_ORDER = { "회장": 0, "부회장": 1 };
const AVATAR = { staff: { av: "lp-av-teal", avt: "소장" }, officer: { av: "lp-av-blue", avt: "임원" } };
// 관리단은 직함마다 칩 색을 달리한다 — 회장·부회장이 같은 파랑이면 카드가 구분되지 않는다.
const OFFICER_AV = { "회장": "lp-av-indigo", "부회장": "lp-av-blue" };

/**
 * 초대코드 → 현장 1곳 (로그인 화면이 쓸 최소 정보)
 * 인증 없음 — 코드 자체가 열쇠다. 비밀번호는 그다음 단계에서 검증된다.
 */
exports.resolveSite = onRequest({ invoker: "public", timeoutSeconds: 30, memory: "256MiB" }, async (req, res) => {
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

    // ── 시도 횟수 제한 (IP·분 단위) ──
    // 카운터 장애로 로그인을 막지 않는다 — 실패하면 통과시키고 로그만 남긴다(무중단 원칙 §4.11).
    const ip = clientIp(req);                                                    // ★마지막 XFF (위조 견딤)
    const bucket = new Date().toISOString().slice(0, 16).replace(/[:T-]/g, "");  // yyyymmddhhmm
    try {
      const ref = db.collection("inviteAttempts").doc(`${ip}__${bucket}`);
      const over = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const n = snap.exists ? (snap.get("n") || 0) : 0;
        if (n >= ATTEMPTS_PER_MIN) return true;
        tx.set(ref, { n: n + 1, ip, at: FieldValue.serverTimestamp() }, { merge: true });
        return false;
      });
      if (over) {
        logger.warn("invite_ratelimited", { ip });
        return res.status(429).json({ error: "시도가 많습니다. 1분 뒤 다시 해 주세요." });
      }
    } catch (e) {
      logger.error("invite rate-limit 오류 (fail-open)", e);
    }

    // ── 전역 실패 상한 (IP 무관) — XFF 를 바꿔 per-IP 를 우회해도 여기서 막는다 ──
    // 실패(없는 코드)만 **적립**하지만, 검사는 코드 조회 **전에** 모두에게 건다 — 그래서 상한에 닿은 그 1분 동안은
    // 유효 코드를 가진 정상 사용자도 429 를 받는다(10-04 감사로 정정 — 여기 "공격 중에도 통과"라고 적혀 있었다).
    // 조회 뒤로 옮기면 유효 코드만 200 이 나와 상한이 열거를 못 늦춘다 — 이 가용성 손실은 의도된 대가다.
    // ★천장: 읽고-나중에-적립이라 동시에 몰린 요청은 같은 n 을 보고 함께 통과한다(버스트만큼 새는 상한).
    try {
      const gsnap = await db.collection("inviteAttempts").doc(`__global__${bucket}`).get();
      if ((gsnap.exists ? gsnap.get("n") || 0 : 0) >= GLOBAL_MISS_PER_MIN) {
        logger.warn("invite_global_ratelimited", { ip });
        return res.status(429).json({ error: "시도가 많습니다. 1분 뒤 다시 해 주세요." });
      }
    } catch (e) {
      logger.error("invite global rate-limit 오류 (fail-open)", e);
    }

    const codeSnap = await db.collection("inviteCodes").doc(code).get();
    if (!codeSnap.exists) {
      logger.warn("invite_miss", { code, ip });
      await bumpGlobalMiss(db, bucket);     // ★없는 코드(=열거 시도)만 전역 상한에 적립
      return res.status(404).json({ error: NOT_FOUND });
    }
    // 코드는 세 가지를 가리킬 수 있다 — 현장 / 회사 본사 / 개발자.
    // 구조가 같아서 같은 만료·횟수·시도제한이 그대로 적용된다.
    const aptId = codeSnap.get("aptId");
    const orgId = codeSnap.get("orgId");
    const isDev = codeSnap.get("dev") === true;
    if (!aptId && !orgId && !isDev) return res.status(404).json({ error: NOT_FOUND });
    if (codeSnap.get("revoked") === true) {
      await bumpGlobalMiss(db, bucket);
      return res.status(404).json({ error: NOT_FOUND });
    }

    // 만료·사용횟수 — 6자리 숫자를 안전하게 만드는 축이다. 여기를 빼지 말 것.
    const expiresAt = codeSnap.get("expiresAt");
    if (expiresAt && expiresAt.toMillis && expiresAt.toMillis() < Date.now()) {
      logger.info("invite_expired", { code, aptId });
      await bumpGlobalMiss(db, bucket);
      return res.status(404).json({ error: "코드 유효기간이 지났습니다. 관리자에게 새 코드를 받아 주세요." });
    }
    const uses = codeSnap.get("uses") || 0;
    const maxUses = codeSnap.get("maxUses") || CODE_MAX_USES;
    if (uses >= maxUses) {
      logger.info("invite_exhausted", { code, aptId, uses });
      await bumpGlobalMiss(db, bucket);
      return res.status(404).json({ error: "코드 사용 횟수를 모두 썼습니다. 관리자에게 새 코드를 받아 주세요." });
    }

    const consumeUse = () => db.runTransaction(async (tx) => {
      const s = await tx.get(codeSnap.ref);
      if (!s.exists || s.get("revoked") === true) return { ok: false, error: NOT_FOUND };
      const exp = s.get("expiresAt");
      if (exp && exp.toMillis && exp.toMillis() < Date.now()) {
        return { ok: false, error: "코드 유효기간이 지났습니다. 관리자에게 새 코드를 받아 주세요." };
      }
      const cur = s.get("uses") || 0;
      const cap = s.get("maxUses") || CODE_MAX_USES;
      if (cur >= cap) {
        return { ok: false, error: "코드 사용 횟수를 모두 썼습니다. 관리자에게 새 코드를 받아 주세요." };
      }
      tx.set(codeSnap.ref, { uses: cur + 1, lastUsedAt: FieldValue.serverTimestamp() }, { merge: true });
      return { ok: true, uses: cur + 1, maxUses: cap };
    });

    // ── 개발자 코드: 전 현장 관제(읽기 전용). 소속 개념이 없다 ──
    if (isDev) {
      const devSnap = await db.collection("users").where("role", "==", "dev").get();
      const devUsers = devSnap.docs.map((d) => ({
        email: d.get("email") || "", role: d.get("title") || "개발자",
        org: "전체 관제", av: "lp-av-blue", avt: "개발",
      })).filter((u) => u.email);
      if (!devUsers.length) return res.status(404).json({ error: NOT_FOUND });
      const used = await consumeUse();
      if (!used.ok) return res.status(404).json({ error: used.error });
      logger.info("invite_ok_dev", { code, users: devUsers.length });
      return res.json({ site: { id: "dev", name: "전체 관제 (개발자)", sub: "모든 현장 · 읽기 전용",
                                kind: "control", control: true, users: devUsers } });
    }

    // ── 회사 본사 코드: 그 회사의 본사 계정만 ──
    if (orgId) {
      const [orgSnap, hqSnap] = await Promise.all([
        db.collection("orgs").doc(orgId).get(),
        db.collection("users").where("orgId", "==", orgId).get(),
      ]);
      if (!orgSnap.exists) return res.status(404).json({ error: NOT_FOUND });
      const hqUsers = hqSnap.docs.map((d) => ({
        email: d.get("email") || "", role: d.get("title") || "관제 관리자",
        org: orgSnap.get("name") || "위탁 본사", av: "lp-av-blue", avt: "본사",
      })).filter((u) => u.email);
      if (!hqUsers.length) return res.status(404).json({ error: NOT_FOUND });
      const used = await consumeUse();
      if (!used.ok) return res.status(404).json({ error: used.error });
      logger.info("invite_ok_org", { code, orgId, users: hqUsers.length });
      return res.json({ site: { id: "org:" + orgId, name: orgSnap.get("name") || orgId,
                                sub: "본사 관제뷰", kind: "control", control: true, users: hqUsers } });
    }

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
      .sort((a, b) => (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9)
                   || (TITLE_ORDER[a.title] ?? 9) - (TITLE_ORDER[b.title] ?? 9))
      .map((u) => ({
        email: u.email,
        role: u.title || (u.role === "staff" ? "관리소장" : "관리단"),
        org: u.role === "staff" ? "관리사무소" : "관리단",
        ...(AVATAR[u.role] || AVATAR.officer),
        // 칩 색 — 스프레드 뒤에 둬야 이긴다. 관리단은 직함별로 갈린다(회장/부회장 구분)
        av: u.role === "staff" ? "lp-av-teal" : (OFFICER_AV[u.title] || "lp-av-blue"),
        // 아바타 글자: 소장은 '소장' 고정(직함 '관리소장'을 자르면 '관리소'가 된다),
        // 관리단은 직함 그대로 써야 카드에서 회장/부회장이 구분된다.
        avt: u.role === 'staff' ? '소장' : (u.title ? u.title.slice(0, 3) : '임원'),
        // 클라이언트 기본 선택용. 카드 순서가 바뀌어도 소장을 정확히 찾게 한다
        staff: u.role === "staff",
      }));

    // 기기 등록 1회로 센다. 실패한 시도는 안 센다 — 오타로 횟수가 닳으면 안 된다.
    const used = await consumeUse();
    if (!used.ok) return res.status(404).json({ error: used.error });

    logger.info("invite_ok", { code, aptId, users: users.length, uses: used.uses, maxUses: used.maxUses });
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
  if (!adminSecret.value() || !timingSafeCompare(provided, adminSecret.value())) {
    return res.status(401).json({ ok: false, error: "인증 실패" });
  }
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST만 허용" });

  const { aptId, orgId, dev, rotate } = req.body ?? {};
  // role: staff(소장) | officer(관리단) | all(데모 시연용). 코드 하나가 현장 전체 계정을
  // 열지 않도록 역할별로 나눈다. 생략하면 소장 코드다.
  const role = String((req.body ?? {}).role || "staff");
  const target = dev === true ? "dev" : (orgId ? "org" : "apt");
  if (target === "apt" && !aptId) return res.status(400).json({ ok: false, error: "aptId · orgId · dev 중 하나 필수" });
  if (target === "apt" && !["staff", "officer", "all"].includes(role)) {
    return res.status(400).json({ ok: false, error: "role은 staff, officer, all 중 하나" });
  }

  try {
    const db = getFirestore();
    if (target === "apt" && !(await db.collection("apartments").doc(aptId).get()).exists) {
      return res.status(404).json({ ok: false, error: `아파트 없음: ${aptId}` });
    }
    if (target === "org" && !(await db.collection("orgs").doc(orgId).get()).exists) {
      return res.status(404).json({ ok: false, error: `조직 없음: ${orgId}` });
    }
    const field = target === "dev" ? "dev" : (target === "org" ? "orgId" : "aptId");
    const value = target === "dev" ? true : (target === "org" ? orgId : aptId);
    const sameApt = await db.collection("inviteCodes").where(field, "==", value).get();
    if (!rotate) {
      // 역할이 같은 코드가 이미 있으면 그대로 준다(멱등).
      // ★현재 형식(숫자 6자리)이면서 아직 살아 있고 안 만료된 것만 재사용한다.
      //   옛 영문 코드는 resolveSite의 정규식이 이미 거부하므로 돌려주면 못 쓰는 코드를 주게 된다.
      const alive = (d) => CODE_RE.test(d.id) && d.get("revoked") !== true
        && !(d.get("expiresAt")?.toMillis?.() < Date.now())
        && (d.get("uses") || 0) < (d.get("maxUses") || CODE_MAX_USES);
      const hit = sameApt.docs.find((d) => (target !== "apt" || (d.get("role") || "staff") === role) && alive(d));
      if (hit) return res.json({ ok: true, code: hit.id, target, aptId, orgId, role: target === "apt" ? role : undefined, status: "exists" });
    } else {
      // 재발급이면 같은 역할의 옛 코드를 무효화한다. 남겨두면 그 코드로 계속 들어올 수 있다.
      await Promise.all(sameApt.docs
        .filter((d) => target !== "apt" || (d.get("role") || "staff") === role)
        .map((d) => d.ref.set({ revoked: true }, { merge: true })));
    }
    // 형식이 바뀌기 전(영문) 코드는 어차피 못 쓴다 — 남겨두면 발급 조회만 헷갈리니 정리한다
    await Promise.all(sameApt.docs
      .filter((d) => !CODE_RE.test(d.id) && d.get("revoked") !== true)
      .map((d) => d.ref.set({ revoked: true, revokedReason: "format-change" }, { merge: true })));
    // 충돌하면 다시 뽑는다. 1백만 조합이라 살아 있는 코드가 적을 땐 부딪힐 일이 거의 없다.
    // ★Math.random 금지 — 보안 토큰은 crypto 난수로(V8 PRNG 는 관측으로 역산·예측된다).
    //   범위(0~999999, 선행 0 포함)와 자릿수는 기존과 동일하게 유지한다.
    let code = "";
    for (let i = 0; i < 8; i++) {
      code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
      if (!(await db.collection("inviteCodes").doc(code).get()).exists) break;
      code = "";
    }
    if (!code) return res.status(500).json({ ok: false, error: "코드 생성 실패, 다시 시도해 주세요" });

    const rawDays = Number(req.body?.days);
    const days = Number.isFinite(rawDays) && rawDays > 0 ? Math.min(365, Math.ceil(rawDays)) : CODE_TTL_DAYS;
    const expiresAt = new Date(Date.now() + days * 86400000);
    const payload = { uses: 0, maxUses: CODE_MAX_USES, expiresAt, createdAt: FieldValue.serverTimestamp() };
    if (target === "dev") payload.dev = true;
    else if (target === "org") payload.orgId = orgId;
    else { payload.aptId = aptId; payload.role = role; }
    await db.collection("inviteCodes").doc(code).set(payload);
    logger.info("invite_issued", { code, target, aptId, orgId, role, days, rotate: !!rotate });
    res.json({ ok: true, code, target, aptId, orgId, role: target === "apt" ? role : undefined,
               expiresAt: expiresAt.toISOString(), maxUses: CODE_MAX_USES, status: "created" });
  } catch (e) {
    logger.error("issueInviteCode 오류", e);
    res.status(500).json({ ok: false, error: "발급 실패" });
  }
});

/**
 * 데모 목록 (인증 없음) — 로그인 화면이 코드 없이 띄우는 시연용 현장·회사.
 * 왜 공개인가: 데모는 우리 샘플 데이터라 가릴 것이 없고, 영업 다니며 매번 코드를 치는 것이
 *   실제 마찰이다. 실계정·실현장은 여기에 절대 섞이지 않는다 — plan=="demo" 인 아파트와
 *   demo==true 인 org만 나간다. 비밀번호는 그대로 필요하다.
 */
// 데모 목록 인메모리 캐시(60초) — 무인증 공개 엔드포인트라 반복 조회 시 Firestore 읽기 폭증 방지
const DEMO_CACHE_TTL_MS = 60 * 1000;
let demoSitesCache = { at: 0, demos: null };

exports.listDemoSites = onRequest({ invoker: "public", timeoutSeconds: 30, memory: "256MiB" }, async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (demoSitesCache.demos && (Date.now() - demoSitesCache.at) < DEMO_CACHE_TTL_MS) {
    res.set("Cache-Control", "public, max-age=60");
    return res.json({ demos: demoSitesCache.demos });
  }
  // GET으로 연다 — 목록 조회이고, 본문 없는 POST는 일부 클라이언트에서 411을 받는다
  try {
    const db = getFirestore();
    const [aptSnap, orgSnap] = await Promise.all([
      db.collection("apartments").where("plan", "==", "demo").get(),
      db.collection("orgs").where("demo", "==", true).get(),
    ]);
    const out = [];
    for (const a of aptSnap.docs) {
      if (a.get("active") === false) continue;
      const us = await db.collection("users").where("aptId", "==", a.id).get();
      // 데모도 실제 현장과 같은 규칙을 쓴다 — 시연 화면이 실물과 다르면 그 자체가 흠이다
      const users = us.docs.map((d) => ({
        email: d.get("email") || "",
        role: d.get("title") || (d.get("role") === "staff" ? "관리소장" : "관리단"),
        org: "데모",
        ...(AVATAR[d.get("role")] || AVATAR.officer),
        av: d.get("role") === "staff" ? "lp-av-teal" : (OFFICER_AV[d.get("title")] || "lp-av-blue"),
        avt: d.get("role") === "staff" ? "소장" : (d.get("title") || "임원").slice(0, 3),
        staff: d.get("role") === "staff",
        _t: d.get("title") || "",
        _r: d.get("role") || "",
      }))
        .filter((u) => u.email)
        .sort((a, b) => (ROLE_ORDER[a._r] ?? 9) - (ROLE_ORDER[b._r] ?? 9)
                     || (TITLE_ORDER[a._t] ?? 9) - (TITLE_ORDER[b._t] ?? 9))
        .map(({ _t, _r, ...u }) => u);
      if (users.length) out.push({ id: a.id, name: a.get("name") || a.id, sub: "데모 현장 · 샘플 데이터", kind: "demo", users });
    }
    for (const o of orgSnap.docs) {
      const us = await db.collection("users").where("orgId", "==", o.id).get();
      const users = us.docs.map((d) => ({
        email: d.get("email") || "", role: d.get("title") || "관제 관리자",
        org: o.get("name") || "위탁 본사", av: "lp-av-blue", avt: "본사",
      })).filter((u) => u.email);
      if (users.length) out.push({ id: "org:" + o.id, name: o.get("name") || o.id, sub: "데모 본사 관제뷰", kind: "demo", control: true, users });
    }
    demoSitesCache = { at: Date.now(), demos: out };
    res.set("Cache-Control", "public, max-age=60");
    res.json({ demos: out });
  } catch (e) {
    logger.error("listDemoSites 오류", e);
    res.json({ demos: [] });   // 데모 목록 실패로 로그인 화면이 죽으면 안 된다
  }
});

// ── '실제로 비밀번호를 바꿨는가'의 서버 근거 (2026-10-04 · 2-28) ───────────────
// ★'최근 로그인'은 '비밀번호 변경'의 증거가 아니다. 예전 clearMustChangePw 는 auth_time 5분만 봐서,
//   임시 비번으로 막 로그인한 사람이 비번을 안 바꾸고 플래그를 지울 수 있었다(운영 배포본에서 200 재현).
// 일회용 계정 실측(10-04)으로 고른 값 = Identity Toolkit `accounts:lookup` 의 **passwordUpdatedAt(ms)**:
//   - 비밀번호가 설정될 때만 움직인다(관리자 발급·재발급·사용자 변경). revoke·claims 변경엔 안 움직인다
//   - ms 라 같은 초 안의 발급→변경도 가른다(실측 1.1초 간격 두 값이 달랐다)
//   ✗ tokensValidAfterTime/validSince — 초 단위이고 revoke·관리자 재발급에도 똑같이 오른다
//   ✗ lastLoginAt — 두 번째 로그인부터 안 움직였다(실측) → 기준으로 쓰면 '재발급 뒤 로그인'을 변경으로 오판
//   ✗ Admin SDK UserRecord 엔 이 값이 없다 → REST 로 직접 읽는다
// 다만 관리자 발급에도 움직이므로 **플래그를 세우는 순간의 값(pwBase)** 을 claims 에 같이 적고, 해제는 그보다 뒤에
//   비밀번호가 다시 설정됐을 때만 한다. ★플래그를 세우는 모든 경로가 withPwBase 를 거쳐야 한다(한 쌍):
//   provisionApartment · setMustChangePw(index.js) · provisionBulk · resetUserPassword(bulk.js) · set-password.mjs
//   ponytail: Firebase 콘솔에서 사람이 직접 비번을 바꾸면 pwBase 가 안 따라간다 — 그때는 setMustChangePw 를 다시 부를 것.
async function passwordUpdatedAt(uid) {
  const { access_token: tok } = await applicationDefault().getAccessToken();
  const project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  // signal 은 본문 읽기까지 덮는다 — 헤더만 오고 멎어도 10초에 끊긴다(§4.13)
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts:lookup`, {
    method: "POST", signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
    body: JSON.stringify({ localId: [uid] }),
  });
  const j = await r.json();
  const v = Number(j.users?.[0]?.passwordUpdatedAt);
  if (!r.ok || !Number.isFinite(v)) throw new Error(`accounts:lookup ${r.status}`);
  return v;
}

// 플래그를 세우는 claims — 기존 claims 를 펼친다(전체 교체 §3.5). 기준점을 못 읽으면 pwBase 를 **지운** 채 세운다:
//   남은 옛 pwBase 와 비교하면 그 뒤의 어떤 변경도 '바꿨다'가 되므로, 차라리 아래 옛 계정 판정으로 떨어뜨린다.
async function withPwBase(uid, claims) {
  const { pwBase, ...rest } = claims || {};   // eslint-disable-line no-unused-vars
  try {
    return { ...rest, mustChangePw: true, pwBase: await passwordUpdatedAt(uid) };
  } catch (e) {
    logger.error("pw_base_lookup_failed (옛 계정 판정으로)", { uid, err: String(e) });
    return { ...rest, mustChangePw: true };
  }
}

// 해제 판정 — 입력은 전부 서버 값(lookup · claims · 검증된 토큰). 클라이언트가 보낸 값은 쓰지 않는다.
//   pwBase 있음: ms 대 ms 엄격 비교 — 같은 값이면(비번 안 바꿈·revoke 만 함) 거부.
//   pwBase 없음(이 수정 전에 플래그가 선 계정): 이 토큰이 인증된 초 이후에 비밀번호가 설정됐는가.
//     updatePassword 가 돌려주는 토큰의 auth_time 은 변경 시각(초 내림)이라 정상 변경은 항상 통과한다(실측).
//     ponytail: 초 단위라 '임시 비번 발급과 같은 초의 로그인'은 못 가른다 — 그런 계정은 발급이 배포 전이라 그 창은 이미 지났다.
function pwChangedAfterFlag({ pwUpdatedAt, pwBase, authTime }) {
  if (!Number.isFinite(pwUpdatedAt)) return false;
  if (Number.isFinite(pwBase)) return pwUpdatedAt > pwBase;
  return Number.isFinite(authTime) && pwUpdatedAt >= authTime * 1000;
}
exports.withPwBase = withPwBase;   // index.js·bulk.js 가 플래그를 세울 때 쓴다(함수로 배포되지 않는다 — index.js 가 고른 이름만 나간다)

/**
 * 최초 로그인 비밀번호 변경 — 플래그 해제 (사용자 본인)
 *
 * 왜 서버가 하나: users/{uid}는 보안규칙상 클라이언트 쓰기가 막혀 있다(write: if false).
 *   플래그를 클라이언트가 지울 수 있으면 강제가 강제가 아니게 된다.
 *
 * 호출 조건: 본인 ID 토큰 + **실제로 비밀번호를 바꾼 뒤**여야 한다(위 pwChangedAfterFlag).
 *   토큰의 auth_time 5분 조건은 그대로 둔다 — 그것만으로는 증거가 아니지만, 오래된 세션을 거르는 몫은 한다.
 */
exports.clearMustChangePw = onRequest({ invoker: "public", timeoutSeconds: 30, memory: "256MiB" }, async (req, res) => {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const AUTH_MSG = "로그인이 만료되었습니다. 다시 로그인해 주세요.";
  try {
    const idToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
    const decoded = await getAuth().verifyIdToken(idToken, true);

    // 방금 인증한 토큰만 허용 — 비밀번호를 안 바꾸고 플래그만 지우는 것을 막는다
    const FRESH_SEC = 5 * 60;
    if (!decoded.auth_time || (Date.now() / 1000 - decoded.auth_time) > FRESH_SEC) {
      logger.warn("clearMustChangePw_stale", { uid: decoded.uid });
      return res.status(403).json({ error: "다시 로그인한 뒤 변경해 주세요." });
    }

    // claims가 진실원본 — 여기를 안 지우면 다음 로그인에서 또 막힌다
    const cur = (await getAuth().getUser(decoded.uid)).customClaims ?? {};
    // ★실제 변경 확인 — 못 읽으면 막는다(fail-closed). 여기서 열어 주면 이 함수가 없는 것과 같다
    let pwUpdatedAt;
    try { pwUpdatedAt = await passwordUpdatedAt(decoded.uid); } catch (e) {
      logger.error("clearMustChangePw_lookup_failed", { uid: decoded.uid, err: String(e) });
      return res.status(503).json({ error: "잠시 뒤 다시 시도해 주세요." });
    }
    if (!pwChangedAfterFlag({ pwUpdatedAt, pwBase: cur.pwBase, authTime: decoded.auth_time })) {
      logger.warn("clearMustChangePw_unchanged", { uid: decoded.uid, hasBase: Number.isFinite(cur.pwBase) });
      return res.status(403).json({ error: "새 비밀번호로 바꾼 뒤에 다시 시도해 주세요." });
    }
    // pwBase 는 지운다 — 남겨 두면 나중에 기준점 없이 플래그만 다시 선 경우 옛 기준점과 비교돼 '바꿨다'가 된다
    const { pwBase, ...rest } = cur;   // eslint-disable-line no-unused-vars
    await getAuth().setCustomUserClaims(decoded.uid, { ...rest, mustChangePw: false });
    await getFirestore().collection("users").doc(decoded.uid)
      .set({ mustChangePw: false, pwChangedAt: FieldValue.serverTimestamp() }, { merge: true });
    logger.info("must_change_pw_cleared", { uid: decoded.uid });
    res.json({ ok: true });
  } catch (e) {
    logger.error("clearMustChangePw 오류", e);
    res.status(401).json({ error: AUTH_MSG });
  }
});
