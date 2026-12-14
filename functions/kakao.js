// 카카오톡 챗봇 — 소장이 카톡에서 바로 일지를 적는다
//
// 왜 카톡인가: 소장은 하루 종일 카톡을 본다. 앱을 열어야 적을 수 있으면 그만큼 안 적힌다.
//   현장에서 "3층 화장실 누수 확인함" 한 줄을 그 자리에서 남기는 게 이 채널의 전부다.
//
// ★ 스킬 타임아웃은 5초 고정이다(카카오가 정한 SLA, 조정 불가).
//   Gemini 추출은 실측 2~8초라 그 안에 못 들어간다. 그래서 **분류하지 않고 원문 그대로 저장**하고
//   바로 답한다. today.js 가 AI 실패 때 쓰는 강등 경로와 같은 원칙이다 — "AI가 죽어도 기록은 남는다".
//   ★분류는 앱이 한다(2026-10-02 사용자 결정) — '분류 전 기록'으로 받아 두면 소장이 앱 '오늘'을 열 때
//   오늘 적기와 같은 분류기·확인 화면으로 정리된다(openPendingRecord · today.js classifyKakaoInbox).
//   콜백(아래)으로 5초 제한은 풀렸지만, 서버에서 분류하지 않는 건 시간이 아니라 **프롬프트를 하나로 두려고**다.
//
// ★ 스킬 헤더로 호출을 인증하고 미리 연결한 botUserKey로 사용자의 현장을 찾는다.
//   연결은 앱에서 받은 6자리 코드를 카톡에 보내는 방식이다(초대코드 §4.16 과 같은 결).
//
// 저장 스키마는 앱과 동일하다 — 글은 records(오늘 적기의 원본 즉시 저장과 같은 모양),
//   사진은 workLogs 의 그 날짜 문서 `workPhotos`(날짜당 1문서 유지). 새 컬렉션을 만들지 않는다.

const { onRequest } = require("firebase-functions/https");
const { defineSecret, defineString } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const { getStorage } = require("firebase-admin/storage");
const { randomUUID, randomInt, timingSafeEqual } = require("node:crypto");

// 연결코드: 숫자 6자리 · 10분 · 1회용. 초대코드(7일·5회)보다 훨씬 짧다 —
// 이건 "지금 내 폰에서 한 번 잇는다"라서 살아 있을 이유가 없다.
const LINK_CODE_TTL_MS = 10 * 60 * 1000;
// 연결코드 무차별 대입 방어 (2026-10-03). 6자리(1백만)라 짧다 — 10분·1회용 TTL 과 이 상한이
// 한 세트로 안전을 만든다(초대코드 §4.16 과 같은 결). 같은 botUserKey 의 **실패**만 센다.
// ★botUserKey 로 세는 이유: 공격은 '공격자의 botUserKey 를 피해자 현장에 잇는' 것이라 공격자
//   키 하나에 시도가 몰린다. 성공은 세지 않아 정상 사용자는 영향이 없다.
// ponytail: kakaoUsage(하루 상한)와 같은 패턴 — botUserKey+기간 카운터 문서 하나.
//   짧은 코드는 인증 헤더, 10분 TTL, 1회용과 함께 지킨다.
const LINK_FAIL_PER_HOUR = 5;

// 배포 전 오픈빌더 스킬 헤더와 Secret Manager 값을 맞추고 확인한 콜백 출처를 등록한다.
const kakaoSkillSecret = defineSecret("KAKAO_SKILL_SECRET");
const kakaoCallbackOrigin = defineString("KAKAO_CALLBACK_ORIGIN", {
  description: "운영 카카오 스킬이 발급하는 콜백의 HTTPS 출처. 경로와 토큰 제외.",
});

function skillSecretOk(req, secret) {
  const header = req.headers["x-kakao-skill-secret"];
  if (typeof header !== "string" || !header) return false;
  const got = Buffer.from(header), expected = Buffer.from(secret);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

function allowedCallbackUrl(value) {
  try {
    const allowed = new URL(kakaoCallbackOrigin.value());
    const url = new URL(value);
    if (allowed.protocol !== "https:" || allowed.port || allowed.username || allowed.password ||
        allowed.pathname !== "/" || allowed.search || allowed.hash) return null;
    if (url.protocol !== "https:" || url.origin !== allowed.origin || url.username || url.password || url.hash) return null;
    return url.href;
  } catch {
    return null;
  }
}
const SCHEMA = "v0.3";          // ★public/js/api/records.js 의 SCHEMA 와 같은 값이어야 한다
const MAX_UTTERANCE = 500;      // 한 줄 기록용. 넘으면 잘라 저장하고 알린다
const DAILY_LINE_LIMIT = 100;   // 한 사람이 하루에 남길 수 있는 줄 수(폭주·오작동 방어)

// 모든 답장 아래에 붙는 버튼 두 개 (2026-12-02 대표 요청 — 일반 챗봇처럼 버튼으로 고르게).
//   ★'사진 첨부하기'는 오픈빌더 '사진' 블록(이미지 보안전송 플러그인)으로 보낸다. 블록을 지우고 새로 만들면 ID 가 바뀐다.
//   ★'일지 기록하기'는 글을 보내는 버튼이라 폴백으로 들어온다 → 아래 BUTTON_TEXT 가 저장 전에 가로챈다.
const PHOTO_BLOCK_ID = "6a915638fb99c80dbe8bd095";
const MENU = [
  { label: "📝 일지 기록하기", action: "message", messageText: "일지 기록하기" },
  { label: "📷 사진 첨부하기", action: "block", blockId: PHOTO_BLOCK_ID, messageText: "사진 첨부하기" },
];
// 버튼(또는 같은 말을 직접 친 것)은 기록이 아니다 — 저장하지 않고 안내만 한다
const BUTTON_TEXT = {
  "일지 기록하기": "기록하실 내용을 보내 주세요.\n예) 1층 화장실 전등 교체했어요",
  "기록하기": "기록하실 내용을 보내 주세요.\n예) 1층 화장실 전등 교체했어요",
  "사진 첨부하기": "아래 '📷 사진 첨부하기' 버튼을 누르거나, 채팅창의 + 로 사진을 보내 주세요.",
};

const reply = (text) => ({
  version: "2.0",
  template: { outputs: [{ simpleText: { text: String(text).slice(0, 1000) } }], quickReplies: MENU },
});

const kstDay = (d = new Date()) =>
  new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);

// ── 1) 앱에서 연결코드 발급 ────────────────────────────────────
// 로그인한 소장이 자기 화면에서 누른다. ID 토큰으로 본인·현장을 확인한다.
const ALLOWED_ORIGINS = [
  "https://buildingdaily-app.web.app",
  "https://buildingdaily-app.firebaseapp.com",
  "https://buildingdaily.co.kr",
  "https://www.buildingdaily.co.kr",
  "http://localhost:5000",
  "http://localhost:5599",
];

exports.issueKakaoLinkCode = onRequest(
  { invoker: "public", timeoutSeconds: 30, memory: "256MiB", cors: ALLOWED_ORIGINS },
  async (req, res) => {
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ error: "POST만 허용" });

    let uid, aptId;
    try {
      const idToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      const decoded = await getAuth().verifyIdToken(idToken, true);
      if (decoded.mustChangePw === true) {
        return res.status(403).json({ error: "비밀번호를 먼저 변경한 뒤 연결해 주세요." });
      }
      if (!decoded.aptId) return res.status(403).json({ error: "현장 정보가 없는 계정입니다." });
      // ★소장(staff)만 (2026-10-07 · 2-28). 연결되면 kakaoSkill 이 admin SDK 로 이 현장에 쓴다 —
      //   보안규칙을 거치지 않는다. 규칙의 isStaff 와 같은 claim 을 봐서, 규칙상 쓸 수 없는
      //   관리단(officer)·viewer 가 카톡으로 일지에 쓰는 길을 막는다. 앱 버튼 숨김은 겉모습일 뿐이다.
      if (decoded.role !== "staff") {
        return res.status(403).json({ error: "카톡 연결은 관리소장 계정에서만 할 수 있어요." });
      }
      uid = decoded.uid;
      aptId = decoded.aptId;
    } catch (e) {
      return res.status(401).json({ error: "로그인이 만료되었습니다. 새로고침 후 다시 시도해 주세요." });
    }

    const db = getFirestore();
    // ★Math.random 금지 — V8 의 PRNG 는 몇 개 관측하면 역산돼 다음 코드가 예측된다.
    //   보안 토큰은 crypto 난수로. 범위·자릿수(6자, 선행 0 없음)는 기존과 동일하게 유지한다.
    const code = String(randomInt(100000, 1000000));
    await db.collection("kakaoLinkCodes").doc(code).set({
      uid, aptId,
      expiresAt: Date.now() + LINK_CODE_TTL_MS,
      used: false,
      createdAt: FieldValue.serverTimestamp(),
    });
    logger.info("kakao_link_code_issued", { uid, aptId });
    res.json({ ok: true, code, expiresInMin: LINK_CODE_TTL_MS / 60000 });
  }
);

// ── 2) 카카오 스킬 서버(웹훅) ──────────────────────────────────
// ★콜백(useCallback:true)은 **있으면 쓰고 없으면 지금처럼 돈다** (2026-08-28).
//   분기 기준은 요청의 `userRequest.callbackUrl` 존재 여부 — 오픈빌더 콘솔에서 켜야 온다.
//   이렇게 두는 이유:
//     · 배포와 콘솔 설정의 순서가 풀린다. 코드를 먼저 올려도 아무것도 안 깨진다
//     · 되돌리기가 콘솔에서 끄는 것으로 끝난다 — **롤백에 배포가 필요 없다**
//     · 시뮬레이터는 콜백을 지원하지 않는다(카카오 공식) → 동기 경로로 떨어져 그대로 테스트된다
//
// ★왜 콜백인가: 콜드스타트가 5초 SLA 를 넘겨(실측 5.52s·6.45s) 저장은 됐는데 사용자에겐
//   1001 타임아웃이 떴다. 콜백은 그 제한 자체를 없앤다. 응답 후에도 코드가 계속 도는 것은
//   콜드·웜 모두 60초까지 실측했다 — docs/측정_CloudRun_응답후실행_20260827.md
//
// ★callbackUrl 은 **멱등성 키가 아니다.** 이 invocation 의 답장 채널 주소일 뿐이라
//   사용자가 다시 보내면 새 요청·새 URL 이 된다. 1회용이 막는 건 '답장 중복'이지
//   '기록 중복'이 아니다. 콜백의 중복 기여는 간접적이다 — 오류가 안 뜨니 재전송할 이유가 없어진다.
const WAIT_TEXT = "적는 중이에요…";
const CALLBACK_CAP_MS = 5000;   // 콜백 POST 자체의 천장(2회 시도 = 최악 10초). timeoutSeconds(60) 안에서 논다

// ★memory 가 512MiB 인 이유 — 성능이 아니라 **전제**다 (2026-08-28).
//   응답을 먼저 보내고 나서 저장하는 구조라, 응답 뒤에도 CPU 를 받아야 한다.
//   기본값(cpu-throttling = 요청 중에만 CPU)에서는 응답 후 I/O 가 **58배** 느려져
//   저장이 4분 40초 걸리고 콜백 URL(1분)이 만료돼 최종 답장이 영영 안 갔다.
//   `--no-cpu-throttling` 을 걸면 4.8초로 줄어드는 것을 실기기로 확인했다.
//   그런데 Cloud Run 은 **512Mi 미만에서 --no-cpu-throttling 을 거부한다.**
//   → 256MiB 로 되돌리는 순간 그 설정이 충돌해 무너진다. 둘은 한 쌍이다.
//
// ★cpu-throttling 은 여기 못 적는다. firebase-functions 7.2.5 에 그런 옵션이 없고
//   (`cpu` 는 vCPU 개수다), firebase-tools 15.11.0 은 그 문자열을 아예 모른다(lib 전체 0건).
//   그래서 **Cloud Run 외부 설정으로만 존재한다**:
//     gcloud run services update kakaoskill --region us-central1 --no-cpu-throttling
//   재배포해도 살아남는 것을 실측했다(소스 동일·소스 변경 배포 각 1회, 애너테이션 유지).
//   ★단 이건 **관측이지 플랫폼 보증이 아니다.** firebase-tools 업그레이드나 API 변경으로
//     바뀔 수 있고, 함수를 삭제 후 재생성하면 새 서비스라 사라진다.
//   → 그래서 배포 뒤에 **실제 서버 상태를 조회하는 검사**를 둔다:
//     node scripts/check-deployed-config.mjs
//     "코드에 적혀 있으니 적용됐겠지"로 넘어가지 말 것(운영 가이드 §8-4).
// ★timeoutSeconds 60 (2026-09-07). 10초에서 올렸다 — 사진을 붙이기 전 선행 작업이다.
//   콜백 경로에서는 이 값이 **아무것도 안 막는다**(실측): 256Mi·기본 스로틀 때
//   응답 후 저장이 4분 40초 걸렸는데도 끝까지 돌았고 콜백 POST 도 두 번 나갔다.
//   그런데도 올리는 이유 둘:
//     ① **동기 경로에는 실제로 걸린다.** callbackUrl 이 없으면(시뮬레이터, 콘솔에서
//        콜백 끄기 = 설계된 롤백 경로) 작업 전체가 요청 안에서 돈다. 사진이 들어가면
//        10초를 넘길 수 있고, 그때는 **저장이 중간에 잘린다.** 롤백 경로가 데이터를
//        자르는 건 곤란하다.
//     ② 위 실측은 **관측이지 플랫폼 보증이 아니다**(cpu-throttling 이 재배포에
//        살아남는 것과 같은 범주, §4.20). 타임아웃은 실제 실행시간으로만 과금되므로
//        올리는 비용이 0 이다 — 검증 안 된 플랫폼 동작에 대한 공짜 보험이다.
//   ★상한이 60인 이유는 라운드 넘버가 아니라 **측정의 끝**이다. 응답 후 실행은
//     docs/측정_CloudRun_응답후실행_20260827.md 에서 60초까지만 확인됐다. 그 너머는
//     모르고, 카카오 callbackUrl 수명(보수적으로 1분)을 넘기면 답장도 못 간다.
//   ★이 값은 예산이 아니라 **백스톱**이다. 실제 제어는 단계별 천장(CALLBACK_CAP_MS ·
//     PHOTO_DL_CAP_MS · PHOTO_BATCH_CAP_MS)과 '텍스트 먼저 저장하는 순서'가 한다.
//     여기에 닿았다면 그건 타임아웃 문제가 아니라 설계 문제다.
//   ★옵션 객체와 `onRequest(` 사이에 주석을 끼우지 말 것 — 검사 정규식이
//     `onRequest\(\s*\{` 로 잡아서 값을 못 찾고 "검사가 낡았다"로 빨개진다(실제로 걸렸다).
exports.kakaoSkill = onRequest(
  { invoker: "public", timeoutSeconds: 60, memory: "512MiB", secrets: [kakaoSkillSecret] },
  async (req, res) => {
    // 카카오는 항상 POST 한다. 그 밖의 메서드는 조용히 물린다(주소 탐색에 정보를 주지 않는다).
    if (req.method !== "POST") return res.status(405).json(reply("잘못된 요청입니다."));

    const secret = kakaoSkillSecret.value();
    if (!secret) {
      logger.error("kakao_skill_secret_missing");
      return res.status(503).json({ error: "unavailable" });
    }
    if (!skillSecretOk(req, secret)) {
      logger.warn("kakao_skill_unauthorized");
      return res.status(401).json({ error: "unauthorized" });
    }

    const body = req.body || {};
    const utterance = String(body.userRequest?.utterance ?? "").trim();
    const botUserKey = String(body.userRequest?.user?.id ?? "").trim();
    const rawCallbackUrl = String(body.userRequest?.callbackUrl ?? "").trim();
    const callbackUrl = rawCallbackUrl ? allowedCallbackUrl(rawCallbackUrl) : null;
    if (rawCallbackUrl && !callbackUrl) {
      // 출처(scheme+host)만 남긴다 — 경로·쿼리에 1회용 토큰이 있다. KAKAO_CALLBACK_ORIGIN 을 맞출 때 이 값을 본다.
      let origin = "invalid";
      try { origin = new URL(rawCallbackUrl).origin; } catch {}
      logger.warn("kakao_callback_rejected", { origin });
      return res.status(400).json({ error: "invalid_callback" });
    }

    if (!botUserKey) return res.json(reply("사용자를 확인하지 못했어요."));

    // ── 사진 (2026-09-07) ─────────────────────────────────────────────
    // 두 경로에서 온다. 뽑는 방법만 다르고 그 뒤는 같다 — extractPhotoUrls 가 흡수한다.
    //   ① 직접 첨부: 카톡 `+` 로 보낸 사진이 `utterance` 에 서명 URL 하나로 온다
    //      (talk.kakaocdn.net · 3년). ★주 경로다 — 0탭이고 되묻기가 없어 유실 위험이 없다
    //   ② 플러그인: `detailParams.<param>.value` 안의 secureUrls
    //      (secure.kakaocdn.net · 10분). 여러 장·개인정보 사진용 보조 경로
    // ★사진도 텍스트와 **같은 자리**에서 답한다(safeHandle). 경로가 갈리면 한쪽만 고쳐진다.
    //   그래야 신원 확인·하루 상한도 사진에 똑같이 걸린다.
    const db = getFirestore();
    const photos = extractPhotoUrls(body);

    if (!utterance && !photos.length) return res.json(reply("무엇을 적을까요? 오늘 하신 일을 한 줄로 보내 주세요."));
    const button = !photos.length && BUTTON_TEXT[utterance.replace(/^[^가-힣]+/, "")];
    if (button) return res.json(reply(button));

    // 2-a) 6자리 숫자만 보냈으면 '연결' 시도로 본다.
    //   ★연결은 콜백으로 넘기지 않는다 — 빠르고(트랜잭션 1회), "적는 중이에요…" 뒤에
    //     "연결됐어요"가 오는 건 어색하다.
    const onlyDigits = utterance.replace(/\D/g, "");
    if (/^\d{6}$/.test(onlyDigits) && utterance.length <= 8) {
      return res.json(reply(await safeLink(db, onlyDigits, botUserKey)));
    }

    // 2-b) 콜백 안 켜짐 — 지금까지와 똑같이 동기로 처리한다
    if (!callbackUrl) return res.json(reply(await safeHandle(db, botUserKey, utterance, photos)));

    // 2-c) 콜백 켜짐 — 먼저 답하고 그 다음에 일한다
    res.json({ version: "2.0", useCallback: true, data: { text: WAIT_TEXT } });
    // ★★이 아래에서 res 를 다시 만지지 않는다. 이미 보낸 응답에 또 쓰면 죽는다.
    //   그리고 아래 둘은 **절대 throw 하지 않는다** — 여기서 던지면 unhandled rejection 이 되어
    //   저장도 콜백도 안 된다. safeHandle·postCallback 이 편의가 아니라 구조인 이유다.
    const text = await safeHandle(db, botUserKey, utterance, photos);
    await postCallback(callbackUrl, text);
  }
);

// 동기·콜백 두 경로가 **같은 코드**를 타게 하는 자리. 절대 throw 하지 않는다.
//   ★두 경로가 갈리면 한쪽만 고쳐지는 사고가 난다(2026-08-27 editingLogId 가 그 모양이었다).
async function safeHandle(db, botUserKey, utterance, photos = []) {
  try {
    return await handleUtterance(db, botUserKey, utterance, photos);
  } catch (e) {
    logger.error("kakao_skill_error", { err: String(e) });
    // ★사용자에게 서버 오류 원문을 보이지 않는다(§4.13 과 같은 원칙)
    return "지금은 저장하지 못했어요. 잠시 뒤 다시 보내 주세요.";
  }
}

async function safeLink(db, code, botUserKey) {
  try {
    return await linkAccount(db, code, botUserKey);
  } catch (e) {
    logger.error("kakao_link_error", { err: String(e) });
    return "연결하지 못했어요. 앱에서 6자리 숫자를 새로 받아 다시 보내 주세요.";
  }
}

// 연결된 계정이 지금도 유효한 해당 현장 소장인지 Auth 에서 재확인한다 (2026-12-14).
//   kakaoSkill 은 Admin SDK 로 Firestore/Storage 에 직접 쓰므로, kakaoLinks 매핑만 믿으면
//   비활성화·삭제·비번초기화·현장변경·역할변경된 계정이 계속 기록을 밀어 넣을 수 있다.
async function verifyLinkedStaff(uid, aptId) {
  if (!uid || !aptId) return { ok: false, reason: "missing" };
  let user;
  try {
    user = await getAuth().getUser(uid);
  } catch (e) {
    if (e?.code === "auth/user-not-found") return { ok: false, reason: "not_found" };
    throw e; // 일시적 Auth 장애는 상위로 던져 fail-closed ("잠시 뒤 다시 보내 주세요")
  }
  if (user.disabled) return { ok: false, reason: "disabled" };
  const claims = user.customClaims || {};
  if (claims.mustChangePw === true) return { ok: false, reason: "must_change_pw" };
  if (claims.role !== "staff" || claims.aptId !== aptId) return { ok: false, reason: "claims_mismatch" };
  return { ok: true };
}

// 실제 일. 답장 문구를 **반환**한다 — 어떻게 보낼지는 호출부가 정한다(동기 res.json / 콜백 POST).
async function handleUtterance(db, botUserKey, utterance, photos = []) {
  // 그 밖의 말은 기록으로 본다 — 연결돼 있어야 한다
  const link = await db.collection("kakaoLinks").doc(botUserKey).get();
  if (!link.exists) {
    return "아직 연결되지 않았어요.\n건물데일리 앱에서 '카톡 연결'을 눌러 6자리 숫자를 받은 뒤, 여기로 그 숫자만 보내 주세요.";
  }
  const { aptId, uid } = link.data();
  const authCheck = await verifyLinkedStaff(uid, aptId);
  if (!authCheck.ok) {
    logger.warn("kakao_link_revoked_or_invalid", { aptId, uid: uid || null, reason: authCheck.reason });
    if (authCheck.reason === "must_change_pw") {
      return "앱에서 비밀번호를 먼저 변경한 뒤 이용해 주세요.";
    }
    try { await db.collection("kakaoLinks").doc(botUserKey).delete(); } catch (e) {
      logger.error("kakao_link_cleanup_error", { err: String(e) });
    }
    return "연결이 만료되었어요.\n건물데일리 앱에서 '카톡 연결'을 눌러 다시 연결해 주세요.";
  }

  // 하루 상한 — 잘못된 자동화나 오작동이 기록을 뒤덮는 것을 막는다
  const day = kstDay();
  const cntRef = db.collection("kakaoUsage").doc(`${botUserKey}__${day}`);
  const over = await db.runTransaction(async (tx) => {
    const s = await tx.get(cntRef);
    const n = (s.exists ? s.data().n : 0) || 0;
    if (n >= DAILY_LINE_LIMIT) return true;
    // 사진도 장당 하나로 센다 — 오작동이 Storage 를 채우는 것도 같이 막는다
    tx.set(cntRef, { n: n + Math.max(1, photos.length), aptId, at: FieldValue.serverTimestamp() }, { merge: true });
    return false;
  });
  if (over) return "오늘은 여기까지 적었어요. 나머지는 앱에서 이어서 적어 주세요.";

  // ── 사진 ──────────────────
  // ★받는 즉시 저장한다. 설명을 기다리느라 미루면 이탈하는 순간 사진이 사라진다
  //   (§4.20 — 증빙 시스템에서는 중복 방지보다 유실 방지가 우선).
  if (photos.length) return await savePhotos(db, aptId, day, photos);

  // ★분류 전 기록으로 받아 둔다 — 분류는 앱 '오늘'에서(openPendingRecord 주석).
  //   줄바꿈은 그대로 둔다. 소장이 나눈 경계라 분류기가 그 자리에서 자른다(today.js verifySpans).
  const text = utterance.slice(0, MAX_UTTERANCE);
  await openPendingRecord(db, aptId, day, text);
  logger.info("kakao_line_saved", { aptId, len: text.length });

  const cut = utterance.length > MAX_UTTERANCE ? "\n(너무 길어 앞부분만 적었어요)" : "";
  return `적었습니다.\n· ${text}${cut}`;
}

// 콜백 URL 로 최종 말풍선을 보낸다. **절대 throw 하지 않는다.**
//   ★저장은 이미 끝났다. 여기서 실패해도 기록은 남는다 — 되돌리지 않는다(유실 방지 우선, §4.20).
//   ★URL 은 1분·1회용이라 재시도는 한 번이면 족하다. 그 이상은 만료라 의미가 없다.
//   형식은 스킬 응답 포맷과 같다 — reply() 를 그대로 쓴다.
async function postCallback(url, text, doFetch = fetch, log = logger) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await doFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reply(text)),
        redirect: "error",
        signal: AbortSignal.timeout(CALLBACK_CAP_MS),
      });
      if (r && r.ok) return true;
      log.error("kakao_callback_failed", { attempt, status: r && r.status });
    } catch (e) {
      log.error("kakao_callback_failed", { attempt, err: e?.name || "Error" });
    }
  }
  return false;
}

// 연결코드 검증 → botUserKey ↔ 현장 매핑 생성
async function linkAccount(db, code, botUserKey) {
  // ── 무차별 대입 상한 (같은 botUserKey · 시간당 실패 5회) ──
  //   스킬을 거쳐 들어온 카톡 사용자에게도 짧은 코드의 실패 상한을 적용한다.
  //   장애로 연결을 막지 않는다(fail-open, §4.11) — 카운터가 죽어도 정상 연결은 되게 한다.
  const hour = new Date().toISOString().slice(0, 13).replace(/[-T:]/g, "");   // yyyymmddhh
  const failRef = db.collection("kakaoLinkFails").doc(`${botUserKey}__${hour}`);
  try {
    const fs = await failRef.get();
    if ((fs.exists ? fs.get("n") || 0 : 0) >= LINK_FAIL_PER_HOUR) {
      logger.warn("kakao_link_ratelimited", { hour });
      return "연결 시도가 많습니다. 잠시 뒤 앱에서 새 숫자를 받아 다시 보내 주세요.";
    }
  } catch (e) {
    logger.error("kakao_link_rate_read (fail-open)", { err: String(e) });
  }

  const ref = db.collection("kakaoLinkCodes").doc(code);
  const linked = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const d = snap.data();
    if (d.used === true) return null;
    if (Date.now() > (d.expiresAt || 0)) return null;
    tx.update(ref, { used: true, usedAt: FieldValue.serverTimestamp() });
    tx.set(db.collection("kakaoLinks").doc(botUserKey), {
      uid: d.uid, aptId: d.aptId, linkedAt: FieldValue.serverTimestamp(),
    });
    return d;
  });
  if (!linked) {
    // 실패 1회 적립 — 상한에 쓰인다. 카운터 장애면 그냥 넘어간다(fail-open)
    try {
      await failRef.set({ n: FieldValue.increment(1), at: FieldValue.serverTimestamp() }, { merge: true });
    } catch (e) {
      logger.error("kakao_link_rate_bump (fail-open)", { err: String(e) });
    }
    // 형식·만료·사용됨을 구분해 말하지 않는다 — 코드 대입을 돕지 않는다
    return "연결하지 못했어요. 앱에서 6자리 숫자를 새로 받아 다시 보내 주세요.";
  }
  logger.info("kakao_linked", { aptId: linked.aptId });
  // ★사용법을 알려 주는 **유일하게 확실히 읽히는 자리**다 — 소장이 앱에서 6자리를 받아
  //   방금 직접 친 직후라 주목도가 가장 높고, 딱 1회다.
  //   ★매 응답에 반복해 붙이지 말 것: 하루에 여러 번 보는 사람에게 같은 안내는 곧 안 읽는 문구가 된다.
  //   ★"그냥 보내면 된다"를 행동 규칙으로 적는다 — 5060 사용자에게는 기능을 찾게 만드는 것보다
  //     한 문장으로 무엇을 하면 되는지 말해 주는 편이 통한다.
  // ★카톡 기록이 업무일지에 바로 안 보이는 이유(앱에서 정리)를 여기서 한 번 말한다 — 답장마다 붙이지 않는다(위 주석)
  return "연결됐어요.\n📝 하신 일을 그냥 보내시면 받아 적어 두고, 앱을 열면 일지·민원으로 나눠 드려요.\n📷 사진도 그냥 보내시면 됩니다.";
}

// 그 날짜 workLogs 문서의 `workPhotos` 에 URL 을 덧붙인다 — 앱의 `flushTodayPhotos` 와 같은 자리·같은 모양.
//   ★실제 저장 구조를 Firestore 에서 확인하고 맞췄다: **평평한 다운로드 URL 문자열 배열**
//     (`arrayValue.values[].stringValue`). 객체나 중첩 배열로 바꾸면 읽는 네 화면이 다 깨진다 —
//     worklog.js 는 `<img src="${p}">` 로, monthlyReport.js 는 `typeof url === 'string'` 로 거른다.
//   ★사진은 줄이 아니라 **하루** 단위다. 앱이 그렇게 살고 있고(today.js 주석), 줄 단위로 나누려면
//     네 화면의 스키마를 다 바꿔야 한다.
async function appendWorkPhotos(db, aptId, date, urls) {
  const col = db.collection("apartments").doc(aptId).collection("workLogs");
  // 웹 writeWorkLogDay와 같은 문서 선택 규칙. 기존 ID는 보존하고 첫 저장은 날짜 ID에 모인다.
  const daily = col.doc(date);
  const old = (await col.where("date", "==", date).limit(1).get()).docs[0]?.ref;
  await db.runTransaction(async (tx) => {
    let ref = old || daily;
    let snap = await tx.get(ref);
    if (!snap.exists && ref.id !== daily.id) {
      ref = daily;
      snap = await tx.get(ref);
    }
    if (!snap.exists) {
      tx.set(ref, { date, content: "", workPhotos: urls, tags: [], timestamp: FieldValue.serverTimestamp() });
      return;
    }
    const before = snap.data();
    if (before.date !== date) throw new Error("work log date mismatch");
    const photos = before.workPhotos || before.photos;
    tx.update(ref, { workPhotos: [...(Array.isArray(photos) ? photos : []), ...urls] });
  });
}

// ══════════════════════════════════════════════════════════════════════
// 분류 전 기록 (2026-10-02 · 2-5 사용자 결정: 카톡은 받아 적기, 분류는 웹에서)
// ══════════════════════════════════════════════════════════════════════
// 앱 오늘 적기의 '원본 즉시 저장'(public/js/api/records.js openPendingRecord)과 **같은 모양**이다 —
//   kind:null · aiStatus:'pending' · inputId = 자기 ID. 소장이 앱 '오늘'을 열면 today.js classifyKakaoInbox 가
//   이걸 집어 오늘 적기와 같은 분류기·확인 화면·저장 경로로 보낸다. 저장되면 '분류됨'으로 닫힌다(지우지 않는다).
// ★서버에서 분류하지 않는다 — 분류 프롬프트는 today.js 에 하나뿐이고(동결), 사본을 두면 한쪽만 고쳐진다.
// ★workLogs 에 바로 쓰지 않는다. 분류 전 원문을 일지에 넣으면 분류 뒤 같은 내용이 두 벌이 된다.
//   그동안은 업무일지·모아보기에 안 보이고 '오늘'의 '정리 안 된 기록'에 뜬다 — 잃는 건 없다.
// ★이게 이제 **유일한 저장**이다. 예전 records dual-write 처럼 조용히 삼키면 안 된다 —
//   실패는 위로 던져 safeHandle 이 "저장하지 못했어요"로 답하게 한다(적었다고 거짓말하지 않는다).
// 계약: 같은 ID 로 **원문 먼저(recordRaw) → 기록 나중(records)**. 뒤집으면 원문 없는 기록이 남는다.
//   records 문서에는 rawText 를 담지 않는다(rawRef 만). 원문은 staff 만 읽는다.
async function openPendingRecord(db, aptId, date, text, now = FieldValue.serverTimestamp) {
  const records = db.collection("apartments").doc(aptId).collection("records");
  const id = records.doc().id;                       // ★1:1 — 원문과 기록이 같은 ID 를 쓴다
  await db.collection("recordRaw").doc(aptId).collection("items").doc(id).set({
    rawText: text, date, source: "kakao", schema: SCHEMA, createdAt: now(),
  });
  await records.doc(id).set({
    date, text, kind: null, aiStatus: "pending", source: "kakao",
    inputId: id, rawRef: `recordRaw/${id}`, schema: SCHEMA, createdAt: now(),
  });
  return id;
}

// ══════════════════════════════════════════════════════════════════════
// 사진 (2026-09-07)
// ══════════════════════════════════════════════════════════════════════
// 들어오는 길이 둘이고, **뽑는 방법만 다르고 그 뒤는 같다.**
//   ① 직접 첨부(주 경로) — 카톡 `+` 로 보낸 사진이 `utterance` 에 서명 URL 하나로 온다.
//      host `talk.kakaocdn.net` · 서명 유효기간 약 3년(실측 2029-09-06).
//      0탭이고 되묻기가 없어 **유실 위험이 없다.**
//   ② 플러그인(보조) — `detailParams.<param>.value` 안의 `secureUrls`.
//      host `secure.kakaocdn.net` · 10분. 여러 장·개인정보 사진용.
//      ★되묻기 대기 중 글을 쓰면 그 글이 통째로 버려진다(2026-09-07 실측) — 그래서 주 경로가 아니다.
//
// ★카카오 서명 URL 은 **어디에도 저장하지 않는다.** 3년짜리라 Firestore 에 남으면
//   사실상 3년짜리 공개 링크가 되고, `recordRaw` 는 원문 보존 규칙상 지우기도 어렵다.
//   받는 즉시 우리 Storage 로 옮기고 URL 은 버린다.
const PHOTO_HOSTS = new Set(["talk.kakaocdn.net", "secure.kakaocdn.net"]);
const PHOTO_SIG = ["credential", "expires", "signature"];   // 서명 URL 임을 가르는 쿼리 3종
const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const PHOTO_MAX_COUNT = 10;                 // 플러그인 상한과 같다
const PHOTO_DL_CAP_MS = 20000;              // 한 장당 다운로드 천장
// 한 번에 받은 사진 **전체**의 천장(받기+올리기). 예산: 이것 + 콜백 최악 10초(CALLBACK_CAP_MS×2)
//   + 앞 단계 여유 < timeoutSeconds(60)·callbackUrl 수명(1분). check-photo-save 가 이 산술을 잰다.
const PHOTO_BATCH_CAP_MS = 35000;

// 사진 URL 인가. ★확장자로 거르지 않는다 — png·jpg 가 섞여 나오고 gif·heic 도 가능하다.
//   실제 타입은 받을 때 `content-type` 으로 본다.
//   ★공백이 있으면 사진이 아니다 — "메시지 전체가 URL 하나"가 직접 첨부의 성질이다(실측).
//     이 조건이 "사용자가 링크를 글에 섞어 보낸 경우"를 사진으로 오인하는 것을 막는다.
function isPhotoUrl(s) {
  const t = String(s ?? "").trim();
  if (!t || /\s/.test(t)) return false;
  try {
    const x = new URL(t);
    if (x.protocol !== "https:") return false;
    if (!PHOTO_HOSTS.has(x.host)) return false;         // ★정확히 일치. endsWith 로 바꾸지 말 것
    return PHOTO_SIG.every((k) => x.searchParams.get(k));
  } catch { return false; }
}

// 두 경로를 한 자리에서 흡수한다. **절대 throw 하지 않는다** — 못 뽑으면 빈 배열이고,
//   그러면 평소처럼 텍스트로 저장된다(모르는 호스트가 와도 유실이 없다).
function extractPhotoUrls(body) {
  try {
    const out = [];
    const dp = (body?.action?.detailParams && typeof body.action.detailParams === "object")
      ? body.action.detailParams : {};
    for (const k of Object.keys(dp).slice(0, 20)) {
      let v = dp[k]?.value;
      if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = null; } }
      if (v && v.secureUrls) out.push(...urlList(v.secureUrls));
    }
    if (!out.length) out.push(String(body?.userRequest?.utterance ?? "").trim());
    return out.filter(isPhotoUrl).slice(0, PHOTO_MAX_COUNT);
  } catch (e) {
    logger.error("kakao_photo_extract_error", { err: String(e) });
    return [];
  }
}

// ★secureUrls 는 JSON 배열이 아니라 `List(url1, url2)` 꼴 **문자열**로 온다(카카오 공식 예시).
//   배열로 가정하면 여러 장이 1건으로 뭉개지고 host 를 잃는다.
//   ★쉼표로 그냥 자르지 않는다. 서명 URL 의 쿼리스트링에 쉼표가 들어갈 수 있어서
//     '다음 URL 이 시작하는 자리'에서만 자른다.
function urlList(v) {
  if (Array.isArray(v)) return v;
  const s = String(v ?? "").trim();
  if (!s) return [];
  const inner = /^List\(([\s\S]*)\)$/.exec(s);
  return (inner ? inner[1] : s).split(/,\s*(?=https?:\/\/)/).map((x) => x.trim()).filter(Boolean);
}

// 한 장을 받아 온다. **절대 throw 하지 않는다** — 실패는 null.
//   ★상한이 두 겹이다. `content-length` 로 미리 거르고, 그게 없거나 거짓이어도
//     **실제 바이트를 세며** 넘으면 끊는다. 헤더만 믿으면 그건 상한이 아니다.
//   ★Range 는 이 CDN 이 무시한다(실측 200, content-range 없음) — 부분 수신을 기대하지 말 것.
//   ★redirect:"manual" — 허용목록은 최초 URL 에만 걸린다. 따라가면 가드 밖으로 나간다.
async function fetchPhoto(url, log, doFetch = fetch) {
  let r = null;
  try {
    if (!isPhotoUrl(url)) { log.error("kakao_photo_blocked", { host: hostOf(url) }); return null; }
    r = await doFetch(url, { redirect: "manual", signal: AbortSignal.timeout(PHOTO_DL_CAP_MS) });
    if (!r.ok) { log.error("kakao_photo_fetch", { status: r.status }); return null; }
    const declared = Number(r.headers.get("content-length") || 0);
    if (declared > PHOTO_MAX_BYTES) { log.error("kakao_photo_too_big", { declared }); return null; }
    const type = String(r.headers.get("content-type") || "").split(";")[0].trim();
    const chunks = [];
    let bytes = 0;
    for await (const c of r.body) {
      bytes += c.length;
      if (bytes > PHOTO_MAX_BYTES) { log.error("kakao_photo_too_big", { streamed: bytes }); return null; }
      chunks.push(c);
    }
    if (!bytes) { log.error("kakao_photo_empty"); return null; }
    const buf = Buffer.concat(chunks);
    // ★파일 종류는 **바이트로** 정한다. CDN 의 content-type 도 URL 확장자도 못 믿는다 —
    //   `.png` 에 `image/png` 를 주면서 내용은 JPEG 인 것을 실측했다(2026-09-07).
    const kind = sniffImage(buf);
    if (!kind) {
      // ★모르는 형식은 이미지로 가정하지 않는다. 저장하면 타입을 믿는 곳이 전부 틀린다 —
      //   다운로드 실패와 같은 경로로 강등해 '받지 못함' 줄을 남긴다(유실은 없다).
      log.error("kakao_photo_unknown_type", { declared: type, head: buf.subarray(0, 8).toString("hex") });
      return null;
    }
    if (type && type !== kind.type) log.info("kakao_photo_type_mismatch", { declared: type, actual: kind.type });
    return { buf, type: kind.type, ext: kind.ext, bytes };
  } catch (e) {
    log.error("kakao_photo_fetch", { err: String(e) });
    return null;
  } finally {
    try { await r?.body?.cancel(); } catch { /* 다 읽었으면 이미 닫혀 있다 */ }
  }
}

const hostOf = (u) => { try { return new URL(String(u)).host.slice(0, 80); } catch { return null; } };

// 매직 바이트로 이미지 종류를 판정한다. 목록에 없으면 **null** — 이미지로 가정하지 않는다.
//   ★좁게 잡으면 멀쩡한 사진이 '받지 못함'으로 강등되므로, 카톡이 실제로 낼 만한 웹 형식만 담는다.
const MAGIC = [
  { ext: "jpg", type: "image/jpeg", sig: [0xff, 0xd8, 0xff] },
  { ext: "png", type: "image/png", sig: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { ext: "gif", type: "image/gif", sig: [0x47, 0x49, 0x46, 0x38] },                      // "GIF8"
  { ext: "webp", type: "image/webp", sig: [0x52, 0x49, 0x46, 0x46], at8: [0x57, 0x45, 0x42, 0x50] }, // "RIFF"…"WEBP"
];
function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  for (const m of MAGIC) {
    if (m.sig.every((b, i) => buf[i] === b) && (!m.at8 || m.at8.every((b, i) => buf[8 + i] === b))) return m;
  }
  return null;
}

// 우리 Storage 에 올리고 **다운로드 URL** 을 돌려준다. **절대 throw 하지 않는다.**
//   ★경로 격리(§4.8)를 여기서 코드가 직접 지킨다 — admin SDK 는 storage.rules 를 우회한다.
//     앱의 `aptStorageRef` 와 같은 `apartments/{aptId}/…` 규칙이어야 기존 사진과 같은 자리에 쌓인다.
//   ★반환값이 경로가 아니라 다운로드 URL 인 이유: 앱 화면이 `workPhotos`/`photos` 를
//     `<img src>` 에 그대로 넣는다(worklog.js). 토큰 내장 URL 이라야 그대로 그려진다.
// ★확장자·contentType 둘 다 **매직 바이트 판정 결과**에서 온다(kind). 헤더에서 유도하지 말 것.
async function storePhoto(aptId, buf, kind, log) {
  try {
    const { ext, type } = kind;
    const name = `apartments/${aptId}/kakao/${Date.now()}_${randomUUID().slice(0, 8)}.${ext}`;
    const bucket = getStorage().bucket();
    const token = randomUUID();
    await bucket.file(name).save(buf, {
      contentType: type,
      metadata: { metadata: { firebaseStorageDownloadTokens: token } },
    });
    return "https://firebasestorage.googleapis.com/v0/b/" + bucket.name
      + "/o/" + encodeURIComponent(name) + "?alt=media&token=" + token;
  } catch (e) {
    log.error("kakao_photo_store", { err: String(e) });
    return null;
  }
}

// 사진 저장. ★일지 본문(`content`)·records 에는 아무것도 쓰지 않는다 — 앱 today.js flushTodayPhotos 와 같다.
//   예전엔 장당 "사진 1장" 줄 + record 를 남겼는데, 그 문구가 소장 일지 본문에 그대로 찍혔다(2026-10-02 지적).
//   사진은 줄이 아니라 하루 단위(`workPhotos`)이고, 설명은 뒤따르는 글이 평소처럼 한 줄로 남는다.
//   ★앱에서 사진을 **읽는** 곳은 전부 `workLogs.workPhotos` 다(업무기록·표준일지·월별보고서·엑셀).
//   ★실패한 장은 답장으로 알린다 — 본문에 '받지 못함' 줄을 남기지 않는다.
// ★병렬 + 전체 천장 (2026-10-03). 순차였을 땐 장당 20초 × 10장 = 200초라 timeoutSeconds(60)를 넘을 수 있었다.
//   그런데 workPhotos 는 **끝에서 한 번** 쓰므로, 루프 중간에 인스턴스가 죽으면 이미 올린 장까지 전부 화면에 안 붙고
//   답장도 안 간다. 그래서 다 같이 받고, 천장에 걸린 장은 '받지 못함'으로 치고 받은 것만 붙인 뒤 답한다.
//   ponytail: 천장에 걸린 장의 업로드가 뒤늦게 끝나면 Storage 에 고아 파일이 남는다(용량만 차지, 화면엔 안 뜸).
//     문제가 되면 AbortSignal 을 storePhoto 까지 넘길 것.
async function savePhotos(db, aptId, day, photos) {
  const one = async (u) => {
    const got = await fetchPhoto(u, logger);
    const url = got ? await storePhoto(aptId, got.buf, got, logger) : null;
    logger.info("kakao_photo_saved", { aptId, ok: !!url, bytes: got ? got.bytes : 0, type: got ? got.type : null, ext: got ? got.ext : null });
    return url;
  };
  // unref — 다 일찍 끝났을 때 남은 타이머가 프로세스를 붙잡지 않게
  const late = new Promise((r) => setTimeout(r, PHOTO_BATCH_CAP_MS, null).unref());
  const saved = (await Promise.all(photos.map((u) => Promise.race([one(u), late])))).filter(Boolean);
  if (saved.length < photos.length) logger.error("kakao_photo_partial", { aptId, ok: saved.length, total: photos.length });
  const ok = saved.length;
  if (ok) await appendWorkPhotos(db, aptId, day, saved);
  if (!ok) return "사진을 저장하지 못했습니다. 다시 보내주세요.";
  const part = ok < photos.length ? `\n(${photos.length - ok}장은 받지 못했어요)` : "";
  return `사진 ${ok}장 받았어요.${part}\n무슨 일인지 한 줄 적어 주세요.`;
}
