// 로컬 Edge 두 탭과 실제 Firebase Auth SDK를 사용한다. 인증 HTTP와 Firestore 데이터는 가짜다.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from 'playwright-core';

const origin = 'http://localhost:41917';
const uid = 'test-staff';
const aptId = 'test-site';
const email = 'staff@example.test';
const draftKey = 'danji-draft:v2:' + uid + ':' + aptId + ':log';
const now = Math.floor(Date.now() / 1000);
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
let mustChangePassword = false;
const makeToken = () => [
    encode({ alg: 'RS256' }),
    encode({ sub: uid, iat: now, auth_time: now, exp: now + 3600, email, aptId, role: 'staff',
        mustChangePw: mustChangePassword, firebase: { sign_in_provider: 'password' } }),
    'test',
].join('.');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

const browser = await chromium.launch({ channel: 'msedge' });
try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    await context.addInitScript(site => {
        if (!localStorage.getItem('bd_sites')) localStorage.setItem('bd_sites', JSON.stringify([site]));
    }, { id: aptId, name: '로그아웃 시험 현장', kind: 'apt', users: [{ email, role: '관리소장', org: '시험' }] });
    const authRoutes = [];
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin === origin) {
            const path = url.pathname === '/' ? '/index.html' : url.pathname;
            try {
                let body = await readFile(new URL('../public' + path, import.meta.url));
                if (path === '/js/api/firebase.js') body = String(body) + `
                    const testDocs = { docs: [], empty: true, size: 0, forEach() {} };
                    const testQuery = {
                        where: () => testQuery, orderBy: () => testQuery, limit: () => testQuery,
                        get: async () => testDocs,
                        onSnapshot(callback) {
                            callback(testDocs);
                            return () => sessionStorage.unsubscribed = Number(sessionStorage.unsubscribed || 0) + 1;
                        },
                        doc: () => ({ get: async () => ({ exists: false, data: () => ({}) }), set: async () => {} }),
                    };
                    db.collection = name => {
                        if (name === 'apartments') return { doc: () => ({
                            get: async () => ({ exists: true, data: () => ({ name: '로그아웃 시험 현장' }) }),
                            collection: () => testQuery,
                        }) };
                        if (name === 'users') return { doc: () => ({
                            get: async () => {
                                if (sessionStorage.holdProfile === '1') {
                                    sessionStorage.profilePending = '1';
                                    await new Promise(() => {});
                                }
                                return { exists: true, data: () => ({ role: 'staff', name: '시험 소장' }) };
                            },
                        }) };
                        return testQuery;
                    };
                `;
                return route.fulfill({ body, contentType: types[extname(path)] || 'application/octet-stream' });
            } catch { return route.fulfill({ status: 404, body: '' }); }
        }
        if (url.hostname === 'www.gstatic.com') return route.continue();
        if (/identitytoolkit|securetoken/.test(url.hostname)) authRoutes.push(url.pathname);
        const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        if (url.pathname.endsWith(':signInWithPassword')) {
            assert.equal(route.request().postDataJSON().email, email);
            return route.fulfill({ headers, json: { localId: uid, email, idToken: makeToken(), refreshToken: 'test-refresh', expiresIn: '3600' } });
        }
        if (url.pathname.endsWith(':lookup')) {
            return route.fulfill({ headers, json: { users: [{ localId: uid, email, emailVerified: true }] } });
        }
        if (url.hostname === 'securetoken.googleapis.com') {
            const token = makeToken();
            return route.fulfill({ headers, json: { access_token: token, id_token: token, refresh_token: 'test-refresh', expires_in: '3600', user_id: uid } });
        }
        return route.fulfill({ headers, json: {} });
    });
    const pages = [await context.newPage(), await context.newPage()];
    const [first, second] = pages;
    for (const page of pages) page.setDefaultTimeout(10000);
    const errors = [];
    for (const page of pages) page.on('pageerror', error => errors.push(error.message));
    const signIn = async () => {
        await first.locator('#loginPass').fill('local-test-password');
        await first.locator('[data-action="doLogin"]').click();
    };
    const signOut = async () => {
        // 새 디자인(12-25 전 현장 기본)의 나가기는 왼쪽 아래 '설정' 화면에 있다
        await first.locator('.sb6-item[data-tab="tabSettings"]').click();
        await first.locator('#tabSettings [data-action="doLogout"]').click();
        await first.locator('#modalConfirm').click();
    };
    const workScreen = page => page.locator('#mainDashboard');
    const loginScreen = page => page.locator('#loginScreen');
    await first.goto(origin);
    await signIn();
    await workScreen(first).waitFor({ state: 'visible', timeout: 10000 }).catch(async error => {
        throw new Error('로그인 실패: ' + await first.locator('#loginError').textContent() + ' ' + authRoutes.join(', '), { cause: error });
    });
    await second.goto(origin);
    await workScreen(second).waitFor({ state: 'visible' });
    assert.equal(await second.locator('#sbLogoSub').textContent(), '로그아웃 시험 현장');
    await second.locator('#sidebar [data-tab="tab2"]').click();
    await second.locator('#logContent').fill('다른 탭에 남으면 안 되는 시험 업무일지');
    await second.waitForFunction(key => JSON.parse(localStorage.getItem(key) || 'null')?.data?.logContent?.includes('시험 업무일지'), draftKey);
    await second.getByRole('button', { name: '초안 복구', exact: true }).click();
    await second.getByRole('button', { name: '복구', exact: true }).waitFor({ state: 'visible' });
    const subscriptionsBefore = await Promise.all(pages.map(page => page.evaluate(() => Number(sessionStorage.unsubscribed || 0))));
    await signOut();
    await loginScreen(first).waitFor({ state: 'visible' });
    // 재현이 실제 인증 전파까지 갔는지 확인한다. 인증 감시 콜백을 직접 부르지 않는다.
    await second.waitForFunction(() => window.firebase?.apps.length && firebase.auth().currentUser === null);
    console.log(JSON.stringify({ secondWorkScreenVisible: await workScreen(second).isVisible(), secondLoginVisible: await loginScreen(second).isVisible() }));
    await loginScreen(second).waitFor({ state: 'visible', timeout: 5000 });
    for (const [i, page] of pages.entries()) {
        assert.equal(await workScreen(page).isVisible(), false);
        assert.equal(await page.locator('#uiModal').isVisible(), false);
        await page.locator('#loadingOverlay').waitFor({ state: 'hidden' });
        assert.equal(await page.locator('#logContent').inputValue(), '');
        assert.equal(await page.evaluate(key => localStorage.getItem(key), draftKey), null);
        assert.ok(await page.evaluate(() => Number(sessionStorage.unsubscribed || 0)) > subscriptionsBefore[i], '현장 구독을 해제하지 않았습니다.');
    }
    await signIn();
    for (const page of pages) await workScreen(page).waitFor({ state: 'visible' });
    assert.equal(await second.locator('#logContent').inputValue(), '');
    console.log('PASS 실제 나가기 → 두 탭 로그인 화면 · 이전 일지 입력/초안 제거 · 양쪽 구독 해제 · 같은 탭에서 다시 로그인');

    const pending = await context.newPage();
    pending.setDefaultTimeout(10000);
    pending.on('pageerror', error => errors.push(error.message));
    await pending.addInitScript(() => { sessionStorage.holdProfile = '1'; });
    await pending.goto(origin);
    await pending.waitForFunction(() => sessionStorage.profilePending === '1');
    const pendingReload = pending.waitForEvent('framenavigated', { predicate: frame => frame === pending.mainFrame() });
    await signOut();
    await pendingReload;
    await loginScreen(pending).waitFor({ state: 'visible' });
    await pending.waitForFunction(() => window.firebase?.apps.length && !firebase.auth().currentUser);
    await pending.locator('#loadingOverlay').waitFor({ state: 'hidden' });
    assert.equal(await loginScreen(pending).isVisible(), true);
    assert.equal(await workScreen(pending).isVisible(), false);
    await pending.close();
    console.log('PASS 사용자 정보를 읽던 탭도 대기가 풀리고 로그인 화면으로 돌아감');

    mustChangePassword = true;
    await signIn();
    for (const page of pages) await page.getByText('비밀번호를 변경해 주세요.', { exact: true }).waitFor({ state: 'visible' });
    const forcedReloads = Promise.all(pages.map(page =>
        page.waitForEvent('framenavigated', { predicate: frame => frame === page.mainFrame() })));
    await first.locator('#modalCancel').click();
    await forcedReloads;
    for (const page of pages) {
        await page.waitForFunction(() => window.firebase?.apps.length && !firebase.auth().currentUser);
        await loginScreen(page).waitFor({ state: 'visible' });
        await page.locator('#loadingOverlay').waitFor({ state: 'hidden' });
        await page.locator('#uiModal').waitFor({ state: 'hidden' });
        assert.equal(await loginScreen(page).isVisible(), true);
        assert.equal(await workScreen(page).isVisible(), false);
    }
    assert.deepEqual(errors, []);
    console.log('PASS 최초 비밀번호 변경 창의 다른 계정으로 로그인 → 두 탭의 변경 창이 닫힘 · 페이지 예외 0');
} finally {
    await browser.close();
}
