// 실제 결재함 버튼을 소장·부회장·회장 세 화면에서 누른다. DB는 로컬 메모리만 쓴다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const withoutRoundCheck = process.argv.includes('--mutate-round');
const browser = await chromium.launch({ channel: 'msedge' });
const apps = [];
const docs = new Map();
const versions = new Map();
let pauseCommit;
const read = id => structuredClone(docs.get(id));
const seed = (id, fields = {}) => docs.set(id, {
    _id: id, title: id, date: '2026-11-19', status: '대기', vpStatus: '대기', presStatus: '대기',
    html: '<p>점검 예시 문서</p>', ...fields,
});

async function open(role) {
    const app = await openFakeApp(browser, withoutRoundCheck
        ? ['approvals.js', 'if (String(data.approvalRound ?? 0) !== viewedRound) throw stale;', '']
        : null);
    apps.push(app);
    assert.ok(app.hit(), '상신 차수 검사를 지울 위치를 찾지 못했습니다.');
    const { page } = app;
    await page.exposeFunction('__readApproval', id => ({ row: read(id), version: versions.get(id) ?? 0 }));
    await page.exposeFunction('__writeApproval', async (id, patch, version) => {
        if (pauseCommit?.id === id && patch.vpStatus === '승인') {
            const pause = pauseCommit;
            pauseCommit = null;
            pause.reached.resolve();
            await pause.release.promise;
        }
        if ((versions.get(id) ?? 0) !== version) return false;
        Object.assign(docs.get(id), patch);
        versions.set(id, version + 1);
        return true;
    });
    await page.evaluate(async role => {
        const { state } = await import('/js/store.js');
        const { db } = await import('/js/api/firebase.js');
        state.currentUserRole = role;
        document.getElementById('draftSection').style.display = role === 'manager' ? 'block' : 'none';
        db.runTransaction = async callback => {
            // 결재 한 건을 쓰는 경우의 Firestore 충돌 재시도만 재현한다.
            for (let attempt = 0; attempt < 3; attempt++) {
                let version, write;
                await callback({
                    async get({ id }) {
                        const result = await window.__readApproval(id);
                        version = result.version;
                        return { exists: !!result.row, data: () => result.row };
                    },
                    update: ({ id }, patch) => { write = [id, patch]; },
                });
                if (await window.__writeApproval(...write, version)) return;
            }
            throw new Error('모의 트랜잭션 재시도 횟수 초과');
        };
    }, role);
    await page.locator('#navApproval').click();
    return page;
}

async function refresh(page, id) {
    await page.evaluate(async row => {
        const rows = window.__rows('approvals');
        rows.splice(0, rows.length, row);
        const { loadApprovals } = await import('/js/features/approvals.js');
        loadApprovals();
    }, read(id));
}
async function view(page, id) {
    await refresh(page, id);
    await page.locator(`#tab6 [data-action="viewApproval"][data-id="${id}"]`).click();
}
const ask = (page, name) => page.locator('#approvalActionArea').getByRole('button', { name, exact: true }).click();
async function confirm(page, name) {
    const button = page.locator('#modalConfirm');
    assert.equal(await button.textContent(), name);
    await button.click();
    await page.locator('#loadingOverlay').waitFor({ state: 'hidden' });
    const alert = page.locator('#uiModal');
    if (!await alert.isVisible()) return '';
    const text = await page.locator('#uiModalMsg').textContent();
    assert.equal(await button.textContent(), '확인');
    await button.click();
    return text;
}
async function act(page, name, label = name) {
    await ask(page, name);
    return confirm(page, label);
}
const statuses = id => {
    const { status, vpStatus, presStatus } = read(id);
    return [status, vpStatus, presStatus];
};
const blocked = text => assert.match(text, /다시 열어/);

let fails = 0;
async function check(name, run) {
    try { await run(); console.log('PASS ' + name); }
    catch (e) { fails++; console.error('FAIL ' + name + '\n' + e.message); }
}

try {
    const manager = await open('manager');
    const vp = await open('vp');
    const president = await open('president');

    await check('상신 취소 뒤 열린 승인창 확인 · 임시저장 양쪽 대기', async () => {
        const id = 'cancel-first';
        seed(id);
        await view(vp, id);
        await ask(vp, '승인');
        await view(manager, id);
        assert.equal(await act(manager, '상신 취소', '결재 취소'), '');
        const alert = await confirm(vp, '승인');
        assert.deepEqual(statuses(id), ['임시저장', '대기', '대기']);
        blocked(alert);
    });

    await check('취소·즉시 상신 뒤 열린 예전 반려창과 예전 문서의 승인 차단', async () => {
        const id = 'resubmit';
        seed(id, { vpStatus: '승인' });
        await view(president, id);
        await ask(president, '반려');
        await view(manager, id);
        assert.equal(await act(manager, '상신 취소', '결재 취소'), '');
        await view(manager, id);
        assert.equal(await act(manager, '즉시 상신', '결재 올리기'), '');
        // 목록이 최신 문서를 받아도 이미 열린 미리보기와 확인창은 예전 상신에 속한다.
        await refresh(president, id);
        const alert = await confirm(president, '반려');
        assert.deepEqual(statuses(id), ['대기', '대기', '대기']);
        blocked(alert);

        const detail = 'stale-detail';
        seed(detail);
        await view(vp, detail);
        await view(manager, detail);
        assert.equal(await act(manager, '상신 취소', '결재 취소'), '');
        await view(manager, detail);
        assert.equal(await act(manager, '즉시 상신', '결재 올리기'), '');
        await refresh(vp, detail);
        const stale = await act(vp, '승인');
        assert.deepEqual(statuses(detail), ['대기', '대기', '대기']);
        blocked(stale);
        await view(vp, detail);
        assert.equal(await act(vp, '승인'), '');
        assert.deepEqual(statuses(detail), ['대기', '승인', '대기']);
    });

    await check('같은 상신에서 양쪽 승인 가능 · 최종승인 뒤 늦은 상신 취소 차단', async () => {
        const id = 'both-approve';
        seed(id, { approvalRound: 1 });
        await view(manager, id);
        await ask(manager, '상신 취소');
        await view(vp, id);
        await ask(vp, '승인');
        await view(president, id);
        await ask(president, '승인');
        assert.equal(await confirm(president, '승인'), '');
        assert.deepEqual(statuses(id), ['대기', '대기', '승인']);
        assert.equal(await confirm(vp, '승인'), '');
        assert.deepEqual(statuses(id), ['승인', '승인', '승인']);
        const alert = await confirm(manager, '결재 취소');
        assert.deepEqual(statuses(id), ['승인', '승인', '승인']);
        blocked(alert);
    });

    await check('상대의 반려 뒤 늦은 승인 차단', async () => {
        const id = 'reject-first';
        seed(id);
        await view(vp, id);
        await ask(vp, '승인');
        await view(president, id);
        assert.equal(await act(president, '반려'), '');
        const alert = await confirm(vp, '승인');
        assert.deepEqual(statuses(id), ['반려', '대기', '반려']);
        blocked(alert);
    });

    await check('승인이 읽은 직후 상신 취소가 먼저 커밋되면 재시도에서 차단', async () => {
        const id = 'retry-after-cancel';
        seed(id);
        await view(manager, id);
        await ask(manager, '상신 취소');
        await view(vp, id);
        await ask(vp, '승인');
        const reached = Promise.withResolvers(), release = Promise.withResolvers();
        pauseCommit = { id, reached, release };
        const approving = confirm(vp, '승인');
        try {
            await Promise.race([reached.promise, approving.then(() => { throw Error('승인 저장 시도 전에 흐름이 끝났습니다.'); })]);
            assert.equal(await confirm(manager, '결재 취소'), '');
        } finally {
            release.resolve();
            pauseCommit = null;
        }
        const alert = await approving;
        assert.deepEqual(statuses(id), ['임시저장', '대기', '대기']);
        blocked(alert);
    });

    await check('기존 상태 필드가 빠진 옛 문서도 정상 승인', async () => {
        const id = 'legacy-status';
        seed(id, { status: undefined, vpStatus: undefined, presStatus: undefined });
        await view(vp, id);
        assert.equal(await act(vp, '승인'), '');
        assert.deepEqual(statuses(id), ['대기', '승인', undefined]);
    });
    for (const app of apps) assert.deepEqual(app.errs, []);
    console.log('PASS 세 화면 페이지 오류 0건');
} finally {
    for (const app of apps) await app.close();
    await browser.close();
}
process.exitCode = fails ? 1 : 0;
