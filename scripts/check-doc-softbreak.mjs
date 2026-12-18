// 공문 본문 줄 잇기 — joinSoftBreaks (utils/text.js) · 2026-12-18 한빛26-39
// 복사해 온 줄바꿈은 잇고, 문장을 끝내고 나눈 문단·항목 줄은 그대로 둔다.
import assert from 'node:assert/strict';
import { joinSoftBreaks } from '../public/js/utils/text.js';

const cases = [
    ['실사례: 복사해 온 줄 끝 엔터 → 한 문단',
        '「승강기 안전관리법」 제32조에 따른 승강기 정기검사 준비와 함께 진행할 부품 교체를\n위한 업체 방문과 관련하여, 당초 2026년 5월에 잡아 두었던 방문 날짜가 2026년 6월\n12일로 바뀜에 따라, 이미 계약한 업체와 날짜를 다시 맞추어 작업을 진행하고자 하오니 아래\n사항을 검토 후 승인하여 주시기 바랍니다.',
        1],
    ['문장을 끝내고 나눈 문단은 유지', '첫 문단입니다.\n둘째 문단입니다.', 2],
    ['마침표 없이 끝난 문단도 유지', '점검을 완료하였습니다\n견적을 첨부합니다', 2],
    ['항목 기호 줄은 잇지 않음', '아래와 같이 요청함\n1. 계정과목\n- 견적 3곳', 3],
    ['빈 줄·CRLF 무시', '한 줄\r\n\r\n이어지는 줄.', 1],
    ['빈 값', '', 0],
];

function main() {
    let fail = 0;
    for (const [name, input, want] of cases) {
        try { assert.equal(joinSoftBreaks(input).length, want); console.log('PASS', name); }
        catch { fail++; console.log('FAIL', name, '→', JSON.stringify(joinSoftBreaks(input))); }
    }
    assert.equal(joinSoftBreaks('이행을\n위한')[0], '이행을 위한', '이을 때 공백 한 칸');
    console.log(fail ? `실패 ${fail}건` : '전부 통과');
    process.exitCode = fail ? 1 : 0;
}
main();
