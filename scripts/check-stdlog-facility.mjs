// 표준 관리일지 — 서식을 만드는 순수 로직 3종 검증.
//   ① facilityState   한 설비 줄의 표시 상태 (기록 > 보유설정 > 이상 무)
//   ② promoteNotes    ⑤ 특이사항 승격 (①의 이상 + 민원 7일 이상 미종결)
//   ③ extractVendors  금일 출입 업체 (본문에서 상호 추출)
//
// 왜 검증하나: 이 표는 감사·보험 제출본이다. 설정이 실제 기록을 덮거나, 장기 미처리 민원이
//   조용히 새어 나가거나, 설비명이 업체로 둔갑하면 그대로 증빙 오류가 된다.
//
// 실행: node scripts/check-stdlog-facility.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// stdlog.js는 브라우저 모듈(../store.js 등)을 import하므로 Node에서 그대로 못 읽는다.
// import 줄만 걷어내고 나머지를 모듈로 평가한다 — 검증 대상 3종은 그 심볼들을 쓰지 않는다.
// ★이 저장소는 CRLF라 줄 단위 정규식에 \r? 필수 (운영 가이드 §8-9)
const src = readFileSync(new URL('../public/js/features/stdlog.js', import.meta.url), 'utf8')
    .replace(/^import[^\n]*\r?\n/gm, '');
const m = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(src));
const { facilityState, facilityLogged, promoteNotes, extractVendors } = m;
for (const [n, f] of Object.entries({ facilityState, promoteNotes, extractVendors })) {
    assert.equal(typeof f, 'function', `${n}를 stdlog.js에서 못 찾았습니다 (이름이 바뀌었나?)`);
}

let fail = 0;
const check = (desc, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) { fail++; console.log(`FAIL  ${desc}\n        기대 ${JSON.stringify(want)}\n        실제 ${JSON.stringify(got)}`); }
    else console.log(`ok    ${desc}`);
};

// ── ① facilityState — 기록이 설정을 이긴다 ──────────────────────────────
console.log('\n[① facilityState]');
const OK = { facility: '기계설비', status: '정상', note: '' };
const BAD = { facility: '기계설비', status: '이상', note: '펌프 소음' };
const NA = { facility: '기계설비', status: '미기재', note: '' };
// ★2026-08-11 소장 인터뷰 — 기록이 없는 날은 '미기재'가 아니라 '이상 무'.
//   소장은 매일 한 번씩은 보되 특이사항이 없으면 안 적는다. '미기재'로 두면 서식상
//   아무것도 안 한 날처럼 보여 감사·분쟁에서 오히려 불리했다.
check('기록 없음 + 보유            → 이상 무', facilityState(undefined, false), '이상 무');
check('기록 없음 + 미보유          → 해당없음', facilityState(undefined, true), '해당없음');
check('status 미기재 + 미보유      → 해당없음', facilityState(NA, true), '해당없음');
check('★status 미기재 + 보유       → 이상 무 (모델이 못 채운 것도 육안 확인으로 본다)', facilityState(NA, false), '이상 무');
// ★표시 라벨에 '정상'은 없다 — 사용자 지시로 '이상 무' 하나로 통일했다(stdlog.js:65 주석).
//   기록이 있든 없든 이상이 아니면 '이상 무'다. '기록 N건'은 facilityLogged 가 따로 센다.
//   (이 두 줄이 옛 라벨('정상')을 기대한 채 남아 있어 검사가 오래 빨간불이었다 — 2026-08-22 정정)
check('정상 기록 + 보유            → 이상 무', facilityState(OK, false), '이상 무');
check('★정상 기록 + 미보유         → 이상 무 (기록이 설정을 이긴다 — 해당없음이 아니다)', facilityState(OK, true), '이상 무');
check('★정상 기록은 "기록 있음"으로 센다', facilityLogged(OK), true);
check('★미기재는 기록으로 세지 않는다', facilityLogged(NA), false);
check('★이상 기록 + 미보유         → 이상 (설정이 이상을 지우면 안 된다)', facilityState(BAD, true), '이상');
check('null 기록                   → 이상 무', facilityState(null, false), '이상 무');
// ★2026-11-09 — 그날 업무·점검 기록이 하나도 없으면 '이상 무'가 아니라 '-' (보지 않은 날을 봤다고 쓰지 않는다)
check('★기록 없는 날 + 보유         → -', facilityState(undefined, false, true), '-');
check('★기록 없는 날 + 미보유       → 해당없음 (건물 사정은 날짜와 무관)', facilityState(undefined, true, true), '해당없음');
check('★기록 없는 날이라도 이상 기록은 이상', facilityState(BAD, false, true), '이상');
check('기록 있는 날(noRecord=false) → 이상 무', facilityState(undefined, false, false), '이상 무');
const ALLOWED = new Set(['정상', '이상', '이상 무', '해당없음', '-']);
for (const rec of [undefined, null, {}, { status: '' }, { status: '알수없음' }])
    for (const ex of [true, false])
        for (const nr of [true, false, undefined])
            assert.ok(ALLOWED.has(facilityState(rec, ex, nr)), `허용되지 않은 상태값: ${facilityState(rec, ex, nr)}`);
console.log('ok    미정의 입력에서도 상태값 5종을 벗어나지 않음');

// ── ② promoteNotes — 장기 미종결 민원이 새어 나가면 안 된다 ─────────────
console.log('\n[② promoteNotes]');
const D = '2026-08-07';
const comp = (date, status, title, unit) => ({ date, status, title, subjectMain: unit });
check('이상 없음 + 민원 없음        → 빈 배열', promoteNotes([], [], D), []);
check('설비 이상 1건               → 1줄', promoteNotes([BAD], [], D), ['기계설비 — 펌프 소음']);
check('note 없는 이상              → "이상"으로 대체',
    promoteNotes([{ facility: '승강기', status: '이상' }], [], D), ['승강기 — 이상']);
check('정상 기록은 올라가지 않음', promoteNotes([OK], [], D), []);
check('★민원 6일째 미종결          → 승격 안 함 (7일 미만)',
    promoteNotes([], [comp('2026-08-01', '처리중', '누수', '707호')], D), []);
check('★민원 7일째 미종결          → 승격',
    promoteNotes([], [comp('2026-07-31', '처리중', '누수', '707호')], D),
    ['민원 — 707호 누수, 접수 7일째 미종결']);
check('완료된 오래된 민원은 승격 안 함',
    promoteNotes([], [comp('2026-07-01', '완료', '누수', '707호')], D), []);
check('접수일 없는 민원은 건너뜀',
    promoteNotes([], [{ status: '처리중', title: '누수' }], D), []);
check('설비 이상 + 장기 민원 동시   → 2줄',
    promoteNotes([BAD], [comp('2026-07-28', '처리중', '천장 누수', '707호')], D),
    ['기계설비 — 펌프 소음', '민원 — 707호 천장 누수, 접수 10일째 미종결']);
check('호실 없으면 호실 표기 생략',
    promoteNotes([], [comp('2026-07-31', '처리중', '누수', '')], D),
    ['민원 — 누수, 접수 7일째 미종결']);

// ── ③ extractVendors — 설비명이 업체로 둔갑하면 안 된다 ─────────────────
console.log('\n[③ extractVendors]');
check('상호 + 조사', extractVendors(['하늘방수와 유선 협의 — 옥상 배수로 견적 요청']), ['하늘방수']);
check('상호 + 공백 표지', extractVendors(['지하 펌프실 인버터 에러 — 새빛전기 유선 통보']), ['새빛전기']);
check('상호 + 직함', extractVendors(['소방 유도등 불 안 들어옴 — 누리소방 담당과장에게 전달']), ['누리소방']);
check('★"전기설비 점검"은 업체가 아니다', extractVendors(['전기설비 점검 완료']), []);
check('★"소방 유도등"의 소방도 업체가 아니다', extractVendors(['소방 유도등 불 안 들어옴']), []);
check('업체 없는 줄', extractVendors(['2층 복도등 교체', '옥상 배수로 청소']), []);
check('여러 줄에서 중복 제거',
    extractVendors(['새빛전기 유선 통보', '새빛전기 방문 확정', '하늘방수와 협의']),
    ['새빛전기', '하늘방수']);
check('빈 입력', extractVendors([]), []);
check('null 안전', extractVendors(null), []);

console.log('\n[⓪ mergeFacilities — 옛 6분야 이름이 한 칸으로 모일 때 이상이 이긴다]');
const mech = (insp) => { const f = m.mergeFacilities(insp)['기계설비']; return f && { status: f.status, note: f.note }; };
check('급배수 정상 + 냉난방 이상 → 이상',
    mech([{ facility: '급배수', status: '정상' }, { facility: '냉난방', status: '이상', note: '송풍기 소음' }]),
    { status: '이상', note: '송풍기 소음' });
check('냉난방 이상 + 급배수 정상(순서 반대) → 이상',
    mech([{ facility: '냉난방', status: '이상', note: '송풍기 소음' }, { facility: '급배수', status: '정상' }]),
    { status: '이상', note: '송풍기 소음' });
check('둘 다 이상 → 비고를 잇는다',
    mech([{ facility: '급배수', status: '이상', note: '누수' }, { facility: '냉난방', status: '이상', note: '송풍기 소음' }]),
    { status: '이상', note: '누수 · 송풍기 소음' });
check('둘 다 정상 → 정상',
    mech([{ facility: '급배수', status: '정상' }, { facility: '냉난방', status: '정상' }]), { status: '정상' });
check('새 4분야 기계설비만 → 그대로',
    mech([{ facility: '기계설비', status: '정상', note: '' }]), { status: '정상', note: '' });
check('기록 없음 → 칸 없음(이상 무는 facilityState 가 정한다)', mech([]), undefined);

assert.equal(fail, 0, `${fail}건 실패`);
console.log('\n전부 통과');
