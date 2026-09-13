/**
 * 전후 비교(compare.js) — 사용자 행동 → 저장 → 소비처(월별보고서) → 화면 → 인쇄를 **진짜 브라우저에서** 잰다.
 *
 * 왜 문자열 검사가 아닌가(§8-4): 저장 코드가 있다는 건 읽힌다는 뜻이 아니다 — 2026-09-08
 * records.photos 가 저장만 되고 아무 화면에도 안 떴다. 그래서 앱을 띄우고, 등록된 data-action 을
 * **실제 마우스로** 누르고(가려져 있으면 실패한다), 가짜 Firestore 에 남은 문서와 화면을 본다.
 *
 * ★가짜 Firestore 는 where 범위 조건과 현장별 경로를 **실제로 구현**한다. 무시하면 날짜 머테이션이 헛돈다 —
 *   월별보고서 2차 필터(startsWith)는 'YYYY-MM' 도 통과시키고, 실서버에서 그걸 거르는 건 1차 범위 쿼리뿐이다.
 *
 *   node scripts/check-compare.mjs            정상 검사(전부 PASS 여야 exit 0)
 *   node scripts/check-compare.mjs --mutate   머테이션마다 겨냥한 검사가 실제로 빨개지는지(전부 잡혀야 exit 0)
 *   node scripts/check-compare.mjs --shots <dir>   정상 검사 + 화면 PNG 저장(PC·모바일·보고서)
 *   TOKEN=$(gcloud auth print-access-token) node scripts/check-compare.mjs --live
 *       ↑ 실제 Firestore 한 사이클: demo-apt 의 실제 사진으로 앱이 만든 문서를 그대로 demo-apt 에 쓰고 →
 *         REST 로 모양 확인 → 월별보고서와 같은 범위 쿼리 → 돌아온 문서로 화면·인쇄 렌더 → 그 문서를 지운다.
 */
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const PUB = join(ROOT, 'public');
const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const argv = process.argv.slice(2);
const MUTATE = argv.includes('--mutate');
const LIVE = argv.includes('--live');
const SHOTS = argv.includes('--shots') ? argv[argv.indexOf('--shots') + 1] : '';
const APT = 'check-apt';

// ── 머테이션: [이름, 파일(public 기준), [[찾을 것, 바꿀 것], …], 빨개져야 할 검사 id 접두사] ──
//   요청된 4종(①격리 ②날짜 ③순서 ④쓰기만 되고 안 읽힘)과, 조사 중 찾은 함정 4개.
const MUTATIONS = [
    ['① 격리: aptCol 대신 최상위 컬렉션에 쓴다', 'js/features/compare.js',
        [["import { aptCol } from '../api/firebase.js';", "import { aptCol, db } from '../api/firebase.js';"],
         ["aptCol('comparisons').add(", "db.collection('comparisons').add("]], ['D1']],
    ['② 날짜: YYYY-MM 으로 저장한다', 'js/features/compare.js', [['date: getTodayStr(),', 'date: getTodayStr().slice(0, 7),']], ['D2']],
    ['② 날짜: UTC(toISOString)로 저장한다', 'js/features/compare.js', [['date: getTodayStr(),', 'date: new Date().toISOString().slice(0, 10),']], ['F']],
    ['③ 순서: 저장할 때 전·후를 뒤바꾼다', 'js/features/compare.js',
        [['before: cur.before,\n            after: cur.after,', 'before: cur.after,\n            after: cur.before,']], ['D1']],
    ['③ 순서: 둘째 장을 전으로 둔다', 'js/features/compare.js',
        [['openCompare({ before: first, after: src });', 'openCompare({ before: src, after: first });']], ['A4']],
    ['③ 순서: 보고서 화면이 전·후를 뒤바꿔 그린다', 'js/features/monthlyReport.js',
        [['src="${c.before}" alt="작업 전"', 'src="${c.after}" alt="작업 전"'], ['src="${c.after}" alt="작업 후"', 'src="${c.before}" alt="작업 후"']], ['D2']],
    ['③ 순서: 인쇄본이 전·후를 뒤바꿔 찍는다', 'js/features/monthlyReport.js',
        [['src="${escHtml(c.before)}" alt="작업 전"', 'src="${escHtml(c.after)}" alt="작업 전"'],
         ['src="${escHtml(c.after)}" alt="작업 후"', 'src="${escHtml(c.before)}" alt="작업 후"']], ['D3']],
    ['④ 안 읽힘: 월별보고서가 comparisons 를 조회하지 않는다', 'js/features/monthlyReport.js',
        [["            monthQuery('comparisons'),\n", '']], ['D2']],
    ['④ 안 읽힘: 조회는 하는데 화면에 안 그린다', 'js/features/monthlyReport.js', [['        renderCompareSection(comparisons);\n', '']], ['D2']],
    ['④ 안 읽힘: 인쇄본에 섹션을 안 넣는다', 'js/features/monthlyReport.js', [['${compareSection}\n', '']], ['D3']],
    ['④ 안 읽힘: 비교만 있는 달을 빈 달로 센다', 'js/features/monthlyReport.js', [[' + comparisons.length;', ';']], ['F2']],
    ['함정: 저장 전 사진(data:) 거르기를 뺀다', 'js/features/compare.js',
        [["    if (!isStored(src)) { uiToast('저장된 사진만 비교할 수 있어요. 먼저 저장해 주세요.', 'info'); return; }\n", '']], ['B2']],
    ['함정: contain 대신 cover(목록 썸네일 방식)', 'styles.css',
        [['.cmp-cell img { display: block; width: 100%; height: 100%; object-fit: contain; }', '.cmp-cell img { display: block; width: 100%; height: 100%; object-fit: cover; }']], ['E1']],
    ['함정: 세로 화면 위아래 규칙을 뺀다', 'styles.css', [['@media (orientation: portrait) { .cmp-grid { grid-template-columns: 1fr; } }', '']], ['E2']],
    ['함정: 비교 화면을 확인창(10000) 위로 올린다', 'styles.css', [['#compareModal { position: fixed; inset: 0; z-index: 9999;', '#compareModal { position: fixed; inset: 0; z-index: 10002;']], ['E4']],
];

let current = null;   // 지금 적용 중인 머테이션
function serve() {
    const server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://x');
            // 검사용 사진 — 크기를 아는 SVG. 가장자리 빨간 테두리: 네 변이 다 보이면 안 잘린 것이다
            if (url.pathname.startsWith('/__t/')) {
                const w = Number(url.searchParams.get('w')), h = Number(url.searchParams.get('h'));
                const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`
                    + `<rect width="${w}" height="${h}" fill="${url.searchParams.get('c') || '#64748b'}"/>`
                    + `<rect x="6" y="6" width="${w - 12}" height="${h - 12}" fill="none" stroke="#e11d48" stroke-width="12"/>`
                    + `<text x="50%" y="50%" font-family="sans-serif" font-size="${Math.round(Math.min(w, h) / 5)}" fill="#fff" text-anchor="middle" dominant-baseline="middle">${url.searchParams.get('t') || ''}</text></svg>`;
                res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }).end(svg);
                return;
            }
            const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
            const file = join(PUB, rel || 'index.html');
            if (!file.startsWith(PUB)) { res.writeHead(403).end(); return; }
            let body = await readFile(file);
            if (current && file.endsWith(join(...current[1].split('/')))) {
                let src = body.toString('utf8').replace(/\r\n/g, '\n');
                for (const [from, to] of current[2]) {
                    const n = src.split(from).length - 1;
                    if (n !== 1) throw new Error(`머테이션 대상이 ${n}번 나옴 — 코드가 바뀌었으면 MUTATIONS 를 고칠 것: ${from.slice(0, 60)}`);
                    src = src.replace(from, () => to);
                }
                body = Buffer.from(src, 'utf8');
            }
            res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
            res.end(body);
        } catch (e) {
            res.writeHead(e.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(String(e.message));
        }
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

// 가짜 Firestore — 경로별 버킷 · where(>=,<=,==) 실제 적용 · serverTimestamp 흉내.
//   seed = { 'apartments/check-apt/workLogs': [{ _id, ...data }], … }
const installFakeDb = (page, seed, aptId) => page.evaluate(async ({ seed, aptId }) => {
    const fb = await import('/js/api/firebase.js');
    const F = window.__fdb = { docs: new Map(), seq: 0 };
    const bucket = (p) => { if (!F.docs.has(p)) F.docs.set(p, new Map()); return F.docs.get(p); };
    for (const [p, arr] of Object.entries(seed)) for (const { _id, ...d } of arr) bucket(p).set(_id, d);
    const TS = { __ts: true };
    firebase.firestore.FieldValue.serverTimestamp = () => TS;
    const now = () => Date.now();
    const resolve = (d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v === TS ? { toMillis: now, _ms: now() } : v]));
    const col = (path) => {
        const q = (filters) => {
            const run = () => [...bucket(path).entries()]
                .filter(([, d]) => filters.every(([f, op, v]) => (op === '>=' ? d[f] >= v : op === '<=' ? d[f] <= v : op === '==' ? d[f] === v : true)))
                .map(([id, d]) => ({ id, exists: true, data: () => d }));
            const snap = () => { const docs = run(); return { docs, size: docs.length, empty: !docs.length, forEach: (cb) => docs.forEach(cb) }; };
            return { where: (f, op, v) => q([...filters, [f, op, v]]), orderBy: () => q(filters), limit: () => q(filters),
                startAfter: () => q(filters), get: async () => snap(), onSnapshot: (cb) => { cb(snap()); return () => {}; } };
        };
        return Object.assign(q([]), {
            add: async (d) => { const id = 'c' + (++F.seq); bucket(path).set(id, resolve(d)); return { id }; },
            doc: (id) => ({
                id,
                get: async () => ({ id, exists: bucket(path).has(id), data: () => bucket(path).get(id) }),
                set: async (d) => { bucket(path).set(id, resolve(d)); },
                update: async (d) => { bucket(path).set(id, { ...bucket(path).get(id), ...resolve(d) }); },
                delete: async () => { bucket(path).delete(id); },
                collection: (name) => col(`${path}/${id}/${name}`),
                onSnapshot: (cb) => { cb({ id, exists: bucket(path).has(id), data: () => bucket(path).get(id) }); return () => {}; },
            }),
        });
    };
    fb.db.collection = (name) => col(name);
    fb.setAptId(aptId);
    fb.setAptName('검사 현장');
    const { state } = await import('/js/store.js');
    state.currentUserRole = 'staff';
    // 소장 로그인 직후 모습 — admin-only 탭을 드러내고 로그인 화면을 걷는다(auth.js 가 하는 일)
    document.querySelectorAll('.admin-only').forEach((t) => { t.style.display = ''; });
    document.getElementById('loginScreen').style.display = 'none';
    document.getElementById('mainDashboard').style.display = 'flex';
    const lo = document.getElementById('loadingOverlay'); if (lo) lo.style.display = 'none';
}, { seed, aptId });

const dump = (page) => page.evaluate(() => Object.fromEntries([...window.__fdb.docs.entries()]
    .map(([p, m]) => [p, [...m.entries()].map(([id, d]) => ({ id, ...d, createdAt: d.createdAt ? 'ts' : d.createdAt }))])));
const pick = (page) => page.evaluate(async () => (await import('/js/store.js')).state.comparePick);
const toastHas = (page, t) => page.evaluate((t) => [...document.querySelectorAll('#toastContainer .toast')].some((x) => x.textContent.includes(t)), t);
const cmpSrc = (page) => page.evaluate(() => [document.getElementById('cmpBefore').getAttribute('src'), document.getElementById('cmpAfter').getAttribute('src')]);
const shown = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && !e.hidden && getComputedStyle(e).display !== 'none'; }, sel);
const kst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
// 뷰어를 특정 사진으로 연다(가드·날짜 검사용 — 화면 경로 자체는 A 가 실제 클릭으로 잰다)
const openViewer = (page, u) => page.evaluate((u) => {
    document.getElementById('viewerImage').setAttribute('src', u);
    document.getElementById('imageViewerModal').style.display = 'flex';
}, u);

// 비교 칸 측정: 방향 · contain · 칸 안에 다 들어가는가 · 크기
const measure = (page, scope) => page.evaluate(async (scope) => {
    const imgs = [...document.querySelectorAll(`${scope} .cmp-cell img`)];
    await Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; }))));
    return imgs.map((i) => {
        const c = i.parentElement.getBoundingClientRect(), b = i.getBoundingClientRect();
        const s = Math.min(b.width / i.naturalWidth, b.height / i.naturalHeight);
        return { fit: getComputedStyle(i).objectFit, nat: [i.naturalWidth, i.naturalHeight],
            cell: { x: c.left, y: c.top, w: c.width, h: c.height }, img: { x: b.left, y: b.top, w: b.width, h: b.height },
            showW: i.naturalWidth * s, showH: i.naturalHeight * s, label: i.nextElementSibling && i.nextElementSibling.textContent };
    });
}, scope);
const inside = (m) => m.img.x >= m.cell.x - 1 && m.img.y >= m.cell.y - 1 && m.img.x + m.img.w <= m.cell.x + m.cell.w + 1 && m.img.y + m.img.h <= m.cell.y + m.cell.h + 1;
const capturePrint = (page) => page.evaluate(() => {
    let out = '';
    window.open = () => ({ document: { write: (s) => { out += s; }, close() {} }, print() {}, set onload(f) {} });
    document.querySelector('[data-action="printMonthlyReport"]').click();
    return out;
});
const cmpTable = (printed) => (printed.split('<table class="cmp">')[1] || '').split('</table>')[0];
// 인쇄본은 URL 을 escHtml 로 넣는다 — 속성 안의 & 는 &amp; 가 맞다(브라우저가 되돌려 읽는다). 찾을 때도 그 꼴로.
const amp = (s) => s.replace(/&/g, '&amp;');

async function suite(browser, origin, P, { shots = '' } = {}) {
    const res = [];
    const ok = (id, name, cond, detail = '') => res.push({ id, name, pass: !!cond, detail });
    const today = kst();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    try {
        await page.goto(`${origin}/index.html`, { waitUntil: 'load' });
        await installFakeDb(page, {
            apartments: [{ _id: APT, name: '검사 현장' }],
            [`apartments/${APT}/workLogs`]: [{ _id: 'w1', date: today, content: '3층 복도 누수 보수', workPhotos: [P.log] }],
        }, APT);

        // ── A. 교차 화면: 민원(tab2 수정 폼) → 업무기록(tab3 모아보기) ──
        await page.evaluate(async ({ today, url }) => {
            const { state } = await import('/js/store.js');
            state.recordDate = today;
            state.complaintsData = [{ id: 'k1', date: today, status: '처리중', content: '3층 복도 천장 누수', photos: [url] }];
            (await import('/js/features/record.js')).renderRecordComplaintList();
        }, { today, url: P.comp });
        await page.locator('.sb6-item[data-tab="tab2"]').click();   // 실제 탭 이동
        await page.locator('.record-complaint-row[data-id="k1"]').click();   // 실제 민원 행 → editComplaint
        // ★민원 사진은 접힌 '태그 / 사진 / 처리 메모 (선택)' 안에 있다 — 소장도 이걸 펼쳐야 사진이 보인다
        await page.locator('#tab2 .record-complaint-more > summary').click();
        await page.locator('#complaintPreview img').first().click();
        const vSrc = await page.evaluate(() => [getComputedStyle(document.getElementById('imageViewerModal')).display, document.getElementById('viewerImage').getAttribute('src')]);
        ok('A1', '민원 행 → 수정 폼 사진 → 뷰어가 그 사진으로 열린다', vSrc[0] === 'flex' && vSrc[1] === P.comp, `${vSrc[0]} · ${vSrc[1] === P.comp ? '민원 사진' : String(vSrc[1]).slice(-20)}`);
        await page.locator('.viewer-compare').click();
        const a2 = { pick: await pick(page), toast: await toastHas(page, '첫 번째 사진을 담았습니다'),
            viewer: await page.evaluate(() => getComputedStyle(document.getElementById('imageViewerModal')).display), modal: await shown(page, '#compareModal') };
        ok('A2', '첫 장 담기 → 뷰어 닫힘 · 짧은 안내만 · 비교 화면은 아직', a2.pick === P.comp && a2.toast && a2.viewer === 'none' && !a2.modal,
            `담김=${a2.pick === P.comp} · 안내=${a2.toast} · 뷰어=${a2.viewer} · 비교화면=${a2.modal}`);
        await page.locator('#tab2 .hub-tab[data-tab="tab3"]').click();   // 실제 탭 이동(main.js changeTab 훅까지)
        // 로그인 때 걸리는 실제 구독(aptCol('workLogs').where 범위 → onSnapshot → renderLogsFiltered)을 가짜 DB 위에서 돌린다
        await page.evaluate(async () => (await import('/js/features/worklog.js')).loadLogs());
        const a3 = { tab3: await page.evaluate(() => document.getElementById('tab3').classList.contains('active')), pick: await pick(page) };
        ok('A3', '업무기록 화면으로 옮겨도 담아 둔 첫 장이 남아 있다', a3.tab3 && a3.pick === P.comp, `tab3=${a3.tab3} · 첫 장 유지=${a3.pick === P.comp}`);
        await page.locator(`#logWorkContainer img[src="${P.log}"]`).first().click();
        await page.locator('.viewer-compare').click();
        const a4 = { modal: await shown(page, '#compareModal'), src: await cmpSrc(page), pick: await pick(page) };
        ok('A4', '둘째 장 담기 → 곧바로 비교: 전=민원 사진 · 후=일지 사진', a4.modal && a4.src[0] === P.comp && a4.src[1] === P.log && a4.pick === null,
            a4.src.map((s) => (s === P.comp ? '민원' : s === P.log ? '일지' : String(s).slice(-12))).join(' → '));

        // ── C. 바꾸기 ──
        await page.locator('#compareModal [data-action="swapCompare"]').click();
        const c1 = await cmpSrc(page);
        await page.locator('#compareModal [data-action="swapCompare"]').click();
        const c2 = await cmpSrc(page);
        ok('C1', '↔ 바꾸기로 뒤집히고, 다시 누르면 돌아온다', c1[0] === P.log && c1[1] === P.comp && c2[0] === P.comp && c2[1] === P.log);

        // ── E1/E2. 화면 방향별 배치 · contain · 칸 안에 전부 · 크기 ──
        let m = await measure(page, '#compareModal');
        const e1 = m.length === 2 && m[1].cell.x > m[0].cell.x + m[0].cell.w - 1 && Math.abs(m[0].cell.y - m[1].cell.y) < 2
            && m.every((x) => x.fit === 'contain' && inside(x) && x.nat[0] > 0 && x.cell.w >= 1280 * 0.45 && x.cell.h >= 800 * 0.8);
        ok('E1', '가로 화면(1280×800): 좌우 · contain · 사진이 칸 안에 전부 · 칸이 화면 절반 이상', e1,
            m.map((x) => `${x.label}:${x.fit} 칸 ${Math.round(x.cell.w)}×${Math.round(x.cell.h)} → 사진 ${Math.round(x.showW)}×${Math.round(x.showH)}`).join(' | '));
        if (shots) await page.screenshot({ path: join(shots, 'compare-pc.png') });
        await page.setViewportSize({ width: 390, height: 844 });
        m = await measure(page, '#compareModal');
        const e2 = m.length === 2 && m[1].cell.y > m[0].cell.y + m[0].cell.h - 1 && Math.abs(m[0].cell.x - m[1].cell.x) < 2
            && m.every((x) => x.fit === 'contain' && inside(x) && x.cell.w >= 390 * 0.9 && x.cell.h >= 844 * 0.4);
        ok('E2', '세로 화면(390×844): 위아래 · contain · 사진이 칸 안에 전부', e2,
            m.map((x) => `${x.label}: 칸 ${Math.round(x.cell.w)}×${Math.round(x.cell.h)} → 사진 ${Math.round(x.showW)}×${Math.round(x.showH)}`).join(' | '));
        if (shots) await page.screenshot({ path: join(shots, 'compare-mobile.png') });
        await page.setViewportSize({ width: 1280, height: 800 });

        // ── D. 저장 → Firestore(가짜) → 월별보고서(실제 탭 진입) → 인쇄 ──
        await page.locator('#compareModal [data-action="saveCompare"]').click();
        await page.waitForFunction(() => !document.querySelector('#compareModal [data-action="deleteCompare"]').hidden, null, { timeout: 5000 }).catch(() => {});
        const db1 = await dump(page);
        const mine = db1[`apartments/${APT}/comparisons`] || [];
        const stray = Object.keys(db1).filter((p) => p.endsWith('comparisons') && p !== `apartments/${APT}/comparisons` && db1[p].length);
        const d = mine[0] || {};
        ok('D1', `저장 → apartments/${APT}/comparisons 에 1건 · 전=민원·후=일지 · date=KST · 다른 경로엔 없음`,
            mine.length === 1 && !stray.length && d.before === P.comp && d.after === P.log && d.date === today && d.createdAt === 'ts'
            && Object.keys(d).sort().join() === 'after,before,createdAt,date,id',
            mine.length ? `${d.before === P.comp ? '민원' : '?'}→${d.after === P.log ? '일지' : '?'} · date=${d.date} · 필드=${Object.keys(d).filter((k) => k !== 'id').sort()}`
                : `없음${stray.length ? ' · ★엉뚱한 경로: ' + stray : ''}`);
        const bar = await page.evaluate(() => ['swapCompare', 'saveCompare', 'deleteCompare'].map((a) => !document.querySelector(`#compareModal [data-action="${a}"]`).hidden));
        ok('D1b', '저장 뒤엔 [삭제]만 남는다(두 벌 저장·순서 어긋남 방지)', bar.join() === 'false,false,true', `바꾸기·저장·삭제 = ${bar}`);
        await page.locator('#compareModal [data-action="closeCompare"]').click();
        // 실제 경로: 사이드바 '문서·결재' → '월별 보고서' 탭 → onMonthlyReportTabEnter → loadMonthlyReport
        await page.locator('.sb6-item[data-tab="tab6"]').click();
        await page.locator('#tab6 .hub-tab[data-tab="tabMonthly"]').click();
        await page.waitForFunction(() => document.getElementById('monthlyReportCompareCount').textContent !== '', null, { timeout: 5000 }).catch(() => {});
        const rep = await page.evaluate(() => ({ shown: !document.getElementById('monthlyReportCompare').hidden,
            count: document.getElementById('monthlyReportCompareCount').textContent,
            cells: [...document.querySelectorAll('#monthlyReportCompareList .cmp-cell')].map((c) => [c.querySelector('img').getAttribute('src'), c.querySelector('figcaption').textContent]) }));
        ok('D2', '월별보고서 \'전후 비교\'에 1건 · 전=민원 · 후=일지', rep.shown && rep.count === '1건' && rep.cells.length === 2
            && rep.cells[0][0] === P.comp && rep.cells[0][1] === '전' && rep.cells[1][0] === P.log && rep.cells[1][1] === '후',
            `${rep.shown ? '보임' : '★숨음'} · ${rep.count || '(비어 있음)'} · ` + rep.cells.map(([s, l]) => `${l}=${s === P.comp ? '민원' : s === P.log ? '일지' : '?'}`).join(' '));
        m = await measure(page, '#monthlyReportCompareList');
        ok('E3', '보고서 칸: contain · 정사각 · 목록 썸네일(56·90)보다 훨씬 크다', m.length === 2 && m.every((x) => x.fit === 'contain' && inside(x) && x.cell.w > 200 && Math.abs(x.cell.w - x.cell.h) < 2),
            m.map((x) => `${x.fit} ${Math.round(x.cell.w)}×${Math.round(x.cell.h)}`).join(' | '));
        if (shots) { await page.locator('#monthlyReportCompare').scrollIntoViewIfNeeded(); await page.screenshot({ path: join(shots, 'report-section.png') }); }
        const printed = await capturePrint(page);
        const sec = cmpTable(printed);
        ok('D3', '인쇄본에 \'전후 비교\' · 전(민원)이 후(일지)보다 먼저 · contain', printed.includes('<h2>전후 비교') && sec.indexOf(amp(P.comp)) > -1 && sec.indexOf(amp(P.comp)) < sec.indexOf(amp(P.log))
            && /table\.cmp img \{[^}]*object-fit: contain/.test(printed), sec ? `섹션 ${sec.length}자` : '★섹션 없음');
        if (shots) await writeFile(join(shots, 'report-print.html'), printed);

        // 다른 현장으로 바꾸면 안 보인다(읽기 경로가 현장에 묶여 있는가)
        const iso = await page.evaluate(async (apt) => {
            const fb = await import('/js/api/firebase.js'); const mr = await import('/js/features/monthlyReport.js'); const { state } = await import('/js/store.js');
            fb.setAptId('other-apt'); await mr.loadMonthlyReport(state.reportMonth);
            const other = document.getElementById('monthlyReportCompare').hidden;
            fb.setAptId(apt); await mr.loadMonthlyReport(state.reportMonth);
            return { otherHidden: other, backShown: !document.getElementById('monthlyReportCompare').hidden };
        }, APT);
        ok('D4', '다른 현장으로 바꾸면 이 비교가 안 보이고, 돌아오면 보인다', iso.otherHidden && iso.backShown, JSON.stringify(iso));

        // 저장된 비교 열기 → 삭제(확인창이 비교 화면 위에 떠야 누를 수 있다)
        await page.locator('#monthlyReportCompareList .cmp-item').first().click();
        const sb = await page.evaluate(() => ['swapCompare', 'saveCompare', 'deleteCompare'].map((a) => !document.querySelector(`#compareModal [data-action="${a}"]`).hidden));
        await page.locator('#compareModal [data-action="deleteCompare"]').click();
        const top = await page.evaluate(() => { const b = document.getElementById('modalConfirm').getBoundingClientRect();
            const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return hit ? hit.id || hit.className || hit.tagName : 'null'; });
        ok('E4', '삭제 확인창이 비교 화면 위에 뜬다(가려지면 소장이 갇힌다)', top === 'modalConfirm', `그 자리의 요소: ${top}`);
        await page.locator('#modalConfirm').click({ timeout: 3000 }).catch(() => {});
        await page.waitForFunction(() => document.getElementById('monthlyReportCompare').hidden, null, { timeout: 5000 }).catch(() => {});
        const left = (await dump(page))[`apartments/${APT}/comparisons`] || [];
        ok('D5', '보고서에서 연 비교는 [삭제]만 · 삭제하면 문서가 사라지고 섹션이 숨는다', sb.join() === 'false,false,true' && left.length === 0
            && await page.evaluate(() => document.getElementById('monthlyReportCompare').hidden && document.getElementById('compareModal').hidden), `버튼=${sb} · 남은 문서 ${left.length}`);

        // ── B. 가드 ──
        await openViewer(page, P.log);
        await page.locator('.viewer-compare').click();
        await openViewer(page, P.log);
        await page.locator('.viewer-compare').click();
        ok('B1', '같은 사진을 두 번 담으면 비교가 열리지 않는다', !(await shown(page, '#compareModal')) && await toastHas(page, '이미 담은 사진'));
        await page.evaluate(async () => { (await import('/js/store.js')).state.comparePick = null; });
        await openViewer(page, 'data:image/png;base64,iVBORw0KGgo=');
        await page.locator('.viewer-compare').click();
        const b2 = await pick(page);
        ok('B2', '저장 전 사진(base64 data:)은 담기지 않는다 — Firestore 에 base64 가 박히지 않게', b2 === null && await toastHas(page, '저장된 사진만'), `담긴 값=${String(b2).slice(0, 24)}`);
    } catch (e) {
        ok('X', '검사 진행 중 예외', false, e.message.split('\n')[0]);
    } finally {
        ok('Z', '콘솔·페이지 오류 없음', errs.length === 0, errs.slice(0, 2).join(' | '));
        await ctx.close();
    }

    // ── F. 날짜 경계 — KST 10/1 08:30 (= UTC 9/30 23:30). UTC 로 날짜를 만들면 지난달 보고서로 샌다 ──
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'UTC' });
    const p2 = await ctx2.newPage();
    try {
        await p2.clock.setFixedTime(new Date('2026-09-30T23:30:00Z'));
        await p2.goto(`${origin}/index.html`, { waitUntil: 'load' });
        await installFakeDb(p2, { apartments: [{ _id: APT, name: '검사 현장' }] }, APT);
        for (const u of [P.comp, P.log]) { await openViewer(p2, u); await p2.locator('.viewer-compare').click(); }
        await p2.locator('#compareModal [data-action="saveCompare"]').click();
        await p2.waitForFunction(() => !document.querySelector('#compareModal [data-action="deleteCompare"]').hidden, null, { timeout: 5000 }).catch(() => {});
        const saved = ((await dump(p2))[`apartments/${APT}/comparisons`] || [])[0] || {};
        ok('F1', 'KST 10월 1일 오전 8:30 에 저장 → date 는 2026-10-01', saved.date === '2026-10-01', `date=${saved.date}`);
        await p2.locator('#compareModal [data-action="closeCompare"]').click();
        const oct = await p2.evaluate(async () => {
            const mr = await import('/js/features/monthlyReport.js');
            document.getElementById('tabMonthly').classList.add('active');
            await mr.loadMonthlyReport('2026-10');
            return { cmp: !document.getElementById('monthlyReportCompare').hidden, count: document.getElementById('monthlyReportCompareCount').textContent,
                area: getComputedStyle(document.getElementById('monthlyReportPrintArea')).display !== 'none',
                empty: getComputedStyle(document.getElementById('monthlyReportEmpty')).display === 'none' };
        });
        ok('F2', '10월 보고서에 나오고, 비교만 있는 달이어도 보고서가 숨지 않는다', oct.cmp && oct.count === '1건' && oct.area && oct.empty,
            `섹션=${oct.cmp} · ${oct.count || '(비어 있음)'} · 보고서 보임=${oct.area} · '기록 없음' 숨음=${oct.empty}`);
    } catch (e) {
        ok('F', '날짜 경계 검사 중 예외', false, e.message.split('\n')[0]);
    } finally { await ctx2.close(); }
    return res;
}

const photoSet = (origin) => ({
    comp: `${origin}/__t/comp.svg?w=900&h=1600&c=%23475569&t=BEFORE`,   // 세로(9:16) — 민원 사진 역할
    log: `${origin}/__t/log.svg?w=1600&h=1200&c=%230f766e&t=AFTER`,      // 가로(4:3) — 일지 사진 역할
});

function report(res) {
    for (const r of res) console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.id.padEnd(3)} ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
    return res.filter((r) => !r.pass);
}

async function main() {
    const { server, port } = await serve();
    const origin = `http://127.0.0.1:${port}`;
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (LIVE) { await live(browser, origin); return; }
        if (SHOTS) await mkdir(SHOTS, { recursive: true });
        console.log('\n■ 전후 비교 — 행동 → 저장 → 월별보고서 → 인쇄');
        const fails = report(await suite(browser, origin, photoSet(origin), { shots: SHOTS }));
        if (!MUTATE) {
            console.log('\n' + (fails.length ? `FAIL ${fails.length}건: ${fails.map((f) => f.id).join(', ')}` : '전부 통과'));
            process.exitCode = fails.length ? 1 : 0;
            return;
        }
        if (fails.length) { console.log('\n★기준선이 빨갛다 — 머테이션을 돌려도 의미가 없다'); process.exitCode = 1; return; }
        console.log('\n■ 머테이션 — 각각 겨냥한 검사가 빨개져야 한다(안 빨개지면 그 검사는 헛돈다)');
        let missed = 0;
        for (const mu of MUTATIONS) {
            current = mu;
            const res = await suite(browser, origin, photoSet(origin));
            const red = res.filter((r) => !r.pass).map((r) => r.id);
            const hit = red.some((id) => mu[3].some((p) => id.startsWith(p)));
            if (!hit) missed++;
            console.log(`  ${hit ? 'RED  ' : '★초록'}  ${mu[0]}  ← 빨개진 검사: ${red.join(', ') || '없음'}${hit ? '' : `  (겨냥: ${mu[3].join(',')})`}`);
        }
        current = null;
        console.log('\n' + (missed ? `★${missed}건이 안 잡힌다` : `머테이션 ${MUTATIONS.length}종 전부 겨냥한 검사에서 잡힌다`));
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
        server.close();
    }
}

// ── 실제 Firestore 한 사이클 ──
const PROJECT = 'buildingdaily-app';
const LIVE_APT = 'demo-apt';
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
async function live(browser, origin) {
    const TOKEN = process.env.TOKEN;
    if (!TOKEN) { console.error('TOKEN 없음 — TOKEN=$(gcloud auth print-access-token) 로 실행'); process.exitCode = 2; return; }
    const H = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
    const call = async (url, opt = {}) => { const r = await fetch(url, { ...opt, headers: H, signal: AbortSignal.timeout(20000) }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
    const res = [];
    const ok = (id, name, cond, detail = '') => res.push({ id, name, pass: !!cond, detail });
    const docId = `zz-check-${Date.now()}`;
    const docName = `projects/${PROJECT}/databases/(default)/documents/apartments/${LIVE_APT}/comparisons/${docId}`;
    let wrote = false;
    try {
        // 0) 실제 사진 두 장 — demo-apt 업무일지의 workPhotos (읽기만)
        const logs = await call(`${FS}/apartments/${LIVE_APT}/workLogs?pageSize=100`);
        const urls = [...new Set((logs.json.documents || []).flatMap((d) => ((d.fields && d.fields.workPhotos && d.fields.workPhotos.arrayValue.values) || []).map((v) => v.stringValue)).filter(Boolean))];
        if (urls.length < 2) throw new Error(`demo-apt 에 사진이 ${urls.length}장뿐이라 비교를 못 만든다`);
        const P = { comp: urls[0], log: urls[1] };
        console.log(`\n■ 실제 Firestore 한 사이클 — ${LIVE_APT} · 실제 사진 2장`);

        // 1) 앱이 만드는 문서를 그대로 얻는다 — 실제 브라우저에서 담기 두 번 → 저장(가짜 DB 가 받은 payload)
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await ctx.newPage();
        await page.goto(`${origin}/index.html`, { waitUntil: 'load' });
        await installFakeDb(page, { apartments: [{ _id: LIVE_APT, name: '데모' }] }, LIVE_APT);
        for (const u of [P.comp, P.log]) { await openViewer(page, u); await page.locator('.viewer-compare').click(); }
        await page.locator('#compareModal [data-action="saveCompare"]').click();
        await page.waitForFunction(() => !document.querySelector('#compareModal [data-action="deleteCompare"]').hidden, null, { timeout: 5000 });
        const appDoc = (await dump(page))[`apartments/${LIVE_APT}/comparisons`][0];
        ok('L1', '앱이 만든 문서 모양 = { before, after, date, createdAt }', Object.keys(appDoc).filter((k) => k !== 'id').sort().join() === 'after,before,createdAt,date',
            `date=${appDoc.date} · 필드=${Object.keys(appDoc).filter((k) => k !== 'id').sort()}`);

        // 2) 그 문서를 실제 Firestore 에 쓴다 — createdAt 은 serverTimestamp 와 같은 REQUEST_TIME 변환
        const w = await call(`${FS}:commit`, { method: 'POST', body: JSON.stringify({ writes: [{
            update: { name: docName, fields: { before: { stringValue: appDoc.before }, after: { stringValue: appDoc.after }, date: { stringValue: appDoc.date } } },
            updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
            currentDocument: { exists: false },
        }] }) });
        wrote = w.status === 200;
        ok('L2', `실제 Firestore 쓰기 → apartments/${LIVE_APT}/comparisons/${docId}`, wrote, `HTTP ${w.status}${wrote ? '' : ' ' + JSON.stringify(w.json).slice(0, 120)}`);

        // 3) 다시 읽어 저장된 모양 확인 — 문자열 셋 + 서버 타임스탬프
        const g = await call(`${FS}/apartments/${LIVE_APT}/comparisons/${docId}`);
        const f = g.json.fields || {};
        ok('L3', '다시 읽은 실물: before·after·date 는 stringValue · createdAt 은 timestampValue', g.status === 200 && f.before && f.before.stringValue === P.comp
            && f.after && f.after.stringValue === P.log && /^\d{4}-\d{2}-\d{2}$/.test((f.date && f.date.stringValue) || '') && !!(f.createdAt && f.createdAt.timestampValue),
            `date=${f.date && f.date.stringValue} · createdAt=${f.createdAt && f.createdAt.timestampValue}`);

        // 4) 월별보고서와 같은 쿼리 — date >= 'YYYY-MM-01' AND date <= 'YYYY-MM-31'
        //    ★parent 는 body 가 아니라 URL 경로에 둔다(§8-4 — body 에 두면 하위 컬렉션이 조용히 0건)
        const month = appDoc.date.slice(0, 7);
        const q = (apt) => call(`${FS}/apartments/${apt}:runQuery`, { method: 'POST', body: JSON.stringify({ structuredQuery: {
            from: [{ collectionId: 'comparisons' }],
            where: { compositeFilter: { op: 'AND', filters: [
                { fieldFilter: { field: { fieldPath: 'date' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: `${month}-01` } } },
                { fieldFilter: { field: { fieldPath: 'date' }, op: 'LESS_THAN_OR_EQUAL', value: { stringValue: `${month}-31` } } }] } } } }) });
        const hits = ((await q(LIVE_APT)).json || []).filter((r) => r.document).map((r) => r.document);
        const mineHit = hits.find((x) => x.name === docName);
        ok('L4', `월별보고서와 같은 범위 쿼리(${month}-01 ~ ${month}-31)가 이 문서를 돌려준다`, !!mineHit, `${hits.length}건 중 ${mineHit ? '있음' : '★없음'}`);
        const otherHits = ((await q('sample-site-1')).json || []).filter((r) => r.document && r.document.name === docName);
        ok('L5', '다른 현장(sample-site-1) 경로의 같은 쿼리에는 안 나온다', otherHits.length === 0);

        // 5) 돌아온 실물을 그대로 앱에 먹여 화면·인쇄 렌더
        await page.evaluate(({ id, b, a, dt, ts, apt }) => {
            const t = Date.parse(ts);
            window.__fdb.docs.set(`apartments/${apt}/comparisons`, new Map([[id, { before: b, after: a, date: dt, createdAt: { toMillis: () => t } }]]));
        }, { id: docId, b: mineHit.fields.before.stringValue, a: mineHit.fields.after.stringValue, dt: mineHit.fields.date.stringValue,
            ts: mineHit.fields.createdAt.timestampValue, apt: LIVE_APT });
        await page.locator('#compareModal [data-action="closeCompare"]').click();
        await page.evaluate(async () => { document.getElementById('tabMonthly').classList.add('active'); });
        await page.evaluate(async (mo) => (await import('/js/features/monthlyReport.js')).loadMonthlyReport(mo), month);
        const m = await measure(page, '#monthlyReportCompareList');
        const srcs = await page.evaluate(() => [...document.querySelectorAll('#monthlyReportCompareList img')].map((i) => i.getAttribute('src')));
        ok('L6', '그 실물로 월별보고서 화면: 전=첫 사진 · 후=둘째 사진 · 실제 사진이 디코딩되고 contain',
            m.length === 2 && m.every((x) => x.nat[0] > 0 && x.fit === 'contain' && inside(x)) && m[0].label === '전' && srcs.join() === [P.comp, P.log].join(),
            m.map((x) => `${x.label} 원본 ${x.nat.join('×')} → ${Math.round(x.showW)}×${Math.round(x.showH)}`).join(' | '));
        const sec = cmpTable(await capturePrint(page));
        ok('L7', '그 실물로 인쇄본: 전후 비교 섹션 · 전이 먼저', sec.indexOf(amp(P.comp)) > -1 && sec.indexOf(amp(P.comp)) < sec.indexOf(amp(P.log)), sec ? `섹션 ${sec.length}자` : '★없음');
        await ctx.close();
    } catch (e) {
        ok('LX', '실제 사이클 중 예외', false, e.message.split('\n')[0]);
    } finally {
        // 6) 검사 문서는 반드시 지운다 — demo-apt 보고서에 검사 흔적을 남기지 않는다
        if (wrote) {
            const del = await call(`${FS}/apartments/${LIVE_APT}/comparisons/${docId}`, { method: 'DELETE' });
            const after = await call(`${FS}/apartments/${LIVE_APT}/comparisons/${docId}`);
            ok('L8', '검사 문서를 지웠고 다시 읽으면 없다', del.status === 200 && after.status === 404, `DELETE ${del.status} · 다시 GET ${after.status}`);
        }
    }
    const fails = report(res);
    console.log('\n' + (fails.length ? `FAIL ${fails.length}건: ${fails.map((x) => x.id).join(', ')}` : '실제 Firestore 한 사이클 통과'));
    process.exitCode = fails.length ? 1 : 0;
}

await main();
