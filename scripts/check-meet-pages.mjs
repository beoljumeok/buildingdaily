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
// ⑤ 맨 끝 현장명 줄 — 보통 분량(보고 4줄·의결 3건)은 한 장. 한 줄 더 길어도 현장명이 혼자 2쪽에 남지 않는다(앞 칸과 같이 넘어감).
//    옛 저장본(위 간격 40px)도 조회할 때 같은 값으로. ★10-19 실측: 40px 이면 보통 분량에서 현장명만 2쪽 — 1쪽 아래 28mm 빈칸(위는 10mm).
// ⑥ 첨부 사진 — 사진 수에 맞춰 한 쪽에 모은다(1장 크게 · 2장 위아래 · 2×2 · 2×3 · 2×4). 8장까지 한 쪽, 9장부터 다음 쪽.
//    ★10-19 이전엔 사진마다 종이 폭으로 한 쪽씩(7장 = 7쪽).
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
    ['⑤보통', 'meetings.js', 'margin-top: 20px; margin-bottom: 0;', 'margin-top: 40px; margin-bottom: 0;'],            // 옛 간격 40px
    ['⑤현장명', 'meetings.js', ' break-before: avoid; page-break-before: avoid;', ''],                                  // 혼자 넘어가게 둠
    ['⑤옛', 'approvals.js', "meetFooter.style.marginTop = '20px'; meetFooter.style.breakBefore = 'avoid';", ''],      // 옛 저장본 보정 없음
    ['⑥사진 8장', 'meetings.js', ': n <= 2 ? 1 : 2;', ': 1;'],                                                          // 자동도 예전처럼 한 줄에 한 장
    ['⑦조금', 'meetings.js', "fitMeetOnePage(document.querySelector('#meetPreviewArea #meetDocInner'));", ''],        // 한 장 맞추기 안 함
    ['⑦조금', 'meetings.js', "el.style.maxWidth = z ? 'none' : '';", ''],                                               // 줄일 때 폭 제한을 안 풂
    ['⑦많이', 'meetings.js', 'MEET_MIN_ZOOM = 0.8', 'MEET_MIN_ZOOM = 0.5'],                                            // 하한이 너무 낮음
    ['⑦옛', 'approvals.js', 'fitMeetOnePage(meetInner);', ''],                                                          // 옛 저장본은 안 맞춤
    ['⑧사진 배치 고르기', 'meetings.js', 'const cols = per ? (per >= 4 ? 2 : 1) :', 'const cols ='],                   // 고른 배치를 무시
    ['⑧고른', 'meetings.js', 'photoPerPage: _meetPhotoPerPage', "photoPerPage: 'auto'"],                               // 저장 안 함
    ['⑧고른', 'meetings.js', "setMeetPhotoPerPage(doc.rawData.photoPerPage || 'auto');", ''],                          // 되살리지 않음
    ['⑥사진 8장', 'meetings.js', '{ 1: 230, 2: 126, 3: 82, 4: 61 }', '{ 1: 230, 2: 140, 3: 95, 4: 72 }'],             // 높이 상한이 커서 넘침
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
        // 사진 칸도 10-19 이전 꼴로 — 사진마다 종이 폭 + 테두리라 칸보다 2px 넓다(①의 쪽 세기 결함이 여기서만 드러난다.
        //   새 사진 칸은 칸 안에 들어가 그 결함을 안 건드린다 — 예전 회의록이 이 꼴로 저장돼 있다)
        const OLD_ATT = `<div style="width: 100%; max-width: 210mm; margin: 0 auto; padding: 20px 0; font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; page-break-before: always; page-break-inside: avoid;"><p style="font-weight:bold; font-size:18px; text-align:left; margin-top: 0; margin-bottom: 20px;">※ 첨부 증빙 자료</p><div style="display:flex; flex-direction:column; gap:15px; align-items:center;">${[PX, PX].map((s) => `<img src="${s}" style="width: 100%; max-width: 750px; max-height: 230mm; object-fit: contain; border: 1px solid #ccc; page-break-inside: avoid;">`).join('')}</div></div>`;
        const tmp = document.createElement('div');
        tmp.innerHTML = pv.innerHTML.replace('word-break: keep-all; overflow-wrap: anywhere; ', '');
        [...tmp.querySelectorAll('p')].find((p) => p.textContent.includes('첨부 증빙')).parentElement.outerHTML = OLD_ATT;
        const oldHtml = tmp.innerHTML;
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
        // ⑤ 맨 끝 현장명 — 쪽 재기 iframe(인쇄와 같은 조각내기)에서 각 글줄이 몇 번째 칸(=쪽)에 떨어졌는지 본다
        fb.setAptId('sample-site'); fb.setAptName('예시프라자 1차');
        const RES5 = ['①  배수펌프 교체의 건', '-배수펌프 2호기 모터 소음 및 누전차단기 트립 발생에 따라 업체 견적 비교 후 교체하기로 의결함',
            '② 외벽 크랙 보수의 건', ' -북측 외벽 3층 부근 크랙으로 빗물 유입 우려가 있어 보수공사를 진행하기로 의결함',
            '③  공용전기료 차감의 건(총회 의결사항)', '-전년도 이익잉여금 중 관리비차감적립금을 활용하여 10~11월분 공용전기료를 차감 적용하기로 의결함'].join('\n');
        // ★재는 대상을 갈라 둔다 — 새 문서는 저장·인쇄되는 문서 그 자체(generateMeetDoc 결과)를, 옛 저장본만 조회 화면을 잰다.
        //   조회 화면은 approvals.js 가 옛 저장본 보정을 새 문서에도 똑같이 걸어 meetings.js 쪽 결함을 가렸다(머테이션 2개 놓침).
        //   쪽 나누기는 인쇄와 같은 다단 조각내기(print.js 와 같은 190×277mm 칸)를 검사가 따로 세운다.
        const layout = async (html) => {
            const f = document.createElement('iframe');
            f.style.cssText = 'position:fixed; left:-10000px; top:0; width:190mm; height:277mm; border:0;';
            document.body.appendChild(f);
            await new Promise((z) => { f.onload = z; f.srcdoc = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>body{margin:0;font-family:'Malgun Gothic','맑은 고딕',sans-serif}</style></head><body><div id="pages" style="width:190mm; height:277mm; column-width:190mm; column-gap:0; column-fill:auto;">${html}</div></body></html>`; });
            return f;
        };
        // ★⑦ 한 장 맞추기(zoom)가 조금 넘치는 문서를 줄여 버리므로, ⑤를 잴 때는 그 배율을 알려 받거나 걷어 낸다 —
        //   안 그러면 현장명 간격·혼자 넘어감 결함이 축소에 가려진다(장치가 장치를 가리는 꼴, 이 파일에서 세 번째).
        const unzoom = (h) => { const t = document.createElement('div'); t.innerHTML = h; const i = t.querySelector('#meetDocInner'); i.style.zoom = ''; i.style.maxWidth = ''; return t.innerHTML; };
        const footerCase = async (nReport, old, raw = false) => {
            set('agendaTitle', '배수펌프 교체의 건');
            set('lastMonthReport', Array.from({ length: nReport }, (_, i) => `공용부 순찰 및 시설 점검 ${i + 1}건 완료`).join('\n'));
            set('thisMonthResolution', RES5);
            meet.generateMeetDoc();
            let h = document.getElementById('meetPreviewArea').innerHTML;
            if (old) {
                h = unzoom(h).replace('margin-top: 20px; margin-bottom: 0;', 'margin-top: 40px; margin-bottom: 0;').replace(' break-before: avoid; page-break-before: avoid;', '').replace('word-break: keep-all; overflow-wrap: anywhere; ', '');   // 10-19 이전 저장본 꼴
                state.meetingsData = [{ id: 'm5', html: h, status: '최종저장' }];
                appr.viewApproval('m5', 'meeting');
                h = document.getElementById('meetDocContent').innerHTML;   // 조회 화면 = 인쇄되는 글(printDoc 이 이걸 쓴다)
            }
            const zoom = (() => { const t = document.createElement('div'); t.innerHTML = h; return t.querySelector('#meetDocInner').style.zoom; })();
            if (raw) h = unzoom(h);
            const f = await layout(h);
            const pg = f.contentDocument.getElementById('pages'), x0 = pg.getBoundingClientRect().left;
            const colOf = (r) => Math.floor(((r.left + r.right) / 2 - x0) / W);
            const lines = textLines(pg).map((t) => colOf(t.r));
            const foot = pg.querySelector('#meetDocInner').lastElementChild;
            const note = [...pg.querySelectorAll('div')].find((d) => d.textContent.trim().startsWith('※ 자료첨부'));
            const tableW = pg.querySelector('#meetDocInner > table').getBoundingClientRect().width * 25.4 / 96;
            const r = { pages: Math.max(...lines) + 1, footCol: colOf(foot.getBoundingClientRect()), noteCol: colOf(note.getBoundingClientRect()), footText: foot.textContent.trim(), zoom, tableW: Math.round(tableW) };
            f.remove();
            return r;
        };
        // ⑤ — 배율 없이(raw) 또는 '배율이 안 걸렸는지'까지 본다
        const fit4 = await footerCase(4, false), over5 = await footerCase(5, false, true), old4 = await footerCase(4, true);
        // ⑦ 한 장 맞추기 — 조금 넘침(보고 9줄)은 줄여서 한 장 · 많이 넘침(보고 16줄)은 안 줄이고 다음 쪽 · 옛 저장본도 조회 때 한 장
        const fit9 = await footerCase(9, false), big16 = await footerCase(16, false), old9 = await footerCase(9, true);

        // ⑥ 첨부 사진 — 사진 수별로 사진이 몇 쪽을 차지하나(세로 사진이 가장 높다). 생성 문서 자체를 같은 조각내기로 잰다
        const PH = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').fillRect(0, 0, w, h); return c.toDataURL('image/jpeg', 0.6); };
        const photoPages = async (n, w, h) => {
            state.currentMeetPhotos = Array.from({ length: n }, () => PH(w, h));
            meet.generateMeetDoc();
            state.currentMeetPhotos = [];
            const f = await layout(document.getElementById('meetPreviewArea').innerHTML);
            const pg = f.contentDocument.getElementById('pages'), x0 = pg.getBoundingClientRect().left;
            const used = new Set([...pg.querySelectorAll('img')].map((i) => { const r = i.getBoundingClientRect(); return Math.floor(((r.left + r.right) / 2 - x0) / W); }));
            f.remove();
            return used.size;
        };
        const photos = { land1: await photoPages(1, 1200, 900), port2: await photoPages(2, 900, 1200), port8: await photoPages(8, 900, 1200), land8: await photoPages(8, 1200, 900), port9: await photoPages(9, 900, 1200) };

        // ⑧ 사진 배치 고르기(자동·1·2·4장) — 사진 4장으로 쪽 수, 저장 → 문서 수정에서 고른 값이 남는가
        const perPages = {};
        for (const per of ['1', '2', '4']) { meet.setMeetPhotoPerPage(per); perPages[per] = await photoPages(4, 1200, 900); }
        meet.setMeetPhotoPerPage('auto'); perPages.auto = await photoPages(4, 1200, 900);
        meet.setMeetPhotoPerPage('2'); state.currentMeetPhotos = []; state.editingMeetId = null;
        meet.submitMeeting('임시저장'); await window.__confirm(); await sleep(400);
        const savedPer = window.__rows('meetings').at(-1)?.rawData?.photoPerPage;
        // QA 12-01 §3 — 같은 입력으로 다시 확정하면 '하나 더 생긴다'고 알린다(취소)
        const nBefore = window.__rows('meetings').length;
        meet.submitMeeting('임시저장'); await sleep(100);
        const againMsg = document.getElementById('uiModalMsg')?.textContent || '', againOk = document.getElementById('modalConfirm')?.textContent || '';
        document.getElementById('modalCancel').click(); await sleep(100);
        const again = { msg: againMsg, ok: againOk, added: window.__rows('meetings').length - nBefore };
        meet.setMeetPhotoPerPage('auto');
        state.meetingsData = [{ id: 'm8', status: '임시저장', rawData: { meetType: 'regular', photoPerPage: '4', meetPhotos: [] } }];
        meet.editMeeting('m8'); await window.__confirm(); await sleep(300);
        const restoredPer = document.querySelector('[data-action="setMeetPhotoPerPage"][aria-pressed="true"]')?.dataset.n;
        state.editingMeetId = null;
        return { preview, view, sample, other, longDoc, fit4, over5, old4, photos, fit9, big16, old9, perPages, savedPer, restoredPer, again };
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
        ['⑤보통 분량 한 장 — 줄이지 않고(보고 4줄·의결 3건)', R.fit4.footText === '예시프라자 1차' && R.fit4.pages === 1 && !R.fit4.zoom, R.fit4],
        ['⑤현장명 혼자 안 넘어감(보고 5줄 · 배율 없이)', R.over5.pages === 2 && R.over5.footCol === R.over5.noteCol, R.over5],
        ['⑤옛 저장본도 한 장 — 줄이지 않고', R.old4.pages === 1 && !R.old4.zoom, R.old4],
        ['⑦조금 넘침은 줄여서 한 장 · 폭 그대로(보고 9줄)', R.fit9.pages === 1 && +R.fit9.zoom >= 0.8 && +R.fit9.zoom < 1 && R.fit9.tableW >= 180, R.fit9],
        ['⑦많이 넘침은 안 줄임(보고 16줄 · 80% 하한)', !R.big16.zoom && R.big16.pages === 2, R.big16],
        ['⑦옛 저장본도 조회 때 한 장(보고 9줄)', R.old9.pages === 1 && !!R.old9.zoom, R.old9],
        ['⑧사진 배치 고르기(4장: 1장씩=4쪽 · 2장씩=2쪽 · 4장씩=1쪽 · 자동=1쪽)', R.perPages['1'] === 4 && R.perPages['2'] === 2 && R.perPages['4'] === 1 && R.perPages.auto === 1, R.perPages],
        ['⑧고른 배치가 저장되고 문서 수정에서 되살아남', R.savedPer === '2' && R.restoredPer === '4', { savedPer: R.savedPer, restoredPer: R.restoredPer }],
        ['⑨같은 입력으로 다시 확정하면 하나 더 생긴다고 알린다(QA 12-01 §3)', /방금 임시 저장한/.test(R.again.msg) && R.again.ok === '하나 더 만들기' && R.again.added === 0, R.again],
        ['⑥사진 8장까지 한 쪽(가로·세로)', R.photos.land1 === 1 && R.photos.port2 === 1 && R.photos.port8 === 1 && R.photos.land8 === 1, R.photos],
        ['⑥사진 9장은 두 쪽', R.photos.port9 === 2, R.photos],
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
