// 기안이 2쪽으로 넘어갈 때 쪽마다 바깥 테두리가 닫히는가 (2026-11-05 사용자 "사진 넣으면 페이지가 이상하게 잘려")
//
//   node scripts/check-doc-frame-pages.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-doc-frame-pages.mjs --mutate   고친 곳을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//
// 재현: 본문 사진(세로, 본문 폭)이 1쪽 남은 자리에 안 들어가면 통째로 2쪽으로 밀린다. 그때 바깥 틀(border 2px)이
//   1쪽 아래·2쪽 위에 테두리 없이 찍혀 '잘린' 모양이 됐다 → box-decoration-break: clone.
// 값이 있는지가 아니라 인쇄와 같은 조각내기(print.js markPageBreaks 와 같은 다단 틀 — 칸 하나 = 190×277mm)로 그려
//   1쪽 바닥·2쪽 꼭대기의 테두리 자리 픽셀이 실제로 검은지 잰다. (사진이 2쪽 맨 위에 붙으므로 사진이 없는 왼쪽 여백 띠만 본다)
// ① 새로 쓴 기안 미리보기 ② 11-05 이전 저장본을 결재함에서 열 때(그 innerHTML 이 그대로 [인쇄]된다)
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const CLONE = ' box-decoration-break: clone; -webkit-box-decoration-break: clone;';
const MUTS = [
    ['①', 'docs.js', 'box-sizing: border-box;' + CLONE, 'box-sizing: border-box;'],
    ['②', 'approvals.js', 'if (el.style.borderTopWidth) el.style.boxDecorationBreak', 'if (false) el.style.boxDecorationBreak'],
];
const MM = 96 / 25.4, PAGE_W = Math.round(190 * MM), PAGE_H = Math.round(277 * MM);

// 인쇄 창과 같은 문서를 다단에 붙여 그리고, 칸 경계의 테두리 자리가 검은 비율(0~1)을 잰다
async function frameEdges(browser, printHtml, content) {
    const p = await browser.newPage({ viewport: { width: PAGE_W * 2 + 40, height: PAGE_H + 40 } });
    try {
        await p.setContent(printHtml.replace('${content}', `<div id="pages" style="width:190mm; height:277mm; column-width:190mm; column-gap:0; column-fill:auto;">${content}</div>`)
            .replace('</head>', '<style>body{margin:0}</style></head>'), { waitUntil: 'load' });
        const cols = await p.evaluate(() => {
            // 몇 쪽인지 — 사진·표 줄이 몇 번째 칸에 떨어졌나(markPageBreaks 의 pageOf 와 같은 셈)
            const pages = document.getElementById('pages'), left0 = pages.getBoundingClientRect().left, w = pages.getBoundingClientRect().width;
            return Math.max(...[...pages.querySelectorAll('img, tr')].map((e) => { const r = e.getBoundingClientRect(); return Math.floor(((r.left + r.right) / 2 - left0) / w); })) + 1;
        });
        const shot = (await p.screenshot({ clip: { x: 0, y: 0, width: PAGE_W * 2, height: PAGE_H } })).toString('base64');
        const dark = await p.evaluate(async ({ shot, PAGE_W, PAGE_H }) => {
            const im = new Image(); im.src = 'data:image/png;base64,' + shot; await im.decode();
            const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
            const g = c.getContext('2d'); g.drawImage(im, 0, 0);
            // 틀 안쪽 왼쪽 여백 띠(테두리 2px 안 ~ 본문 여백 30px 전) — 사진·글자가 안 오는 자리
            const ratio = (x, y, w, h) => { const d = g.getImageData(x, y, w, h).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 300) n++; return n / (d.length / 4); };
            // 테두리 2px 를 6줄 띠로 본다 — 닫히면 약 1/3, 열리면 0
            return { bottom1: ratio(6, PAGE_H - 6, 18, 6), top2: ratio(PAGE_W + 6, 0, 18, 6) };
        }, { shot, PAGE_W, PAGE_H });
        return { cols, ...dark };
    } finally { await p.close(); }
}

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1));
    const R = await app.page.evaluate(async (CLONE) => {
        const dom = await import('/js/utils/dom.js');
        const { state } = await import('/js/store.js');
        const docs = await import('/js/features/docs.js');
        const appr = await import('/js/features/approvals.js');
        const { printHtml } = await import('/js/features/print.js');
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        // 휴대폰 세로 사진 꼴(3:4) — 지어낸 그림
        const c = document.createElement('canvas'); c.width = 1200; c.height = 1600;
        const g = c.getContext('2d'); g.fillStyle = '#9aa4b1'; g.fillRect(0, 0, 1200, 1600); g.fillStyle = '#3d4652'; g.fillRect(150, 300, 900, 1000);

        dom.changeTab('tab4', null);
        set('docTitle', '옥상 방수 보수 공사 시행'); set('docPurpose', '옥상 방수층 노후로 누수가 발생하여 아래와 같이 보수 공사를 시행하고자 합니다.');
        document.getElementById('docItemList').innerHTML = '';
        docs.addDocItem('공사내용', '옥상 우레탄 방수 재시공 120㎡'); docs.addDocItem('공사기간', '2026. 11. 10. ~ 11. 12.'); docs.addDocItem('소요예산', '3,200,000원(부가세 포함)');
        state.docBodyBlocks = [{ type: 'image', src: c.toDataURL('image/jpeg', 0.8), caption: '', size: 'large' }];
        docs.generateHWPDoc(); await sleep(300);
        const docHtml = document.getElementById('docPreviewArea').innerHTML;

        // 11-05 이전 저장본 꼴(문서 안에 clone 없음)을 결재함에서 연다
        state.currentUserRole = 'manager';
        state.approvalsData = [{ id: 'oldDoc', title: '옥상 방수 보수 공사 시행', date: '2026-11-05', status: '임시저장', vpStatus: '대기', presStatus: '대기', html: docHtml.replace(CLONE, ''), rawData: { type: 'doc' } }];
        dom.changeTab('tab6', null);
        appr.viewApproval('oldDoc'); await sleep(300);
        return { docHtml, oldView: document.getElementById('approvalDocContent').innerHTML, printHtml: printHtml('${content}') };
    }, CLONE);
    const fresh = await frameEdges(browser, R.printHtml, R.docHtml);
    const old = await frameEdges(browser, R.printHtml, R.oldView);
    const closed = (e) => e.cols >= 2 && e.bottom1 > 0.2 && e.top2 > 0.2;
    const checks = [
        ['①새 기안: 사진이 2쪽으로 넘어가도 1쪽 아래·2쪽 위 테두리가 닫힘', closed(fresh), fresh],
        ['②옛 저장본을 결재함에서 열어도(=[인쇄] 내용) 쪽마다 테두리가 닫힘', closed(old), old],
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
                console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '\n      ' + JSON.stringify(detail).slice(0, 400)}`);
            }
            console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${checks.length}항목)`);
            process.exitCode = bad ? 1 : 0;
            return;
        }
        let missed = 0;
        for (const mut of MUTS) {
            const { checks, hit } = await run(browser, mut);
            const red = checks.filter(([name, ok]) => name.startsWith(mut[0]) && !ok).map(([name]) => name);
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
