// CSS 색 토큰 규칙 — 실행: node scripts/check-css-tokens.mjs
//
// 왜 필요한가: 테두리 회색이 화면마다 조금씩 달랐다. #E5E8EB · #E2E8F0 · #E9ECF0 · #E1E5EC …
//   사람 눈으로는 구별이 안 되지만 카드 두 장을 나란히 놓으면 "뭔가 안 맞는다"만 남는다.
//   2026-08-19에 16종 90곳을 세 변수로 접었는데, 규칙이 없으면 다음 화면을 만들 때 또 흩어진다.
//
// 규칙: **이미 토큰이 있는 색과 거의 같은 생색을 새로 쓰지 말 것.**
//   토큰 값과의 거리가 TOL 이내면 그 토큰을 쓰라고 막는다. 뚜렷이 다른 색은 건드리지 않는다.
//   (:root 선언부는 토큰 자체를 정의하는 곳이라 검사에서 제외)
//
// ponytail: 색 팔레트를 새로 설계하지 않는다. 이미 있는 변수를 지키게만 한다.
//   ★천장: RGB 거리라 사람 눈의 민감도와 정확히 같지는 않다. 오탐이 잦아지면 TOL을 줄일 것.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const TOL = 8;                        // 채널당 최대 차이. 이보다 가까우면 "같은 색"으로 본다
// ★검사 대상은 **밝은 중성 회색**뿐이다. 테두리·면에 쓰이는 그 구간에서만 사람 눈이
//   차이를 못 느끼고, 그래서 값이 조용히 불어난다. 채도 있는 색(#EF4444 vs #E5484D)은
//   숫자가 가까워도 눈에는 다르게 보이므로 건드리지 않는다 — 처음에 다 잡았다가 183곳이
//   나와 규칙이 쓸모없어졌다. 채도 10 초과는 색조가 있는 것이라 제외한다
//   (#FEF2F2 은 빨강 틴트, #F2F6FD 는 파랑 틴트 — 회색이 아니다).
//   ★너무 조이면 토큰 자신이 빠진다 — 채도 6으로 뒀더니 --border(#E5E8EE, 채도 9)가
//     기준에서 제외돼 규칙이 헐거워졌다(뮤테이션 #E4E7EC 를 놓쳤다).
const isNeutralLight = (c) => Math.min(...c) >= 200 && Math.max(...c) - Math.min(...c) <= 10;

const rootEnd = css.indexOf('}', css.indexOf(':root'));
const rootBlock = css.slice(0, rootEnd);
const body = css.slice(rootEnd);

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= TOL);

// :root 에 선언된 hex 토큰만 기준으로 삼는다
const tokens = [...rootBlock.matchAll(/(--[\w-]+):\s*(#[0-9A-Fa-f]{6})\b/g)]
    .map((m) => ({ name: m[1], hex: m[2].toUpperCase(), rgb: rgb(m[2].toUpperCase()) }));
assert.ok(tokens.length >= 4, ':root 에서 색 토큰을 못 찾았다 — 선언부 형식이 바뀌었나?');

// ★쓰인 횟수로 '실수'와 '의도'를 가른다.
//   한두 곳에만 있는 색이 토큰과 거의 같으면 그때그때 찍은 값이다(= 흩어짐의 씨앗).
//   여러 곳에 반복해 쓰인 색은 의도된 단계일 수 있다 — 칩 배경(#F1F5F9)은 페이지 배경보다
//   아주 조금 진해야 보인다. 그런 것까지 막으면 규칙이 못 쓰게 된다.
// 흰색은 카드 면으로 쓰는 뚜렷한 색이라 언제나 예외.
const USES = new Map();
for (const m of body.matchAll(/#[0-9A-Fa-f]{6}\b/g)) {
    const h = m[0].toUpperCase();
    USES.set(h, (USES.get(h) || 0) + 1);
}
const MANY = 3;   // 이만큼 이상 쓰였으면 의도로 본다

const offenders = [];
for (const m of body.matchAll(/#[0-9A-Fa-f]{6}\b/g)) {
    const hex = m[0].toUpperCase();
    if (hex === '#FFFFFF') continue;
    if ((USES.get(hex) || 0) >= MANY) continue;
    const c = rgb(hex);
    if (!isNeutralLight(c)) continue;
    const hit = tokens.find((t) => t.hex !== hex && isNeutralLight(t.rgb) && near(c, t.rgb));
    if (hit) {
        const line = body.slice(0, m.index).split('\n').length + rootBlock.split('\n').length - 1;
        offenders.push(`${hex} (약 ${line}행) → var(${hit.name}) 를 쓸 것 [${hit.hex}]`);
    }
}
// ★세 검사(색·반경·글자)는 다 돌고 실패를 한꺼번에 보고한다. 예전엔 검사마다 assert 로
//   멈춰서, 색 1곳이 빨간 동안(2026-08-28~11-02) 뒤의 반경·글자 검사는 아예 돌지 않았다.
//   그 두 달 사이 반경 24곳·글자 16곳이 아무도 모르게 쌓였다.
const fails = [];
if (offenders.length) fails.push(
    `★토큰과 거의 같은 생색이 ${offenders.length}곳 있다. 눈에 안 보이는 차이가 화면을 어긋나 보이게 한다:\n  `
    + [...new Set(offenders)].join('\n  '));

// ── 이름 붙은 예외 (반경·글자만) ─────────────────────────────
// 시안이 일부러 크게·둥글게 잡은 구간은 반경·글자 검사에서 뺀다. styles.css 에서
//   /* css-tokens:예외 시작 — <이름>: <이유> */ … /* css-tokens:예외 끝 */
// 로 감싼다. ★색 검사는 빼지 않는다 — 예외 사유가 크기·모양이지 색이 아니다.
// ★구간 이름은 OK 줄에 찍힌다. 예외가 조용히 늘어나지 않게 하려는 것이다.
const EXEMPT = [...body.matchAll(/\/\* css-tokens:예외 시작 — ([^:*]+)[\s\S]*?\/\* css-tokens:예외 끝 \*\//g)]
    .map((m) => ({ name: m[1].trim(), from: m.index, to: m.index + m[0].length }));
const exempt = (i) => EXEMPT.some((e) => i >= e.from && i < e.to);
let exemptHits = 0;
const notExempt = (m) => (exempt(m.index) ? (exemptHits++, false) : true);

// ── 모서리 반경 ──────────────────────────────────────────────
// 8·10·12·6·14·9·16·5px … 28가지가 흩어져 있었다. 색과 같은 문제다 — 카드마다 1~2px씩
// 다르면 개별로는 못 알아채지만 나란히 놓으면 "안 맞는다"만 남는다.
// 네 단계(pill 5 · input 6 · card 10 · lg = card — 2026-11-03 값. 기준은 DESIGN.md '토큰과 단계')로 접었고,
// 그 구간의 생px 을 다시 못 쓰게 막는다.
// ★원(50%)·알약(999px)·0·다중값·특수 큰 값(19px+)은 뜻이 분명해 건드리지 않는다.
//   17·18px 은 막는다 — 3~16 만 보던 때 보수 이력 확인 칸 18px 이 그 틈으로 남았다(11-03).
const RADIUS_STEPS = ['pill', 'input', 'card', 'lg'];
for (const n of RADIUS_STEPS) {
    assert.ok(new RegExp(`--ds-radius-${n}:`).test(rootBlock), `--ds-radius-${n} 토큰이 없다`);
}
const rawRadii = [...body.matchAll(/border-radius:\s*(\d+)px\s*;/g)]
    .filter((m) => !(Number(m[1]) >= 3 && Number(m[1]) <= 18) || notExempt(m))
    .map((m) => ({ px: Number(m[1]), at: body.slice(0, m.index).split('\n').length + rootBlock.split('\n').length - 1 }))
    .filter((r) => r.px >= 3 && r.px <= 18);
if (rawRadii.length) fails.push(
    `★단계로 접은 구간(3~18px)에 생px 반경이 ${rawRadii.length}곳 있다. var(--ds-radius-…) 를 쓸 것:\n  `
    + rawRadii.map((r) => `${r.px}px (약 ${r.at}행)`).join('\n  '));

// ── 글자 크기 ────────────────────────────────────────────────
// 9.5·10·10.5·11·11.5·12.5·13.5·14.5·15.5·16.5·17px … 본문 구간에만 17가지가 흩어져 있었다.
// 반 px 차이는 개별로는 안 보이지만 화면 전체로는 "정돈이 안 됐다"만 남는다.
// 여섯 단계(12·13·14·15·16·18)로 접었고, 그 구간의 다른 값을 다시 못 쓰게 막는다.
// ★작은 쪽은 12px이 바닥이다 — 실사용자가 5060이라 11px 이하는 읽는 데 힘이 든다.
//   (디자인 검토 25번 "작은 글자 + 넓은 빈 공간 → 큰 글자" 지적)
// ★19px 이상은 안 본다 — 로그인 아트와 인쇄되는 표준일지 제목(.stdlog-title, letter-spacing
//   .5em로 서식이 맞춰져 있다)이 섞여 있어, 나란히 놓일 일이 없는 한 번씩 쓰는 값들이다.
const FS_STEPS = [12, 13, 14, 15, 16, 18];
const strayFs = [...body.matchAll(/font-size:\s*([\d.]+)px/g)]
    .filter((m) => !(Number(m[1]) < 19 && !FS_STEPS.includes(Number(m[1]))) || notExempt(m))
    .map((m) => ({ px: Number(m[1]), at: body.slice(0, m.index).split('\n').length + rootBlock.split('\n').length - 1 }))
    .filter((f) => f.px < 19 && !FS_STEPS.includes(f.px));
if (strayFs.length) fails.push(
    `★본문 글자 크기가 여섯 단계(${FS_STEPS.join('·')}px)를 벗어난 곳이 ${strayFs.length}곳 있다:\n  `
    + strayFs.map((f) => `${f.px}px (약 ${f.at}행)`).join('\n  '));

if (fails.length) {
    console.error(`check-css-tokens 실패 — 검사 3개 중 ${fails.length}개:\n\n${fails.join('\n\n')}`);
    process.exitCode = 1;   // process.exit() 금지(운영 가이드 §8-4) — 자연 종료로 끝낸다
} else {
    console.log(`check-css-tokens OK — 토큰 ${tokens.length}개 기준, 중복 생색 0곳 · 반경 4단계 · 본문 글자 ${FS_STEPS.length}단계`
        + (EXEMPT.length ? ` · 예외 구간 ${EXEMPT.length}곳(${EXEMPT.map((e) => e.name).join(', ')}) — 반경·글자 ${exemptHits}곳 제외` : ''));
}
