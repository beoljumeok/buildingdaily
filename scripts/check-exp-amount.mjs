// 지출품의서 금액 칸 — 2-30 (2026-10-07, 샘플위탁사 파일럿 · 본사가 목록에서 금액을 보게)
//
//   node scripts/check-exp-amount.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-exp-amount.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//   MUT=1..4 node scripts/check-exp-amount.mjs  그 머테이션 하나를 정상 모드처럼
//
// 가짜 Firestore 위에 실제 앱 코드를 띄우고(lib/fake-app.mjs) 실제로 친다·누른다.
// 지키는 것:
//   E1 입력 꼴(§4.6): 치면 콤마, 떠나면 '원', 다시 들어오면 '원'이 떨어진다(끝 글자를 지울 수 있어야 한다)
//   E2 ★같은 줄: 금액은 품의일자 줄에 붙는다 — 줄을 하나 더하면 인쇄 머리표가 길어져 서명이 2쪽으로 밀린다
//   E3 저장: rawData.expAmount 는 숫자. 안 적으면 null(0 이 아니다 — '안 적음'과 '0원'을 섞지 않는다)
//   E4 복원·초기화: 불러오면 '500,000원', 금액 없던 옛 문서는 빈칸, 결재를 올리고 나면 비워진다
//   E5 인쇄: 세로로 긴 첨부 + 금액이어도 A4 1쪽 (실제 미리보기 HTML 을 printDoc 과 같은 틀로 PDF)
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const SRC = readFileSync(new URL('../public/js/features/expenses.js', import.meta.url), 'utf8');
const EOL = SRC.includes('\r\n') ? '\r\n' : '\n';
const L = (...lines) => lines.join(EOL);
// E2 머테이션 — 금액을 따로 한 줄로 내린 사본(같은 줄에 두기 전의 모양)
const SAME_ROW = L(
    '                    ${expAmount ? html`<td style="border:1px solid #ddd; padding:12px; white-space:nowrap;">${formattedDate}</td>',
    '                    <td style="border:1px solid #ddd; padding:12px; background:#f5f5f5; width:56px; font-weight:bold;">금액</td>',
    '                    <td style="border:1px solid #ddd; padding:12px; font-weight:bold;">일금');
const OWN_ROW = L(
    '                    ${expAmount ? html`<td colspan="3" style="border:1px solid #ddd; padding:12px;">${formattedDate}</td></tr><tr>',
    '                    <td style="border:1px solid #ddd; padding:12px; background:#f5f5f5; width:56px; font-weight:bold;">금액</td>',
    '                    <td colspan="3" style="border:1px solid #ddd; padding:12px; font-weight:bold;">일금');
const RESET_AFTER_SUBMIT = L(
    '        fillExpAmount(null);',
    '        state.currentExpPhotos = [];',
    '        renderExpPhotos();',
    "        document.getElementById('expPreviewArea').style.display = 'none';");
// [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['금액을 따로 한 줄로', 'expenses.js', SAME_ROW, OWN_ROW, ['E2', 'E5']],
    ['안 적으면 0', 'expenses.js', 'return digits ? Number(digits) : null;', 'return digits ? Number(digits) : 0;', ['E3']],
    ['불러올 때 금액 누락', 'expenses.js', '    fillExpAmount(rawData.expAmount);', '', ['E4']],
    ['올린 뒤 금액 안 비움', 'expenses.js', RESET_AFTER_SUBMIT, RESET_AFTER_SUBMIT.replace('        fillExpAmount(null);' + EOL, ''), ['E4']],
];
const ONLY = process.env.MUT ? MUTS[Number(process.env.MUT) - 1] || null : null;

const until = (page, fn, arg, ms = 10000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const openExp = (page) => page.evaluate(async () => {
    const dom = await import('/js/utils/dom.js');
    dom.changeTab('tab8', null);
});
const preview = (page) => page.evaluate(async () => {
    const exp = await import('/js/features/expenses.js');
    exp.previewExpDoc(true);
    const tbl = document.querySelector('#expPreviewArea .exp-doc table');
    const rows = tbl ? [...tbl.querySelectorAll('tr')] : [];
    return { rows: rows.length, first: rows[0] ? rows[0].textContent.replace(/\s+/g, ' ').trim() : '',
        firstHtml: rows[0] ? rows[0].innerHTML : '', text: tbl ? tbl.textContent : '' };
});
// 결재 올리기 — 실제 버튼 함수 → 확인창 → 저장
const submit = (page) => page.evaluate(async () => {
    const exp = await import('/js/features/expenses.js');
    const store = await import('/js/store.js');
    const before = window.__rows('approvals').length;
    store.state.currentExpPhotos = ['https://example.invalid/receipt.jpg'];   // http 주소면 업로드를 건너뛴다(photos.js)
    exp.submitExpDoc('대기');
    await window.__confirm();
    for (let i = 0; i < 40 && window.__rows('approvals').length === before; i++) await new Promise((z) => setTimeout(z, 50));
    const rows = window.__rows('approvals');
    const last = rows[rows.length - 1];
    const field = document.getElementById('expAmount').value;
    await new Promise((z) => setTimeout(z, 100));
    await window.__confirm();   // '결재를 올렸습니다' 알림을 닫는다(안 닫으면 다음 클릭을 덮는다)
    return rows.length > before ? { raw: last.rawData, html: last.html, field } : null;
});
async function typeAmount(page, digits) {
    await clearAmount(page);
    await page.type('#expAmount', digits);
    const typed = await page.inputValue('#expAmount');
    await page.click('#expTitle');   // 떠나기(blur)
    return { typed, left: await page.inputValue('#expAmount') };
}
// 사람이 지우는 순서(누르고 → 전체 선택 → 지우기). ★page.fill('') 은 쓰지 않는다 — 선택을 먼저 하고
//   포커스를 나중에 줘서, 포커스 때 '원'을 떼는 처리(§4.6)가 선택을 풀어 버려 안 지워진다(검사 도구의 순서 문제).
async function clearAmount(page) {
    await page.click('#expAmount');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Backspace');
}
async function fillBasics(page) {
    await page.fill('#expDate', '2026-10-06');
    await page.fill('#expTitle', '지하 주차장 배수펌프 교체');
    await page.fill('#expNote', '');
}
// 세로로 긴 첨부(엑셀 내역서 캡처 비율) — check-exp-print 와 같은 최악 조건
async function tallImage(browser) {
    const p = await browser.newPage({ viewport: { width: 900, height: 1300 } });
    const rows = Array.from({ length: 28 }, (_, i) => `<tr><td>${i + 1}</td><td>지출 항목 ${i + 1}</td><td>${((i + 1) * 13700).toLocaleString()}원</td></tr>`).join('');
    await p.setContent(`<style>body{margin:0;padding:24px;font-family:sans-serif}table{width:100%;border-collapse:collapse}td{border:1px solid #999;padding:6px}</style><table>${rows}</table>`);
    const img = 'data:image/png;base64,' + (await p.screenshot({ fullPage: true })).toString('base64');
    await p.close();
    return img;
}
// print.js printDoc 과 같은 틀(@page A4 10mm)로 실제 미리보기 HTML 을 PDF 로
async function pdfPages(browser, innerHtml) {
    const p = await browser.newPage();
    await p.setContent(`<!DOCTYPE html><html><head><meta charset="UTF-8"><style>@media print { * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; } @page { size: A4; margin: 10mm; } body { margin: 0; padding: 0; } } body { font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; }</style></head><body>${innerHtml}</body></html>`, { waitUntil: 'load' });
    const pdf = await p.pdf({ format: 'A4', margin: { top: '10mm', right: '10mm', bottom: '10mm', left: '10mm' }, printBackground: true });
    await p.close();
    return (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
}

const TESTS = {
    async E1(app) {
        const { page } = app;
        await openExp(page);
        const t = await typeAmount(page, '1980000');
        await page.click('#expAmount');   // 다시 들어오기(focus)
        const refocus = await page.inputValue('#expAmount');
        await page.keyboard.press('End');
        await page.keyboard.press('Backspace');
        const afterBs = await page.inputValue('#expAmount');
        return [
            ['E1 치면 콤마가 붙는다', t.typed === '1,980,000', t.typed],
            ["E1 떠나면 '원'이 붙는다", t.left === '1,980,000원', t.left],
            ["E1 다시 들어오면 '원'이 떨어져 끝 글자를 지울 수 있다", refocus === '1,980,000' && afterBs === '198,000', { refocus, afterBs }],
        ];
    },
    async E2(app) {
        const { page } = app;
        await openExp(page);
        await fillBasics(page);
        await typeAmount(page, '1980000');
        const pv = await preview(page);
        await clearAmount(page);
        const pv0 = await preview(page);
        return [
            ['E2 금액이 품의일자 줄에 붙는다(일금…원정 표기)', /품의일자/.test(pv.first) && pv.first.includes('일금일백구십팔만원정(￦1,980,000)'), pv.first],
            ['E2 ★표 줄 수는 그대로 2줄(날짜·제목) — 금액이 줄을 늘리지 않는다', pv.rows === 2, pv.rows],
            ['E2 금액이 없으면 예전 모양(날짜 칸 colspan=3 · 금액 글자 없음)', pv0.rows === 2 && /colspan="3"/.test(pv0.firstHtml) && !pv0.text.includes('금액'), { rows: pv0.rows, first: pv0.first }],
        ];
    },
    async E3(app) {
        const { page } = app;
        await openExp(page);
        await fillBasics(page);
        await typeAmount(page, '1980000');
        const a = await submit(page);
        await fillBasics(page);
        await clearAmount(page);
        const b = await submit(page);
        return [
            ['E3 저장된 금액은 숫자 1980000', !!a && a.raw && a.raw.expAmount === 1980000, a && a.raw],
            ['E3 저장된 문서 본문에도 금액이 있다', !!a && /일금일백구십팔만원정/.test(a.html || ''), a && (a.html || '').slice(0, 80)],
            ['E3 ★안 적으면 null — 0 이 아니다', !!b && b.raw && b.raw.expAmount === null, b && b.raw],
        ];
    },
    async E4(app) {
        const { page } = app;
        await openExp(page);
        const restored = await page.evaluate(async () => {
            const exp = await import('/js/features/expenses.js');
            exp.restoreExpenseFromRawData({ expDate: '2026-10-06', expTitle: '불러온 문서', expNote: '', expAmount: 500000, expPhotos: [] });
            const a = document.getElementById('expAmount').value;
            exp.restoreExpenseFromRawData({ expDate: '2026-09-01', expTitle: '금액 칸 생기기 전 문서', expNote: '', expPhotos: [] });
            return { a, old: document.getElementById('expAmount').value };
        });
        await fillBasics(page);
        await typeAmount(page, '320000');
        const s = await submit(page);
        return [
            ["E4 불러오면 '500,000원'", restored.a === '500,000원', restored.a],
            ['E4 금액 없던 옛 문서를 불러오면 빈칸(앞 문서 금액이 남지 않는다)', restored.old === '', restored.old],
            ['E4 결재를 올리고 나면 금액 칸이 비워진다', !!s && s.field === '', s && s.field],
        ];
    },
    async E5(app, browser) {
        const { page } = app;
        await openExp(page);
        await fillBasics(page);
        await typeAmount(page, '1980000');
        const img = await tallImage(browser);
        const htmlWith = await page.evaluate(async (src) => {
            const exp = await import('/js/features/expenses.js');
            const store = await import('/js/store.js');
            store.state.currentExpPhotos = [src];
            exp.previewExpDoc(true);
            return document.getElementById('expPreviewArea').innerHTML;
        }, img);
        const pages = await pdfPages(browser, htmlWith);
        return [['E5 ★긴 첨부 + 금액이어도 A4 1쪽(서명이 2쪽으로 안 밀린다)', pages === 1, pages]];
    },
};

async function run(browser, mut) {
    const checks = [];
    let hit = true;
    for (const [name, fn] of Object.entries(TESTS)) {
        const app = await openFakeApp(browser, mut ? [mut[1], mut[2], mut[3]] : null);
        try {
            const got = await fn(app, browser);
            const pe = app.errs.filter((e) => !/401/.test(e));
            checks.push(...got, [`${name} 페이지 예외 0`, pe.length === 0, pe]);
        } catch (e) {
            checks.push([`${name} 실행 중 오류`, false, String(e).slice(0, 300)]);
        } finally {
            if (mut && !app.hit()) hit = false;
            await app.close().catch(() => {});
        }
    }
    return { checks, hit };
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!MUTATE) {
            const { checks } = await run(browser, ONLY);
            let bad = 0;
            for (const [name, ok, detail] of checks) {
                if (!ok) bad++;
                console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '\n      ' + JSON.stringify(detail).slice(0, 400)}`);
            }
            console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${checks.length}항목)`);
            process.exitCode = bad ? 1 : 0;
            return;
        }
        let missed = 0;
        for (const mut of MUTS) {
            const { checks, hit } = await run(browser, mut);
            const red = checks.filter(([name, ok]) => mut[4].some((p) => name.startsWith(p + ' ')) && !ok).map(([name]) => name);
            const ok = hit && red.length > 0;
            if (!ok) missed++;
            console.log(`${ok ? '잡힘' : '★놓침'}  머테이션 ${mut[0]}${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  빨개진 검사: ${red.join(' / ') || '없음'}`);
        }
        console.log(`\n  ${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
