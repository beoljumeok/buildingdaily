// 글자 크기 기본값 점검 — 실행: node scripts/check-fontsize-default.mjs   (로컬 서버 5599 필요)
//
// 지키는 것 둘:
//   ① 아무것도 안 고른 사람에게 큰 글씨가 기본이다. 실사용자는 50~60대인데, 예전 기본값
//      normal 은 실효 본문 15px 이었고 사이드바 맨 아래 '가 가 가' 를 직접 찾아 눌러야 커졌다.
//      찾지 못하면 평생 작은 글씨다.
//   ② head 인라인 스크립트와 main.js 의 기본값이 **같다**. 다르면 화면은 커져 있는데
//      '가 가 가' 활성 표시가 엉뚱한 칸에 붙어, 소장이 "지금 어느 크기지?"를 알 수 없다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { bootApp } from './lib/boot-fake-app.mjs';

const ROOT = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');

// ── ① 두 기본값이 같은가 (원본에서) ─────────────────────────────────
const head = (read('public/index.html').match(/danjion_font_size'\) \|\| '(\w+)'/) || [])[1];
const main = (read('public/js/main.js').match(/danjion_font_size'\) \|\| '(\w+)'/) || [])[1];
assert.ok(head, 'index.html 의 글자 크기 기본값을 못 읽었다');
assert.ok(main, 'main.js 의 글자 크기 기본값을 못 읽었다');
assert.strictEqual(head, main,
    `기본값이 갈렸다 — index.html '${head}' vs main.js '${main}'.\n`
    + "  화면은 커져 있는데 '가 가 가' 활성 표시가 엉뚱한 칸에 붙는다.");
assert.notStrictEqual(head, 'normal',
    '기본값이 normal 이다 — 실효 본문 15px. 실사용자가 5060대라 큰 쪽이 기본이어야 한다\n'
    + "  (사이드바 '가 가 가' 를 직접 찾아 누르는 사람은 드물다).");

// ── ② 실제로 큰 글씨로 뜨는가 (빈 localStorage 로) ───────────────────
const browser = await chromium.launch({ channel: 'msedge' });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await page.goto('http://localhost:5599', { waitUntil: 'networkidle' });
await page.evaluate(() => { try { localStorage.removeItem('danjion_font_size'); } catch (e) {} });
await page.reload({ waitUntil: 'networkidle' });
await bootApp(page);
await page.waitForTimeout(500);

const r = await page.evaluate(() => {
    const mc = document.querySelector('.main-content');
    const on = [...document.querySelectorAll('.sb-fs-btn')].filter((b) => b.classList.contains('active'));
    return {
        판정: document.documentElement.dataset.fontsize || 'normal',
        줌: getComputedStyle(mc).zoom,
        활성버튼: on.length === 1 ? on[0].dataset.size : `(${on.length}개)`,
        // 줌과 높이 보정은 한 쌍이다(§4.12) — 배율만 바꾸면 하단이 잘려 스크롤로도 못 간다
        높이: getComputedStyle(mc).height,
        가로넘침: mc.scrollWidth - mc.clientWidth,
    };
});
await browser.close();

assert.notStrictEqual(r.판정, 'normal', '아무 설정 없이 열었는데 기본이 normal 로 떴다');
assert.strictEqual(r.활성버튼, r.판정,
    `'가 가 가' 활성 표시(${r.활성버튼})가 실제 크기(${r.판정})와 안 맞는다`);
assert.ok(parseFloat(r.줌) > 1, `줌이 안 걸렸다 — ${r.줌}`);
assert.ok(/calc/.test(r.높이) || parseFloat(r.높이) > 0,
    '줌만 걸고 높이 보정이 없다 — 하단이 잘려 스크롤로도 도달 못 한다(§4.12)');
assert.strictEqual(r.가로넘침, 0, `줌 때문에 가로 넘침이 생겼다 — ${r.가로넘침}px`);

console.log(`check-fontsize-default OK — 기본 '${r.판정}'(줌 ${r.줌}) · 버튼 표시 일치 · 가로 넘침 0`);
