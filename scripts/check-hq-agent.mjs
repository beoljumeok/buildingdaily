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
//   A13 긴급·보완 요청(12-06) — 서버: 긴급은 데모 본사 업무지시만 · 보완은 완료한 현장만(진행중으로·본사 확인 지움·사유는 본사 줄) · 화면: (긴급) 머리표·긴급 묶음 · 보완 요청 단추→사유→현장 상태 '보완 요청' · ★다시 완료하면 풀림
//   A14 받는 현장이 많을 때(12-06) — 찾기 칸 · 찾은 현장만 전체 선택 · 고른 수 · 찾기를 지워도 고른 것 유지 · 8곳 이하엔 찾기 칸 없음
//   A6 웹 테마(12-03 B안) — 남보라 위 막대 · 옅은 메뉴·흰 본문 · 보라 강조 하나 — 데모·QA 본사에만 · ★파일럿은 기본 그대로(실제 계산된 색으로 본다)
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
    ['테마를 안 켬', 'hq.js', "classList?.toggle('hq-theme-web', agentOn());", "classList?.toggle('hq-theme-web', false);", ['A6']],
    ['★테마가 파일럿에도 샘', 'hq.js', "classList?.toggle('hq-theme-web', agentOn());", "classList?.toggle('hq-theme-web', true);", ['A6']],
    ['회사 기준·기한 메뉴가 모든 본사에', 'hq.js', "state.currentUserRole === 'hq' && (v === 'messages' || agentOn());", "state.currentUserRole === 'hq' && (v === 'messages' || true);", ['A7', 'A9']],
    ['★본사 업무가 다시 팝업(페이지 자리에 안 붙임)', 'hq.js', "if (wfOn(view)) root.querySelector('.hqm-wf-slot')?.replaceWith(wfHost());", '', ['A7', 'A8', 'A9', 'A10']],
    ['요약을 안 부름', 'hq.js', '    if (task.result?.rows?.length) summarize(task);', '', ['A11']],
    ['★모델 답을 근거 검사 없이 그대로 실음', 'hq.js', 'task.summary = { lines: groundSummary(raw, items) };', 'task.summary = { lines: (JSON.parse(raw).lines || []).map((l) => ({ text: l.text, refs: (l.refs || []).map((n) => items[n - 1]).filter(Boolean) })) };', ['A11']],
    ['열람을 다시 글자로', 'workflow.js', '<td>${readMark(r)}</td>${req.map(', "<td>${r.readAt ? stamp(r.readAt) : '안 읽음'}</td>${req.map(", ['A10']],
    ['상세 오른쪽 세부 정보가 빠짐', 'workflow.js', '<aside class="wf-props" aria-label="세부 정보"><h3>세부 정보</h3>${facts(cells)}</aside>', '', ['A10']],
    ['다른 목록으로 가도 메뉴·머리가 그대로', 'workflow.js', "if (hqPage && ['messages', 'standards', 'duties'].includes(op)) hqPage.onView(op);", '', ['A10']],
    ['★새 판에 key 를 안 보냄(기준이 하나 더 생김)', 'workflow.js', "key: document.getElementById('wfKey')?.value || undefined,", '', ['A7']],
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
    ['★제출 부족을 안 셈(완료면 다 된 걸로)', 'workflow.js', "const short = (m, r) => m.kind === 'task' && r?.status === 'done' && missing(m, r).length > 0;", 'const short = () => false;', ['A12']],
    ['완료 시 제출 칸이 파일럿에도', 'workflow.js', '${canPreview ? row(', '${true ? row(', ['A12']],
    ['★긴급 머리표가 빠짐', 'workflow.js', "${m.urgent ? html`<span class=\"wf-tag is-urgent\">(긴급)</span> ` : ''}", '', ['A13']],
    ['★다시 완료해도 보완 중으로 셈', 'workflow.js', "!!r?.reviseAt && r?.status !== 'done';", "!!r?.reviseAt;", ['A13']],
    ['보완 요청이 현장을 안 보냄', 'workflow.js', "Object.assign(payload, { aptId: reviseFor,", "Object.assign(payload, { aptId: undefined,", ['A13']],
    ['★전체 선택이 가려진 현장까지 고름', 'workflow.js', "dialog.querySelectorAll('.wf-site:not([hidden]) [name=wfSite]')", "dialog.querySelectorAll('[name=wfSite]')", ['A14']],
    ['상세 표에 제출 열이 없음', 'workflow.js', "${req.map(k => html`<th>${k === 'log' ? '업무일지' : reqLabel(k)}</th>`)}", '', ['A12']],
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
        window.__calls = []; window.__hold = false; window.__gem = null;
        const before = window.fetch;
        window.fetch = async (url, opt) => {
            const m = String((url && url.url) || url).match(/\/(hqSites|hqSiteData|hqFile|hqWeekly|geminiText)$/);
            if (!m) return before(url, opt);
            const body = JSON.parse((opt && opt.body) || '{}');
            window.__calls.push({ fn: m[1], body });
            const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });
            // 주간 취합 요약(AI) — 실제 모델 대신 검사가 정한 답(window.__gem). 기본은 빈 요약
            if (m[1] === 'geminiText') return json((window.__gem || {}).body || { text: '{"lines":[]}' }, (window.__gem || {}).status || 200);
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
        // QA 12-01 §5 — 위 '조회할 현장'으로 두 번째 현장을 고르면 그 현장으로 보고서를 만든다(전체 현장으로 돌아가 첫 현장으로 만들었다)
        const pick = await page.evaluate(() => { const sel = document.querySelector('#hqView select[data-hq-field="site"]'); sel.value = 'apt-b'; sel.dispatchEvent(new Event('change', { bubbles: true }));
            return { menu: window.__hq.currentHqMenu(), shown: document.querySelector('#hqView select[data-hq-field="site"]').value, ask: document.querySelectorAll('#hqView select[data-hq-field="site"], #hqView select[data-hq-field="agentSite"]').length === 1 ? 'apt-b' : 'two-site-selects' }; });
        await page.evaluate(() => window.__hq.hqAgentRun());
        await until(page, () => !!document.querySelector('#hqView .hqa-table'));
        await page.waitForTimeout(300);
        const r = await page.evaluate(() => ({ xss: window.__xss, img: !!document.querySelector('#hqView .hqa-result img[src="x"]'), shown: (document.querySelector('#hqView .hqa-table') || {}).textContent || '' }));
        const asked = await page.evaluate(() => window.__calls.filter((c) => c.fn === 'hqWeekly').map((c) => c.body.aptId));
        return [['A3 ★원문 글자는 글자로 — 실행되지 않고 보인다', r.xss === undefined && !r.img && r.shown.includes('<img src=x'), r],
            ['A3 위 조회할 현장으로 고른 현장으로 주간보고를 만든다(QA 12-01 §5)', pick.menu === 'agent' && pick.shown === 'apt-b' && pick.ask === 'apt-b' && asked.at(-1) === 'apt-b', { pick, asked }]];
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
            return { theme: document.getElementById('hqScreen').classList.contains('hq-theme-web'),
                navBg: nav ? getComputedStyle(nav).backgroundColor : '', navText: nav ? getComputedStyle(nav).color : '', navBox: nav ? getComputedStyle(nav, '::before').backgroundColor : '',
                run: (() => { const b = document.querySelector('#hqView .hqa-run'); return b ? getComputedStyle(b).backgroundColor : ''; })(),
                runText: (() => { const b = document.querySelector('#hqView .hqa-run'); return b ? getComputedStyle(b).color : ''; })(),
                side: (() => { const sb = document.querySelector('#hqView .hqm-sidebar'); return sb ? getComputedStyle(sb).backgroundColor : ''; })(),
                sideText: (() => { const sb = document.querySelector('#hqView .hqm-sidebar'); return sb ? getComputedStyle(sb).color : ''; })(),
                canvas: getComputedStyle(document.getElementById('hqScreen')).backgroundColor,
                bar: (() => { const b = document.querySelector('#hqView .hqm-appbar'); return b ? getComputedStyle(b).display + ' ' + getComputedStyle(b).backgroundColor : 'none'; })() };
        });
        await openHq(page, 'demo-hq'); await goAgent(page);
        const demo = await colors();
        await openHq(page, 'sample-hq');
        const pilot = await colors();
        return [
            // 12-06 C안(본사_디자인_기준.md) — 다우 4.0 tint: 위 막대·레일 아주 옅은 보라 · 레일 활성 = 아이콘 상자만 보라 + 이름 보라 · 본문 흰색
            ['A6 데모 본사: 옅은 보라 위 막대(#F7F6FE) · 레일 활성 = 바탕 없이 아이콘 상자 보라(#5B47E0)·이름 #3D2DB8 · 만들기 버튼 = 보라·흰 글자(강조 한 색)', demo.theme && demo.bar === 'flex rgb(247, 246, 254)' && demo.navBg === 'rgba(0, 0, 0, 0)' && demo.navBox === 'rgb(91, 71, 224)' && demo.navText === 'rgb(61, 45, 184)' && demo.run === 'rgb(91, 71, 224)' && demo.runText === 'rgb(255, 255, 255)', demo],
            ['A6 ★아이콘 레일 = 위 막대와 같은 옅은 보라 #F7F6FE · 본문 바탕 흰색(C안 골조)', demo.side === 'rgb(247, 246, 254)' && demo.canvas === 'rgb(255, 255, 255)', demo],
            ['A6 ★파일럿(sample-hq)은 테마가 안 켜지고 위 막대도 없이 기본 파랑 그대로(활성 메뉴 #eef3fe) · 에이전트 화면도 안 남는다', !pilot.theme && pilot.bar === 'none' && pilot.navBg === 'rgb(238, 243, 254)' && pilot.side === 'rgb(255, 255, 255)' && !pilot.run, pilot],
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
        const nav = await page.evaluate(() => !!document.querySelector('#hqView nav [data-hqtab="standards"]'));
        await page.click('#hqView nav [data-hqtab="standards"]');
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
        const pilotNav = await page.evaluate(() => !!document.querySelector('#hqView nav [data-hqtab="standards"]'));
        await page.evaluate(() => window.__hq.hqNavigate({ dataset: { hqtab: 'standards' } }));
        const forced = await page.evaluate(() => !!document.querySelector('#hqView #workflowDialog') || /회사 기준/.test(document.querySelector('#hqView h1')?.textContent || ''));
        const pilotPublish = (await page.evaluate(() => window.__hqMsg({ action: 'standards' }))).body?.canPublish;
        return [
            ["A7 데모 본사엔 '회사 기준' 메뉴", nav, nav],
            ['A7 새 기준 = 종류 회사 기준 · 기한 칸 없음 · 현장 전부 골라 둠', form.kind === 'standard' && !form.due && form.checked.length === 2 && form.checked.every(Boolean), form],
            ['A7 올린 뒤 상세: 회사 기준 · 현장별 열람만(처리 상태 칸 없음) · 제목 글자는 글자로', first.meta.includes('회사 기준') && first.head.join() === '현장,열람' && first.title.includes('<img') && !first.xss, first],
            ['A7 목록: 1판 · 최근 판 열람 0/2', /1판 · 최근 판 열람 0\/2/.test(listed), listed],
            ['A7 ★새 판 = 제목 그대로 · 같은 key → 기준은 하나, 2판', prefilled.title.includes('복무 규정') && !!prefilled.key && after.length === 1 && /2판 ·/.test(after[0]), { prefilled, after }],
            ['A7 ★파일럿(sample-hq)은 메뉴 없음 · 억지로 가도 페이지가 안 열림 · 서버도 올리기 권한 없음(canPublish false)', !pilotNav && !forced && pilotPublish === false, { pilotNav, forced, pilotPublish }],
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
        await page.click('#hqView nav [data-hqtab="messages"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-list tbody tr'));
        const listed = await text(page, '#workflowDialog .wf-list tbody tr');
        await page.click('#workflowDialog .wf-card-open');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-receipts'));
        const head = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-receipts th')].map((t) => t.textContent));
        const before = await rows();
        const btns = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-check')].map((b) => b.dataset.aptId));
        await page.click('#workflowDialog .wf-check');
        // 확인 뒤 상세를 다시 읽는다 — 중간의 '불러오는 중'(표 없음)을 결과로 읽지 않게, 표가 다시 그려질 때까지
        await until(page, () => !!document.querySelector('#workflowDialog .wf-receipts') && !document.querySelector('#workflowDialog .wf-check'));
        const after = await rows();
        const saved = fixtureData.get('orgs/demo-hq/messages/a8-task').receipts;
        token = 'hq';
        await page.evaluate(() => document.getElementById('workflowDialog')?.close());
        await openHq(page, 'sample-hq'); await wire();
        await page.evaluate(() => window.__hq.hqNavigate({ dataset: { hqtab: 'messages' } }));
        await until(page, () => !!document.querySelector('#workflowDialog .wf-list tbody tr'));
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
        const nav = await page.evaluate(() => !!document.querySelector('#hqView nav [data-hqtab="duties"]'));
        await page.click('#hqView nav [data-hqtab="duties"]');
        await until(page, () => /등록한 기한 없음/.test(document.getElementById('workflowDialog')?.textContent || ''));
        await page.click('#workflowDialog [data-op="dutyEdit"]');
        await page.fill('#wfDutyTitle', '소방안전관리자 실무교육'); await page.fill('#wfDutyDue', due10);
        const cycle = await page.evaluate(() => document.querySelector('input[name=wfDutyCycle]:checked')?.value);
        await page.click('#workflowDialog [data-op="dutySave"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-duty'));
        const saved = await card();
        await page.click('#workflowDialog [data-op="dutySend"]');
        await until(page, () => /완료 0\/2/.test(document.querySelector('#workflowDialog .wf-duty')?.textContent || ''));   // 보낸 기한 = 진행 수가 붙는다(11-19 '업무지시 보냄' 글 뺌)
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
        const pilotNav = await page.evaluate(() => !!document.querySelector('#hqView nav [data-hqtab="duties"]'));
        await page.evaluate(() => window.__hq.hqNavigate({ dataset: { hqtab: 'duties' } }));
        const forced = await page.evaluate(() => !!document.querySelector('#hqView #workflowDialog') || /교육·자격 기한/.test(document.querySelector('#hqView h1')?.textContent || ''));
        const pilotRes = await page.evaluate(() => window.__hqMsg9({ action: 'duties' }));
        return [
            ["A9 데모 본사엔 '교육·자격 기한' 메뉴 · 주기 기본은 2년", nav && cycle === '24', { nav, cycle }],
            ['A9 등록하면 카드에 남은 날(10일 남음)·미전송', /10일 남음/.test(saved) && /미전송/.test(saved), saved],
            ['A9 ★현장에 보내기 = 정해진 id 의 업무지시(기한 그대로·두 현장) → 카드에 보냄·완료 0/2', msg?.kind === 'task' && msg.due === due10 && Object.keys(msg.receipts).length === 2 && /완료 0\/2/.test(sent), { sent, msg: msg && { kind: msg.kind, due: msg.due } }],
            ['A9 현장이 완료하면 카드가 완료 1/2', /완료 1\/2/.test(half), half],
            ['A9 다음 회차로 → 기한이 2년 뒤 · 새 회차는 아직 안 보냄', next !== due10 && next.startsWith(String(Number(due10.slice(0, 4)) + 2)), next],
            ['A9 ★파일럿 본사는 메뉴 없음 · 억지로 가도 페이지가 안 열림 · 서버도 403', !pilotNav && !forced && pilotRes.code === 403, { pilotNav, forced, code: pilotRes.code }],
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
        await page.click('#hqView nav [data-hqtab="messages"]');
        await until(page, () => /12월 소방시설 자체점검/.test(document.getElementById('workflowDialog')?.textContent || ''));
        const list = await dlg();
        await page.click('#workflowDialog .wf-card-open[data-id="demo-task-fire"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-receipts'));
        const checks0 = await page.evaluate(() => document.querySelectorAll('#workflowDialog .wf-check').length);
        const layout = await page.evaluate(() => ({ chip: document.querySelector('#workflowDialog .wf-meta-line .wf-badge')?.textContent || '', meta: document.querySelector('#workflowDialog .wf-meta-line .wf-meta')?.textContent || '', props: document.querySelector('#workflowDialog .wf-detail > .wf-props')?.textContent || '', reads: [...document.querySelectorAll('#workflowDialog .wf-receipts tbody .wf-read')].map((e) => e.getAttribute('aria-label')), readText: [...document.querySelectorAll('#workflowDialog .wf-receipts tbody td:nth-child(3)')].map((td) => td.textContent.trim()).join('') }));
        await page.click('#workflowDialog .wf-check');
        await until(page, () => document.querySelectorAll('#workflowDialog .wf-check').length === 0);
        await page.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'standards' } }));
        await until(page, () => /민원 처리 절차/.test(document.getElementById('workflowDialog')?.textContent || ''));
        const stds = await dlg();
        const stdPage = await page.evaluate(() => ({ inPage: !!document.querySelector('#hqView #workflowDialog'), title: document.querySelector('#hqView h1')?.textContent || '', current: document.querySelector('#hqView nav [aria-current="page"]')?.dataset.hqtab }));
        const desktopViewport = page.viewportSize();
        await page.setViewportSize({ width: 390, height: 844 });
        const mobileStandards = await page.locator('#workflowDialog').evaluate(el => ({
            height: el.getBoundingClientRect().height, contentHeight: el.firstElementChild.getBoundingClientRect().height,
            heading: document.getElementById(el.getAttribute('aria-labelledby'))?.textContent,
        }));
        await page.setViewportSize(desktopViewport);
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
            // 12-03 골조 ③ — 묶음 탭 + 표. 기한 지난 지시가 표 첫 줄(옛 '기한 지난 업무지시' 묶음 제목 대신)
            ['A10 예시 공지·업무지시 목록(묶음 탭 · 기한 지난 지시가 첫 줄) · 서버 hqMessages 호출 0', /기한 지남 1/.test(list) && /\d곳 기한 지남/.test(list) && list.includes('동절기 배관 동파 예방 점검') && list.indexOf('동절기 배관 동파 예방 점검') < list.indexOf('소방안전관리자 실무교육') && calls.msg === 0, { list: list.slice(0, 200), calls }],
            ['A10 완료한 현장에만 확인 단추(예시 1곳) → 누르면 사라진다', checks0 === 1, checks0],
            ['A10 상세(웹 시안 p110) — 제목 아래 상태 칩 하나·보낸 날·대상 수 · 오른쪽 세부 정보(기한·완료·기한 지남)', layout.chip === '진행중' && /보냄 · 대상 8곳/.test(layout.meta) && ['세부 정보', '기한', '완료', '기한 지남'].every((t) => layout.props.includes(t)), layout],
            ['A10 열람 = 글자 대신 표시(사용자 11-19) — 8곳 모두 표시 · 읽음·안 읽음은 aria-label 로 · 칸에 글자 없음', layout.reads.length === 8 && layout.reads.filter((x) => x === '안 읽음').length === 3 && layout.reads.some((x) => /읽음$/.test(x) && x !== '안 읽음') && layout.readText === '', { reads: layout.reads, readText: layout.readText }],
            ['A10 ★본사 업무는 본사 화면 안 페이지(팝업 아님) — 다른 목록으로 가면 메뉴·제목도 따라간다', stdPage.inPage && stdPage.title === '회사 기준' && stdPage.current === 'standards', stdPage],
            ['A10 회사 기준 = 예시 둘(업무일지 기준 2판 · 민원 처리 절차)', /현장 업무일지 작성 기준/.test(stds) && /민원 처리 절차/.test(stds), stds.slice(0, 200)],
            ['A10 모바일 회사 기준 목록 높이는 내용에 맞고 페이지 제목으로 읽힌다', mobileStandards.height <= mobileStandards.contentHeight + 3 && mobileStandards.heading === '회사 기준', mobileStandards],
            ['A10 교육·자격 기한 = 예시 둘 · 보낸 회차는 완료 3/8', duties.length === 2 && duties.some((d) => /완료 3\/8/.test(d)), duties],
            ['A10 ★에이전트 = 예시 일지를 보내(demo-0) 진짜 계산 · 업무표가 찬다', agent.body?.aptId === 'demo-0' && agent.body?.demo?.logs?.length > 0 && agent.rows > 0, { rows: agent.rows, apt: agent.body?.aptId, logs: agent.body?.demo?.logs?.length }],
            ['A10 원문은 예시 기록에서 연다(hqSiteData 호출 0)', source && calls.siteData === 0, { source, calls }],
        ];
    },
    // A11 이번 주 핵심(AI 요약 · 11-19) — 근거 있고 원문 숫자만 쓴 줄만 · 번호 = 원문 · AI 가 실패해도 업무표는 그대로
    async A11(app) {
        const { page } = app;
        await openHq(page, 'demo-hq'); await goAgent(page);
        await page.evaluate(() => { window.__gem = { body: { text: JSON.stringify({ lines: [
            { text: '1층 화장실 급수관 누수 · 업체 호출함', refs: [1] },
            { text: '1층 누수 견적 30만원 받음', refs: [1] },
            { text: '순찰 이상 없음', refs: [] },
        ] }) } }; window.__hq.hqAgentRun(); });
        await until(page, () => !!document.querySelector('#hqView .hqa-summary li'));
        const s = await page.evaluate(() => { const call = window.__calls.find((c) => c.fn === 'geminiText') || {};
            return { lines: [...document.querySelectorAll('#hqView .hqa-summary li > span:first-child')].map((x) => x.textContent), refs: [...document.querySelectorAll('#hqView .hqa-summary .hqa-ref')].map((b) => b.dataset.kind + ':' + b.dataset.id),
                prompt: call.body?.prompt || '', json: call.body?.json, above: !!document.querySelector('#hqView .hqa-summary ~ .hqm-table-wrap .hqa-table') }; });
        await page.evaluate(() => document.querySelector('#hqView .hqa-summary .hqa-ref').click());
        const opened = await until(page, () => document.getElementById('hqmDrawer')?.open);
        const title = await text(page, '#hqmDrawerTitle');
        await page.evaluate(() => document.getElementById('hqmDrawer')?.close?.());
        await page.evaluate(() => { window.__gem = { status: 500, body: { error: 'AI 처리에 실패했습니다.' } }; window.__hq.hqAgentRun(); });
        await until(page, () => /요약을 만들지 못했습니다/.test(document.querySelector('#hqView .hqa-summary')?.textContent || ''));
        const failed = await page.evaluate(() => ({ summary: document.querySelector('#hqView .hqa-summary')?.textContent || '', table: !!document.querySelector('#hqView .hqa-table') }));
        return [
            ['A11 이번 주 핵심 — 근거 있고 원문 숫자만 쓴 줄만 싣는다(지어낸 30만원·근거 없는 줄 버림) · 업무표 위', s.lines.join('|') === '1층 화장실 급수관 누수 · 업체 호출함' && s.above, s],
            ['A11 프롬프트 = 번호 붙은 근거 · 지어내지 말 것 · JSON', /\[1\] /.test(s.prompt) && s.prompt.includes('새로 지어내지 않는다') && s.json === true, s.prompt.slice(0, 160)],
            ['A11 근거 번호를 누르면 그 원문(11/09 업무일지)', s.refs.join() === 'logs:l-1109' && opened && title.includes('2026.11.09 업무일지'), { refs: s.refs, title }],
            ['A11 AI 가 실패해도 업무표는 그대로 · 요약 칸에 실패 문구', failed.table && failed.summary.includes('AI 처리에 실패했습니다'), failed],
        ];
    },
    // A12 업무지시 '완료 시 제출'(12-03 골조) — 서버 messages.js 실제 코드 + 본사 화면
    async A12(app) {
        const { page } = app;
        for (const k of [...fixtureData.keys()]) if (/^orgs\/(demo-hq|org-a)\/messages\/a12|^hqInbox\/apt-/.test(k)) fixtureData.delete(k);
        fixtureData.set('orgs/demo-hq/buildings/apt-a', { name: '예시빌딩' }); fixtureData.set('orgs/demo-hq/buildings/apt-b', { name: '예시빌딩' });
        fixtureData.set('apartments/apt-a/workLogs/a12-log', { date: '2026-12-03', content: '- 지하 소화전 보온재 확인\n- 주차장 배수구 청소', workPhotos: ['u1', 'u2'] });
        fixtureTokens['a12-a'] = { uid: 'a12-a', role: 'staff', aptId: 'apt-a' }; fixtureTokens['a12-b'] = { uid: 'a12-b', role: 'staff', aptId: 'apt-b' };
        const srv = async (token, body) => {
            const out = { code: 200, headers: {}, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } };
            await msgHandlers.hqMessages({ method: 'POST', headers: { authorization: 'Bearer ' + token, origin: 'http://localhost:5599' }, body }, out);
            return out;
        };
        const base = { action: 'create', kind: 'task', title: '동파 점검', body: '확인 후 회신', aptIds: ['apt-a', 'apt-b'] };
        const pilot = await srv('hq', { ...base, requestId: 'a12-pilot', aptIds: ['site-a'], require: ['photo'] });
        const bad = await srv('hqDemo', { ...base, requestId: 'a12-bad', require: ['form'] });
        const notice = await srv('hqDemo', { ...base, requestId: 'a12-notice', kind: 'notice', require: ['photo'] });
        const ok = await srv('hqDemo', { ...base, requestId: 'a12-task', require: ['log', 'photo'] });
        const lineBad = await srv('a12-a', { action: 'reply', id: 'a12-task', requestId: 'a12-rx', text: '완료', status: 'done', links: [{ collection: 'workLogs', id: 'a12-log', line: 5 }] });
        // 같은 일지의 두 줄 — 사진은 일지째 한 번(2장)
        await srv('a12-a', { action: 'reply', id: 'a12-task', requestId: 'a12-r1', text: '완료', status: 'done', links: [{ collection: 'workLogs', id: 'a12-log', line: 1 }, { collection: 'workLogs', id: 'a12-log', line: 0 }] });
        await srv('a12-b', { action: 'reply', id: 'a12-task', requestId: 'a12-r2', text: '했어요', status: 'done' });
        const linked = await srv('hqDemo', { action: 'linked', id: 'a12-task', replyId: 'a12-r1', linkIndex: 1 });
        const saved = fixtureData.get('orgs/demo-hq/messages/a12-task');
        // 옛 모양: 완료 시 제출 없는 지시 · link 하나 — 예전 그대로(evidence 안 쌓임 · link 저장)
        await srv('hqDemo', { ...base, requestId: 'a12-old' });
        await srv('a12-a', { action: 'reply', id: 'a12-old', requestId: 'a12-r3', text: '완료', status: 'done', link: { collection: 'workLogs', id: 'a12-log' } });
        const old = fixtureData.get('orgs/demo-hq/messages/a12-old');
        let token = 'hqDemo';
        await page.exposeFunction('__hqMsg12', async (body) => { const o = await srv(token, body); return { code: o.code, body: o.body }; });
        await openHq(page, 'demo-hq');
        await page.evaluate(async () => {
            const before = window.fetch;
            window.fetch = async (url, opt) => {
                if (!/\/hqMessages$/.test(String((url && url.url) || url))) return before(url, opt);
                const r = await window.__hqMsg12(JSON.parse((opt && opt.body) || '{}'));
                return new Response(JSON.stringify(r.body), { status: r.code, headers: { 'Content-Type': 'application/json' } });
            };
            (await import('/js/store.js')).state.currentUserRole = 'hq'; window.__hq.renderHq();
        });
        await page.click('#hqView nav [data-hqtab="messages"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-list tbody tr'));
        const tabs = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-tabs button')].map((b) => b.textContent.replace(/\s+/g, ' ').trim()));
        await page.click('#workflowDialog [data-op="folder"][data-folder="short"]');
        const shortRows = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-list tbody tr')].map((tr) => tr.children[1].textContent.trim()));
        await page.click('#workflowDialog .wf-card-open[data-id="a12-task"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-receipts'));
        const rows = () => page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-receipts tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim())));
        const head = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-receipts th')].map((t) => t.textContent));
        const all = await rows();
        await page.click('#workflowDialog [data-op="rows"][data-rows="short"]');
        const onlyShort = await rows();
        await page.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'compose' } }));
        await until(page, () => !!document.querySelector('#workflowDialog .wf-form'));
        const form = await page.evaluate(() => ({ th: [...document.querySelectorAll('#workflowDialog .wf-form th')].map((t) => t.textContent.replace(/\s+/g, ' ').trim()), req: [...document.querySelectorAll('[name=wfRequire]')].map((n) => n.value), kind: document.querySelector('input[name=wfKind]:checked')?.value }));
        token = 'hq';
        await page.evaluate(() => document.getElementById('workflowDialog')?.close());
        await openHq(page, 'sample-hq');
        await page.evaluate(() => window.__hq.hqNavigate({ dataset: { hqtab: 'messages' } }));
        await until(page, () => /공지·업무지시/.test(document.getElementById('workflowDialog')?.textContent || ''));
        await page.evaluate(async () => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'compose' } }));
        await until(page, () => !!document.querySelector('#workflowDialog .wf-form'));
        const pilotForm = await page.evaluate(() => ({ req: document.querySelectorAll('[name=wfRequire]').length, tabs: [...document.querySelectorAll('#workflowDialog .wf-tabs button')].length }));
        return [
            ['A12 서버: 파일럿 본사·공지·모르는 항목은 완료 시 제출을 못 둔다(400) · 데모 본사 업무지시는 저장(순서 정리)', pilot.code === 400 && bad.code === 400 && notice.code === 400 && ok.code === 200 && saved.require.join() === 'photo,log', { pilot: pilot.code, bad: bad.code, notice: notice.code, ok: ok.code, req: saved?.require }],
            ['A12 서버: 없는 일지 줄은 거절 · 고른 줄 글자를 서버가 문서에서 읽어 저장 · 사진은 일지째 한 번', lineBad.code === 400 && saved.replies[0].links.map((l) => l.text).join('|') === '주차장 배수구 청소|지하 소화전 보온재 확인'
                && JSON.stringify(saved.receipts['apt-a'].evidence) === '{"photo":2,"log":2,"approval":0}' && JSON.stringify(saved.receipts['apt-b'].evidence) === '{"photo":0,"log":0,"approval":0}', { lineBad: lineBad.code, links: saved.replies[0].links, ev: saved.receipts }],
            ['A12 서버: 두 번째 연결을 열면 그 줄 번호(0)', linked.code === 200 && linked.body.record.line === 0, linked.body],
            ['A12 ★옛 모양(완료 시 제출 없음 · link 하나)은 예전 그대로', !old.require && !old.receipts['apt-a'].evidence && old.replies[0].link?.id === 'a12-log' && !('line' in old.replies[0].link), old.replies[0]],
            ['A12 목록: 묶음 탭에 제출 부족 1 · 누르면 그 지시만', tabs.some((t) => t === '제출 부족 1') && shortRows.join() === '동파 점검', { tabs, shortRows }],
            ["A12 상세: 사진·업무일지 열 · 예시빌딩 '없음 (제출 부족)'이 완료 중 위 · 제출 부족 탭은 그 현장만", head.join() === '현장,상태,열람,사진,업무일지,마지막 소식,본사 확인' && all[0][0] === '예시빌딩' && /제출 부족/.test(all[0][3])
                && all[1][3] === '2장' && all[1][4] === '2줄' && onlyShort.length === 1 && onlyShort[0][0] === '예시빌딩', { head, all, onlyShort }],
            ['A12 작성 = 이름 칸 표(구분·제목·현장·처리 기한·긴급·완료 시 제출·파일 첨부·내용) · 기본 업무지시', form.th.join('|') === '구분|제목|현장|처리 기한|긴급|완료 시 제출|파일 첨부|내용' && form.req.join() === 'photo,log,approval' && form.kind === 'task', form],
            ["A12 ★파일럿 본사엔 '완료 시 제출' 칸이 없다(서버 canPreview)", pilotForm.req === 0, pilotForm],
        ];
    },
    // A13 긴급·보완 요청(12-06 · 대표가 받는 메일의 '(긴급)'·'(수정)' 재안내) — 서버 messages.js 실제 코드 + 본사 화면
    async A13(app) {
        const { page } = app;
        for (const k of [...fixtureData.keys()]) if (/^orgs\/(demo-hq|org-a)\/messages\/a13|^hqInbox\/apt-/.test(k)) fixtureData.delete(k);
        fixtureData.set('orgs/demo-hq/buildings/apt-a', { name: '예시빌딩' }); fixtureData.set('orgs/demo-hq/buildings/apt-b', { name: '예시빌딩' });
        fixtureTokens['a13-a'] = { uid: 'a13-a', role: 'staff', aptId: 'apt-a' }; fixtureTokens['a13-b'] = { uid: 'a13-b', role: 'staff', aptId: 'apt-b' };
        const srv = async (token, body) => {
            const out = { code: 200, headers: {}, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } };
            await msgHandlers.hqMessages({ method: 'POST', headers: { authorization: 'Bearer ' + token, origin: 'http://localhost:5599' }, body }, out);
            return out;
        };
        const base = { action: 'create', kind: 'task', title: '소화기 점검표 제출', body: '■ 처리 내용\n- 층별 소화기 압력 확인', aptIds: ['apt-a', 'apt-b'] };
        const pilot = await srv('hq', { ...base, requestId: 'a13-pilot', aptIds: ['site-a'], urgent: true });
        const notice = await srv('hqDemo', { ...base, requestId: 'a13-notice', kind: 'notice', urgent: true });
        const odd = await srv('hqDemo', { ...base, requestId: 'a13-odd', urgent: 'yes' });
        const ok = await srv('hqDemo', { ...base, requestId: 'a13-task', urgent: true });
        const early = await srv('hqDemo', { action: 'revise', id: 'a13-task', aptId: 'apt-a', requestId: 'a13-v0', text: '사진 없음' });
        const siteNo = await srv('a13-a', { action: 'revise', id: 'a13-task', aptId: 'apt-a', requestId: 'a13-v9', text: 'x' });
        await srv('a13-a', { action: 'reply', id: 'a13-task', requestId: 'a13-r1', text: '완료', status: 'done' });
        await srv('a13-b', { action: 'reply', id: 'a13-task', requestId: 'a13-r2', text: '완료', status: 'done' });
        await srv('hqDemo', { action: 'check', id: 'a13-task', aptId: 'apt-a' });
        const v1 = await srv('hqDemo', { action: 'revise', id: 'a13-task', aptId: 'apt-a', requestId: 'a13-v1', text: '점검표 사진 없음 — 첨부 바람' });
        const again = await srv('hqDemo', { action: 'revise', id: 'a13-task', aptId: 'apt-a', requestId: 'a13-v1', text: '점검표 사진 없음 — 첨부 바람' });
        const checkAfter = await srv('hqDemo', { action: 'check', id: 'a13-task', aptId: 'apt-a' });
        // 예시빌딩는 보완 요청 → 다시 완료(풀린 경우)
        await srv('hqDemo', { action: 'revise', id: 'a13-task', aptId: 'apt-b', requestId: 'a13-v2', text: '서명 누락' });
        await srv('a13-b', { action: 'reply', id: 'a13-task', requestId: 'a13-r3', text: '서명 넣어 다시 올림', status: 'done' });
        const saved = fixtureData.get('orgs/demo-hq/messages/a13-task');
        const siteA = (await srv('a13-a', { action: 'detail', id: 'a13-task' })).body?.message, siteB = (await srv('a13-b', { action: 'detail', id: 'a13-task' })).body?.message;
        const ra = saved.receipts['apt-a'];
        await page.exposeFunction('__hqMsg13', async (body) => { const o = await srv('hqDemo', body); return { code: o.code, body: o.body }; });
        await openHq(page, 'demo-hq');
        await page.evaluate(async () => {
            const before = window.fetch;
            window.fetch = async (url, opt) => {
                if (!/\/hqMessages$/.test(String((url && url.url) || url))) return before(url, opt);
                const r = await window.__hqMsg13(JSON.parse((opt && opt.body) || '{}'));
                return new Response(JSON.stringify(r.body), { status: r.code, headers: { 'Content-Type': 'application/json' } });
            };
            (await import('/js/store.js')).state.currentUserRole = 'hq'; window.__hq.renderHq();
        });
        await page.click('#hqView nav [data-hqtab="messages"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-list tbody tr'));
        const titles = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-list tbody tr')].map((tr) => tr.children[1].textContent.replace(/\s+/g, ' ').trim()));
        const progress = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-list tbody tr')].find((tr) => /소화기/.test(tr.textContent))?.children[3].textContent.replace(/\s+/g, ' ').trim());
        await page.click('#workflowDialog [data-op="folder"][data-folder="urgent"]');
        const urgentRows = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-list tbody tr')].map((tr) => tr.children[1].textContent.replace(/\s+/g, ' ').trim()));
        await page.click('#workflowDialog .wf-card-open[data-id="a13-task"]');
        await until(page, () => !!document.querySelector('#workflowDialog .wf-receipts'));
        const rowsOf = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#workflowDialog .wf-receipts tbody tr')].map((tr) => [tr.children[0].textContent.trim(), tr.children[1].textContent.trim()])));
        const before = await rowsOf();
        const log = await page.evaluate(() => document.querySelector('#workflowDialog .wf-log')?.textContent.replace(/\s+/g, ' ') || '');
        const title = await page.evaluate(() => document.getElementById('workflowTitle')?.textContent.replace(/\s+/g, ' ').trim());
        // 다시 완료된 예시빌딩에 보완 요청 → 사유 → 보내기
        await page.click('#workflowDialog [data-op="reviseAsk"][data-apt-id="apt-b"]');
        await page.fill('#wfReviseText', '서명 날짜 빠짐');
        await page.click('#workflowDialog [data-op="revise"]');
        await until(page, () => /서명 날짜 빠짐/.test(document.querySelector('#workflowDialog .wf-log')?.textContent || ''));
        const after = await rowsOf();
        const saved2 = fixtureData.get('orgs/demo-hq/messages/a13-task');
        return [
            ['A13 서버: 긴급은 파일럿 본사·공지·불린 아닌 값이면 400 · 데모 본사 업무지시는 저장', pilot.code === 400 && notice.code === 400 && odd.code === 400 && ok.code === 200 && saved.urgent === true && siteA?.urgent === true, { pilot: pilot.code, notice: notice.code, odd: odd.code, ok: ok.code }],
            ['A13 서버: 완료 전 보완 요청 409 · 현장은 못 부름 403', early.code === 409 && siteNo.code === 403, { early: early.code, siteNo: siteNo.code }],
            ['A13 서버: 보완 요청 = 진행중 · 본사 확인 지움 · 시각 · 사유는 본사 줄 하나(두 번 눌러도) · 그 뒤 확인은 409', v1.code === 200 && again.code === 200 && ra.status === 'progress' && !ra.checkedAt && !!ra.reviseAt
                && saved.replies.filter((r) => r.id === 'a13-v1').length === 1 && saved.replies.find((r) => r.id === 'a13-v1').by === 'hq' && checkAfter.code === 409, { ra, v1: v1.code, again: again.code, checkAfter: checkAfter.code }],
            ['A13 서버: 현장 상세엔 제 현장 사유만(예시빌딩 ↔ 예시빌딩 섞이지 않음)', siteA.replies.some((r) => r.text.startsWith('점검표 사진')) && !siteB.replies.some((r) => r.text.startsWith('점검표 사진')) && !!siteA.receipts['apt-a'].reviseAt, { a: siteA.replies.map((r) => r.text), b: siteB.replies.map((r) => r.text) }],
            ["A13 목록: 제목 앞 '(긴급)' · 긴급 묶음엔 그 지시 · ★진행 칸 '보완 요청 1'(다시 완료한 곳은 안 셈)", titles.some((t) => t === '(긴급) 소화기 점검표 제출') && urgentRows.includes('(긴급) 소화기 점검표 제출') && /보완 요청 1$/.test(progress || ''), { titles, urgentRows, progress }],
            ["A13 상세: 제목 '(긴급)' · 예시빌딩 '보완 요청' · ★다시 완료한 예시빌딩는 '완료' · 기록에 '본사 → 예시빌딩'", /^\(긴급\) 소화기 점검표 제출$/.test(title) && before['예시빌딩'] === '보완 요청' && before['예시빌딩'] === '완료' && log.includes('본사 → 예시빌딩'), { title, before, log: log.slice(0, 300) }],
            ['A13 화면: 보완 요청 단추 → 사유 → 그 현장만 보완 요청', after['예시빌딩'] === '보완 요청' && saved2.replies.at(-1).aptId === 'apt-b' && saved2.replies.at(-1).text === '서명 날짜 빠짐', { after, last: saved2.replies.at(-1) }],
        ];
    },
    async A14(app) {
        const { page } = app;
        await openHq(page, 'demo-hq');
        const compose = (n) => page.evaluate(async (n) => {
            const store = await import('/js/store.js'); store.state.currentUserRole = 'hq';
            store.state.hqSites = Array.from({ length: n }, (_, i) => ({ aptId: 'apt-' + i, name: (i % 3 ? '예시지구' : '가온') + ' 예시빌딩 ' + (i + 1) }));
            await (await import('/js/features/workflow.js')).workflowAction({ dataset: { op: 'compose' } });
        }, n);
        await compose(8);
        await until(page, () => !!document.querySelector('#workflowDialog .wf-form'));
        const few = await page.evaluate(() => ({ find: !!document.getElementById('wfSiteFind'), count: document.getElementById('wfSiteCount')?.textContent }));
        await compose(60);
        await until(page, () => !!document.getElementById('wfSiteFind'));
        await page.fill('#wfSiteFind', '가온');
        const shown = await page.evaluate(() => [...document.querySelectorAll('#workflowDialog .wf-sites .wf-site')].filter((l) => !l.hidden).length);
        await page.click('#workflowDialog [data-op="selectAll"]');
        await page.fill('#wfSiteFind', '');
        const after = await page.evaluate(() => ({ checked: [...document.querySelectorAll('[name=wfSite]:checked')].map((n) => n.closest('label').textContent.trim()), count: document.getElementById('wfSiteCount').textContent,
            box: (() => { const b = document.querySelector('#workflowDialog .wf-sites'); return [b.clientHeight, b.scrollHeight]; })() }));
        return [
            ['A14 8곳: 찾기 칸 없음 · 0 / 8곳 선택', !few.find && few.count === '0 / 8곳 선택', few],
            ['A14 60곳: 찾기 → 이름에 든 현장만 보임 · 전체 선택은 그 현장만 · 찾기를 지워도 그대로 · 20 / 60곳 선택 · 목록 높이 묶음(스크롤)', shown === 20 && after.checked.length === 20 && after.checked.every((t) => t.startsWith('가온')) && after.count === '20 / 60곳 선택' && after.box[0] < after.box[1], { shown, after }],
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
