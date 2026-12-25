// 실제 Edge 서비스 워커와 Cache Storage를 로컬 HTTP로 검사한다.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const baseline = process.argv.includes('--baseline'); // 이전 sw.js를 띄운 상태에서만 재현에 사용한다.
const goodScript = '/js/utils/date.js?v=17';
const goodCss = '/styles.css?v=46';
const missing = '/js/missing.js';
let disconnected = false;
let cssStatus = 200;
const server = createServer(async (req, res) => {
    if (disconnected) { req.socket.destroy(); return; }
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/__test') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>서비스 워커 검사</title>');
    if (path === missing || path === '/js/broken.js') {
        return res.writeHead(path === missing ? 404 : 500, { 'Content-Type': 'text/javascript' }).end('/* server error */');
    }
    if (path === '/styles.css' && cssStatus !== 200) return res.writeHead(cssStatus).end('missing stylesheet');
    if (path === '/api/profile' || path === '/config.js') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"local":true}');
    if (path === '/js/redirect.js') return res.writeHead(302, { Location: goodScript }).end();

    const file = path === '/' ? '/index.html' : path;
    const type = { html: 'text/html', css: 'text/css', json: 'application/json', js: 'text/javascript' }[file.split('.').at(-1)];
    const policy = req.url.endsWith('?v=901') ? 'no-store' : req.url.endsWith('?v=902') ? 'private, max-age=60' : 'no-cache, must-revalidate';
    try {
        const body = await readFile(new URL('../public' + file, import.meta.url));
        res.writeHead(200, { 'Content-Type': type || 'application/octet-stream', 'Cache-Control': policy, 'Access-Control-Allow-Origin': '*' }).end(body);
    } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
    browser = await chromium.launch({ channel: 'msedge' });
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    const page = await context.newPage();
    await page.goto(origin + '/__test');
    if (!baseline) {
        await page.evaluate(async () => {
            const old = await caches.open('sample-v2');
            await old.put('/js/old-error.js', new Response('old 404', { status: 404 }));
            await caches.open('other-app-cache');
        });
    }
    await page.evaluate(() => navigator.serviceWorker.register('/sw.js').then(() => true));
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const get = (url, options) => page.evaluate(async ([url, options]) => {
        try {
            const response = await fetch(url, options);
            return { status: response.status, body: await response.text() };
        } catch { return { status: 'offline' }; }
    }, [url, options]);
    const cacheStatus = url => page.evaluate(async url => (await caches.match(url))?.status ?? null, url);
    const missingResponse = page.waitForResponse(response => response.url() === origin + missing);
    assert.equal((await get(missing)).status, 404);
    assert.ok((await missingResponse).fromServiceWorker(), '서비스 워커가 요청을 제어하는 브라우저에서 검사해야 합니다.');
    if (baseline) {
        await page.waitForFunction(async url => (await caches.match(url))?.status === 404, missing);
        console.log('REPRO 실제 Edge Cache Storage에 404 저장 확인');
    } else {
        assert.deepEqual(await page.evaluate(() => caches.keys()).then(keys => keys.sort()), ['other-app-cache', 'sample-v3']);
        assert.equal(await cacheStatus('/js/old-error.js'), null);
        const ignore = [
            ['/js/broken.js', 500], ['/hq.css?v=901', 200], ['/hq.css?v=902', 200],
            ['/api/profile', 200], ['/js/redirect.js', 200],
        ];
        for (const [url, status] of ignore) assert.equal((await get(url)).status, status, url);
        const css = await get(goodCss);
        assert.equal(css.status, 200);
        assert.equal((await get(goodScript)).status, 200);
        const config = await get('/config.js');   // 12-15 부터 담는다 — 빠지면 오프라인에서 앱이 켜지다 멈춘다
        await page.waitForFunction(async urls => (await Promise.all(urls.map(url => caches.match(url))))
            .every(response => response?.status === 200), [goodCss, goodScript, '/config.js']);
        for (const url of [missing, ...ignore.map(([url]) => url)]) {
            assert.equal(await cacheStatus(url), null, url + ' 응답이 캐시에 남았습니다.');
        }
        cssStatus = 404;
        assert.equal((await get(goodCss)).status, 404);
        assert.equal(await cacheStatus(goodCss), 200, '온라인 404가 정상 캐시를 덮었습니다.');
        console.log('PASS 404·500·비공개 응답 캐시 제외 · 온라인 404 뒤 기존 정상본 유지 · 옛 캐시 제거');

        await context.setOffline(true);
        disconnected = true;
        assert.equal(await page.evaluate(() => navigator.onLine), false);
        assert.equal((await get(missing)).status, 'offline');
        assert.deepEqual(await get(goodCss), css);
        assert.deepEqual(await get('/config.js'), config);
        assert.equal(await page.evaluate(async url => typeof (await import(url)).getTodayStr, goodScript), 'function');
        const home = await page.goto(origin + '/');
        assert.equal(home.status(), 200);
        assert.ok(home.fromServiceWorker());
        await page.locator('#loginScreen').waitFor({ state: 'visible' });
        console.log('PASS 오프라인에서 기존 CSS·JS 모듈과 실제 앱 첫 화면 HTML 열림 · 404 파일은 열리지 않음');
    }
} finally {
    await browser?.close();
    server.close();
}
