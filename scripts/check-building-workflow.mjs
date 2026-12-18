// 실행: node scripts/check-building-workflow.mjs
// 실제 메시지 handler + 실제 표 parser/render를 실행. 모의 DB는 경로·정렬·커서·트랜잭션을 처리한다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
let checks = 0;
const pass = name => { checks++; console.log('PASS ' + name); };
const data = new Map([
    ['orgs/org-a/buildings/site-a', { name: '현장 A' }], ['orgs/org-a/buildings/site-c', { name: '현장 C' }],
    ['orgs/org-b/buildings/site-b', { name: '현장 B' }],
    // 11-18 회사 기준 — 데모 본사(demo-hq)만 올릴 수 있다. site-a 는 두 본사에 다 속한다
    ['orgs/demo-hq/buildings/site-a', { name: '현장 A' }], ['orgs/demo-hq/buildings/site-d', { name: '현장 D' }],
    ['apartments/site-a/workLogs/log-1', { date: new Date().toISOString().slice(0, 10), content: '첫 줄\n두 번째 줄' }],
    ['apartments/site-a/approvals/draft', { status: '임시저장' }],
]);
let clock = 0;
const timestamp = () => { const time = Date.now() + clock++; return { toDate: () => new Date(time) }; };
const doc = path => ({ path, id: path.split('/').at(-1), get: async () => snap(path), collection: name => col(path + '/' + name),
    // ★실서버처럼 — set 은 merge 면 합치고 아니면 통째로, update 는 없는 문서면 실패(§8-4)
    async set(value, opt) { data.set(path, opt?.merge ? { ...(data.get(path) || {}), ...value } : value); },
    async update(value) { if (!data.has(path)) throw Object.assign(Error('NOT_FOUND'), { code: 5 }); data.set(path, { ...data.get(path), ...value }); } });
const snap = path => ({ id: path.split('/').at(-1), exists: data.has(path), data: () => data.get(path) });
const col = (path, cfg = {}) => ({
    doc: id => doc(path + '/' + id), orderBy: (field, dir) => col(path, { ...cfg, field, dir }),
    // ★실서버처럼 실제로 거른다 — 그 필드가 없는 문서도 빠진다(§8-4). 같음(==)만 쓴다
    where: (field, op, value) => { assert.equal(op, '=='); return col(path, { ...cfg, filters: [...(cfg.filters || []), [field, value]] }); },
    startAfter: after => col(path, { ...cfg, after: after.id }), limit: limit => col(path, { ...cfg, limit }),
    async get() {
        let docs = [...data.keys()].filter(p => p.startsWith(path + '/') && !p.slice(path.length + 1).includes('/')).map(snap);
        docs = docs.filter(s => !cfg.field || s.data()[cfg.field] !== undefined);
        docs = docs.filter(s => (cfg.filters || []).every(([field, value]) => s.data()[field] === value));
        docs.sort((a, b) => ((cfg.field ? (a.data()[cfg.field]?.toDate().getTime() || 0) - (b.data()[cfg.field]?.toDate().getTime() || 0) : 0)
            || a.id.localeCompare(b.id)) * (cfg.dir === 'desc' ? -1 : 1));
        if (cfg.after) docs = docs.slice(docs.findIndex(d => d.id === cfg.after) + 1);
        const page = docs.slice(0, cfg.limit || docs.length);
        return { docs: page, empty: !page.length, size: page.length };   // ★실서버 QuerySnapshot 처럼 empty·size 도 — 없으면 "없음" 판정이 늘 통과한다
    },
});
const db = { doc, collection: col, getAll: (...refs) => Promise.all(refs.filter(r => typeof r?.get === 'function').map(ref => ref.get())), async runTransaction(fn) {
    const writes = [];
    await fn({ get: ref => ref.get(), set: (ref, value) => writes.push([ref.path, value]), update: (ref, value) => writes.push([ref.path, { ...data.get(ref.path), ...value }]) });
    writes.forEach(([path, value]) => data.set(path, value));
} };
const files = new Map(), file = path => ({
    save: async (bytes, options) => files.set(path, { bytes, options }),
    getMetadata: async () => [{ size: files.get(path).bytes.length }], download: async () => [files.get(path).bytes],
});
const tokens = {
    hq: { uid: 'hq-a', role: 'hq', orgId: 'org-a' }, other: { uid: 'hq-b', role: 'hq', orgId: 'org-b' },
    staff: { uid: 'staff-a', role: 'staff', aptId: 'site-a' }, staffC: { uid: 'staff-c', role: 'staff', aptId: 'site-c' },
    staffB: { uid: 'staff-b', role: 'staff', aptId: 'site-b' }, officer: { uid: 'officer', role: 'officer', aptId: 'site-a' },
    hqDemo: { uid: 'hq-d', role: 'hq', orgId: 'demo-hq' }, staffD: { uid: 'staff-d', role: 'staff', aptId: 'site-d' },
    dev: { uid: 'dev', role: 'dev' }, password: { uid: 'p', role: 'hq', orgId: 'org-a', mustChangePw: true },
    mixed: { uid: 'mixed', role: 'hq', orgId: 'org-a', aptId: 'site-a' },
};
const access = createRequire(import.meta.url)('../functions/appAccess.js');
const exports = {}, context = { exports, Buffer, Date, console, require: name => {
    if (name === 'node:crypto') return { createHash };
    if (name === 'firebase-functions/https') return { onRequest: (opts, fn) => { assert.equal(opts.invoker, 'public'); return fn; } };
    if (name === 'firebase-functions/logger') return { error() {} };
    if (name === 'firebase-admin/auth') return { getAuth: () => ({ verifyIdToken: async (token, revoked) => { assert.equal(revoked, true); if (!tokens[token]) throw Error('revoked'); return tokens[token]; } }) };
    if (name === 'firebase-admin/firestore') return { getFirestore: () => db, FieldValue: { serverTimestamp: timestamp } };
    if (name === 'firebase-admin/storage') return { getStorage: () => ({ bucket: () => ({ file }) }) };
    if (name === './appAccess') return access;
    throw Error(name);
} };
let backend = read('functions/messages.js');
if (process.argv.includes('--mutate-tenant')) backend = backend.replace('if (!memberDoc)', 'if (false)');
// 회사 기준 머테이션 — 하나씩 걸면 빨개져야 한다(node scripts/check-building-workflow.mjs --mutate-std-org 등)
const STD_MUT = { '--mutate-std-org': ['if (standard && !PREVIEW_ORGS.has(me.orgId))', 'if (false)'], '--mutate-std-key': ["if (standard && key !== input.requestId && (await db", 'if (false && (await db'],
    '--mutate-std-inbox': ["...(standard ? { kind: 'standard' } : {}) });", '});'], '--mutate-std-member': ['if (orgs.get(orgId)) refs.push', 'refs.push'], '--mutate-duty-org': ["if (me.role !== 'hq' || !PREVIEW_ORGS.has(me.orgId)) throw fail(403, '교육·자격", "if (me.role !== 'hq') throw fail(403, '교육·자격"], '--mutate-duty-member': ['for (const id of ids) if (!await readSiteMembership(db, me.orgId, id))', 'for (const id of ids) if (false)'],
    '--mutate-duty-month': ['t.setUTCDate(Math.min(d, new Date', 't.setUTCDate(d || Math.min(d, new Date'],
    '--mutate-check-org': ["if (me.role !== 'hq' || !PREVIEW_ORGS.has(orgId))", "if (me.role !== 'hq')"], '--mutate-check-done': ["if (r.status !== 'done') throw", 'if (false) throw'],
    '--mutate-check-once': ['if (r.checkedAt) return;', ''], '--mutate-check-reset': ['{ receipt.status = input.status; delete receipt.checkedAt; delete receipt.checkedBy; }', '{ receipt.status = input.status; }'],
    '--mutate-std-reply': ["if (snap.data().kind === 'standard' && input.status !== 'comment')", 'if (false)'] };
for (const [flag, [from, to]] of Object.entries(STD_MUT)) if (process.argv.includes(flag)) { assert.ok(backend.includes(from), flag); backend = backend.replace(from, to); }
runInNewContext(backend, context);
async function call(token, body, extra = {}) {
    const response = { code: 200, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; }, send(body) { this.body = body; return this; } };
    await exports.hqMessages({ method: 'POST', headers: { authorization: 'Bearer ' + token, origin: 'https://buildingdaily.co.kr', ...extra }, body }, response);
    return response;
}
// ponytail: 로컬 미리보기에서도 같은 권한·쿼리 모의를 사용한다. 실 Firestore emulator를 대체하지 않는다.
export { exports as handlers, data as fixtureData, tokens as fixtureTokens, files as fixtureFiles };
if (process.argv[1] === fileURLToPath(import.meta.url)) try {
    for (const token of ['expired', 'officer', 'dev', 'password', 'mixed']) assert.ok([401, 403].includes((await call(token, { action: 'list' })).code));
    assert.equal((await call('hq', { action: 'list' }, { authorization: 'hq' })).code, 401);
    pass('만료·관리단·개발자·비밀번호 변경 대상 접근 차단');
    assert.equal((await call('hq', { action: 'list' }, { origin: 'https://evil.example' })).code, 403); pass('허용되지 않은 Origin 거부');
    const base = { action: 'create', requestId: 'message-1', kind: 'task', title: '<img src=x onerror=alert(1)>', body: '점검 결과를 제출해 주세요', aptIds: ['site-a', 'site-c'], due: new Date().toISOString().slice(0, 10), files: [{ name: '보고서.pdf', data: Buffer.from('%PDF-1.4\nTest').toString('base64') }] };
    assert.equal((await call('hq', { ...base, aptIds: ['site-b'] })).code, 403); pass('다른 본사 현장 발송 차단');
    assert.equal((await call('staff', base)).code, 403); pass('소장 발송 차단');
    assert.equal((await call('hq', { ...base, due: '2026-99-99' })).code, 400); pass('잘못된 날짜 거부');
    assert.equal((await call('hq', { ...base, files: [{ name: 'fake.pdf', data: Buffer.from('<script>bad</script>').toString('base64') }] })).code, 400); pass('확장자 위장 첨부 거부');
    assert.equal((await call('hq', base)).code, 200);
    assert.ok(data.has('hqInbox/site-a/messages/message-1') && data.has('hqInbox/site-c/messages/message-1'));
    // 10-09: 수신 현장에만 '본사 소속' 힌트(apartments/{aptId}.hqInboxAt) — 소장 화면은 이게 있을 때만 함수를 부른다
    assert.ok(data.get('apartments/site-a')?.hqInboxAt && data.get('apartments/site-c')?.hqInboxAt && !data.has('apartments/site-b'));
    const count = data.size; assert.equal((await call('hq', base)).code, 200); assert.equal(data.size, count);
    assert.equal((await call('hq', { ...base, body: '변경한 내용' })).code, 409); pass('다현장 원자 발송·동일 요청 멱등성·내용 변경 충돌');
    assert.equal((await call('other', { action: 'detail', id: 'message-1' })).code, 404);
    assert.equal((await call('staffB', { action: 'detail', id: 'message-1' })).code, 404); pass('다른 회사·수신하지 않은 현장 상세 차단');
    const staffList = await call('staff', { action: 'list' });
    assert.equal(staffList.body.messages.length, 1); assert.ok(!staffList.body.messages[0].body && !staffList.body.messages[0].replies);
    assert.deepEqual(Object.keys(staffList.body.messages[0].receipts), ['site-a']); pass('현장 자기 수신함·목록 최소 DTO');
    await call('staff', { action: 'read', id: 'message-1' });
    const detail = (await call('hq', { action: 'detail', id: 'message-1' })).body.message;
    assert.ok(detail.receipts['site-a'].readAt); assert.equal(detail.receipts['site-c'].readAt, null); pass('현장별 읽음 시각 보존');
    const reply = { action: 'reply', id: 'message-1', requestId: 'reply-1', text: '점검 결과 첨부 완료', status: 'done', link: { collection: 'workLogs', id: 'log-1' } };
    assert.equal((await call('staff', reply)).code, 200); assert.equal((await call('staff', reply)).code, 200);
    const saved = data.get('orgs/org-a/messages/message-1'); assert.equal(saved.replies.length, 1); assert.equal(saved.receipts['site-a'].status, 'done');
    assert.equal((await call('staff', { ...reply, text: '내용 변경' })).code, 409); pass('완료 회신·기존 기록 연결·중복 회신 방지');
    assert.equal((await call('hq', { action: 'linked', id: 'message-1', replyId: 'reply-1' })).body.record.content, '첫 줄\n두 번째 줄');
    assert.equal((await call('staffC', { action: 'linked', id: 'message-1', replyId: 'reply-1' })).code, 403); pass('연결 기록 실제 조회·타현장 연결 차단');
    assert.equal((await call('staff', { ...reply, requestId: 'reply-2', link: { collection: 'approvals', id: 'draft' } })).code, 400); pass('임시저장 결재 연결 거부');
    const bytes = await call('staff', { action: 'file', id: 'message-1', index: 0 });
    assert.equal(bytes.code, 200); assert.ok(bytes.body.toString().startsWith('%PDF')); assert.equal(bytes.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal((await call('staffB', { action: 'file', id: 'message-1', index: 0 })).code, 404); pass('첨부 실제 바이트·권한 차단·다운로드 응답');
    data.delete('orgs/org-a/buildings/site-a');
    assert.equal((await call('staff', { action: 'detail', id: 'message-1' })).code, 403);
    assert.equal((await call('staff', { action: 'list' })).body.messages.length, 0); pass('본사 연결 해제 즉시 수신함 접근 차단');
    data.set('orgs/org-a/buildings/site-a', { name: '현장 A' });
    for (let i = 0; i < 33; i++) assert.equal((await call('hq', { ...base, requestId: 'page-' + i, files: [] })).code, 200);
    const ids = new Set(); let cursor;
    do { const page = (await call('hq', { action: 'list', cursor })).body; for (const m of page.messages) { assert.ok(!ids.has(m.id)); ids.add(m.id); } cursor = page.cursor; } while (cursor);
    assert.equal(ids.size, 34); pass('34개 메시지 페이지 조회 누락·중복 없음');
    // QA 12-01 §6 — 미완료 지시가 최근 30건 밖으로 밀려도 현장 첫 목록(older)에 남는다. page-0 만 진행 중, 나머지는 읽고 완료
    for (let i = 0; i < 33; i++) { const m = data.get('orgs/org-a/messages/page-' + i); m.receipts['site-a'] = { ...m.receipts['site-a'], readAt: timestamp(), status: i === 0 ? 'progress' : 'done' }; }
    const first = (await call('staff', { action: 'list' })).body;
    assert.equal(first.messages.length, 30, '첫 쪽 30건');
    assert.ok(!first.messages.some(m => m.id === 'page-0'), '전제: page-0 은 최근 30건 밖이다');
    assert.equal(JSON.stringify((first.older || []).map(m => m.id)), '["page-0"]',   // JSON — 배열이 vm 영역에서 와 deepEqual 이 원형을 따진다
        '최근 30건 밖의 진행 중 지시를 못 돌려줬다(완료·읽은 것은 빼야 한다): ' + JSON.stringify((first.older || []).map(m => m.id)));
    assert.equal((await call('staff', { action: 'list', cursor: first.cursor })).body.older, undefined, '다음 쪽에는 older 를 다시 안 보낸다');
    pass('최근 30건 밖으로 밀린 미완료 업무지시도 현장 첫 목록에 남는다');
    // 11-18 회사 기준 — 한 판 = 메시지 하나, 같은 key 가 한 기준. 데모 본사만 · 현장은 자기가 받은 최근 판 하나
    const hwp = Buffer.from('d0cf11e0a1b11ae1' + '00'.repeat(8), 'hex').toString('base64');
    const std = { action: 'create', requestId: 'std-1', kind: 'standard', title: '관리사무소 복무 규정', body: '1판', aptIds: ['site-a', 'site-d'], files: [{ name: '복무규정.hwp', data: hwp }] };
    assert.equal((await call('hq', { ...std, aptIds: ['site-a'] })).code, 403, '파일럿 본사는 아직 못 올린다');
    assert.equal((await call('hqDemo', { ...std, due: '2026-12-01' })).code, 400, '기준엔 기한이 없다');
    assert.equal((await call('hqDemo', { ...std, files: [{ name: '위장.hwp', data: Buffer.from('%PDF-1.4 위장').toString('base64') }] })).code, 400, '확장자만 hwp');
    assert.equal((await call('hqDemo', std)).code, 200);
    assert.equal(data.get('hqInbox/site-a/messages/std-1').kind, 'standard'); assert.equal(data.get('hqInbox/site-a/messages/message-1').kind, undefined);
    assert.equal(data.get('orgs/demo-hq/messages/std-1').key, 'std-1'); assert.equal(data.get('orgs/org-a/messages/message-1').key, undefined);
    pass('회사 기준 첫 판 — 데모 본사만 · 기한 없음 · 한글 파일 서명 검사 · 수신함에 종류 표시(공지·업무지시는 그대로)');
    assert.equal((await call('hqDemo', { ...std, requestId: 'std-x', key: 'nope', body: '없는 기준' })).code, 400);
    assert.equal((await call('hqDemo', { ...std, requestId: 'std-y', key: 'message-1', body: '남의 본사 메시지' })).code, 400);
    assert.equal((await call('hqDemo', { ...std, requestId: 'std-2', key: 'std-1', body: '2판 — 휴게시간 조정', aptIds: ['site-a'], files: [] })).code, 200);
    pass('새 판은 같은 본사에 실제로 있는 기준에만 — 없는 key·남의 본사 id 거부');
    const hqStd = (await call('hqDemo', { action: 'standards' })).body.standards;
    assert.equal(hqStd.length, 1); assert.equal(hqStd[0].count, 2); assert.equal(hqStd[0].latest.id, 'std-2'); assert.equal(hqStd[0].versions.map(v => v.id).join(), 'std-2,std-1');
    const aStd = (await call('staff', { action: 'standards' })).body.standards;
    assert.equal(aStd.length, 1); assert.equal(aStd[0].latest.id, 'std-2'); assert.equal(aStd[0].versions, undefined); assert.equal(Object.keys(aStd[0].latest.receipts).join(), 'site-a');
    assert.equal((await call('staffD', { action: 'standards' })).body.standards[0].latest.id, 'std-1', '2판을 안 받은 현장은 받은 판 중 최근');
    assert.equal((await call('hq', { action: 'standards' })).body.standards.length, 0, '다른 본사 기준은 안 보인다');
    pass('기준 목록 — 본사는 판 수·판 목록, 현장은 받은 최근 판 하나 · 열람은 자기 것만 · 본사끼리 격리');
    const bulk = [];
    for (let i = 0; i < 501; i++) {
        const id = 'older-' + String(i).padStart(3, '0');
        const source = 'orgs/demo-hq/messages/' + id, entry = 'hqInbox/site-a/messages/' + id;
        const createdAt = { toDate: () => new Date(2020, 0, 1, 0, i) };
        const receipts = { 'site-a': { status: 'pending', readAt: null } };
        data.set(source, { ...data.get('orgs/demo-hq/messages/std-1'), createdAt, receipts });
        data.set(entry, { orgId: 'demo-hq', kind: 'standard', createdAt });
        bulk.push(source, entry);
    }
    const largeSite = (await call('staff', { action: 'standards' })).body.standards;
    const largeHq = (await call('hqDemo', { action: 'standards' })).body.standards;
    assert.equal(largeSite.length, 1); assert.equal(largeSite[0].latest.id, 'std-2'); assert.equal(largeSite[0].count, 503);
    assert.equal(largeHq[0].latest.id, 'std-2'); assert.equal(largeHq[0].versions.length, 503);
    bulk.forEach(path => data.delete(path));
    pass('회사 기준 판 503개 · 현장과 본사 모두 최신 판 및 전체 판 수 확인');
    assert.equal((await call('staff', { action: 'reply', id: 'std-2', requestId: 'q-1', text: '휴게시간 질문', status: 'done' })).code, 400);
    assert.equal((await call('staff', { action: 'reply', id: 'std-2', requestId: 'q-2', text: '휴게시간 질문', status: 'comment' })).code, 200);
    assert.ok(data.get('orgs/demo-hq/messages/std-2').receipts['site-a'].readAt); assert.equal(data.get('orgs/demo-hq/messages/std-2').receipts['site-a'].status, 'pending');
    pass('회사 기준엔 질문만(처리 완료 회신 거부) · 질문하면 읽음이 남는다');
    data.delete('orgs/demo-hq/buildings/site-a');
    assert.equal((await call('staff', { action: 'standards' })).body.standards.length, 0);
    assert.equal((await call('staff', { action: 'list' })).body.hasStandards, false);
    data.set('orgs/demo-hq/buildings/site-a', { name: '현장 A' });
    assert.equal((await call('staffB', { action: 'standards' })).body.standards.length, 0);
    assert.equal((await call('staffB', { action: 'list' })).body.hasStandards, false);
    pass('소속 끊긴 현장·받지 않은 현장엔 기준이 안 보인다');
    // 11-18 업무지시 마무리 — 본사 '확인 완료'(데모 본사만 · 완료 회신 뒤에만 · 반려 없음) · 새 상태 보고면 옛 확인 무효
    const pastDue = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);   // §8-11 — 날짜를 박지 않는다
    assert.equal((await call('hqDemo', { action: 'create', requestId: 'task-d', kind: 'task', title: '소화기 점검표 제출', body: '이번 주까지', due: pastDue, aptIds: ['site-a', 'site-d'] })).code, 200);
    assert.equal((await call('hqDemo', { action: 'check', id: 'task-d', aptId: 'site-a' })).code, 409, '완료 회신 전엔 확인 못 함');
    assert.equal((await call('staff', { action: 'reply', id: 'task-d', requestId: 'r-d1', text: '제출했습니다', status: 'done' })).code, 200);
    assert.equal((await call('staff', { action: 'check', id: 'task-d', aptId: 'site-a' })).code, 403, '현장은 확인 못 함');
    assert.equal((await call('hqDemo', { action: 'check', id: 'task-d', aptId: 'site-a' })).code, 200);
    const c1 = data.get('orgs/demo-hq/messages/task-d').receipts['site-a'].checkedAt;
    assert.ok(c1); assert.equal(data.get('orgs/demo-hq/messages/task-d').receipts['site-a'].checkedBy, 'hq-d');
    assert.equal((await call('hqDemo', { action: 'check', id: 'task-d', aptId: 'site-a' })).code, 200);
    assert.equal(data.get('orgs/demo-hq/messages/task-d').receipts['site-a'].checkedAt, c1, '두 번 눌러도 처음 시각');
    assert.equal((await call('hqDemo', { action: 'check', id: 'task-d', aptId: 'site-b' })).code, 400, '받지 않은 현장');
    assert.equal((await call('hqDemo', { action: 'check', id: 'std-2', aptId: 'site-a' })).code, 400, '회사 기준은 확인 대상 아님');
    pass('본사 확인 완료 — 완료 회신 뒤에만 · 본사만 · 두 번 눌러도 한 번 · 받은 현장·업무지시만');
    assert.equal((await call('hq', { action: 'check', id: 'message-1', aptId: 'site-a' })).code, 403, '파일럿 본사는 아직 못 씀(message-1 은 site-a 가 완료로 회신해 둔 상태)');
    const dD = (await call('staff', { action: 'detail', id: 'task-d' })).body.message, dA = (await call('staff', { action: 'detail', id: 'message-1' })).body.message;
    assert.ok(dD.preview === true && !!dD.receipts['site-a'].checkedAt && dA.preview === undefined, JSON.stringify([dD.preview, dA.preview]));
    pass('파일럿 본사는 확인 못 함 · 데모 본사 메시지에만 preview 표시 · 현장도 본사 확인 시각을 본다');
    assert.equal((await call('staff', { action: 'reply', id: 'task-d', requestId: 'r-d2', text: '추가 보완 중', status: 'progress' })).code, 200);
    assert.equal(data.get('orgs/demo-hq/messages/task-d').receipts['site-a'].checkedAt, undefined, '새 상태 보고 = 옛 확인 무효');
    pass('현장이 상태를 다시 보내면 옛 본사 확인은 지워진다(새 보고는 새로 확인)');
    // 11-18 교육·자격 기한 — 데모 본사만 · 등록 검사 · 보낸 지시를 정해진 id 로 붙임 · 다음 회차(월말 보정) · 그만 챙김(숨김)
    assert.equal((await call('hq', { action: 'duties' })).code, 403, '파일럿 본사는 아직');
    assert.equal((await call('staff', { action: 'duties' })).code, 403, '현장은 못 봄');
    const duty = { action: 'dutySave', id: 'duty-1', title: '소방안전관리자 실무교육', note: '', cycleMonths: 24, nextDue: '2027-01-31', aptIds: ['site-a', 'site-d'] };
    assert.equal((await call('hqDemo', { ...duty, cycleMonths: 7 })).code, 400, '주기는 정해진 것만');
    assert.equal((await call('hqDemo', { ...duty, nextDue: '2027-02-30' })).code, 400, '없는 날짜');
    assert.equal((await call('hqDemo', { ...duty, aptIds: ['site-b'] })).code, 403, '남의 본사 현장');
    assert.equal((await call('hqDemo', { ...duty, aptIds: [] })).code, 400, '대상 현장 없음');
    assert.equal((await call('hqDemo', duty)).code, 200);
    let ds = (await call('hqDemo', { action: 'duties' })).body.duties;
    assert.ok(ds.length === 1 && ds[0].sent === null && ds[0].nextDue === '2027-01-31', JSON.stringify(ds));
    const send = { action: 'create', requestId: 'duty_duty-1_2027-01-31', kind: 'task', title: duty.title, body: '기한 안에 마쳐 주세요', due: '2027-01-31', aptIds: duty.aptIds };
    assert.equal((await call('hqDemo', send)).code, 200); assert.equal((await call('hqDemo', send)).code, 200);
    ds = (await call('hqDemo', { action: 'duties' })).body.duties;
    assert.ok(ds[0].sent?.id === 'duty_duty-1_2027-01-31' && Object.keys(ds[0].sent.receipts).length === 2, JSON.stringify(ds[0].sent));
    pass('교육·자격 기한 — 데모 본사만 · 주기·날짜·현장 검사 · 보낸 업무지시가 목록에 붙는다(두 번 보내도 하나)');
    assert.equal((await call('hqDemo', { action: 'dutyNext', id: 'duty-1' })).code, 200);
    ds = (await call('hqDemo', { action: 'duties' })).body.duties;
    assert.ok(ds[0].nextDue === '2029-01-31' && ds[0].sent === null, '2년 뒤 · 새 회차는 아직 안 보냄 ' + JSON.stringify(ds[0]));
    assert.ok(data.has('orgs/demo-hq/messages/duty_duty-1_2027-01-31'), '보낸 지시는 남는다');
    assert.equal((await call('hqDemo', { ...duty, id: 'duty-2', title: '승강기 안전관리자 교육', cycleMonths: 6, nextDue: '2027-08-31' })).code, 200);
    await call('hqDemo', { action: 'dutyNext', id: 'duty-2' });
    assert.equal(data.get('orgs/demo-hq/duties/duty-2').nextDue, '2028-02-29', '월말 보정(윤년)');
    // QA 12-01 §6 — 두 창이 같은 회차(2027-08-31)를 보고 각각 '다음 회차로'. 두 번째 창은 막혀야 2월 회차를 안 건너뛴다
    assert.equal((await call('hqDemo', { action: 'dutyNext', id: 'duty-2', from: '2027-08-31' })).code, 409, '이미 넘어간 회차를 또 넘겼다');
    assert.equal(data.get('orgs/demo-hq/duties/duty-2').nextDue, '2028-02-29', '두 번째 창이 2월 회차를 건너뛰었다');
    assert.equal((await call('hqDemo', { action: 'dutyNext', id: 'duty-2', from: '2028-2-29' })).code, 400, '회차 형식');
    assert.equal((await call('hqDemo', { action: 'dutyNext', id: 'duty-2', from: '2028-02-29' })).code, 200, '본 회차면 넘긴다');
    assert.equal(data.get('orgs/demo-hq/duties/duty-2').nextDue, '2028-08-29');
    assert.equal((await call('hqDemo', { ...duty, id: 'duty-3', title: '한 번만 하는 신고', cycleMonths: 0 })).code, 200);
    await call('hqDemo', { action: 'dutyNext', id: 'duty-3' });
    await call('hqDemo', { action: 'dutyStop', id: 'duty-2' });
    ds = (await call('hqDemo', { action: 'duties' })).body.duties;
    assert.equal(ds.map(d => d.id).join(), 'duty-1', '한 번짜리는 끝나고 그만 챙긴 것은 숨는다');
    assert.ok(data.has('orgs/demo-hq/duties/duty-2') && data.get('orgs/demo-hq/duties/duty-3').archived === true, '문서는 지우지 않는다');
    assert.equal((await call('hqDemo', { action: 'dutyNext', id: 'duty-3' })).code, 404, '끝난 것은 다시 못 넘긴다');
    pass('다음 회차 — 주기만큼(월말 보정) · 본 회차일 때만(두 창 중복 차단) · 한 번짜리는 끝 · 그만 챙김은 숨김(지우지 않음)');
    const uploads = [];
    const view = { state: {currentDocPhotos: []}, TextEncoder, console, document: { getElementById: () => null }, uiAlert() {},
        uploadPhotosToStorage: async (list, folder) => { uploads.push([folder, [...list]]); return list.map((_, i) => `https://storage.example/${folder}/${i}`); } };
    runInNewContext(read('public/js/utils/dom.js').split('const TAB_LABELS')[0].replace(/^import .*$/gm, ''), view);
    let editor = read('public/js/features/documentBlocks.js').replace(/^import .*;\r?$/gm, '').replace(/^export /gm, '');
    if (process.argv.includes('--mutate-xss')) editor = editor.replace('${cell.text}</td>', '${html.raw(cell.text)}</td>');
    runInNewContext(editor, view);
    const imageFile = {type:'image/png', size:100};
    const items = [{kind:'file',type:'image/png',getAsFile:()=>imageFile}, {kind:'string',type:'text/html',getAsFile:()=>null}, {kind:'file',type:'application/pdf',getAsFile:()=>({})}, {kind:'file',type:'image/svg+xml',getAsFile:()=>({})}];
    assert.equal(view.clipboardImageFiles(items).length,1); assert.equal(view.clipboardImageFiles(items)[0],imageFile);
    assert.equal(view.clipboardImageFiles(null).length,0);
    let pasteListener, imported, prevented=false, hint;
    const expensePaste = {clipboardImageFiles:view.clipboardImageFiles, excelClipboardImage:async()=>null, document:{getElementById:()=>({addEventListener:(event,fn)=>{pasteListener=fn;}})}, addExpPhotos:input=>{imported=input.files;}, pasteHint:value=>{hint=value;}};
    const expSrc = read('public/js/features/expenses.js');
    runInNewContext(expSrc.match(/const NO_IMAGE = .*;/)[0] + '\n' + expSrc.match(/async function addExpenseClipboard\([^]*?\r?\n\}/)[0] + '\n' + expSrc.match(/export function initExpenseClipboard\(\) \{[\s\S]*?\n\}/)[0].replace('export ',''),expensePaste);
    expensePaste.initExpenseClipboard();
    pasteListener({clipboardData:{items},preventDefault(){prevented=true;},target:{closest:()=>null}});
    await new Promise(resolve => setImmediate(resolve)); // 표→그림 변환이 비동기이므로 첨부가 끝난 뒤 확인한다.
    assert.ok(prevented); assert.equal(imported[0],imageFile);
    // 10-09: 엑셀 칸을 복사해 제목칸에 붙이면 클립보드에 그림도 같이 있다 — 글자칸에서는 가로채지 않는다
    prevented=false; imported=null;
    pasteListener({clipboardData:{items},preventDefault(){prevented=true;},target:{closest:sel=>sel.startsWith('input')?{}:null}});
    assert.ok(!prevented); assert.equal(imported,null);
    prevented=false; imported=null;
    pasteListener({clipboardData:{items:[]},preventDefault(){prevented=true;},target:{closest:()=>null}});
    assert.ok(!prevented); assert.equal(imported,null);
    pasteListener({clipboardData:{items:[]},preventDefault(){prevented=true;},target:{closest:()=>({})}});
    assert.ok(prevented && hint.includes('Ctrl+C')); pass('이미지 Ctrl+V 첨부·글자칸 붙여넣기 보존·외부 HTML 이미지 차단');
    assert.deepEqual(JSON.parse(JSON.stringify(view.parseTsv('항목\t금액\r\n"줄1\n줄2"\t"1,200"\r\n"따옴표 ""유지"""\t0'))), [['항목', '금액'], ['줄1\n줄2', '1,200'], ['따옴표 "유지"', '0']]);
    assert.throws(() => view.parseTsv('"끝나지 않음')); assert.throws(() => view.parseTsv(Array(152).fill('a\tb').join('\n'))); pass('엑셀 TSV 줄바꿈·따옴표·크기 상한');
    view.restoreDocumentBlocks([{ type: 'table', rows: [['<script>alert(1)</script>', '0'], ['=SUM(A1:A2)', '값']] }]);
    const markup = String(view.renderDocumentBlocks());
    assert.ok(!markup.includes('<script>') && markup.includes('&lt;script&gt;') && markup.includes('=SUM(A1:A2)')); pass('표 XSS 차단·수식은 실행 없이 값 보존');
    // 10-09: 본문 사진은 첨부(currentDocPhotos)와 따로 올라가고, 첨부 배열에 섞이지 않는다(본사 '첨부 N건' 이중 집계 방지)
    const upload = 'data:image/jpeg;base64,AA==', attached = 'data:image/jpeg;base64,BB==';
    view.state.currentDocPhotos = [attached];
    view.restoreDocumentBlocks([{ type: 'image', src: upload, caption: '사진', size: 'small' }, { type: 'image', src: upload, caption: '같은 사진' }]);
    const savedBody = await view.saveDocumentBlocks();
    assert.deepEqual(JSON.parse(JSON.stringify(uploads)), [['approvals/docBody', [upload]]]);
    assert.ok(savedBody.blocks.every(b => b.src === 'https://storage.example/approvals/docBody/0') && savedBody.blocks[0].size === 'small' && savedBody.blocks[1].size === 'large');
    assert.deepEqual(view.state.currentDocPhotos, [attached]);
    assert.ok(String(view.renderDocumentBlocks()).includes('display:inline-block; width:49%')); pass('본문 사진 별도 폴더 업로드·중복 1회·첨부 배열 불변·크기 표시');
    // 10-10: '작게' 사진이 이어지면 한 줄에 둘씩(현장 공고문의 사진 2×2 판) — 이어진 둘은 한 상자, 사이에 다른 블록이 끼면 갈린다
    view.restoreDocumentBlocks([{ type: 'image', src: upload, size: 'small' }, { type: 'image', src: upload, size: 'small' }, { type: 'text', text: '가' }, { type: 'image', src: upload, size: 'small' }]);
    const grid = String(view.renderDocumentBlocks());
    assert.equal((grid.match(/width:49%/g) || []).length, 3); assert.equal((grid.match(/<div style="margin:14px 0; text-align:center;">/g) || []).length, 2, '작은 사진 묶음 2개');
    // 10-10: 편집기가 둘(기안·공고문) — 서로의 블록을 섞지 않는다
    view.restoreDocumentBlocks([{ type: 'text', text: '공고문 본문' }], 'noticeBodyEditor');
    assert.ok(!String(view.renderDocumentBlocks()).includes('공고문 본문') && String(view.renderDocumentBlocks('noticeBodyEditor')).includes('공고문 본문'), '기안·공고문 블록이 섞였다');
    view.restoreDocumentBlocks([], 'noticeBodyEditor');
    assert.throws(() => view.checkedDocument({text: '가'.repeat(310000)})); assert.equal(view.checkedDocument({text:'작은 문서'}).text,'작은 문서'); pass('UTF-8 전체 문서 크기 상한·폼 보존');
    // 10-09: 한글처럼 칸 합치기·나누기 — 행·열을 넣고 빼면 합친 칸이 따라 움직이고, 지워지는 왼쪽 위 글자는 옮겨 간다
    const T3 = () => ({ type: 'table', rows: [['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h', 'i']], merges: [], fmt: {} });
    const plain = v => JSON.parse(JSON.stringify(v));
    const ta = T3(); view.mergeRange(ta, { r0: 0, c0: 0, r1: 0, c1: 1 });
    assert.deepEqual(plain(ta.merges), [[0, 0, 1, 2]]); assert.deepEqual(plain(ta.rows[0]), ['a\nb', '', 'c']);
    view.insertLines(ta, 'c', 1); assert.deepEqual(plain(ta.merges), [[0, 0, 1, 3]]);
    view.deleteLines(ta, 'c', 0, 1); assert.deepEqual(plain(ta.merges), [[0, 0, 1, 2]]); assert.equal(ta.rows[0][0], 'a\nb');
    view.splitRange(ta, view.expandRange(ta, 0, 1, 0, 1)); assert.deepEqual(plain(ta.merges), []);
    assert.throws(() => view.splitRange(T3(), { r0: 0, c0: 0, r1: 0, c1: 0 })); assert.throws(() => view.mergeRange(T3(), { r0: 1, c0: 1, r1: 1, c1: 1 }));
    const tb = T3(); view.mergeRange(tb, { r0: 0, c0: 0, r1: 1, c1: 0 }); view.insertLines(tb, 'r', 1); assert.deepEqual(plain(tb.merges), [[0, 0, 3, 1]]);
    view.deleteLines(tb, 'r', 0, 2); assert.deepEqual(plain(tb.merges), []); assert.equal(tb.rows[0][0], 'a\nd');
    const tc = { ...T3(), merges: [[0, 0, 2, 2]] }; assert.deepEqual(plain(view.expandRange(tc, 1, 1, 1, 2)), { r0: 0, c0: 0, r1: 1, c1: 2 });
    const td = T3(); view.pasteGrid(td, 2, 2, { rows: [['p', 'q'], ['r', 's']], merges: [[0, 0, 1, 2]], fmt: { '1-1': { a: 'center' } } });
    assert.equal(td.rows.length, 4); assert.equal(td.rows[0].length, 4); assert.deepEqual(plain(td.merges), [[2, 2, 1, 2]]); assert.equal(td.rows[3][3], 's'); assert.equal(td.fmt['3-3'].a, 'center');
    // 10-09: 열 폭 — 지운 열의 폭은 왼쪽 열이 받고(나머지는 제자리), 넣은 열은 평균 폭, 합은 늘 100
    const tw = { ...T3(), widths: [50, 30, 20] };
    view.deleteLines(tw, 'c', 1, 1); assert.deepEqual(plain(tw.widths), [80, 20]);
    view.deleteLines(tw, 'c', 0, 1); assert.deepEqual(plain(tw.widths), [100]);
    view.insertLines(tw, 'c', 1); assert.deepEqual(plain(tw.widths), [50, 50]);
    assert.deepEqual(plain(view.cleanWidths([1, 1], 3)), [33.3, 33.3, 33.3], '개수가 안 맞으면 고르게');
    assert.ok(view.cleanWidths([999, 1], 2)[1] >= 1.9, '너무 좁은 열은 최소 폭까지');
    // 글(TSV)로 들어온 숫자 칸은 들어올 때 한 번만 오른쪽으로 정해 저장한다
    assert.deepEqual(plain(view.tsvTable('품목\t금액\n전등\t1,200').fmt), { '1-1': { a: 'right' } });
    const mergedHtml = String(view.renderTableHtml({ rows: [['합계', '', '704,000'], ['<b>', 'x', '1']], merges: [[0, 0, 1, 2]], fmt: { '0-0': { a: 'center', b: true } }, widths: [50, 30, 20] }));
    assert.ok(mergedHtml.includes('colspan="2"') && mergedHtml.includes('text-align:center') && mergedHtml.includes('font-weight:bold') && mergedHtml.includes('&lt;b&gt;'));
    // 10-09: 정렬은 저장된 값만 — '숫자처럼 보이면 오른쪽'을 그릴 때마다 판단하면 글자를 고치거나 굵게만 해도 칸이 튄다
    assert.ok(!mergedHtml.includes('text-align:right'), '정렬을 안 정한 숫자 칸이 저절로 오른쪽으로 가면 안 된다');
    // 10-09: 열 폭 고정 — table-layout:fixed + 맨 위 폭 줄(결재함 sanitize 가 COL 을 벗기므로 td 로)
    assert.ok(mergedHtml.includes('table-layout:fixed') && /<tr><td style="width:50%;[^"]*"><\/td><td style="width:30%;/.test(mergedHtml), '폭 줄이 없다');
    assert.equal((mergedHtml.match(/<td/g) || []).length, 3 + 5, '폭 줄 3칸 + 합쳐져 가려진 칸은 그리지 않은 5칸');
    assert.equal(String(view.renderTableHtml({ rows: [['a']], merges: [[0, 0, 9, 9]] })).includes('rowspan'), false, '표 밖으로 나간 합치기는 버린다');
    pass('표 칸 합치기·나누기 · 행·열 넣고 빼기와 합친 칸 이동 · 엑셀 범위 칸 채우기 · 합친 칸 인쇄 모양');
    view.state.docBodyBlocks = [{type:'table',rows:[['가'.repeat(120001)]]}, {type:'image', src:'data:image/jpeg;base64,CC=='}]; uploads.length = 0;
    await assert.rejects(() => view.saveDocumentBlocks()); assert.equal(uploads.length, 0); assert.equal(view.state.docBodyBlocks.length, 2);
    pass('편집 중 표 상한 초과 시 원본 누락 대신 저장 거부 · 사진은 올리지 않음');
    const nodes = new Map(), keys = [];
    const focusDoc = { activeElement: { focus(){ focusDoc.activeElement=this; } }, getElementById(id){if(!nodes.has(id))nodes.set(id,{style:{},focus(){focusDoc.activeElement=this;}});return nodes.get(id);}, querySelector(){return this.getElementById('viewerClose');}, querySelectorAll(){return ['viewerClose','viewerPrev','viewerNext'].map(id=>this.getElementById(id));}, addEventListener(type,fn){if(type==='keydown')keys.push(fn);} };
    const focusBefore = focusDoc.activeElement, viewer = {document:focusDoc};
    runInNewContext(read('public/js/utils/dom.js').split('let _viewerList')[1].split('let _swipeX')[0].replace(/^/, 'let _viewerList'),viewer);
    viewer.openImageViewer('a',['a','b'],0); assert.equal(nodes.get('viewerCount').textContent,'1 / 2'); viewer.viewerStep(1); assert.equal(nodes.get('viewerImage').src,'b');
    keys[0]({key:'Escape',preventDefault(){}}); assert.equal(nodes.get('imageViewerModal').style.display,'none'); assert.equal(focusDoc.activeElement,focusBefore); pass('사진 좌우 이동·Escape 닫기·원래 포커스 복귀');
    const workflowView = { ...view, getTodayStr: () => '2024-01-01' };
    runInNewContext(read('public/js/features/workflow.js').replace(/^import .*;\r?$/gm, '').replace(/^export /gm, ''), workflowView);
    const plans = workflowView.planInspectionSchedules({elevator:'yes',elevatorDate:'2024-01-31',elevatorMonths:3,fire:'unknown',fireDate:'2024-01-31',fireMonths:12});
    assert.deepEqual(JSON.parse(JSON.stringify(plans.map(p=>p.date))),['2024-01-31','2024-04-30','2024-07-31','2024-10-31']);
    assert.equal(workflowView.planInspectionSchedules({elevator:'no',elevatorDate:'2024-01-31'}).length,0);
    assert.throws(()=>workflowView.planInspectionSchedules({elevator:'yes',elevatorDate:'2024-02-30'})); pass('확인된 기한·주기의 연간 자동 일정·월말 보정·미확인 제외');
    const calendar = { state: { currentViewMonth: new Date(2024, 0, 31) }, formatDt: d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2, '0')}-01`, getTodayStr: () => '2024-01-31', selectDate(d) { calendar.state.selectedDate = d; }, renderCalendar() {} };
    const calendarCode = read('public/js/features/calendar.js').match(/function moveMonth\(v\) \{[\s\S]*?\r?\n\}/)[0]; runInNewContext(calendarCode, calendar); calendar.moveMonth(1);
    assert.equal(calendar.state.currentViewMonth.getMonth(), 1); calendar.moveMonth(1); assert.equal(calendar.state.currentViewMonth.getMonth(), 2); pass('31일 월 전환에서 다음 달 건너뛰지 않음');
    // 10-09: 본사 결재 열람 — 본문 사진은 첨부 건수에 안 들고, 주소 대신 hqFile 번호(fileIdx)를 첨부 뒤에 잇는다
    const hqSrc = read('functions/hq.js'), hqView = {};
    runInNewContext(hqSrc.slice(hqSrc.indexOf('const text = '), hqSrc.indexOf('function approvalDto')) + '\nthis.bodyImages = bodyImages;', hqView);
    const hqRaw = { docPhotos: ['https://a/1', 'https://a/2'], docBodyBlocks: [{ type: 'text', text: '가' }, { type: 'image', src: 'https://b/1', caption: '설명' }, { type: 'table', rows: [['1']] }, { type: 'image', src: 'https://b/2' }] };
    const hqImgs = JSON.parse(JSON.stringify(hqView.bodyBlocks(hqRaw))).filter(b => b.type === 'image');
    const hqAll = [...hqView.attachList({ rawData: hqRaw }), ...hqView.bodyImages(hqRaw)];
    assert.equal(hqView.attachList({ rawData: hqRaw }).length, 2);
    assert.deepEqual(hqImgs.map(b => b.fileIdx), [2, 3]); assert.ok(hqImgs.every(b => !('src' in b)) && hqImgs[0].caption === '설명');
    assert.deepEqual(hqImgs.map(b => hqAll[b.fileIdx]), ['https://b/1', 'https://b/2']);
    // 10-09: 본사 화면도 열 폭·60열까지 그대로 받는다(서버가 30열에서 자르면 표 오른쪽이 사라진다)
    const wide = { docBodyBlocks: [{ type: 'table', rows: [Array.from({ length: 45 }, (_, i) => 'c' + i)], widths: Array(45).fill(1) }] };
    const hqTable = JSON.parse(JSON.stringify(hqView.bodyBlocks(wide)))[0];
    assert.equal(hqTable.rows[0].length, 45); assert.equal(hqTable.widths.length, 45);
    pass('본사 열람 — 본문 사진은 첨부 건수 제외 · 주소 미노출 · hqFile 번호 일치');
    for (const name of ['main.js', 'api/hq.js', 'utils/dom.js', 'features/approvals.js', 'features/documentBlocks.js', 'features/workflow.js', 'features/calendar.js', 'features/docs.js', 'features/expenses.js', 'features/today.js', 'features/hq.js', 'features/auth.js', 'features/dashboard.js']) {
        const parsed = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: read('public/js/' + name), encoding: 'utf8' });
        assert.equal(parsed.status, 0, name + ': ' + parsed.stderr);
    }
    for (const name of ['messages.js', 'index.js', 'hq.js']) assert.equal(spawnSync(process.execPath, ['--check', fileURLToPath(new URL('../functions/' + name, import.meta.url))]).status, 0, name);
    pass('변경 ESM 13개·CJS 3개 문법 검사');
    console.log(`OK ${checks}개 검사 통과`);
} catch (e) { console.error('FAIL', e.message); process.exitCode = 1; }
