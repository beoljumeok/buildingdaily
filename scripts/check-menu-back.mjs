// 실제 메뉴 클릭과 Edge 방문 기록을 검증한다. --before는 수정 전 재현용이다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const before = process.argv.includes('--before');
const browser = await chromium.launch({ channel: 'msedge' });
let app;
try {
    app = await openFakeApp(browser);
    const { page } = app;
    const appUrl = page.url();
    const previousUrl = 'http://previous-page.invalid/';
    await page.route(previousUrl, route => route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<a href="' + appUrl + '">건물데일리 열기</a>',
    }));
    await page.goto(previousUrl);
    await page.getByRole('link', { name: '건물데일리 열기' }).click();
    await app.reload();
    const show = tab => page.locator('#' + tab + '.active').waitFor({ state: 'visible', timeout: 8000 });
    const click = (tab, nav = '#sidebar') => page.locator(nav + ' [data-tab="' + tab + '"]').click();
    const back = () => page.goBack({ waitUntil: 'domcontentloaded', timeout: 10000 });

    await show('tabToday');
    await click('tab2');
    await show('tab2');
    await click('tab6');
    await show('tab6');
    await click('tab6');
    await back();
    if (before) {
        assert.equal(page.url(), previousUrl);
        console.log('REPRO 오늘 적기 → 업무 기록 → 문서·결재 → 뒤로 → 이전 사이트');
    } else {
        assert.equal(page.url(), appUrl);
        await show('tab2');
        await back();
        await show('tabToday');
        assert.equal(page.url(), appUrl);
        await back();
        assert.equal(page.url(), previousUrl);
        console.log('PASS 오늘 적기 → 업무 기록 → 문서·결재 → 뒤로 2회로 역순 복귀. 최초 메뉴 뒤로는 이전 사이트');

        await page.getByRole('link', { name: '건물데일리 열기' }).click();
        await app.reload();
        await click('tab2');
        await click('tab6');
        await back();
        await show('tab2');
        await page.goForward({ waitUntil: 'domcontentloaded', timeout: 10000 });
        await show('tab6');
        console.log('PASS 앞으로가기로 문서·결재 다시 열기');

        await page.setViewportSize({ width: 390, height: 844 });
        await click('tabToday', '.m-tabbar');
        await page.locator('#tdmPillText').click();
        await page.locator('#todayInput').fill('복도 조명 확인');
        await back();
        await page.locator('#tabToday.active[data-mscreen="home"]').waitFor({ state: 'visible' });
        assert.equal((await page.locator('#tdmPillText').textContent()).trim(), '이어서 쓰기');   // 쓰던 글이 있으면 단추가 이렇게 바뀐다
        await page.locator('#tdmPillText').click();
        assert.equal(await page.locator('#todayInput').inputValue(), '복도 조명 확인');
        await page.locator('[data-action="closeTodayWrite"]').click();
        await click('tab2', '.m-tabbar');
        await back();
        await show('tabToday');
        await back();
        await show('tab6');
        assert.equal(page.url(), appUrl);
        console.log('PASS 모바일 작성 중 뒤로는 입력을 보존하고 오늘 화면 복귀. 앱 닫기 후 탭 이동도 한 칸씩 복귀');

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate(async () => {
            const { state } = await import('/js/store.js');
            const { onHqEnter } = await import('/js/features/hq.js');
            document.getElementById('mainDashboard').style.display = 'none';
            document.getElementById('hqScreen').style.display = 'flex';
            state.currentUserRole = 'hq';
            state.hqDemo = true;
            await onHqEnter();
        });
        const hqMenu = menu => page.getByRole('navigation', { name: '본사 메뉴' }).locator('[data-hqtab="' + menu + '"]');
        const showHq = menu => hqMenu(menu).and(page.locator('[aria-current="page"]')).waitFor({ state: 'visible' });
        await showHq('overview');
        await hqMenu('complaint').click();
        await showHq('complaint');
        await hqMenu('log').click();
        await showHq('log');
        await back();
        await showHq('complaint');
        await back();
        await showHq('overview');
        await back();
        await showHq('overview');
        assert.equal(await page.locator('#mainDashboard').isVisible(), false);
        assert.equal(page.url(), appUrl);
        console.log('PASS 본사 종합 현황 → 민원 → 업무일지 → 뒤로 2회로 복귀. 이전 역할의 메뉴 기록은 열리지 않음');
    }
} finally {
    await app?.close();
    await browser.close();
}
