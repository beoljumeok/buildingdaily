// 휴대폰(375×812) 화면 다섯 곳 — 2026-11-16 점검(scratch/mobile-audit)에서 고친 것을 지킨다.
//   M1 보수 이력 '새 작업 기록' 서랍: 다음 단계 버튼이 탭바에 안 덮이고, 서랍 왼쪽이 안 잘린다
//   M2 회의록 작성: '회의 장소' 칸이 화면 안 · 폭 120px 이상 · 본문 가로 넘침 없음
//   M3 월별 보고서: 숫자 카드 한 칸 폭 120px 이상(다섯 칸 한 줄이면 55px)
//   M4 '맨 위로' 버튼: 끝까지 내렸을 때 어떤 조작 요소와도 안 겹친다
//   M5 scroll-padding: scrollIntoView 대상이 상단바 밑으로 안 들어가고, 키보드 근사(높이 476)에서 포커스 칸이 탭바 밑으로 안 들어간다
// 실행: node scripts/check-mobile-layout.mjs            (서버 불필요 — public/ 을 직접 띄운다)
//       node scripts/check-mobile-layout.mjs --mutate   고친 곳을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
// ★데이터는 boot-fake-app 의 예시(한빛프라자). cloudfunctions·Firestore 요청은 끊는다 — 운영 무접촉.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { bootApp, mainJsReady } from './lib/boot-fake-app.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUB = join(ROOT, 'public');
const require = createRequire(pathToFileURL(join(ROOT, 'package.json')).href);
const { chromium } = require('playwright-core');
const MUTATE = process.argv.includes('--mutate');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

// [이름, 파일, 고친 글자, 되돌린 글자, 빨개져야 할 검사]
const MUTS = [
    ['A1 탭바 숨김', 'styles.css', 'body:has(#tabMaint.active .maint-drawer.active) .m-tabbar { display: none; }', '', 'M1'],
    ['A1 서랍 폭 %', 'styles.css', '#mainDashboard #tabMaint .maint-drawer { max-width: calc(100% - 24px); }', '', 'M1'],
    ['A2 회의 줄', 'index.html', '<div class="df-grid2 meet-when-row">', '<div class="df-grid2" style="grid-template-columns:1fr 1fr 1fr;">', 'M2'],
    ['A3 카드 두 칸', 'styles.css', '#monthlyReportSummary { grid-template-columns: repeat(2, minmax(0, 1fr)); }', '', 'M3'],
    ['B1 버튼 위치', 'styles.css', 'button#scrollTopBtn { bottom: calc(var(--mtab-space) + 10px); }', 'button#scrollTopBtn { bottom: calc(var(--mtab-space) + 78px); }', 'M4'],
    ['B1 아래 여백', 'styles.css', 'padding: 0 14px calc(var(--mtab-space) + 64px);', 'padding: 0 14px calc(var(--mtab-space) + 14px);', 'M4'],
    ['B2 scroll-padding', 'styles.css', 'scroll-padding: calc(var(--mtab-top) + 8px) 0 calc(var(--mtab-space) + 8px);', '', 'M5'],
];

function serve(mut) {
    let hit = !mut;
    const server = createServer(async (req, res) => {
        try {
            const parts = decodeURIComponent(req.url.split('?')[0]).split('/').filter((x) => x && x !== '..');
            const file = parts.length ? join(PUB, ...parts) : join(PUB, 'index.html');
            if (!file.startsWith(PUB)) { res.writeHead(403).end(); return; }
            let body = await readFile(file);
            if (mut && file === join(PUB, mut[1])) {
                const s = String(body);
                if (s.includes(mut[2])) { body = Buffer.from(s.replace(mut[2], mut[3])); hit = true; }
            }
            res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
        } catch { res.writeHead(404).end(); }
    });
    return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port, hit: () => hit })));
}

async function open(browser, port, size, height = 812) {
    const ctx = await browser.newContext({ viewport: { width: 375, height }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await ctx.route(/cloudfunctions\.net|firestore\.googleapis\.com|identitytoolkit|securetoken|firebasestorage/, (r) => r.abort());
    await ctx.addInitScript((s) => { try { localStorage.setItem('danjion_font_size', s); } catch (e) { /* 무시 */ } }, size);
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'load', timeout: 120000 });
    if (!(await mainJsReady(page, 20000))) throw new Error('main.js 미완');
    await bootApp(page);
    return { page, close: () => ctx.close() };
}
// 진짜 탭 전환 경로(data-action 디스패치 → main.js 진입 훅까지)
const go = (page, tab) => page.evaluate((id) => {
    const b = document.createElement('button'); b.dataset.action = 'changeTab'; b.dataset.tab = id;
    document.body.appendChild(b); b.click(); b.remove();
}, tab).then(() => page.waitForTimeout(500));

const CHECKS = {
    async M1(page) {
        await go(page, 'tabMaint');
        await page.evaluate(() => document.querySelector('[data-action="openMaintWizard"]').click());
        await page.waitForTimeout(600);   // 서랍 열림 transition 0.32s
        return page.evaluate(() => {
            const d = document.querySelector('#tabMaint .maint-drawer').getBoundingClientRect();
            const b = document.getElementById('maintNextStepBtn'); const r = b.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            const own = hit === b || b.contains(hit);
            return { ok: own && d.left >= -0.5, why: `다음 단계 ${own ? '누를 수 있음' : '덮임 <' + (hit?.className || hit?.tagName)}, 서랍 왼쪽 ${d.left.toFixed(1)}` };
        });
    },
    async M2(page) {
        await go(page, 'tab5');
        return page.evaluate(() => {
            const mc = document.querySelector('.main-content'); const r = document.getElementById('meetPlace').getBoundingClientRect();
            const over = mc.scrollWidth - mc.clientWidth;
            return { ok: r.left >= 0 && r.right <= innerWidth && r.width >= 120 && over <= 1, why: `장소 칸 ${r.left.toFixed(0)}~${r.right.toFixed(0)}(폭 ${r.width.toFixed(0)}) · 본문 가로 넘침 ${over}` };
        });
    },
    async M3(page) {
        await go(page, 'tabMonthly');
        await page.waitForTimeout(500);
        return page.evaluate(() => {
            const w = [...document.getElementById('monthlyReportSummary').children].map((c) => Math.round(c.getBoundingClientRect().width));
            return { ok: w.length === 5 && Math.min(...w) >= 120, why: `카드 폭 ${w.join('/')}` };
        });
    },
    async M4(page) {
        const out = [];
        for (const tab of ['tab2', 'tabSafety', 'tab3', 'tab4', 'tabNotice', 'tab8', 'tab5', 'tabMonthly', 'tabDash']) {
            await go(page, tab);
            await page.evaluate(() => { const mc = document.querySelector('.main-content'); mc.scrollTop = mc.scrollHeight; });
            await page.waitForTimeout(400);
            out.push(await page.evaluate((tab) => {
                const btn = document.getElementById('scrollTopBtn').getBoundingClientRect();
                const pane = document.querySelector('.tab-pane.active');
                const hits = [...pane.querySelectorAll('button, select, input, textarea, a[href], summary, [data-action]')]
                    .filter((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }))
                    .filter((el) => { const r = el.getBoundingClientRect(); return r.width && r.height && r.left < btn.right && r.right > btn.left && r.top < btn.bottom && r.bottom > btn.top; })
                    .map((el) => (el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + el.className).slice(0, 40));
                return { tab, hits };
            }, tab));
        }
        const bad = out.filter((o) => o.hits.length);
        return { ok: !bad.length, why: bad.length ? bad.map((o) => `${o.tab}: ${o.hits.join(', ')}`).join(' / ') : '두 화면 끝 줄과 안 겹침' };
    },
    async M5(page) {
        await go(page, 'tab2');
        const top = await page.evaluate(() => {
            const mc = document.querySelector('.main-content'); mc.scrollTop = 0;
            const t = document.querySelector('#tab2 .record-dateheader'); t.scrollIntoView({ block: 'start' });
            return { top: t.getBoundingClientRect().top, bar: document.getElementById('appTopbar').getBoundingClientRect().bottom };
        });
        await go(page, 'tab4');
        await page.setViewportSize({ width: 375, height: 476 });   // 키보드가 화면을 줄이는 브라우저 근사
        await page.waitForTimeout(300);
        // ★scroll-padding 이 실제로 고치는 경우만 잰다 — '탭바에 반쯤 걸친 한 줄 칸'(11-16 실측):
        //   패딩이 없으면 크롬은 칸이 화면 안에 있다고 보고 스크롤하지 않아 탭바 밑에 남는다(기안 제목 430~471 그대로).
        //   패딩이 있으면 위로 올린다(→ 212~253). 화면 밖 멀리 있는 칸은 패딩과 상관없이 가운데로 오고(패딩 없이도 260),
        //   여러 줄 칸은 커서 줄만 보이게 맞춘다(지출 '비고' 353~426 그대로 — 커서는 보임). 둘 다 머테이션을 못 잡는다.
        const kb = await page.evaluate(() => {
            const el = document.querySelector('#tab4 input.doc-item-label');
            // 칸 위쪽을 탭바 위끝 + 14px 에 둔다(= innerHeight - 50). scrollTop 은 zoom 이전 단위라 화면 px 를 배율로 나눈다
            const mc = document.querySelector('.main-content');
            mc.scrollTop += (el.getBoundingClientRect().top - (innerHeight - 50)) / (mc.currentCSSZoom || 1);
            const before = el.getBoundingClientRect().top;
            el.focus();
            return { before, bottom: el.getBoundingClientRect().bottom, tab: document.querySelector('.m-tabbar').getBoundingClientRect().top };
        });
        const ok = top.top >= top.bar - 1 && kb.before > kb.tab && kb.before < 476 && kb.bottom <= kb.tab + 1;
        return { ok, why: `scrollIntoView 위 ${top.top.toFixed(0)}(상단바 끝 ${top.bar.toFixed(0)}) · 키보드 근사 항목명 칸(처음 위 ${kb.before.toFixed(0)}) 아래 ${kb.bottom.toFixed(0)}(탭바 위 ${kb.tab.toFixed(0)})` };
    },
};

async function runSet(browser, mut, sizes, names) {
    const srv = await serve(mut);
    const res = [];
    try {
        for (const size of sizes) for (const n of names) {
            const { page, close } = await open(browser, srv.port, size);
            try { res.push({ size, n, ...(await CHECKS[n](page)) }); }
            catch (e) { res.push({ size, n, ok: false, why: '실행 오류 ' + String(e).slice(0, 120) }); }
            finally { await close(); }
        }
    } finally { srv.server.close(); }
    return { res, hit: srv.hit() };
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!MUTATE) {
            const { res } = await runSet(browser, null, ['normal', 'large', 'xlarge'], Object.keys(CHECKS));
            for (const r of res) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.n} [${r.size}] ${r.why}`);
            const fail = res.filter((r) => !r.ok).length;
            console.log(fail ? `\n${fail}건 실패` : `\n전부 통과 (${res.length})`);
            if (fail) process.exitCode = 1;
            return;
        }
        let missed = 0;
        for (const m of MUTS) {
            const { res, hit } = await runSet(browser, m, ['large'], [m[4]]);
            if (!hit) { console.log(`★${m[0]}: 되돌릴 글자를 못 찾음 — MUTS 를 고칠 것`); missed++; continue; }
            const caught = res.some((r) => !r.ok);
            if (!caught) missed++;
            console.log(`${caught ? '잡힘' : '★놓침'} ${m[0]} → ${m[4]}: ${res.map((r) => r.why).join(' | ')}`);
        }
        console.log(`\n${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
        if (missed) process.exitCode = 1;
    } finally { await browser.close(); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
