// 건물데일리 10-09 통합 — 실제 앱 화면을 가짜 Firebase(메모리)로 띄워 끝까지 눌러 본다. 운영 Firebase 에 연결하지 않는다.
//   node scripts/check-workflow-e2e.mjs [캡처폴더]      (기본 scratch/workflow-e2e/)
// 재는 것
//   A 부팅은 진짜 경로(onAuthStateChanged → auth.js enterApp)로. 본사 없는 현장은 hqMessages 호출 0 · 본사 상자 0
//   B 공문 본문: 엑셀 붙여넣기(실제 Excel 16 클립보드 표본) → 표 · 칸 고치기 · 고른 행 아래 추가 · 사진 · 설명 · 미리보기
//   C 임시저장 → 저장본(본문 사진은 docBody 폴더 · docPhotos 0 · HTML 에 data: 없음)
//   D 결재함 열람(정제기 통과 후 표·사진) → 이어서 작성(다시 열기)
//   E 상신 → 승인 → 승인 문서 수정 → 사진은 다시 안 올라감
//   F 인쇄 — printApproval 이 새 창에 쓰는 문서 그대로 Edge 인쇄 엔진 PDF(A4)
//   G 지출: 엑셀 붙여넣기 → 그림 첨부 · 제목칸 붙여넣기는 가로채지 않음
//   H 달력: 달 넘긴 뒤 안내문 날짜 = 저장 날짜
//   I 설비 프로필: 공단 동기화 현장 승강기 입력 없음 · 기한 변경 시 옛 일정 정리 · 완료 일정 보존
//   J 휴대폰 폭: '기록한 날' 달력 표시 · 입력칸 16px
//   K 본사 소속 현장(hqInboxAt): hqMessages 호출 · 본사 상자 · 기한 날짜 dateKo
//   M 업무지시 마무리(11-18): 기한 지난 지시 '기한 지남'(화면 계산) · 본사 확인 뒤 현장 상세 '본사 확인'
//   N 완료 시 제출(12-03): 내 일지 줄을 체크해 회신 → 서버가 줄 글자·사진 수를 문서에서 읽어 저장
//   L 회사 기준: 공지 30건 뒤여도 오늘·공지 목록에서 열기 · 받은 최근 판 하나 · 질문과 읽음 유지
// ★날짜는 실행일 기준 상대값(정오 고정 · §8-11). 표시 데이터는 전부 예시 — 실사용 현장 내용 없음.
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve, relative, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { handlers, fixtureData, fixtureTokens } from './check-building-workflow.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const ROOT = fileURLToPath(new URL('../public/', import.meta.url));
const FIX = fileURLToPath(new URL('./fixtures/', import.meta.url));
const OUT = resolve(process.argv[2] || fileURLToPath(new URL('../scratch/workflow-e2e/', import.meta.url)));
const PORT = 5621;
const _noon = new Date(); _noon.setHours(12, 0, 0, 0);
const day = n => new Date(_noon.getTime() + n * 864e5).toLocaleDateString('sv-SE');

// ── 가짜 Firebase compat (메모리 저장소 · where/orderBy/limit/onSnapshot/batch/transaction · Storage · Auth) ──
const FAKE = String.raw`(() => {
  const store = new Map(), watchers = new Set(); let seq = 0;
  const uid = () => 'e2e' + (++seq).toString(36);
  const ts = ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: 0, toDate: () => new Date(ms), toMillis: () => ms });
  const S = '__fv';
  const FieldValue = { serverTimestamp: () => ({ [S]: 'ts' }), delete: () => ({ [S]: 'del' }), increment: n => ({ [S]: 'inc', n }), arrayUnion: (...v) => ({ [S]: 'union', v }) };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const apply = (prev, data, merge) => { const out = merge ? { ...(prev || {}) } : {};
    for (const [k, v] of Object.entries(data)) { const t = v && v[S];
      if (t === 'del') delete out[k]; else if (t === 'ts') out[k] = ts(Date.now()); else if (t === 'inc') out[k] = (Number(out[k]) || 0) + v.n;
      else if (t === 'union') out[k] = [...(out[k] || []), ...v.v.filter(x => !(out[k] || []).some(y => same(x, y)))]; else out[k] = v; }
    return out; };
  const notify = () => queueMicrotask(() => watchers.forEach(w => w()));
  const write = (path, data, merge) => { store.set(path, apply(store.get(path), data, merge)); notify(); };
  const val = v => v && typeof v.toMillis === 'function' ? v.toMillis() : v;
  const cmp = (a, b) => { a = val(a); b = val(b); return a < b ? -1 : a > b ? 1 : 0; };
  const OPS = { '==': (a, b) => cmp(a, b) === 0, '!=': (a, b) => a !== undefined && cmp(a, b) !== 0, '<': (a, b) => cmp(a, b) < 0, '<=': (a, b) => cmp(a, b) <= 0,
    '>': (a, b) => cmp(a, b) > 0, '>=': (a, b) => cmp(a, b) >= 0, 'in': (a, b) => b.some(x => cmp(a, x) === 0), 'array-contains': (a, b) => Array.isArray(a) && a.includes(b) };
  const snapOf = path => { const d = store.get(path); return { id: path.split('/').pop(), exists: d !== undefined, data: () => d && { ...d }, get: k => d?.[k], ref: docRef(path) }; };
  function query(path, q = { where: [], order: [], limit: 0 }) {
    const run = () => { let docs = [...store.keys()].filter(k => k.startsWith(path + '/') && !k.slice(path.length + 1).includes('/')).map(snapOf);
      for (const [f, op, v] of q.where) docs = docs.filter(d => d.data()[f] !== undefined && OPS[op](d.data()[f], v));   // Firestore 처럼 필드 없는 문서는 걸러진다
      for (const [f] of q.order) docs = docs.filter(d => d.data()[f] !== undefined);
      docs.sort((a, b) => { for (const [f, dir] of q.order) { const c = cmp(a.data()[f], b.data()[f]) * (dir === 'desc' ? -1 : 1); if (c) return c; } return 0; });
      if (q.limit) docs = docs.slice(0, q.limit);
      return { docs, empty: !docs.length, size: docs.length, forEach: fn => docs.forEach(fn) }; };
    const next = patch => query(path, { ...q, ...patch });
    return { path, where: (f, op, v) => next({ where: [...q.where, [f, op, v]] }), orderBy: (f, dir = 'asc') => next({ order: [...q.order, [f, dir]] }),
      limit: n => next({ limit: n }), startAfter: () => next({}), startAt: () => next({}), endAt: () => next({}), endBefore: () => next({}),
      get: async () => run(),
      onSnapshot: (cb, err) => { const w = () => { try { cb(run()); } catch (e) { console.error('snapshot', path, e.message); } }; watchers.add(w); queueMicrotask(w); return () => watchers.delete(w); },
      doc: id => docRef(path + '/' + (id || uid())), add: async data => { const id = uid(); write(path + '/' + id, data); return docRef(path + '/' + id); } };
  }
  function docRef(path) { return { id: path.split('/').pop(), path,
    get: async () => snapOf(path), set: async (d, o) => write(path, d, !!o?.merge),
    update: async d => { if (!store.has(path)) throw new Error('NOT_FOUND: ' + path); write(path, d, true); },
    delete: async () => { store.delete(path); notify(); }, collection: n => query(path + '/' + n),
    onSnapshot: cb => { const w = () => cb(snapOf(path)); watchers.add(w); queueMicrotask(w); return () => watchers.delete(w); } }; }
  const db = { settings() {}, collection: n => query(n),
    batch: () => { const ops = []; return { set: (r, d, o) => ops.push(() => write(r.path, d, !!o?.merge)), update: (r, d) => ops.push(() => write(r.path, d, true)),
      delete: r => ops.push(() => store.delete(r.path)), commit: async () => { ops.forEach(f => f()); notify(); } }; },
    runTransaction: async fn => fn({ get: r => r.get(), set: (r, d, o) => write(r.path, d, !!o?.merge), update: (r, d) => write(r.path, d, true), delete: r => store.delete(r.path) }) };
  const firestore = () => db; firestore.FieldValue = FieldValue; firestore.Timestamp = { now: () => ts(Date.now()), fromDate: d => ts(+d), fromMillis: ts };
  const b64 = blob => new Promise(r => { const f = new FileReader(); f.onload = () => r(String(f.result).split(',')[1]); f.readAsDataURL(blob); });
  const ref = path => ({ fullPath: path, child: n => ref(path ? path + '/' + n : n),
    put: async blob => { await window.__e2ePut(path, await b64(blob), blob.type || 'image/jpeg'); return { ref: ref(path) }; },
    getDownloadURL: async () => 'https://storage.fake.test/' + encodeURIComponent(path) + '?alt=media&token=e2e', delete: async () => {} });
  const listeners = [], authObj = { currentUser: null, setPersistence: async () => {}, signOut: async () => {},
    onAuthStateChanged: fn => { listeners.push(fn); queueMicrotask(() => fn(authObj.currentUser)); return () => {}; },
    signInWithEmailAndPassword: async () => { throw new Error('e2e'); } };
  const auth = () => authObj; auth.Auth = { Persistence: { LOCAL: 'local', SESSION: 'session' } }; auth.EmailAuthProvider = { credential: () => ({}) };
  window.firebase = { initializeApp() {}, firestore, auth, storage: () => ({ ref: p => ref(p || '') }),
    __store: store, __write: write, __ts: ts,
    __signIn: user => { authObj.currentUser = user; listeners.forEach(fn => fn(user)); } };
})();`;

const files = new Map();      // Storage 경로 → { buf, type }
const calls = [];             // Cloud Functions 호출 이름
const errors = [];
let failed = 0;
const results = [];
const check = async (label, body) => {
    try { await body(); results.push('PASS ' + label); console.log('PASS', label); }
    catch (e) { failed++; results.push('FAIL ' + label + ' — ' + e.message.split('\n')[0]); console.log('FAIL', label, '—', e.message.split('\n').slice(0, 12).join('\n')); }
};

const server = createServer(async (req, res) => {
    try {
        const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (path === '/__fake/firebase.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(FAKE);
        const file = resolve(ROOT, '.' + (path === '/' ? '/index.html' : path));
        if (relative(ROOT, file).startsWith('..')) return res.writeHead(403).end();
        let body = await readFile(file);
        if (path === '/' || path === '/index.html') body = Buffer.from(String(body)
            .replace(/<script src="https:\/\/www\.gstatic\.com\/firebasejs[^>]+><\/script>/g, '')
            .replace('<script src="config.js"></script>', '<script src="/__fake/firebase.js"></script><script src="config.js"></script>'));
        const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };
        res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
    } catch { res.writeHead(404).end(); }
}).listen(PORT, '127.0.0.1');

async function hqHandler(route) {
    const req = route.request(), name = new URL(req.url()).pathname.slice(1);
    calls.push(name);
    if (name !== 'hqMessages') return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'e2e' }) });
    const out = { code: 200, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = JSON.stringify(b); this.headers['Content-Type'] = 'application/json'; return this; }, send(b) { this.body = b; return this; } };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
    await handlers.hqMessages({ method: 'POST', headers: { authorization: req.headers().authorization, origin: 'http://localhost:5599' }, body: JSON.parse(req.postData() || '{}') }, out);
    return route.fulfill({ status: out.code, headers: { ...out.headers, 'Access-Control-Allow-Origin': '*' }, body: out.body });
}

async function openApp(browser, { width = 1440, height = 1000, apartment = {} } = {}) {
    // ★서비스워커를 막는다 — sw.js 가 가로챈 요청은 page.route 에 안 잡혀 가짜 Storage 사진이 실제 네트워크로 나간다
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, locale: 'ko-KR', timezoneId: 'Asia/Seoul', serviceWorkers: 'block' });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(`[${width}] ${e.message}`));
    await page.exposeFunction('__e2ePut', (path, b64, type) => { files.set(path, { buf: Buffer.from(b64, 'base64'), type }); });
    await context.route('https://storage.fake.test/**', route => {   // 컨텍스트 단위 — 인쇄용 새 창도 같은 가짜 Storage 를 본다
        const path = decodeURIComponent(new URL(route.request().url()).pathname.slice(1)), f = files.get(path);
        return f ? route.fulfill({ status: 200, contentType: f.type, body: f.buf }) : route.fulfill({ status: 404 });
    });
    await context.route('https://*-buildingdaily-app.cloudfunctions.net/**', hqHandler);   // 지역 무관(12-07 본사 함수 서울)
    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
    await page.evaluate(({ apartment, d }) => {
        const w = window.firebase.__write, ts = window.firebase.__ts;
        w('users/e2e-staff', { role: 'staff', title: '관리소장', email: 'staff@example.test' });
        w('apartments/sample-site', { name: '한빛프라자', ...apartment });
        w('apartments/sample-site/events/e1', { date: d.p2, text: '관리단 정기회의' });
        w('apartments/sample-site/legalCheckups/k1', { name: '소방시설 작동점검', date: d.p20 });
        w('apartments/sample-site/complaints/c1', { date: d.m1, subjectMain: '301호', title: '천장 누수 신고', content: '상층 배관 확인 예정', status: '진행중', timestamp: ts(Date.now()) });
        window.firebase.__signIn({ uid: 'e2e-staff', email: 'staff@example.test', getIdToken: async () => 'e2e-staff',
            getIdTokenResult: async () => ({ token: 'e2e-staff', claims: { aptId: 'sample-site', role: 'staff' } }) });
    }, { apartment, d: { p2: day(2), p20: day(20), m1: day(-1) } });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('mainDashboard')).display !== 'none', null, { timeout: 15000 });
    // 자동 로그인 배너(auth.js · 몇 초 뒤 사라짐)가 캡처를 가리지 않게 걷힐 때까지 기다린다
    await page.waitForFunction(() => !document.querySelector('.auto-login-banner'), null, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(500);
    return { page, context };
}

const modalOk = async page => { await page.waitForSelector('#uiModal', { state: 'visible', timeout: 10000 }); await page.click('#modalConfirm'); await page.waitForTimeout(250); };
const go = (page, tab) => page.evaluate(t => document.querySelector(`[data-action="changeTab"][data-tab="${t}"]`).click(), tab);
const stored = (page, prefix) => page.evaluate(p => [...window.firebase.__store].filter(([k]) => k.startsWith(p)).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]), prefix);
const shot = async (page, name) => { await page.mouse.move(1, 1); await page.screenshot({ path: join(OUT, name) }); };   // 마우스 올림 표시가 캡처에 남지 않게
// 고정 머리글(약 60px)에 가리지 않게 — 화면은 .main-content 안에서 스크롤된다
const frame = (page, sel) => page.evaluate(s => { document.querySelector(s).scrollIntoView({ block: 'start' }); document.querySelector('.main-content')?.scrollBy(0, -76); }, sel);

async function pasteInto(page, selector, { html = '', text = '', png = null }) {
    await page.evaluate(async ({ selector, html, text, png }) => {
        const dt = new DataTransfer();
        if (html) dt.setData('text/html', html);
        if (text) dt.setData('text/plain', text);
        if (png) dt.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'image.png', { type: 'image/png' }));
        const el = document.querySelector(selector); el.focus();
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, { selector, html, text, png });
}

async function main() {
    await mkdir(OUT, { recursive: true });
    const excel = { html: readFileSync(join(FIX, 'excel-copy.html'), 'utf8'), png: readFileSync(join(FIX, 'excel-copy.png')).toString('base64') };
    excel.text = '품목\t규격\t수량\t금액\r\n복도 LED 등기구\t20W\t12\t360,000\r\n지하 펌프 배관 보수\t배관 연결\t1\t280,000\r\n부가세\t\t\t64,000\r\n합계\t\t\t704,000\r\n';
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    try {
        // ── A 부팅 · 본사 없는 현장 ──
        const { page } = await openApp(browser);
        await check('A 진짜 로그인 경로로 부팅 · 본사 없는 현장은 hqMessages 0회 · 본사 상자 없음', async () => {
            await page.waitForTimeout(600);
            assert.equal(calls.filter(c => c === 'hqMessages').length, 0, `호출 ${calls.join(',')}`);
            assert.ok(!(await page.textContent('#todayFeed')).includes('본사'));
        });
        await shot(page, '01-웹-오늘챙길일.png');

        // ── B 공문 본문 편집(실제 기안 문장으로) ──
        await go(page, 'tab4');
        await page.fill('#docTitle', '지하 주차장 배수펌프 교체 공사 시행 안내');
        await page.fill('#docDrafter', '관리소장 김OO');
        await page.fill('#docPurpose', '1. 관련: 관리단 정기회의 의결(2026. 9. 25.)\n2. 지하 2층 주차장 배수펌프 2호기가 노후로 인한 고장이 반복되어, 아래와 같이 교체 공사를 시행하고자 합니다.\n3. 공사 기간 중 지하 2층 일부 구역의 주차가 제한되오니 입주민 여러분의 양해와 협조를 부탁드립니다.');
        const cell = (r, c, i = 0) => `#docBodyEditor td[data-i="${i}"][data-r="${r}"][data-c="${c}"]`;
        const blocksNow = () => page.evaluate(async () => JSON.parse(JSON.stringify((await import('/js/store.js')).state.docBodyBlocks)));
        const dragCells = async (from, to) => {   // 한글처럼 칸을 누른 채 끌어 범위 고르기(진짜 마우스)
            for (const c of [to, from]) await page.locator(c).scrollIntoViewIfNeeded();   // 창 밖 좌표를 누르면 아무 칸도 안 잡힌다(새 디자인은 표가 더 아래)
            const a = await page.locator(from).boundingBox(), b = await page.locator(to).boundingBox();
            await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await page.mouse.down();
            await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 }); await page.mouse.up();
        };
        // 10-09: 실제 Excel 16 '방안지' 기안 양식(좁은 열 40개를 합쳐 칸을 만든 서식)의 클립보드 원문. 예전엔 30열 제한에 막혀 아무것도 안 들어갔다.
        await check('B 엑셀 40열 방안지 양식 → 빈 열을 접어 8×8 표 · 합친 칸 10 · 가운데 정렬 · 칸 안 줄바꿈·연속 공백 유지', async () => {
            await pasteInto(page, '#docBodyDrop', { html: readFileSync(join(FIX, 'excel-form40.html'), 'utf8') });
            await page.waitForSelector(cell(0, 0));
            const [t] = await blocksNow();
            assert.equal(t.rows.length, 8); assert.equal(t.rows[0].length, 8); assert.equal(t.merges.length, 10);
            assert.equal(t.rows[0][2], '결\n\n재'); assert.equal(t.rows[5][0], '참     조'); assert.equal(t.fmt['0-0']?.a, 'center');
        });
        // 10-09 사용자 지적: '굵게'를 누르면 정렬·표 위치가 마음대로 바뀐다 — 열 폭을 브라우저에 맡겨(table-layout:auto) 굵은 글자만큼 열이 다시 계산됐다
        await check('B 굵게를 눌러도 칸 위치·폭·화면 스크롤이 그대로(열 폭 고정)', async () => {
            const measure = () => page.evaluate(() => ({ cells: [...document.querySelectorAll('#docBodyEditor td[data-i="0"]')].map(td => { const r = td.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width)]; }), scroll: document.querySelector('.main-content').scrollTop }));
            // 재현됐던 표(엑셀 4열 · 글자가 칸을 채운다)로 잰다 — 넓은 칸에 짧은 글자만 있으면 고정을 빼도 안 흔들려 검사가 헛돈다(머테이션으로 확인)
            await page.click('#docBodyEditor button[data-op="remove"][data-i="0"]'); await page.click('#modalConfirm');
            await pasteInto(page, '#docBodyDrop', excel);
            await page.waitForSelector(cell(0, 0));
            await page.locator(cell(2, 3)).scrollIntoViewIfNeeded();
            await dragCells(cell(1, 0), cell(2, 3));
            const before = await measure();
            await page.click('#docBodyEditor button[data-op="bold"][data-i="0"]');
            assert.ok((await blocksNow())[0].fmt['2-1']?.b, '굵게가 안 걸렸다');
            assert.deepEqual(await measure(), before);
        });
        // 10-10 사용자 지적: 줄을 고르고 오른쪽 위 '삭제'를 '고른 줄 삭제'로 알고 누르면 표가 통째로 사라졌다
        await check('B 표 삭제는 이름이 「표 삭제」 · 누르면 한 번 묻고 「행 삭제」를 알려 준다 · 취소하면 그대로', async () => {
            assert.equal((await page.textContent('#docBodyEditor button[data-op="remove"][data-i="0"]')).trim(), '표 삭제');
            await page.click('#docBodyEditor button[data-op="remove"][data-i="0"]');
            const modal = await page.evaluate(() => ({ open: getComputedStyle(document.getElementById('uiModal')).display !== 'none', text: document.getElementById('uiModal').innerText, ok: document.getElementById('modalConfirm').textContent }));
            assert.ok(modal.open && modal.text.includes('행 삭제') && modal.ok === '표 삭제', JSON.stringify(modal));
            await page.click('#modalCancel');
            assert.equal((await blocksNow()).length, 1, '취소했는데 표가 지워졌다');
            await page.click('#docBodyEditor button[data-op="remove"][data-i="0"]'); await page.click('#modalConfirm');
            assert.equal((await blocksNow()).length, 0);
        });
        // 10-10 사용자 요청: 줄을 고르면 그 줄 바로 옆에 삭제 단추 — 고르고 → 바로 옆을 누르는 손버릇
        await check('B 고른 줄·열 바로 옆 삭제 단추 — 「이 줄 삭제」는 그 줄만 · 열이면 「이 열 삭제」 · 한 칸이면 안 뜸', async () => {
            await page.click('#docBodyDrop button[data-op="table"]');
            await page.locator(cell(0, 0)).scrollIntoViewIfNeeded();
            await page.click(cell(1, 1)); await page.keyboard.type('남길 줄');
            const btn = '#docBodyEditor .dbe-selbtn';
            assert.equal(await page.locator(btn).count(), 0, '한 칸만 골랐는데 단추가 떴다');
            await dragCells(cell(0, 0), cell(0, 2));
            assert.equal((await page.textContent(btn)).trim(), '이 줄 삭제');
            const [b, r] = await Promise.all([page.locator(btn).boundingBox(), page.locator(cell(0, 2)).boundingBox()]);
            assert.ok(b.y + b.height / 2 > r.y && b.y + b.height / 2 < r.y + r.height && b.x + b.width <= r.x + r.width, '단추가 고른 줄 오른쪽 끝이 아니다');
            await page.click(btn);
            const t = (await blocksNow())[0];
            assert.equal(t.rows.length, 2); assert.equal(t.rows[0][1], '남길 줄');
            await dragCells(cell(0, 2), cell(1, 2));
            assert.equal((await page.textContent(btn)).trim(), '이 열 삭제');
            await page.click(btn);
            assert.equal((await blocksNow())[0].rows[0].length, 2);
            await page.click('#docBodyEditor button[data-op="remove"][data-i="0"]'); await page.click('#modalConfirm');
            assert.equal((await blocksNow()).length, 0);
        });
        await check('B 엑셀 일반 복사(표+그림 동시) 붙여넣기 → 그림이 아니라 바로 고칠 수 있는 표', async () => {
            await pasteInto(page, '#docBodyDrop', excel);
            await page.waitForSelector(cell(0, 0));
            const blocks = await blocksNow();
            assert.equal(blocks.length, 1); assert.equal(blocks[0].type, 'table');
            assert.deepEqual(blocks[0].rows[1], ['복도 LED 등기구', '20W', '12', '360,000']);
            assert.equal(await page.getAttribute(cell(0, 0), 'contenteditable').then(v => v === 'plaintext-only' || v === 'true'), true);
        });
        await check('B 칸에 바로 적기 · 고른 칸 아래 행 추가 · 열 추가/삭제', async () => {
            await page.click(cell(2, 0));
            await page.click('#docBodyEditor button[data-op="row"][data-i="0"]');
            await page.keyboard.type('소방 수신반 점검');
            const focused = await page.evaluate(() => [document.activeElement.dataset.r, document.activeElement.dataset.c]);
            assert.deepEqual(focused, ['3', '0'], '추가한 행으로 커서가 가야 한다');
            await page.click('#docBodyEditor button[data-op="col"][data-i="0"]');
            await page.click('#docBodyEditor button[data-op="delcol"][data-i="0"]');
            const rows = (await blocksNow())[0].rows;
            assert.equal(rows.length, 6); assert.equal(rows[3][0], '소방 수신반 점검'); assert.equal(rows[0].length, 4); assert.equal(rows[4][0], '부가세');
        });
        await check('B 끌어서 여러 칸 고르기 → 셀 합치기 · 셀 나누기 · 가운데 · 굵게', async () => {
            await dragCells(cell(5, 0), cell(5, 2));
            assert.equal(await page.locator('#docBodyEditor td.sel').count(), 3, '끌어서 고른 칸이 표시돼야 한다');
            await page.click('#docBodyEditor button[data-op="merge"][data-i="0"]');
            let t = (await blocksNow())[0];
            assert.deepEqual(t.merges, [[5, 0, 1, 3]]); assert.equal(t.rows[5][0], '합계');
            assert.equal(await page.getAttribute(cell(5, 0), 'colspan'), '3');
            await page.click('#docBodyEditor button[data-op="split"][data-i="0"]');
            assert.deepEqual((await blocksNow())[0].merges, []);
            await dragCells(cell(5, 0), cell(5, 2));
            await page.click('#docBodyEditor button[data-op="merge"][data-i="0"]');
            await page.click('#docBodyEditor button[data-op="center"][data-i="0"]');
            await page.click('#docBodyEditor button[data-op="bold"][data-i="0"]');
            // 머리줄은 엑셀에서 이미 굵게였다(.xl 클래스) — 가운데만 누른다. 굵게를 누르면 한글처럼 풀린다(토글)
            await dragCells(cell(0, 0), cell(0, 3));
            await page.click('#docBodyEditor button[data-op="center"][data-i="0"]');
            t = (await blocksNow())[0];
            assert.deepEqual(t.merges, [[5, 0, 1, 3]]);
            assert.deepEqual(t.fmt['5-0'], { a: 'center', b: true }); assert.deepEqual(t.fmt['0-3'], { a: 'center', b: true });
        });
        await check('B 칸 안에 엑셀 범위 붙이기 → 그 칸부터 채움 · 엑셀의 합친 칸·가운데·굵게 유지', async () => {
            await page.click('#docBodyDrop button[data-op="table"]');
            await page.click(cell(0, 0, 1));
            await pasteInto(page, cell(0, 0, 1), { html: '<style>.xl1{text-align:center;font-weight:700}</style><table><tr><td colspan="2" class="xl1">구분</td><td>비고</td></tr><tr><td>가</td><td>나</td><td>다</td></tr></table>', text: '구분\t\t비고\r\n가\t나\t다\r\n' });
            const t = (await blocksNow())[1];
            assert.deepEqual(t.merges, [[0, 0, 1, 2]]); assert.deepEqual(t.fmt['0-0'], { a: 'center', b: true }); assert.deepEqual(t.rows[1], ['가', '나', '다']);
            await page.click('#docBodyEditor button[data-op="remove"][data-i="1"]'); await page.click('#modalConfirm');
            assert.equal((await blocksNow()).length, 1);
        });
        await check('B 사진 넣기(파일) · 기본 = 한 줄에 1장 · 설명 · 2장으로 · 글 · 순서 바꾸기', async () => {
            const photo = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 960; c.height = 540; const g = c.getContext('2d');
                g.fillStyle = '#d9dee5'; g.fillRect(0, 0, 960, 540); g.fillStyle = '#9aa5b4'; g.fillRect(80, 300, 800, 160); g.fillStyle = '#5b6573'; g.fillRect(380, 150, 200, 150);
                g.fillStyle = '#ffffff'; g.font = 'bold 44px sans-serif'; g.fillText('지하 2층 배수펌프 2호기 (예시)', 150, 110); return c.toDataURL('image/png').split(',')[1]; });
            await page.setInputFiles('#docBodyImageInput', { name: '배수펌프.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') });
            await page.waitForSelector('#docBodyEditor .dbe-img-box img');
            assert.equal((await blocksNow())[1].size, 'large');
            await page.fill('#docBodyEditor [data-field="caption"]', '교체 대상 배수펌프 2호기(지하 2층)');
            await page.click('#docBodyEditor button[data-op="size"][data-size="small"]');   // 11-05: 작게/보통/본문 폭 → 한 줄에 1장/2장 + 크기 막대
            await page.click('#docBodyDrop button[data-op="text"]');
            await page.fill('#docBodyEditor [data-field="text"]', '공사 내역과 금액은 아래 표와 같습니다.');
            await page.click('#docBodyEditor button[data-op="up"][data-i="2"]');
            await page.click('#docBodyEditor button[data-op="up"][data-i="1"]');
            const types = (await blocksNow()).map(b => b.type + ':' + (b.size || ''));
            assert.deepEqual(types, ['text:', 'table:', 'image:small']);
        });
        // 10-09 사용자 지시: 표·사진은 무조건 기안 내용 아래 — '- 아 래 -' 항목 다음에 들어간다(예전엔 그 앞이었다)
        await check('B 오른쪽 미리보기 — 표(합친 칸 포함)·사진·설명이 \'아래\' 항목 다음에 바로 반영', async () => {
            await page.waitForTimeout(900);
            const info = await page.evaluate(() => { const a = document.getElementById('docPreviewArea'), h = a.innerHTML;
                return { table: h.includes('소방 수신반 점검'), merged: !!a.querySelector('td[colspan="3"]'), img: !!a.querySelector('img[src^="data:image"]'), cap: h.includes('교체 대상 배수펌프'), order: h.indexOf('- 아') > 0 && h.indexOf('- 아') < h.indexOf('소방 수신반 점검') }; });
            assert.deepEqual(info, { table: true, merged: true, img: true, cap: true, order: true });
        });
        await frame(page, '#tab4 .df-sec:has(#docBodyDrop)');
        await shot(page, '02-웹-기안-본문-표사진-작성.png');
        await frame(page, '#docBodyEditor .dbe-block:nth-of-type(2)');
        await shot(page, '02b-웹-기안-본문-표편집.png');
        await frame(page, '#docBodyEditor .dbe-block:nth-of-type(3)');
        await shot(page, '02c-웹-기안-본문-사진블록.png');

        // ── C 임시저장 ──
        let draftId;
        await check('C 임시저장 → 본문 사진은 docBody 폴더 · 첨부(docPhotos) 0 · HTML 에 Base64 없음', async () => {
            await page.click('#tab4 button[data-action="submitDoc"][data-status="임시저장"]');
            await modalOk(page); await modalOk(page);
            const docs = await stored(page, 'apartments/sample-site/approvals/');
            assert.equal(docs.length, 1); [draftId] = docs[0][0].split('/').slice(-1);
            const d = docs[0][1];
            assert.equal(d.status, '임시저장');
            assert.equal((d.rawData.docPhotos || []).length, 0, '본문 사진이 첨부로 들어갔다');
            const img = d.rawData.docBodyBlocks.find(b => b.type === 'image');
            assert.ok(img.src.startsWith('https://storage.fake.test/') && decodeURIComponent(img.src).includes('/approvals/docBody/'));
            assert.ok(!d.html.includes('data:image') && d.html.includes(img.src) && d.html.includes('소방 수신반 점검'));
            assert.ok(!/<figure/i.test(d.html), 'FIGURE 를 쓰면 정제기가 벗긴다');
        });
        const uploadedAfterDraft = files.size;

        // ── D 결재함 열람 · 다시 열기 ──
        await page.click('[data-action="resetDocForm"]'); await modalOk(page); await modalOk(page);   // 확인 → '초기화되었습니다'
        await check('D 초기화하면 본문 블록도 비워진다', async () => {
            assert.equal(await page.evaluate(async () => (await import('/js/store.js')).state.docBodyBlocks.length), 0);
        });
        await go(page, 'tab6');
        await page.evaluate(async id => (await import('/js/features/approvals.js')).viewApproval(id), draftId);
        await page.waitForFunction(() => { const i = document.querySelector('#approvalDocContent img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 10000 });
        await check('D 결재함 열람(정제 후) — 표·사진·설명 유지, 사진 누르면 뷰어', async () => {
            const info = await page.evaluate(() => { const c = document.getElementById('approvalDocContent'), img = c.querySelector('img');
                return { table: c.innerHTML.includes('소방 수신반 점검'), cap: c.innerHTML.includes('교체 대상 배수펌프'), merged: !!c.querySelector('td[colspan="3"]'), loaded: img.complete && img.naturalWidth > 0, action: img.dataset.action }; });
            assert.deepEqual(info, { table: true, cap: true, merged: true, loaded: true, action: 'openImageViewer' });
            await page.click('#approvalDocContent img');
            assert.equal(await page.evaluate(() => document.getElementById('imageViewerModal').style.display), 'flex');
            await page.keyboard.press('Escape');
        });
        await page.evaluate(() => document.getElementById('approvalDocContent').scrollIntoView({ block: 'start' }));
        await shot(page, '03-웹-결재함-열람.png');
        await check('D 이어서 작성 — 작성칸·미리보기에 표·사진 복원', async () => {
            // 임시저장본 '이어서 작성' = 확인 → 짧은 알림(토스트 · 10-19 전엔 안내창을 한 번 더 닫았다)
            await page.click('#approvalActionArea [data-action="editRejectedApproval"]'); await modalOk(page);   // 10-19 '짧게 2': 확인창 하나뿐(불러왔다는 두 번째 안내창 없음)
            await page.waitForTimeout(900);
            const info = await page.evaluate(async () => { const st = (await import('/js/store.js')).state;
                return { blocks: st.docBodyBlocks.map(b => b.type), img: st.docBodyBlocks[2]?.src.startsWith('https://'), cap: st.docBodyBlocks[2]?.caption,
                    merges: st.docBodyBlocks[1]?.merges, editorImg: !!document.querySelector('#docBodyEditor .dbe-img-box img'), preview: document.getElementById('docPreviewArea').innerHTML.includes('소방 수신반 점검') }; });
            assert.deepEqual(info, { blocks: ['text', 'table', 'image'], img: true, cap: '교체 대상 배수펌프 2호기(지하 2층)', merges: [[5, 0, 1, 3]], editorImg: true, preview: true });
        });
        await frame(page, '#tab4 .df-sec:has(#docBodyDrop)');
        await shot(page, '04-웹-기안-저장후-다시연화면.png');

        // ── E 상신 → 승인 → 승인 문서 수정 ──
        let docId;
        await check('E 상신 → 승인 → 승인 문서 수정: 표 고침 반영 · 사진 재업로드 없음', async () => {
            await page.click('#tab4 button[data-action="submitDoc"][data-status="대기"]');
            await modalOk(page); await modalOk(page);
            const docs = await stored(page, 'apartments/sample-site/approvals/');
            const sent = docs.find(([, v]) => v.status === '대기'); assert.ok(sent, '상신본 없음'); docId = sent[0].split('/').pop();
            assert.equal(files.size, uploadedAfterDraft, '이미 올린 본문 사진을 다시 올렸다');
            await page.evaluate(id => window.firebase.__write(`apartments/sample-site/approvals/${id}`, { vpStatus: '승인', presStatus: '승인', status: '완료' }, true), docId);
            await go(page, 'tab6'); await page.waitForTimeout(300);
            await page.evaluate(async id => (await import('/js/features/approvals.js')).viewApproval(id), docId);
            await page.click('#approvalActionArea [data-action="editRejectedApproval"]'); await modalOk(page);   // 10-19 '짧게 2': 확인창 하나뿐(불러왔다는 두 번째 안내창 없음)
            await page.fill('#docBodyEditor [data-dbe="cell"][data-r="1"][data-c="3"]', '350,000');
            await page.click('#updateApprovedDocBtn button'); await modalOk(page); await modalOk(page);
            const d = (await stored(page, `apartments/sample-site/approvals/${docId}`))[0][1];
            assert.equal(d.rawData.docBodyBlocks[1].rows[1][3], '350,000');
            assert.ok(d.html.includes('350,000') && d.vpStatus === '승인' && d.presStatus === '승인');
            assert.equal(files.size, uploadedAfterDraft);
        });

        // ── F 인쇄(PDF) ──
        await check('F 인쇄 — printApproval 문서 그대로 A4 PDF · 표·사진 포함', async () => {
            await go(page, 'tab6'); await page.waitForTimeout(300);
            await page.evaluate(async id => (await import('/js/features/approvals.js')).viewApproval(id), docId);
            await page.evaluate(() => { window.__printed = ''; window.open = () => ({ document: { write: h => { window.__printed += h; }, close() {} }, print() {}, set onload(f) {} }); });
            await page.click('#approvalActionArea [data-action="printApproval"]');
            const printed = await page.evaluate(() => window.__printed);
            assert.ok(printed.includes('@page') && printed.includes('350,000') && printed.includes('https://storage.fake.test/'));
            const pp = await page.context().newPage();
            await pp.setContent(printed, { waitUntil: 'networkidle' });
            const pdf = await pp.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
            await writeFile(join(OUT, '05-인쇄-기안.pdf'), pdf);
            const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
            assert.ok(pages >= 1);
            const img = await pp.evaluate(() => { const i = document.querySelector('img[src^="https://storage.fake.test/"]'); return i && i.complete && i.naturalWidth > 0; });
            assert.ok(img, '인쇄 문서에서 본문 사진이 안 열렸다');
            await pp.close();
            const r = spawnSync('python', ['-c', 'import fitz,sys; d=fitz.open(sys.argv[1]); d[0].get_pixmap(dpi=110).save(sys.argv[2]); print(d.page_count)', join(OUT, '05-인쇄-기안.pdf'), join(OUT, '05-인쇄-기안-1쪽.png')], { encoding: 'utf8' });
            if (r.status !== 0) throw new Error('PDF→PNG 변환 실패: ' + r.stderr);
            results.push(`INFO 인쇄 PDF ${r.stdout.trim()}쪽`);
        });

        // ── G 지출: 엑셀 붙여넣기 ──
        await go(page, 'tab8');
        await page.fill('#expTitle', '10월 시설 보수 지출품의');
        await check('G 지출 — 제목칸에 붙여넣기는 가로채지 않음(클립보드에 그림이 같이 있어도)', async () => {
            const before = await page.evaluate(async () => (await import('/js/store.js')).state.currentExpPhotos.length);
            const prevented = await page.evaluate(({ png }) => { const dt = new DataTransfer(); dt.setData('text/plain', '복도 LED 등기구');
                dt.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'x.png', { type: 'image/png' }));
                const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); document.getElementById('expTitle').dispatchEvent(ev); return ev.defaultPrevented; }, excel);
            await page.waitForTimeout(300);
            assert.equal(prevented, false);
            assert.equal(await page.evaluate(async () => (await import('/js/store.js')).state.currentExpPhotos.length), before);
        });
        await check('G 지출 — 엑셀 범위(Ctrl+C) 붙여넣기 칸에 Ctrl+V → 그림 1장 · 미리보기 반영', async () => {
            await pasteInto(page, '#expDropZone', excel);
            await page.waitForFunction(async () => (await import('/js/store.js')).state.currentExpPhotos.length === 1);
            await page.waitForTimeout(700);
            assert.ok(await page.evaluate(() => !!document.querySelector('#expPreviewArea img, #tab8 .doc-2pane > div:last-child img')));
            assert.match(await page.textContent('#expPasteHint'), /1장/);
        });
        await page.evaluate(() => document.getElementById('expDropZone').scrollIntoView({ block: 'center' }));
        await shot(page, '06-웹-지출-엑셀붙여넣기.png');

        // ── H 달력 ──
        await check('H 달력 — 날짜 고른 뒤 다음 달·이전 달로 넘겨도 안내문 날짜 = 저장 날짜', async () => {
            await go(page, 'tab1');
            await page.evaluate(async d => (await import('/js/features/calendar.js')).selectDate(d), day(5));
            await page.click('#tab1 [data-action="moveMonth"][data-delta="1"]');
            await page.click('#tab1 [data-action="moveMonth"][data-delta="-1"]');
            await page.click('#tab1 [data-v2-cal-add]');   // 새 디자인: 적는 칸은 '+ 일정 추가'를 눌러야 열린다
            const shown = await page.getAttribute('#eventInput', 'placeholder');
            await page.fill('#eventInput', '승강기 점검 입회');
            await page.click('#tab1 [data-action="addEvent"]'); await page.waitForTimeout(300);
            const ev = (await stored(page, 'apartments/sample-site/events/')).map(([, v]) => v).find(v => v.text === '승강기 점검 입회');
            const ko = await page.evaluate(async d => (await import('/js/utils/date.js')).dateKo(d), ev.date);
            assert.ok(shown.startsWith(ko), `안내문 '${shown}' · 저장 ${ev.date}`);
        });

        // ── I 설비 프로필 ──
        await page.evaluate(() => window.firebase.__write('apartments/sample-site', { elevators: [{ no: '9000001', label: '1호기' }, { no: '9000002', label: '2호기' }] }, true));
        await go(page, 'tabSafety');
        await page.click('#v2Menu [data-v2="s:profile"]');   // 새 디자인: 왼쪽 메뉴 '설비로 일정 만들기'
        await page.waitForSelector('#inspectionProfile details');
        await page.evaluate(() => document.querySelector('#inspectionProfile details').open = true);
        await check('I 공단 동기화 현장 — 승강기 칸은 입력 없이 안내만', async () => {
            const t = await page.textContent('#inspectionProfile');
            assert.ok(t.includes('자동으로 들어옵니다(2대)'));
            assert.equal(await page.locator('#inspectionProfile [data-equipment="elevator"]').count(), 0);
        });
        const saveProfile = async (date, months) => {
            await page.selectOption('#inspectionProfile [data-equipment="fire"]', 'yes');
            await page.fill('#inspectionProfile [data-equipment="fireDate"]', date);
            await page.selectOption('#inspectionProfile [data-equipment="fireMonths"]', String(months));
            await page.fill('#wfInspectionSource', '소방 점검기관 안내 문자(예시)');
            await page.click('#inspectionProfile [data-op="saveProfile"]'); await modalOk(page);
            await page.evaluate(() => document.querySelector('#inspectionProfile details').open = true);
        };
        await check('I 기한 저장 → 1년 일정 · 승강기 프로필 일정 0 · 지난 기한은 오늘 이후 회차부터', async () => {
            await saveProfile(day(-40), 6);
            const ids = (await stored(page, 'apartments/sample-site/legalCheckups/profile-')).map(([k, v]) => [k.split('/').pop(), v.date]);
            assert.ok(ids.length >= 2 && ids.every(([, d]) => d >= day(0)), JSON.stringify(ids));
            assert.ok(!ids.some(([id]) => id.includes('elevator')));
        });
        await check('I 기한을 바꾸면 옛 미완료 자동 일정은 정리 · 완료 처리한 회차는 보존', async () => {
            const first = (await stored(page, 'apartments/sample-site/legalCheckups/profile-fire-')).map(([k]) => k);
            await page.evaluate(k => window.firebase.__write(k, { completed: true, checkedDate: '2026-01-01' }, true), first[0]);
            await saveProfile(day(30), 12);
            const now = (await stored(page, 'apartments/sample-site/legalCheckups/profile-fire-')).map(([k]) => k);
            assert.ok(now.includes(first[0]), '완료한 회차가 지워졌다');
            assert.ok(first.slice(1).every(k => !now.includes(k)), '옛 미완료 일정이 남았다');
            assert.ok(now.some(k => k.endsWith(day(30))));
            assert.ok((await stored(page, 'apartments/sample-site/legalCheckups/k1')).length === 1, '손으로 등록한 일정이 지워졌다');
        });
        await page.evaluate(() => document.getElementById('inspectionProfile').scrollIntoView({ block: 'start' }));
        await shot(page, '07-웹-설비정보-점검일정.png');
        await page.context().close();

        // ── J 휴대폰 폭 ──
        const mobile = await openApp(browser, { width: 390, height: 844 });
        await check('J 휴대폰 — 점검·일정에 점검 목록이 그려짐(기록한 날 달력은 새 디자인 휴대폰에서 뺐다)', async () => {
            await go(mobile.page, 'tabSafety'); await mobile.page.waitForTimeout(800);
            const info = await mobile.page.evaluate(() => { const h = document.getElementById('safetyListArea'); return { shown: h.checkVisibility() && h.offsetHeight > 0, filled: h.innerText.includes('소방시설 작동점검') }; });
            assert.deepEqual(info, { shown: true, filled: true });
        });
        await check('J 휴대폰 — 공문 본문 편집 입력칸 글자 16px 이상', async () => {
            await go(mobile.page, 'tab4');
            await mobile.page.click('#docBodyDrop button[data-op="table"]');
            await mobile.page.click('#docBodyDrop button[data-op="text"]');
            const sizes = await mobile.page.evaluate(() => [...document.querySelectorAll('#docBodyEditor textarea, #docBodyEditor input, #docBodyEditor td[contenteditable]')].map(e => parseFloat(getComputedStyle(e).fontSize)));
            assert.ok(sizes.length >= 3 && sizes.every(s => s >= 16), JSON.stringify(sizes));
        });
        await frame(mobile.page, '#tab4 .df-sec:has(#docBodyDrop)');
        await mobile.page.screenshot({ path: join(OUT, '08-모바일-기안-본문편집.png') });
        await mobile.context.close();

        // ── K 본사 소속 현장 ──
        fixtureTokens['e2e-staff'] = { uid: 'e2e-staff', role: 'staff', aptId: 'sample-site' };
        fixtureTokens['e2e-hq'] = { uid: 'e2e-hq', role: 'hq', orgId: 'org-a' };
        fixtureData.set('orgs/org-a/buildings/sample-site', { name: '한빛프라자' });
        const out = { set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
        await handlers.hqMessages({ method: 'POST', headers: { authorization: 'Bearer e2e-hq', origin: 'http://localhost:5599' }, body: { action: 'create', requestId: 'e2e-msg', kind: 'task', title: '10월 시설 점검 결과 제출', body: '점검 결과와 증빙을 회신해 주세요.', due: day(3), aptIds: ['sample-site'], files: [] } }, out);
        assert.equal(out.code ?? 200, 200);
        calls.length = 0;
        const linked = await openApp(browser, { apartment: { hqInboxAt: { seconds: 1 } } });
        await check('K 본사 소속 현장 — hqMessages 호출 · 오늘 챙길 일에 본사 업무지시 · 기한은 dateKo', async () => {
            await linked.page.waitForFunction(() => document.getElementById('todayFeed').textContent.includes('10월 시설 점검 결과 제출'), null, { timeout: 8000 });
            assert.ok(calls.includes('hqMessages'));
            const ko = await linked.page.evaluate(async d => (await import('/js/utils/date.js')).dateKo(d), day(3));
            const t = await linked.page.textContent('#todayFeed');
            assert.ok(t.includes('기한 ' + ko) && !t.includes(day(3)), t.slice(0, 200));
            assert.equal(await linked.page.getByRole('button', { name: '회사 기준 보기', exact: true }).count(), 0, '받은 기준이 없으면 바로가기가 없어야 한다');
        });
        await linked.page.screenshot({ path: join(OUT, '09-웹-오늘챙길일-본사업무지시.png') });
        await linked.context.close();
        // ── L 회사 기준(11-18) — 현장은 받은 최근 판 하나 · 처리 상태 없이 '확인'과 질문만 ──
        fixtureData.set('orgs/demo-hq/buildings/sample-site', { name: '한빛프라자' });
        const asDemo = async body => {
            const o = { set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
            await handlers.hqMessages({ method: 'POST', headers: { authorization: 'Bearer hqDemo', origin: 'http://localhost:5599' }, body }, o);
            assert.equal(o.code ?? 200, 200, JSON.stringify(o.body));
        };
        await asDemo({ action: 'create', requestId: 'e2e-std-1', kind: 'standard', title: '관리사무소 복무 규정', body: '1판', aptIds: ['sample-site'] });
        await asDemo({ action: 'create', requestId: 'e2e-std-2', kind: 'standard', key: 'e2e-std-1', title: '관리사무소 복무 규정', body: '2판 — 휴게시간 12시~13시', aptIds: ['sample-site'] });
        for (let i = 1; i <= 30; i++) {
            await asDemo({ action: 'create', requestId: 'e2e-notice-' + i, kind: 'notice', title: '최근 공지 ' + i, body: '공지 본문', aptIds: ['sample-site'] });
        }
        const stdApp = await openApp(browser, { apartment: { hqInboxAt: { seconds: 1 } } });
        await check("L 회사 기준 — 공지 30건 뒤에서 실제 바로가기 · 최신 2판만 표시 · 질문과 읽음 유지", async () => {
            const p = stdApp.page;
            await p.locator('#todayFeed').getByRole('button', { name: '본사 알림 전체 보기', exact: true }).click();
            const popup = p.locator('#workflowDialog');
            await popup.locator('.wf-card').last().waitFor({ state: 'visible' });
            // 최근 30건 + 30건 밖의 아직 안 읽은 알림(앞 시나리오가 보낸 것 · messages.js older, 12-02). 회사 기준은 섞이지 않는다
            const cards = await popup.locator('.wf-card .wf-card-title').allTextContents();
            console.log('    카드 ' + cards.length + '건 · 30건 밖: ' + JSON.stringify(cards.filter((t) => !/^최근 공지 /.test(t))));
            assert.equal(cards.filter((t) => /^최근 공지 /.test(t)).length, 30, '최근 공지 30건');
            assert.ok(cards.every((t) => t !== '관리사무소 복무 규정'), '회사 기준이 목록에 섞였다');
            assert.equal(await popup.getByText('관리사무소 복무 규정').count(), 0);
            await popup.getByRole('button', { name: '이전 알림 더 보기', exact: true }).waitFor({ state: 'visible' });
            const listButton = popup.getByRole('button', { name: '회사 기준 보기', exact: true });
            const listShortcut = await listButton.count();
            if (listShortcut) {
                await listButton.click();
                const latest = popup.locator('.wf-std .wf-card-open');
                await latest.waitFor({ state: 'visible' });
                assert.equal(await latest.getAttribute('data-id'), 'e2e-std-2');
            }
            await popup.getByRole('button', { name: '닫기', exact: true }).click();
            const shortcut = p.locator('#todayFeed').getByRole('button', { name: '회사 기준 보기', exact: true });
            const todayShortcut = await shortcut.count();
            console.log('    공지 30건 뒤 회사 기준 보기 · 오늘 ' + todayShortcut + '개 · 공지 목록 ' + listShortcut + '개');
            assert.equal(todayShortcut, 1);
            assert.equal(listShortcut, 1);
            await shortcut.click();
            await p.waitForSelector('#workflowDialog .wf-std', { timeout: 8000 });
            const rows = await p.$$eval('#workflowDialog .wf-std', els => els.map(e => e.textContent));
            assert.equal(rows.length, 1, rows.join(' | ')); assert.ok(rows[0].includes('미확인'), rows[0]);
            await p.screenshot({ path: join(OUT, '10a-웹-회사기준-목록.png') });
            await p.click('#workflowDialog .wf-std [data-op="detail"]');
            await p.waitForFunction(() => /2판 — 휴게시간/.test(document.getElementById('workflowDialog').textContent), null, { timeout: 8000 });
            const d = await p.evaluate(() => ({ meta: document.querySelector('#workflowDialog .wf-kind').textContent, text: document.getElementById('workflowDialog').textContent,
                status: document.getElementById('wfReplyStatus')?.value, extra: ['wfLink', 'wfReplyFiles'].filter(id => document.getElementById(id)) }));
            // 기준은 읽고 묻는 자리 — 처리 상태·회신 상태·기록 연결·증빙 첨부 없이 질문 칸 하나
            assert.ok(d.meta.includes('회사 기준') && !/처리 전|회신 상태|증빙/.test(d.text) && d.status === 'comment' && !d.extra.length, JSON.stringify(d).slice(0, 300));
            await p.screenshot({ path: join(OUT, '10b-웹-회사기준-상세.png') });
            // 확인 전: 확인·질문 같은 크기 둘이 한 줄(사용자 "같은 위계로")
            const pre = await p.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-std-acts > *')].map(e => { const r = e.getBoundingClientRect(); return [e.textContent.trim(), Math.round(r.width), Math.round(r.height), Math.round(r.top)]; }));
            assert.ok(pre.length === 2 && pre[0][1] === pre[1][1] && pre[0][2] === pre[1][2] && pre[0][3] === pre[1][3] && pre[0][0] === '내용 확인' && pre[1][0] === '본사에 질문', JSON.stringify(pre));
            await p.click('#workflowDialog [data-op="read"]');
            await p.waitForFunction(() => !document.querySelector('#workflowDialog [data-op="read"]') && /확인함/.test(document.querySelector('#workflowDialog .wf-facts')?.textContent || ''), null, { timeout: 8000 });
            assert.ok(fixtureData.get('orgs/demo-hq/messages/e2e-std-2').receipts['sample-site'].readAt, '2판 읽음이 남아야 한다');
            assert.equal(fixtureData.get('orgs/demo-hq/messages/e2e-std-1').receipts['sample-site'].readAt, null, '1판은 안 읽음 — 읽음은 판마다');
            // 확인과 질문은 같은 크기 두 단추로 나란히 — 질문 칸은 누르면 열린다
            const acts = await p.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-std-acts > *')].map(e => { const r = e.getBoundingClientRect(); return [e.textContent.trim(), Math.round(r.width), Math.round(r.height), Math.round(r.top)]; }));
            assert.ok(acts.length === 1 && acts[0][0] === '본사에 질문', '확인한 뒤엔 상태가 사실 칸에 남고 질문 단추 하나 ' + JSON.stringify(acts));
            assert.ok(await p.evaluate(() => document.getElementById('wfAskForm').hidden), '질문 칸은 처음엔 닫혀 있다');
            await p.click('#workflowDialog [data-op="ask"]');
            await p.screenshot({ path: join(OUT, '10c-웹-회사기준-질문열기.png') });
            await p.fill('#wfReply', '휴게시간에 경비 교대도 같이 바뀌나요?'); await p.click('#workflowDialog [data-op="reply"]');
            await p.waitForFunction(() => /경비 교대도/.test(document.getElementById('workflowDialog').textContent), null, { timeout: 8000 });
            const q = fixtureData.get('orgs/demo-hq/messages/e2e-std-2').replies;
            assert.ok(q.length === 1 && q[0].status === 'comment' && !q[0].link, JSON.stringify(q).slice(0, 200));
        });
        await stdApp.page.screenshot({ path: join(OUT, '10-웹-회사기준-현장.png') });
        await stdApp.context.close();
        // 휴대폰 — 같은 기준을 목록 → 상세로(확인한 뒤 모습). 캡처로 본다
        const stdPhone = await openApp(browser, { width: 390, height: 844, apartment: { hqInboxAt: { seconds: 1 } } });
        await check('L 휴대폰 — 회사 기준 목록·상세가 화면 폭 안에(가로 넘침 없음)', async () => {
            const p = stdPhone.page;
            // 새 디자인 휴대폰: 둘째 장 '본사 지시 · 모두 보기' → 알림 목록 안 '회사 기준 보기'
            const all = p.locator('#tdmV3P2 [data-op="messages"]');
            await all.waitFor({ state: 'attached', timeout: 8000 });
            await p.locator('#tabToday [data-action="setTodayHeroSlide"][data-slide="1"]:visible').first().click(); await p.waitForTimeout(500);
            await p.screenshot({ path: join(OUT, '11-폰-오늘-본사상자.png') });
            await all.click();
            await p.locator('#workflowDialog').getByRole('button', { name: '회사 기준 보기', exact: true }).click();
            await p.waitForSelector('#workflowDialog .wf-std', { timeout: 8000 });
            await p.screenshot({ path: join(OUT, '11a-폰-회사기준-목록.png') });
            await p.click('#workflowDialog .wf-std [data-op="detail"]');
            await p.waitForSelector('#workflowDialog .wf-doc', { timeout: 8000 });
            const over = await p.evaluate(() => { const d = document.getElementById('workflowDialog'); return d.scrollWidth - d.clientWidth; });
            assert.ok(over <= 1, '가로로 ' + over + 'px 넘친다');
            await p.screenshot({ path: join(OUT, '11b-폰-회사기준-상세.png') });
        });
        await stdPhone.context.close();
        // ── M 업무지시 마무리(11-18) — 기한 지난 지시는 '기한 지남'(화면 계산) · 회신은 화면에서(처리 상태는 큰 선택 단추) · 본사가 확인하면 '본사 확인' ──
        await asDemo({ action: 'create', requestId: 'e2e-late', kind: 'task', title: '소화기 점검표 제출', body: '이번 주까지 올려 주세요', due: day(-3), aptIds: ['sample-site'] });
        const lateApp = await openApp(browser, { apartment: { hqInboxAt: { seconds: 1 } } });
        await check("M 업무지시 — 오늘 화면 '기한 지남' · 상세: 제목 위 '3일 지남' · 큰 단추는 '처리 완료 보고' 하나 · 누르면 회신 칸(완료 골라 둠) · 비워 보내도 정해진 말로 저장 · 본사가 확인하면 결과 한 줄", async () => {
            const p = lateApp.page;
            await p.waitForFunction(() => /소화기 점검표 제출/.test(document.getElementById('todayFeed').textContent), null, { timeout: 8000 });
            const feed = await p.textContent('#todayFeed');
            assert.ok(/기한 지남/.test(feed), feed.slice(0, 300));
            await p.screenshot({ path: join(OUT, '12-웹-오늘-기한지남.png') });
            await p.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'detail', id: 'e2e-late' } }));
            await p.waitForSelector('#workflowDialog .wf-main-act', { timeout: 8000 });
            const first = await p.evaluate(() => ({ due: document.querySelector('#workflowDialog .wf-facts')?.textContent || '',
                primary: [...document.querySelectorAll('#workflowDialog .wf-main-act .wf-primary')].map(b => b.textContent.trim()), formHidden: document.getElementById('wfAskForm').hidden }));
            assert.ok(/3일 지남/.test(first.due) && first.primary.join() === '처리 완료 보고' && first.formHidden, JSON.stringify(first));
            await p.screenshot({ path: join(OUT, '12a-웹-업무지시-상세.png') });
            await p.click('#workflowDialog [data-op="ask"][data-preset="done"]');
            const opened = await p.evaluate(() => ({ checked: document.querySelector('#workflowDialog input[name="wfReplyStatus"]:checked')?.value,
                barHidden: getComputedStyle(document.querySelector('#workflowDialog .wf-main-act')).display === 'none' }));
            assert.ok(opened.checked === 'done' && opened.barHidden, '누른 단추가 처리 완료를 골라 두고 아래 막대는 회신 칸 보내기로 바뀐다 ' + JSON.stringify(opened));
            await p.screenshot({ path: join(OUT, '12a2-웹-업무지시-회신칸.png') });
            await p.click('#workflowDialog .wf-ask-form [data-op="reply"]');
            await p.waitForFunction(() => /주고받은 기록/.test(document.getElementById('workflowDialog').textContent), null, { timeout: 8000 });
            const saved = fixtureData.get('orgs/demo-hq/messages/e2e-late');
            assert.ok(saved.receipts['sample-site'].status === 'done' && saved.replies[0].text === '처리 완료', JSON.stringify(saved.replies));
            const o = { set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
            await handlers.hqMessages({ method: 'POST', headers: { authorization: 'Bearer hqDemo', origin: 'http://localhost:5599' }, body: { action: 'check', id: 'e2e-late', aptId: 'sample-site' } }, o);
            assert.equal(o.code ?? 200, 200, JSON.stringify(o.body));
            await p.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'detail', id: 'e2e-late' } }));
            await p.waitForFunction(() => /본사 확인/.test(document.querySelector('#workflowDialog .wf-facts')?.textContent || ''), null, { timeout: 8000 });
            const t = await p.textContent('#workflowDialog');
            assert.ok(!/지남/.test(t), t.slice(0, 300));
            await p.screenshot({ path: join(OUT, '12b-웹-업무지시-본사확인.png') });
        });
        await lateApp.context.close();
        // ── N 완료 시 제출(12-03 골조 ②) — 본사가 '사진·업무일지'를 요구 → 소장이 이미 쓴 일지 줄을 체크해 회신 → 서버가 줄·사진 수를 센다 ──
        const LOG = { date: day(0), content: '- 지하 소화전 보온재 확인\n- 주차장 배수구 청소', workPhotos: ['https://storage.fake.test/e2e-a.jpg', 'https://storage.fake.test/e2e-b.jpg'] };
        fixtureData.set('apartments/sample-site/workLogs/e2e-log', LOG);   // 서버(messages.js)가 읽는 쪽
        await asDemo({ action: 'create', requestId: 'e2e-req', kind: 'task', title: '동파 점검 결과 제출', body: '보온재 확인 후 회신', due: day(2), aptIds: ['sample-site'], require: ['photo', 'log'] });
        const reqApp = await openApp(browser, { apartment: { hqInboxAt: { seconds: 1 } } });
        await check("N 완료 시 제출 — 상세 '완료 시 제출' 칸 · 회신 칸에 내 일지 줄 · 고르면 '사진 2장 ✓ · 업무일지 1줄 ✓' · 저장 = 그 줄과 서버가 센 사진 수", async () => {
            const p = reqApp.page;
            await p.evaluate(log => window.firebase.__write('apartments/sample-site/workLogs/e2e-log', log), LOG);   // 화면(state.logsData)이 읽는 쪽
            await p.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'detail', id: 'e2e-req' } }));
            await p.waitForSelector('#workflowDialog .wf-main-act', { timeout: 8000 });
            const facts = await p.textContent('#workflowDialog .wf-facts');
            assert.ok(/완료 시 제출사진 · 업무일지 기록/.test(facts), facts);
            await p.click('#workflowDialog [data-op="ask"][data-preset="done"]');
            await p.waitForFunction(() => /주차장 배수구 청소/.test(document.querySelector('#workflowDialog .wf-evi')?.textContent || ''), null, { timeout: 8000 });
            const before = await p.textContent('#wfEviNote');
            assert.ok(/사진 0장 — 필요/.test(before) && /업무일지 기록 0줄 — 필요/.test(before), before);
            await p.check('#workflowDialog input[name="wfEvi"][value="workLogs|e2e-log|1"]');
            const after = await p.textContent('#wfEviNote');
            assert.ok(/사진 2장 ✓/.test(after) && /업무일지 기록 1줄 ✓/.test(after), after);
            await p.screenshot({ path: join(OUT, '14-웹-업무지시-내기록에서가져오기.png') });
            await p.click('#workflowDialog .wf-ask-form [data-op="reply"]');
            await p.waitForFunction(() => /주고받은 기록/.test(document.getElementById('workflowDialog').textContent), null, { timeout: 8000 });
            const saved = fixtureData.get('orgs/demo-hq/messages/e2e-req'), link = saved.replies[0].links?.[0];
            assert.ok(link?.line === 1 && link.text === '주차장 배수구 청소' && link.photos === 2 && saved.replies[0].link?.id === 'e2e-log', JSON.stringify(saved.replies[0]));
            assert.equal(JSON.stringify(saved.receipts['sample-site'].evidence), '{"photo":2,"log":1,"approval":0}');   // 모의 DB 객체는 프로토타입이 달라 deepEqual 이 못 비교한다
            const linkBtn = await p.textContent('#workflowDialog .wf-linked');
            assert.ok(/일지 · 주차장 배수구 청소/.test(linkBtn), linkBtn);
        });
        await reqApp.context.close();
        // 휴대폰 — 같은 업무지시 상세(본사 확인 뒤)와 공지·업무지시 목록
        const latePhone = await openApp(browser, { width: 390, height: 844, apartment: { hqInboxAt: { seconds: 1 } } });
        await check('M 휴대폰 — 공지·업무지시 목록·상세가 화면 폭 안에(가로 넘침 없음)', async () => {
            const p = latePhone.page;
            await p.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'messages' } }));
            await p.waitForSelector('#workflowDialog .wf-card', { timeout: 8000 });
            await p.screenshot({ path: join(OUT, '13a-폰-공지업무지시-목록.png') });
            await p.click('#workflowDialog .wf-card-open');
            await p.waitForSelector('#workflowDialog .wf-doc', { timeout: 8000 });
            const over = await p.evaluate(() => { const d = document.getElementById('workflowDialog'); return d.scrollWidth - d.clientWidth; });
            const full = await p.evaluate(() => Math.round(document.getElementById('workflowDialog').getBoundingClientRect().width));
            assert.ok(over <= 1 && full >= 389, '가로 넘침 ' + over + 'px · 창 폭 ' + full + 'px(휴대폰은 화면 전체)');
            await p.screenshot({ path: join(OUT, '13b-폰-업무지시-상세.png') });
        });
        await latePhone.context.close();
    } finally {
        await browser.close(); server.close();
    }
    const serious = errors.filter(e => !/favicon|Failed to load resource|net::ERR/i.test(e));
    if (serious.length) { failed++; results.push('FAIL 화면 스크립트 오류: ' + serious.join(' | ')); console.log('FAIL 화면 스크립트 오류', serious); }
    await writeFile(join(OUT, 'result.txt'), results.join('\n') + '\n');
    console.log(failed ? `FAIL ${failed}건` : `OK 화면 검사 통과 — 캡처 ${OUT}`);
    process.exitCode = failed ? 1 : 0;
}
main();
