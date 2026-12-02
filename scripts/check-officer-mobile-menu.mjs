// 관리단(회장·부회장) 휴대폰 화면에서 나가기·비밀번호 변경·글자 크기로 갈 수 있는가 — QA 12-01 §4
//   390px 에서 메뉴 버튼은 폭 0(숨김)이고 나가기는 화면 밖이라, 두 역할 다 직접 로그아웃할 길이 없었다.
// 실행: node scripts/check-officer-mobile-menu.mjs        (머테이션: --mutate → 실패해야 정상)
// 실제 화면을 로컬 가짜 앱 위에 띄우고 auth.js 의 관리단 분기와 같은 표시를 켠다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    let fails = 0;
    const check = async (name, run) => {
        try { await run(); console.log('PASS ' + name); } catch (e) { fails++; console.error('FAIL ' + name + '\n  ' + e.message.split('\n')[0]); }
    };
    try {
        for (const role of ['president', 'vp']) {
            const app = await openFakeApp(browser);
            const { page } = app;
            await page.setViewportSize({ width: 390, height: 844 });
            await page.evaluate(async ({ role, mutate }) => {
                const { state } = await import('/js/store.js');
                const dom = await import('/js/utils/dom.js');
                state.currentUserRole = role;
                // auth.js 관리단 분기와 같은 표시
                document.getElementById('mainDashboard').toggleAttribute('data-manager-mobile', false);
                document.querySelectorAll('.admin-only').forEach((t) => (t.style.display = 'none'));
                document.querySelectorAll('.officer-only').forEach((t) => (t.style.display = ''));
                if (mutate) document.querySelector('.m-tabbar [data-action="toggleSidebar"]')?.remove();
                dom.changeTab('tabWeek');
            }, { role, mutate: MUTATE });
            const inView = (sel) => page.evaluate((sel) => {
                const el = [...document.querySelectorAll(sel)].find((e) => e.getBoundingClientRect().width > 0);
                if (!el) return false;
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
                    && getComputedStyle(el).visibility !== 'hidden';
            }, sel);
            await check(`${role} 390px — 화면 안에 메뉴 버튼이 있다`, async () => {
                assert.ok(await inView('[data-action="toggleSidebar"]'), '누를 수 있는 메뉴 버튼이 없다');
            });
            await check(`${role} 390px — 메뉴를 열면 나가기·비밀번호 변경·글자 크기가 화면 안에 보인다`, async () => {
                const btn = page.locator('[data-action="toggleSidebar"]').filter({ visible: true }).first();
                await btn.click();
                await page.waitForTimeout(400);   // 서랍 미끄러짐
                for (const sel of ['[data-action="doLogout"]', '[data-action="openPwChange"]', '[data-action="setFontSize"][data-size="large"]']) {
                    assert.ok(await inView(sel), `${sel} 가 화면 밖이다`);
                }
            });
            await app.close();
        }
        // 소장 화면에는 이 버튼이 안 보인다(소장은 자기 화면 머리의 '메뉴'를 쓴다)
        const app = await openFakeApp(browser);
        await app.page.setViewportSize({ width: 390, height: 844 });
        await check('소장 탭바에는 관리단 메뉴 버튼이 없다', async () => {
            const shown = await app.page.evaluate(() => getComputedStyle(document.querySelector('.m-tabbar .officer-only[data-action="toggleSidebar"]')).display);
            assert.equal(shown, 'none');
        });
        await app.close();
    } finally { await browser.close(); }
    console.log(fails ? `★${fails}건 실패` : '전부 통과 (5항목)');
    process.exitCode = fails ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
