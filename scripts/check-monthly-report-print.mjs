// 실제 결재함 → 월별 보고서 → 월 이동 → 인쇄 버튼을 누른다. Firestore는 로컬 모형이다.
// --pdf-output <파일명>을 지정하면 검증한 인쇄 창의 A4 PDF도 저장한다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const args = process.argv.slice(2);
const pdfPath = args.includes('--pdf-output') ? args[args.indexOf('--pdf-output') + 1] : undefined;
const browser = await chromium.launch({ channel: 'msedge' });
let app;
let failed = 0;
function check(name, actual, expected) {
    const ok = Object.is(actual, expected);
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` (실제 ${actual}, 기대 ${expected})`}`);
    if (!ok) failed++;
}

try {
    app = await openFakeApp(browser);
    const { page } = app;
    const { earlier, current, later } = await page.evaluate(async () => {
        const { db, setAptName } = await import('/js/api/firebase.js');
        setAptName('예시 단지');
        const { getThisMonthStr } = await import('/js/features/monthlyReport.js');
        const current = getThisMonthStr();
        const [year, month] = current.split('-').map(Number);
        const shift = delta => new Date(year, month - 1 + delta, 15).toLocaleDateString('sv-SE').slice(0, 7);
        const earlier = shift(-1), later = shift(1);
        window.__rows('maintHistory').push(
            { _id: 'older', date: earlier + '-10', name: 'QA-MONTH-EARLIER', company: '예시 업체', amount: 120000 },
            { _id: 'current', date: current + '-10', name: 'QA-MONTH-CURRENT', company: '예시 업체', amount: 250000 },
        );
        const gates = new Map();
        const reads = {};
        window.__holdReport = (month, refuse = false) => {
            let release;
            const gate = new Promise(resolve => { release = resolve; });
            gates.set(month, { gate, release, refuse });
        };
        window.__releaseReport = month => { const held = gates.get(month); gates.delete(month); held.release(); };
        window.__reportReads = reads;
        const collection = db.collection;
        db.collection = name => {
            const root = collection(name);
            if (name !== 'apartments') return root;
            return { ...root, doc(id) {
                const apt = root.doc(id);
                return { ...apt, collection(table) {
                    const col = apt.collection(table);
                    if (table !== 'maintHistory') return col;
                    return { ...col, where(field, op, start) {
                        const rangeStart = col.where(field, op, start);
                        return { ...rangeStart, where(field2, op2, end) {
                            const q = rangeStart.where(field2, op2, end);
                            return { ...q, async get() {
                                const month = start.slice(0, 7);
                                const held = gates.get(month);
                                if (held) await held.gate;
                                reads[month] = (reads[month] || 0) + 1;
                                if (held?.refuse) throw new Error('시험용 최신 월 읽기 실패');
                                return q.get();
                            } };
                        } };
                    } };
                } };
            } };
        };
        // 실제 인쇄 창과 document.write를 유지하고, 시스템 대화상자 호출만 가로챈다.
        const open = window.open.bind(window);
        window.__monthlyPopupCount = 0;
        window.open = (...args) => {
            const win = open(...args);
            if (win) {
                window.__monthlyPopupCount++;
                win.print = () => { win.__monthlyPrintCalled = true; };
            }
            return win;
        };
        return { earlier, current, later };
    });

    const korean = month => {
        const [y, m] = month.split('-').map(Number);
        return `${y}년 ${m}월`;
    };
    const label = page.locator('#monthlyReportMonthLabel');
    const body = page.locator('#monthlyReportPrintArea');
    const maint = page.locator('#monthlyReportMaint');
    const print = page.getByRole('button', { name: '인쇄 / PDF 저장', exact: true }).and(page.locator('#tabMonthly button'));
    const prev = page.getByRole('button', { name: '이전 달', exact: true }).and(page.locator('#tabMonthly button'));
    const next = page.getByRole('button', { name: '다음 달', exact: true }).and(page.locator('#tabMonthly button'));
    const openCount = () => page.evaluate(() => window.__monthlyPopupCount);
    const readMonth = (month, count = 1) => page.waitForFunction(([m, n]) => window.__reportReads[m] >= n, [month, count]);
    const selectedMonth = () => label.textContent();
    async function printMonth(month, include, exclude, path) {
        const popupPromise = page.waitForEvent('popup');
        await print.click();
        const popup = await popupPromise;
        await popup.waitForFunction(() => window.__monthlyPrintCalled === true);
        check(`${month} 인쇄 창 제목과 선택 월 일치`, await popup.locator('h1').textContent(), korean(month) + ' 업무 활동 보고');
        const printed = await popup.locator('body').innerText();
        check(`${month} 인쇄 본문에 선택 월의 자료만 있음`, printed.includes(include) && !printed.includes(exclude), true);
        const pdf = await popup.pdf({ path, preferCSSPageSize: true, printBackground: true });
        check(`${month} 실제 인쇄 창에서 PDF 출력`, pdf.subarray(0, 5).toString(), '%PDF-');
        await popup.close();
    }

    await page.locator('#navApproval').click();
    await page.locator('#tab6 .hub-tab[data-tab="tabMonthly"]').click();
    await maint.getByText('QA-MONTH-CURRENT').waitFor({ state: 'visible' });

    // 이전 달(A)의 응답을 붙잡고 다시 이번 달(B)을 고른다.
    await page.evaluate(m => window.__holdReport(m), earlier);
    await prev.click();
    check('이전 달 선택 표시', await selectedMonth(), korean(earlier));
    check('조회 중 지난 본문 숨김', await body.isVisible(), false);
    check('조회 중 인쇄 버튼 비활성', await print.isDisabled(), true);
    // 옛 전역 오버레이에서도 실제 버튼의 키보드 활성화로 같은 경합을 재현한다.
    if (await page.locator('#loadingOverlay').isVisible()) await next.press('Enter');
    else await next.click();
    await readMonth(current, 2);
    await maint.getByText('QA-MONTH-CURRENT').waitFor({ state: 'visible' });
    await page.evaluate(m => window.__releaseReport(m), earlier);
    await readMonth(earlier);
    check('응답 순서가 바뀌어도 마지막 선택 월 유지', await selectedMonth(), korean(current));
    check('늦은 이전 달 응답 뒤에도 이번 달 본문', (await maint.textContent()).includes('QA-MONTH-CURRENT'), true);
    check('이전 달 자료가 다시 나타나지 않음', (await maint.textContent()).includes('QA-MONTH-EARLIER'), false);

    await printMonth(current, 'QA-MONTH-CURRENT', 'QA-MONTH-EARLIER');

    if (await page.locator('#monthlyReportLoadState').count()) {
        await page.evaluate(m => window.__holdReport(m, true), earlier);
        await prev.click();
        await next.click();
        await readMonth(current, 3);
        await maint.getByText('QA-MONTH-CURRENT').waitFor({ state: 'visible' });
        await page.evaluate(m => window.__releaseReport(m), earlier);
        await readMonth(earlier, 2);
        check('예전 조회가 뒤늦게 실패해도 인쇄 가능', await print.isEnabled(), true);
        check('예전 조회 실패 안내가 현재 보고서에 나오지 않음', await page.locator('#monthlyReportLoadState').isVisible(), false);
        await prev.click();
        await readMonth(earlier, 3);
        await maint.getByText('QA-MONTH-EARLIER').waitFor({ state: 'visible' });
        await printMonth(earlier, 'QA-MONTH-EARLIER', 'QA-MONTH-CURRENT', pdfPath);
        await next.click();
        await readMonth(current, 4);
    }

    // 다음 달(C) 조회가 실패하면 예전 PDF를 다시 열면 안 된다.
    await page.evaluate(m => window.__holdReport(m, true), later);
    await next.click();
    await page.evaluate(m => window.__releaseReport(m), later);
    await readMonth(later);
    const inlineError = page.locator('#monthlyReportLoadMessage');
    if (await inlineError.count()) {
        await page.getByText('보고서를 불러오지 못했어요.', { exact: true }).waitFor({ state: 'visible' });
    } else {
        await page.locator('#modalConfirm').click();
    }
    check('실패한 달 선택 표시 유지', await selectedMonth(), korean(later));
    check('실패 뒤 지난 보고서 숨김', await body.isVisible(), false);
    check('실패 뒤 인쇄 버튼 비활성', await print.isDisabled(), true);
    const before = await openCount();
    const printBox = await print.boundingBox();
    assert.ok(printBox);
    await page.mouse.click(printBox.x + printBox.width / 2, printBox.y + printBox.height / 2);
    check('실패 뒤 인쇄 버튼에서 팝업 없음', await openCount(), before);
    check('실패 뒤 인쇄를 눌러도 선택 월 유지', await selectedMonth(), korean(later));

    const retry = page.getByRole('button', { name: '다시 불러오기', exact: true });
    if (await retry.isVisible()) {
        await retry.click();
        await readMonth(later, 2);
        await page.locator('#monthlyReportEmpty').waitFor({ state: 'visible' });
        check('같은 달 다시 불러오면 빈 달을 정확히 표시', await selectedMonth(), korean(later));
        check('빈 달 조회가 성공하면 인쇄 가능', await print.isEnabled(), true);
    } else check('실패한 달 다시 불러오기 버튼', false, true);

    assert.deepEqual(app.errs, []);
} finally {
    await app?.close();
    await browser.close();
}
process.exitCode = failed ? 1 : 0;
