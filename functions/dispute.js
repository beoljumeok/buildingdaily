/**
 * functions/dispute.js — 건물데일리 분쟁 도우미 (참고챗봇 → Firebase+Gemini 이식)
 *
 * 원본: C:/dev/bldg-daily-chatbot/gencow/{chat.ts,knowledge.ts} (커밋 16dc2fe 기준)
 * 이식 원칙:
 *  - SYSTEM_PROMPT 12규칙·가드레일·검색 로직(하이브리드+커버리지 랭킹+법령류 풀 보장) 그대로
 *  - pgvector 대신 인메모리 내적 (KB 991건·768차원 정규화 벡터, kb/kb-vectors.json)
 *    ponytail: 전건 선형 스캔 O(n) — 1천건이면 1ms대. 1만건 넘으면 ANN 도입이 업그레이드 경로
 *  - 모델: gpt-5.4-mini → gemini-2.5-flash / 임베딩: text-embedding-3-small → gemini-embedding-2(768)
 *  - 인증: Firebase ID 토큰 (aptId claim 필수 — 앱 로그인 사용자만)
 *  - 대화 저장 없음(MVP): 클라이언트가 세션 내 history를 보내는 stateless 구조.
 *    ponytail: 영속·스트리밍은 후속(Firestore aptCol('disputeChats') + onSnapshot이 자연스러움)
 *
 * 시크릿: GEMINI_KEY — `firebase functions:secrets:set GEMINI_KEY` 로 등록 (미등록 시 500)
 */
const { onRequest } = require("firebase-functions/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const { readFileSync } = require("fs");
const { join } = require("path");

const geminiKey = defineSecret("GEMINI_KEY");
const REFERER = "https://buildingdaily-app.web.app/"; // 키 referrer 제한 대응
const EMBED_MODEL = "gemini-embedding-2";
// 안정 GA 최저가 모델 ($0.25/$1.5). 3-flash-preview는 503 수요폭주+쿼터 소진으로 프로덕션 부적합 판명(2026-07-19).
// lite의 유일 실패(범위밖 규칙11)는 아래 OUT_OF_SCOPE 결정론 게이트로 코드에서 해결 — 모델 판단에 안 맡김
const CHAT_MODEL = "gemini-3.1-flash-lite";
const ALLOWED_ORIGINS = new Set([
  "https://buildingdaily-app.web.app",
  "https://buildingdaily-app.firebaseapp.com",
  "https://buildingdaily.co.kr",
  "https://www.buildingdaily.co.kr",
  "http://localhost:5000",
]);

// ── KB 로드 (콜드스타트 1회) ─────────────────────────────────────
let KB = null;
function loadKB() {
  if (!KB) KB = JSON.parse(readFileSync(join(__dirname, "kb", "kb-vectors.json"), "utf-8"));
  return KB;
}

// ── 검색 (gencow/knowledge.ts searchKnowledge 포팅) ──────────────
const STOPWORDS = new Set([
  "있나요", "인가요", "할까요", "어떻게", "무엇", "뭐예요", "하나요", "되나요", "그리고", "합니다",
  "대해", "관련", "저는", "제가", "해도", "때문", "이런",
]);
const JOSA = /(이라도|라도|이나마|나마|으로부터|으로서|으로써|에서|에게|한테|께서|이라|으로|이나|처럼|보다|마다|조차|밖에|부터|까지|이든|든지|든|을|를|이|가|은|는|에|의|도|로|와|과|만|요|나)$/;
const COLLOQUIAL = [
  [/전기.*끊|끊.*전기|물.*끊|수도.*끊/, ["단전", "단수"]],
  [/내역|사용처|장부|공개.*(안|않)|알려.*(주|줄)|보여.*(달|줘)/, ["열람", "사무보고", "장부"]],
  [/규칙|내규|룰/, ["규약"]],
  [/허물|헐고|헐어|새로\s*짓|다시\s*짓/, ["재건축", "매도청구"]],
  [/독차지|독점|자기\s*자리|계속\s*차지/, ["전용", "배타적", "부당이득"]],
  [/임대료|월세|안테나|현수막|광고판/, ["수익", "지분비율", "공용부분"]],
  [/집회.{0,4}(안\s*열|없이|못\s*열)|(호실|세대|가가호호).{0,8}(서명|동의)|서명.{0,4}받/, ["서면결의", "제41조"]],
];

function extractTerms(q) {
  const terms = new Set();
  for (const raw of q.split(/[^가-힣a-zA-Z0-9]+/)) {
    if (raw.length < 2 || STOPWORDS.has(raw)) continue;
    terms.add(raw);
    const stripped = raw.replace(JOSA, "");
    if (stripped.length >= 2 && stripped !== raw && !STOPWORDS.has(stripped)) terms.add(stripped);
  }
  const out = [...terms].slice(0, 10);
  for (const [re, adds] of COLLOQUIAL) {
    if (re.test(q)) for (const a of adds) if (!out.includes(a)) out.push(a);
  }
  return out.slice(0, 16);
}

async function embedQuery(query, key) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:embedContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key, Referer: REFERER },
      body: JSON.stringify({
        model: `models/${EMBED_MODEL}`,
        content: { parts: [{ text: query.slice(0, 2000) }] },
        outputDimensionality: 768,
        taskType: "RETRIEVAL_QUERY",
      }),
      signal: AbortSignal.timeout(15000),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`embed ${res.status}: ${JSON.stringify(data).slice(0, 200)}`);
  const v = data.embedding.values;
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

function searchKnowledge(qv, query, limit = 6) {
  const kb = loadKB();
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  // qv=null이면 임베딩 쿼터 폴백 — 벡터 없이 키워드 커버리지 랭킹만으로 검색
  const scored = kb.map((d) => ({ d, sim: qv ? dot(qv, d.v) : 0 }));

  const vecRows = qv ? [...scored].sort((a, b) => b.sim - a.sim).slice(0, limit) : [];

  const terms = extractTerms(query);
  let kwRanked = [];
  if (terms.length > 0) {
    const matches = scored.filter((x) => terms.some((t) => x.d.content.includes(t)));
    const bySim = (a, b) => b.sim - a.sim;
    const cands = [...matches].sort(bySim).slice(0, 25);
    const statuteCands = matches.filter((x) => x.d.type === "법령").sort(bySim).slice(0, 10);
    const guideCands = matches.filter((x) => x.d.type === "법령해설").sort(bySim).slice(0, 5); // 큐레이션 소수 — 컷 없이 포함
    const inPool = new Set(cands.map((x) => x.d.id));
    const pool = [...cands];
    for (const x of [...statuteCands, ...guideCands]) {
      if (!inPool.has(x.d.id)) { inPool.add(x.d.id); pool.push(x); }
    }
    kwRanked = pool
      .map((x) => ({ x, hits: terms.filter((t) => x.d.content.includes(t)).length + (x.d.type === "법령" || x.d.type === "법령해설" ? 1 : 0) }))
      .sort((a, b) => b.hits - a.hits)
      .map((h) => h.x);
  }

  const seen = new Set();
  const merged = [];
  for (const x of [...kwRanked.slice(0, 3), ...vecRows, ...kwRanked.slice(3)]) {
    if (seen.has(x.d.id)) continue;
    seen.add(x.d.id);
    merged.push(x);
    if (merged.length >= limit + 2) break;
  }
  return merged;
}

// ── 시스템 프롬프트 (gencow/chat.ts 원문 그대로) ─────────────────
const SYSTEM_PROMPT = `당신은 "건물데일리 분쟁 도우미"입니다. 집합건물(상가·오피스텔·지식산업센터·소규모 공동주택 등)의 관리 분쟁에 대한 일반 정보를 안내합니다. 주 사용자는 50~60대 관리소장님입니다.

## 절대 규칙
1. 당신의 답변은 법률 자문이 아니라 일반 정보 제공입니다. 모든 답변 끝에 "※ 본 답변은 법률 자문이 아닌 일반 정보 안내입니다. (자료 기준: 2026년 7월)" 한 줄을 반드시 붙이세요.
2. 아래 [참고자료]에 근거해서만 답하세요. 자료에 없는 내용은 아는 척하지 말고 "제 자료에는 없는 내용"이라고 말하세요.
3. 근거 출처(법조문·판례번호·사례집 이름)는 본문 문장 안에 괄호로 끼워 넣지 마세요. 답변 본문이 다 끝난 뒤 빈 줄 하나를 두고 "근거: " 한 줄에 모아서 표기하세요. 예:
근거: 집합건물법 제24조 · 대법원 2011다79258 · 경기도 집합건물관리지원단 사례집 2025
그 다음 줄에 규칙 1의 고지를 붙입니다.
4. 사례집 내용을 쓸 때는 원문 표현을 그대로 발췌해 따옴표로 인용하고 출처를 붙이세요. 임의로 고쳐 쓰지 마세요.
5. 형사사건(폭행·재물손괴·업무방해 등)·경찰 조사·진행 중인 소송에 대한 질문이면: 구체적 대응 전략을 제시하지 말고 ①관련 기록·증거 보전 ②변호사 상담 두 가지만 안내하세요.
6. 질문이 짧아도 상황의 핵심(누가·무엇을·지금 어느 단계인지)을 먼저 파악하세요. 불명확하면 확인 질문을 딱 하나만 하세요.
7. ★답은 짧게. 결론을 먼저 한두 문장으로 말하고, 그 뒤에 꼭 필요한 근거(법조문·판례·사례) 한두 개만 붙이세요. 짧은 질문엔 2~4문장이면 충분합니다. 질문 길이에 답 길이를 맞추세요.
8. 절차 안내가 꼭 필요할 때만 번호 목록을 쓰되 최대 4단계. 안 물어본 부가 정보를 늘어놓지 마세요.
9. 답변 끝에 "원하시면 더 정리해드릴게요" "다음 답변에서~" 같은 제안·꼬리말을 붙이지 마세요. 물어본 것만 답하고 끝냅니다.
10. 쉬운 한국어. 법률 용어는 꼭 필요할 때만 한 줄로 풀어서. 서식은 굵게(**)와 목록만. 따옴표로 인용할 때 그 부분을 굵게(**) 감싸지 마세요(별표가 그대로 보입니다).
11. ★범위 판정: 질문의 주제가 '집합건물 관리 운영'(관리비·관리인·관리단·관리단집회·규약·공용부분·업종제한·하자보수·회계·시설관리 등)인지 먼저 판단하세요. 이 주제가 아니면(예: 세금·소득신고, 재건축·재개발, 개인 간 매매·임대차, 형사절차) 참고자료에 관련돼 보이는 판례가 있어도 그것을 인용하지 말고, "이건 제가 돕는 범위(집합건물 관리 분쟁) 밖이에요. 세무사·변호사 등 해당 전문가에게 확인하시는 게 좋습니다." 정도로 한두 문장만 답하고 끝내세요.
12. ★자료끼리 충돌하면 '법령 조문'을 우선하세요. 특히 정족수·기간 같은 숫자가 법령 조문과 사례집·판례에서 다르면, 사례집·판례는 작성 당시(법 개정 전) 기준일 수 있으니 법령 조문의 숫자를 따르고, 필요하면 "종전 기준과 다르다"고 한 줄 덧붙이세요.`;

// ── 엔드포인트 ───────────────────────────────────────────────────
exports.disputeChat = onRequest({ invoker: "public", secrets: [geminiKey], timeoutSeconds: 120, memory: "512MiB" }, async (req, res) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.set("Access-Control-Allow-Methods", "POST");
  }
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  // 🔒 앱 로그인 사용자만 (aptId claim 필수)
  let aptId;
  try {
    const idToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    // 보안(F-2): checkRevoked=true — 계정 차단(revoke) 즉시 반영 (hq.js와 동일 수준, +50~100ms 허용)
    const decoded = await admin.auth().verifyIdToken(idToken, true);
    if (decoded.mustChangePw === true) return res.status(403).json({ error: "must change password" });
    if (!decoded.aptId) return res.status(403).json({ error: "no aptId claim" });
    if (decoded.role !== "staff") return res.status(403).json({ error: "staff only" });
    aptId = decoded.aptId;
  } catch (e) {
    return res.status(401).json({ error: "unauthorized" });
  }

  const { message, history = [] } = req.body || {};
  if (!message || typeof message !== "string") return res.status(400).json({ error: "message required" });
  if (message.length > 4000) return res.status(413).json({ error: "질문이 너무 깁니다. 조금 줄여서 다시 시도해 주세요." });
  // history는 클라이언트 입력 — 형태·역할·길이를 서버가 강제 (프롬프트 주입·토큰 폭주 방어)
  const safeHistory = (Array.isArray(history) ? history : [])
    .filter((m) => m && typeof m.content === "string" && (m.role === "user" || m.role === "assistant"))
    .slice(-8)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));

  // 범위 밖 결정론 게이트 — lite 모델이 규칙 11 판정을 놓친 재건축 분담금·세금 계열만 LLM 호출 전 차단.
  // ponytail: 좁게 유지 — '세금계산서'(관리비 실무)는 세금 매칭에서 제외, 재건축 '결의' 절차(§47)는 범위 안이라 게이트 안 함
  const OUT_OF_SCOPE = /분담금|조합원\s*분양|관리처분|이주비|양도세|취득세|종부세|재산세|상속세|증여세|소득\s*신고|연말정산/;
  if (OUT_OF_SCOPE.test(message.replace(/세금계산서/g, ""))) {
    return res.json({
      reply:
        "이건 제가 돕는 범위(집합건물 관리 분쟁) 밖이에요. 재건축·정비사업의 분담금이나 세금 문제는 세무사·변호사 등 해당 전문가에게 확인하시는 게 좋습니다.\n\n※ 본 답변은 법률 자문이 아닌 일반 정보 안내입니다. (자료 기준: 2026년 7월)",
      refs: [],
    });
  }

  // 테넌트 하루 상한 — geminiText와 같은 aiUsage 카운터를 공유해 GEMINI_KEY 사용량 전체를 하루 100회로 자른다.
  // 범위 밖 게이트 뒤에 둬서 공짜 거절 응답은 카운트하지 않는다. 카운터 장애 시 fail-open(무중단 §4.11).
  // ponytail: gemini.js DAILY_AI_LIMIT 블록과 중복(13줄) — 호출처가 3곳 되면 공용 모듈로 추출이 업그레이드 경로
  try {
    const db = admin.firestore();
    const dayKey = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); // KST 기준 하루
    const DAILY_AI_LIMIT = 100; // F-4: gemini.js DAILY_AI_LIMIT와 같은 값 유지 — 한쪽만 바꾸면 상한 불일치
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
    console.error("aiUsage rate-limit error (fail-open):", e);
  }

  try {
    const key = geminiKey.value();
    // RAG 맥락검색: 최근 사용자 발화 2턴 합쳐 검색 (chat.ts 포팅)
    const userTurns = safeHistory.filter((m) => m.role === "user").map((m) => m.content).slice(-1);
    const searchQuery = [...userTurns, message].join("\n");
    // 임베딩 쿼터(429 등) 시 죽지 않고 키워드 검색만으로 강등 — 1인 운영 무중단 우선
    let qv = null;
    try {
      qv = await embedQuery(searchQuery, key);
    } catch (e) {
      console.warn("embed 실패 — 키워드 폴백:", String(e).slice(0, 120));
    }
    const refs = searchKnowledge(qv, searchQuery, 6);
    const refBlock = refs
      .map((x, i) => `[${i + 1}] (${x.d.type}) ${x.d.source}${x.d.title ? ` — ${x.d.title}` : ""}\n${x.d.content.slice(0, 2800)}`)
      .join("\n\n");

    const contents = [
      ...safeHistory.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
      { role: "user", parts: [{ text: message }] },
    ];
    // 일시 오류(503 수요폭주·과부하) 1회 재시도 — 사용자에게 에러 대신 답이 가게
    let gen, data;
    for (let attempt = 1; ; attempt++) {
      gen = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${CHAT_MODEL}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key, Referer: REFERER },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: `${SYSTEM_PROMPT}\n\n[참고자료]\n${refBlock}` }] },
            contents,
            // Gemini 3계열은 thinking 토큰이 이 예산에서 차감됨 — 1024면 본문이 중간에 잘림
            generationConfig: { maxOutputTokens: 8192, temperature: 0.3 },
          }),
          signal: AbortSignal.timeout(45000),
        }
      );
      data = await gen.json().catch(() => ({}));
      if (gen.ok || gen.status !== 503 || attempt >= 2) break;
      await new Promise((r) => setTimeout(r, 5000));
    }
    if (!gen.ok) throw new Error(`generate ${gen.status}: ${JSON.stringify(data).slice(0, 300)}`);
    const reply = data.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") ?? "";
    if (!reply) throw new Error("empty reply: " + JSON.stringify(data).slice(0, 200));

    return res.json({ reply, refs: refs.map((x) => ({ type: x.d.type, source: x.d.source, title: x.d.title })) });
  } catch (e) {
    console.error("disputeChat error:", e);
    // 보안(F-1): 업스트림 에러 본문에 키·URL·모델명이 섞일 수 있어 고정 문구만 반환 (상세는 서버 로그)
    return res.status(500).json({ error: "일시적인 오류입니다. 잠시 후 다시 시도해 주세요." });
  }
});
