// ============================================
// 공문 본문 블록 — 표·사진·글을 '본문 안'에 둔다 (2026-10-09)
//   저장: rawData.docBodyBlocks = [{type:'text',text} | {type:'table',rows,merges,fmt} | {type:'image',src,caption,size}]
//     표: rows = 칸 글자(직사각형) · merges = [[행,열,행수,열수]] 합친 칸 · fmt = {'행-열': {a:'center'|'right'|'left', b:true}}
//   ★본문 사진은 docPhotos(첨부)에 넣지 않는다 — 넣으면 본사 화면 '첨부 N건'에 이중 집계되고
//     기안용지 하단 붙임 사진에도 한 번 더 찍힌다.
//   ★미리보기·결재함·인쇄 HTML 은 sanitizeStoredHtml 이 이미 허용하는 DIV·IMG·TABLE(+rowspan·colspan)만으로 그린다.
//     printApproval 은 앱 CSS 없이 새 창에 innerHTML 만 옮기므로 스타일은 전부 인라인이다.
//   표 편집은 한글처럼 — 칸에 바로 적고, 끌어서 여러 칸을 골라 합치기·나누기·정렬한다.
// ============================================
import { state } from '../store.js';
import { html, uiAlert, uiConfirm } from '../utils/dom.js';
import { compressImage, uploadPhotosToStorage } from './photos.js';

const LIMIT_BLOCKS = 30, LIMIT_ROWS = 150, LIMIT_COLS = 60, LIMIT_TEXT = 120000;
// 엑셀 '방안지' 서식(좁은 열 수십 개를 합쳐 칸을 만든 양식)은 받은 그대로는 열이 많다 — 이만큼까지 받아서
//   칸이 하나도 시작하지 않는 열을 접은 뒤 LIMIT_COLS 로 잰다(10-09 실측: 40열 양식이 30열 제한에 막혔다).
const RAW_COLS = 256;
const MIN_W = 2;   // 열 하나의 최소 폭(표 폭 대비 %)
const TOO_BIG = `표는 ${LIMIT_ROWS}행·${LIMIT_COLS}열까지 넣을 수 있습니다. 범위를 나눠 복사하거나 원본 파일을 첨부해 주세요.`;
const SIZES = { small: ['작게', 50], medium: ['보통', 75], large: ['본문 폭', 100] };   // 저장값(size) — 옛 블록을 읽을 때만 쓴다
// 사진 배치(11-05 사용자 "한 장이든 두 장이든 네 장이든 유도리 있게") — '한 줄에 1장(large) / 2장(small)' + 크기 막대(pct).
//   크기는 폭과 높이 상한을 같이 줄여 세로·가로 사진이 같은 비율로 작아진다(예전엔 높이 상한이 늘 150mm 라 세로 사진은 '보통'과 '본문 폭'이 똑같았다).
//   100% = 예전 그대로(1장: 본문 폭·150mm · 2장: 49%·110mm). pct 없는 옛 블록은 보통 75, 나머지 100.
//   auto — 아직 손대지 않은 사진. 기안은 넣거나 뺄 때 이 사진들을 1쪽에 들어가게 맞춘다(docs.js fitDocPhotos)
const ROW = [['large', '1장'], ['small', '2장']];
const PCT_MIN = 20, pctOK = v => Number(v) >= PCT_MIN && Number(v) <= 100;
const pctOf = b => pctOK(b.pct) ? Math.round(Number(b.pct)) : b.size === 'medium' ? 75 : 100;
const r1 = v => Math.round(v * 10) / 10;
const imgBox = b => b.size === 'small' ? { w: r1(49 * pctOf(b) / 100), h: r1(110 * pctOf(b) / 100) } : { w: pctOf(b), h: r1(1.5 * pctOf(b)) };   // 폭 % · 높이 상한 mm
const LABEL = { text: '글', table: '표', image: '사진' };
// ★정렬은 저장된 값(fmt.a)만 따른다. 예전엔 '숫자처럼 보이는 칸은 오른쪽'을 그릴 때마다 판단해서,
//   글자를 고치거나 굵게만 해도 칸이 저절로 왼쪽↔오른쪽으로 튀었다(10-09 사용자 지적). 숫자 판단은 글로 붙여넣을 때 한 번만 한다.
const NUMERIC = /^[-+]?[\d,]+(\.\d+)?\s*(원|%)?$/;
const key = (r, c) => r + '-' + c;
// 편집기 — 기안(docBodyEditor)과 공고문(noticeBodyEditor, 10-10)이 같은 부품을 쓴다. 한 번에 한 화면만 보이므로
//   '지금 만지는 편집기'(cur)를 이벤트가 난 자리로 정하고, 표 칸 고르기 상태는 편집기가 바뀌면 비운다.
//   ★사진 폴더를 편집기마다 가른다 — uploadPhotosToStorage 는 '시각_순번'으로 이름을 지어 같은 폴더면 겹칠 수 있다.
const EDITORS = {
    docBodyEditor: { key: 'docBodyBlocks', folder: 'approvals/docBody', input: 'docBodyImageInput' },
    noticeBodyEditor: { key: 'noticeBodyBlocks', folder: 'notices/body', input: 'noticeBodyImageInput' },
};
let cur = 'docBodyEditor';
const listOf = id => state[EDITORS[id].key] ||= [];
const blocks = () => listOf(cur);
const ED = () => '#' + cur;
// 이벤트가 난 자리의 편집기 — 붙여넣기 칸·파일 입력은 편집기 밖에 있어 data-editor 로 이름을 단다
const editorOf = el => el?.closest?.('[data-editor]')?.dataset.editor || el?.closest?.('.dbe[id]')?.id || '';
function use(id) {
    if (!EDITORS[id] || id === cur) return;
    cur = id; sel = anchor = null; resizing = null; drag = false;
}
const imageOK = src => typeof src === 'string' && (/^data:image\/(png|jpeg|webp);base64,/.test(src) || /^https:\/\//.test(src));
// 칸은 글자만 받는다(plaintext-only). 지원하지 않는 브라우저는 true 로 두고 붙여넣기를 직접 글자로 넣는다.
const CE = (() => { try { const d = document.createElement('div'); d.contentEditable = 'plaintext-only'; return d.contentEditable === 'plaintext-only' ? 'plaintext-only' : 'true'; } catch { return 'true'; } })();
const grow = el => { if (!el.offsetParent) return; el.style.height = 'auto'; el.style.height = el.scrollHeight + 2 + 'px'; };
let sel = null, anchor = null, drag = false, pick = false, restoring = false;   // 표 칸 고르기(한 번에 한 표)
let resizing = null;   // 열 폭 눈금 끌기 { i, k, x0, w0, width }

// ── 표 자료 ──
// ponytail: 엑셀 서식은 정렬·굵게·합친 칸·열 폭만 가져온다(글꼴·색·테두리 두께·행 높이는 버린다). 150행×60열까지 — 넘으면 원본을 첨부로.
export function parseTsv(text) {
    if (typeof text !== 'string' || text.length > LIMIT_TEXT) throw new Error(TOO_BIG);
    const rows = [], row = []; let cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '"' && (quoted || cell === '')) {
            if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted;
        } else if (!quoted && (c === '\t' || c === '\n' || c === '\r')) {
            row.push(cell); cell = '';
            if (c !== '\t') { rows.push(row.splice(0)); if (c === '\r' && text[i + 1] === '\n') i++; }
        } else cell += c;
    }
    if (quoted) throw new Error('표의 따옴표가 닫히지 않았습니다. 엑셀에서 다시 복사해 주세요.');
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return validateRows(rows);
}

function validateRows(rows) {
    if (!Array.isArray(rows) || !rows.length || rows.length > LIMIT_ROWS || rows.some(r => !Array.isArray(r) || r.length > LIMIT_COLS)) throw new Error(TOO_BIG);
    const width = Math.max(...rows.map(r => r.length));
    if (!width || rows.flat().reduce((n, c) => n + String(c ?? '').length, 0) > LIMIT_TEXT) throw new Error('표가 너무 큽니다.');
    return rows.map(r => Array.from({ length: width }, (_, i) => String(r[i] ?? '')));
}

// 겹치거나 표 밖으로 나간 합치기는 버린다(먼저 온 것이 이긴다)
function cleanMerges(list, R, C) {
    const taken = new Set(), out = [];
    for (const m of Array.isArray(list) ? list.slice(0, 2000) : []) {
        if (!Array.isArray(m) || m.length !== 4 || !m.every(Number.isInteger)) continue;
        const [r, c, rs, cs] = m;
        if (r < 0 || c < 0 || rs < 1 || cs < 1 || rs * cs < 2 || r + rs > R || c + cs > C) continue;
        const cells = [];
        for (let i = r; i < r + rs; i++) for (let j = c; j < c + cs; j++) cells.push(key(i, j));
        if (cells.some(k => taken.has(k))) continue;
        cells.forEach(k => taken.add(k)); out.push([r, c, rs, cs]);
    }
    return out;
}
function cleanFmt(fmt, R, C) {
    const out = {};
    for (const [k, v] of Object.entries(fmt && typeof fmt === 'object' ? fmt : {}).slice(0, 5000)) {
        const [r, c] = k.split('-').map(Number);
        if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= R || c >= C || !v) continue;
        const f = {};
        if (['left', 'center', 'right'].includes(v.a)) f.a = v.a;
        if (v.b === true) f.b = true;
        if (f.a || f.b) out[key(r, c)] = f;
    }
    return out;
}
// 열 폭(표 폭 대비 %) — 합이 100. 없거나 개수가 안 맞으면 고르게, 너무 좁은 열은 MIN_W 까지 넓힌다.
//   ★폭을 저장하는 이유: 폭을 브라우저에 맡기면(table-layout:auto) 글자가 굵어지기만 해도 열 폭이 다시 계산돼
//   표 전체가 출렁인다(10-09 실측 — 굵게 한 번에 [257,143,104,145] → [252,140,103,153]).
export function cleanWidths(w, C) {
    const raw = Array.isArray(w) && w.length === C && w.every(x => Number.isFinite(x) && x > 0) ? w : Array(C).fill(1);
    const sum = raw.reduce((a, b) => a + b, 0);
    const pct = raw.map(x => Math.max(MIN_W, x / sum * 100)), total = pct.reduce((a, b) => a + b, 0);
    return pct.map(x => Math.round(x / total * 1000) / 10);
}
function cleanTable(t) {
    const rows = validateRows(t.rows), C = rows[0].length;
    return { type: 'table', rows, merges: cleanMerges(t.merges, rows.length, C), fmt: cleanFmt(t.fmt, rows.length, C), widths: cleanWidths(t.widths, C) };
}

// 칸 글자 — 브라우저가 화면에 그리는 대로 읽는다. HTML 소스의 줄바꿈·들여쓰기는 글자가 아니다(접는다).
//   엑셀은 칸 안 줄바꿈(Alt+Enter)을 <br>, 연속 공백을 &nbsp; 로 준다 — 그 둘만 살린다.
//   (10-09 실측: textContent 를 그대로 쓰면 '결\n\n재' 가 '결\n    \n    재' 로 들어왔다)
function cellText(cell) {
    const c = cell.cloneNode(true), walker = c.ownerDocument.createTreeWalker(c, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) n.data = n.data.replace(/[ \t\r\n\f]+/g, ' ');
    c.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
    return c.textContent.split('\n').map(s => s.replace(/^ +| +$/g, '')).join('\n').replace(/\u00a0/g, ' ').trim();
}

// 붙여넣은 HTML(엑셀·한글·웹)에서 첫 표의 값·합친 칸·정렬·굵게만 꺼낸다.
//   스타일 시트는 글자로만 읽는다(DOMParser 문서는 그리지도 실행하지도 않는다) — 엑셀은 정렬·굵게를 .xl65 같은 클래스에 둔다.
export function tableFromHtml(raw) {
    if (!raw || !/<table/i.test(raw)) return null;
    if (raw.length > 1000000) throw new Error('표가 너무 큽니다.');
    const table = new DOMParser().parseFromString(raw, 'text/html').querySelector('table');
    if (!table) return null;
    const css = {};
    for (const m of raw.matchAll(/\.([\w-]+)\s*\{([^}]*)\}/g)) css[m[1]] = m[2];
    const rows = [], merges = [], fmt = {}, starts = new Set();
    [...table.rows].forEach((tr, ri) => {
        const row = rows[ri] ||= []; let ci = 0;
        for (const cell of tr.cells) {
            while (row[ci] !== undefined) ci++;
            const rs = Math.max(1, cell.rowSpan), cs = Math.max(1, cell.colSpan);
            if (ri + rs > LIMIT_ROWS || ci + cs > RAW_COLS) throw new Error(TOO_BIG);
            for (let r = ri; r < ri + rs; r++) for (let j = ci; j < ci + cs; j++) (rows[r] ||= [])[j] = r === ri && j === ci ? cellText(cell) : '';
            if (rs * cs > 1) merges.push([ri, ci, rs, cs]);
            starts.add(ci);
            let s = cell.getAttribute('style') || '';
            for (const cls of cell.classList) s += ';' + (css[cls] || '');
            const a = (cell.getAttribute('align') || (s.match(/text-align:\s*(left|center|right)/i) || [])[1] || '').toLowerCase();
            const b = /font-weight:\s*(700|800|900|bold)/i.test(s) || !!cell.querySelector('b,strong');
            if (a || b) fmt[key(ri, ci)] = { ...(a ? { a } : {}), ...(b ? { b: true } : {}) };
            ci += cs;
        }
    });
    if (!rows.length) return null;
    const C = Math.max(...rows.map(r => r.length));
    // 열 폭: 엑셀은 <col width=픽셀 span=개수> 로 준다. 개수가 안 맞으면 고르게(cleanWidths).
    const widths = [...table.querySelectorAll('col')].flatMap(col => Array(Math.min(RAW_COLS, Math.max(1, col.span || 1))).fill(Number(col.getAttribute('width')) || 0));
    const t = { rows: rows.map(r => Array.from({ length: C }, (_, i) => r[i] ?? '')), merges, fmt, widths: cleanWidths(widths.slice(0, C), C) };
    // 칸이 하나도 시작하지 않는 열(모든 줄에서 왼쪽 합친 칸에 덮인 열)은 접는다 — 글자는 잃지 않고 폭은 왼쪽 열에 더한다.
    for (let c = C - 1; c > 0; c--) if (!starts.has(c)) deleteLines(t, 'c', c, 1);
    return cleanTable(t);
}

// 글(TSV)로 들어온 표 — 서식이 없으니 숫자처럼 보이는 칸만 이때 한 번 오른쪽으로 정해 둔다(엑셀 HTML 은 align=right 를 직접 준다).
function tsvTable(text) {
    const rows = parseTsv(text), fmt = {};
    rows.forEach((row, r) => row.forEach((v, c) => { if (NUMERIC.test(v.trim())) fmt[key(r, c)] = { a: 'right' }; }));
    return cleanTable({ rows, fmt });
}

export function normalizeBlocks(value) {
    if (!Array.isArray(value)) return [];
    return value.slice(0, LIMIT_BLOCKS).flatMap(b => {
        if (b?.type === 'text' && typeof b.text === 'string') return [{ type: 'text', text: b.text.slice(0, 20000) }];
        if (b?.type === 'image' && imageOK(b.src)) return [{ type: 'image', src: b.src, caption: String(b.caption || '').slice(0, 500), size: SIZES[b.size] ? b.size : 'large', ...(pctOK(b.pct) ? { pct: Math.round(Number(b.pct)) } : {}), ...(b.auto === true ? { auto: true } : {}) }];
        if (b?.type === 'table') { try { return [cleanTable(b)]; } catch { return []; } }
        return [];
    });
}

// 저장 직전: 검사 → 본문 사진만 따로 업로드 → 주소로 바꾼 블록.
//   검사가 업로드보다 먼저다(넘치는 표 때문에 사진만 올라가고 저장은 실패하는 일을 막는다).
//   실패하면 throw — 폼과 state 는 그대로 남는다.
export async function saveDocumentBlocks(id = 'docBodyEditor') {
    const list = listOf(id);
    if (list.length > LIMIT_BLOCKS) throw new Error('본문 블록은 30개까지 넣을 수 있습니다.');
    for (const b of list) {
        if (b.type === 'table') validateRows(b.rows);
        if ((b.text || '').length > 20000 || (b.caption || '').length > 500) throw new Error('본문 글은 20,000자, 사진 설명은 500자까지 입력할 수 있습니다.');
    }
    const pending = [...new Set(list.filter(b => b.type === 'image' && b.src.startsWith('data:')).map(b => b.src))];
    // ★폴더를 첨부(approvals/doc)와 가른다 — uploadPhotosToStorage 는 '시각_순번' 으로 이름을 지어 같은 폴더면 겹칠 수 있다.
    const urls = await uploadPhotosToStorage(pending, EDITORS[id].folder);
    const uploaded = new Map(pending.map((src, i) => [src, urls[i]]));
    if (pending.some(src => !uploaded.get(src))) throw new Error('본문 사진을 올리지 못했습니다. 다시 시도해 주세요.');
    return { blocks: normalizeBlocks(list).map(b => uploaded.has(b.src) ? { ...b, src: uploaded.get(b.src) } : b), uploaded };
}

// ponytail: Firestore 1MB보다 여유 있게 전체 HTML·원본을 함께 잰다. 넘쳐도 폼은 지우지 않는다.
export function checkedDocument(data) {
    if (new TextEncoder().encode(JSON.stringify(data)).length > 900000) throw new Error('문서가 너무 큽니다. 표를 나누거나 원본 파일을 첨부해 주세요.');
    return data;
}

export function restoreDocumentBlocks(value, id = 'docBodyEditor') {
    state[EDITORS[id].key] = normalizeBlocks(value);
    if (id === cur) sel = anchor = null;
    renderEditor(id);
}

// 그릴 칸 — 합쳐져 가려진 칸은 빠지고, 합친 칸은 rowspan/colspan 을 갖는다
export function tableCells(t) {
    const cover = new Map();
    for (const m of t.merges || []) for (let i = m[0]; i < m[0] + m[2]; i++) for (let j = m[1]; j < m[1] + m[3]; j++) cover.set(key(i, j), m);
    return t.rows.map((row, r) => row.flatMap((text, c) => {
        const m = cover.get(key(r, c));
        if (m && (m[0] !== r || m[1] !== c)) return [];
        return [{ r, c, rs: m ? m[2] : 1, cs: m ? m[3] : 1, text, f: (t.fmt || {})[key(r, c)] || {} }];
    }));
}
const span = cell => html.raw(`${cell.rs > 1 ? `rowspan="${cell.rs}"` : ''} ${cell.cs > 1 ? `colspan="${cell.cs}"` : ''}`);

// 기안용지·결재함·인쇄·본사 열람 공용(★편집 칸보다 먼저 둔다 — 검사의 XSS 머테이션이 첫 번째 칸 출력을 바꾼다)
//   열 폭은 table-layout:fixed + 맨 위 '폭 줄'(높이 0, 테두리 없음)로 고정한다. <colgroup> 을 안 쓰는 이유:
//   결재함은 저장된 HTML 을 sanitizeStoredHtml 로 거르는데 COL 은 허용 태그가 아니다(벗겨지면 폭이 사라진다).
export function renderTableHtml(table) {
    let t;
    try { t = cleanTable(table); } catch { return ''; }   // 본사 화면처럼 바깥에서 받은 표도 같은 검사를 거친다
    return html`<table style="width:100%; table-layout:fixed; border-collapse:collapse; margin:14px 0; font-size:14px; line-height:1.5;"><tbody><tr>${t.widths.map(w => html`<td style="width:${w}%; height:0; padding:0; border:0;"></td>`)}</tr>${tableCells(t).map(row => html`<tr style="break-inside:avoid; page-break-inside:avoid;">${row.map(cell => html`<td ${span(cell)} style="border:1px solid #444; padding:5px 7px; vertical-align:middle; white-space:pre-wrap; overflow-wrap:anywhere;${cell.f.a ? ' text-align:' + cell.f.a + ';' : ''}${cell.f.b ? ' font-weight:bold;' : ''}">${cell.text}</td>`)}</tr>`)}</tbody></table>`;
}

// 문단은 '공문 내용'(docs.js generateHWPDoc 의 purpose)과 같은 줄 서식 — 둘이 어긋나면 본문 들여쓰기가 들쭉날쭉해진다(한 쌍)
export function renderDocumentBlocks(id = 'docBodyEditor') {
    const list = listOf(id);
    if (!list.length) return '';
    const smallImg = b => b?.type === 'image' && b.size === 'small' && imageOK(b.src);
    const out = [];
    for (let i = 0; i < list.length; i++) {
        if (!smallImg(list[i])) { out.push(list[i]); continue; }
        const run = [];
        while (smallImg(list[i])) run.push(list[i++]);
        i--;
        out.push({ type: 'smallImages', run });
    }
    return html`<div>${out.map(b => b.type === 'smallImages'
        ? html`<div style="margin:14px 0; text-align:center;">${b.run.map(x => html`<div style="display:inline-block; width:${imgBox(x).w}%; padding:0 0.5%; box-sizing:border-box; vertical-align:top; break-inside:avoid; page-break-inside:avoid;"><img src="${x.src}" alt="${x.caption || '본문 사진'}" data-action="openImageViewer" style="width:100%; max-height:${imgBox(x).h}mm; object-fit:contain;">${x.caption ? html`<div style="margin-top:4px; font-size:13px;">${x.caption}</div>` : ''}</div>`)}</div>`
        : b.type === 'text'
        ? html`<div style="margin:10px 0;">${b.text.split('\n').filter(line => line.trim()).map(line => html`<div style="text-indent:15px; margin-bottom:6px;">${line}</div>`)}</div>`
        : b.type === 'image' && imageOK(b.src)
        ? html`<div style="margin:14px 0; text-align:center; break-inside:avoid; page-break-inside:avoid;"><img src="${b.src}" alt="${b.caption || '본문 사진'}" data-action="openImageViewer" style="display:inline-block; width:${imgBox(b).w}%; max-width:100%; max-height:${imgBox(b).h}mm; object-fit:contain;">${b.caption ? html`<div style="margin-top:6px; font-size:13px;">${b.caption}</div>` : ''}</div>`
        : b.type === 'table' ? renderTableHtml(b) : '')}</div>`;
}

// ── 표 고치기: 행·열 넣고 빼기 · 합치기 · 나누기 · 정렬 ──
// 한 축에서 at 앞에 n개 넣기(n>0) 또는 at 부터 -n개 지우기(n<0) 했을 때 [시작, 길이] — 다 지워지면 null.
//   합친 칸 '안'에 넣으면 합친 칸이 늘어난다(한글과 같다).
export function shiftAxis(start, len, at, n) {
    const end = start + len;
    if (n > 0) return at <= start ? [start + n, len] : at < end ? [start, len + n] : [start, len];
    const d = -n, delEnd = at + d;
    const left = Math.max(0, Math.min(end, at) - start) + Math.max(0, end - Math.max(start, delEnd));
    if (!left) return null;
    return [start < at ? start : start >= delEnd ? start - d : at, left];
}
function remap(t, axis, at, n) {
    const p = axis === 'r' ? 0 : 1;
    t.merges = t.merges.flatMap(m => {
        const s = shiftAxis(m[p], m[p + 2], at, n); if (!s) return [];
        const nm = [...m]; nm[p] = s[0]; nm[p + 2] = s[1];
        return nm[2] * nm[3] > 1 ? [nm] : [];
    });
    t.fmt = Object.fromEntries(Object.entries(t.fmt).flatMap(([k, v]) => {
        const rc = k.split('-').map(Number), s = shiftAxis(rc[p], 1, at, n);
        if (!s) return [];
        rc[p] = s[0]; return [[key(rc[0], rc[1]), v]];
    }));
}
export function insertLines(t, axis, at, n = 1) {
    if (axis === 'r') t.rows.splice(at, 0, ...Array.from({ length: n }, () => Array(t.rows[0].length).fill('')));
    else t.rows.forEach(row => row.splice(at, 0, ...Array(n).fill('')));
    // 새 열은 평균 폭으로 넣고 전체를 다시 100% 로 맞춘다
    if (axis === 'c' && t.widths) { t.widths.splice(at, 0, ...Array(n).fill(100 / t.widths.length)); t.widths = cleanWidths(t.widths, t.rows[0].length); }
    remap(t, axis, at, n);
}
export function deleteLines(t, axis, at, n) {
    const p = axis === 'r' ? 0 : 1;
    // 지워지는 줄에 왼쪽 위가 있던 합친 칸이 살아남으면, 그 글자를 새 왼쪽 위로 옮긴다
    const moved = t.merges.filter(m => m[p] >= at && m[p] < at + n && shiftAxis(m[p], m[p + 2], at, -n))
        .map(m => ({ r: p === 0 ? at : m[0], c: p === 1 ? at : m[1], text: t.rows[m[0]][m[1]], f: t.fmt[key(m[0], m[1])] }));
    if (axis === 'r') t.rows.splice(at, n); else t.rows.forEach(row => row.splice(at, n));
    // 지운 열의 폭은 왼쪽 열(맨 앞이면 새 맨 앞 열)이 받는다 — 나머지 열은 그 자리 그대로
    if (axis === 'c' && t.widths) { const gone = t.widths.splice(at, n).reduce((a, b) => a + b, 0); if (t.widths.length) t.widths[Math.max(0, at - 1)] += gone; }
    remap(t, axis, at, -n);
    for (const x of moved) { if (!t.rows[x.r][x.c]) t.rows[x.r][x.c] = x.text; if (x.f) t.fmt[key(x.r, x.c)] = x.f; }
}
// 고른 범위를 합친 칸이 걸치지 않게 넓힌다
export function expandRange(t, r0, c0, r1, c1) {
    for (let changed = true; changed;) {
        changed = false;
        for (const [r, c, rs, cs] of t.merges) {
            if (r > r1 || r + rs - 1 < r0 || c > c1 || c + cs - 1 < c0) continue;
            const n = [Math.min(r0, r), Math.min(c0, c), Math.max(r1, r + rs - 1), Math.max(c1, c + cs - 1)];
            if (n[0] !== r0 || n[1] !== c0 || n[2] !== r1 || n[3] !== c1) { [r0, c0, r1, c1] = n; changed = true; }
        }
    }
    return { r0, c0, r1, c1 };
}
const inside = (m, s) => m[0] >= s.r0 && m[1] >= s.c0 && m[0] + m[2] - 1 <= s.r1 && m[1] + m[3] - 1 <= s.c1;
// 합치기 — 글자는 읽는 순서대로 줄을 바꿔 왼쪽 위 칸에 모은다(한글과 같다)
export function mergeRange(t, s) {
    if (s.r0 === s.r1 && s.c0 === s.c1) throw new Error('합칠 칸을 두 칸 이상 고르세요. 칸을 누른 채 끌면 여러 칸이 골라집니다.');
    const texts = [];
    for (let r = s.r0; r <= s.r1; r++) for (let c = s.c0; c <= s.c1; c++) {
        if (t.rows[r][c].trim()) texts.push(t.rows[r][c]);
        t.rows[r][c] = '';
        if (r !== s.r0 || c !== s.c0) delete t.fmt[key(r, c)];
    }
    t.rows[s.r0][s.c0] = texts.join('\n');
    t.merges = t.merges.filter(m => !inside(m, s));
    t.merges.push([s.r0, s.c0, s.r1 - s.r0 + 1, s.c1 - s.c0 + 1]);
}
export function splitRange(t, s) {
    const before = t.merges.length;
    t.merges = t.merges.filter(m => !inside(m, s));
    if (t.merges.length === before) throw new Error('합친 칸을 골라야 나눌 수 있습니다. 칸을 더 만들려면 행 추가·열 추가를 쓰세요.');
}
function formatRange(t, s, op) {
    const cells = tableCells(t).flat().filter(c => c.r >= s.r0 && c.r <= s.r1 && c.c >= s.c0 && c.c <= s.c1);
    const allBold = cells.every(c => c.f.b);
    for (const c of cells) {
        const f = { ...(t.fmt[key(c.r, c.c)] || {}) };
        if (op === 'bold') { if (allBold) delete f.b; else f.b = true; } else f.a = op;
        if (f.a || f.b) t.fmt[key(c.r, c.c)] = f; else delete t.fmt[key(c.r, c.c)];
    }
}
// 칸 안에 엑셀 범위를 붙이면 그 칸부터 채운다(모자라면 행·열을 늘린다)
export function pasteGrid(t, r, c, g) {
    const needR = r + g.rows.length, needC = c + g.rows[0].length;
    if (needR > LIMIT_ROWS || needC > LIMIT_COLS) throw new Error(TOO_BIG);
    if (needR > t.rows.length) insertLines(t, 'r', t.rows.length, needR - t.rows.length);
    if (needC > t.rows[0].length) insertLines(t, 'c', t.rows[0].length, needC - t.rows[0].length);
    const area = { r0: r, c0: c, r1: needR - 1, c1: needC - 1 };
    t.merges = t.merges.filter(m => m[0] > area.r1 || m[0] + m[2] - 1 < area.r0 || m[1] > area.c1 || m[1] + m[3] - 1 < area.c0);
    g.rows.forEach((row, i) => row.forEach((v, j) => { t.rows[r + i][c + j] = v; delete t.fmt[key(r + i, c + j)]; }));
    g.merges.forEach(([mr, mc, rs, cs]) => t.merges.push([mr + r, mc + c, rs, cs]));
    Object.entries(g.fmt).forEach(([k, v]) => { const [a, b] = k.split('-').map(Number); t.fmt[key(a + r, b + c)] = v; });
    t.merges = cleanMerges(t.merges, t.rows.length, t.rows[0].length);
}

// ── 편집 화면 ──
const cellEl = (i, r, c) => document.querySelector(`${ED()} td[data-i="${i}"][data-r="${r}"][data-c="${c}"]`);
const posOf = td => ({ i: Number(td.dataset.i), r: Number(td.dataset.r), c: Number(td.dataset.c) });
function setSel(a, b) {
    const t = blocks()[a.i];
    if (!t || t.type !== 'table') { sel = null; return; }
    sel = { i: a.i, ...expandRange(t, Math.min(a.r, b.r), Math.min(a.c, b.c), Math.max(a.r, b.r), Math.max(a.c, b.c)) };
    paintSel();
}
function paintSel() {
    document.querySelectorAll(`${ED()} td.sel`).forEach(td => td.classList.remove('sel'));
    document.querySelectorAll(`${ED()} .dbe-selbtn`).forEach(b => b.remove());
    if (!sel || (sel.r0 === sel.r1 && sel.c0 === sel.c1)) return;
    document.querySelectorAll(`${ED()} td[data-i="${sel.i}"]`).forEach(td => {
        const { r, c } = posOf(td);
        if (r >= sel.r0 && r <= sel.r1 && c >= sel.c0 && c <= sel.c1) td.classList.add('sel');
    });
    selButton();
}
// 고른 칸 바로 옆에 '이 줄 삭제'·'이 열 삭제' — 고르고 → 바로 옆을 누르는 손버릇에 맞춘다(10-10 사용자 요청).
//   줄을 고르고 오른쪽 위 '표 삭제'를 '고른 줄 삭제'로 알고 누르던 실수 때문이다. 줄·열이 통째로 골라졌을 때만 뜬다(표 전체면 '표 삭제').
//   위치는 offsetTop/Left(배치 px)로 잰다 — 화면 좌표는 글자 크게(zoom)가 곱해져 있다.
function selButton() {
    const t = blocks()[sel.i], cells = [...document.querySelectorAll(`${ED()} td.sel[data-i="${sel.i}"]`)];
    if (t?.type !== 'table' || !cells.length) return;
    const rows = sel.c0 === 0 && sel.c1 === t.rows[0].length - 1, cols = sel.r0 === 0 && sel.r1 === t.rows.length - 1;
    if (!rows && !cols) return;
    const n = rows ? sel.r1 - sel.r0 + 1 : sel.c1 - sel.c0 + 1;
    const [op, label] = rows && cols ? ['remove', '표 삭제'] : rows ? ['delrow', n > 1 ? `${n}줄 삭제` : '이 줄 삭제'] : ['delcol', n > 1 ? `${n}열 삭제` : '이 열 삭제'];
    const table = cells[0].closest('table');
    const top = Math.min(...cells.map(td => td.offsetTop)), bottom = Math.max(...cells.map(td => td.offsetTop + td.offsetHeight));
    const right = Math.max(...cells.map(td => td.offsetLeft + td.offsetWidth));
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'dbe-selbtn'; btn.textContent = label;
    Object.assign(btn.dataset, { action: 'blockEdit', op, i: String(sel.i) });
    btn.style.top = table.offsetTop + (top + bottom) / 2 + 'px';
    btn.style.left = table.offsetLeft + right - 8 + 'px';
    table.closest('.dbe-grid')?.appendChild(btn);
}
// ★preventScroll — 도구를 누르면 표를 다시 그리고 커서를 돌려놓는데, 그때 화면이 칸 쪽으로 튀면 '표 위치가 바뀐다'로 보인다.
function caretTo(i, r, c) {
    const td = cellEl(i, r, c); if (!td) return;
    restoring = true; td.focus({ preventScroll: true }); restoring = false;
    const range = document.createRange(); range.selectNodeContents(td); range.collapse(false);
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(range);
}

function tableEditor(t, i) {
    return html`<div class="dbe-ttools">
            <span class="dbe-tgroup"><button type="button" data-action="blockEdit" data-op="row" data-i="${i}">행 추가</button><button type="button" data-action="blockEdit" data-op="delrow" data-i="${i}">행 삭제</button><button type="button" data-action="blockEdit" data-op="col" data-i="${i}">열 추가</button><button type="button" data-action="blockEdit" data-op="delcol" data-i="${i}">열 삭제</button></span>
            <span class="dbe-tgroup"><button type="button" data-action="blockEdit" data-op="merge" data-i="${i}">셀 합치기</button><button type="button" data-action="blockEdit" data-op="split" data-i="${i}">셀 나누기</button></span>
            <span class="dbe-tgroup"><button type="button" data-action="blockEdit" data-op="left" data-i="${i}">왼쪽</button><button type="button" data-action="blockEdit" data-op="center" data-i="${i}">가운데</button><button type="button" data-action="blockEdit" data-op="right" data-i="${i}">오른쪽</button><button type="button" data-action="blockEdit" data-op="bold" data-i="${i}" class="dbe-bold">굵게</button></span>
            <button type="button" class="dbe-pick" data-action="blockEdit" data-op="pick" data-i="${i}" aria-pressed="${pick ? 'true' : 'false'}">여러 칸 고르기</button>
        </div>
        <div class="dbe-table-scroll"><div class="dbe-grid" style="min-width:${t.widths.length * 52}px">
            <div class="dbe-ruler">${gripPositions(t.widths).map((left, k) => html`<span class="dbe-grip" data-dbe="grip" data-i="${i}" data-k="${k}" style="left:${left}%" tabindex="0" role="separator" aria-orientation="vertical" aria-label="${k + 1}열과 ${k + 2}열 사이 — 끌거나 왼쪽·오른쪽 화살표로 폭 조절"></span>`)}</div>
            <table class="dbe-table" data-i="${i}"><colgroup>${t.widths.map(w => html`<col style="width:${w}%">`)}</colgroup><tbody>${tableCells(t).map(row => html`<tr>${row.map(cell => html`<td contenteditable="${CE}" data-dbe="cell" data-i="${i}" data-r="${cell.r}" data-c="${cell.c}" ${span(cell)} style="${[cell.f.a && 'text-align:' + cell.f.a, cell.f.b && 'font-weight:700'].filter(Boolean).join(';')}" aria-label="표 ${i + 1}의 ${cell.r + 1}행 ${cell.c + 1}열">${cell.text}</td>`)}</tr>`)}</tbody></table>
        </div></div>
        <p class="dbe-hint">칸을 누른 채 끌면 여러 칸이 골라집니다. 표 위 눈금을 끌면 열 폭이 바뀝니다. 엑셀 범위는 칸을 누르고 Ctrl+V 하면 그 칸부터 채워집니다.</p>`;
}
// 열 경계 눈금 위치(%) — 마지막 경계(표 오른쪽 끝)는 빼고
const gripPositions = w => w.slice(0, -1).map((_, k) => Math.round(w.slice(0, k + 1).reduce((a, b) => a + b, 0) * 10) / 10);
// 경계 k(열 k 와 k+1 사이)를 옮긴다 — 두 열의 폭 합은 그대로, 각자 MIN_W 이상
function moveGrip(t, k, a) {
    const pair = t.widths[k] + t.widths[k + 1];
    a = Math.min(pair - MIN_W, Math.max(MIN_W, a));
    t.widths[k] = Math.round(a * 10) / 10; t.widths[k + 1] = Math.round((pair - a) * 10) / 10;
}
// 다시 그리지 않고 폭만 바꾼다 — 끄는 도중에 표를 새로 그리면 잡고 있던 눈금이 사라진다
function paintWidths(i) {
    const t = blocks()[i], grid = document.querySelector(`${ED()} table[data-i="${i}"]`)?.closest('.dbe-grid');
    if (!t || !grid) return;
    grid.querySelectorAll('col').forEach((col, k) => { col.style.width = t.widths[k] + '%'; });
    gripPositions(t.widths).forEach((left, k) => { const g = grid.querySelector(`.dbe-grip[data-k="${k}"]`); if (g) g.style.left = left + '%'; });
}

function blockBody(b, i) {
    if (b.type === 'table') return tableEditor(b, i);
    if (b.type === 'image') {
        const small = b.size === 'small', p = pctOf(b);
        return html`<div class="dbe-img-box"><img src="${b.src}" alt="본문 사진 ${i + 1}" style="width:${imgBox(b).w}%"></div>
        <div class="dbe-img-fields"><input type="text" data-dbe="field" data-field="caption" data-i="${i}" value="${b.caption}" maxlength="500" placeholder="사진 설명 (적지 않아도 됩니다)" aria-label="사진 ${i + 1} 설명"></div>
        <div class="dbe-img-fields"><span class="dbe-size-lbl">한 줄에</span><span class="dbe-seg" role="group" aria-label="한 줄에 놓을 사진 수">${ROW.map(([v, label]) => html`<button type="button" data-action="blockEdit" data-op="size" data-size="${v}" data-i="${i}" aria-pressed="${(v === 'small') === small ? 'true' : 'false'}">${label}</button>`)}</span>
        <label class="dbe-size"><span class="dbe-size-lbl">크기</span><input type="range" min="${PCT_MIN}" max="100" step="5" value="${p}" data-dbe="field" data-field="pct" data-i="${i}" aria-label="사진 ${i + 1} 크기"><output>${p}%</output></label></div>`;
    }
    return html`<textarea class="dbe-text" rows="3" data-dbe="field" data-field="text" data-i="${i}" aria-label="본문 글 ${i + 1}" placeholder="본문에 이어서 적을 내용">${b.text}</textarea>`;
}

function renderEditor(id = cur) {
    const root = document.getElementById(id);
    if (!root) return;
    const list = listOf(id);
    root.innerHTML = html`${list.map((b, i) => html`<section class="dbe-block"><div class="dbe-head"><span class="dbe-tag">${LABEL[b.type]} ${i + 1}</span><span class="dbe-acts"><button type="button" data-action="blockEdit" data-op="up" data-i="${i}" ${html.raw(i === 0 ? 'disabled' : '')}>위로</button><button type="button" data-action="blockEdit" data-op="down" data-i="${i}" ${html.raw(i === list.length - 1 ? 'disabled' : '')}>아래로</button><button type="button" class="dbe-del" data-action="blockEdit" data-op="remove" data-i="${i}">${LABEL[b.type]} 삭제</button></span></div>${blockBody(b, i)}</section>`)}`;
    paintSel();
}

// 비동기로 끝난 변경(사진 변환·클립보드 읽기)은 이벤트가 안 남는다 — 미리보기(main.js LIVE_PREVIEW)를 직접 깨운다.
function changed() {
    document.getElementById(cur)?.dispatchEvent(new Event('change', { bubbles: true }));
}

// 투명 PNG(화면 캡처·도면 등)를 JPEG 로 바꾸면 투명한 곳이 검게 된다 — 흰 바탕을 먼저 깐다. 지출품의서도 이 함수를 쓴다.
//   (엑셀 일반 복사로 들어오는 PNG 는 투명도 없는 RGB 였다 — 10-09 실측. 그 밖의 그림을 위한 것.)
export async function imageFileToJpeg(file, maxWidth = 1200) {
    if (file.size > 20 * 1024 * 1024) throw new Error('사진은 한 장당 20MB 이하로 넣어 주세요.');
    const url = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reader.onabort = () => reject(new Error('사진을 읽지 못했습니다. 다시 넣어 주세요.'));
        reader.readAsDataURL(file);
    });
    const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('읽을 수 없는 사진입니다. PNG·JPG로 다시 넣어 주세요.'));
        im.src = url;
    });
    if (!img.width || !img.height || img.width * img.height > 40000000) throw new Error('사진이 너무 큽니다. 범위를 나눠 복사해 주세요.');
    const scale = Math.min(1, maxWidth / img.width), canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return compressImage(canvas, 200);
}

// 클립보드의 실제 이미지 파일만 받는다. HTML 안의 외부 이미지 주소는 읽지 않는다.
export function clipboardImageFiles(items) {
    return Array.from(items || []).filter(item => item.kind === 'file' && /^image\/(png|jpeg|webp|bmp|gif)$/.test(item.type)).map(item => item.getAsFile()).filter(Boolean);
}

// '붙여넣기' 버튼 경로 — 브라우저가 한 번 허락을 묻는다. 엑셀 일반 복사(Ctrl+C)는 표(HTML)와 그림(PNG)을 같이 준다(10-09 Edge 실측).
export async function readClipboard() {
    if (!navigator.clipboard?.read) throw new Error('이 브라우저에서는 버튼으로 붙여넣을 수 없습니다. 붙여넣기 칸을 누르고 Ctrl+V를 눌러 주세요.');
    const out = { files: [], html: '', text: '' };
    // unsanitized — 크롬은 정리하면서 <style> 을 지운다. 엑셀은 가운데·굵게를 .xl65 같은 클래스(<style>)에 두므로 그대로는 서식이 빠진다(10-09 실측).
    //   받은 HTML 은 DOMParser 로 글자·속성만 읽고 화면에 넣지 않는다(tableFromHtml). 옵션을 모르는 브라우저는 무시하고 정리본을 준다.
    for (const item of await navigator.clipboard.read({ unsanitized: ['text/html'] })) {
        const type = item.types.find(t => /^image\/(png|jpeg|webp|bmp|gif)$/.test(t));
        if (type) out.files.push(new File([await item.getType(type)], '붙여넣은 그림.' + type.split('/')[1], { type }));
        if (!out.html && item.types.includes('text/html')) out.html = await (await item.getType('text/html')).text();
        if (!out.text && item.types.includes('text/plain')) out.text = await (await item.getType('text/plain')).text();
    }
    return out;
}

async function addImages(files) {
    if (blocks().length + files.length > LIMIT_BLOCKS) throw new Error('본문 블록은 30개까지 넣을 수 있습니다.');
    for (const file of files) blocks().push({ type: 'image', src: await imageFileToJpeg(file), caption: '', size: 'large', ...(cur === 'docBodyEditor' ? { auto: true } : {}) });
    if (cur === 'docBodyEditor') state.docPhotoFitPending = true;   // 미리보기가 다시 그릴 때 1쪽 맞추기(docs.js fitDocPhotos)
}

// 붙여넣기 판정 — 엑셀 표는 '표'로(고칠 수 있고 인쇄가 선명하다). 그림만 있으면 사진, 글만 있으면 글.
//   ★엑셀 일반 복사는 그림(PNG)도 같이 주므로 표를 먼저 본다. 그림으로 넣고 싶으면 '사진 파일'.
export async function addFromClipboard({ files, html: raw, text }) {
    if (blocks().length >= LIMIT_BLOCKS) throw new Error('본문 블록은 30개까지 넣을 수 있습니다.');
    const table = tableFromHtml(raw);
    if (table) blocks().push(table);
    else if (files.length) await addImages(files);
    else if (text.includes('\t')) blocks().push(tsvTable(text));
    else if (text.trim()) blocks().push({ type: 'text', text: text.slice(0, 20000) });
    else throw new Error('복사된 표나 사진이 없습니다. 엑셀에서 범위를 선택해 Ctrl+C로 복사한 뒤 다시 붙여넣어 주세요.');
    renderEditor(); changed();
}

export async function blockEdit(el) {
    use(editorOf(el) || cur);
    const op = el.dataset.op, list = blocks(), i = Number(el.dataset.i), b = list[i];
    try {
        if (op === 'image') { document.getElementById(EDITORS[cur].input)?.click(); return; }
        if (op === 'paste') { await addFromClipboard(await readClipboard()); return; }
        if (op === 'pick') { pick = !pick; el.setAttribute('aria-pressed', String(pick)); return; }
        if ((op === 'table' || op === 'text') && list.length >= LIMIT_BLOCKS) throw new Error('본문 블록은 30개까지 넣을 수 있습니다.');
        if (op === 'table') list.push(cleanTable({ rows: [['', '', ''], ['', '', ''], ['', '', '']] }));
        else if (op === 'text') list.push({ type: 'text', text: '' });
        else if (op === 'remove' && b?.type === 'table') {
            // 표는 통째로 지우기 전에 한 번 묻는다 — 줄을 고르고 오른쪽 위 삭제를 '고른 줄 삭제'로 알고 누르는 일이 잦았다(10-10 사용자 지적).
            //   잘못 누른 그 자리에서 '행 삭제'를 알려 준다. 사진·글은 헷갈릴 일이 없어 묻지 않는다.
            uiConfirm(`표 ${i + 1} 전체를 지울까요?<br><span style="color:var(--text-sub); font-size:14px;">줄 하나만 지우려면 표 위의 <b>행 삭제</b>를 누르세요.</span>`, () => {
                const at = list.indexOf(b);
                if (at >= 0) { list.splice(at, 1); sel = anchor = null; renderEditor(); changed(); }
            });
            document.getElementById('modalConfirm').textContent = '표 삭제';   // uiConfirm 이 '확인'으로 되돌려 놓으므로 부른 뒤에(§4.3)
            return;
        }
        else if (op === 'remove' && b) { list.splice(i, 1); sel = anchor = null; if (b.type === 'image' && cur === 'docBodyEditor') state.docPhotoFitPending = true; }   // 남은 사진은 다시 키울 수 있다
        else if (op === 'up' && i > 0) { [list[i - 1], list[i]] = [list[i], list[i - 1]]; sel = anchor = null; }
        else if (op === 'down' && i < list.length - 1) { [list[i + 1], list[i]] = [list[i], list[i + 1]]; sel = anchor = null; }
        else if (op === 'size' && b?.type === 'image') { b.pct = pctOf(b); b.size = el.dataset.size === 'small' ? 'small' : 'large'; delete b.auto; }   // 손댄 사진은 맞추기에서 뺀다
        else if (b?.type === 'table') {
            const R = b.rows.length, C = b.rows[0].length;
            const s = sel?.i === i ? sel : null;
            if (op === 'row' && R < LIMIT_ROWS) { const at = (s ? s.r1 : R - 1) + 1; insertLines(b, 'r', at); anchor = { i, r: at, c: s ? s.c0 : 0 }; setSel(anchor, anchor); }
            if (op === 'col' && C < LIMIT_COLS) { const at = (s ? s.c1 : C - 1) + 1; insertLines(b, 'c', at); anchor = { i, r: s ? s.r0 : 0, c: at }; setSel(anchor, anchor); }
            if (op === 'delrow' || op === 'delcol') {
                const row = op === 'delrow', at = s ? (row ? s.r0 : s.c0) : (row ? R : C) - 1, n = s ? (row ? s.r1 - s.r0 : s.c1 - s.c0) + 1 : 1;
                if (n >= (row ? R : C)) throw new Error(row ? '표에는 한 줄 이상 있어야 합니다. 표를 지우려면 표 오른쪽 위의 삭제를 누르세요.' : '표에는 한 칸 이상 있어야 합니다. 표를 지우려면 표 오른쪽 위의 삭제를 누르세요.');
                deleteLines(b, row ? 'r' : 'c', at, n);
                const p = { i, r: Math.min(row ? at : (s ? s.r0 : 0), b.rows.length - 1), c: Math.min(row ? (s ? s.c0 : 0) : at, b.rows[0].length - 1) };
                anchor = p; setSel(p, p);
            }
            if (['merge', 'split', 'left', 'center', 'right', 'bold'].includes(op)) {
                if (!s) throw new Error('먼저 표의 칸을 누르거나, 칸을 누른 채 끌어서 여러 칸을 고르세요.');
                if (op === 'merge') mergeRange(b, s); else if (op === 'split') splitRange(b, s); else formatRange(b, s, op);
            }
        }
        renderEditor();
        // 표 도구를 누른 뒤에는 고른 칸으로 커서를 돌려놓는다(계속 적을 수 있게). 사진·글 도구는 건드리지 않는다.
        if (b?.type === 'table' && sel?.i === i && cellEl(i, sel.r0, sel.c0)) { caretTo(i, sel.r0, sel.c0); paintSel(); }
        changed();
    } catch (error) {
        // 클립보드 허락을 거절한 경우 — 단축키 길을 알려 준다
        uiAlert(error.name === 'NotAllowedError' ? '붙여넣기 칸을 누른 뒤 Ctrl+V를 눌러 주세요.' : error.message);
    }
}

export function initDocumentBlocks() {
    Object.keys(EDITORS).forEach(id => renderEditor(id));
    const inEditor = e => e.target?.closest?.('.dbe[id]');
    const cellOf = e => e.target?.closest?.('.dbe[id] td[data-dbe="cell"]');
    // 칸 고르기 — 누르면 한 칸, 누른 채 끌거나 Shift+클릭이면 범위(한글의 블록 지정과 같다)
    document.addEventListener('pointerdown', e => {
        const grip = e.target?.closest?.('.dbe[id] [data-dbe="grip"]');
        if (grip) {
            use(editorOf(grip));
            e.preventDefault();
            const i = Number(grip.dataset.i), k = Number(grip.dataset.k);
            resizing = { i, k, x0: e.clientX, w0: blocks()[i].widths[k], width: grip.closest('.dbe-grid').getBoundingClientRect().width };
            grip.setPointerCapture?.(e.pointerId); grip.classList.add('on');
            return;
        }
        const td = cellOf(e); if (!td) return;
        use(editorOf(td));
        const p = posOf(td);
        if ((e.shiftKey || pick) && anchor?.i === p.i) { e.preventDefault(); setSel(anchor, p); return; }
        anchor = p; setSel(p, p); drag = true;
    });
    document.addEventListener('pointermove', e => {
        if (resizing) {
            const t = blocks()[resizing.i]; if (!t?.widths) { resizing = null; return; }
            moveGrip(t, resizing.k, resizing.w0 + (e.clientX - resizing.x0) / resizing.width * 100);
            paintWidths(resizing.i);
            return;
        }
        if (!drag || !(e.buttons & 1) || !anchor) return;
        const td = document.elementFromPoint(e.clientX, e.clientY)?.closest?.(`${ED()} td[data-i="${anchor.i}"]`);
        if (!td) return;
        const p = posOf(td);
        if (p.r === anchor.r && p.c === anchor.c) return;
        setSel(anchor, p);
        window.getSelection()?.removeAllRanges();
        td.closest('table')?.classList.add('dragging');
    });
    document.addEventListener('pointerup', () => {
        if (resizing) { resizing = null; document.querySelectorAll(`${ED()} .dbe-grip.on`).forEach(g => g.classList.remove('on')); changed(); }
        drag = false; document.querySelectorAll(`${ED()} table.dragging`).forEach(t => t.classList.remove('dragging')); });
    document.addEventListener('focusin', e => {
        const td = cellOf(e);
        if (!td || restoring || drag) return;
        const p = posOf(td);
        if (!sel || sel.i !== p.i || p.r < sel.r0 || p.r > sel.r1 || p.c < sel.c0 || p.c > sel.c1) { anchor = p; setSel(p, p); }
    });
    document.addEventListener('keydown', e => {
        // 눈금에서 왼쪽·오른쪽 화살표 = 열 폭 1%씩(마우스를 못 쓰는 경우)
        const grip = e.target?.closest?.('.dbe[id] [data-dbe="grip"]');
        if (grip && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
            use(editorOf(grip));
            e.preventDefault();
            const i = Number(grip.dataset.i), k = Number(grip.dataset.k), t = blocks()[i];
            moveGrip(t, k, t.widths[k] + (e.key === 'ArrowLeft' ? -1 : 1)); paintWidths(i); changed();
            return;
        }
        const td = cellOf(e); if (!td || e.key !== 'Tab') return;
        use(editorOf(td));
        // Tab 은 다음 칸으로(마지막 칸에서는 한 줄을 더한다 — 한글과 같다), Shift+Tab 은 앞 칸으로
        e.preventDefault();
        const all = [...td.closest('table').querySelectorAll('td[data-dbe="cell"]')], at = all.indexOf(td), p = posOf(td);
        const next = all[at + (e.shiftKey ? -1 : 1)];
        if (next) { const q = posOf(next); anchor = q; setSel(q, q); caretTo(q.i, q.r, q.c); return; }
        if (e.shiftKey) return;
        const t = blocks()[p.i]; if (t.rows.length >= LIMIT_ROWS) return;
        insertLines(t, 'r', t.rows.length); anchor = { i: p.i, r: t.rows.length - 1, c: 0 }; setSel(anchor, anchor);
        renderEditor(); caretTo(p.i, anchor.r, 0); changed();
    });
    document.addEventListener('input', e => {
        const ed = inEditor(e); if (!ed) return;
        use(ed.id);
        const d = e.target.dataset, b = blocks()[Number(d.i)];
        if (!b || !d.dbe) return;
        if (d.dbe === 'cell') { b.rows[Number(d.r)][Number(d.c)] = e.target.innerText.replace(/\n$/, ''); return; }
        if (e.target.tagName === 'TEXTAREA') grow(e.target);
        if (d.field === 'pct') {   // 끄는 동안 칸을 다시 그리지 않는다(막대가 손에서 빠진다) — 숫자·미리 보기 그림·눌림만 고친다
            b.pct = Number(e.target.value); delete b.auto;
            e.target.nextElementSibling.textContent = b.pct + '%';
            e.target.closest('.dbe-block').querySelector('.dbe-img-box img').style.width = imgBox(b).w + '%';
            return;
        }
        b[d.field] = e.target.value;
    });
    document.addEventListener('paste', e => {
        const td = cellOf(e);
        if (td) {
            use(editorOf(td));
            // 칸 안: 여러 칸짜리(엑셀 범위)면 그 칸부터 채우고, 아니면 글자만 넣는다(서식·그림은 들이지 않는다)
            e.preventDefault();
            const data = e.clipboardData, raw = data.getData('text/html'), text = data.getData('text/plain');
            try {
                const g = tableFromHtml(raw) || (/[\t\n]/.test(text.replace(/\r?\n$/, '')) ? tsvTable(text) : null);
                if (g && (g.rows.length > 1 || g.rows[0].length > 1)) {
                    const p = posOf(td), t = blocks()[p.i];
                    pasteGrid(t, p.r, p.c, g); anchor = p;
                    setSel(p, { i: p.i, r: p.r + g.rows.length - 1, c: p.c + g.rows[0].length - 1 });
                    renderEditor(); caretTo(p.i, p.r, p.c); paintSel(); changed();
                } else document.execCommand('insertText', false, g ? g.rows[0][0] : text);
            } catch (error) { uiAlert(error.message); }
            return;
        }
        const zone = e.target?.closest?.('[data-block-paste]');
        if (!zone) return;
        use(editorOf(zone) || cur);
        e.preventDefault();
        const data = e.clipboardData;
        addFromClipboard({ files: clipboardImageFiles(data.items), html: data.getData('text/html'), text: data.getData('text/plain') })
            .catch(error => uiAlert(error.message));
    });
    document.addEventListener('change', async e => {
        if (!e.target?.matches?.('[data-block-image]')) return;
        use(editorOf(e.target) || cur);
        try { await addImages(Array.from(e.target.files || []).filter(f => f.type.startsWith('image/'))); renderEditor(); changed(); }
        catch (error) { uiAlert(error.message); }
        finally { e.target.value = ''; }
    });
}
