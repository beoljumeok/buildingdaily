// 실행: node scripts/check-expense-paper.mjs (설치된 playwright-core + Edge 사용)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { openFakeApp } from './lib/fake-app.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(pathToFileURL(process.env.DANJI_TEST_PACKAGE || join(ROOT, 'package.json')));
const { chromium } = require('playwright-core');
const out = process.env.DANJI_TEST_OUTPUT;
const pagesIn = pdf => (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length;
const browser = await chromium.launch({ channel: 'msedge', headless: true });
let app;
try {
    const mutate = process.argv.includes('--mutate');
    app = await openFakeApp(browser, mutate ? ['expensePaper.js', "const width = Math.min(100, total ? available / total * 100 : 100).toFixed(3) + '%';", "const width = '100%';"] : null);
    const { page } = app;
    await page.context().addInitScript(() => { window.print = () => { window.__printed = true; }; });
    const fixture = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><style>td{font:11pt Arial;border:1px solid #333}.xl65{background:#ccc;text-align:center;font-weight:bold}</style><body><table width="600" style="border-collapse:collapse"><colgroup><col width="100"><col width="500"></colgroup><tr height="60"><td colspan="2" class="xl65">주 간 업 무 일 지</td></tr><tr height="300"><td>금액</td><td>1,980,000원<br>내용 보존</td></tr></table></body></html>`;
    const converted = await page.evaluate(async raw => {
        const paper = await import('/js/features/expensePaper.js');
        const file = await paper.excelClipboardImage(raw);
        const im = await createImageBitmap(file), canvas = document.createElement('canvas');
        canvas.width = im.width; canvas.height = im.height;
        const ctx = canvas.getContext('2d'); ctx.drawImage(im, 0, 0);
        const pixel = [...ctx.getImageData(20, 20, 1, 1).data];
        window.__clean = canvas.toDataURL('image/png');
        return { width: im.width, height: im.height, pixel };
    }, fixture);
    assert(converted.width >= 1200 && converted.height >= 720, JSON.stringify(converted));
    assert(converted.pixel[0] > 150 && converted.pixel[0] < 240, '엑셀 회색 배경 보존');
    console.log('PASS: 엑셀 병합 셀·행 높이·배경을 보존한 그림 생성');

    const security = await page.evaluate(async raw => {
        const { excelClipboardImage } = await import('/js/features/expensePaper.js');
        await excelClipboardImage(raw.replace('내용 보존', '<script>window.__bad=1</script><span onclick="window.__bad=2" style="background-image:url(https://evil.invalid/x)">내용 보존</span>'));
        return { bad: window.__bad || 0, photo: await excelClipboardImage(raw.replace('내용 보존', '<img src="https://evil.invalid/x">')) };
    }, fixture);
    assert.deepEqual(security, { bad: 0, photo: null });
    console.log('PASS: 클립보드 스크립트·외부 자원 배제, 사진 포함 표는 원본 경로 유지');

    const weekly = await readFile(join(ROOT, 'scripts/fixtures/excel-weekly-live.html'), 'utf8');
    const spacing = await page.evaluate(async raw => {
        const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
        let svg;
        Object.defineProperty(HTMLImageElement.prototype, 'src', { ...descriptor, set(value) { if (value.startsWith('data:image/svg+xml')) svg = decodeURIComponent(value.split(',').slice(1).join(',')); descriptor.set.call(this, value); } });
        try { await (await import('/js/features/expensePaper.js')).excelClipboardImage(raw); }
        finally { Object.defineProperty(HTMLImageElement.prototype, 'src', descriptor); }
        const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
        return { spacers: [...doc.querySelectorAll('span')].filter(s => s.textContent.trim() === '').map(s => ({ text: s.textContent, whiteSpace: s.style.whiteSpace })), dateWhiteSpace: [...doc.querySelectorAll('td')].find(td => td.textContent === '03월 31일')?.style.whiteSpace };
    }, weekly);
    assert.equal(spacing.dateWhiteSpace, 'nowrap', '날짜 셀의 Excel 줄바꿈 금지 보존');
    assert(spacing.spacers.length >= 7 && spacing.spacers.every(s => !s.text.includes('\u00a0') && s.whiteSpace === 'pre-wrap'), '실제 Excel 간격은 빈 글리프 대신 줄바꿈 가능한 공백으로 보존');
    console.log('PASS: 실제 주간 양식의 제목 특수 공백·메모 간격 보존');

    for (const name of ['excel-copy.html', 'excel-form40.html', 'excel-weekly-live.html']) {
        const raw = await readFile(join(ROOT, 'scripts/fixtures', name), 'utf8');
        const size = await page.evaluate(async raw => {
            const file = await (await import('/js/features/expensePaper.js')).excelClipboardImage(raw);
            if (!file) return null;
            const img = await createImageBitmap(file);
            return [img.width, img.height];
        }, raw);
        assert(size?.every(n => n > 0), `${name}: 실제 Excel 클립보드 표본`);
        console.log(`PASS: ${name} — 실제 Excel 클립보드 표본 변환 (${size.join('×')})`);
    }

    const clip = await page.evaluate(async raw => {
        const { state } = await import('/js/store.js');
        const exp = await import('/js/features/expenses.js');
        document.getElementById('expDate').value = new Date().toLocaleDateString('sv-SE');
        document.getElementById('expTitle').value = '엑셀 붙여넣기 검증';
        const canvas = document.createElement('canvas'); canvas.width = 300; canvas.height = 1200;
        const ctx = canvas.getContext('2d'); ctx.fillStyle = '#ff00ff'; ctx.fillRect(0, 0, 300, 1200);
        ctx.fillStyle = '#888'; ctx.font = '40px sans-serif'; ctx.fillText('1 페이지', 30, 600);
        const blob = await new Promise(r => canvas.toBlob(r)), file = new File([blob], '원본.png', { type: 'image/png' });
        const dt = new DataTransfer(); dt.items.add(file); dt.setData('text/html', raw);
        state.currentExpPhotos = [];
        document.getElementById('expDropZone').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        const wait = async () => { for (let i = 0; i < 100 && !state.currentExpPhotos.length; i++) await new Promise(r => setTimeout(r, 50)); };
        await wait();
        const paste = state.currentExpPhotos[0];
        const textEvent = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
        document.getElementById('expTitle').dispatchEvent(textEvent);
        state.currentExpPhotos = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { read: async () => [{ types: ['image/png', 'text/html'], getType: async type => type === 'text/html' ? new Blob([raw], { type }) : blob }] } });
        await exp.pasteExpImage();
        const button = state.currentExpPhotos[0];
        const size = async src => { const im = new Image(); im.src = src; await im.decode(); return [im.naturalWidth, im.naturalHeight]; };
        state.currentExpPhotos = [];
        navigator.clipboard.read = async () => [{ types: ['image/png'], getType: async () => blob }];
        await exp.pasteExpImage();
        return { paste: await size(paste), button: await size(button), imageOnly: await size(state.currentExpPhotos[0]), textPrevented: textEvent.defaultPrevented, count: state.currentExpPhotos.length };
    }, fixture);
    assert.deepEqual(clip.paste, clip.button);
    assert(clip.paste[0] > clip.paste[1], '워터마크가 박힌 세로 원본 대신 셀 데이터 사용');
    assert.deepEqual(clip.imageOnly, [300, 1200], '셀 데이터 없는 원본 그림 보존');
    assert.equal(clip.count, 1); assert.equal(clip.textPrevented, false);
    console.log('PASS: Ctrl+V·붙여넣기 버튼 모두 표시 없는 셀 그림 사용, 제목 글 붙여넣기는 보존');

    if (out) { await mkdir(out, { recursive: true }); await writeFile(join(out, 'clean-excel.png'), Buffer.from((await page.evaluate(() => window.__clean)).split(',')[1], 'base64')); }
    for (const spec of [
        { name: 'portrait', w: 600, h: 1800, count: 1, note: '' },
        { name: 'long-note', w: 600, h: 1800, count: 1, note: Array(20).fill('비고 내용을 줄마다 모두 보존합니다.').join('\n') },
        { name: 'landscape', w: 1800, h: 600, count: 1, note: '가로 표' },
        { name: 'two-images', w: 600, h: 1800, count: 2, note: '첨부 두 장' },
    ]) {
        await page.evaluate(async spec => {
            const { buildExpenseDocHtml } = await import('/js/features/expenses.js');
            const c = document.createElement('canvas'); c.width = spec.w; c.height = spec.h;
            const cx = c.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
            cx.strokeStyle = '#333'; cx.strokeRect(2, 2, c.width - 4, c.height - 4);
            cx.fillStyle = '#000'; cx.font = '24px sans-serif'; cx.fillText('첨부 첫 줄', 20, 35); cx.fillText('첨부 마지막 줄', 20, c.height - 20);
            window.__expenseHtml = String(buildExpenseDocHtml({ expDate: new Date().toLocaleDateString('sv-SE'), expTitle: '지출품의서 자동 한 장 맞춤 검증', expNote: spec.note, expAmount: 1980000, expPhotos: Array(spec.count).fill(c.toDataURL()) }, '검증 현장'));
            document.getElementById('expPreviewArea').innerHTML = window.__expenseHtml;
            document.getElementById('approvalDocContent').innerHTML = window.__expenseHtml;
        }, spec);
        for (const route of ['draft', 'approval']) {
            const popupPromise = page.waitForEvent('popup');
            await page.evaluate(async route => {
                if (route === 'draft') (await import('/js/features/print.js')).printDoc('expPreviewArea');
                else (await import('/js/features/approvals.js')).printApproval();
            }, route);
            const popup = await popupPromise;
            await popup.waitForFunction(() => window.__printed, { timeout: 12000 });
            const pdf = await popup.pdf({ preferCSSPageSize: true, printBackground: true });
            assert.equal(pagesIn(pdf), 1, `${spec.name}/${route}: 실제 PDF 한 쪽`);
            const bounds = await popup.evaluate(() => {
                const doc = document.querySelector('.exp-doc');
                return { width: doc.getBoundingClientRect().width, images: [...doc.querySelectorAll('img')].map(i => ({ w: i.getBoundingClientRect().width, h: i.getBoundingClientRect().height })), sign: !!doc.querySelector('.exp-doc-sign')?.textContent };
            });
            assert(bounds.sign && bounds.images.length === spec.count && bounds.images.every(i => i.w > 5 && i.h > 5), '첨부와 서명 유실 없음');
            if (out) {
                await writeFile(join(out, `${spec.name}-${route}.pdf`), pdf);
                await popup.setViewportSize({ width: 718, height: 1047 });
                await popup.emulateMedia({ media: 'print' });
                await popup.screenshot({ path: join(out, `${spec.name}-${route}.png`), fullPage: true });
            }
            await popup.close();
        }
        console.log(`PASS: ${spec.name} — 작성·결재함 인쇄 모두 A4 한 쪽, 첨부·서명 보존`);
    }
    assert(app.hit(), '머테이션 대상이 실제로 바뀌어야 한다');
    assert.equal(app.errs.length, 0, app.errs.join('\n'));
} finally {
    await app?.close(); await browser.close();
}
