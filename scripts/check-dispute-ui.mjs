// 분쟁 도우미 UI 로직 셀프체크 — mdLite(escape→**굵게**→<br>)와 html`` 마커 계약 검증
// 실행: node scripts/check-dispute-ui.mjs
// ★utils/dom.js 가 로드 시점에 document 에 리스너를 건다(2756880, 사진 뷰어 좌우 키·스와이프).
//   Node 엔 document 가 없어 import 에서 죽으므로 addEventListener 만 흉내 낸다 — 검사하는 두 함수는 DOM 을 안 쓴다.
// ponytail: check-today-chips.mjs 와 같은 처리. dom.js 최상위에 다른 DOM 호출이 생기면 여기서 다시 크게 죽는다
//   (조용히 통과하지는 않는다). 그때는 흉내를 늘리지 말고 브라우저에서 돌릴 것.
import assert from 'node:assert';
globalThis.document = { addEventListener() {} };
// 정적 import 는 끌어올려져 위 줄보다 먼저 평가되므로 동적 import 로 불러온다.
const { mdLite, html } = await import('../public/js/utils/dom.js');

assert.equal(mdLite('a**b**c').__html, 'a<b>b</b>c');
assert.equal(mdLite('<script>**x**').__html, '&lt;script&gt;<b>x</b>'); // escape가 먼저
assert.equal(mdLite('1줄\n2줄').__html, '1줄<br>2줄');
assert.equal(mdLite('**미완성').__html, '**미완성'); // 짝 안 맞으면 그대로
assert.equal(mdLite(null).__html, '');
// html`` 안에 mdLite 결과를 꽂아도 재이스케이프되지 않는다 (__html 마커)
assert.equal(html`<i>${mdLite('<b>&')}</i>`.toString(), '<i>&lt;b&gt;&amp;</i>');
// 일반 문자열은 이스케이프된다
assert.equal(html`<i>${'<b>'}</i>`.toString(), '<i>&lt;b&gt;</i>');

console.log('check-dispute-ui OK');
