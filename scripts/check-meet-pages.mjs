// 회의록 — A4 쪽 경계선 · 어절 단위 줄바꿈 (2026-10-19 사용자 요청 "회의록도 페이지 나눠 / 띄어쓰기 왜 저래")
//
//   node scripts/check-meet-pages.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-meet-pages.mjs --mutate   고친 곳을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//
// ① 작성 미리보기·조회 화면에 쪽 경계선이 그어진다(기안과 같은 print.js markPageBreaks).
//    선이 '있다'가 아니라 선 수 + 1 이 **실제 인쇄 PDF 쪽수**와 같은지를 잰다(printDoc 이 쓰는 글을 가로채 PDF 로 찍는다).
//    ★10-19 실측: 사진(폭 100% + 테두리)이 칸보다 2px 넓어 앞 쪽으로 잡혀, 인쇄 3쪽에 선 하나였다.
// ② 낱말이 줄 끝에서 쪼개지지 않는다 — 예전엔 글자 단위로 꺾여 "시/행하기로" "공용전/기료" 로 보였다.
//    ★이미 저장된 회의록은 html 이 박제라 조회할 때(approvals.js viewApproval) 걸어 준다 — 그 경로를 따로 잰다.
//    값이 있는지가 아니라 실제 렌더에서 어절이 두 줄에 걸쳤는지를 센다.
// ④ 의결사항이 길어 칸이 쪽에 걸쳐 나뉠 때 — 선이 칸 꼭대기가 아니라 실제로 다음 쪽이 시작되는 글줄에 그어지는가.
//    정답은 쪽 재기용 iframe(인쇄와 같은 조각내기 — ①이 PDF 쪽수로 맞춰 둔 것)에서 '각 쪽 첫 글줄'을 글줄만으로 따로 센다.
//    ★10-19 실측: 쪽 수는 맞는데 선이 의결사항 칸 맨 위에 그어졌다(인쇄는 ⑥ 다음에서 넘어감).
// ③ 참석자란 호수 — 한빛(sample-site-1)만 '(209호)/(707호)' 고정, 다른 현장은 직함만(10-19 사용자 결정)
// 문장은 전부 지어낸 예시다(실사용 현장 데이터 아님).
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const MUTS = [
    ['①조회', 'meetings.js', 'markPageBreaks(doc, scaler, scale).then', 'Promise.resolve().then'],
    ['①', 'print.js', '(r.left + r.right) / 2 - left0', 'r.left - left0 + 1'],   // 쪽을 왼쪽 끝으로 세던 옛 방식
    ['②미리보기', 'meetings.js', 'word-break: keep-all; overflow-wrap: anywhere; ', ''],
    ['②조회', 'approvals.js', "meetInner.style.wordBreak = 'keep-all';", ''],
    ['④', 'print.js', 'const ok = u => !u.abs && (a[u.i]?.rects.length || 0) > u.j;', 'const ok = u => !u.abs;'],   // 나뉜 표 줄 뒷조각도 위치로 씀
    ['③다른 현장', 'meetings.js', "APT_ID === 'sample-site-1' ?", 'true ?'],    // 모든 현장에 한빛 호수가 찍힘
    ['③한빛', 'meetings.js', "APT_ID === 'sample-site-1' ?", 'false ?'],        // 한빛에서도 호수가 빠짐
];

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1));
    const R = await app.page.evaluate(async () => {
        const dom = await import('/js/utils/dom.js');
        const { state } = await import('/js/store.js');
        const meet = await import('/js/features/meetings.js');
        const prt = await import('/js/features/print.js');
        const appr = await import('/js/features/approvals.js');
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        // 한글 어절(2글자 이상)이 두 줄에 걸친 것
        const splitWords = (root) => {
            const out = [], range = document.createRange(), w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let n; (n = w.nextNode());) {
                for (const m of n.data.matchAll(/\S+/g)) {
                    if (m[0].length < 2 || !/[가-힣]/.test(m[0])) continue;
                    range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
                    if (new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size > 1) out.push(m[0]);
                }
            }
            return out;
        };
        // 사진이 늦게 뜨면 다시 잰다 — 다 뜬 뒤 잠깐 기다려 마지막 결과를 읽는다
        const linesIn = async (scalerId) => { await sleep(2500); return document.querySelectorAll(`#${scalerId} .doc-page-break`).length; };
        // 인쇄 창에 쓰이는 글 그대로(printDoc 가로채기)
        const printed = (areaId) => {
            let s = ''; const real = window.open;
            window.open = () => ({ document: { write: (x) => { s += x; }, close() {} }, focus() {}, print() {}, set onload(f) {} });
            try { prt.printDoc(areaId); } finally { window.open = real; }
            return s;
        };
        const cv = document.createElement('canvas'); cv.width = 800; cv.height = 600; cv.getContext('2d').fillRect(0, 0, 800, 600);
        const PX = cv.toDataURL('image/png');   // 휴대폰 사진 비율(4:3)
        const set = (id, v) => { document.getElementById(id).value = v; };

        dom.changeTab('tab5', null);
        set('meetDate', '2026-09-10'); set('meetTime', '18:00'); set('meetPlace', '관리실');
        set('agendaTitle', '지하 배수펌프 교체 및 외벽 균열 보수의 건');
        set('lastMonthReport', '지하 저수조 청소 및 수질검사 완료\n승강기 정기검사 수검(2호기 도어 센서 지적사항 조치)\n옥상 방수층 들뜸 부위 임시 보수');
        set('thisMonthResolution', [
            '① 지하 배수펌프 교체의 건',
            '-배수펌프 2호기 압력 저하 및 이상 소음 발생에 따라 전문업체 견적을 받아 교체공사를 시행하기로 의결함',
            '② 외벽 균열 보수의 건',
            '-북측 외벽 3층 부근 균열이 확대되어 빗물 유입이 우려되므로 전문업체에 의뢰하여 보수하기로 의결함(장기수선충당금 사용)',
            '③ 공용전기료 차감의 건',
            '-전년도 이익잉여금 중 관리비차감적립금을 활용하여 하반기 공용전기료를 차감하여 적용하기로 의결함',
        ].join('\n'));
        state.currentMeetPhotos = [PX, PX];
        meet.generateMeetDoc();
        await sleep(300);
        const pv = document.getElementById('meetPreviewArea');
        const preview = { lines: await linesIn('meetPreviewScaler'), split: splitWords(pv), print: printed('meetPreviewArea') };

        // 10-19 이전에 저장된 꼴 — 문서 안에 keep-all 이 없다
        const oldHtml = pv.innerHTML.replace('word-break: keep-all; overflow-wrap: anywhere; ', '');
        state.meetingsData = [{ id: 'm-old', html: oldHtml, status: '최종저장', title: '예시', date: '2026-09-10' }];
        dom.changeTab('tab7', null);
        appr.viewApproval('m-old', 'meeting');
        await sleep(300);
        const vc = document.getElementById('meetDocContent');
        const view = { lines: await linesIn('meetDocScaler'), split: splitWords(vc), printed: vc.innerHTML.includes('keep-all'), hadOld: !oldHtml.includes('keep-all'), print: printed('meetDocContent') };
        const fb = await import('/js/api/firebase.js');
        const attendees = (aptId) => {
            fb.setAptId(aptId); meet.generateMeetDoc();
            const t = document.getElementById('meetPreviewArea').textContent;
            return { chair: t.includes('회장 (209호)'), vice: t.includes('부회장 (707호)'), anyRoom: /\(\d+호\)/.test(t) };
        };
        const sample = attendees('sample-site-1'), other = attendees('sample-site');

        // ④ 긴 의결사항(글줄마다 번호가 달라 어느 줄인지 가려진다)
        set('lastMonthReport', Array.from({ length: 8 }, (_, i) => `순찰 점검 보고 ${i + 1}번 완료`).join('\n'));
        set('thisMonthResolution', Array.from({ length: 12 }, (_, i) => [`안건 ${i + 1}의 건`, `-안건 ${i + 1} 전문업체 견적을 받아 비교한 뒤 관리단 승인을 거쳐 보수공사를 시행하기로 의결함(공사비는 장기수선충당금에서 집행)`]).flat().join('\n'));
        state.currentMeetPhotos = [];
        meet.generateMeetDoc();
        state.meetingsData = [{ id: 'm-long', html: document.getElementById('meetPreviewArea').innerHTML, status: '최종저장' }];
        appr.viewApproval('m-long', 'meeting');
        await sleep(2500);
        const textLines = (root) => {
            const out = [], range = document.createRange(), w = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let n; (n = w.nextNode());) {
                if (!n.data.trim()) continue;
                range.selectNodeContents(n);
                [...range.getClientRects()].forEach((r, j) => out.push({ key: `${n.data.trim().slice(0, 12)}#${j}`, r }));
            }
            return out;
        };
        const probe = [...document.querySelectorAll('iframe')].map((f) => f.contentDocument).find((d) => d?.getElementById('pages'));
        const pagesEl = probe.getElementById('pages'), l0 = pagesEl.getBoundingClientRect().left, W = 190 * 96 / 25.4;
        const truthLines = textLines(pagesEl).map((t) => ({ ...t, pg: Math.floor(((t.r.left + t.r.right) / 2 - l0) / W) }));
        const truth = [];
        // 위에서 가장 가까운 글줄 — 문서 순서로 고르면 칸 가운데 세로 정렬된 이름표('당월 의결사항')가 먼저 걸린다
        const topmost = (list) => list.reduce((m, t) => (!m || t.r.top < m.r.top - 0.5 ? t : m), null)?.key;
        for (let pg = 1; truthLines.some((t) => t.pg >= pg); pg++) truth.push(topmost(truthLines.filter((t) => t.pg === pg)));
        const shown = textLines(document.getElementById('meetDocContent'));
        const drawn = [...document.querySelectorAll('#meetDocScaler .doc-page-break')]
            .map((el) => topmost(shown.filter((t) => t.r.top >= el.getBoundingClientRect().top - 2)));
        const longDoc = { truth, drawn };
        return { preview, view, sample, other, longDoc };
    });
    const pdfPages = async (doc) => {
        const p = await browser.newPage();
        try { await p.setContent(doc, { waitUntil: 'load' }); return ((await p.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length; }
        finally { await p.close(); }
    };
    const pv = { lines: R.preview.lines, pdf: await pdfPages(R.preview.print) }, vw = { lines: R.view.lines, pdf: await pdfPages(R.view.print) };
    const checks = [
        ['①미리보기 쪽 경계선 = 인쇄 쪽수', pv.pdf > 1 && pv.lines + 1 === pv.pdf, pv],
        ['①조회 쪽 경계선 = 인쇄 쪽수', vw.pdf > 1 && vw.lines + 1 === vw.pdf, vw],
        ['②미리보기 어절 안 쪼개짐', R.preview.split.length === 0, R.preview.split],
        ['②조회 어절 안 쪼개짐(옛 저장본)', R.view.hadOld && R.view.split.length === 0, R.view.split],
        ['②조회 인쇄본에도 실림', R.view.printed, R.view.printed],
        ['④긴 칸 — 선 아래 글줄 = 그 쪽 첫 글줄', R.longDoc.truth.length >= 1 && JSON.stringify(R.longDoc.truth) === JSON.stringify(R.longDoc.drawn), R.longDoc],
        ['③한빛 참석자 호수 고정', R.sample.chair && R.sample.vice, R.sample],
        ['③다른 현장 참석자 호수 없음', !R.other.anyRoom, R.other],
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
