// 실제 소장 화면 + 로컬 Firestore 모의 DB. 기기 초안 복구, 서버 응답이 끊겼을 때의 중복 방지.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const key = 'danji-draft:v2:test:sample-site:today';
const rawCollection = 'recordRaw/sample-site/items';
const voiceText = '배수구를 청소했어요';
const model = { op: 'add', items: [{ kind: '일지', summary: '배수구 청소', category: '시설·수리', dateOffset: 0 }] };
const browser = await chromium.launch({ channel: 'msedge', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });

function openPhone(mut) {
    return openFakeApp({ newContext: async options => {
        const context = await browser.newContext({ ...options, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
        await context.route('**/*', route => {
            const { hostname, pathname } = new URL(route.request().url());
            const fixture = hostname === '127.0.0.1' || (hostname === 'www.gstatic.com' && pathname.startsWith('/firebasejs/'));
            return fixture ? route.continue() : route.abort();
        });
        return context;
    } }, mut);
}

async function installWrites(page, mode = 'normal', seed = {}) {
    await page.evaluate(async ({ mode, seed }) => {
        const { db } = await import('/js/api/firebase.js');
        for (const [name, rows] of Object.entries(seed)) window.__rows(name).push(...rows);
        const oldCollection = db.collection;
        function tag(collection, name) {
            const getDoc = collection.doc;
            collection.doc = id => Object.assign(getDoc(id || crypto.randomUUID()), { testCollection: name });
            return collection;
        }
        db.collection = name => {
            const root = oldCollection(name);
            if (name !== 'apartments' && name !== 'recordRaw') return root;
            const getTenant = root.doc;
            root.doc = id => {
                const doc = getTenant(id);
                const getSub = doc.collection;
                doc.collection = collection => tag(getSub(collection), name === 'recordRaw' ? name : collection);
                return doc;
            };
            return root;
        };
        db.batch = () => {
            const writes = [];
            return {
                set: (ref, value) => writes.push([ref, value]),
                async commit() {
                    // 원문은 Firestore 규칙대로 create-only. 하나라도 거절되면 두 쓰기 모두 반영되지 않는다.
                    for (const [ref] of writes) {
                        if (ref.testCollection === 'recordRaw' && (await ref.get()).exists) throw new Error('append-only raw');
                    }
                    window.__batchStarted = writes.map(([ref]) => ref.id);
                    if (mode === 'before') await new Promise(() => {});
                    for (const [ref, value] of writes) await ref.set(value);
                    window.__batchStored = true;
                    if (mode === 'after') await new Promise(() => {});
                },
            };
        };
        const previousFetch = window.fetch;
        window.fetch = async (url, options) => {
            if (!String(url).includes('geminiText')) return previousFetch(url, options);
            const body = JSON.parse(options?.body || '{}');
            if (body.audio) return Response.json({ text: '배수구를 청소했어요' });
            if (!body.warmup) window.__classifications = (window.__classifications || 0) + 1;
            return previousFetch(url, options);
        };
    }, { mode, seed });
}
const input = page => page.locator('#todayInput');
const send = page => page.locator('#todaySendBtn');
const stored = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
const rows = (page, collection) => page.evaluate(collection => window.__rows(collection), collection);

async function reopenComposer(app, text, voice = false) {
    await app.reload();
    const { page } = app;
    assert.equal(await page.locator('#tdmPillText').innerText(), '이어서 쓰기');
    assert.equal(await page.locator('#tdmResume').innerText(), text);
    await page.locator('#tdmPillText').click();
    assert.equal(await input(page).inputValue(), text);
    assert.equal(await page.locator('#tabToday').getAttribute('data-mvoice'), voice ? 'review' : '');
}

async function submitAndSave(page) {
    await page.evaluate(model => { window.__model = model; }, model);
    await send(page).click();
    await page.locator('#tdmReviewBody [data-action=openDraftSheet]').waitFor();
    await page.locator('#tdmReviewFoot [data-action=saveTodayDraft]').click();
    await page.locator('#tabToday[data-mscreen=done]').waitFor();
    assert.equal((await rows(page, 'workLogs')).length, 1);
    assert.equal((await rows(page, 'workLogs'))[0].content, '배수구 청소');
}

async function typedBeforeSubmit(mut) {
    const app = await openPhone(mut);
    try {
        const { page } = app;
        await page.locator('#tdmPillText').click();
        await input(page).fill('복도 등을 바꿨어요');
        await reopenComposer(app, '복도 등을 바꿨어요');
        await input(page).fill('복도 등을 바꿨어요. 두 개 교체.');
        await reopenComposer(app, '복도 등을 바꿨어요. 두 개 교체.');
        await input(page).fill('');
        await app.reload();
        assert.equal(await input(page).inputValue(), '');
        assert.equal(await stored(page), null);
        assert.equal((await rows(page, rawCollection)).length, 0);
        assert.deepEqual(app.errs, []);
    } finally { await app.close(); }
}

async function takeVoice(page) {
    await page.locator('#tdmPillMic').click();
    await page.waitForFunction(() => document.getElementById('tdmRecordingTime').textContent >= '00:01');
    await page.locator('#todayMicBtn').click();
    await page.waitForFunction(text => document.getElementById('todayInput').value === text, voiceText);
}

async function refreshBeforeServer(voice) {
    const app = await openPhone();
    try {
        const { page } = app;
        const text = voice ? voiceText : '배수구를 청소했습니다';
        await installWrites(page, 'before');
        if (voice) await takeVoice(page);
        else {
            await page.locator('#tdmPillText').click();
            await input(page).fill(text);
        }
        await reopenComposer(app, text, voice);
        await installWrites(page, 'before');
        const edited = text + '. 물 빠짐을 확인했어요.';
        await send(page).click();
        await page.waitForFunction(() => window.__batchStarted);
        assert.equal(await page.locator('.tdm-wait .tdm-big').textContent(), '원문을 저장하고 있어요');
        assert.equal((await rows(page, rawCollection)).length, 0);
        const originalId = (await stored(page)).data.attempt.id;
        assert.equal(await page.evaluate(() => window.__classifications || 0), 0);
        await reopenComposer(app, text, voice);
        await installWrites(page);
        await input(page).fill(edited);
        await submitAndSave(page);
        const originals = (await rows(page, rawCollection)).filter(row => row._id === originalId);
        assert.equal(originals.length, 1);
        assert.equal(originals[0].rawText, edited);
        assert.equal(await stored(page), null);
        await app.reload();
        assert.equal(await input(page).inputValue(), '');
        assert.deepEqual(app.errs, []);
    } finally { await app.close(); }
}

async function refreshAfterServer(edit) {
    const app = await openPhone();
    try {
        const { page } = app;
        await installWrites(page, 'after');
        await page.locator('#tdmPillText').click();
        await input(page).fill(voiceText);
        await send(page).click();
        await page.waitForFunction(() => window.__batchStored);
        const seed = { records: await rows(page, 'records'), [rawCollection]: await rows(page, rawCollection) };
        assert.equal(seed.records.length, 1);
        assert.equal(seed[rawCollection].length, 1);
        await reopenComposer(app, voiceText);
        await installWrites(page, 'normal', seed);
        await page.evaluate(async () => (await import('/js/features/today.js')).initTodayListeners());
        if (edit) await input(page).fill(voiceText + '. 다시 확인했어요.');
        await send(page).click();
        if (edit) {
            await page.getByRole('button', { name: '새 기록으로 정리' }).waitFor();
            await page.locator('#modalCancel').click();
            assert.equal((await stored(page)).data.text, voiceText + '. 다시 확인했어요.');
        } else {
            await page.locator('#tabToday[data-mscreen=home]').waitFor();
            assert.match(await page.locator('#toastContainer').textContent(), /이미 서버에 남은/);
            assert.equal(await stored(page), null);
            await page.locator('#todayFeed .tdy-sec-raw').filter({ hasText: voiceText }).waitFor();
        }
        assert.equal(await page.evaluate(() => window.__classifications || 0), 0);
        assert.deepEqual(await rows(page, 'records'), seed.records);
        assert.deepEqual(await rows(page, rawCollection), seed[rawCollection]);
        assert.deepEqual(app.errs, []);
    } finally { await app.close(); }
}

async function deviceScope() {
    const app = await openPhone();
    try {
        const { page } = app;
        await page.evaluate(key => {
            const foreign = JSON.stringify({ savedAt: Date.now(), data: { text: '다른 계정이나 현장의 글' } });
            localStorage.setItem(key.replace(':test:', ':other:'), foreign);
            localStorage.setItem(key.replace(':sample-site:', ':other:'), foreign);
        }, key);
        await app.reload();
        assert.equal(await input(page).inputValue(), '');
        await page.locator('#tdmPillText').click();
        await input(page).fill('모바일에서만 이어 쓸 글');
        await page.setViewportSize({ width: 1024, height: 768 });
        await app.reload();
        assert.equal(await input(page).inputValue(), '');
        await input(page).fill('PC 입력');
        assert.equal((await stored(page)).data.text, '모바일에서만 이어 쓸 글');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(async () => (await import('/js/features/drafts.js')).clearAllDrafts('test'));
        assert.equal(await stored(page), null);
        assert.deepEqual(app.errs, []);
    } finally { await app.close(); }
}

try {
    if (process.argv.includes('--mutate')) {
        const listener = "    _todayInput.addEventListener('input', () => rememberMobileInput(_todayInput));";
        await assert.rejects(typedBeforeSubmit(['today.js', listener, '']), {
            code: 'ERR_ASSERTION',
            expected: '이어서 쓰기',
        });
        console.log('PASS 기기 저장 연결을 끊으면 즉시 새로고침 검사에서 잡힌다');
    } else {
        await typedBeforeSubmit(); console.log('PASS 직접 입력, 즉시 새로고침, 수정 이어 쓰기, 지운 글 복구 안 함');
        await refreshBeforeServer(false); console.log('PASS 직접 입력 분류 중 새로고침, 수정·재시도·일지 저장');
        await refreshBeforeServer(true); console.log('PASS Edge 테스트 마이크 받아쓰기 전송 전·전송 중 새로고침, 수정·재시도');
        await refreshAfterServer(false); console.log('PASS 서버 반영 후 응답 유실, 동일 원문 중복 등록·분류 방지');
        await refreshAfterServer(true); console.log('PASS 앞선 원문 반영 뒤 편집한 글 보존, 확인 취소 시 새 기록 없음');
        await deviceScope(); console.log('PASS 계정·현장·모바일 범위와 로그아웃 정리');
    }
} finally { await browser.close(); }
