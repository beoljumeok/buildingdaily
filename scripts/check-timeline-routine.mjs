// 타임라인 정형구 필터 회귀 체크 — "시설물 점검"만 있는 줄은 버리고, 뒤에 사건이 붙은 줄은 남긴다
// 실행: node scripts/check-timeline-routine.mjs
// ponytail: worklog.js는 firebase 의존이라 node에서 import 불가 → 로직 사본. 한쪽 고치면 여기도.
const TL_ROUTINE = /(건물\s*내?\s*)?시설물\s*점검/;
const isRoutineOnly = (line) => TL_ROUTINE.test(line)
    && line.replace(TL_ROUTINE, '').replace(/[^가-힣A-Za-z0-9]/g, '').length < 6;

// 실제 일지에 나오는 꼴을 본떠 만든 예문
const cases = [
    // 버려야 하는 것 — 매일 반복되는 정형구뿐
    ['건물 시설물 점검', true],
    ['건물시설물 점검', true],
    ['시설물 점검', true],
    ['시설물점검(비)', true],
    ['건물 시설물 점검 완료', true],
    ['건물 시설물 점검(비)', true],
    ['건물내 시설물 점검 아침, 저녁', true],
    ['건물 시설물 점검(박주임 휴가)', true],
    // 남겨야 하는 것 — 정형구 뒤에 실제 사건이 붙음
    ['건물 시설물 점검시 펌프 압력 저하 확인 및 10분 지연(3일 오전)_업체에 전화함', false],
    ['건물 시설물 점검(기계실 환풍기 소음 다시 들어 봄)', false],
    ['건물 시설물 점검(3층 계단 앞 상자 치워 달라고 안내함)', false],
    ['건물 시설물 점검(보일러 압력 낮음_4일 07:30)', false],
    ['시설물 점검(전기실 표시등 깜빡임_박주임확인) 전원 off상태 새빛전기에 점검 요청', false],
    ['시설물 점검(302호, 301호 결로 확인)_ 업체에 전화함', false],
    ['시설물점검시 배수펌프 작동시 소음 발생(주말 4일.5일 저녁)확인함-업체에 와 달라고 함', false],
    // 정형구가 아예 아닌 것
    ['기계실 전기실 점검', false],
    ['707호 붙박이장 결로로 벽면 확인점검(하늘방수 방문요청)', false],
    ['승강기 업체 정기점검 진행', false],
];

let fail = 0;
for (const [line, want] of cases) {
    const got = isRoutineOnly(line);
    if (got !== want) { console.log(`FAIL "${line}" → ${got}, 기대 ${want}`); fail++; }
}
console.log(fail ? `${fail}건 실패` : `전부 통과 (${cases.length}건)`);
process.exit(fail ? 1 : 0);
