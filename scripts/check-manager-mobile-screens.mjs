
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium } from 'playwright-core';
import { bootApp, mainJsReady } from './lib/boot-fake-app.mjs';

const root = resolve('public');
const output = resolve(process.env.MANAGER_PREVIEW_OUTPUT || 'scratch/manager-rest-mobile');
const before = process.env.MANAGER_PREVIEW_BEFORE;
await mkdir(output, { recursive: true });
const types = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.png':'image/png', '.svg':'image/svg+xml', '.woff2':'font/woff2' };
const server = createServer(async (req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const path = resolve(root, '.' + name);
    try {
        assert(path.startsWith(root + '\\'));
        res.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream');
        const original = before && ['/index.html', '/manager-mobile.css', '/js/features/managerMobile.js'].includes(name);
        res.end(await readFile(original ? resolve(before, '.' + name) : path));
    } catch {
        res.writeHead(404).end();
    }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ channel: 'msedge' });
const sample = { id:'check-hq', kind:'task', title:'동절기 배관 보온 상태 확인', body:'지하 주차장과 옥상 배관의 보온재가 풀린 곳이 없는지 확인해 주세요.', due:'2026-11-26', files:[], receipts:{ 'sample-site':{ readAt:'2026-11-22T01:00:00Z', status:'progress' } }, sentAt:'2026-11-22T00:30:00Z' };
const standard = { ...sample, id:'check-standard', kind:'standard', key:'winter', title:'동절기 배관 점검 기준', body:'보온재 고정 상태를 확인하고 사진을 남깁니다.' };
async function start(width, height, scoped = true) {
    const page = await browser.newPage({ viewport:{width,height}, isMobile:width < 650, hasTouch:width < 650, reducedMotion:'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(6500);
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname === 'www.gstatic.com' || url.origin === origin) return route.continue();
        if (url.hostname.endsWith('.cloudfunctions.net')) {
            const body = route.request().postDataJSON() || {};
            return route.fulfill({ json: body.action === 'detail'
                ? { message: body.id === standard.id ? standard : sample }
                : body.action === 'standards'
                    ? { standards:[{ key:standard.key, count:1, latest:standard }], canPublish:false }
                    : { messages:[sample, standard], hasStandards:true } });
        }
        return route.abort();
    });
    await page.goto(origin + '/index.html', { waitUntil:'load' });
    assert(await mainJsReady(page), '앱 초기화');
    await bootApp(page);
    await page.evaluate(async scoped => {
        document.getElementById('mainDashboard').toggleAttribute('data-manager-mobile', scoped);
        const { state } = await import('/js/store.js');
        state.hqLinked = true;
        const approvedSample = state.approvalsData.find(row => row.id === 'a1');
        Object.assign(approvedSample, {
            status:'대기',
            html:'<section id="expDocInner"><h2>옥상 방수 보수 공사 지출품의</h2><p>요청 금액 2,800,000원</p><p>옥상 북측 우레탄 손상 구간을 보수합니다.</p></section>',
        });
        approvedSample.rawData.expAmount = 2800000;
        approvedSample.rawData.expNote = '옥상 북측 우레탄 손상 구간을 보수합니다.';
        if (state.meetingsData[0]) state.meetingsData[0].html = '<section id="meetDocInner"><h2>관리단 정기회의</h2><p>옥상 방수 보수 일정을 다음 달로 확정했습니다.</p></section>';
        const { auth, db } = await import('/js/api/firebase.js');
        const read = db.collection;
        db.collection = name => {
            const root = read(name);
            if (name !== 'apartments') return root;
            const find = root.doc;
            root.doc = (...args) => {
                const apt = find(...args);
                const collection = apt.collection;
                apt.collection = key => {
                    const query = collection(key);
                    if (key !== 'workLogs') return query;
                    return { ...query, where(field, operation, value) {
                        return { ...query, limit() { return this; }, async get() {
                            const snapshot = await query.get();
                            const docs = snapshot.docs.filter(doc => doc.get(field) === value);
                            return { docs, empty:!docs.length, size:docs.length };
                        }};
                    }};
                };
                return apt;
            };
            return root;
        };
        const user = { uid:'sample-only', getIdToken:async () => 'example' };
        Object.defineProperty(auth, 'currentUser', { configurable:true, get:() => user });
    }, scoped);
    await page.locator('#toastContainer .toast').first().waitFor({state:'hidden',timeout:12000});
    return { page, errors };
}
const check = (page, selector) => page.locator(selector).first().waitFor();
const click = (page, selector) => page.locator(selector).first().click();
async function shot(page, name) {
    await page.evaluate(async () => { await document.fonts.ready; document.activeElement?.blur(); });
    await page.screenshot({ path:resolve(output, name + '.png'), animations:'disabled', caret:'hide' });
}
async function go(page, id) {
    const topLevel = page.locator('.m-tabbar [data-tab="' + id + '"]:visible');
    const direct = page.locator('.tab-pane.active [data-action="changeTab"][data-tab="' + id + '"]:visible');
    if (await topLevel.count()) await topLevel.click();
    else if (await direct.count()) await direct.first().click();
    else if (['tab3','tabMaint'].includes(id)) {
        await go(page,'tab2');
        await click(page, '#tab2 [data-view=log]');
        await click(page, '#tab2 [data-tab="' + id + '"]:visible');
    } else if (id === 'tab5') {
        await go(page,'tab7');
        await click(page,'#tab7 [data-action=newMeeting]');
    } else if (['tab4','tab8','tabNotice','tab7','tabMonthly'].includes(id)) {
        await go(page,'tab6');
        const close = page.locator('#approvalViewArea .pane-close:visible');
        if (await close.count()) await close.click();
        await click(page, '#tab6 [data-tab="' + id + '"]:visible');
    } else {
        const menu = page.locator('#mgrFrame [data-action=toggleSidebar]:visible, #tabToday .tdm-head [data-action=toggleSidebar]:visible').first();
        await menu.click();
        await click(page, '#sidebar [data-tab="' + id + '"]:visible');
    }
    await check(page, '#' + id + '.active');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), id + ' overflow');
}
const failures = [];
async function suite(label, fn) {
    try { await fn(); console.log('PASS ' + label); }
    catch (error) { failures.push(error); console.error(label + ': ' + error.message); }
}
const report = label => console.log('PASS ' + label);
try {
    const { page, errors } = await start(390,844);
    await suite('오늘 적기 홈 / 먼저 확인할 일 / 글쓰기', async () => {
        await go(page,'tabToday');
        await page.evaluate(async () => {
            const { state } = await import('/js/store.js');
            const { getTodayStr } = await import('/js/utils/date.js');
            const { renderTodayFeed } = await import('/js/features/today.js');
            const date = getTodayStr();
            state.todayEvents = [];
            state.todaySafety = [{ id:'overdue', name:'승강기 정기검사', date:new Date(Date.parse(date) - 86400000).toISOString().slice(0,10) }];
            state.todayComplaints = [{ id:'today-complaint', title:'주차장 출입문 고장', date }];
            state.todayApprovalCount = 0;
            renderTodayFeed();
        });
        await page.getByText('기한이 지난 일', {exact:true}).waitFor();
        const mic = await page.locator('#tdmPillMic').boundingBox();
        const text = await page.locator('#tdmPillText').boundingBox();
        const priorities = await page.locator('.tdm-notice-heading').boundingBox();
        assert(mic && text && priorities && mic.height >= 44 && text.height >= 44 && mic.y < text.y && text.y < priorities.y);
        if (!before) assert(priorities.y < 360, '첫 화면에서 오늘 확인할 일이 바로 보여야 한다');
        await shot(page,'00-today');
        await click(page,'#tdmPillText');
        await check(page,'#todayInput');
        await shot(page,'00-today-write');
        await click(page,'#tabToday [data-action=closeTodayWrite]');
        await page.waitForFunction(() => document.getElementById('tabToday').dataset.mscreen === 'home');
    });
    await suite('업무일지 날짜·수정 / 민원 목록·상세·수정·새 글', async () => {
        await go(page,'tab2');
        const lines = page.locator('#mgrLogLines');
        await lines.getByText(/지하 저수조/).waitFor();
        assert.equal(await page.locator('#logContent').isVisible(),false);
        await shot(page,'01-log');
        await click(page,'#mgrLogEdit');
        const log = page.locator('#logContent');
        await log.waitFor();
        assert.match(await log.inputValue(), /저수조/);
        await shot(page,'02-log-edit');
        await click(page,'#tab2 .mgr-form-back [data-view="log"]:visible');
        await click(page,'#tab2 [data-action=recordPrevDay]');
        await page.waitForFunction(() => !document.getElementById('mgrLogLines').textContent.includes('지하 저수조'));
        await click(page,'#tab2 [data-action=recordNextDay]');
        await lines.getByText(/지하 저수조/).waitFor();
        await click(page,'#tab2 [data-view=complaints]');
        await check(page,'#recordComplaintList .record-complaint-row');
        await shot(page,'03-complaints');
        await click(page,'#recordComplaintList .record-complaint-row');
        await check(page,'#mgrComplaintDetail');
        assert.match(await page.locator('#mgrComplaintDetail').innerText(), /천장/);
        await shot(page,'04-complaint-detail');
        await click(page,'#mgrComplaintDetail .mgr-actions [data-action=editComplaint]');
        await check(page,'#complaintContent');
        assert.match(await page.locator('#complaintContent').inputValue(),/물이 떨어진다/);
        await shot(page,'05-complaint-edit');
        await click(page,'#tab2 [data-action=cancelComplaintEdit]');
        await click(page,'#tab2 [data-action=managerMobileNewComplaint]');
        assert.equal(await page.locator('#complaintContent').inputValue(),'');
        await shot(page,'06-complaint-new');
        await click(page,'#tab2 [data-view=log]');
        await click(page,'#tab2 [data-action=managerMobileStartToday]');
        await page.waitForFunction(() => document.getElementById('tabToday').dataset.mscreen === 'write');
        await click(page,'#tabToday [data-action=closeTodayWrite]');
        await page.waitForFunction(() => document.getElementById('tabToday').dataset.mscreen === 'home');
    });
    await suite('기록 모아보기 / 보수 목록·상세·등록 3단계', async () => {
        await go(page,'tab3');
        await shot(page,'07-archive');
        const search = page.locator('#tab3 input[type=search], #tab3 input[placeholder*="검색"]').first();
        if (await search.count()) await search.fill('승강기');
        await go(page,'tabMaint');
        await shot(page,'08-repair');
        const repair = page.locator('#tabMaint [data-action=toggleMaintCardDetail]').first();
        if (await repair.count()) {
            await repair.click();
            await shot(page,'09-repair-detail');
            await repair.click();
        }
        await click(page,'#tabMaint [data-action=openMaintWizard]');
        await check(page,'#maintStep1');
        await page.locator('#maintName').fill('지하 출입문 점검');
        await page.locator('#maintDate').fill('2026-11-22');
        await shot(page,'10-repair-new');
        await click(page,'#maintNextStepBtn');
        await check(page,'#maintStep2');
        await shot(page,'11-repair-cost');
        await click(page,'#maintNextStepBtn');
        await check(page,'#maintStep3');
        await shot(page,'12-repair-photos');
        await click(page,'#tabMaint .maint-drawer [data-action=cancelMaintEdit]:visible');
    });
    await suite('법정 점검 / 달력 / 표준 관리일지 요약·A4', async () => {
        await go(page,'tabSafety');
        await check(page,'#tabSafety .insp-row');
        await shot(page,'13-inspections');
        await click(page,'#tabSafety [data-tab=tab1]');
        await check(page,'#tab1.active');
        await shot(page,'14-calendar');
        await go(page,'tabStdLog');
        await check(page,'#tabStdLog [data-view=paper]');
        await shot(page,'15-standard');
        await click(page,'#tabStdLog [data-view=paper]');
        await check(page,'#tabStdLog .stdlog-sec');
        await shot(page,'16-standard-a4');
    });
    await suite('결재 원문 / 문서 4종 작성·미리보기·입력값 유지 / 회의록 열람', async () => {
        await go(page,'tab6');
        await shot(page,'17-documents');
        await click(page,'#tab6 [data-action=viewApproval]:visible');
        await check(page,'#mgrApprovalSummary');
        if (!before) {
            const summary = page.locator('#mgrApprovalSummary');
            const body = await summary.locator('[data-mgr-doc-body]').boundingBox();
            const chain = await summary.locator('dl').boundingBox();
            assert(body && chain && body.y < chain.y, '문서 내용을 읽고 결재 진행을 확인');
        }
        await shot(page,'18-approval');
        await page.locator('#approvalViewArea .mgr-original input').check();
        await check(page,'#approvalDocScaler');
        await shot(page,'19-approval-original');
        for (const [tab,field,preview,title,number] of [
            ['tab4','docTitle','docPreviewArea','동절기 시설 점검 안내','20'],
            ['tab8','expTitle','expPreviewArea','지하 배수펌프 교체','21'],
            ['tab5','agendaTitle','meetPreviewArea','11월 관리단 정기회의','22'],
            ['tabNotice','noticeTitle','noticePreviewArea','공용부 물탱크 청소 안내','23']
        ]) {
            await go(page,tab);
            await page.locator('#' + field).fill(title);
            if (!before) {
                assert.equal(await page.locator('#' + tab + ' .mgr-doc-stage:visible').count(), 1);
                assert.equal(await page.locator('#' + tab + ' .wf-document-view:visible').count(), 0);
                assert.equal(await page.locator('#' + tab + ' > .docs-hub:visible').count(), 0);
            }
            await shot(page,number + '-write');
            await click(page,'#' + tab + ' [data-view=preview]');
            assert.equal(await page.locator('#' + field).isVisible(),false);
            if (!before) {
                const paper = page.locator('#' + preview);
                await paper.waitFor();
                assert.match(await paper.innerText(), new RegExp(title));
            }
            await shot(page,number + '-preview');
            await click(page,'#' + tab + ' [data-view=write]');
            assert.equal(await page.locator('#' + field).inputValue(),title);
        }
        await go(page,'tab7');
        await shot(page,'24-meetings');
        await click(page,'#tab7 [data-action=viewApproval]');
        await check(page,'#mgrMeetSummary');
        await shot(page,'25-meeting-detail');
    });
    await suite('월별 보고서 / 이달 현황판 / 분쟁 도우미 / 메뉴·비밀번호 / 본사 공지·회신', async () => {
        for (const [id,name] of [['tabMonthly','26-report'],['tabDash','27-dashboard'],['tabLegal','28-legal']]) {
            await go(page,id);
            await shot(page,name);
        }
        await click(page,'#mgrFrame [data-action=toggleSidebar]');
        await check(page,'#mgrMenuSite');
        await shot(page,'29-menu');
        await click(page,'#sidebar [data-action=openPwChange]');
        await shot(page,'30-password');
        await page.keyboard.press('Escape');
        if (await page.locator('#uiModal:visible #modalCancel').count()) await click(page,'#uiModal #modalCancel');
        if (!(await page.locator('#sidebar').evaluate(el => el.classList.contains('open')))) await click(page,'#mgrFrame [data-action=toggleSidebar]');
        await click(page,'#sidebar [data-action=managerMobileInbox]');
        await check(page,'#workflowDialog[open] [data-id=check-hq]');
        await shot(page,'31-head-office');
        await click(page,'#workflowDialog [data-id=check-hq]');
        await check(page,'#workflowDialog [data-op=ask]');
        await shot(page,'32-head-office-detail');
        await click(page,'#workflowDialog [data-op=ask]');
        await check(page,'#wfAskForm textarea');
        await shot(page,'33-head-office-reply');
        await click(page,'#workflowDialog [data-op=askClose]');
        await click(page,'#workflowDialog [data-op=messages]');
        await click(page,'#workflowDialog [data-op=standards]');
        await click(page,'#workflowDialog [data-id=check-standard]');
        await page.getByRole('heading',{name:'동절기 배관 점검 기준',exact:true}).waitFor();
        await shot(page,'34-head-office-standard');
        assert.deepEqual(errors,[]);
    });

    await page.close();
    const narrow = await start(320,700);
    for (const id of ['tab2','tabSafety','tab6','tabMonthly','tabMaint','tabStdLog']) {
        await go(narrow.page,id);
        const overflow = await narrow.page.locator('.main-content').evaluate(el => {
            if (el.scrollWidth <= el.clientWidth + 2) return [];
            const right = el.getBoundingClientRect().right;
            return [...el.querySelectorAll('.tab-pane.active *')].filter(node => node.getClientRects().length
                && node.getBoundingClientRect().right > right + 2).slice(0,12).map(node => node.id || node.className?.baseVal || node.className || node.tagName);
        });
        const bounded = await narrow.page.locator('.main-content').evaluate(el => el.scrollWidth <= el.clientWidth + 2);
        if (!bounded) failures.push(Error(id + ' at 320px: ' + JSON.stringify(overflow)));
        if (!bounded) console.error(failures.at(-1).message);
    }
    assert.deepEqual(narrow.errors,[]);
    await narrow.page.close();
    const desktop = await start(1440,900);
    const other = await start(390,844,false);
    for (const tab of ['tabToday','tab2','tabSafety','tab6']) {
        await desktop.page.locator('#sidebar [data-tab="' + tab + '"]').first().click();
        await desktop.page.evaluate(() => document.fonts.ready);
        const current = await desktop.page.screenshot({animations:'disabled',caret:'hide'});
        await desktop.page.locator('#mainDashboard').evaluate(el => el.removeAttribute('data-manager-mobile'));
        const withoutMobile = await desktop.page.screenshot({animations:'disabled',caret:'hide'});
        assert(current.equals(withoutMobile), 'PC scope ' + tab);
        await desktop.page.locator('#mainDashboard').evaluate(el => el.setAttribute('data-manager-mobile',''));
    }
    await other.page.evaluate(async () => {
        const { state } = await import('/js/store.js');
        state.currentUserRole = 'president';
        document.querySelectorAll('.admin-only').forEach(node => node.style.display = 'none');
        document.querySelector('.m-tabbar [data-tab=tab6]').click();
    });
    assert.equal(await other.page.locator('#mgrFrame').isVisible(),false);
    assert.equal(await other.page.locator('#mgrApprovalSummary').isVisible(),false);
    await check(other.page,'#tab6.active');
    for (const test of [desktop,other]) {
        assert.deepEqual(test.errors,[]);
        await test.page.close();
    }
    report('320px 가로 넘침 검사 / 1440px·타 역할에서 모바일 전용 화면 숨김');
    assert.equal(failures.length,0);
} finally {
    await browser.close();
    server.close();
}

