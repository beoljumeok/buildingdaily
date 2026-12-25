// node scripts/check-hq-api.mjs -- real HTTP handlers, in-memory Firestore/Auth boundary.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';

const ts = day => ({ toDate: () => new Date(`2026-10-${String(day).padStart(2, '0')}T01:00:00Z`) });
const records = {
    'orgs/org-a': { name: 'Company A' },
    'orgs/org-a/buildings/site-a': { name: 'Site A' },
    'orgs/org-b/buildings/site-b': { name: 'Site B' },
    'apartments/site-a': {}, 'apartments/site-b': {},
    'apartments/site-a/summary/main': { openComplaints: 2, updatedAt: ts(7), approvalPending: 1, approvalOldestAt: '2026-10-07T01:00:00.000Z', approvalUpdatedAt: ts(7) },
    'apartments/site-a/workLogs/l1': { date: '2026-10-07', content: 'Line one\nLine two', workPhotos: ['PRIVATE_URL'], inspection: [{ facility: '승강기', status: '정상', note: '' }] },
    'apartments/site-a/complaints/c1': { content: 'No date, still visible', status: '처리중', memo: '업체 확인 중', photos: ['PRIVATE_URL'] },
    'apartments/site-a/complaints/c2': { date: '2026-10-07', title: '누수', content: '301호 누수', status: '완료' },
};
for (let i = 0; i < 53; i++) records[`apartments/site-a/approvals/a${String(i).padStart(2, '0')}`] = {
    date: '2026-10-07', timestamp: ts(7), title: 'Document ' + i, status: i === 52 ? '임시저장' : '대기',
    vpStatus: '승인', presStatus: '대기', html: '<script>PRIVATE_HTML</script>',
    ...(i === 49 ? { editedAfterApproval: true, lastEditedAt: ts(8), editCount: 2 } : {}),
    rawData: i === 51 ? { expTitle: '지출', expNote: '비용은 첨부 참조', expPhotos: ['PRIVATE_URL'] }
        : i === 50 ? { type: 'notice', title: '정기집회 소집', date: '2026-10-29', start: '19:00', place: '3층 회의실', what: '소집합니다',
            agenda: ['예산 승인의 건'], asks: ['위임장 제출'], signer: '관리단 회장', html: '<style>PRIVATE_HTML</style>' }
        : i === 49 ? { expTitle: '배수펌프', expNote: '견적 비교', expAmount: 1980000, expPhotos: ['PRIVATE_URL', 'PRIVATE_URL'] } : {
        type: 'doc', docTitle: '공문', docPurpose: '<img src=x onerror=alert(1)>', docPhotos: ['PRIVATE_URL'],
        docItems: [{ label: '금액', value: '1,320,000원', vatSeparate: true }],
        docTableRows: [{ name: '업체', amt: '', note: '추후 확정', highlight: true }], hidden: 'PRIVATE_SECRET',
    },
};
const calls = [];
const snapshot = (path, fields) => {
    const data = fields ? Object.fromEntries(fields.filter(key => Object.hasOwn(records[path] || {}, key)).map(key => [key, records[path][key]])) : records[path] || {};
    return { id: path.split('/').at(-1), exists: Object.hasOwn(records, path), get: key => data[key], data: () => data };
};
function ref(path, settings = {}) {
    return {
        collection: name => ref(path + '/' + name), doc: id => ref(path + '/' + id, { document: true }),
        orderBy: (field, direction = 'asc') => ref(path, { ...settings, field, direction }),
        where: (field, op, value) => { assert.ok(['>=', '<='].includes(op)); return ref(path, { ...settings, where: [...(settings.where || []), [field, op, value]] }); },
        limit: limit => ref(path, { ...settings, limit }),
        startAfter: boundary => ref(path, { ...settings, after: boundary.id }),
        select: (...fields) => { assert.ok(!fields.includes('html')); return ref(path, { ...settings, fields }); },
        async get() {
            calls.push(path);
            if (settings.document) return snapshot(path);
            const prefix = path + '/';
            let docs = Object.keys(records).filter(key => key.startsWith(prefix) && !key.slice(prefix.length).includes('/')).map(key => snapshot(key));
            if (settings.field && settings.field !== '__name__') docs = docs.filter(d => d.get(settings.field) !== undefined);
            for (const [f, op, v] of settings.where || []) docs = docs.filter(d => d.get(f) !== undefined && (op === '>=' ? d.get(f) >= v : d.get(f) <= v));   // 값이 없는 문서는 범위 조회에서 빠진다(실서버)
            const value = d => settings.field === '__name__' || !settings.field ? d.id : d.get(settings.field)?.toDate?.().getTime() ?? d.get(settings.field);
            docs.sort((a, b) => (settings.direction === 'desc' ? -1 : 1) * (value(a) < value(b) ? -1 : value(a) > value(b) ? 1 : a.id.localeCompare(b.id)));
            if (settings.after) docs = docs.slice(docs.findIndex(d => d.id === settings.after) + 1);
            docs = docs.slice(0, settings.limit || docs.length);
            return { docs: docs.map(d => snapshot(prefix + d.id, settings.fields)), size: docs.length };
        },
    };
}
const exports = {};
const requireModule = createRequire(import.meta.url);
const access = requireModule('../functions/appAccess.js');
if (process.argv.includes('--mutation-idor')) access.authorizedHqSite = async (db, _user, aptId) => db.collection('apartments').doc(aptId);
const ctx = { exports, console, require: name => {
    if (name === 'firebase-functions/https') return { onRequest: (opts, handler) => { assert.equal(opts.invoker, 'public'); return handler; } };
    if (name === 'firebase-functions/logger') return { info() {}, warn() {}, error() {} };
    // hqFile(2-30)의 첨부 판정은 check-hq-approvals 가 본다 — 여기서 부르면 실패로 드러나게 던진다
    if (name === 'firebase-admin/storage') return { getStorage: () => { throw new Error('storage is not used by hqSites/hqSiteData'); } };
    if (name === 'firebase-admin/firestore') return { getFirestore: () => ({ collection: name => ref(name) }), FieldPath: { documentId: () => '__name__' } };
    if (name === 'firebase-admin/auth') return { getAuth: () => ({ verifyIdToken: async (token, revoked) => {
        assert.equal(revoked, true);
        if (token === 'expired') throw new Error('expired');
        if (token === 'password' || token === 'mixed') return {
            uid: token, role: 'hq', orgId: 'org-a',
            ...(token === 'password' ? { mustChangePw: true } : { aptId: 'site-a' }),
        };
        if (token === 'demo') return { uid: token, role: 'hq', orgId: 'demo-hq' };
        if (token === 'dev-password') return { uid: token, role: 'dev', mustChangePw: true };
        return { uid: token, role: token, orgId: token === 'hq' || token === 'staff' ? 'org-a' : undefined };
    } }) };
    // 주간 취합 계산(2026-11-17) — 파이어베이스 의존 없는 순수 모듈이라 진짜를 넘긴다. 판정은 check-weekly · check-hq-approvals S7
    if (name === './weekly') return requireModule('../functions/weekly.js');
    if (name === './appAccess') return access;
    if (name === './approvalTotals') return requireModule('../functions/approvalTotals.js');
    throw new Error('Unexpected import: ' + name);
} };
const source = readFileSync(new URL('../functions/hq.js', import.meta.url), 'utf8');
runInNewContext(source, ctx);
async function call(fn, token, body = {}, method = 'POST', authorization = token && 'Bearer ' + token) {
    const res = { code: 200, body: null, headers: {}, set(k, v) { this.headers[k] = v; }, status(code) { this.code = code; return this; }, json(data) { this.body = data; return this; }, send(data) { this.body = data; return this; } };
    calls.length = 0;
    await exports[fn]({ method, headers: { authorization }, body }, res);
    return res;
}
for (const token of [null, 'expired', 'staff', 'officer', 'not-hq']) {
    const res = await call('hqSiteData', token, { aptId: 'site-a' });
    assert.ok([401, 403].includes(res.code)); assert.equal(calls.length, 0, 'denied auth never queries data');
}
for (const token of ['password', 'mixed', 'dev-password']) {
    for (const fn of ['hqSites', 'hqSiteData', 'hqFile', 'hqWeekly', 'hqForecast']) {
        assert.equal((await call(fn, token, { aptId: 'site-a' })).code, 403, fn + ': account scope');
        assert.equal(calls.length, 0, 'denial occurs before data reads');
    }
}
assert.equal((await call('hqSites', 'hq', {}, 'POST', 'hq')).code, 401, 'raw token is not a bearer header');
let res = await call('hqSiteData', 'hq', { aptId: 'site-b' });
assert.equal(res.code, 403); assert.ok(!calls.some(path => path.startsWith('apartments/')), 'cross-org site blocked before content reads');
for (const body of [{ aptId: '../site' }, { aptId: ['site-a'] }, { aptId: 'site-a', kind: 'users' }, { aptId: 'site-a', kind: ['logs'] }, { aptId: 'site-a', cursor: 'a1' }, { aptId: 'site-a', kind: 'logs', cursor: '../x' }]) {
    assert.equal((await call('hqSiteData', 'hq', body)).code, 400);
}
res = await call('hqSites', 'hq');
assert.equal(res.code, 200); assert.equal(res.body.sites.length, 1); assert.equal(res.body.sites[0].aptId, 'site-a');
assert.equal(res.headers['Cache-Control'], 'private, no-store');
assert.equal(res.body.sites[0].summaryUpdatedAt, '2026-10-07T01:00:00.000Z');
assert.equal(res.body.sites[0].approvalPending, 1);
assert.ok(!calls.some(path => /workLogs|complaints|approvals/.test(path)), 'overview reads summaries, not every record');
const cached = records['apartments/site-a/summary/main'];
records['apartments/site-a/summary/main'] = { openComplaints: 2, updatedAt: ts(7), approvalPending: 0 };
res = await call('hqSites', 'hq');
assert.equal(res.code, 200);
assert.equal(res.body.sites[0].approvalPending, 52, 'legacy cache recovered from approval records instead of the old count');
assert.ok(calls.includes('apartments/site-a/approvals') && !calls.includes('apartments/site-b/approvals'));
records['apartments/site-a/summary/main'] = cached;
res = await call('hqSiteData', 'hq', { aptId: 'site-a' });
assert.equal(res.code, 200); assert.equal(res.body.logs[0].content, 'Line one\nLine two');
assert.equal(res.body.complaints.length, 2); assert.ok(res.body.complaints.some(c => c.date === '' && c.memo));
assert.equal(res.body.approvals.length, 49); assert.equal(res.body.paging.approvals.hasMore, true);
assert.ok(!res.body.approvals.some(a => a.status === '임시저장'));
const serialized = JSON.stringify(res.body);
for (const secret of ['PRIVATE_URL', 'PRIVATE_HTML', 'PRIVATE_SECRET', '"html":', '"rawData":']) assert.ok(!serialized.includes(secret), 'DTO excludes ' + secret);
const expense = res.body.approvals.find(a => a.kind === 'expense');
assert.equal(expense.body.note, '비용은 첨부 참조'); assert.ok(!Object.hasOwn(expense.body, 'amount'), 'unknown amount is not zero');
const official = res.body.approvals.find(a => a.kind === 'official');
assert.equal(official.body.items[0].value, '1,320,000원'); assert.equal(official.body.items[0].vatSeparate, true);
// 2-30 — 공고문 · 금액 · 승인 후 수정 · 첨부 수. ★수정 표시 칸은 select(projection) 에 들어 있어야 읽힌다 — 이 가짜는 projection 을 실제로 한다
const notice = res.body.approvals.find(a => a.kind === 'notice');
assert.equal(notice.id, 'a50'); assert.equal(notice.body.place, '3층 회의실'); assert.deepEqual(notice.body.agenda, ['예산 승인의 건']);
assert.equal(notice.body.signer, '관리단 회장'); assert.equal(notice.fileCount, 0); assert.ok(!JSON.stringify(notice).includes('style'));
const paid = res.body.approvals.find(a => a.id === 'a49');
assert.equal(paid.kind, 'expense'); assert.equal(paid.body.amount, 1980000); assert.equal(paid.fileCount, 2);
assert.equal(paid.editedAfterApproval, true); assert.equal(paid.editCount, 2); assert.equal(paid.lastEditedAt, '2026-10-08T01:00:00.000Z');
assert.ok(res.body.approvals.filter(a => a.id !== 'a49').every(a => a.editedAfterApproval === false && a.lastEditedAt === null), 'only edited documents carry the mark');
assert.equal(official.fileCount, 1, 'fileCount uses the same list as hqFile indexes');
res = await call('hqSiteData', 'hq', { aptId: 'site-a', kind: 'approvals', cursor: res.body.paging.approvals.cursor });
assert.equal(res.body.approvals.length, 3); assert.equal(res.body.paging.approvals.hasMore, false);
assert.ok(!Object.hasOwn(res.body, 'logs')); assert.ok(!calls.some(p => /workLogs|complaints/.test(p)), 'more reads only selected kind');
assert.equal((await call('hqSiteData', 'hq', { aptId: 'site-a', kind: 'logs', cursor: 'gone' })).code, 409);
assert.equal((await call('hqSiteData', 'dev', { aptId: 'site-b' })).code, 200, 'dev existing read-only scope stays intact');
assert.equal((await call('hqSiteData', null, {}, 'GET')).code, 405);
for (let i = 0; i < 125; i++) records[`apartments/site-a/workLogs/page-${i}`] = { date: '2026-10-07', content: 'Same date ' + i };
for (let i = 0; i < 163; i++) records[`apartments/site-a/complaints/page-${i}`] = { title: 'No date ' + i, status: '처리중' };
for (const [kind, collection] of [['logs', 'workLogs'], ['complaints', 'complaints'], ['approvals', 'approvals']]) {
    const expected = Object.keys(records).filter(path => path.startsWith(`apartments/site-a/${collection}/`) && records[path].status !== '임시저장');
    let cursor, seen = [];
    for (let n = 0; n < 10; n++) {
        const result = await call('hqSiteData', 'hq', { aptId: 'site-a', kind, ...(cursor ? { cursor } : {}) });
        assert.equal(result.code, 200);
        seen.push(...result.body[kind].map(d => d.id));
        if (!result.body.paging[kind].hasMore) break;
        assert.notEqual(result.body.paging[kind].cursor, cursor, 'cursor advances');
        cursor = result.body.paging[kind].cursor;
    }
    assert.equal(new Set(seen).size, seen.length, kind + ' pages contain no duplicates');
    assert.deepEqual(seen.sort(), expected.map(path => path.split('/').at(-1)).sort(), kind + ' pages do not lose records');
}
// 문제 예측(hqForecast · 2026-12-25) — 계산 규칙은 check-weekly F, 여기선 '누구의 무엇을 읽는가'만. 날짜는 오늘(한국) 기준
const ago = n => new Date(Date.now() + 9 * 3600e3 - n * 864e5).toISOString().slice(0, 10);
for (const [site, spot] of [['site-a', '4층'], ['site-b', '9층']]) for (const n of [24, 12, 1]) records[`apartments/${site}/workLogs/leak-${n}`] = { date: ago(n), content: `${spot} 복도 천장 누수` };
for (const n of [120, 100]) records[`apartments/site-a/workLogs/old-${n}`] = { date: ago(n), content: '4층 복도 천장 누수' };
const mine = () => calls.filter(p => p.startsWith('apartments/')).map(p => p.split('/')[1]);
res = await call('hqForecast', 'hq', { aptId: 'site-b', orgId: 'org-b', demo: [{ aptId: 'site-b', logs: [], complaints: [] }] });
assert.equal(res.code, 200);
assert.equal(JSON.stringify(res.body.items.map(x => [x.aptId, x.key, x.times])), '[["site-a","4층 누수",3]]', 'forecast: own sites only, last 90 days only, demo rows ignored outside the demo org');
assert.equal(res.body.sites, 1); assert.ok(mine().length && mine().every(id => id === 'site-a'), 'forecast never reads another company');
assert.ok(!JSON.stringify(res.body).includes('PRIVATE'), 'forecast carries no photo address');
res = await call('hqForecast', 'dev');
assert.equal(JSON.stringify(res.body.items.map(x => x.aptId).sort()), '["site-a","site-b"]', 'developer sees every site, as in hqSites');
const demo = [{ aptId: 'demo-1', logs: [20, 1].map(n => ({ id: 'd' + n, date: ago(n), content: '2층 누수' })), complaints: [] }, { aptId: '../x', logs: [], complaints: [] }, null];
res = await call('hqForecast', 'demo', { demo });
assert.equal(JSON.stringify([res.body.sites, res.body.items.map(x => [x.aptId, x.times])]), '[1,[["demo-1",2]]]', 'demo org: computes the rows it was given');
assert.equal(mine().length, 0, 'demo rows never touch the database');
assert.equal((await call('hqForecast', null, {}, 'GET')).code, 405);
console.log('check-hq-api OK: auth/revocation, org isolation, forecast scope, summaries, DTO privacy, drafts, missing date, pagination, notice/amount/edited (2-30)');
