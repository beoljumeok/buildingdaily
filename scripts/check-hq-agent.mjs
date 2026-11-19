// 본사 에이전트(주간 취합) 화면 검사 — public/js/features/hq.js · 청사진 3단계(2026-11-17)
//
//   node scripts/check-hq-agent.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-hq-agent.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//
// 실제 앱(lib/fake-app.mjs · Edge)을 본사 화면으로 바꾸고, 서버 응답만 페이지 안에서 대신한다.
// hqWeekly 응답은 진짜 계산 모듈(functions/weekly.js)로 Node 에서 만든다 — 화면이 실제 모양을 받는다.
// 지키는 것:
//   A1 ★데모·QA 본사(demo-hq)에만 '에이전트' 메뉴 · 파일럿(sample-hq)·예시 화면엔 없고 억지로 가도 안 열린다
//   A2 지난주(월~일)가 기본 · 만들기 → hqWeekly{aptId,start} 한 번 · 도는 중엔 단계 '모으는 중'·버튼 잠금 · 끝나면
//      단계별 실제 건수 · 정해진 말 요약 · 오른쪽 업무표 줄 수 = 응답 줄 수 · 다음 주 확인 · 반복(4층 누수 3주째)
//   A3 ★원문 글자는 글자로(XSS) — 업무표·다음 주 확인 둘 다
//   A4 '원문' = 기존 상세창(일지 원문 · 사진은 hqFile kind logs 로) · 민원은 민원으로
//   A5 서버 오류 → 작업에 오류 문구 · 목록에 없는 원문 → 안내(화면이 멎지 않는다)
//   A7 회사 기준(11-18 · workflow.js + 서버 messages.js 실제 코드) — 데모 본사 메뉴 · 새 기준(기한 없음·현장 전부) · 새 판(key 그대로)
//      · 상세엔 처리 상태 칸 없음 · 글자는 글자로 · ★파일럿은 메뉴 없고 억지로 열어도 올리기 버튼 없음(서버 canPublish)
//   A8 업무지시 마무리(11-18) — 목록 '기한 지남 n곳'(완료한 곳 빼고 · 화면 계산) · 상세 '본사 확인' 칸 · 완료한 현장에만 확인 단추 → 누르면 시각
//      · ★파일럿 본사엔 확인 칸도 기한 지남도 없다(서버 preview 로만 켠다)
//   A9 교육·자격 기한(11-18) — 데모 본사 메뉴 · 등록 → 남은 날 · 현장에 보내기 = 정해진 id 업무지시 · 현장 완료 → 완료 n/m · 다음 회차 · ★파일럿 막힘
//   A6 Graphite(#1C1D1F)+Glacier(#CFE3F5) 테마 — 데모·QA 본사에만 · ★파일럿은 기본 파랑 그대로(실제 계산된 색으로 본다)
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';
import { handlers as msgHandlers, fixtureData, fixtureTokens } from './check-building-workflow.mjs';   // 공지 함수 실제 코드 + 모의 DB

const MUTATE = process.argv.includes('--mutate');
const { buildWeekly } = createRequire(import.meta.url)('../functions/weekly.js');
const MUTS = [
    ['조직 확인 빠짐(모든 본사에 보임)', 'hq.js', 'const agentOn = () => AGENT_ORGS.has(state.hqOrg?.id);', 'const agentOn = () => true;', ['A1']],
    ['기본 주를 이번 주로', 'hq.js', "return [[dayISO(m, -7), '지난주'], [m, '이번 주'],", "return [[m, '지난주'], [dayISO(m, -7), '이번 주'],", ['A2']],
    ['도는 중에도 또 실행', 'hq.js', '|| agent.tasks.some(t => t.busy)) return;', ') return;', ['A2']],
    ['★업무표 글자를 그대로 넣음', 'hq.js', '<td>${x.text}${x.status', '<td>${html.raw(x.text)}${x.status', ['A3']],
    ['원문을 늘 민원으로 엶', 'hq.js', "kind === 'logs' ? 'log' : 'complaint'", "'complaint'", ['A4']],
    ['테마를 안 켬', 'hq.js', "classList?.toggle('hq-theme-graphite', agentOn());", "classList?.toggle('hq-theme-graphite', false);", ['A6']],
    ['★테마가 파일럿에도 샘', 'hq.js', "classList?.toggle('hq-theme-graphite', agentOn());", "classList?.toggle('hq-theme-graphite', true);", ['A6']],
    ['회사 기준 메뉴가 모든 본사에', 'hq.js', "${state.currentUserRole === 'hq' && agentOn() ? html`<button type=\"button\" data-action=\"workflowAction\" data-op=\"standards\">", "${state.currentUserRole === 'hq' ? html`<button type=\"button\" data-action=\"workflowAction\" data-op=\"standards\">", ['A7']],
    ['★새 판에 key 를 안 보냄(기준이 하나 더 생김)', 'workflow.js', "key: document.getElementById('wfKey')?.value || undefined,", '', ['A7']],
    ['올리기 버튼을 서버 허락 없이', 'workflow.js', "${canPublish ? html`<div class=\"wf-card-actions\">", "${true ? html`<div class=\"wf-card-actions\">", ['A7']],
    ['기준 상세를 공지 틀로 그림(처리 상태 칸)', 'workflow.js', "    if (m.kind === 'standard') return renderStandard(m);", '', ['A7']],
    ['★본사 확인 칸이 파일럿에도', 'workflow.js', "checkable = m.preview && task;", "checkable = task;", ['A8']],
    ['★기한 지남이 파일럿에도', 'workflow.js', "!!(m.preview && m.kind === 'task' && m.due", "!!(m.kind === 'task' && m.due", ['A8']],
    ['완료한 현장도 기한 지남으로 셈', 'workflow.js', "r && r.status !== 'done' && m.due < getTodayStr()", "r && m.due < getTodayStr()", ['A8']],
    ['확인 단추가 현장을 안 보냄', 'workflow.js', "...(op === 'check' ? { aptId: el?.dataset.aptId } : {})", '', ['A8']],
    ['★기한 보내기 id 가 매번 달라짐(목록이 보낸 걸 못 찾음 · 두 번 보내면 두 건)', 'workflow.js', 'requestId: dutyMessageId(d.id, d.nextDue),', 'requestId: crypto.randomUUID(),', ['A9']],
    ['남은 날을 거꾸로 셈', 'workflow.js', 'Math.round((Date.parse(date) - Date.parse(getTodayStr())) / 864e5)', 'Math.round((Date.parse(getTodayStr()) - Date.parse(date)) / 864e5)', ['A9']],
    ['★예시 화면이 서버를 부름', 'workflow.js', 'const request = payload => state.hqDemo ? import(', 'const request = payload => false ? import(', ['A10']],
    ['예시 주간 취합에 예시 일지를 안 보냄', 'hq.js', 'fetchHqWeekly(aptId, start, state.hqDemo ? demoSiteData(aptId) : null)', 'fetchHqWeekly(aptId, start)', ['A10']],
    ['예시 원문을 서버에서 찾음', 'hq.js', '...(state.hqDemo ? demoSiteData(aptId) : await fetchHqSiteData(aptId))', '...await fetchHqSiteData(aptId)', ['A10']],
    ['★예시 화면에서 에이전트를 끔(11-19 실제 사고)', 'hq.js', 'const agentOn = () => AGENT_ORGS.has(state.hqOrg?.id);', 'const agentOn = () => !state.hqDemo && AGENT_ORGS.has(state.hqOrg?.id);', ['A1', 'A10']],
    ['★본사가 바뀌어도 에이전트 화면이 남음', 'hq.js', "if (view === 'agent' && !agentOn()) view = 'overview';", '', ['A6']],
];

const LOGS = [
    { id: 'l-1027', date: '2026-10-27', content: '4층 복도 천장에서 누수 흔적을 처음 확인', photoCount: 1, inspection: [] },
    { id: 'l-1109', date: '2026-11-09', content: '1층 공용화장실 대변기 급수관 누수로 밸브를 잠그고 설비 업체를 불렀습니다.', photoCount: 0, inspection: [] },
    { id: 'l-1113', date: '2026-11-13', content: '- 전 층 순찰 이상 없음\n- 4층 복도 천장 누수 흔적이 다시 보여 배관 업체에 재점검을 요청하였습니다.\n- 로비 게시판 <img src=x onerror="window.__xss=1"> 안내문 교체', photoCount: 1, inspection: [] },
];
const COMPLAINTS = [{ id: 'c-1101', date: '2026-11-01', title: '4층 복도 천장 누수 흔적 재발', content: '배관 업체 재점검 요청', status: '처리중', memo: '', photoCount: 0 }];
const WEEKLY = { aptId: 'apt-a', ...buildWeekly({ start: '2026-11-09' }, LOGS, COMPLAINTS), truncated: false };
const SITE_DATA = { aptId: 'apt-a', logs: LOGS, complaints: COMPLAINTS.slice(0, 0), approvals: [], paging: {} };   // 민원은 목록에 일부러 없음(A5)
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function openHq(page, orgId, { demo = false, fail = false } = {}) {
    await page.evaluate(async ({ orgId, demo, fail, weekly, siteData, png }) => {
        window.__calls = []; window.__hold = false;
        const before = window.fetch;
        window.fetch = async (url, opt) => {
            const m = String((url && url.url) || url).match(/\/(hqSites|hqSiteData|hqFile|hqWeekly)$/);
            if (!m) return before(url, opt);
            const body = JSON.parse((opt && opt.body) || '{}');
            window.__calls.push({ fn: m[1], body });
            const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });
            if (m[1] === 'hqWeekly') {
                if (window.__hold) await new Promise((r) => { window.__release = r; });
                return fail ? json({ error: '주간 취합을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500) : json(weekly);
            }
            if (m[1] === 'hqSiteData') return json(siteData);
            if (m[1] === 'hqFile') return new Response(Uint8Array.from(atob(png), (c) => c.charCodeAt(0)), { status: 200, headers: { 'Content-Type': 'image/png' } });
            return json({ org: { id: orgId, name: '본사' }, today: '2026-11-17', sites: [] });
        };
        document.getElementById('mainDashboard').style.display = 'none';
        document.getElementById('hqScreen').style.display = 'flex';
        const store = await import('/js/store.js');
        const hq = await import('/js/features/hq.js');
        window.__hq = hq;
        if (demo) { store.state.hqDemo = true; await hq.onHqEnter(); return; }
        Object.assign(store.state, { hqDemo: false, hqOrg: { id: orgId, name: '본사' }, hqToday: '2026-11-17', hqBusy: false, hqError: '', hqCurrent: null,
            hqSites: [{ aptId: 'apt-a', name: '예시빌딩', type: '오피스', lastLogDate: '2026-11-13', hasSummary: true, summaryUpdatedAt: '2026-11-17T00:00:00Z' },
                { aptId: 'apt-b', name: '예시빌딩', type: '상가', lastLogDate: '2026-11-13', hasSummary: true, summaryUpdatedAt: '2026-11-17T00:00:00Z' }] });
        hq.renderHq();
    }, { orgId, demo, fail, weekly: WEEKLY, siteData: SITE_DATA, png: PNG });
}
const navAgent = (page) => page.evaluate(() => !!document.querySelector('#hqView nav [data-hqtab="agent"]'));
const goAgent = (page) => page.evaluate(() => window.__hq.hqNavigate({ dataset: { hqtab: 'agent' } }));
const until = (page, fn, ms = 8000) => page.waitForFunction(fn, null, { timeout: ms }).then(() => true, () => false);
const text = (page, sel) => page.evaluate((s) => (document.querySelector(s) || {}).textContent || '', sel);

const TESTS = {
    async A1(app) {
        const { page } = app;
        await openHq(page, 'demo-hq'); const demoHq = await navAgent(page);
        await openHq(page, 'sample-hq'); const pilot = await navAgent(page);
        await goAgent(page);
        const forced = await page.evaluate(() => !!document.querySelector('#hqView .hqa-grid'));
        await openHq(page, 'x', { demo: true }); await until(page, () => !!document.querySelector('#hqView nav'));
        const example = await navAgent(page);
        return [
            ['A1 데모 본사(demo-hq)엔 에이전트 메뉴가 있다', demoHq, demoHq],
            ['A1 ★파일럿(sample-hq)엔 없고, 억지로 가도 에이전트 화면이 안 열린다', !pilot && !forced, { pilot, forced }],
            // ★예시 데이터 모드(state.hqDemo) = 데모 본사 계정 그 자체다(auth.js · orgId demo-hq). 여기서 빠지면 '데모 본사에 배포'가 안 보인다(11-19 실제)
            ['A1 ★데모 본사 계정(예시 데이터 모드)에도 있다', example, example],
        ];
    },
    async A2(app) {
        const { page } = app;
        await openHq(page, 'demo-hq'); await goAgent(page);
        const week = await page.evaluate(() => document.querySelector('#hqView [data-hq-field="agentWeek"]').value);
        await page.evaluate(() => { window.__hold = true; window.__hq.hqAgentRun(); window.__hq.hqAgentRun(); });
        await until(page, () => typeof window.__release === 'function');
        const busy = await page.evaluate(() => ({ step: (document.querySelector('#hqView .hqa-steps .is-busy') || {}).textContent || '', locked: !!document.querySelector('#hqView .hqa-run')?.disabled,
            calls: window.__calls.filter((c) => c.fn === 'hqWeekly').map((c) => c.body) }));
        await page.evaluate(() => window.__release());
        await until(page, () => !!document.querySelector('#hqView .hqa-table'));
        const done = await page.evaluate(() => ({ steps: [...document.querySelectorAll('#hqView .hqa-steps li')].map((li) => li.textContent.trim()),
            say: (document.querySelector('#hqView .hqa-say') || {}).textContent || '', rows: document.querySelectorAll('#hqView .hqa-table tbody tr').length,
            boxes: [...document.querySelectorAll('#hqView .hqa-box')].map((b) => b.textContent) }));
        return [
            ['A2 기본은 지난주(11/17 화요일 → 11/09 월요일 시작)', week === '2026-11-09', week],
            ['A2 만들기 → hqWeekly 한 번(두 번 눌러도) · {aptId, start}', busy.calls.length === 1 && busy.calls[0].aptId === 'apt-a' && busy.calls[0].start === '2026-11-09', busy.calls],
            ['A2 도는 중엔 \'모으는 중\' 단계 · 버튼 잠김(가짜 진행 단계 없음)', busy.step.includes('모으는 중') && busy.locked, busy],
            ['A2 끝나면 단계별 실제 건수', done.steps[0]?.includes(`일지 ${WEEKLY.counts.lines}줄`) && done.steps[2]?.includes(`다음 주 확인 ${WEEKLY.followUps.length}`), done.steps],
            ['A2 오른쪽 업무표 줄 수 = 응답 줄 수 · 요약은 정해진 말', done.rows === WEEKLY.rows.length && done.say.startsWith(`다음 주에 확인할 일 ${WEEKLY.followUps.length}건`), { rows: done.rows, say: done.say }],
            ["A2 반복 '4층 누수 — 3주째' 와 다음 주 확인 목록", done.boxes.some((b) => b.includes('4층 누수 — 3주째')) && done.boxes.some((b) => b.includes('재점검을 요청')), done.boxes],
        ];
    },
    async A3(app) {
        const { page } = app;
        await openHq(page, 'demo-hq'); await goAgent(page);
        await page.evaluate(() => window.__hq.hqAgentRun());
        await until(page, () => !!document.querySelector('#hqView .hqa-table'));
        await page.waitForTimeout(300);
        const r = await page.evaluate(() => ({ xss: window.__xss, img: !!document.querySelector('#hqView .hqa-result img[src="x"]'), shown: (document.querySelector('#hqView .hqa-table') || {}).textContent || '' }));
        return [['A3 ★원문 글자는 글자로 — 실행되지 않고 보인다', r.xss === undefined && !r.img && r.shown.includes('<img src=x'), r]];
    },
    async A4(app) {
        const { page } = app;
        await openHq(page, 'demo-hq'); await goAgent(page);
        await page.evaluate(() => window.__hq.hqAgentRun());
        await until(page, () => !!document.querySelector('#hqView .hqa-table'));
        await page.evaluate(() => document.querySelector('#hqView .hqa-table [data-kind="logs"][data-id="l-1113"]').click());
        const opened = await until(page, () => document.getElementById('hqmDrawer')?.open && document.querySelector('#hqmFile0 img'));
        const r = await page.evaluate(() => ({ title: (document.getElementById('hqmDrawerTitle') || {}).textContent || '', body: (document.getElementById('hqmDrawer') || {}).textContent || '',
            site: window.__calls.filter((c) => c.fn === 'hqSiteData').map((c) => c.body.aptId), file: window.__calls.filter((c) => c.fn === 'hqFile').map((c) => c.body) }));
        return [
            ['A4 원문 = 기존 상세창 · 그 일지(11.13 업무일지 · 예시빌딩)', opened && r.title.includes('2026.11.13 업무일지') && r.body.includes('예시빌딩') && r.body.includes('재점검을 요청'), r.title],
            ['A4 원문은 목록 조회(hqSiteData)로 받고 · 사진은 hqFile kind logs 로', r.site.join() === 'apt-a' && r.file.length === 1 && r.file[0].kind === 'logs' && r.file[0].id === 'l-1113', r],
        ];
    },
    async A5(app) {
        const { page } = app;
        await openHq(page, 'demo-hq', { fail: true }); await goAgent(page);
        await page.evaluate(() => window.__hq.hqAgentRun());
        await until(page, () => /만들지 못했습니다/.test(document.querySelector('#hqView .hqa-log')?.textContent || ''));
        const err = await text(page, '#hqView .hqa-log');
        await openHq(page, 'demo-hq'); await goAgent(page);
        await page.evaluate(() => window.__hq.hqAgentRun());
        await until(page, () => !!document.querySelector('#hqView .hqa-table'));
        await page.evaluate(() => document.querySelector('#hqView [data-kind="complaints"][data-id="c-1101"]').click());
        await until(page, () => /찾지 못했습니다/.test(document.querySelector('#hqView .hqa-work')?.textContent || ''));
        const note = await text(page, '#hqView .hqa-work .hqm-notice');
        return [
            ['A5 서버 오류 → 작업에 오류 문구', err.includes('주간 취합을 만들지 못했습니다'), err.slice(0, 120)],
            ['A5 목록에 없는 원문 → 안내(상세창 없이)', note.includes('찾지 못했습니다') && !(await page.evaluate(() => document.getElementById('hqmDrawer')?.open)), note],
        ];
    },
    async A6(app) {
        const { page } = app;
        // 실제로 계산된 색 — 클래스 이름이 아니라 화면에 칠해진 값을 본다
        const colors = () => page.evaluate(() => {
            const nav = document.querySelector('#hqView nav [aria-current="page"]');
            return { theme: document.getElementById('hqScreen').classList.contains('hq-theme-graphite'),
                navBg: nav ? getComputedStyle(nav).backgroundColor : '', navText: nav ? getComputedStyle(nav).color : '',
                run: (() => { const b = document.querySelector('#hqView .hqa-run'); return b ? getComputedStyle(b).backgroundColor : ''; })(),
                runText: (() => { const b = document.querySelector('#hqView .hqa-run'); return b ? getComputedStyle(b).color : ''; })(),
                side: (() => { const sb = document.querySelector('#hqView .hqm-sidebar'); return sb ? getComputedStyle(sb).backgroundColor : ''; })(),
                sideText: (() => { const sb = document.querySelector('#hqView .hqm-sidebar'); return sb ? getComputedStyle(sb).color : ''; })(),
                canvas: getComputedStyle(document.getElementById('hqScreen')).backgroundColor };
        });
        await openHq(page, 'demo-hq'); await goAgent(page);
        const demo = await colors();
        await openHq(page, 'sample-hq');
        const pilot = await colors();
        return [
            ['A6 데모 본사: 활성 메뉴 = Glacier 바탕 · Graphite 글자 · 만들기 버튼 = Graphite', demo.theme && demo.navBg === 'rgb(207, 227, 245)' && demo.navText === 'rgb(28, 29, 31)' && demo.run === 'rgb(28, 29, 31)', demo],
            ['A6 ★두 색이 화면의 주인 — 메뉴 = Graphite 바탕·Glacier 글자 · 본문 바탕 = Glacier · 버튼 글자 = Glacier', demo.side === 'rgb(28, 29, 31)' && demo.sideText === 'rgb(207, 227, 245)' && demo.canvas === 'rgb(207, 227, 245)' && demo.runText === 'rgb(207, 227, 245)', demo],
            ['A6 ★파일럿(sample-hq)은 테마가 안 켜지고 기본 파랑 그대로(활성 메뉴 #eef3fe) · 에이전트 화면도 안 남는다', !pilot.theme && pilot.navBg === 'rgb(238, 243, 254)' && pilot.side === 'rgb(255, 255, 255)' && !pilot.run, pilot],
        ];
    },
    async A7(app) {
        const { page } = app;
        for (const k of [...fixtureData.keys()]) if (k.startsWith('orgs/demo-hq/messages/') || k.startsWith('hqInbox/apt-')) fixtureData.delete(k);
        fixtureData.set('orgs/demo-hq/buildings/apt-a', { name: '예시빌딩' }); fixtureData.set('orgs/demo-hq/buildings/apt-b', { name: '예시빌딩' });
        let token = 'hqDemo';   // demo-hq 본사 — 파일럿 차례엔 'hq'(org-a · 회사 기준 미허용)
        await page.exposeFunction('__hqMsg', async (body) => {
            const out = { code: 200, headers: {}, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } };
            await msgHandlers.hqMessages({ method: 'POST', headers: { authorization: 'Bearer ' + token, origin: 'http://localhost:5599' }, body }, out);
            return { code: out.code, body: out.body };
        });
        // 공지 함수 호출만 Node 의 실제 서버 코드로 보낸다(나머지 본사 함수는 openHq 의 가짜 그대로)
        const wire = () => page.evaluate(async () => {
            const before = window.fetch;
            window.fetch = async (url, opt) => {
                if (!/\/hqMessages$/.test(String((url && url.url) || url))) return before(url, opt);
                const r = await window.__hqMsg(JSON.parse((opt && opt.body) || '{}'));
                return new Response(JSON.stringify(r.body), { status: r.code, headers: { 'Content-Type': 'application/json' } });
            };
            (await import('/js/store.js')).state.currentUserRole = 'hq'; window.__hq.renderHq();
        });
        const dlgHas = (re) => page.waitForFunction((src) => new RegExp(src).test(document.getElementById('workflowDialog')?.textContent || ''), re.source, { timeout: 8000 }).then(() => true, () => false);
        await openHq(page, 'demo-hq'); await wire();
        const nav = await page.evaluate(() => !!document.querySelector('#hqView nav [data-op="standards"]'));
        await page.click('#hqView nav [data-op="standards"]');
        await dlgHas(/올린 회사 기준 없음/);
        await page.click('#workflowDialog [data-op="compose"][data-std]');
        const form = await page.evaluate(() => ({ kind: document.getElementById('wfKind')?.value, due: !!document.getElementById('wfDue'), checked: [...document.querySelectorAll('[name=wfSite]')].map((n) => n.checked) }));
        await page.fill('#wfTitle', '복무 규정 <img src=x onerror="window.__xss=1">'); await page.fill('#wfBody', '1판');
        await page.click('#workflowDialog [data-op="send"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-receipts'));
        const first = await page.evaluate(() => ({ meta: document.querySelector('#workflowDialog .wf-kind')?.textContent || '', head: [...document.querySelectorAll('#workflowDialog .wf-receipts th')].map((t) => t.textContent),
            title: document.getElementById('workflowTitle')?.textContent || '', xss: window.__xss || 0 }));
        await page.click('#workflowDialog [data-op="standards"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-std'));
        const listed = await text(page, '#workflowDialog .wf-std');
        await page.click('#workflowDialog .wf-std [data-op="compose"]');
        const prefilled = await page.evaluate(() => ({ title: document.getElementById('wfTitle')?.value || '', key: document.getElementById('wfKey')?.value || '' }));
        await page.fill('#wfBody', '2판 휴게시간 조정'); await page.click('#workflowDialog [data-op="send"]');
        await dlgHas(/2판 휴게시간 조정/);
        await page.click('#workflowDialog [data-op="standards"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-std'));
        await page.waitForTimeout(200);
        const after = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-std')].map((e) => e.textContent));
        token = 'hq';
        await page.evaluate(() => document.getElementById('workflowDialog')?.close());
        await openHq(page, 'sample-hq'); await wire();
        const pilotNav = await page.evaluate(() => !!document.querySelector('#hqView nav [data-op="standards"]'));
        await page.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'standards' } }));
        await dlgHas(/올린 회사 기준 없음/);
        const pilotPublish = await page.evaluate(() => !!document.querySelector('#workflowDialog [data-op="compose"]'));
        return [
            ["A7 데모 본사엔 '회사 기준' 메뉴", nav, nav],
            ['A7 새 기준 = 종류 회사 기준 · 기한 칸 없음 · 현장 전부 골라 둠', form.kind === 'standard' && !form.due && form.checked.length === 2 && form.checked.every(Boolean), form],
            ['A7 올린 뒤 상세: 회사 기준 · 현장별 열람만(처리 상태 칸 없음) · 제목 글자는 글자로', first.meta.includes('회사 기준') && first.head.join() === '현장,열람 시각' && first.title.includes('<img') && !first.xss, first],
            ['A7 목록: 1판 · 최근 판 열람 0/2', /1판 · 최근 판 열람 0\/2/.test(listed), listed],
            ['A7 ★새 판 = 제목 그대로 · 같은 key → 기준은 하나, 2판', prefilled.title.includes('복무 규정') && !!prefilled.key && after.length === 1 && /2판 ·/.test(after[0]), { prefilled, after }],
            ['A7 ★파일럿(sample-hq)은 메뉴 없음 · 억지로 열어도 올리기 버튼 없음', !pilotNav && !pilotPublish, { pilotNav, pilotPublish }],
        ];
    },
    async A8(app) {
        const { page } = app;
        for (const k of [...fixtureData.keys()]) if (/^orgs\/(demo-hq|org-a)\/messages\/|^hqInbox\/(apt-|site-)/.test(k)) fixtureData.delete(k);
        fixtureData.set('orgs/demo-hq/buildings/apt-a', { name: '예시빌딩' }); fixtureData.set('orgs/demo-hq/buildings/apt-b', { name: '예시빌딩' });
        fixtureTokens['a8-staff'] = { uid: 'a8-staff', role: 'staff', aptId: 'apt-a' };
        const srv = async (token, body) => {
            const out = { code: 200, headers: {}, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } };
            await msgHandlers.hqMessages({ method: 'POST', headers: { authorization: 'Bearer ' + token, origin: 'http://localhost:5599' }, body }, out);
            return out;
        };
        const past = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);   // §8-11 — 실행일 기준 사흘 전
        await srv('hqDemo', { action: 'create', requestId: 'a8-task', kind: 'task', title: '소화기 점검표 제출', body: '이번 주까지 올려 주세요', due: past, aptIds: ['apt-a', 'apt-b'] });
        await srv('a8-staff', { action: 'reply', id: 'a8-task', requestId: 'a8-r1', text: '올렸습니다', status: 'done' });
        await srv('hq', { action: 'create', requestId: 'a8-pilot', kind: 'task', title: '파일럿 지시', body: '본문', due: past, aptIds: ['site-a'] });
        let token = 'hqDemo';
        await page.exposeFunction('__hqMsg8', async (body) => { const o = await srv(token, body); return { code: o.code, body: o.body }; });
        const wire = () => page.evaluate(async () => {
            const before = window.fetch;
            window.fetch = async (url, opt) => {
                if (!/\/hqMessages$/.test(String((url && url.url) || url))) return before(url, opt);
                const r = await window.__hqMsg8(JSON.parse((opt && opt.body) || '{}'));
                return new Response(JSON.stringify(r.body), { status: r.code, headers: { 'Content-Type': 'application/json' } });
            };
            (await import('/js/store.js')).state.currentUserRole = 'hq'; window.__hq.renderHq();
        });
        const rows = () => page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-receipts tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim())));
        await openHq(page, 'demo-hq'); await wire();
        await page.click('#hqView nav [data-op="messages"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-card'));
        const listed = await text(page, '#workflowDialog .wf-card');
        await page.click('#workflowDialog .wf-card-open');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-receipts'));
        const head = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-receipts th')].map((t) => t.textContent));
        const before = await rows();
        const btns = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-check')].map((b) => b.dataset.aptId));
        await page.click('#workflowDialog .wf-check');
        await until(page, () => !document.querySelector('#workflowDialog .wf-check'));
        const after = await rows();
        const saved = fixtureData.get('orgs/demo-hq/messages/a8-task').receipts;
        token = 'hq';
        await page.evaluate(() => document.getElementById('workflowDialog')?.close());
        await openHq(page, 'sample-hq'); await wire();
        await page.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'detail', id: 'a8-pilot' } }));
        await until(page, () => !!document.querySelector('#workflowDialog .wf-receipts'));
        const pilot = await page.evaluate(() => ({ head: [...document.querySelectorAll('#workflowDialog .wf-receipts th')].map((t) => t.textContent), text: document.getElementById('workflowDialog').textContent }));
        return [
            ['A8 목록: 기한 지난 현장 수(완료한 곳은 빼고) — 1곳 기한 지남', /1곳 기한 지남/.test(listed), listed],
            ["A8 상세: '본사 확인' 칸 · 완료한 예시빌딩에만 확인 단추 · ★급한 곳이 위 — 기한 지난 예시빌딩가 첫 줄", head.join() === '현장,상태,열람,마지막 소식,본사 확인' && btns.join() === 'apt-a'
                && before[0]?.[0] === '예시빌딩' && before[0][1] === '기한 지남' && before.some((r) => r[0] === '예시빌딩' && r[1] === '완료'), { head, before, btns }],
            ['A8 ★확인을 누르면 그 현장에 본사 확인 시각이 남고 단추가 시각으로 바뀐다', !!saved['apt-a'].checkedAt && !saved['apt-b'].checkedAt && after.some((r) => r[0] === '예시빌딩' && /\d{2}:\d{2}/.test(r[4])), { after, saved: Object.keys(saved) }],
            ["A8 ★파일럿 본사는 '본사 확인' 칸도 '기한 지남'도 없다(새 기능은 데모 본사부터)", pilot.head.join() === '현장,상태,열람,마지막 소식' && !/지남/.test(pilot.text), pilot],
        ];
    },
    async A9(app) {
        const { page } = app;
        for (const k of [...fixtureData.keys()]) if (/^orgs\/demo-hq\/(duties|messages)\/|^hqInbox\/apt-/.test(k)) fixtureData.delete(k);
        fixtureData.set('orgs/demo-hq/buildings/apt-a', { name: '예시빌딩' }); fixtureData.set('orgs/demo-hq/buildings/apt-b', { name: '예시빌딩' });
        fixtureTokens['a9-staff'] = { uid: 'a9-staff', role: 'staff', aptId: 'apt-a' };
        const srv = async (token, body) => {
            const out = { code: 200, headers: {}, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } };
            await msgHandlers.hqMessages({ method: 'POST', headers: { authorization: 'Bearer ' + token, origin: 'http://localhost:5599' }, body }, out);
            return out;
        };
        let token = 'hqDemo';
        await page.exposeFunction('__hqMsg9', async (body) => { const o = await srv(token, body); return { code: o.code, body: o.body }; });
        const wire = () => page.evaluate(async () => {
            const before = window.fetch;
            window.fetch = async (url, opt) => {
                if (!/\/hqMessages$/.test(String((url && url.url) || url))) return before(url, opt);
                const r = await window.__hqMsg9(JSON.parse((opt && opt.body) || '{}'));
                return new Response(JSON.stringify(r.body), { status: r.code, headers: { 'Content-Type': 'application/json' } });
            };
            (await import('/js/store.js')).state.currentUserRole = 'hq'; window.__hq.renderHq();
        });
        const card = () => text(page, '#workflowDialog .wf-duty');
        const due10 = new Date(Date.now() + 10 * 864e5).toLocaleDateString('sv-SE');   // §8-11 — 실행일 기준 열흘 뒤
        await openHq(page, 'demo-hq'); await wire();
        const nav = await page.evaluate(() => !!document.querySelector('#hqView nav [data-op="duties"]'));
        await page.click('#hqView nav [data-op="duties"]');
        await until(page, () => /등록한 기한 없음/.test(document.getElementById('workflowDialog')?.textContent || ''));
        await page.click('#workflowDialog [data-op="dutyEdit"]');
        await page.fill('#wfDutyTitle', '소방안전관리자 실무교육'); await page.fill('#wfDutyDue', due10);
        const cycle = await page.evaluate(() => document.querySelector('input[name=wfDutyCycle]:checked')?.value);
        await page.click('#workflowDialog [data-op="dutySave"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-duty'));
        const saved = await card();
        await page.click('#workflowDialog [data-op="dutySend"]');
        await until(page, () => /업무지시 보냄/.test(document.querySelector('#workflowDialog .wf-duty')?.textContent || ''));
        const sent = await card();
        const dutyId = [...fixtureData.keys()].find((k) => k.startsWith('orgs/demo-hq/duties/'))?.split('/').at(-1);
        const msg = fixtureData.get(`orgs/demo-hq/messages/duty_${dutyId}_${due10}`);
        await srv('a9-staff', { action: 'reply', id: `duty_${dutyId}_${due10}`, requestId: 'a9-r1', text: '이수했습니다', status: 'done' });
        await page.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'duties' } }));
        await until(page, () => /완료 1\/2/.test(document.querySelector('#workflowDialog .wf-duty')?.textContent || ''));
        const half = await card();
        await page.click('#workflowDialog [data-op="dutyNext"]');
        await until(page, () => /미전송/.test(document.querySelector('#workflowDialog .wf-duty')?.textContent || ''));
        const next = fixtureData.get(`orgs/demo-hq/duties/${dutyId}`).nextDue;
        token = 'hq';
        await page.evaluate(() => document.getElementById('workflowDialog')?.close());
        await openHq(page, 'sample-hq'); await wire();
        const pilotNav = await page.evaluate(() => !!document.querySelector('#hqView nav [data-op="duties"]'));
        await page.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'duties' } }));
        await until(page, () => /아직 열리지 않았습니다/.test(document.getElementById('workflowDialog')?.textContent || ''));
        const pilotText = await text(page, '#workflowDialog');
        return [
            ["A9 데모 본사엔 '교육·자격 기한' 메뉴 · 주기 기본은 2년", nav && cycle === '24', { nav, cycle }],
            ['A9 등록하면 카드에 남은 날(10일 남음)·미전송', /10일 남음/.test(saved) && /미전송/.test(saved), saved],
            ['A9 ★현장에 보내기 = 정해진 id 의 업무지시(기한 그대로·두 현장) → 카드에 보냄·완료 0/2', msg?.kind === 'task' && msg.due === due10 && Object.keys(msg.receipts).length === 2 && /완료 0\/2/.test(sent), { sent, msg: msg && { kind: msg.kind, due: msg.due } }],
            ['A9 현장이 완료하면 카드가 완료 1/2', /완료 1\/2/.test(half), half],
            ['A9 다음 회차로 → 기한이 2년 뒤 · 새 회차는 아직 안 보냄', next !== due10 && next.startsWith(String(Number(due10.slice(0, 4)) + 2)), next],
            ['A9 ★파일럿 본사는 메뉴 없음 · 억지로 열어도 서버가 막는다', !pilotNav && /아직 열리지 않았습니다/.test(pilotText), { pilotNav }],
        ];
    },
    // A10 데모 본사 계정(예시 데이터 모드 · 11-19) — 실제 로그인과 같은 길(state.hqDemo → onHqEnter). 서버 hqMessages 를 한 번도 안 부르고
    //   예시 공지·업무지시·회사 기준·교육 기한이 뜨며 확인이 된다 · 에이전트는 예시 일지를 보내 진짜 계산(weekly.js)으로 · 원문도 예시에서
    async A10(app) {
        const { page } = app;
        await page.exposeFunction('__weekly10', (start, logs, complaints) => buildWeekly({ start }, logs, complaints));
        await openHq(page, 'x', { demo: true }); await until(page, () => !!document.querySelector('#hqView nav'));
        await page.evaluate(async () => {
            window.__msgCalls = 0; window.__siteDataCalls = 0; window.__weeklyBody = null;
            const before = window.fetch;
            window.fetch = async (url, opt) => {
                const u = String((url && url.url) || url);
                if (/\/hqMessages$/.test(u)) { window.__msgCalls++; return new Response('{"error":"x"}', { status: 500 }); }
                if (/\/hqSiteData$/.test(u)) window.__siteDataCalls++;
                if (/\/hqWeekly$/.test(u)) {
                    const b = JSON.parse(opt.body); window.__weeklyBody = b;
                    const r = await window.__weekly10(b.start, b.demo?.logs || [], b.demo?.complaints || []);
                    return new Response(JSON.stringify({ aptId: b.aptId, ...r, truncated: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                return before(url, opt);
            };
            (await import('/js/store.js')).state.currentUserRole = 'hq'; window.__hq.renderHq();
        });
        const nav = await page.evaluate(() => ['agent', 'messages', 'standards', 'duties'].filter((k) => document.querySelector(`#hqView nav [data-hqtab="${k}"], #hqView nav [data-op="${k}"]`)));
        const dlg = () => text(page, '#workflowDialog');
        await page.click('#hqView nav [data-op="messages"]');
        await until(page, () => /12월 소방시설 자체점검/.test(document.getElementById('workflowDialog')?.textContent || ''));
        const list = await dlg();
        await page.click('#workflowDialog .wf-card-open[data-id="demo-task-fire"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-receipts'));
        const checks0 = await page.evaluate(() => document.querySelectorAll('#workflowDialog .wf-check').length);
        await page.click('#workflowDialog .wf-check');
        await until(page, () => document.querySelectorAll('#workflowDialog .wf-check').length === 0);
        await page.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'standards' } }));
        await until(page, () => /민원 처리 절차/.test(document.getElementById('workflowDialog')?.textContent || ''));
        const stds = await dlg();
        await page.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'duties' } }));
        await until(page, () => !!document.querySelector('#workflowDialog .wf-duty'));
        const duties = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-duty')].map((d) => d.textContent));
        await page.evaluate(() => document.getElementById('workflowDialog')?.close());
        await goAgent(page);
        await page.evaluate(() => window.__hq.hqAgentRun());
        await until(page, () => !!document.querySelector('#hqView .hqa-table'));
        const agent = await page.evaluate(() => ({ rows: document.querySelectorAll('#hqView .hqa-table tbody tr').length, body: window.__weeklyBody }));
        await page.evaluate(() => document.querySelector('#hqView [data-action="hqAgentSource"]')?.click());
        const source = await until(page, () => !!document.querySelector('#hqmDrawer[open]'), 4000);
        const calls = await page.evaluate(() => ({ msg: window.__msgCalls, siteData: window.__siteDataCalls }));
        await page.evaluate(() => document.getElementById('hqmDrawer')?.close?.());
        return [
            ['A10 데모 본사 계정 메뉴 = 에이전트 · 공지·업무지시 · 회사 기준 · 교육·자격 기한', nav.length === 4, nav],
            ['A10 예시 공지·업무지시 목록(기한 지남 포함) · 서버 hqMessages 호출 0', /동절기 배관 동파 예방 점검/.test(list) && /기한 지남/.test(list) && calls.msg === 0, { list: list.slice(0, 200), calls }],
            ['A10 완료한 현장에만 확인 단추(예시 1곳) → 누르면 사라진다', checks0 === 1, checks0],
            ['A10 회사 기준 = 예시 둘(업무일지 기준 2판 · 민원 처리 절차)', /현장 업무일지 작성 기준/.test(stds) && /민원 처리 절차/.test(stds), stds.slice(0, 200)],
            ['A10 교육·자격 기한 = 예시 둘 · 보낸 회차는 완료 3/8', duties.length === 2 && duties.some((d) => /완료 3\/8/.test(d)), duties],
            ['A10 ★에이전트 = 예시 일지를 보내(demo-0) 진짜 계산 · 업무표가 찬다', agent.body?.aptId === 'demo-0' && agent.body?.demo?.logs?.length > 0 && agent.rows > 0, { rows: agent.rows, apt: agent.body?.aptId, logs: agent.body?.demo?.logs?.length }],
            ['A10 원문은 예시 기록에서 연다(hqSiteData 호출 0)', source && calls.siteData === 0, { source, calls }],
        ];
    },
};

async function run(browser, mut) {
    const checks = [];
    let hit = true;
    for (const [name, fn] of Object.entries(TESTS)) {
        const app = await openFakeApp(browser, mut ? [mut[1], mut[2], mut[3]] : null);
        try {
            const got = await fn(app);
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
            const { checks } = await run(browser, null);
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
