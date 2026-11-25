// 로컬 Edge 실제 작성·저장·복구 버튼과 브라우저 새로고침을 검사한다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const browser = await chromium.launch({ channel: 'msedge' });
let app;
try {
    app = await openFakeApp(browser);
    const { page } = app;
    const nav = async tab => {
        if (tab === 'tab2') await page.locator('#sidebar [data-tab="tab2"]').click();
        else {
            await page.locator('#navApproval').click();
            await page.locator('#tab6 .hub-tab[data-tab="' + (tab === 'tab5' ? 'tab7' : tab) + '"]').click();
            if (tab === 'tab5') await page.locator('#tab7 [data-tab="tab5"]').click();
        }
    };
    const restore = type => page.locator('[data-action="restoreLocalDraft"][data-kind="' + type + '"]');
    const confirm = () => page.locator('#modalConfirm').click();
    const modal = value => page.locator('#uiModalMsg').getByText(value).waitFor({ state: 'visible', timeout: 7000 });
    const draftKey = type => 'danji-draft:v2:test:sample-site:' + type;
    const stored = type => page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), draftKey(type));
    const reload = async () => {
        await app.reload();
        await page.evaluate(async () => (await import('/js/features/drafts.js')).activateDrafts());
    };
    const recover = async type => {
        await restore(type).click();
        assert.equal(await page.locator('#modalConfirm').textContent(), '복구');
        await confirm();
        await page.locator('#toastContainer').getByText('초안을 복구했어요.', { exact: true }).waitFor({ state: 'visible' });
    };
    const checkCleared = async type => {
        await page.evaluate(async type => (await import('/js/features/drafts.js')).autoSaveToLocalStorage(type), type);
        assert.equal(await stored(type), null, '정상 저장한 초안이 남거나 다시 생겼습니다.');
    };
    const setScope = async (uid, apt) => page.evaluate(async ([uid, apt]) => {
        const fb = await import('/js/api/firebase.js');
        Object.defineProperty(fb.auth, 'currentUser', { configurable: true, get: () => ({ uid }) });
        fb.setAptId(apt);
        (await import('/js/features/drafts.js')).activateDrafts();
    }, [uid, apt]);

    // 공문 서버 쓰기를 거부한다. 실패 후 실제 새로고침에서 본문·항목까지 읽고 다시 저장한다.
    await nav('tab4');
    await page.locator('#docTitle').fill('복구 시험 공문');
    await page.locator('#docPurpose').fill('설비 점검 안내');
    await page.locator('#docItemList .doc-item-label').first().fill('점검일시');
    await page.locator('#docItemList .doc-item-value').first().fill('오전 9시');
    await page.evaluate(async () => {
        const { db } = await import('/js/api/firebase.js');
        const old = db.collection;
        db.collection = name => {
            const root = old(name);
            if (name !== 'apartments') return root;
            return { ...root, doc(id) {
                const apt = root.doc(id);
                return { ...apt, collection(c) {
                    const col = apt.collection(c);
                    return c === 'approvals' ? { ...col, add: async () => { throw new Error('시험용 서버 저장 거부'); } } : col;
                } };
            } };
        };
    });
    const saveDoc = page.locator('#tab4 [data-action="submitDoc"][data-status="임시저장"]');
    await saveDoc.click();
    await confirm();
    await modal(/시험용 서버 저장 거부/);
    await confirm();
    assert.equal((await stored('doc')).data.docTitle, '복구 시험 공문');
    assert.equal(await page.evaluate(() => window.__rows('approvals').length), 0);
    await reload();
    await nav('tab4');
    await setScope('different-user', 'sample-site');
    assert.equal(await restore('doc').isVisible(), false);
    await setScope('test', 'different-site');
    assert.equal(await restore('doc').isVisible(), false);
    await setScope('test', 'sample-site');
    assert.equal(await page.locator('#docTitle').inputValue(), '');
    await recover('doc');
    assert.equal(await page.locator('#docTitle').inputValue(), '복구 시험 공문');
    assert.equal(await page.locator('#docItemList .doc-item-value').first().inputValue(), '오전 9시');
    await saveDoc.click();
    await confirm();
    await modal(/임시저장 되었습니다/);
    await confirm();
    assert.deepEqual(await page.evaluate(() => window.__rows('approvals').map(r => [r.title, r.rawData.docItems[0].value])),
        [['복구 시험 공문', '오전 9시']]);
    await checkCleared('doc');
    console.log('PASS 공문 서버 저장 실패 → 실제 새로고침 → 복구 → 서버 저장 1건 · 계정/현장 격리');

    // 제목만 있어도 저장한다. 60초를 기다리지 않고 새로고침해 제목·회계값을 복구한다.
    await nav('tab5');
    await page.locator('#agendaTitle').fill('복구 시험 회의록');
    await page.locator('#inc1_cur').fill('15000');
    await reload();
    await nav('tab5');
    await recover('meet');
    assert.equal(await page.locator('#agendaTitle').inputValue(), '복구 시험 회의록');
    assert.match(await page.locator('#inc1_cur').inputValue(), /15,?000/);
    await page.locator('#meetFinalSaveBtn').click();
    await confirm();
    await modal(/관리단과 공유/);
    await confirm();
    assert.deepEqual(await page.evaluate(() => window.__rows('meetings').map(r => [r.title, r.rawData.inc1_cur])),
        [['복구 시험 회의록', 15000]]);
    await checkCleared('meet');
    console.log('PASS 회의록 작성 중 새로고침 → 복구 → 실제 공유 저장 · 회계값 포함');

    // 업무일지는 원본을 연 뒤 추가한 줄이다. 새로고침 사이 서버의 다른 줄도 이어서 남아야 한다.
    const seedLog = content => page.evaluate(text => {
        const early = new Date(window.__T + 'T12:00:00');
        early.setDate(early.getDate() - 1);
        const date = early.toLocaleDateString('sv-SE');
        window.__rows('workLogs').push({ _id: 'old-log-draft', date, content: text, workPhotos: [], tags: [] });
        return date;
    }, content);
    const yesterday = await seedLog('서버 기존 줄');
    await nav('tab2');
    await page.locator('[data-action="recordPrevDay"]').click();
    await page.waitForFunction(() => document.getElementById('logContent').value === '서버 기존 줄');
    await page.locator('#logContent').fill('서버 기존 줄\n복구할 추가 줄');
    await page.locator('[data-action="saveLogDraft"]').click();
    assert.equal((await stored('log')).data.logDate, yesterday);
    await reload();
    await seedLog('서버 기존 줄\n다른 세션이 저장한 줄');
    await nav('tab2');
    await recover('log');
    assert.equal(await page.locator('#logDate').inputValue(), yesterday);
    assert.equal(await page.locator('#logContent').inputValue(), '서버 기존 줄\n복구할 추가 줄');
    await page.locator('#btnSaveLog').click();
    await modal(/수정 내용이 저장되었습니다/);
    await confirm();
    assert.deepEqual(await page.evaluate(() => window.__rows('workLogs').map(r => [r._id, r.content])),
        [['old-log-draft', '서버 기존 줄\n다른 세션이 저장한 줄\n복구할 추가 줄']]);
    await checkCleared('log');
    console.log('PASS 업무일지 임시 저장 → 날짜까지 복구 → 기존 문서 저장 · 동시 추가 줄 보존');

    await page.evaluate(async () => {
        localStorage.setItem('sample_meet_draft', JSON.stringify({ agendaTitle: '소유자를 알 수 없는 옛 초안', savedAt: new Date().toISOString() }));
        localStorage.setItem('danji-draft:v2:test:sample-site:meet', JSON.stringify({
            data: { agendaTitle: '만료된 초안' }, savedAt: Date.now() - 25 * 3600000,
        }));
        (await import('/js/features/drafts.js')).activateDrafts();
    });
    assert.equal(await stored('meet'), null);
    assert.equal(await restore('meet').getAttribute('hidden'), '');
    assert.ok(await page.evaluate(() => localStorage.getItem('sample_meet_draft')), '기존 24시간 보관 주기는 유지한다');
    console.log('PASS 만료된 초안과 소유자를 모르는 옛 초안은 복구 목록에서 제외');

    // 사진 때문에 저장 용량을 넘으면 글을 남기고, 글도 못 쓰면 성공 알림을 내지 않는다.
    await page.locator('#logContent').fill('첨부가 있는 새 업무 내용');
    await page.locator('#workFiles').setInputFiles({ name: 'fixture.png', mimeType: 'image/png',
        buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9p8AAAAASUVORK5CYII=', 'base64') });
    await page.waitForFunction(async () => (await import('/js/store.js')).state.currentWorkPhotos.length === 1);
    await page.evaluate(() => {
        window.__storageSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key, value) {
            if (key.startsWith('danji-draft:v2:') && value.includes('data:image/')) throw new DOMException('시험용 용량 제한', 'QuotaExceededError');
            return window.__storageSetItem.call(this, key, value);
        };
    });
    await page.locator('[data-action="saveLogDraft"]').click();
    const partial = await stored('log');
    assert.equal(partial.partial, true);
    assert.equal(partial.data.logContent, '첨부가 있는 새 업무 내용');
    assert.deepEqual(partial.data.workPhotos, []);
    await page.locator('#toastContainer').getByText(/사진은 다시 첨부해 주세요/).first().waitFor({ state: 'visible' });
    await page.evaluate(() => {
        Storage.prototype.setItem = function(key, value) {
            if (key.startsWith('danji-draft:v2:')) throw new DOMException('시험용 저장 거부', 'QuotaExceededError');
            return window.__storageSetItem.call(this, key, value);
        };
    });
    await page.locator('#logContent').fill('기기 저장이 거부된 새 입력');
    await page.locator('[data-action="saveLogDraft"]').click();
    await page.locator('#toastContainer .toast-error').getByText(/초안을 저장하지 못했어요/).waitFor({ state: 'visible' });
    assert.equal((await stored('log')).data.logContent, partial.data.logContent);
    assert.equal(await page.locator('#logContent').inputValue(), '기기 저장이 거부된 새 입력');
    await page.evaluate(() => { Storage.prototype.setItem = window.__storageSetItem; });
    console.log('PASS 기기 용량 부족 시 글을 보존 · 기기 저장 불가 시 입력 유지 및 실패 알림');
    assert.deepEqual(app.errs, []);
} finally {
    await app?.close();
    await browser.close();
}
