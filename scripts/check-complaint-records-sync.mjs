/**
 * 민원 ↔ records 정합성 검사 — 만들기 · 고치기 · 지우기 (2026-09-14)
 *
 * 지키는 것: 민원 문서를 만들고·고치고·지우는 **모든 경로**가 api/records.js 의 헬퍼를 거쳐
 *   민원 쓰기와 record 쓰기를 **batch 한 번**에 커밋하는지. (상태는 check-complaint-status-sync.mjs)
 *
 *   node scripts/check-complaint-records-sync.mjs            정상 검사 (전부 PASS 여야 exit 0)
 *   node scripts/check-complaint-records-sync.mjs --mutate   머테이션마다 겨냥한 검사가 빨개지는지
 *   BASE=<커밋> node scripts/check-complaint-records-sync.mjs   '변경 전' 기준을 바꾼다(기본 f834d55)
 *
 * ★회귀는 **변경 전 코드를 나란히 돌려** 잰다(2-6 에서 정한 방식). 서버를 둘 띄워
 *   한쪽은 작업 트리, 한쪽은 `git show <BASE>:public/...` 를 서빙하고 같은 시나리오를 태운다.
 *   - 민원 문서 쪽 결과가 **그대로인지**(기능을 임의로 바꾸지 않았다는 증거)
 *   - records 쪽이 예전에는 어긋났고 지금은 안 어긋나는지(고쳤다는 증거)
 *   새 규칙만 초록이면 "고쳐서 초록"인지 "원래 초록"인지 알 수 없다.
 *
 * ★실데이터 무접촉. 가짜 Firestore 는 검사 대상이 기대는 서버 동작을 실제로 구현한다(§8-4):
 *   where('==')·limit · batch 원자 커밋 · FieldValue · **보안규칙**(records 하드 삭제 거부 ·
 *   recordRaw 는 create 만) · 커밋 보류(창이 닫히는 흉내) · 조회 실패/지연 주입.
 * 예시 데이터만 쓴다(실사용 현장 문장·호실 금지).
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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
const BASE_REF = process.env.BASE || 'f834d55';     // 이 작업 직전 프로덕션 커밋
const APT = 'chk-apt';
// ★날짜를 박아 두지 않는다. 박아 두면 검사가 **조용히 썩는다** — 저장 경로에 '사흘 이상 지난
//   날짜' 확인창이 있어, 박은 날이 사흘을 넘긴 뒤로는 R5 가 아무것도 저장하지 못한 채 실패한다
//   (2026-09-18 실제로 그랬다. 코드 회귀가 아니라 날짜가 흘러서 난 실패다).
//   정오로 맞춰 UTC 경계에서 날이 밀리지 않게 한다.
const _noon = new Date(); _noon.setHours(12, 0, 0, 0);
const _day = (n) => new Date(_noon.getTime() - n * 864e5).toLocaleDateString('sv-SE');
const DAY = _day(0);
const PREV = _day(1);
const SLOW = ['U6', 'U7'];                          // 천장(3초·8초)을 실제로 기다리는 검사

// ── 머테이션: [이름, 파일(저장소 기준), [[찾을 것, 바꿀 것], …], 빨개져야 할 검사 id] ──
const MUTATIONS = [
    ['민원 생성이 batch 대신 즉시 쓰기로 바뀐다(민원 먼저, record 나중)', 'public/js/api/records.js',
        [['    wb.set(ref, data);',
          '    wb.set = (r, d) => r.set(d); wb.update = (r, d) => r.update(d); wb.commit = async () => {}; wb.set(ref, data);']], ['U1']],
    ['민원 탭 신규가 record 를 안 만든다(옛 동작)', 'public/js/features/complaints.js',
        [['            const made = await commitComplaintCreate(obj, { source: \'worklog\', rawText: content });',
          '            const made = { id: (await aptCol("complaints").add(obj)).id, slow: false };']], ['R1', 'S1', 'S2']],
    ['수정 폼이 다시 낡은 status 를 쓴다(2-20 후속을 되돌림)', 'public/js/features/complaints.js',
        [['            const up = await commitComplaintUpdate(state.editingComplaintId, obj);',
          '            const up = await commitComplaintStatus(state.editingComplaintId, { ...obj, status });']], ['R3', 'S3']],
    ['민원을 지울 때 record 를 안 닫는다', 'public/js/api/records.js',
        [['    recs.forEach((d) => wb.update(d.ref, {\n        deletedAt: sv(),', '    [].forEach((d) => wb.update(d.ref, {\n        deletedAt: sv(),']], ['R4', 'R7']],
    ['민원을 고칠 때 record 문장을 안 고친다', 'public/js/api/records.js',
        [["    if ('content' in patch || 'title' in patch) want.text = complaintText(patch);", '']], ['R2', 'R6']],
    ['record 조회 실패를 recordFailures 에 안 남긴다', 'public/js/api/records.js',
        [["    if (lookupErr) wb.set(aptCol('recordFailures').doc(), failureDoc('delete'", "    if (false) wb.set(aptCol('recordFailures').doc(), failureDoc('delete'"]], ['U5']],
    ['천장에 걸린 커밋을 실패로 던진다(느림을 실패로 처리)', 'public/js/api/records.js',
        [['    catch (e) { if (e && e.capped) return true; throw e; }', '    catch (e) { throw e; }']], ['U7']],
    ['판정에서 상태 비교를 뺀다(검사기 자신)', 'scripts/verify-complaint-records.mjs',
        [['            if (cs !== rsx) {', '            if (false) {']], ['V2']],
];

let current = null;
function applyMutation(src, mu) {
    for (const [from, to] of mu[2]) {
        const f = from.replace(/\n/g, src.includes('\r\n') ? '\n' : '\n');
        const n = src.split(f).length - 1;
        if (n !== 1) throw new Error(`머테이션 대상이 ${n}번 나옴 — 코드가 바뀌었으면 MUTATIONS 를 고칠 것: ${from.slice(0, 50)}`);
        src = src.replace(f, () => to);
    }
    return src;
}
const readRepo = (rel) => {
    const src = readFileSync(join(ROOT, ...rel.split('/')), 'utf8').replace(/\r\n/g, '\n');
    return current && current[1] === rel ? applyMutation(src, current) : src;
};
const readPub = (rel) => readRepo('public/' + rel);

// ══════════════════ 정적 — 민원 문서를 직접 쓰는 곳이 남아 있나 ══════════════════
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
const fnOf = (anc) => {
    for (let i = anc.length - 1; i >= 0; i--) if (anc[i].type === 'FunctionDeclaration') return anc[i].id?.name || '?';
    return '(top)';
};
// ★함수 본문을 자를 때는 인자 목록의 구조분해 `{ … }` 를 본문으로 착각하지 않게 괄호를 먼저 닫는다
function bodyAfter(src, at) {
    let p = src.indexOf('(', at), par = 0, i = -1;
    for (let j = p; j < src.length; j++) {
        if (src[j] === '(') par++;
        else if (src[j] === ')' && --par === 0) { i = src.indexOf('{', j); break; }
    }
    if (i < 0) return '';
    let depth = 0;
    for (let j = i; j < src.length; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
    }
    return '';
}
const COMPLAINT_REF = /aptCol\((['"])complaints\1\)/;
const WRITE_METHODS = ['add', 'set', 'update', 'delete'];

// 민원 문서에 직접 쓰는 자리 + 헬퍼 호출
function scan(src) {
    const tree = parse(src, { ecmaVersion: 'latest', sourceType: 'module' });
    const refVars = new Map();     // 함수 → 민원 doc ref 를 담은 변수
    const writes = [];
    const calls = new Map();       // 함수 → 부른 헬퍼 이름들
    walk(tree, (n, anc) => {
        if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init
            && COMPLAINT_REF.test(src.slice(n.init.start, n.init.end))) {
            const fn = fnOf(anc);
            if (!refVars.has(fn)) refVars.set(fn, new Set());
            refVars.get(fn).add(n.id.name);
        }
    });
    walk(tree, (n, anc) => {
        if (n.type !== 'CallExpression') return;
        const fn = fnOf(anc);
        if (n.callee.type === 'Identifier' && /^commitComplaint/.test(n.callee.name)) {
            if (!calls.has(fn)) calls.set(fn, new Set());
            calls.get(fn).add(n.callee.name);
        }
        if (n.callee.type !== 'MemberExpression') return;
        const m = n.callee.property?.name;
        if (!WRITE_METHODS.includes(m)) return;
        const obj = n.callee.object;
        const objSrc = src.slice(obj.start, obj.end);
        // aptCol('complaints')….add/set/update/delete  또는  그 ref 를 담은 변수
        const direct = COMPLAINT_REF.test(objSrc) || (obj.type === 'Identifier' && refVars.get(fn)?.has(obj.name));
        // batch.set(ref, …) / batch.delete(ref) — 첫 인자가 민원 ref 인 경우
        const arg0 = n.arguments[0];
        const viaBatch = arg0 && ((arg0.type === 'Identifier' && refVars.get(fn)?.has(arg0.name))
            || COMPLAINT_REF.test(src.slice(arg0.start, arg0.end)));
        if (!direct && !viaBatch) return;
        writes.push({ fn, method: m, line: src.slice(0, n.start).split('\n').length });
    });
    return { writes, calls };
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
    const scanOf = (rel) => { if (!scans.has(rel)) scans.set(rel, scan(readPub(rel))); return scans.get(rel); };

    // S1 — 앱 전체에서 민원 문서를 직접 쓰는 곳
    //   예외 하나: complaints.js migrateOneWorkLog(옛 workLogs.complaint 필드를 민원 문서로 옮기는 1회성 이관).
    //   실데이터에 남은 대상이 0건이라 이번 범위에서 건드리지 않았다 — 남은 위험으로 보고했다.
    const bad1 = [];
    for (const rel of jsFiles(join(PUB, 'js'))) {
        if (rel === 'js/api/records.js') continue;
        for (const w of scanOf(rel).writes) {
            if (rel === 'js/features/complaints.js' && w.fn === 'migrateOneWorkLog') continue;
            bad1.push(`${rel}:${w.line} ${w.fn}() .${w.method}()`);
        }
    }
    ok('S1', '앱 전체 — 민원 문서 직접 쓰기가 없다(예외: 레거시 이관 migrateOneWorkLog)', !bad1.length, bad1.join(' · '));

    // S2 — 경로마다 맞는 헬퍼를 부른다. 2-17④(worklog)는 있을 때만 본다
    const need = [
        ['js/features/complaints.js', 'saveComplaint', ['commitComplaintCreate', 'commitComplaintUpdate']],
        ['js/features/complaints.js', 'deleteComplaint', ['commitComplaintDelete']],
        ['js/features/todayStore.js', 'addComplaint', ['commitComplaintCreate']],
        ['js/features/todayEdit.js', 'applyEdit', ['commitComplaintUpdate']],
        ['js/features/todayStore.js', 'removeStored', ['commitComplaintDelete']],
    ];
    const has2_17 = readPub('js/features/worklog.js').includes('askDeleteLinkedComplaints');
    if (has2_17) need.push(['js/features/worklog.js', 'askDeleteLinkedComplaints', ['commitComplaintDelete']]);
    const bad2 = [];
    for (const [f, fn, wants] of need) {
        const got = scanOf(f).calls.get(fn) || new Set();
        const miss = wants.filter((w) => !got.has(w));
        if (miss.length) bad2.push(`${fn}: ${miss.join(',')} 없음`);
    }
    ok('S2', `생성·수정·삭제 ${need.length}경로가 헬퍼를 거친다${has2_17 ? ' (2-17④ 포함)' : ' (2-17④ 없음)'}`, !bad2.length, bad2.join(' · '));

    // S3 — 수정 폼이 status 를 다시 쓰지 않는다(2-20 후속). 저장 객체에 status 키가 없고,
    //      status 는 '신규 등록' 분기에서만 붙는다.
    const comp = readPub('js/features/complaints.js');
    const objLit = comp.slice(comp.indexOf('const obj = {'), comp.indexOf('if (state.editingComplaintId)'));
    const iUpdate = comp.indexOf('commitComplaintUpdate(');
    const iStatus = comp.indexOf('obj.status =');
    ok('S3', '수정 폼이 status 를 안 쓴다(저장 객체에 없음 · 신규 분기에서만 붙음)',
        !/\n\s*status:/.test(objLit) && iUpdate > 0 && iStatus > iUpdate,
        `objLit status ${/\n\s*status:/.test(objLit)} · update@${iUpdate} · obj.status@${iStatus}`);

    // S4 — 헬퍼 셋이 batch 로 쓴다(따로 쓰면 그 사이가 곧 어긋나는 창이다)
    const rec = readPub('js/api/records.js');
    const bodyOf = (name) => {
        const at = rec.indexOf(`export async function ${name}`);
        return at < 0 ? '' : bodyAfter(rec, at);
    };
    const bodies = ['commitComplaintCreate', 'commitComplaintUpdate', 'commitComplaintDelete'].map((n) => [n, bodyOf(n)]);
    const noBatch = bodies.filter(([, b]) => !/db\.batch\(\)/.test(b) || !/commitCapped\(/.test(b)).map(([n]) => n);
    ok('S4', '세 헬퍼가 db.batch() + 커밋 천장을 쓴다', !noBatch.length, noBatch.join(', '));

    // S5 — records 는 지우지 않는다(소프트 삭제만). 헬퍼의 delete 는 민원 문서에만.
    const delBody = bodyOf('commitComplaintDelete');
    ok('S5', '삭제 헬퍼가 지우는 것은 민원 문서뿐 — record 는 deletedAt 으로 닫는다',
        /wb\.delete\(aptCol\('complaints'\)/.test(delBody) && !/records'\)[^\n]*\.delete\(/.test(delBody) && /deletedAt: sv\(\)/.test(delBody),
        delBody.slice(0, 0));

    // S6 — 민원 문서 저장 객체에 records 전용 필드가 안 섞였다(P0-3 승인 조건)
    const RECORD_ONLY = ['rawText', 'rawRef', 'aiStatus', 'schema', 'legacyRef', 'legacyCategory', 'inputId', 'workLogId'];
    const leak = [];
    for (const [rel, names] of [['js/features/todayStore.js', ['data']], ['js/features/complaints.js', ['obj']]]) {
        const src = readPub(rel);
        const tree = parse(src, { ecmaVersion: 'latest', sourceType: 'module' });
        walk(tree, (n) => {
            if (n.type !== 'VariableDeclarator' || n.id.type !== 'Identifier' || !names.includes(n.id.name)) return;
            if (!n.init || n.init.type !== 'ObjectExpression') return;
            for (const p of n.init.properties) {
                const k = p.key?.name || p.key?.value;
                if (RECORD_ONLY.includes(k)) leak.push(`${rel} ${n.id.name}.${k}`);
            }
        });
    }
    ok('S6', '민원 문서 저장 객체에 records 전용 필드가 안 섞였다', !leak.length, leak.join(', '));
    return res;
}

// ══════════════════ 서버 둘 — 작업 트리(after) · 변경 전 커밋(before) ══════════════════
function serve(getBytes) {
    const server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://x');
            const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '').split(sep).join('/');
            const body = await getBytes(rel || 'index.html');
            res.writeHead(200, { 'Content-Type': TYPES[extname(rel)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
            res.end(body);
        } catch (e) {
            res.writeHead(e.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(String(e.message));
        }
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}
const afterBytes = async (rel) => {
    const file = join(PUB, ...rel.split('/'));
    if (!file.startsWith(PUB)) throw Object.assign(new Error('bad path'), { code: 'ENOENT' });
    if (current && current[1] === 'public/' + rel) return Buffer.from(readPub(rel), 'utf8');
    return readFile(file);
};
const beforeCache = new Map();
const beforeBytes = async (rel) => {
    if (!beforeCache.has(rel)) {
        try {
            beforeCache.set(rel, execFileSync('git', ['show', `${BASE_REF}:public/${rel}`], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 }));
        } catch (e) { throw Object.assign(new Error(`${rel} not in ${BASE_REF}`), { code: 'ENOENT' }); }
    }
    return beforeCache.get(rel);
};

// ══════════════════ 가짜 Firestore (보안규칙까지 흉내) ══════════════════
const installFakeDb = (page, seed) => page.evaluate(async ({ seed, APT }) => {
    const fb = await import('/js/api/firebase.js');
    const TS = { __ts: true }, DEL = { __del: true };
    firebase.firestore.FieldValue.serverTimestamp = () => TS;
    firebase.firestore.FieldValue.delete = () => DEL;
    const F = window.__fdb = {
        docs: new Map(), seq: 0, log: [], commits: 0,
        gate: null,            // 커밋 전체 보류(창이 닫히는 흉내)
        recGate: null,         // records 쓰기만 느리게 — 옛 코드의 '한쪽만 저장된 창'을 드러낸다
        failQuery: '', hangQuery: false, rejectRecordWrites: false,
    };
    const bucket = (p) => { if (!F.docs.has(p)) F.docs.set(p, new Map()); return F.docs.get(p); };
    for (const [p, arr] of Object.entries(seed)) for (const { _id, ...d } of arr) bucket(p).set(_id, JSON.parse(JSON.stringify(d)));
    const merge = (cur, d) => {
        const o = { ...(cur || {}) };
        for (const [k, v] of Object.entries(d)) { if (v === DEL) delete o[k]; else o[k] = v === TS ? { __ts: Date.now() } : v; }
        return o;
    };
    const isRec = (p) => p.endsWith('/records') || p.startsWith('recordRaw/');
    const isRaw = (p) => p.startsWith('recordRaw/');
    // 보안규칙 흉내 — 여기서 막는 것이 실제 규칙(firestore.rules)이 막는 것이다
    const ruleCheck = (op, colPath, id) => {
        if (op === 'delete' && colPath.endsWith('/records')) throw new Error('규칙: records 는 지울 수 없다(소프트 삭제만)');
        if (isRaw(colPath) && op !== 'create') throw new Error('규칙: recordRaw 는 create 만 된다');
        if (colPath.endsWith('/recordFailures') && op !== 'create') throw new Error('규칙: recordFailures 는 create 만 된다');
        if (op === 'create' && isRaw(colPath) && bucket(colPath).has(id)) throw new Error('규칙: recordRaw 덮어쓰기 금지');
    };
    const waitGates = async (touchesRec) => {
        if (F.gate) await F.gate.promise;
        if (touchesRec && F.recGate) await F.recGate.promise;
    };
    const refOf = (colPath, id) => ({
        id, _col: colPath,
        get: async () => ({ id, exists: bucket(colPath).has(id), data: () => bucket(colPath).get(id) }),
        set: async (d) => {
            await waitGates(isRec(colPath));
            if (F.rejectRecordWrites && isRec(colPath)) throw new Error('records 쓰기 거부(시험)');
            ruleCheck(bucket(colPath).has(id) ? 'update' : 'create', colPath, id);
            F.log.push(['set', `${colPath}/${id}`]); bucket(colPath).set(id, merge({}, d));
        },
        update: async (d) => {
            await waitGates(isRec(colPath));
            if (F.rejectRecordWrites && isRec(colPath)) throw new Error('records 쓰기 거부(시험)');
            if (!bucket(colPath).has(id)) throw new Error('NOT_FOUND');
            ruleCheck('update', colPath, id);
            F.log.push(['update', `${colPath}/${id}`]); bucket(colPath).set(id, merge(bucket(colPath).get(id), d));
        },
        delete: async () => { ruleCheck('delete', colPath, id); F.log.push(['delete', `${colPath}/${id}`]); bucket(colPath).delete(id); },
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
            add: async (d) => {
                const id = 'a' + (++F.seq);
                await waitGates(isRec(colPath));
                ruleCheck('create', colPath, id);
                F.log.push(['add', `${colPath}/${id}`]); bucket(colPath).set(id, merge({}, d)); return { id };
            },
            doc: (id) => refOf(colPath, id || ('g' + (++F.seq))),
        });
    };
    fb.db.collection = (name) => col(name);
    fb.db.batch = () => {
        const ops = [];
        return {
            update: (r, d) => { ops.push(['update', r, d]); },
            set: (r, d) => { ops.push(['set', r, d]); },
            delete: (r) => { ops.push(['delete', r]); },
            commit: async () => {
                F.commits++;
                await waitGates(ops.some(([, r]) => isRec(r._col)));
                if (F.rejectRecordWrites && ops.some(([, r]) => isRec(r._col))) throw new Error('records 쓰기 거부(시험)');
                // 원자성 — 하나라도 안 되면 아무것도 남기지 않는다(실서버 batch 와 같은 약속)
                for (const [op, r] of ops) {
                    if (op === 'update' && !bucket(r._col).has(r.id)) throw new Error('NOT_FOUND');
                    ruleCheck(op === 'set' ? (bucket(r._col).has(r.id) ? 'update' : 'create') : op, r._col, r.id);
                }
                for (const [op, r, d] of ops) {
                    F.log.push(['batch-' + op, `${r._col}/${r.id}`]);
                    if (op === 'delete') bucket(r._col).delete(r.id);
                    else bucket(r._col).set(r.id, merge(op === 'set' ? {} : bucket(r._col).get(r.id), d));
                }
            },
        };
    };
    fb.db.runTransaction = async (run) => {
        const batch = fb.db.batch();
        const result = await run({ ...batch, get: (ref) => ref.get() });
        await batch.commit();
        return result;
    };
    fb.setAptId(APT);
    const { state } = await import('/js/store.js');
    state.currentUserRole = 'staff';
    document.getElementById('loginScreen').style.display = 'none';
    document.getElementById('mainDashboard').style.display = 'flex';
    document.getElementById('loadingOverlay').style.display = 'none';
    window.__toasts = [];
    const box = document.getElementById('toastContainer');
    if (box) new MutationObserver(() => { [...box.querySelectorAll('.toast')].forEach((t) => { const s = t.textContent.trim(); if (!window.__toasts.includes(s)) window.__toasts.push(s); }); })
        .observe(box, { childList: true, subtree: true });
}, { seed, APT });

// ── 화면·데이터 스냅샷 (ID 는 만들어진 순서로 NEW1, NEW2… 로 바꿔 둘을 견줄 수 있게) ──
const snapshot = (page) => page.evaluate(({ APT }) => {
    const F = window.__fdb;
    const all = (p) => [...(F.docs.get(p) || new Map()).entries()];
    const ids = new Set();
    const collect = (p) => all(p).forEach(([id]) => ids.add(id));
    ['complaints', 'records', 'workLogs', 'history', 'recordFailures'].forEach((c) => collect(`apartments/${APT}/${c}`));
    all(`recordRaw/${APT}/items`).forEach(([id]) => ids.add(id));
    const made = [...ids].filter((id) => /^[ag]\d+$/.test(id)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    const map = new Map(made.map((id, i) => [id, `NEW${i + 1}`]));
    const nm = (id) => map.get(id) || id;
    const nmRef = (s) => String(s || '').replace(/([a-zA-Z]+\/)?([ag]\d+)$/, (_, p, id) => (p || '') + nm(id));
    const ts = (v) => (v && v.__ts ? 'TS' : v === undefined ? undefined : v);
    return {
        complaints: all(`apartments/${APT}/complaints`).map(([id, d]) => ({
            id: nm(id), date: d.date, title: d.title, content: d.content, status: d.status, memo: d.memo,
            subjectType: d.subjectType, subjectMain: d.subjectMain, subjectSub: d.subjectSub,
            category: d.category, tagsN: (d.tags || []).length, photosN: (d.photos || []).length,
            createdAt: ts(d.createdAt), updatedAt: ts(d.updatedAt), resolvedAt: ts(d.resolvedAt),
        })).sort((a, b) => a.id.localeCompare(b.id)),
        records: all(`apartments/${APT}/records`).map(([id, d]) => ({
            id: nm(id), date: d.date, text: d.text, kind: d.kind, aiStatus: d.aiStatus, source: d.source,
            status: d.status, loc: d.loc, legacyCategory: d.legacyCategory, inputId: d.inputId ? nm(d.inputId) : undefined,
            workLogId: d.workLogId ? nm(d.workLogId) : undefined, legacyRef: nmRef(d.legacyRef), rawRef: nmRef(d.rawRef), deletedAt: ts(d.deletedAt),
            deletedReason: d.deletedReason, deletedSource: nmRef(d.deletedSource), supersededAt: ts(d.supersededAt),
        })).sort((a, b) => a.id.localeCompare(b.id)),
        raws: all(`recordRaw/${APT}/items`).map(([id, d]) => ({ id: nm(id), rawText: d.rawText, date: d.date, source: d.source }))
            .sort((a, b) => a.id.localeCompare(b.id)),
        workLogs: all(`apartments/${APT}/workLogs`).map(([id, d]) => ({ id: nm(id), date: d.date, content: d.content, metaN: (d.meta || []).length }))
            .sort((a, b) => String(a.date).localeCompare(String(b.date))),
        history: all(`apartments/${APT}/history`).map(([, d]) => ({
            target: nmRef(d.target), op: d.op, kind: d.kind,
            before: String(d.before || '').slice(0, 40), after: String(d.after || '').slice(0, 40),
        })).sort((a, b) => (a.target + a.op + a.before).localeCompare(b.target + b.op + b.before)),
        failures: all(`apartments/${APT}/recordFailures`).map(([, d]) => ({ stage: d.stage, sample: nmRef(d.sample) })),
        toasts: (window.__toasts || []).slice(),
        modal: (document.getElementById('uiModalMsg') || {}).textContent || '',
    };
}, { APT });

const fdb = (page, fn, arg) => page.evaluate(fn, arg);
const setFlag = (page, k, v) => fdb(page, ([k, v]) => { window.__fdb[k] = v; }, [k, v]);
const setGate = (page, which = 'gate') => fdb(page, (which) => { let release; const promise = new Promise((r) => { release = r; }); window.__fdb[which] = { promise, release }; }, which);
const openGate = (page, which = 'gate') => fdb(page, (which) => { const g = window.__fdb[which]; window.__fdb[which] = null; if (g) g.release(); }, which);
const modalShown = (page) => fdb(page, () => { const b = document.getElementById('modalConfirm'); return !!b && b.offsetParent !== null; });
const clickConfirm = async (page) => { if (await modalShown(page)) await page.click('#modalConfirm'); };
const until = async (fn, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return !!(await fn()); };

// ── 시나리오 — 두 판(변경 전/후)에서 **같은 조작**을 한다 ──
const SEED = () => ({
    [`apartments/${APT}/complaints`]: [
        { _id: 'c1', date: DAY, title: '예시 민원 하나', content: '예시 민원 하나', status: '처리중', memo: '', subjectType: 'tenant', subjectMain: '101호', subjectSub: '', tags: [], photos: [] },
        { _id: 'c2', date: DAY, title: '예시 민원 둘', content: '예시 민원 둘', status: '완료', memo: '', subjectType: 'tenant', subjectMain: '', subjectSub: '', tags: [], photos: [] },
        { _id: 'c3', date: DAY, title: '예시 민원 셋', content: '예시 민원 셋', status: '처리중', memo: '', subjectType: 'tenant', subjectMain: '', subjectSub: '', tags: [], photos: [] },
    ],
    [`apartments/${APT}/records`]: [
        { _id: 'r1', date: DAY, text: '예시 민원 하나', kind: '민원', aiStatus: 'none', source: 'today', status: '처리중', loc: '101호', legacyRef: 'complaints/c1', rawRef: 'recordRaw/r1', schema: 'v0.3' },
        { _id: 'r2', date: DAY, text: '예시 민원 둘', kind: '민원', aiStatus: 'none', source: 'today', status: '완료', legacyRef: 'complaints/c2', rawRef: 'recordRaw/r2', schema: 'v0.3' },
        { _id: 'r3', date: DAY, text: '예시 민원 셋', kind: '민원', aiStatus: 'ok', source: 'today', status: '처리중', inputId: 'in1', legacyRef: 'complaints/c3', rawRef: 'recordRaw/r3', schema: 'v0.3' },
    ],
    [`recordRaw/${APT}/items`]: [
        { _id: 'r1', rawText: '예시 민원 하나', date: DAY, source: 'today', schema: 'v0.3' },
        { _id: 'r2', rawText: '예시 민원 둘', date: DAY, source: 'today', schema: 'v0.3' },
        { _id: 'r3', rawText: '예시 민원 셋', date: DAY, source: 'today', schema: 'v0.3' },
    ],
});

const fillForm = (page, o) => fdb(page, async (o) => {
    const { state } = await import('/js/store.js');
    state.complaintsData = o.list;
    state.editingComplaintId = o.editingId || null;
    state.currentComplaintPhotos = [];
    state.selectedComplaintTags = [];
    document.getElementById('complaintDate').value = o.date;
    document.getElementById('complaintContent').value = o.content;
    document.getElementById('complaintStatus').value = o.formStatus || '처리중';
    document.getElementById('complaintMemo').value = o.memo || '';
    const m = document.getElementById('complaintSubjectMain'); if (m) m.value = o.subjectMain || '';
    const s = document.getElementById('complaintSubjectSub'); if (s) s.value = '';
}, o);

const SCENARIOS = {
    // ① 민원 탭 신규 등록 — 예전엔 record 를 아예 안 만들었다
    R1: async (page) => {
        await fillForm(page, { list: [], date: DAY, content: '예시 옥상 방수 확인 요청', subjectMain: '301호' });
        await fdb(page, async () => { await (await import('/js/features/complaints.js')).saveComplaint(); });
        await clickConfirm(page);
    },
    // ② 민원 탭 내용·날짜·주체 수정 — 예전엔 record 가 옛 문장·옛 날짜로 남았다
    R2: async (page) => {
        await fillForm(page, {
            list: [{ id: 'c1', date: DAY, title: '예시 민원 하나', content: '예시 민원 하나', status: '처리중', subjectMain: '101호' }],
            editingId: 'c1', date: PREV, content: '예시 민원 하나 — 고친 내용', subjectMain: '202호',
        });
        await fdb(page, async () => { await (await import('/js/features/complaints.js')).saveComplaint(); });
        await clickConfirm(page);
    },
    // ③ 폼을 연 사이 다른 화면에서 완료된 민원을 수정 저장 — 예전엔 '처리중'으로 되돌렸다
    R3: async (page) => {
        await fillForm(page, {
            list: [{ id: 'c2', date: DAY, title: '예시 민원 둘', content: '예시 민원 둘', status: '완료' }],
            editingId: 'c2', date: DAY, content: '예시 민원 둘 — 메모만 고침', formStatus: '처리중',
        });
        await fdb(page, async () => { await (await import('/js/features/complaints.js')).saveComplaint(); });
        await clickConfirm(page);
    },
    // ④ 민원 탭 삭제 — 예전엔 record 가 원본 없이 살아남았다(고아)
    R4: async (page) => {
        await fdb(page, async () => {
            const { state } = await import('/js/store.js');
            state.complaintsData = [{ id: 'c1', date: '2026-09-14', title: '예시 민원 하나', content: '예시 민원 하나', status: '처리중' }];
            (await import('/js/features/complaints.js')).deleteComplaint('c1');
        });
        await clickConfirm(page);
        await until(async () => !(await fdb(page, () => !!(window.__fdb.docs.get('apartments/chk-apt/complaints') || new Map()).has('c1'))));
    },
    // ⑤ '오늘 적기' 저장(민원 1 + 일지 1)
    R5: async (page) => {
        await fdb(page, async (DAY) => {
            const { state } = await import('/js/store.js');
            state.todayDrafts = [
                { kind: '민원', summary: '예시 월주차 취소 요청', location: '301호', category: '주차', date: DAY, inputId: 'in9', rawInput: '예시 원문 — 301호 월주차 취소' },
                { kind: '일지', summary: '예시 옥상 순찰', location: '', category: '점검', date: DAY, inputId: 'in9', rawInput: '예시 원문 — 301호 월주차 취소' },
            ];
            state.todayPendingRecIds = [];
            state.currentTodayPhotos = [];
            state.todayMsgs = [];
            await (await import('/js/features/today.js')).saveTodayDraft();
        }, DAY);
    },
    // ⑥ '오늘 적기' 말로 고치기 — 예전엔 record 쪽을 기다리지 않았다
    R6: async (page) => {
        await fdb(page, async () => {
            const { state } = await import('/js/store.js');
            const t = await import('/js/features/today.js');
            state.todayRecent = [{ k: 'k1', kind: '민원', id: 'c3', line: '예시 민원 셋', date: '2026-09-14', status: '처리중' }];
            state.todayPending = state.todayRecent[0];
            state.todayMsgs = [];
            document.getElementById('todayInput').value = '예시 민원 셋 — 말로 고친 내용';
            await t.sendTodayMsg();
        });
    },
    // ⑦ '오늘 적기' 저장 카드에서 삭제
    R7: async (page) => {
        await fdb(page, async () => {
            const { state } = await import('/js/store.js');
            const t = await import('/js/features/today.js');
            state.todayRecent = [{ k: 'k1', kind: '민원', id: 'c3', line: '예시 민원 셋', date: '2026-09-14', status: '처리중' }];
            state.todayMsgs = [];
            t.deleteSavedItem({ dataset: { k: 'k1' } });
        });
        await clickConfirm(page);
        await until(async () => !(await fdb(page, () => (window.__fdb.docs.get('apartments/chk-apt/complaints') || new Map()).has('c3'))));
    },
    // ⑧ 구분 바꾸기 민원 → 일지 (넣고 나서 걷어낸다)
    R8: async (page) => {
        await fdb(page, async () => {
            const { state } = await import('/js/store.js');
            const t = await import('/js/features/today.js');
            state.todayRecent = [{ k: 'k1', kind: '민원', id: 'c3', line: '예시 민원 셋', date: '2026-09-14', status: '처리중', inputId: 'in1' }];
            state.todayMsgs = [];
            t.switchSavedKind({ dataset: { k: 'k1' } });
        });
        await clickConfirm(page);
        await until(async () => !(await fdb(page, () => (window.__fdb.docs.get('apartments/chk-apt/complaints') || new Map()).has('c3'))));
    },
};

async function runScenario(browser, origin, name) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    try {
        await page.goto(`${origin}/index.html`, { waitUntil: 'load' });
        await page.waitForTimeout(900);
        await installFakeDb(page, SEED());
        await SCENARIOS[name](page);
        await page.waitForTimeout(350);          // 옛 코드의 '따로 가는 쓰기'가 끝날 틈을 준다
        const snap = await snapshot(page);
        return { snap, errs };
    } finally { await ctx.close(); }
}

// ══════════════════ 회귀 — 변경 전/후를 나란히 ══════════════════
const live = (snap) => snap.records.filter((r) => !r.deletedAt && !r.supersededAt && r.kind === '민원');
const refOf = (r) => String(r.legacyRef || '');
const recFor = (snap, cid) => live(snap).filter((r) => refOf(r) === `complaints/${cid}`);
const cmp = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function regression(browser, afterOrigin, beforeOrigin) {
    const res = [];
    const ok = (id, name, cond, detail = '') => res.push({ id, name, pass: !!cond, detail });
    for (const name of Object.keys(SCENARIOS)) {
        const A = await runScenario(browser, afterOrigin, name);
        const B = await runScenario(browser, beforeOrigin, name);
        const a = A.snap, b = B.snap;
        // 공통 — 민원 문서(=소장이 보는 것)는 변경 전과 **같아야** 한다
        const sameComplaints = cmp(a.complaints, b.complaints);
        const detail = sameComplaints ? '' : `민원 문서가 달라졌다: after ${JSON.stringify(a.complaints).slice(0, 200)} / before ${JSON.stringify(b.complaints).slice(0, 200)}`;
        if (name === 'R1') {
            const made = a.complaints.find((c) => c.id.startsWith('NEW'));
            const rs = made ? recFor(a, made.id) : [];
            const r = rs[0];
            ok('R1', '민원 탭 신규 — 민원 문서는 그대로, record 가 **생긴다**(전: 0건)',
                sameComplaints && recFor(b, (b.complaints.find((c) => c.id.startsWith('NEW')) || {}).id).length === 0
                && rs.length === 1 && r.kind === '민원' && r.source === 'worklog' && r.aiStatus === 'none'
                && r.status === '처리중' && r.text === '예시 옥상 방수 확인 요청' && r.loc === '301호'
                && r.date === DAY && r.rawRef === `recordRaw/${r.id}` && a.raws.some((x) => x.id === r.id && x.rawText === '예시 옥상 방수 확인 요청'),
                detail || `after ${rs.length}건 ${JSON.stringify(r || null).slice(0, 220)} · before ${recFor(b, (b.complaints.find((c) => c.id.startsWith('NEW')) || {}).id).length}건`);
        }
        if (name === 'R2') {
            const ra = recFor(a, 'c1')[0] || {};
            const rb = recFor(b, 'c1')[0] || {};
            ok('R2', '민원 탭 수정 — record 의 문장·날짜·위치가 따라간다(전: 옛 값 그대로)',
                sameComplaints && ra.text === '예시 민원 하나 — 고친 내용' && ra.date === PREV && ra.loc === '202호'
                && rb.text === '예시 민원 하나' && rb.date === DAY,
                detail || `after ${JSON.stringify({ t: ra.text, d: ra.date, l: ra.loc })} · before ${JSON.stringify({ t: rb.text, d: rb.date, l: rb.loc })}`);
        }
        if (name === 'R3') {
            const ca = a.complaints.find((c) => c.id === 'c2') || {};
            const cb = b.complaints.find((c) => c.id === 'c2') || {};
            const ra = recFor(a, 'c2')[0] || {};
            const rb = recFor(b, 'c2')[0] || {};
            ok('R3', '★수정 폼이 낡은 status 로 완료를 되돌리지 않는다(전: 민원·record 둘 다 처리중으로 되돌아감)',
                ca.status === '완료' && ra.status === '완료' && cb.status === '처리중' && rb.status === '처리중'
                && ca.content === '예시 민원 둘 — 메모만 고침',
                `after 민원 ${ca.status}/record ${ra.status} · before 민원 ${cb.status}/record ${rb.status}`);
        }
        if (name === 'R4') {
            const ra = a.records.find((r) => r.id === 'r1') || {};
            const rb = b.records.find((r) => r.id === 'r1') || {};
            ok('R4', '민원 탭 삭제 — record 가 닫힌다(전: 원본 없는 record 가 살아남음)',
                sameComplaints && !a.complaints.some((c) => c.id === 'c1') && ra.deletedAt === 'TS'
                && ra.deletedSource === 'complaints/c1' && !rb.deletedAt,
                detail || `after deletedAt=${ra.deletedAt} · before deletedAt=${rb.deletedAt}`);
        }
        if (name === 'R5') {
            const made = a.complaints.find((c) => c.id.startsWith('NEW')) || {};
            const madeB = b.complaints.find((c) => c.id.startsWith('NEW')) || {};
            const ra = recFor(a, made.id)[0] || {};
            const rb = recFor(b, madeB.id)[0] || {};
            const same = ['date', 'text', 'kind', 'aiStatus', 'source', 'status', 'loc', 'legacyCategory']
                .every((k) => ra[k] === rb[k]);
            const logA = a.records.filter((r) => r.kind === '일지');
            ok('R5', "'오늘 적기' 저장 — 민원·record 내용이 변경 전과 같고, 일지 줄 record 에 실제 원본 ID 저장",
                sameComplaints && same && ra.inputId === rb.inputId && logA.length === 1 && logA[0].text === '예시 옥상 순찰'
                && a.workLogs.length === 1 && a.workLogs[0].content === '예시 옥상 순찰'
                && logA[0].workLogId === a.workLogs[0].id,
                detail || `after ${JSON.stringify(ra).slice(0, 200)} · before ${JSON.stringify(rb).slice(0, 200)}`);
        }
        if (name === 'R6') {
            const ra = recFor(a, 'c3')[0] || {};
            const rb = recFor(b, 'c3')[0] || {};
            ok('R6', "'오늘 적기' 말로 고치기 — 민원·record 가 같은 문장이 된다",
                sameComplaints && ra.text === '예시 민원 셋 — 말로 고친 내용' && rb.text === '예시 민원 셋 — 말로 고친 내용',
                detail || `after "${ra.text}" · before "${rb.text}"`);
        }
        if (name === 'R7') {
            const ra = a.records.find((r) => r.id === 'r3') || {};
            const rb = b.records.find((r) => r.id === 'r3') || {};
            ok('R7', "'오늘 적기' 삭제 — 민원이 지워지고 record 가 닫힌다(양쪽 다)",
                sameComplaints && !a.complaints.some((c) => c.id === 'c3') && ra.deletedAt === 'TS' && rb.deletedAt === 'TS',
                detail || `after ${ra.deletedAt} · before ${rb.deletedAt}`);
        }
        if (name === 'R8') {
            const ra = a.records.find((r) => r.id === 'r3') || {};
            const logA = a.records.filter((r) => r.kind === '일지');
            const logB = b.records.filter((r) => r.kind === '일지');
            ok('R8', "구분 바꾸기(민원→일지) — 일지 줄·record 가 생기고 민원 쪽은 닫힌다 · inputId 사슬 유지",
                sameComplaints && ra.deletedAt === 'TS' && logA.length === 1 && logA[0].text === '예시 민원 셋'
                && logA[0].inputId === 'in1' && logB.length === 1 && logB[0].inputId === undefined
                && a.workLogs.length === 1 && logA[0].workLogId === a.workLogs[0].id,
                detail || `after 일지 ${JSON.stringify(logA[0] || null).slice(0, 160)} · before inputId=${(logB[0] || {}).inputId}`);
        }
        ok(`${name}E`, `${name} 페이지 오류 없음(전/후)`, A.errs.length === 0 && B.errs.length === 0,
            [...A.errs.slice(0, 2), ...B.errs.slice(0, 2)].join(' | '));
    }
    return res;
}

// ══════════════════ 헬퍼 계약 (작업 트리만) ══════════════════
async function contracts(browser, origin, { slow }) {
    const res = [];
    const ok = (id, name, cond, detail = '') => res.push({ id, name, pass: !!cond, detail });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    try {
        await page.goto(`${origin}/index.html`, { waitUntil: 'load' });
        await page.waitForTimeout(900);
        await installFakeDb(page, SEED());
        const call = (fn, args) => fdb(page, async ({ fn, args }) => {
            const rec = await import('/js/api/records.js');
            const FV = firebase.firestore.FieldValue;
            const fix = (o) => JSON.parse(JSON.stringify(o), (k, v) => (v === '__TS__' ? FV.serverTimestamp() : v));
            try { return { ok: true, r: await rec[fn](...args.map(fix)) }; }
            catch (e) { return { ok: false, msg: e.message, capped: !!e.capped }; }
        }, { fn, args });

        // U1 — 만들기: 민원·원문·기록이 **한 커밋**에 들어간다
        const c0 = await fdb(page, () => window.__fdb.commits);
        const u1 = await call('commitComplaintCreate', [{ date: DAY, title: '예시 계약', content: '예시 계약', status: '처리중', subjectMain: '' }, { source: 'worklog', rawText: '예시 계약 원문' }]);
        const log1 = await fdb(page, () => window.__fdb.log.slice(-3));
        ok('U1', '만들기 — 민원·원문·기록이 batch 한 번에(커밋 1회)',
            u1.ok && (await fdb(page, () => window.__fdb.commits)) - c0 === 1
            && log1.filter((x) => x[0] === 'batch-set').length === 3
            && log1.some((x) => x[1].includes('/complaints/')) && log1.some((x) => x[1].startsWith('recordRaw/')),
            JSON.stringify(log1));

        // U2 — 수정: 이미 같은 값이면 record 를 안 쓴다
        const before2 = await fdb(page, () => (window.__fdb.log || []).length);
        const u2 = await call('commitComplaintUpdate', ['c1', { content: '예시 민원 하나', title: '예시 민원 하나', updatedAt: '__TS__' }]);
        const after2 = await fdb(page, (n) => window.__fdb.log.slice(n), before2);
        ok('U2', '수정 — 문장이 그대로면 record 를 건드리지 않는다',
            u2.ok && u2.r.synced === 0 && !after2.some((x) => x[1].includes('/records/')), JSON.stringify(after2));

        // U3 — status 를 받으면 거절한다(폼이 낡은 상태를 다시 쓰는 길을 코드로 막는다)
        const u3 = await call('commitComplaintUpdate', ['c1', { content: 'x', status: '처리중' }]);
        ok('U3', '수정 헬퍼가 status 를 받으면 거절한다', !u3.ok && /commitComplaintStatus/.test(u3.msg || ''), u3.msg || '');

        // U4 — 지우기: 민원은 delete, record 는 소프트 삭제(규칙이 하드 삭제를 막는다)
        const u4 = await call('commitComplaintDelete', ['c1', { reason: '예시 삭제' }]);
        const snap4 = await snapshot(page);
        ok('U4', '지우기 — 민원은 사라지고 record 는 deletedAt 으로 닫힌다',
            u4.ok && !snap4.complaints.some((c) => c.id === 'c1')
            && (snap4.records.find((r) => r.id === 'r1') || {}).deletedAt === 'TS'
            && (snap4.records.find((r) => r.id === 'r1') || {}).deletedReason === '예시 삭제', JSON.stringify(u4));

        // U5 — 조회가 실패하면 민원만 커밋하고 recordFailures 를 같은 batch 에 싣는다
        await setFlag(page, 'failQuery', 'records 조회 실패(시험)');
        const u5 = await call('commitComplaintDelete', ['c2', {}]);
        await setFlag(page, 'failQuery', '');
        const snap5 = await snapshot(page);
        const f5 = snap5.failures.find((f) => f.sample === 'complaints/c2');
        ok('U5', '조회 실패 — 민원 삭제는 되고 실패가 recordFailures(stage delete)에 남는다',
            u5.ok && u5.r.lookupFailed && !snap5.complaints.some((c) => c.id === 'c2')
            && !(snap5.records.find((r) => r.id === 'r2') || {}).deletedAt && f5 && f5.stage === 'delete',
            `${JSON.stringify(u5)} · ${JSON.stringify(f5 || null)}`);

        // U6 — 조회가 멈추면 3초 천장 뒤 민원만 커밋
        if (slow) {
            await setFlag(page, 'hangQuery', true);
            const t0 = Date.now();
            const u6 = await call('commitComplaintUpdate', ['c3', { content: '예시 천장', title: '예시 천장' }]);
            const took = Date.now() - t0;
            await setFlag(page, 'hangQuery', false);
            const snap6 = await snapshot(page);
            ok('U6', '조회가 멈추면 3초 천장 뒤 민원만 저장 + 실패 기록',
                u6.ok && u6.r.lookupFailed && took >= 2800 && took < 7000
                && (snap6.complaints.find((c) => c.id === 'c3') || {}).content === '예시 천장'
                && snap6.failures.some((f) => f.stage === 'update'), `${took}ms · ${JSON.stringify(u6)}`);
        }

        // U7 — 커밋이 천장에 걸리면 '실패'가 아니라 slow (느림을 실패로 처리하면 같은 민원이 두 벌 된다)
        if (slow) {
            await setGate(page);
            const p7 = fdb(page, async () => {
                const rec = await import('/js/api/records.js');
                window.__u7 = rec.commitComplaintCreate({ date: '2026-09-14', title: '예시 느림', content: '예시 느림', status: '처리중' }, { source: 'worklog', rawText: '예시 느림' })
                    .then((r) => ({ ok: true, r }), (e) => ({ ok: false, msg: e.message }));
            });
            await p7;
            const settled = await until(async () => !!(await fdb(page, () => window.__u7)), 12000);
            const u7 = await fdb(page, () => window.__u7);
            const during = await snapshot(page);
            await openGate(page);
            await until(async () => (await snapshot(page)).complaints.some((c) => c.content === '예시 느림'));
            const done = await snapshot(page);
            const madeId = (done.complaints.find((c) => c.content === '예시 느림') || {}).id;
            ok('U7', '커밋 천장 — 실패가 아니라 slow 로 돌려주고, 나중에 민원·record 가 함께 반영된다',
                settled && u7 && u7.ok && u7.r.slow === true
                && !during.complaints.some((c) => c.content === '예시 느림')
                && !!madeId && done.records.some((r) => r.legacyRef === `complaints/${madeId}`),
                `${JSON.stringify(u7)} · 천장 시점 민원 ${during.complaints.length} → 반영 뒤 ${done.complaints.length}`);
        }

        // U8 — 커밋이 거부되면 민원도 record 도 안 바뀌고 던진다(원자성)
        await setFlag(page, 'rejectRecordWrites', true);
        const u8 = await call('commitComplaintDelete', ['c3', {}]);
        await setFlag(page, 'rejectRecordWrites', false);
        const snap8 = await snapshot(page);
        ok('U8', '커밋 거부 — 민원도 record 도 안 바뀌고 오류를 던진다(원자성)',
            !u8.ok && snap8.complaints.some((c) => c.id === 'c3')
            && !(snap8.records.find((r) => r.id === 'r3') || {}).deletedAt, JSON.stringify(u8));

        ok('UE', '헬퍼 검사 중 페이지 오류 없음', errs.length === 0, errs.slice(0, 3).join(' | '));
    } catch (e) {
        ok('U0', '헬퍼 검사 진행 중 예외', false, String((e && e.stack) || e).slice(0, 400));
    } finally { await ctx.close(); }
    return res;
}

// ══════════════════ 판정 함수(읽기 전용 검사기) — 가짜 데이터로 ══════════════════
function judgeChecks() {
    const res = [];
    const ok = (id, name, cond, detail = '') => res.push({ id, name, pass: !!cond, detail });
    const src = readRepo('scripts/verify-complaint-records.mjs');
    const cutFn = (name) => {
        const at = src.indexOf(`function ${name}(`);
        return at < 0 ? '' : `function ${name}${src.slice(src.indexOf('(', at), src.indexOf(bodyAfter(src, at), at))}${bodyAfter(src, at)}`;
    };
    // ★사본을 두지 않는다 — 원문에서 잘라 돌린다(§8-4)
    // eslint-disable-next-line no-new-func
    const judge = new Function(`${cutFn('norm')}\n${cutFn('judgeComplaintRecords')}\nreturn judgeComplaintRecords;`)();
    const C = (id, o = {}) => ({ _id: id, date: DAY, title: '예시', content: '예시 문장 ' + id, status: '처리중', ...o });
    const R = (id, ref, o = {}) => ({ _id: id, date: DAY, kind: '민원', aiStatus: 'none', status: '처리중', text: '예시 문장 ' + ref, legacyRef: `complaints/${ref}`, ...o });

    let r = judge({ complaints: [C('a'), C('b')], records: [R('ra', 'a'), R('rb', 'b')], failures: [] });
    ok('V1', '맞는 데이터에서는 아무것도 안 잡는다', r.bad === 0, JSON.stringify(r.out));

    r = judge({ complaints: [C('a', { status: '완료' })], records: [R('ra', 'a')], failures: [] });
    ok('V2', '상태 불일치를 잡는다(완료 여부가 다른 것을 표시한다)', r.out.status.length === 1 && r.out.status[0].done === true, JSON.stringify(r.out.status));

    r = judge({
        complaints: [C('a'), C('b'), C('c', { date: PREV })],
        records: [R('rb', 'b', { text: '예시 옛 문장' }), R('rc', 'c'), R('rx', 'zz'), R('rd', 'a', { deletedAt: 'x' })],
        failures: [],
    });
    ok('V3', '누락·문장·날짜·고아를 각각 잡는다(닫힌 record 는 살아 있는 것으로 안 센다)',
        r.out.missing.length === 1 && r.out.missing[0].id === 'a'
        && r.out.text.length === 1 && r.out.text[0].id === 'b'
        && r.out.date.length === 1 && r.out.date[0].id === 'c'
        && r.out.orphan.length === 1 && r.out.orphan[0].id === 'zz',
        JSON.stringify({ m: r.out.missing.length, t: r.out.text.length, d: r.out.date.length, o: r.out.orphan.length }));

    r = judge({ complaints: [C('a')], records: [R('r1', 'a'), R('r2', 'a')], failures: [] });
    ok('V4', '한 민원에 살아 있는 record 가 둘이면 잡는다', r.out.dup.length === 1, JSON.stringify(r.out.dup));

    r = judge({
        complaints: [C('a'), C('b', { content: '예시 문장 a' })],
        records: [R('ra', 'a'), R('rb', 'b', { text: '예시 문장 a' })], failures: [],
    });
    ok('V5', '같은 날 같은 문장의 민원은 **실패로 세지 않고** 참고로만 알린다',
        r.bad === 0 && r.note.sameText.length === 1, JSON.stringify(r.note.sameText));

    // 줄 정규화가 verify-p0 과 같은 자인가 — 한쪽만 글머리를 벗기면 ④가 통째로 헛돈다
    const vp0 = readRepo('scripts/verify-p0.mjs');
    const at = vp0.indexOf('const norm = ');
    // eslint-disable-next-line no-new-func
    const normA = new Function(`${cutFn('norm')}\nreturn norm;`)();
    // eslint-disable-next-line no-new-func
    const normB = new Function(`${vp0.slice(at, vp0.indexOf('\n', at))}\nreturn norm;`)();
    const cases = ['- 예시 줄', '·예시 줄', '  띄어쓰기   많음  ', '* 별표', '보통 줄'];
    ok('V6', '줄 정규화가 verify-p0 과 같은 답을 낸다', cases.every((s) => normA(s) === normB(s)),
        cases.filter((s) => normA(s) !== normB(s)).join(' · '));
    return res;
}

function report(res) {
    for (const r of res) console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.id.padEnd(4)} ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
    return res.filter((r) => !r.pass);
}

async function main() {
    const a = await serve(afterBytes);
    const b = await serve(beforeBytes);
    const afterOrigin = `http://127.0.0.1:${a.port}`;
    const beforeOrigin = `http://127.0.0.1:${b.port}`;
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        console.log(`\n■ 민원 ↔ records 정합성 (변경 전 기준 ${BASE_REF})`);
        const all = [...staticChecks(), ...judgeChecks(),
            ...await regression(browser, afterOrigin, beforeOrigin),
            ...await contracts(browser, afterOrigin, { slow: true })];
        const fails = report(all);
        if (!MUTATE) {
            console.log('\n' + (fails.length ? `FAIL ${fails.length}건: ${fails.map((f) => f.id).join(', ')}` : `전부 통과 (${all.length}항목)`));
            process.exitCode = fails.length ? 1 : 0;
            return;
        }
        if (fails.length) { console.log('\n★기준선이 빨갛다 — 머테이션을 돌려도 의미가 없다'); process.exitCode = 1; return; }
        console.log('\n■ 머테이션 — 각각 겨냥한 검사가 빨개져야 한다(안 빨개지면 그 검사는 헛돈다)');
        let missed = 0;
        for (const mu of MUTATIONS) {
            current = mu;
            beforeCache.clear();
            let out;
            try {
                const slow = mu[3].some((id) => SLOW.includes(id));
                out = [...staticChecks(), ...judgeChecks(),
                    ...await regression(browser, afterOrigin, beforeOrigin),
                    ...await contracts(browser, afterOrigin, { slow })];
            } catch (e) {
                out = [{ id: 'M!', name: '머테이션 적용 실패', pass: false, detail: e.message }];
            }
            const red = out.filter((r) => !r.pass).map((r) => r.id);
            const hit = red.some((id) => mu[3].includes(id));
            if (!hit) missed++;
            console.log(`  ${hit ? 'RED  ' : '★초록'}  ${mu[0]}  ← 빨개진 검사: ${red.join(', ') || '없음'}${hit ? '' : `  (겨냥: ${mu[3].join(',')})`}`);
        }
        current = null;
        console.log('\n' + (missed ? `★${missed}건이 안 잡힌다` : `머테이션 ${MUTATIONS.length}종 전부 겨냥한 검사에서 잡힌다`));
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
        a.server.close();
        b.server.close();
    }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
