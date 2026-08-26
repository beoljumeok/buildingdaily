// Pretendard 배포판 3종 실측 비교. 실행: node scripts/measure-font.mjs  (로컬 서버 5599 필요)
//
// 왜: 첫 화면 로드에서 폰트가 3MB 로 우리 JS 전체(1.1MB)의 3배였다.
// 무엇을: index.html 의 pretendard CSS 요청을 가로채 다른 배포판으로 바꿔 끼우고
//         ① 실제 내려받은 폰트 바이트 ② FCP ③ 마지막 폰트가 끝난 시각 을 잰다.
//
// ponytail: 로컬 서버라 네트워크 지연 0. 바이트 수는 정확하고 시간은 순위만 믿을 것.
import { chromium } from 'playwright-core';

const BASE = 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web';
const CURRENT = `${BASE}/static/pretendard.min.css`;

const CANDIDATES = {
    '현재 · static 전체': `${BASE}/static/pretendard.min.css`,
    'static 동적서브셋': `${BASE}/static/pretendard-dynamic-subset.min.css`,
    'variable 동적서브셋': `${BASE}/variable/pretendardvariable-dynamic-subset.min.css`,
};

const browser = await chromium.launch({ channel: 'msedge' });
const rows = [];

for (const [label, cssUrl] of Object.entries(CANDIDATES)) {
    // 캐시가 결과를 오염시키지 않도록 매번 새 컨텍스트
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();

    if (cssUrl !== CURRENT) {
        await page.route(CURRENT, (route) => route.fulfill({ status: 302, headers: { location: cssUrl } }));
    }
    // variable 배포판은 패밀리 이름이 'Pretendard Variable' 이라 앱 CSS('Pretendard')와 안 맞는다.
    // 이름을 안 맞추면 폰트가 조용히 0바이트로 안 받아지고 맑은 고딕으로 떨어진다 — 절감처럼 보이는 함정.
    if (/variable/.test(cssUrl)) {
        await page.addInitScript(() => {
            addEventListener('DOMContentLoaded', () => {
                const s = document.createElement('style');
                s.textContent = "body,button,input,textarea,select{font-family:'Pretendard Variable','Pretendard','Malgun Gothic',sans-serif !important}";
                document.head.appendChild(s);
            });
        });
    }

    let fontBytes = 0; let cssBytes = 0; let fontFiles = 0;
    page.on('response', async (resp) => {
        const u = resp.url();
        if (!u.includes('pretendard')) return;
        const len = Number(resp.headers()['content-length'] || 0);
        if (/\.(woff2?|otf|ttf)$/.test(u.replace(/\?.*$/, ''))) { fontBytes += len; fontFiles++; }
        else if (/\.css$/.test(u.replace(/\?.*$/, ''))) cssBytes += len;
    });

    await page.goto('http://localhost:5599', { waitUntil: 'networkidle' });
    // 한글 본문이 실제로 그려지도록 폰트 로딩 완료를 기다린다
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600);

    const m = await page.evaluate(() => {
        const fcp = performance.getEntriesByName('first-contentful-paint')[0];
        const last = performance.getEntriesByType('resource')
            .filter((e) => e.name.includes('pretendard'))
            .reduce((a, e) => Math.max(a, e.startTime + e.duration), 0);
        return { fcp: Math.round(fcp ? fcp.startTime : 0), lastFont: Math.round(last) };
    });

    rows.push({ label, kb: Math.round((fontBytes + cssBytes) / 1024), files: fontFiles, ...m });
    await ctx.close();
}

const pad = (s, n) => String(s).padEnd(n);
const num = (s, n) => String(s).padStart(n);
console.log('\n══════ Pretendard 배포판 비교 ══════\n');
console.log('  ' + pad('배포판', 22) + num('폰트+CSS', 10) + num('파일수', 7) + num('FCP', 7) + num('폰트끝', 8));
for (const r of rows)
    console.log('  ' + pad(r.label, 22) + num(r.kb + 'KB', 10) + num(r.files, 7) + num(r.fcp, 7) + num(r.lastFont, 8));

const base = rows[0]; const best = rows.slice(1).sort((a, b) => a.kb - b.kb)[0];
if (best) console.log(`\n  → 절감 ${base.kb - best.kb}KB (${Math.round((1 - best.kb / base.kb) * 100)}%) · ${best.label}`);

await browser.close();
