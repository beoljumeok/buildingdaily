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
//     RECORDS_CAP_MS · PROBE_BUDGET_MS)과 '텍스트 먼저 저장하는 순서'가 한다.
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

    // ── 0-a probe (임시, 2026-08-28) ──────────────────────────────────
    // 사진 payload 가 실제로 어떤 모양인지만 본다. 확인이 끝나면 이 세 줄과 파일 끝 헬퍼 셋을 지운다.
    //   ★사진이면 여기서 끝난다 — 저장 경로에 닿지 않는다(workLogs·records·하루 상한 전부 무관).
    //   ★safePhotoProbe 는 **절대 throw 하지 않는다.** 이 핸들러엔 최상위 try/catch 가 없어서
    //     (safeHandle·safeLink 가 그 역할을 나눠 맡는다) 여기서 새면 500 이 나가고
    //     그날 소장이 보낸 한 줄이 통째로 저장되지 않는다. 같은 이유로 이름이 safe- 로 시작한다.
    const db = getFirestore();

    const photo = safePhotoProbe(body, logger);
    if (photo) {
      // ★먼저 답하고 그 다음에 잰다. HEAD 가 5초 SLA 를 먹지 않게 — 콜백과 같은 원칙이다.
      //   여기 아래에서 res 를 다시 만지지 않는다.
      // ★2104("전송할 내용이 없습니다. 필드에 내용을 채워 주세요")를 가리려고 **실제로 나가는
      //   응답의 구조**를 잰다. 정적으로는 이 자리에 빈 텍스트가 올 수 없지만(인자가 리터럴),
      //   '못 만든다'와 '안 만들었다'는 다른 말이다 — 재현이 아니라 그 요청을 재야 갈린다.
      //   문구·URL·원문은 안 남긴다. 길이와 빈칸 여부만.
      const out = reply("점검 중이라 사진은 아직 저장되지 않아요. 글로 적어 주시면 기록됩니다.");
      logger.info("kakao_reply_shape", { path: "photo", ...shapeOfReply(out) });
      res.json(out);
      await safePhotoFollowUp(db, botUserKey, photo, logger);
      return;
    }

    if (!utterance) return res.json(reply("무엇을 적을까요? 오늘 하신 일을 한 줄로 보내 주세요."));

    // 2-a) 6자리 숫자만 보냈으면 '연결' 시도로 본다.
    //   ★연결은 콜백으로 넘기지 않는다 — 빠르고(트랜잭션 1회), "적는 중이에요…" 뒤에
    //     "연결됐어요"가 오는 건 어색하다.
    const onlyDigits = utterance.replace(/\D/g, "");
    if (/^\d{6}$/.test(onlyDigits) && utterance.length <= 8) {
      return res.json(reply(await safeLink(db, onlyDigits, botUserKey)));
    }

    // 2-b) 콜백 안 켜짐 — 지금까지와 똑같이 동기로 처리한다
    if (!callbackUrl) return res.json(reply(await safeHandle(db, botUserKey, utterance)));

    // 2-c) 콜백 켜짐 — 먼저 답하고 그 다음에 일한다
    res.json({ version: "2.0", useCallback: true, data: { text: WAIT_TEXT } });
    // ★★이 아래에서 res 를 다시 만지지 않는다. 이미 보낸 응답에 또 쓰면 죽는다.
    //   그리고 아래 둘은 **절대 throw 하지 않는다** — 여기서 던지면 unhandled rejection 이 되어
    //   저장도 콜백도 안 된다. safeHandle·postCallback 이 편의가 아니라 구조인 이유다.
    const text = await safeHandle(db, botUserKey, utterance);
    await postCallback(callbackUrl, text);
  }
);

// 동기·콜백 두 경로가 **같은 코드**를 타게 하는 자리. 절대 throw 하지 않는다.
//   ★두 경로가 갈리면 한쪽만 고쳐지는 사고가 난다(2026-08-27 editingLogId 가 그 모양이었다).
async function safeHandle(db, botUserKey, utterance) {
  try {
    return await handleUtterance(db, botUserKey, utterance);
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
async function handleUtterance(db, botUserKey, utterance) {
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
    tx.set(cntRef, { n: n + 1, aptId, at: FieldValue.serverTimestamp() }, { merge: true });
    return false;
  });
  if (over) return "오늘은 여기까지 적었어요. 나머지는 앱에서 이어서 적어 주세요.";

  const line = utterance.slice(0, MAX_UTTERANCE).replace(/\s*\n\s*/g, " ");
  await appendLine(db, aptId, day, line);
  // ★workLogs **다음**이다. 기존 저장이 먼저고, 이건 그 옆에 붙어 도는 일이다.
  await saveRecordsQuietly(db, aptId, day, line);
  logger.info("kakao_line_saved", { aptId, len: line.length });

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
  return "연결됐어요.\n이제 오늘 하신 일을 한 줄로 보내시면 그날 업무일지에 적힙니다.";
}

// 그 날짜 workLogs 문서에 줄 추가 — 앱(today.js appendLogLines)과 같은 스키마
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
async function saveRecordsQuietly(db, aptId, date, line, log = logger) {
  try {
    // ★타이머를 안 걷는다. 여기서 재는 건 '요청 전체'라 걷어도 되는 자리지만
    //   (§4.13 의 fetch 함정과 다르다), 안 걷어서 잃는 건 답장 뒤 1.5초뿐이고
    //   이 파일에 clearTimeout 선례를 남기지 않는 편이 낫다.
    await Promise.race([
      appendRecords(db, aptId, date, line),
      new Promise((_, rej) => setTimeout(
        () => rej(Object.assign(new Error("records 응답이 늦어요"), { capped: true })), RECORDS_CAP_MS)),
    ]);
  } catch (e) {
    // 천장에 걸린 것과 진짜 실패를 구별해 남긴다 — 천장은 쓰기가 진행 중일 수 있다.
    log.error("kakao_records_failed", { aptId, date, capped: !!e.capped, err: String(e) });
  }
}

async function appendRecords(db, aptId, date, line, now = FieldValue.serverTimestamp) {
  const records = db.collection("apartments").doc(aptId).collection("records");
  const id = records.doc().id;                       // ★1:1 — 원문과 기록이 같은 ID 를 쓴다
  // ① 원문 먼저. apartments/ 밖이라 staff 전용 규칙을 따로 걸 수 있다(records.js 주석 참고).
  await db.collection("recordRaw").doc(aptId).collection("items").doc(id).set({
    rawText: line, date, source: "kakao", schema: SCHEMA, createdAt: now(),
  });
  // ② 기록. 원문 대신 참조만 담는다.
  await records.doc(id).set({
    date, text: line, kind: "일지", aiStatus: "none", source: "kakao",
    rawRef: `recordRaw/${id}`, schema: SCHEMA, createdAt: now(),
  });
  return id;
}

// ══════════════════════════════════════════════════════════════════════
// 0-a probe 헬퍼 (임시, 2026-08-28) — 확인이 끝나면 위 분기와 함께 지운다
// ══════════════════════════════════════════════════════════════════════
// payload 의 **모양만** 남긴다. 값은 남기지 않는다.
//   ★secureUrl 은 사진 원본을 여는 접근 토큰이다. 통째로 로그에 넣으면 **로그를 읽을 수 있는
//     사람이 곧 사진을 볼 수 있는 사람**이 된다(Cloud Logging 기본 보존 30일).
//   그래서 `{ body: req.body }` 나 `JSON.stringify(value)` 같은 통째 덤프를 쓰지 않는다 —
//   그 한 줄이면 utterance 원문(민원이면 호수·이름·연락처)과 botUserKey 까지 같이 앉는다.
//   botUserKey 는 이 시스템에서 사실상 bearer 자격증명이다(머리말) — 어디에도 안 남긴다.
//   검사: node scripts/check-photo-probe.mjs
//
// ★URL 을 건드리지 않는다 — 이 구역에 fetch·HEAD·Range 가 한 줄도 없다.
//   이 주소는 서명이 없어서(머리말) payload 의 URL 을 가져오는 순간 임의 URL 을 대신
//   불러 주는 SSRF 가 된다. host 를 알아낸 뒤 허용목록과 함께 별도 승인으로 잰다(0-b).
// ★Firestore 도 안 읽는다(승인 범위). 그래서 연결 여부로 거르지 못한다 — 감수하는 근거는
//   남기는 것이 전부 '모양'뿐이고(개수·길이·키 이름), 한 건 크기가 5건으로 묶여 있으며,
//   이 블록이 며칠짜리라서다. 사진 자체는 내려받는 코드가 없어 함수 메모리에도 안 들어온다.

// 사진 payload 였으면 로그를 남기고 true. **절대 throw 하지 않는다**(호출부 주석 참고).
//   ★파라미터 '이름'이 아니라 값 안의 `secureUrls` 로 찾는다 — 이름은 관리자센터에서 정하는
//     것이라 우리가 모른다. 못 찾았을 때도 키 이름만은 남겨 다음 시도의 단서로 쓴다
//     (사진이 안 잡히면 관리자센터 설정을 다시 보게 되는데, 그때 키 이름이 유일한 단서다).
function safePhotoProbe(body, log) {
  // 키 목록에 상한을 건다. ★`detailParams` 가 문자열로 오면 Object.keys 가 글자 인덱스를
  //   통째로 내놓아(["0","1",…]) 긴 문자열 한 방으로 로그가 부푼다 — 실호출로 확인했다.
  //   이 주소는 서명이 없어 누구나 그 모양을 보낼 수 있으므로 '고정 크기'를 여기서 참으로 만든다.
  const keys = (o) => (o && typeof o === "object" ? Object.keys(o) : []).sort().slice(0, 20);
  try {
    const dp = (body.action?.detailParams && typeof body.action.detailParams === "object")
      ? body.action.detailParams : {};
    const imgKey = Object.keys(dp).find((k) => {
      // 여기서 터져도 아래 catch 가 받는다 — 안쪽에 가드를 또 두지 않는다(실패 모드가 같다)
      const v = dp[k]?.value;
      return (typeof v === "string" ? v : JSON.stringify(v ?? "")).includes("secureUrls");
    });
    if (!imgKey) {
      if (Object.keys(dp).length) log.info("kakao_params_seen", { detailKeys: keys(dp) });
      return false;
    }
    log.info("kakao_photo_probe", {
      imgKey: String(imgKey).slice(0, 60),
      // ★불리언으로만 남긴다. callbackUrl 은 이 invocation 의 답장 채널 주소라 원문을 남기면
      //   그 자체가 답장을 가로챌 수 있는 값이 된다(§4.20 — 멱등성 키가 아니라 채널 주소다).
      //   왜 필요한가: 사진 분기는 텍스트 경로와 달리 callbackUrl 을 **안 본다.** 콜백이
      //   켜진 블록에 일반 template 응답을 주고 있는지 여부가 '말풍선 가이드 위반'의 후보다.
      hasCallbackUrl: !!String(body.userRequest?.callbackUrl ?? "").trim(),
      paramKeys: keys(body.action?.params),
      detailKeys: keys(dp),
      ...shapeOf(dp[imgKey]),
    });
    // ★URL 원문은 **반환만** 한다(메모리). 로그엔 위 shape 만 나간다.
    let v = dp[imgKey]?.value;
    if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = null; } }
    return { urls: urlList(v?.secureUrls) };
  } catch (e) {
    // 여기서 null 을 주면 평소 경로로 흘러간다 — probe 가 죽어도 기록은 남는다.
    log.error("kakao_photo_probe_error", { err: String(e) });
    return null;
  }
}

// ══════════════════════════════════════════════════════════════════════
// 0-b — 사진 URL 에 HEAD 한 번. **본문은 받지 않는다**(다운로드가 아니다)
// ══════════════════════════════════════════════════════════════════════
// 무엇을 가리려는 건가: 서명 URL 쿼리에 `allow_ip`·`allow_referer` 가 있다.
//   실제로 묶여 있으면 Cloud Run 은 송신 IP 가 고정이 아니라 **사진을 아예 못 받는다.**
//   그러면 사진 기능 설계가 달라진다(고정 IP 를 위한 VPC 커넥터 + Cloud NAT).
//   그래서 이건 크기·지연 재기가 아니라 '받을 수 있는가'를 가르는 관문이다.
//
// ★허용목록 밖 호스트는 절대 부르지 않는다. 이 주소는 서명이 없어서(머리말) body 가
//   통째로 공격자 제어다 — 가드가 없으면 임의 URL 을 대신 불러 주는 SSRF 가 된다.
//   그래서 호스트를 실측으로 확인한 뒤에야 이 코드를 넣었다(0-a → 0-b 로 쪼갠 이유).
const PHOTO_HOSTS = new Set(["secure.kakaocdn.net"]);
// ★두 번을 **합쳐서** 이 안에 끝낸다. 예전엔 '한 번당 8초'라 최악 16초였는데
//   kakaoSkill 의 timeoutSeconds 는 60초다(2026-09-07 상향) — 첫 시도가 늘어지면 인스턴스가 먼저 죽어
//   두 번째(referer) 로그가 통째로 사라졌다. 그런데 늘어지는 경우가 곧 allow_ip 가
//   의심되는 경우라, **재고 싶은 바로 그 상황에서만 측정이 잘리는** 꼴이었다.
//   지금은 시도마다 예산의 1/n 만 쓰므로 referer 변형이 반드시 한 번은 나간다.
//   ★timeoutSeconds 를 줄이면 이 값도 같이 줄일 것 — check-photo-probe 가 산술을 잰다.
const PROBE_BUDGET_MS = 7000;

// ★연결된 기기만 잰다 (2026-09-06).
//   이 주소는 서명이 없어서(머리말) 아무나 POST 할 수 있는데, 사진 분기는 kakaoLinks 조회보다
//   앞에 있었다. 즉 미연결 요청 한 건이 인스턴스를 HEAD 예산(7초)만큼 붙잡을 수 있었다 —
//   512MiB · no-cpu-throttling 이라 그 시간이 그대로 돈이다. 저장이 아니라 '바깥으로 나가는
//   요청'이라 check-kakao 의 '신원확인 선행'(저장 기준)에도 안 걸렸다.
//   ★실패는 닫는 쪽으로 — 조회가 터지면 재지 않는다. 못 재는 건 되돌릴 수 있지만 과금은 아니다.
// **절대 throw 하지 않는다** — 응답을 이미 보낸 뒤다.
async function safePhotoFollowUp(db, botUserKey, photo, log, doFetch = fetch) {
  try {
    const known = await db.collection("kakaoLinks").doc(botUserKey).get();
    if (!known.exists) { log.info("kakao_head_skipped_unlinked"); return; }
    await safeUrlProbe(photo.urls, log, doFetch);
  } catch (e) {
    log.error("kakao_photo_followup_error", { err: String(e) });
  }
}

// **절대 throw 하지 않는다** — 응답을 이미 보낸 뒤다(§4.20 과 같은 이유).
//
// ── 관측 (2026-09-06, demo-apt 실기기 · 같은 secureUrl 한 건에 대해) ──────────
//   HEAD  → 404 · text/html          (plain·referer 두 변형 모두)
//   GET   → 200 · image/jpeg · content-length 361022 · 헤더까지 447ms
//   URL 쿼리의 allow_ip·allow_referer 는 **값이 비어 있었다**
//   Range 는 무시됐다 — 206 이 아니라 200, content-range 없음
//
// ── 추측 (검증하지 않았다. 사실로 쓰지 말 것) ────────────────────────────────
//   HEAD 만 404 인 이유는 **모른다.** 서명이 메서드를 덮어서일 수도, CDN 이 HEAD 를
//   라우팅하지 않아서일 수도, 앞단 WAF 일 수도 있다. 우리는 '왜'를 가르는 실험을
//   하지 않았다 — 서명 대상에서 메서드를 빼 본 적도, 다른 URL 로 대조한 적도 없다.
//   ★403 이 아니라 404 라는 점이 '권한 거부'와 안 맞는다는 것까지가 우리가 말할 수 있는
//     전부다. 원인을 확정해 두면 다음 사람이 그 위에 설계를 얹는다.
//
// ── 그래서 이 함수가 잰 것 ────────────────────────────────────────────────
//   원인이 아니라 **결과**다: "Cloud Run 에서 이 URL 을 받을 수 있는가" → 받을 수 있다.
//   사진 기능에 필요한 건 그 한 가지고, HEAD 만 재고 끝냈으면 있지도 않은 벽을
//   우회하는 설계(고정 IP 용 VPC 커넥터 + Cloud NAT)를 지을 뻔했다.
//
// ★GET 은 `Range: bytes=0-0` 한 줄만 붙인다. 1바이트 요청이지 다운로드가 아니다.
//   206 이면 Range 가 먹은 것이고 `content-range` 에 전체 크기가 실려 온다.
//   ★실측에서는 무시됐다(200 + 전체를 보내려 함). 그래도 본문은 읽지 않는다:
//   fetch 는 헤더에서 풀리고, 아래 finally 가 곧바로 스트림을 끊는다. 그래서
//   `.arrayBuffer()`·`.text()` 같은 본문 수신 호출이 이 함수에 한 줄도 없다(검사가 지킨다).
//   ★막는 것은 '우리 프로세스의 버퍼링'이다. 이미 전송 중인 바이트까지 되돌리진 못한다.
async function safeUrlProbe(urls, log, doFetch = fetch) {
  try {
    const u = (urls || [])[0];
    if (!u) return;
    let host = null;
    try { host = new URL(u).host; } catch { /* 파싱 실패면 아래에서 막힌다 */ }
    // 호스트는 공격자가 정하는 값이다(이 주소는 서명이 없다) — 이 파일의 다른 로그처럼 길이를 묶는다.
    if (!host || !PHOTO_HOSTS.has(host)) { log.error("kakao_probe_blocked", { host: String(host || "").slice(0, 80) }); return; }

    // ①HEAD 먼저 — 되면 거기서 끝이고, 404 면 ②와 대조해 '메서드 문제'를 짚어낸다.
    // ②GET + Range. 이게 가르는 시도다. referer 변형은 뺐다 — ①에서 plain·referer 가
    //   똑같이 404 였고 guards 도 비어 있어, 남은 예산을 ②에 몰아주는 편이 낫다.
    const tries = [
      ["head", { method: "HEAD" }],
      ["get-range", { method: "GET", headers: { Range: "bytes=0-0" } }],
    ];
    const per = Math.floor(PROBE_BUDGET_MS / tries.length);  // 시도당 몫 — ②가 반드시 한 번은 나간다
    const deadline = Date.now() + PROBE_BUDGET_MS;           // 합계 천장. 둘 중 먼저 걸리는 쪽이 이긴다
    for (const [tag, init] of tries) {
      const cap = Math.min(per, deadline - Date.now());
      if (cap <= 0) { log.error("kakao_probe_budget_out", { tag }); break; }
      const t0 = Date.now();
      let r = null;
      try {
        // ★redirect:"manual" — 허용목록은 **최초 URL** 에만 걸린다. 기본값(follow)이면
        //   3xx 한 번으로 가드 밖 호스트에 때려가고, 그건 우리 코드가 아니라 검사가 못 본다.
        //   3xx 도 답이다 — '받을 수 있는가'를 가르는 데는 status 하나면 충분하다.
        r = await doFetch(u, { ...init, redirect: "manual", signal: AbortSignal.timeout(cap) });
        log.info("kakao_url_probe", {
          tag, status: r.status, ok: r.ok, ms: Date.now() - t0,
          contentType: r.headers.get("content-type"),
          contentLength: r.headers.get("content-length"),
          contentRange: r.headers.get("content-range"),   // 206 이면 여기에 전체 크기가 있다
          rangeApplied: r.status === 206,                 // ★200 이면 서버가 Range 를 무시한 것
        });
      } catch (e) {
        log.error("kakao_url_probe", { tag, ms: Date.now() - t0, err: String(e) });
      } finally {
        // ★본문은 한 바이트도 읽지 않고 끊는다. Range 가 무시돼 200 + 전체가 오더라도
        //   우리 프로세스로는 안 들어온다(이미 전송 중인 것까지 막지는 못한다 — 버퍼링을 막는 것이다).
        try { await r?.body?.cancel(); } catch { /* 이미 닫혔으면 그만 */ }
      }
      if (r && r.ok) return;
    }
  } catch (e) {
    log.error("kakao_url_probe_error", { err: String(e) });
  }
}

function shapeOf(secure) {
  const raw = secure?.value;
  let v = raw;
  // 플러그인 값이 JSON 문자열로 오는 꼴이 있다 — 어느 쪽인지도 이번에 알아내려는 것 중 하나다
  if (typeof raw === "string") { try { v = JSON.parse(raw); } catch { v = null; } }
  const urls = v?.secureUrls;
  const list = urlList(urls);
  return {
    // detailParams.secureimage 자체의 키 — 카카오 공식 예시엔 origin·value 둘이 있다
    secureKeys: secure && typeof secure === "object" ? Object.keys(secure).sort() : null,
    valueType: typeof raw,
    parsedKeys: v && typeof v === "object" ? Object.keys(v).sort() : null,
    urlsShape: urlsShape(urls),                  // "array" | "List()" | "string" | 그 밖의 typeof
    urlCount: list.length,
    urlUnique: new Set(list.map(String)).size,   // 여러 장일 때 서로 다른 URL 인지
    imageQuantity: v?.imageQuantity ?? null,
    imageQuantityType: typeof v?.imageQuantity, // 문자열 "1" 로 오는 꼴이 흔하다
    privacyAgreement: v?.privacyAgreement ?? null,
    expire: v?.expire ?? null,                   // ★단위를 모른다 — 문서 예시가 epoch 를 1970년
    expireType: typeof v?.expire,                //   날짜로 찍어 놨다. 값과 타입을 같이 보고 판단한다
    // 원소가 객체로 오는 꼴도 있다 — 그땐 키 이름만 본다(값은 안 본다)
    urls: list.slice(0, 10).map((u) =>           // 10개 상한 = 플러그인 최대 장수. 로그 크기를 묶는다
      typeof u === "string" ? redactUrl(u) : { keys: Object.keys(u || {}).sort() }),
  };
}

// ★secureUrls 는 JSON 배열이 아니라 `List(url1, url2)` 꼴 **문자열**로 온다(카카오 공식 예시).
//   배열로 가정하면 여러 장이 통째로 1건이 되고 redactUrl 이 파싱에 실패해 host 를 잃는다 —
//   그 host 가 0-b 허용목록의 유일한 재료다.
//   ★쉼표로 그냥 자르지 않는다. 서명 URL 의 쿼리스트링에 쉼표가 들어갈 수 있어서,
//     '다음 URL 이 시작하는 자리'에서만 자른다.
function urlList(v) {
  if (Array.isArray(v)) return v;
  const s = String(v ?? "").trim();
  if (!s) return [];
  const inner = /^List\(([\s\S]*)\)$/.exec(s);
  return (inner ? inner[1] : s).split(/,\s*(?=https?:\/\/)/).map((x) => x.trim()).filter(Boolean);
}

// 내보내는 응답의 **구조만** 남긴다. 문구 자체는 안 남긴다(민원 원문이 실릴 수 있는 자리다).
//   ★찾는 것은 '빈 말풍선'이다 — 2104 는 그걸 가리킨다. 그래서 각 말풍선의
//     종류·텍스트 타입·길이·공백여부를 따로 센다. 길이 0 이나 공백뿐이면 textEmpty 가 true 다.
//   ★outputs 가 배열인지, 몇 개인지도 본다. 카카오는 빈 배열도 '전송할 내용 없음'으로 본다.
function shapeOfReply(o) {
  const outs = o?.template?.outputs;
  return {
    topKeys: o && typeof o === "object" ? Object.keys(o).sort() : null,
    version: o?.version ?? null,
    useCallback: o?.useCallback ?? null,
    outputsIsArray: Array.isArray(outs),
    outputsCount: Array.isArray(outs) ? outs.length : null,
    bubbles: Array.isArray(outs) ? outs.slice(0, 5).map((b) => {
      const kind = b && typeof b === "object" ? (Object.keys(b)[0] ?? null) : null;
      const t = kind ? b[kind]?.text : undefined;
      return {
        kind,
        textType: typeof t,
        textLen: typeof t === "string" ? t.length : null,
        textEmpty: typeof t !== "string" || t.trim() === "",   // ★2104 가 가리키는 그 조건
      };
    }) : null,
    bytes: (() => { try { return Buffer.byteLength(JSON.stringify(o), "utf8"); } catch { return null; } })(),
  };
}

// 쿼리 파라미터가 '비어 있나 / 채워져 있나'만. 값은 절대 안 남긴다.
function qGuard(x, k) {
  const v = x.searchParams.get(k);
  if (v === null) return "absent";
  if (v === "") return "empty";        // 있지만 비었다 = 사실상 무제한
  if (v === "*") return "*";
  return `set(${v.length}자)`;         // 걸려 있다. 무엇인지는 안 본다
}

// 어떤 꼴로 왔는지 한 낱말로 남긴다 — 다음에 형식이 바뀌면 이 값이 먼저 달라진다
function urlsShape(v) {
  if (Array.isArray(v)) return "array";
  if (typeof v !== "string") return typeof v;
  return /^List\(/.test(v.trim()) ? "List()" : "string";
}

// URL 을 '식별만' 가능하게 부순다.
//   ★쿼리는 **키 이름만** 남긴다 — 값에 서명·토큰이 들어 있다.
//   ★경로도 내용을 안 남긴다(깊이·확장자만) — 서명을 경로에 싣는 CDN 이 있다.
//   host 를 남기는 이유는 하나다: 0-b 의 허용목록을 추측이 아니라 실측으로 채우려고.
function redactUrl(u) {
  const s = String(u);
  try {
    const x = new URL(s);
    return {
      host: x.host,                              // ★href 가 아니다. userinfo 도 안 들어온다
      pathDepth: x.pathname.split("/").filter(Boolean).length,
      ext: (x.pathname.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || null,
      queryKeys: [...x.searchParams.keys()].sort(),
      // ★제한이 '걸려 있는지'만 본다. 값은 안 남긴다 — allow_ip 값은 보낸 사람의 IP 일 수 있다.
      //   실제로 막히는지는 이걸로 단정하지 않는다. 그건 safeUrlProbe 가 재는 몫이다.
      guards: { allow_ip: qGuard(x, "allow_ip"), allow_referer: qGuard(x, "allow_referer") },
      len: s.length,
    };
  } catch {
    return { host: null, len: s.length };        // 파싱에 실패해도 원문을 남기지 않는다
  }
}
