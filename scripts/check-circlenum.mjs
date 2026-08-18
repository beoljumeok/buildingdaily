// 회의록 번호 매기기 계약 체크 — 실행: node scripts/check-circlenum.mjs
//
// 왜 필요한가: 엔터마다 다음 원숫자(① ② ③)를 강제로 넣고 있었다. 그래서 항목 아래에
//   하이픈으로 세부 내용을 적을 길이 아예 없었다(2026-08-18 실사용자 지적).
//   하이픈을 이어 주도록 고치면서, 원래의 원숫자 동작이 깨지지 않았는지도 함께 본다.
//
// ponytail: DOM 없이 값만 보는 순수 로직이라 textarea를 흉내 낸 객체 하나로 충분하다.
import assert from 'node:assert';
import { handleKeydownCircleNum } from '../public/js/utils/text.js';

// '|' 가 커서 위치. 엔터를 한 번 친 뒤의 값과 커서를 돌려준다.
function enter(spec) {
    const caret = spec.indexOf('|');
    const el = { value: spec.replace('|', ''), selectionStart: caret, selectionEnd: caret };
    handleKeydownCircleNum({ key: 'Enter', target: el, preventDefault() {} });
    return el.value.slice(0, el.selectionStart) + '|' + el.value.slice(el.selectionStart);
}

const cases = [
    // ① 원숫자는 그대로 이어진다 (기존 동작 — 깨지면 안 된다)
    ['① 첫 항목|',              '① 첫 항목\n② |'],
    ['① 하나\n② 둘|',           '① 하나\n② 둘\n③ |'],
    // 빈 칸에서 엔터는 원래도 앞에 줄바꿈이 붙는다(빈 칸의 '① '는 포커스 때 initCircleNum이 넣는다).
    // 기존 동작이라 건드리지 않는다 — 여기 적어 두는 이유는 다음 사람이 버그로 오해하지 않게.
    ['|',                        '\n① |'],
    // ② ★하이픈 줄은 하이픈으로 이어진다 (이번에 고친 것)
    ['① 항목\n- 세부|',          '① 항목\n- 세부\n- |'],
    ['① 항목\n  - 들여쓴 세부|', '① 항목\n  - 들여쓴 세부\n  - |'],
    // ③ 빈 하이픈 줄에서 한 번 더 = 목록에서 빠져나와 원숫자로
    ['① 항목\n- |',              '① 항목\n② |'],
    // ④ 하이픈을 쓴 뒤에도 번호는 이어서 매겨진다 (다음 번호가 ②여야지 ①로 돌아가면 안 된다)
    ['① 하나\n- 세부\n② 둘|',    '① 하나\n- 세부\n② 둘\n③ |'],
    // ⑤ 커서가 줄 중간이어도 그 줄 기준으로 판단한다
    ['① 앞|뒤',                  '① 앞\n② |뒤'],
];

for (const [input, want] of cases) {
    const got = enter(input);
    assert.strictEqual(got, want,
        `\n  입력: ${JSON.stringify(input)}\n  기대: ${JSON.stringify(want)}\n  실제: ${JSON.stringify(got)}`);
}

// 엔터가 아닌 키는 건드리지 않는다
let touched = false;
handleKeydownCircleNum({ key: 'a', target: { value: 'x', selectionStart: 1, selectionEnd: 1 }, preventDefault() { touched = true; } });
assert.ok(!touched, '엔터가 아닌 키에서 preventDefault를 부른다 — 글자 입력이 막힌다');

console.log(`check-circlenum OK — 원숫자 유지 · 하이픈 이어쓰기 · 빠져나오기 (${cases.length}케이스)`);
