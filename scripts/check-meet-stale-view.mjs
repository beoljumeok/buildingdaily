// 관리단이 열어 둔 공유 회의록이 다른 세션에서 고쳐지거나 지워지면 본문·인쇄 버튼이 닫히는가 — QA 12-01 §4
//   회장이 연 회의록의 결의 금액을 소장이 20만→10만 원으로 고쳐도, 열린 본문과 인쇄창엔 20만 원이 남았다.
// 실행: node scripts/check-meet-stale-view.mjs            (머테이션: --mutate → 실패해야 정상)
// 실제 화면을 로컬 가짜 DB 위에 띄운다(lib/fake-app.mjs). 예시 문서만 쓴다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const M = { _id: 'meet-a', title: '11월 정기회의', date: '2026-11-26', status: '최종저장', html: '<p>결의 금액 200,000원</p>', timestamp: new Date('2026-11-26T10:00:00') };
const M2 = { ...M, html: '<p>결의 금액 100,000원</p>' };

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    let fails = 0;
    const check = async (name, run) => {
        try { await run(); console.log('PASS ' + name); } catch (e) { fails++; console.error('FAIL ' + name + '\n  ' + e.message.split('\n')[0]); }
    };
    try {
        const app = await openFakeApp(browser, MUTATE ? ['meetings.js', '        closeMeetIfChanged();\r\n', ''] : null);
        assert.ok(app.hit(), '머테이션 위치를 못 찾았다 — 검사가 헛돈다');
        const { page } = app;
        await page.evaluate(async () => { (await import('/js/store.js')).state.currentUserRole = 'president'; });
        const load = (rows) => page.evaluate(async (rows) => {
            const all = window.__rows('meetings');
            all.splice(0, all.length, ...rows);
            (await import('/js/features/meetings.js')).loadMeetings();
            await new Promise((r) => setTimeout(r, 50));
        }, rows);
        const open = () => page.evaluate(async () => (await import('/js/features/approvals.js')).viewApproval('meet-a', 'meeting'));
        const viewOpen = () => page.evaluate(() => document.getElementById('meetViewArea').style.display !== 'none');

        await check('같은 회의록이 다시 들어와도(내용 그대로) 닫지 않는다', async () => {
            await load([M]); await open();
            await load([M]);
            assert.equal(await viewOpen(), true);
        });
        await check('다른 세션이 금액을 고침 → 옛 본문·인쇄 버튼이 닫힌다', async () => {
            await load([M]); await open();
            await load([M2]);
            assert.equal(await viewOpen(), false, '고쳐진 회의록의 옛 본문(20만 원)이 남았다');
        });
        await check('다른 세션이 지움 → 닫힌다', async () => {
            await load([M]); await open();
            await load([]);
            assert.equal(await viewOpen(), false, '지워진 회의록의 본문·인쇄 버튼이 남았다');
        });
        await check('임시저장으로 돌아감(관리단에겐 안 보임) → 닫힌다', async () => {
            await load([M]); await open();
            await load([{ ...M, status: '임시저장' }]);
            assert.equal(await viewOpen(), false);
        });
        assert.deepEqual(app.errs, [], '페이지 오류');
        await app.close();
    } finally { await browser.close(); }
    console.log(fails ? `★${fails}건 실패` : '전부 통과 (4항목)');
    process.exitCode = fails ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
