// Entry point: assembles all feature modules and binds handlers to window
// (because index.html inline onclick="fn(...)" attributes look up fn on window).

import { state } from './store.js';
import { db, auth, storage, APT_ID } from './api/firebase.js';

import * as dom from './utils/dom.js';
// toggleSidebar는 HTML onclick에서 직접 호출되므로 개별 노출
import { toggleSidebar } from './utils/dom.js';
import * as date from './utils/date.js';
import * as text from './utils/text.js';

import * as authMod from './features/auth.js?v=2';
import * as loginMulti from './features/login-multi.js';
import * as drafts from './features/drafts.js';
import * as tags from './features/tags.js?v=2';
import * as cal from './features/calendar.js?v=4';
import * as wl from './features/worklog.js';
import * as comp from './features/complaints.js?v=4';
import * as ph from './features/photos.js';
import * as docs from './features/docs.js?v=2';
import * as meet from './features/meetings.js?v=9';
import * as appr from './features/approvals.js?v=7';
import * as exp from './features/expenses.js';
import * as dash from './features/dashboard.js?v=2';
import * as excel from './features/excel.js';
import * as prt from './features/print.js';
import * as ai from './features/ai.js';
import * as monthly from './features/monthlyReport.js';
import * as cmp from './features/compare.js';   // ★?v= 붙이지 말 것 — monthlyReport 와 한 인스턴스를 공유해야 한다(§5)
import * as rec from './features/record.js';
import * as dispute from './features/dispute.js';
import * as today from './features/today.js';
import * as stdlog from './features/stdlog.js';
import * as officerWeek from './features/officerWeek.js';
import * as hq from './features/hq.js';
import * as workflow from './features/workflow.js';
import { blockEdit, initDocumentBlocks } from './features/documentBlocks.js';
import * as notice from './features/notice.js';

// 이벤트 위임 라우터 (HTML data-action → feature 핸들러로 라우팅)
import { registerAction, registerActions, initDispatcher } from './dispatch.js';
import * as usage from './usage.js';
import * as habit from './features/habit.js';

// Initialize state values that depend on imported functions.
state.selectedDate = date.getTodayStr();
initDocumentBlocks();
exp.initExpenseClipboard();
workflow.initWorkflow();

// ============================================
// data-action 핸들러 등록
// ============================================
// 새 HTML은 onclick="fn()" 대신 data-action="..."을 사용.
// 점진 이전 중이라 기존 onclick과 공존.

// 탭 전환: <div data-action="changeTab" data-tab="tab1">
// 사이드바 nav 또는 대시보드 카드의 "전체 보기" 링크 등에서 공용.
// 글자 크기 토글 — 사이드바 하단 가/가/가 버튼 + localStorage 영구 저장
function applyFontSize(size) {
    if (size !== 'large' && size !== 'xlarge') size = 'normal';
    if (size === 'normal') delete document.documentElement.dataset.fontsize;
    else document.documentElement.dataset.fontsize = size;
    document.querySelectorAll('.sb-fs-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.size === size);
    });
    try { localStorage.setItem('danjion_font_size', size); } catch (e) {}
}
// 페이지 로드 시 active 표시 동기화 (zoom 적용은 head의 inline script가 이미 처리)
// ★기본값은 head 의 인라인 스크립트와 **같아야 한다**(둘 다 'large').
//   다르면 화면은 커져 있는데 '가 가 가' 활성 표시가 엉뚱한 칸에 붙는다.
applyFontSize(localStorage.getItem('danjion_font_size') || 'large');

registerActions({
    blockEdit,
    pasteExpImage: () => exp.pasteExpImage(),
    workflowAction: el => workflow.workflowAction(el),
    // 11b 모아보기 탭 분리 — 렌더는 그대로, 표시만 전환(업무 기록=아카이브 / 민원=상태 추적)
    setMoaMode: (el) => {
        const mode = el.dataset.mode === 'comp' ? 'comp' : 'work';
        document.querySelectorAll('#moaTabs .hub-tab').forEach(t => t.classList.toggle('on', t.dataset.mode === mode));
        const w = document.getElementById('moaPaneWork');
        const c = document.getElementById('moaPaneComp');
        if (w) w.style.display = mode === 'work' ? '' : 'none';
        if (c) c.style.display = mode === 'comp' ? '' : 'none';
    },
    weekShift: (el) => officerWeek.shiftWeek(el),   // 관리단 '이번 주' 상단바 ‹ › (2026-11-19)
    loginPickCard: (el) => authMod.loginPickCard(el),
    loginToggleEye: (el) => authMod.loginToggleEye(el),
    loginUseCustomEmail: () => authMod.loginUseCustomEmail(),
    // 멀티빌딩 로그인 (login-multi.js)
    loginPickSite: (el) => loginMulti.loginPickSite(el),
    loginBackSites: () => loginMulti.loginBackSites(),
    loginTogglePin: (el, ev) => loginMulti.loginTogglePin(el, ev),
    loginResolveCode: () => loginMulti.loginResolveCode(),
    loginPickDemo: (el) => loginMulti.loginPickDemo(el),
    loginPickUser: (el) => loginMulti.loginPickUser(el),
    setFontSize: (el) => applyFontSize(el.dataset.size),
    doLogin: () => authMod.doLogin(),
    closeModal: () => dom.closeModal(),
    closeImageViewer: () => dom.closeImageViewer(),
    stopPropagation: (_el, ev) => ev.stopPropagation(),
    toggleSidebar: () => dom.toggleSidebar(),
    doLogout: () => authMod.doLogout(),
    openPwChange: () => authMod.openPwChange(),
    openKakaoLink: () => authMod.openKakaoLink(),
    addSafetyCheck: () => dash.addSafetyCheck(),
    addMaintHistory: () => dash.addMaintHistory(),
    openMaintWizard: () => dash.openMaintWizard(),
    cancelMaintEdit: () => dash.cancelMaintEdit(),
    prevMaintStep: () => dash.prevMaintStep(),
    nextMaintStep: () => dash.nextMaintStep(),
    moveMonth: (el) => cal.moveMonth(Number(el.dataset.delta || 0)),
    addEvent: () => cal.addEvent(),
    importEvents: () => cal.importEvents(),
    saveWorkLog: () => wl.saveWorkLog(),
    saveLogDraft: () => { drafts.autoSaveToLocalStorage(); dom.uiToast('임시 저장되었습니다'); },
    toggleJournalRecent: () => wl.toggleJournalRecent(),
    recordPrevDay: () => rec.recordPrevDay(),
    recordNextDay: () => rec.recordNextDay(),
    recordToday: () => rec.recordToday(),
    setComplaintSubject: (el) => rec.setComplaintSubject(el.dataset.subj),
    setRecordComplaintTab: (el) => rec.setRecordComplaintTab(el.dataset.tab),
    recordChangeStatus: (el, ev) => { ev.stopPropagation(); /* handled via change listener */ },
    saveComplaint: () => comp.saveComplaint(),
    cancelComplaintEdit: () => comp.cancelComplaintEdit(),
    migrateAllLegacyComplaints: () => comp.migrateAllLegacyComplaints(),
    shiftMonth: (el) => wl.shiftMonth(Number(el.dataset.delta || 0)),
    downloadExcel: () => excel.downloadExcel(),
    aiRefineDoc: (el) => ai.aiRefineDoc(el.dataset.target),
    addDocItem: () => docs.addDocItem(),
    addDocTableRow: () => docs.addDocTableRow(),
    readDocQuote: () => docs.readDocQuote(),
    generateHWPDoc: () => docs.generateHWPDoc(),
    submitDoc: (el) => docs.submitDoc(el.dataset.status, el.dataset.area, el.dataset.titleId),
    printDoc: (el) => prt.printDoc(el.dataset.area),
    updateApprovedDoc: () => docs.updateApprovedDoc(),
    previewExpDoc: () => exp.previewExpDoc(),
    submitExpDoc: (el) => exp.submitExpDoc(el.dataset.status),
    updateApprovedExp: () => exp.updateApprovedExp(),
    setMeetType: (el) => meet.setMeetType(el.dataset.type),
    setMeetPhotoPerPage: (el) => meet.setMeetPhotoPerPage(el.dataset.n),   // 미리보기는 LIVE_PREVIEW(tab5 click)가 다시 그린다
    aiRefineMeet: (el) => meet.aiRefineMeet(el.dataset.target),
    generateMeetDoc: () => meet.generateMeetDoc(),
    submitMeeting: (el) => meet.submitMeeting(el.dataset.status),
    resetDocForm: () => docs.resetDocForm(),
    resetMeetForm: () => meet.resetMeetForm(),
    resetExpForm: () => exp.resetExpForm(),
    loadWorklogsToReport: () => meet.loadWorklogsToReport(),
    loadPrevAcc: () => meet.loadPrevAccCarry(),
    shiftStdLog: (el) => stdlog.shiftStdLogDate(Number(el.dataset.delta || 0)),
    printStdLog: () => stdlog.printStdLog(),
    printStdLogRange: () => stdlog.printStdLogRange(),
    openStdLogRange: (el) => stdlog.openStdLogRange(el),
    toggleStdLogFacility: (el) => stdlog.toggleStdLogFacility(el),
    viewLogInMoa: (el) => wl.viewLogInMoa(el.dataset.date),
    printTimeline: () => wl.printTimeline(),
    searchTimeline: (el) => wl.searchTimeline(el.dataset.q),
    openRepeatTimeline: (el) => wl.openRepeatTimeline(el.dataset.q),
    applyTodayChip: (el) => today.applyTodayChip(el), // 오늘 적기 추천 칩 → 입력창 채우기(전송은 사용자가)
    hideElement: (el) => {
        const target = document.getElementById(el.dataset.target || '');
        if (target) target.style.display = 'none';
    },

    // --- 이미지 / 사진 공용 ---
    openImageViewer: (el) => {
        // <img data-action="openImageViewer"> 에서 자신의 src 사용
        const src = el.dataset.src || el.getAttribute('src') || '';
        if (!src) return;
        // ★2-3: 같은 묶음의 사진을 좌우로 넘긴다. 묶음 = **부모**. 부모가 사진 한 장만 감싼 틀(.photo-wrap 등)이면
        //   그 한 단계 위까지만. 그 이상은 올라가지 않는다 — '사진 2장 이상 나올 때까지 올라가기'로 했더니
        //   사진 한 장짜리 카드에서 목록 전체로 올라가 **옆 카드 사진까지 6장이 한 줄로 섞였다**(check-viewer-nav ④ 실측).
        const srcOf = (i) => i.dataset.src || i.getAttribute('src') || '';
        const groupIn = (p) => (p ? [...p.querySelectorAll('img[data-action="openImageViewer"]')].filter(srcOf) : []);
        const explicitGroup = el.closest('[data-viewer-group]');
        let imgs = groupIn(explicitGroup || el.parentElement);
        if (!explicitGroup && imgs.length === 1) imgs = groupIn(el.parentElement && el.parentElement.parentElement);
        const many = imgs.length > 1;
        dom.openImageViewer(src, many ? imgs.map(srcOf) : undefined, many ? imgs.indexOf(el) : undefined);
    },
    viewerPrev: () => dom.viewerStep(-1),
    viewerNext: () => dom.viewerStep(1),
    removePhoto: (el) => ph.removePhoto(el.dataset.kind, Number(el.dataset.idx)),
    // 전후 비교(compare.js) — 진입점은 위 뷰어의 [비교에 담기] 하나
    addToCompare: () => cmp.addToCompare(),
    swapCompare: () => cmp.swapCompare(),
    saveCompare: (el) => cmp.saveCompare(el),
    closeCompare: () => cmp.closeCompare(),
    deleteCompare: () => cmp.deleteCompare(),
    openSavedCompare: (el) => cmp.openSavedCompare(el.dataset.id),

    // --- worklog ---
    editLogFromList: (el) => wl.editLogFromList(el.dataset.date),
    deleteLogEntry: (el) => wl.deleteLogEntry(el.dataset.id),
    toggleLogMore: (el) => wl.toggleLogMore(el.dataset.id, el),

    // --- expenses ---
    removeExpPhoto: (el) => exp.removeExpPhoto(Number(el.dataset.idx)),

    // --- calendar ---
    selectDate: (el) => cal.selectDate(el.dataset.date),
    openEventModal: (el, ev) => { ev.stopPropagation(); cal.openEventModal(el.dataset.id); },
    deleteEvent: (el) => cal.deleteEvent(el.dataset.id),

    // --- docs (행 삭제 공용) ---
    removeClosestRow: (el) => {
        const sel = el.dataset.target;
        const row = sel ? el.closest(sel) : null;
        if (row) row.remove();
    },

    // --- approvals ---
    setApprovalTab: (el) => appr.setApprovalTab(el.dataset.tab),
    setApprovalTypeFilter: (el) => appr.setApprovalTypeFilter(el.dataset.type),
    viewApproval: (el) => appr.viewApproval(el.dataset.id, el.dataset.type || 'approval'),
    updateApprovalStatus: (el) => appr.updateApprovalStatus(el.dataset.id, el.dataset.status),
    editRejectedApproval: (el) => appr.editRejectedApproval(el.dataset.id),
    deleteApproval: (el) => appr.deleteApproval(el.dataset.id),
    printApproval: () => appr.printApproval(),
    viewApprovalRevisions: (el) => appr.viewApprovalRevisions(el.dataset.id),
    showApprovalRevision: (el) => appr.showApprovalRevision(Number(el.dataset.i) || 0),
    loadDraftDoc: (el) => appr.loadDraftDoc(el.dataset.id),

    // --- meetings (approvals.js 에서도 호출) ---
    editMeeting: (el) => meet.editMeeting(el.dataset.id),
    deleteMeeting: (el) => meet.deleteMeeting(el.dataset.id),
    publishMeetingDraft: (el) => meet.publishMeetingDraft(el.dataset.id),

    // --- tags ---
    toggleTag: (el) => tags.toggleTag(el.dataset.target, el.dataset.tag, el),
    toggleLogTagFilter: (el) => tags.toggleLogTagFilter(el.dataset.tag, el),

    // --- complaints ---
    editComplaint: (el) => comp.editComplaint(el.dataset.id),
    deleteComplaint: (el) => comp.deleteComplaint(el.dataset.id),
    migrateOneWorkLog: (el) => comp.migrateOneWorkLog(el.dataset.id),
    complaintToggleDot: (el, ev) => {
        ev.stopPropagation();
        const { mode, id, next, idx } = el.dataset;
        if (mode === 'legacy') comp.toggleLegacyResolved(id, next, Number(idx));
        else if (mode === 'sub') comp.toggleComplaintSubResolved(id, next, Number(idx));
        else comp.updateComplaintStatus(id, next);
    },

    // --- habit (습관 달력) ---
    habitPrevMonth: () => habit.habitPrevMonth(),
    habitNextMonth: () => habit.habitNextMonth(),

    // --- dashboard ---
    resolveComplaintFromDash: (el) => dash.resolveComplaintFromDash(el.dataset.id),
    editSafetyCheck: (el) => dash.editSafetyCheck(el.dataset.id),
    cancelSafetyEdit: () => dash.cancelSafetyEdit(),
    deleteSafetyCheck: (el) => dash.deleteSafetyCheck(el.dataset.id),
    completeSafetyCheck: (el) => dash.completeSafetyCheck(el.dataset.id),
    reopenSafetyCheck: (el) => dash.reopenSafetyCheck(el.dataset.id),
    editMaintHistory: (el) => dash.editMaintHistory(el.dataset.id),
    deleteMaintHistory: (el) => dash.deleteMaintHistory(el.dataset.id),
    setMaintListTab: (el) => dash.setMaintListTab(el.dataset.view),
    removeMaintFile: (el) => dash.removeMaintFile(Number(el.dataset.idx)),
    toggleMaintReasonTag: (el) => dash.toggleMaintReasonTag(el.dataset.reason, el),
    removeMaintPhoto: (el) => dash.removeMaintPhoto(el.dataset.kind, Number(el.dataset.idx)),
    openMaintPhotoPicker: (el) => dash.openMaintPhotoPicker(el),
    toggleMaintPickPhoto: (el) => dash.toggleMaintPickPhoto(el),
    confirmMaintPhotoPick: () => dash.confirmMaintPhotoPick(),
    closeMaintPhotoPicker: () => dash.closeMaintPhotoPicker(),
    toggleMaintCardDetail: (el) => dash.toggleMaintCardDetail(el.dataset.id),
    applyMaintVendor: (el) => dash.applyMaintVendor(el.dataset.company),
    changeReportMonth: (el) => monthly.changeReportMonth(Number(el.dataset.delta || 0)),
    reportToThisMonth: () => monthly.reportToThisMonth(),
    printMonthlyReport: () => monthly.printMonthlyReport(),
    // 오늘 (간편 화면)
    setTodayTab: (el) => today.setTodayTab(el),
    sendTodayMsg: () => today.sendTodayMsg(),
    toggleTodayMic: () => today.toggleTodayMic(),
    saveTodayDraft: () => today.saveTodayDraft(),
    fixTodayDraft: () => today.fixTodayDraft(),
    removeTodayDraftItem: (el) => today.removeTodayDraftItem(el),
    editTodayDraftItem: (el) => today.editTodayDraftItem(el),
    commitTodayDraftItem: () => today.commitTodayDraftItem(),
    resolveTodayComplaint: (el) => today.resolveTodayComplaint(el),
    keepUnsortedRecord: (el) => today.keepUnsortedRecord(el),   // P0-6 정리 안 된 기록 → 일지로
    dropUnsortedRecord: (el) => today.dropUnsortedRecord(el),   // P0-6 정리 안 된 기록 → 버림
    editSavedItem: (el) => today.editSavedItem(el),
    deleteSavedItem: (el) => today.deleteSavedItem(el),
    toggleComplaintStatus: (el) => today.toggleComplaintStatus(el),
    switchSavedKind: (el) => today.switchSavedKind(el),
    toggleDraftKind: (el) => today.toggleDraftKind(el),
    chooseTodayTarget: (el) => today.chooseTodayTarget(el),
    cancelTodayPending: () => today.cancelTodayPending(),
    // 휴대폰 '오늘' 화면 단계(홈 → 적기 → 분류 확인 → 완료)와 아래에서 올라오는 창 — 오늘 모듈의 '휴대폰 화면' 절
    openTodayWrite: () => today.openTodayWrite(),
    openTodayVoice: () => today.openTodayVoice(),
    closeTodayWrite: () => today.closeTodayWrite(),
    todayReviewBack: () => today.todayReviewBack(),
    todayDoneOk: () => today.todayDoneOk(),
    openDraftSheet: (el) => today.openDraftSheet(el),
    openSavedSheet: (el) => today.openSavedSheet(el),
    closeTodaySheet: () => today.closeTodaySheet(),
    sheetDraftKind: (el) => today.sheetDraftKind(el),
    sheetDraftSave: () => today.sheetDraftSave(),
    sheetDraftRemove: () => today.sheetDraftRemove(),
    undoDraftRemove: () => today.undoDraftRemove(),
    todaySavedAct: (el) => today.todaySavedAct(el),
    // 본사(HQ) 화면
    openHqSite: (el) => hq.openHqSite(el),
    closeHqSite: () => hq.closeHqSite(),
    setHqTab: changeHqMenuAction,
    onHqEnter: () => hq.onHqEnter(),
    hqNavigate: changeHqMenuAction,
    hqControl: (el) => hq.hqControl(el),
    hqMore: () => hq.hqMore(),
    hqAgentRun: () => hq.hqAgentRun(),          // 2026-11-17 본사 에이전트 — 주간 취합(데모·QA 본사만)
    hqAgentOpen: (el) => hq.hqAgentOpen(el),
    hqAgentSource: (el) => hq.hqAgentSource(el),
    openHqRecord: (el) => hq.openHqRecord(el),
    closeHqRecord: () => hq.closeHqRecord(),
    // 2-30 공고문
    pickNoticePreset: (el) => notice.pickNoticePreset(el),
    setNoticeSk: (el) => notice.setNoticeSk(el),
    setNoticeStyle: (el) => notice.setNoticeStyle(el),
    setNoticeSigner: (el) => notice.setNoticeSigner(el),
    printNotice: () => notice.printNotice(),
    submitNotice: () => notice.submitNotice(),
    openNoticeHistory: () => notice.openNoticeHistory(),
    useNotice: (el) => notice.useNotice(el),
    aiRefineNotice: () => notice.aiRefineNotice(),
    resetNoticeForm: () => notice.resetNoticeForm(),
    removeNoticeLogo: () => notice.removeNoticeLogo(),
    // 분쟁 도우미
    toggleDisputeChat: () => dispute.toggleDisputeChat(),
    sendDisputeMsg: () => dispute.sendDisputeMsg(),
    askDisputeExample: (el) => dispute.askDisputeExample(el),
    newDisputeChat: () => dispute.newDisputeChat(),
  });

// 브라우저 기록은 현재 로그인과 화면이 일치할 때만 복원한다.
let menuSession;
function activeMenuSession(mode) {
    const user = auth.currentUser;
    const role = state.currentUserRole;
    const aptId = APT_ID;
    const screen = document.getElementById(mode === 'hq' ? 'hqScreen' : 'mainDashboard');
    if (!user || !role || !screen?.getClientRects().length) return null;
    if (menuSession?.user !== user || menuSession.role !== role || menuSession.aptId !== aptId || menuSession.mode !== mode) {
        menuSession = { user, role, aptId, mode, id: crypto.randomUUID() };
    }
    return menuSession.id;
}

function recordMenuMove(mode, previous, next) {
    if (!previous || previous === next) return;
    const session = activeMenuSession(mode);
    if (!session) return;
    const current = history.state;
    const destination = { bdMenu: { mode, session, menu: next } };
    if (current?.bdMenu?.session !== session || current.bdMenu.menu !== previous) {
        history.replaceState({ ...current, bdMenu: { mode, session, menu: previous } }, '');
    } else if (current.tdm && previous === 'tabToday') {
        // 앱의 닫기 버튼으로 적기를 닫고 이동하면, '오늘' 위의 빈 뒤로가기 칸을 메뉴로 사용한다.
        history.replaceState(destination, '');
        return;
    }
    history.pushState(destination, '');
}

function activeSiteMenu() {
    return document.querySelector('#mainDashboard .tab-pane.active')?.id;
}

function changeHqMenuAction(el) {
    const previous = hq.currentHqMenu();
    const result = hq.hqNavigate(el);
    recordMenuMove('hq', previous, hq.currentHqMenu());
    return result;
}

window.addEventListener('popstate', (event) => {
    const route = event.state?.bdMenu;
    if (!route?.session || activeMenuSession(route.mode) !== route.session) return;
    if (route.mode === 'hq') {
        if (route.menu === hq.currentHqMenu()) return;
        hq.closeHqRecord();
        hq.hqNavigate({ dataset: { hqtab: route.menu } });
        return;
    }
    const pane = document.getElementById(route.menu);
    if (pane?.matches('#mainDashboard .tab-pane') && pane.style.display !== 'none' && pane.id !== activeSiteMenu()) {
        enterAppTab(pane.id);
    }
});

registerAction('changeTab', changeTabAction);
// '새 회의록 쓰기' — 고치던 회의록이 폼에 남아 있으면 그만둘지 묻고 비운 뒤 연다(10-19 · meetings.js newMeeting)
registerAction('newMeeting', (el) => meet.newMeeting(() => changeTabAction(el)));
function changeTabAction(el) {
    const tabId = el.dataset.tab;
    if (!tabId) {
        console.warn('[changeTab] data-tab 속성이 없습니다.', el);
        return;
    }
    recordMenuMove('site', activeSiteMenu(), tabId);
    enterAppTab(tabId, el);
}

function enterAppTab(tabId, el) {
    // nav-item(드로어)·sb6-item(4목적지) 자체가 클릭된 경우 그대로 사용,
    // 다른 곳(예: 대시보드 카드)에서 호출된 경우 해당 항목을 찾아서 활성화.
    let navItem = el?.matches('.nav-item, .sb6-item')
        ? el
        : document.querySelector(`.sb6-item[data-tab="${tabId}"], .nav-item[data-tab="${tabId}"]`);
    // 허브 안 탭(페이지 안 탭)은 소속 4목적지를 켠다 — 모아보기·보수이력=기록 찾기, 표준일지=오늘 적기
    const SB6_GROUP = { tab3: 'tab2', tabMaint: 'tab2', tabStdLog: 'tabToday', tab1: 'tabSafety',
        tab4: 'tab6', tab8: 'tab6', tab5: 'tab6', tab7: 'tab6', tabMonthly: 'tab6', tabNotice: 'tab6' };
    if (!navItem && SB6_GROUP[tabId]) navItem = document.querySelector(`.sb6-item[data-tab="${SB6_GROUP[tabId]}"]`);
    if (tabId === 'tab2' && el?.dataset.complaintScope === 'all') {
        document.getElementById('recordAllComplaintDates').checked = true;
        rec.setRecordComplaintTab('진행중');
    }
    if (tabId === 'tab6' && el?.dataset.approvalTab === 'pending') {
        appr.setApprovalTab('pending');
        appr.setApprovalTypeFilter('all');
        document.getElementById('approvalViewArea').style.display = 'none';
    }
    dom.changeTab(tabId, navItem);
    usage.tabEnter(tabId);   // 화면별 체류 시간 — 어느 기능이 실제로 쓰이는지

    // 월별 보고서 탭 진입 시 자동 로드 (이번 달 또는 마지막으로 본 달)
    if (tabId === 'tabMonthly') {
        monthly.onMonthlyReportTabEnter();
    }
    // 오늘(간편) 탭 진입 시 피드·스레드 렌더
    if (tabId === 'tabToday') {
        today.onTodayTabEnter();
        wl.refreshRepeatHints();   // 반복 이력 카드 — worklog가 계산해 state에 담고 피드를 다시 그린다
    }
    // 점검·일정 진입 시 습관 달력(모바일 전용) — 모듈이 화면 폭을 보고 스스로 건너뛴다
    if (tabId === 'tabSafety') {
        habit.onPlanTabEnter();
        workflow.loadInspectionProfile();   // 설비 정보로 점검 일정 만들기(접힌 서랍)
    }
    // 관리단 '이번 주' — 들어올 때마다 다시 읽는다(실시간 구독 아님 · officerWeek.js)
    if (tabId === 'tabWeek') officerWeek.onWeekTabEnter();
    // 표준 관리일지(6b) 진입 시 그날 데이터로 채움
    if (tabId === 'tabStdLog') {
        stdlog.onStdLogTabEnter();
    }
    // S1: 업무 기록 진입 시 서버본 재로드 — '오늘 적기'가 추가한 줄이 옛 textarea로 덮이는 사고 방지
    if (tabId === 'tab2') {
        wl.refreshLogIfUntouched();
    }
    // 오늘 적기를 떠날 때 미저장 초안 자동 확정 (이어서 입력한 뒤 답 없이 탭 이동하는 실사용 대비)
    // ★기다리지 않고 배경에서 돌린다 — 분류가 1분 걸려도 탭 전환이 멈추면 안 된다.
    //   대신 저장이 끝난 뒤 '업무 기록'을 보고 있으면 그 화면을 다시 읽는다. 안 그러면
    //   방금 저장된 줄이 화면에 없어서 "저장이 안 됐다"고 오해하고 같은 내용을 또 친다
    //   (2026-08-26 실사용: 그래서 중복 저장까지 났다).
    if (tabId !== 'tabToday') {
        today.autoCommitPending()
            .then(() => {
                if (document.getElementById('tab2')?.classList.contains('active')) wl.refreshLogIfUntouched();
            })
            .catch(() => {});
    }
    if (tabId === 'tab8') exp.defaultExpDate();   // 품의 일자 빈칸이면 오늘(10-19)
    // 13a~c: 문서 작성 탭 진입 시 즉시 렌더 — 미리보기 버튼 없이 항상 살아있는 문서
    if (LIVE_PREVIEW[tabId]) {
        LIVE_PREVIEW[tabId]();
    }
}

initDispatcher();

// 화면 낭독기·키보드(10-19 점검) — 마크업은 그대로 두고 처음 한 번 이름·역할을 잇는다.
// ponytail: 처음 화면에 있는 것만 본다. 나중에 그려지는 칸(동적 폼)은 각자 마크업에서 챙긴다
// ① div 로 된 허브 탭·사이드바 항목, 숨긴 파일 입력을 여는 label → Tab 으로 닿고 '버튼'으로 읽힌다(Enter 는 dispatch.js)
document.querySelectorAll('.hub-tab[data-action], .sb6-item[data-action], label[for]').forEach((el) => {
    if (el.tagName === 'LABEL' && document.getElementById(el.htmlFor)?.type !== 'file') return;
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
});
document.querySelectorAll('.hub-tab.on:not([aria-current])').forEach((el) => el.setAttribute('aria-current', 'page'));
// ② 입력칸 이름 — '.df-label' 은 div 라 for 를 못 단다. 그래서 낭독기가 칸 이름 대신 '예: …' 자리표시를 읽거나 아무것도 안 읽었다
document.querySelectorAll('.df-label').forEach((lab, i) => {
    const ctl = lab.nextElementSibling;
    if (!ctl?.matches('input, select, textarea') || ctl.hasAttribute('aria-label') || ctl.hasAttribute('aria-labelledby')) return;
    lab.id ||= `df-label-${i}`;
    ctl.setAttribute('aria-labelledby', lab.id);
});

// 탭 전환 없이 창을 떠날 때의 체류 시간 마감. visibilitychange가 pagehide보다 먼저·확실하다
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    usage.flushTab();
    // ★화면을 떠날 때도 초안을 확정한다(2026-08-26). 예전엔 '탭 전환'에서만 저장해서,
    //   창을 닫거나 폰에서 다른 앱으로 넘어가면 방금 친 내용이 통째로 사라졌다.
    //   모바일에서는 앱 전환이 흔해 이 경로가 탭 전환보다 잦다.
    //   pagehide 가 아니라 visibilitychange 에 건다 — pagehide 시점엔 비동기 쓰기가 잘린다.
    today.autoCommitPending().catch(() => {});
});
window.addEventListener('pagehide', () => usage.flushTab());

// ============================================
// 13a~c: 라이브 문서 미리보기 — '문서 미리보기' 버튼 제거 대체
//   폼 조작(입력·변경·클릭)이 멎으면 우측 문서를 자동 렌더.
//   세 렌더 함수 모두 알림·스크롤 없는 순수 렌더 (지출은 silent 모드).
//   저장 경로는 원래부터 상신 직전 재생성이라 이 배선과 무관.
// ============================================
// 빈 폼일 때는 실서식(기안용지·회의록 표) 대신 시안(13a)식 가벼운 스켈레톤 —
// 검은 표가 빈 채로 뜨는 첫인상이 지저분하다는 피드백. 한 글자라도 적으면 실서식으로 전환.
// ※ 실서식 생성 함수는 무변경 — 상신·인쇄 정본에 스켈레톤이 섞일 일 없음(저장 직전 재생성)
const skeletonHtml = (title, hint) => `
    <div style="padding:8px 4px; display:flex; flex-direction:column; gap:10px; min-height:280px;">
        <div style="text-align:center; font-size:16px; font-weight:800; color:var(--text-main); letter-spacing:.4em; padding-bottom:8px; border-bottom:1.5px solid var(--text-main);">${title}</div>
        <div style="font-size:12px; color:var(--text-sub);">${hint}</div>
        <div style="font-size:12px; font-weight:700; color:var(--text-sub);">제목: (제목을 적으면 여기 나타납니다)</div>
        <div style="height:7px; background:var(--line-row); border-radius: var(--ds-radius-pill); width:90%;"></div>
        <div style="height:7px; background:var(--line-row); border-radius: var(--ds-radius-pill); width:76%;"></div>
        <div style="font-size:12px; color:var(--text-sub); text-align:center; padding:4px 0;">- 아&nbsp;&nbsp;&nbsp;래 -</div>
        <div style="height:7px; background:var(--line-row); border-radius: var(--ds-radius-pill); width:66%;"></div>
    </div>`;
const formEmpty = (ids, listSel) => ids.every(id => !(document.getElementById(id)?.value || '').trim())
    && (!listSel || ![...document.querySelectorAll(listSel)].some(i => i.value.trim()));
const LIVE_PREVIEW = {
    tab4: () => {
        if (!(state.docBodyBlocks || []).length && formEmpty(['docTitle', 'docPurpose', 'docAttach'], '#docItemList input[type="text"]')) {
            document.getElementById('docPreviewArea').innerHTML = skeletonHtml('공  문', '문서번호·기안일·기안자는 적는 대로 채워집니다');
        } else { docs.generateHWPDoc(); docs.fitDocPhotos().catch(e => console.error('사진 1쪽 맞추기', e)); }
    },
    tab5: () => {
        if (formEmpty(['agendaTitle', 'lastMonthReport', 'thisMonthResolution'])) {
            document.getElementById('meetPreviewArea').innerHTML = skeletonHtml('회 의 록', '안건·보고 내용을 적으면 회의록 서식으로 나타납니다');
        } else meet.generateMeetDoc();
    },
    tab8: () => exp.previewExpDoc(true),
    tabNotice: () => notice.onNoticeTabEnter(),   // 2-30 — 게시일 기본값(오늘) + 미리보기
};
Object.entries(LIVE_PREVIEW).forEach(([tabId, render]) => {
    const pane = document.getElementById(tabId);
    if (!pane) return;
    let timer;
    // ponytail: click도 트리거에 포함 — 항목 추가/삭제·사진 제거가 input 이벤트를 안 내기 때문.
    // 사진 첨부(FileReader)는 비동기라 600ms 안에 못 끝나면 프리뷰에 늦게 반영될 수 있으나,
    // 저장 시 재생성되므로 누락은 없음 (한계 명시)
    const kick = () => { clearTimeout(timer); timer = setTimeout(render, 600); };
    ['input', 'change', 'click'].forEach(ev => pane.addEventListener(ev, kick));
});

// 13a~c 2단 배치: 우측 A4 서식 문서를 칸 폭에 맞춰 축소.
// meetings.js fitMeetDocPreview(조회용)와 동일 패턴 — transform만 적용하므로
// innerHTML은 원본 그대로 → 상신·printDoc(인쇄/PDF)에 영향 없음.
// ponytail: 페이지 폭 794px(A4 96dpi 근사) 가정. 서식이 크게 바뀌면 이 값만 조정.
const PREVIEW_PAGE_W = 794;
function initPreviewScaler(contentId, scalerId, afterFit) {
    const doc = document.getElementById(contentId);
    const scaler = document.getElementById(scalerId);
    if (!doc || !scaler) return;
    const fit = () => {
        if (!doc.innerHTML.trim()) return;
        const avail = scaler.clientWidth;
        if (!avail) return; // 탭이 숨겨진 상태면 패스 — 표시 후 렌더 시 다시 호출됨
        doc.style.width = PREVIEW_PAGE_W + 'px';
        doc.style.transformOrigin = 'top left';
        const scale = Math.min(1, avail / PREVIEW_PAGE_W);
        doc.style.transform = 'scale(' + scale + ')';
        scaler.style.height = (doc.offsetHeight * scale) + 'px';
        // 쪽 경계(기안)는 종이를 늘릴 수 있다 — 다 그은 뒤 높이를 다시 맞춘다(비동기: 인쇄 문서를 따로 그려서 잰다)
        afterFit?.(doc, scaler, scale)?.then(() => { scaler.style.height = (doc.offsetHeight * scale) + 'px'; }, e => console.error('쪽 경계', e));
    };
    new MutationObserver(() => {
        fit();
        // 사진 등 늦게 로드되는 요소가 있으면 로드 후 한 번 더 맞춤
        doc.querySelectorAll('img').forEach(img => { if (!img.complete) img.addEventListener('load', fit, { once: true }); });
    }).observe(doc, { childList: true });
    // 탭이 숨겨진 동안 화면 크기가 바뀌면 fit() 은 건너뛰지만(clientWidth 0), 탭에 들어올 때
    // main.js 의 LIVE_PREVIEW[tabId]() 가 미리보기를 다시 그려 MutationObserver 가 fit() 을
    // 태운다 — 그래서 이 resize 리스너만으로 충분하다. (2026-08-20 확인)
    window.addEventListener('resize', fit);
}
initPreviewScaler('docPreviewArea', 'docPreviewScaler', prt.markPageBreaks);   // 기안·회의록만 쪽 경계(A4)를 긋는다
initPreviewScaler('expPreviewArea', 'expPreviewScaler');
initPreviewScaler('noticePreviewArea', 'noticePreviewScaler');   // 2-30 공고문
initPreviewScaler('meetPreviewArea', 'meetPreviewScaler', prt.markPageBreaks);   // 회의록도 쪽 경계(10-19)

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
    // 캘린더 일정 칸 — 적고 Enter(휴대폰 '완료')로 바로 추가. 예전엔 아무 일도 없어 [일정 추가]를 따로 눌러야 했다(10-19)
    //   ★isComposing: 한글 조합 중 Enter 는 글자 확정용이라 그때 추가하면 마지막 글자가 빠진다
    bind('eventInput', 'keydown', (event) => {
        if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); cal.addEvent(); }
    });
    // 보수이력 금액 입력: '원' 접미어를 input마다 재추가하지 않고 focus/blur로 처리
    // → 끝의 '원'을 백스페이스로 지울 수 있도록 함
    bind('maintAmt', 'focus', (event) => {
        const el = event.currentTarget;
        if (el.value.endsWith('원')) el.value = el.value.slice(0, -1);
    });
    bind('maintAmt', 'input', (event) => {
        meet.formatAccInput(event.currentTarget);
    });
    bind('maintAmt', 'blur', (event) => {
        const el = event.currentTarget;
        if (el.value && !el.value.endsWith('원')) el.value += '원';
    });
    // 2-30: 지출품의서 금액 — maintAmt 와 같은 focus/blur 접미어 패턴(§4.6)
    bind('expAmount', 'focus', (event) => {
        const el = event.currentTarget;
        if (el.value.endsWith('원')) el.value = el.value.slice(0, -1);
    });
    bind('expAmount', 'input', (event) => meet.formatAccInput(event.currentTarget));
    bind('noticeLogoInput', 'change', (event) => notice.setNoticeLogo(event.currentTarget));   // 10-10 공고문 회사 로고
    bind('expAmount', 'blur', (event) => {
        const el = event.currentTarget;
        if (el.value && !el.value.endsWith('원')) el.value += '원';
    });
    bind('maintFiles', 'change', (event) => dash.handleMaintFiles(event.currentTarget));
    bind('maintBeforePhotos', 'change', (event) => dash.handleMaintPhotoFiles(event.currentTarget, 'before'));
    bind('maintAfterPhotos', 'change', (event) => dash.handleMaintPhotoFiles(event.currentTarget, 'after'));
    bind('maintCompany', 'input', () => dash.renderMaintVendorHistory());
    bind('recordDatePicker', 'change', (event) => {
        rec.setRecordDate(event.currentTarget.value || state.recordDate);
    });
    // ★④ 여기 있던 bind('logDate','change', checkExistingLog) 를 지웠다 (2026-08-27).
    //   logDate 는 <input type="hidden"> 이라 change 가 **영원히 발화하지 않는다** —
    //   방어선이 아닌데 방어선처럼 보여서 사건 B 를 더 오래 못 찾게 만들었다.
    //   실제 갱신 경로는 record.js setRecordDate() 와 worklog.js editLogFromList() 가
    //   checkExistingLog() 를 직접 부르는 것이다.
    // 표준일지 ④ 지시·전달 — 포커스 뗄 때만 저장(타이핑마다 쓰면 Firestore 쓰기 폭주)
    bind('stdlogDirective', 'blur', (event) => stdlog.saveStdLogDirective(event.currentTarget));
    bind('stdlogJump', 'change', (event) => { if (event.currentTarget.value) stdlog.onStdLogTabEnter(event.currentTarget.value); });
    // 하이픈 오버레이는 record.js 가 직접 textarea 에 input/scroll 리스너 등록
    rec.initHyphenOverlay();
    // 민원 status select 변경 위임 (동적으로 생성되는 select 대응)
    const recList = document.getElementById('recordComplaintList');
    if (recList) {
        recList.addEventListener('change', (ev) => {
            const sel = ev.target.closest('select[data-action="recordChangeStatus"]');
            if (!sel) return;
            ev.stopPropagation();
            rec.recordChangeStatus(sel.dataset.id, sel.value);
        });
        recList.addEventListener('click', (ev) => {
            // select 클릭 시 row 의 editComplaint 가 발동되지 않도록
            if (ev.target.closest('select[data-action="recordChangeStatus"]')) {
                ev.stopPropagation();
            }
        }, true);
    }
    bindPhotoInput('workFiles', 'work');
    bindPhotoInput('complaintFiles2', 'complaint');
    bindPhotoInput('todayFiles', 'today');
    bind('searchMonth', 'change', () => wl.onMonthInputChange());
    bind('logSearchInput', 'input', () => wl.renderLogsFiltered());
    bind('onlyPendingComplaints', 'change', () => wl.renderLogsFiltered());
    bind('recordAllComplaintDates', 'change', () => rec.renderRecordComplaintList());
    bind('docDrafter', 'change', () => docs.rememberDrafter());
    bindPhotoInput('docFiles', 'doc');
    bind('expPhotoInput', 'change', (event) => exp.addExpPhotos(event.currentTarget));
    bind('lastMonthReport', 'focus', (event) => text.initCircleNum(event.currentTarget));
    bind('lastMonthReport', 'keydown', (event) => text.handleKeydownCircleNum(event));
    bind('thisMonthResolution', 'focus', (event) => text.initCircleNum(event.currentTarget));
    bind('thisMonthResolution', 'keydown', (event) => text.handleKeydownCircleNum(event));
    document.querySelectorAll('.acc-input').forEach((element) => {
        element.addEventListener('input', (event) => {
            const el = event.currentTarget;
            // 13c: 누적 칸을 수기로 고치면 이월 자동합산 해제 — 사용자 값 우선
            if (el.id.endsWith('_acc')) delete el.dataset.carry;
            meet.formatAccInput(el);
            meet.calcAcc();
        });
    });
    // 13b: 첨부 드래그앤드롭 — 드롭한 파일을 기존 파일 입력의 change 경로로 흘려보낸다.
    //      지출·공문·회의록이 같은 코드를 쓴다. data-dropzone-for가 대상 input의 id다.
    //      (예전엔 지출품의서에만 있었고 그 id가 코드에 박혀 있었다)
    document.querySelectorAll('[data-dropzone-for]').forEach((dz) => {
        const input = document.getElementById(dz.dataset.dropzoneFor);
        if (!input) return;
        const dzOn = (on) => dz.classList.toggle('on', on);
        dz.addEventListener('dragover', (e) => { e.preventDefault(); dzOn(true); });
        dz.addEventListener('dragleave', () => dzOn(false));
        dz.addEventListener('drop', (e) => {
            e.preventDefault(); dzOn(false);
            const dt = new DataTransfer();
            Array.from(e.dataTransfer.files)
                .filter(f => f.type.startsWith('image/') || f.type === 'application/pdf')
                .forEach(f => dt.items.add(f));
            if (!dt.files.length) { dom.uiToast('이미지 또는 PDF만 첨부할 수 있습니다'); return; }
            input.files = dt.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });
    });
    bindPhotoInput('meetFiles', 'meet');
}

bindStaticEvents();
// 멀티빌딩 로그인 렌더 + 위임 리스너(검색·Enter). bindStaticEvents 뒤에 둬야 정적 loginPass 바인딩이
// 없는 요소에 no-op으로 지나가고, 이 모듈의 위임 리스너만 Enter를 처리한다(중복 제출 방지).
loginMulti.initLoginMulti();

// Expose everything HTML onclick handlers need on window.
// (Also exposes a few values like TAG_CATEGORIES; that's harmless.)
Object.assign(
    window,
    dom, date, text,
    authMod, drafts, tags, cal, wl, comp, ph, docs, meet, appr, exp, dash, excel, prt, ai, rec, today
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
    // 자동 로그인 감시 — 세션이 살아 있으면 로그인 화면을 거치지 않고 바로 들어간다.
    // 폼 기본값 세팅보다 먼저 걸어야 세션 확인 중에 로그인 화면이 번쩍이지 않는다.
    authMod.initAuthWatch();

    document.getElementById('logDate').value = date.getTodayStr();
    rec.setRecordDate(date.getTodayStr(), { skipLogLoad: true });
    rec.setComplaintSubject('tenant');
    document.getElementById('searchMonth').value = date.getMonthStr();
    document.getElementById('eventInput').placeholder = `${date.dateKo(state.selectedDate)} 일정 추가`;
    document.getElementById('docDraftDate').value = date.getTodayStr();
    docs.restoreDrafter();
    document.getElementById('meetDate').value = date.getTodayStr();

    // 13a: 공문의 기본은 빈 항목 2줄 (계정과목·금액·입금처는 지출품의 소관)
    docs.addDocItem('', '');
    docs.addDocItem('', '');

    // events 구독은 auth.js doLogin 내부에서 loadEvents() 호출로 관리됨

    // 로그인 input Enter 키 처리는 bindStaticEvents() 의 'loginPass' keydown 등록으로 일원화됨

    // localStorage에서 임시 데이터 복구
    drafts.restoreFromLocalStorage();

    // 1분마다 자동 저장
    setInterval(drafts.autoSaveToLocalStorage, 60000);

    // 콘텐츠가 많이 내려가면 '맨 위로' 버튼 표시 (.main-content 내부 스크롤, 모바일은 window)
    const mainEl = document.querySelector('.main-content');
    const topBtn = document.getElementById('scrollTopBtn');
    if (topBtn) {
        const topOf = () => Math.max(mainEl ? mainEl.scrollTop : 0, window.scrollY || 0);
        const toggleTop = () => topBtn.classList.toggle('show', topOf() > 400);
        if (mainEl) mainEl.addEventListener('scroll', toggleTop, { passive: true });
        window.addEventListener('scroll', toggleTop, { passive: true });
        topBtn.addEventListener('click', () => {
            if (mainEl) mainEl.scrollTo({ top: 0, behavior: 'smooth' });
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        toggleTop();
    }
});
