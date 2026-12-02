// 로그인 화면 입력 — QA 12-01 §7
//   ① '123-456'처럼 받아 적은 코드가 6글자 상한에 잘려 '123-45'가 됐다
//   ② 코드 6자리를 치고 Enter 를 눌러도 아무 일이 없었다
//   ③ 치는 중에 데모 목록이 늦게 도착하면 화면을 다시 그려 입력이 지워졌다
//   ④ Tab 이 계정 카드를 건너뛰었다(키보드로 계정을 못 고른다)
// 실행: node scripts/check-login-input.mjs
// 실제 로그인 화면(login-multi.js)을 로컬 가짜 앱 위에 띄운다. 현장·계정은 예시 값이다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const SITE = { id: 'ex-site', name: '예시 현장', kind: '집합', users: [
    { email: 'staff@example.test', role: '소장', org: '관리사무소', staff: true, av: 'lp-av-teal', avt: '소장' },
    { email: 'pres@example.test', role: '회장', org: '관리단', av: 'lp-av-indigo', avt: '회장' },
] };

async function loginPage(browser, sites) {
    const app = await openFakeApp(browser);
    const { page } = app;
    await page.evaluate((sites) => localStorage.setItem('bd_sites', JSON.stringify(sites)), sites);
    await app.reload();
    await page.evaluate(() => {
        window.__calls = [];
        const real = window.fetch;
        window.fetch = (u, o) => {
            const s = String((u && u.url) || u);
            if (s.includes('resolveSite')) { window.__calls.push(s + ' ' + ((o && o.body) || '')); return Promise.resolve(new Response('{"error":"x"}', { status: 404 })); }
            if (s.includes('listDemoSites')) return new Promise((r) => { window.__demo = (d) => r(new Response(JSON.stringify(d), { status: 200 })); });
            return real(u, o);
        };
        document.getElementById('mainDashboard').style.display = 'none';
        document.getElementById('loginScreen').style.display = 'flex';
    });
    return app;
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    let fails = 0;
    const check = async (name, run) => {
        try { await run(); console.log('PASS ' + name); } catch (e) { fails++; console.error('FAIL ' + name + '\n  ' + e.message.split('\n')[0]); }
    };
    try {
        let app = await loginPage(browser, []);
        let { page } = app;
        await page.evaluate(async () => (await import('/js/features/login-multi.js')).renderLogin());
        await check('① 받아 적은 코드 \'123-456\' 이 잘리지 않는다', async () => {
            await page.locator('#loginCode').click();
            await page.keyboard.type('123-456');
            assert.equal(await page.locator('#loginCode').inputValue(), '123-456');
        });
        await check('② 코드 칸에서 Enter → 현장 불러오기(숫자만 보낸다)', async () => {
            await page.keyboard.press('Enter');
            await page.waitForTimeout(400);
            const calls = await page.evaluate(() => window.__calls);
            assert.ok(calls.length >= 1, 'Enter 를 눌러도 불러오기 요청이 없다');
            assert.ok(calls.some((c) => c.includes('123456')), calls.join(' / '));
        });
        await app.close();

        app = await loginPage(browser, []);
        ({ page } = app);
        await check('③ 치는 중 데모 목록이 늦게 도착해도 코드·커서가 남는다', async () => {
            await page.evaluate(async () => (await import('/js/features/login-multi.js')).initLoginMulti());
            await page.locator('#loginCode').click();
            await page.keyboard.type('4718');
            await page.evaluate(() => window.__demo({ demos: [{ id: 'demo-x', name: '예시 데모', kind: '집합', users: [] }] }));
            await page.waitForTimeout(300);
            assert.equal(await page.locator('#loginCode').inputValue(), '4718', '입력이 지워졌다');
            await page.keyboard.type('29');
            assert.equal(await page.locator('#loginCode').inputValue(), '471829', '포커스·커서가 돌아오지 않았다');
        });
        await app.close();

        app = await loginPage(browser, [SITE]);
        ({ page } = app);
        await check('④ Tab 으로 계정 카드에 가고 Enter 로 고른다', async () => {
            await page.evaluate(async () => (await import('/js/features/login-multi.js')).renderLogin());
            const first = page.locator('.lp-card').first();
            await first.focus();
            await page.keyboard.press('Tab');
            assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('lp-card')), true, 'Tab 이 두 번째 카드로 가지 않는다');
            await page.keyboard.press('Enter');
            await page.waitForTimeout(200);
            assert.ok(await page.locator('.lp-card').nth(1).evaluate((el) => el.classList.contains('selected')), 'Enter 로 카드가 골라지지 않는다');
        });
        await app.close();
        app = await loginPage(browser, []);
        ({ page } = app);
        for (const w of [390, 320]) {
            await check(`⑤ ${w}px 로그인 화면에 개인정보 처리방침 링크가 보인다(QA 12-01 §7)`, async () => {
                await page.setViewportSize({ width: w, height: 760 });
                const link = page.locator('#loginScreen a[href="/privacy.html"]');
                assert.ok(await link.isVisible(), '링크가 숨어 있다');
                const box = await link.boundingBox();
                assert.ok(box && box.width > 0 && box.x >= 0 && box.x + box.width <= w, '링크가 화면 밖이다: ' + JSON.stringify(box));
            });
        }
        await app.close();
    } finally { await browser.close(); }
    console.log(fails ? `★${fails}건 실패` : '전부 통과 (6항목)');
    process.exitCode = fails ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
