// 분쟁 도우미 UI 로직 셀프체크 — mdLite(escape→**굵게**→<br>)와 html`` 마커 계약 검증
// 실행: node scripts/check-dispute-ui.mjs
import assert from 'node:assert';
import { mdLite, html } from '../public/js/utils/dom.js';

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
