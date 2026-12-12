// ============================================
// 오늘의 기록 (#tab2) — 업무일지 + 민원 통합 UI
// ============================================
import { state } from '../store.js';
import { html } from '../utils/dom.js';

const WEEKDAYS = ['일요일','월요일','화요일','수요일','목요일','금요일','토요일'];

const SUBJ_PLACEHOLDERS = {
    tenant:  ['호수 (예: 101호)', '성명 (선택)'],
    visitor: ['이름 또는 구분',    '연락처 (선택)'],
    agency:  ['기관명',            '담당자 (선택)']
};
const SUBJ_LABELS = { tenant: '임차인', visitor: '건물이용자', agency: '외부기관' };

function todayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

state.recordDate = state.recordDate || todayStr();
state.recordComplaintTab = state.recordComplaintTab || '진행중';
state.complaintSubjectType = state.complaintSubjectType || 'tenant';

function setRecordDate(dateStr, opts = {}) {
    // 날짜 선택도 이전/다음과 같은 갱신 경로를 쓴다. 빈 값·잘못된 날짜는 현재 날짜를 유지한다.
    if (dateStr && (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !Number.isFinite(Date.parse(dateStr + 'T00:00:00Z')) || new Date(dateStr + 'T00:00:00Z').toISOString().slice(0, 10) !== dateStr)) return;
    const scope = document.getElementById('recordAllComplaintDates');
    if (scope) scope.checked = false;
    state.recordDate = dateStr || todayStr();
    const [y, m, d] = state.recordDate.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const dateEl = document.getElementById('recordDateLabel');
    const wkEl = document.getElementById('recordDateWeekday');
    const miniEl = document.getElementById('recordJournalDateMini');
    const logDateInput = document.getElementById('logDate');
    const complaintDateInput = document.getElementById('complaintDate');
    const picker = document.getElementById('recordDatePicker');
    if (picker) picker.value = state.recordDate;
    if (dateEl) dateEl.textContent = `${y}년 ${m}월 ${d}일`;
    if (wkEl) wkEl.textContent = WEEKDAYS[dt.getDay()];
    const shortEl = document.getElementById('recordDateShort');   // 데스크톱 그룹웨어식(ui-v2) 제목줄 — 연도 없이 '12월 9일 (수)'
    if (shortEl) shortEl.textContent = `${m}월 ${d}일 (${WEEKDAYS[dt.getDay()][0]})`;
    if (miniEl) miniEl.textContent = `${m}월 ${d}일`;
    // ★① 날짜가 바뀌면 편집 대상을 **먼저** 끊는다 (사건 B, 2026-08-27).
    //   logDate 는 이 줄에서 즉시 바뀌는데 editingLogId 는 아래 checkExistingLog() 의
    //   서버 왕복이 끝나야 갱신된다. 그 사이에 저장하면 **옛 날짜 문서를 덮어쓴다** —
    //   실제로 8/26 일지 6줄이 그렇게 사라졌다. 끊어 두면 최악이라도 새 문서가 하나
    //   생길 뿐이고, checkExistingLog() 가 곧 올바른 문서로 다시 채운다.
    //   ★같은 날짜면 끊지 않는다. 공연히 끊으면 같은 날에 문서가 둘 생긴다.
    if (state.logLoadedDate && state.logLoadedDate !== state.recordDate) state.editingLogId = null;
    if (logDateInput) logDateInput.value = state.recordDate;
    if (complaintDateInput) complaintDateInput.value = state.recordDate;
    if (!opts.skipLogLoad && typeof window.checkExistingLog === 'function') {
        window.checkExistingLog();
    }
    renderRecordComplaintList();
    // ★'최근 업무일지' 목록은 **보고 있는 날짜를 빼고** 그린다(renderJournalRecent 의
    //   `d.date !== state.recordDate`). 그래서 날짜가 바뀌면 다시 그려야 한다 —
    //   안 그리면 지금 보고 있는 그 날이 목록에도 남아, 같은 날짜가 위아래로 두 번 나온다
    //   (2026-09-09 실사용 문의: 9/8 을 보는데 아래 목록에도 9/8 이 있었다).
    //   ★2-8(c18bf6c)이 고친 것은 칸과 헤더다. 이 목록은 그 손이 닿지 않은 자리였다.
    //   window 경유는 위 checkExistingLog 와 같은 패턴 — record.js ↔ worklog.js 순환 import 회피.
    if (typeof window.renderJournalRecent === 'function') window.renderJournalRecent();
    updateRecordCounts();
    updateHyphenOverlay();
}

function shiftRecordDate(delta) {
    const [y, m, d] = (state.recordDate || todayStr()).split('-').map(Number);
    const dt = new Date(y, m - 1, d + delta);
    const next = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
    setRecordDate(next);
}

function recordPrevDay() { shiftRecordDate(-1); }
function recordNextDay() { shiftRecordDate(1); }
function recordToday()   { setRecordDate(todayStr()); }

// ── 하이픈 오버레이 ─────────────────────────────────
function updateHyphenOverlay() {
    const ta = document.getElementById('logContent');
    const ov = document.getElementById('hyphenOverlay');
    if (!ta || !ov) return;
    // ★줄바꿈 수만큼 '-' 를 찍으면 안 된다 — 긴 줄이 화면에서 접히면 하이픈이 접힌 자리에 붙고
    //   아래 줄이 하나씩 밀린다(2026-10-13 실사용 신고). 줄마다 몇 줄로 접히는지 재서 그만큼 띄운다.
    // ★재는 칸은 div 가 아니라 **같은 클래스의 textarea** 다 — 글자 확대(zoom 1.25)에서 textarea 는
    //   같은 폭의 div 보다 일찍 꺾인다(실측: 31줄 vs 30줄). 같은 요소라야 같은 자리에서 꺾인다.
    let m = ov.parentElement.querySelector('.record-hyphen-measure');
    if (!m) {
        m = document.createElement('textarea');
        m.className = ta.className + ' record-hyphen-measure';
        m.tabIndex = -1;
        m.setAttribute('aria-hidden', 'true');
        ov.parentElement.appendChild(m);
    }
    // 세로 스크롤바가 생기면 글 폭이 그만큼 줄어든다 — 재는 칸도 같이
    m.style.overflowY = ta.scrollHeight > ta.clientHeight ? 'scroll' : 'hidden';
    const cs = getComputedStyle(ta);
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom), lh = parseFloat(cs.lineHeight);
    ov.textContent = (ta.value || '').split('\n').map((line) => {
        m.value = line;
        const rows = Math.max(1, Math.round((m.scrollHeight - pad) / lh));
        return '-' + '\n'.repeat(rows - 1);   // 개조식 '-' (긴 대시 '—' 는 2026-10-03 걷음)
    }).join('\n') + '\n ';   // 빈 줄 하나 더 — 없으면 끝까지 내렸을 때 이 칸이 textarea 보다 덜 내려가 하이픈이 5px 처진다(실측)
    ov.scrollTop = ta.scrollTop;
}
function initHyphenOverlay() {
    const ta = document.getElementById('logContent');
    if (!ta || ta.dataset.hyphenInit === '1') return;
    ta.dataset.hyphenInit = '1';
    ta.addEventListener('input', updateHyphenOverlay);
    ta.addEventListener('scroll', () => {
        const ov = document.getElementById('hyphenOverlay');
        if (ov) ov.scrollTop = ta.scrollTop;
    });
    // 폭·높이가 바뀌면(창 크기 · 칸 늘이기 · 탭이 처음 보일 때 0→실제 폭) 꺾이는 자리도 바뀐다
    new ResizeObserver(updateHyphenOverlay).observe(ta);
    updateHyphenOverlay();
}

// ── 민원 주체 토글 ─────────────────────────────────
function setComplaintSubject(subj) {
    // '' = 접수 주체를 안 적은 옛 민원. 고칠 때 임차인으로 바꿔 저장하지 않게 그대로 둔다(QA 12-01 §3). 새 민원은 부르는 쪽이 'tenant'
    if (subj !== '' && !SUBJ_LABELS[subj]) subj = 'tenant';
    state.complaintSubjectType = subj;
    const typeInput = document.getElementById('complaintSubjectType');
    if (typeInput) typeInput.value = subj;
    document.querySelectorAll('[data-action="setComplaintSubject"]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.subj === subj);
    });
    const [p1, p2] = SUBJ_PLACEHOLDERS[subj] || SUBJ_PLACEHOLDERS.tenant;
    const mainEl = document.getElementById('complaintSubjectMain');
    const subEl = document.getElementById('complaintSubjectSub');
    if (mainEl) mainEl.placeholder = p1;
    if (subEl) subEl.placeholder = p2;
}

// ── 진행중/완료 탭 ─────────────────────────────────
function setRecordComplaintTab(tab) {
    state.recordComplaintTab = (tab === '완료') ? '완료' : '진행중';
    document.querySelectorAll('[data-action="setRecordComplaintTab"]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === state.recordComplaintTab);
    });
    renderRecordComplaintList();
}

// ── 민원 리스트 렌더 ────────────────────────────────
function formatComplaintTime(c) {
    const t = c.createdAt || c.updatedAt;
    if (!t) return '';
    let d;
    if (typeof t.toDate === 'function') d = t.toDate();
    else if (t.seconds) d = new Date(t.seconds * 1000);
    else d = new Date(t);
    if (!d || isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function renderRecordComplaintList() {
    const listEl = document.getElementById('recordComplaintList');
    if (!listEl) return;
    const date = state.recordDate;
    const allDates = document.getElementById('recordAllComplaintDates')?.checked === true;
    const all = (state.complaintsData || []).filter(c => allDates || c.date === date);
    const pending = all.filter(c => c.status !== '완료');
    const done    = all.filter(c => c.status === '완료');

    const pCount = document.getElementById('recordTabCountPending');
    const dCount = document.getElementById('recordTabCountDone');
    const totalEl = document.getElementById('recordComplaintTotal');
    if (pCount) pCount.textContent = pending.length;
    if (dCount) dCount.textContent = done.length;
    if (totalEl) totalEl.textContent = `${allDates ? '전체 기간 접수' : '이 날짜 접수'} ${all.length}건`;

    const items = state.recordComplaintTab === '완료' ? done : pending;
    if (items.length === 0) {
        const msg = state.recordComplaintTab === '완료' ? '완료된 민원이 없습니다' : '진행중인 민원이 없습니다';
        listEl.innerHTML = html`<div class="record-complaint-empty">${msg}</div>`;
        return;
    }
    const rows = items.map(c => {
        const subjType = c.subjectType || 'tenant';
        const label = SUBJ_LABELS[subjType] || '';
        const main = c.subjectMain || '';
        const sub  = c.subjectSub || '';
        const time = formatComplaintTime(c);
        const metaParts = [];
        if (label) metaParts.push(label);
        if (main) metaParts.push(main);
        if (sub) metaParts.push(sub);
        if (allDates) metaParts.push(c.date || '날짜 미기재');
        if (time) metaParts.push(time);
        const meta = metaParts.join(' · ');
        const title = ((c.content || c.title || '').split('\n')[0] || '').trim() || '(내용 없음)';
        const status = c.status || '처리중';
        const isNew = status === '신규';
        const statusClass = isNew ? 'status-new' : '';
        return html`<div class="record-complaint-row" data-action="editComplaint" data-id="${c.id}">
            <span class="record-row-dot ${isNew ? 'urgent' : ''}"></span>
            <div class="record-row-body">
                <div class="record-row-title">${title}</div>
                ${meta ? html`<div class="record-row-meta">${meta}</div>` : ''}
            </div>
            <select class="record-row-status ${statusClass}" data-action="recordChangeStatus" data-id="${c.id}" data-stop="1">
                <option ${status === '신규' ? 'selected' : ''}>신규</option>
                <option ${status === '처리중' ? 'selected' : ''}>처리중</option>
                <option ${status === '완료' ? 'selected' : ''}>완료</option>
            </select>
        </div>`;
    });
    listEl.innerHTML = html`${rows}`;
}

function updateRecordCounts() {
    const sum = document.getElementById('recordCountsSummary');
    if (!sum) return;
    const date = state.recordDate;
    const logPool = (Array.isArray(state.currentMonthLogs) && date && date.startsWith(state.currentMonthLogsMonth || ''))
        ? state.currentMonthLogs
        : (state.logsData || []);
    const wlCount = logPool.filter(l => l.date === date && (l.content || '').trim()).length;
    const cpCount = (state.complaintsData || []).filter(c => c.date === date).length;
    sum.textContent = `업무일지 ${wlCount}건 · 민원 ${cpCount}건`;
    const complaintCount = document.getElementById('mgrComplaintCount');
    if (complaintCount) complaintCount.textContent = cpCount;
}

// 민원 데이터 변경 시 외부에서 호출 (complaints.js 의 onSnapshot 콜백에서 부름)
function refreshRecord() {
    renderRecordComplaintList();
    updateRecordCounts();
}
document.addEventListener('record:refresh', refreshRecord);

// status select 변경 핸들러
async function recordChangeStatus(id, newStatus) {
    if (typeof window.updateComplaintStatus === 'function') {
        await window.updateComplaintStatus(id, newStatus);
    }
}

export {
    todayStr, setRecordDate, shiftRecordDate,
    recordPrevDay, recordNextDay, recordToday,
    initHyphenOverlay, updateHyphenOverlay,
    setComplaintSubject, setRecordComplaintTab,
    renderRecordComplaintList, updateRecordCounts, refreshRecord,
    recordChangeStatus
};
