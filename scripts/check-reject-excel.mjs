// 12-23 UX 점검에서 고친 두 가지를 실제 화면 코드로 잰다 — 실행: node scripts/check-reject-excel.mjs [--mut]
//   ① 반려된 문서가 소장 '오늘'과 결재함 빨간 숫자에 뜨고, 눌러 열면 빠지는가 (PC 새 화면 · 휴대폰 새 화면 · 휴대폰 옛 화면)
//   ② 업무일지 엑셀에 하루 사진이 6장 이상이어도 전부, 겹치지 않게 들어가고, 못 받은 사진은 말하는가 (만든 파일을 ExcelJS 로 다시 읽는다)
//   --mut 는 고친 것을 되돌린 판에서 검사가 실제로 빨개지는지 본다.
import assert from 'node:assert';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const DAY = new Date(Date.now() - 2 * 864e5).toLocaleDateString('sv-SE');

async function open(browser, W, v2, mut) {
    const app = await openFakeApp(browser, mut), { page } = app;
    await page.setViewportSize({ width: W, height: 844 });
    await page.evaluate(async ([v2, W, day]) => {
        const { state } = await import('/js/store.js');
        document.body.classList.toggle('ui-v2', v2);
        document.getElementById('mainDashboard').toggleAttribute('data-manager-mobile', !v2);
        state.currentUserRole = 'manager';
        // 운영의 옛 문서 모양 — approvalRound·이유 칸이 없다
        window.__rows('approvals').splice(0, Infinity,
            { _id: 'wait', title: '진행중 문서', date: day, status: '대기', vpStatus: '대기', presStatus: '대기', timestamp: 3, html: '<p>a</p>', rawData: {} },
            { _id: 'rej', title: '반려된 <b>문서</b>', date: day, status: '반려', vpStatus: '반려', presStatus: '대기', timestamp: 2, html: '<p>b</p>', rawData: {} },
            { _id: 'ok', title: '승인된 문서', date: day, status: '승인', vpStatus: '승인', presStatus: '승인', timestamp: 1, html: '<p>c</p>', rawData: {} });
        (await import('/js/features/approvals.js')).loadApprovals();
        (await import('/js/features/today.js')).initTodayListeners();
        const el = document.createElement('div'); el.dataset.tab = 'tabToday'; (await import('/js/navigation.js')).changeTabAction(el);
    }, [v2, W, DAY]);
    await page.waitForTimeout(700);
    return app;
}

async function checkReject(browser, name, W, v2, mut) {
    const app = await open(browser, W, v2, mut), { page } = app;
    try {
        const read = () => page.evaluate(() => ({
            rows: [...document.querySelectorAll('#tabToday [data-open-id="rej"]')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()),
            badge: document.querySelector('.m-tabbar .hub-badge, .hub-badge')?.textContent,
        }));
        const a = await read();
        assert.ok(a.rows.length >= 1 && a.rows.every((t) => t.includes('반려된 <b>문서</b>')), `${name}: 반려 줄이 '오늘'에 없다 ${JSON.stringify(a)}`);
        assert.strictEqual(a.badge, '2', `${name}: 빨간 숫자 = 진행중 1 + 반려 1 이어야 한다`);
        // 휴대폰 새 화면은 둘째 장에 있다 — 줄이 화면에 실제로 보이게 넘긴 뒤 누른다
        if (W < 700 && v2) await page.locator('.tdm-c-dot[data-slide="1"]').first().click({ force: true });
        await page.locator('#tabToday [data-open-id="rej"]:visible').first().click({ timeout: 5000 });
        await page.waitForTimeout(600);
        const b = await page.evaluate(() => ({ 열린문서: document.getElementById('approvalViewArea').dataset.openId, 보임: document.getElementById('approvalViewArea').style.display,
            탭: document.querySelector('#tab6 .record-complaint-tab.active')?.dataset.tab }));
        assert.deepStrictEqual(b, { 열린문서: 'rej', 보임: 'block', 탭: 'rejected' }, `${name}: 누르면 '반려' 탭에서 그 문서가 열려야 한다`);
        await page.evaluate(async () => { const el = document.createElement('div'); el.dataset.tab = 'tabToday'; (await import('/js/navigation.js')).changeTabAction(el); });
        await page.waitForTimeout(400);
        assert.deepStrictEqual(await read(), { rows: [], badge: '1' }, `${name}: 열어 본 반려는 '오늘'과 숫자에서 빠져야 한다`);
        assert.deepStrictEqual(app.errs, [], `${name}: 페이지 오류`);
        assert.ok(app.hit(), '머테이션 글자를 못 찾았다');
    } finally { await app.close(); }
}

async function checkExcel(browser, mut) {
    const app = await open(browser, 1440, true, mut), { page } = app;
    try {
        const r = await page.evaluate(async (day) => {
            const { state } = await import('/js/store.js');
            const { loadExcelLib } = await import('/js/utils/dom.js');
            const png = await (await fetch('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')).blob();
            const url = () => URL.createObjectURL(png);
            const next = new Date(new Date(day).getTime() + 864e5).toLocaleDateString('sv-SE');
            const month = day.slice(0, 7), d2 = next.slice(0, 7) === month ? next : month + '-01';
            state.logsData = [{ date: day, content: '가', workPhotos: Array.from({ length: 12 }, url) }, { date: d2, content: '나', workPhotos: [url(), '/없는사진.jpg', url()] }];
            const sm = document.getElementById('searchMonth'); sm.value = month;
            await loadExcelLib();
            let blob = null; window.saveAs = (b) => { blob = b; };
            await (await import('/js/features/excel.js')).downloadExcel();
            const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await blob.arrayBuffer());
            const ws = wb.getWorksheet('첨부사진');
            return { at: ws.getImages().map((i) => `${i.range.tl.nativeRow}:${i.range.tl.nativeCol}`), alert: document.getElementById('uiModalMsg').textContent,
                 dates: ws.getColumn(1).values.filter((v) => /일 \(/.test(v)).length };
        }, DAY);
        assert.strictEqual(r.at.length, 14, `사진 12 + 2장이 전부 들어가야 한다(지금 ${r.at.length}장)`);
        assert.strictEqual(new Set(r.at).size, 14, '사진이 같은 칸에 겹쳤다 ' + r.at.join(' '));
        assert.ok(r.at.every((p) => { const c = +p.split(':')[1]; return c >= 1 && c <= 5; }), '사진이 B~F 칸 밖으로 나갔다');
        assert.ok(/사진 1장은 불러오지 못해/.test(r.alert), '못 받은 사진을 말하지 않았다: ' + r.alert);
        assert.deepStrictEqual(app.errs, [], '페이지 오류');
        assert.ok(app.hit(), '머테이션 글자를 못 찾았다');
    } finally { await app.close(); }
}

const browser = await chromium.launch({ channel: 'msedge' });
try {
    if (process.argv.includes('--mut')) {
        const muts = [
            ['오늘에 반려 줄 없음(옛 동작)', () => checkReject(browser, 'PC', 1440, true, ['todayFeed.js', 'if (isRejected(a)) rejects.push', 'if (false) rejects.push'])],
            ['숫자가 반려를 안 셈(옛 동작)', () => checkReject(browser, 'PC', 1440, true, ['approvals.js', "state.currentUserRole === 'manager' ? newRejects(state.approvalsData).length : 0", '0'])],
            ['열어도 안 빠짐', () => checkReject(browser, 'PC', 1440, true, ['approvals.js', 'markRejectSeen(doc); ', ''])],
            ['엑셀 5장 제한(옛 동작)', () => checkExcel(browser, ['excel.js', 'const allPhotos = [...(log.workPhotos || [])];', 'const allPhotos = [...(log.workPhotos || [])].slice(0, 5);'])],
            ['엑셀 줄바꿈 없음 → 겹침', () => checkExcel(browser, ['excel.js', ' + Math.floor(placed / PER_ROW)', ''])],
            ['못 받은 사진을 안 셈', () => checkExcel(browser, ['excel.js', 'missingPhotos++; ', ''])],
        ];
        const out = await Promise.all(muts.map(async ([n, f]) => { try { await f(); return `✗ ${n}: 검사가 못 잡았다`; } catch (e) { return `${e.code === 'ERR_ASSERTION' && !/머테이션/.test(e.message) ? '✓' : '✗'} ${n} → ${String(e.message).split('\n')[0].slice(0, 110)}`; } }));
        console.log(out.join('\n')); if (out.some((l) => l[0] === '✗')) process.exitCode = 1;
    } else {
        await Promise.all([checkReject(browser, 'PC 새 화면', 1440, true), checkReject(browser, '휴대폰 새 화면', 390, true), checkReject(browser, '휴대폰 옛 화면', 390, false), checkExcel(browser)]);
        console.log('OK — 반려 알림 3화면 · 엑셀 사진 14/14장');
    }
} catch (e) { console.error(e.message || e); process.exitCode = 1; } finally { await browser.close(); }
