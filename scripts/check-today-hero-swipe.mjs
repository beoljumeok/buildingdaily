// 휴대폰 '오늘' 홈 첫 칸(.tdm-c-hero) 쓸어 넘기기 — 2026-12-15 V3 후속
//
//   node scripts/check-today-hero-swipe.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-today-hero-swipe.mjs --mutate   가드를 하나씩 되돌린 사본 — 겨냥한 검사가 빨개져야 exit 0
//
// 지키는 것:
//   H1 ui-v2 현장에서 가로로 쓸면 두 번째 장으로 넘어간다(기능이 살아 있다)
//   H2 ★대각선(세로가 더 큰) 움직임은 스크롤이다 — 넘기면 적기 단추가 있는 장이 사라진다
//   H3 ★ui-v2 가 아닌 현장은 넘기지 않는다 — 두 번째 장·점 단추가 CSS 로 숨어 있어 돌아올 길이 없다
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
// [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사]
const MUTS = [
    ['세로 비교 빼기', 'today.js', ' || Math.abs(dx) <= Math.abs(dy)) return;', ') return;', 'H2'],
    ["ui-v2 가드 빼기", 'today.js', "if (!document.body.classList.contains('ui-v2')) return;", '', 'H3'],
];

// 가짜 터치 — 핸들러는 touches/changedTouches 의 clientX·Y 만 읽는다
async function swipe(page, uiV2, dx, dy) {
    return page.evaluate(({ uiV2, dx, dy }) => {
        document.body.classList.toggle('ui-v2', uiV2);
        const hero = document.querySelector('#tabToday .tdm-c-hero');
        if (!hero) return 'hero 없음';
        // 매번 첫 장에서 시작
        document.querySelector('#tabToday .tdm-c-dot[data-slide="0"]')?.click();
        const fire = (type, key, x, y) => {
            const ev = new Event(type, { bubbles: true });
            Object.defineProperty(ev, key, { value: [{ clientX: x, clientY: y }] });
            hero.dispatchEvent(ev);
        };
        fire('touchstart', 'touches', 200, 300);
        fire('touchend', 'changedTouches', 200 + dx, 300 + dy);
        return hero.dataset.cslide;
    }, { uiV2, dx, dy });
}

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && [mut[1], mut[2], mut[3]]);
    try {
        await app.page.setViewportSize({ width: 390, height: 844 });
        await app.page.waitForTimeout(300);
        const h1 = await swipe(app.page, true, -100, 5);
        const h2 = await swipe(app.page, true, -60, 120);
        const h3 = await swipe(app.page, false, -100, 5);
        const pe = app.errs.filter((e) => !/401/.test(e));
        return {
            hit: app.hit(),
            checks: [
                ['H1 ui-v2 가로 쓸기 → 두 번째 장', h1 === '1', h1],
                ['H2 대각선(세로 우세)은 넘기지 않음', h2 === '0', h2],
                ['H3 ui-v2 아닌 현장은 넘기지 않음', h3 === '0', h3],
                ['페이지 예외 0', pe.length === 0, pe],
            ],
        };
    } finally {
        await app.close().catch(() => {});
    }
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!MUTATE) {
            const { checks } = await run(browser, null);
            const bad = checks.filter(([, ok]) => !ok).length;
            for (const [name, ok, d] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  → ' + JSON.stringify(d)}`);
            console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${checks.length}항목)`);
            process.exitCode = bad ? 1 : 0;
            return;
        }
        let missed = 0;
        for (const mut of MUTS) {
            const { checks, hit } = await run(browser, mut);
            const red = checks.some(([name, ok]) => name.startsWith(mut[4] + ' ') && !ok);
            const ok = hit && red;
            if (!ok) missed++;
            console.log(`${ok ? '잡힘' : '★놓침'}  ${mut[0]}${hit ? '' : ' — 되돌릴 글자를 못 찾음'}`);
        }
        console.log(`\n  ${missed ? '★' + missed + '개 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
    }
}
main();
