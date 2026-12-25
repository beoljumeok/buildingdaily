// 결재함 반려 묶음 · 완료/반려 찾기 · 관리단 상태 칸(12-07 결재선 칸 대신 '회장 결재 대기 · N일') — 실제 결재함 화면을 가짜 DB 위에 띄워 잰다.
// 실행: node scripts/check-approval-search.mjs            (머테이션: --mutate → 반려가 완료로 섞이게 바꿔 빨개져야 정상)
//   12-25 추가 머테이션: --mutate=hidden(안 보이는 찾기 칸이 진행중을 거르던 옛 코드) · --mutate=phone(휴대폰에서 숨김이 지던 옛 코드)
// ★옛 데이터 모양을 일부러 섞는다(관문 1): vpStatus·presStatus·rawData 가 없는 문서 — 운영에 그런 옛 결재가 있다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUT = (process.argv.find((a) => a.startsWith('--mutate')) || '').replace('--mutate', '').slice(1);
const MUTATE = process.argv.some((a) => a.startsWith('--mutate'));
const MUTS = {
    '': ['approvals.js', "const rejected = done && statusText === '반려';", 'const rejected = false;'],
    hidden: ['approvals.js', "!el || getComputedStyle(el).display === 'none' ? ''", "!el ? ''"],
    phone: ['approvals.js', "'none', 'important'));", "'none'));"],
};
const OLD = { _id: 'old', title: '옥상 방수 기안', date: '2026-03-02', status: '대기', html: '<p>옛 문서</p>' };   // 상태 필드 없음
const DONE = { _id: 'done', title: '소화기 구입 지출', date: '2026-11-20', type: 'expense', rawData: { expTitle: '소화기', docNo: '한빛 2026-07' },
    status: '승인', vpStatus: '승인', presStatus: '승인', html: '<p>지출</p>' };
const DONE2 = { _id: 'done2', title: '복도등 교체 기안', date: '2026-10-01', status: '승인', vpStatus: '승인', presStatus: '승인', html: '<p>기안</p>' };
// 관리단 표(12-06): 최근 '내 차례' 하나 · 부회장 차례 하나 — 날짜는 실행일 기준 상대값(§8-11)
const _noon = new Date(); _noon.setHours(12, 0, 0, 0);
const _day = (n) => new Date(_noon.getTime() - n * 864e5).toLocaleDateString('sv-SE');
const NEWP = { _id: 'newp', title: '최근 결재 요청', date: _day(2), status: '대기', vpStatus: '승인', presStatus: '대기', html: '<p>x</p>' };
const VPW = { _id: 'vpw', title: '부회장 차례 문서', date: _day(1), status: '대기', vpStatus: '대기', presStatus: '승인', html: '<p>x</p>' };
const REJ = { _id: 'rej', title: '외벽 도색 기안', date: '2026-11-28', status: '반려', vpStatus: '승인', presStatus: '반려', html: '<p>반려</p>' };

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    let fails = 0, app;
    const check = async (name, run) => {
        try { await run(); console.log('PASS ' + name); } catch (e) { fails++; console.error('FAIL ' + name + '\n  ' + e.message.split('\n')[0]); }
    };
    try {
        app = await openFakeApp(browser, MUTATE ? MUTS[MUT] : null);
        assert.ok(app.hit(), '머테이션 위치를 못 찾았다 — 검사가 헛돈다');
        const { page } = app;
        await page.evaluate(async () => {
            const { state } = await import('/js/store.js');
            state.currentUserRole = 'president';
            document.getElementById('draftSection').style.display = 'none';
        });
        await page.locator('#navApproval').click();
        await page.evaluate(async (rows) => {
            window.__rows('approvals').splice(0, Infinity, ...rows);
            (await import('/js/features/approvals.js')).loadApprovals();
        }, [NEWP, VPW, OLD, DONE, DONE2, REJ]);
        const tab = (t) => page.locator(`#tab6 [data-action="setApprovalTab"][data-tab="${t}"]`).click();
        const ids = (box) => page.$$eval(`#${box} .appr-row`, (rs) => rs.filter((r) => getComputedStyle(r).display !== 'none').map((r) => r.dataset.id));   // ★붙인 값이 아니라 실제로 숨었는지 — 휴대폰 스타일이 숨김을 이겼는데도 초록이었다(12-25)
        const search = page.locator('#approvalSearch');

        await check('반려는 반려 묶음에만, 완료에는 승인만', async () => {
            assert.deepEqual(await ids('approvalRejectedContainer'), ['rej']);
            assert.deepEqual((await ids('approvalFinalizedContainer')).sort(), ['done', 'done2']);
            assert.equal(await page.textContent('#approvalTabCountRejected'), '1');
            assert.equal(await page.textContent('#approvalTabCountFinalized'), '2');
        });
        await check('옛 문서(상태 필드 없음)는 진행중에 있고 목록에 결재선 원이 없다', async () => {
            assert.ok((await ids('approvalPendingContainer')).includes('old'));
            assert.equal(await page.locator('#tab6 .appr-chain').count(), 0, '결재선 원이 목록에 돌아왔다(12-07 사용자 ④: 상태 칸 한 줄)');
            assert.ok(!(await page.textContent('#tab6 .appr-thead')).includes('결재선'), '표 머리에 결재선 칸이 남았다');
        });
        await check('관리단 표: 내 차례는 오래 기다린 것부터 · 상태 칸 말이 시안대로', async () => {
            assert.deepEqual(await ids('approvalPendingContainer'), ['old', 'newp', 'vpw'], '내 차례(오래된 순) → 남의 차례');
            const st = (id) => page.textContent(`[data-id="${id}"] .appr-c-st`);
            assert.match(await st('old'), /^회장 결재 대기 · [0-9]+일$/);
            assert.equal(await st('newp'), '회장 결재 대기 · 2일');
            assert.match(await st('vpw'), /^부회장 결재 대기 · [0-9]+일$/);
            assert.ok(await page.locator('[data-id="old"] .appr-c-st.late').count(), '30일 넘은 건 late');
            assert.ok(await page.locator('[data-id="newp"] .appr-c-st.mine').count(), '내 차례는 mine(굵은 보라)');
            assert.equal(await page.locator('[data-id="vpw"] .appr-c-st.mine').count(), 0, '남의 차례는 mine 아님');
            assert.equal(await page.textContent('[data-id="done"] .appr-c-kind'), '지출품의');
            assert.equal(await page.textContent('[data-id="done"] .appr-c-amt'), '—', '옛 지출(expAmount 없음)은 빈칸 표시');
        });
        await check('문서 열람 결재선 상자: 부회장 승인 · 회장 대기 N일째 · 반려면 고리 없음', async () => {
            await page.locator('[data-id="newp"]').click();
            const line = await page.textContent('#apprOfcLine');
            assert.match(line, /관리소장.*기안/); assert.match(line, /부회장승인/); assert.match(line, /회장결재 대기 · 2일째/);
            await page.evaluate(async () => (await import('/js/features/approvals.js')).viewApproval('rej'));
            assert.equal(await page.locator('#apprOfcLine i.now').count(), 0);
            assert.match(await page.textContent('#apprOfcLine'), /회장반려/);
            await page.evaluate(() => { document.getElementById('approvalViewArea').style.display = 'none'; });
        });
        await check('끝난 건 상태 칸: 최종 승인 · 반려', async () => {
            assert.equal(await page.textContent('[data-id="done"] .appr-c-st'), '최종 승인');
            assert.equal(await page.textContent('[data-id="rej"] .appr-c-st'), '반려');
        });
        await check('찾기 칸은 진행중에서 숨고 완료·반려에서 보인다', async () => {
            await tab('pending'); assert.equal(await search.isVisible(), false);
            await tab('finalized'); assert.equal(await search.isVisible(), true);
            await tab('rejected'); assert.equal(await search.isVisible(), true);
        });
        await check('완료에서 제목·문서번호로 찾는다', async () => {
            await tab('finalized');
            await search.fill('소화기'); assert.deepEqual(await ids('approvalFinalizedContainer'), ['done']);
            await search.fill('한빛 2026-07'); assert.deepEqual(await ids('approvalFinalizedContainer'), ['done']);
            await search.fill('없는말'); assert.deepEqual(await ids('approvalFinalizedContainer'), []);
            assert.ok(await page.locator('#approvalFinalizedContainer .appr-nohit').isVisible(), '찾은 게 없다는 안내가 없다');
        });
        await check('목록이 다시 그려져도 찾던 말이 유지된다', async () => {
            await search.fill('복도');
            await page.evaluate(async () => (await import('/js/features/approvals.js')).loadApprovals());
            assert.deepEqual(await ids('approvalFinalizedContainer'), ['done2']);
            await search.fill(''); assert.equal((await ids('approvalFinalizedContainer')).length, 2);
        });
        await check('반려에서 찾는다', async () => {
            await tab('rejected');
            await search.fill('도색'); assert.deepEqual(await ids('approvalRejectedContainer'), ['rej']);
            await search.fill('소화기'); assert.deepEqual(await ids('approvalRejectedContainer'), []);
            await search.fill('');
        });
        // 12-25: 완료에서 친 말이 남아, 찾기 칸이 안 보이는 진행중에서 결재할 문서가 사라져 보였다
        await check('완료에서 찾은 말이 진행중 문서를 숨기지 않고, 완료로 돌아가면 다시 걸린다', async () => {
            await tab('finalized'); await search.fill('소화기');
            await tab('pending');
            assert.deepEqual(await ids('approvalPendingContainer'), ['old', 'newp', 'vpw'], '결재할 문서가 숨었다');
            assert.equal(await page.locator('#approvalPendingContainer .appr-nohit').count(), 0, "'찾은 문서가 없습니다'가 진행중에 떴다");
            await page.evaluate(async () => (await import('/js/features/approvals.js')).loadApprovals());
            assert.equal((await ids('approvalPendingContainer')).length, 3, '목록이 다시 그려지자 숨었다');
            await tab('finalized'); assert.deepEqual(await ids('approvalFinalizedContainer'), ['done']);
            await search.fill('');
        });
        await check('휴대폰(관리단·소장)에서도 찾은 문서만 남는다', async () => {
            await page.setViewportSize({ width: 390, height: 844 });
            for (const officer of [true, false]) {
                await page.evaluate((o) => { document.body.classList.add('ui-v2'); document.getElementById('mainDashboard').toggleAttribute('data-officer', o); }, officer);
                await tab('finalized'); await search.fill('소화기');
                assert.deepEqual(await ids('approvalFinalizedContainer'), ['done'], officer ? '관리단' : '소장');
                await tab('pending'); assert.equal((await ids('approvalPendingContainer')).length, 3, (officer ? '관리단' : '소장') + ' 진행중이 걸러졌다');
                await tab('finalized'); await search.fill('');
                assert.equal((await ids('approvalFinalizedContainer')).length, 2, '지우면 다 보여야 한다');
            }
        });
        assert.deepEqual(app.errs, [], '페이지 오류: ' + app.errs.join(' | '));
    } catch (e) { fails++; console.error('FAIL 준비 — ' + e.message.split('\n')[0]); }
    finally { await app?.close(); await browser.close(); }
    if (fails) { console.log(`✗ check-approval-search — ${fails}건 실패${MUTATE ? ' (머테이션: 빨개져야 정상)' : ''}`); process.exitCode = 1; }
    else console.log('✓ check-approval-search — 반려 묶음·찾기·관리단 상태 칸');
}
main();
