// Centralized mutable state (previously top-level `let` declarations in app.js).
// `selectedDate` is initialized in main.js because it depends on getTodayStr().
export const state = {
    currentUserRole: '',
    currentUserName: '',   // users/{uid}.name — 없을 수 있다(공문 기안자 자동 채움용)
    currentViewMonth: new Date(),
    eventsData: {},
    logsData: [],
    approvalsData: [],
    meetingsData: [],

    currentWorkPhotos: [],
    currentComplaintPhotos: [],
    currentDocPhotos: [],
    currentMeetPhotos: [],
    currentExpPhotos: [],
    currentTodayPhotos: [],    // '오늘 적기'에서 붙인 사진 — 저장 시 그 날짜 일지의 workPhotos 로 간다
    todayEvents: [],           // 오늘 잡힌 캘린더 일정 — '오늘 챙길 일' 맨 위 묶음

    editingLogId: null,
    editingMeetId: null,
    editingApprovedDocId: null,
    editingApprovedExpId: null,
    editingComplaintId: null,
    editingEventId: null,

    complaintsData: [],

    legacyComplaintsAll: [],

    // Firestore 구독 관리는 js/subscriptions.js 레지스트리(setSubscription/clearAllSubscriptions)로 일원화됨

    currentMaintFiles: [],
    currentMaintBeforePhotos: [],
    currentMaintAfterPhotos: [],
    selectedMaintReasonTags: [],
    maintHistoryData: [],
    currentMaintStep: 1,
    currentMaintListTab: 'records',
    expandedMaintIds: [],

    selectedLogTags: [],
    selectedComplaintTags: [],
    logTagFilter: [],

    selectedDate: '',

    // 전후 비교(compare.js) — ★세션에만 둔다. localStorage 에 옮기지 말 것(어제 담다 만 사진이 되살아난다)
    comparePick: null,   // 뷰어에서 먼저 담은 사진 URL
    compareCur: null,    // 비교 화면에 떠 있는 { before, after, id? }
};
