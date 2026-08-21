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
exports.kakaoSkill = onRequest(
  { invoker: "public", timeoutSeconds: 10, memory: "256MiB" },
  async (req, res) => {
    // 카카오는 항상 POST 한다. 그 밖의 메서드는 조용히 물린다(주소 탐색에 정보를 주지 않는다).
    if (req.method !== "POST") return res.status(405).json(reply("잘못된 요청입니다."));

    const body = req.body || {};
    const utterance = String(body.userRequest?.utterance ?? "").trim();
    const botUserKey = String(body.userRequest?.user?.id ?? "").trim();

    if (!botUserKey) return res.json(reply("사용자를 확인하지 못했어요."));
    if (!utterance) return res.json(reply("무엇을 적을까요? 오늘 하신 일을 한 줄로 보내 주세요."));

    const db = getFirestore();

    try {
      // 2-a) 6자리 숫자만 보냈으면 '연결' 시도로 본다
      const onlyDigits = utterance.replace(/\D/g, "");
      if (/^\d{6}$/.test(onlyDigits) && utterance.length <= 8) {
        return res.json(reply(await linkAccount(db, onlyDigits, botUserKey)));
      }

      // 2-b) 그 밖의 말은 기록으로 본다 — 연결돼 있어야 한다
      const linkRef = db.collection("kakaoLinks").doc(botUserKey);
      const link = await linkRef.get();
      if (!link.exists) {
        return res.json(reply(
          "아직 연결되지 않았어요.\n건물데일리 앱에서 '카톡 연결'을 눌러 6자리 숫자를 받은 뒤, 여기로 그 숫자만 보내 주세요."
        ));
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
      if (over) return res.json(reply("오늘은 여기까지 적었어요. 나머지는 앱에서 이어서 적어 주세요."));

      const line = utterance.slice(0, MAX_UTTERANCE).replace(/\s*\n\s*/g, " ");
      await appendLine(db, aptId, day, line);
      logger.info("kakao_line_saved", { aptId, len: line.length });

      const cut = utterance.length > MAX_UTTERANCE ? "\n(너무 길어 앞부분만 적었어요)" : "";
      return res.json(reply(`적었습니다.\n· ${line}${cut}`));
    } catch (e) {
      logger.error("kakao_skill_error", { err: String(e) });
      // ★사용자에게 서버 오류 원문을 보이지 않는다(§4.13 과 같은 원칙)
      return res.json(reply("지금은 저장하지 못했어요. 잠시 뒤 다시 보내 주세요."));
    }
  }
);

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
