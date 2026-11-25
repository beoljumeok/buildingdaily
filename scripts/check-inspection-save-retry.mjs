// 실제 '오늘' 버튼으로 점검 쓰기 실패와 재시도를 확인한다. Firestore와 분류기는 로컬 모형이다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const browser = await chromium.launch({ channel: 'msedge' });
const draftBody = { kind: '일지', location: '', ask: '', dateISO: null };
const todayItem = { ...draftBody, category: '승강기', dateOffset: 0, summary: '승강기 소음 점검' };
const yesterdayItem = { ...draftBody, category: '소방설비', dateOffset: -1, summary: '소방설비 정상 확인' };
let failures = 0;

async function setup(phone, slow = false) {
    const app = await openFakeApp(browser, slow
        ? ['today.js', 'const INSPECTION_CAP_MS = 12000;', 'const INSPECTION_CAP_MS = 900;']
        : null);
    assert.ok(app.hit(), '점검 확인 상한을 짧게 바꾸지 못했습니다.');
    const { page } = app;
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    const dates = await page.evaluate(async slow => {
        const { db } = await import('/js/api/firebase.js');
        const { state } = await import('/js/store.js');
        const today = window.__T;
        const prior = new Date(today + 'T12:00:00');
        prior.setDate(prior.getDate() - 1);
        const yesterday = prior.toLocaleDateString('sv-SE');
        window.__rows('workLogs').push({ _id: 'legacy-id', date: today, content: '이전 업무' });
        const run = db.runTransaction;
        window.__inspectionWrites = {};
        window.__inspectionReached = false;
        window.__failInspection = new Promise(resolve => { window.__rejectInspection = resolve; });
        db.runTransaction = callback => run(async tx => {
            const writes = [];
            const result = await callback({
                ...tx,
                set: (ref, value) => writes.push(['set', ref, value]),
                update: (ref, value) => writes.push(['update', ref, value]),
            });
            for (const [op, ref, value] of writes) {
                if ('inspection' in value) {
                    const date = ref.id === 'legacy-id' ? today : ref.id;
                    window.__inspectionWrites[date] = (window.__inspectionWrites[date] || 0) + 1;
                    if (date === today && window.__inspectionWrites[date] === 1) {
                        window.__inspectionReached = true;
                        await window.__failInspection;
                        if (!slow) throw new Error('시험용 점검 쓰기 거부');
                    }
                }
                tx[op](ref, value);
            }
            return result;
        });
        window.__inspectionState = () => ({
            busy: state.todayBusy,
            drafts: state.todayDrafts.length,
            pending: Object.keys(state.todayInspection || {}),
            savedCache: state.todayInspectionSaved?.find(slot => slot.facility === '승강기')?.status ?? null,
            logs: window.__rows('workLogs').map(r => ({ id: r._id, date: r.date, lines: r.content.split('\n'), inspection: r.inspection })),
            records: window.__rows('records').filter(r => r.kind === '일지').map(r => r.text),
            writes: window.__inspectionWrites,
            messages: [...state.todayMsgs],
        });
        return { today, yesterday };
    }, slow);
    return { ...app, ...dates };
}

async function openStandardLog(page) {
    await page.locator('#tabToday .tdy6-hd-link[data-tab="tabStdLog"]').click();
    const row = page.locator('#stdlogInsp .stdlog-tr').filter({ has: page.getByText('승강기', { exact: true }) });
    await row.waitFor({ state: 'visible' });
    return row;
}

async function check(phone) {
    const app = await setup(phone);
    const { page, today, yesterday } = app;
    try {
        const items = phone ? [todayItem, yesterdayItem] : [todayItem];
        const inspection = [
            { facility: '승강기', status: '이상', note: '운행 시 소음' },
            ...(phone ? [{ facility: '소방설비', status: '정상', note: '' }] : []),
        ];
        await page.evaluate(model => { window.__model = model; }, { op: 'add', items, inspection });
        if (phone) await page.locator('#tdmPillText').click();
        await page.locator('#todayInput').fill(phone ? '오늘 승강기 소음 점검, 어제 소방설비 정상 확인' : '승강기 소음 점검');
        await page.locator('#todaySendBtn').click();
        const save = page.locator(phone ? '#tdmReviewFoot [data-action="saveTodayDraft"]' : '#todayThread [data-action="saveTodayDraft"]');
        await save.click();
        await page.waitForFunction(() => window.__inspectionReached);
        const interim = await page.evaluate(() => window.__inspectionState());
        await page.evaluate(() => window.__rejectInspection());
        assert.equal(interim.savedCache, null, '저장 응답 전에 표준일지 캐시가 바뀌었다');
        assert.equal(interim.messages.some(m => m.head?.includes('저장했어요')), false, '쓰기 응답 전에 저장 완료가 나왔다');
        assert.deepEqual(interim.logs.find(r => r.date === today).lines, ['이전 업무', todayItem.summary]);

        const area = page.locator(phone ? '#tdmReviewBody' : '#todayThread');
        await area.getByText(/시설물 점검을 저장하지 못했어요/).waitFor({ state: 'visible', timeout: 5000 });
        assert.equal(await save.textContent().then(s => s.trim()), '점검 다시 저장');
        const failed = await page.evaluate(() => window.__inspectionState());
        assert.deepEqual(failed.pending, [today]);
        assert.equal(failed.drafts, 0);
        assert.equal(failed.savedCache, null);
        assert.equal(failed.logs.find(r => r.date === today).inspection, undefined);
        assert.equal(await page.locator('#tabToday').getAttribute('data-mscreen') === 'done', false);
        assert.equal(await page.locator('#toastContainer .toast-success').count(), 0, '실패 뒤 성공 알림이 나왔다');
        if (phone) {
            const prior = failed.logs.find(r => r.date === yesterday);
            assert.equal(prior.inspection.find(s => s.facility === '소방설비').status, '정상');
            assert.equal(failed.writes[yesterday], 1);
        } else {
            const row = await openStandardLog(page);
            assert.notEqual(await row.locator('.c-st').textContent(), '이상', '저장에 실패한 점검이 표준일지에 나온다');
            assert.equal(await row.locator('.c-note').textContent(), '');
            await page.locator('#tabStdLog [data-action="changeTab"][data-tab="tabToday"]').click();
            assert.equal(await save.textContent().then(s => s.trim()), '점검 다시 저장');
        }

        await save.click();
        await page.waitForFunction(() => window.__inspectionState().pending.length === 0);
        if (phone) {
            await page.locator('#tdmDoneTitle').waitFor({ state: 'visible' });
            assert.equal(await page.locator('#tdmDoneTitle').textContent(), '시설물 점검을 저장했어요');
        } else {
            await page.locator('#toastContainer .toast-success').getByText('시설물 점검을 저장했어요.').waitFor({ state: 'visible' });
            const row = await openStandardLog(page);
            assert.equal(await row.locator('.c-st').textContent(), '이상');
            assert.equal(await row.locator('.c-note').textContent(), '운행 시 소음');
        }
        const saved = await page.evaluate(() => window.__inspectionState());
        const work = saved.logs.find(r => r.date === today);
        assert.equal(work.id, 'legacy-id');
        assert.deepEqual(work.lines, ['이전 업무', todayItem.summary]);
        assert.equal(work.inspection.find(s => s.facility === '승강기').note, '운행 시 소음');
        assert.equal(saved.savedCache, '이상');
        assert.equal(saved.writes[today], 2);
        if (phone) assert.equal(saved.writes[yesterday], 1);
        assert.deepEqual(saved.records.sort(), items.map(item => item.summary).sort());
        assert.deepEqual(app.errs, []);
        console.log(`PASS ${phone ? '휴대폰 여러 날짜' : 'PC'} · 쓰기 실패 → 점검 다시 저장 · 중복 일지 0 · 문서 ID 유지`);
    } finally {
        await page.evaluate(() => window.__rejectInspection()).catch(() => {});
        await app.close();
    }
}

async function checkSlow() {
    const app = await setup(false, true);
    const { page, today } = app;
    try {
        await page.evaluate(model => { window.__model = model; }, { op: 'add', items: [todayItem],
            inspection: [{ facility: '승강기', status: '이상', note: '운행 시 소음' }] });
        await page.locator('#todayInput').fill('승강기 소음 점검');
        await page.locator('#todaySendBtn').click();
        const save = page.locator('#todayThread [data-action="saveTodayDraft"]');
        await save.click();
        await page.locator('#todayThread').getByText(/시설물 점검 저장 확인이 늦어요/).waitFor({ state: 'visible' });
        await save.click();
        await page.waitForFunction(() => window.__inspectionState().busy, null, { timeout: 5000 });
        const waiting = await page.evaluate(() => window.__inspectionState());
        assert.deepEqual(waiting.pending, [today]);
        assert.equal(waiting.savedCache, null);
        assert.equal(waiting.writes[today], 1);
        await page.evaluate(() => window.__rejectInspection());
        await page.waitForFunction(() => window.__inspectionState().pending.length === 0);
        const saved = await page.evaluate(() => window.__inspectionState());
        assert.equal(saved.savedCache, '이상');
        assert.equal(saved.writes[today], 1, '오래 걸린 점검을 중복으로 쓰면 안 된다');
        assert.deepEqual(saved.logs[0].lines, ['이전 업무', todayItem.summary]);
        assert.deepEqual(app.errs, []);
        console.log('PASS 응답 지연 · 다시 저장 버튼은 같은 서버 응답을 확인 · 재전송 0');
    } finally {
        await page.evaluate(() => window.__rejectInspection()).catch(() => {});
        await app.close();
    }
}

try {
    for (const phone of [false, true]) {
        try { await check(phone); }
        catch (err) { failures++; console.error(`FAIL ${phone ? '휴대폰' : 'PC'}\n${err.message}`); }
    }
    try { await checkSlow(); }
    catch (err) { failures++; console.error('FAIL 응답 지연\n' + err.message); }
} finally {
    await browser.close();
}
process.exitCode = failures ? 1 : 0;
