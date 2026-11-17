// 본사 결재 열람 — 화면(public/js/features/hq.js) 검사 · 2-30 (2026-10-07) · 10-08 Codex 마스터뷰(목록 + 상세창)로 다시 씀
//
//   node scripts/check-hq-approvals-ui.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-hq-approvals-ui.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//   MUT=1..N node scripts/check-hq-approvals-ui.mjs  그 머테이션 하나를 정상 모드처럼(N = 아래 MUTS 개수)
//
// 실제 앱(lib/fake-app.mjs · Edge)을 띄워 본사 화면으로 바꾸고, 서버 응답(hqSiteData·hqFile)만 페이지 안에서 대신한다.
// 서버 쪽 판정은 check-hq-approvals.mjs 가 본다 — 여기는 그 응답을 화면이 어떻게 쓰는지.
// 지키는 것:
//   U1 결재 목록: 종류(지출품의서·공문·공고문) · 금액 · '승인 후 수정됨' · 첨부 수 · 상태 글자 · 반려만 걸러보기
//   U2 ★글자는 글자로: 제목·비고에 태그가 들어 있어도 실행되지 않는다(XSS) — 목록과 상세창 둘 다
//   U3 상세창을 열면 첨부를 hqFile 로 한 장씩 받아 blob: 으로 그린다(이미지 · PDF 는 새 창 · 못 여는 형식은 안내) · 저장 주소는 화면에 없다
//   U4 ★상세창을 닫으면 받은 첨부(blob:)를 모두 풀고, 닫은 뒤 늦게 도착한 첨부는 주소로 만들지 않는다
//   U5 상세창 본문: 금액 없음 '적지 않음' · 공고문 일시·장소·안건·당부·명의 · 승인 후 수정(날짜·횟수)
//   U6 데모 화면은 첨부를 받으려 하지 않는다(서버 호출 0)
//   U7 일지·민원 상세도 사진을 hqFile 로 받는다(2026-11-16) — { kind, id, idx } · '현장에 요청' 안내 대신 사진 · 데모는 안내만
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const EOL = readFileSync(new URL('../public/js/features/hq.js', import.meta.url), 'utf8').includes('\r\n') ? '\r\n' : '\n';
// [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['제목을 이스케이프 없이', 'hq.js', "'업무일지' : r.title ||", "'업무일지' : html.raw(r.title) ||", ['U2']],
    ['닫을 때 첨부 안 풂', 'hq.js', '    drawerFiles.forEach(url => URL.revokeObjectURL(url));', '', ['U4']],
    // 11-17: 사이에 SVG 확인 줄이 들어와 대상 글자를 그 줄까지 잡는다
    ['늦게 온 첨부도 주소로 만듦', 'hq.js', 'if (ticket !== drawerTicket) return;' + EOL + '            if (!SAFE_FILE.test(', 'if (!SAFE_FILE.test(', ['U4']],
    ['상세창을 열어도 첨부를 안 받음', 'hq.js', "    if (view === 'approval') loadDrawerFiles(aptId, r.fileCount", "    if (view === 'approval') void (aptId, r.fileCount", ['U3']],
    ['목록에 금액을 안 보임', 'hq.js', 'won(r.body?.amount), r.editedAfterApproval', 'r.editedAfterApproval', ['U1']],
    // 11-16 이전엔 되돌릴 글자가 코드와 달라 이 머테이션이 놓치고 있었다(조건식이 r.fileCount → total 로 바뀐 뒤)
    ['데모에서도 첨부를 받으려 함', 'hq.js', 'if (!aptId || !total || state.hqDemo) return;', 'if (!aptId || !total) return;', ['U6', 'U7']],
    ['일지 상세에서 사진을 안 받음', 'hq.js', '    else loadDrawerFiles(aptId, r.photoCount,', '    else void (aptId, r.photoCount,', ['U7']],
    ['일지 사진을 민원 칸으로 부름', 'hq.js', 'fetchHqRecordFile(aptId, KEYS[view],', "fetchHqRecordFile(aptId, 'complaints',", ['U7']],
    ['★서버가 SVG 를 줘도 그대로 그림', 'hq.js', 'if (!SAFE_FILE.test(', 'if (false && !SAFE_FILE.test(', ['U7']],
    ['100개 상한 빠짐', 'hq.js', 'for (let i = 0; i < Math.min(total, MAX_FILES); i++)', 'for (let i = 0; i < total; i++)', ['U7']],
    ['늦은 close 이벤트를 안 거름', 'hq.js', "const onClose = () => { if (dialog.open) return; dialog.removeEventListener('close', onClose);", "const onClose = () => { dialog.removeEventListener('close', onClose);", ['U7']],
];
const ONLY = process.env.MUT ? MUTS[Number(process.env.MUT) - 1] || null : null;

const T = '2026-10-07T01:00:00.000Z';
const DATA = {
    aptId: 'apt-a', paging: {},
    logs: [{ id: 'log-1', date: '2026-10-06', content: '4층 복도 천장 누수 흔적 확인', photoCount: 2, inspection: [] },
        { id: 'log-2', date: '2026-10-05', content: 'SVG 가 섞인 일지', photoCount: 1, inspection: [] },
        { id: 'log-3', date: '2026-10-04', content: '사진 주소를 150개 넣은 일지', photoCount: 150, inspection: [] }],
    complaints: [{ id: 'cp-1', date: '2026-10-05', title: '402호 누수', content: '402호 천장 누수', status: '처리중', memo: '', photoCount: 1 }],
    approvals: [
        { id: 'ap-exp', kind: 'expense', title: '[지출품의] 배수펌프 교체<img src=x onerror="window.__xss=1">', date: '2026-10-06', status: '대기', vpStatus: '승인', presStatus: '대기',
          submittedAt: T, editedAfterApproval: false, lastEditedAt: null, editCount: 0, fileCount: 3, hasBody: true,
          body: { title: '배수펌프 교체', note: '견적 2곳 <b onmouseover="window.__xss=2">비교</b>', expDate: '2026-10-06', amount: 1980000, photoCount: 3 } },
        { id: 'ap-doc', kind: 'official', title: '소방시설 작동점검 실시 안내', date: '2026-10-02', status: '승인', vpStatus: '승인', presStatus: '승인',
          submittedAt: T, editedAfterApproval: true, lastEditedAt: '2026-10-06T01:00:00.000Z', editCount: 2, fileCount: 0, hasBody: true,
          body: { title: '소방시설 작동점검 실시 안내', purpose: '작동점검을 실시하고자 합니다.', drafter: '관리소장', number: '한빛 26-010',
            items: [{ label: '일시', value: '10월 15일' }], table: [{ name: '가 업체', amount: '3,200,000', note: '' }] } },
        { id: 'ap-notice', kind: 'notice', title: '[공고] 관리단 정기집회 소집 공고', date: '2026-10-07', status: '대기', vpStatus: '대기', presStatus: '대기',
          submittedAt: T, editedAfterApproval: false, lastEditedAt: null, editCount: 0, fileCount: 0, hasBody: true,
          body: { title: '관리단 정기집회 소집 공고', date: '2026-10-29', start: '19:00', end: '', place: '3층 회의실', what: '관리규약에 따라 소집합니다.',
            agenda: ['예산 승인의 건'], asks: ['위임장 제출'], signer: '관리단 회장', postDate: '2026-10-13' } },
        { id: 'ap-rej', kind: 'expense', title: '[지출품의] 외벽 도장', date: '2026-09-25', status: '반려', vpStatus: '승인', presStatus: '반려',
          submittedAt: T, editedAfterApproval: false, lastEditedAt: null, editCount: 0, fileCount: 0, hasBody: true,
          body: { title: '외벽 도장', note: '', expDate: '2026-09-25', photoCount: 0 } },
    ],
};
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function openHq(page, demo = false, tab = 'approval') {
    await page.evaluate(async ({ data, png, demo, T, tab }) => {
        // 서버 대역 — hqSiteData 는 DATA, hqFile 은 0=PNG · 1=PDF · 2=415. __slow 면 0번을 __release() 때까지 붙잡는다
        window.__calls = []; window.__created = []; window.__revoked = []; window.__slow = false;
        const before = window.fetch;
        window.fetch = async (url, opt) => {
            const u = String((url && url.url) || url);
            const m = u.match(/\/(hqSites|hqSiteData|hqFile)$/);
            if (!m) return before(url, opt);
            const body = JSON.parse((opt && opt.body) || '{}');
            window.__calls.push({ fn: m[1], body });
            if (m[1] === 'hqFile') {
                // 서버 방어가 뚫렸다고 치고 SVG 를 그대로 준다 — 화면이 한 번 더 막아야 한다
                if (body.id === 'log-2') return new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>window.__svg=1</script></svg>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
                if (body.idx === 0 && window.__slow) await new Promise((r) => { window.__release = r; });
                if (body.idx === 0) return new Response(Uint8Array.from(atob(png), (c) => c.charCodeAt(0)), { status: 200, headers: { 'Content-Type': 'image/png' } });
                if (body.idx === 1) return new Response('%PDF-1.4', { status: 200, headers: { 'Content-Type': 'application/pdf' } });
                return new Response(JSON.stringify({ error: '열 수 없는 형식입니다.' }), { status: 415, headers: { 'Content-Type': 'application/json' } });
            }
            if (m[1] === 'hqSites') return new Response(JSON.stringify({ org: { id: 'org-1', name: '본사' }, today: '2026-10-07', sites: [] }), { status: 200 });
            return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
        };
        // blob 만들기·풀기를 센다(U3·U4)
        const co = URL.createObjectURL.bind(URL), rv = URL.revokeObjectURL.bind(URL);
        URL.createObjectURL = (b) => { const x = co(b); window.__created.push(x); return x; };
        URL.revokeObjectURL = (x) => { window.__revoked.push(x); rv(x); };
        document.getElementById('mainDashboard').style.display = 'none';
        document.getElementById('hqScreen').style.display = 'flex';
        const store = await import('/js/store.js');
        const hq = await import('/js/features/hq.js');
        if (demo) {
            store.state.hqDemo = true;
            await hq.onHqEnter();
            await hq.openHqSite({ dataset: { aptId: 'demo-0', hqtab: tab } });
            return;
        }
        Object.assign(store.state, { hqDemo: false, hqOrg: { id: 'org-1', name: '본사' }, hqToday: '2026-10-07', hqBusy: false, hqError: '',
            hqSites: [{ aptId: 'apt-a', name: '한빛프라자', type: '상가', lastLogDate: '2026-10-07', hasSummary: true, summaryUpdatedAt: T }] });
        await hq.openHqSite({ dataset: { aptId: 'apt-a', hqtab: tab } });
    }, { data: DATA, png: PNG, demo, T, tab });
}
const click = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); if (el) el.click(); return !!el; }, sel);
const openRec = (page, id) => click(page, `#hqView .hqm-record-link[data-id="${id}"]`);
const closeRec = (page) => click(page, '#hqmDrawer [data-action="closeHqRecord"]');
const drawerText = (page) => page.evaluate(() => (document.getElementById('hqmDrawer') || {}).textContent || '');
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const rows = (page) => page.evaluate(() => [...document.querySelectorAll('#hqView .hqm-record-table tbody tr')].map((tr) => ({
    id: (tr.querySelector('.hqm-record-link') || {}).dataset?.id || '',
    preview: ((tr.querySelector('.hqm-preview') || {}).textContent || '').trim(),
    side: (tr.lastElementChild || {}).textContent || '' })));

const TESTS = {
    async U1(app) {
        const { page } = app;
        await openHq(page);
        const r = await rows(page);
        const by = (id) => r.find((x) => x.id === id) || {};
        await click(page, '#hqView [data-action="hqControl"][data-field="status"][data-value="returned"]');
        const rej = (await rows(page)).map((x) => x.id);
        return [
            ['U1 결재 4건이 목록에 있다', r.length === 4, r.map((x) => x.id)],
            ["U1 지출품의서 · 금액 '1,980,000원' · 첨부 3건", by('ap-exp').preview === '지출품의서 · 1,980,000원' && by('ap-exp').side.includes('첨부 3건'), by('ap-exp')],
            ["U1 기안 · '승인 후 수정됨'", by('ap-doc').preview === '기안 · 승인 후 수정됨', by('ap-doc')],
            ['U1 공고문은 종류가 공고문', by('ap-notice').preview === '공고문', by('ap-notice')],
            ['U1 상태 글자: 회장 결재 대기 / 최종 승인 / 반려', by('ap-exp').side.startsWith('회장 결재 대기') && by('ap-doc').side.startsWith('최종 승인') && by('ap-rej').side.includes('반려'), r.map((x) => x.side)],
            ['U1 반려만 걸러보기', rej.join() === 'ap-rej', rej],
        ];
    },
    async U2(app) {
        const { page } = app;
        await openHq(page);
        await openRec(page, 'ap-exp');
        await page.hover('#hqmDrawer .hqm-raw').catch(() => {});
        await page.waitForTimeout(300);
        const r = await page.evaluate(() => ({ xss: window.__xss, img: !!document.querySelector('#hqView img[src="x"]'), b: !!document.querySelector('#hqView b[onmouseover]'),
            link: ((document.querySelector('#hqView .hqm-record-link[data-id="ap-exp"]') || {}).textContent || ''), raw: ((document.querySelector('#hqmDrawer .hqm-raw') || {}).textContent || '') }));
        return [
            ['U2 ★제목·비고의 태그가 실행되지 않는다(목록·상세)', r.xss === undefined && !r.img && !r.b, r],
            ['U2 태그는 글자로 보인다', r.link.includes('<img src=x') && r.raw.includes('<b onmouseover'), r],
        ];
    },
    async U3(app) {
        const { page } = app;
        await openHq(page);
        await openRec(page, 'ap-exp');
        const done = await until(page, () => document.querySelector('#hqmFile0 img') && document.querySelector('#hqmFile1 a') && /열지 못했습니다/.test((document.getElementById('hqmFile2') || {}).textContent || ''));
        const r = await page.evaluate(() => ({
            calls: window.__calls.filter((c) => c.fn === 'hqFile').map((c) => c.body),
            img: (document.querySelector('#hqmFile0 img') || {}).getAttribute?.('src') || '',
            pdf: (document.querySelector('#hqmFile1 a') || {}).getAttribute?.('href') || '',
            pdfTarget: (document.querySelector('#hqmFile1 a') || {}).getAttribute?.('target') || '',
            bad: (document.getElementById('hqmFile2') || {}).textContent || '',
            storage: /firebasestorage/.test(document.getElementById('hqView').innerHTML),
            amount: (document.getElementById('hqmDrawer') || {}).textContent || '' }));
        return [
            ['U3 상세창을 열면 첨부 3장을 hqFile 로 한 장씩 받는다', done && r.calls.length === 3 && r.calls.every((c) => c.aptId === 'apt-a' && c.approvalId === 'ap-exp') && r.calls.map((c) => c.idx).join() === '0,1,2', r.calls],
            ['U3 ★이미지는 blob: 으로 그린다 · 저장 주소는 화면에 없다', r.img.startsWith('blob:') && !r.storage, r],
            ['U3 PDF 는 blob: 을 새 창으로 · 못 여는 형식은 서버 문구로 안내', r.pdf.startsWith('blob:') && r.pdfTarget === '_blank' && r.bad.includes('열 수 없는 형식입니다.'), r],
            ["U3 상세창 금액 '1,980,000원'", r.amount.includes('1,980,000원'), r.amount.slice(0, 120)],
        ];
    },
    async U4(app) {
        const { page } = app;
        await openHq(page);
        await openRec(page, 'ap-exp');
        await until(page, () => document.querySelector('#hqmFile0 img') && document.querySelector('#hqmFile1 a'));
        const made = await page.evaluate(() => window.__created.slice());
        await closeRec(page);
        const revoked = await page.evaluate(() => window.__revoked.slice());
        // 늦게 도착 — 0번을 붙잡은 채 열고, 닫은 뒤에 풀어 준다
        await page.evaluate(() => { window.__slow = true; window.__created.length = 0; window.__revoked.length = 0; });
        await openRec(page, 'ap-exp');
        await until(page, () => typeof window.__release === 'function');
        await closeRec(page);
        await page.evaluate(() => window.__release());
        await page.waitForTimeout(400);
        const late = await page.evaluate(() => ({ created: window.__created.slice(), revoked: window.__revoked.slice() }));
        return [
            ['U4 ★상세창을 닫으면 받은 첨부(blob:)를 모두 풀어 준다', made.length === 2 && made.every((u) => revoked.includes(u)), { made, revoked }],
            ['U4 ★닫은 뒤 늦게 온 첨부는 주소로 만들지 않는다', late.created.length === 0, late],
        ];
    },
    async U5(app) {
        const { page } = app;
        await openHq(page);
        await openRec(page, 'ap-rej'); const rej = await drawerText(page); await closeRec(page);
        await openRec(page, 'ap-doc'); const doc = await drawerText(page); await closeRec(page);
        await openRec(page, 'ap-notice');
        const nt = await page.evaluate(() => ({ t: (document.getElementById('hqmDrawer') || {}).textContent || '',
            agenda: [...document.querySelectorAll('#hqmDrawer ol li')].map((li) => li.textContent), asks: [...document.querySelectorAll('#hqmDrawer ul li')].map((li) => li.textContent) }));
        return [
            ["U5 금액이 없으면 '적지 않음' + 원본 확인 안내", rej.includes('적지 않음') && rej.includes('금액 칸이 비어 있습니다'), rej.slice(0, 160)],
            ['U5 공문: 목적·항목·비교견적 · 승인 후 수정됨(날짜·횟수)', doc.includes('작동점검을 실시') && doc.includes('10월 15일') && doc.includes('3,200,000') && doc.includes('승인 후 수정됨 · 2026.10.06 · 2번'), doc.slice(0, 200)],
            ['U5 공고문: 일시·장소·안건·당부·명의', nt.t.includes('2026.10.29 19:00') && nt.t.includes('3층 회의실') && nt.agenda.join() === '예산 승인의 건' && nt.asks.join() === '위임장 제출' && nt.t.includes('관리단 회장'), nt],
            ['U5 첨부 없는 문서엔 첨부 칸이 없다', !doc.includes('첨부 0건') && !/불러오는 중/.test(doc), doc.slice(-120)],
        ];
    },
    async U6(app) {
        const { page } = app;
        await openHq(page, true);
        await openRec(page, 'approval-0-exp');
        await page.waitForFunction(() => document.querySelector('#hqmDrawer iframe')?.contentDocument?.body?.textContent.includes('지출품의서'));
        const r = await page.evaluate(() => ({ t: (document.getElementById('hqmDrawer') || {}).textContent || '', doc: document.querySelector('#hqmDrawer iframe').contentDocument.body.textContent, calls: window.__calls.filter((c) => c.fn === 'hqFile').length }));
        return [['U6 데모: 첨부는 받지 않고 안내만 · 현행 양식에 금액은 보인다', r.calls === 0 && r.t.includes('예시 화면이라 첨부를 열지 않습니다') && r.doc.includes('지출품의서') && r.doc.includes('￦1,980,000'), r]];
    },
    async U7(app) {
        const { page } = app;
        const fileCalls = () => page.evaluate(() => window.__calls.filter((c) => c.fn === 'hqFile').map((c) => c.body));
        await openHq(page, false, 'log');
        await openRec(page, 'log-1');
        const done = await until(page, () => document.querySelector('#hqmFile0 img') && document.querySelector('#hqmFile1 a'));
        const lg = await page.evaluate(() => ({ img: (document.querySelector('#hqmFile0 img') || {}).getAttribute?.('src') || '', t: (document.getElementById('hqmDrawer') || {}).textContent || '' }));
        const lc = (await fileCalls()).filter((c) => c.id === 'log-1');
        // ★닫기와 다음 열기를 한 작업 안에서 — 앞 창의 늦은 close 이벤트가 새 창 위에서 터지는 경쟁을 일부러 만든다
        await page.evaluate(() => { document.querySelector('#hqmDrawer [data-action="closeHqRecord"]').click(); document.querySelector('#hqView .hqm-record-link[data-id="log-2"]').click(); });
        await until(page, () => /열지 못했습니다/.test((document.getElementById('hqmFile0') || {}).textContent || ''));
        const svg = await page.evaluate(() => ({ t: (document.getElementById('hqmFile0') || {}).textContent || '', img: !!document.querySelector('#hqmFile0 img'), made: window.__created.length,
            calls: window.__calls.filter((c) => c.fn === 'hqFile').map((c) => c.body.id + ':' + c.body.idx), open: !!document.getElementById('hqmDrawer')?.open }));
        await closeRec(page);
        await openRec(page, 'log-3');
        // ★'불러오는 중'이 없어질 때만 보면 열린 직후 한순간을 잡아 곧장 통과한다 — 호출 수와 같이 본다
        await until(page, () => window.__calls.filter((c) => c.fn === 'hqFile' && c.body.id === 'log-3').length >= 100
            && !/불러오는 중/.test((document.getElementById('hqmDrawer') || {}).textContent || ''), null, 30000);
        await page.waitForTimeout(300);   // 상한이 빠졌다면 101번째 호출이 이 사이에 나간다(머테이션이 잡도록)
        const many = await page.evaluate(() => ({ slots: document.querySelectorAll('#hqmDrawer .hqm-file').length, t: (document.getElementById('hqmDrawer') || {}).textContent || '',
            calls: window.__calls.filter((c) => c.fn === 'hqFile' && c.body.id === 'log-3').length }));
        await closeRec(page);
        await openHq(page, false, 'complaint');
        await openRec(page, 'cp-1');
        const cdone = await until(page, () => document.querySelector('#hqmFile0 img'));
        const cc = await fileCalls();
        await closeRec(page);
        await openHq(page, true, 'log');
        await openRec(page, 'log-0-2');   // 데모 예시빌딩 — photoFor(0+2+1) 이라 사진 1장
        await page.waitForTimeout(300);
        const demo = await page.evaluate(() => ({ t: (document.getElementById('hqmDrawer') || {}).textContent || '', calls: window.__calls.filter((c) => c.fn === 'hqFile').length }));
        return [
            ['U7 일지 상세를 열면 사진 2장을 hqFile 로 받는다(kind logs · 그 일지 · 0,1번)', done && lc.length === 2 && lc.every((c) => c.aptId === 'apt-a' && c.kind === 'logs' && c.id === 'log-1' && !('approvalId' in c)) && lc.map((c) => c.idx).join() === '0,1', lc],
            ["U7 ★사진은 blob: 으로 그린다 · '현장에 요청' 안내는 없다", lg.img.startsWith('blob:') && lg.t.includes('첨부 사진 2장') && !lg.t.includes('현장에 요청'), lg],
            ['U7 ★서버가 SVG 를 줘도 그리지 않는다(blob 주소도 안 만듦) · 닫자마자 연 창도 끝까지 받는다', /열 수 없는 형식입니다/.test(svg.t) && !svg.img && svg.made === lc.length, svg],
            ['U7 사진이 150개여도 칸·호출은 100개까지 · 안내', many.slots === 100 && many.calls === 100 && many.t.includes('앞의 100개만 보입니다'), { slots: many.slots, calls: many.calls }],
            ['U7 민원 상세는 kind complaints 로 받는다', cdone && cc.length === 1 && cc[0].kind === 'complaints' && cc[0].id === 'cp-1', cc],
            ['U7 데모: 일지 사진은 받지 않고 안내만', demo.calls === 0 && demo.t.includes('예시 화면이라 사진을 열지 않습니다'), demo],
        ];
    },
};

async function run(browser, mut) {
    const checks = [];
    let hit = true;
    for (const [name, fn] of Object.entries(TESTS)) {
        const app = await openFakeApp(browser, mut ? [mut[1], mut[2], mut[3]] : null);
        try {
            const got = await fn(app, browser);
            const pe = app.errs.filter((e) => !/401/.test(e));
            checks.push(...got, [`${name} 페이지 예외 0`, pe.length === 0, pe]);
        } catch (e) {
            checks.push([`${name} 실행 중 오류`, false, String(e).slice(0, 300)]);
        } finally {
            if (mut && !app.hit()) hit = false;
            await app.close().catch(() => {});
        }
    }
    return { checks, hit };
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!MUTATE) {
            const { checks } = await run(browser, ONLY);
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
        for (const mut of MUTS) {
            const { checks, hit } = await run(browser, mut);
            const red = checks.filter(([name, ok]) => mut[4].some((p) => name.startsWith(p + ' ')) && !ok).map(([name]) => name);
            const ok = hit && red.length > 0;
            if (!ok) missed++;
            console.log(`${ok ? '잡힘' : '★놓침'}  머테이션 ${mut[0]}${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  빨개진 검사: ${red.join(' / ') || '없음'}`);
        }
        console.log(`\n  ${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
