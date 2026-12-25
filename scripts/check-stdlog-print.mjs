// 옛 일지를 실제 메뉴에서 열고 여섯 구역, 날짜 전환, 단일·기간 A4 인쇄를 확인한다.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const out = process.argv[2] || 'scratch/stdlog-print-check';
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge' });
let app;
try {
    app = await openFakeApp(browser);
    const page = app.page;
    await page.context().addInitScript(() => { window.print = () => {}; });   // 진짜 인쇄가 열려 있으면 아래 popup.pdf() 가 'already being printed' 로 멈춘다
    const dates = await page.evaluate(async () => {
        const { state } = await import('/js/store.js');
        const day = offset => {
            const d = new Date(window.__T + 'T12:00:00');
            d.setDate(d.getDate() + offset);
            return d.toLocaleDateString('sv-SE');
        };
        window.__rows('workLogs').push({ _id: 'legacy', date: day(-2),
            content: '회장님이 배수로 점검을 지시하셨음\n관리단에 작업 결과 보고',
            photos: ['fixture-photo'], directive: '수기로 남긴 전달 사항',
            inspection: [{ facility: '급배수', status: '정상' }, { facility: '냉난방', status: '이상', note: '송풍기 소음' }] },
        { _id: 'today', date: day(0), content: '오늘만 있는 업무' });
        state.complaintsData = [{ date: day(-2), subjectMain: '예시호', content: '옛 민원 본문', status: '완료' }];
        state.todaySafety = [{ date: day(2), name: '예시 소방점검' }];
        return { old: day(-2), today: day(0) };
    });
    const ready = async date => page.waitForFunction(async expected => {
        const { state } = await import('/js/store.js');
        return state.stdlogDate === expected && !state.stdlogLoading && !state.stdlogLoadFailed;
    }, date);
    await page.locator('[data-tab="tabStdLog"]:visible').first().click();
    await ready(dates.today);
    await page.locator('#stdlogDirective').fill('오늘 수기 지시');
    await page.locator('#stdlogDirective').press('Tab');
    await page.waitForFunction(() => window.__doc(window.__T).directive === '오늘 수기 지시');
    await page.locator('#stdlogJump').fill(dates.old);
    await ready(dates.old);
    const evidence = await page.locator('.stdlog-doc').innerText();
    const visible = async (id, word) => assert.ok((await page.locator('#' + id).innerText()).includes(word), id + ' / ' + word);
    await visible('stdlogWork', '관리단에 작업 결과 보고');
    await visible('stdlogComp', '옛 민원 본문');
    await visible('stdlogDirectiveAuto', '배수로 점검을 지시');
    assert.ok(!(await page.locator('#stdlogDirectiveAuto').innerText()).includes('작업 결과 보고'));
    assert.equal(await page.locator('#stdlogDirective').inputValue(), '수기로 남긴 전달 사항');
    assert.equal(await page.locator('#stdlogDirective').evaluate(el => el.readOnly), true);
    await visible('stdlogNote', '송풍기 소음');
    await visible('stdlogPlan', '예시 소방점검');
    await visible('stdlogEvidence', '사진 1장');
    assert.equal(await page.locator('.stdlog-sec').count(), 6);
    assert.ok(!evidence.includes('오늘만 있는 업무'));
    const machine = await page.locator('#stdlogInsp .stdlog-tr').filter({ hasText: '기계설비' }).innerText();
    assert.ok(machine.includes('송풍기 소음') && !machine.includes('이상 무'), '① 기계설비에 옛 냉난방 이상이 표시되어야 한다: ' + machine);
    await page.locator('.stdlog-doc').screenshot({ path: join(out, '표준관리일지-이전서식.png') });
    async function printed(button, name, pages) {
        const pending = page.waitForEvent('popup');
        await button.click();
        const popup = await pending;
        await popup.waitForFunction(n => document.querySelectorAll('.stdlog-doc').length === n, pages);
        await popup.waitForLoadState('load');
        const pdf = await popup.pdf({ path: join(out, name), format: 'A4', preferCSSPageSize: true, printBackground: true });
        assert.ok(pdf.subarray(0, 5).toString() === '%PDF-');
        return popup;
    }
    const single = await printed(page.locator('[data-action="printStdLog"]'), '표준관리일지-하루.pdf', 1);
    assert.ok((await single.locator('body').innerText()).includes('수기로 남긴 전달 사항'));
    await single.close();
    await page.locator('[data-action="openStdLogRange"]').click();
    await page.locator('#stdlogFrom').fill(dates.old);
    await page.locator('#stdlogTo').fill(dates.today);
    const batch = await printed(page.locator('[data-action="printStdLogRange"]'), '표준관리일지-기간.pdf', 2);
    const copies = batch.locator('.stdlog-doc');
    assert.ok((await copies.first().innerText()).includes('배수로 점검을 지시'));
    assert.ok((await copies.last().innerText()).includes('오늘 수기 지시'));
    assert.ok((await batch.locator('body').innerText()).includes('기록이 없어 빼고 인쇄한 날 (1일)'));
    await batch.close();
    await ready(dates.old);
    assert.deepEqual(app.errs, []);
    console.log('PASS 옛 일지 여섯 구역·구 설비명·민원 본문·자동/수기 지시·오늘 저장·과거 잠금·사진·A4 하루/기간 인쇄·빈 날짜 제외·조회일 복귀');
} finally {
    await app?.close();
    await browser.close();
}
