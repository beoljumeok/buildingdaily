// 폰트 교체가 '조용히 안 받아지는' 사고로 끝나지 않았는지 지킨다.
// 실행: node scripts/check-font-swap.mjs   (로컬 서버 5599 필요)
//
// 폰트 교체는 바이트만 보면 속는다 — 패밀리 이름이 어긋나면 0바이트를 받고
// 맑은 고딕으로 떨어지는데, 그게 '94% 절감'처럼 보인다. 그래서 바이트가 아니라
// ① 실제 쓰인 글꼴 이름 ② 굵기 7단이 실제로 다르게 그려지는지 를 잰다.
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');
const fail = [];
const ok = (c, m) => { console.log((c ? '  OK   ' : '  FAIL ') + m); if (!c) fail.push(m); };

console.log('\n══════ 폰트 교체 검사 ══════\n');

// ── ① 한 쌍으로 움직여야 하는 두 파일이 실제로 맞물려 있나 ──────────────
const htmlSrc = read('public/index.html');
const cssSrc = read('public/styles.css');
const usesVariableCss = /pretendardvariable-dynamic-subset/.test(htmlSrc);
const declaresVariableFamily = /font-family:\s*'Pretendard Variable'/.test(cssSrc);
ok(usesVariableCss === declaresVariableFamily,
    `index.html 의 variable CSS(${usesVariableCss}) ↔ styles.css 의 'Pretendard Variable'(${declaresVariableFamily}) 짝이 맞음`);
ok(!/static\/pretendard\.min\.css/.test(htmlSrc), '정적 전체판(4.6MB)으로 되돌아가지 않음');
ok(/'Malgun Gothic'/.test(cssSrc), '폴백(맑은 고딕) 유지 — 폰트가 못 오면 시스템 글꼴로');

const browser = await chromium.launch({ channel: 'msedge' });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();

let fontBytes = 0; let fontFiles = 0;
page.on('response', (r) => {
    const u = r.url().replace(/\?.*$/, '');
    if (u.includes('pretendard') && /\.woff2?$/.test(u)) {
        fontFiles++; fontBytes += Number(r.headers()['content-length'] || 0);
    }
});

await page.goto('http://localhost:5599', { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(400);

// ── ② 실제로 내려받았나 ────────────────────────────────────────────────
ok(fontFiles > 0, `폰트 파일을 실제로 받음 (${fontFiles}개 · ${Math.round(fontBytes / 1024)}KB)`);
ok(fontBytes < 1024 * 1024, `폰트 총량 1MB 미만 (${Math.round(fontBytes / 1024)}KB) — 정적 전체판은 4.6MB 였다`);

// ── ③ 브라우저가 실제로 Pretendard 를 골랐나 (맑은 고딕 폴백이 아닌가) ──
const used = await page.evaluate(async () => {
    await document.fonts.ready;
    const loaded = [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family);
    // 폭 비교: Pretendard 와 맑은 고딕은 같은 글자의 폭이 다르다
    const probe = (fam) => {
        const c = document.createElement('canvas').getContext('2d');
        c.font = `400 40px ${fam}`;
        return c.measureText('관리사무소 업무일지 2026').width;
    };
    return {
        loadedFamilies: [...new Set(loaded)],
        wPretendard: probe("'Pretendard Variable','Pretendard'"),
        wFallback: probe("'Malgun Gothic'"),
        bodyFamily: getComputedStyle(document.body).fontFamily,
    };
});
ok(used.loadedFamilies.some((f) => /Pretendard/.test(f)),
    `document.fonts 에 Pretendard 적재됨 [${used.loadedFamilies.join(', ') || '없음'}]`);
ok(Math.abs(used.wPretendard - used.wFallback) > 1,
    `맑은 고딕과 다른 폭으로 그려짐 (Pretendard ${used.wPretendard.toFixed(1)}px vs 맑은고딕 ${used.wFallback.toFixed(1)}px)`);

// ── ④ 굵기 7단이 실제로 서로 다르게 그려지나 (variable 축이 먹었나) ────
const weights = await page.evaluate(async () => {
    await document.fonts.ready;
    const c = document.createElement('canvas').getContext('2d');
    const out = {};
    for (const w of [300, 400, 500, 600, 700, 800, 900]) {
        c.font = `${w} 40px 'Pretendard Variable','Pretendard'`;
        out[w] = Number(c.measureText('관리사무소 업무일지').width.toFixed(2));
    }
    return out;
});
const distinct = new Set(Object.values(weights)).size;
ok(distinct >= 5, `굵기 7단 중 ${distinct}단이 서로 다른 폭 — variable 축이 실제로 동작 (${JSON.stringify(weights)})`);

await browser.close();
console.log(fail.length ? `\n  ✗ ${fail.length}건 실패\n` : '\n  ✓ 전부 통과\n');
process.exit(fail.length ? 1 : 0);
