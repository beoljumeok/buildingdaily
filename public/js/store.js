// Centralized mutable state (previously top-level `let` declarations in app.js).
// `selectedDate` is initialized in main.js because it depends on getTodayStr().
export const state = {
    currentUserRole: '',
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

    editingLogId: null,
    editingMeetId: null,
    editingComplaintId: null,
    editingEventId: null,
    editingApprovalId: null,

    complaintsData: [],
    currentComplaintFilter: 'all',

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
};
