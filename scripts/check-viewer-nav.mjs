/**
 * 사진 뷰어 좌우 넘기기(2-3) — 실제 브라우저에서 **등록된 data-action 을 눌러** 확인한다.
 *
 * 왜 렌더인가(§8-4): 함수가 있다는 것과 클릭이 거기까지 간다는 건 다르다. 핸들러만 부르면
 * main.js 배선(묶음 수집)이 빠져도 초록이 된다.
 *
 *   node scripts/check-viewer-nav.mjs            정상 검사
 *   node scripts/check-viewer-nav.mjs --mutate   묶음 수집을 끈 사본으로 검사(빨개져야 정상)
 *
 * 로그인·Firestore 가 필요 없다 — 뷰어와 dispatcher 는 로그인 전에도 떠 있다. 사진 묶음은 이 검사가 DOM 에 심는다.
 * ★확인 못 하는 것: 핀치 확대 중 스와이프 무시(visualViewport.scale 을 에뮬레이션할 수 없다) — 실기기로 볼 것.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const PUB = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'public');
const MUTATE = process.argv.includes('--mutate');
const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
// 머테이션: 묶음을 한 번도 못 찾게 만든다 → 늘 한 장만 열린다
const MUT_FROM = 'const many = imgs.length > 1;';
const MUT_TO = 'const many = false;';

const fails = [];
const ok = (name, cond, detail = '') => {
    console.log('  ' + (cond ? 'PASS' : 'FAIL') + '  ' + name + (detail ? ' — ' + detail : ''));
    if (!cond) fails.push(name);
};

function serve() {
    const server = createServer(async (req, res) => {
        try {
            const rel = normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^([/\\])+/, '');
            const file = join(PUB, rel || 'index.html');
            if (!file.startsWith(PUB)) { res.writeHead(403).end(); return; }
            let body = await readFile(file);
            if (MUTATE && file.endsWith(join('js', 'main.js'))) {
                const src = body.toString('utf8');
                if (!src.includes(MUT_FROM)) throw new Error('머테이션 대상 줄을 못 찾음 — MUT_FROM 을 고칠 것');
                body = Buffer.from(src.replace(MUT_FROM, MUT_TO), 'utf8');
            }
            res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
        } catch (e) { res.writeHead(e.code === 'ENOENT' ? 404 : 500).end(String(e.message)); }
    });
    return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port })));
}

// 사진 묶음 심기 — 화면들의 실제 모양 둘: 카드 안 평평한 목록 · 타일(.photo-wrap) 안 사진
const plant = (page) => page.evaluate(() => {
    const svg = (c, t) => 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#${c}"/><text x="40" y="55" font-size="40" text-anchor="middle" fill="#fff">${t}</text></svg>`);
    const box = document.createElement('div');
    box.id = 'navTest';
    box.style.cssText = 'position:fixed;left:0;top:0;z-index:9000;background:#fff;padding:8px';
    const card = (id, items, tiled) => `<div class="card" id="${id}"><div class="photo-preview">${items.map(([c, t]) =>
        tiled ? `<div class="photo-wrap"><img src="${svg(c, t)}" data-action="openImageViewer" width="60"></div>`
              : `<img src="${svg(c, t)}" data-action="openImageViewer" width="60">`).join('')}</div></div>`;
    box.innerHTML = card('cA', [['e11d48', 'A'], ['2563eb', 'B'], ['16a34a', 'C']], false)
        + card('cB', [['d97706', 'D'], ['7c3aed', 'E']], true)
        + card('cC', [['0f172a', 'F']], false);
    document.body.appendChild(box);
});
const shown = (page) => page.evaluate(() => {
    const m = document.getElementById('imageViewerModal');
    const src = document.getElementById('viewerImage').getAttribute('src') || '';
    const letter = (decodeURIComponent(src).match(/>([A-Z])<\/text>/) || [])[1] || '?';
    const vis = (id) => { const e = document.getElementById(id); return !!e && !e.hidden && getComputedStyle(e).display !== 'none'; };
    return { open: m.style.display === 'flex', letter, prev: vis('viewerPrev'), next: vis('viewerNext'),
        count: vis('viewerCount') ? document.getElementById('viewerCount').textContent : '' };
});
const clickImg = (page, card, i) => page.evaluate(([card, i]) => document.querySelectorAll(`#${card} img`)[i].click(), [card, i]);
const close = (page) => page.evaluate(() => document.getElementById('imageViewerModal').click());
const press = (page, id) => page.evaluate((id) => document.getElementById(id).click(), id);

async function main() {
    const { server, port } = await serve();
    const browser = await chromium.launch({ channel: 'msedge' });
    const errs = [];
    try {
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
        const page = await ctx.newPage();
        page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
        page.on('console', (m) => {
            if (m.type() !== 'error') return;
            const t = m.text();
            if (/listDemoSites|resolveSite|CORS|net::ERR_FAILED/.test(t)) return;   // 로그인 화면이 무작위 포트에서 부르는 함수 — 이 기능과 무관
            errs.push('console: ' + t);
        });
        await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'load' });
        await page.waitForTimeout(800);
        await plant(page);
        console.log(MUTATE ? '\n■ 머테이션 (묶음 수집 끔 — 넘기기 항목이 빨개져야 정상)' : '\n■ 사진 뷰어 좌우 넘기기');

        // ① 3장 묶음의 가운데를 누르면 그 사진부터, 양쪽 화살표·"2 / 3"
        await clickImg(page, 'cA', 1);
        let s = await shown(page);
        ok('① 누른 사진으로 열리고 2/3 · 양쪽 화살표', s.open && s.letter === 'B' && s.count === '2 / 3' && s.prev && s.next, JSON.stringify(s));

        // ② 다음 → 마지막, 다음 화살표 숨김
        await press(page, 'viewerNext');
        s = await shown(page);
        ok('② 다음 → C · 3/3 · 다음 화살표 숨김', s.letter === 'C' && s.count === '3 / 3' && s.prev && !s.next, JSON.stringify(s));
        // ⑧ 비교에 담기(compare.js)가 읽는 자리가 넘긴 사진을 가리킨다
        ok('⑧ 넘긴 뒤 viewerImage 가 넘긴 사진(비교에 담기가 읽는 값)', s.letter === 'C');

        // ③ 끝에서 → 는 그대로(돌지 않음) · ← 는 이전
        await page.keyboard.press('ArrowRight');
        s = await shown(page);
        ok('③ 끝에서 → 키는 이동 없음', s.letter === 'C', s.letter);
        await page.keyboard.press('ArrowLeft');
        s = await shown(page);
        ok('③ ← 키로 이전', s.letter === 'B' && s.count === '2 / 3', JSON.stringify(s));
        await close(page);

        // ④ 1장짜리 묶음 → 화살표·카운터 없음
        await clickImg(page, 'cC', 0);
        s = await shown(page);
        ok('④ 1장이면 화살표·카운터 없음', s.open && s.letter === 'F' && !s.prev && !s.next && !s.count, JSON.stringify(s));
        await close(page);

        // ⑤ 묶음 경계 — 타일(.photo-wrap) 구조에서도 자기 카드 2장만, 옆 카드 사진은 안 섞임
        await clickImg(page, 'cB', 0);
        s = await shown(page);
        ok('⑤ 타일 구조도 자기 묶음만(1/2)', s.letter === 'D' && s.count === '1 / 2' && !s.prev && s.next, JSON.stringify(s));
        await close(page);

        // ⑥ 인자 하나로 부르던 호출은 예전 그대로 한 장
        await page.evaluate(async () => { const d = await import('/js/utils/dom.js'); d.openImageViewer(document.querySelector('#cA img').getAttribute('src')); });
        s = await shown(page);
        ok('⑥ openImageViewer(src) 한 인자 호출은 한 장·화살표 없음', s.open && s.letter === 'A' && !s.prev && !s.next && !s.count, JSON.stringify(s));
        await close(page);

        // ⑦ 휴대폰 스와이프 — 왼쪽으로 밀면 다음
        await clickImg(page, 'cA', 0);
        const cdp = await ctx.newCDPSession(page);
        const b = await page.evaluate(() => { const r = document.getElementById('viewerImage').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
        const tp = (x) => [{ x, y: b.y, id: 1, radiusX: 10, radiusY: 10, force: 1 }];
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp(b.x + 80) });
        for (let k = 1; k <= 6; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp(b.x + 80 - k * 30) }); await page.waitForTimeout(20); }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.waitForTimeout(250);
        s = await shown(page);
        ok('⑦ 왼쪽으로 밀면 다음(A→B)', s.letter === 'B', JSON.stringify(s));
        ok('⑦ 밀어도 뷰어는 안 닫힘', s.open);

        ok('콘솔·페이지 오류 없음', errs.length === 0, errs.slice(0, 2).join(' | '));
    } finally {
        await browser.close();
        server.close();
    }

    if (MUTATE) {
        const caught = ['①', '②', '⑤', '⑦'].every((n) => fails.some((f) => f.startsWith(n)));
        console.log('\n' + (caught ? '머테이션 OK — 묶음 수집을 끄니 넘기기 항목(①②⑤⑦)이 빨개진다'
            : '★머테이션 실패 — 묶음 수집을 껐는데도 넘기기 항목이 통과한다. 검사가 헛돌고 있다'));
        process.exitCode = caught ? 0 : 1;
        return;
    }
    console.log('\n' + (fails.length ? 'FAIL ' + fails.length + '건: ' + fails.join(', ') : '전부 통과'));
    process.exitCode = fails.length ? 1 : 0;
}

await main();
