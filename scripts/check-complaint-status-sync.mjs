/**
 * 2-20 A · 민원 상태 → records 상태 동기화 검사
 *
 * 지키는 것: 민원 status 를 바꾸는 6경로가 전부 commitComplaintStatus(api/records.js)를 거치고,
 *   그 헬퍼가 민원과 대응 records 의 상태를 **batch 한 번**에 커밋하는지.
 *
 *   node scripts/check-complaint-status-sync.mjs            정상 검사 (전부 PASS 여야 exit 0)
 *   node scripts/check-complaint-status-sync.mjs --mutate   머테이션마다 겨냥한 검사가 실제로 빨개지는지 (전부 잡혀야 exit 0)
 *
 * ★실데이터 무접촉. 가짜 Firestore 는 검사 대상이 기대는 서버 동작을 **실제로 구현**한다(§8-4):
 *   경로별 저장 · where('==')·limit 적용(legacyRef 로 찾기) · batch 는 커밋 때 전부 반영하거나 전부 안 함 ·
 *   FieldValue.delete/serverTimestamp · 커밋 보류·거부 · records 조회 실패/지연 주입.
 *   legacyRef 필터나 deletedAt 을 무시하는 가짜 위에서는 '삭제된 record 제외'가 영영 초록이다.
 * ★'페이지를 닫으면'은 **모델 수준**이다 — 보류 중인 커밋이 가짜 DB 에 아무것도 안 남기는지만 본다.
 *   실제 네트워크가 끊겼을 때 SDK 가 어떻게 끝나는지는 이 검사로 증명되지 않는다.
 * 예시 데이터만 쓴다(실사용 현장 문장·호실 금지).
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { parse } from 'acorn';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const PUB = join(ROOT, 'public');
const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const MUTATE = process.argv.includes('--mutate');
const APT = 'chk-apt';
const DAY = '2026-09-14';
const SLOW = ['U7', 'U10'];   // 천장(3초·8초)을 실제로 기다리는 검사 — 머테이션 때는 겨냥할 때만 돈다

// 상태를 바꾸는 6경로 [파일(public 기준), 함수]
const PATHS = [
    ['js/features/today.js', 'resolveTodayComplaint'],
    ['js/features/today.js', 'toggleComplaintStatus'],
    ['js/features/dashboard.js', 'resolveComplaintFromDash'],
    ['js/features/complaints.js', 'updateComplaintStatus'],
    ['js/features/complaints.js', 'toggleComplaintSubResolved'],
    ['js/features/complaints.js', 'saveComplaint'],
];
const SAVE_GUARD = 'prev && prev.status !== status';

// ── 머테이션: [이름, 파일(public 기준), [[찾을 것, 바꿀 것], …], 빨개져야 할 검사 id] ──
const MUTATIONS = [
    ['batch 대신 개별 쓰기(민원·record 를 따로 즉시 쓴다)', 'js/api/records.js',
        [['    const batch = db.batch();',
          '    const batch = { _p: [], update(r, d) { this._p.push(r.update(d)); }, set(r, d) { this._p.push(r.set(d)); }, commit() { return Promise.all(this._p); } };']],
        ['U8', 'U9']],
    ['records 를 batch 에 안 싣는다', 'js/api/records.js',
        [['    recs.forEach((d) => batch.update(d.ref, { status, updatedAt: sv() }));\n', '']], ['U1']],
    ['이미 같은 값인 record 도 쓴다', 'js/api/records.js',
        [['.filter((d) => !d.data().supersededAt && d.data().status !== status);', '.filter((d) => !d.data().supersededAt);']], ['U5']],
    ['삭제된 record 를 거르지 않는다(findRecords)', 'js/api/records.js',
        [['return s.docs.filter((d) => !d.data().deletedAt);', 'return s.docs;']], ['U4']],
    ['조회 실패를 recordFailures 에 안 남긴다', 'js/api/records.js',
        [["    if (lookupErr) batch.set(aptCol('recordFailures').doc(), {", "    if (false) batch.set(aptCol('recordFailures').doc(), {"]], ['U6']],
    ['실패 기록 모양이 noteFailure 와 갈린다(schema 빠짐)', 'js/api/records.js',
        [['.slice(0, 300), schema: SCHEMA,\n    });', '.slice(0, 300),\n    });']], ['U6b']],
    ['records 상태 변경 이력을 안 남긴다', 'js/api/records.js',
        [["    recs.forEach((d) => logChange(`records/${d.id}`, d.data().status || '', status,\n        { date: d.data().date || '', kind: '민원', op: 'update' }));\n", '']], ['U12']],
    ['record 를 조회 시점 스냅샷으로 통째 쓴다(set)', 'js/api/records.js',
        [['batch.update(d.ref, { status, updatedAt: sv() })', 'batch.set(d.ref, { ...d.data(), status, updatedAt: sv() })']], ['U11']],
    ['커밋이 천장에 걸려도 성공으로 돌려준다', 'js/api/records.js',
        [['        if (!e.capped) throw e;\n', '        if (!e.capped) throw e;\n        return { synced: 0, pending: true };\n']], ['U10']],
    ['오늘 피드 완료: 알림을 커밋 전에 띄운다', 'js/features/today.js',
        [["            await commitComplaintStatus(id, {     // records 상태도 같은 batch 로 따라간다(2-20)",
          "            uiToast('완료 처리했습니다.');\n            await commitComplaintStatus(id, {"]], ['P1']],
    ['현황판 완료: 옛 직접 쓰기로 되돌린다', 'js/features/dashboard.js',
        [["            await commitComplaintStatus(id, {     // records 상태도 같은 batch 로 따라간다(2-20)",
          "            await aptCol('complaints').doc(id).update({"]], ['S1', 'S2', 'S3', 'P3']],
    ['수정 폼: status 가 같아도 동기화한다', 'js/features/complaints.js',
        [[`if (${SAVE_GUARD}) await commitComplaintStatus`, 'if (true) await commitComplaintStatus']], ['S2', 'P6b']],
    ['수정 폼: status 가 달라도 동기화 안 한다', 'js/features/complaints.js',
        [[`if (${SAVE_GUARD}) await commitComplaintStatus`, 'if (false) await commitComplaintStatus']], ['P6a']],
    ['하위 항목: 부모 상태 대신 누른 항목 상태를 쓴다', 'js/features/complaints.js',
        [['            status: parentStatus,', '            status: newStatus,']], ['P5']],
];

let current = null;   // 지금 적용 중인 머테이션
function applyMutation(src, mu) {
    for (const [from, to] of mu[2]) {
        const n = src.split(from).length - 1;
        if (n !== 1) throw new Error(`머테이션 대상이 ${n}번 나옴 — 코드가 바뀌었으면 MUTATIONS 를 고칠 것: ${from.slice(0, 60)}`);
        src = src.replace(from, () => to);
    }
    return src;
}
function readSrc(rel) {
    const src = readFileSync(join(PUB, ...rel.split('/')), 'utf8').replace(/\r\n/g, '\n');
    return current && current[1] === rel ? applyMutation(src, current) : src;
}

// ══════════════════ 정적 — 6경로가 헬퍼를 거치는가 (구문 트리) ══════════════════
function walk(node, visit, anc = []) {
    if (!node || typeof node.type !== 'string') return;
    visit(node, anc);
    const next = [...anc, node];
    for (const k of Object.keys(node)) {
        const v = node[k];
        if (Array.isArray(v)) { for (const x of v) if (x && typeof x.type === 'string') walk(x, visit, next); }
        else if (v && typeof v.type === 'string') walk(v, visit, next);
    }
}
const fnOf = (anc) => { for (let i = anc.length - 1; i >= 0; i--) if (anc[i].type === 'FunctionDeclaration') return anc[i].id?.name || '?'; return '(top)'; };
const COMPLAINT_DOC = /^aptCol\((['"])complaints\1\)\.doc\(/;

// 민원 문서에 직접 update/set 하는 자리 + 헬퍼 호출 수 + records.js 에서 헬퍼를 가져오는가
function scan(src) {
    const tree = parse(src, { ecmaVersion: 'latest', sourceType: 'module' });
    const refVars = new Map();   // 함수 → `const ref = aptCol('complaints').doc(id)` 꼴 변수 이름
    const writes = [];
    const helper = new Map();
    let imported = false;
    walk(tree, (n, anc) => {
        if (n.type === 'ImportDeclaration' && n.source.value === '../api/records.js'
            && n.specifiers.some((s) => s.imported?.name === 'commitComplaintStatus')) imported = true;
        if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init && COMPLAINT_DOC.test(src.slice(n.init.start, n.init.end))) {
            const fn = fnOf(anc);
            if (!refVars.has(fn)) refVars.set(fn, new Set());
            refVars.get(fn).add(n.id.name);
        }
    });
    walk(tree, (n, anc) => {
        if (n.type !== 'CallExpression') return;
        const fn = fnOf(anc);
        if (n.callee.type === 'Identifier' && n.callee.name === 'commitComplaintStatus') helper.set(fn, (helper.get(fn) || 0) + 1);
        if (n.callee.type !== 'MemberExpression' || !['update', 'set'].includes(n.callee.property?.name)) return;
        const obj = n.callee.object;
        const direct = COMPLAINT_DOC.test(src.slice(obj.start, obj.end)) || (obj.type === 'Identifier' && refVars.get(fn)?.has(obj.name));
        if (!direct) return;
        const arg = n.arguments[0];
        const guard = [...anc].reverse().find((a) => a.type === 'IfStatement' && a.alternate && n.start >= a.alternate.start && n.end <= a.alternate.end);
        writes.push({
            fn,
            line: src.slice(0, n.start).split('\n').length,
            statusKey: arg?.type === 'ObjectExpression' ? arg.properties.some((p) => (p.key?.name || p.key?.value) === 'status') : null,
            guardTest: guard ? src.slice(guard.test.start, guard.test.end).replace(/\s+/g, ' ') : null,
            guardCallsHelper: guard ? /commitComplaintStatus\(/.test(src.slice(guard.consequent.start, guard.consequent.end)) : false,
        });
    });
    return { writes, helper, imported };
}

function jsFiles(dir) {
    const out = [];
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) out.push(...jsFiles(p));
        else if (name.endsWith('.js')) out.push(relative(PUB, p).split(sep).join('/'));
    }
    return out;
}

function staticChecks() {
    const res = [];
    const ok = (id, name, cond, detail = '') => res.push({ id, name, pass: !!cond, detail });
    const scans = new Map();
    const scanOf = (rel) => { if (!scans.has(rel)) scans.set(rel, scan(readSrc(rel))); return scans.get(rel); };

    const noHelper = PATHS.filter(([f, fn]) => !(scanOf(f).helper.get(fn) >= 1));
    ok('S1', '6경로 전부 commitComplaintStatus 를 부른다', !noHelper.length, noHelper.map(([, fn]) => fn).join(', ') || '6/6');

    const bad2 = [];
    for (const [f, fn] of PATHS) {
        const w = scanOf(f).writes.filter((x) => x.fn === fn);
        if (fn !== 'saveComplaint') { if (w.length) bad2.push(`${fn}:${w.map((x) => x.line).join('/')} 직접 쓰기`); continue; }
        // 수정 폼만 예외: status 가 안 바뀐 경우의 옛 update 한 곳 — 반드시 그 조건의 else 쪽이어야 한다
        const guarded = w.length === 1 && w[0].guardTest === SAVE_GUARD && w[0].guardCallsHelper;
        if (!guarded) bad2.push(`saveComplaint: ${JSON.stringify(w.map((x) => ({ line: x.line, guard: x.guardTest })))}`);
    }
    ok('S2', '6경로에 민원 직접 쓰기가 없다(수정 폼은 "status 그대로"일 때의 else 한 곳만)', !bad2.length, bad2.join(' · '));

    // 앱 전체에서 민원 문서를 직접 고치는 곳 — 헬퍼 밖에서 status 를 쓰는 새 경로가 생기면 여기서 빨개진다
    const bad3 = [];
    for (const rel of jsFiles(join(PUB, 'js'))) {
        if (rel === 'js/api/records.js') continue;
        for (const w of scanOf(rel).writes) {
            if (w.fn === 'applyEdit' && rel === 'js/features/today.js' && w.statusKey === false) continue;   // 내용 수정(status 없음)
            if (w.fn === 'saveComplaint' && rel === 'js/features/complaints.js' && w.guardTest === SAVE_GUARD) continue;
            bad3.push(`${rel}:${w.line} ${w.fn}`);
        }
    }
    ok('S3', '앱 전체 — 민원 문서 직접 쓰기는 내용 수정(applyEdit)과 수정 폼 else 뿐', !bad3.length, bad3.join(' · '));

    const noImport = [...new Set(PATHS.map(([f]) => f))].filter((f) => !scanOf(f).imported);
    ok('S4', '세 파일이 api/records.js 에서 헬퍼를 가져온다', !noImport.length, noImport.join(', '));
    return res;
}

// ══════════════════ 브라우저 — 헬퍼 계약과 6경로 실제 동작 ══════════════════
function serve() {
    const server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://x');
            const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
            const file = join(PUB, rel || 'index.html');
            if (!file.startsWith(PUB)) { res.writeHead(403).end(); return; }
            let body = await readFile(file);
            if (current && file.endsWith(join(...current[1].split('/')))) {
                body = Buffer.from(applyMutation(body.toString('utf8').replace(/\r\n/g, '\n'), current), 'utf8');
            }
            res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
            res.end(body);
        } catch (e) {
            res.writeHead(e.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(String(e.message));
        }
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

// 가짜 Firestore — 경로별 버킷 · where/limit 실제 적용 · batch 원자 커밋 · 실패/보류 주입
const installFakeDb = (page, seed) => page.evaluate(async ({ seed, APT }) => {
    const fb = await import('/js/api/firebase.js');
    const TS = { __ts: true }, DEL = { __del: true };
    firebase.firestore.FieldValue.serverTimestamp = () => TS;
    firebase.firestore.FieldValue.delete = () => DEL;
    const F = window.__fdb = { docs: new Map(), seq: 0, log: [], commits: 0, gate: null, rejectRecordWrites: false, failQuery: '', hangQuery: false };
    const bucket = (p) => { if (!F.docs.has(p)) F.docs.set(p, new Map()); return F.docs.get(p); };
    for (const [p, arr] of Object.entries(seed)) for (const { _id, ...d } of arr) bucket(p).set(_id, JSON.parse(JSON.stringify(d)));
    const merge = (cur, d) => {
        const o = { ...(cur || {}) };
        for (const [k, v] of Object.entries(d)) { if (v === DEL) delete o[k]; else o[k] = v === TS ? { __ts: Date.now() } : v; }
        return o;
    };
    const isRec = (colPath) => colPath.endsWith('/records');
    const refOf = (colPath, id) => ({
        id, _col: colPath,
        get: async () => ({ id, exists: bucket(colPath).has(id), data: () => bucket(colPath).get(id) }),
        set: async (d) => {
            if (F.rejectRecordWrites && isRec(colPath)) throw new Error('records 쓰기 거부(시험)');
            F.log.push(['set', `${colPath}/${id}`]); bucket(colPath).set(id, merge({}, d));
        },
        update: async (d) => {
            if (F.rejectRecordWrites && isRec(colPath)) throw new Error('records 쓰기 거부(시험)');
            if (!bucket(colPath).has(id)) throw new Error('NOT_FOUND');
            F.log.push(['update', `${colPath}/${id}`]); bucket(colPath).set(id, merge(bucket(colPath).get(id), d));
        },
        delete: async () => { bucket(colPath).delete(id); },
        collection: (name) => col(`${colPath}/${id}/${name}`),
    });
    const col = (colPath) => {
        const q = (filters, lim) => {
            const run = () => [...bucket(colPath).entries()]
                .filter(([, d]) => filters.every(([f, op, v]) => (op === '==' ? d[f] === v : op === '!=' ? d[f] !== v
                    : op === '>=' ? d[f] >= v : op === '<=' ? d[f] <= v : op === 'in' ? v.includes(d[f]) : true)))
                .slice(0, lim ?? Infinity)
                .map(([id, d]) => ({ id, exists: true, data: () => d, ref: refOf(colPath, id) }));
            const snap = () => { const docs = run(); return { docs, size: docs.length, empty: !docs.length, forEach: (cb) => docs.forEach(cb) }; };
            return {
                where: (f, op, v) => q([...filters, [f, op, v]], lim),
                orderBy: () => q(filters, lim),
                limit: (n) => q(filters, n),
                get: async () => {
                    if (isRec(colPath) && F.failQuery) throw new Error(F.failQuery);
                    if (isRec(colPath) && F.hangQuery) await new Promise(() => {});
                    return snap();
                },
                onSnapshot: (cb) => { cb(snap()); return () => {}; },
            };
        };
        return Object.assign(q([], null), {
            add: async (d) => { const id = 'a' + (++F.seq); F.log.push(['add', `${colPath}/${id}`]); bucket(colPath).set(id, merge({}, d)); return { id }; },
            doc: (id) => refOf(colPath, id || ('g' + (++F.seq))),
        });
    };
    fb.db.collection = (name) => col(name);
    fb.db.batch = () => {
        const ops = [];
        return {
            update: (r, d) => { ops.push(['update', r, d]); },
            set: (r, d) => { ops.push(['set', r, d]); },
            commit: async () => {
                F.commits++;
                if (F.gate) await F.gate.promise;
                // 원자성 — 하나라도 안 되면 아무것도 남기지 않는다(실서버 batch 와 같은 약속)
                if (F.rejectRecordWrites && ops.some(([, r]) => isRec(r._col))) throw new Error('records 쓰기 거부(시험)');
                for (const [op, r] of ops) if (op === 'update' && !bucket(r._col).has(r.id)) throw new Error('NOT_FOUND');
                for (const [op, r, d] of ops) {
                    F.log.push(['batch-' + op, `${r._col}/${r.id}`]);
                    bucket(r._col).set(r.id, merge(op === 'set' ? {} : bucket(r._col).get(r.id), d));
                }
            },
        };
    };
    fb.setAptId(APT);
    const { state } = await import('/js/store.js');
    state.currentUserRole = 'staff';
    document.getElementById('loginScreen').style.display = 'none';
    document.getElementById('mainDashboard').style.display = 'flex';
    document.getElementById('loadingOverlay').style.display = 'none';
}, { seed, APT });

const dump = (page) => page.evaluate(() => Object.fromEntries([...window.__fdb.docs.entries()].map(([p, m]) => [p, Object.fromEntries(m.entries())])));
const C = (db, id) => (db[`apartments/${APT}/complaints`] || {})[id] || {};
const R = (db, id) => (db[`apartments/${APT}/records`] || {})[id] || {};
const failuresOf = (db) => Object.values(db[`apartments/${APT}/recordFailures`] || {});
const historyOf = (db) => Object.values(db[`apartments/${APT}/history`] || {});
const fdb = (page, fn, arg) => page.evaluate(fn, arg);
const setGate = (page) => fdb(page, () => { let release; const promise = new Promise((r) => { release = r; }); window.__fdb.gate = { promise, release }; });
const openGate = (page) => fdb(page, () => { const g = window.__fdb.gate; window.__fdb.gate = null; if (g) g.release(); });
const setFlag = (page, k, v) => fdb(page, ([k, v]) => { window.__fdb[k] = v; }, [k, v]);
const commitsOf = (page) => fdb(page, () => window.__fdb.commits);
const logOf = (page) => fdb(page, () => window.__fdb.log.slice());
const toastHas = (page, t) => fdb(page, (t) => [...document.querySelectorAll('#toastContainer .toast')].some((x) => x.textContent.includes(t)), t);
const loadingShown = (page) => fdb(page, () => getComputedStyle(document.getElementById('loadingOverlay')).display !== 'none');
const modalShown = (page) => fdb(page, () => { const b = document.getElementById('modalConfirm'); return !!b && b.offsetParent !== null; });
const until = async (fn, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return !!(await fn()); };
const closeModal = async (page) => { if (await modalShown(page)) await page.click('#modalConfirm'); };

// 헬퍼를 직접 부른다. '__TS__' / '__DEL__' 은 FieldValue 로 바꿔 넣는다. start 면 기다리지 않고 window.__run 에 건다
const callHelper = (page, id, patch, start = false) => fdb(page, async ({ id, patch, start }) => {
    const rec = await import('/js/api/records.js');
    const FV = firebase.firestore.FieldValue;
    const p = { updatedAt: FV.serverTimestamp() };
    for (const [k, v] of Object.entries(patch)) p[k] = v === '__TS__' ? FV.serverTimestamp() : v === '__DEL__' ? FV.delete() : v;
    const run = rec.commitComplaintStatus(id, p).then((r) => ({ ok: true, r }), (e) => ({ ok: false, msg: e.message, capped: !!e.capped }));
    if (start) { window.__run = run; return null; }
    return run;
}, { id, patch, start });
const runResult = (page) => fdb(page, () => window.__run);

async function suite(browser, origin, { slow }) {
    const res = [];
    const ok = (id, name, cond, detail = '') => res.push({ id, name, pass: !!cond, detail });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    try {
        await page.goto(`${origin}/index.html`, { waitUntil: 'load' });
        await page.waitForTimeout(1200);   // 로그인 감시가 한 번 돌고 난 뒤에 가짜 DB 를 깐다
        const comp = (id, status, extra = {}) => ({ _id: id, date: DAY, title: `예시 민원 ${id}`, content: `예시 민원 ${id}`, status, ...extra });
        const rec = (id, ref, status, extra = {}) => ({ _id: id, date: DAY, kind: '민원', text: `예시 민원 ${ref}`, source: 'today', legacyRef: `complaints/${ref}`, status, ...extra });
        await installFakeDb(page, {
            [`apartments/${APT}/complaints`]: [
                ...['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10', 'p1', 'p2', 'p3', 'p4', 'p6b'].map((id) => comp(id, '처리중')),
                comp('p5', '처리중', { content: '- 예시 항목 가\n- 예시 항목 나' }),
                comp('p6', '완료'),
            ],
            [`apartments/${APT}/records`]: [
                rec('r1', 'c1', '처리중'),
                rec('r3a', 'c3', '처리중'), rec('r3b', 'c3', '처리중'), rec('r3c', 'c3', '처리중', { deletedAt: '2026-09-01T00:00:00Z' }),
                rec('r4a', 'c4', '완료'), rec('r4b', 'c4', '처리중'),
                rec('r5', 'c5', '처리중'), rec('r6', 'c6', '처리중'), rec('r7', 'c7', '처리중'), rec('r8', 'c8', '처리중'),
                rec('r9', 'c9', '처리중'), rec('r10', 'c10', '처리중', { text: '예시 문장 A' }),
                rec('rp1', 'p1', '처리중'), rec('rp2', 'p2', '처리중'), rec('rp3', 'p3', '처리중'), rec('rp4', 'p4', '처리중'),
                rec('rp5', 'p5', '처리중'), rec('rp6', 'p6', '완료'), rec('rp6b', 'p6b', '완료'),
            ],
        });

        // ── U. 헬퍼 계약 ────────────────────────────────────────────────
        let c0 = await commitsOf(page);
        const u1 = await callHelper(page, 'c1', { status: '완료', resolvedAt: '__TS__' });
        let db = await dump(page);
        let log = await logOf(page);
        ok('U1', '완료 → 민원·record 모두 완료, 커밋 한 번에 둘 다',
            u1.ok && C(db, 'c1').status === '완료' && R(db, 'r1').status === '완료' && (await commitsOf(page)) - c0 === 1
                && log.some((x) => x[0] === 'batch-update' && x[1].endsWith('/complaints/c1')) && log.some((x) => x[0] === 'batch-update' && x[1].endsWith('/records/r1')),
            `${JSON.stringify(u1)} · 민원 ${C(db, 'c1').status} · record ${R(db, 'r1').status}`);
        const hist = historyOf(db).find((h) => h.target === 'records/r1');
        ok('U12', 'records 상태 변경이 이력(logChange)에 남는다', hist && hist.before === '처리중' && hist.after === '완료' && hist.op === 'update' && hist.kind === '민원',
            JSON.stringify(hist || null));

        const u2 = await callHelper(page, 'c1', { status: '처리중', resolvedAt: '__DEL__' });
        db = await dump(page);
        ok('U2', '완료 → 처리중 되돌리기도 둘 다(resolvedAt 지움 포함)',
            u2.ok && C(db, 'c1').status === '처리중' && !('resolvedAt' in C(db, 'c1')) && R(db, 'r1').status === '처리중',
            `민원 ${C(db, 'c1').status} · resolvedAt ${'resolvedAt' in C(db, 'c1')} · record ${R(db, 'r1').status}`);

        const recsBefore = JSON.stringify(db[`apartments/${APT}/records`]);
        const u3 = await callHelper(page, 'c2', { status: '완료' });
        db = await dump(page);
        ok('U3', 'record 가 없는 민원 — 민원만 저장, 실패 기록·오류 없음',
            u3.ok && u3.r.synced === 0 && !u3.r.lookupFailed && C(db, 'c2').status === '완료' && !failuresOf(db).length
                && JSON.stringify(db[`apartments/${APT}/records`]) === recsBefore, JSON.stringify(u3));

        const u4 = await callHelper(page, 'c3', { status: '완료' });
        db = await dump(page);
        ok('U4', '같은 legacyRef 의 살아 있는 record 여러 개 — 전부 · 삭제된 record 는 제외',
            u4.ok && u4.r.synced === 2 && R(db, 'r3a').status === '완료' && R(db, 'r3b').status === '완료' && R(db, 'r3c').status === '처리중',
            `${JSON.stringify(u4)} · r3a ${R(db, 'r3a').status} · r3b ${R(db, 'r3b').status} · r3c(삭제됨) ${R(db, 'r3c').status}`);

        const logLen = (await logOf(page)).length;
        const u5 = await callHelper(page, 'c4', { status: '완료' });
        db = await dump(page);
        const newLog = (await logOf(page)).slice(logLen);
        ok('U5', '이미 같은 상태인 record 는 안 쓴다(이력도 안 남김)',
            u5.ok && u5.r.synced === 1 && R(db, 'r4b').status === '완료' && !newLog.some((x) => x[1].endsWith('/records/r4a'))
                && !historyOf(db).some((h) => h.target === 'records/r4a'),
            `${JSON.stringify(u5)} · 새 쓰기 ${newLog.map((x) => x[1].split('/').pop()).join(',')}`);

        await setFlag(page, 'failQuery', 'records 조회 실패(시험)');
        const u6 = await callHelper(page, 'c5', { status: '완료' });
        await setFlag(page, 'failQuery', '');
        db = await dump(page);
        const f6 = failuresOf(db).find((f) => f.sample === 'complaints/c5');
        ok('U6', 'records 조회 실패 — 민원은 저장, record 그대로, recordFailures(stage status) 한 건, 오류 안 던짐',
            u6.ok && u6.r.lookupFailed && C(db, 'c5').status === '완료' && R(db, 'r5').status === '처리중' && f6 && f6.stage === 'status',
            `${JSON.stringify(u6)} · ${JSON.stringify(f6 || null)}`);
        // noteFailure(dual-write 실패)가 남기는 문서와 필드가 같은가 — 모양이 갈리면 recordFailures 집계가 어긋난다
        await setFlag(page, 'rejectRecordWrites', true);
        const dwRes = await fdb(page, async (DAY) => {
            const rec = await import('/js/api/records.js');
            return rec.dualWriteRecords([rec.buildRecord({ date: DAY, rawText: '예시 원문', text: '예시 문장', kind: '일지', source: 'today' })]);
        }, DAY);
        await setFlag(page, 'rejectRecordWrites', false);
        db = await dump(page);
        const fNote = failuresOf(db).find((f) => f.stage === 'record');
        const keys = (o) => Object.keys(o || {}).sort().join(',');
        ok('U6b', '상태 동기화 실패 기록의 필드가 noteFailure 기록과 같다(한 쌍)',
            dwRes && dwRes.ok === false && fNote && f6 && keys(fNote) === keys(f6), `noteFailure [${keys(fNote)}] · 상태 [${keys(f6)}]`);

        if (slow) {
            await setFlag(page, 'hangQuery', true);
            const t0 = Date.now();
            const u7 = await callHelper(page, 'c6', { status: '완료' });
            const took = Date.now() - t0;
            await setFlag(page, 'hangQuery', false);
            db = await dump(page);
            const f7 = failuresOf(db).find((f) => f.sample === 'complaints/c6');
            ok('U7', 'records 조회가 멈추면 3초 천장 뒤 민원만 저장 + 실패 기록(늦어요)',
                u7.ok && u7.r.lookupFailed && took >= 2900 && took < 7000 && C(db, 'c6').status === '완료' && R(db, 'r6').status === '처리중'
                    && f7 && /늦어요/.test(f7.reason), `${took}ms · ${JSON.stringify(f7 || null)}`);
        }

        await setFlag(page, 'rejectRecordWrites', true);
        const f8before = failuresOf(await dump(page)).length;
        const u8 = await callHelper(page, 'c7', { status: '완료' });
        await setFlag(page, 'rejectRecordWrites', false);
        db = await dump(page);
        ok('U8', '커밋 실패 — 민원도 record 도 안 바뀌고 오류를 던진다(원자성)',
            !u8.ok && C(db, 'c7').status === '처리중' && R(db, 'r7').status === '처리중' && failuresOf(db).length === f8before
                && !historyOf(db).some((h) => h.target === 'records/r7'),
            `${JSON.stringify(u8)} · 민원 ${C(db, 'c7').status} · record ${R(db, 'r7').status}`);

        await setGate(page);
        await callHelper(page, 'c8', { status: '완료' }, true);
        await page.waitForTimeout(400);
        db = await dump(page);
        const pending9 = [C(db, 'c8').status, R(db, 'r8').status];
        await openGate(page);
        const u9 = await runResult(page);
        db = await dump(page);
        ok('U9', '커밋 보류 중(페이지를 닫는 흉내)엔 둘 다 안 써지고, 커밋되면 둘 다 써진다',
            pending9[0] === '처리중' && pending9[1] === '처리중' && u9.ok && C(db, 'c8').status === '완료' && R(db, 'r8').status === '완료',
            `보류 중 [민원 ${pending9[0]} · record ${pending9[1]}] → 커밋 뒤 [${C(db, 'c8').status} · ${R(db, 'r8').status}]`);

        if (slow) {
            await setGate(page);
            await callHelper(page, 'c9', { status: '완료' }, true);
            const settled = await until(async () => !!(await runResult(page)), 10000);
            const u10 = await runResult(page);
            db = await dump(page);
            const during = [C(db, 'c9').status, R(db, 'r9').status];
            await openGate(page);
            await page.waitForTimeout(300);
            db = await dump(page);
            ok('U10', '커밋이 8초 천장에 걸리면 성공이 아니라 오류(capped) — 나중에 반영될 땐 둘이 함께',
                settled && u10 && !u10.ok && u10.capped && /늦어요/.test(u10.msg) && during[0] === '처리중' && during[1] === '처리중'
                    && C(db, 'c9').status === '완료' && R(db, 'r9').status === '완료',
                `${JSON.stringify(u10)} · 천장 시점 [${during}] → 반영 뒤 [${C(db, 'c9').status} · ${R(db, 'r9').status}]`);
        }

        await setGate(page);
        await callHelper(page, 'c10', { status: '완료' }, true);
        await page.waitForTimeout(400);   // 조회는 끝났고 커밋만 보류된 사이에
        const t11 = await fdb(page, async () => (await import('/js/api/records.js')).updateRecordText({
            date: '', oldText: '예시 문장 A', newText: '예시 문장 B', legacyRef: 'complaints/c10', kind: '민원' }));
        await openGate(page);
        const u11 = await runResult(page);
        db = await dump(page);
        ok('U11', 'updateRecordText 와 겹쳐도 서로의 필드를 안 덮는다(text·status 둘 다 남음)',
            t11 === 1 && u11.ok && R(db, 'r10').text === '예시 문장 B' && R(db, 'r10').status === '완료',
            `text ${R(db, 'r10').text} · status ${R(db, 'r10').status}`);

        // ── P. 6경로 실제 동작 ──────────────────────────────────────────
        await setGate(page);
        await fdb(page, async () => { (await import('/js/features/today.js')).resolveTodayComplaint({ dataset: { id: 'p1', title: '예시 민원 p1' } }); });
        await page.click('#modalConfirm');
        await page.waitForTimeout(400);
        db = await dump(page);
        const p1pending = { toast: await toastHas(page, '완료 처리했습니다'), c: C(db, 'p1').status, r: R(db, 'rp1').status };
        await openGate(page);
        const p1toast = await until(() => toastHas(page, '완료 처리했습니다'));
        db = await dump(page);
        ok('P1', '오늘 피드 완료 — 커밋 전엔 알림 없음, 커밋 뒤 알림 + 둘 다 완료',
            !p1pending.toast && p1pending.c === '처리중' && p1pending.r === '처리중' && p1toast && C(db, 'p1').status === '완료' && R(db, 'rp1').status === '완료',
            `보류 중 ${JSON.stringify(p1pending)} → ${C(db, 'p1').status}/${R(db, 'rp1').status}`);

        const p2 = await fdb(page, async () => {
            const { state } = await import('/js/store.js');
            const t = await import('/js/features/today.js');
            state.todayRecent.unshift({ k: 'chk-p2', kind: '민원', id: 'p2', line: '예시 민원 p2', date: '2026-09-14', status: '처리중' });
            await t.toggleComplaintStatus({ dataset: { k: 'chk-p2' } });
            return state.todayRecent.find((a) => a.k === 'chk-p2').status;
        });
        db = await dump(page);
        const p2done = [C(db, 'p2').status, 'resolvedAt' in C(db, 'p2'), R(db, 'rp2').status];
        await fdb(page, async () => (await import('/js/features/today.js')).toggleComplaintStatus({ dataset: { k: 'chk-p2' } }));
        db = await dump(page);
        const p2back = [C(db, 'p2').status, 'resolvedAt' in C(db, 'p2'), R(db, 'rp2').status];
        ok('P2', '오늘 적기 저장 카드 — 완료 표시 → 접수로 되돌리기 둘 다 records 가 따라감',
            p2 === '완료' && p2done.join() === '완료,true,완료' && p2back.join() === '처리중,false,처리중', `${p2done} → ${p2back}`);
        await setFlag(page, 'rejectRecordWrites', true);
        const p2fail = await fdb(page, async () => {
            const { state } = await import('/js/store.js');
            await (await import('/js/features/today.js')).toggleComplaintStatus({ dataset: { k: 'chk-p2' } });
            return state.todayRecent.find((a) => a.k === 'chk-p2').status;
        });
        await setFlag(page, 'rejectRecordWrites', false);
        db = await dump(page);
        ok('P2c', '저장 카드 — 커밋 실패면 화면 상태를 되돌리고 알린다(둘 다 그대로)',
            p2fail === '처리중' && (await toastHas(page, '상태를 바꾸지 못했어요')) && C(db, 'p2').status === '처리중' && R(db, 'rp2').status === '처리중',
            `화면 ${p2fail} · ${C(db, 'p2').status}/${R(db, 'rp2').status}`);

        await setGate(page);
        await fdb(page, async () => { (await import('/js/features/dashboard.js')).resolveComplaintFromDash('p3'); });
        await page.click('#modalConfirm');
        await page.waitForTimeout(400);
        db = await dump(page);
        const p3pending = { loading: await loadingShown(page), c: C(db, 'p3').status, r: R(db, 'rp3').status };
        await openGate(page);
        const p3hidden = await until(async () => !(await loadingShown(page)));
        db = await dump(page);
        ok('P3', '현황판 완료 — 커밋 전엔 로딩 유지, 커밋 뒤 로딩 닫힘 + 둘 다 완료',
            p3pending.loading && p3pending.c === '처리중' && p3pending.r === '처리중' && p3hidden && C(db, 'p3').status === '완료' && R(db, 'rp3').status === '완료',
            `보류 중 ${JSON.stringify(p3pending)} → ${C(db, 'p3').status}/${R(db, 'rp3').status}`);

        await setGate(page);
        await fdb(page, async () => { window.__p4 = (await import('/js/features/complaints.js')).updateComplaintStatus('p4', '완료'); });
        await page.waitForTimeout(400);
        db = await dump(page);
        const p4pending = { loading: await loadingShown(page), c: C(db, 'p4').status };
        await openGate(page);
        await fdb(page, () => window.__p4);
        db = await dump(page);
        const p4done = [await loadingShown(page), C(db, 'p4').status, 'resolvedAt' in C(db, 'p4'), R(db, 'rp4').status];
        await fdb(page, async () => (await import('/js/features/complaints.js')).updateComplaintStatus('p4', '처리중'));
        db = await dump(page);
        const p4back = [C(db, 'p4').status, 'resolvedAt' in C(db, 'p4'), R(db, 'rp4').status];
        ok('P4', '민원 카드 점 — 커밋 전 로딩 유지 · 완료/되돌리기 둘 다 records 가 따라감',
            p4pending.loading && p4pending.c === '처리중' && p4done.join() === 'false,완료,true,완료' && p4back.join() === '처리중,false,처리중',
            `${JSON.stringify(p4pending)} → ${p4done} → ${p4back}`);

        const sub = (st, idx) => fdb(page, async ([st, idx]) => (await import('/js/features/complaints.js')).toggleComplaintSubResolved('p5', st, idx), [st, idx]);
        const l5 = (await logOf(page)).length;
        await sub('완료', 0);
        db = await dump(page);
        const s1 = [C(db, 'p5').status, JSON.stringify(C(db, 'p5').subResolvedIdx), R(db, 'rp5').status, (await logOf(page)).slice(l5).some((x) => x[1].endsWith('/records/rp5'))];
        await sub('완료', 1);
        db = await dump(page);
        const s2 = [C(db, 'p5').status, R(db, 'rp5').status];
        await sub('처리중', 0);
        db = await dump(page);
        const s3 = [C(db, 'p5').status, R(db, 'rp5').status];
        ok('P5', '하위 항목 — records 에는 부모 상태만(일부 완료=처리중 · 전부=완료 · 하나 해제=처리중)',
            s1.join() === '처리중,[0],처리중,false' && s2.join() === '완료,완료' && s3.join() === '처리중,처리중', `${s1} → ${s2} → ${s3}`);

        const save = (id, loadedStatus, curStatus) => fdb(page, async ([id, loadedStatus, curStatus]) => {
            const { state } = await import('/js/store.js');
            state.complaintsData = [{ id, date: '2026-09-14', title: `예시 민원 ${id}`, content: `예시 민원 ${id}`, status: curStatus }];
            state.editingComplaintId = id;
            state.currentComplaintPhotos = [];
            state.selectedComplaintTags = [];
            document.getElementById('complaintDate').value = '2026-09-14';
            document.getElementById('complaintContent').value = `예시 민원 ${id}`;
            document.getElementById('complaintStatus').value = loadedStatus;   // 숨은 입력 = 폼을 연 때의 값
            document.getElementById('complaintMemo').value = '';
            await (await import('/js/features/complaints.js')).saveComplaint();
        }, [id, loadedStatus, curStatus]);
        c0 = await commitsOf(page);
        await save('p6', '처리중', '완료');   // 폼을 연 사이 다른 곳에서 완료됨 → 낡은 '처리중'이 저장된다(동작 그대로)
        await closeModal(page);
        db = await dump(page);
        ok('P6a', '수정 폼 — status 가 달라지면(낡은 값 덮어쓰기 포함) records 도 같은 값으로',
            C(db, 'p6').status === '처리중' && R(db, 'rp6').status === '처리중' && (await commitsOf(page)) - c0 === 1,
            `민원 ${C(db, 'p6').status} · record ${R(db, 'rp6').status} · 커밋 ${(await commitsOf(page)) - c0}`);
        c0 = await commitsOf(page);
        await save('p6b', '처리중', '처리중');
        await closeModal(page);
        db = await dump(page);
        ok('P6b', '수정 폼 — status 가 그대로면 records 를 건드리지 않는다(batch 안 씀)',
            C(db, 'p6b').status === '처리중' && R(db, 'rp6b').status === '완료' && (await commitsOf(page)) - c0 === 0,
            `민원 ${C(db, 'p6b').status} · record ${R(db, 'rp6b').status}(일부러 다르게 둔 값) · 커밋 ${(await commitsOf(page)) - c0}`);

        ok('E1', '페이지 오류 없음', errs.length === 0, errs.slice(0, 3).join(' | '));
    } catch (e) {
        ok('E0', '검사 진행 중 예외', false, String(e && e.stack || e).slice(0, 400));
    } finally {
        await ctx.close();
    }
    return res;
}

function report(res) {
    for (const r of res) console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.id.padEnd(4)} ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
    return res.filter((r) => !r.pass);
}

async function main() {
    const { server, port } = await serve();
    const origin = `http://127.0.0.1:${port}`;
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        console.log('\n■ 2-20 A — 민원 상태 → records 상태 (batch)');
        const fails = report([...staticChecks(), ...await suite(browser, origin, { slow: true })]);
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
            let res;
            try {
                res = [...staticChecks(), ...await suite(browser, origin, { slow: mu[3].some((id) => SLOW.includes(id)) })];
            } catch (e) {
                res = [{ id: 'M!', name: '머테이션 적용 실패', pass: false, detail: e.message }];
            }
            const red = res.filter((r) => !r.pass).map((r) => r.id);
            const hit = red.some((id) => mu[3].includes(id));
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

main().catch((e) => { console.error(e); process.exitCode = 1; });
