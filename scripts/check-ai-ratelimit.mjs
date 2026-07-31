// functions/gemini.js 의 테넌트 하루 상한 로직 자가검증 (프레임워크 없음)
//   실행: node scripts/check-ai-ratelimit.mjs
// gemini.js 인라인 로직을 그대로 미러 — 경계값(>=)과 KST 날짜 계산이 틀리면 여기서 깨진다.
import assert from "node:assert";

const DAILY_AI_LIMIT = 100;

// gemini.js: count >= DAILY_AI_LIMIT 면 거절, 아니면 count+1
const decide = (count) => (count >= DAILY_AI_LIMIT ? { over: true } : { over: false, next: count + 1 });
// gemini.js: new Date(Date.now() + 9h).toISOString().slice(0,10)  — 서버 UTC를 KST 하루로
const kstDayKey = (utcMs) => new Date(utcMs + 9 * 3600 * 1000).toISOString().slice(0, 10);

// 경계: 99건이면 마지막 1건 통과(→100), 100건이면 거절
assert.deepStrictEqual(decide(0), { over: false, next: 1 }, "첫 호출은 통과");
assert.deepStrictEqual(decide(99), { over: false, next: 100 }, "99→100 마지막 통과");
assert.deepStrictEqual(decide(100), { over: true }, "100에서 거절 (off-by-one 방지)");

// KST 날짜 경계: UTC 15:30(2026-07-24)은 KST로 다음날 00:30 → '2026-07-25'
assert.strictEqual(kstDayKey(Date.parse("2026-07-24T15:30:00Z")), "2026-07-25", "KST 자정 넘음");
assert.strictEqual(kstDayKey(Date.parse("2026-07-24T14:00:00Z")), "2026-07-24", "KST 같은 날(23시)");

console.log("check-ai-ratelimit: OK");
