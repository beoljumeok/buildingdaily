import { dateKo } from '../utils/date.js';

// 소장 모바일 화면 배치만 변경한다. 기록·승인·인쇄는 각 기능의 기존 동작을 사용한다.
const sections = {
    tab2: ['업무 기록', '', '', ['log', 'log-edit', 'complaints', 'complaint-edit', 'complaint-detail']],
    tab3: ['기록 모아보기', '업무 기록', 'tab2'],
    tabMaint: ['보수 이력', '업무 기록', 'tab2'],
    tabSafety: ['점검·일정', '', ''],
    tab1: ['점검·일정', '', ''],
    tabStdLog: ['표준 관리일지', '오늘', 'tabToday', ['summary', 'paper']],
    tabDash: ['이달 현황판', '오늘', 'tabToday'],
    tabLegal: ['분쟁 도우미', '오늘', 'tabToday'],
    tab6: ['문서·결재', '', ''],
    tab4: ['기안 작성', '문서·결재', 'tab6', ['write', 'preview']],
    tabNotice: ['공고문 작성', '문서·결재', 'tab6', ['write', 'preview']],
    tab8: ['지출품의 작성', '문서·결재', 'tab6', ['write', 'preview']],
    tab5: ['회의록 작성', '문서·결재', 'tab6', ['write', 'preview']],
    tab7: ['회의록', '문서·결재', 'tab6'],
    tabMonthly: ['월별 보고서', '문서·결재', 'tab6'],
};
const recordTitles = { 'log-edit': '업무일지 작성·수정', 'complaint-edit': '민원 작성', 'complaint-detail': '민원 상세' };

export function isManagerPhone() {
    return !!document.querySelector('#mainDashboard[data-manager-mobile]') && matchMedia('(max-width: 640px)').matches;
}

export function renderManagerMobileFrame(tabId) {
    const frame = document.getElementById('mgrFrame');
    if (!frame) return;
    const page = sections[tabId];
    frame.hidden = !page;
    if (!page) return;
    const [title, parent, back] = page;
    const view = document.getElementById(tabId)?.dataset.mgrView;
    document.getElementById('mgrPageTitle').textContent = tabId === 'tab2' ? recordTitles[view] || title : title;
    const site = document.getElementById('sbLogoSub')?.textContent || '';
    document.getElementById('mgrContext').textContent = site;
    const backButton = document.getElementById('mgrBack');
    backButton.hidden = !back;
    backButton.dataset.tab = back;
    document.getElementById('mgrBackText').textContent = parent;
    document.getElementById('mgrBrand').hidden = !!back;
    const menuSite = document.getElementById('mgrMenuSite');
    if (menuSite) menuSite.textContent = site;
}

export function setManagerMobileView(id, view, scroll = false) {
    if (!isManagerPhone() || !sections[id]?.[3]?.includes(view)) return;
    const pane = document.getElementById(id);
    if (!pane) return;
    pane.dataset.mgrView = view;
    const selected = id === 'tab2' ? (view.startsWith('complaint') ? 'complaints' : 'log') : view;
    pane.querySelectorAll('[data-action="managerMobileView"][aria-pressed]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.view === selected));
    });
    if (pane.classList.contains('active')) {
        renderManagerMobileFrame(id);
        if (scroll) document.querySelector('.main-content')?.scrollTo({top:0, left:0});
    }
}

export function renderManagerLogSummary(content, saved) {
    const list = document.getElementById('mgrLogLines');
    if (!list) return;
    const lines = String(content || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    list.replaceChildren(...(lines.length ? lines : ['이 날짜에 작성한 업무일지가 없어요.']).map(line => {
        const item = document.createElement('li');
        item.textContent = line;
        return item;
    }));
    document.getElementById('mgrLogSaved').hidden = !saved;
    document.getElementById('mgrLogCount').textContent = saved ? '1' : '0';
    document.getElementById('mgrLogEdit').textContent = saved ? '일지 수정' : '일지 작성';
}

export function renderManagerComplaint(doc) {
    if (!doc) return;
    const panel = document.getElementById('mgrComplaintDetail');
    if (!panel) return;
    const pieces = {
        name: (doc.title || doc.content || '민원').split('\n')[0],
        scope: [doc.subjectMain, dateKo(doc.date)].filter(Boolean).join(' · '),
        status: doc.status || '처리중',
        content: doc.content || doc.title || '',
        note: doc.memo || '',
    };
    for (const [name, value] of Object.entries(pieces)) {
        const target = panel.querySelector('[data-mgr-field="' + name + '"]');
        target.textContent = value;
        if (name === 'note') target.parentElement.hidden = !value;
    }
    const edit = panel.querySelector('.mgr-actions [data-action="editComplaint"]');
    edit.dataset.id = doc.id;
    const photo = panel.querySelector('[data-mgr-field="photo"]');
    const count = Array.isArray(doc.photos) ? doc.photos.length : 0;
    photo.textContent = count ? '사진·첨부 ' + count + '건 · 수정 화면에서 보기' : '';
    photo.hidden = !count;
    photo.dataset.id = doc.id;
    setManagerMobileView('tab2', 'complaint-detail', true);
}

export function renderManagerDocumentSummary(doc, kind) {
    const summary = document.getElementById(kind === 'meeting' ? 'mgrMeetSummary' : 'mgrApprovalSummary');
    if (!summary) return;
    const raw = doc.rawData || {};
    const title = doc.title || raw.agendaTitle || raw.expTitle || '문서';
    const body = kind === 'meeting' ? raw.thisMonthResolution : raw.expNote || raw.docPurpose || raw.noticeWhat;
    const detail = summary.querySelector('[data-mgr-doc-body]');
    summary.querySelector('h2').textContent = title;
    summary.querySelector('[data-mgr-doc-date]').textContent = dateKo(doc.date || raw.meetDate || raw.expDate);
    summary.querySelector('[data-mgr-doc-status]').textContent = doc.status || (kind === 'meeting' ? '공유 회의록' : '대기');
    detail.textContent = typeof body === 'string' ? body : '';
    detail.hidden = !detail.textContent.trim();
    const showOriginal = summary.parentElement.querySelector('.mgr-original input');
    if (showOriginal) showOriginal.checked = false;
    const amount = summary.querySelector('[data-mgr-doc-amount]');
    if (amount) {
        const number = Number(String(raw.expAmount ?? doc.amount ?? '').replace(/[^0-9.-]/g,''));
        amount.textContent = Number.isFinite(number) && number > 0 ? number.toLocaleString('ko-KR') + '원' : '';
        amount.hidden = !amount.textContent;
    }
    for (const role of ['vp', 'pres']) {
        const el = summary.querySelector('[data-mgr-approval="' + role + '"]');
        if (el) el.parentElement.dataset.st = el.textContent = doc[role + 'Status'] || '대기';   // data-st = 데스크톱 결재 진행 점 색(대기는 빈 점)
    }
    document.querySelector('.main-content')?.scrollTo({ top: 0, left: 0, behavior: 'instant' });
}
