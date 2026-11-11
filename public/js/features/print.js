import { state } from '../store.js';
import { fitExpensePaper } from './expensePaper.js';
import { db, auth, storage } from '../api/firebase.js';
import { escHtml, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, renderPhotos, removePhoto, clearPhotos } from './photos.js';

// ============================================
// 인쇄
// ============================================
// 인쇄 창 문서 — printDoc 과 미리보기 쪽 재기(markPageBreaks)·회의록 한 장 맞추기(meetings.js fitMeetOnePage)가 같은 문서를 쓴다
//   (한쪽만 고치면 쪽 경계·배율이 어긋난다)
export const printHtml = content => `
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="UTF-8">
            <title>인쇄</title>
            <style>
                @media print {
                    * { -webkit-print-color-adjust: exact !important; color-adjust: exact !important; print-color-adjust: exact !important; }
                    @page { size: A4; margin: 10mm; }
                    body { margin: 0; padding: 0; }
                }
                body { font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; }
            </style>
        </head>
        <body>${content}</body>
        </html>
    `;
function printDoc(areaId) {
    const content = document.getElementById(areaId).innerHTML;
    const printWindow = window.open('', '_blank');
    printWindow.document.write(printHtml(content));
    printWindow.document.close();
    printWindow.onload = async function() {
        try {
            await fitExpensePaper(printWindow.document.body);
            printWindow.print();
        } catch (error) { uiAlert(error.message); }
    };
}

// 미리보기에 쪽 경계를 긋는다(기안 — 2026-10-09 사용자 요청 "A4를 넘으면 구분선이든 2페이지든").
//   ★printDoc 의 @page(A4, 여백 10mm)와 한 쌍이다. 한 쪽 = 190mm × 277mm.
//   쪽 나누기를 흉내 내지 않고 크롬에게 시킨다: 인쇄 창과 같은 문서를 화면 밖 iframe 의 다단(칸 하나 = 190×277mm)에 붙이면
//   인쇄와 같은 조각내기 엔진이 칸을 나눈다 — 각 글줄·표 줄·사진이 몇 번째 칸에 떨어졌는지가 곧 몇 쪽인지다.
//   (10-09: 규칙을 흉내 냈더니 쪽마다 한 줄씩 틀렸다 — 앱의 글자 크게(zoom) 때문에 행 높이가 소수점만큼 다르고,
//    46mm 맺음 자리가 쪽 끝에 걸리면 크롬이 마지막 줄을 넘기기도 하고 안 넘기기도 했다. 표 3~90줄 PDF 와 대조해 맞춘 방식이 이것)
//   선은 종이(area) 밖 scaler 에 그린다 — area 의 innerHTML 은 그대로 상신·인쇄되므로 거기 넣으면 문서에 찍힌다.
// ponytail: 미리보기를 다시 그릴 때마다(입력 멈춘 뒤 600ms) 문서 전체를 iframe 에 한 번 더 그린다. 사진이 많아 느려지면
//   area.innerHTML 이 같을 때 iframe 결과(units)를 재사용하면 된다(미리보기 좌표는 사진이 늦게 뜨면 바뀌므로 그쪽은 매번 잰다).
const MM = 96 / 25.4, PAGE_W = 190 * MM, PAGE_H = 277 * MM, PAPER_PAD = 10 * MM;
let probe = null, probeSeq = 0, sizer = null;
function makeProbe() {
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-same-origin');   // 그리기만 — 스크립트는 못 돈다
    f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1;
    f.style.cssText = 'position:fixed; left:-10000px; top:0; width:190mm; height:277mm; border:0; visibility:hidden;';
    document.body.appendChild(f);
    return f;
}
// 화면에서는 인쇄 창의 body 여백 0 이 안 걸린다 — 같은 조건이 되게 덧붙인다. 다단 안에서는 '쪽 나눔'이 '칸 나눔'이다.
async function drawPages(frame, html) {
    const content = html.replaceAll('page-break-before: always', 'break-before: column');
    await new Promise(resolve => {
        frame.onload = resolve;
        frame.srcdoc = printHtml(`<div id="pages" style="width:190mm; height:277mm; column-width:190mm; column-gap:0; column-fill:auto;">${content}</div>`).replace('</head>', '<style>body{margin:0}</style></head>');
    });
    return frame.contentDocument?.getElementById('pages') || null;
}
// 몇 번째 칸인지는 가운데로 센다 — 왼쪽 끝으로 세면 칸보다 살짝 넓은 사진(폭 100% + 테두리 2px, 가운데 정렬)이
//   앞 칸으로 1px 삐져나와 앞 쪽으로 잡혔다(10-19 회의록 사진 2장: 인쇄 3쪽인데 선은 하나)
const pageIn = pages => { const left0 = pages.getBoundingClientRect().left; return r => Math.max(0, Math.floor(((r.left + r.right) / 2 - left0) / PAGE_W)); };
// 서식 틀(문서 첫 요소)이 인쇄 몇 쪽에서 끝나나 — 끝은 틀 맨 끝 요소(기안의 맺음, 바닥에 붙은 absolute)로 본다.
//   기안 사진 1쪽 맞추기(docs.js fitNewDocPhotos)가 쓴다. 틀을 따로 둔다 — 같은 틀이면 쪽 경계 재기와 서로 srcdoc 를 갈아엎는다
export async function framePages(html) {
    const pages = await drawPages(sizer ||= makeProbe(), html), end = pages?.firstElementChild?.lastElementChild;
    return end ? pageIn(pages)(end.getBoundingClientRect()) + 1 : 1;
}
// 쪽을 가르는 단위 — 글줄(글자 마디의 줄 상자)·표 줄·사진. 인쇄용 문서와 미리보기 종이에서 같은 순서로 나온다.
//   맺음(첨부서류·발신명의)은 종이 바닥에 붙은 absolute 라 '어느 쪽에 있나'에만 쓰고 선 위치에는 안 쓴다.
function atoms(root) {
    const d = root.ownerDocument, view = d.defaultView, range = d.createRange(), out = [];
    const walker = d.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) {
        let rects;
        if (n.nodeType === 3) { if (!n.data.trim()) continue; range.selectNodeContents(n); rects = range.getClientRects(); }
        else if (n.tagName === 'TR' || n.tagName === 'IMG') rects = n.getClientRects();
        else continue;
        let abs = false;
        for (let e = n.parentElement; e && e !== root; e = e.parentElement) if (view.getComputedStyle(e).position === 'absolute') { abs = true; break; }
        out.push({ rects: [...rects], abs });
    }
    return out;
}
export async function markPageBreaks(area, scaler, scale) {
    const seq = ++probeSeq;
    // 다 잰 뒤에 한 번에 바꾼다 — 먼저 지우면 입력할 때마다 선과 종이 높이가 깜빡인다
    const paint = ys => {
        scaler.querySelectorAll('.doc-page-break').forEach(el => el.remove());
        area.style.minHeight = ys.length ? (ys[ys.length - 1] + PAGE_H + PAPER_PAD) + 'px' : '';   // 마지막 쪽도 한 장 높이까지 — '2쪽이 생겼다'가 보이게
        scaler.style.position = 'relative';
        ys.forEach((y, n) => {
            const line = document.createElement('div'), label = document.createElement('span');
            line.className = 'doc-page-break';
            line.style.top = (y * scale) + 'px';
            label.textContent = `${n + 2}쪽`;   // 선 아래가 몇 쪽인지
            line.appendChild(label); scaler.appendChild(line);
        });
    };
    if (!area.querySelector('table')) return paint([]);   // 아직 안내문만 있을 때
    probe ||= makeProbe();
    const pages = await drawPages(probe, area.innerHTML);
    if (seq !== probeSeq || !area.isConnected) return;   // 그 사이 다시 그려졌으면 새 호출이 긋는다
    if (!pages) return;
    const pageOf = pageIn(pages);
    const p = atoms(pages), a = atoms(area);
    const units = p.flatMap((t, i) => t.rects.map((r, j) => ({ i, j, abs: t.abs, page: pageOf(r) })));
    const last = units.reduce((m, u) => Math.max(m, u.page), 0);
    // 인쇄 쪽 → 미리보기 위치: 같은 번째 단위의 미리보기 좌표(화면 좌표 ÷ 축소 × 글자 크게)
    const ar = area.getBoundingClientRect(), k = ar.width / area.offsetWidth || scale;
    const yOf = (u, edge) => { const rs = a[u.i]?.rects || [], r = rs[Math.min(u.j, rs.length - 1)]; return r ? (r[edge] - ar.top) / k : null; };
    // 미리보기에 같은 번째 조각이 있는 단위만 선 위치로 쓴다. 쪽에 걸쳐 나뉜 표 줄(회의록 의결사항 칸이 길 때)은
    //   인쇄에선 조각이 둘인데 미리보기엔 하나라, 뒷조각이 줄 맨 위로 잡혀 선이 칸 꼭대기에 그어졌다(10-19 실측).
    //   그 안의 글줄은 양쪽 줄 수가 같으니 글줄이 선 위치를 정한다.
    const ok = u => !u.abs && (a[u.i]?.rects.length || 0) > u.j;
    const ys = [];
    for (let pg = 1; pg <= last; pg++) {
        // 새 쪽 첫 단위의 위 — 없으면(맺음 자리만 넘어간 쪽) 앞 쪽 마지막 단위의 아래
        const first = units.find(u => u.page === pg && ok(u)), prev = units.filter(u => u.page === pg - 1 && ok(u)).pop();
        const y = first ? yOf(first, 'top') : prev ? yOf(prev, 'bottom') : null;
        if (y != null) ys.push(y);
    }
    paint(ys);
}

export { printDoc };
