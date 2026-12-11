/**
 * functions/bulk.js — 현장·계정 일괄 개설 (판매 전 점검 D5)
 *
 * 왜 있나: provisionApartment는 **Auth 계정이 이미 있어야** 동작한다(없으면 404를 내며
 *   "Console에서 먼저 만드세요"라고 말한다). 그래서 여러 현장 온보딩의 실제 작업은
 *   Firebase Console에서 계정 180개를 손으로 만드는 일이었다. 그 손작업이 병목이다.
 *   이 함수는 **계정 생성까지 포함해** 현장 여럿을 한 번에 개설한다.
 *
 * ★반드시 지키는 두 가지:
 *   1. **전부 검사한 뒤에 하나라도 만든다.** 수십 현장짜리 요청의 중간에서 이메일 오타가
 *      나면, 앞의 39현장만 만들어진 반쪽 상태로 끝난다. 어디까지 됐는지 사람이 되짚어야
 *      하는 상태를 만들지 않는다.
 *   2. **이미 있는 계정의 비밀번호는 절대 건드리지 않는다.** 재실행이 흔한 함수인데
 *      덮어쓰면 잘 쓰고 있던 소장이 다음 날 로그인을 못 한다. 있으면 claims만 맞춰 준다.
 *
 * 임시 비밀번호는 **응답에 딱 한 번** 실려 나온다. 저장하지도 로그에 남기지도 않는다.
 *   전달받은 사람은 첫 로그인에서 반드시 바꾸게 된다(claims.mustChangePw — §B5).
 *   계정 이메일이 실제 메일함이 아닌 경우가 많아(staff@example.com 꼴) 재설정 메일이
 *   무의미하다. 그래서 "만들 때 한 번 알려 주고 즉시 바꾸게 한다"가 이 앱의 방식이다.
 *
 * ponytail: provisionApartment의 개설 3단계(아파트 문서·claims·users 문서)와 로직이 겹친다.
 *   합치려면 잘 돌고 있는 provisionApartment를 수술해야 해서 그냥 둔다(운영 가이드 §8 — 회귀 방지 우선).
 *   ★천장: 두 곳이 따로 논다. **claims에 mustChangePw를 안 넣거나 merge를 빼먹는 쪽이 생기면
 *   조용히 보안 구멍이 된다** → scripts/check-bulk.mjs가 양쪽을 동시에 검사해 드리프트를 잡는다.
 *   한쪽만 고치면 검사가 깨지므로, 고칠 일이 생기면 두 파일을 같이 고칠 것.
 *   ★천장 2: 한 번의 HTTP 호출(540초)로 끝낸다. 계정 하나에 ~0.2초라 180개면 40초 남짓이라
 *   충분하다. 수백 현장을 한 번에 넣을 일이 생기면 요청을 나눠 보낼 것(멱등이라 안전하다).
 *
 * 사용법 — 페이로드는 반드시 **파일로** 넘긴다(한글이 명령줄에서 CP949로 깨진다):
 *
 *   cat > /tmp/sites.json <<'EOF'
 *   { "sites": [
 *     { "aptId":"hanul-1", "name":"예시빌딩", "users":[
 *         {"email":"site.staff@example.com","role":"staff","title":"관리소장"},
 *         {"email":"hq.lead@example.com","role":"officer","title":"관리단 회장"}
 *     ]}
 *   ]}
 *   EOF
 *
 *   # ① 검사만 — 아무것도 안 만든다. 오타·중복을 여기서 잡는다
 *   curl -X POST -H "Authorization: Bearer <ADMIN_SECRET>" -H "Content-Type: application/json" \
 *        -d @/tmp/sites.json \
 *        "https://us-central1-buildingdaily-app.cloudfunctions.net/provisionBulk?dryRun=1"
 *
 *   # ② 실행 — 응답의 tempPassword는 이때만 나온다. 반드시 받아 적을 것
 *   curl -X POST -H "Authorization: Bearer <ADMIN_SECRET>" -H "Content-Type: application/json" \
 *        -d @/tmp/sites.json \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/provisionBulk
 *
 *   초대코드는 여기서 안 만든다 — 기존 issueInviteCode를 현장 수만큼 부르면 된다.
 *   ★배포 직후 1~2분은 Google의 HTML 401이 온다(IAM 발효 지연). 코드를 고치지 말고 기다릴 것.
 */
const { onRequest } = require("firebase-functions/https");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const crypto = require("crypto");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { withPwBase } = require("./invite");

const adminSecret = defineSecret("ADMIN_SECRET");

const VALID_ROLES = ["staff", "officer", "viewer"];   // dev는 여기서 못 만든다(전 현장 열람 권한)
const VALID_PLANS = ["standard", "demo"];
const APT_ID_RE = /^[a-z0-9-]+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const MAX_SITES = 100;
const MAX_USERS = 400;

// 헷갈리는 글자(0/O, 1/l/I)를 뺀다 — 이 비밀번호는 전화로 불러 주거나 종이에 적어 건넨다.
// 실사용자가 5060이라 "영문 대문자 아이 아니고 숫자 일"을 주고받는 상황을 안 만든다.
const PW_CHARS = "abcdefghijkmnpqrstuvwxyz23456789";
const PW_LEN = 10;   // 32글자 중 10자 = 약 50비트. 첫 로그인에 바로 바뀌므로 충분하다
const genPassword = () =>
  Array.from(crypto.randomBytes(PW_LEN), (b) => PW_CHARS[b % PW_CHARS.length]).join("");

function timingSafeCompare(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * 페이로드 전체를 먼저 검사한다. 하나라도 걸리면 아무것도 만들지 않는다.
 * @returns 문제 문자열 배열 — 비어 있으면 통과
 */
function validate(sites) {
  const problems = [];
  if (!Array.isArray(sites) || sites.length === 0) return ["sites 배열이 비어 있습니다"];
  if (sites.length > MAX_SITES) return [`현장이 너무 많습니다(${sites.length} > ${MAX_SITES}). 나눠서 보내세요`];

  const seenApt = new Set();
  const seenEmail = new Set();
  let userCount = 0;

  sites.forEach((s, i) => {
    const at = `sites[${i}]`;
    if (!s || typeof s !== "object") return problems.push(`${at}: 객체가 아닙니다`);
    if (!s.aptId || !APT_ID_RE.test(String(s.aptId))) {
      problems.push(`${at}.aptId: 소문자 영숫자·하이픈만 허용 (받은 값: ${JSON.stringify(s.aptId)})`);
    } else if (seenApt.has(s.aptId)) {
      problems.push(`${at}.aptId: 같은 요청 안에 중복 — ${s.aptId}`);
    } else {
      seenApt.add(s.aptId);
    }
    if (!s.name || !String(s.name).trim()) problems.push(`${at}.name: 현장 이름 필수`);
    if (s.plan && !VALID_PLANS.includes(s.plan)) {
      problems.push(`${at}.plan: ${VALID_PLANS.join(", ")} 중 하나 (받은 값: ${s.plan})`);
    }
    if (!Array.isArray(s.users) || s.users.length === 0) {
      return problems.push(`${at}.users: 계정이 최소 하나는 필요합니다`);
    }
    s.users.forEach((u, j) => {
      const ut = `${at}.users[${j}]`;
      userCount++;
      if (!u || typeof u !== "object") return problems.push(`${ut}: 객체가 아닙니다`);
      if (!u.email || !EMAIL_RE.test(String(u.email))) {
        problems.push(`${ut}.email: 이메일 형식이 아닙니다 (받은 값: ${JSON.stringify(u.email)})`);
      } else if (seenEmail.has(u.email)) {
        problems.push(`${ut}.email: 같은 요청 안에 중복 — ${u.email}`);
      } else {
        seenEmail.add(u.email);
      }
      if (!VALID_ROLES.includes(u.role)) {
        problems.push(`${ut}.role: ${VALID_ROLES.join(", ")} 중 하나 (받은 값: ${JSON.stringify(u.role)})`);
      }
      if (!u.title || !String(u.title).trim()) problems.push(`${ut}.title: 직함 필수(예: 관리소장)`);
    });
  });

  if (userCount > MAX_USERS) problems.push(`계정이 너무 많습니다(${userCount} > ${MAX_USERS}). 나눠서 보내세요`);
  return problems;
}

/** 계정 하나 — 없으면 만들고, 있으면 비밀번호는 그대로 두고 claims만 맞춘다 */
async function provisionUser(auth, db, aptId, u) {
  let user = null;
  let tempPassword = null;

  try {
    user = await auth.getUserByEmail(u.email);
  } catch {
    // 없을 때만 만든다. ★있는 계정의 비밀번호는 어떤 경우에도 건드리지 않는다
    tempPassword = genPassword();
    user = await auth.createUser({ email: u.email, password: tempPassword, displayName: u.title });
  }

  const userRef = db.collection("users").doc(user.uid);
  const userSnap = await userRef.get();

  // claims는 **전체 교체**다(merge 아님) — 기존 것을 읽어 펼친 뒤 덮어쓴다(운영 가이드 §3.5)
  const existingClaims = user.customClaims ?? {};
  // 신규 계정·미완료 개설만 강제 비번 변경을 건다 — 이미 비번을 바꾼 기존 활성 계정은 재실행해도 잠그지 않는다.
  const baseClaims = { ...existingClaims, aptId, role: u.role };
  const needPwChange = tempPassword !== null || !userSnap.exists
    || (existingClaims.mustChangePw === true && !existingClaims.pwBase);
  const nextClaims = needPwChange ? await withPwBase(user.uid, baseClaims) : baseClaims;
  await auth.setCustomUserClaims(user.uid, nextClaims);

  if (!userSnap.exists) {
    await userRef.set({
      mustChangePw: true,
      aptId,
      role: u.role,
      title: u.title,
      email: u.email,
      createdAt: FieldValue.serverTimestamp(),
    });
  }

  return {
    email: u.email,
    uid: user.uid,
    role: u.role,
    status: tempPassword ? "created" : "exists",
    // 새로 만든 계정만. 기존 계정은 비밀번호를 모르고, 알 필요도 없다
    ...(tempPassword ? { tempPassword } : {}),
  };
}

/**
 * 비밀번호 분실 복구 (판매 전 점검 B6)
 *
 * 왜 필요한가: 계정 이메일이 실제 메일함이 아닌 경우가 많아(staff@example.com 꼴)
 *   Firebase의 재설정 메일이 무의미하다. 게다가 provisionBulk가 임시 비밀번호를
 *   **무작위 생성 + 1회 노출**로 바꾸면서 개설자도 이제 비밀번호를 모른다.
 *   즉 B5·D5를 끝낸 순간 "잊어버렸어요"에 답할 수단이 사라졌다 — 그 구멍을 메운다.
 *
 * ★이 함수가 있어야 B5의 서버 측 강제를 켤 수 있다. 보안규칙에 mustChangePw 조건을
 *   넣으면 플래그가 잘못 걸린 계정이 완전히 잠기는데, 그때 푸는 유일한 수단이 이것이다.
 *   순서를 뒤집지 말 것.
 *
 * 세 가지를 한 번에 한다 — 하나라도 빠지면 복구가 아니다:
 *   ① 새 임시 비밀번호 (1회만 반환, 저장·로깅하지 않음)
 *   ② mustChangePw = true — 받은 사람이 첫 로그인에서 자기 것으로 바꾼다
 *   ③ **기존 세션 무효화** — 비밀번호만 바꾸면 다른 기기에 열려 있던 세션은 그대로
 *      살아 있다(§4.15). 분실이 아니라 유출이면 그 세션이 진짜 문제다
 *
 * 오발 방지: confirm에 이메일을 그대로 옮겨 적어야 실행된다(purgeApartment와 같은 방식).
 *   현장이 많아지면 비슷한 이메일이 즐비하다. 엉뚱한 소장의 비밀번호를 바꾸면 그 사람은
 *   영문도 모른 채 로그인이 막힌다. confirm 없이 부르면 **누구인지만** 알려 준다.
 *
 * 사용법:
 *   # ① 이 이메일이 누구인지 먼저 확인 (아무것도 안 바꾼다)
 *   curl -X POST -H "Authorization: Bearer <ADMIN_SECRET>" -H "Content-Type: application/json" \
 *        -d '{"email":"staff@example.com"}' \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/resetUserPassword
 *
 *   # ② 실행 — 응답의 tempPassword는 이때만 나온다
 *   curl -X POST -H "Authorization: Bearer <ADMIN_SECRET>" -H "Content-Type: application/json" \
 *        -d '{"email":"staff@example.com","confirm":"staff@example.com"}' \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/resetUserPassword
 */
exports.resetUserPassword = onRequest(
  { secrets: [adminSecret], invoker: "public", timeoutSeconds: 60, memory: "256MiB" },
  async (req, res) => {
    const provided = (req.headers["authorization"] ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!adminSecret.value() || !timingSafeCompare(provided, adminSecret.value())) {
      logger.warn("reset_auth_fail", { ip: req.ip });
      return res.status(401).json({ ok: false, error: "인증 실패" });
    }
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST만 허용" });

    const { email, confirm } = req.body ?? {};
    if (!email || !EMAIL_RE.test(String(email))) {
      return res.status(400).json({ ok: false, error: "email 필수(이메일 형식)" });
    }

    const auth = getAuth();
    const db = getFirestore();

    try {
      let user;
      try {
        user = await auth.getUserByEmail(email);
      } catch {
        return res.status(404).json({ ok: false, error: `계정 없음: ${email}` });
      }

      // 누구인지 보여 준다 — 엉뚱한 사람을 고르지 않도록
      const userSnap = await db.collection("users").doc(user.uid).get();
      const who = {
        uid: user.uid,
        email,
        aptId: userSnap.get("aptId") ?? user.customClaims?.aptId ?? null,
        role: userSnap.get("role") ?? user.customClaims?.role ?? null,
        title: userSnap.get("title") ?? null,
        disabled: user.disabled,
      };

      if (confirm !== email) {
        return res.json({
          ok: true,
          dryRun: true,
          who,
          warning: "아무것도 바꾸지 않았습니다. 이 계정이 맞는지 확인하세요.",
          howTo: `실행하려면 같은 요청에 "confirm":"${email}" 를 넣으세요.`,
        });
      }

      const tempPassword = genPassword();
      await auth.updateUser(user.uid, { password: tempPassword });

      // claims가 진실원본이다(§B5). 전체 교체이므로 기존 것을 펼친 뒤 덮어쓴다.
      //   ★비밀번호를 바꾼 **뒤에** 기준점을 읽어야 한다 — 앞에서 읽으면 이 임시 비번이 '바꾼 것'으로 판정된다(2-28)
      await auth.setCustomUserClaims(user.uid, await withPwBase(user.uid, user.customClaims ?? {}));

      // ★다른 기기에 열려 있던 세션을 끊는다. 이게 없으면 비밀번호를 바꿔도 그 기기는
      //   계속 쓸 수 있다(§4.15). 유출 상황에서는 이쪽이 본체다.
      await auth.revokeRefreshTokens(user.uid);

      // 콘솔 육안 확인용 사본 — 진실원본은 claims다
      if (userSnap.exists) await userSnap.ref.update({ mustChangePw: true });

      // 비번 초기화 시 연결된 카톡 봇 권한도 함께 끊는다 — 초기화 전 계정이 카톡으로 계속 쓰는 구멍 차단
      const kakaoSnap = await db.collection("kakaoLinks").where("uid", "==", user.uid).get();
      if (!kakaoSnap.empty) {
        const kb = db.batch();
        kakaoSnap.docs.forEach((d) => kb.delete(d.ref));
        await kb.commit();
      }

      // ★비밀번호는 로그에 남기지 않는다
      logger.info("reset_done", { uid: user.uid, aptId: who.aptId, role: who.role });

      res.json({
        ok: true,
        who,
        tempPassword,
        warning: "임시 비밀번호는 지금만 보입니다. 다시 조회할 수 없습니다. " +
                 "받는 분은 첫 로그인에서 반드시 새 비밀번호를 정하게 됩니다.",
        sessions: "다른 기기에 열려 있던 세션은 무효화됐습니다(최대 1시간 내 완전히 끊깁니다).",
      });
    } catch (e) {
      logger.error("reset_error", { err: String(e) });
      res.status(500).json({ ok: false, error: "재설정 중 오류. 로그를 확인하고 다시 시도하세요." });
    }
  }
);

exports.provisionBulk = onRequest(
  { secrets: [adminSecret], invoker: "public", timeoutSeconds: 540, memory: "512MiB" },
  async (req, res) => {
    const provided = (req.headers["authorization"] ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!adminSecret.value() || !timingSafeCompare(provided, adminSecret.value())) {
      logger.warn("bulk_auth_fail", { ip: req.ip });
      return res.status(401).json({ ok: false, error: "인증 실패" });
    }
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST만 허용" });

    const sites = (req.body ?? {}).sites;

    // ★검사가 먼저다. 반쪽 상태를 만들지 않는다
    const problems = validate(sites);
    if (problems.length) {
      return res.status(400).json({ ok: false, error: "요청을 검사하다 걸렸습니다. 아무것도 만들지 않았습니다.", problems });
    }

    const dryRun = req.query.dryRun === "1" || (req.body ?? {}).dryRun === true;
    if (dryRun) {
      return res.json({
        ok: true,
        dryRun: true,
        sites: sites.length,
        users: sites.reduce((n, s) => n + s.users.length, 0),
        message: "검사만 했습니다. 아무것도 만들지 않았습니다. dryRun을 빼면 실행합니다.",
      });
    }

    const auth = getAuth();
    const db = getFirestore();
    const results = [];

    try {
      for (const s of sites) {
        const aptRef = db.collection("apartments").doc(s.aptId);
        const aptSnap = await aptRef.get();
        if (!aptSnap.exists) {
          await aptRef.set({
            name: s.name,
            active: true,
            plan: s.plan ?? "standard",
            createdAt: FieldValue.serverTimestamp(),
          });
        }
        const users = [];
        for (const u of s.users) users.push(await provisionUser(auth, db, s.aptId, u));
        results.push({
          aptId: s.aptId,
          name: s.name,
          apartment: aptSnap.exists ? "exists" : "created",
          users,
        });
      }
    } catch (e) {
      // 검사를 통과한 뒤의 실패는 드물다(계정 생성 경합 등). 남은 것만 다시 만들면 되도록
      // 여기까지의 결과를 그대로 돌려준다 — 재호출은 멱등이다
      logger.error("bulk_error", { err: String(e), done: results.length });
      return res.status(500).json({
        ok: false,
        error: "도중에 실패했습니다. 아래까지는 만들어졌고, 같은 요청을 다시 보내면 남은 것만 만듭니다.",
        done: results,
      });
    }

    const created = results.flatMap((r) => r.users).filter((u) => u.status === "created").length;
    // ★비밀번호는 로그에 남기지 않는다 — 건수만
    logger.info("bulk_done", { sites: results.length, created });

    res.json({
      ok: true,
      sites: results.length,
      accountsCreated: created,
      results,
      warning: "임시 비밀번호는 지금만 보입니다. 다시 조회할 수 없습니다. 받아 적어 전달하세요. " +
               "받는 사람은 첫 로그인에서 반드시 새 비밀번호를 정하게 됩니다.",
    });
  }
);
