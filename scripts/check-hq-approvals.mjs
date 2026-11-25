// 본사 관제 결재 열람 — 서버(functions/hq.js) 검사 · 2-30 (2026-10-07) · 10-08 Codex 마스터뷰 DTO 로 이식
//   (kind = expense | official | notice · 본문은 body · 결재는 projection(select) 으로 읽고 limit+1 로 다음 쪽을 본다)
//
//   node scripts/check-hq-approvals.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-hq-approvals.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//
// ★문자열 일치로 끝내지 않는다(§8-4). functions/hq.js **원문 모듈을 통째로** 가짜 Auth·Firestore·Storage 위에서
//   불러 핸들러를 실제로 돌린다. 가짜는 이 함수가 기대는 조건을 흉내 낸다 — orderBy('timestamp') 는 그 필드가 없는
//   문서를 빼고(실서버 동작), 소속은 orgs/{orgId}/buildings/{aptId} 문서 존재로만 판정한다.
// 지키는 것:
//   S1 결재 목록: html 은 한 글자도 안 나간다 · 저장 주소(firebasestorage)도 안 나간다 · 임시저장은 뺀다 · 금액은 숫자
//      · ★승인 후 수정 표시는 projection 에 들어 있어야 읽힌다(가짜도 projection 을 실제로 한다 — §8-4)
//   S2 IDOR: 소속 아닌 현장은 hqSiteData·hqFile 모두 403 · 본사(hq)·개발자(dev) 말고는 403
//   S3 첨부: 소속 현장·올린 문서·이 현장 폴더 안 파일만 바이트로 준다(주소 아님)
//   S4 ★대리 열람 방지: 남의 현장 폴더·다른 버킷·외부 주소를 문서에 적어 넣어도 안 열린다(다운로드 시도도 안 한다)
//   S5 형식: 이미지·PDF 말고(예: text/html)는 415 · 임시저장 문서의 첨부는 404 · 번호가 엉뚱하면 400
//   S6 일지·민원 사진(2026-11-16): { kind, id } 로 같은 관문을 지난다 · 목록 photoCount 와 번호가 같은 자 ·
//      남의 현장 폴더 사진·소속 아닌 현장은 막힌다 · ★모르는 종류('constructor' 등)는 400
//   S7 주간 취합 hqWeekly(2026-11-17): 소속·월요일 확인 · ★일지·민원을 '주 + 앞 21일' 날짜 범위로만 읽는다
//      (가짜도 where 를 실제로 거른다 — 결과는 주로 다시 걸러져서 범위가 틀려도 결과만 봐선 안 보인다 §8-4)
//      · 반복은 앞 주 기록까지 본다 · 주소는 안 나간다
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../functions/hq.js', import.meta.url), 'utf8');
const MUTATE = process.argv.includes('--mutate');
const EOL = SRC.includes('\r\n') ? '\r\n' : '\n';
const BUCKET = 'awesome-test.firebasestorage.app';
const dl = (path) => `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(path)}?alt=media&token=t`;

// [이름, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['원자료(rawData)를 통째로 내려보냄', '    id: d.id, date: text(a.date), title: text(a.title),', '    rawData: r, id: d.id, date: text(a.date), title: text(a.title),', ['S1']],
    ['임시저장도 내려보냄', 'visible: d => d.get("status") !== "임시저장"', 'visible: () => true', ['S1']],
    ['수정 표시 칸을 projection 에서 뺌', ', "editedAfterApproval", "lastEditedAt", "editCount"]', ']', ['S1']],
    ['공고문을 공문으로', 'const notice = !expense && (a.type === "notice" || r.type === "notice");', 'const notice = false;', ['S1']],
    ['첨부 경로의 현장 폴더 확인 빠짐', '  if (!path.startsWith(`apartments/${aptId}/`) || path.split("/").includes("..")) return null;', '', ['S4']],
    ['첨부 버킷 확인 빠짐', '  if (bucket !== bucketName) return null;', '', ['S4']],
    ['hqFile 소속 확인 빠짐', '    const apt = await authorizedHqSite(db, me, aptId);' + EOL + '    if (!apt) {' + EOL + '      logger.warn("hq_idor_blocked", { uid: me.uid, orgId: me.orgId, aptId, fn: "hqFile" });',
        '    const apt = db.collection("apartments").doc(aptId);' + EOL + '    if (!apt) {' + EOL + '      logger.warn("hq_idor_blocked", { uid: me.uid, orgId: me.orgId, aptId, fn: "hqFile" });', ['S2']],
    ['형식 확인 빠짐', '    if (!FILE_TYPES.test(type)) return res.status(415)', '    if (false) return res.status(415)', ['S5']],
    ['★SVG 허용으로 되돌림(image/* 전부)', 'const FILE_TYPES = /^(?:image\\/(?:jpe?g|png|gif|webp|heic|heif|avif|bmp)|application\\/pdf)$/;', 'const FILE_TYPES = /^(?:image\\/.+|application\\/pdf)$/;', ['S5']],
    ['approvalId: null 이면 id 로 넘어감', 'String(legacy ? body.approvalId : body.id ?? "")', 'String(body.approvalId ?? body.id ?? "")', ['S5']],
    ['임시저장 차단 빠짐', 'hidden: d => d.status === "임시저장"', 'hidden: () => false', ['S5']],
    ['종류를 hasOwn 없이 고름', 'Object.hasOwn(FILE_SOURCES, kind) ? FILE_SOURCES[kind] : null', 'FILE_SOURCES[kind]', ['S6']],
    ['일지 사진을 엉뚱한 칸에서 읽음', 'urls: d => list(d.workPhotos)', 'urls: d => list(d.photos)', ['S6']],
    ['사진 배열을 걸러 번호가 밀림', 'urls: d => list(d.workPhotos)', 'urls: d => list(d.workPhotos).filter(u => String(u).includes("apt-a"))', ['S6']],
    ['민원 목록 photoCount 를 0 으로', 'photoCount: list(d.get("photos")).length', 'photoCount: 0', ['S6']],
    ['민원 projection 에서 photos 를 뺌', '"status", "memo", "photos"]', '"status", "memo"]', ['S6']],
    ['hqWeekly 소속 확인 빠짐', '    const apt = await authorizedHqSite(db, me, aptId);' + EOL + '    if (!apt) {' + EOL + '      logger.warn("hq_idor_blocked", { uid: me.uid, orgId: me.orgId, aptId, fn: "hqWeekly" });',
        '    const apt = db.collection("apartments").doc(aptId);' + EOL + '    if (!apt) {' + EOL + '      logger.warn("hq_idor_blocked", { uid: me.uid, orgId: me.orgId, aptId, fn: "hqWeekly" });', ['S7']],
    ['앞 3주를 안 읽음', 'const from = day(-WEEKLY_LOOKBACK_DAYS), to = day(6);', 'const from = day(0), to = day(6);', ['S7']],
    ['월요일 확인 빠짐', '|| new Date(t).getUTCDay() !== 1) {', ') {', ['S7']],
    ['★예시 계산이 모든 본사에(남의 현장 id 로 아무 일지나 계산)', 'if (me.role === "hq" && me.orgId === "demo-hq" && body.demo) {', 'if (body.demo) {', ['S8']],
    ['예시 일지를 날짜 범위로 안 거름', '.filter(inRange);' + EOL + '      return res.json({ aptId, ...buildWeekly', ';' + EOL + '      return res.json({ aptId, ...buildWeekly', ['S8']],
];

// ── 가짜 의존성 ─────────────────────────────────────────
function world() {
    const ts = (ms) => ({ toMillis: () => ms, toDate: () => new Date(ms) });
    const appr = {
        'ap-exp': { type: 'expense', title: '[지출품의] 배수펌프 교체', date: '2026-10-06', status: '대기', vpStatus: '승인', presStatus: '대기', timestamp: ts(1_790_000_000_000),
            html: '<div class="exp-doc"><img src="' + dl('apartments/apt-a/approvals/expense/1.jpg') + '"><script>x</script></div>',
            rawData: { expDate: '2026-10-06', expTitle: '배수펌프 교체', expNote: '견적 2곳 비교', expAmount: 1980000,
                expPhotos: [dl('apartments/apt-a/approvals/expense/1.jpg'), dl('apartments/apt-a/approvals/expense/2.pdf'), dl('apartments/apt-a/approvals/expense/3.html')] } },
        'ap-doc': { title: '소방시설 작동점검 실시 안내', date: '2026-10-02', status: '승인', vpStatus: '승인', presStatus: '승인', timestamp: ts(1_789_000_000_000), editedAfterApproval: true, lastEditedAt: ts(1_790_100_000_000), editCount: 1,
            html: '<h2>기안용지</h2><p>본문</p>',
            rawData: { type: 'doc', docNo: '한빛 26-010', docDrafter: '관리소장', docPurpose: '작동점검을 실시하고자 합니다.', docItems: [{ label: '일시', value: '10월 15일' }],
                docTableRows: [{ name: '가 업체', amt: '3,200,000', note: '' }], docAttach: '점검 일정표 1부', docPhotos: [] } },
        'ap-draft': { type: 'expense', title: '[지출품의] 쓰던 것', date: '2026-10-07', status: '임시저장', vpStatus: '대기', presStatus: '대기', timestamp: ts(1_790_200_000_000),
            html: '<p>DRAFT</p>', rawData: { expTitle: '쓰던 것', expPhotos: [dl('apartments/apt-a/approvals/expense/9.jpg')] } },
        'ap-notice': { type: 'notice', title: '[공고] 관리단 정기집회 소집 공고', date: '2026-10-07', status: '대기', vpStatus: '대기', presStatus: '대기', timestamp: ts(1_790_150_000_000),
            html: '<style>.bdn{}</style><div class="bdn">공고 본문</div>',
            rawData: { type: 'notice', sk: 'meeting', title: '관리단 정기집회 소집 공고', date: '2026-10-29', start: '19:00', end: '', place: '3층 회의실',
                what: '관리규약에 따라 소집합니다.', asks: ['위임장 제출'], agenda: ['예산 승인의 건', '관리위원 선출의 건'], signer: '관리단 회장', postDate: '2026-10-13' } },
        'ap-old': { title: '타임스탬프 없는 옛 문서', status: '승인', vpStatus: '승인', presStatus: '승인', html: '<p>old</p>' },   // orderBy 가 빼야 한다
        'ap-foreign': { type: 'expense', title: '[지출품의] 남의 파일', date: '2026-10-05', status: '대기', vpStatus: '대기', presStatus: '대기', timestamp: ts(1_789_500_000_000), html: '',
            rawData: { expTitle: '남의 파일', expPhotos: [dl('apartments/apt-b/approvals/expense/secret.jpg'),
                `https://firebasestorage.googleapis.com/v0/b/other-bucket/o/${encodeURIComponent('apartments/apt-a/x.jpg')}?alt=media`,
                'https://evil.example/apartments/apt-a/x.jpg', dl('apartments/apt-a/../apt-b/secret.jpg')] } },
    };
    const files = {
        'apartments/apt-a/approvals/expense/1.jpg': { type: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]) },
        'apartments/apt-a/approvals/expense/2.pdf': { type: 'application/pdf', bytes: Buffer.from('%PDF-1.4') },
        'apartments/apt-a/approvals/expense/3.html': { type: 'text/html', bytes: Buffer.from('<script>alert(1)</script>') },
        'apartments/apt-b/approvals/expense/secret.jpg': { type: 'image/jpeg', bytes: Buffer.from('SECRET') },
        'apartments/apt-a/approvals/expense/9.jpg': { type: 'image/jpeg', bytes: Buffer.from('DRAFT') },
        'apartments/apt-a/workLogs/a.jpg': { type: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff, 9]) },
        'apartments/apt-b/workLogs/secret.jpg': { type: 'image/jpeg', bytes: Buffer.from('SECRET') },
        'apartments/apt-a/complaints/c.png': { type: 'image/png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
        // 소장이 SDK 로 올린 스크립트 든 SVG(Storage 규칙은 형식을 안 막는다)
        'apartments/apt-a/complaints/x.svg': { type: 'image/svg+xml', bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') },
    };
    // 일지 사진 = workLogs.workPhotos(평평한 다운로드 주소 배열) · 민원 사진 = complaints.photos — 운영 저장 모양 그대로
    // ★남의 것을 **앞**에 둔다 — hqFile 이 배열을 걸러 번호가 밀리면 1번이 우리 사진이 아니게 된다(목록 photoCount ↔ idx 한 쌍)
    const logs = { 'log-1': { date: '2026-11-14', content: '4층 복도 천장 누수 흔적', workPhotos: [dl('apartments/apt-b/workLogs/secret.jpg'), dl('apartments/apt-a/workLogs/a.jpg')] },
        // S7 — 앞 주(10/28)는 반복에 쓰이고, 9/1 은 범위 밖이라 읽히면 안 된다
        'log-prev': { date: '2026-10-28', content: '4층 복도 천장 누수 흔적 처음 확인', workPhotos: [] },
        'log-old': { date: '2026-09-01', content: '아주 옛 일지', workPhotos: [] } };
    const comps = { 'cp-1': { date: '2026-11-12', title: '402호 누수', content: '402호 누수', status: '처리중', photos: [dl('apartments/apt-a/complaints/c.png'), dl('apartments/apt-a/complaints/x.svg')] } };
    const downloads = [];
    const queries = [];   // S7 — 목록 조회마다 경로·where·돌려준 문서 id 를 남긴다
    const owned = { 'org-1': ['apt-a'] };
    const snapOf = (id, d) => ({ id, exists: !!d, data: () => d, get: (k) => (d ? d[k] : undefined) });
    // ★projection — select 로 고른 칸만 남긴다(실서버). 안 하면 select 에서 빠진 칸을 읽는 결함이 초록으로 숨는다
    const pick = (d, fields) => (fields ? Object.fromEntries(fields.filter((k) => k in d).map((k) => [k, d[k]])) : d);
    const listOf = (rows, fields) => ({ docs: rows.map(([id, d]) => snapOf(id, pick(d, fields))), size: rows.length });
    const coll = (path) => {
        const parts = path.split('/');
        const q = { orderField: null, n: Infinity, fields: null, after: null, filters: [],
            orderBy(f) { this.orderField = f; return this; }, limit(n) { this.n = n; return this; },
            // ★실서버처럼 실제로 거른다 — 그 필드가 없는 문서도 빠진다
            where(f, op, v) { this.filters.push([f, op, v]); return this; },
            select(...f) { if (f.includes('html')) throw new Error('html 을 select 함'); this.fields = f; return this; },
            startAfter(b) { this.after = b.id; return this; },
            async get() {
                let rows = [];
                if (parts[0] === 'apartments' && parts[1] === 'apt-a' && parts[2] === 'approvals') rows = Object.entries(appr);
                if (parts[0] === 'apartments' && parts[1] === 'apt-a' && parts[2] === 'workLogs') rows = Object.entries(logs);
                if (parts[0] === 'apartments' && parts[1] === 'apt-a' && parts[2] === 'complaints') rows = Object.entries(comps);
                // ★실서버: 정렬 필드가 없는 문서는 빠진다 — 단 문서 ID(__name__) 정렬은 모든 문서가 가진다
                if (this.orderField === '__name__') rows.sort(([a], [b]) => a.localeCompare(b));
                else if (this.orderField) rows = rows.filter(([, d]) => d[this.orderField] !== undefined);
                if (this.orderField === 'timestamp') rows.sort((a, b) => b[1].timestamp.toMillis() - a[1].timestamp.toMillis());
                rows = rows.filter(([, d]) => this.filters.every(([f, op, v]) => d[f] !== undefined && (op === '>=' ? d[f] >= v : op === '<=' ? d[f] <= v : op === '==' ? d[f] === v : false)));
                if (this.after) rows = rows.slice(rows.findIndex(([id]) => id === this.after) + 1);
                rows = rows.slice(0, this.n);
                queries.push({ path, filters: this.filters.map((x) => x.join(' ')), ids: rows.map(([id]) => id) });
                return listOf(rows, this.fields);
            },
            doc(id) {
                return { collection: (n) => coll(`${path}/${id}/${n}`),
                    async get() {
                        if (parts[0] === 'orgs' && parts[2] === 'buildings') return snapOf(id, (owned[parts[1]] || []).includes(id) ? { name: id } : null);
                        if (parts[0] === 'apartments' && parts[2] === 'approvals') return snapOf(id, parts[1] === 'apt-a' ? appr[id] : null);
                        if (parts[0] === 'apartments' && parts[2] === 'workLogs') return snapOf(id, parts[1] === 'apt-a' ? logs[id] : null);
                        if (parts[0] === 'apartments' && parts[2] === 'complaints') return snapOf(id, parts[1] === 'apt-a' ? comps[id] : null);
                        if (parts[0] === 'orgs') return snapOf(id, { name: '본사' });
                        return snapOf(id, null);
                    } };
            } };
        return q;
    };
    const db = { collection: (n) => coll(n) };
    const tokens = { hq: { uid: 'u-hq', role: 'hq', orgId: 'org-1' }, dev: { uid: 'u-dev', role: 'dev' }, staff: { uid: 'u-st', role: 'staff', aptId: 'apt-a', orgId: 'org-1' }, demohq: { uid: 'u-dhq', role: 'hq', orgId: 'demo-hq' } };
    const fakes = {
        'firebase-functions/https': { onRequest: (_o, h) => h },
        'firebase-functions/logger': { info() {}, warn() {}, error() {} },
        'firebase-admin/auth': { getAuth: () => ({ async verifyIdToken(t) { if (!tokens[t]) throw new Error('bad'); return tokens[t]; } }) },
        'firebase-admin/firestore': { getFirestore: () => db, FieldPath: { documentId: () => '__name__' } },
        './weekly': load(readFileSync(new URL('../functions/weekly.js', import.meta.url), 'utf8'), {}),   // 순수 계산 — 진짜를 쓴다
        './appAccess': load(readFileSync(new URL('../functions/appAccess.js', import.meta.url), 'utf8'), {}),
        './approvalTotals': load(readFileSync(new URL('../functions/approvalTotals.js', import.meta.url), 'utf8'), {}),
        'firebase-admin/storage': { getStorage: () => ({ bucket: () => ({ name: BUCKET, file: (p) => ({
            async getMetadata() { const f = files[p]; if (!f) throw new Error('No such object'); return [{ contentType: f.type, size: String(f.bytes.length) }]; },
            async download() { downloads.push(p); const f = files[p]; if (!f) throw new Error('No such object'); return [f.bytes]; },
        }) }) }) },
    };
    return { fakes, downloads, queries };
}

function load(src, fakes) {
    const mod = { exports: {} };
    new Function('require', 'exports', 'module', src)((n) => { if (!(n in fakes)) throw new Error(`가짜 없음: ${n}`); return fakes[n]; }, mod.exports, mod);
    return mod.exports;
}
async function call(handler, token, body) {
    const res = { code: 200, body: null, headers: {}, sent: null,
        set(k, v) { this.headers[k.toLowerCase()] = v; return this; }, status(c) { this.code = c; return this; },
        json(b) { this.body = b; return this; }, send(b) { this.sent = b; return this; } };
    await handler({ method: 'POST', headers: { authorization: token ? 'Bearer ' + token : '' }, body }, res);
    return res;
}

async function run(src) {
    const { fakes, downloads, queries } = world();
    const m = load(src, fakes);
    const checks = [];
    const ok = (name, cond, detail) => checks.push([name, !!cond, detail]);

    // S1
    const r = await call(m.hqSiteData, 'hq', { aptId: 'apt-a' });
    const list = (r.body && r.body.approvals) || [];
    const json = JSON.stringify(r.body || {});
    ok('S1 결재 목록이 온다', r.code === 200 && list.length > 0, r.code);
    ok("S1 ★html 은 한 글자도 안 나간다(키도 값도)", !/"html"/.test(json) && !/<script|exp-doc|기안용지/.test(json), json.slice(0, 200));
    ok('S1 ★저장 주소(firebasestorage)가 안 나간다', !/firebasestorage/.test(json), (json.match(/firebasestorage[^"]{0,40}/) || [''])[0]);
    ok('S1 임시저장은 뺀다', !list.some((a) => a.id === 'ap-draft'), list.map((a) => a.id));
    ok('S1 정렬 필드 없는 옛 문서는 빠진다(실서버 동작과 같다)', !list.some((a) => a.id === 'ap-old'), list.map((a) => a.id));
    const e = list.find((a) => a.id === 'ap-exp') || {};
    const d = list.find((a) => a.id === 'ap-doc') || {};
    ok('S1 지출품의: 금액 숫자 · 비고 · 첨부 수', e.kind === 'expense' && e.body && e.body.amount === 1980000 && e.body.note === '견적 2곳 비교' && e.fileCount === 3, e);
    const nt = list.find((a) => a.id === 'ap-notice') || {};
    ok('S1 공고문: kind notice · 일시·장소·안건·명의(html·style 없이)', nt.kind === 'notice' && nt.body && nt.body.date === '2026-10-29' && nt.body.place === '3층 회의실'
        && nt.body.agenda.length === 2 && nt.body.signer === '관리단 회장' && !/bdn|<style/.test(JSON.stringify(nt)), nt);
    ok('S1 기안: 목적·항목·비교견적·승인 후 수정 표시', d.kind === 'official' && d.body && d.body.purpose.includes('작동점검') && d.body.items[0].value === '10월 15일'
        && d.body.table[0].amount === '3,200,000' && d.editedAfterApproval === true && d.lastEditedAt === new Date(1_790_100_000_000).toISOString() && d.editCount === 1, d);
    ok('S1 수정 안 한 문서엔 표시가 없다', list.filter((a) => a.id !== 'ap-doc').every((a) => a.editedAfterApproval === false && a.lastEditedAt === null), list.map((a) => [a.id, a.editedAfterApproval]));

    // S2
    const ra = await call(m.hqSiteData, 'hq', { aptId: 'apt-b' });
    const fa = await call(m.hqFile, 'hq', { aptId: 'apt-b', approvalId: 'ap-exp', idx: 0 });
    const st = await call(m.hqFile, 'staff', { aptId: 'apt-a', approvalId: 'ap-exp', idx: 0 });
    const no = await call(m.hqFile, '', { aptId: 'apt-a', approvalId: 'ap-exp', idx: 0 });
    const dv = await call(m.hqFile, 'dev', { aptId: 'apt-a', approvalId: 'ap-exp', idx: 0 });
    ok('S2 소속 아닌 현장 — 목록 403', ra.code === 403, ra.code);
    ok('S2 ★소속 아닌 현장 — 첨부 403', fa.code === 403, fa.code);
    ok('S2 소장 계정(role staff)은 본사 함수를 못 쓴다 403 · 토큰 없으면 401', st.code === 403 && no.code === 401, [st.code, no.code]);
    ok('S2 개발자(dev)는 읽기 허용', dv.code === 200, dv.code);

    // S3
    downloads.length = 0;
    const f0 = await call(m.hqFile, 'hq', { aptId: 'apt-a', approvalId: 'ap-exp', idx: 0 });
    const f1 = await call(m.hqFile, 'hq', { aptId: 'apt-a', approvalId: 'ap-exp', idx: 1 });
    ok('S3 이미지 첨부는 바이트로(주소 아님) · 형식 그대로 · 캐시 금지', f0.code === 200 && Buffer.isBuffer(f0.sent) && f0.sent[0] === 0xff && f0.headers['content-type'] === 'image/jpeg' && /no-store/.test(f0.headers['cache-control'] || ''), { code: f0.code, h: f0.headers });
    ok('S3 PDF 첨부도 연다', f1.code === 200 && f1.headers['content-type'] === 'application/pdf', f1.code);
    ok('S3 연 파일은 그 현장 폴더의 것', downloads.join() === 'apartments/apt-a/approvals/expense/1.jpg,apartments/apt-a/approvals/expense/2.pdf', downloads);

    // S4
    downloads.length = 0;
    const g = [];
    for (let i = 0; i < 4; i++) g.push((await call(m.hqFile, 'hq', { aptId: 'apt-a', approvalId: 'ap-foreign', idx: i })).code);
    ok('S4 ★남의 현장 폴더 주소 → 404', g[0] === 404, g);
    ok('S4 ★다른 버킷 → 404 · 외부 주소 → 404 · .. 경로 → 404', g[1] === 404 && g[2] === 404 && g[3] === 404, g);
    ok('S4 ★막힌 경로는 다운로드 시도도 안 한다', downloads.length === 0, downloads);

    // S5
    const h = await call(m.hqFile, 'hq', { aptId: 'apt-a', approvalId: 'ap-exp', idx: 2 });
    const dr = await call(m.hqFile, 'hq', { aptId: 'apt-a', approvalId: 'ap-draft', idx: 0 });
    const bad = await call(m.hqFile, 'hq', { aptId: 'apt-a', approvalId: 'ap-exp', idx: -1 });
    const miss = await call(m.hqFile, 'hq', { aptId: 'apt-a', approvalId: 'ap-exp', idx: 7 });
    ok('S5 이미지·PDF 말고(text/html)는 415', h.code === 415, h.code);
    ok('S5 임시저장 문서의 첨부는 404', dr.code === 404, dr.code);
    ok('S5 번호가 엉뚱하면 400 · 없는 번호면 404', bad.code === 400 && miss.code === 404, [bad.code, miss.code]);
    downloads.length = 0;
    const sv = await call(m.hqFile, 'hq', { aptId: 'apt-a', kind: 'complaints', id: 'cp-1', idx: 1 });
    ok('S5 ★SVG 는 415 · 다운로드 시도도 없다(앱 주소 blob 에서 스크립트로 돈다 — 11-17 감사)', sv.code === 415 && !downloads.some((p) => p.endsWith('.svg')), { code: sv.code, downloads });
    const nul = await call(m.hqFile, 'hq', { aptId: 'apt-a', approvalId: null, id: 'ap-exp', idx: 0 });
    ok('S5 approvalId 키가 있으면 그 값만 쓴다(null 이면 id 로 넘어가지 않음)', nul.code === 404, nul.code);

    // S6 — 일지·민원 사진
    const lr = await call(m.hqSiteData, 'hq', { aptId: 'apt-a', kind: 'logs' });
    const lc = ((lr.body && lr.body.logs) || []).find((x) => x.id === 'log-1') || {};
    const cr = await call(m.hqSiteData, 'hq', { aptId: 'apt-a', kind: 'complaints' });
    const cc = ((cr.body && cr.body.complaints) || []).find((x) => x.id === 'cp-1') || {};
    downloads.length = 0;
    const l1 = await call(m.hqFile, 'hq', { aptId: 'apt-a', kind: 'logs', id: 'log-1', idx: 1 });
    const l0 = await call(m.hqFile, 'hq', { aptId: 'apt-a', kind: 'logs', id: 'log-1', idx: 0 });
    const l2 = await call(m.hqFile, 'hq', { aptId: 'apt-a', kind: 'logs', id: 'log-1', idx: lc.photoCount ?? 2 });
    const c0 = await call(m.hqFile, 'hq', { aptId: 'apt-a', kind: 'complaints', id: 'cp-1', idx: 0 });
    const lb = await call(m.hqFile, 'hq', { aptId: 'apt-b', kind: 'logs', id: 'log-1', idx: 0 });
    const odd = [];
    for (const k of ['constructor', '__proto__', 'users', 'toString', '']) odd.push((await call(m.hqFile, 'hq', { aptId: 'apt-a', kind: k, id: 'log-1', idx: 0 })).code);
    ok('S6 일지 사진은 바이트로 · 형식 그대로 · 캐시 금지 · ★1번 = 배열 1번(앞의 남의 것을 걸러 당기지 않음)', l1.code === 200 && Buffer.isBuffer(l1.sent) && l1.sent[3] === 9 && l1.headers['content-type'] === 'image/jpeg' && /no-store/.test(l1.headers['cache-control'] || ''), { code: l1.code, h: l1.headers });
    ok('S6 민원 사진도 같은 길로 연다', c0.code === 200 && c0.headers['content-type'] === 'image/png', c0.code);
    ok('S6 목록 photoCount 와 번호가 같은 자(2장 → 2번은 없음)', lc.photoCount === 2 && l2.code === 404, { photoCount: lc.photoCount, last: l2.code });
    ok('S6 민원 목록 photoCount = photos 배열 길이 · 주소는 안 나간다', cr.code === 200 && cc.photoCount === 2 && !/firebasestorage/.test(JSON.stringify(cr.body || {})), { code: cr.code, cc });
    ok('S6 ★일지에 적힌 남의 현장 사진 → 404 · 다운로드 시도 없음', l0.code === 404 && !downloads.includes('apartments/apt-b/workLogs/secret.jpg'), { code: l0.code, downloads });
    ok('S6 ★소속 아닌 현장의 일지 사진 → 403', lb.code === 403, lb.code);
    ok("S6 ★모르는 종류('constructor'·'__proto__'·'users'·빈칸)는 400", odd.every((c) => c === 400), odd);

    // S7 — 주간 취합
    queries.length = 0;
    const wk = await call(m.hqWeekly, 'hq', { aptId: 'apt-a', start: '2026-11-09' });
    const wb = wk.body || {};
    const qLog = queries.find((q) => q.path === 'apartments/apt-a/workLogs') || {};
    const qCmp = queries.find((q) => q.path === 'apartments/apt-a/complaints') || {};
    ok('S7 200 · 주 11/09~11/15 · 일지 줄·민원이 업무표에', wk.code === 200 && wb.week?.end === '2026-11-15' && wb.rows?.some((r) => r.source.id === 'log-1') && wb.rows?.some((r) => r.source.id === 'cp-1'), { code: wk.code, rows: wb.rows });
    ok('S7 ★일지·민원 모두 date 10/19~11/15 범위로만 읽는다(9/1 일지는 안 읽힘)', ['date >= 2026-10-19', 'date <= 2026-11-15'].every((f) => qLog.filters?.includes(f) && qCmp.filters?.includes(f)) && !qLog.ids?.includes('log-old'), { qLog, qCmp });
    ok("S7 반복은 앞 주까지 본다 — '4층 누수' 10/28 · 11/14", wb.repeats?.some((r) => r.key === '4층 누수' && r.dates.join() === '2026-10-28,2026-11-14'), wb.repeats);
    ok('S7 사진은 개수만 · 주소는 안 나간다', wb.counts?.photos === 2 && !/firebasestorage/.test(JSON.stringify(wb)), wb.counts);
    const wTue = await call(m.hqWeekly, 'hq', { aptId: 'apt-a', start: '2026-11-10' });
    const wBad = await call(m.hqWeekly, 'hq', { aptId: '../apt-b', start: '2026-11-09' });
    const wOther = await call(m.hqWeekly, 'hq', { aptId: 'apt-b', start: '2026-11-09' });
    const wStaff = await call(m.hqWeekly, 'staff', { aptId: 'apt-a', start: '2026-11-09' });
    ok('S7 주 시작이 월요일이 아니면 400 JSON(서버가 막는다) · 엉뚱한 현장 id 400', wTue.code === 400 && wTue.body?.error && wBad.code === 400, [wTue.code, wBad.code]);
    ok('S7 ★소속 아닌 현장 403 · 소장 계정 403', wOther.code === 403 && wStaff.code === 403, [wOther.code, wStaff.code]);
    // S8 — 데모 본사(demo-hq)의 예시 계산(11-19): 화면이 보낸 예시 일지·민원으로만 · DB 를 안 읽는다 · 다른 본사엔 안 통한다
    const demo = { logs: [{ id: 'd-1', date: '2026-11-10', content: '4층 복도 누수 확인', photoCount: 1 }, { id: 'd-old', date: '2026-09-01', content: '4층 복도 누수 재발' }, null, 5], complaints: [{ id: 'dc-1', date: '2026-11-11', title: '주차장 소음', content: '주차장 소음', status: '처리중' }, { id: 'dc-old', date: '2026-09-01', title: '지하 배수 냄새', content: '', status: '처리중' }] };
    queries.length = 0;
    const dk = await call(m.hqWeekly, 'demohq', { aptId: 'demo-0', start: '2026-11-09', demo });
    const dRows = (dk.body?.rows || []).map((r) => r.source.id);
    ok('S8 데모 본사 + 예시 일지 → 200 · 그 일지·민원으로 업무표 · DB 조회 0', dk.code === 200 && dRows.includes('d-1') && dRows.includes('dc-1') && queries.length === 0, { code: dk.code, dRows, queries: queries.length });
    ok('S8 예시도 주+앞 3주 범위로만(9/1 미처리 민원은 다음 주 확인에 안 오른다 — DB 경로와 같다) · 이상한 항목(null·숫자)에 안 멎는다', !(dk.body?.followUps || []).some((x) => x.source.id === 'dc-old') && !JSON.stringify(dk.body?.repeats || []).includes('2026-09-01') && dk.body?.counts?.photos === 1, { followUps: dk.body?.followUps, counts: dk.body?.counts });
    const dOther = await call(m.hqWeekly, 'hq', { aptId: 'demo-0', start: '2026-11-09', demo });
    ok('S8 ★다른 본사가 예시를 보내도 무시 → 실제 경로(소속 아닌 현장 403)', dOther.code === 403, dOther.code);
    return checks;
}

async function main() {
    if (!MUTATE) {
        const checks = await run(SRC);
        let bad = 0;
        for (const [name, ok, detail] of checks) {
            if (!ok) bad++;
            console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '\n      ' + JSON.stringify(detail).slice(0, 400)}`);
        }
        console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${checks.length}항목)`);
        process.exitCode = bad ? 1 : 0;
        return;
    }
    let missed = 0;
    for (const [name, from, to, heads] of MUTS) {
        const hit = SRC.includes(from);
        const checks = hit ? await run(SRC.replace(from, to)) : [];
        const red = checks.filter(([n, ok]) => heads.some((p) => n.startsWith(p + ' ')) && !ok).map(([n]) => n);
        const ok = hit && red.length > 0;
        if (!ok) missed++;
        console.log(`${ok ? '잡힘' : '★놓침'}  머테이션 ${name}${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  빨개진 검사: ${red.join(' / ') || '없음'}`);
    }
    console.log(`\n  ${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
    process.exitCode = missed ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
