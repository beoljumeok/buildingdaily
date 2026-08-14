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
    classifySummary, computeFacilityBadDays,
    STALE_COMPLAINT_DAYS, LOG_GAP_WARN_DAYS, LOG_GAP_DANGER_DAYS,
    FACILITY_BAD_DANGER_DAYS, APPROVAL_WAIT_DANGER_DAYS, LEGAL_DUE_SOON_DAYS,
} from '../public/js/features/hqJudge.js';

const TODAY = '2026-08-14';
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
check(`${LOG_GAP_DANGER_DAYS}일째 기록 없음 → 위험`, level({ ...ZERO, lastLogDate: shiftDate(TODAY, -LOG_GAP_DANGER_DAYS), todayLogLines: 0 }), '위험');
check(`${LOG_GAP_WARN_DAYS}일 전 기록 → 주의`, level({ ...ZERO, lastLogDate: shiftDate(TODAY, -LOG_GAP_WARN_DAYS), todayLogLines: 0 }), '주의');
check(`${LOG_GAP_WARN_DAYS - 1}일 전 기록 → 정상`, level({ ...ZERO, lastLogDate: shiftDate(TODAY, -(LOG_GAP_WARN_DAYS - 1)), todayLogLines: 0 }), '정상');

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
const src = (await import('node:fs')).readFileSync(
    new URL('../public/js/features/hqJudge.js', import.meta.url), 'utf8');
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
