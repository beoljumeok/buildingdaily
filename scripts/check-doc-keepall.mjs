// 기안·지출품의서 문서 — 한글을 어절(띄어쓰기) 단위로 꺾는가 (2026-10-19 UX 점검 · 회의록과 같은 이유)
//
//   node scripts/check-doc-keepall.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-doc-keepall.mjs --mutate   고친 곳을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//
// 예전엔 글자 단위로 꺾여 "시/행하기로"처럼 낱말이 두 줄에 걸쳤다. 값이 있는지가 아니라 실제 렌더에서 어절이
// 두 줄에 걸쳤는지를 센다. 문장은 실제 입력처럼 줄바꿈 없이 길게 — 지어낸 예시다.
// ① 기안 미리보기 ② 지출품의서 미리보기 ③ 10-19 이전 저장본을 결재함에서 열 때 + 그 [인쇄] 내용(innerHTML)
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const MUTS = [
    ['①', 'docs.js', 'word-break: keep-all; overflow-wrap: anywhere; width: 100%;', 'width: 100%;'],
    ['②', 'expenses.js', 'word-break:keep-all; overflow-wrap:anywhere; padding:20px;', 'padding:20px;'],
    ['③', 'approvals.js', "if (el.tagName !== 'STYLE') { el.style.wordBreak", "if (false) { el.style.wordBreak"],
];

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1));
    const R = await app.page.evaluate(async () => {
        const dom = await import('/js/utils/dom.js');
        const { state } = await import('/js/store.js');
        const docs = await import('/js/features/docs.js');
        const exp = await import('/js/features/expenses.js');
        const appr = await import('/js/features/approvals.js');
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const splitWords = (root) => {
            const out = [], range = document.createRange(), w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let n; (n = w.nextNode());) {
                if (n.parentElement.closest('style')) continue;
                for (const m of n.data.matchAll(/\S+/g)) {
                    if (m[0].length < 2 || !/[가-힣]/.test(m[0])) continue;
                    range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
                    if (new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size > 1) out.push(m[0]);
                }
            }
            return out;
        };
        const LONG = '지하주차장 배수펌프 2호기에서 이상 소음과 누전차단기 트립이 반복되어 전문업체 세 곳의 견적을 받아 비교한 결과 가장 낮은 금액을 제시한 업체로 교체공사를 시행하고자 하오니 검토하여 주시기 바랍니다 공사기간 중에는 지하주차장 일부 구역의 통행을 제한하며 입주자 안내문을 게시판과 승강기에 부착하겠습니다';
        const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };

        // ① 기안
        dom.changeTab('tab4', null);
        set('docTitle', '지하주차장 배수펌프 교체공사 시행의 건'); set('docPurpose', LONG);
        docs.generateHWPDoc(); await sleep(300);
        const docArea = document.getElementById('docPreviewArea');
        const docSplit = splitWords(docArea);
        const docHtml = docArea.innerHTML;

        // ② 지출품의서
        dom.changeTab('tab8', null);
        set('expDate', '2026-10-15'); set('expTitle', '지하주차장 배수펌프 교체공사'); set('expNote', LONG);
        state.currentExpPhotos = ['https://example.invalid/receipt.jpg'];
        exp.previewExpDoc(true); await sleep(300);
        const expArea = document.getElementById('expPreviewArea');
        const expSplit = splitWords(expArea);
        const expHtml = expArea.innerHTML;

        // ③ 10-19 이전 저장본 꼴(문서 안에 keep-all 없음)을 결재함에서 연다
        const strip = (h) => h.replace('word-break: keep-all; overflow-wrap: anywhere; ', '').replace('word-break:keep-all; overflow-wrap:anywhere; ', '');
        const oldDoc = strip(docHtml), oldExp = strip(expHtml);
        const old = { hadDoc: !/keep-all/.test(oldDoc.replace(/<style[\s\S]*?<\/style>/g, '')), hadExp: !/word-break:\s*keep-all/.test(oldExp) };
        state.currentUserRole = 'manager';
        state.approvalsData = [
            { id: 'oldDoc', title: '지하주차장 배수펌프 교체공사 시행의 건', date: '2026-10-15', status: '대기', vpStatus: '대기', presStatus: '대기', html: oldDoc, rawData: { type: 'doc' } },
            { id: 'oldExp', title: '[지출품의] 지하주차장 배수펌프 교체공사', date: '2026-10-15', status: '대기', vpStatus: '대기', presStatus: '대기', type: 'expense', html: oldExp, rawData: { expTitle: 'x' } },
        ];
        dom.changeTab('tab6', null);
        const view = {};
        for (const id of ['oldDoc', 'oldExp']) {
            appr.viewApproval(id); await sleep(300);
            const c = document.getElementById('approvalDocContent');
            view[id] = { split: splitWords(c), printed: /word-break:\s*keep-all/.test(c.innerHTML) };
        }
        return { docSplit, expSplit, old, view };
    });
    const checks = [
        ['①기안 미리보기 어절 안 쪼개짐', R.docSplit.length === 0, R.docSplit],
        ['②지출품의서 미리보기 어절 안 쪼개짐', R.expSplit.length === 0, R.expSplit],
        ['③옛 기안을 결재함에서 열면 어절 안 쪼개짐', R.old.hadDoc && R.view.oldDoc.split.length === 0, R.view.oldDoc],
        ['③옛 지출품의서를 결재함에서 열면 어절 안 쪼개짐', R.old.hadExp && R.view.oldExp.split.length === 0, R.view.oldExp],
        ['③[인쇄] 내용에도 실림(옛 기안·지출)', R.view.oldDoc.printed && R.view.oldExp.printed, R.view],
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
