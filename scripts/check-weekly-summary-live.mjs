// 본사 주간 취합 요약 — 실제 모델로 잰다(프롬프트를 바꿨을 때만 · 비용 lite 수십 회)
//   GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/check-weekly-summary-live.mjs
// 데모 본사 8현장의 지난주·이번 주를 functions/weekly.js 로 계산하고, 화면과 같은 프롬프트(weeklySummary.js)를
// 서버와 같은 모델·설정(functions/gemini.js 에서 읽음 — 사본 없음)으로 보낸다. 근거 검사(groundSummary)가
// 버린 줄과 그 까닭을 함께 찍는다. 기준: 요약을 만든 주의 80% 이상에서 1줄 이상 살아남을 것.
//   ★429 면 바로 멈춘다(지갑 잔액 · 메모리 'Gemini 지갑 두 개').
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { weeklyEvidence, weeklyPrompt, groundSummary } from '../public/js/features/weeklySummary.js';
import { demoSites, demoSiteData, todayISO } from '../public/js/features/hq-demo.js';
const { buildWeekly } = createRequire(import.meta.url)('../functions/weekly.js');

const src = readFileSync(new URL('../functions/gemini.js', import.meta.url), 'utf8');
const MODEL = src.match(/^const MODEL = "([^"]+)";/m)?.[1], REFERER = src.match(/^const REFERER = "([^"]+)";/m)?.[1];
const key = process.env.GEMINI_KEY;
const DAY = 864e5, iso = (t) => new Date(t).toISOString().slice(0, 10);

async function main() {
    if (!key) { console.error('GEMINI_KEY 없음 — GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/check-weekly-summary-live.mjs'); process.exitCode = 2; return; }
    if (!MODEL || !REFERER) { console.error('functions/gemini.js 에서 MODEL·REFERER 를 못 읽음'); process.exitCode = 2; return; }
    const today = Date.parse(todayISO() + 'T00:00:00Z'), monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
    const weeks = [iso(monday - 7 * DAY), iso(monday)];
    let made = 0, withLine = 0, kept = 0, dropped = 0;
    for (const site of demoSites()) {
        const data = demoSiteData(site.aptId);
        for (const start of weeks) {
            const r = buildWeekly({ start }, data.logs, data.complaints);
            if (!r.rows.length) continue;
            const items = weeklyEvidence(r), t0 = Date.now();
            const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${key}`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', Referer: REFERER },
                body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: weeklyPrompt(site.name, r, items) }] }],
                    generationConfig: { maxOutputTokens: 8192, temperature: 0.2, responseMimeType: 'application/json' } }),
            });
            if (res.status === 429) { console.error('429 — 잔액·한도. 여기서 멈춘다'); process.exitCode = 2; return; }
            const body = await res.json().catch(() => ({}));
            const raw = body.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
            const out = groundSummary(raw, items);
            let all = [];
            try { all = JSON.parse(raw).lines || []; } catch { /* 깨진 답 — 아래에서 0줄로 센다 */ }
            made++; if (out.length) withLine++; kept += out.length; dropped += Math.max(0, Math.min(all.length, 3) - out.length);
            console.log(`\n■ ${site.name} · ${start} 주 · 근거 ${items.length} · ${Date.now() - t0}ms · ${res.status}`);
            for (const o of out) console.log(`  ✓ ${o.text}  [${o.refs.map((x) => x.n).join(',')}]`);
            for (const l of all.slice(0, 3)) if (!out.some((o) => o.text === String(l.text || '').replace(/[*#]/g, '').replace(/\s+/g, ' ').trim()))
                console.log(`  ✗ ${l.text}  [${(l.refs || []).join(',')}]`);
        }
    }
    const rate = made ? withLine / made : 0;
    console.log(`\n  모델 ${MODEL} · 요약 ${made}주 · 1줄 이상 ${withLine}주(${Math.round(rate * 100)}%) · 실은 줄 ${kept} · 버린 줄 ${dropped}`);
    process.exitCode = made && rate >= 0.8 ? 0 : 1;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
