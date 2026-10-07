// 공문·회의 안건 프롬프트의 안전 절이 살아 있는지 — 실행: node scripts/check-ai-prompt-guards.mjs
//
// 왜: 2026-08-26 실측으로 절을 두(세) 개 넣었다. 이 절들은 **한 쌍으로 움직인다** —
//     하나만 빼면 조용히 나빠지는데, 화면에서는 안 보인다.
//       · '금액·수량 보존'만 있고 '지어내지 말 것'이 없으면 → 막연한 표현을 구체 숫자로 메운다
//         (실측: '다음주 화요일' → '2024년 5월 21일', 12회 중 2회)
//       · '마크다운 금지'가 없으면 → 회의록에 별표가 글자로 인쇄된다(배포본이 22/24 오염이었다)
//       · quality:'high' 가 되살아나면 → 9배 느려지고 503 위험이 돌아온다
//
// 이 검사는 모델을 부르지 않는다(무료·즉시). 실제 품질은 scripts/compare-ai-quality.mjs 로 잰다.
import { readFileSync } from 'node:fs';

const fail = [];
const ok = (c, m) => { console.log((c ? '  OK   ' : '  FAIL ') + m); if (!c) fail.push(m); };

const ai = readFileSync('public/js/features/ai.js', 'utf8');
const meet = readFileSync('public/js/features/meetings.js', 'utf8');
const fn = readFileSync('functions/gemini.js', 'utf8');

// ★"quality:'high' 를 뗐다" 같은 **주석**이 코드로 오인된다(첫 판에서 실제로 났다).
//   '무엇이 없다'를 볼 때는 반드시 주석을 걷고 볼 것 — 안 그러면 설명을 적을수록 검사가 실패한다.
//   ★그리고 이 저장소는 CRLF 다 — split('\n') 로 자르면 줄 끝에 \r 이 남고,
//     JS 정규식에서 \r 은 줄 종결자라 /\/\/.*$/ 의 $ 가 안 붙는다(주석이 안 걷힌다).
//     split(/\r?\n/) 로 잘라야 한다. 운영 가이드 §8-9 의 그 함정이다.
const codeOnly = (src) => src.split(/\r?\n/)
    .map((l) => l.replace(/\/\/.*$/, ''))
    .filter((l) => !/^\s*\*/.test(l))
    .join('\n');
const aiCode = codeOnly(ai);
const meetCode = codeOnly(meet);

console.log('\n══════ AI 프롬프트 안전 절 ══════\n');

console.log('[공문 다듬기 · ai.js]');
ok(/원본에 있는 금액·수량은 결과에도 반드시 남길 것/.test(ai),
    '사실 보존 절이 있다 — 없으면 금액을 흘린다(320만원, 5회 중 4회)');
ok(/원본에 없는 날짜·금액·수치를 새로 지어내지 말 것/.test(ai),
    '★지어내기 금지 절이 있다 — 보존 절과 한 쌍이다. 이것만 빠지면 날짜를 창작한다');
ok(!/금액·수량·날짜·업체 수는 결과에도 반드시 남길 것/.test(ai),
    "보존 목록에 '날짜'를 넣지 않았다 — 넣으면 막연한 날짜를 구체 날짜로 메운다(반례 실측됨)");
ok(!/quality:\s*'high'/.test(aiCode),
    "quality:'high' 를 쓰지 않는다 — 되살리면 중앙 1.2초 → 11.4초, 503 위험 복귀");

console.log('\n[회의 안건 · meetings.js]');
const sys = (meet.match(/const systemPrompt = `([\s\S]*?)`;\r?\n/) || [])[1] || '';
ok(!!sys, 'systemPrompt 블록을 찾을 수 있다(검사·비교 스크립트가 여기서 잘라 쓴다)');
ok(/지어내지 말 것/.test(sys), '지어내기 금지 절이 있다');
ok(/마크다운 기호는 쓰지 말고/.test(sys),
    '★마크다운 금지 절이 있다 — 없으면 별표가 회의록에 글자로 인쇄된다(formatIndent 가 변환 안 함)');
ok(!/quality:\s*'high'/.test(meetCode),
    "quality:'high' 를 쓰지 않는다 — 되살리면 마크다운 오염 22/24 로 복귀");

console.log('\n[공고문 다듬기 · notice.js] (2-30)');
// 공고문은 승강기·게시판에 그대로 붙는다 — 지어낸 날짜·별표가 그대로 인쇄된다
const notice = readFileSync('public/js/features/notice.js', 'utf8');
const np = (notice.match(/export function noticePrompt\(what, asks\) \{\r?\n\s*return `([\s\S]*?)`;\r?\n/) || [])[1] || '';
ok(!!np, 'noticePrompt 블록을 찾을 수 있다');
ok(/원본에 있는 금액·수량은 결과에도 반드시 남길 것/.test(np), '사실 보존 절이 있다');
ok(/원본에 없는 날짜·금액·수치를 새로 지어내지 말 것/.test(np), '★지어내기 금지 절이 있다 — 보존 절과 한 쌍(공고문은 날짜가 전부다)');
ok(!/금액·수량·날짜/.test(np), "보존 목록에 '날짜'를 넣지 않았다");
ok(/마크다운 기호는 쓰지 말 것/.test(np), '마크다운 금지 절이 있다 — 인쇄물에 별표가 글자로 찍힌다');
ok(!/quality:\s*'high'/.test(codeOnly(notice)), "quality:'high' 를 쓰지 않는다");

console.log('\n[한 쌍으로 움직이는 값]');
// formatIndent 가 마크다운을 렌더하게 바뀌면 위 '마크다운 금지' 절은 필요 없어진다.
// 그 전에는 반드시 짝이 맞아야 한다 — 한쪽만 바뀌면 조용히 어긋난다.
const text = readFileSync('public/js/utils/text.js', 'utf8');
const fi = text.slice(text.indexOf('function formatIndent'));
const rendersMd = /\*\*|<strong>|<b>/.test(fi.slice(0, fi.indexOf('\n}')));
ok(!rendersMd || !/마크다운 기호는 쓰지 말고/.test(sys),
    `formatIndent 의 마크다운 변환 여부(${rendersMd}) ↔ 프롬프트의 마크다운 금지 절이 어긋나지 않는다`);

console.log('\n[서버 모델 핀]');
ok(/const MODEL = "gemini-3\.1-flash-lite"/.test(fn),
    '기본 모델이 gemini-3.1-flash-lite 로 고정돼 있다(GA 핀 — preview 금지, §4.11)');
ok(/const MODEL_HIGH = "/.test(fn),
    'MODEL_HIGH 정의는 남아 있다 — 교차 재시도가 쓴다(클라이언트가 quality 를 안 보낼 뿐)');

console.log(fail.length ? `\n  ✗ ${fail.length}건 실패\n` : '\n  ✓ 전부 통과\n');
process.exit(fail.length ? 1 : 0);
