import { state } from '../store.js';
import { saveDocumentBlocks, checkedDocument, restoreDocumentBlocks, renderDocumentBlocks } from './documentBlocks.js';
import { db, auth, aptCol, getAptName } from '../api/firebase.js';
import { escHtml, uiAlert, uiConfirm, showLoading, hideLoading, changeTab, uiToast } from '../utils/dom.js';
import { getTodayStr, formatNumber, withTimeout } from '../utils/date.js';
import { numToKorean } from '../utils/text.js';
import { uploadPhotosToStorage, renderPhotos, readQuoteFromPhoto } from './photos.js';
import { autoSaveToLocalStorage, clearLocalStorageDraft, rememberDraftForm } from './drafts.js';
import { framePages } from './print.js';
import { snapshotApproval, logApprovalChange, editedMark, finishDraftReplace } from '../api/approvalRevisions.js';

// ============================================
// 기안서 항목 관리
// ============================================
function isDocAmountLabel(label) {
    return String(label || '').replace(/\s/g, '').includes('금액');
}

function syncDocItemVatOption(row) {
    if (!row) return;
    const labelInput = row.querySelector('.doc-item-label');
    const vatWrap = row.querySelector('.doc-item-vat-wrap');
    const vatCheckbox = row.querySelector('.doc-item-vat-separate');
    if (!labelInput || !vatWrap || !vatCheckbox) return;

    const showVat = isDocAmountLabel(labelInput.value);
    // 정렬 유지 위해 display 대신 visibility 토글 (auto 칼럼 폭 보존 → X 버튼 위치 일관)
    vatWrap.style.visibility = showVat ? 'visible' : 'hidden';
    if (!showVat) vatCheckbox.checked = false;
}

function addDocItem(label, value, vatSeparate) {
    label = label || '';
    value = value || '';
    vatSeparate = vatSeparate === true;
    const list = document.getElementById('docItemList');
    const row = document.createElement('div');
    row.className = 'doc-item-row';
    // 13a 시안 밀도 — 행들이 df-listbox(한 박스) 안에 들어가므로 입력칸은 보더 없이 (포커스 배경은 CSS)
    row.style.cssText = 'display:grid; grid-template-columns:minmax(90px,1fr) minmax(160px,2.4fr) auto 26px; gap:4px; align-items:center;';
    // 인라인이라 .doc-form CSS 토큰이 안 먹는다 — 폼 입력칸을 키울 때 여기도 같이 올려야 어긋나지 않는다
    const INPUT = 'padding:10px 8px; border:none; border-radius: var(--ds-radius-input); font-size:14px; font-family:inherit; background:transparent; color:var(--text-main); outline:none; box-sizing:border-box; width:100%;';
    row.innerHTML =
        '<input class="doc-item-label" type="text" placeholder="항목명" value="' + escHtml(label) + '" style="' + INPUT + '">' +
        '<input class="doc-item-value" type="text" placeholder="내용" value="' + escHtml(value) + '" style="' + INPUT + '">' +
        '<label class="doc-item-vat-wrap" style="display:flex; visibility:hidden; align-items:center; gap:5px; white-space:nowrap; margin:0; padding:0 4px; height:32px; font-size:12px; font-weight:700; color:var(--text-label); cursor:pointer;">' +
            '<input class="doc-item-vat-separate" type="checkbox" ' + (vatSeparate ? 'checked ' : '') + 'style="width:14px; height:14px; margin:0; accent-color:var(--primary);">' +
            'VAT 별도' +
        '</label>' +
        '<button type="button" data-action="removeClosestRow" data-target=".doc-item-row" class="df-row-x">✕</button>';
    const labelInput = row.querySelector('.doc-item-label');
    if (labelInput) {
        labelInput.addEventListener('input', () => syncDocItemVatOption(row));
    }
    syncDocItemVatOption(row);
    list.appendChild(row);
}

function addDocTableRow(name, amt, note, highlight) {
    name = name || ''; amt = amt || ''; note = note || ''; highlight = highlight || false;
    const list = document.getElementById('docTableList');
    const row = document.createElement('div');
    row.className = 'doc-table-row';
    // 13a 시안 밀도 — 폼 토큰과 동일
    row.style.cssText = 'display:grid; grid-template-columns:52px 1fr 1fr 1fr 30px; gap:6px; align-items:center;';
    const TINPUT = 'padding:9px 10px; border:1.5px solid var(--line-input); border-radius: var(--ds-radius-input); font-size:14px; font-family:inherit; background:var(--surface); color:var(--text-main); outline:none; box-sizing:border-box; width:100%;';
    row.innerHTML =
        '<input type="checkbox" class="doc-tbl-highlight" ' + (highlight ? 'checked' : '') + ' style="width:16px; height:16px; margin:auto;">' +
        '<input class="doc-tbl-name" type="text" placeholder="업체명" value="' + escHtml(name) + '" style="' + TINPUT + '">' +
        '<input class="doc-tbl-amt" type="text" placeholder="금액" value="' + escHtml(amt) + '" style="' + TINPUT + '">' +
        '<input class="doc-tbl-note" type="text" placeholder="비고" value="' + escHtml(note) + '" style="' + TINPUT + '">' +
        '<button type="button" data-action="removeClosestRow" data-target=".doc-table-row" class="df-row-x">✕</button>';
    list.appendChild(row);
}

// ── 사진에서 읽어오기 (비교견적) ──────────────────────────────
// ★버튼을 눌렀을 때만 사진이 전송된다(개인정보 처리방침). 첨부만으로는 아무 일도 안 일어난다.
// ★읽은 값은 표에 '채워 넣기'까지다 — 저장은 소장이 확인한 뒤에 한다.
//   견적 금액이 틀린 채로 결재가 올라가면 손으로 치는 것만 못하다.
// 여러 장 붙였으면 각 장이 한 행이 된다(업체 3곳 비교가 이 표의 쓰임이다).
async function readDocQuote() {
    const photos = (state.currentDocPhotos || []).filter(p => typeof p === 'string' && p.startsWith('data:image/'));
    if (!photos.length) {
        uiAlert('먼저 아래 첨부에 견적서 사진을 넣어 주세요.');
        return;
    }
    const btn = document.getElementById('docReadQuoteBtn');
    if (btn) btn.disabled = true;
    showLoading(`사진 ${photos.length}장에서 읽는 중...`);
    let added = 0, failed = 0;
    try {
        for (const p of photos) {
            try {
                const q = await readQuoteFromPhoto(p);
                if (!q.vendor && !q.amount) { failed++; continue; }
                addDocTableRow(q.vendor, q.amount ? formatNumber(q.amount) : '', q.title || q.note || '', false);
                added++;
                // 제목이 비어 있으면 첫 장의 공사명으로 채운다 — 소장이 다시 칠 이유가 없다
                const titleEl = document.getElementById('docTitle');
                if (titleEl && !titleEl.value.trim() && q.title) titleEl.value = q.title;
            } catch (e) { console.error('사진 판독 실패:', e); failed++; }
        }
    } finally {
        hideLoading();
        if (btn) btn.disabled = false;
    }
    if (added) uiToast(`${added}장에서 읽어 표에 채웠어요. 금액을 확인해 주세요.`);
    else uiAlert('사진에서 업체명·금액을 찾지 못했어요.<br><span class="modal-note">글자가 잘 보이게 다시 찍어 주세요.</span>');
    if (added && failed) uiToast(`${failed}장은 읽지 못했어요.`, 'info');
}

function getDocItemsData() {
    const items = [];
    document.querySelectorAll('#docItemList .doc-item-row').forEach(function(row) {
        items.push({
            label: row.querySelector('.doc-item-label').value,
            value: row.querySelector('.doc-item-value').value,
            vatSeparate: !!row.querySelector('.doc-item-vat-separate')?.checked
        });
    });
    return items;
}

function getDocTableData() {
    const rows = [];
    document.querySelectorAll('#docTableList .doc-table-row').forEach(function(row) {
        rows.push({ name: row.querySelector('.doc-tbl-name').value, amt: row.querySelector('.doc-tbl-amt').value, note: row.querySelector('.doc-tbl-note').value, highlight: row.querySelector('.doc-tbl-highlight').checked });
    });
    return rows;
}

function restoreDocItems(items) {
    if(!items) return;
    document.getElementById('docItemList').innerHTML = '';
    items.forEach(function(it) { addDocItem(it.label, it.value, it.vatSeparate); });
}

function restoreDocTable(rows) {
    if(!rows) return;
    document.getElementById('docTableList').innerHTML = '';
    rows.forEach(function(r) { addDocTableRow(r.name, r.amt, r.note, r.highlight); });
}

// 공문 기안서 form 복원 (rawData → 작성 폼 채우기 + 탭 전환)
// approvals.js 가 doc 내부 필드 이름을 모르도록 캡슐화
function restoreDocFromRawData(rawData) {
    if (!rawData) return;
    state.replaceDraft = null;   // 다른 내용으로 채운다 — 이어 쓰던 원본을 지울 근거가 없어진다(U04 · 결재함 이어서 작성은 이 뒤에 다시 세운다)
    document.getElementById('docDraftDate').value   = rawData.docDraftDate   || '';
    document.getElementById('docDrafter').value     = rawData.docDrafter     || '';
    document.getElementById('docExecuteDate').value = rawData.docExecuteDate || '';
    document.getElementById('docNo').value          = rawData.docNo          || '';
    // 이미 발행된 번호다 — 자동 채번이 덮어쓰면 대외 발신 이력이 바뀐다.
    // 잠금까지 같이 건다: docNoTouched만으로는 값이 빈 문자열일 때 가드를 못 지난다.
    docNoTouched = true;
    docNoLocked = true;
    document.getElementById('docTitle').value       = rawData.docTitle       || '';
    document.getElementById('docPurpose').value     = rawData.docPurpose     || '';
    document.getElementById('docRetention').value   = rawData.docRetention   || '5년';
    document.getElementById('docAttach').value      = rawData.docAttach      || '';
    restoreDocumentBlocks(rawData.docBodyBlocks);
    restoreDocItems(rawData.docItems);
    restoreDocTable(rawData.docTableRows);

    state.currentDocPhotos = rawData.docPhotos || [];
    renderPhotos('doc');
    changeTab('tab4');
    // 13a: dom.changeTab 직접 호출이라 main.js 탭 진입 렌더를 안 거침 — 불러온 데이터로 즉시 렌더
    generateHWPDoc();
    rememberDraftForm('doc');
}

function readDocForm() {
    return {
        type: 'doc',
        docDraftDate: document.getElementById('docDraftDate').value, docDrafter: document.getElementById('docDrafter').value,
        docExecuteDate: document.getElementById('docExecuteDate').value, docNo: document.getElementById('docNo').value,
        docTitle: document.getElementById('docTitle').value, docPurpose: document.getElementById('docPurpose').value,
        docRetention: document.getElementById('docRetention').value, docAttach: document.getElementById('docAttach').value,
        docItems: getDocItemsData(), docTableRows: getDocTableData(), docSealUrl: state.sealUrl || '',
        docPhotos: [...state.currentDocPhotos], docBodyBlocks: state.docBodyBlocks || [],
    };
}

export function readDocDraft() {
    const d = readDocForm();
    return (d.docTitle || d.docPurpose || d.docAttach || d.docNo || d.docPhotos.length || d.docBodyBlocks.length ||
        d.docItems.some(row => row.label || row.value) || d.docTableRows.some(row => row.name || row.amt || row.note))
        ? { ...d, fromExisting: !!state.editingApprovedDocId } : null;
}

export function restoreLocalDocDraft(data) {
    state.editingApprovedDocId = null;
    restoreDocFromRawData(data.fromExisting ? { ...data, docNo: '' } : data);
}

// 현장명 → 문서번호 접두어. "한빛프라자"→"한빛" / "한빛건물"→"한빛" / "아인스퀘어"→"아인"
// 건물 유형어를 떼고 고유명만 남긴다. 못 떼면 이름을 그대로 쓴다(억지로 자르지 않는다).
const SITE_TYPE_WORD = /(프라자|플라자|빌딩|타워|스퀘어|센터|파크|시티|상가|오피스텔|건물|타운|플레이스|팰리스|캐슬|하우스|아파트)$/;
function sitePrefix(name) {
    const s = String(name || '').trim().replace(/\s*\d+\s*차$/, '').replace(/\s+/g, '');
    if (!s) return '';
    return (s.replace(SITE_TYPE_WORD, '') || s).slice(0, 4);
}

// 이미 쓴 문서번호 중 같은 접두어·연도의 최대 일련번호 + 1
// ponytail: 별도 카운터 문서를 두지 않고 기존 문서에서 최대값을 읽는다. 카운터는 임시저장 삭제·
//   반려 등으로 실제 문서와 어긋나면 되돌릴 방법이 없지만, 이 방식은 언제 실행해도 스스로 맞는다.
//   ★천장: 결재함 구독이 최근 50건이라 그보다 오래된 번호는 못 본다. 연 50건을 넘기는 현장이
//   생기면 approvals를 docNo로 한 번 조회하는 방식으로 바꿀 것(소장이 직접 고칠 수도 있다).
//   ★문자열 정렬로 최대값을 구하면 안 된다: '26-9' > '26-10' 이라 두 자리에서 뒤집힌다.
//   반드시 숫자로 바꿔 비교할 것.
function nextDocSeq(prefix, yy) {
    const head = `${prefix ? prefix + ' ' : ''}${yy}-`;
    let max = 0;
    for (const a of (state.approvalsData || [])) {
        const no = String((a.rawData && a.rawData.docNo) || '');
        if (!no.startsWith(head)) continue;
        const n = parseInt(no.slice(head.length), 10);
        if (Number.isFinite(n)) max = Math.max(max, n);
    }
    return max + 1;
}

// 소장이 문서번호 칸을 직접 건드렸는지. 건드린 뒤로는 자동 채번이 값을 바꾸지 않는다.
// ★'결재함이 비었으면 번호를 안 찍는다'로 막으려 했더니, 공문이 한 건도 없는 신규 현장에서
//   번호가 영영 안 채워졌다. 로딩 중과 진짜 빈 상태를 값으로는 구분할 수 없어서 이 방식으로 바꿨다.
let docNoTouched = false;
const _docNoEl = document.getElementById('docNo');
if (_docNoEl) _docNoEl.addEventListener('input', () => { docNoTouched = true; });

// 기안자 기억 — 기기 한 대에 소장 한 명이라 localStorage 로 충분하다.
// ponytail: 계정별로 나누지 않는다. 한 기기를 여러 소장이 쓰기 시작하면
//   키에 aptId+uid 를 붙이면 된다(그때까지는 값어치 없는 복잡도).
const DRAFTER_KEY = 'bd_docDrafter';
// 기안자 = ① 계정에 등록된 실명 ② 없으면 마지막에 손으로 쓴 값.
// ★title('관리소장')은 직책이라 이름 자리에 넣지 않는다 — 공문 기안자란에 직책이 박히면
//   그 문서의 작성 주체가 특정되지 않는다(2026-08-22).
function recallDrafter() {
    if (state.currentUserName) return state.currentUserName;
    try { return localStorage.getItem(DRAFTER_KEY) || ''; } catch { return ''; }
}
export function restoreDrafter() {
    const el = document.getElementById('docDrafter');
    if (!el) return;
    // 계정에 실명이 있으면 그 값이 맞다(직책이나 옛 입력이 남아 있어도 덮어쓴다).
    // 실명이 없을 때만 마지막에 쓴 값으로 채우고, 그것도 없으면 소장이 직접 적는다.
    if (state.currentUserName) el.value = state.currentUserName;
    else if (!el.value) el.value = recallDrafter();
}
export function rememberDrafter() {
    const el = document.getElementById('docDrafter');
    if (!el) return;
    const v = el.value.trim().slice(0, 40);
    try { v ? localStorage.setItem(DRAFTER_KEY, v) : localStorage.removeItem(DRAFTER_KEY); } catch {}
    // 계정에도 붙인다 — 기기를 바꿔도 따라온다. 최초 로그인 화면(auth.js)에서 이름을 받지만,
    // 그 화면을 이미 지나온 기존 계정은 여기가 유일한 입구다(2026-08-22).
    // merge 라 role·title·aptId 는 그대로. 실패해도 localStorage 값이 남으므로 조용히 넘긴다.
    const u = auth.currentUser;
    if (v && u) {
        db.collection('users').doc(u.uid).set({ name: v }, { merge: true })
            .then(() => { state.currentUserName = v; })
            .catch(e => console.error('기안자 이름 계정 저장 실패(로컬 값은 유지):', e));
    }
}

// 번호가 한 번 확정되면 다시는 안 바꾼다.
// ★2026-08-24 실사용 장애: generateHWPDoc(미리보기)이 키 칠 때마다 updateDocNoPrefix를 부르는데
//   자동으로 채운 번호는 docNoTouched가 false라 가드를 못 지나, 결재함 구독이 갱신될 때마다
//   번호가 화면에서 조용히 바뀌었다. 상신취소해서 임시저장함에 돌아온 문서가 다른 번호로
//   둔갑하는 사고가 났다. 로딩 창(결재함이 아직 안 실림)에서만 다시 계산하고, 실린 뒤엔 잠근다.
// ★2026-08-24: 자동 채번을 화면에서 뗐다(실사용 요청). 아래 두 함수는 호출되지 않는다 —
//   되살리려면 main.js 의 docDraftDate change 바인딩과 resetDocForm 에서 updateDocNoPrefix()를
//   다시 부르면 된다. 그때도 '한 번 채우고 잠근다'(docNoLocked)를 반드시 유지할 것.
let docNoLocked = false;

function updateDocNoPrefix() {
    const dateVal = document.getElementById('docDraftDate').value;
    if (!dateVal) return;
    const docNoEl = document.getElementById('docNo');
    if (docNoTouched && docNoEl.value.trim()) return;
    if (docNoLocked) return;

    const yy = dateVal.substring(2, 4);
    const prefix = sitePrefix(getAptName());
    docNoEl.value = `${prefix ? prefix + ' ' : ''}${yy}-${nextDocSeq(prefix, yy)}`;
    // 결재함이 한 번이라도 실렸으면 이 번호로 확정 — 이후 렌더에서 더는 안 바뀐다.
    if ((state.approvalsData || []).length > 0) docNoLocked = true;
}

// ============================================
// 기안서 렌더링 - 서식 100% 유지
// ============================================
function generateHWPDoc() {
    // ★여기서 채번하지 않는다(2026-08-24 실사용 장애). 미리보기는 키를 칠 때마다 다시 그리는데,
    //   그때마다 번호를 계산하니 결재함 구독이 갱신될 때 화면의 번호가 조용히 바뀌었다.
    //   상신취소해서 임시저장함에 돌아온 공문의 번호가 둔갑했다 — 대외 발신 이력이 어긋난다.
    //   문서번호는 소장이 직접 적는다.

    document.getElementById('docPreviewArea').innerHTML = formDocHtml();
    document.getElementById('updateApprovedDocBtn').style.display = state.editingApprovedDocId ? 'block' : 'none';
}
const formDocHtml = () => buildOfficialDocHtml({
    docNo: document.getElementById('docNo').value,
    docDrafter: document.getElementById('docDrafter').value,
    docSealUrl: state.sealUrl || '',
    docDraftDate: document.getElementById('docDraftDate').value,
    docExecuteDate: document.getElementById('docExecuteDate').value,
    docTitle: document.getElementById('docTitle').value,
    docPurpose: document.getElementById('docPurpose').value,
    docRetention: document.getElementById('docRetention').value,
    docAttach: document.getElementById('docAttach').value,
    docItems: getDocItemsData(), docTableRows: getDocTableData(), docPhotos: state.currentDocPhotos,
}, getAptName(), renderDocumentBlocks());

// 본문 사진 1쪽 맞추기(11-05 사용자 "사진이 1페이지 안에 들어가는 거였는데") — 사진을 넣거나 뺀 뒤 미리보기를 그릴 때 한 번.
//   손대지 않은 사진(auto)만 움직인다: 1장이면 한 줄에 1장, 2장 이상이면 둘씩 나란히(4장 = 2×2) 놓고, 기안용지가 1쪽에서
//   끝나는 가장 큰 크기(5% 단위)를 고른다. 30% 아래로는 안 줄인다 — 그래도 안 들어가면(글이 길면) 100% 로 두고 2쪽에 잇는다.
//   쪽 수는 인쇄와 같은 조각내기로 잰다(print.js framePages). 글을 더 적어 넘치는 건 따라가지 않는다 — '2쪽' 선을 보고 막대로.
// ★천장 FIT_CAP_MS(§4.13) — 쪽 재기는 사진이 다 내려와야 끝난다. 임시보관함에서 연 기안은 사진이 저장소 주소라 잴 때마다 다시 받고
//   (11-05 실측: 2.5초 늦게 오는 사진 하나로 10.3초), 주소가 멈추면 영영 안 끝나 그 뒤 맞추기가 전부 막힌다.
//   넘으면 맞추다 만 크기가 아니라 넣은 그대로 되돌린다(auto 는 남겨 다음에 넣거나 뺄 때 다시 맞춘다)
// ponytail: 한 번 잴 때마다 문서를 새로 그려(최대 6번) 사진을 다시 받는다. 느리다는 말이 나오면 한 번 그린 틀에서 사진 크기만 바꿔 가며 재면 된다
const FIT_CAP_MS = 10000;
let fitting = null;   // 맞추는 중이면 그 약속 — 부른 쪽(저장)이 끝날 때까지 기다린다
export function fitDocPhotos() {
    if (fitting) return fitting;
    if (!state.docPhotoFitPending) return Promise.resolve();
    state.docPhotoFitPending = false;
    fitting = (async () => {
        const all = (state.docBodyBlocks || []).filter(b => b.type === 'image' && b.auto);
        if (!all.length) return;
        const before = all.map(b => [b.size, b.pct]), deadline = Date.now() + FIT_CAP_MS;
        const size = all.length >= 2 ? 'small' : 'large';
        // 재는 사이(1초 안팎)에 소장이 그 사진을 손대면(auto 가 지워진다) 그 사진은 놓아 준다
        const live = () => all.filter(b => b.auto);
        const onePage = async p => {
            live().forEach(b => { b.size = size; b.pct = p; });
            return await withTimeout(framePages(formDocHtml()), Math.max(0, deadline - Date.now()), '사진 1쪽 맞추기 시간 초과') === 1;
        };
        let best = 100;
        try {
            if (!await onePage(100)) {
                best = 0;
                for (let lo = 6, hi = 19; lo <= hi;) { const m = (lo + hi) >> 1; if (await onePage(m * 5)) { best = m * 5; lo = m + 1; } else hi = m - 1; }
                if (!best) { best = 100; uiToast('글이 길어 사진을 줄여도 1쪽에 다 안 들어갑니다. 사진은 2쪽에 이어집니다.', 'info', 5000); }
            }
        } catch (e) {
            console.error('사진 1쪽 맞추기', e);
            all.forEach((b, i) => { if (b.auto) [b.size, b.pct] = before[i]; });
            generateHWPDoc();
            return;
        }
        live().forEach(b => { b.size = size; b.pct = best; });
        // 편집기 막대·눌림을 새 크기로 다시 그린다 — 사진 설명을 적던 중이면 그 칸·글자 위치로 돌려놓는다
        const ed = document.getElementById('docBodyEditor'), ae = document.activeElement;
        const keep = ed?.contains(ae) && ae.dataset.field ? [ae.dataset.field, ae.dataset.i, ae.selectionStart] : null;
        restoreDocumentBlocks(state.docBodyBlocks);
        const back = keep && ed.querySelector(`[data-field="${keep[0]}"][data-i="${keep[1]}"]`);
        if (back) { back.focus(); if (typeof keep[2] === 'number') back.setSelectionRange(keep[2], keep[2]); }
        generateHWPDoc();
    })().finally(() => {
        fitting = null;
        if (state.docPhotoFitPending) fitDocPhotos();   // 맞추는 사이 사진을 또 넣었으면
    });
    return fitting;
}

// 현장 미리보기와 데모가 같은 양식을 쓴다. blocksHtml은 앱의 본문 생성기가 만든 HTML만 받는다.
export function buildOfficialDocHtml(rawData, siteName, blocksHtml = '') {
    const docNo = escHtml(rawData.docNo || '');
    const drafter = escHtml(rawData.docDrafter || '');
    // 소장 직인(12-06) — 결재 칸 '소장' 자리. 올릴 때의 주소가 rawData 에 박혀, 그 뒤 직인을 바꿔도 이 문서는 그대로다.
    //   직인 기능 전 문서는 docSealUrl 이 없다 → 예전처럼 빈칸. https 주소만 받는다(저장값이라 신뢰 경계)
    const seal = /^https:\/\//.test(rawData.docSealUrl || '') ? `<img src="${escHtml(rawData.docSealUrl)}" alt="소장 직인" style="display:block; height:42px; width:42px; margin:0 auto; object-fit:contain;">` : '';

    // 날짜는 YYYY-MM-DD 형식의 system value라 escape 불필요하지만 방어적으로 처리
    const draftRaw = rawData.docDraftDate;
    const execRaw = rawData.docExecuteDate;
    const draftDate = draftRaw ? escHtml(`${draftRaw.split('-')[0]}. ${draftRaw.split('-')[1]}. ${draftRaw.split('-')[2]}.`) : "";
    const execDate = execRaw ? escHtml(`${execRaw.split('-')[0]}. ${execRaw.split('-')[1]}. ${execRaw.split('-')[2]}.`) : "";

    const title = escHtml(rawData.docTitle || '');
    // 본문(기안 사유)은 산문이다 — 개조식 항목은 '- 아래 -' 밑 bodyInfoHtml이 따로 그린다.
    // 그래서 문단 단위 <div>로 쪼개고 각 문단 첫 줄만 한 칸 들여쓴다(공문서 관행).
    // ★예전엔 `\n → <br>` + 바깥 div에 text-indent:15px 하나였다. text-indent는 첫 줄에만
    //   걸리므로 둘째 문단부터는 들여쓰기가 아예 없었고, 문단 사이 간격도 <br> 개수에 좌우됐다.
    const purpose = (rawData.docPurpose || '')
        .split('\n')
        .filter(line => line.trim())
        .map(line => `<div style="text-indent:15px; margin-bottom:6px;">${escHtml(line)}</div>`)
        .join('');

    const retention = escHtml(rawData.docRetention || '5년');

    const rawAttach = rawData.docAttach || '';
    const formattedAttach = rawAttach ? escHtml(rawAttach).replace(/\n/g, '<br>') + '&nbsp;&nbsp;끝.' : '해당 없음 &nbsp;&nbsp;끝.';

    // 항목 데이터 수집
    const itemRows = rawData.docItems || [];
    const items = [];
    let maxLabelLen = 0;
    
    itemRows.forEach((row) => {
        const label = (row.label || '').trim();
        let val = (row.value || '').trim();
        const vatSeparate = !!row.vatSeparate;
        if(label || val) {
            const pureLabel = label.replace(/\s/g, '');
            const pureLen = pureLabel.length;
            if(pureLen > maxLabelLen) maxLabelLen = pureLen;
            items.push({ label, val, pureLabel, pureLen, vatSeparate });
        }
    });
    
    // 각 글자를 고정 너비로 배치 (첫글자 왼쪽, 마지막글자 콜론 앞에 고정)
    function alignLabel(pureLabel, targetLen) {
        const chars = pureLabel.split('');
        const charCount = chars.length;
        const charWidthPx = 15; // 한글 1글자 너비
        const totalWidthPx = targetLen * charWidthPx;
        
        if(charCount >= targetLen) {
            // 글자수가 같거나 많으면 그냥 출력
            return escHtml(pureLabel);
        }
        
        // 전체 너비를 글자 수로 나눠서 각 글자 배치
        // 첫글자: 왼쪽 정렬, 마지막글자: 오른쪽 정렬
        const slotWidth = totalWidthPx / charCount;
        
        let result = '';
        chars.forEach((char, idx) => {
            // 각 글자도 사용자 입력이므로 escape
            const safeChar = escHtml(char);
            if(idx === 0) {
                // 첫글자: 왼쪽 정렬
                result += `<span style="display:inline-block;width:${slotWidth}px;text-align:left;">${safeChar}</span>`;
            } else if(idx === charCount - 1) {
                // 마지막글자: 오른쪽 정렬
                result += `<span style="display:inline-block;width:${slotWidth}px;text-align:right;">${safeChar}</span>`;
            } else {
                // 중간글자: 가운데 정렬
                result += `<span style="display:inline-block;width:${slotWidth}px;text-align:center;">${safeChar}</span>`;
            }
        });
        
        return result;
    }

    let bodyInfoHtml = "";
    items.forEach((item, i) => {
        let valHtml;

        // 금액 항목이면 "일금OOO원정(￦0,000,000)" 형식으로 변환
        if(item.pureLabel.includes('금액') && item.val) {
            const numVal = parseInt(item.val.replace(/[^0-9]/g, ''));
            if(!isNaN(numVal) && numVal > 0) {
                // numToKorean/formatNumber 결과는 안전하게 생성한 문자열
                valHtml = `일금${numToKorean(numVal)}원정(￦${formatNumber(numVal)})${item.vatSeparate ? ' vat별도' : ''}`;
            } else {
                valHtml = escHtml(item.val);
            }
        } else {
            valHtml = escHtml(item.val);
        }

        const alignedLabel = alignLabel(item.pureLabel, maxLabelLen);
        // 번호는 고정폭 상자에 넣는다 — 그래야 라벨의 첫 글자가 번호 자리에 겹치지 않는다.
        // ★2026-08-24 실인쇄 사고: 예전엔 `padding-left:22px; text-indent:-22px`(행 이어쓰기)를
        //   썼는데, alignLabel 이 만드는 inline-block 스팬에 그 음수 들여쓰기가 한 번 더 먹었다.
        //   PDF 실측에서 라벨 첫 글자가 번호보다 22px 왼쪽에 찍혀 "2."+"금"이 "굶"으로 겹쳤다
        //   (1번 항목만 멀쩡했던 이유 — 가장 긴 라벨은 스팬을 안 만들고 평문으로 나간다).
        //   행 이어쓰기는 유지한다 — 번호와 본문을 각각 고정폭 상자에 넣으면
        //   음수 들여쓰기 없이도 둘째 줄이 번호 아래로 안 파고든다(vertical-align:top 필수).
        bodyInfoHtml += `<div style="margin-bottom:4px;"><span style="display:inline-block; width:22px; vertical-align:top;">${i+1}.</span><span style="display:inline-block; width:calc(100% - 24px); vertical-align:top;">${alignedLabel} : ${valHtml}</span></div>`;
    });

    let tableHtml = '';
    const tableRows = rawData.docTableRows || [];
    const validRows = tableRows.filter(r => (r.name || '').trim());
    if(validRows.length > 0) {
        tableHtml = `<table style="width:100%; border-collapse:collapse; text-align:center; font-size:14px; font-family:'Malgun Gothic','맑은 고딕',sans-serif;">
            <tr>
                <th style="border:1px solid #000; border-left:none; padding:5px; width:10%;">구분</th>
                <th style="border:1px solid #000; padding:5px; width:35%;">업체명/구분</th>
                <th style="border:1px solid #000; padding:5px; width:30%;">금액(원)</th>
                <th style="border:1px solid #000; border-right:none; padding:5px; width:25%;">비고</th>
            </tr>`;
        validRows.forEach((row, ri) => {
            const name = (row.name || '').trim();
            const amt  = (row.amt || '').trim();
            const note = (row.note || '').trim();
            const isHighlight = !!row.highlight;
            const bg = isHighlight ? 'background:#dce8f8;' : '';
            const isPureAmt = /^-?[\d,]+(?:\.\d+)?\s*원?$/.test(amt);
            const rawAmt = isPureAmt ? amt.replace(/[^\d.-]/g, '') : '';
            const fmtAmt = amt ? (rawAmt !== '' && !Number.isNaN(Number(rawAmt)) ? formatNumber(rawAmt) : escHtml(amt)) : '-';
            tableHtml += `<tr style="${bg}"><td style="border:1px solid #000; border-left:none; padding:5px;">${ri+1}</td><td style="border:1px solid #000; padding:5px;">${escHtml(name)}</td><td style="border:1px solid #000; padding:5px;">${fmtAmt}</td><td style="border:1px solid #000; border-right:none; padding:5px;">${escHtml(note)}</td></tr>`;
        });
        tableHtml += `</table>`;
    }

    let attachedImagesHtml = '';
    if (rawData.docPhotos && rawData.docPhotos.length > 0) {
        attachedImagesHtml = `<div style="width: 100%; max-width: 210mm; margin: 0 auto; padding: 20px 0; font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; page-break-before: always; page-break-inside: avoid;">
            <p style="font-weight:bold; font-size:18px; text-align:left; margin-top: 0; margin-bottom: 20px;">※ 첨부 증빙 자료</p>
            <div style="display:flex; flex-direction:column; gap:15px; align-items:center;">`;
        rawData.docPhotos.forEach(src => {
            attachedImagesHtml += `<img src="${escHtml(src)}" style="width: 100%; max-width: 750px; max-height: 230mm; object-fit: contain; border: 1px solid #ccc; border-radius: var(--ds-radius-pill); page-break-inside: avoid;">`;
        });
        attachedImagesHtml += `</div></div>`;
    }

    // 맨 바깥 틀의 word-break: keep-all — 한글을 어절 단위로 꺾는다(10-19 UX 점검: 글자 단위라 낱말이 쪼개졌다).
    //   문서 안에 직접 둬야 인쇄 창(앱 CSS 없음)·쪽 경계 재기에도 같이 간다. 옛 저장본은 approvals.js viewApproval 이 건다
    //   box-decoration-break: clone — 2쪽으로 넘어가면 쪽마다 테두리를 닫는다(11-05 사용자 "사진 넣으면 페이지가 이상하게 잘려":
    //   1쪽에 안 들어간 본문 사진이 2쪽으로 밀리면 1쪽 아래 테두리·2쪽 위 테두리가 없어 틀이 잘린 것처럼 찍혔다). 옛 저장본도 keepWordsInDoc 이 건다
    const previewHtml = `
        <div style="border: 2px solid #000; padding: 0; background: #fff; font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; color: #000; word-break: keep-all; overflow-wrap: anywhere; width: 100%; max-width: 210mm; min-height: calc(297mm - 20mm); margin: 0 auto; position: relative; box-sizing: border-box; box-decoration-break: clone; -webkit-box-decoration-break: clone;">
            <div style="text-align: center; font-size: 38px; font-weight: bold; letter-spacing: 30px; margin: 30px 0 20px 0; margin-left: 30px;">기 안 용 지</div>
            <table style="width: 100%; border-collapse: collapse; text-align: center; border-top: 2px solid #000; border-bottom: 2px solid #000; font-size: 15px;">
                <tr>
                    <th style="width: 11%; border: 1px solid #000; border-left: none; padding: 4px;">문서번호</th>
                    <td style="width: 18%; border: 1px solid #000; padding: 4px;">${docNo}</td>
                    <th rowspan="3" style="width: 9%; border: 1px solid #000; padding: 4px;">결<br><br>재</th>
                    <th colspan="2" style="width: 31%; border: 1px solid #000; padding: 4px;">관리사무소</th>
                    <th colspan="2" style="width: 31%; border: 1px solid #000; border-right: none; padding: 4px;">관 리 단</th>
                </tr>
                <tr>
                    <th style="border: 1px solid #000; border-left: none; padding: 4px;">기 안 자</th>
                    <td style="border: 1px solid #000; padding: 4px;">${drafter}</td>
                    <th style="border: 1px solid #000; width: 15.5%; padding: 4px;">담 당</th>
                    <th style="border: 1px solid #000; width: 15.5%; padding: 4px;">소 장</th>
                    <th style="border: 1px solid #000; width: 15.5%; padding: 4px;">부회장</th>
                    <th style="border: 1px solid #000; border-right: none; width: 15.5%; padding: 4px;">회 장</th>
                </tr>
                <tr>
                    <th style="border: 1px solid #000; border-left: none; padding: 4px;">기안일자</th>
                    <td style="border: 1px solid #000; padding: 4px;">${draftDate}</td>
                    <td style="height: 48px; border: 1px solid #000;"></td><td style="border: 1px solid #000;">${seal}</td><td style="border: 1px solid #000;"></td><td style="border: 1px solid #000; border-right: none;"></td>
                </tr>
                <tr>
                    <th style="border: 1px solid #000; border-left: none; padding: 4px;">시행일자</th>
                    <td style="border: 1px solid #000; padding: 4px;">${execDate}</td>
                    <th style="border: 1px solid #000; padding: 4px;">협 조</th>
                    <td colspan="2" style="border: 1px solid #000; padding: 4px;"></td>
                    <th style="border: 1px solid #000; padding: 4px;">통 제</th>
                    <td style="border: 1px solid #000; border-right: none; padding: 4px;"></td>
                </tr>
                <tr>
                    <th style="border: 1px solid #000; border-left: none; padding: 2px 4px;">보존연한</th>
                    <td style="border: 1px solid #000; padding: 2px 4px;">${retention}</td>
                    <th style="border: 1px solid #000; padding: 2px 4px; line-height: 1.2;">경유<br>수신<br>참조</th>
                    <td colspan="2" style="border: 1px solid #000; padding: 2px 4px;"></td>
                    <th style="border: 1px solid #000; padding: 2px 4px;">발 신</th>
                    <td style="border: 1px solid #000; border-right: none; padding: 2px 4px;">${escHtml(siteName)}</td>
                </tr>
                <tr>
                    <th style="border: 1px solid #000; border-left: none; border-bottom: none; padding: 6px 4px;">제 목</th>
                    <td colspan="6" style="text-align: left; padding: 6px 10px; font-weight: bold; border: 1px solid #000; border-right: none; border-bottom: none;">${title}</td>
                </tr>
            </table>

            <!-- padding-bottom 46mm = 바닥에 앉은 맺음(첨부서류+발신명의)이 차지할 자리.
                 본문이 길어져도 그 위를 침범하지 않는다.
                 ★맺음의 bottom(10mm)과 한 쌍이다. 46 = 10(바닥 여백) + 36(맺음이 쓰는 최대 높이).
                   맺음을 24mm→10mm 로 내렸으므로 예약도 60→46 으로 같이 줄인다. 안 줄이면
                   14mm 를 헛되이 비워 둬서 본문이 2페이지로 넘어가는 시점만 빨라진다.
                   ★맺음 위치를 다시 옮기면 이 숫자도 반드시 같이 옮길 것(§9 — 한 쌍으로 움직이는 값). -->
            <div style="padding: 20px 30px 46mm 30px; line-height: 1.8; font-size: 15px;">
                <div>${purpose}</div>
                <div style="margin-top: 26px;">
                    <div style="text-align:center; font-weight:bold; font-size: 15px; margin-bottom: 20px;">- 아 &nbsp;&nbsp;&nbsp;&nbsp; 래 -</div>
                    <div style="padding-left: 15px; text-align: left; line-height: 1.8; font-size: 15px; margin-bottom: 10px;">
                        ${bodyInfoHtml}
                    </div>
                    ${tableHtml ? `<div style="border-top: 1px solid #000; border-bottom: 1px solid #000; margin-top: 15px; margin-bottom: 0;">${tableHtml}</div>` : ''}
                    ${blocksHtml}
                </div>
            </div>
            <!-- 맺음(첨부서류 + 발신명의) — 종이 아래쪽에 붙는다.
                 ★바깥 상자가 position:relative + min-height:277mm 라 absolute 로 바닥에 앉힌다.
                   흐름에 두면 본문이 짧을 때 위쪽에 붙고 아래가 통째로 비어, 공문서 꼴이 아니다.
                 ★flex(margin-top:auto)로 밀지 않는다 — 인쇄 시 페이지 분할이 안 돼 넘치는 내용이
                   다음 장으로 못 넘어가고 잘린다(§4.9, 회의록에서 겪은 그 문제).
                 ★본문 쪽에 padding-bottom 으로 이만큼 자리를 비워 둔다 — 안 그러면 긴 공문에서
                   본문 글자 위에 맺음이 겹쳐 인쇄된다. -->
            <!-- bottom 10mm = 테두리 바로 위. 실사용자 지적(2026-08-24): 24mm 는 너무 떠 있어
                 종이 아래가 휑했다. 참조 서식은 발신명의가 테두리에 거의 붙는다. -->
            <div style="position: absolute; left: 30px; right: 30px; bottom: 10mm;">
                <div style="font-weight:bold; font-size: 15px; text-align: left; margin-bottom: 22px;">
                    # 첨부서류 : <br> ${formattedAttach}
                </div>
                <div style="text-align: right; font-size: 15px; font-weight: bold; letter-spacing: 2px;">${escHtml(siteName)} 관리사무소</div>
            </div>
        </div>
        ${attachedImagesHtml}
    `;
    return previewHtml;
}

// 첨부 사진(docPhotos)과 본문 사진(docBodyBlocks)을 따로 올린다 — 한 배열에 섞으면 본사 '첨부 N건'에 이중 집계된다.
//   본문 검사가 업로드보다 먼저다(saveDocumentBlocks). 실패하면 throw — 폼은 그대로 남는다.
async function uploadDocImages(docHtml) {
    const body = await saveDocumentBlocks();
    const photos = state.currentDocPhotos;
    const docPhotoUrls = await uploadPhotosToStorage(photos, 'approvals/doc');
    let finalHtml = docHtml;
    photos.forEach((src, i) => { if (src.startsWith('data:') && docPhotoUrls[i]) finalHtml = finalHtml.replaceAll(src, docPhotoUrls[i]); });
    for (const [src, url] of body.uploaded) finalHtml = finalHtml.replaceAll(src, url);
    return { docPhotoUrls, docBodyBlocks: body.blocks, finalHtml };
}
// 저장은 사진 1쪽 맞추기가 끝난 뒤의 모양으로 — [저장]을 누른 순간의 HTML 은 맞추기 전 크기일 수 있는데 블록은 확인을 누를 때 읽어서,
//   넣자마자 저장하면 결재함·인쇄(HTML)는 큰 사진, 이어서 작성(블록)은 작은 사진으로 어긋났다(11-05 재현: 150mm ↔ 50%)
async function settledDocHtml() {
    await fitDocPhotos();
    generateHWPDoc();
    return document.getElementById('docPreviewArea').innerHTML;
}

function submitDoc(action, areaId, titleId) {
    // 저장 직전 최신 입력·사진으로 문서 본문을 다시 생성 (미리보기 후 사진을 추가해도 누락 방지)
    if (areaId === 'docPreviewArea') generateHWPDoc();
    const docHtml = document.getElementById(areaId).innerHTML;
    if(docHtml.includes("실시간으로 나타납니다")) return uiAlert('문서 내용이 비어 있습니다. 내용을 입력해 주세요.');
    
    const title = document.getElementById(titleId).value || "제목 없음";
    const date = getTodayStr();
    const msg = action === '임시저장' ? '기안을 임시 저장할까요?' : '결재를 올릴까요?';

    uiConfirm({ msg, ok: action === '임시저장' ? '임시 저장' : '결재 올리기' }, async () => {
        const attempted = autoSaveToLocalStorage('doc', true);
        showLoading('사진 업로드 중...');
        try {
            // 첨부 사진·본문 사진을 각자 Storage 에 올리고 HTML 안의 Base64 를 주소로 바꾼다
            const { docPhotoUrls, docBodyBlocks, finalHtml } = await uploadDocImages(areaId === 'docPreviewArea' ? await settledDocHtml() : docHtml);

            const rawData = { ...readDocForm(), docPhotos: docPhotoUrls, docBodyBlocks };

            showLoading('저장 중...');
            await aptCol("approvals").add(checkedDocument({
                title: title, html: finalHtml, date: date, status: action,
                vpStatus: '대기', presStatus: '대기', rawData: rawData,
                timestamp: firebase.firestore.FieldValue.serverTimestamp()
            }));
            await finishDraftReplace('doc');   // 이어서 작성한 원본은 새 문서가 저장된 뒤에 지운다(U04)
            restoreDocumentBlocks(rawData.docBodyBlocks);
            uiAlert(action === '임시저장' ? '임시저장 되었습니다.' : '결재권자에게 정상적으로 올렸습니다.');
            state.currentDocPhotos = [];
            renderPhotos('doc');

            // 승인본 편집 중 임시저장/신규 상신으로 빠져나간 경우에도 편집 상태 해제
            state.editingApprovedDocId = null;
            const updDocBtn = document.getElementById('updateApprovedDocBtn');
            if (updDocBtn) updDocBtn.style.display = 'none';
            clearLocalStorageDraft('doc', attempted);
        } catch (err) { uiAlert('오류가 발생했습니다: ' + escHtml(err.message)); } finally { hideLoading(); }
    });
}

// 승인된 문서 업데이트 (재결재 없이)
async function updateApprovedDoc() {
    const id = state.editingApprovedDocId;
    if (!id) return uiAlert('수정 중인 승인 문서가 없습니다.');

    // 저장 직전 최신 입력·사진으로 문서 본문을 다시 생성
    generateHWPDoc();
    const docHtml = document.getElementById('docPreviewArea').innerHTML;
    if(docHtml.includes("실시간으로 나타납니다")) return uiAlert('문서 내용이 비어 있습니다. 내용을 입력해 주세요.');

    const title = document.getElementById('docTitle').value || "제목 없음";

    uiConfirm({ ok: '저장', msg: '결재는 그대로 두고 저장할까요?<br><span class="modal-note">고치기 전 내용은 \'이전&nbsp;판\'으로 남아요.</span>' }, async () => {
        const attempted = autoSaveToLocalStorage('doc', true);
        showLoading('사진 업로드 중...');
        try {
            // 신규 Base64 → URL (Firestore 1MB 한도 초과 방지) — 첨부·본문 사진 각자
            const { docPhotoUrls, docBodyBlocks, finalHtml } = await uploadDocImages(await settledDocHtml());

            const rawData = { ...readDocForm(), docPhotos: docPhotoUrls, docBodyBlocks };

            showLoading('업데이트 중...');
            // 2-30: 고치기 전 모습을 '이전 판'으로 먼저 남긴다 — 못 남기면 덮어쓰지 않는다(throw → 아래 catch)
            //   크기 검사(checkedDocument)가 판 남기기보다 먼저다 — 너무 큰 문서면 판만 쌓이고 수정은 실패한다.
            if (state.editingApprovedDocId !== id) throw new Error('수정 대상이 바뀌었습니다. 결재함에서 다시 열어 주세요.');
            const next = checkedDocument({ title: title, html: finalHtml, rawData: rawData });
            const snap = await snapshotApproval(id, 'edit-approved', 'doc');
            if (!snap) throw new Error('수정할 문서를 찾지 못했습니다. 결재함에서 다시 열어 주세요.');
            await aptCol("approvals").doc(id).update({ ...next, ...editedMark(snap.revId) });
            logApprovalChange(id, snap.before, { title, rawData }, 'edit-approved', snap.revId);

            restoreDocumentBlocks(rawData.docBodyBlocks);
            uiAlert('문서를 고쳤어요.');

            // 초기화
            state.editingApprovedDocId = null;
            document.getElementById('updateApprovedDocBtn').style.display = 'none';
            state.currentDocPhotos = [];
            renderPhotos('doc');
            clearLocalStorageDraft('doc', attempted);
        } catch (err) {
            uiAlert('오류가 발생했습니다: ' + escHtml(err.message));
        } finally {
            hideLoading();
        }
    });
}

// 작성 폼 전체 초기화 (사용자 명시 클릭 시에만)
function resetDocForm() {
    uiConfirm({ ok: '지우기', msg: '작성 중인 기안을 지울까요?<br><span class="modal-note">임시 저장한 문서는 그대로 남아요.</span>' }, () => {
        // 기본 입력 필드
        const todayStr = getTodayStr();
        document.getElementById('docDraftDate').value   = todayStr;
        // 19: 기안자는 늘 같은 사람인데 매번 손으로 쳤다. 이제 '문서 정보'가 접혀 있어
        //     비워 두면 빈 기안자로 결재에 올라간다 — 마지막에 쓴 값을 되살린다.
        document.getElementById('docDrafter').value     = recallDrafter();
        document.getElementById('docExecuteDate').value = '';
        document.getElementById('docNo').value          = '';
        docNoTouched = false;   // 새 문서 → 다음 번호를 다시 자동으로 받는다
        docNoLocked = false;
        document.getElementById('docTitle').value       = '';
        document.getElementById('docPurpose').value     = '';
        restoreDocumentBlocks([]);
        document.getElementById('docRetention').value   = '5년';
        document.getElementById('docAttach').value      = '';

        // -아래- 항목 기본값으로 리셋 — 13a: 공문의 기본은 빈 항목 2줄 (계정과목·금액·입금처는 지출품의 소관)
        document.getElementById('docItemList').innerHTML = '';
        addDocItem('', '');
        addDocItem('', '');

        // 비교견적 테이블 비움
        document.getElementById('docTableList').innerHTML = '';

        // 사진 비움
        state.currentDocPhotos = [];
        renderPhotos('doc');

        // 미리보기 영역 기본 안내문 복원
        const preview = document.getElementById('docPreviewArea');
        if (preview) preview.innerHTML = '<p class="df-preview-empty">내용을 입력하면 문서가 여기에 실시간으로 나타납니다.</p>';

        // 승인본 편집 상태 해제
        state.editingApprovedDocId = null;
        state.replaceDraft = null;   // 이어 쓰던 임시저장 원본도 놓는다 — 새로 쓴 기안을 올리며 그 원본을 지우면 안 된다(U04)
        const updBtn = document.getElementById('updateApprovedDocBtn');
        if (updBtn) updBtn.style.display = 'none';

        // localStorage 초안 삭제
        clearLocalStorageDraft('doc');

        uiAlert('초기화되었습니다.');
    });
}

export { addDocItem, addDocTableRow, readDocQuote, getDocItemsData, getDocTableData, restoreDocItems, restoreDocTable, restoreDocFromRawData, updateDocNoPrefix, generateHWPDoc, submitDoc, updateApprovedDoc, resetDocForm };
