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
    complaintsUnsubscribe: null,

    legacyComplaintsAll: [],
    legacyComplaintsUnsub: null,

    logsUnsubscribe: null,
    approvalsUnsubscribe: null,
    meetingsUnsubscribe: null,

    dashboardUnsubscribes: [],
    currentMaintFiles: [],

    selectedLogTags: [],
    selectedComplaintTags: [],
    logTagFilter: [],

    selectedDate: '',
};
