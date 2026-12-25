// HQ reads only through its authenticated API; site-manager screens are untouched.
import { state } from '../store.js';
import { html } from '../utils/dom.js';
import { fetchHqSites, fetchHqSiteData, fetchHqFile, fetchHqRecordFile, fetchHqWeekly, fetchHqForecast, fetchHqMarket } from '../api/hq.js';
import { DEMO_ORG, demoSites, demoSiteData, todayISO as demoToday } from './hq-demo.js';
import { classifySummary, isLogDay, STALE_COMPLAINT_DAYS } from './hqJudge.js';
import { approvalStatus } from './approvalStatus.js';
import { renderTableHtml } from './documentBlocks.js';
import { buildOfficialDocHtml } from './docs.js';
import { buildExpenseDocHtml } from './expenses.js';
import { buildNoticeHtml } from './notice.js';
import { weeklyEvidence, weeklyPrompt, groundSummary } from './weeklySummary.js';
import { MAX_HINTS, forecastItems, forecastPrompt, forecastView, marketItems, marketPrompt, marketView } from './agentReports.js';

Object.assign(state, { hqOrg: null, hqSites: [], hqToday: '', hqCurrent: null, hqTab: 'log', hqBusy: false, hqDemo: false });
let request = 0;
let cache = new Map();
let renderPending = false;
let lastScreen = '';
let view = 'overview', query = '', status = 'all', period = 'all', sort = 'priority', recordSort = 'newest', layout = 'table', page = 1;
let sortDirection = { overview: 1, complaint: 1, log: 1, approval: 1 };
const PAGE_SIZE = 10;
const LEVELS = { 위험: 0, 주의: 1, 정상: 2 };
const LABELS = { overview: '종합 현황', complaint: '민원', log: '업무일지', approval: '결재 현황' };
const KEYS = { log: 'logs', complaint: 'complaints', approval: 'approvals' };
// Lucide geometry (ISC), static markup, without a runtime/CDN dependency.
const ICONS = {
    overview: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
    complaint: '<path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5Z"/>',
    log: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8ZM14 2v6h6M8 13h8M8 17h8"/>',
    approval: '<path d="m9 12 2 2 4-4M12 3a3 3 0 0 1 3 3h4v16H5V6h4a3 3 0 0 1 3-3Z"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    left: '<path d="m15 18-6-6 6-6"/>', right: '<path d="m9 18 6-6-6-6"/>',
    close: '<path d="m18 6-12 12M6 6l12 12"/>', menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    refresh: '<path d="M3 11a9 9 0 0 1 15.5-6.5L21 7M21 3v4h-4M21 13a9 9 0 0 1-15.5 6.5L3 17M3 21v-4h4"/>',
    table: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 3v18"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    messages: '<path d="M4 5h16v11H8l-4 4z"/>',   // 공지·업무지시 — 메뉴 칸 맞춤(11-18 · 아이콘 없이 글자가 왼쪽으로 붙어 있었다)
    duties: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16M9 15l2 2 4-4"/>',
    standards: '<path d="M6 3h9l3 3v15H6z"/><path d="M9 13l2 2 4-4"/>',
    agent: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M18 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/>',
};
const icon = name => html`<svg class="hqm-icon" viewBox="0 0 24 24" aria-hidden="true">${html.raw(ICONS[name] || '')}</svg>`;
const shortDate = value => value ? String(value).replaceAll('-', '.') : '날짜 미기재';
const kstDate = value => value ? new Date(new Date(value).getTime() + 9 * 3600000).toISOString().slice(0, 10) : '';
const count = (s, key) => s.hasSummary === false ? '집계 없음' : `${s[key] || 0}건`;
const currentSite = () => state.hqSites.find(s => s.aptId === state.hqCurrent?.aptId);
const fresh = s => !!s.summaryUpdatedAt && kstDate(s.summaryUpdatedAt) === state.hqToday;
const writtenToday = s => s.lastLogDate === state.hqToday || (fresh(s) && s.todayLogLines > 0);
const judge = s => classifySummary(s.hasSummary === false ? null : s, state.hqToday);
const logLabel = s => s.hasSummary === false ? '집계 없음' : writtenToday(s) ? '작성됨' : !isLogDay(state.hqToday) ? '작성 대상 아님' : !fresh(s) ? '확인 필요' : '미작성';
// ↑ 주말 판단이 '확인 필요'보다 먼저다(2026-10-11). summary 는 소장이 앱을 쓸 때만 갱신돼(summary.js)
//   주말엔 대부분 오래된 집계다 — 순서를 뒤집으면 주말 표가 '확인 필요'로 도배된다. 작성일이 아니면 물을 것도 없다.
const empty = msg => html`<div class="hqm-empty" role="status">${msg}</div>`;
const options = (items, selected) => items.map(([value, label]) => html`<option value="${value}" ${html.raw(value === selected ? 'selected' : '')}>${label}</option>`);
// 2-30 — 결재 종류·금액·승인 후 수정·첨부. 첨부는 주소가 아니라 바이트(hqFile)로 받아 상세창 안에서만 그린다.
const KIND_LABEL = { expense: '지출품의서', notice: '공고문', official: '기안' };
const won = n => typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('ko-KR') + '원' : '';
const approvalPreview = r => [KIND_LABEL[r.kind] || '기안', won(r.body?.amount), r.editedAfterApproval ? '승인 후 수정됨' : ''].filter(Boolean).join(' · ');
const editedNote = r => r.editedAfterApproval ? html`<p class="hqm-edited">승인 후 수정됨${r.lastEditedAt ? ' · ' + shortDate(kstDate(r.lastEditedAt)) : ''}${r.editCount > 1 ? ` · ${r.editCount}번` : ''} — 승인은 그대로이고, 고치기 전 내용은 현장 결재함에 남아 있습니다.</p>` : '';
let drawerTicket = 0, drawerFiles = [];
// 상세창을 닫거나 다른 문서를 열면 받은 첨부(blob:)를 모두 푼다 — 안 풀면 본사가 문서를 오갈수록 메모리에 쌓인다
function closeDrawerFiles() {
    drawerTicket++;
    drawerFiles.forEach(url => URL.revokeObjectURL(url));
    drawerFiles = [];
}
// 결재 첨부와 일지·민원 사진이 같은 칸·같은 길(hqFile 바이트)을 쓴다 — 칸 번호(hqmFile{i}) = hqFile idx
const hasFinal = w => (w.charCodeAt(w.length - 1) - 0xac00) % 28 > 0;   // 받침 — '사진을' / '첨부를'
// 서버(functions/hq.js)도 idx 0~99 만 받는다 — 한 쌍. 넘는 건 칸을 만들지 않는다(소장이 주소를 수천 개 넣어도 호출이 끝없이 나가지 않게)
const MAX_FILES = 100;
// ★SVG·HTML 은 그리지 않는다 — blob 이 앱 주소라 새 탭으로 열면 그 속 스크립트가 앱 권한으로 돈다. 서버 FILE_TYPES 와 한 쌍
const SAFE_FILE = /^(?:image\/(?:jpe?g|png|gif|webp|heic|heif|avif|bmp)|application\/pdf)$/;
function attachSection(count, noun = '첨부', title = `첨부 ${count}건`) {
    if (!count) return '';
    const [obj, top] = hasFinal(noun) ? ['을', '은'] : ['를', '는'];
    return html`<section class="hqm-files-sec"><h3>${title}</h3>${state.hqDemo ? html`<p class="hqm-muted">예시 화면이라 ${noun}${obj} 열지 않습니다.</p>`
        : html`<div class="hqm-files">${Array.from({ length: Math.min(count, MAX_FILES) }, (_, i) => html`<div class="hqm-file" id="hqmFile${i}"><p class="hqm-muted">${noun} ${i + 1} 불러오는 중…</p></div>`)}</div>`}
        ${count > MAX_FILES ? html`<p class="hqm-muted">앞의 ${MAX_FILES}개만 보입니다. 나머지는 현장에 요청해 주세요.</p>` : ''}
        <p class="hqm-muted">${noun}${top} 본사 화면 안에서만 열립니다.</p></section>`;
}
// 한 장씩 받는다. ★받는 사이 창을 닫았거나 다른 문서를 열었으면 받은 것을 주소로 만들지 않고 버린다.
// fetchOne(i) = 그 번호의 Blob
async function loadDrawerFiles(aptId, total, fetchOne, noun = '첨부') {
    if (!aptId || !total || state.hqDemo) return;
    const ticket = drawerTicket;
    for (let i = 0; i < Math.min(total, MAX_FILES); i++) {
        let cell;
        try {
            const blob = await fetchOne(i);
            if (ticket !== drawerTicket) return;
            if (!SAFE_FILE.test((blob.type || '').split(';')[0].trim().toLowerCase())) throw new Error('열 수 없는 형식입니다.');
            const url = URL.createObjectURL(blob);
            drawerFiles.push(url);
            cell = blob.type === 'application/pdf'
                ? html`<a class="hqm-file-pdf" href="${url}" target="_blank" rel="noopener">PDF ${noun} ${i + 1} 새 창에서 열기</a>`
                : html`<img src="${url}" alt="${noun} ${i + 1}">`;
        } catch (e) {
            if (ticket !== drawerTicket) return;
            cell = html`<p class="hqm-muted">${noun} ${i + 1}을(를) 열지 못했습니다. ${e.message || ''}</p>`;
        }
        const slot = document.getElementById('hqmFile' + i);
        if (slot) slot.innerHTML = cell;
    }
}

// ── 에이전트(주간 취합) — 본사 청사진 3단계 · 2026-11-17 ──────────────────────
// ★데모·QA 본사에만 보인다. 운영 파일럿(샘플위탁사) 화면은 그대로 두고 여기서 먼저 써 본다(청사진 §9).
// ponytail: 조직 id 를 코드에 박았다 — 회사가 늘면 orgs 문서의 설정 칸으로 옮길 것.
// '회사 기준' 메뉴도 이 목록으로 보인다(본사 계정만) — 올리기 권한은 서버 messages.js PREVIEW_ORGS 가 정한다(한 쌍 · dev 제외)
const AGENT_ORGS = new Set(['demo-hq', 'qa-hq', 'dev']);
// 데모 본사는 예시 데이터(state.hqDemo)로도 연다 — 그 계정이 바로 데모 본사다(11-19 · 메뉴가 안 보여 "화면 그대로")
const agentOn = () => AGENT_ORGS.has(state.hqOrg?.id);
const AGENT_LABEL = '에이전트';
// 웹 테마 위 막대의 로고 — 현장 로그인 화면(index.html .brand-logo-mark)과 같은 네 칸 표시(11-19)
const LOGO = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>';
// 본사 업무 페이지(11-19) — 예전엔 현장 소장 화면의 팝업을 빌려 써서 메뉴는 그대로인 채 창만 떴다. 이제 본사 화면 안 페이지(workflow.js mountHqPage)
const WF = { messages: '공지·업무지시', standards: '회사 기준', duties: '교육·자격 기한' };
const wfOn = v => Object.hasOwn(WF, v) && state.currentUserRole === 'hq' && (v === 'messages' || agentOn());
const labelOf = v => v === 'agent' ? AGENT_LABEL : WF[v] || LABELS[v];
// 메뉴 순서 = 종합 현황 · 에이전트 → 본사 업무 → 현장 기록(11-19 · 예전엔 붙인 순서대로라 첫 화면이 가운데에 있었다)
const navBtn = tab => html`<button type="button" data-action="hqNavigate" data-hqtab="${tab}" aria-current="${view === tab ? 'page' : 'false'}">${icon(tab)}${labelOf(tab)}</button>`;
let wfNode = null;   // 늘 같은 노드 — 다시 그려도 입력 중인 글이 안 날아간다
const wfHost = () => {
    if (!wfNode) { wfNode = document.createElement('section'); wfNode.id = 'workflowDialog'; wfNode.className = 'wf-dialog wf-sheet wf-page'; }
    return wfNode;
};
// workflow.js 가 목록 종류를 바꾸면(예: 공지 목록의 '회사 기준 보기') 메뉴·머리를 그 페이지로
function showWfView(v) { if (view !== v && wfOn(v)) { view = v; state.hqTab = v; state.hqCurrent = null; renderHq(); } }
const openWf = op => import('./workflow.js').then(w => { w.mountHqPage(wfHost(), showWfView); return w.workflowAction({ dataset: { op } }); });
// 에이전트가 하는 일 셋 — [메뉴 이름, 단추, 아래 한 줄]. 문제 예측·사업장 분석은 2026-12-25(그리기 = agentReports.js)
const TOOLS = {
    weekly: ['주간 취합', '주간 취합 만들기', '업무표·다음 주 확인·반복 = 원문과 낱말 규칙 · 이번 주 핵심 = AI 요약(번호 = 원문) · 저장하지 않음'],
    forecast: ['문제 예측', '예측하기', '발생 횟수와 간격은 일지·민원 기록을 집계한 값이며 발생 확률이 아닙니다. 우선 확인은 AI 제안입니다. 결과는 저장되지 않습니다.'],
    market: ['사업장 분석', '분석하기', '건물·상권·실거래는 공공자료 기준이며 요약은 AI가 작성합니다. 주소와 결과는 저장되지 않습니다.'],
};
const freshAgent = () => ({ tool: 'weekly', aptId: '', start: '', tasks: [], openIdx: 0, note: '', forecast: null, address: '', market: null });
let agent = freshAgent();
const WEEKDAY = '일월화수목금토';
const dayISO = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const mondayISO = iso => dayISO(iso, -((new Date(Date.parse(iso + 'T00:00:00Z')).getUTCDay() + 6) % 7));
const md = iso => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
const mdw = iso => `${md(iso)}(${WEEKDAY[new Date(Date.parse(iso + 'T00:00:00Z')).getUTCDay()]})`;
const siteName = id => state.hqSites.find(s => s.aptId === id)?.name || id;
// 기본은 지난주(월~일) — 월요일 아침에 보는 것이 지난주 취합이다
function agentWeeks() {
    const m = mondayISO(state.hqToday || new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10));
    return [[dayISO(m, -7), '지난주'], [m, '이번 주'], [dayISO(m, -14), '2주 전'], [dayISO(m, -21), '3주 전']];
}
// 정해진 말로만 요약한다(AI 아님) — 원문에 없는 말을 보태지 않는다
function agentSummary(r) {
    const parts = [r.followUps.length ? `다음 주에 확인할 일 ${r.followUps.length}건` : '다음 주로 이어지는 일은 기록에 없습니다'];
    if (r.repeats.length) parts.push(`반복 문제 ${r.repeats.length}건(${r.repeats[0].key} ${r.repeats[0].weeks}주째)`);
    if (r.counts.emptyWeekdays) parts.push(`평일 ${r.counts.emptyWeekdays}일은 일지가 비어 있습니다`);
    return parts.join(' · ') + '.';
}
// 요약 줄의 근거 번호 — 누르면 그 원문(업무표의 '원문'과 같은 길)
const refButton = (aptId, x) => html`<button type="button" class="hqa-ref" data-action="hqAgentSource" data-apt-id="${aptId}" data-kind="${x.source.kind}" data-id="${x.source.id}" title="${x.text}" aria-label="근거 ${x.n} 원문 열기">${x.n}</button>`;
const summaryBox = t => !t.summary ? '' : html`<section class="hqa-summary" aria-live="polite"><h3>이번 주 핵심<small>AI 요약 · 번호를 누르면 원문</small></h3>${t.summary.busy ? html`<p class="hqm-muted">요약 만드는 중…</p>`
    : t.summary.error ? html`<p class="hqm-muted">요약을 만들지 못했습니다 · ${t.summary.error}</p>`
    : t.summary.lines.length ? html`<ul>${t.summary.lines.map(l => html`<li><span>${l.text}</span><span class="hqa-refs">${l.refs.map(x => refButton(t.aptId, x))}</span></li>`)}</ul>` : html`<p class="hqm-muted">근거가 맞는 요약이 없어 싣지 않았습니다 · 아래 업무표를 보세요.</p>`}</section>`;
const srcButton = (aptId, s) => html`<button type="button" class="hqa-src" data-action="hqAgentSource" data-apt-id="${aptId}" data-kind="${s.kind}" data-id="${s.id}">원문</button>`;
function agentTask(t, i) {
    const r = t.result, open = i === agent.openIdx;
    const head = html`<p class="hqa-req">${siteName(t.aptId)} · ${md(t.start)}~${md(dayISO(t.start, 6))} 주간 취합<small>${t.at}</small></p>`;
    if (t.busy) return html`<article class="hqa-task">${head}<ol class="hqa-steps"><li class="is-busy">일지·민원을 모으는 중…</li></ol></article>`;
    if (t.error) return html`<article class="hqa-task">${head}<p class="hqm-notice" role="alert">${t.error}</p></article>`;
    return html`<article class="hqa-task${open ? ' is-open' : ''}">${head}
        <ol class="hqa-steps"><li>일지·민원 모으기<span>일지 ${r.counts.lines}줄 · 민원 ${r.counts.complaints}건</span></li>
        <li>날짜별 업무표<span>분야 ${new Set(r.rows.map(x => x.field)).size}개</span></li>
        <li>이어질 일·반복 찾기<span>다음 주 확인 ${r.followUps.length} · 반복 ${r.repeats.length}</span></li></ol>
        <p class="hqa-say">${agentSummary(r)}</p>
        <button type="button" class="hqa-card" data-action="hqAgentOpen" data-i="${i}" aria-pressed="${open}">주간보고 · ${siteName(t.aptId)}<small>결과물 열기</small></button></article>`;
}
function agentResult(t) {
    const r = t.result;
    return html`<header class="hqa-res-head"><h2>주간보고 · ${siteName(t.aptId)}</h2><p class="hqm-muted">${mdw(r.week.start)}~${mdw(r.week.end)} · ${t.at} 계산 · 사진 ${r.counts.photos}장</p></header>
        ${r.truncated ? html`<p class="hqm-notice" role="alert">기록이 많아 일부만 읽었습니다. 다른 주로 나눠 다시 만들어 주세요.</p>` : ''}
        ${summaryBox(t)}
        ${r.rows.length ? html`<div class="hqm-table-wrap"><table class="hqa-table"><caption>날짜별 업무표</caption><thead><tr><th scope="col">날짜</th><th scope="col">분야</th><th scope="col">기록</th><th scope="col">근거</th></tr></thead><tbody>
        ${r.rows.map(x => html`<tr><td>${mdw(x.date)}</td><td>${x.field}</td><td>${x.text}${x.status ? ' · ' + x.status : ''}${x.open ? html`<span class="hqa-tag">이어질 일</span>` : ''}</td><td>${srcButton(t.aptId, x.source)}</td></tr>`)}</tbody></table></div>`
            : empty('이 주에 적힌 일지·민원이 없습니다.')}
        <section class="hqa-box"><h3>다음 주 확인<small>자동으로 찾음 · 낱말 규칙</small></h3>${r.followUps.length
            ? html`<ul>${r.followUps.map(f => html`<li>${md(f.date)} ${f.text}${f.ageDays ? ` (${f.ageDays}일째 ${f.status || '미완료'})` : ''} ${srcButton(t.aptId, f.source)}</li>`)}</ul>` : html`<p class="hqm-muted">기록에 이어지는 일이 없습니다.</p>`}</section>
        <section class="hqa-box"><h3>반복<small>같은 곳·같은 증상이 두 주 이상</small></h3>${r.repeats.length
            ? html`<ul>${r.repeats.map(p => html`<li>${p.key} — ${p.weeks}주째 · ${p.dates.map(md).join(', ')} ${p.sources.map(s => srcButton(t.aptId, s))}</li>`)}</ul>` : html`<p class="hqm-muted">반복으로 볼 기록이 없습니다.</p>`}</section>`;
}
// 공통 틀(12-06) — 현장·주·만들기 = 도구 막대(위에 현장 칸이 하나 더 있어 둘이었다)
const runButton = off => html`<button type="button" class="hqa-run" data-action="hqAgentRun" ${html.raw(off ? 'disabled' : '')}>${TOOLS[agent.tool][1]}</button>`;
const agentAsk = () => {
    if (agent.tool === 'forecast') return [html`<span class="hqm-muted">관리 현장 ${state.hqSites.length}곳의 일지·민원에서 재발 이력을 분석합니다.</span>`, runButton(agent.forecast?.busy || !state.hqSites.length)];
    if (agent.tool === 'market') return [html`<input type="text" class="hqa-address" data-hq-field="agentAddress" value="${agent.address}" maxlength="100" placeholder="지번 주소 · 예: 서울특별시 중구 태평로1가 31" aria-label="분석할 건물의 지번 주소">`, runButton(agent.market?.busy)];
    const weeks = agentWeeks(), aptId = agent.aptId || state.hqSites[0]?.aptId || '', start = agent.start || weeks[0][0];
    return [html`<select data-hq-field="site" aria-label="주간 취합할 현장">${options(state.hqSites.map(s => [s.aptId, s.name]), aptId)}</select>
        <select data-hq-field="agentWeek" aria-label="주">${options(weeks.map(([v, l]) => [v, `${l} · ${md(v)}~${md(dayISO(v, 6))}`]), start)}</select>`,
        runButton(agent.tasks.some(t => t.busy) || !aptId)];
};
// 문제 예측·사업장 분석 — 결과가 하나라 한 칸으로 넓게 보인다
function reportView(k, busy, first, body) {
    return html`<section class="hqa-result hqa-wide" aria-label="결과물" aria-live="polite">${agent.note ? html`<p class="hqm-notice" role="status">${agent.note}</p>` : ''}${k?.busy ? empty(busy) : k?.error ? html`<p class="hqm-notice" role="alert">${k.error}</p>` : k?.result ? body(k) : empty(first)}</section>`;
}
function agentView() {
    if (agent.tool === 'forecast') return reportView(agent.forecast, '현장별 기록을 분석하는 중입니다.', '같은 위치에서 재발한 고장·누수·민원을 발생 횟수순으로 정리합니다.', f => forecastView(f, siteName, srcButton));
    if (agent.tool === 'market') return reportView(agent.market, '건축물대장·상권·실거래 자료를 조회하는 중입니다. 약 10초 걸립니다.', '지번 주소를 입력하면 건물 개요·주변 상권·주변 실거래를 한 장으로 정리합니다. 관리 현장이 아닌 건물도 조회할 수 있습니다.', marketView);
    const t = agent.tasks[agent.openIdx];
    return html`<div class="hqa-grid"><section class="hqa-work" aria-label="작업">
        ${agent.note ? html`<p class="hqm-notice" role="status">${agent.note}</p>` : ''}
        <div class="hqa-log" aria-live="polite">${agent.tasks.length ? agent.tasks.map(agentTask)
            : html`<p class="hqm-muted">현장과 주를 고르고 '주간 취합 만들기'를 누르세요. 일지·민원 원문을 날짜별로 모으고, 다음 주에 확인할 일과 반복되는 문제를 찾습니다.</p>`}</div></section>
        <section class="hqa-result" aria-label="결과물">${t?.result ? agentResult(t) : empty(t?.busy ? '취합을 만드는 중입니다.' : t?.error ? t.error : '만든 결과물이 여기에 열립니다.')}</section></div>`;
}
// 두 보고가 같은 길 — 자료가 먼저 뜨고 AI 한 줄은 뒤따라 붙는다. AI 가 실패하면 그 줄만 없다(자료는 그대로)
async function runReport(slot, load, items, prompt, max) {
    const job = agent[slot] = { busy: true, at: new Date().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) };
    agent.note = '';
    const show = () => { if (view === 'agent' && agent[slot] === job) renderHq(); };   // 그사이 새로 만들었거나 다른 화면이면 안 그린다
    renderHq();
    try { job.result = await load(); } catch (e) { job.error = e.message || '만들지 못했습니다. 잠시 후 다시 시도해 주세요.'; }
    job.busy = false;
    const list = job.result ? items(job.result) : [];
    if (list.length) job.summary = { busy: true };
    show();
    if (!list.length) return;
    try {
        const { geminiText } = await import('../api/gemini.js');
        job.summary = { lines: groundSummary(await geminiText({ prompt: prompt(list, job.result), json: true, temperature: 0.2 }), list, max) };
    } catch (e) { console.warn('에이전트 AI 줄 실패', e.message); job.summary = { error: true }; }
    show();
}
export async function hqAgentRun() {
    if (!agentOn() || agent[agent.tool]?.busy) return;
    if (agent.tool === 'forecast') return runReport('forecast', () => fetchHqForecast(state.hqDemo ? state.hqSites.map(s => { const d = demoSiteData(s.aptId); return { aptId: s.aptId, logs: d.logs, complaints: d.complaints }; }) : null),
        r => forecastItems(r, siteName), forecastPrompt, MAX_HINTS);
    if (agent.tool === 'market') {
        const address = agent.address.trim();
        if (!address) { document.querySelector('[data-hq-field="agentAddress"]')?.focus(); return; }
        return runReport('market', () => fetchHqMarket(address), marketItems, (list, r) => marketPrompt(r, list), 3);
    }
    const aptId = agent.aptId || state.hqSites[0]?.aptId, start = agent.start || agentWeeks()[0][0];
    if (!aptId || !agentOn() || agent.tasks.some(t => t.busy)) return;
    const task = { aptId, start, busy: true, at: new Date().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) };
    agent.tasks = [task, ...agent.tasks].slice(0, 10); agent.openIdx = 0; agent.note = '';
    renderHq();
    try { task.result = await fetchHqWeekly(aptId, start, state.hqDemo ? demoSiteData(aptId) : null); } catch (e) { task.error = e.message || '주간 취합을 만들지 못했습니다.'; }
    task.busy = false;
    if (view === 'agent') renderHq();
    if (task.result?.rows?.length) summarize(task);
}
// 이번 주 핵심(AI · 11-19 사용자 "주간 취합 요약") — 업무표가 먼저 뜨고 요약은 뒤따라 그 위에 붙는다. 실패해도 업무표는 그대로.
//   근거 번호가 없거나 원문에 없는 숫자가 든 줄은 weeklySummary.js 가 버린다. 화면에만 두고 저장하지 않는다(관문 4)
async function summarize(task) {
    const items = weeklyEvidence(task.result);
    task.summary = { busy: true };
    if (view === 'agent') renderHq();
    try {
        const { geminiText } = await import('../api/gemini.js');
        const raw = await geminiText({ prompt: weeklyPrompt(siteName(task.aptId), task.result, items), json: true, temperature: 0.2 });
        task.summary = { lines: groundSummary(raw, items) };
    } catch (e) { task.summary = { error: e.message || '요약을 만들지 못했습니다.' }; }
    if (view === 'agent') renderHq();
}
export function hqAgentOpen(el) {
    const i = Number(el.dataset.i);
    if (!agent.tasks[i]?.result) return;
    agent.openIdx = i; renderHq();
}
// 원문 = 현장 기록 목록과 같은 상세창(사진·첨부도 같은 검사된 길). 현장 기록은 목록 조회로 받아 둔다(캐시 공유)
export async function hqAgentSource(el) {
    const { aptId, kind, id } = el.dataset;
    if (!Object.hasOwn({ logs: 1, complaints: 1 }, kind)) return;
    let data = cache.get(aptId);
    if (!data) {
        try {
            data = { ...(state.hqDemo ? demoSiteData(aptId) : await fetchHqSiteData(aptId)), aptId, loadingMore: false, moreError: '', loadedAt: new Date().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) };
            cache.set(aptId, data);
        } catch (e) { if (view === 'agent') { agent.note = e.message || '원문을 불러오지 못했습니다.'; renderHq(); } return; }
    }
    // ★기다리는 사이 다른 메뉴로 갔으면 원문 창을 띄우지 않는다 — 결재 화면 위에 일지 팝업이 열렸다(QA 12-01 §5)
    if (view !== 'agent') return;
    const r = (data[kind] || []).find(x => x.id === id);
    // ponytail: 목록 조회는 최근 일지 60건·민원 80건까지다. 그 밖이면 현장 기록 화면에서 '추가 기록 불러오기'로
    if (!r) { agent.note = '원문을 최근 불러온 범위에서 찾지 못했습니다. 현장 기록 화면에서 추가 기록을 불러와 주세요.'; renderHq(); return; }
    agent.note = '';
    showRecord(r, el, kind === 'logs' ? 'log' : 'complaint', aptId, siteName(aptId));
}

export async function onHqEnter(el) {
    // 새로고침(data-reload)은 자료만 다시 받는다 — 보던 메뉴·검색어·정렬·걸러보기·주간보고는 그대로(QA 12-01 §5:
    //   민원 검색을 하다 새로고침하면 종합 현황으로 돌아가고 검색어가 지워졌다). 처음 들어올 때만 전부 비운다.
    const keep = el?.dataset?.reload ? { view, query, sort, recordSort, layout, page, menuSort, siteFilter, sortDirection, agent } : null;
    const ticket = ++request;
    cache = new Map();
    agent = freshAgent();
    Object.assign(state, { hqOrg: null, hqSites: [], hqToday: '', hqCurrent: null, hqBusy: true, hqError: '' });
    view = 'overview'; query = ''; status = 'all'; period = 'all'; sort = 'priority'; recordSort = 'newest'; layout = 'table'; page = 1;
    menuSort = { ...MENU_SORT }; siteFilter = 'all';
    sortDirection = { overview: 1, complaint: 1, log: 1, approval: 1 };
    if (keep) ({ view, query, sort, recordSort, layout, page, menuSort, siteFilter, sortDirection, agent } = keep);
    renderHq();
    try {
        const data = state.hqDemo ? { org: DEMO_ORG, sites: demoSites(), today: demoToday() } : await fetchHqSites();
        if (ticket !== request) return;
        state.hqOrg = data.org; state.hqSites = data.sites || []; state.hqToday = data.today;
    } catch (e) {
        if (ticket !== request) return;
        state.hqError = e.message || '현장 목록을 불러오지 못했습니다.';
    }
    if (ticket !== request) return;
    state.hqBusy = false; renderHq();
}

export async function openHqSite(el) {
    const site = state.hqSites.find(s => s.aptId === el.dataset.aptId);
    if (!site) return;
    const ticket = ++request;
    if (Object.hasOwn(KEYS, el.dataset.hqtab)) view = el.dataset.hqtab;
    if (view === 'overview') view = 'log';
    state.hqTab = view;
    // 새로고침(data-reload)은 같은 현장의 자료만 다시 받는다 — 상태·기간·검색어를 지우지 않는다(QA 12-01 §5)
    if (!el.dataset.reload) { query = ''; status = 'all'; period = 'all'; page = 1; }
    if (el.dataset.status === 'pending') status = 'pending';
    if (['1', 'stale'].includes(el.dataset.period)) period = el.dataset.period;
    state.hqCurrent = { aptId: site.aptId, loading: true }; renderHq();
    try {
        const data = el.dataset.reload ? null : cache.get(site.aptId);
        const next = data || (state.hqDemo ? demoSiteData(site.aptId) : await fetchHqSiteData(site.aptId));
        if (ticket !== request) return;
        const loaded = { ...next, aptId: site.aptId, loadingMore: false, moreError: '', loadedAt: data?.loadedAt || new Date().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) };
        cache.set(site.aptId, loaded); state.hqCurrent = loaded;
    } catch (e) {
        if (ticket !== request) return;
        state.hqCurrent = { aptId: site.aptId, error: e.message || '현장 기록을 불러오지 못했습니다.' };
    }
    renderHq();
}

export function closeHqSite() {
    if (!state.hqBusy) ++request;
    state.hqCurrent = null; query = ''; status = 'all'; page = 1; renderHq();
}
export function setHqTab(el) { hqNavigate(el); }
export function currentHqMenu() { return view; }
export function hqNavigate(el) {
    const next = el.dataset.hqtab;
    if (!Object.hasOwn(LABELS, next) && !(next === 'agent' && agentOn()) && !wfOn(next)) return;
    view = next; state.hqTab = next; query = ''; status = 'all'; period = 'all'; page = 1; siteFilter = 'all';
    if (next === 'overview' || next === 'agent' || wfOn(next)) { if (!state.hqBusy) ++request; state.hqCurrent = null; }
    renderHq();
    if (wfOn(next)) return openWf(next);
}
export async function hqMore() {
    const c = state.hqCurrent, key = KEYS[view];
    if (!c || c.loadingMore || !c.paging?.[key]?.hasMore) return;
    const ticket = request;
    c.loadingMore = true; c.moreError = ''; c.moreKey = key; renderHq();   // moreKey — 응답·오류가 어느 목록 것인지(QA 12-01 §5: 일지 오류가 결재 화면에 떴다)
    try {
        const data = await fetchHqSiteData(c.aptId, { kind: key, cursor: c.paging[key].cursor });
        if (ticket !== request || c !== state.hqCurrent) return;
        const merged = new Map((c[key] || []).map(r => [r.id, r]));
        for (const r of data[key] || []) merged.set(r.id, r);
        c[key] = [...merged.values()]; c.paging[key] = data.paging[key];
    } catch (e) { if (ticket === request) c.moreError = e.message || '추가 기록을 불러오지 못했습니다.'; }
    if (ticket !== request) return;
    c.loadingMore = false; renderHq();
}
export function hqControl(el) {
    const { field, value } = el.dataset;
    if (field === 'menu') {
        const shell = document.querySelector('#hqView .hqm-shell');
        const open = shell?.classList.toggle('menu-open');
        if (shell) shell.querySelector('.hqm-workarea').inert = !!open;
        shell?.querySelector(open ? '.hqm-mobile-close button' : '.hqm-menu')?.focus();
        return;
    }
    if (field === 'agentTool' && Object.hasOwn(TOOLS, value)) { agent.tool = value; agent.note = ''; }
    if (field === 'layout') layout = value === 'list' ? 'list' : 'table';
    if (field === 'page') page += Number(value);
    if (field === 'status') { status = value; page = 1; }
    if (field === 'siteFilter') { siteFilter = value; page = 1; }
    if (field === 'columnSort') {
        if (state.hqCurrent || (value !== 'name' && !(view !== 'overview' && value === 'updated') && !Object.hasOwn(view === 'overview' ? OVERVIEW_SORTS : SITE_MENUS[view].sorts, value))) return;
        const current = view === 'overview' ? sort : menuSort[view];
        sortDirection[view] = current === value ? -sortDirection[view] : 1;
        if (view === 'overview') sort = value; else menuSort[view] = value;
        page = 1;
    }
    renderHq();
}

function filteredSites() {
    const term = query.trim().toLowerCase();
    return state.hqSites.filter(s => `${s.name} ${s.type}`.toLowerCase().includes(term)).sort((a, b) =>
        compareSites(a, b, OVERVIEW_SORTS[sort]?.[1]));
}
function compareSites(a, b, order) {
    return sortDirection[view] * (order ? order(a, b) : a.name.localeCompare(b.name, 'ko')) || a.name.localeCompare(b.name, 'ko');
}
function sortHeader(label, key, numeric = false) {
    const active = (view === 'overview' ? sort : menuSort[view]) === key;
    const defaultAscending = ['name', 'priority', 'log', 'missing', 'oldest'].includes(key);
    const ascending = defaultAscending === (sortDirection[view] === 1);
    const nextAscending = active ? !ascending : defaultAscending;
    return html`<th scope="col" class="${numeric ? 'hqm-number' : ''}" aria-sort="${active ? ascending ? 'ascending' : 'descending' : 'none'}"><span class="hqm-sort-mobile">${label}</span><button type="button" class="hqm-sort" data-action="hqControl" data-field="columnSort" data-value="${key}" aria-label="${label} ${nextAscending ? '오름차순' : '내림차순'} 정렬"><span aria-hidden="true">${active ? ascending ? '↑' : '↓' : '↕'}</span>${label}</button></th>`;
}
function recordStatus(r) { return view === 'approval' ? approvalStatus(r, 'manager').statusText : r.status || '상태 미기재'; }
function filteredRecords() {
    const term = query.trim().toLowerCase();
    return (state.hqCurrent?.[KEYS[view]] || []).filter(r => {
        const age = r.date ? Math.round((new Date(state.hqToday) - new Date(r.date)) / 86400000) : null;
        const textMatch = `${r.title || ''} ${r.content || ''} ${r.memo || ''} ${JSON.stringify(r.body || {})}`.toLowerCase().includes(term);
        const periodMatch = period === 'all' || (age !== null && (period === 'stale' ? age >= STALE_COMPLAINT_DAYS : age >= 0 && age < Number(period)));
        const statusMatch = status === 'all' || (view === 'complaint' ? status === 'done' ? r.status === '완료' : r.status !== '완료' :
            status === 'done' ? recordStatus(r) === '최종 승인' : status === 'returned' ? recordStatus(r) === '반려' : !approvalStatus(r, 'manager').done);
        // 장기 미해결은 처리 상태를 전체로 둬도 완료를 뺀다(QA 12-01 §5)
        const staleOpen = !(period === 'stale' && view === 'complaint' && r.status === '완료');
        return textMatch && periodMatch && statusMatch && staleOpen;
    }).sort((a, b) => (recordSort === 'oldest' ? 1 : -1) * (a.date || '').localeCompare(b.date || '') || (a.id || '').localeCompare(b.id || ''));
}
function pager(total) {
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    page = Math.max(1, Math.min(page, pages));
    // 한 쪽뿐이면 쪽 넘김 단추는 그리지 않는다(눌리지 않는 ‹ 1/1 › 는 빈 장식이다). 건수 줄은 남긴다.
    return html`<div class="hqm-pagination"><span>${total ? (page - 1) * PAGE_SIZE + 1 : 0}–${Math.min(page * PAGE_SIZE, total)} / ${total}${state.hqCurrent ? '건' : '곳'}</span>
        ${pages > 1 ? html`<div><button type="button" class="hqm-icon-btn" title="이전 페이지" aria-label="이전 페이지" data-action="hqControl" data-field="page" data-value="-1" ${html.raw(page === 1 ? 'disabled' : '')}>${icon('left')}</button>
        <span>${page} / ${pages}</span><button type="button" class="hqm-icon-btn" title="다음 페이지" aria-label="다음 페이지" data-action="hqControl" data-field="page" data-value="1" ${html.raw(page === pages ? 'disabled' : '')}>${icon('right')}</button></div>` : ''}</div>`;
}
function siteButton(s, label, tab = '', status = '', period = '') {   // status·period — 누른 숫자의 범위를 다음 화면으로(QA 12-01 §5)
    return html`<button type="button" class="hqm-link" data-action="openHqSite" data-apt-id="${s.aptId}" data-hqtab="${tab}" data-status="${status}" data-period="${period}">${label}</button>`;
}
function siteTable() {
    const sites = filteredSites(), pagination = pager(sites.length), shown = sites.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const controls = html`<div class="hqm-section-head"><h2>${view === 'overview' ? '현장 비교' : '현장별 ' + LABELS[view]} <span>${sites.length}곳</span></h2><div class="hqm-tools">
        <select data-hq-field="sort" aria-label="현장 정렬">${options([...Object.entries(OVERVIEW_SORTS), ['name', ['현장명순']]].map(([key, [label]]) => [key, label + (sort === key && sortDirection[view] === -1 ? ' · 역순' : '')]), sort)}</select>
        ${['table', 'list'].map(mode => html`<button type="button" class="hqm-icon-btn" aria-pressed="${layout === mode}" title="${mode === 'table' ? '현장 비교표' : '현장 상세목록'}" aria-label="${mode === 'table' ? '현장 비교표' : '현장 상세목록'}" data-action="hqControl" data-field="layout" data-value="${mode}">${icon(mode)}</button>`)}</div></div>`;
    if (!shown.length) return html`${controls}${empty(state.hqSites.length ? '검색한 현장이 없습니다.' : '연결된 현장이 없습니다.')}`;
    const rows = shown.map(s => {
        const j = judge(s), updated = s.summaryUpdatedAt ? shortDate(kstDate(s.summaryUpdatedAt)) + ' 집계' : '집계 시각 미확인';
        const remarks = s.hasSummary === false ? '집계 없음' : j.level === '정상' ? '특이사항 없음' : j.reasons.join(' · ');
        if (layout === 'list') return html`<section class="hqm-site-block"><div class="hqm-section-head"><h3>${siteButton(s, s.name)}</h3><span class="hqm-muted">${s.type} · ${updated}</span></div>
            <div class="hqm-site-columns"><div><span>오늘 일지</span>${siteButton(s, logLabel(s), 'log', '', '1')}<small>최근 ${shortDate(s.lastLogDate)}</small></div>
            <div><span>미해결 민원</span>${siteButton(s, count(s, 'openComplaints'), 'complaint', 'pending')}</div><div><span>대기 결재</span>${siteButton(s, count(s, 'approvalPending'), 'approval', 'pending')}</div></div><p class="hqm-muted">${remarks}</p></section>`;
        return html`<tr><td>${siteButton(s, s.name)}<small>${s.type}</small></td><td data-label="오늘 일지">${siteButton(s, logLabel(s), 'log', '', '1')}<small>${s.lastLogDate ? '최근 ' + shortDate(s.lastLogDate) : '기록 없음'}</small></td>
            <td class="hqm-number" data-label="미해결 민원">${siteButton(s, count(s, 'openComplaints'), 'complaint', 'pending')}</td><td class="hqm-number" data-label="대기 결재">${siteButton(s, count(s, 'approvalPending'), 'approval', 'pending')}</td><td class="hqm-remarks${j.level === '정상' && fresh(s) ? ' hqm-calm' : ''}" data-label="확인 사항">${remarks}${fresh(s) ? '' : html`<small>${updated}</small>`}</td></tr>`;
    });
    return html`${controls}${layout === 'list' ? html`${rows}` : html`<div class="hqm-table-wrap"><table class="hqm-site-table"><caption>현장별 업무일지, 민원, 결재 집계</caption>
        <thead><tr>${sortHeader('현장', 'name')}${sortHeader('오늘 일지', 'log')}${sortHeader('미해결 민원', 'complaints', true)}${sortHeader('대기 결재', 'approvals', true)}${sortHeader('확인 사항 · 집계 기준', 'priority')}</tr></thead><tbody>${rows}</tbody></table></div>`}${pagination}`;
}
// 2026-10-08 — 메뉴별 현장 표. 종합 현황(overview)은 그대로 두고, 민원·업무일지·결재 현황은 그 일에 맞는
//   칸·정렬·거르기·누른 뒤 갈 곳을 따로 갖는다(예전엔 셋 다 같은 비교표에 제목만 달랐다).
// ★오늘 갱신되지 않은 집계의 0 은 '없음'이 아니다(집계가 안 돌았을 수 있다) → '확인 필요'로 두고,
//   정렬도 '있음'과 '확실한 0' 사이에 둔다. 숫자가 있으면(오래돼도) 그 숫자는 보여 준다 — 기준일과 함께.
const menuStamp = s => (view === 'approval' && s.approvalUpdatedAt) || s.summaryUpdatedAt;
const basis = s => {
    if (s.hasSummary === false) return '집계 없음';
    const day = kstDate(menuStamp(s));
    return day === state.hqToday ? '오늘 집계' : day ? `${shortDate(day)} 집계` : '집계 시각 미확인';
};
// rank: 0 = 있음(숫자 > 0) · 1 = 모름(집계 없음 / 오늘 집계 아닌 0) · 2 = 확실한 0
function figure(s, key, unit = '건') {
    if (s.hasSummary === false) return { text: '집계 없음', rank: 1, n: 0 };
    const n = s[key] || 0;
    if (n === 0 && !(key.startsWith('approval') && s.approvalUpdatedAt) && !fresh(s)) return { text: '확인 필요', rank: 1, n: 0 };
    return { text: `${n}${unit}`, rank: n > 0 ? 0 : 2, n };
}
const byFigures = (...keys) => (a, b) => {
    for (const key of keys) {
        const x = figure(a, key), y = figure(b, key);
        if (x.rank !== y.rank) return x.rank - y.rank;
        if (x.n !== y.n) return y.n - x.n;
    }
    return 0;
};
const LOG_RANK = { 미작성: 0, '확인 필요': 1, '집계 없음': 2, '작성 대상 아님': 3, 작성됨: 4 };
const OVERVIEW_SORTS = {
    priority: ['확인 사항순', (a, b) => LEVELS[judge(a).level] - LEVELS[judge(b).level]],
    log: ['미작성 먼저', (a, b) => LOG_RANK[logLabel(a)] - LOG_RANK[logLabel(b)]],
    complaints: ['미해결 민원순', byFigures('openComplaints')],
    approvals: ['대기 결재순', byFigures('approvalPending')],
};
const SITE_MENUS = {
    complaint: {
        cols: ['미해결 민원', '장기 미해결', '오늘 접수'],
        keys: ['open', 'stale', 'today'],
        cells: s => [figure(s, 'openComplaints').text, figure(s, 'staleComplaints').text, figure(s, 'todayComplaints').text],
        sorts: { stale: ['장기 미해결 많은 순', byFigures('staleComplaints', 'openComplaints')], open: ['미해결 많은 순', byFigures('openComplaints', 'staleComplaints')], today: ['오늘 접수 많은 순', byFigures('todayComplaints')] },
        filters: { stale: ['장기 미해결 있음', s => figure(s, 'staleComplaints').rank === 0], open: ['미해결 있음', s => figure(s, 'openComplaints').rank === 0],
            unknown: ['확인 필요', s => figure(s, 'openComplaints').rank === 1] },
        go: { hqtab: 'complaint', status: 'pending' },
    },
    log: {
        cols: ['오늘 일지', '최근 기록'],
        keys: ['missing', 'oldest'],
        cells: s => [logLabel(s), s.hasSummary === false ? '집계 없음' : s.lastLogDate ? shortDate(s.lastLogDate) : '기록 없음'],
        sorts: { missing: ['미작성 먼저', (a, b) => LOG_RANK[logLabel(a)] - LOG_RANK[logLabel(b)] || (a.lastLogDate || '').localeCompare(b.lastLogDate || '')],
            oldest: ['최근 기록 오래된 순', (a, b) => (a.lastLogDate || '').localeCompare(b.lastLogDate || '')] },
        filters: { missing: ['미작성', s => logLabel(s) === '미작성'], unknown: ['확인 필요', s => ['확인 필요', '집계 없음'].includes(logLabel(s))], written: ['작성됨', s => logLabel(s) === '작성됨'] },
        go: { hqtab: 'log', status: '' },
    },
    approval: {
        cols: ['대기 결재', '최장 대기'],
        keys: ['pending', 'wait'],
        cells: s => { const p = figure(s, 'approvalPending'); return [p.text, p.rank === 2 ? '-' : figure(s, 'approvalMaxWaitDays', '일').text]; },
        sorts: { wait: ['오래 기다린 순', byFigures('approvalMaxWaitDays', 'approvalPending')], pending: ['대기 많은 순', byFigures('approvalPending', 'approvalMaxWaitDays')] },
        filters: { pending: ['대기 있음', s => figure(s, 'approvalPending').rank === 0], unknown: ['확인 필요', s => figure(s, 'approvalPending').rank === 1] },
        go: { hqtab: 'approval', status: 'pending' },
    },
};
const MENU_SORT = { complaint: 'stale', log: 'missing', approval: 'wait' };
let menuSort = { ...MENU_SORT }, siteFilter = 'all';
function menuSites() {
    const m = SITE_MENUS[view], term = query.trim().toLowerCase();
    const order = menuSort[view] === 'updated' ? (a, b) => (menuStamp(b) || '').localeCompare(menuStamp(a) || '') : m.sorts[menuSort[view]]?.[1];
    return state.hqSites.filter(s => `${s.name} ${s.type}`.toLowerCase().includes(term) && (siteFilter === 'all' || !m.filters[siteFilter] || m.filters[siteFilter][1](s)))
        .sort((a, b) => compareSites(a, b, order));
}
function menuTable(web = false) {
    const m = SITE_MENUS[view];
    const sites = menuSites(), pagination = pager(sites.length), shown = sites.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const go = (s, key) => html`data-action="openHqSite" data-apt-id="${s.aptId}" data-hqtab="${m.go.hqtab}" data-status="${view === 'complaint' && key === 'today' ? 'all' : m.go.status}" data-period="${view === 'complaint' ? key === 'today' ? '1' : key === 'stale' ? 'stale' : 'all' : 'all'}"`;
    const head = web ? '' : html`<div class="hqm-section-head"><h2>현장별 ${LABELS[view]} <span>${sites.length}곳</span></h2><div class="hqm-tools">
        ${menuSortSelect()}</div></div>
        <div class="hqm-filters"><div class="hqm-status-tabs">${[['all', '전체'], ...Object.entries(m.filters).map(([k, [label]]) => [k, label])].map(([value, label]) =>
            html`<button type="button" data-action="hqControl" data-field="siteFilter" data-value="${value}" aria-pressed="${siteFilter === value}">${label}</button>`)}</div></div>`;
    const panel = body => web ? body : html`<section class="hqm-panel">${body}</section>`;   // 웹(공통 틀) = 상자 없이 본문에 바로. 옛: 종합 현황 비교표처럼 흰 패널 안(2026-10-13)
    if (!shown.length) return panel(html`${head}${empty(state.hqSites.length ? '조건에 맞는 현장이 없습니다.' : '연결된 현장이 없습니다.')}`);
    const rows = shown.map(s => html`<tr><td><button type="button" class="hqm-link" ${html.raw(go(s))}>${s.name}</button><small>${s.type}</small></td>
        ${m.cells(s).map((text, i) => html`<td class="hqm-number" data-label="${m.cols[i]}"><button type="button" class="hqm-link" ${html.raw(go(s, m.keys[i]))}>${text}</button></td>`)}<td class="hqm-remarks${kstDate(menuStamp(s)) === state.hqToday ? ' hqm-muted' : ''}" data-label="집계 기준">${basis(s)}</td></tr>`);
    return panel(html`${head}<div class="hqm-table-wrap"><table class="hqm-site-table hqm-menu-table"><caption>현장별 ${LABELS[view]} 집계</caption>
        <thead><tr>${sortHeader('현장', 'name')}${m.cols.map((c, i) => sortHeader(c, m.keys[i], true))}${sortHeader('집계 기준', 'updated')}</tr></thead><tbody>${rows}</tbody></table></div>${pagination}`);
}
function overview() {
    const sites = filteredSites(), unknown = sites.filter(s => s.hasSummary === false).length;
    const unconfirmed = isLogDay(state.hqToday) ? sites.filter(s => !fresh(s) && !writtenToday(s)).length : 0;
    const missing = sites.filter(s => logLabel(s) === '미작성').length;
    const weekendNote = isLogDay(state.hqToday) ? '' : '토·일은 작성 대상 아님';
    // 2026-10-13 — 숫자 아래 설명은 정보가 있을 때만 단다('최근 집계 기준'·'전체 현장 기준'을 네 칸에 반복하면 자동 생성 화면처럼 보인다).
    const metrics = [['관리 현장', sites.length, '곳', ''], ['미해결 민원', sites.reduce((n, s) => n + (s.openComplaints || 0), 0), '건', ''],
        ['오늘 일지 미작성', missing, '곳', weekendNote || (unconfirmed ? `${unconfirmed}곳 확인 필요` : '')], ['대기 결재', sites.reduce((n, s) => n + (s.approvalPending || 0), 0), '건', '']];
    const flagged = sites.filter(s => judge(s).level !== '정상')
        .sort((a, b) => LEVELS[judge(a).level] - LEVELS[judge(b).level] || a.name.localeCompare(b.name, 'ko'));
    const attention = flagged.slice(0, 5);
    const written = sites.filter(s => s.hasSummary !== false && writtenToday(s)).length;
    const progressNote = [weekendNote || (missing ? `미작성 ${missing}곳` : ''), unconfirmed ? `확인 필요 ${unconfirmed}곳` : ''].filter(Boolean).join(' · ');
    // ponytail: existing summaries supply the queue; opening a site fetches its records, without a company-wide fan-out.
    return html`<div class="hqm-overview"><section class="hqm-priority"><div class="hqm-section-head"><div><h2>우선 확인할 현장</h2>${flagged.length > attention.length ? html`<p class="hqm-muted">급한 순 ${attention.length}곳만 표시</p>` : ''}</div><span class="hqm-badge">${flagged.length}곳</span></div>
        <div class="hqm-priority-list">${attention.length ? attention.map(s => {
            const result = judge(s), target = result.target || { hqtab: 'log' };
            return html`<button type="button" class="hqm-priority-row" data-action="openHqSite" data-apt-id="${s.aptId}" data-hqtab="${target.hqtab}" data-status="${target.status || 'all'}" data-period="${target.period || 'all'}" aria-label="${s.name} · ${result.reasons.join(' · ')} · ${LABELS[target.hqtab]} 보기"><strong>${s.name}</strong><span>${result.reasons.join(' · ')}</span>${icon('right')}</button>`;
        }) : empty('우선 확인할 현장이 없습니다.')}</div>
        <div class="hqm-progress"><div><h3>${weekendNote ? '오늘 일지 기록' : '오늘 일지 작성'}</h3><strong>${written}<small> / ${sites.length}곳</small></strong></div><progress value="${written}" max="${sites.length || 1}" aria-label="오늘 일지 작성이 확인된 현장"></progress>${progressNote ? html`<p class="hqm-muted">${progressNote}</p>` : ''}</div></section>
        <section class="hqm-metrics" aria-label="${query.trim() ? '검색한 현장 요약' : '현장 요약'}">${metrics.map(([label, value, unit, hint]) => html`<div><span>${label}</span><strong>${value}<small>${unit}</small></strong>${hint ? html`<small>${hint}</small>` : ''}</div>`)}</section>
        ${unknown ? html`<p class="hqm-notice">${unknown}곳은 집계가 없어 합계에서 제외했습니다.</p>` : ''}
        <section class="hqm-comparison" aria-label="현장 비교">${siteTable()}</section></div>`;
}
// 미리보기가 제목과 같은 문장이면 다시 쓰지 않는다 — 민원은 제목이 곧 내용 첫 줄인 경우가 많아 같은 줄이 두 번 찍혔다(2026-10-13)
const previewRest = (r, web = false) => {   // web(공통 틀) = 업무일지도 첫 줄이 여는 단추라 나머지만(12-06 · 줄마다 '업무일지' 반복을 걷음)
    const text = String(r.content || '').trim(), head = view === 'log' && !web ? '' : r.title || text.split('\n')[0];
    const rest = head && text.startsWith(head) ? text.slice(head.length).trim() : text;
    return rest ? html`<span class="hqm-preview">${rest}</span>` : '';
};
const recordFilters = () => view === 'log' ? [] : view === 'complaint' ? [['all', '전체'], ['pending', '미해결'], ['done', '완료']] : [['all', '전체'], ['pending', '결재 대기'], ['done', '최종 승인'], ['returned', '반려']];
const periodSelect = () => html`<select aria-label="기록 기간" data-hq-field="period">${options([['all', '전체 기간'], ['1', '오늘'], ['7', '최근 7일'], ['30', '최근 30일'], ...(view === 'complaint' ? [['stale', '장기 미해결']] : [])], period)}</select>`;
const recordSortSelect = () => html`<select aria-label="기록 정렬" data-hq-field="sort">${options([['newest', '최근 날짜순'], ['oldest', '오래된 날짜순']], recordSort)}</select>`;
const menuSortSelect = () => { const m = SITE_MENUS[view]; return html`<select data-hq-field="sort" aria-label="현장 정렬">${options([...Object.entries(m.sorts), ['name', ['현장명순']], ['updated', ['최근 집계순']]].map(([key, [label]]) => [key, label + (menuSort[view] === key && sortDirection[view] === -1 ? ' · 역순' : '')]), menuSort[view])}</select>`; };
// ── 공통 틀(12-06 · 웹 테마만) — 레일 → 앱 메뉴 열(hqm-lnb) → 본문(제목줄 · 도구 막대 · 표). 시안 scratch/hq-frame-1206.
//   탭마다 짜임새가 달라 "틀이 없어 보인다"(사용자 12-06). 파일럿(샘플위탁사)은 옛 머리·탭·패널 그대로 — web 인자가 거짓
function lnb(scoped) {
    if (scoped) {
        const c = state.hqCurrent, s = currentSite();
        return html`<aside class="hqm-lnb" aria-label="현장 기록 메뉴"><button type="button" class="hqm-lnb-back" data-action="closeHqSite">${icon('left')}현장 목록</button>
            <h2>${s?.name || ''}<small>${s?.type || '현장 기록'}</small></h2>
            ${Object.keys(KEYS).map(tab => { const n = (Array.isArray(c[KEYS[tab]]) ? c[KEYS[tab]] : []).length; return html`<button type="button" data-action="setHqTab" data-hqtab="${tab}" aria-pressed="${view === tab}"><span>${LABELS[tab]}</span>${n ? html`<em>${n}</em>` : ''}</button>`; })}</aside>`;
    }
    if (view === 'agent') return html`<aside class="hqm-lnb" aria-label="에이전트 메뉴"><h2>에이전트<small>업무 기록·공공자료 분석</small></h2>
        ${Object.entries(TOOLS).map(([key, [label]]) => { const count = key === 'weekly' ? agent.tasks.length : key === 'forecast' ? agent.forecast?.result?.total : 0; return html`<button type="button" data-action="hqControl" data-field="agentTool" data-value="${key}" aria-pressed="${agent.tool === key}"><span>${label}</span>${count ? html`<em>${count}</em>` : ''}</button>`; })}</aside>`;
    const items = [['all', '전체 현장', state.hqSites.length], ...Object.entries(SITE_MENUS[view].filters).map(([k, [label, fn]]) => [k, label, state.hqSites.filter(fn).length])];
    return html`<aside class="hqm-lnb" aria-label="${LABELS[view]} 메뉴"><h2>${LABELS[view]}<small>${shortDate(state.hqToday)} · 현장별 최근 집계</small></h2>
        ${items.map(([value, label, n]) => html`<button type="button" data-action="hqControl" data-field="siteFilter" data-value="${value}" aria-pressed="${siteFilter === value}"><span>${label}</span>${n ? html`<em>${n}</em>` : ''}</button>`)}</aside>`;
}
function records(web = false) {
    const c = state.hqCurrent;
    if (c.loading) return empty('현장 기록을 불러오는 중입니다.');
    if (c.error) return html`${empty(c.error)}<button type="button" class="hqm-quiet" data-action="openHqSite" data-apt-id="${c.aptId}" data-reload="1">다시 불러오기</button>`;
    if (view === 'approval' && !Array.isArray(c.approvals)) return empty('결재 조회가 아직 연결되지 않았습니다.');
    const key = KEYS[view], rows = filteredRecords(), pagination = pager(rows.length), shown = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const filters = recordFilters();
    return html`${web ? '' : html`<div class="hqm-record-tabs">${Object.keys(KEYS).map(tab => html`<button type="button" data-action="setHqTab" data-hqtab="${tab}" aria-pressed="${view === tab}">${LABELS[tab]}</button>`)}</div>
        <div class="hqm-filters"><div class="hqm-status-tabs">${filters.map(([value, label]) => html`<button type="button" data-action="hqControl" data-field="status" data-value="${value}" aria-pressed="${status === value}">${label}</button>`)}</div><div class="hqm-tools">
        ${periodSelect()}
        ${recordSortSelect()}</div></div>`}
        <p class="hqm-range">${c.loadedAt || ''} 조회 · 불러온 ${LABELS[view]} ${(c[key] || []).length}건 중 ${rows.length}건${c.paging?.[key]?.hasMore ? ' · 이전/추가 기록 있음' : ''}</p>
        ${shown.length ? html`<div class="hqm-table-wrap"><table class="hqm-record-table"><caption>${currentSite()?.name} ${LABELS[view]} 목록</caption><thead><tr><th scope="col">날짜</th><th scope="col">내용</th><th scope="col">${view === 'log' ? '기록' : '상태'}</th></tr></thead><tbody>
            ${shown.map(r => html`<tr><td>${shortDate(r.date)}</td><td><button type="button" class="hqm-record-link" data-action="openHqRecord" data-id="${r.id}">${view === 'log' && !web ? '업무일지' : r.title || r.content?.split('\n')[0] || '제목 미기재'}${icon('right')}</button>
            ${view === 'approval' ? html`<span class="hqm-preview">${approvalPreview(r)}</span>` : previewRest(r, web)}</td><td>${view === 'log' ? `${(r.content || '').split('\n').filter(s => s.trim()).length}줄` : recordStatus(r)}${r.photoCount ? html`<small>사진 ${r.photoCount}장</small>` : ''}${r.fileCount ? html`<small>첨부 ${r.fileCount}건</small>` : ''}</td></tr>`)}</tbody></table></div>` : empty('불러온 범위에서 조건에 맞는 기록이 없습니다.')}
        ${pagination}${c.paging?.[key]?.hasMore ? html`<div class="hqm-more"><button type="button" class="hqm-quiet" data-action="hqMore" ${html.raw(c.loadingMore ? 'disabled' : '')}>${c.loadingMore && c.moreKey === key ? '불러오는 중...' : '추가 기록 불러오기'}</button></div>` : ''}
        ${c.moreError && c.moreKey === key ? html`<p class="hqm-notice" role="alert">${c.moreError}</p>` : ''}`;
}
export function renderHq() {
    const root = document.getElementById('hqView');
    if (!root) return;
    // 웹 테마(11-19 · Codex 웹 시안 — 파란 위 막대·흰 메뉴·흰 본문) — 에이전트와 같은 범위(데모·QA 본사)에만. 파일럿은 기본 그대로
    document.getElementById('hqScreen')?.classList?.toggle('hq-theme-web', agentOn());   // ?. — 가벼운 가짜 DOM(check-hq-view·menus)엔 classList 가 없다
    // 에이전트가 안 되는 본사로 바뀌었는데 화면이 에이전트에 남아 있으면 종합 현황으로(검사 A6 에서 드러남 — 메뉴만 숨고 화면은 남았다)
    if (view === 'agent' && !agentOn()) view = 'overview';
    if (Object.hasOwn(WF, view) && !wfOn(view)) view = 'overview';
    if (root.querySelector?.('#hqmDrawer')?.open) { renderPending = true; return; }
    renderPending = false;
    const active = document.activeElement, selection = active?.id === 'hqmSearch' ? [active.selectionStart, active.selectionEnd] : null;
    const focusData = active?.dataset && root.contains?.(active) ? { ...active.dataset } : null;
    const c = state.hqCurrent, scoped = !!c && view !== 'overview' && view !== 'agent' && !Object.hasOwn(WF, view);
    const screen = `${view}/${scoped ? c.aptId : 'all'}/${state.hqBusy || c?.loading ? 'loading' : 'ready'}`;
    const entering = screen !== lastScreen;
    lastScreen = screen;
    // 공통 틀(12-06 · 웹 테마) — 본사 업무 페이지(공지·회사 기준·교육 기한)는 workflow.js 가 같은 틀을 그린다(앱 메뉴 열 wf-appmenu)
    const frame = agentOn() && !wfOn(view), withLnb = frame && !state.hqBusy && !state.hqError && (scoped || view === 'agent' || Object.hasOwn(SITE_MENUS, view));
    const frameHead = () => {
        const ready = scoped && !c.loading && !c.error && (view !== 'approval' || Array.isArray(c.approvals));
        const [title, small] = scoped ? [LABELS[view], ready ? filteredRecords().length + '건' : '']
            : Object.hasOwn(SITE_MENUS, view) ? [siteFilter === 'all' ? '전체 현장' : SITE_MENUS[view].filters[siteFilter]?.[0] || '전체 현장', menuSites().length + '곳']
            : view === 'agent' ? [TOOLS[agent.tool][0], agent.tool === 'weekly' && agent.tasks.length ? agent.tasks.length + '건' : ''] : [labelOf(view), shortDate(state.hqToday) + ' · 현장별 최근 집계'];
        const site = html`<select data-hq-field="site" aria-label="조회할 현장"><option value="">전체 현장</option>${state.hqSites.map(s => html`<option value="${s.aptId}" >${s.name}</option>`)}</select>`;
        const search = html`<label class="hqm-search">${icon('search')}<input id="hqmSearch" data-hq-field="query" value="${query}" placeholder="${scoped ? '불러온 기록 검색' : '현장 검색'}" aria-label="${scoped ? '불러온 기록 검색' : '현장 검색'}" type="search"></label>`;
        const filters = recordFilters();
        const left = scoped ? html`${filters.length ? html`<select aria-label="처리 상태" data-hq-field="status">${options(filters.map(([v, l]) => [v, v === 'all' ? '전체 상태' : l]), status)}</select>` : ''}${periodSelect()}${search}` : view === 'agent' ? agentAsk()[0] : html`${site}${search}`;
        const right = scoped ? recordSortSelect() : view === 'agent' ? agentAsk()[1] : Object.hasOwn(SITE_MENUS, view) ? menuSortSelect() : '';
        return html`<header class="hqm-page-head"><div class="hqm-page-ident"><button type="button" class="hqm-icon-btn hqm-menu" title="메뉴 열기" aria-label="메뉴 열기" data-action="hqControl" data-field="menu">${icon('menu')}</button>
            <h1 id="hqmPageTitle" tabindex="-1">${title}${small ? html`<small>${small}</small>` : ''}</h1></div>
            <div class="hqm-tools"><button type="button" class="hqm-icon-btn" title="새로고침" aria-label="새로고침" data-action="${scoped ? 'openHqSite' : 'onHqEnter'}" data-op="${view}" data-apt-id="${c?.aptId || ''}" data-reload="1" ${html.raw(state.hqBusy || c?.loading ? 'disabled' : '')}>${icon('refresh')}</button></div></header>
            ${state.hqBusy || state.hqError ? '' : html`<div class="hqm-toolbar"><div>${left}</div><div>${right}</div></div>`}`;
    };
    root.innerHTML = html`<div class="hqm-shell">${agentOn() ? html`<header class="hqm-appbar"><span class="hqm-appbar-logo">${html.raw(LOGO)}건물데일리</span><span class="hqm-appbar-who">${state.hqOrg?.name || '본사'}</span></header>` : ''}<button type="button" class="hqm-menu-scrim" aria-label="메뉴 배경 닫기" data-action="hqControl" data-field="menu"></button><aside class="hqm-sidebar"><div class="hqm-mobile-close"><button type="button" class="hqm-icon-btn" title="메뉴 닫기" aria-label="메뉴 닫기" data-action="hqControl" data-field="menu">${icon('close')}</button></div>
        <div class="hqm-brand">건물데일리</div><div class="hqm-company"><strong>${state.hqOrg?.name || '본사'}</strong><span>${state.hqDemo ? '데모 데이터 · ' : ''}관리 현장 ${state.hqSites.length}곳</span></div>
        <nav aria-label="본사 메뉴">${navBtn('overview')}${agentOn() ? navBtn('agent') : ''}${wfOn('messages') ? html`<p class="hqm-nav-group">본사 업무</p>${Object.keys(WF).filter(v => wfOn(v)).map(v => navBtn(v))}` : ''}<p class="hqm-nav-group">현장 기록</p>${['complaint', 'log', 'approval'].map(v => navBtn(v))}</nav>
        <div class="hqm-sidebar-foot"><span>현장 자료 · 읽기 전용</span><button type="button" data-action="doLogout">로그아웃</button></div></aside>
        <div class="hqm-workarea${withLnb ? ' has-lnb' : ''}">${withLnb ? lnb(scoped) : ''}<main class="hqm-content${scoped ? ' hqm-detail-content' : ''}${entering ? ' hqm-enter' : ''}">${frame ? frameHead() : html`<header class="hqm-page-head">
        <div class="hqm-page-ident"><button type="button" class="hqm-icon-btn hqm-menu" title="메뉴 열기" aria-label="메뉴 열기" data-action="hqControl" data-field="menu">${icon('menu')}</button>
        <div><h1 id="hqmPageTitle" tabindex="-1">${scoped ? currentSite()?.name || '' : labelOf(view)}</h1>
        ${wfOn(view) ? '' : html`<p>${scoped ? currentSite()?.type || '현장 기록' : shortDate(state.hqToday)} · ${scoped ? labelOf(view) : view === 'agent' ? '업무 기록·공공자료 분석' : '현장별 최근 집계'}</p>`}</div></div>
        ${wfOn(view) ? '' : html`<div class="hqm-scope"><select data-hq-field="site" aria-label="조회할 현장"><option value="">전체 현장</option>${state.hqSites.map(s => html`<option value="${s.aptId}" ${html.raw((scoped && c.aptId === s.aptId) || (!scoped && view === 'agent' && agent.aptId === s.aptId) ? 'selected' : '')}>${s.name}</option>`)}</select>
        <label class="hqm-search">${icon('search')}<input id="hqmSearch" data-hq-field="query" value="${query}" placeholder="${scoped ? '불러온 기록 검색' : '현장 검색'}" aria-label="${scoped ? '불러온 기록 검색' : '현장 검색'}" type="search"></label></div>`}
        <div class="hqm-tools">${scoped ? html`<button type="button" class="hqm-quiet" data-action="closeHqSite">${icon('left')}현장 목록</button>` : ''}<button type="button" class="hqm-icon-btn" title="새로고침" aria-label="새로고침" data-action="${scoped ? 'openHqSite' : wfOn(view) ? 'workflowAction' : 'onHqEnter'}" data-op="${view}" data-apt-id="${c?.aptId || ''}" data-reload="1" ${html.raw(state.hqBusy || c?.loading ? 'disabled' : '')}>${icon('refresh')}</button></div></header>`}
        ${state.hqBusy ? empty('현장 목록을 불러오는 중입니다.') : state.hqError ? html`${empty(state.hqError)}<button type="button" class="hqm-quiet" data-action="onHqEnter">다시 불러오기</button>` : scoped ? records(frame) : view === 'agent' ? agentView() : wfOn(view) ? html`<div class="hqm-wf-slot"></div>` : view === 'overview' ? overview() : menuTable(frame)}
        ${scoped && !frame ? html`<p class="hqm-footnote">정렬·기간·검색은 불러온 기록에 적용됩니다. 사진·첨부는 각 기록의 상세에서 열립니다.</p>` : view === 'agent' ? html`<p class="hqm-footnote">${TOOLS[agent.tool][2]}</p>` : ''}</main></div></div><dialog id="hqmDrawer" class="hqm-drawer" aria-labelledby="hqmDrawerTitle"></dialog>`;
    if (wfOn(view)) root.querySelector('.hqm-wf-slot')?.replaceWith(wfHost());   // 같은 노드를 제자리에 — 본사 업무 페이지
    if (!root.dataset.hqBound) {
        root.dataset.hqBound = '1';
        const updateSearch = e => { query = e.target.value; page = 1; renderHq(); };
        root.addEventListener('input', e => {
            if (e.target.dataset.hqField === 'query' && !e.isComposing) updateSearch(e);
            if (e.target.dataset.hqField === 'agentAddress') agent.address = e.target.value;
        });
        root.addEventListener('compositionend', e => { if (e.target.dataset.hqField === 'query') updateSearch(e); });
        root.addEventListener('change', e => {
            const field = e.target.dataset.hqField;
            // 주간보고 화면에선 위 '조회할 현장'이 보고서의 현장을 고른다(QA 12-01 §5 — 전체 현장으로 돌아가고 첫 현장으로 만들었다)
            if (field === 'site' && view === 'agent') { agent.aptId = e.target.value; renderHq(); return; }
            if (field === 'site') { if (e.target.value) openHqSite({ dataset: { aptId: e.target.value } }); else closeHqSite(); return; }
            if (field === 'agentWeek') { agent.start = e.target.value; return; }
            if (field === 'period') period = e.target.value;
            else if (field === 'status') status = e.target.value;   // 공통 틀(웹)의 '전체 상태' 선택칸 — 옛 상태 탭 단추와 같은 값
            else if (field === 'sort') { if (state.hqCurrent) recordSort = e.target.value; else { sortDirection[view] = 1; if (view === 'overview') sort = e.target.value; else menuSort[view] = e.target.value; } }
            else return;
            page = 1; renderHq();
        });
        if (typeof window !== 'undefined') window.matchMedia('(max-width:760px)').addEventListener('change', e => {
            if (!e.matches) {
                const shell = root.querySelector('.hqm-shell');
                shell?.classList.remove('menu-open');
                if (shell) shell.querySelector('.hqm-workarea').inert = false;
            }
        });
        root.addEventListener('keydown', e => {
            if (e.key === 'Enter' && !e.isComposing && e.target.dataset?.hqField === 'agentAddress') { hqAgentRun(); return; }
            const shell = root.querySelector('.hqm-shell');
            if (!shell?.classList.contains('menu-open')) return;
            if (e.key === 'Escape') { shell.classList.remove('menu-open'); shell.querySelector('.hqm-workarea').inert = false; shell.querySelector('.hqm-menu')?.focus(); }
            if (e.key === 'Tab') {
                const buttons = [...shell.querySelectorAll('.hqm-sidebar button')];
                const target = e.shiftKey && document.activeElement === buttons[0] ? buttons.at(-1) :
                    !e.shiftKey && document.activeElement === buttons.at(-1) ? buttons[0] : null;
                if (target) { e.preventDefault(); target.focus(); }
            }
        });
    }
    if (selection) { const input = document.getElementById('hqmSearch'); if (input) { input.focus(); input.setSelectionRange(...selection); } }
    else if (focusData) {
        const match = Object.keys(focusData).length ? [...root.querySelectorAll('[data-action], [data-hq-field]')]
            .find(el => Object.entries(focusData).every(([key, value]) => el.dataset[key] === value)) : null;
        (match && !match.disabled && match.getClientRects().length ? match : root.querySelector('.hqm-content h1'))?.focus({ preventScroll: true });
    }
}
function approvalBody(r) {
    if (!r.hasBody) return empty('구버전 문서라 본문 텍스트가 없습니다. 원본은 현장에 확인해 주세요.');
    const b = r.body || {};
    if (state.hqDemo) {
        const site = currentSite()?.name || '';
        let body;
        if (r.kind === 'notice') body = buildNoticeHtml({
            ...b, sk: b.skeleton || 'schedule', style: b.style || 'a', no: b.number || '시연 공고',
            postEnd: b.postEnd || b.date, agenda: b.agenda || [], asks: b.asks || [],
        }, site);
        else if (r.kind === 'expense') body = buildExpenseDocHtml({
            expTitle: b.title || r.title, expDate: b.expDate || r.date, expNote: b.note || '', expAmount: b.amount,
            demoAttachmentNote: '데모 첨부 예시 · 실제 품의서 파일은 포함하지 않습니다.',
        }, site);
        else body = buildOfficialDocHtml({
            docTitle: b.title || r.title, docNo: b.number, docDrafter: b.drafter, docDraftDate: b.draftDate || r.date,
            docExecuteDate: b.executeDate, docPurpose: b.purpose, docRetention: b.retention, docAttach: b.attachment,
            docItems: b.items, docTableRows: (b.table || []).map(row => ({ ...row, amt: String(row.amount || '').replace(/[^\d.-]/g, '') })),
        }, site);
        const source = html`<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${r.title}</title><style>html,body{margin:0;background:#fff;color:#000;font:16px/1.6 'Malgun Gothic',sans-serif}*{box-sizing:border-box}.paper{width:210mm;padding:10mm}</style></head><body><div class="paper">${html.raw(body)}</div></body></html>`;
        return html`<article class="hqm-demo-document"><div class="hqm-document-toolbar"><p class="hqm-muted">데모 문서 · 현행 양식 미리보기</p><button type="button" class="hqm-quiet hqm-document-size" aria-pressed="false">원본 크기</button></div><div class="hqm-paper-window"><div class="hqm-paper-size"><iframe class="hqm-document-frame" title="${r.kind === 'notice' ? '공고문' : r.kind === 'expense' ? '지출품의서' : '기안문서'} 현행 양식" sandbox="allow-same-origin" srcdoc="${String(source)}"></iframe></div></div></article>`;
    }
    const list = fields => html`<dl>${fields.filter(([, value]) => value).map(([label, value]) => html`<dt>${label}</dt><dd>${value}</dd>`)}</dl>`;
    const renderBlocks = blocks => (blocks || []).map(block => block.type === 'text' ? html`<p class="hqm-raw">${block.text}</p>` : block.type === 'image' ? html`<div class="hqm-file" id="hqmFile${block.fileIdx}"><p class="hqm-muted">본문 사진 불러오는 중…</p></div>${block.caption ? html`<p class="hqm-muted">${block.caption}</p>` : ''}` : html`<div class="hqm-table-wrap">${renderTableHtml(block)}</div>`);
    if (r.kind === 'notice') {
        const when = [b.date ? shortDate(b.date) : '', [b.start, b.end].filter(Boolean).join(' ~ ')].filter(Boolean).join(' ');
        return html`<article class="hqm-document"><h3>공고문</h3><h4>${b.title || r.title}</h4>${list([['게시일', b.postDate ? shortDate(b.postDate) : ''], ['일시', when], ['장소', b.place], ['대상', b.target], ['명의', b.signer], ['문의', b.contact]])}
            <div class="hqm-raw">${b.what || ''}</div>${renderBlocks(b.blocks)}${b.agenda?.length ? html`<h5>안건</h5><ol>${b.agenda.map(x => html`<li>${x}</li>`)}</ol>` : ''}${b.asks?.length ? html`<h5>당부</h5><ul>${b.asks.map(x => html`<li>${x}</li>`)}</ul>` : ''}
            <p class="hqm-muted">저장된 본문 텍스트</p></article>`;
    }
    const expense = r.kind === 'expense';
    const fields = expense ? [['품의일자', shortDate(b.expDate || r.date)], ['금액', won(b.amount) || '적지 않음']] : [['기안자', b.drafter], ['문서번호', b.number], ['기안일', b.draftDate], ['시행일', b.executeDate], ['보존기간', b.retention], ['첨부', b.attachment]];
    return html`<article class="hqm-document"><h3>${expense ? '지출품의서' : '기안'}</h3><h4>${b.title || r.title}</h4>${list(fields)}
        <div class="hqm-raw">${b.note || b.purpose || ''}</div>${renderBlocks(b.blocks)}${b.items?.length ? html`<dl>${b.items.map(i => html`<dt>${i.label}</dt><dd>${i.value}${i.vatSeparate ? ' (VAT 별도)' : ''}</dd>`)}</dl>` : ''}
        ${b.table?.length ? html`<div class="hqm-table-wrap"><table><caption>비교 견적</caption><thead><tr><th>업체</th><th>금액</th><th>비고</th></tr></thead><tbody>${b.table.map(i => html`<tr><td>${i.name}${i.highlight ? ' (선택)' : ''}</td><td>${i.amount || '미기재'}</td><td>${i.note}</td></tr>`)}</tbody></table></div>` : ''}
        ${expense && !won(b.amount) ? html`<p class="hqm-muted">금액 칸이 비어 있습니다(예전 문서이거나 적지 않음). 첨부 원본에서 확인해 주세요.</p>` : ''}<p class="hqm-muted">저장된 본문 텍스트</p></article>`;
}
export function openHqRecord(el) {
    const r = filteredRecords().find(item => item.id === el.dataset.id);
    if (!r) return;
    showRecord(r, el, view, state.hqCurrent?.aptId, currentSite()?.name);
}
// 상세창 — 현장 기록 목록과 에이전트 '원문' 버튼이 같이 쓴다(2026-11-17). as = 'log' | 'complaint' | 'approval'
function showRecord(r, opener, as, aptId, siteName) {
    const dialog = document.getElementById('hqmDrawer');
    closeDrawerFiles();
    const detail = as === 'approval' ? html`<section><h3>현재 결재 상태</h3><dl><dt>부회장</dt><dd>${r.vpStatus}</dd><dt>회장</dt><dd>${r.presStatus}</dd></dl>${editedNote(r)}</section>${approvalBody(r)}${attachSection(r.fileCount)}` : html`
        <section><h3>${as === 'log' ? '일지 원문' : '접수 내용'}</h3><div class="hqm-raw">${r.content || '본문 미기재'}</div></section>
        ${r.inspection?.length ? html`<section><h3>시설물 점검</h3><dl>${r.inspection.map(i => html`<dt>${i.facility}</dt><dd>${i.status}${i.note ? ' · ' + i.note : ''}</dd>`)}</dl></section>` : ''}
        ${r.memo ? html`<section><h3>처리 메모</h3><div class="hqm-raw">${r.memo}</div></section>` : ''}${attachSection(r.photoCount, '사진', `첨부 사진 ${r.photoCount}장`)}`;
    dialog.innerHTML = html`<div class="hqm-drawer-shell"><header><div><span>${siteName} · ${LABELS[as]}</span><h2 id="hqmDrawerTitle">${as === 'log' ? shortDate(r.date) + ' 업무일지' : r.title || '민원 내용'}</h2></div><button type="button" class="hqm-icon-btn" aria-label="상세 닫기" title="상세 닫기" data-action="closeHqRecord">${icon('close')}</button></header>
        <div class="hqm-drawer-body"><dl><dt>${as === 'complaint' ? '접수일' : '작성일'}</dt><dd>${shortDate(r.date)}</dd>${as !== 'log' ? html`<dt>상태</dt><dd>${as === 'approval' ? recordStatus(r) : r.status || '상태 미기재'}</dd>` : ''}${r.submittedAt ? html`<dt>최근 상신</dt><dd>${shortDate(kstDate(r.submittedAt))}</dd>` : ''}</dl>${detail}</div></div>`;
    // ★close 이벤트는 한 박자 늦게 온다 — 닫자마자 다른 기록을 열면, 앞 창의 늦은 close 가 새 창 위에서 터져
    //   새 창의 사진 받기를 조용히 끊었다(2026-11-17 검사 U7 에서 재현 · 결재 첨부도 같았다). 다시 열려 있으면 무시한다.
    const onClose = () => { if (dialog.open) return; dialog.removeEventListener('close', onClose); closeDrawerFiles(); if (opener.isConnected) opener.focus(); if (renderPending) renderHq(); };
    dialog.addEventListener('close', onClose);
    if (!dialog.open) dialog.showModal();
    const frame = dialog.querySelector('.hqm-document-frame');
    if (frame) {
        const paper = dialog.querySelector('.hqm-paper-window'), size = dialog.querySelector('.hqm-paper-size');
        const zoom = dialog.querySelector('.hqm-document-size');
        const fit = () => {
            if (!dialog.open) return;
            const height = Math.max(1123, frame.contentDocument?.documentElement.scrollHeight || 1123);
            const scale = zoom.getAttribute('aria-pressed') === 'true' ? 1 : Math.min(1, paper.clientWidth / 794);
            frame.style.height = height + 'px';
            frame.style.transform = `scale(${scale})`;
            size.style.width = (794 * scale) + 'px'; size.style.height = (height * scale) + 'px';
        };
        frame.addEventListener('load', () => {
            frame.contentDocument?.addEventListener('keydown', event => {
                if (event.key === 'Escape' && frame.isConnected && dialog.open) {
                    event.preventDefault(); closeHqRecord();
                }
            });
            fit();
        });
        zoom.addEventListener('click', () => {
            const original = zoom.getAttribute('aria-pressed') !== 'true';
            zoom.setAttribute('aria-pressed', String(original)); zoom.textContent = original ? '화면에 맞춤' : '원본 크기';
            fit();
        });
        const observer = new ResizeObserver(fit); observer.observe(paper);
        const stop = () => { if (dialog.open) return; dialog.removeEventListener('close', stop); observer.disconnect(); };   // 늦은 close 무시 — 위 onClose 와 같은 이유
        dialog.addEventListener('close', stop);
        fit();
    }
    // 본문 사진(공문 본문 블록)은 첨부 뒤 번호(fileIdx)로 같은 길을 탄다 — 첨부 건수(fileCount)에는 안 들어간다
    if (as === 'approval') loadDrawerFiles(aptId, (r.fileCount || 0) + (r.body?.blocks || []).filter(b => b.type === 'image').length, i => fetchHqFile(aptId, r.id, i));
    else loadDrawerFiles(aptId, r.photoCount, i => fetchHqRecordFile(aptId, KEYS[as], r.id, i), '사진');
}
// 닫기 버튼은 첨부를 **바로** 푼다 — dialog 의 close 이벤트는 한 박자 늦게 와서, 그 사이 도착한 첨부가 주소로 만들어질 수 있다(Escape 는 close 이벤트가 받는다)
export function closeHqRecord() { closeDrawerFiles(); document.getElementById('hqmDrawer')?.close(); }
