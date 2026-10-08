// Run: node scripts/check-today-composer.mjs (self-hosted, fake data and AI).
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const browser = await chromium.launch({ channel: 'msedge' });
const out = new URL('../scratch/', import.meta.url);
await mkdir(out, { recursive: true });
let app;
try {
    app = await openFakeApp(browser);
    const { page } = app;
    const input = page.locator('#todayInput');
    const measure = () => page.evaluate(() => {
        const input = document.getElementById('todayInput');
        const send = document.getElementById('todaySendBtn');
        const tools = document.querySelector('.tdy6-tools');
        const mic = document.getElementById('todayMicBtn');
        const photo = document.querySelector('.tdy6-clip');
        const composer = document.querySelector('.tdy6-compose');
        const rect = (el) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
        };
        return {
            input: rect(input), send: rect(send), tools: rect(tools), mic: rect(mic), photo: rect(photo),
            inputHeight: input.clientHeight, inputScrollHeight: input.scrollHeight,
            overflow: document.querySelector('.main-content').scrollWidth - document.querySelector('.main-content').clientWidth,
            border: getComputedStyle(photo).borderTopWidth,
            maxHeight: parseFloat(getComputedStyle(input).maxHeight),
            height: parseFloat(getComputedStyle(input).height),
            composerBorder: getComputedStyle(composer).borderTopWidth,
            panelBottom: document.querySelector('.today-rec').getBoundingClientRect().bottom,
            viewport: { width: innerWidth, height: innerHeight },
        };
    });
    // ★입력칸에 전역 `transition: all 0.2s` 가 걸려 있어 높이가 0.2초 동안 움직인다 — 그 사이에 재면 중간값을 읽는다
    //   (2026-10-08: 같은 코드가 재는 순간에 따라 201px/266px 로 갈려 통과·실패가 갈렸다). 높이가 멎을 때까지 기다린 뒤 잰다.
    const settle = () => page.waitForFunction(() => new Promise((r) => { const t = document.getElementById("todayInput"); const h = t.getBoundingClientRect().height; setTimeout(() => r(t.getBoundingClientRect().height === h), 80); }), null, { timeout: 3000 });
    const checkBounds = (r, label) => {
        assert.ok(r.send.bottom <= r.viewport.height + 1, `${label}: send clipped below viewport`);
        assert.ok(r.send.bottom <= r.panelBottom + 1, `${label}: send clipped by panel`);
        assert.ok(r.send.right <= r.viewport.width + 1, `${label}: send clipped horizontally`);
        assert.ok(r.mic.right <= r.send.left + 1, `${label}: voice overlaps send`);
        assert.ok(r.photo.right <= r.mic.left + 1, `${label}: photo overlaps voice`);
        assert.equal(r.overflow, 0, `${label}: horizontal overflow`);
    };
    const text = [
        '지하 주차장 순찰했고 이상 없어.',
        '301호 누수는 업체가 내일 와서 확인하기로 했어.',
        ...Array.from({ length: 14 }, (_, i) => `추가 업무 ${i + 1}: 공용부 시설을 확인하고 관리원과 처리 내용을 점검했어.`),
    ].join('\n');
    for (const [width, height, font] of [
        [1440, 900, 'large'], [1280, 720, 'xlarge'], [1024, 576, 'large'], [820, 640, 'xlarge'],
    ]) {
        await page.setViewportSize({ width, height });
        await page.locator(`.sb-fs-btn[data-size="${font}"]`).evaluate((el) => el.click());
        await input.fill('');
        await settle();
        const initial = await measure();
        checkBounds(initial, `${width}/${font}/empty`);
        assert.equal(initial.border, '0px', 'photo tool should have no border');
        assert.ok(parseFloat(initial.composerBorder) > 0 && parseFloat(initial.composerBorder) <= 1.1, 'one thin shared composer outline');
        if (height === 900) assert.ok(initial.inputHeight >= 120, 'empty desktop input needs several visible lines');

        await input.fill(text);
        await settle();
        const long = await measure();
        checkBounds(long, `${width}/${font}/long`);
        assert.ok(long.input.height > initial.input.height, 'long input did not grow');
        assert.ok(long.height <= long.maxHeight + 1, 'long input exceeded CSS limit');
        assert.ok(long.inputScrollHeight > long.inputHeight, 'long input needs internal scrolling');
        for (const state of ['on', 'busy']) {
            await page.evaluate((state) => document.getElementById('todayMicBtn').classList.add(state), state);
            checkBounds(await measure(), `${width}/${font}/${state}`);
            await page.evaluate((state) => document.getElementById('todayMicBtn').classList.remove(state), state);
        }
        console.log(`PASS ${width}x${height}/${font}: empty, long, recording, transcribing`);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.sb-fs-btn[data-size="large"]').evaluate((el) => el.click());
    await input.fill('업무 첫 줄');
    await input.press('End');
    await input.press('Enter');
    await page.keyboard.insertText('업무 둘째 줄');
    assert.equal(await input.inputValue(), '업무 첫 줄\n업무 둘째 줄', 'Enter must remain a newline');
    assert.equal(await page.evaluate(async () => (await import('/js/store.js')).state.todayMsgs.length), 0, 'Enter must not send');

    const photoInput = page.locator('#todayFiles');
    await photoInput.focus();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'todayFiles', 'attachment must be keyboard accessible');
    const fileChooser = page.waitForEvent('filechooser');
    await page.locator('.tdy6-clip').click();
    await fileChooser;

    await input.fill(text);
    await page.evaluate(() => {
        window.__model = { op: 'add', items: [
            { kind: '일지', summary: '지하 주차장 순찰, 이상 없음', category: '점검·순찰', location: '', dateOffset: 0 },
            { kind: '민원', summary: '누수 업체 방문 예정', category: '시설', location: '301호', dateOffset: 0 },
        ] };
    });
    await page.click('#todaySendBtn');
    await page.waitForFunction(async () => {
        const { state } = await import('/js/store.js');
        return !state.todayBusy && state.todayDrafts.length === 2;
    });
    assert.equal(await page.locator('.tdy6-me').first().innerText(), text + '\n' + await page.locator('.tdy6-me-t').first().innerText(), 'message must preserve long text');
    assert.equal(await input.inputValue(), '', 'send must clear composer');
    await settle();
    assert.ok((await measure()).inputHeight >= 120, 'cleared composer must return to spacious default');
    await page.evaluate(async () => {
        const { state } = await import('/js/store.js');
        const td = await import('/js/features/today.js');
        // Screenshot-only sample; the long-input assertions above keep the full original.
        state.todayDrafts = [];
        state.todayMsgs = [
            { role: 'user', content: '지하 주차장 순찰했고 이상 없어.\n301호 누수는 업체가 내일 와서 확인하기로 했어.\n오후에는 관리원이랑 전기 검침도 했어.', t: '14:20' },
            { role: 'saved', head: '2건 저장했어요.', keys: ['preview-log', 'preview-complaint'] },
        ];
        state.todayRecent = [
            { k: 'preview-log', kind: '일지', logDate: window.__T, line: '지하 주차장 순찰, 이상 없음', category: '점검·순찰', date: window.__T },
            { k: 'preview-complaint', kind: '민원', id: 'preview-complaint', line: '301호 누수, 내일 업체 방문 예정', category: '시설', date: window.__T },
        ];
        document.getElementById('toastContainer').innerHTML = '';
        td.onTodayTabEnter();
    });
    await page.screenshot({ path: fileURLToPath(new URL('today-composer-desktop.png', out)) });
    await input.fill(text);
    await page.screenshot({ path: fileURLToPath(new URL('today-composer-long.png', out)) });
    console.log('PASS long message send, raw text, reset, attachment, Enter');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(async () => {
        const td = await import('/js/features/today.js');
        td.openTodayWrite();
    });
    assert.equal(await page.locator('.tdy6-compose').evaluate((el) => getComputedStyle(el).display), 'contents', 'mobile flex ordering must survive');
    assert.ok((await page.locator('#todaySendBtn').innerText()).includes('다 적었어요'), 'mobile label changed');
    const mobileSend = await page.locator('#todaySendBtn').boundingBox();
    assert.ok(mobileSend.y + mobileSend.height <= 845, 'mobile send clipped');
    await page.evaluate(() => { document.getElementById('toastContainer').innerHTML = ''; });
    await page.screenshot({ path: fileURLToPath(new URL('today-composer-mobile.png', out)) });
    assert.deepEqual(app.errs, [], 'page errors');
    console.log('PASS mobile composer and page errors');
} catch (error) {
    if (app) {
        console.log(await app.page.evaluate(() => Object.fromEntries(['#tabToday', '.today-grid', '.today-rec', '#todayThread', '#todaySuggest', '.tdy6-inbar', '#todayInput', '#todaySendBtn'].map((s) => {
            const e = document.querySelector(s), r = e.getBoundingClientRect();
            return [s, { top: r.top, bottom: r.bottom, height: r.height, min: getComputedStyle(e).minHeight }];
        }))));
        await app.page.screenshot({ path: fileURLToPath(new URL('today-composer-failed.png', out)) });
    }
    throw error;
} finally {
    if (app) await app.close();
    await browser.close();
}
