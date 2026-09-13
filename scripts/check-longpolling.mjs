/**
 * Firestore 전송 방식이 실제로 롱폴링으로 고정되는지 — 실행해서 확인한다.
 *
 * ★소스에 `db.settings({experimentalForceLongPolling:true})` 가 적혀 있다는 것과
 *   런타임에 그 설정이 실제로 걸렸다는 건 다른 문제다(§8-4). settings() 는 첫 작업 뒤에
 *   부르면 조용히 무시되거나 던진다. 그래서 브라우저에 실제 모듈을 태우고 SDK 내부 설정을 읽는다.
 *   로그인은 필요 없다 — 이 호출은 모듈 로드 시점, 인증 전에 실행된다.
 *
 *   node scripts/check-longpolling.mjs            정상 검사
 *   node scripts/check-longpolling.mjs --mutate   그 줄을 지운 사본으로 검사(빨개져야 정상)
 */
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'public');
const MUTATE = process.argv.includes('--mutate');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

// 머테이션: 가드를 원래의 한 줄로 되돌린 채로 서빙한다(파일은 건드리지 않는다).
const MUT_FROM = 'db.settings({ experimentalForceLongPolling: true });';
const MUT_TO = 'void 0;';   // 설정만 사라지고 구문은 멀쩡해야 ①을 제대로 가른다

const server = createServer(async (req, res) => {
    try {
        const parts = decodeURIComponent(req.url.split('?')[0]).split('/').filter((x) => x && x !== '..');
        const file = parts.length ? join(ROOT, ...parts) : join(ROOT, 'index.html');
        if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
        let body = await readFile(file);
        if (MUTATE && file.endsWith(join('api', 'firebase.js'))) body = Buffer.from(String(body).replace(MUT_FROM, MUT_TO));
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
    } catch { res.writeHead(404).end(); }
});


async function main() {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    const browser = await chromium.launch({ channel: 'msedge' });
    const page = await browser.newPage();
    await page.goto(base + '/index.html', { waitUntil: 'load', timeout: 120000 });
    await page.waitForTimeout(2500);

    const s = await page.evaluate(() => {
        try {
            const x = firebase.firestore()._delegate._settings;
            return { force: x.experimentalForceLongPolling, auto: x.experimentalAutoDetectLongPolling };
        } catch (e) { return { err: String(e).slice(0, 120) }; }
    });
    // 던진 예외가 없어야 한다 — settings() 를 늦게 부르면 SDK 가 던지고, 그러면 앱 부팅이 깨진다
    const errs = [];
    page.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
    await page.reload({ waitUntil: 'load', timeout: 120000 });
    await page.waitForTimeout(2000);

    const checks = [
        ['① experimentalForceLongPolling 이 런타임에 true', s.force === true],
        ['② 설정 읽기에 오류 없음', !s.err],
        ['③ 새로고침에도 페이지 예외 없음(settings 호출 시점이 안전)', errs.length === 0],
    ];
    console.log('  읽은 설정: ' + JSON.stringify(s));
    if (errs.length) console.log('  페이지 오류: ' + JSON.stringify(errs.slice(0, 3)));
    let bad = 0;
    for (const [n, ok] of checks) { console.log('  ' + (ok ? 'PASS' : '★FAIL') + '  ' + n); if (!ok) bad++; }
    console.log('');
    console.log('  ' + (bad ? '★' + bad + '건 실패' : '전부 통과') + (MUTATE ? '  (머테이션 모드 — 여기서 실패가 나야 검사가 살아 있는 것)' : ''));
    process.exitCode = MUTATE ? (bad ? 0 : 1) : (bad ? 1 : 0);
    await browser.close();
    server.close();
}
main().catch((e) => { console.error('EXCEPTION: ' + e.message); process.exitCode = 1; server.close(); });
