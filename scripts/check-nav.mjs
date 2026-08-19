// 탭 이동 배선 체크 — 실행: node scripts/check-nav.mjs
//
// 왜 필요한가: 사이드바 클래스가 .nav-item → .sb6-item 으로 바뀌었는데, 호출부 여덟 곳이
//   `document.querySelector('.nav-item[data-tab="…"]')` 를 그대로 들고 있었다. 전부 null이 됐다.
//   대부분은 "사이드바 강조가 안 되는" 정도로 끝나 아무도 못 알아챘지만,
//   if(navItem) 가드를 걸어 둔 민원 수정은 **탭 전환 자체가 죽어** 눌러도 아무 일이 없었다.
//   폼은 뒤에서 채워지니 콘솔 에러도 안 났다 — 조용히 죽는 종류라 검사가 필요하다.
//
// ponytail: DOM 없이 소스 계약만 본다. 실제 클릭 왕복은 로그인이 필요해 자동화하지 않는다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { readdirSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const html = read('public/index.html');
const dom = read('public/js/utils/dom.js');

// ① 사이드바가 실제로 쓰는 클래스가 무엇인지 확인 — 이게 바뀌면 아래 규칙도 바뀌어야 한다
assert.ok(/class="[^"]*sb6-item/.test(html), 'index.html에 .sb6-item 사이드바가 없다 — 마크업이 또 바뀌었나?');
const hasNavItem = /class="[^"]*\bnav-item\b/.test(html);

// ② changeTab이 el 없이도 스스로 사이드바 항목을 찾아야 한다
assert.ok(/if \(!el\) el = document\.querySelector\(/.test(dom),
    '★changeTab이 el을 스스로 찾지 않는다 — 호출부마다 셀렉터를 적으면 클래스명이 바뀔 때 또 무더기로 죽는다');
assert.ok(/sb6-item\[data-tab=/.test(dom), 'changeTab의 셀렉터에 .sb6-item이 없다');

// ③ ★HTML에 없는 클래스로 사이드바를 찾는 코드가 남아 있으면 안 된다
const files = readdirSync(new URL('../public/js/features/', import.meta.url)).filter(f => f.endsWith('.js'));
for (const f of ['utils/dom.js', 'main.js', ...files.map(x => 'features/' + x)]) {
    const src = read('public/js/' + f);
    // .nav-item 을 쓰더라도 .sb6-item 을 함께 보는 형태(폴백)는 허용한다
    const bad = [...src.matchAll(/document\.querySelector\(([`'"])([^`'"]*\.nav-item\[[^`'"]*)\1\)/g)]
        .filter(m => !m[2].includes('sb6-item'));
    assert.strictEqual(bad.length, 0,
        `★${f} 이 .sb6-item 없이 .nav-item 만 찾는다(HTML에 ${hasNavItem ? '있긴 하다' : '없다'}) — 항상 null이 된다:\n  ` +
        bad.map(m => m[0]).join('\n  '));
}

// ④ 민원 수정이 탭 전환을 실제로 하는가 — 이번에 죽어 있던 그 경로
const comp = read('public/js/features/complaints.js');
assert.ok(/^[ \t]*changeTab\('tab2'\);/m.test(comp),
    "★editComplaint가 tab2로 전환하지 않는다 — 폼만 채우고 화면은 그대로라 '수정이 안 먹는다'가 된다");
assert.ok(!/if \(navItem\) changeTab/.test(comp),
    '★탭 전환이 다시 조건부가 됐다. 셀렉터가 null이면 통째로 죽는 그 구조다');

console.log(`check-nav OK — changeTab 자체 탐색 · 죽은 .nav-item 셀렉터 0 · 민원 수정 전환 (${files.length + 2}개 파일)`);
