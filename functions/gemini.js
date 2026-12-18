/**
 * functions/gemini.js — 앱 AI 공통 프록시 `geminiText`
 *
 * 왜 있나: 클라이언트(config.js)에 Gemini 키를 심는 구조를 없애기 위함.
 *  - 요즘 발급되는 Gemini 키는 전부 "서비스 계정 바인딩"이라 HTTP 리퍼러 제한을
 *    걸 수 없다(콘솔에서 옵션 자체가 비활성). 제한 없는 키를 공개 파일에 둘 수 없으므로
 *    클라이언트 직접 호출 자체를 폐기하고 서버가 Secret Manager 키로 대신 호출한다.
 *  - 덤으로 앱 AI가 disputeChat과 같은 지갑(business plan agent 프로젝트)을 쓰게 된다.
 *
 * 사용처: ai.js(공문 다듬기), meetings.js(회의 안건), today.js(간편기록 추출·말로 적기)
 * 계약: POST { prompt, system?, temperature?, json?, maxOutputTokens?, quality?, image?, audio? } → { text }
 *       quality:'high' → 문체 품질용 상위 모델. 생략하면 lite.
 * 인증: Firebase ID 토큰 + aptId claim (disputeChat과 동일) · 또는 본사(role hq + orgId · 하루 상한은 회사 단위 org_{orgId})
 */
const { onRequest } = require("firebase-functions/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");

const geminiKey = defineSecret("GEMINI_KEY");
// GA 모델 핀 (운영 가이드 §4.11). -latest 별칭은 예고 없이 다른 모델로 이동하고 preview는 프로덕션 금지.
//  - 기본(lite): 분류·추출처럼 정답이 정형화된 작업. 물량이 많은 쪽(간편기록 월 40회)
//  - high(3.5-flash): 문체·요약 품질이 결과물의 전부인 작업(공문 다듬기·회의 안건). 6배 비싸지만
//    월 몇 건이라 총액 영향이 없고, 원래 gemini-flash-latest(=이 모델)를 쓰던 기능이라 등급 유지.
//    ★모델은 서버가 정한다 — 클라이언트는 quality 플래그만 보낸다(임의 모델 지정 차단).
const MODEL = "gemini-3.1-flash-lite";
const MODEL_HIGH = "gemini-3.5-flash";
// dispute.js와 동일하게 유지 — 지금 이 키는 리퍼러 제한이 없지만, 나중에 제한 걸린 키로
// 교체되면 이 헤더가 없는 쪽만 403으로 죽는다. 제한 없는 키에 붙여도 무해하므로 항상 붙인다.
const REFERER = "https://buildingdaily-app.web.app/";
const ALLOWED_ORIGINS = new Set([
  "https://buildingdaily-app.web.app",
  "https://buildingdaily-app.firebaseapp.com",
  "https://buildingdaily.co.kr",
  "https://www.buildingdaily.co.kr",
  "http://localhost:5000",
  "http://localhost:5599",
]);

// 비용 상한 — 로그인 사용자만 호출 가능하지만, 실수/폭주로 지갑이 새지 않도록 서버에서 자른다.
const MAX_PROMPT_CHARS = 20000;
const MAX_SYSTEM_CHARS = 4000;
const MAX_OUTPUT_TOKENS = 8192; // Gemini 3계열은 thinking 토큰이 이 예산에서 차감됨(§4.11)
// 사진 판독 입력 상한(base64 문자 수). 앱은 가로 800px·품질 0.7로 줄여 보내므로 보통 55~80KB다.
// 1.5MB면 그보다 스무 배 — 원본 사진을 그대로 밀어 넣는 경로만 막고 정상 사용은 안 건드린다.
// ★비용은 크기와 무관하다(실측: 480·800·1200px 모두 입력 1,168토큰). 상한은 요금이 아니라
//   전송·타임아웃 방어용이다.
const MAX_IMAGE_B64_CHARS = 1_500_000;
// 말로 적기 녹음 상한(base64 문자 수). 앱은 32kbps 로 녹음하고 1분에서 끊는다 → 1분이 약 32만 자.
// 2백만이면 그 여섯 배 — 비트레이트 지정을 무시하는 브라우저(사파리 AAC)까지 담고, 원본 파일 밀어 넣기만 막는다.
const MAX_AUDIO_B64_CHARS = 2_000_000;
// 브라우저 녹음 형식: 크롬·삼성 인터넷·엣지 = webm(opus) · 사파리 = mp4(aac) · 파이어폭스 = ogg.
//   webm·mp4 는 Gemini 문서 목록에 없지만 실호출로 받아 적는 것을 확인했다(2026-10-01).
const AUDIO_MIME = /^audio\/(webm|ogg|mp4|aac|mpeg|mp3|wav|x-wav|flac)$/;
// LLMjacking/폭주 방어 — 테넌트당 하루 호출 상한. 모든 단지가 GEMINI_KEY 지갑 하나를 공유하므로,
//   한 계정이 탈취되거나 클라 버그로 폭주해도 하루 이 건수에서 끊긴다. 정상 사용(간편기록 등
//   <20건/일)엔 여유가 크다. ponytail: uid 아닌 '테넌트' 단위 상한 — 지갑 보호가 목적이라 이 경계가
//   맞다(사용자별 공평성까지 필요하면 카운터 doc id에 uid를 붙일 것). 카운터는 최상위 aiUsage 컬렉션
//   (클라 규칙 default-deny)에 둬 소장이 자기 카운터를 리셋하는 우회를 원천 차단한다.
const DAILY_AI_LIMIT = 100;

exports.geminiText = onRequest({ invoker: "public", secrets: [geminiKey], timeoutSeconds: 60, memory: "256MiB" }, async (req, res) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.set("Access-Control-Allow-Methods", "POST");
  }
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  // 사용자에게 그대로 보여줄 문구만 error에 담는다.
  // 상세(모델·할당량·업스트림 JSON)는 console에만 — 소장님 화면에 영문 원문이 뜨면 안 됨.
  const AUTH_MSG = "로그인이 만료되었습니다. 새로고침 후 다시 로그인해 주세요.";

  // 🔒 앱 로그인 사용자만 — 현장(aptId claim) 또는 본사(role hq + orgId · 11-19 본사 주간 취합 요약)
  //   aptId = 하루 상한을 세는 단위(테넌트). 본사는 회사 단위로 따로 센다(org_ 접두 — 현장 id 와 섞이지 않게)
  let aptId;
  try {
    const idToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    // 보안(F-2): checkRevoked=true — 계정 차단(revoke) 즉시 반영 (hq.js와 동일 수준, +50~100ms 허용)
    const decoded = await admin.auth().verifyIdToken(idToken, true);
    if (decoded.mustChangePw === true) return res.status(403).json({ error: AUTH_MSG });
    const siteStaff = Boolean(decoded.aptId) && decoded.role === "staff";
    const hq = !decoded.aptId && decoded.role === "hq" && /^[a-zA-Z0-9_-]{1,64}$/.test(decoded.orgId || "");
    if (!siteStaff && !hq) return res.status(403).json({ error: AUTH_MSG });
    aptId = decoded.aptId || `org_${decoded.orgId}`;
  } catch (e) {
    return res.status(401).json({ error: AUTH_MSG });
  }

  // 예열(warmup) — Gemini 를 부르지 않고 컨테이너만 깨우고 끝낸다.
  //   ★2026-08-26 실사용: 분류가 1분 넘게 걸린다는 신고. Gen2 함수는 유휴 뒤 첫 호출에서
  //     컨테이너를 새로 띄우고 Secret 을 받아오느라 수십 초가 든다. 소장이 '오늘 적기' 화면을
  //     열 때 미리 한 번 깨워 두면, 글을 다 칠 때쯤엔 인스턴스가 살아 있다.
  //   ★반드시 인증 뒤에 둔다 — 인증 앞에 두면 아무나 함수를 깨워 과금시킬 수 있다.
  //   AI 를 안 부르므로 일일 사용량(DAILY_AI_LIMIT)에도 안 센다.
  if (req.body && req.body.warmup === true) return res.json({ warm: true });

  const { prompt, system, temperature, json, maxOutputTokens, quality, image, audio, classification } = req.body || {};
  if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
    return res.status(400).json({ error: "내용이 비어 있습니다." });
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    return res.status(413).json({ error: "내용이 너무 깁니다. 조금 줄여서 다시 시도해 주세요." });
  }

  // 음수·NaN·과대값 전부 유효 범위로 접는다 (클라이언트가 보낸 값을 그대로 믿지 않음)
  const generationConfig = {
    maxOutputTokens: Math.min(Math.max(Number(maxOutputTokens) || MAX_OUTPUT_TOKENS, 1), MAX_OUTPUT_TOKENS),
  };
  // temperature는 0이 유효값이라 ?? 사용 (|| 쓰면 0이 기본값으로 덮여 추출 정확도가 떨어짐)
  const t = Number(temperature);
  if (Number.isFinite(t)) generationConfig.temperature = Math.min(Math.max(t, 0), 2);
  if (json === true) generationConfig.responseMimeType = "application/json";
  // 원문 의미 분류 전용. 기존 추출·문서 다듬기 호출의 설정은 바꾸지 않는다.
  if (classification !== undefined && typeof classification !== "boolean") return res.status(400).json({ error: "분류 요청 형식이 다릅니다." });
  if (classification === true) {
    generationConfig.thinkingConfig = { thinkingLevel: "minimal" };
    generationConfig.responseMimeType = "application/json";
    generationConfig.responseSchema = require('./recordMeaningSchema.js')(quality === 'high');
  }

  // 사진 판독('사진에서 읽어오기') — 선택값이다. 안 보내면 지금까지와 완전히 같게 동작한다.
  // ★처리방침에 "버튼을 눌렀을 때만 전송"이라고 적었다 — 클라이언트가 자동으로 부르지 않게 할 것.
  // ★크기 상한: base64 문자열 기준. 앱은 가로 800px·품질 0.7로 압축해 보내므로 보통 40~60KB(base64 약 55~80KB)다.
  //   상한을 넉넉히 두되, 원본 사진을 그대로 밀어 넣는 경로는 막는다(요금·타임아웃 방어).
  const parts = [{ text: prompt }];
  if (image && typeof image === "object" && typeof image.data === "string") {
    const mime = String(image.mimeType || "image/jpeg");
    if (!/^image\/(jpeg|png|webp)$/.test(mime)) {
      return res.status(400).json({ error: "사진 형식을 읽을 수 없습니다. 다시 찍어 주세요." });
    }
    if (image.data.length > MAX_IMAGE_B64_CHARS) {
      return res.status(413).json({ error: "사진이 너무 큽니다. 다시 찍거나 더 작은 사진을 써 주세요." });
    }
    parts.push({ inline_data: { mime_type: mime, data: image.data } });
  }
  // 말로 적기(today.js) — 녹음을 글자로. 선택값이라 안 보내면 지금까지와 같다.
  // ★브라우저 내장 음성 인식 대신 여기로 온다: 삼성 인터넷은 그 기능 이름만 있고 받아쓰기가 안 됐다(실기기).
  // ★무음·잡음이면 모델이 업무일지를 지어낸다(실측) — 막는 건 클라이언트의 프롬프트([무음])와 길이 상한이다.
  if (audio && typeof audio === "object" && typeof audio.data === "string") {
    const mime = String(audio.mimeType || "").split(";")[0].trim().toLowerCase();
    if (!AUDIO_MIME.test(mime)) {
      return res.status(400).json({ error: "녹음 형식을 읽을 수 없습니다. 다시 녹음해 주세요." });
    }
    if (audio.data.length > MAX_AUDIO_B64_CHARS) {
      return res.status(413).json({ error: "녹음이 너무 깁니다. 1분 안으로 나눠서 말해 주세요." });
    }
    parts.push({ inline_data: { mime_type: mime, data: audio.data } });
  }

  const body = {
    contents: [{ role: "user", parts }],
    generationConfig,
  };
  if (system && typeof system === "string" && system.trim()) {
    body.systemInstruction = { parts: [{ text: system.slice(0, MAX_SYSTEM_CHARS) }] };
  }

  // 클라이언트는 모델명을 못 고른다 — 두 등급 중 하나만 고를 수 있다
  const model = quality === 'high' ? MODEL_HIGH : MODEL;

  // 테넌트 하루 상한 체크 (위 DAILY_AI_LIMIT 주석 참고). 읽고-증가를 트랜잭션으로 묶어 경쟁 상태를 막는다.
  try {
    const db = admin.firestore();
    const dayKey = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); // KST 기준 하루
    const usageRef = db.collection("aiUsage").doc(`${aptId}__${dayKey}`);
    const over = await db.runTransaction(async (tx) => {
      const snap = await tx.get(usageRef);
      const count = snap.exists ? (snap.get("count") || 0) : 0;
      if (count >= DAILY_AI_LIMIT) return true;
      tx.set(usageRef, { aptId, date: dayKey, count: count + 1 }, { merge: true });
      return false;
    });
    if (over) return res.status(429).json({ error: "오늘 AI 사용 한도를 초과했습니다. 내일 다시 이용해 주세요." });
  } catch (e) {
    // 카운터 장애로 기능 자체를 죽이지 않는다 — 무중단 원칙(§4.11). 최악은 상한 미적용(로그로 추적).
    console.error("aiUsage rate-limit error (fail-open):", e);
  }

  try {
    const key = geminiKey.value();
    // 일시 오류(503 과부하) 1회 재시도 — 1인 운영이라 죽는 것보다 늦는 게 낫다(§4.11)
    // 한 모델로 호출 — 503이면 2초 뒤 1회 재시도. 그래도 안 되면 아래에서 등급을 낮춘다.
    const callOnce = async (m) => {
    let gen, data;
    for (let attempt = 1; ; attempt++) {
      gen = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key, Referer: REFERER },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(25000),
        }
      );
      // 인프라 레벨 503은 HTML/빈 본문일 수 있어 json()이 throw → 재시도 판정 전에 죽지 않게 방어
      data = await gen.json().catch(() => ({}));
      if (gen.ok || gen.status !== 503 || attempt >= 2) break;
      // ★재시도 대기 600ms. 예전엔 2초였다 — 클라이언트가 63초를 기다리던 시절 기준이다.
      //   간편기록 추출은 이제 10초 안에 끝나야 하므로(today.js EXTRACT_TIMEOUT_MS),
      //   2초를 쉬면 재시도+교차강등이 그 예산을 다 먹는다. 실사용자는 5060대라 기다림에 민감하다.
      await new Promise((r) => setTimeout(r, 600));
    }
    return { gen, data };
    };

    let { gen, data } = await callOnce(model);

    // ★상위 모델이 과부하(503)면 lite로 강등해 한 번 더 — 죽는 것보다 강등이 낫다(§4.11).
    //   2026-08-18 시연 중 gemini-3.5-flash가 "high demand" 503을 두 번 내며 공문 다듬기가
    //   500으로 죽었다. 같은 시각 lite는 멀쩡했다. 문체가 조금 아쉬운 것과 아무것도 안 나오는
    //   것 중에는 전자가 낫다.
    let downgraded = false;
    if (!gen.ok && gen.status === 503 && model !== MODEL) {
      console.warn(`geminiText: ${model} 503 → ${MODEL} 강등`);
      ({ gen, data } = await callOnce(MODEL));
      downgraded = gen.ok;
    }
    // ★반대 방향도 연다: lite 가 실패하면 상위 모델로 곧바로 한 번 더(2026-08-26).
    //   예전엔 high→lite 한 방향뿐이라, 기본값인 lite 가 죽으면 그대로 500 이었다.
    //   그러면 화면은 '원문 그대로' 초안으로 강등되는데, 그건 분류가 아예 안 된 상태다.
    //   1.6초짜리 호출을 한 번 더 하는 값으로 제대로 된 분류를 건질 수 있으면 그게 남는다.
    // ★단 5xx(과부하)와 404(모델 종료 — §4.11 전례)만 (2026-11-10 리뷰).
    //   429 는 잔액·할당량이라 상위 모델로 가면 더 비싼 호출만 하나 더 붙는다(지갑 소진 때 실제로 429).
    //   400·403 은 요청·키 문제라 모델을 바꿔도 같다. 검사: node scripts/check-fn-guards.mjs
    else if (!gen.ok && model === MODEL && (gen.status >= 500 || gen.status === 404)) {
      console.warn(`geminiText: ${MODEL} ${gen.status} → ${MODEL_HIGH} 교차 시도`);
      const alt = await callOnce(MODEL_HIGH);
      if (alt.gen.ok) ({ gen, data } = alt);
    }
    if (!gen.ok) throw new Error(`generate ${gen.status}: ${JSON.stringify(data).slice(0, 200)}`);

    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") ?? "";
    if (!text.trim()) throw new Error("empty response: " + JSON.stringify(data).slice(0, 200));
    return res.json({ text, ...(downgraded ? { downgraded: true } : {}) });
  } catch (e) {
    // 원인 추적은 여기(Cloud Logging)에서. 사용자에겐 고정 문구만 — 429/503/모델명 등 내부 정보 비노출
    console.error("geminiText error:", e);
    return res.status(500).json({ error: "AI 처리에 실패했습니다. 잠시 후 다시 시도해 주세요." });
  }
});
