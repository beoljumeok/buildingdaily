// ============================================
// 본사 관제뷰 — summary 지표로 현장 상태(정상/주의/위험)를 정하는 순수 함수 모음
//   Firestore·DOM 무의존. scripts/check-hq-summary.mjs가 이 파일을 그대로 import해 검증한다.
//   summary 문서 자체는 features/summary.js가 저장 시점마다 계산해 쓴다.
// ============================================

export const STD_FACILITIES = ['승강기', '소방설비', '기계설비', '전기설비'];
export const STALE_COMPLAINT_DAYS = 7;       // stdlog.js와 동일 기준(민원 평균 처리 2.5일·7일내 종결 85%)
export const LOG_GAP_WARN_DAYS = 3;          // hq.js 기존 attnNote 문구와 동일 기준 유지
export const LOG_GAP_DANGER_DAYS = 5;
export const FACILITY_BAD_DANGER_DAYS = 3;   // 설비 이상이 이 이상 지속되면 위험
export const APPROVAL_WAIT_DANGER_DAYS = 7;  // 결재 대기가 이 이상 길어지면 위험
export const LEGAL_DUE_SOON_DAYS = 7;        // D-7 이내면 임박

export function daysSince(dateStr, todayStr) {
    if (!dateStr) return 9999;
    return Math.round((new Date(todayStr) - new Date(dateStr)) / 86400000);
}

export function isLogDay(dateStr) {
    const day = new Date(dateStr).getUTCDay();
    return day >= 1 && day <= 5;
}

// Count weekdays in (last record, today]. Calendar-day metrics keep daysSince().
export function logDaysSince(dateStr, todayStr) {
    const start = new Date(dateStr), end = new Date(todayStr);
    if (!dateStr || !Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())
        || start.toISOString().slice(0, 10) !== dateStr || end.toISOString().slice(0, 10) !== todayStr) return 9999;
    const span = Math.max(0, daysSince(dateStr, todayStr));
    let days = Math.floor(span / 7) * 5;
    for (let i = 1; i <= span % 7; i++) {
        const day = (start.getUTCDay() + i) % 7;
        if (day >= 1 && day <= 5) days++;
    }
    return days;
}

// 최근 workLogs(최신순, {date, inspection:[{facility,status,note}]})에서
// 설비별 '이상' 연속 스트릭 중 가장 긴 것(일수)을 구한다.
// 그 설비가 언급 안 된 날은 스트릭을 끊지 않는다(매일 4설비를 다 적진 않으므로) —
// 명시적으로 '정상' 또는 '조치 완료'가 찍힌 날이 나와야 스트릭이 끝난다.
// ponytail: 어느 설비가 몇 일째인지는 구분하지 않고 최댓값 하나만 돌려준다.
//   여러 설비가 동시에 이상이면 화면에서 구분이 필요해질 때 {facility, days}[] 로 확장할 것.
export function computeFacilityBadDays(logsDescByDate, todayStr) {
    let worst = 0;
    for (const facility of STD_FACILITIES) {
        let streakStart = null;
        for (const log of (logsDescByDate || [])) {
            const insp = Array.isArray(log.inspection) ? log.inspection : [];
            const rec = insp.find(f => f && f.facility === facility && ['정상', '이상', '조치 완료'].includes(f.status));
            if (!rec) continue;
            if (rec.status === '이상') { streakStart = log.date; continue; }
            break; // 정상 확인 또는 조치 완료 — 그 이전의 미해결 경고는 끝난다.
        }
        // 스트릭은 오늘을 포함해 센다 — 오늘 처음 '이상'이 찍혔으면 '1일째'다.
        // daysSince만 쓰면 0이 나와, 화면에 "설비 이상 0일째"로 뜨고 위험 문턱(3일)도 하루씩 늦게 걸린다.
        if (streakStart) worst = Math.max(worst, daysSince(streakStart, todayStr) + 1);
    }
    return worst;
}

// 최근 상태가 확인 필요인 설비 수. 미언급일은 넘기고 새 정상·이상 판단이 나오면 해제한다.
export function computeFacilityReviewCount(logsDescByDate) {
    const facts = (logsDescByDate || []).flatMap(log => Array.isArray(log.inspection) ? log.inspection : []);
    return STD_FACILITIES.filter(facility => facts.find(x => x?.facility === facility && ['정상', '이상', '조치 완료', '확인 필요'].includes(x.status))?.status === '확인 필요').length;
}

// summary = apartments/{aptId}/summary/main 문서 필드(없으면 null).
// 반환: { level: '정상'|'주의'|'위험', reasons: string[], target?: { hqtab, status?, period? } }
export function classifySummary(summary, todayStr) {
    if (!summary) return { level: '주의', reasons: ['아직 집계된 기록이 없어요'] };

    const logGap = logDaysSince(summary.lastLogDate || null, todayStr);
    const danger = [];
    const warn = [];

    if ((summary.staleComplaints || 0) > 0) danger.push([`${STALE_COMPLAINT_DAYS}일 이상 미종결 민원 ${summary.staleComplaints}건`, { hqtab: 'complaint', status: 'pending', period: 'stale' }]);
    else if ((summary.openComplaints || 0) > 0) warn.push([`미해결 민원 ${summary.openComplaints}건`, { hqtab: 'complaint', status: 'pending' }]);

    if ((summary.facilityBadDays || 0) >= FACILITY_BAD_DANGER_DAYS) danger.push([`설비 이상 ${summary.facilityBadDays}일째`, { hqtab: 'log' }]);
    else if ((summary.facilityBadDays || 0) > 0) warn.push([`설비 이상 ${summary.facilityBadDays}일째`, { hqtab: 'log' }]);

    if ((summary.facilityReviewCount || 0) > 0) warn.push([`시설 상태 확인 필요 ${summary.facilityReviewCount}개`, { hqtab: 'log' }]);

    if ((summary.legalOverdue || 0) > 0) danger.push([`법정점검 기한 경과 ${summary.legalOverdue}건`, { hqtab: 'log' }]);
    else if ((summary.legalDueSoon || 0) > 0) warn.push([`법정점검 임박 ${summary.legalDueSoon}건`, { hqtab: 'log' }]);

    if ((summary.approvalMaxWaitDays || 0) >= APPROVAL_WAIT_DANGER_DAYS) danger.push([`결재 대기 ${summary.approvalMaxWaitDays}일째`, { hqtab: 'approval', status: 'pending' }]);
    else if ((summary.approvalPending || 0) > 0) warn.push([`결재 대기 ${summary.approvalPending}건`, { hqtab: 'approval', status: 'pending' }]);

    if (logGap >= LOG_GAP_DANGER_DAYS) danger.push([`최근 기록 이후 평일 ${logGap}일간 일지 기록 없음`, { hqtab: 'log' }]);
    else if (logGap >= LOG_GAP_WARN_DAYS) warn.push([`최근 기록 이후 평일 ${logGap}일 경과`, { hqtab: 'log' }]);

    // 여러 경고이면 화면에 먼저 표시한 경고를 연다. 문구를 다시 해석하지 않는다.
    const issues = danger.length ? danger : warn;
    if (issues.length) return { level: danger.length ? '위험' : '주의', reasons: issues.map(([reason]) => reason), target: issues[0][1] };
    return { level: '정상', reasons: ['최근 기록 정상'] };
}
