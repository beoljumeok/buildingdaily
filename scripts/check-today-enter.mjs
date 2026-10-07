// 오늘 적기 입력창 — Enter 는 줄바꿈, 전송은 '적기' 버튼으로만 (2026-09-11 사용자 지시)
//   실행: node scripts/check-today-enter.mjs   (로컬 서버 5599 필요)
//
// 왜: Enter=전송이던 시절엔 소장이 줄을 나눌 방법이 없어 여러 일을 한 덩어리로 쳤고,
//     그 한 덩어리가 모델 안에서 서로 간섭해 뜻이 바뀌었다(2줄부터 깨짐 — measure-batch-interference).
//     이제 줄바꿈이 소장이 직접 나눈 업무 경계이고, 그대로 AI 처리까지 가야 한다.
//
// ★실제 키를 누른다(Playwright keyboard). CDP 로 keyDown 만 쏘면 줄바꿈 문자가 안 들어가서
//   **옛 코드에서도 막힌 적 없는 Shift+Enter 조차 실패**한다 — 그 도구로는 이걸 못 잰다(2026-09-11 실측).
import assert from 'node:assert';
import { chromium } from 'playwright-core';
import { bootApp } from './lib/boot-fake-app.mjs';

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
        const errs = [];
        page.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
        await page.goto('http://localhost:5599', { waitUntil: 'networkidle' });
        await bootApp(page);
        await page.evaluate(async () => {
            const dom = await import('/js/utils/dom.js');
            const today = await import('/js/features/today.js');
            dom.changeTab('tabToday', null);
            await today.onTodayTabEnter();
        });
        await page.waitForTimeout(300);
        const msgs = () => page.evaluate(async () => (await import('/js/store.js')).state.todayMsgs.length);
        const before = await msgs();

        const input = page.locator('#todayInput');
        await input.click();
        const h1 = await input.evaluate((el) => el.getBoundingClientRect().height);
        await page.keyboard.type('순찰 돌았음');
        await page.keyboard.press('Enter');
        await page.keyboard.type('형광등 교체함');
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.type('끝');

        let value = await input.inputValue();
        assert.equal(value, '순찰 돌았음\n형광등 교체함\n끝',
            `① Enter/Shift+Enter 가 줄바꿈이 아니다: ${JSON.stringify(value)}`);
        assert.equal(await msgs(), before, '② Enter 로 전송됐다 — 전송은 버튼으로만이어야 한다');
        // PC는 처음부터 여러 줄이 보인다. 그 높이를 넘는 긴 입력에서 실제로 늘어나는지 잰다.
        value += '\n' + Array.from({ length: 6 }, (_, i) => `추가 업무 ${i + 1}`).join('\n');
        await input.fill(value);
        const h2 = await input.evaluate((el) => el.getBoundingClientRect().height);
        assert.ok(h2 > h1, `③ 줄을 나눴는데 입력칸이 안 늘었다(${h1} → ${h2})`);

        // ── 버튼으로 보내면 줄바꿈이 그대로 처리 경로에 들어가는가 ──
        // AI 호출은 가짜 앱에서 로그인 토큰이 없어 실패한다 → 원문 그대로 초안(§4.14 강등).
        // 그 초안의 원문(rawInput)과 말풍선에 줄바꿈이 살아 있어야 한다.
        await page.click('#todaySendBtn');
        await page.waitForFunction(async () => (await import('/js/store.js')).state.todayMsgs.length > 0, null, { timeout: 15000 });
        await page.waitForFunction(async () => !(await import('/js/store.js')).state.todayBusy, null, { timeout: 15000 });
        const got = await page.evaluate(async () => {
            const { state } = await import('/js/store.js');
            const me = state.todayMsgs.find((m) => m.role === 'user');
            return {
                bubble: me ? me.content : null,
                raws: state.todayDrafts.map((d) => d.rawInput),
                inputAfter: document.getElementById('todayInput').value,
                bubbleLines: document.querySelector('.tdy6-me')
                    ? getComputedStyle(document.querySelector('.tdy6-me')).whiteSpace : '',
            };
        });
        assert.equal(got.bubble, value, `④ 말풍선에 들어간 원문이 다르다: ${JSON.stringify(got.bubble)}`);
        assert.ok(got.raws.length && got.raws.every((r) => r === value),
            `⑤ 초안의 원문(rawInput)에서 줄바꿈이 사라졌다: ${JSON.stringify(got.raws)}`);
        assert.equal(got.inputAfter, '', '⑥ 보낸 뒤 입력창이 안 비워졌다');
        assert.equal(got.bubbleLines, 'pre-wrap', '⑦ 말풍선이 줄바꿈을 안 보여 준다 — 소장이 자기가 나눈 줄을 못 본다');

        assert.deepEqual(errs, [], `페이지 오류: ${errs.join(' / ')}`);
        console.log('check-today-enter OK — Enter·Shift+Enter 줄바꿈 · Enter 로 전송 안 됨 · 버튼 전송 시 줄바꿈 보존');
    } finally {
        await browser.close();
    }
}
main().catch((e) => { console.error(e.message || e); process.exitCode = 1; });
