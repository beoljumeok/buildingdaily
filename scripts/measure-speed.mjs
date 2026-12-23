// 속도 전수 실측 — 실행: node scripts/measure-speed.mjs   (로컬 서버 5599 필요)
//
// '빨라야 한다'를 숫자로 만든다. 미팅 시연 중 앱이 뻑난 뒤로, 기준은 평균이 아니라
// **최악값과 멈춤 여부**다. 평균 200ms 라도 63초 잠기는 경로가 하나 있으면 진 것이다.
//
// ★audit-ui.mjs 의 '탭 전환 260ms' 는 루프에 박힌 waitForTimeout(250) 이 섞인 값이라
//   못 쓴다. 여기서는 sleep 없이 두 번의 rAF(=실제로 그려진 시점)까지만 잰다.
//
// ponytail: 로컬 서버 + 가짜 Firestore다. 네트워크 왕복과 실제 DB 시간은 안 잡힌다 —
//   그건 아래 [상한값]과 [클라우드 함수]에서 따로 읽고 따로 때려 본다.
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { bootApp } from './lib/boot-fake-app.mjs';
import { readTodaySrc } from './lib/today-src.mjs';

const URL_BASE = 'http://localhost:5599';
const ROOT = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');
const pad = (s, n) => String(s).padEnd(n);
const num = (s, n) => String(s).padStart(n);
const REPEAT = 5;                      // 탭 전환은 흔들려서 여러 번 재고 최악값을 본다

const TABS = {
    tabToday: '오늘 적기', tab2: '업무 기록', tab3: '기록 모아보기', tabMaint: '보수 이력',
    tabSafety: '법정 점검', tab1: '캘린더', tab6: '결재함', tab4: '기안', tab8: '지출품의',
    tab5: '회의록 작성', tab7: '회의록', tabMonthly: '월별 보고서', tabDash: '현황판',
    tabStdLog: '표준 관리일지', tabLegal: '분쟁 도우미',
};

const browser = await chromium.launch({ channel: 'msedge' });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();

// ── ① 첫 화면 ────────────────────────────────────────────────────────
await page.goto(URL_BASE, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
const boot = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] || {};
    const paint = (n) => Math.round(performance.getEntriesByName(n)[0]?.startTime || 0);
    const res = performance.getEntriesByType('resource');
    const sum = (f) => Math.round(res.filter(f).reduce((a, e) => a + (e.transferSize || 0), 0) / 1024);
    return {
        firstPaint: paint('first-paint'),
        fcp: paint('first-contentful-paint'),
        dcl: Math.round(nav.domContentLoadedEventEnd || 0),
        load: Math.round(nav.loadEventEnd || 0),
        ourJsKb: sum((e) => e.name.includes('localhost') && e.name.includes('.js')),
        ourJsCount: res.filter((e) => e.name.includes('localhost') && e.name.includes('.js')).length,
        fontKb: sum((e) => e.name.includes('pretendard')),
        cdnKb: sum((e) => e.name.includes('cdnjs') || e.name.includes('gstatic')),
        reqCount: res.length,
    };
});

// ── ② 앱 진입 + 탭 전환(실제 그려진 시점까지) ────────────────────────
const t0 = Date.now();
await bootApp(page);
const enterMs = Date.now() - t0;

const goTab = (id) => page.evaluate(async (tid) => {
    const dom = await import('/js/utils/dom.js');
    const HOOK = {
        tabStdLog: ['/js/features/stdlog.js', 'onStdLogTabEnter'],
        tabMonthly: ['/js/features/monthlyReport.js', 'onMonthlyReportTabEnter'],
        tabToday: ['/js/features/today.js', 'onTodayTabEnter'],
    };
    const t = performance.now();
    dom.changeTab(tid, null);
    const h = HOOK[tid];
    if (h) { const m = await import(h[0]); if (m[h[1]]) await m[h[1]](); }
    // 두 번의 rAF = 브라우저가 실제로 그린 뒤
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return Math.round((performance.now() - t) * 10) / 10;
}, id);

const tabTimes = {};
for (const id of Object.keys(TABS)) tabTimes[id] = [];
for (let i = 0; i < REPEAT; i++)
    for (const id of Object.keys(TABS)) tabTimes[id].push(await goTab(id));

// ── ③ 코드에 박힌 상한값 ─────────────────────────────────────────────
const todaySrc = readTodaySrc();
const gemCli = read('public/js/api/gemini.js');
const gemFn = read('functions/gemini.js');
const domSrc = read('public/js/utils/dom.js');
const grab = (src, re) => (src.match(re) || [])[1] || '?';
const ceilings = [
    ['오늘 적기 · AI 추출', grab(todaySrc, /EXTRACT_TIMEOUT_MS\s*=\s*(\d+)/) / 1000 + '초', 'today.js'],
    ['공문 다듬기 · 회의 안건', grab(gemCli, /timeoutMs\s*=\s*(\d+)/) / 1000 + '초', 'api/gemini.js'],
    ['서버 AI 상한', grab(gemFn, /timeoutSeconds:\s*(\d+)/) + '초', 'functions/gemini.js'],
    ['화면 잠김 탈출구', grab(domSrc, /STUCK_MS\s*=\s*(\d+)/) / 1000 + '초', 'utils/dom.js'],
];

// ── ④ 클라우드 함수 콜드스타트(공개 엔드포인트만) ────────────────────
const FNS = ['ping', 'listDemoSites'];
const fnTimes = [];
for (const f of FNS) {
    const url = `https://us-central1-buildingdaily-app.cloudfunctions.net/${f}`;
    const one = async () => {
        const t = Date.now();
        try { await fetch(url, { signal: AbortSignal.timeout(30000) }); } catch { return -1; }
        return Date.now() - t;
    };
    const cold = await one();          // 첫 호출(콜드일 수 있음)
    const warm = await one();          // 바로 다음(웜)
    fnTimes.push([f, cold, warm]);
}

// ── 출력 ─────────────────────────────────────────────────────────────
console.log('\n══════════ 속도 전수 실측 ══════════\n');
console.log('[① 첫 화면 · ms]');
for (const [k, v] of [['첫 픽셀(first-paint)', boot.firstPaint], ['첫 글자(FCP)', boot.fcp],
    ['DOMContentLoaded', boot.dcl], ['load', boot.load], ['앱 진입(가짜 DB)', enterMs]])
    console.log('  ' + pad(k, 26) + num(v, 7));

console.log('\n[② 내려받는 양 · KB]');
for (const [k, v] of [[`우리 JS (${boot.ourJsCount}개)`, boot.ourJsKb], ['폰트 Pretendard', boot.fontKb],
    ['외부 CDN(exceljs·pdf.js 등)', boot.cdnKb]])
    console.log('  ' + pad(k, 26) + num(v + 'KB', 7));
console.log('  ' + pad(`총 요청 수`, 26) + num(boot.reqCount + '건', 7));

console.log(`\n[③ 탭 전환 · ms · ${REPEAT}회 중 중앙값/최악값]`);
const worstTab = [];
for (const [id, name] of Object.entries(TABS)) {
    const a = [...tabTimes[id]].sort((x, y) => x - y);
    const med = a[Math.floor(a.length / 2)]; const max = a[a.length - 1];
    worstTab.push(max);
    console.log('  ' + pad(name, 16) + num(med, 8) + num(max, 9));
}
console.log('  ' + pad('─ 전체 최악값', 16) + num('', 8) + num(Math.max(...worstTab), 9));

console.log('\n[④ 코드에 박힌 상한값 — 최악의 경우 이만큼 기다린다]');
for (const [k, v, where] of ceilings) console.log('  ' + pad(k, 26) + num(v, 8) + '   ' + where);

console.log('\n[⑤ 클라우드 함수 왕복 · ms  (-1 = 실패/시간초과)]');
for (const [f, c, w] of fnTimes) console.log('  ' + pad(f, 26) + num(c, 8) + num(w, 9) + '   (첫호출 / 바로다음)');

await browser.close();
