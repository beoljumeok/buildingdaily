/**
 * 보수 이력 서랍 하단 버튼(이전·다음 단계·저장)에 글자 크기별로 **실제로 닿는지** — 2-21 (2026-09-14)
 *
 * 왜: `.main-content` 의 zoom(크게 1.13 · 아주 크게 1.25) 안에서 `position:fixed; height:100vh` 서랍은
 *   zoom배로 커져 맨 아래 버튼이 화면 밖으로 나간다. 8207a7e(08-26)가 기본 글자를 '크게'로 바꾼 뒤로
 *   글자를 안 바꾼 사용자는 보수 이력을 새로 저장할 수 없었다. styles.css 의 zoom 규칙 아래 두 줄이 막는다.
 * 왜 렌더인가(§8-4): CSS 가 소스에 있다는 것과 버튼을 누를 수 있다는 건 다르다. 실제 버튼으로 서랍을 열고
 *   1단계 → 2단계 → 3단계 → 저장 버튼까지 page.click 으로 간다(화면 밖이거나 가려지면 실패한다).
 *
 *   node scripts/check-maint-drawer-zoom.mjs            정상 검사
 *   node scripts/check-maint-drawer-zoom.mjs --mutate   그 두 줄을 뺀 사본으로 검사(크게·아주 크게가 빨개져야 정상)
 *
 * 로그인·Firestore 없음(scripts/lib/boot-fake-app.mjs). 아무것도 저장하지 않는다 — 저장 버튼은 trial 클릭만.
 * ★휴대폰 폭은 뺐다: 이 수정과 별개로 하단 탭바(nav.m-tabbar)가 서랍 버튼을 덮는다(운영 가이드 2-21).
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const PUB = join(ROOT, 'public');
const MUTATE = process.argv.includes('--mutate');
const require = createRequire(pathToFileURL(join(ROOT, 'package.json')).href);
const { chromium } = require('playwright-core');
const { bootApp } = await import(pathToFileURL(join(ROOT, 'scripts/lib/boot-fake-app.mjs')).href);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
// 머테이션: 서랍 보정 두 줄만 지운다(주석은 남겨도 무해)
const MUT = /^html\[data-fontsize="x?large"\]\s+#tabMaint \.maint-drawer \{[^}]*\}\r?\n/gm;

function serve() {
    const server = createServer(async (req, res) => {
        try {
            const rel = normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^([/\\])+/, '');
            const file = join(PUB, rel || 'index.html');
            if (!file.startsWith(PUB)) { res.writeHead(403).end(); return; }
            let body = await readFile(file);
            if (MUTATE && file.endsWith('styles.css')) {
                const src = body.toString('utf8');
                const n = (src.match(MUT) || []).length;
                if (n !== 2) throw new Error(`머테이션 대상 두 줄을 못 찾음(찾은 ${n}줄) — MUT 를 고칠 것`);
                body = Buffer.from(src.replace(MUT, ''), 'utf8');
            }
            res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
        } catch (e) { res.writeHead(e.code === 'ENOENT' ? 404 : 500).end(String(e.message)); }
    });
    return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port })));
}

// 글자 크기(null = 한 번도 안 고른 기본값 '크게') × PC 화면
const CASES = [
    { font: null, w: 1920, h: 947 }, { font: null, w: 1366, h: 657 },
    { font: 'xlarge', w: 1920, h: 947 }, { font: 'xlarge', w: 1366, h: 657 },
    { font: 'normal', w: 1366, h: 657 },
];

async function reach(browser, base, { font, w, h }) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    if (font) await ctx.addInitScript((f) => { try { localStorage.setItem('danjion_font_size', f); } catch (e) { /* 무시 */ } }, font);
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    let reached = '서랍 열기 전';
    try {
        await page.goto(base + '/index.html', { waitUntil: 'load' });
        await bootApp(page);
        await page.evaluate(async () => { (await import('/js/utils/dom.js')).changeTab('tabMaint', null); });
        await page.waitForTimeout(400);
        await page.click('[data-action="openMaintWizard"] >> visible=true', { timeout: 5000 });
        await page.waitForTimeout(600);   // 서랍 transition 0.32s
        // 가짜 데이터의 결재 완료 지출품의서가 띄우는 6초 안내 토스트가 버튼 자리를 덮는다 — 레이아웃만 본다
        await page.evaluate(() => { const c = document.getElementById('toastContainer'); if (c) c.innerHTML = ''; });
        reached = '1단계';
        await page.fill('#maintName', '[검사] 서랍 버튼');
        await page.evaluate(() => { document.getElementById('maintDate').value = '2026-09-14'; });
        await page.click('#maintNextStepBtn', { timeout: 2500 }); reached = '2단계';
        await page.click('#maintNextStepBtn', { timeout: 2500 }); reached = '3단계';
        await page.locator('#maintSubmitBtn').click({ trial: true, timeout: 2500 }); reached = '저장';
    } catch { /* 멈춘 단계가 답이다 */ }
    const fs = await page.evaluate(() => document.documentElement.dataset.fontsize || 'normal').catch(() => '?');
    await ctx.close();
    return { reached, fs, errs };
}

async function main() {
    const { server, port } = await serve();
    const browser = await chromium.launch({ channel: 'msedge' });
    const bad = [];
    try {
        console.log(MUTATE ? '\n■ 머테이션 (서랍 보정 두 줄 제거 — 크게·아주 크게가 빨개져야 정상)' : '\n■ 보수 이력 서랍 하단 버튼 — 글자 크기별 실제 클릭');
        for (const c of CASES) {
            const r = await reach(browser, `http://127.0.0.1:${port}`, c);
            const good = r.reached === '저장' && !r.errs.length;
            console.log(`  ${good ? 'PASS' : 'FAIL'}  글자 ${r.fs.padEnd(6)} ${c.w}×${c.h}  → ${r.reached}${r.errs.length ? ' · 페이지 오류 ' + r.errs[0] : ''}`);
            if (!good) bad.push({ ...c, fs: r.fs });
        }
    } finally {
        await browser.close();
        server.close();
    }
    if (MUTATE) {
        const zoomed = bad.filter((b) => b.fs !== 'normal').length;
        const normalBad = bad.some((b) => b.fs === 'normal');
        const caught = zoomed === CASES.filter((c) => c.font !== 'normal').length && !normalBad;
        console.log('\n' + (caught ? '머테이션 OK — 두 줄을 빼니 크게·아주 크게에서 저장까지 못 간다(보통은 그대로)'
            : '★머테이션 실패 — 두 줄을 뺐는데도 결과가 안 갈린다. 검사가 헛돌고 있다'));
        process.exitCode = caught ? 0 : 1;
        return;
    }
    console.log('\n' + (bad.length ? `FAIL ${bad.length}건` : '전부 통과'));
    process.exitCode = bad.length ? 1 : 0;
}

await main();
