// 공문 다듬기 후처리 체크 — 실행: node scripts/check-doc-polish.mjs
//
// 왜 필요한가: 프롬프트가 "반드시 단일 문단(줄바꿈 없이)"을 지시하는데도 모델이 한 번씩
//   여러 줄로 뱉는다. 기안용지 본문은 단일 문단을 전제로 짜여 있어 줄이 나뉘면 서식이
//   흐트러진다(2026-08-18 실제 기안에서 세 줄로 나오고 첫 줄 마침표까지 빠졌다).
//   프롬프트를 더 세게 쓰는 대신 후처리가 흡수한다(§4.14) — 그 후처리가 맞는지 본다.
import assert from 'node:assert';
import { toSingleParagraph as f } from '../public/js/utils/text.js';

const cases = [
    // 실제로 나왔던 모양 — 세 줄 + 첫 줄 마침표 없음
    ['706호 결로가 확인되어 보수공사가 필요한 것으로 판단됩니다\n다만, 작업량이 증가합니다.\n승인하여 주시기 바랍니다.',
     '706호 결로가 확인되어 보수공사가 필요한 것으로 판단됩니다. 다만, 작업량이 증가합니다. 승인하여 주시기 바랍니다.'],
    // 이미 한 문단이면 그대로
    ['이미 한 문단입니다. 승인하여 주시기 바랍니다.', '이미 한 문단입니다. 승인하여 주시기 바랍니다.'],
    // 빈 줄이 여러 개여도 하나로
    ['첫 줄.\n\n\n둘째 줄.', '첫 줄. 둘째 줄.'],
    // 앞뒤 공백·줄 정리
    ['  앞뒤 공백  \n  둘째  ', '앞뒤 공백. 둘째'],
    // 이미 마침표가 있으면 덧붙이지 않는다
    ['끝났습니다.\n다음 문장', '끝났습니다. 다음 문장'],
    // 물음표·느낌표도 문장 끝으로 인정
    ['가능할까요?\n검토 바랍니다.', '가능할까요? 검토 바랍니다.'],
    // 빈 입력·null 방어 (AI가 빈 응답을 줘도 화면이 깨지면 안 된다)
    ['', ''],
    [null, ''],
];
for (const [input, want] of cases) {
    const got = f(input);
    assert.strictEqual(got, want,
        `\n  입력: ${JSON.stringify(input)}\n  기대: ${JSON.stringify(want)}\n  실제: ${JSON.stringify(got)}`);
}

// 호출부가 실제로 이 함수를 쓰는가 — 안 쓰면 위 테스트는 무의미하다
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../public/js/features/ai.js', import.meta.url), 'utf8');
assert.ok(/el\.value = toSingleParagraph\(await geminiText\(/.test(src),
    '★공문 다듬기 결과가 toSingleParagraph를 안 거친다 — 후처리가 배선에서 빠졌다');

console.log(`check-doc-polish OK — 단일 문단 강제 · 마침표 보정 (${cases.length}케이스)`);
