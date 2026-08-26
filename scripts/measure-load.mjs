// 첫 화면이 왜 느린가 — 자원별 실측. 실행: node scripts/measure-load.mjs  (로컬 서버 5599 필요)
//
// audit-ui.mjs 의 '탭 전환 260ms' 는 waitForTimeout(250) 이 섞인 값이라 못 쓴다.
// 여기서는 sleep 없이 브라우저 Performance API 만 읽는다.
//
// ponytail: 로컬 서버라 네트워크 지연이 0 이다 — 실제 사용자는 이보다 느리다.
//   순위(무엇이 제일 오래 걸리나)를 보는 용도지 절대값을 믿는 용도가 아니다.
import { chromium } from 'playwright-core';

// 인자로 주소를 주면 그쪽을 잰다: node scripts/measure-load.mjs https://buildingdaily.co.kr
// (실제 네트워크·실제 배포본을 재려면 이렇게. 인자가 없으면 로컬 5599)
const URL_BASE = process.argv[2] || 'http://localhost:5599';
const browser = await chromium.launch({ channel: 'msedge' });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();

await page.goto(URL_BASE, { waitUntil: 'networkidle' });

const r = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] || {};
    const res = performance.getEntriesByType('resource').map((e) => ({
        url: e.name.replace(location.origin, '').replace(/\?.*$/, ''),
        host: (() => { try { return new URL(e.name).host; } catch { return '?'; } })(),
        ms: Math.round(e.duration),
        start: Math.round(e.startTime),
        end: Math.round(e.startTime + e.duration),
        kb: Math.round((e.transferSize || 0) / 1024),
        kind: e.initiatorType,
    }));
    const paints = performance.getEntriesByType('paint')
        .map((p) => [p.name, Math.round(p.startTime)]);
    return {
        domContentLoaded: Math.round(nav.domContentLoadedEventEnd || 0),
        loadEvent: Math.round(nav.loadEventEnd || 0),
        paints,
        res,
        moduleCount: res.filter((x) => x.kind === 'script' || x.kind === 'link').length,
    };
});

const pad = (s, n) => String(s).padEnd(n);
const num = (s, n) => String(s).padStart(n);

console.log('\n══════ 첫 화면 로드 실측 ══════\n');
console.log('[이정표 · ms]');
for (const [n, v] of r.paints) console.log('  ' + pad(n, 26) + num(v, 6));
console.log('  ' + pad('DOMContentLoaded', 26) + num(r.domContentLoaded, 6));
console.log('  ' + pad('load', 26) + num(r.loadEvent, 6));

// 외부 호스트별 합계 — 우리 코드가 아니라 남의 서버를 기다리는 시간이 있는지
const byHost = {};
for (const e of r.res) {
    byHost[e.host] = byHost[e.host] || { n: 0, kb: 0, last: 0 };
    byHost[e.host].n++;
    byHost[e.host].kb += e.kb;
    byHost[e.host].last = Math.max(byHost[e.host].last, e.end);
}
console.log('\n[호스트별] 건수 · KB · 마지막 응답 끝난 시각(ms)');
for (const [h, v] of Object.entries(byHost).sort((a, b) => b[1].last - a[1].last))
    console.log('  ' + pad(h, 40) + num(v.n, 4) + num(v.kb + 'KB', 9) + num(v.last, 8));

console.log('\n[제일 오래 붙잡은 자원 12개]  끝난시각 · 걸린시간 · KB');
for (const e of [...r.res].sort((a, b) => b.end - a.end).slice(0, 12))
    console.log('  ' + num(e.end, 6) + num(e.ms, 7) + num(e.kb + 'KB', 8) + '  ' + e.url.slice(0, 62));

const jsFiles = r.res.filter((e) => /\.js$/.test(e.url));
console.log('\n[요청 수] 전체 ' + r.res.length + '건 · 그중 우리 JS ' + jsFiles.length + '건 ('
    + jsFiles.reduce((s, e) => s + e.kb, 0) + 'KB)');

await browser.close();
