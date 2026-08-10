// 타임라인 매칭 회귀 체크 — ① 업체명 추출(TL_VENDOR) ② 민원 접수 주체 정규화(subjText)
// 실행: node scripts/check-timeline-match.mjs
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
console.log(fail ? `업체 추출 ${fail}건 실패` : `업체 추출 전부 통과 (${cases.length}건)`);

// ── ② 민원 접수 주체 정규화 ─────────────────────────
// ' 오늘 적기' AI 추출분은 subjectMain에 "709"처럼 숫자만 들어간다. 소장은 "709호"로 검색한다.
// 2026-07-31 사고: 709호 천정누수 민원이 "709호" 검색·호수 칩에서 통째로 빠졌다.
const subjText = (s) => { const t = String(s || '').trim(); return /^\d{1,4}$/.test(t) ? `${t} ${t}호` : t; };
const hitsAll = (q, hay) => q.toLowerCase().split(/\s+/).filter(Boolean).every(n => hay.toLowerCase().includes(n));
const hay = (c) => `${c.content} ${subjText(c.subjectMain)} ${c.category || ''}`;

// 접수 주체가 호수 숫자로만 저장된 민원의 꼴
const REAL = { content: '천정누수 예전에 생긴 것으로 보이며 선반에 가려 몰랐다고 함. 더 두고 보기로 함', subjectMain: '709' };
const subjCases = [
    [REAL, '709호', true],                                     // ★이게 회귀의 본체
    [REAL, '709', true],
    [REAL, '천정누수', true],
    [REAL, '707호', false],                                    // 남의 호수까지 딸려오면 안 된다
    [{ content: '복도 등 교체', subjectMain: '3층' }, '3층', true],      // 숫자만이 아니면 그대로
    [{ content: '주차 문의', subjectMain: '' }, '주차', true],
    [{ content: '누수', subjectMain: '80' }, '80호', true],             // 2자리 호수도
];
let sfail = 0;
for (const [c, q, want] of subjCases) {
    const got = hitsAll(q, hay(c));
    if (got !== want) { console.log(`FAIL 주체정규화 "${q}" (subjectMain=${c.subjectMain}) → ${got}, 기대 ${want}`); sfail++; }
}
// 호수 칩도 같은 문자열에서 뽑히므로 같이 본다
const chipOk = (`${REAL.content} ${subjText(REAL.subjectMain)}`.match(/\d{3,4}호/g) || []).includes('709호');
if (!chipOk) { console.log('FAIL 호수 칩 후보에 709호가 안 잡힘'); sfail++; }
console.log(sfail ? `주체 정규화 ${sfail}건 실패` : `주체 정규화 전부 통과 (${subjCases.length + 1}건)`);

// ── ③ 부위×증상 칩 (TL_PLACES × TL_ISSUES) ──────────────────
// '이상'을 증상 어휘에 넣으면서 "이상 없음"이 정반대로 뒤집히는 위험이 생겼다.
// 설비명(급배수·냉난방·소방)도 부위 어휘에 편입 — 반복 카드에서 통째로 누락되던 것.
const PLACES = ['옥상', '지하', '주차장', '복도', '계단', '화장실', '기계실', '전기실', '보도블럭',
    '외벽', '저수조', '물탱크', '펌프', '승강기', '정화조', '휴게실', '옥탑', '창고', '배관',
    '급배수', '냉난방', '소방', '수전'];
const ISSUES = ['누수', '결로', '크랙', '균열', '파손', '고장', '막힘', '오작동', '정전',
    '소음', '악취', '침수', '빗물', '곰팡이', '에러', '누전', '이상'];
const NEG = /^\s*(?:없|무|아님|아닙)/;
const hasIssue = (line, issue) => {
    for (let at = line.indexOf(issue); at >= 0; at = line.indexOf(issue, at + 1)) {
        if (!NEG.test(line.slice(at + issue.length))) return true;
    }
    return false;
};
const parts = (line) => {
    const out = new Set();
    for (const p of PLACES) { if (!line.includes(p)) continue;
        for (const i of ISSUES) if (hasIssue(line, i)) out.add(`${p} ${i}`); }
    return [...out].sort();
};
const partCases = [
    // ★부정 가드 — 이게 뚫리면 '정상' 기록이 고장 신호로 뒤집힌다
    ['승강기 이상 없음', []],
    ['승강기 이상무', []],
    ['건물 시설물 점검 이상 없음', []],
    ['냉난방 이상 없습니다', []],
    // 새로 잡혀야 하는 것 — 설비명 + '이상'
    ['냉난방 이상 발생', ['냉난방 이상']],
    ['승강기 이상 있어 업체 불렀음', ['승강기 이상']],
    ['급배수 이상, 펌프 인버터 에러', ['급배수 에러', '급배수 이상', '펌프 에러', '펌프 이상']],
    // 한 줄에 부정과 긍정이 섞이면 긍정이 이긴다
    ['소방 이상 없고 승강기 이상 있음', ['소방 이상', '승강기 이상']],
    // 기존 동작 회귀 — 어휘를 늘려도 그대로여야 한다
    ['배수 펌프업체 방문 압력 에러 체크', ['펌프 에러']],
    ['옥상 누수 보수', ['옥상 누수']],
    ['2층 셔터 고장남', []],   // 부위 어휘 없음
];
let pfail = 0;
for (const [line, want] of partCases) {
    const got = parts(line);
    if (JSON.stringify(got) !== JSON.stringify([...want].sort())) {
        console.log(`FAIL 부위×증상 "${line}"\n  → ${JSON.stringify(got)}, 기대 ${JSON.stringify(want)}`);
        pfail++;
    }
}
console.log(pfail ? `부위×증상 ${pfail}건 실패` : `부위×증상 전부 통과 (${partCases.length}건)`);

// ── ④ 칩 선정 — 축 상한 + 부위 중복 제거 ─────────────────
// '이상' 편입 후 "펌프 에러"/"펌프 이상"이 같은 사건에서 같이 생긴다. 둘이 부위 2칸을
// 다 먹으면 "옥상 누수"가 밀려나 공사 근거가 사라진다 → 한 부위당 한 칩.
const CAP = { ho: 3, part: 2, vendor: 2 };
function pickChips(cands) {
    const left = { ...CAP };
    const seenPlace = new Set();
    return cands
        .sort((a, b) => (b.months * 10 + b.hits) - (a.months * 10 + a.hits))
        .filter(e => {
            if (e.kind === 'part') {
                const place = e.key.split(' ')[0];
                if (seenPlace.has(place)) return false;
                seenPlace.add(place);
            }
            return left[e.kind]-- > 0;
        })
        .slice(0, 6)
        .map(e => e.key);
}
const P = (key, months, hits) => ({ key, kind: 'part', months, hits });
const pickCases = [
    [[P('펌프 에러', 4, 9), P('펌프 이상', 4, 8), P('옥상 누수', 3, 5)],
     ['펌프 에러', '옥상 누수'], '같은 부위 중복 제거 → 다른 부위가 자리를 지킨다'],
    [[P('펌프 이상', 5, 9), P('펌프 에러', 4, 8)],
     ['펌프 이상'], '한 부위만 있으면 강한 것 하나만'],
    [[P('옥상 누수', 4, 9), P('외벽 크랙', 3, 6), P('배관 막힘', 3, 5)],
     ['옥상 누수', '외벽 크랙'], '서로 다른 부위는 상한(2)까지'],
];
let kfail = 0;
for (const [cands, want, why] of pickCases) {
    const got = pickChips(cands.map(c => ({ ...c })));
    if (JSON.stringify(got) !== JSON.stringify(want)) {
        console.log(`FAIL 칩선정 [${why}]\n  → ${JSON.stringify(got)}, 기대 ${JSON.stringify(want)}`);
        kfail++;
    }
}
console.log(kfail ? `칩 선정 ${kfail}건 실패` : `칩 선정 전부 통과 (${pickCases.length}건)`);

process.exit(fail + sfail + pfail + kfail ? 1 : 0);
