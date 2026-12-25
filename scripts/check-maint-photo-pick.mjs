/**
 * 보수 이력 — '이미 올린 사진에서 고르기'가 실제로 배열에 들어가는지 **렌더로** 검증한다.
 *
 * 왜 문자열 검사가 아닌가(§8-4): 소스에 함수가 있다는 건 배선됐다는 뜻이 아니다.
 * 진짜 브라우저에 앱을 태우고, 등록된 data-action 을 통해 클릭하고, 그 결과로
 * `state.currentMaintBeforePhotos` 가 어떻게 변했는지를 본다.
 *
 *   node scripts/check-maint-photo-pick.mjs             정상 검사
 *   node scripts/check-maint-photo-pick.mjs --mutate    중복 방지 가드를 걷어낸 사본으로 검사(빨개져야 정상)
 *
 * 검사 항목
 *   ① 고른 사진이 고른 **순서대로** `currentMaintBeforePhotos` 에 들어간다
 *   ② `uploadPhotosToStorage` 를 통과해도 URL 이 **그대로** 남는다 ← 이 안 전체가 서 있는 전제
 *   ③ 전/후에 **같은 URL 이 동시에** 들어가지 않는다(전=후 면 비교가 무의미)
 *   ④ 민원 사진도 후보에 뜬다 · 카톡 사진은 workLogs.workPhotos 로 들어오므로 같은 경로
 *   ⑤ 닫기로 나가면 아무것도 안 들어간다
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const PUB = join(ROOT, 'public');
const MUTATE = process.argv.includes('--mutate');
const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

// 머테이션: 후보에서 '이미 쓴 URL 빼기'를 걷어낸다. ③이 빨개져야 그 가드가 진짜 일하는 것이다.
const MUT_FROM = 'if (seen.has(url) || used.has(url)) return;';
const MUT_TO = 'if (seen.has(url)) return;';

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
            if (MUTATE && file.endsWith(join('features', 'dashboard.js'))) {
                const src = body.toString('utf8');
                if (!src.includes(MUT_FROM)) throw new Error('머테이션 대상 줄을 못 찾음 — 코드가 바뀌었으면 MUT_FROM 을 고칠 것');
                body = Buffer.from(src.replace(MUT_FROM, MUT_TO), 'utf8');
            }
            res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
            res.end(body);
        } catch (e) {
            res.writeHead(e.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(String(e.message));
        }
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

// 후보 사진의 출처를 가짜 Firestore 로 심는다 — 앱의 진짜 조회 경로(aptCol → orderBy → get)를 그대로 태운다.
const seedDb = (page) => page.evaluate(async () => {
    const fb = await import('/js/api/firebase.js');
    const store = await import('/js/store.js');
    const U = (n) => 'https://firebasestorage.example/photo' + n + '.jpg?alt=media&token=t' + n;
    const LOGS = [
        { _id: 'wl-1', date: '2026-09-08', workPhotos: [U(1), U(2)] },
        { _id: 'wl-2', date: '2026-08-30', workPhotos: [U(3)] },
        { _id: 'wl-3', date: '2026-08-20', workPhotos: [] },
    ];
    const snapOf = (arr) => ({ size: arr.length, empty: !arr.length, forEach: (cb) => arr.forEach((d) => cb({ id: d._id, data: () => d })) });
    const chain = (arr) => { const c = { where: () => c, orderBy: () => c, limit: () => c, get: async () => snapOf(arr), onSnapshot: (cb) => { cb(snapOf(arr)); return () => {}; } }; return c; };
    fb.db.collection = (top) => (top === 'apartments'
        ? { doc: () => ({ collection: (name) => chain(name === 'workLogs' ? LOGS : []), get: async () => ({ exists: true, data: () => ({}) }) }) }
        : chain([]));
    fb.setAptId('check-apt');
    store.state.complaintsData = [{ id: 'c1', date: '2026-09-01', photos: [U(4)] }];
    store.state.currentMaintBeforePhotos = [];
    store.state.currentMaintAfterPhotos = [];
    document.getElementById('loginScreen').style.display = 'none';
    document.getElementById('mainDashboard').style.display = 'flex';
    return [1, 2, 3, 4].map((n) => U(n));
});

const arrs = (page) => page.evaluate(async () => {
    const { state } = await import('/js/store.js');
    return { before: [...(state.currentMaintBeforePhotos || [])], after: [...(state.currentMaintAfterPhotos || [])] };
});
// 등록된 data-action 을 통해 연다 — 핸들러만 부르면 배선(main.js)이 빠져도 초록이 된다.
const openPicker = async (page, kind) => {
    await page.evaluate((k) => document.querySelector(`[data-action="openMaintPhotoPicker"][data-kind="${k}"]`).click(), kind);
    await page.waitForFunction(() => !document.querySelector('#maintPickGrid .maint-pick-empty'), null, { timeout: 8000 });
};
const cells = (page) => page.evaluate(() => [...document.querySelectorAll('#maintPickGrid .maint-pick-cell')]
    .map((el) => el.querySelector('img').getAttribute('src')));
const clickCell = (page, i) => page.evaluate((i) => document.querySelectorAll('#maintPickGrid .maint-pick-cell')[i].click(), i);
const confirm = (page) => page.evaluate(() => document.getElementById('maintPickOk').click());

async function main() {
    const { server, port } = await serve();
    const browser = await chromium.launch({ channel: 'msedge' });
    const errs = [];
    try {
        const page = await browser.newPage();
        page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
        // 심어 둔 가짜 사진 주소는 당연히 안 열린다 — 그 실패는 우리 코드의 오류가 아니다.
        page.on('console', (m) => {
            if (m.type() !== 'error') return;
            if ((m.location().url || '').includes('firebasestorage.example')) return;
            errs.push('console: ' + m.text());
        });
        await page.route(/cloudfunctions\.net/, (r) => r.fulfill({ json: {}, headers: { 'Access-Control-Allow-Origin': '*' } }));   // 로그인 화면의 데모 목록 — 운영 서버를 부르지 않는다
        await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'load' });
        const [u1, u2, u3, u4] = await seedDb(page);

        console.log(MUTATE ? '\n■ 머테이션 (가드 제거본 — ③이 빨개져야 정상)' : '\n■ 보수 이력 사진 고르기');

        // 버튼이 2단계 사진 영역 안에 있어야 소장이 찾는다(모달만 있고 문이 없으면 못 쓴다)
        const inStep2 = await page.evaluate(() => ['before', 'after'].every((k) =>
            !!document.querySelector(`#maintStep2 [data-action="openMaintPhotoPicker"][data-kind="${k}"]`)));
        ok('버튼이 2단계 사진 영역에 있다', inStep2);

        // ④ 후보 = 업무일지(카톡 포함) + 민원, 날짜 역순
        await openPicker(page, 'before');
        const cand = await cells(page);
        ok('④ 후보에 업무일지·민원 사진이 모인다', cand.length === 4 && cand.includes(u4),
            cand.length + '장' + (cand.includes(u4) ? ' · 민원 포함' : ' · ★민원 빠짐'));
        ok('④ 최신 날짜가 먼저', cand[0] === u1 || cand[0] === u2, cand[0] === u1 || cand[0] === u2 ? '9/8 먼저' : '순서 어긋남');

        // ① 고른 순서대로 들어간다
        await clickCell(page, 0);
        await clickCell(page, 2);
        await confirm(page);
        let a = await arrs(page);
        ok('① 고른 2장이 고른 순서로 들어간다', a.before.length === 2 && a.before[0] === cand[0] && a.before[1] === cand[2],
            JSON.stringify(a.before.map((u) => u.slice(-10))));
        ok('① 작업 후 배열은 건드리지 않는다', a.after.length === 0);

        // ⑤ 닫기로 나가면 아무것도 안 들어간다
        await openPicker(page, 'before');
        await clickCell(page, 0);
        await page.evaluate(() => document.querySelector('.maint-pick-x').click());
        const a2 = await arrs(page);
        ok('⑤ 닫기로 나가면 아무것도 안 들어간다', a2.before.length === 2, a2.before.length + '장');

        // ③ 전/후에 같은 URL 이 동시에 들어가지 않는다
        await openPicker(page, 'after');
        const cand2 = await cells(page);
        const overlap = cand2.filter((u) => a.before.includes(u));
        ok('③ 이미 쓴 사진은 후보에서 빠진다', overlap.length === 0, overlap.length ? '겹침 ' + overlap.length + '장' : '겹침 0');
        await clickCell(page, 0);
        await confirm(page);
        a = await arrs(page);
        const both = a.before.filter((u) => a.after.includes(u));
        ok('③ 전·후 배열에 같은 URL 이 없다', both.length === 0, both.length ? '★' + both.length + '장 겹침' : '겹침 0');

        // ② 저장 경로가 URL 을 그대로 통과시킨다 — 이 전제가 깨지면 안 전체가 무너진다
        const kept = await page.evaluate(async () => {
            const ph = await import('/js/features/photos.js');
            const { state } = await import('/js/store.js');
            const src = [...state.currentMaintBeforePhotos];
            const out = await ph.uploadPhotosToStorage(src, 'maintHistory/before');
            return { same: JSON.stringify(out) === JSON.stringify(src), out: out.length };
        });
        ok('② uploadPhotosToStorage 가 URL 을 그대로 통과시킨다', kept.same, kept.out + '개 반환');

        ok('콘솔·페이지 오류 없음', errs.length === 0, errs.slice(0, 2).join(' | '));
    } finally {
        await browser.close();
        server.close();
    }

    if (MUTATE) {
        // 가드를 걷었으면 ③이 무너져야 한다. 멀쩡히 통과하면 그 가드는 아무 일도 안 하고 있다는 뜻이다.
        const caught = fails.some((f) => f.startsWith('③'));
        console.log('\n' + (caught ? '머테이션 OK — 가드를 걷으니 ③이 빨개진다(가드가 실제로 일한다)'
            : '★머테이션 실패 — 가드를 걷었는데도 ③이 통과한다. 검사가 헛돌고 있다'));
        process.exitCode = caught ? 0 : 1;
        return;
    }
    console.log('\n' + (fails.length ? 'FAIL ' + fails.length + '건: ' + fails.join(', ') : '전부 통과'));
    process.exitCode = fails.length ? 1 : 0;
}

await main();
