// 사용 계측 회귀 체크 — usage.js의 판정 로직만 떼어 검증 (firebase 의존 제거)
// 실행: node scripts/check-usage.mjs
// ponytail: usage.js는 aptCol import 때문에 node에서 못 불러온다 → 상수·판정식 사본. 한쪽 고치면 여기도.
const MAX_SEC = 300, MIN_TAB_SEC = 2, MAX_TAB_SEC = 3600;

// 탭 체류를 기록할지
const tabKept = (sec) => sec >= MIN_TAB_SEC && sec <= MAX_TAB_SEC;
// 입력 소요 판정: 'drop' = 자리 비움, 'skip' = 안 셈, 숫자 = 건당 초
const entry = (sec, count) => {
    const n = Math.max(1, count | 0);
    if (sec <= 0) return 'skip';
    if (sec > MAX_SEC) return 'drop';
    return +(sec / n).toFixed(1);
};

let fail = 0;
const eq = (got, want, label) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) { console.log(`FAIL ${label}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`); fail++; }
};

// 탭 체류
eq(tabKept(1), false, '1초 = 스쳐 지나간 탭은 안 센다');
eq(tabKept(2), true, '2초부터 센다');
eq(tabKept(600), true, '10분 체류는 정상');
eq(tabKept(3601), false, '창 열어두고 퇴근한 건 버린다');

// 입력 소요 — 건당으로 나눠야 두 경로가 공정하게 비교된다
eq(entry(36, 3), 12, '오늘 적기: 36초에 3건 → 건당 12초');
eq(entry(47, 1), 47, '기존 폼: 47초에 1건 → 47초');
eq(entry(90, 0), 90, 'count 0이어도 1건으로 (0 나누기 방지)');
eq(entry(90, -5), 90, '음수 count도 1건으로');
eq(entry(301, 1), 'drop', '5분 초과 = 자리 비움으로 버린다');
eq(entry(300, 1), 300, '경계값 300초는 살린다');
eq(entry(0, 1), 'skip', '0초는 안 센다');

// ★ 버린 건수를 따로 세지 않으면 "몇 건 버리고 낸 평균"인지 알 수 없다 — dropped 카운터 존재가 전제
eq(typeof entry(999, 1), 'string', '버린 건은 평균에 안 섞인다');

console.log(fail ? `${fail}건 실패` : '사용 계측 판정 전부 통과 (12건)');
process.exit(fail ? 1 : 0);
