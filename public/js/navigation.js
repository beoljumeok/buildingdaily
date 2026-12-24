import { state } from './store.js';
import { auth, APT_ID } from './api/firebase.js';
import { changeTab } from './utils/dom.js';
import * as usage from './usage.js';
import * as hq from './features/hq.js';
import * as rec from './features/record.js';
import * as appr from './features/approvals.js';
import * as monthly from './features/monthlyReport.js';
import * as today from './features/today.js';
import * as wl from './features/worklog.js';
import * as habit from './features/habit.js';
import * as workflow from './features/workflow.js';
import * as officerWeek from './features/officerWeek.js';
import * as stdlog from './features/stdlog.js';
import * as exp from './features/expenses.js';
import { renderDocumentPreview } from './features/documentPreviews.js';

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

export function changeHqMenuAction(el) {
    const previous = hq.currentHqMenu();
    const result = hq.hqNavigate(el);
    recordMenuMove('hq', previous, hq.currentHqMenu());
    return result;
}

export function initNavigation() {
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
}

export function changeTabAction(el) {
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
    if (tabId === 'tab6' && el?.dataset.approvalTab) {   // 관리단 '이번 주' = pending · 소장 '오늘'의 반려 줄 = rejected
        appr.setApprovalTab(el.dataset.approvalTab);
        appr.setApprovalTypeFilter('all');
        document.getElementById('approvalViewArea').style.display = 'none';
    }
    changeTab(tabId, navItem);
    if (tabId === 'tab6' && el?.dataset.openId) appr.viewApproval(el.dataset.openId);   // 관리단 '이번 주' 결재 대기 줄 — 결재함을 거치지 않고 그 문서로(12-14)
    usage.tabEnter(tabId);   // 화면별 체류 시간 — 어느 기능이 실제로 쓰이는지
    refreshSiteTab(tabId);

    // 오늘 적기를 떠날 때 미저장 초안 자동 확정 (이어서 입력한 뒤 답 없이 탭 이동하는 실사용 대비)
    // ★기다리지 않고 배경에서 돌린다 — 분류가 1분 걸려도 탭 전환이 멈추면 안 된다.
    //   대신 저장이 끝난 뒤 '업무 기록'을 보고 있으면 그 화면을 다시 읽는다. 안 그러면
    //   방금 저장된 줄이 화면에 없어서 "저장이 안 됐다"고 오해하고 같은 내용을 또 친다
    //   (2026-08-26 실사용: 그래서 중복 저장까지 났다).
    //   표준일지도 같다 — 저장이 끝나면 다시 그리고 그 전엔 인쇄를 막는다(stdlog.holdForTodaySave).
    if (tabId !== 'tabToday') {
        const saving = today.autoCommitPending();
        stdlog.holdForTodaySave(saving);
        saving
            .then(() => {
                if (document.getElementById('tab2')?.classList.contains('active')) wl.refreshLogIfUntouched();
            })
            .catch(() => {});
    }
    if (tabId === 'tab8') exp.defaultExpDate();
    renderDocumentPreview(tabId);
}

// 첫 로그인 화면과 메뉴 이동에서 같은 갱신 함수를 사용한다.
export function refreshSiteTab(tabId) {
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
}
