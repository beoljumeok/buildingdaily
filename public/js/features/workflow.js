// ============================================
// 본사 공지·업무지시(B형) · 법정점검 설비 프로필·증빙 (2026-10-08 작성 · 10-09 정리)
//   본사 메시지는 서버 함수 hqMessages 하나로만 오간다(규칙 무변경 · default-deny 경로).
//   ★본사 소속이 확인된 현장만 함수를 부른다 — 서버가 발송 때 apartments/{aptId}.hqInboxAt 을 남긴다.
// ============================================
import { state } from '../store.js';
import { db, auth, aptCol, aptStorageRef, APT_ID } from '../api/firebase.js';
import { html, uiAlert } from '../utils/dom.js';
import { getTodayStr, withTimeout, dateKo } from '../utils/date.js';
import { callHq } from '../api/hq.js';
import { refreshSiteSummary } from './summary.js';
import { renderTableHtml } from './documentBlocks.js';

let dialog, list = [], cursor = null, current = null, hqMode = false, busy = false;
let inboxFor = null, inboxAt = 0, inboxLoading = null, refreshFeed = null, sessionSeq = 0, linkCheckedAt = 0, inboxHasStandards = false;
// 본사는 팝업이 아니라 본사 화면 안 페이지로 연다(11-19 · "탭이 아니고 팝업인 이유가 뭐임"). 현장 화면은 그대로 팝업.
//   host = hq.js 가 다시 그릴 때마다 제자리에 붙이는 같은 노드 · onView = 목록 종류가 바뀌면 본사 메뉴·제목을 맞춘다
//   ★host.open = '화면에 붙어 있나' — 아래 곳곳의 '응답이 오는 사이 창이 닫혔나(dialog.open)' 확인을 그대로 쓴다
let hqPage = null;
export function mountHqPage(host, onView) {
    hqPage = { onView };
    if (dialog === host) return;
    Object.defineProperty(host, 'open', { configurable: true, get: () => host.isConnected });
    host.close = () => { current = null; viewSeq++; };
    dialog = host;
}
let composeId = null, replyId = null, viewSeq = 0, reviseFor = null, reviseId = null;
let evidenceLoaded = null;   // 증빙 창을 열 때의 값 — saveEvidence 가 '내가 바꾼 칸'을 가른다
const STATUS = { pending: '처리 전', progress: '진행중', done: '완료', revise: '보완 요청' };
// 회사 기준(standard · 11-18) — 본사 규정·양식의 한 판. 처리할 일이 아니라 지킬 기준이라 '읽음'과 질문만 있다
const KIND = { notice: '공지', task: '업무지시', standard: '회사 기준' };
const kindText = m => KIND[m.kind] || '공지';
const ACCEPT = '.pdf,.xlsx,.docx,.hwp,.hwpx,.jpg,.jpeg,.png';   // 서버 decodeFiles 와 같은 목록(파일 서명은 서버가 다시 본다)
const hasStandard = items => (items || []).some(m => m.kind === 'standard');
// 업무지시 '완료 시 제출'(12-03 골조 확정) — ★서버 messages.js REQUIRE 와 한 쌍. 회사 양식 제출은 방식이 정해지면 더한다
const REQUIRE = [['photo', '사진'], ['log', '업무일지 기록'], ['approval', '결재 문서']];
const reqLabel = k => REQUIRE.find(([v]) => v === k)?.[1] || k;
// 일지의 '비어 있지 않은 줄' — 회신이 고르는 줄 번호. ★서버 messages.js logLines 와 같은 셈(번호가 어긋나면 엉뚱한 줄이 증빙이 된다)
const logLines = content => String(content || '').split(/\r?\n/).map(s => s.trim().replace(/^[-·•*]\s*/, '')).filter(Boolean);
// 제출 부족 — 완료로 회신했는데 요청한 항목이 비었다. 화면에서만 계산한다(저장하지 않는다 · 관문 4)
const missing = (m, r) => (m.require || []).filter(k => !(r?.evidence?.[k] > 0));
const short = (m, r) => m.kind === 'task' && r?.status === 'done' && missing(m, r).length > 0;
// 긴급·보완(12-06 · 대표가 받는 메일의 '(긴급)'·'(수정)' 머리표처럼) — 제목 앞 머리표. 긴급은 지시에 저장된 사실,
//   보완 중은 '본사가 되돌린 뒤 아직 다시 완료하지 않음'을 화면에서 셈한다(저장하지 않는다 · 관문 4)
const revising = (m, r) => m.kind === 'task' && !!r?.reviseAt && r?.status !== 'done';
const titleTags = (m, r) => html`${m.urgent ? html`<span class="wf-tag is-urgent">(긴급)</span> ` : ''}${revising(m, r) ? html`<span class="wf-tag">(보완)</span> ` : ''}`;
const urgentFirst = (a, b) => (!!b.urgent) - (!!a.urgent);
let canPreview = false, hqFolder = 'all', rowFilter = 'all';
let stdPublish = false;   // 회사 기준 올리기 권한(서버 canPublish) — 앱 메뉴 열의 '새 기준 올리기'(12-06 공통 틀)
const stdCounts = new Map();   // 기준 key → 이 화면이 받은 판 수(목록을 연 뒤 상세에서 '개정'·'바뀐 점'을 말하려고)
// 화면 날짜는 앱 공용 dateKo 로(2026-08-22 합의). 시각이 있는 값은 KST 로 바꿔 '10월 9일 14:05'.
const stamp = value => {
    const v = typeof value === 'string' ? value : value?.seconds ? new Date(value.seconds * 1000).toISOString() : '';
    if (!v || !Number.isFinite(Date.parse(v))) return '미확인';
    const kst = new Date(Date.parse(v) + 9 * 3600000).toISOString();
    return dateKo(kst.slice(0, 10)) + ' ' + kst.slice(11, 16);
};
// 기한 지남 — 화면에서만 계산한다(저장하지 않는다 · 운영 가이드 관문 4). 새 기능을 먼저 여는 본사(서버가 준 preview)의 업무지시만.
//   r = 그 현장의 수신 기록. 완료로 회신했으면 기한이 지났어도 '지남'이 아니다
const overdue = (m, r) => !!(m.preview && m.kind === 'task' && m.due && r && r.status !== 'done' && m.due < getTodayStr());
const dueText = (m, r = null) => !m.due ? '' : overdue(m, r) ? html` · <span class="wf-late">기한 지남(${dateKo(m.due)})</span>` : ' · 기한 ' + dateKo(m.due);
const dayOnly = value => stamp(value).replace(/ \d{2}:\d{2}$/, '');   // 규정·양식엔 시각이 군더더기 — '11월 18일'
// 데모 본사(state.hqDemo)는 백엔드를 안 부른다 — hq-demo.js 의 메모리 저장소가 서버 응답 모양으로 대신한다(11-19)
const request = payload => state.hqDemo ? import('./hq-demo.js').then(m => m.demoMessages(payload, { addMonths, dutyMessageId })) : callHq('hqMessages', payload);
const REFRESH = '<svg class="hqm-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11a9 9 0 0 1 15.5-6.5L21 7M21 3v4h-4M21 13a9 9 0 0 1-15.5 6.5L3 17M3 21v-4h4"/></svg>';   // hq.js ICONS.refresh 와 같은 모양
const button = (op, text, extra = '') => html`<button type="button" data-action="workflowAction" data-op="${op}" ${html.raw(extra)}>${text}</button>`;
const error = message => { const nodes = [...(dialog?.querySelectorAll('.wf-error') || [])], node = nodes.find(n => n.offsetParent !== null) || nodes[0]; if (node) node.textContent = message; };   // 보이는 오류 줄에

// lead = 제목 줄 위에 놓을 것('목록' 돌아가기). sheet = 본사 소통 화면 틀(위 막대에 목록·닫기 · 휴대폰은 화면 전체 — workflow.css .wf-sheet)
// kicker = 제목 위 작은 회색 종류 줄(골조 ②)
// menu = 본사 앱 메뉴 열(12-03 · 12-06 공통 틀) — 'messages'·'standards'·'duties' 중 지금 앱. 목록·상세·작성에서 같은 왼쪽 열(웹 테마에서만 · hq-web.css)
function show(title, body, lead = '', sheet = false, kicker = '', menu = false) {
    if (hqPage) {   // 본사 페이지 — 위 막대는 '목록'이 있을 때만 · 목록 화면의 제목은 본사 페이지 머리가 이미 말한다
        dialog.setAttribute('aria-labelledby', lead ? 'workflowTitle' : 'hqmPageTitle');
        const bar = lead ? html`<div class="wf-bar">${lead}</div>` : '';
        const inner = html`${kicker ? html`<p class="wf-kind">${kicker}</p>` : ''}${lead ? html`<h2 id="workflowTitle" class="wf-title">${title}</h2>` : ''}${body}<p class="wf-error" role="alert"></p>`;
        // 웹 테마(데모·QA)에서만 그린다 — 파일럿엔 메뉴 글자도 없게(숨김만 하면 '기한 지남' 같은 글이 화면 글에 남는다)
        const withMenu = menu && hqMode && document.getElementById('hqScreen')?.classList.contains('hq-theme-web');
        // 목록 화면은 본문 칸 맨 위에 제목줄(제목 · 건수 · 새로고침) — 본사 머리는 ≥1000 에서 숨는다(hq-web.css 공통 틀)
        const head = withMenu && !lead ? html`<div class="wf-pagehead"><h1>${title}</h1>${button(menu, html.raw(REFRESH), 'class="hqm-icon-btn" title="새로고침" aria-label="새로고침"')}</div>` : '';
        dialog.innerHTML = withMenu ? html`<div class="wf-sheet-body"><div class="wf-listgrid">${hqAppMenu(menu)}<div class="wf-listmain">${head}${bar}${inner}</div></div></div>`
            : html`${bar}<div class="wf-sheet-body">${inner}</div>`;
        return;
    }
    if (!dialog) {
        dialog = document.createElement('dialog'); dialog.id = 'workflowDialog'; dialog.className = 'wf-dialog';
        dialog.setAttribute('aria-labelledby', 'workflowTitle'); document.body.append(dialog);
        dialog.addEventListener('close', () => { current = null; viewSeq++; });
        dialog.addEventListener('cancel', e => { if (busy) e.preventDefault(); });
        dialog.addEventListener('click', e => { if (e.target.closest('[data-close-first]') && !busy) dialog.close(); });   // 창 뒤 화면을 여는 단추(일정 수정 등)는 창부터 닫는다 — 위임 처리보다 먼저 돈다
    }
    dialog.classList.toggle('wf-sheet', sheet);
    dialog.innerHTML = sheet
        ? html`<div class="wf-bar">${lead || html`<span></span>`}${button('close', '닫기', 'class="wf-bar-close"')}</div><div class="wf-sheet-body">${kicker ? html`<p class="wf-kind">${kicker}</p>` : ''}<h2 id="workflowTitle" class="wf-title">${title}</h2>${body}<p class="wf-error" role="alert"></p></div>`
        : html`${lead}<div class="wf-head"><h2 id="workflowTitle">${title}</h2>${button('close', '닫기')}</div>${body}<p class="wf-error" role="alert"></p>`;
    if (!dialog.open) dialog.showModal();
}

// 본사 소속 표시 — 서버(hqMessages create)가 쓰고 클라이언트는 읽기만 한다(apartments/{aptId} 쓰기 규칙 없음).
//   ponytail: 이것은 '함수를 부를지' 고르는 힌트일 뿐 권한이 아니다. 권한은 서버가 매번 orgs/{orgId}/buildings 로 다시 본다.
//   없으면 5분에 한 번만 다시 확인한다(첫 공지를 받은 뒤 새로고침 없이도 뜨게).
async function hqLinked() {
    if (state.hqLinked) return true;
    if (Date.now() - linkCheckedAt < 300000) return false;
    linkCheckedAt = Date.now();
    const snap = await withTimeout(db.collection('apartments').doc(APT_ID).get(), 10000, '현장 정보를 불러오지 못했습니다.');
    return state.hqLinked = !!snap.data()?.hqInboxAt;
}

export function loadHqInbox(callback) {
    refreshFeed = callback || refreshFeed;
    if (!auth.currentUser || state.currentUserRole !== 'manager' || !APT_ID) return;
    const owner = auth.currentUser.uid + ':' + APT_ID;
    if (inboxFor !== owner) { sessionSeq++; inboxFor = owner; inboxAt = 0; linkCheckedAt = 0; state.hqLinked = false; state.hqInbox = []; state.hqInboxError = ''; inboxLoading = null; inboxHasStandards = false; }
    if (inboxLoading || Date.now() - inboxAt < 30000) return inboxLoading;
    const seq = sessionSeq, user = auth.currentUser;
    inboxLoading = (async () => {
        try {
            // ★본사가 없는 현장은 여기서 끝난다 — 함수 호출 0 · 오류 상자 0
            if (!(await hqLinked())) return;
            const data = await request({ action: 'list' });
            if (seq !== sessionSeq || auth.currentUser !== user) return;
            // older = 최근 30건 밖의 아직 처리할 것(messages.js) — 안 넣으면 '새로 확인할 알림 없음'이 된다
            state.hqInbox = [...data.messages, ...(data.older || [])]; state.hqInboxMore = !!data.cursor; state.hqInboxError = ''; inboxAt = Date.now();
            inboxHasStandards = data.hasStandards ?? hasStandard(data.messages);
        } catch (e) {
            // 소속 확인 단계의 실패(오프라인 등)는 조용히 넘긴다 — 본사 없는 현장에 오류 상자를 띄우지 않는다
            if (seq === sessionSeq && auth.currentUser === user && state.hqLinked) state.hqInboxError = e.message;
        } finally {
            if (seq === sessionSeq) { inboxLoading = null; if (state.hqLinked) refreshFeed?.(); }
        }
    })();
    return inboxLoading;
}

export function pendingInbox() {
    return (state.hqInbox || []).filter(m => !m.receipts?.[APT_ID]?.readAt || (m.kind === 'task' && m.receipts?.[APT_ID]?.status !== 'done')).sort(urgentFirst);
}

// 오늘 챙길 일의 본사 묶음. 처리할 것이 없어도 소속 현장이면 지난 공지로 가는 길을 남긴다.
export function renderInboxNotice() {
    if (!state.hqLinked) return '';
    // 받은 회사 기준 여부는 최근 공지 30건과 별개다.
    const std = inboxHasStandards ? button('standards', '회사 기준 보기') : '';
    if (state.hqInboxError) return html`<div class="tdy-sec"><div class="tdy-sec-hd"><span>본사 공지·업무지시</span></div><p class="wf-meta">${state.hqInboxError}</p>${button('messages', '다시 불러오기')}${std}</div>`;
    const pending = pendingInbox();
    if (!pending.length) return state.hqInbox?.length || inboxHasStandards ? html`<div class="tdy-sec"><div class="tdy-sec-hd"><span>본사 공지·업무지시</span></div><p class="wf-meta">새로 확인할 본사 알림이 없습니다.</p>${button('messages', '지난 본사 알림 보기')}${std}</div>` : '';
    return html`<div class="tdy-sec"><div class="tdy-sec-hd"><span>본사 공지·업무지시</span><span class="tdy-sec-n">${pending.length}${state.hqInboxMore ? '+' : ''}건</span></div>${pending.slice(0, 3).map(m => html`<button type="button" class="wf-msg" data-action="workflowAction" data-op="detail" data-id="${m.id}"><strong>${titleTags(m, m.receipts?.[APT_ID])}${m.title}</strong><span class="wf-meta">${kindText(m)} · ${!m.receipts?.[APT_ID]?.readAt ? '미확인' : m.kind === 'standard' ? '확인함' : STATUS[m.receipts[APT_ID].status]}${dueText(m, m.receipts?.[APT_ID])}</span></button>`)}${button('messages', '본사 알림 전체 보기')}${std}</div>`;
}

async function openMessages(more = false) {
    const ticket = ++viewSeq;
    const user = auth.currentUser;
    if (!user) return uiAlert('로그인이 필요합니다.');
    hqMode = state.currentUserRole === 'hq';
    if (!more) { list = []; cursor = null; show('공지·업무지시', html`<p>불러오는 중…</p>`, '', true, '', 'messages'); }
    try {
        const data = await request({ action: 'list', ...(more && cursor ? { cursor } : {}) });
        if (auth.currentUser !== user || !dialog.open || ticket !== viewSeq) return;
        list = [...new Map([...list, ...data.messages, ...(data.older || [])].map(m => [m.id, m])).values()]; cursor = data.cursor;   // older — '처리할 것'에 오래된 미결도
        if (!hqMode && !more) inboxHasStandards = data.hasStandards ?? hasStandard(list);
        if (hqMode && !more) canPreview = !!data.canPreview;   // '완료 시 제출' 칸 — 서버가 정한다(옛 서버는 값이 없어 꺼짐)
        showList();
    } catch (e) { error(e.message); }
}

// 현장 한 곳의 상태 → [글자, 꾸밈]. 공지는 읽음만, 업무지시는 처리 상태(+본사 확인 · 기한 지남)
function badge(m, r) {
    if (m.kind === 'task' && r?.status === 'done') return [r.checkedAt ? '본사 확인' : '완료', 'is-ok'];
    if (revising(m, r)) return ['보완 요청', 'is-new'];
    if (overdue(m, r)) return ['기한 지남', 'is-new'];
    if (!r?.readAt) return ['미확인', 'is-new'];
    if (m.kind !== 'task') return ['확인함', ''];
    return r.status === 'progress' ? ['진행중', 'is-doing'] : ['처리 전', ''];
}
// 현장 '내 상태' — 처리 상태만. 기한 지남은 기한 칸이 말한다(같은 사실 한 번 · 골조 ③)
function statusBadge(m, r) {
    if (m.kind === 'task' && r?.status === 'done') return [r.checkedAt ? '본사 확인' : '완료', 'is-ok'];
    if (revising(m, r)) return ['보완 요청', 'is-new'];
    if (!r?.readAt) return ['미확인', 'is-new'];
    if (m.kind !== 'task') return ['확인함', ''];
    return r.status === 'progress' ? ['진행중', 'is-doing'] : ['처리 전', ''];
}
// 기한 한 줄 — 남은 날·지난 날을 같이 말한다(날짜만 보고 셈하게 두지 않는다). 지남 표시는 새 기능을 여는 본사만(overdue)
function dueLine(m, r) {
    if (!m.due) return '';
    const days = Math.round((Date.parse(m.due) - Date.parse(getTodayStr())) / 864e5);
    if (overdue(m, r)) return html`<span class="wf-due is-late">기한 ${dateKo(m.due)} · ${-days}일 지남</span>`;
    if (m.kind === 'task' && r?.status === 'done' || days < 0) return html`<span class="wf-due">기한 ${dateKo(m.due)}</span>`;
    return html`<span class="wf-due">기한 ${dateKo(m.due)} · ${days ? days + '일 남음' : '오늘까지'}</span>`;
}
const isOpenForMe = m => { const [t] = badge(m, m.receipts?.[APT_ID]); return ['미확인', '처리 전', '진행중', '기한 지남', '보완 요청'].includes(t); };

// 공지·업무지시 목록 — 한 건 = 카드 한 장. 현장은 '처리할 것'을 먼저 묶고(나머지는 아래 '지난 알림'), 본사는 받은 곳 대비 완료 수
function showList() {
    if (hqMode) return showHqList();
    // 회사 기준은 판마다 메시지라 여기 섞으면 같은 기준이 여러 장 뜬다 — '회사 기준' 단추로 따로 본다(오늘 화면의 미확인 알림은 그대로)
    const items = list.filter(m => m.kind !== 'standard');
    const card = m => {
        const rs = Object.values(m.receipts || {}), done = rs.filter(r => r.status === 'done').length, read = rs.filter(r => r.readAt).length;
        const late = hqMode ? rs.filter(r => overdue(m, r)).length : 0;
        const side = hqMode ? (late ? html`<span class="wf-badge is-new">${late}곳 기한 지남</span>` : m.kind === 'task' ? html`<span class="wf-badge ${done === rs.length ? 'is-ok' : ''}">완료 ${done}/${rs.length}</span>` : html`<span class="wf-badge">확인 ${read}/${rs.length}</span>`) : (([t, c]) => html`<span class="wf-badge ${c}">${t}</span>`)(statusBadge(m, rs[0]));
        return html`<div class="wf-card"><button type="button" class="wf-card-open" data-action="workflowAction" data-op="detail" data-id="${m.id}"><span class="wf-card-title">${titleTags(m, hqMode ? null : rs[0])}${m.title}</span>
            <span class="wf-card-sub"><span class="wf-chip">${kindText(m)}</span>${m.kind === 'task' ? dueLine(m, hqMode ? null : rs[0]) : html`<span class="wf-meta">${dayOnly(m.createdAt)}</span>`}</span></button>${side}</div>`;
    };
    const needsAttention = hqMode ? m => Object.values(m.receipts || {}).some(r => overdue(m, r)) : isOpenForMe;
    const todo = items.filter(needsAttention).sort(urgentFirst), rest = items.filter(m => !needsAttention(m));
    const showStandards = hqMode ? hasStandard(list) : inboxHasStandards || hasStandard(list);
    show('공지·업무지시', html`${hqMode || showStandards ? html`<div class="wf-card-actions">${hqMode ? button('compose', '새로 보내기', 'class="wf-primary"') : ''}${showStandards ? button('standards', '회사 기준 보기') : ''}</div>` : ''}
        ${!items.length ? html`<p class="wf-std-empty">${hqMode ? '보낸 공지·업무지시 없음' : '받은 공지·업무지시 없음'}</p>` : ''}
        ${todo.length ? html`${hqMode ? html`<h2 class="wf-group">기한 지난 업무지시 <span>${todo.length}</span></h2>` : html`<h3 class="wf-group">처리할 것 <span>${todo.length}</span></h3>`}<div class="wf-cards">${todo.map(card)}</div>` : ''}
        ${rest.length ? html`${hqMode ? (todo.length ? html`<h2 class="wf-group">최근 공지·업무지시</h2>` : '') : html`<h3 class="wf-group">${todo.length ? '지난 알림' : '모두 처리함'}</h3>`}<div class="wf-cards">${rest.map(card)}</div>` : ''}
        ${cursor ? html`<div class="wf-more">${button('more', '이전 알림 더 보기')}</div>` : ''}`, '', true);
}

// 본사 목록(12-03 골조 ③) — 그룹웨어 게시판처럼 폴더 탭 + 표. 한 행 = 지시 하나, 급한 것(기한 지남)이 위.
//   ★행은 wf-card 가 아니다(그 이름엔 display:flex 가 걸려 표가 깨진다). 제목 단추만 wf-card-open 으로 같은 길
const FOLDERS = [['all', '전체'], ['urgent', '긴급'], ['open', '진행중'], ['late', '기한 지남'], ['check', '확인 대기'], ['short', '제출 부족'], ['done', '끝난 지시'], ['notice', '공지']];
function folderOf(m) {
    if (m.kind !== 'task') return new Set(['all', 'notice']);
    const rs = Object.values(m.receipts || {}), out = new Set(['all']);
    out.add(rs.length && rs.every(r => r.status === 'done') ? 'done' : 'open');
    if (rs.some(r => overdue(m, r))) out.add('late');
    if (m.preview && rs.some(r => r.status === 'done' && !r.checkedAt)) out.add('check');
    if (rs.some(r => short(m, r))) out.add('short');
    if (m.urgent) out.add('urgent');
    return out;
}
// 본사 앱 메뉴 열(12-03 B안 골조) — 묶음을 왼쪽 세로 메뉴로. 웹 테마(데모·QA)에서만 보이고 목록의 위 탭은 숨는다(hq.css). 파일럿은 탭 그대로
//   상세·작성에서도 같은 열 — 지금 묶음(hqFolder)이 선택된 채로 남아 '어디서 왔는지'를 말한다. 목록을 아직 안 받았으면 숫자 없이
function hqAppMenu(section = 'messages') {
    const item = (op, label, n) => button(op, html`<span>${label}</span>${n ? html`<em>${n}</em>` : ''}`, 'aria-pressed="true"');
    if (section === 'standards') return html`<nav class="wf-appmenu" aria-label="회사 기준 메뉴"><h2>회사 기준</h2>${stdPublish ? button('compose', '새 기준 올리기', 'class="wf-appmenu-new" data-std="1"') : ''}${item('standards', '전체 기준', stdCounts.size)}</nav>`;
    if (section === 'duties') return html`<nav class="wf-appmenu" aria-label="교육·자격 기한 메뉴"><h2>교육·자격 기한</h2>${button('dutyEdit', '기한 등록', 'class="wf-appmenu-new"')}${item('duties', '전체 기한', duties.length)}</nav>`;
    const items = list.filter(m => m.kind !== 'standard'), n = k => items.filter(m => folderOf(m).has(k)).length;
    const folders = FOLDERS.filter(([k]) => !['short', 'urgent'].includes(k) || canPreview);
    return html`<nav class="wf-appmenu" aria-label="업무지시 메뉴"><h2>공지·업무지시</h2>${button('compose', '새 업무지시', 'class="wf-appmenu-new"')}<p class="wf-appmenu-grp">보낸 글</p>${folders.map(([k, l]) => button('folder', html`<span>${l}</span>${n(k) ? html`<em>${n(k)}</em>` : ''}`, html`data-folder="${k}" aria-pressed="${k === hqFolder}"`))}</nav>`;   // 회사 기준은 레일의 제 앱으로(12-06 — 예전 '규정·양식' 바로가기는 뺌)
}
function showHqList() {
    const items = list.filter(m => m.kind !== 'standard');
    const folders = FOLDERS.filter(([k]) => !['short', 'urgent'].includes(k) || canPreview);
    if (!folders.some(([k]) => k === hqFolder)) hqFolder = 'all';
    const late = m => Object.values(m.receipts || {}).filter(r => overdue(m, r)).length;
    const rows = items.filter(m => folderOf(m).has(hqFolder)).sort((a, b) => (late(b) > 0) - (late(a) > 0) || urgentFirst(a, b));   // 같은 무리 안은 받은 순서(최근 먼저) 그대로
    const progress = m => {
        const rs = Object.values(m.receipts || {}), done = rs.filter(r => r.status === 'done').length, read = rs.filter(r => r.readAt).length, n = late(m), lack = rs.filter(r => short(m, r)).length, back = rs.filter(r => revising(m, r)).length;
        if (m.kind !== 'task') return html`<span class="wf-badge">확인 ${read}/${rs.length}</span>`;
        return html`${n ? html`<span class="wf-badge is-new">${n}곳 기한 지남</span>` : html`<span class="wf-badge ${done === rs.length ? 'is-ok' : ''}">완료 ${done}/${rs.length}</span>`}${lack ? html` <span class="wf-short">제출 부족 ${lack}</span>` : ''}${back ? html` <span class="wf-short">보완 요청 ${back}</span>` : ''}`;
    };
    const showStandards = hasStandard(list);
    const n = k => items.filter(m => folderOf(m).has(k)).length;
    show(html`${folders.find(([k]) => k === hqFolder)?.[1] || '전체'}<small>${rows.length}건</small>`, html`<div class="wf-card-actions">${button('compose', '새 업무지시', 'class="wf-primary"')}${showStandards ? button('standards', '회사 기준 보기') : ''}</div>
        <div class="wf-tabs" role="group" aria-label="목록 묶음">${folders.map(([k, l]) => button('folder', html`${l} <span>${n(k)}</span>`, html`data-folder="${k}" aria-pressed="${k === hqFolder}"`))}</div>
        ${rows.length ? html`<div class="wf-table-scroll"><table class="wf-receipts wf-list"><thead><tr><th>구분</th><th>제목</th><th>기한</th><th>진행</th><th>보낸 날</th></tr></thead><tbody>${rows.map(m => html`<tr>
            <td>${kindText(m)}</td><td><button type="button" class="wf-card-open" data-action="workflowAction" data-op="detail" data-id="${m.id}">${titleTags(m, null)}${m.title}</button></td>
            <td>${m.kind === 'task' && m.due ? dateKo(m.due) : '—'}</td><td>${progress(m)}</td><td>${dayOnly(m.createdAt)}</td></tr>`)}</tbody></table></div>`
            : html`<p class="wf-std-empty">${items.length ? '이 묶음에 해당하는 글 없음' : '보낸 공지·업무지시 없음'}</p>`}
        ${cursor ? html`<div class="wf-more">${button('more', '이전 알림 더 보기')}</div>` : ''}`, '', true, '', 'messages');
}

// 본문 뼈대(12-06 · 대표가 받는 알파브라더스 안내 메일의 ■ 칸 틀). 비워 둔 칸은 보낼 때 뺀다(mailBody)
const BODY_SKELETON = '■ 처리 내용\n- \n\n■ 유의사항\n- ';
// 보낼 본문 — 빈 칸(■ 제목 아래 '- '뿐)은 빼고, 업무지시면 ■ 제출 칸을 처리 기한·완료 시 제출에서 만들어 붙인다(이미 적었으면 두지 않음)
function mailBody(body, req, due) {
    const parts = body.replace(/\r\n/g, '\n').split(/\n(?=■)/).map(p => p.trim()).filter(p => !/^■[^\n]*(\n[-\s]*)*$/.test(p) && p !== '-');
    const extra = [...req.map(k => '- ' + reqLabel(k)), ...(due ? ['- 기한: ' + dateKo(due) + '까지'] : [])];
    if (!parts.length) return '';   // 뼈대만 남았으면 빈 본문 — '내용 입력 필요'로 막힌다
    if (extra.length && !parts.some(p => p.startsWith('■ 제출'))) parts.push('■ 제출\n' + extra.join('\n'));
    return parts.join('\n\n');
}

// 고른 현장 수 — 찾기로 가려진 현장도 센다(가려도 고른 건 그대로 보낸다)
function countSites() {
    const n = dialog?.querySelector('#wfSiteCount'); if (!n) return;
    const all = dialog.querySelectorAll('[name=wfSite]');
    n.textContent = `${[...all].filter(x => x.checked).length} / ${all.length}곳 선택`;
}

// std = 회사 기준 올리기(회사 기준 목록에서만 온다) — { key, title } 가 있으면 그 기준의 새 판. 기준은 회사 전체 것이라 현장을 다 골라 둔다
function compose(std = null) {
    composeId = crypto.randomUUID();
    // 골조 ①(12-03) — 그룹웨어 기안·글쓰기처럼 회색 이름 칸 + 값 칸 표. 기본 구분은 업무지시(이 화면의 주 용도)
    //   wf-due-field 줄은 공지를 고르면 숨는다(workflow.css :has) — 기한·완료 시 제출은 업무지시만
    const row = formRow, sites = state.hqSites || [];
    const kindRows = std ? '' : html`${row('구분', html`<div class="wf-seg" role="radiogroup" aria-label="구분"><label><input type="radio" name="wfKind" value="task" checked>업무지시</label><label><input type="radio" name="wfKind" value="notice">공지</label></div>`)}`;
    const taskRows = std ? '' : html`${row('처리 기한', html`<input type="date" id="wfDue">`, 'wf-due-field', 'wfDue')}
        ${canPreview ? row('긴급', html`<div class="wf-checks"><label><input type="checkbox" id="wfUrgent">긴급</label></div>`, 'wf-due-field') : ''}
        ${canPreview ? row('완료 시 제출', html`<div class="wf-checks" role="group" aria-label="완료 시 제출">${REQUIRE.map(([v, l]) => html`<label><input type="checkbox" name="wfRequire" value="${v}">${l}</label>`)}</div>`, 'wf-due-field') : ''}`;
    show(std ? (std.key ? '새 판 올리기' : '회사 기준 올리기') : '공지·업무지시 작성', html`${std ? html`<input type="hidden" id="wfKind" value="standard">${std.key ? html`<input type="hidden" id="wfKey" value="${std.key}">` : ''}` : ''}
        <div class="wf-table-scroll"><table class="wf-form"><tbody>${kindRows}
        ${row('제목', html`<input id="wfTitle" type="text" maxlength="200" value="${std?.title || ''}" placeholder="${std ? '예: 관리사무소 복무 규정' : '예: 소화기 점검표 제출'}">`, '', 'wfTitle')}
        ${row('현장', sitesField(sites, () => !!std))}
        ${taskRows}
        ${row('파일 첨부', html`<input id="wfFiles" type="file" accept="${ACCEPT}" multiple>`, '', 'wfFiles')}
        ${row(std ? (std.key ? '이번 판에서 바뀐 점' : '설명') : '내용', html`<textarea id="wfBody" rows="8" maxlength="6000">${std ? '' : BODY_SKELETON}</textarea>${std ? '' : html`<p class="wf-meta">■ 제출 줄은 처리 기한·완료 시 제출에서 자동 · 비워 둔 칸은 빼고 보냄</p>`}`, '', 'wfBody')}
        </tbody></table></div>
        <div class="wf-actbar"><p class="wf-error" role="alert"></p>${button('send', '선택한 현장에 보내기', 'class="wf-primary"')}</div>`,
        std ? button('standards', '회사 기준', 'class="wf-back"') : button('messages', '목록', 'class="wf-back"'), true, '', std ? 'standards' : 'messages');
    bindSitesField();
}

// 작성 표 한 줄 — 그룹웨어 기안·글쓰기처럼 회색 이름 칸 + 값 칸(업무지시 작성 · 기한 등록 공용)
const formRow = (label, field, cls = '', forId = '') => html`<tr class="${cls}"><th scope="row">${forId ? html`<label for="${forId}">${label}</label>` : label}</th><td>${field}</td></tr>`;

// 현장 고르기 칸 — 현장이 많으면 이름 찾기 칸 + 높이를 묶은 목록. 칩을 다 펼치면 작성 화면이 현장 목록으로 덮인다(12-06)
//   ponytail: 이름 글자 포함으로만 찾는다. 지역·묶음(권역) 고르기는 현장에 그런 값이 생기면 더한다
function sitesField(sites, isChecked) {
    const many = sites.length > 12, n = sites.filter(isChecked).length;
    return html`${many ? html`<input type="search" id="wfSiteFind" class="wf-site-find" placeholder="현장 이름으로 찾기" aria-label="현장 이름으로 찾기">` : ''}<div class="wf-sites${many ? ' is-many' : ''}">${sites.map(s => html`<label class="wf-site"><input type="checkbox" name="wfSite" value="${s.aptId}" ${html.raw(isChecked(s) ? 'checked' : '')}>${s.name}</label>`)}</div>
        <div class="wf-sites-foot">${button('selectAll', '전체 선택 / 해제', 'class="wf-text-btn"')}<span class="wf-meta" id="wfSiteCount" aria-live="polite">${n} / ${sites.length}곳 선택</span></div>`;
}
function bindSitesField() {
    const form = dialog.querySelector('.wf-form');   // 그릴 때마다 새 노드 — 쌓이지 않는다
    form?.addEventListener('input', e => { if (e.target.id === 'wfSiteFind') { const q = e.target.value.trim(); dialog.querySelectorAll('.wf-sites .wf-site').forEach(l => { l.hidden = !!q && !l.textContent.includes(q); }); } });
    form?.addEventListener('change', countSites);
}

// 회사 기준 목록 — 기준마다 가장 최근 판. 올리기 버튼은 서버가 허락할 때만(canPublish · 데모 본사 먼저)
async function openStandards() {
    const ticket = ++viewSeq, user = auth.currentUser;
    if (!user) return uiAlert('로그인이 필요합니다.');
    hqMode = state.currentUserRole === 'hq';
    show('회사 기준', html`<p>불러오는 중…</p>`, '', true, '', 'standards');
    try {
        const { standards, canPublish } = await request({ action: 'standards' });
        if (auth.currentUser !== user || !dialog.open || ticket !== viewSeq) return;
        standards.forEach(s => stdCounts.set(s.key, s.count)); stdPublish = !!canPublish;
        // 한 기준 = 카드 한 장. 현장은 제목·등록일·확인 여부만, 본사는 판 수·열람 수와 '새 판 올리기'
        const stdRow = s => { const m = s.latest, rs = Object.values(m.receipts || {}), read = rs.filter(r => r.readAt).length;
            return html`<tr class="wf-std"><td><button type="button" class="wf-card-open" data-action="workflowAction" data-op="detail" data-id="${m.id}">${m.title}</button></td><td>${s.count}판 · 최근 판 열람 ${read}/${rs.length}</td><td>${dayOnly(m.createdAt)}</td>
                <td>${canPublish ? button('compose', '새 판 올리기', html`data-std="1" data-key="${s.key}" data-title="${m.title}"`) : ''}</td></tr>`; };
        if (hqMode && hqPage) return show(html`전체 기준<small>${standards.length}건</small>`, html`${canPublish ? html`<div class="wf-card-actions">${button('compose', '새 기준 올리기', 'class="wf-primary" data-std="1"')}</div>` : ''}
            ${standards.length ? html`<div class="wf-table-scroll"><table class="wf-receipts wf-list"><thead><tr><th>기준 이름</th><th>판 · 열람</th><th>최근 판 올린 날</th><th></th></tr></thead><tbody>${standards.map(stdRow)}</tbody></table></div>`
                : html`<p class="wf-std-empty">올린 회사 기준 없음</p>`}`, '', true, '', 'standards');
        show('회사 기준', html`${hqMode ? '' : html`<p class="wf-note">본사 규정·양식 · 최신 판만 표시</p>`}
            ${canPublish ? html`<div class="wf-card-actions">${button('compose', '새 기준 올리기', 'class="wf-primary" data-std="1"')}</div>` : ''}
            ${standards.length ? html`<div class="wf-cards">${standards.map(s => {
                const m = s.latest, rs = Object.values(m.receipts || {}), read = rs.filter(r => r.readAt).length;
                return html`<div class="wf-card wf-std"><button type="button" class="wf-card-open" data-action="workflowAction" data-op="detail" data-id="${m.id}"><span class="wf-card-title">${m.title}</span><span class="wf-meta wf-card-sub">${hqMode ? `${s.count}판 · 최근 판 열람 ${read}/${rs.length} · ${dayOnly(m.createdAt)}` : `${dayOnly(m.createdAt)} ${s.count > 1 ? '개정' : '등록'}`}</span></button>${hqMode
                    ? (canPublish ? button('compose', '새 판 올리기', html`data-std="1" data-key="${s.key}" data-title="${m.title}"`) : '')
                    : html`<span class="wf-badge${read ? '' : ' is-new'}">${read ? '확인함' : '미확인'}</span>`}</div>`;
            })}</div>` : html`<p class="wf-std-empty">${hqMode ? '올린 회사 기준 없음' : '받은 회사 기준 없음'}</p>`}`, '', true);
    } catch (e) { error(e.message); }
}

async function fileData(input) {
    const files = [...(input?.files || [])];
    if (files.length > 5 || files.reduce((n, f) => n + f.size, 0) > 6 * 1024 * 1024) throw new Error('첨부는 5개·전체 6MB까지 가능합니다.');
    return Promise.all(files.map(async f => ({ name: f.name, data: await new Promise((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(reader.result.split(',')[1]); reader.onerror = () => reject(new Error('첨부를 읽지 못했습니다.')); reader.readAsDataURL(f);
    }) })));
}

async function detail(id) {
    const ticket = ++viewSeq;
    const user = auth.currentUser; hqMode = state.currentUserRole === 'hq';
    if (current?.id !== id) rowFilter = 'all';   // 다른 지시를 열면 현장 묶음은 '전체'부터
    show('공지·업무지시', html`<p>불러오는 중…</p>`, '', true, '', 'messages');   // 앱 메뉴 열을 먼저 그려 둔다 — 받는 동안 왼쪽이 사라졌다 생기지 않게
    try {
        const data = await request({ action: 'detail', id });
        if (auth.currentUser !== user || !dialog.open || ticket !== viewSeq) return;
        current = data.message; replyId = crypto.randomUUID(); renderDetail();
    } catch (e) { error(e.message); }
}

// ③ 핵심 사실 칸(골조 11-19) — { l 이름표, v 값 | badge [글자, 꾸밈], s 보조, hot 지남 강조, bar 0~1 }.
//   기한·상태·날짜처럼 '읽고 판단할 사실'은 여기에만 둔다 — 제목 옆·본문·버튼 옆에 되풀이하지 않는다
const facts = cells => html`<div class="wf-facts">${cells.filter(Boolean).map(c => html`<div class="wf-fact"><span class="l">${c.l}</span>${c.badge ? html`<span class="wf-badge ${c.badge[1]}">${c.badge[0]}</span>` : html`<span class="v">${c.v}</span>`}${c.bar === undefined ? '' : html`<span class="wf-meter"><i style="width:${Math.round(c.bar * 100)}%"></i></span>`}${c.s ? html`<span class="s${c.hot ? ' is-hot' : ''}">${c.s}</span>` : ''}</div>`)}</div>`;
// 기한 칸 — 남은 날·지난 날을 셈해서 말한다. 지남(빨강)은 새 기능을 여는 본사(overdue)만, 끝난 일엔 보조 줄 없음
function dueFact(m, r, lateAny = null) {
    if (!m.due) return null;
    const days = daysTo(m.due), late = lateAny ?? overdue(m, r), done = m.kind === 'task' && r?.status === 'done';
    return { l: '기한', v: dateKo(m.due), s: done ? '' : days < 0 ? (m.preview ? `${-days}일 지남` : '') : days ? `${days}일 남음` : '오늘까지', hot: !!late };
}
// 본사 상세(11-19 · Codex 웹 시안 전체 상세 p110 를 옮김) — 제목 아래 상태 칩·메타 한 줄, 본문 오른쪽에 '세부 정보'(같은 사실 칸을 이름–값으로)
const stateLine = (b, meta) => html`<div class="wf-meta-line"><span class="wf-badge ${b[1]}">${b[0]}</span><span class="wf-meta">${meta}</span></div>`;
// 열람 표시(사용자 11-19 "안읽음 읽음 보다 아이콘으로") — 읽음 = 초록 체크, 안 읽음 = 빈 원. 시각은 마우스를 올리면(title)
const READ_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.7L16 9.5"/></svg>', UNREAD_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/></svg>';
const readMark = r => r.readAt ? html`<span class="wf-read is-read" role="img" title="${stamp(r.readAt)} 읽음" aria-label="${stamp(r.readAt)} 읽음">${html.raw(READ_ICON)}</span>` : html`<span class="wf-read" role="img" title="안 읽음" aria-label="안 읽음">${html.raw(UNREAD_ICON)}</span>`;
const detailGrid = (main, cells) => html`<div class="wf-detail"><div class="wf-detail-main">${main}</div><aside class="wf-props" aria-label="세부 정보"><h3>세부 정보</h3>${facts(cells)}</aside></div>`;
const fileRow = (f, i) => html`<button type="button" class="wf-doc-file" data-action="workflowAction" data-op="file" data-index="${i}"><span>${f.name}</span><span class="wf-meta">${Math.ceil(f.size / 1024)}KB · 내려받기</span></button>`;
const logList = (title, items) => items.length ? html`<h3 class="wf-group">${title} <span>${items.length}</span></h3><ol class="wf-log">${items}</ol>` : '';

// 내 기록에서 가져오기(12-03 골조 ②) — 이미 쓴 일지 줄·상신한 결재 문서를 체크해 회신에 붙인다(회신용으로 다시 쓰지 않는다).
//   일지 사진은 줄이 아니라 그날 일지에 붙어 있어 그 일지의 줄을 하나라도 고르면 따라간다(서버도 일지째 센다).
//   ponytail: 화면이 이미 받아 둔 이번 달 일지(state.logsData)·결재 문서만 — 지난달 기록이 필요해지면 조회를 더한다.
//   ponytail: 골조의 '새로 올린 사진은 그날 일지에도 남는다'는 아직 — 일지 저장 경로를 건드리는 일이라 따로 확인받는다(관문 3).
const UNIT = { photo: '장', log: '줄', approval: '건' };
const evidenceText = (req, got) => '제출 항목: ' + req.map(k => `${reqLabel(k)} ${got[k] || 0}${UNIT[k]} ${got[k] ? '✓' : '— 필요'}`).join(' · ');
function myRecords(req) {
    const photos = d => (d.workPhotos || d.photos || []).length;
    const logs = (state.currentMonthLogs || state.logsData || []).slice(0, 14).flatMap(d => logLines(d.content).map((t, i) => ({ d, t, i }))).slice(0, 30);
    const docs = (state.approvalsData || []).filter(r => r.status !== '임시저장').slice(0, 10);
    return html`<details class="wf-more-fields"${html.raw(req.length ? ' open' : '')}><summary>내 기록에서 가져오기 · 사진·파일</summary>
        ${logs.length || docs.length ? html`<div class="wf-table-scroll"><table class="wf-receipts wf-evi"><thead><tr><th><span class="sr-only">고르기</span></th><th>날짜</th><th>내 기록</th><th>사진</th></tr></thead><tbody>
            ${logs.map(({ d, t, i }) => html`<tr><td><input type="checkbox" name="wfEvi" value="workLogs|${d.id}|${i}" data-doc="${d.id}" data-photos="${photos(d)}" aria-label="${dateKo(d.date)} 일지 — ${t}"></td><td>${dateKo(d.date)}</td><td>${t}</td><td>${i === 0 && photos(d) ? `${photos(d)}장` : ''}</td></tr>`)}
            ${docs.map(r => html`<tr><td><input type="checkbox" name="wfEvi" value="approvals|${r.id}" aria-label="결재 문서 — ${r.title}"></td><td></td><td>결재 문서 · ${r.title}</td><td></td></tr>`)}
        </tbody></table></div>` : html`<p class="wf-meta">이번 달에 적은 일지·결재 문서가 없습니다.</p>`}
        <label>사진·파일 새로 올리기<input type="file" id="wfReplyFiles" accept="${ACCEPT}" multiple></label>
        ${req.length ? html`<p class="wf-meta" id="wfEviNote" aria-live="polite">${evidenceText(req, {})}</p>` : ''}</details>`;
}
// 고를 때마다 제출 항목 줄을 다시 센다 — 서버 evidenceOf 와 같은 셈(사진 = 새로 올린 사진 + 고른 일지의 사진, 일지째 한 번)
function evidenceNote(req) {
    const note = dialog?.querySelector('#wfEviNote'); if (!note) return;
    const picked = [...dialog.querySelectorAll('[name=wfEvi]:checked')], docs = new Map();
    picked.filter(n => n.dataset.doc).forEach(n => docs.set(n.dataset.doc, Number(n.dataset.photos) || 0));
    const images = [...(document.getElementById('wfReplyFiles')?.files || [])].filter(f => /^image\/(jpeg|png)$/.test(f.type)).length;
    note.textContent = evidenceText(req, { photo: images + [...docs.values()].reduce((a, b) => a + b, 0), log: picked.filter(n => n.value.startsWith('workLogs|')).length, approval: picked.filter(n => n.value.startsWith('approvals|')).length });
}

// 공지·업무지시 한 건 — 골조 6칸: ①위 막대 ②종류·제목 ③사실 칸 ④본문 ⑤기록(본사는 현장별 표) ⑥아래 행동 막대.
//   상태가 바뀌면 ③의 '내 상태'와 ⑥의 행동만 바뀐다. 문구는 개조식(사용자 11-19 "존대는 개조식으로")
function renderDetail() {
    const m = current; if (!m) return;
    if (m.kind === 'standard') return renderStandard(m);
    const task = m.kind === 'task', checkable = m.preview && task;   // 본사 '확인' 칸 — 새 기능을 여는 본사의 업무지시만(서버도 막는다)
    let fileIndex = 0;   // 서버 DTO 첨부 순서(본문 → 회신)와 같은 번호
    const file = f => fileRow(f, fileIndex++);
    const replies = m.replies || [], mine = m.receipts?.[APT_ID];
    const doc = html`<div class="wf-doc"><p class="wf-copy">${m.body}</p>${(m.files || []).length ? html`<div class="wf-doc-files">${(m.files || []).map(file)}</div>` : ''}</div>`;
    // 연결 기록 — 여러 개면 하나씩(12-03 · 줄을 고른 일지는 그 줄을 보인다). 옛 회신은 link 하나
    const linkBtn = (r, l, i) => button('linked', l.collection === 'workLogs' ? (l.text ? `${dateKo(l.date)} 일지 · ${l.text}` : '연결된 업무일지 열기') : '연결된 결재 문서 열기', html`class="wf-text-btn wf-linked" data-reply-id="${r.id}" data-link-index="${i}"`);
    const reply = (r, who) => html`<li class="wf-log-item"><div class="wf-log-hd"><strong>${who}</strong>${r.status === 'comment' ? html`<span class="wf-badge">질문</span>` : html`<span class="wf-badge ${r.status === 'done' ? 'is-ok' : r.status === 'revise' ? 'is-new' : 'is-doing'}">${STATUS[r.status]}</span>`}<span class="wf-meta">${stamp(r.at)}</span></div>
        <p class="wf-copy">${r.text}</p>${(r.links || (r.link ? [r.link] : [])).map((l, i) => linkBtn(r, l, i))}${(r.files || []).map(file)}</li>`;
    const back = button('messages', '목록', 'class="wf-back"');

    if (hqMode) {
        // 본사 — 급한 현장이 위로: 기한 지남 → 미확인 → 처리 전 → 진행중 → 완료(확인 대기) → 본사 확인
        const RANK = { '기한 지남': 0, '보완 요청': 0.5, '미확인': 1, '처리 전': 2, '진행중': 3, '완료': 4, '확인함': 5, '본사 확인': 6 };
        // 제출 부족은 같은 '완료' 안에서 위로(골조 ③ — 미확인 → 제출 부족 → 확인 대기 → 본사 확인)
        const rank = x => short(m, x.r) ? 3.5 : RANK[x.b[0]];
        const all = Object.entries(m.receipts || {}).map(([aptId, r]) => ({ aptId, r, b: badge(m, r), last: replies.filter(x => x.aptId === aptId).at(-1) })).sort((a, b) => rank(a) - rank(b));
        const n = all.length, count = f => all.filter(x => f(x.r)).length, done = count(r => r.status === 'done'), late = count(r => overdue(m, r)), read = count(r => r.readAt);
        const req = task ? m.require || [] : [];
        // 표 위 묶음 탭 — 완료 시 제출이 있는 지시만(현장 수가 늘면 부족한 곳만 골라 보게)
        const ROWS = [['all', '전체', () => true], ['unread', '미확인', r => !r.readAt], ['short', '제출 부족', r => short(m, r)], ['check', '확인 대기', r => r.status === 'done' && !r.checkedAt && !short(m, r)], ['checked', '본사 확인', r => !!r.checkedAt]];
        const pickRow = req.length ? ROWS.find(([k]) => k === rowFilter) || ROWS[0] : ROWS[0];
        const rows = all.filter(x => pickRow[2](x.r));
        const unit = { photo: '장', log: '줄', approval: '건' };
        const eviCell = (k, r) => r.evidence?.[k] ? `${r.evidence[k]}${unit[k]}` : r.status === 'done' ? html`<span class="wf-short">없음 (제출 부족)</span>` : '—';
        const cells = task ? [dueFact(m, null, late > 0) || { l: '기한', v: '없음' }, { l: '완료', v: `${done} / ${n}곳`, bar: n ? done / n : 0 },
            m.preview ? { l: '기한 지남', v: `${late}곳`, s: checkable && done ? `완료 중 본사 확인 ${count(r => r.checkedAt)}/${done}` : '' } : { l: '열람', v: `${read} / ${n}곳` },   // 빨강은 '지남' 날짜 줄에만(골조 규칙)
            req.length ? { l: '완료 시 제출', v: req.map(reqLabel).join(' · '), s: `제출 부족 ${count(r => short(m, r))}곳` } : null]
            : [{ l: '보낸 날', v: dayOnly(m.createdAt) }, { l: '확인', v: `${read} / ${n}곳`, bar: n ? read / n : 0 }];
        // 제목 아래 칩 = 이 지시 전체의 상태 하나(지남이 하나라도 있으면 지남) — 현장별 상태는 아래 표에
        const chip = task ? (late ? ['기한 지남', 'is-new'] : n && done === n ? ['완료', 'is-ok'] : ['진행중', 'is-doing']) : (n && read === n ? ['모두 확인', 'is-ok'] : ['확인 중', '']);
        show(html`${titleTags(m, null)}${m.title}`, html`${stateLine(chip, `${dayOnly(m.createdAt)} 보냄 · 대상 ${n}곳`)}${detailGrid(html`<h3 class="wf-group">${task ? '요청한 일' : '공지 내용'}</h3>${doc}
            <h3 class="wf-group">현장별 진행</h3>
            ${req.length ? html`<div class="wf-tabs" role="group" aria-label="현장 묶음">${ROWS.map(([k, l, f]) => button('rows', html`${l} <span>${count(f)}</span>`, html`data-rows="${k}" aria-pressed="${k === pickRow[0]}"`))}</div>` : ''}
            <div class="wf-table-scroll"><table class="wf-receipts"><thead><tr><th>현장</th><th>상태</th><th>열람</th>${req.map(k => html`<th>${k === 'log' ? '업무일지' : reqLabel(k)}</th>`)}<th>마지막 소식</th>${checkable ? html`<th>본사 확인</th>` : ''}</tr></thead><tbody>${rows.map(({ aptId, r, b, last }) => html`<tr><td><strong>${m.recipientNames?.[aptId] || aptId}</strong></td><td><span class="wf-badge ${b[1]}">${b[0] === '본사 확인' ? '완료' : b[0]}</span></td><td>${readMark(r)}</td>${req.map(k => html`<td>${eviCell(k, r)}</td>`)}<td class="wf-last" title="${last ? last.text : ''}">${last ? last.text : ''}</td>${checkable ? html`<td>${r.checkedAt ? stamp(r.checkedAt) : r.status === 'done' ? html`${button('check', '확인', html`class="wf-check" data-apt-id="${aptId}"`)} ${button('reviseAsk', '보완 요청', html`class="wf-revise-btn" data-apt-id="${aptId}"`)}` : ''}</td>` : ''}</tr>`)}</tbody></table></div>
            ${!rows.length ? html`<p class="wf-std-empty">이 묶음에 해당하는 현장 없음</p>` : ''}
            ${checkable ? html`<div class="wf-ask-form" id="wfReviseForm" hidden><p class="wf-field-label" id="wfReviseFor"></p><label>보완할 내용 · 현장 화면에 사유로 표시<textarea id="wfReviseText" rows="2" maxlength="500" placeholder="예: 보온재 사진 없음 — 교체 전·후 사진 첨부 바람"></textarea></label><div class="wf-actbar"><p class="wf-error" role="alert"></p>${button('revise', '보완 요청 보내기', 'class="wf-primary"')}${button('askClose', '취소', 'class="wf-text-btn"')}</div></div>` : ''}
            ${logList('처리 기록', replies.map(r => reply(r, r.by === 'hq' ? `본사 → ${m.recipientNames?.[r.aptId] || r.aptId}` : m.recipientNames?.[r.aptId] || r.aptId)))}`, cells)}`, back, true, kindText(m), 'messages');
        current = m;
        return;
    }

    // 현장 — ⑥에 지금 할 일 큰 단추 하나. 결과는 ③의 '내 상태'와 ⑤의 기록에만(따로 결과 줄을 두지 않는다)
    const done = task && mine?.status === 'done';
    const ask = (preset, text, cls = '') => button('ask', text, html`class="${cls}" data-preset="${preset}" aria-controls="wfAskForm"`);
    const actions = task
        ? (done ? html`<div class="wf-act2">${ask('comment', '추가 알림')}</div>`
            : html`${ask('done', '처리 완료 보고', 'wf-primary')}<div class="wf-act2">${ask('progress', '진행중 알림')}${ask('comment', '질문')}</div>${!mine?.readAt ? button('read', '읽음만 표시', 'class="wf-text-btn"') : ''}`)
        : (mine?.readAt ? html`<div class="wf-act2">${ask('comment', '댓글·질문')}</div>`
            : html`${button('read', '내용 확인', 'class="wf-primary"')}<div class="wf-act2">${ask('comment', '댓글·질문')}</div>`);
    const events = [...replies.map(r => ({ at: r.at, html: reply(r, r.by === 'hq' ? '본사' : '내 회신') })),
        ...(mine?.checkedAt ? [{ at: mine.checkedAt, html: html`<li class="wf-log-item"><div class="wf-log-hd"><strong>본사 확인</strong><span class="wf-meta">${stamp(mine.checkedAt)}</span></div></li>` }] : [])]
        .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const req = task ? m.require || [] : [];
    const asked = revising(m, mine) ? replies.filter(r => r.status === 'revise').at(-1) : null;
    show(html`${titleTags(m, mine)}${m.title}`, html`${asked ? html`<p class="wf-revise"><strong>본사 보완 요청</strong> ${asked.text}</p>` : ''}${facts(task ? [dueFact(m, mine), { l: '내 상태', badge: statusBadge(m, mine) }, { l: '받은 날', v: dayOnly(m.createdAt), s: '본사' }, req.length ? { l: '완료 시 제출', v: req.map(reqLabel).join(' · ') } : null]
            : [{ l: '받은 날', v: dayOnly(m.createdAt), s: '본사' }, { l: '내 상태', badge: statusBadge(m, mine) }])}${doc}
        <div class="wf-ask-form" id="wfAskForm" hidden>
            ${task ? html`<div class="wf-seg" role="radiogroup" aria-label="처리 상태"><label><input type="radio" name="wfReplyStatus" value="done">처리 완료</label><label><input type="radio" name="wfReplyStatus" value="progress">진행중</label><label><input type="radio" name="wfReplyStatus" value="comment">질문</label></div>`
                : html`<input type="hidden" id="wfReplyStatus" value="comment">`}
            <label>${task ? '남길 말 · 완료·진행중은 선택' : '댓글·질문'}<textarea id="wfReply" rows="3" maxlength="4000"></textarea></label>
            ${myRecords(req)}
            <div class="wf-actbar"><p class="wf-error" role="alert"></p>${button('reply', '보내기', 'class="wf-primary"')}${button('askClose', '취소', 'class="wf-text-btn"')}</div>
        </div>
        ${logList('주고받은 기록', events.map(e => e.html))}
        <div class="wf-actbar wf-main-act"><p class="wf-error" role="alert"></p>${actions}</div>`, back, true, kindText(m));
    if (req.length) dialog.querySelector('#wfAskForm')?.addEventListener('change', () => evidenceNote(req));   // 폼은 그릴 때마다 새 노드 — 쌓이지 않는다
    current = m;
}

// 회사 기준 한 판 — 같은 6칸. 확인·질문은 같은 크기 둘(사용자 11-18 "같은 위계로"). 확인한 뒤엔 상태가 ③에 남으므로 질문 하나만
function renderStandard(m) {
    let fileIndex = 0;   // 서버 DTO 첨부 순서(본문 → 회신)와 같은 번호 — 질문엔 첨부가 없으니 본문 첨부만 센다
    const replies = m.replies || [], myRead = m.receipts?.[APT_ID]?.readAt;
    const known = stdCounts.has(m.key), count = stdCounts.get(m.key), revised = count > 1;   // 오늘 화면에서 바로 열면 판 수를 모른다 — 그땐 말하지 않는다
    const files = (m.files || []).map(f => fileRow(f, fileIndex++));
    const doc = html`<div class="wf-doc">${revised ? html`<p class="wf-std-label">이번에 바뀐 점</p>` : ''}<p class="wf-copy">${m.body}</p>${files.length ? html`<div class="wf-doc-files">${files}</div>` : ''}</div>`;
    const dateCell = { l: revised ? '개정일' : '등록일', v: dayOnly(m.createdAt) }, verCell = known ? { l: '판', v: `${count}판` } : null;
    const back = button('standards', '회사 기준 목록', 'class="wf-back"');
    if (hqMode) {
        const rs = Object.entries(m.receipts || {}), read = rs.filter(([, r]) => r.readAt).length;
        const chip = rs.length && read === rs.length ? ['모두 확인', 'is-ok'] : ['확인 중', ''];
        show(m.title, html`${stateLine(chip, `${known ? `${count}판 · ` : ''}${dayOnly(m.createdAt)} ${revised ? '개정' : '등록'} · 대상 ${rs.length}곳`)}${detailGrid(html`<h3 class="wf-group">${revised ? '이번에 바뀐 점' : '기준 본문'}</h3>${doc}
            <h3 class="wf-group">현장별 열람</h3><div class="wf-table-scroll"><table class="wf-receipts"><thead><tr><th>현장</th><th>열람</th></tr></thead><tbody>${rs.map(([aptId, r]) => html`<tr><td><strong>${m.recipientNames?.[aptId] || aptId}</strong></td><td>${readMark(r)}</td></tr>`)}</tbody></table></div>
            ${logList('현장 질문', replies.map(r => html`<li class="wf-log-item"><div class="wf-log-hd"><strong>${m.recipientNames?.[r.aptId] || r.aptId}</strong><span class="wf-meta">${stamp(r.at)}</span></div><p class="wf-copy">${r.text}</p></li>`))}`,
            [dateCell, { l: '확인', v: `${read} / ${rs.length}곳`, bar: rs.length ? read / rs.length : 0 }, verCell])}`, back, true, '회사 기준', hqMode && 'standards');
        current = m;
        return;
    }
    show(m.title, html`${facts([dateCell, { l: '내 상태', badge: myRead ? ['확인함', ''] : ['미확인', 'is-new'] }, verCell])}${doc}
        <div class="wf-ask-form" id="wfAskForm" hidden><input type="hidden" id="wfReplyStatus" value="comment"><label>물어볼 것<textarea id="wfReply" rows="3" maxlength="4000"></textarea></label><p class="wf-meta">남긴 질문은 본사 화면에 표시</p>
            <div class="wf-actbar"><p class="wf-error" role="alert"></p>${button('reply', '질문 보내기', 'class="wf-primary"')}${button('askClose', '취소', 'class="wf-text-btn"')}</div></div>
        ${logList('내 질문', replies.map(r => html`<li class="wf-log-item"><div class="wf-log-hd"><span class="wf-meta">${stamp(r.at)}</span></div><p class="wf-copy">${r.text}</p></li>`))}
        <div class="wf-actbar wf-main-act"><p class="wf-error" role="alert"></p><div class="wf-std-acts">${myRead ? '' : button('read', '내용 확인', 'class="wf-primary"')}${button('ask', '본사에 질문', 'class="wf-std-ask" data-preset="comment" aria-controls="wfAskForm"')}</div></div>`, back, true, '회사 기준', hqMode && 'standards');
    current = m;
}

async function mutate(op, el = null) {
    if (busy) return; busy = true; error('');
    const user = auth.currentUser;
    // ★보내는 사이 다른 메뉴로 갔으면 결과 화면으로 끌고 가지 않는다 — '회사 기준' 창에 방금 보낸 공지 본문이
    //   덮였다(QA 12-01 §6). 저장은 그대로 끝나고, 화면만 사용자가 간 곳에 둔다.
    const ticket = viewSeq;
    const btn = el || dialog.querySelector(`[data-op="${op}"]`); if (btn) btn.disabled = true;
    try {
        if (op === 'send') {
            const payload = { action: 'create', requestId: composeId, title: document.getElementById('wfTitle').value,
                body: document.getElementById('wfBody').value, kind: dialog.querySelector('input[name=wfKind]:checked')?.value || document.getElementById('wfKind')?.value, key: document.getElementById('wfKey')?.value || undefined,
                due: dialog.querySelector('input[name=wfKind]:checked')?.value === 'task' ? document.getElementById('wfDue')?.value || '' : '', aptIds:   // 기한은 업무지시만(공지면 칸이 숨는다)
                [...dialog.querySelectorAll('[name=wfSite]:checked')].map(n => n.value), files: await fileData(document.getElementById('wfFiles')) };
            // 완료 시 제출 — 업무지시이고 하나라도 골랐을 때만 보낸다(빈 값은 안 보낸다: 옛 지시와 같은 지문)
            const asked = payload.kind === 'task' ? [...dialog.querySelectorAll('[name=wfRequire]:checked')].map(n => n.value) : [];
            if (asked.length) payload.require = asked;
            if (payload.kind === 'task' && document.getElementById('wfUrgent')?.checked) payload.urgent = true;   // 안 고르면 안 보낸다(옛 지시와 같은 지문)
            if (payload.kind !== 'standard') payload.body = mailBody(payload.body, asked, payload.due);
            if (!payload.title.trim() || !payload.body.trim() || !payload.aptIds.length) throw new Error('제목·내용·보낼 현장 입력 필요');
            const result = await request(payload); if (auth.currentUser === user && dialog.open && ticket === viewSeq) await detail(result.id);
        } else {
            const payload = { action: op, id: current.id, ...(op === 'check' ? { aptId: el?.dataset.aptId } : {}) };
            if (op === 'revise') {
                Object.assign(payload, { aptId: reviseFor, requestId: reviseId, text: document.getElementById('wfReviseText').value });
                if (!payload.text.trim()) throw new Error('보완할 내용 입력 필요');
            }
            if (op === 'reply') {
                // 내 기록에서 가져오기(12-03) — 'workLogs|id|줄' · 'approvals|id'. 회사 기준 질문엔 이 칸이 없다
                const links = [...dialog.querySelectorAll('[name=wfEvi]:checked')].map(n => { const [collection, id, line] = n.value.split('|'); return { collection, id, ...(line === undefined ? {} : { line: Number(line) }) }; });
                Object.assign(payload, { requestId: replyId, text: document.getElementById('wfReply').value,
                    status: dialog.querySelector('input[name=wfReplyStatus]:checked')?.value || document.getElementById('wfReplyStatus')?.value || '', files: await fileData(document.getElementById('wfReplyFiles')),
                    ...(links.length ? { links } : { link: null }) });
                if (!payload.status) throw new Error('처리 상태 선택 필요');
                if (!payload.text.trim() && payload.status !== 'comment') payload.text = payload.status === 'done' ? '처리 완료' : '진행중';   // 고른 상태만 보내는 소장 — 정해진 말로
                if (!payload.text.trim()) throw new Error('질문 내용 입력 필요');
            }
            await request(payload); if (auth.currentUser === user && dialog.open && ticket === viewSeq) await detail(payload.id); inboxAt = 0; await loadHqInbox();
        }
    } catch (e) { error(e.message); } finally { busy = false; if (btn?.isConnected) btn.disabled = false; }
}

async function download(index) {
    const id = current?.id, files = [...(current?.files || []), ...(current?.replies || []).flatMap(r => r.files || [])];
    const f = files[index]; if (!id || !f) return;
    if (state.hqDemo) return error('예시 화면이라 첨부를 열지 않습니다.');
    try {
        const blob = await callHq('hqMessages', { action: 'file', id, index }, { blob: true });
        const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = f.name; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { error(e.message); }
}

// ============================================
// 교육·자격 기한(11-18) — 본사가 반복 기한을 적어 두고, 기한 전에 업무지시로 현장에 보낸 뒤 완료를 확인한다.
//   보내는 것은 평범한 업무지시다(정해진 id 라 두 번 눌러도 하나) — 현장 화면은 새로 배울 것이 없다.
//   자동 발송(예약 함수)은 아직: 본사가 '현장에 보내기'를 누른다. 서버 messages.js PREVIEW_ORGS(데모 본사)만
// ============================================
const DUTY_CYCLES = [[0, '한 번'], [6, '6개월마다'], [12, '1년마다'], [24, '2년마다'], [36, '3년마다'], [60, '5년마다']];
const dutyMessageId = (dutyId, due) => `duty_${dutyId}_${due}`;   // ★서버 messages.js dutyMessageId 와 한 쌍
const daysTo = date => Math.round((Date.parse(date) - Date.parse(getTodayStr())) / 864e5);
let duties = [], dutyEditing = null;

async function openDuties() {
    const ticket = ++viewSeq, user = auth.currentUser;
    if (!user) return uiAlert('로그인이 필요합니다.');
    hqMode = state.currentUserRole === 'hq';
    show('교육·자격 기한', html`<p>불러오는 중…</p>`, '', true, '', 'duties');
    try {
        const data = await request({ action: 'duties' });
        if (auth.currentUser !== user || !dialog.open || ticket !== viewSeq) return;
        duties = data.duties || [];
        const card = d => {
            const rs = Object.values(d.sent?.receipts || {}), done = rs.filter(r => r.status === 'done').length, days = daysTo(d.nextDue);
            const allDone = !!d.sent && rs.length > 0 && done === rs.length;
            const side = allDone ? html`<span class="wf-badge is-ok">모두 완료</span>` : days < 0 ? html`<span class="wf-badge is-new">${-days}일 지남</span>`
                : html`<span class="wf-badge ${days <= 30 ? 'is-doing' : ''}">${days ? days + '일 남음' : '오늘까지'}</span>`;
            const cycleLabel = DUTY_CYCLES.find(([v]) => v === d.cycleMonths)?.[1] ?? '';
            // 12-06 공통 틀 — 한 기한 = 표 한 줄(본사만 쓰는 화면이라 카드 판은 없앰). 남은 날 점 · 진행 · 할 일 단추
            return html`<tr class="wf-duty"><td><span class="wf-card-title">${d.title}</span></td><td>${cycleLabel}</td><td>${dateKo(d.nextDue)}</td><td>${d.aptIds.length}곳</td><td>${side}</td><td>${d.sent ? `완료 ${done}/${rs.length}` : '미전송'}</td>
                <td><div class="wf-duty-acts">${d.sent ? button('dutyMsg', '보낸 업무지시 보기', html`data-id="${d.sent.id}"`) : button('dutySend', '현장에 보내기', html`class="wf-primary" data-id="${d.id}"`)}${d.sent ? button('dutyNext', d.cycleMonths ? '다음 회차로' : '끝내기', html`data-id="${d.id}"`) : ''}${button('dutyEdit', '고치기', html`data-id="${d.id}"`)}</div></td></tr>`;
        };
        show(hqPage ? html`전체 기한<small>${duties.length}건</small>` : '교육·자격 기한', html`
            <div class="wf-card-actions">${button('dutyEdit', '기한 등록', 'class="wf-primary"')}</div>
            ${duties.length ? html`<div class="wf-table-scroll"><table class="wf-receipts wf-list"><thead><tr><th>이름</th><th>주기</th><th>다음 기한</th><th>대상</th><th>남은 날</th><th>진행</th><th></th></tr></thead><tbody>${duties.map(card)}</tbody></table></div>` : html`<p class="wf-std-empty">등록한 기한 없음</p>`}`, '', true, '', 'duties');
    } catch (e) { error(e.message); }
}

// 12-06 사용자 "기한 등록도 표 양식으로" — 업무지시 작성과 같은 이름 칸 표(formRow · sitesField)
function dutyForm(id) {
    const d = duties.find(x => x.id === id) || null, sites = state.hqSites || [], chosen = new Set(d ? d.aptIds : sites.map(s => s.aptId));
    dutyEditing = d ? d.id : crypto.randomUUID();
    show(d ? '기한 고치기' : '기한 등록', html`<div class="wf-table-scroll"><table class="wf-form"><tbody>
        ${formRow('이름', html`<input id="wfDutyTitle" type="text" maxlength="100" value="${d?.title || ''}" placeholder="예: 소방안전관리자 실무교육">`, '', 'wfDutyTitle')}
        ${formRow('주기', html`<div class="wf-seg" role="radiogroup" aria-label="주기">${DUTY_CYCLES.map(([v, l]) => html`<label><input type="radio" name="wfDutyCycle" value="${v}" ${html.raw((d ? d.cycleMonths === v : v === 24) ? 'checked' : '')}>${l}</label>`)}</div>`)}
        ${formRow('다음 기한', html`<input id="wfDutyDue" type="date" value="${d?.nextDue || ''}">`, '', 'wfDutyDue')}
        ${formRow('대상 현장', sitesField(sites, s => chosen.has(s.aptId)))}
        ${formRow('현장에 보낼 말', html`<textarea id="wfDutyNote" rows="3" maxlength="2000" placeholder="비워 두면 기본 문구로 전송">${d?.note || ''}</textarea>`, '', 'wfDutyNote')}
        </tbody></table></div>
        <div class="wf-actbar"><p class="wf-error" role="alert"></p>${button('dutySave', '저장', 'class="wf-primary"')}${d ? button('dutyStop', '챙기기 중단', html`class="wf-text-btn" data-id="${d.id}"`) : ''}</div>`,
        button('duties', '목록', 'class="wf-back"'), true, '', 'duties');
    bindSitesField();
}

// 기한 저장·보내기·다음 회차·그만 챙김 — 누른 단추를 잠그고, 끝나면 목록을 새로 받는다
async function dutyAction(op, el) {
    if (busy) return; busy = true; error('');
    const ticket = viewSeq;
    const user = auth.currentUser; if (el) el.disabled = true;
    try {
        if (op === 'dutySave') {
            const cycle = dialog.querySelector('input[name=wfDutyCycle]:checked')?.value;
            const payload = { action: 'dutySave', id: dutyEditing, title: document.getElementById('wfDutyTitle').value, cycleMonths: Number(cycle),
                nextDue: document.getElementById('wfDutyDue').value, note: document.getElementById('wfDutyNote').value, aptIds: [...dialog.querySelectorAll('[name=wfSite]:checked')].map(n => n.value) };
            if (!payload.title.trim() || !payload.nextDue || cycle === undefined || !payload.aptIds.length) throw new Error('이름·주기·다음 기한·대상 현장 입력 필요');
            await request(payload);
        } else if (op === 'dutySend') {
            const d = duties.find(x => x.id === el.dataset.id); if (!d) return;
            await request({ action: 'create', requestId: dutyMessageId(d.id, d.nextDue), kind: 'task', title: d.title, due: d.nextDue, aptIds: d.aptIds, files: [],
                body: d.note.trim() || `${d.title} · 기한 ${dateKo(d.nextDue)} · 완료 후 '처리 완료 보고'` });
        } else await request({ action: op, id: el.dataset.id, ...(op === 'dutyNext' ? { from: duties.find(x => x.id === el.dataset.id)?.nextDue } : {}) });   // dutyNext · dutyStop — 다음 회차는 화면이 본 회차(from)일 때만 넘어간다(messages.js)
        if (auth.currentUser === user && dialog.open && ticket === viewSeq) { busy = false; await openDuties(); }
    } catch (e) { error(e.message); } finally { busy = false; if (el?.isConnected) el.disabled = false; }
}

// ============================================
// 법정점검 — 설비 프로필로 '대상 후보'만 보이고, 기한은 검사필증·기관 안내로 확인된 값만 쓴다
// ============================================
const EQUIPMENT = [['elevator', '승강기'], ['fire', '소방시설'], ['electric', '전기설비'], ['mechanical', '기계설비'], ['tank', '저수조']];
const CYCLES = [[0, '반복 없음 · 1회'], [3, '3개월마다'], [6, '6개월마다'], [12, '12개월마다'], [24, '24개월마다'], [36, '36개월마다']];
const AUTO_PREFIX = 'profile-';   // 프로필이 만든 일정의 문서 id 머리 — 정리 대상은 이것뿐이다

export function inspectionCandidates(profile) {
    return EQUIPMENT.map(([id, name]) => ({ id, name,
        status: profile[id] === 'yes' ? '대상 후보 · 법정 대상·기한은 검사필증으로 확인' : profile[id] === 'no' ? '설비 없음으로 입력됨' : '설비 정보 확인 필요' }));
}

// 'YYYY-MM-DD' 에 k개월 — 월말 보정(1월 31일 + 1개월 = 2월 28/29일)
function addMonths(date, k) {
    const [y, m, d] = date.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1 + k, 1));
    t.setUTCDate(Math.min(d, new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate()));
    return t.toISOString().slice(0, 10);
}
const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && addMonths(s, 0) === s;

// ponytail: 법령 주기를 추측하지 않는다. 확인된 다음 기한·주기로 '오늘부터 1년'만 만든다.
//   ★지난 기한을 넣으면 주기대로 굴려 오늘 이후 첫 회차부터 만든다 — '기한 지남'을 새로 쌓지 않는다.
//     반복 없는 1회짜리인데 지난 날짜면 거절한다(만들 일정이 없다).
//   ★승강기는 공단 자동 동기화(elv-번호, apartments/{aptId}.elevators)가 있으면 만들지 않는다 — 같은 검사가 두 번 뜬다.
export function planInspectionSchedules(profile, today = getTodayStr(), { autoElevator = false } = {}) {
    const result = [], horizon = addMonths(today, 12);
    for (const [id, name] of EQUIPMENT) {
        if (id === 'elevator' && autoElevator) continue;
        const date = profile[id + 'Date'], months = Number(profile[id + 'Months'] || 0);
        if (profile[id] !== 'yes' || !date) continue;
        if (!validDate(date) || !CYCLES.some(([v]) => v === months)) throw new Error(`${name}: 점검 기한·주기를 확인해 주세요.`);
        if (!months && date < today) throw new Error(`${name}: 지난 날짜입니다. 다음 점검 예정일을 넣어 주세요.`);
        let made = 0;
        for (let n = 0; n <= 1200; n++) {
            const deadline = addMonths(date, n * months);
            if (deadline < today) continue;
            if (made && deadline > horizon) break;
            result.push({ id: `${AUTO_PREFIX}${id}-${deadline}`, name: `${name} 점검`, date: deadline, equipment: id });
            made++;
            if (!months) break;
        }
    }
    return result;
}

// 기한을 바꿔 더는 만들지 않게 된 자동 일정 중 지워도 되는 것. 완료·증빙·실제 점검일·메모가 하나라도 있으면 기록이라 남긴다.
//   손으로 등록한 일정·공단 동기화 일정(elv-)은 id 머리가 달라 대상이 아니다.
export function staleAutoSchedules(docs, wantedIds) {
    return docs.filter(({ id, data: d }) => id.startsWith(AUTO_PREFIX) && !wantedIds.has(id)
        && !d.completed && !(d.evidence || []).length && !d.checkedDate && !String(d.evidenceNote || '').trim()).map(x => x.id);
}

async function aptElevatorCount() {
    const snap = await withTimeout(db.collection('apartments').doc(APT_ID).get(), 10000, '현장 정보를 불러오지 못했습니다.');
    const list = snap.data()?.elevators;
    return Array.isArray(list) ? list.length : 0;
}

export async function loadInspectionProfile() {
    const root = document.getElementById('inspectionProfile'); if (!root || !auth.currentUser || state.currentUserRole !== 'manager') return;
    try {
        const user = auth.currentUser;
        const [snap, elevators] = await Promise.all([
            withTimeout(aptCol('settings').doc('inspectionProfile').get(), 10000, '설비 정보를 불러오지 못했습니다.'),
            aptElevatorCount(),
        ]);
        if (auth.currentUser !== user) return;
        const p = snap.exists ? snap.data() : {};
        root.innerHTML = html`<details class="wf-inspection"><summary>설비 정보로 점검 일정 만들기</summary>
            <p class="wf-meta">있는 설비를 고르고, 검사필증·점검기관 안내에 적힌 다음 기한과 주기를 넣으면 앞으로 1년 일정이 점검 목록과 달력에 들어갑니다. 법적 대상인지는 검사필증으로 확인해 주세요.</p>
            <div class="wf-equip-table" role="table" aria-label="설비별 점검 기한">
                <div class="wf-equip-row wf-equip-head" role="row"><span>설비</span><span>있나요?</span><span>다음 점검 기한</span><span>주기</span></div>
                ${inspectionCandidates(p).map(c => c.id === 'elevator' && elevators
                ? html`<div class="wf-equip-row" role="row"><span class="wf-equip-name"><strong>${c.name}</strong></span><span class="wf-equip-note">승강기안전공단 검사 일정이 자동으로 들어옵니다(${elevators}대). 따로 넣지 않아도 됩니다.</span></div>`
                : html`<div class="wf-equip-row" role="row"><span class="wf-equip-name"><strong>${c.name}</strong>${p[c.id] === 'yes' ? html`<small>대상 후보 · 기한은 검사필증 기준</small>` : ''}</span>
                    <select data-equipment="${c.id}" aria-label="${c.name} 있나요?"><option value="unknown">확인 필요</option><option value="yes" ${html.raw(p[c.id] === 'yes' ? 'selected' : '')}>있음</option><option value="no" ${html.raw(p[c.id] === 'no' ? 'selected' : '')}>없음</option></select>
                    <input type="date" data-equipment="${c.id}Date" value="${p[c.id + 'Date'] || ''}" aria-label="${c.name} 다음 점검 기한">
                    <select data-equipment="${c.id}Months" aria-label="${c.name} 주기">${CYCLES.map(([value, label]) => html`<option value="${value}" ${html.raw(Number(p[c.id + 'Months'] || 0) === value ? 'selected' : '')}>${label}</option>`)}</select></div>`)}
            </div>
            <label class="wf-basis">기한을 확인한 근거<input type="text" id="wfInspectionSource" maxlength="1000" value="${p.source || ''}" placeholder="예: 검사필증, 점검기관 안내 문자"></label>
            ${button('saveProfile', '설비 정보 저장', 'class="wf-primary"')}<p id="wfProfileError" class="wf-error" role="alert"></p></details>`;
        root.dataset.elevators = String(elevators);
    } catch (e) { root.innerHTML = html`<p class="wf-error">${e.message}</p>${button('loadProfile', '설비 정보 다시 불러오기')}`; }
}

async function saveProfile() {
    const errBox = document.getElementById('wfProfileError');
    try {
        const data = Object.fromEntries([...document.querySelectorAll('#inspectionProfile [data-equipment]')].map(n => [n.dataset.equipment, n.value]));
        data.source = document.getElementById('wfInspectionSource').value; data.updatedAt = firebase.firestore.FieldValue.serverTimestamp();
        const autoElevator = Number(document.getElementById('inspectionProfile').dataset.elevators || 0) > 0;
        const schedules = planInspectionSchedules(data, getTodayStr(), { autoElevator });
        if (schedules.length && !data.source.trim()) throw new Error('일정의 근거(검사필증·점검기관 안내)를 적어 주세요.');
        const existing = await withTimeout(aptCol('legalCheckups').get(), 10000, '점검 일정을 불러오지 못했습니다.');
        const stale = staleAutoSchedules(existing.docs.map(d => ({ id: d.id, data: d.data() })), new Set(schedules.map(s => s.id)));
        const batch = db.batch(); batch.set(aptCol('settings').doc('inspectionProfile'), data);
        // 이미 있는 같은 회차는 merge — 완료·증빙을 덮지 않는다. source 는 공단 동기화('auto-elevator')와 같은 자리(만든 곳 표시)다.
        for (const { id, ...record } of schedules) batch.set(aptCol('legalCheckups').doc(id), { ...record, source: 'auto-profile', basis: data.source.trim(), updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
        for (const id of stale) batch.delete(aptCol('legalCheckups').doc(id));
        await batch.commit();
        refreshSiteSummary().catch(() => {});   // 본사 관제뷰 캐시 갱신(dashboard.js 완료 버튼과 같은 패턴)
        await loadInspectionProfile(); document.querySelector('.wf-inspection')?.setAttribute('open', '');
        uiAlert(`설비 정보를 저장했습니다. 점검 일정 ${schedules.length}건을 연결했습니다.${stale.length ? `\n기한이 바뀌어 쓰지 않게 된 옛 일정 ${stale.length}건을 정리했습니다(완료·증빙이 있는 일정은 그대로 둡니다).` : ''}`);
    } catch (e) { if (errBox) errBox.textContent = e.message; }
}

// markComplete — 점검 목록의 '완료'에서 왔다. 완료 표시를 미리 켜 두고, 저장은 이 창의 규칙(실제 점검일 필수)을 그대로 따른다
async function inspectionEvidence(id, markComplete = false) {
    const ticket = ++viewSeq, user = auth.currentUser;
    show('점검 증빙·처리 기록', html`<p class="wf-ev">불러오는 중…</p>`);
    try {
        const snap = await withTimeout(aptCol('legalCheckups').doc(id).get(), 10000, '점검 정보를 불러오지 못했습니다.');
        if (ticket !== viewSeq || auth.currentUser !== user || !dialog.open) return;
        if (!snap.exists) throw new Error('점검 일정을 찾을 수 없습니다.');
        const d = snap.data();
        evidenceLoaded = { id, checkedDate: d.checkedDate || '', evidenceNote: d.evidenceNote || '', completed: !!d.completed };   // saveEvidence 가 본다
        // basis = 설비 프로필로 만든 일정의 기한 근거(검사필증 등) — 저장만 하고 안 보이면 없는 필드다(§9)
        // 11-09 사용자 "여기 ui는 왜이려": 저장된 증빙(h3)·파일 추가(label)를 '증빙 파일' 한 칸으로, 완료 표시와 저장 버튼을 아래 한 줄로.
        //   파일 칸 title="" — 크롬이 빈 파일 칸에 '선택된 파일 없음' 말풍선을 띄운다. 창 폭은 workflow.css 의 .wf-ev 가 좁힌다.
        show(d.name, html`<p class="wf-meta wf-ev" ${html.raw(markComplete ? 'data-mark' : '')}><span class="v2d wf-ev-name">${d.name} · </span>기한 ${dateKo(d.date)} · ${d.completed ? '완료' : '처리 전'}${d.basis ? ' · 근거: ' + d.basis : ''}</p><label>실제 점검일<input type="date" id="wfEvidenceDate" value="${d.checkedDate || ''}"></label><label>점검 결과·근거 메모<textarea id="wfEvidenceNote" rows="4" maxlength="4000">${d.evidenceNote || ''}</textarea></label><div class="wf-evidence"><div class="wf-evidence-hd">증빙 파일 <span class="wf-meta">PDF·엑셀·사진</span></div>${(d.evidence || []).length ? (d.evidence || []).map(f => /^https:\/\//.test(f.url || '') ? html`<a class="wf-file" href="${f.url}" target="_blank" rel="noopener noreferrer">${f.name}</a>` : html`<p class="wf-meta">${f.name}</p>`) : html`<p class="wf-meta">아직 없어요.</p>`}<input type="file" id="wfEvidenceFiles" accept=".pdf,.xlsx,.docx,.jpg,.jpeg,.png" multiple title="" aria-label="증빙 파일 추가"></div><div class="wf-foot"><label class="wf-site"><input type="checkbox" id="wfEvidenceComplete" ${html.raw(d.completed || markComplete ? 'checked' : '')}>점검 완료로 표시</label>${button('close', '취소', 'class="v2d wf-ev-cancel"')}${button('saveEvidence', '저장', html`class="wf-primary" data-id="${id}"`)}</div><div class="wf-ev-manage"><button type="button" data-close-first data-action="editSafetyCheck" data-id="${id}">일정 수정</button><button type="button" class="del" data-close-first data-action="deleteSafetyCheck" data-id="${id}">삭제</button></div>`);   // 휴대폰 그룹웨어식(ui-v2)에서만 보인다 — 줄의 '관리'를 걷고 여기로(12-14)
    } catch (e) { error(e.message); }
}

async function saveEvidence(id) {
    if (busy) return; busy = true;
    const btn = dialog.querySelector('[data-op=saveEvidence]'); if (btn) btn.disabled = true;
    try {
        const checkedDate = document.getElementById('wfEvidenceDate').value, note = document.getElementById('wfEvidenceNote').value;
        const completed = document.getElementById('wfEvidenceComplete').checked;
        if (completed && !checkedDate) throw new Error('완료할 점검의 실제 점검일을 넣어 주세요.');
        const files = [...document.getElementById('wfEvidenceFiles').files];
        if (files.length > 5 || files.reduce((n, f) => n + f.size, 0) > 6 * 1024 * 1024) throw new Error('증빙은 5개·전체 6MB까지 추가할 수 있습니다.');
        if (files.some(f => !/\.(pdf|xlsx|docx|jpe?g|png)$/i.test(f.name))) throw new Error('증빙은 PDF·xlsx·docx·JPG·PNG 파일만 첨부할 수 있습니다.');
        const snap = await withTimeout(aptCol('legalCheckups').doc(id).get(), 10000, '점검 정보를 불러오지 못했습니다.');
        if (!snap.exists) throw new Error('점검 일정이 삭제되었습니다.');
        const prior = snap.data().evidence || [];
        if (prior.length + files.length > 20) throw new Error('증빙은 점검당 20개까지 저장할 수 있습니다.');
        // ★창을 연 뒤 **내가 바꾼 칸만** 쓴다 (QA 12-01 §3). 예전엔 파일만 더해도 날짜·완료·메모를 창을 열 때 값으로
        //   통째로 다시 써서, 그사이 다른 기기에서 고친 날짜·재개·메모가 되돌아갔다.
        //   내가 바꾼 칸을 그사이 남도 바꿨으면 덮지 않고 멈춘다 — 누가 맞는지는 사람이 다시 열어 보고 정한다.
        // ponytail: 읽기와 쓰기 사이 수백 ms 는 트랜잭션 없이 둔다(같은 칸을 그 틈에 동시에 고칠 일은 드물다).
        const now = snap.data(), base = evidenceLoaded?.id === id ? evidenceLoaded : null;
        const mine = { checkedDate, evidenceNote: note, completed };
        const cur = { checkedDate: now.checkedDate || '', evidenceNote: now.evidenceNote || '', completed: !!now.completed };
        const data = { updatedAt: firebase.firestore.FieldValue.serverTimestamp() };
        for (const k of Object.keys(mine)) {
            if (base && mine[k] === base[k]) continue;   // 내가 안 바꾼 칸 — 서버 값을 그대로 둔다
            if (base && cur[k] !== base[k] && cur[k] !== mine[k]) throw new Error('그사이 다른 곳에서 이 점검을 고쳤어요. 창을 닫고 다시 열어 주세요.');
            data[k] = mine[k];
        }
        if ('completed' in data) data.completedAt = completed ? firebase.firestore.FieldValue.serverTimestamp() : null;
        // 파일은 위 충돌 판정을 통과한 뒤에 올린다 — 멈출 저장에 파일만 올라가 고아로 남지 않게
        const evidence = [], uploaded = [];
        try {
            for (const f of files) {
                const ref = aptStorageRef(`inspectionEvidence/${id}/${crypto.randomUUID()}_${f.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`);
                await withTimeout(ref.put(f), 45000, '증빙 파일 업로드가 지연되고 있습니다. 다시 시도해 주세요.'); uploaded.push(ref);
                evidence.push({ name: f.name, url: await withTimeout(ref.getDownloadURL(), 15000, '증빙 파일 주소를 확인하지 못했습니다.'), size: f.size });
            }
            // 다른 기기의 증빙 추가를 덮지 않도록 arrayUnion 으로 더한다
            if (evidence.length) data.evidence = firebase.firestore.FieldValue.arrayUnion(...evidence);
            await aptCol('legalCheckups').doc(id).update(data);
        } catch (e) {
            // 문서에 이어지지 못한 이번 파일은 지운다 — 다시 저장하면 새로 올리므로, 남겨 두면 어디에도 안 이어진 파일이 쌓인다
            //   (QA 12-01 §3: 두 파일 중 두 번째만 실패 → 재시도 뒤 저장소에 3개, 1개는 고아). 지우기 실패는 저장 실패를 가리지 않는다.
            await Promise.allSettled(uploaded.map((r) => r.delete()));
            throw e;
        }
        refreshSiteSummary().catch(() => {});   // 본사 관제뷰 캐시 갱신
        dialog.close();
    } catch (e) { error(e.message); } finally { busy = false; if (btn?.isConnected) btn.disabled = false; }
}

export function initWorkflow() {
    for (const tab of ['tab4', 'tab8']) {
        const pane = document.getElementById(tab), twoPane = pane?.querySelector('.doc-2pane');
        if (!twoPane) continue;   // 화면 구조가 바뀌어도 앱 부팅은 막지 않는다
        pane.dataset.wfView = 'write';
        const controls = document.createElement('div'); controls.className = 'wf-document-view';
        controls.innerHTML = html`${button('documentWrite', '작성', html`data-tab="${tab}" aria-pressed="true"`)}${button('documentPreview', '미리보기·결재', html`data-tab="${tab}" aria-pressed="false"`)}`;
        twoPane.before(controls);
    }
    document.addEventListener('keydown', e => {
        if (e.target.classList?.contains('cal-cell') && ['Enter', ' '].includes(e.key)) { e.preventDefault(); e.target.click(); }
    });
    auth.onAuthStateChanged?.(user => {
        sessionSeq++; viewSeq++; inboxLoading = null; inboxFor = null; linkCheckedAt = 0; state.hqLinked = false; state.hqInbox = []; state.hqInboxError = ''; inboxAt = 0; inboxHasStandards = false;
        if (!user && dialog?.open) dialog.close();
        if (!user && hqPage) { hqPage = null; dialog = null; }   // 다음 로그인이 현장이면 다시 팝업으로
    });
}

export async function workflowAction(el) {
    const op = el.dataset.op;
    if (op === 'close') { if (!busy) { viewSeq++; dialog.close(); } return; }
    if (hqPage && ['messages', 'standards', 'duties'].includes(op)) hqPage.onView(op);   // 본사 메뉴·머리를 그 페이지로
    if (op === 'messages') return openMessages();
    if (op === 'more') return openMessages(true);
    if (op === 'detail') return detail(el.dataset.id);
    if (op === 'compose') return compose(el.dataset.std ? { key: el.dataset.key || '', title: el.dataset.title || '' } : null);
    if (op === 'standards') return openStandards();
    if (op === 'duties') return openDuties();
    if (op === 'dutyEdit') return dutyForm(el.dataset.id);
    if (op === 'dutyMsg') return detail(el.dataset.id);
    if (['dutySave', 'dutySend', 'dutyNext', 'dutyStop'].includes(op)) return dutyAction(op, el);
    if (op === 'ask') {   // 회신·질문 칸을 연다(서버 호출 없음). 누른 단추(data-preset)가 처리 상태를 골라 둔다 — 직접 누른 것이라 몰래 들어가는 기본값이 아니다
        const form = dialog.querySelector('#wfAskForm'); if (!form) return;
        form.hidden = false;
        const radio = el.dataset?.preset && form.querySelector(`input[name=wfReplyStatus][value="${el.dataset.preset}"]`); if (radio) radio.checked = true;
        form.querySelector('textarea')?.focus(); form.scrollIntoView?.({ block: 'nearest' });
        return;
    }
    if (op === 'reviseAsk') {   // 보완 요청 칸을 연다(서버 호출 없음) — 고른 현장 이름을 칸 위에
        const form = dialog.querySelector('#wfReviseForm'); if (!form) return;
        reviseFor = el.dataset.aptId; reviseId = crypto.randomUUID(); form.hidden = false;
        dialog.querySelector('#wfReviseFor').textContent = (current?.recipientNames?.[reviseFor] || reviseFor) + ' — 보완 요청';
        form.querySelector('textarea')?.focus(); form.scrollIntoView?.({ block: 'nearest' });
        return;
    }
    if (op === 'askClose') { dialog.querySelectorAll('#wfAskForm, #wfReviseForm').forEach(f => { f.hidden = true; }); error(''); return;
    }
    if (op === 'folder') { hqFolder = el.dataset.folder; return list.length ? (++viewSeq, showList()) : openMessages(); }   // 본사 목록 묶음(화면만 · 서버 호출 없음)
    if (op === 'rows') { rowFilter = el.dataset.rows; return renderDetail(); }   // 상세의 현장 묶음
    if (op === 'selectAll') { const checks = [...dialog.querySelectorAll('.wf-site:not([hidden]) [name=wfSite]')], selected = checks.every(n => n.checked); checks.forEach(n => n.checked = !selected); countSites(); return; }   // 찾기로 걸러 둔 현장만
    if (['send', 'read', 'reply'].includes(op)) return mutate(op);
    if (op === 'check' || op === 'revise') return mutate(op, el);
    if (op === 'file') return download(Number(el.dataset.index));
    if (op === 'linked') {
        const id = current?.id; if (!id) return;
        const ticket = ++viewSeq, user = auth.currentUser;
        try {
            const { record: r } = await request({ action: 'linked', id, replyId: el.dataset.replyId, linkIndex: Number(el.dataset.linkIndex || 0) });
            if (ticket !== viewSeq || auth.currentUser !== user || !dialog.open) return;
            // 줄을 고른 일지는 그 줄을 표시한다(나머지 줄도 그대로 — 앞뒤 맥락). 번호는 logLines 의 셈
            const body = Number.isInteger(r.line) ? html`<ol class="wf-log-lines">${logLines(r.content).map((t, i) => i === r.line ? html`<li><mark>${t}</mark></li>` : html`<li>${t}</li>`)}</ol>` : html`<p class="wf-copy">${r.content}</p>`;
            show(r.title, html`${button('detail', '업무지시로 돌아가기', html`data-id="${id}"`)}<p class="wf-meta">${dateKo(r.date)}</p>${body}${(r.blocks || []).map(b => b.type === 'text' ? html`<p class="wf-copy">${b.text}</p>` : b.type === 'table' ? html`<div class="wf-table-scroll">${renderTableHtml(b)}</div>` : html`<p class="wf-meta">[본문 사진${b.caption ? ' · ' + b.caption : ''} — 현장 결재함에서 볼 수 있습니다]</p>`)}`);
        } catch (e) { error(e.message); }
        return;
    }
    if (op === 'documentWrite' || op === 'documentPreview') {
        const pane = document.getElementById(el.dataset.tab); pane.dataset.wfView = op === 'documentWrite' ? 'write' : 'preview';
        pane.querySelectorAll('.wf-document-view button').forEach(b => b.setAttribute('aria-pressed', String(b === el)));
        window.dispatchEvent(new Event('resize')); return;
    }
    if (op === 'loadProfile') return loadInspectionProfile();
    if (op === 'saveProfile') return saveProfile();
    if (op === 'evidence') return inspectionEvidence(el.dataset.id, el.dataset.complete === '1');
    if (op === 'saveEvidence') return saveEvidence(el.dataset.id);
}
