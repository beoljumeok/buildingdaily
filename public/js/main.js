// Entry point: assembles all feature modules and binds handlers to window
// (because index.html inline onclick="fn(...)" attributes look up fn on window).

import { state } from './store.js';
import { db, auth, storage } from './api/firebase.js';

import * as dom from './utils/dom.js';
// toggleSidebar는 HTML onclick에서 직접 호출되므로 개별 노출
import { toggleSidebar } from './utils/dom.js';
import * as date from './utils/date.js';
import * as text from './utils/text.js';

import * as authMod from './features/auth.js?v=2';
import * as drafts from './features/drafts.js';
import * as tags from './features/tags.js?v=2';
import * as cal from './features/calendar.js';
import * as wl from './features/worklog.js';
import * as comp from './features/complaints.js?v=3';
import * as ph from './features/photos.js';
import * as docs from './features/docs.js?v=2';
import * as meet from './features/meetings.js?v=3';
import * as appr from './features/approvals.js?v=6';
import * as exp from './features/expenses.js';
import * as dash from './features/dashboard.js?v=2';
import * as excel from './features/excel.js';
import * as prt from './features/print.js';
import * as ai from './features/ai.js';

// 이벤트 위임 라우터 (HTML data-action → feature 핸들러로 라우팅)
import { registerAction, registerActions, initDispatcher } from './dispatch.js';

// Initialize state values that depend on imported functions.
state.selectedDate = date.getTodayStr();

// ============================================
// data-action 핸들러 등록
// ============================================
// 새 HTML은 onclick="fn()" 대신 data-action="..."을 사용.
// 점진 이전 중이라 기존 onclick과 공존.

// 탭 전환: <div data-action="changeTab" data-tab="tab1">
// 사이드바 nav 또는 대시보드 카드의 "전체 보기" 링크 등에서 공용.
registerActions({
    loginPickCard: (el) => authMod.loginPickCard(el),
    loginToggleEye: (el) => authMod.loginToggleEye(el),
    doLogin: () => authMod.doLogin(),
    closeModal: () => dom.closeModal(),
    closeImageViewer: () => dom.closeImageViewer(),
    stopPropagation: (_el, ev) => ev.stopPropagation(),
    toggleSidebar: () => dom.toggleSidebar(),
    doLogout: () => authMod.doLogout(),
    addSafetyCheck: () => dash.addSafetyCheck(),
    addMaintHistory: () => dash.addMaintHistory(),
    cancelMaintEdit: () => dash.cancelMaintEdit(),
    moveMonth: (el) => cal.moveMonth(Number(el.dataset.delta || 0)),
    addEvent: () => cal.addEvent(),
    importEvents: () => cal.importEvents(),
    saveWorkLog: () => wl.saveWorkLog(),
    saveComplaint: () => comp.saveComplaint(),
    cancelComplaintEdit: () => comp.cancelComplaintEdit(),
    migrateAllLegacyComplaints: () => comp.migrateAllLegacyComplaints(),
    filterComplaints: (el) => comp.filterComplaints(el.dataset.filter || 'all', el),
    shiftMonth: (el) => wl.shiftMonth(Number(el.dataset.delta || 0)),
    downloadExcel: () => excel.downloadExcel(),
    aiRefineDoc: (el) => ai.aiRefineDoc(el.dataset.target),
    addDocItem: () => docs.addDocItem(),
    addDocTableRow: () => docs.addDocTableRow(),
    generateHWPDoc: () => docs.generateHWPDoc(),
    submitDoc: (el) => docs.submitDoc(el.dataset.status, el.dataset.area, el.dataset.titleId),
    printDoc: (el) => prt.printDoc(el.dataset.area),
    updateApprovedDoc: () => docs.updateApprovedDoc(),
    previewExpDoc: () => exp.previewExpDoc(),
    submitExpDoc: (el) => exp.submitExpDoc(el.dataset.status),
    setMeetType: (el) => meet.setMeetType(el.dataset.type),
    aiRefineMeet: (el) => meet.aiRefineMeet(el.dataset.target),
    loadLogToTarget: (el) => meet.loadLogToTarget(el.dataset.target),
    generateMeetDoc: () => meet.generateMeetDoc(),
    submitMeeting: (el) => meet.submitMeeting(el.dataset.status),
    hideElement: (el) => {
        const target = document.getElementById(el.dataset.target || '');
        if (target) target.style.display = 'none';
    },
});

registerAction('changeTab', (el) => {
    const tabId = el.dataset.tab;
    if (!tabId) {
        console.warn('[changeTab] data-tab 속성이 없습니다.', el);
        return;
    }
    // nav-item 자체가 클릭된 경우 그대로 사용,
    // 다른 곳(예: 대시보드 카드)에서 호출된 경우 해당 nav-item을 찾아서 활성화.
    const navItem = el.classList.contains('nav-item')
        ? el
        : document.querySelector(`.nav-item[data-tab="${tabId}"]`);
    dom.changeTab(tabId, navItem);
});

initDispatcher();

function bindStaticEvents() {
    const bind = (id, eventName, handler) => {
        const element = document.getElementById(id);
        if (element) element.addEventListener(eventName, handler);
    };
    const bindPhotoInput = (id, kind) => {
        bind(id, 'change', (event) => ph.addPhotos(event.currentTarget, kind));
    };

    bind('loginPass', 'keydown', (event) => {
        if (event.key === 'Enter') authMod.doLogin();
    });
    bind('maintAmt', 'input', (event) => meet.formatAccInput(event.currentTarget));
    bind('maintFiles', 'change', (event) => dash.handleMaintFiles(event.currentTarget));
    bind('logDate', 'change', () => wl.checkExistingLog());
    bind('logContent', 'focus', (event) => text.initHyphen(event.currentTarget));
    bind('logContent', 'keydown', (event) => text.handleKeydownHyphen(event));
    bindPhotoInput('workFiles', 'work');
    bindPhotoInput('complaintFiles2', 'complaint');
    bind('complaintSearch', 'input', () => comp.renderComplaints());
    bind('searchMonth', 'change', () => wl.onMonthInputChange());
    bind('logSearchInput', 'input', () => wl.renderLogsFiltered());
    bind('onlyPendingComplaints', 'change', () => wl.renderLogsFiltered());
    bind('docDraftDate', 'change', () => docs.updateDocNoPrefix());
    bindPhotoInput('docFiles', 'doc');
    bind('expPhotoInput', 'change', (event) => exp.addExpPhotos(event.currentTarget));
    bind('lastMonthReport', 'focus', (event) => text.initCircleNum(event.currentTarget));
    bind('lastMonthReport', 'keydown', (event) => text.handleKeydownCircleNum(event));
    bind('thisMonthResolution', 'focus', (event) => text.initCircleNum(event.currentTarget));
    bind('thisMonthResolution', 'keydown', (event) => text.handleKeydownCircleNum(event));
    document.querySelectorAll('.acc-input').forEach((element) => {
        element.addEventListener('input', (event) => {
            meet.formatAccInput(event.currentTarget);
            meet.calcAcc();
        });
    });
    bindPhotoInput('meetFiles', 'meet');
}

bindStaticEvents();

// Expose everything HTML onclick handlers need on window.
// (Also exposes a few values like TAG_CATEGORIES; that's harmless.)
Object.assign(
    window,
    dom, date, text,
    authMod, drafts, tags, cal, wl, comp, ph, docs, meet, appr, exp, dash, excel, prt, ai
);

// Also expose state/db/auth/storage for debugging parity with the old globals.
window.state = state;
window.db = db;
window.auth = auth;
window.storage = storage;
window.toggleSidebar = toggleSidebar;

// ============================================
// 초기화 (original window.onload from app.js)
// ============================================
window.addEventListener('load', function() {
    document.getElementById('logDate').value = date.getTodayStr();
    document.getElementById('searchMonth').value = date.getMonthStr();
    document.getElementById('eventInput').placeholder = `${state.selectedDate} 일정 추가`;
    document.getElementById('docDraftDate').value = date.getTodayStr();
    docs.updateDocNoPrefix();
    document.getElementById('meetDate').value = date.getTodayStr();

    docs.addDocItem('계정과목', '');
    docs.addDocItem('금    액', '');
    docs.addDocItem('입 금 처', '');

    // events 리스너는 로그인 후 auth 상태 변경 시 설정 (권한 문제 방지)
    // 로그아웃 → 재로그인 시 리스너 중복 생성 방지를 위해 구독 해제 변수 관리
    let eventsUnsub = null;
    auth.onAuthStateChanged(user => {
        if (eventsUnsub) { eventsUnsub(); eventsUnsub = null; }
        if (user) {
            eventsUnsub = db.collection("events").onSnapshot(snapshot => {
                state.eventsData = {};
                snapshot.forEach(doc => {
                    const data = doc.data();
                    if(!state.eventsData[data.date]) state.eventsData[data.date] = [];
                    state.eventsData[data.date].push({id: doc.id, text: data.text});
                });
                if(document.getElementById('mainDashboard').style.display === 'flex') {
                    cal.renderCalendar();
                }
            }, err => console.error('events 로드 오류:', err));
        }
    });

    // localStorage에서 임시 데이터 복구
    drafts.restoreFromLocalStorage();

    // 1분마다 자동 저장
    setInterval(drafts.autoSaveToLocalStorage, 60000);
});
