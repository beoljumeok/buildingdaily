// 카카오톡 챗봇 — 소장이 카톡에서 바로 일지를 적는다
//
// 왜 카톡인가: 소장은 하루 종일 카톡을 본다. 앱을 열어야 적을 수 있으면 그만큼 안 적힌다.
//   현장에서 "3층 화장실 누수 확인함" 한 줄을 그 자리에서 남기는 게 이 채널의 전부다.
//
// ★ 스킬 타임아웃은 5초 고정이다(카카오가 정한 SLA, 조정 불가).
//   Gemini 추출은 실측 2~8초라 그 안에 못 들어간다. 그래서 **분류하지 않고 원문 그대로 저장**하고
//   바로 답한다. today.js 가 AI 실패 때 쓰는 강등 경로와 같은 원칙이다 — "AI가 죽어도 기록은 남는다".
//   민원인지 일지인지는 앱에서 나중에 고치면 된다. 5초를 넘겨 "실패했습니다"가 뜨는 것보다 낫다.
//   (더 하고 싶으면 카카오 콜백 옵션 — 1분 유효 1회성 URL — 을 쓸 것. 지금은 안 쓴다.)
//
// ★ 신원 확인이 이 기능의 전부다.
//   카카오는 요청에 서명을 하지 않는다. 즉 이 주소는 누구나 POST 할 수 있다.
//   그래서 **미리 연결된 botUserKey 만** 글을 쓸 수 있게 한다. 연결은 앱에서 코드를 받아
//   카톡에 그 6자리를 보내는 방식이다(초대코드 §4.16 과 같은 결).
//   한계: botUserKey 를 알아낸 사람은 그 현장에 글을 쓸 수 있다. 카카오가 주는 불투명한 긴
//   문자열이라 추측은 비현실적이지만, 서명 검증이 아니라는 점은 분명히 안다.
//   서명이 필요해지면 카카오 채널 관리자에서 IP 허용목록을 쓰거나, 발화에 매번 코드를 요구할 것.
//
// 저장 스키마는 앱과 동일하다 — workLogs 의 그 날짜 문서에 줄 추가(날짜당 1문서 유지).
//   새 컬렉션을 만들지 않으므로 모아보기·표준일지·본사 관제가 그대로 읽는다.

const { onRequest } = require("firebase-functions/https");
const logger = require("firebase-functions/logger");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const { getStorage } = require("firebase-admin/storage");
const { randomUUID } = require("node:crypto");

// 연결코드: 숫자 6자리 · 10분 · 1회용. 초대코드(7일·5회)보다 훨씬 짧다 —
// 이건 "지금 내 폰에서 한 번 잇는다"라서 살아 있을 이유가 없다.
const LINK_CODE_TTL_MS = 10 * 60 * 1000;
const SCHEMA = "v0.3";          // ★public/js/api/records.js 의 SCHEMA 와 같은 값이어야 한다
const MAX_UTTERANCE = 500;      // 한 줄 기록용. 넘으면 잘라 저장하고 알린다
const DAILY_LINE_LIMIT = 100;   // 한 사람이 하루에 남길 수 있는 줄 수(폭주·오작동 방어)

const reply = (text) => ({
  version: "2.0",
  template: { outputs: [{ simpleText: { text: String(text).slice(0, 1000) } }] },
});

const kstDay = (d = new Date()) =>
  new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);

// ── 1) 앱에서 연결코드 발급 ────────────────────────────────────
// 로그인한 소장이 자기 화면에서 누른다. ID 토큰으로 본인·현장을 확인한다.
exports.issueKakaoLinkCode = onRequest(
  { invoker: "public", timeoutSeconds: 30, memory: "256MiB", cors: true },
  async (req, res) => {
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ error: "POST만 허용" });

    let uid, aptId;
    try {
      const idToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      const decoded = await getAuth().verifyIdToken(idToken, true);
      if (!decoded.aptId) return res.status(403).json({ error: "현장 정보가 없는 계정입니다." });
      uid = decoded.uid;
      aptId = decoded.aptId;
    } catch (e) {
      return res.status(401).json({ error: "로그인이 만료되었습니다. 새로고침 후 다시 시도해 주세요." });
    }

    const db = getFirestore();
    const code = String(Math.floor(100000 + Math.random() * 900000));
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
//     RECORDS_CAP_MS · PHOTO_DL_CAP_MS)과 '텍스트 먼저 저장하는 순서'가 한다.
//     여기에 닿았다면 그건 타임아웃 문제가 아니라 설계 문제다.
//   ★옵션 객체와 `onRequest(` 사이에 주석을 끼우지 말 것 — 검사 정규식이
//     `onRequest\(\s*\{` 로 잡아서 값을 못 찾고 "검사가 낡았다"로 빨개진다(실제로 걸렸다).
exports.kakaoSkill = onRequest(
  { invoker: "public", timeoutSeconds: 60, memory: "512MiB" },
  async (req, res) => {
    // 카카오는 항상 POST 한다. 그 밖의 메서드는 조용히 물린다(주소 탐색에 정보를 주지 않는다).
    if (req.method !== "POST") return res.status(405).json(reply("잘못된 요청입니다."));

    const body = req.body || {};
    const utterance = String(body.userRequest?.utterance ?? "").trim();
    const botUserKey = String(body.userRequest?.user?.id ?? "").trim();
    const callbackUrl = String(body.userRequest?.callbackUrl ?? "").trim();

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

// 실제 일. 답장 문구를 **반환**한다 — 어떻게 보낼지는 호출부가 정한다(동기 res.json / 콜백 POST).
async function handleUtterance(db, botUserKey, utterance, photos = []) {
  // 그 밖의 말은 기록으로 본다 — 연결돼 있어야 한다
  const link = await db.collection("kakaoLinks").doc(botUserKey).get();
  if (!link.exists) {
    return "아직 연결되지 않았어요.\n건물데일리 앱에서 '카톡 연결'을 눌러 6자리 숫자를 받은 뒤, 여기로 그 숫자만 보내 주세요.";
  }
  const { aptId } = link.data();

  // 하루 상한 — 잘못된 자동화나 오작동이 기록을 뒤덮는 것을 막는다
  const day = kstDay();
  const cntRef = db.collection("kakaoUsage").doc(`${botUserKey}__${day}`);
  const over = await db.runTransaction(async (tx) => {
    const s = await tx.get(cntRef);
    const n = (s.exists ? s.data().n : 0) || 0;
    if (n >= DAILY_LINE_LIMIT) return true;
    // 사진은 장당 한 줄이 된다 — 상한도 장수만큼 센다
    tx.set(cntRef, { n: n + Math.max(1, photos.length), aptId, at: FieldValue.serverTimestamp() }, { merge: true });
    return false;
  });
  if (over) return "오늘은 여기까지 적었어요. 나머지는 앱에서 이어서 적어 주세요.";

  // ── 사진 ──────────────────
  // ★받는 즉시 저장한다. 설명을 기다리느라 미루면 이탈하는 순간 사진이 사라진다
  //   (§4.20 — 증빙 시스템에서는 중복 방지보다 유실 방지가 우선).
  //   그래서 pending 은 '저장을 미루는 장치'가 아니라 **다음 입력을 같은 묶음에 잇는 포인터**다.
  if (photos.length) return await savePhotos(db, aptId, botUserKey, day, photos);

  // pending 이 살아 있으면 방금 그 사진들과 같은 묶음이 된다. 한 번 묶으면 pending 은 닫힌다.
  const inputId = await takePendingInputId(db, botUserKey);
  const line = utterance.slice(0, MAX_UTTERANCE).replace(/\s*\n\s*/g, " ");
  await appendLine(db, aptId, day, line);
  // ★workLogs **다음**이다. 기존 저장이 먼저고, 이건 그 옆에 붙어 도는 일이다.
  await saveRecordsQuietly(db, aptId, day, line, { inputId });
  logger.info("kakao_line_saved", { aptId, len: line.length, grouped: !!inputId });

  const cut = utterance.length > MAX_UTTERANCE ? "\n(너무 길어 앞부분만 적었어요)" : "";
  return `적었습니다.\n· ${line}${cut}`;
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
        signal: AbortSignal.timeout(CALLBACK_CAP_MS),
      });
      if (r && r.ok) return true;
      log.error("kakao_callback_failed", { attempt, status: r && r.status });
    } catch (e) {
      log.error("kakao_callback_failed", { attempt, err: String(e) });
    }
  }
  return false;
}

// 연결코드 검증 → botUserKey ↔ 현장 매핑 생성
async function linkAccount(db, code, botUserKey) {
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
    // 형식·만료·사용됨을 구분해 말하지 않는다 — 코드 대입을 돕지 않는다
    return "연결하지 못했어요. 앱에서 6자리 숫자를 새로 받아 다시 보내 주세요.";
  }
  logger.info("kakao_linked", { aptId: linked.aptId });
  // ★사용법을 알려 주는 **유일하게 확실히 읽히는 자리**다 — 소장이 앱에서 6자리를 받아
  //   방금 직접 친 직후라 주목도가 가장 높고, 딱 1회다.
  //   ★매 응답에 반복해 붙이지 말 것: 하루에 여러 번 보는 사람에게 같은 안내는 곧 안 읽는 문구가 된다.
  //   ★"그냥 보내면 된다"를 행동 규칙으로 적는다 — 5060 사용자에게는 기능을 찾게 만드는 것보다
  //     한 문장으로 무엇을 하면 되는지 말해 주는 편이 통한다.
  return "연결됐어요.\n📝 하신 일을 그냥 보내시면 그날 업무일지에 적힙니다.\n📷 사진도 그냥 보내시면 됩니다.";
}

// 그 날짜 workLogs 문서에 줄 추가 — 앱(today.js appendLogLines)과 같은 스키마
// 그 날짜 workLogs 문서의 `workPhotos` 에 URL 을 덧붙인다 — 앱의 `flushTodayPhotos` 와 같은 자리·같은 모양.
//   ★실제 저장 구조를 Firestore 에서 확인하고 맞췄다: **평평한 다운로드 URL 문자열 배열**
//     (`arrayValue.values[].stringValue`). 객체나 중첩 배열로 바꾸면 읽는 네 화면이 다 깨진다 —
//     worklog.js 는 `<img src="${p}">` 로, monthlyReport.js 는 `typeof url === 'string'` 로 거른다.
//   ★사진은 줄이 아니라 **하루** 단위다. 앱이 그렇게 살고 있고(today.js 주석), 줄 단위로 나누려면
//     네 화면의 스키마를 다 바꿔야 한다. 줄 단위 정보는 `records.photos` 가 이미 들고 있다.
async function appendWorkPhotos(db, aptId, date, urls) {
  const col = db.collection("apartments").doc(aptId).collection("workLogs");
  const snap = await col.where("date", "==", date).limit(1).get();
  if (snap.empty) return;                      // appendLine 이 먼저 만든다 — 없으면 조용히 넘긴다
  const doc = snap.docs[0];
  const cur = Array.isArray(doc.data().workPhotos) ? doc.data().workPhotos : [];
  await doc.ref.update({ workPhotos: [...cur, ...urls] });
}

async function appendLine(db, aptId, date, line) {
  const col = db.collection("apartments").doc(aptId).collection("workLogs");
  const snap = await col.where("date", "==", date).limit(1).get();
  const meta = [{ line, cat: "", loc: "", src: "kakao" }];
  if (snap.empty) {
    await col.add({
      date, content: line, meta, workPhotos: [], tags: [],
      timestamp: FieldValue.serverTimestamp(),
    });
    return;
  }
  const doc = snap.docs[0];
  const cur = doc.data();
  const prev = String(cur.content || "").trim();
  await doc.ref.update({
    content: prev ? prev + "\n" + line : line,
    meta: [...(Array.isArray(cur.meta) ? cur.meta : []), ...meta],
    timestamp: FieldValue.serverTimestamp(),
  });
}

// ══════════════════════════════════════════════════════════════════════
// records dual-write (P0-3 의 서버판, 2026-08-27)
// ══════════════════════════════════════════════════════════════════════
// 왜 여기에 또 쓰나: P0-7 에서 **모아보기 타임라인과 습관 달력의 읽기 경로가
//   workLogs → records 로 옮겨졌다.** 앱의 dual-write 는 public/js/api/records.js 에
//   있고 브라우저에서만 돈다 — 카톡은 그 코드를 안 거친다. 그래서 이 줄을 안 쓰면
//   카톡으로 적은 기록이 **업무일지 화면에만 보이고 모아보기·습관 달력에서 사라진다.**
//
// 계약은 앱과 같다(records.js 의 buildRecord + dualWriteRecords):
//   같은 ID 를 공유해 **원문 먼저(recordRaw) → 기록 나중(records)**.
//   순서를 뒤집으면 원문 없는 기록이 남는다 — 증거로서 반쪽이다.
//   records 문서에는 rawText 를 담지 않는다(rawRef 만). 원문은 staff 만 읽는다.
//
// ★kind 는 '일지', aiStatus 는 'none' 이다. 'pending' 이 아니다 —
//   worklog.js 의 직접 입력 경로와 같은 값이고, 그래야 하는 실제 이유가 있다:
//   worklog.js ensureRecCache 와 habit.js writtenDays 가 **pending/failed 와 kind:null 을
//   빼고 센다.** 여기서 'pending' 을 쓰면 이 함수를 붙인 목적(두 화면에 보이게 하기)이
//   그대로 무효가 된다. 저장처가 이미 workLogs 이므로 '일지'가 사실에도 맞다.
//
// ★줄머리를 벗기지 않는다(worklog.js 는 벗긴다). 대조는 읽는 쪽 normLine 이 양쪽에
//   걸어 주므로 어긋나지 않고, 여기서 벗기면 **같은 자를 맞춰야 할 곳이 네 곳이 된다**
//   (운영 가이드 §9). 카톡은 한 메시지가 한 줄이라 글머리가 붙을 일도 사실상 없다.
const RECORDS_CAP_MS = 1500;

// 실패해도 **절대 throw 하지 않는다.** 카카오 스킬 타임아웃은 5초 고정이라
// 여기서 늦어지거나 터지면 소장 화면엔 "오류가 발생했습니다"만 뜬다 —
// workLogs 는 이미 저장된 뒤라 답장을 막을 이유가 없다.
//
// ponytail: 앱의 recordFailures 컬렉션을 서버에선 안 만든다. 그게 필요했던 이유가
//   "console.error 로 끝나면 사후 조회·집계가 안 된다"인데, 서버 로그는 그 자체로
//   조회·집계된다. ceiling: Cloud Logging 보존기간(기본 30일)을 넘으면 못 본다.
//   그때까지 어긋난 건은 P0-9 건수 대조가 잡는다.
async function saveRecordsQuietly(db, aptId, date, line, opts = {}, log = logger) {
  try {
    // ★타이머를 안 걷는다. 여기서 재는 건 '요청 전체'라 걷어도 되는 자리지만
    //   (§4.13 의 fetch 함정과 다르다), 안 걷어서 잃는 건 답장 뒤 1.5초뿐이고
    //   이 파일에 clearTimeout 선례를 남기지 않는 편이 낫다.
    await Promise.race([
      appendRecords(db, aptId, date, line, opts),
      new Promise((_, rej) => setTimeout(
        () => rej(Object.assign(new Error("records 응답이 늦어요"), { capped: true })), RECORDS_CAP_MS)),
    ]);
  } catch (e) {
    // 천장에 걸린 것과 진짜 실패를 구별해 남긴다 — 천장은 쓰기가 진행 중일 수 있다.
    log.error("kakao_records_failed", { aptId, date, capped: !!e.capped, err: String(e) });
  }
}

async function appendRecords(db, aptId, date, line, opts = {}, now = FieldValue.serverTimestamp) {
  const records = db.collection("apartments").doc(aptId).collection("records");
  const id = records.doc().id;                       // ★1:1 — 원문과 기록이 같은 ID 를 쓴다
  // ① 원문 먼저. apartments/ 밖이라 staff 전용 규칙을 따로 걸 수 있다(records.js 주석 참고).
  await db.collection("recordRaw").doc(aptId).collection("items").doc(id).set({
    rawText: line, date, source: "kakao", schema: SCHEMA, createdAt: now(),
  });
  // ② 기록. 원문 대신 참조만 담는다.
  const rec = {
    date, text: line, kind: "일지", aiStatus: "none", source: "kakao",
    rawRef: `recordRaw/${id}`, schema: SCHEMA, createdAt: now(),
  };
  // ★있을 때만 얹는다. 빈 값으로라도 넣으면 기존 문서와 모양이 갈린다.
  //   photos 는 **우리 Storage 다운로드 URL** 이다 — 카카오 서명 URL 은 여기 오지 않는다.
  if (opts.photos && opts.photos.length) rec.photos = opts.photos;
  if (opts.inputId) rec.inputId = opts.inputId;
  await records.doc(id).set(rec);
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
const PENDING_TTL_MS = 5 * 60 * 1000;       // 사진 뒤 설명을 같은 묶음으로 볼 창

const PHOTO_LINE = "사진 1장";
const PHOTO_FAIL_LINE = "사진 1장 (받지 못함)";

// 사진 URL 인가. ★확장자로 거르지 않는다 — png·jpg 가 섞여 나오고 gif·heic 도 가능하다.
//   실제 타입은 받을 때 `content-type` 으로 본다.
//   ★공백이 있으면 사진이 아니다 — "메시지 전체가 URL 하나"가 직접 첨부의 성질이다(실측).
//     이 조건이 "사용자가 링크를 글에 섞어 보낸 경우"를 사진으로 오인하는 것을 막는다.
function isPhotoUrl(s) {
  const t = String(s ?? "").trim();
  if (!t || /\s/.test(t)) return false;
  try {
    const x = new URL(t);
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

// 다음 입력을 같은 묶음에 잇는 포인터. **기존 record 를 고치는 장치가 아니다** —
//   고치면 workLogs 줄과 어긋나 verify-p0 가 고아로 잡는다(전수 조사 2026-09-07).
//   사진: 살아 있으면 그 묶음에 이어 붙이고, 없으면 새로 연다. 그리고 5분을 다시 잰다.
async function photoInputId(db, botUserKey) {
  const ref = db.collection("kakaoPending").doc(botUserKey);
  const s = await ref.get();
  const d = s.exists ? s.data() : null;
  const alive = d && Date.now() < (d.expiresAt || 0);
  const inputId = alive ? d.inputId : randomUUID();
  await ref.set({ inputId, expiresAt: Date.now() + PENDING_TTL_MS, at: FieldValue.serverTimestamp() });
  return inputId;
}

// 글: 살아 있으면 그 묶음에 붙이고 **닫는다**. 없거나 만료면 null — 평소대로 독립 기록이다.
//   ★만료돼도 지운다. 남겨 두면 다음 사진이 옛 묶음을 되살린다.
async function takePendingInputId(db, botUserKey) {
  try {
    const ref = db.collection("kakaoPending").doc(botUserKey);
    const s = await ref.get();
    if (!s.exists) return null;
    const d = s.data();
    await ref.delete();
    return Date.now() < (d.expiresAt || 0) ? (d.inputId || null) : null;
  } catch (e) {
    logger.error("kakao_pending_read", { err: String(e) });
    return null;   // 못 읽으면 안 묶는다 — 묶음이 틀리는 것보다 안 묶이는 편이 낫다
  }
}

// 사진 저장. 장당 **정상 신규 record 한 건**이라 기존 정합성을 건드리지 않는다.
//   ★workLogs 줄과 records.text 가 같은 문자열이어야 verify-p0 가 짝을 찾는다.
//     그리고 빈 줄이면 원본 단위가 안 생겨 고아가 된다 — 문구가 반드시 있어야 한다.
//   ★실패해도 줄은 남긴다(§4.20 유실 방지 우선). 사진을 못 받은 사실 자체가 기록이다.
async function savePhotos(db, aptId, botUserKey, day, photos) {
  const inputId = await photoInputId(db, botUserKey);
  const saved = [];
  let ok = 0;
  for (const u of photos) {
    const got = await fetchPhoto(u, logger);
    const url = got ? await storePhoto(aptId, got.buf, got, logger) : null;
    const line = url ? PHOTO_LINE : PHOTO_FAIL_LINE;
    if (url) { ok++; saved.push(url); }
    await appendLine(db, aptId, day, line);
    await saveRecordsQuietly(db, aptId, day, line, { photos: url ? [url] : [], inputId });
    logger.info("kakao_photo_saved", { aptId, ok: !!url, bytes: got ? got.bytes : 0, type: got ? got.type : null, ext: got ? got.ext : null });
  }
  // ★기존 화면 호환 — `records.photos` 는 그대로 두고 `workLogs.workPhotos` 에도 같이 쓴다.
  //   앱에서 사진을 **읽는** 곳은 전부 `workLogs.workPhotos` 다(업무기록·표준일지·월별보고서·엑셀).
  //   `records.photos` 는 아직 읽는 화면이 없다 — 저장 경로만 만들고 읽는 쪽을 확인 안 해서
  //   사진이 어디에도 안 뜬 적이 있다(2026-09-08). 새 필드는 쓰기·읽기·기존 소비처를 함께 볼 것.
  //   ★날짜 문서 단위인 것은 앱과 같은 성질이다(today.js flushTodayPhotos 주석 참고).
  if (saved.length) await appendWorkPhotos(db, aptId, day, saved);
  if (!ok) return "사진을 저장하지 못했습니다. 다시 보내주세요.";
  const part = ok < photos.length ? `\n(${photos.length - ok}장은 받지 못했어요)` : "";
  return `사진 ${ok}장 받았어요.${part}\n무슨 일인지 한 줄 적어 주세요.`;
}
