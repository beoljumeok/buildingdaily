// AI 비용 실측 — 실행:
//   GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/measure-ai-cost.mjs
//
// 왜: 단가표만 보면 3.5-flash 가 lite 의 6배다. 그런데 실제 차이는 더 크다 —
//     thinking 토큰이 **출력 토큰으로 과금**되기 때문이다(실측 926토큰). 단가 × 실토큰으로 재야
//     진짜 숫자가 나온다.
//
// ponytail: 환율은 고정값으로 박는다. 소수점 둘째 자리 정확도를 위해 환율 API 를 붙일 이유가 없다 —
//   자릿수(월 몇 백 원이냐 몇 만 원이냐)만 맞으면 결정이 갈린다.
import { readFileSync } from 'node:fs';
import { readTodaySrc } from './lib/today-src.mjs';

const GK = process.env.GEMINI_KEY;
if (!GK) { console.error('GEMINI_KEY 없음'); process.exit(1); }
const REFERER = 'https://buildingdaily-app.web.app/';
const KRW = 1380;                 // 원/달러 (근사)
const N = 3;

// 공식 단가 (ai.google.dev/gemini-api/docs/pricing, 2026-08-26 확인) — $/1M 토큰
const PRICE = {
    'gemini-3.1-flash-lite': { in: 0.25, out: 1.50 },
    'gemini-3.5-flash': { in: 1.50, out: 9.00 },
};

const fnSrc = readFileSync('functions/gemini.js', 'utf8');
const LITE = (fnSrc.match(/const MODEL = "([^"]+)"/) || [])[1];
const HIGH = (fnSrc.match(/const MODEL_HIGH = "([^"]+)"/) || [])[1];

// 실물 프롬프트 두 종 (사본 금지 — 소스에서 자른다)
const aiSrc = readFileSync('public/js/features/ai.js', 'utf8');
const DOC_T = (aiSrc.match(/const prompt = `([\s\S]*?)`;\r?\n/) || [])[1];
const todaySrc = readTodaySrc();
const EXT_T = (todaySrc.match(/const prompt = `([\s\S]*?)`;\r?\n/) || [])[1];

const DOC_IN = '주차장 차단기 자꾸 고장나서 수리 여러번 했는데 이번엔 노후라 교체가 나을듯. 업체말로는 320';
const EXT_IN = '어제 501호 누수 신고 받고 배관 잠갔고 오늘 승강기 점검 업체 불렀어';

async function call(model, prompt, thinkingBudget) {
    const gc = { temperature: 0.7, maxOutputTokens: 8192 };
    if (thinkingBudget !== null) gc.thinkingConfig = { thinkingBudget };
    const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GK}`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Referer: REFERER },
            body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: gc }),
            signal: AbortSignal.timeout(120000),
        });
    const j = await res.json();
    if (!res.ok) return null;
    const u = j.usageMetadata || {};
    return {
        in: u.promptTokenCount || 0,
        think: u.thoughtsTokenCount || 0,
        out: u.candidatesTokenCount || 0,
    };
}

// 청구 = 입력토큰×입력단가 + (본문+thinking)×출력단가
const costUsd = (model, t) =>
    (t.in / 1e6) * PRICE[model].in + ((t.out + t.think) / 1e6) * PRICE[model].out;

const avg = (rows, k) => Math.round(rows.reduce((a, r) => a + r[k], 0) / rows.length);
const won = (usd) => (usd * KRW);

const CASES = [
    ['공문 다듬기 · 지금 배포본 (3.5-flash, thinking 켬)', HIGH, DOC_T, null],
    ['공문 다듬기 · lite (제안)', LITE, DOC_T, null],
    ['오늘 적기 · lite (지금이자 앞으로도)', LITE, EXT_T, null],
];

console.log('\n══════ AI 비용 실측 ══════\n');
console.log(`  단가($/1M): lite 입력 ${PRICE[LITE].in} 출력 ${PRICE[LITE].out}  ·  3.5-flash 입력 ${PRICE[HIGH].in} 출력 ${PRICE[HIGH].out}`);
console.log(`  ★thinking 토큰은 출력으로 과금된다 — 단가표 6배 차이보다 실제 차이가 크다\n`);

const pad = (s, n) => String(s).padEnd(n);
const num = (s, n) => String(s).padStart(n);
console.log('  ' + pad('용도 · 모델', 44) + num('입력', 7) + num('thinking', 10) + num('본문', 7) + num('1건 원', 9));

const out = {};
for (const [label, model, tmpl, think] of CASES) {
    const rows = [];
    const input = tmpl === DOC_T ? DOC_IN : EXT_IN;
    const prompt = tmpl.replace(tmpl.includes('${original}') ? '${original}' : '${text}', input);
    for (let i = 0; i < N; i++) { const r = await call(model, prompt, think); if (r) rows.push(r); }
    if (!rows.length) { console.log('  ' + pad(label, 44) + '  실패'); continue; }
    const t = { in: avg(rows, 'in'), think: avg(rows, 'think'), out: avg(rows, 'out') };
    const w = won(costUsd(model, t));
    out[label] = w;
    console.log('  ' + pad(label, 44) + num(t.in, 7) + num(t.think, 10) + num(t.out, 7) + num(w.toFixed(2), 9));
}

console.log('\n[월 비용 — 건수를 곱한 값 · 원]');
const docNow = out['공문 다듬기 · 지금 배포본 (3.5-flash, thinking 켬)'] || 0;
const docLite = out['공문 다듬기 · lite (제안)'] || 0;
const ext = out['오늘 적기 · lite (지금이자 앞으로도)'] || 0;

const scenarios = [
    ['적게 쓸 때 — 공문 10건 + 적기 300건', 10, 300],
    ['많이 쓸 때 — 공문 30건 + 적기 900건', 30, 900],
    ['규모가 커졌을 때 — 공문 600건 + 적기 18,000건', 600, 18000],
];
console.log('  ' + pad('시나리오', 50) + num('지금', 12) + num('공문을 lite로', 15) + num('절감', 10));
for (const [label, d, e] of scenarios) {
    const now = docNow * d + ext * e;
    const after = docLite * d + ext * e;
    console.log('  ' + pad(label, 50) + num(Math.round(now).toLocaleString() + '원', 12)
        + num(Math.round(after).toLocaleString() + '원', 15) + num(Math.round(now - after).toLocaleString() + '원', 10));
}
console.log(`\n  ※ 환율 ${KRW}원/$ 근사. 재시도·실패분은 안 셌다(실패해도 과금되므로 실제는 조금 더 든다).\n`);
