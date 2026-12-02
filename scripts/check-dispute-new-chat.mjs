// 분쟁 도우미 — 답을 기다리는 사이 '새 상담'을 열면 이전 질문의 늦은 답이 새 상담에 붙지 않는가 (QA 12-01 §7)
// 실행: node scripts/check-dispute-new-chat.mjs        (머테이션: --mutate → 실패해야 정상)
// 실제 화면(dispute.js)을 로컬 가짜 앱 위에 띄우고 disputeChat 응답만 손으로 늦춘다. 예시 질문만 쓴다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    let fails = 0;
    const check = async (name, run) => {
        try { await run(); console.log('PASS ' + name); } catch (e) { fails++; console.error('FAIL ' + name + '\n  ' + e.message.split('\n')[0]); }
    };
    try {
        const app = await openFakeApp(browser, MUTATE ? ['dispute.js', 'if (my !== chatSeq) return;   // 그사이 새 상담', 'if (false) return;   // 그사이 새 상담'] : null);
        assert.ok(app.hit(), '머테이션 위치를 못 찾았다 — 검사가 헛돈다');
        const { page } = app;
        await page.evaluate(() => {
            // disputeChat 만 손으로 풀어 주는 응답으로 바꾼다(그 밖의 요청은 원래대로)
            const real = window.fetch;
            window.__answers = [];
            window.fetch = (url, opt) => String(url).includes('disputeChat')
                ? new Promise((resolve) => window.__answers.push((reply) => resolve(new Response(JSON.stringify({ reply, refs: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))))
                : real(url, opt);
        });
        const ask = (q) => page.evaluate(async (q) => {
            const m = await import('/js/features/dispute.js');
            document.getElementById('dspInput').value = q;
            m.sendDisputeMsg();
            await new Promise((r) => setTimeout(r, 300));
        }, q);
        const thread = () => page.evaluate(() => document.getElementById('dspThread').textContent);

        await check('기다리는 중 새 상담 → 이전 답이 새 상담에 안 붙고, 보내기 버튼이 풀린다', async () => {
            await ask('관리비 연체 가산금 상한이 있나요');
            await page.evaluate(async () => { const m = await import('/js/features/dispute.js'); m.newDisputeChat(); });
            await page.locator('#modalConfirm').click();
            await page.evaluate(() => window.__answers.shift()('이전 질문의 답'));
            await page.waitForTimeout(400);
            assert.ok(!(await thread()).includes('이전 질문의 답'), '이전 답이 새 상담에 붙었다');
            const kept = await page.evaluate(async () => (await import('/js/store.js')).state.disputeMsgs.map((m) => m.content).join('|'));
            assert.ok(!kept.includes('이전 질문의 답'), '화면엔 없지만 대화 기록에 이전 답이 들어갔다(다음 질문 때 튀어나온다): ' + kept);
            assert.equal(await page.locator('#dspSendBtn').isDisabled(), false, '보내기 버튼이 잠긴 채다');
        });
        await check('새 상담의 질문은 정상으로 답을 받는다', async () => {
            await ask('주차 구역 분쟁은 누가 정하나요');
            await page.evaluate(() => window.__answers.shift()('새 질문의 답'));
            await page.waitForTimeout(1500);   // 타자기 연출
            assert.ok((await thread()).includes('새 질문의 답'), await thread());
            assert.ok(!(await thread()).includes('이전 질문의 답'), '다음 질문 때 이전 답이 튀어나왔다');
        });
        assert.deepEqual(app.errs, [], '페이지 오류');
        await app.close();
    } finally { await browser.close(); }
    console.log(fails ? `★${fails}건 실패` : '전부 통과 (2항목)');
    process.exitCode = fails ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
