// 기안 본문 사진 — 넣으면 1쪽에 들어가게 맞추고(1장 = 한 줄에 1장, 2장 이상 = 둘씩 나란히), 손댄 사진은 그대로 두는가
//   (2026-11-05 사용자 "사진이 1페이지 안에 들어가는 거였는데" · "한 장이든 두 장이든 네 장이든 유도리 있게")
//
//   node scripts/check-doc-photo-fit.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-doc-photo-fit.mjs --mutate   고친 곳을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//
// 쪽 수는 앱이 잰 값(print.js framePages)을 믿지 않고, 미리보기 HTML 을 인쇄 창과 같은 문서로 실제 A4 PDF 로 찍어 센다.
// '가장 크게'도 잰다 — 고른 크기에서 5% 키우면 2쪽이 돼야 한다(아니면 필요 이상으로 줄인 것).
// 사진은 휴대폰 사진 꼴(세로 3:4 · 가로 4:3)을 그려 만든다 — 지어낸 그림.
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const MUTS = [
    ['①', 'docs.js', 'if (!state.docPhotoFitPending) return Promise.resolve();', 'return Promise.resolve();'],
    ['②', 'docs.js', "all.length >= 2 ? 'small' : 'large'", "'large'"],
    ['③', 'documentBlocks.js', 'b.pct = Number(e.target.value); delete b.auto;', 'b.pct = Number(e.target.value);'],
    ['④', 'print.js', 'return end ? pageIn(pages)(end.getBoundingClientRect()) + 1 : 1;', 'return 1;'],
    ['⑤', 'documentBlocks.js', "if (b.type === 'image' && cur === 'docBodyEditor') state.docPhotoFitPending = true; }", '}'],
    ['⑥', 'docs.js', "areaId === 'docPreviewArea' ? await settledDocHtml() : docHtml", 'docHtml'],
    ['⑦', 'docs.js', "withTimeout(framePages(formDocHtml()), Math.max(0, deadline - Date.now()), '사진 1쪽 맞추기 시간 초과')", 'framePages(formDocHtml())'],
];
const LONG = Array.from({ length: 14 }, (_, i) => [`항목${i + 1}`, '각 호실 점유자께서는 점검 당일 출입이 가능하도록 협조하여 주시기 바라며 부재 시에는 관리사무소로 사전에 연락 주시기 바랍니다']);

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1)), page = app.page;
    const ev = (fn, arg) => page.evaluate(fn, arg);
    const photos = await ev(() => Object.fromEntries([['portrait', 1200, 1600], ['landscape', 1600, 1200]].map(([k, w, h]) => {
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const g = c.getContext('2d'); g.fillStyle = '#9aa4b1'; g.fillRect(0, 0, w, h); g.fillStyle = '#3d4652'; g.fillRect(w / 8, h / 5, w * 3 / 4, h / 2);
        return [k, c.toDataURL('image/jpeg', 0.8).split(',')[1]];
    })));
    const file = (shape, n) => ({ name: `${shape}${n}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(photos[shape], 'base64') });
    await ev(async () => {
        const dom = await import('/js/utils/dom.js');
        window.__st = (await import('/js/store.js')).state;
        dom.changeTab('tab4', null);
        document.getElementById('docTitle').value = '옥상 방수 보수 공사 시행';
        document.getElementById('docPurpose').value = '옥상 방수층 노후로 누수가 발생하여 아래와 같이 보수 공사를 시행하고자 합니다.';
    });
    const setItems = (items) => ev(async (items) => {
        const docs = await import('/js/features/docs.js?v=2');
        document.getElementById('docItemList').innerHTML = '';
        items.forEach(([k, v]) => docs.addDocItem(k, v));
    }, items);
    const SHORT = [['공사내용', '옥상 우레탄 방수 재시공 120㎡'], ['공사기간', '2026. 11. 10. ~ 11. 12.'], ['소요예산', '3,200,000원(부가세 포함)']];
    const reset = () => ev(async () => { (await import('/js/features/documentBlocks.js')).restoreDocumentBlocks([]); window.__st.docPhotoFitPending = false; });
    // 사진을 넣고 맞추기가 끝날 때까지 기다린다(fitDocPhotos 는 맞추는 중이면 그 약속을 돌려준다)
    const add = async (files) => {
        const before = await ev(() => (window.__st.docBodyBlocks || []).length);
        await page.setInputFiles('#docBodyImageInput', files);
        await page.waitForFunction((n) => (window.__st.docBodyBlocks || []).length === n && window.__st.docPhotoFitPending, before + files.length);
        await ev(async () => (await import('/js/features/docs.js?v=2')).fitDocPhotos());
    };
    const imgs = () => ev(() => window.__st.docBodyBlocks.filter((b) => b.type === 'image').map((b) => ({ size: b.size, pct: b.pct, auto: !!b.auto })));
    // 지금 미리보기(또는 auto 사진을 pct 로 바꾼 미리보기)를 인쇄 창 문서로 A4 PDF 에 찍어 쪽 수를 센다
    const pdfPages = async (pct) => {
        const html = await ev(async (pct) => {
            const docs = await import('/js/features/docs.js?v=2'), prt = await import('/js/features/print.js');
            const auto = window.__st.docBodyBlocks.filter((b) => b.auto), keep = auto.map((b) => b.pct);
            if (pct) auto.forEach((b) => { b.pct = pct; });
            docs.generateHWPDoc();
            const out = prt.printHtml(document.getElementById('docPreviewArea').innerHTML);
            auto.forEach((b, i) => { b.pct = keep[i]; }); docs.generateHWPDoc();
            return out;
        }, pct || 0);
        const p = await browser.newPage();
        try {
            await p.setContent(html, { waitUntil: 'load' });
            const pdf = await p.pdf({ format: 'A4', preferCSSPageSize: true, printBackground: true });
            return (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
        } finally { await p.close(); }
    };
    const fitted = async (want) => {
        const list = await imgs(), pct = list[0]?.pct;
        const one = await pdfPages(), bigger = pct < 100 ? await pdfPages(pct + 5) : 2;
        return { ok: list.length === want.n && list.every((b) => b.size === want.size && b.pct === pct && b.auto) && pct >= 30 && one === 1 && bigger === 2, list, one, bigger };
    };

    await setItems(SHORT);
    await reset(); await add([file('portrait', 1)]);
    const s1 = await fitted({ n: 1, size: 'large' });
    await reset(); await add([file('landscape', 1), file('landscape', 2)]);
    const s2 = await fitted({ n: 2, size: 'small' });
    await reset(); await add([1, 2, 3, 4].map((n) => file('portrait', n)));
    const s3 = await fitted({ n: 4, size: 'small' });
    // 넷 중 둘을 빼면 남은 둘이 다시 커진다
    await page.click('#docBodyEditor button[data-op="remove"][data-i="0"]');
    await page.click('#docBodyEditor button[data-op="remove"][data-i="0"]');
    await ev(async () => (await import('/js/features/docs.js?v=2')).fitDocPhotos());
    const s3b = await imgs();
    // 손댄 사진(막대로 100%)은 다음 사진을 넣어도 그대로
    await reset(); await add([file('portrait', 1)]);
    await ev(() => { const r = document.querySelector('#docBodyEditor input[type="range"]'); r.value = '100'; r.dispatchEvent(new Event('input', { bubbles: true })); });
    await add([file('landscape', 2)]);
    const s4 = await imgs();
    // 글이 길면 줄여도 안 들어간다 — 100% 로 두고 알린다
    await setItems(LONG);
    await ev(() => { document.getElementById('toastContainer').innerHTML = ''; });
    await reset(); await add([file('portrait', 1)]);
    const s5 = { list: await imgs(), toast: await ev(() => document.getElementById('toastContainer')?.textContent || '') };
    // 옛 블록(pct 없음)은 예전 크기 그대로 — 보통 75% · 2장 49%/110mm · 1장 100%/150mm
    const s6 = await ev(async () => {
        const b = await import('/js/features/documentBlocks.js'), src = 'data:image/jpeg;base64,AA==';
        b.restoreDocumentBlocks([{ type: 'image', src, size: 'medium' }, { type: 'text', text: '가' }, { type: 'image', src, size: 'small' }, { type: 'text', text: '나' }, { type: 'image', src }]);
        const h = String(b.renderDocumentBlocks());
        b.restoreDocumentBlocks([]);
        return { medium: h.includes('width:75%; max-width:100%; max-height:112.5mm'), small: h.includes('width:49%') && h.includes('max-height:110mm'), large: h.includes('width:100%; max-width:100%; max-height:150mm') };
    });

    // ⑥ 넣자마자 [임시 저장] → 확인창을 읽는 사이 미리보기가 맞추기를 끝낸다 → 저장된 HTML 과 블록 크기가 같아야 한다
    //   (11-05 재현: 누른 순간의 HTML 150mm ↔ 블록 50%). 저장소는 가짜로 — 업로드 주소만 돌려준다
    await setItems(SHORT); await reset();
    await page.context().route('https://storage.fake.test/**', (r) => r.fulfill({ status: 200, contentType: 'image/jpeg', body: Buffer.from(photos.portrait, 'base64') }));
    await ev(async () => {
        const fb = await import('/js/api/firebase.js');
        fb.storage.ref = () => ({ child: (p) => ({ put: async () => ({}), getDownloadURL: async () => 'https://storage.fake.test/' + encodeURIComponent(p) }) });
        window.__rows('approvals').length = 0;
    });
    await page.setInputFiles('#docBodyImageInput', [file('portrait', 1)]);
    await page.waitForFunction(() => (window.__st.docBodyBlocks || []).length === 1 && window.__st.docPhotoFitPending);
    await page.click('#tab4 button[data-action="submitDoc"][data-status="임시저장"]');
    await page.waitForTimeout(2500);
    await page.click('#modalConfirm');
    await page.waitForFunction(() => window.__rows('approvals').length === 1, null, { timeout: 20000 }).catch(() => {});
    const s7 = await ev(() => { const d = window.__rows('approvals')[0] || {}; return { htmlMaxH: Number((d.html || '').match(/max-height:([\d.]+)mm; object-fit:contain/)?.[1]), pct: d.rawData?.docBodyBlocks?.[0]?.pct }; });
    // ⑦ 늦게 오는 사진(임시보관함에서 연 기안의 저장소 주소)이 있어도 맞추기는 천장 안에 끝나고, 넣은 그대로(100%) 남는다
    await reset();
    await page.context().route('https://slow.fake.test/**', (r) => { setTimeout(() => r.fulfill({ status: 200, contentType: 'image/jpeg', body: Buffer.from(photos.portrait, 'base64') }).catch(() => {}), 40000); });
    await ev(async () => { (await import('/js/features/documentBlocks.js')).restoreDocumentBlocks([{ type: 'image', src: 'https://slow.fake.test/old.jpg', size: 'large', pct: 40 }]); });
    await page.setInputFiles('#docBodyImageInput', [file('landscape', 2)]);
    await page.waitForFunction(() => (window.__st.docBodyBlocks || []).length === 2 && window.__st.docPhotoFitPending);
    const t0 = Date.now();
    const done = await ev(async () => Promise.race([(await import('/js/features/docs.js?v=2')).fitDocPhotos().then(() => true), new Promise((z) => setTimeout(() => z(false), 20000))]));
    const s8 = { done, ms: Date.now() - t0, list: await imgs() };

    const checks = [
        ['①④1장: 한 줄에 1장 · 1쪽에 들어가는 가장 큰 크기(+5% 면 2쪽)', s1.ok, s1],
        ['②2장: 둘씩 나란히 · 1쪽 · 가장 큰 크기', s2.ok, s2],
        ['②4장: 둘씩 나란히(2×2) · 1쪽 · 가장 큰 크기', s3.ok, s3],
        ['⑤사진을 빼면 남은 사진이 다시 커진다', s3b.length === 2 && s3b.every((b) => b.size === 'small' && b.pct > s3.list[0].pct), { before: s3.list[0]?.pct, after: s3b }],
        ['③막대로 키운 사진은 다음 사진을 넣어도 그대로', s4[0]?.size === 'large' && s4[0]?.pct === 100 && !s4[0]?.auto && s4[1]?.auto, s4],
        ['글이 길면 100% 로 두고 알린다', s5.list[0]?.pct === 100 && s5.toast.includes('1쪽에 다 안 들어갑니다'), s5],
        ['옛 블록은 예전 크기 그대로', s6.medium && s6.small && s6.large, s6],
        ['⑥넣자마자 저장해도 저장된 HTML 과 사진 크기가 같고 1쪽에 맞춘 크기다', s7.pct < 100 && s7.htmlMaxH === s7.pct * 1.5, s7],
        ['⑦사진이 늦게 와도 맞추기가 천장(10초) 안에 끝나고 넣은 그대로 남는다', s8.done && s8.ms < 15000 && s8.list[1]?.auto && s8.list[1]?.pct == null && s8.list[0]?.pct === 40, s8],
        ['페이지 에러 없음', app.errs.length === 0, app.errs],
    ];
    const hit = app.hit();
    await app.close();
    return { checks, hit };
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!MUTATE) {
            const { checks } = await run(browser, null);
            let bad = 0;
            for (const [name, ok, detail] of checks) {
                if (!ok) bad++;
                console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '\n      ' + JSON.stringify(detail).slice(0, 500)}`);
            }
            console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${checks.length}항목)`);
            process.exitCode = bad ? 1 : 0;
            return;
        }
        let missed = 0;
        for (const mut of MUTS) {
            const { checks, hit } = await run(browser, mut);
            const red = checks.filter(([name, ok]) => name.slice(0, 3).includes(mut[0]) && !ok).map(([name]) => name);   // 이름 앞 기호 = 겨냥한 머테이션
            const ok = hit && red.length > 0;
            if (!ok) missed++;
            console.log(`${ok ? '잡힘' : '★놓침'}  머테이션 ${mut[0]} (${mut[1]})${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  빨개진 검사: ${red.join(' / ') || '없음'}`);
        }
        console.log(`\n  ${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
