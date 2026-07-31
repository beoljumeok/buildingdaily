// 타임라인 칩 — 업체명 추출 회귀 체크 (worklog.js TL_VENDOR와 같은 로직)
// 실행: node scripts/check-timeline-vendor.mjs
// ponytail: worklog.js는 firebase 의존이라 node에서 import 불가 → 로직 사본. 한쪽 고치면 여기도.
const SUF = '방수|소방|전기|설비|기계|승강기|통신|건설|산업';
const RE = new RegExp(`([가-힣]{2,6})(?:${SUF})(?!실|서|차|법|료|점|기|물|관|국|청)|([가-힣]{2,5})\\s?업체`, 'g');
const TAIL = new RegExp(`(?:${SUF})$`);

function pick(line) {
    RE.lastIndex = 0;
    const out = new Set();
    let m;
    while ((m = RE.exec(line))) {
        const raw = m[1] || m[2] || '';
        const cut = raw.replace(TAIL, '');
        const v = cut.length >= 2 ? cut : raw;
        if (v.length >= 2) out.add(v);
    }
    return [...out].sort();
}

// 실제 기록의 꼴을 본떠 만든 예문
const cases = [
    ['- 1층 화단 앞 비 온 뒤 물고임(하늘방수에 전달)', ['하늘']],
    ['하늘방수와 유선통화((301,2호 결로 여부_이상없음)', ['하늘']],
    ['결로건으로 하늘방수업체 현장 동행(302,301)', ['하늘']],          // 두 규칙 중복 → 한 칩
    ['주말) 계단실 누수로 하늘 방수  보수 작업함', []],                   // 띄어쓴 표기는 못 잡음(알려진 한계)
    ['견적서 요청(하늘방수, 한길소방)', ['하늘', '한길']],
    ['배수 펌프업체 방문 압력 에러 체크', ['펌프']],
    ['승강기 업체 정기점검 진행', ['승강기']],                          // 이름 전체가 꼬리 → 원본 유지
    ['지하 전기실 점검', []],                                          // 전기'실' — 다른 낱말
    ['소방서 협조 공문 발송', []],                                     // 소방'서'
    ['건물 시설물 점검', []],
    ['2층 셔터 고장남(한울기전 방문처리)', []],                       // 기전은 목록에 없음(미검출 허용)
];

let fail = 0;
for (const [line, want] of cases) {
    const got = pick(line);
    if (JSON.stringify(got) !== JSON.stringify([...want].sort())) {
        console.log(`FAIL "${line}"\n  → ${JSON.stringify(got)}, 기대 ${JSON.stringify(want)}`);
        fail++;
    }
}
console.log(fail ? `${fail}건 실패` : `업체 추출 전부 통과 (${cases.length}건)`);
process.exit(fail ? 1 : 0);
