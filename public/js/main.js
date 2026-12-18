// Entry point: assembles all feature modules and binds handlers to window
// (because index.html inline onclick="fn(...)" attributes look up fn on window).

import { state } from './store.js';
import { db, auth, storage } from './api/firebase.js';

import * as dom from './utils/dom.js';
// toggleSidebar는 HTML onclick에서 직접 호출되므로 개별 노출
import { toggleSidebar } from './utils/dom.js';
import * as date from './utils/date.js';
import * as text from './utils/text.js';

import * as authMod from './features/auth.js';
import * as loginMulti from './features/login-multi.js';
import * as drafts from './features/drafts.js';
import * as tags from './features/tags.js';
import * as cal from './features/calendar.js';
import * as wl from './features/worklog.js';
import * as comp from './features/complaints.js';
import * as ph from './features/photos.js';
import * as docs from './features/docs.js';
import * as meet from './features/meetings.js';
import * as appr from './features/approvals.js';
import * as exp from './features/expenses.js';
import * as dash from './features/dashboard.js';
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
import { changeTabAction, changeHqMenuAction, initNavigation } from './navigation.js';
import { initDocumentPreviews, renderDocumentPreview } from './features/documentPreviews.js';
import { isManagerPhone, renderManagerComplaint, renderManagerDocumentSummary, setManagerMobileView } from './features/managerMobile.js';
import { bindStaticEvents } from './formEvents.js';
import * as usage from './usage.js';
import * as habit from './features/habit.js';
import { initDeskMenu } from './features/deskMenu.js';

// Initialize state values that depend on imported functions.
state.selectedDate = date.getTodayStr();
initDocumentBlocks();
exp.initExpenseClipboard();
workflow.initWorkflow();

// 업무 기록 기능 간 기존 콜백 연결. 날짜가 바뀌면 새 날짜의 일지를 서버에서 다시 읽는다.
Object.assign(window, {
    checkExistingLog: wl.checkExistingLog,
    renderJournalRecent: wl.renderJournalRecent,
    updateRecordCounts: rec.updateRecordCounts,
    updateHyphenOverlay: rec.updateHyphenOverlay,
    setComplaintSubject: rec.setComplaintSubject,
    updateComplaintStatus: comp.updateComplaintStatus,
});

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
    document.querySelectorAll('.sb-fs-btn, .v2-fs-btn').forEach(btn => {   // v2-fs-btn = 데스크톱 그룹웨어식 설정 화면의 같은 단추
        btn.classList.toggle('active', btn.dataset.size === size);
    });
    try { localStorage.setItem('danjion_font_size', size); } catch (e) {}
}
// 페이지 로드 시 active 표시 동기화 (zoom 적용은 head의 inline script가 이미 처리)
// ★기본값은 head 의 인라인 스크립트와 **같아야 한다**(둘 다 'large').
//   다르면 화면은 커져 있는데 '가 가 가' 활성 표시가 엉뚱한 칸에 붙는다.
let _savedFontSize = 'large';
try { _savedFontSize = localStorage.getItem('danjion_font_size') || 'large'; } catch (e) {}
applyFontSize(_savedFontSize);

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
    setMoaV2Kind: (el) => wl.setMoaV2Kind(el),   // 데스크톱 그룹웨어식 모아보기 '전체 · 업무일지 · 민원'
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
    managerMobileView: (el) => {
        if (!isManagerPhone()) return;
        const pane = el.closest('.tab-pane');
        if (!pane) return;
        setManagerMobileView(pane.id, el.dataset.view, true);
        if (el.dataset.view === 'preview') renderDocumentPreview(pane.id);
    },
    managerMobileStartToday: () => {
        if (!isManagerPhone()) return;
        changeTabAction(document.querySelector('.m-tabbar [data-tab="tabToday"]'));
        today.openTodayWrite();
    },
    managerMobileNewComplaint: () => {
        if (!isManagerPhone()) return;
        if (state.editingComplaintId) comp.cancelComplaintEdit();
        setManagerMobileView('tab2', 'complaint-edit', true);
    },
    managerMobileInbox: (el) => {
        if (!isManagerPhone()) return;
        dom.toggleSidebar();
        return workflow.workflowAction(el);
    },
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
    goCalToday: () => cal.goCalToday(),
    addEvent: () => cal.addEvent(),
    importEvents: () => cal.importEvents(),
    saveWorkLog: () => wl.saveWorkLog(),
    saveLogDraft: () => {
        const saved = drafts.autoSaveToLocalStorage('log', true);
        dom.uiToast(saved ? (saved.partial ? '업무 내용은 저장했어요. 사진은 다시 첨부해 주세요.' : '이 기기에 초안을 저장했어요.')
            : '초안을 저장하지 못했어요. 업무 내용과 기기 저장 공간을 확인해 주세요.', saved ? 'info' : 'error');
    },
    restoreLocalDraft: (el) => drafts.restoreLocalDraft(el.dataset.kind),
    toggleJournalRecent: () => wl.toggleJournalRecent(),
    recordPrevDay: () => rec.recordPrevDay(),
    recordNextDay: () => rec.recordNextDay(),
    recordToday: () => rec.recordToday(),
    setComplaintSubject: (el) => rec.setComplaintSubject(el.dataset.subj),
    setRecordComplaintTab: (el) => rec.setRecordComplaintTab(el.dataset.tab),
    recordChangeStatus: (el, ev) => { ev.stopPropagation(); /* handled via change listener */ },
    saveComplaint: async () => {
        const input = document.getElementById('complaintContent');
        const hasDraft = !!input.value.trim();
        await comp.saveComplaint();
        if (isManagerPhone() && hasDraft && !input.value) {
            setManagerMobileView('tab2', 'complaints', true);
        }
    },
    cancelComplaintEdit: () => {
        comp.cancelComplaintEdit();
        setManagerMobileView('tab2', 'complaints', true);
    },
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
    pickSeal: () => document.getElementById('sealInput').click(),   // 12-06 소장 직인 — 공문·지출 칸이 같은 입력 하나를 연다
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
    pickPrevRecords: () => meet.pickPrevRecords(),
    addMeetAgenda: () => meet.addMeetAgenda(),
    moveMeetAgenda: (el) => meet.moveMeetAgenda(Number(el.dataset.i), Number(el.dataset.d)),
    delMeetAgenda: (el) => meet.delMeetAgenda(Number(el.dataset.i)),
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
    editLogFromList: (el) => {
        wl.editLogFromList(el.dataset.date);
        setManagerMobileView('tab2', 'log-edit', true);
    },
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
    viewApproval: (el) => {
        const { id, type = 'approval' } = el.dataset;
        appr.viewApproval(id, type);
        // 휴대폰 소장 + 데스크톱 그룹웨어식(ui-v2) '크게 보기' 오른쪽 요약이 같은 칸(mgrApprovalSummary)을 쓴다
        if (!isManagerPhone() && !document.body.classList.contains('ui-v2')) return;
        const documents = type === 'meeting' ? state.meetingsData : state.approvalsData;
        const doc = documents.find(item => item.id === id);
        if (doc) renderManagerDocumentSummary(doc, type);
    },
    updateApprovalStatus: (el) => appr.updateApprovalStatus(el.dataset.id, el.dataset.status, el.closest('#approvalActionArea')?.dataset.approvalRound),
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
    editComplaint: (el) => {
        const id = el.dataset.id;
        const complaint = state.complaintsData?.find(item => item.id === id);
        if (isManagerPhone() && complaint && el.matches('.record-complaint-row')) {
            renderManagerComplaint(complaint);
            return;
        }
        comp.editComplaint(id);
        if (complaint) setManagerMobileView('tab2', 'complaint-edit', true);
    },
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
    setSafetyFilter: (el) => dash.setSafetyFilter(el.dataset.filter),
    toggleSafetyAddForm: () => dash.toggleSafetyAddForm(),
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
    setTodayHeroSlide: (el) => today.setTodayHeroSlide(el),
    closeTodayWrite: () => today.closeTodayWrite(),
    todayReviewBack: () => today.todayReviewBack(),
    todayDoneOk: () => today.todayDoneOk(),
    openDraftSheet: (el) => today.openDraftSheet(el),
    openSavedSheet: (el) => today.openSavedSheet(el),
    openComplaintSheet: (el) => today.openComplaintSheet(el),
    sheetComplaintStatus: (el) => today.sheetComplaintStatus(el),
    sheetComplaintSave: () => today.sheetComplaintSave(),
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
    onHqEnter: (el) => hq.onHqEnter(el),   // el.dataset.reload — 새로고침은 보던 조건을 지킨다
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

initNavigation();
initDeskMenu();
registerAction('changeTab', (el) => {
    const { tab, complaintScope } = el.dataset;
    changeTabAction(el);
    if (tab === 'tab2' && complaintScope === 'all') setManagerMobileView(tab, 'complaints', true);
});
registerAction('newMeeting', (el) => meet.newMeeting(() => changeTabAction(el)));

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

initDocumentPreviews();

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

    drafts.initDrafts({
        doc: { name: '공문', hint: 'docAutosaveHint', read: docs.readDocDraft, restore: docs.restoreLocalDocDraft },
        meet: { name: '회의록', hint: 'meetAutosaveHint', read: meet.readMeetingDraft, restore: meet.restoreLocalMeetingDraft },
        log: { name: '업무일지', read: wl.readWorkLogDraft, restore: wl.restoreLocalWorkLogDraft },
        today: { read: today.readMobileTodayDraft, hint: 'tdmDraftStatus' },
    });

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
