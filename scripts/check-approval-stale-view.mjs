// 결재함에서 열어 둔 문서가 목록에서 사라지면 상세·승인 버튼도 사라지는가 — QA 12-01 §4
//   대기 문서 A 를 연 채 '완료' 탭·'지출' 걸러보기로 바꾸거나, 다른 화면에서 A 가 지워져도
//   A 의 승인·반려 버튼이 남아 보고 있지 않은 문서에 바로 결재할 수 있었다. 승인 확인창엔 제목도 없었다.
// 실행: node scripts/check-approval-stale-view.mjs            (머테이션: --mutate → 실패해야 정상)
// 실제 결재함 화면을 로컬 가짜 DB 위에 띄운다(lib/fake-app.mjs). 예시 문서만 쓴다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const A = { _id: 'appr-a', title: '복도등 교체 기안', date: '2026-11-30', status: '대기', vpStatus: '대기', presStatus: '대기', html: '<p>기안 예시</p>' };
const B = { _id: 'appr-b', title: '소화기 구입 지출', date: '2026-11-20', type: 'expense', rawData: { expTitle: '소화기' },
    status: '승인', vpStatus: '승인', presStatus: '승인', html: '<p>지출 예시</p>' };

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    let fails = 0;
    const check = async (name, run) => {
        try { await run(); console.log('PASS ' + name); } catch (e) { fails++; console.error('FAIL ' + name + '\n  ' + e.message.split('\n')[0]); }
    };
    try {
        const app = await openFakeApp(browser, MUTATE
            ? ['approvals.js', "if (!row || box?.style.display === 'none' || filteredOut) view.style.display = 'none';", '']
            : null);
        assert.ok(app.hit(), '머테이션 위치를 못 찾았다 — 검사가 헛돈다');
        const { page } = app;
        await page.evaluate(async () => {
            const { state } = await import('/js/store.js');
            state.currentUserRole = 'vp';
            document.getElementById('draftSection').style.display = 'none';
        });
        await page.locator('#navApproval').click();
        const load = (rows) => page.evaluate(async (rows) => {
            const all = window.__rows('approvals');
            all.splice(0, all.length, ...rows);
            const { loadApprovals } = await import('/js/features/approvals.js');
            loadApprovals();
        }, rows);
        const viewOpen = () => page.locator('#approvalViewArea').isVisible();
        const openA = async () => {
            await page.locator('#tab6 [data-action="setApprovalTab"][data-tab="pending"]').click();
            await page.locator('#tab6 [data-action="setApprovalTypeFilter"][data-type="all"]').click();
            await page.locator('#tab6 [data-action="viewApproval"][data-id="appr-a"]').click();
            assert.ok(await viewOpen(), 'A 를 열지 못했다');
            assert.ok(await page.locator('#approvalActionArea').getByRole('button', { name: '승인', exact: true }).isVisible(), 'A 의 승인 버튼이 없다');
        };
        await load([A, B]);

        await check('A 를 연 채 완료 탭으로 → 상세·승인 버튼이 닫힌다', async () => {
            await openA();
            await page.locator('#tab6 [data-action="setApprovalTab"][data-tab="finalized"]').click();
            assert.equal(await viewOpen(), false, '완료 탭인데 대기 문서 A 의 승인 버튼이 남았다');
        });
        await check('A 를 연 채 지출 걸러보기 → 닫힌다', async () => {
            await openA();
            await page.locator('#tab6 [data-action="setApprovalTypeFilter"][data-type="expense"]').click();
            assert.equal(await viewOpen(), false, '지출만 보는데 기안 A 의 승인 버튼이 남았다');
        });
        await check('A 를 연 채 전체 걸러보기 → 그대로 열려 있다(괜히 닫지 않는다)', async () => {
            await openA();
            await page.locator('#tab6 [data-action="setApprovalTypeFilter"][data-type="all"]').click();
            assert.equal(await viewOpen(), true);
        });
        await check('다른 화면에서 A 가 지워짐 → 닫힌다', async () => {
            await openA();
            await load([B]);
            const open = await viewOpen();
            await load([A, B]);   // 실패해도 뒤 항목이 A 를 찾을 수 있게 먼저 되돌린다
            assert.equal(open, false, '지워진 문서의 승인 버튼이 남았다');
        });
        await check('목록을 숨긴 화면(소장 모바일)에서 목록이 갱신돼도 열린 문서는 닫지 않는다', async () => {
            await openA();
            await page.evaluate(() => { document.querySelector('#tab6 .appr-left').style.display = 'none'; });
            await load([A, B]);
            const still = await viewOpen();
            await page.evaluate(() => { document.querySelector('#tab6 .appr-left').style.display = ''; });
            assert.equal(still, true, '목록이 숨겨졌다는 이유로 열린 문서를 닫았다');
        });
        await check('승인 확인창에 문서 제목이 보인다', async () => {
            await openA();
            await page.locator('#approvalActionArea').getByRole('button', { name: '승인', exact: true }).click();
            const msg = await page.locator('#uiModalMsg').textContent();
            await page.locator('#modalCancel').click();
            assert.ok(msg.includes('복도등 교체 기안'), `확인창: "${msg}"`);
        });
        await check('키보드 — 문서 줄에 Tab 으로 가고 Enter 로 연다(QA 12-01 §4)', async () => {
            await page.evaluate(() => { document.getElementById('approvalViewArea').style.display = 'none'; });
            await page.locator('#tab6 [data-action="setApprovalTab"][data-tab="pending"]').focus();
            const row = page.locator('#tab6 [data-action="viewApproval"][data-id="appr-a"]');
            await row.focus();
            assert.equal(await row.evaluate((el) => el === document.activeElement), true, '문서 줄에 초점이 가지 않는다');
            await page.keyboard.press('Enter');
            assert.ok(await viewOpen(), 'Enter 로 문서가 열리지 않는다');
        });
        assert.deepEqual(app.errs, [], '페이지 오류');
        await app.close();
    } finally { await browser.close(); }
    console.log(fails ? `★${fails}건 실패` : '전부 통과 (7항목)');
    process.exitCode = fails ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
