// 본사 관제뷰 — 현장 상태(정상/주의/위험) 판정 로직 검증.
//   ① classifySummary   summary 지표 → 정상/주의/위험 + 이유
//   ② computeFacilityBadDays  최근 일지의 설비 이상 연속일수
//
// 왜 검증하나: 수십 현장 목록에서 "오늘 볼 5개"를 골라내는 유일한 기준이라, 문턱값이 잘못되면
//   위험한 현장이 정상으로 묻히거나 반대로 알람이 매일 소음이 된다.
//
// 실행: node scripts/check-hq-summary.mjs
import assert from 'node:assert/strict';
import {
    classifySummary as realClassifySummary, computeFacilityBadDays, computeFacilityReviewCount, logDaysSince, isLogDay, daysSince,
    STALE_COMPLAINT_DAYS, LOG_GAP_WARN_DAYS, LOG_GAP_DANGER_DAYS,
    FACILITY_BAD_DANGER_DAYS, APPROVAL_WAIT_DANGER_DAYS, LEGAL_DUE_SOON_DAYS,
} from '../public/js/features/hqJudge.js';

const src = (await import('node:fs')).readFileSync(new URL('../public/js/features/hqJudge.js', import.meta.url), 'utf8');
let classifySummary = realClassifySummary;
if (process.env.MUT_REVIEW_SUMMARY) {
    const broken = src.replace('if ((summary.facilityReviewCount || 0) > 0)', 'if (false)');
    assert.notEqual(broken, src);
    classifySummary = (await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(broken))).classifySummary;
}
if (process.argv.includes('--mutation-log-gap')) {
    const broken = src.replace('const logGap = logDaysSince(', 'const logGap = daysSince(');
    assert.notEqual(broken, src, 'log-gap mutation must hit classifier');
    classifySummary = (await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(broken))).classifySummary;
}
const TODAY = new Date().toISOString().slice(0, 10);
let fail = 0;
const check = (desc, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) { fail++; console.log(`FAIL  ${desc}\n        기대 ${JSON.stringify(want)}\n        실제 ${JSON.stringify(got)}`); }
    else console.log(`ok    ${desc}`);
};
const level = (summary) => classifySummary(summary, TODAY).level;
const ZERO = { openComplaints: 0, staleComplaints: 0, lastLogDate: TODAY, todayLogLines: 1,
    facilityBadDays: 0, legalDueSoon: 0, legalOverdue: 0, approvalPending: 0, approvalMaxWaitDays: 0 };

// ── ① classifySummary ───────────────────────────────────────────
console.log('\n[① classifySummary — summary 없음]');
check('summary null → 주의(집계 없음)', classifySummary(null, TODAY),
    { level: '주의', reasons: ['아직 집계된 기록이 없어요'] });

console.log('\n[① classifySummary — 기본값(전부 0, 오늘 기록 있음) → 정상]');
check('전부 정상', level(ZERO), '정상');

console.log('\n[① classifySummary — 민원]');
check(`미종결 ${STALE_COMPLAINT_DAYS}일↑ 있으면 → 위험`, level({ ...ZERO, staleComplaints: 1, openComplaints: 1 }), '위험');
check('미종결 있지만 7일 미만 → 주의', level({ ...ZERO, openComplaints: 2, staleComplaints: 0 }), '주의');

console.log('\n[① classifySummary — 설비 이상]');
check(`${FACILITY_BAD_DANGER_DAYS - 1}일째 → 주의`, level({ ...ZERO, facilityBadDays: FACILITY_BAD_DANGER_DAYS - 1 }), '주의');
check(`${FACILITY_BAD_DANGER_DAYS}일째 → 위험`, level({ ...ZERO, facilityBadDays: FACILITY_BAD_DANGER_DAYS }), '위험');

console.log('\n[① classifySummary — 법정점검]');
check('기한 경과 있으면 → 위험', level({ ...ZERO, legalOverdue: 1 }), '위험');
check('임박(경과 없음)만 있으면 → 주의', level({ ...ZERO, legalDueSoon: 1 }), '주의');

console.log('\n[① classifySummary — 결재 적체]');
check(`최장대기 ${APPROVAL_WAIT_DANGER_DAYS}일↑ → 위험`, level({ ...ZERO, approvalPending: 1, approvalMaxWaitDays: APPROVAL_WAIT_DANGER_DAYS }), '위험');
check('대기 있지만 짧으면 → 주의', level({ ...ZERO, approvalPending: 1, approvalMaxWaitDays: 1 }), '주의');

console.log('\n[① classifySummary — 일지 공백(hq.js 기존 3일/5일 기준 유지)]');
for (const [gap, want] of [[LOG_GAP_DANGER_DAYS, '위험'], [LOG_GAP_WARN_DAYS, '주의'], [LOG_GAP_WARN_DAYS - 1, '정상']]) {
    let date = TODAY, remaining = gap;
    while (remaining > 0) {
        if ([1,2,3,4,5].includes(new Date(date).getUTCDay())) remaining--;
        date = shiftDate(date, -1);
    }
    check(`평일 ${gap}일 공백`, level({ ...ZERO, lastLogDate: date, todayLogLines: 0 }), want);
}

console.log('\n[일지 전용 평일 계산 — 명시적 기준 날짜]');
for (const [last, today, want] of [
    ['2026-10-09','2026-10-10',0], ['2026-10-09','2026-10-11',0], ['2026-10-09','2026-10-12',1],
    ['2026-10-10','2026-10-12',1], ['2026-10-11','2026-10-12',1], ['2026-10-06','2026-10-09',3],
    ['2026-10-02','2026-10-09',5], ['2026-12-31','2027-01-04',2], ['2024-02-28','2024-03-01',2],
    ['2026-10-12','2026-10-09',0], ['2026-10-09','2026-10-09',0],
]) check(`${last} → ${today}`, logDaysSince(last,today),want);
check('빈 일지 날짜', logDaysSince(null,TODAY),9999);
check('잘못된 일지 날짜', logDaysSince('2026-02-30',TODAY),9999);
check('토요일/일요일/월요일 작성일', ['2026-10-10','2026-10-11','2026-10-12'].map(isLogDay),[false,false,true]);
check('금요일 → 월요일 달력 계산 유지',daysSince('2026-10-09','2026-10-12'),3);
check('금요일 설비 이상 → 월요일은 4일째 유지',computeFacilityBadDays([{date:'2026-10-09',inspection:[{facility:'기계설비',status:'이상'}]}],'2026-10-12'),4);
for (const day of ['2026-10-10','2026-10-11','2026-10-12']) {
    check(`금요일 기록 → ${day} 일지 경보 없음`,classifySummary({...ZERO,lastLogDate:'2026-10-09'},day).level,'정상');
    check(`민원 7일은 ${day}에도 위험`,classifySummary({...ZERO,lastLogDate:day,staleComplaints:1},day).level,'위험');
    check(`결재 7일은 ${day}에도 위험`,classifySummary({...ZERO,lastLogDate:day,approvalPending:1,approvalMaxWaitDays:7},day).level,'위험');
}
assert.match(classifySummary({...ZERO,lastLogDate:'2026-10-06'},'2026-10-09').reasons.join(' '),/평일 3일/);
// Independent day-by-day oracle spans every starting weekday and several complete weeks.
for (let offset=0;offset<7;offset++) for(let span=0;span<60;span++) {
    const first=shiftDate(TODAY,offset); let want=0;
    for(let i=1;i<=span;i++)if([1,2,3,4,5].includes(new Date(shiftDate(first,i)).getUTCDay()))want++;
    assert.equal(logDaysSince(first,shiftDate(first,span)),want,`${first} + ${span}`);
}

console.log('\n[① classifySummary — 위험이 하나라도 있으면 주의보다 위험 우선]');
check('경미한 주의 + 심각한 위험 혼재 → 위험', level({ ...ZERO, openComplaints: 1, staleComplaints: 1 }), '위험');

// ── ② computeFacilityBadDays ────────────────────────────────────
console.log('\n[② computeFacilityBadDays]');
check('기록 없음 → 0', computeFacilityBadDays([], TODAY), 0);
check('오늘 하루만 이상 → 1일째', computeFacilityBadDays(
    [{ date: TODAY, inspection: [{ facility: '기계설비', status: '이상' }] }], TODAY), 1);
check('사흘 연속 이상(매일 기록) → 3일째', computeFacilityBadDays([
    { date: TODAY, inspection: [{ facility: '기계설비', status: '이상' }] },
    { date: shiftDate(TODAY, -1), inspection: [{ facility: '기계설비', status: '이상' }] },
    { date: shiftDate(TODAY, -2), inspection: [{ facility: '기계설비', status: '이상' }] },
], TODAY), 3);
check('중간에 언급 안 된 날은 스트릭을 안 끊음', computeFacilityBadDays([
    { date: TODAY, inspection: [{ facility: '기계설비', status: '이상' }] },
    { date: shiftDate(TODAY, -1), inspection: [] }, // 그날은 이 설비 얘기 안 함
    { date: shiftDate(TODAY, -2), inspection: [{ facility: '기계설비', status: '이상' }] },
], TODAY), 3);
check('명시적 정상이 나오면 스트릭 종료', computeFacilityBadDays([
    { date: TODAY, inspection: [{ facility: '기계설비', status: '이상' }] },
    { date: shiftDate(TODAY, -1), inspection: [{ facility: '기계설비', status: '정상' }] },
    { date: shiftDate(TODAY, -2), inspection: [{ facility: '기계설비', status: '이상' }] }, // 이건 안 이어짐
], TODAY), 1);
check('최근 기록이 정상이면 0', computeFacilityBadDays(
    [{ date: TODAY, inspection: [{ facility: '기계설비', status: '정상' }] }], TODAY), 0);
const resolvedLogs=[{date:TODAY,inspection:[{facility:'기계설비',status:'조치 완료'}]},{date:shiftDate(TODAY,-1),inspection:[{facility:'기계설비',status:'이상'}]}];
check('조치 완료 뒤 과거 이상 경보는 끝남',computeFacilityBadDays(resolvedLogs,TODAY),0);
check('완료 뒤 다시 발생한 이상은 새로 셈',computeFacilityBadDays([{date:TODAY,inspection:[{facility:'기계설비',status:'이상'}]},{date:shiftDate(TODAY,-1),inspection:[{facility:'기계설비',status:'조치 완료'}]},{date:shiftDate(TODAY,-2),inspection:[{facility:'기계설비',status:'이상'}]}],TODAY),1);
assert.equal(computeFacilityReviewCount([{inspection:[{facility:'기계설비',status:'조치 완료'}]},{inspection:[{facility:'기계설비',status:'확인 필요'}]}]),0);
check('두 설비 동시 이상 → 더 오래된 쪽 값', computeFacilityBadDays([
    { date: TODAY, inspection: [{ facility: '기계설비', status: '이상' }, { facility: '전기설비', status: '이상' }] },
    { date: shiftDate(TODAY, -1), inspection: [{ facility: '전기설비', status: '이상' }] },
], TODAY), 2);

function shiftDate(dateStr, delta) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + delta);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

assert.equal(fail, 0, `${fail}건 실패`);
console.log('\n전부 통과');

// ── 뮤테이션 확인 — 판정 로직을 일부러 망가뜨려도 이 검사가 잡아내는지 ──────
// classifySummary 소스에서 위험/주의 문턱 부호를 하나 뒤집은 가짜 버전을 만들어,
// 위 케이스 중 하나("staleComplaints 있으면 위험")를 다시 돌려 FAIL이 나오는지 확인한다.
// FAIL이 안 나오면 이 검사 스위트 자체가 로직 파손을 못 잡는다는 뜻이라 여기서 실패시킨다.
console.log('\n[뮤테이션 확인] staleComplaints 문턱을 ">0"에서 ">100"으로 망가뜨린 가짜 버전');
const mutated = src.replace(
    "if ((summary.staleComplaints || 0) > 0) danger.push",
    "if ((summary.staleComplaints || 0) > 100) danger.push"
);
assert.notEqual(mutated, src, '뮤테이션 대상 문자열을 소스에서 못 찾음(hqJudge.js가 바뀌었나?)');
const brokenMod = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(mutated));
const brokenLevel = brokenMod.classifySummary({ ...ZERO, staleComplaints: 1, openComplaints: 1 }, TODAY).level;
assert.notEqual(brokenLevel, '위험', '뮤테이션을 넣었는데도 위험 판정이 나왔다 — 검사가 이 로직을 실제로 검증하지 못하고 있다는 뜻');
console.log(`ok    망가뜨리니 위험 대신 "${brokenLevel}"이 나옴 — 이 검사가 로직 파손을 잡아낸다는 것을 확인`);

console.log('\n뮤테이션 확인까지 통과');
const brokenResolved=await import('data:text/javascript;charset=utf-8,'+encodeURIComponent(src.replace("['정상', '이상', '조치 완료']","['정상', '이상']").replace("['정상', '이상', '조치 완료', '확인 필요']","['정상', '이상', '확인 필요']")));
assert.notEqual(brokenResolved.computeFacilityBadDays(resolvedLogs,TODAY),0,'완료 해제를 빼면 이상 경보 검사가 실패해야 함');
assert.notEqual(brokenResolved.computeFacilityReviewCount([{inspection:[{facility:'기계설비',status:'조치 완료'}]},{inspection:[{facility:'기계설비',status:'확인 필요'}]}]),0,'완료 해제를 빼면 확인 필요 집계 검사가 실패해야 함');

assert.equal(computeFacilityReviewCount([{inspection:[{facility:'기계설비',status:'확인 필요'}]},{inspection:[{facility:'기계설비',status:'정상'}]}]),1);
assert.equal(computeFacilityReviewCount([{inspection:[{facility:'기계설비',status:'정상'}]},{inspection:[{facility:'기계설비',status:'확인 필요'}]}]),0);
assert.equal(computeFacilityReviewCount([{inspection:[]},{inspection:[{facility:'기계설비',status:'확인 필요'}]}]),1);
assert.equal(classifySummary({...ZERO,facilityReviewCount:1},TODAY).level,'주의');
console.log('PASS 확인 필요 집계·새 판단 해제·본사 주의 판정');
