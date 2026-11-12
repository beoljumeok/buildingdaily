// 가짜 Firestore 위에 실제 앱 코드를 띄운다 — check-directive-meta · check-inspection-date 가 같이 쓴다.
//   · public/ 을 자체 서버로 서빙한다. mut = [파일, 고친 뒤 글자, 되돌린 글자] 면 그 사본으로(머테이션 — 파일은 안 건드린다)
//   · 함수 호출(cloudfunctions)은 페이지 안에서 가로챈다 — 운영 서버로 나가는 요청이 없다.
//     geminiText 는 window.__model 을 그대로 돌려준다(검사가 모델 응답을 정한다).
//   · ★가짜 Firestore 는 where 를 실제로 거르고 update·delete 도 실제로 한다(운영 가이드 §8-4 — 결함을 거르는 조건까지 흉내).
// 페이지 안 도우미: __rows(컬렉션) · __doc(날짜) · __say(입력, 모델응답) · __confirm() · __T(오늘)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reviewFixture } from './meaning-review-fixture.mjs';
import { bootApp } from './boot-fake-app.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

// ctxOpts — 브라우저 창 옵션 덮어쓰기(예: 영상용 고해상도 { deviceScaleFactor: 2 }). 검사는 안 넘긴다
export async function openFakeApp(browser, mut = null, ctxOpts = {}) {
    let hit = !mut;   // 머테이션 글자가 실제로 바뀌었는지 — 안 바뀌면 검사가 헛돈다
    const server = createServer(async (req, res) => {
        try {
            const parts = decodeURIComponent(req.url.split('?')[0]).split('/').filter((x) => x && x !== '..');
            const file = parts.length ? join(ROOT, ...parts) : join(ROOT, 'index.html');
            if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
            let body = await readFile(file);
            if (mut && file.endsWith(join('features', mut[0]))) {
                const s = String(body);
                if (s.includes(mut[1])) { body = Buffer.from(s.replace(mut[1], () => mut[2])); hit = true; }
            }
            res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
        } catch { res.writeHead(404).end(); }
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, ...ctxOpts })).newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
    await page.addInitScript({ content: `window.__reviewFixture = ${reviewFixture.toString()};` });
    await page.addInitScript(() => {
        const real = window.fetch;
        window.__model = null;
        const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
        window.fetch = async (url, opt) => {
            const u = String((url && url.url) || url);
            if (!u.includes('cloudfunctions.net')) return real(url, opt);
            if (!u.includes('geminiText')) return json({});
            let body = {};
            try { body = JSON.parse((opt && opt.body) || '{}'); } catch { /* 빈 몸통 */ }
            if (body.prompt?.startsWith('건물 업무기록을 독립 검토')) {
                if (window.__meaningFailure) return new Response('{}', { status: 503 });
                const lines = JSON.parse(body.prompt.slice(body.prompt.lastIndexOf('입력 JSON: ') + '입력 JSON: '.length));
                return json({ text: JSON.stringify({ lines: lines.map((quote, index) => window.__reviewFixture({ ...(window.__meaningFixtures?.[quote]?.verification || { facilities: [], directive: false }), index }, window.__meaningFixtures?.[quote], quote)) }) });
            }
            if (body.prompt?.startsWith('건물 업무기록의 사실 관계')) {
                if (window.__meaningFailure) return new Response('{}', { status: 503 });
                const lines = JSON.parse(body.prompt.slice(body.prompt.lastIndexOf('입력 JSON: ') + '입력 JSON: '.length));
                // 이전 고정 fixture를 새 당사자 스키마로 변환하는 테스트 전용 어댑터.
                const facts = lines.map((quote, index) => { const fact = { ...(window.__meaningFixtures?.[quote] || { facilities: [], events: [] }), index, quote }; return { ...fact, events: fact.events.map(e => ({ agent: e.direction === 'from' ? e.actor : '', agentType: e.direction === 'from' ? (e.authority ? 'hq' : 'contractor') : 'author', recipient: e.direction === 'from' ? '' : e.actor, recipientType: e.direction === 'from' ? 'author' : (e.authority ? 'hq' : 'contractor'), ...e })) }; });
                return json({ text: JSON.stringify({ lines: facts }) });
            }
            return body.warmup ? json({ warm: true }) : json({ text: JSON.stringify(window.__model || {}) });
        };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, { waitUntil: 'load', timeout: 120000 });
    await bootApp(page);
    await page.waitForTimeout(300);
    const stub = await page.evaluate(async () => {
        const dom = await import('/js/utils/dom.js');
        const store = await import('/js/store.js');
        const today = await import('/js/features/today.js');
        const fb = await import('/js/api/firebase.js');
        const { getTodayStr } = await import('/js/utils/date.js');
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const DB = {};
        const rowsOf = (name) => (DB[name] ||= []);
        const snapOf = (name, rows) => {
            const docs = rows.map((r) => ({ id: r._id, data: () => r, get: (k) => r[k],
                ref: { id: r._id, path: `apartments/${fb.APT_ID}/${name}/${r._id}`, get: async () => ({ exists: rowsOf(name).includes(r), data: () => r }), update: async (u) => { Object.assign(r, u); },
                       delete: async () => { const a = rowsOf(name); a.splice(a.indexOf(r), 1); } } }));
            return { empty: !docs.length, size: docs.length, docs, forEach: (cb) => docs.forEach(cb) };
        };
        const match = (r, [f, op, v]) => (op === '==' ? r[f] === v : op === '>=' ? r[f] >= v : op === '<=' ? r[f] <= v : op === 'in' ? v.includes(r[f]) : true);
        const query = (name, filters) => ({
            where: (f, op, v) => query(name, [...filters, [f, op, v]]),
            orderBy: () => query(name, filters), limit: () => query(name, filters), startAt: () => query(name, filters), endAt: () => query(name, filters),
            get: async () => snapOf(name, rowsOf(name).filter((r) => filters.every((q) => match(r, q)))),
            // ★구독도 where 를 거른다 — '정리 안 된 기록'처럼 구독 결과가 동작을 정하는 곳이 있다(카톡 정리 2026-10-02).
            //   한 번만 부른다(실서버는 바뀔 때마다 다시 부른다) — 다시 부르려면 검사가 구독을 새로 건다.
            onSnapshot: (cb) => { try { cb(snapOf(name, rowsOf(name).filter((r) => filters.every((q) => match(r, q))))); } catch (e) { /* 화면 구독은 검사 대상이 아니다 */ } return () => {}; },
        });
        let seq = 0;
        const colRef = (name) => ({
            ...query(name, []),
            add: async (obj) => { const r = { _id: `${name}-${++seq}`, ...obj }; rowsOf(name).push(r); return colRef(name).doc(r._id); },
            // ★update 를 실제로 반영한다 — 상태 전이(aiStatus)·닫기(supersededAt)가 update 라서, 비워 두면 그 결함이 영영 초록이다
            doc: (id0) => { const id = id0 || `${name}-${++seq}`; return { id, path: `apartments/${fb.APT_ID}/${name}/${id}`,
                get: async () => { const r = rowsOf(name).find((x) => x._id === id); return { exists: !!r, data: () => r || {}, get: (k) => r?.[k] }; },
                set: async (obj) => { rowsOf(name).push({ _id: id, ...obj }); },
                update: async (u) => { const r = rowsOf(name).find((x) => x._id === id); if (r) Object.assign(r, u); },
                delete: async () => {},
                collection: (n) => colRef(`${name}/${id}/${n}`) }; },
        });
        fb.db.collection = (top) => (top === 'apartments'
            ? { doc: () => ({ collection: colRef, get: async () => ({ exists: true, data: () => ({ name: '예시현장' }) }) }) }
            : colRef(top));
        fb.db.runTransaction = async fn => {
            const writes = [];
            const result = await fn({ get: ref => ref.get(), update: (ref, patch) => writes.push(() => ref.update(patch)) });
            for (const write of writes) await write();
            return result;
        };
        fb.db.batch = () => ({ set() {}, update() {}, delete() {}, commit: async () => {} });
        try { Object.defineProperty(fb.auth, 'currentUser', { configurable: true, get: () => ({ uid: 'test', getIdToken: async () => 'tok' }) }); }
        catch (e) { return String(e).slice(0, 80); }
        dom.changeTab('tabToday', null);
        await today.onTodayTabEnter();
        Object.assign(store.state, { todayDrafts: [], todayInspection: null, todayRecent: [], todayMsgs: [], todayPendingRecIds: [] });
        window.__T = getTodayStr();
        window.__rows = rowsOf;
        window.__doc = (date) => rowsOf('workLogs').find((r) => r.date === date) || null;
        window.__say = async (input, model) => {
            window.__model = model;
            document.getElementById('todayInput').value = input;
            await today.sendTodayMsg();
        };
        window.__confirm = async () => {
            const m = document.getElementById('uiModal');
            if (!m || m.style.display === 'none') return false;
            document.getElementById('modalConfirm').click();
            for (let i = 0; i < 40 && store.state.todayBusy; i++) await sleep(50);
            await sleep(200);
            return true;
        };
        return null;
    });
    if (stub) throw new Error('인증 스텁 실패: ' + stub);
    return { page, errs, hit: () => hit, close: async () => { await page.close(); server.close(); } };
}
