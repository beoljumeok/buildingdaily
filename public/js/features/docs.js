import { state } from '../store.js';
import { db, auth, storage, aptCol, getAptName } from '../api/firebase.js';
import { escHtml, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab, uiToast } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, movePhoto, renderPhotos, removePhoto, clearPhotos, readQuoteFromPhoto } from './photos.js';
import { clearLocalStorageDraft } from './drafts.js';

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
    const INPUT = 'padding:10px 8px; border:none; border-radius: var(--ds-radius-input); font-size:14px; font-family:inherit; background:transparent; color:#1B1F27; outline:none; box-sizing:border-box; width:100%;';
    row.innerHTML =
        '<input class="doc-item-label" type="text" placeholder="항목명" value="' + escHtml(label) + '" style="' + INPUT + '">' +
        '<input class="doc-item-value" type="text" placeholder="내용" value="' + escHtml(value) + '" style="' + INPUT + '">' +
        '<label class="doc-item-vat-wrap" style="display:flex; visibility:hidden; align-items:center; gap:5px; white-space:nowrap; margin:0; padding:0 4px; height:32px; font-size:12px; font-weight:700; color:#4E5968; cursor:pointer;">' +
            '<input class="doc-item-vat-separate" type="checkbox" ' + (vatSeparate ? 'checked ' : '') + 'style="width:14px; height:14px; margin:0; accent-color:var(--primary);">' +
            'VAT 별도' +
        '</label>' +
        '<button type="button" data-action="removeClosestRow" data-target=".doc-item-row" style="background:none; color:#C9CDD4; border:none; width:30px; height:30px; cursor:pointer; font-size:14px; font-weight:bold;">✕</button>';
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
    const TINPUT = 'padding:9px 10px; border:1.5px solid #C9D0DB; border-radius: var(--ds-radius-input); font-size:14px; font-family:inherit; background:#fff; color:#1B1F27; outline:none; box-sizing:border-box; width:100%;';
    row.innerHTML =
        '<input type="checkbox" class="doc-tbl-highlight" ' + (highlight ? 'checked' : '') + ' style="width:16px; height:16px; margin:auto;">' +
        '<input class="doc-tbl-name" type="text" placeholder="업체명" value="' + escHtml(name) + '" style="' + TINPUT + '">' +
        '<input class="doc-tbl-amt" type="text" placeholder="금액" value="' + escHtml(amt) + '" style="' + TINPUT + '">' +
        '<input class="doc-tbl-note" type="text" placeholder="비고" value="' + escHtml(note) + '" style="' + TINPUT + '">' +
        '<button type="button" data-action="removeClosestRow" data-target=".doc-table-row" style="background:none; color:#C9CDD4; border:none; width:30px; height:30px; cursor:pointer; font-size:14px; font-weight:bold;">✕</button>';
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
        uiAlert('먼저 견적서 사진을 붙여 주세요.<br><span style="color:var(--text-sub); font-size:13px;">아래 증빙 자료 첨부에서 사진을 고르시면 됩니다.</span>');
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
    else uiAlert('사진에서 업체명·금액을 찾지 못했어요.<br><span style="color:var(--text-sub); font-size:13px;">글자가 잘 보이게 다시 찍어 주시면 됩니다.</span>');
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
    document.getElementById('docDraftDate').value   = rawData.docDraftDate   || '';
    document.getElementById('docDrafter').value     = rawData.docDrafter     || '';
    document.getElementById('docExecuteDate').value = rawData.docExecuteDate || '';
    document.getElementById('docNo').value          = rawData.docNo          || '';
    // 이미 발행된 번호다 — 자동 채번이 덮어쓰면 대외 발신 이력이 바뀐다
    docNoTouched = true;
    document.getElementById('docTitle').value       = rawData.docTitle       || '';
    document.getElementById('docPurpose').value     = rawData.docPurpose     || '';
    document.getElementById('docRetention').value   = rawData.docRetention   || '5년';
    document.getElementById('docAttach').value      = rawData.docAttach      || '';
    restoreDocItems(rawData.docItems);
    restoreDocTable(rawData.docTableRows);

    state.currentDocPhotos = rawData.docPhotos || [];
    renderPhotos('doc');
    changeTab('tab4');
    // 13a: dom.changeTab 직접 호출이라 main.js 탭 진입 렌더를 안 거침 — 불러온 데이터로 즉시 렌더
    generateHWPDoc();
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

function updateDocNoPrefix() {
    const dateVal = document.getElementById('docDraftDate').value;
    if (!dateVal) return;
    const docNoEl = document.getElementById('docNo');
    if (docNoTouched && docNoEl.value.trim()) return;

    const yy = dateVal.substring(2, 4);
    const prefix = sitePrefix(getAptName());
    docNoEl.value = `${prefix ? prefix + ' ' : ''}${yy}-${nextDocSeq(prefix, yy)}`;
}

// ============================================
// 기안서 렌더링 - 서식 100% 유지
// ============================================
function generateHWPDoc() {
    // 소장이 손대지 않은 동안은 매 렌더에서 번호를 다시 계산한다 — 로그인 직후 결재함이 늦게
    // 실려도 번호가 뒤늦게 제자리를 찾는다. 손댄 뒤에는 updateDocNoPrefix가 스스로 물러난다.
    updateDocNoPrefix();

    // 사용자 입력값은 모두 escHtml()로 이스케이프해서 XSS 방어
    const docNo = escHtml(document.getElementById("docNo").value || "");
    const drafter = escHtml(document.getElementById("docDrafter").value || "");

    // 날짜는 YYYY-MM-DD 형식의 system value라 escape 불필요하지만 방어적으로 처리
    const draftRaw = document.getElementById("docDraftDate").value;
    const execRaw = document.getElementById("docExecuteDate").value;
    const draftDate = draftRaw ? escHtml(`${draftRaw.split('-')[0]}. ${draftRaw.split('-')[1]}. ${draftRaw.split('-')[2]}.`) : "";
    const execDate = execRaw ? escHtml(`${execRaw.split('-')[0]}. ${execRaw.split('-')[1]}. ${execRaw.split('-')[2]}.`) : "";

    const title = escHtml(document.getElementById("docTitle").value || "");
    // 본문(기안 사유)은 산문이다 — 개조식 항목은 '- 아래 -' 밑 bodyInfoHtml이 따로 그린다.
    // 그래서 문단 단위 <div>로 쪼개고 각 문단 첫 줄만 한 칸 들여쓴다(공문서 관행).
    // ★예전엔 `\n → <br>` + 바깥 div에 text-indent:15px 하나였다. text-indent는 첫 줄에만
    //   걸리므로 둘째 문단부터는 들여쓰기가 아예 없었고, 문단 사이 간격도 <br> 개수에 좌우됐다.
    const purpose = (document.getElementById("docPurpose").value || "")
        .split('\n')
        .filter(line => line.trim())
        .map(line => `<div style="text-indent:15px; margin-bottom:6px;">${escHtml(line)}</div>`)
        .join('');

    const retention = escHtml(document.getElementById("docRetention").value || "5년");

    const rawAttach = document.getElementById("docAttach").value || "";
    const formattedAttach = rawAttach ? escHtml(rawAttach).replace(/\n/g, '<br>') + '&nbsp;&nbsp;끝.' : '해당 없음 &nbsp;&nbsp;끝.';

    // 항목 데이터 수집
    const itemRows = document.querySelectorAll('#docItemList .doc-item-row');
    const items = [];
    let maxLabelLen = 0;
    
    itemRows.forEach((row) => {
        const label = row.querySelector('.doc-item-label').value.trim();
        let val = row.querySelector('.doc-item-value').value.trim();
        const vatSeparate = !!row.querySelector('.doc-item-vat-separate')?.checked;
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
            return pureLabel;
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
        // 행 이어쓰기 — 값이 길어 두 줄이 되면 둘째 줄이 '1.' 아래로 파고들지 않고 라벨에 맞춰 선다.
        // padding-left와 text-indent가 상쇄되어 첫 줄 시작점은 그대로다 → alignLabel 픽셀 정렬 불변.
        bodyInfoHtml += `<div style="margin-bottom:4px; padding-left:22px; text-indent:-22px;">${i+1}. ${alignedLabel} : ${valHtml}</div>`;
    });

    let tableHtml = '';
    const tableRows = document.querySelectorAll('#docTableList .doc-table-row');
    const validRows = Array.from(tableRows).filter(r => r.querySelector('.doc-tbl-name').value.trim());
    if(validRows.length > 0) {
        tableHtml = `<table style="width:100%; border-collapse:collapse; text-align:center; font-size:14px; font-family:'Malgun Gothic','맑은 고딕',sans-serif;">
            <tr>
                <th style="border:1px solid #000; border-left:none; padding:5px; width:10%;">구분</th>
                <th style="border:1px solid #000; padding:5px; width:35%;">업체명/구분</th>
                <th style="border:1px solid #000; padding:5px; width:30%;">금액(원)</th>
                <th style="border:1px solid #000; border-right:none; padding:5px; width:25%;">비고</th>
            </tr>`;
        validRows.forEach((row, ri) => {
            const name = row.querySelector('.doc-tbl-name').value.trim();
            const amt  = row.querySelector('.doc-tbl-amt').value.trim();
            const note = row.querySelector('.doc-tbl-note').value.trim();
            const isHighlight = row.querySelector('.doc-tbl-highlight').checked;
            const bg = isHighlight ? 'background:#dce8f8;' : '';
            tableHtml += `<tr style="${bg}"><td style="border:1px solid #000; border-left:none; padding:5px;">${ri+1}</td><td style="border:1px solid #000; padding:5px;">${escHtml(name)}</td><td style="border:1px solid #000; padding:5px;">${amt ? formatNumber(amt) : '-'}</td><td style="border:1px solid #000; border-right:none; padding:5px;">${escHtml(note)}</td></tr>`;
        });
        tableHtml += `</table>`;
    }

    let attachedImagesHtml = '';
    if (state.currentDocPhotos && state.currentDocPhotos.length > 0) {
        attachedImagesHtml = `<div style="width: 100%; max-width: 210mm; margin: 0 auto; padding: 20px 0; font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; page-break-before: always; page-break-inside: avoid;">
            <p style="font-weight:bold; font-size:18px; text-align:left; margin-top: 0; margin-bottom: 20px;">※ 첨부 증빙 자료</p>
            <div style="display:flex; flex-direction:column; gap:15px; align-items:center;">`;
        state.currentDocPhotos.forEach(src => {
            attachedImagesHtml += `<img src="${src}" style="width: 100%; max-width: 750px; max-height: 230mm; object-fit: contain; border: 1px solid #ccc; border-radius: var(--ds-radius-pill); page-break-inside: avoid;">`;
        });
        attachedImagesHtml += `</div></div>`;
    }

    const previewHtml = `
        <div style="border: 2px solid #000; padding: 0; background: #fff; font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; color: #000; width: 100%; max-width: 210mm; min-height: calc(297mm - 20mm); margin: 0 auto; position: relative; box-sizing: border-box;">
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
                    <td style="height: 48px; border: 1px solid #000;"></td><td style="border: 1px solid #000;"></td><td style="border: 1px solid #000;"></td><td style="border: 1px solid #000; border-right: none;"></td>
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
                    <td style="border: 1px solid #000; border-right: none; padding: 2px 4px;">${escHtml(getAptName())}</td>
                </tr>
                <tr>
                    <th style="border: 1px solid #000; border-left: none; border-bottom: none; padding: 6px 4px;">제 목</th>
                    <td colspan="6" style="text-align: left; padding: 6px 10px; font-weight: bold; border: 1px solid #000; border-right: none; border-bottom: none;">${title}</td>
                </tr>
            </table>

            <!-- padding-bottom 60mm = 바닥에 앉은 맺음(첨부서류+발신명의)이 차지할 자리.
                 본문이 길어져도 그 위를 침범하지 않는다. -->
            <div style="padding: 20px 30px 60mm 30px; line-height: 1.8; font-size: 15px;">
                <div>${purpose}</div>
                <div style="margin-top: 26px;">
                    <div style="text-align:center; font-weight:bold; font-size: 15px; margin-bottom: 20px;">- 아 &nbsp;&nbsp;&nbsp;&nbsp; 래 -</div>
                    <div style="padding-left: 15px; text-align: left; line-height: 1.8; font-size: 15px; margin-bottom: 10px;">
                        ${bodyInfoHtml}
                    </div>
                    ${tableHtml ? `<div style="border-top: 1px solid #000; border-bottom: 1px solid #000; margin-top: 15px; margin-bottom: 0;">${tableHtml}</div>` : ''}
                </div>
            </div>
            <!-- 맺음(첨부서류 + 발신명의) — 종이 아래쪽에 붙는다.
                 ★바깥 상자가 position:relative + min-height:277mm 라 absolute 로 바닥에 앉힌다.
                   흐름에 두면 본문이 짧을 때 위쪽에 붙고 아래가 통째로 비어, 공문서 꼴이 아니다.
                 ★flex(margin-top:auto)로 밀지 않는다 — 인쇄 시 페이지 분할이 안 돼 넘치는 내용이
                   다음 장으로 못 넘어가고 잘린다(§4.9, 회의록에서 겪은 그 문제).
                 ★본문 쪽에 padding-bottom 으로 이만큼 자리를 비워 둔다 — 안 그러면 긴 공문에서
                   본문 글자 위에 맺음이 겹쳐 인쇄된다. -->
            <div style="position: absolute; left: 30px; right: 30px; bottom: 24mm;">
                <div style="font-weight:bold; font-size: 15px; text-align: left; margin-bottom: 22px;">
                    # 첨부서류 : <br> ${formattedAttach}
                </div>
                <div style="text-align: right; font-size: 15px; font-weight: bold; letter-spacing: 2px;">${escHtml(getAptName())} 관리사무소</div>
            </div>
        </div>
        ${attachedImagesHtml}
    `;
    document.getElementById("docPreviewArea").innerHTML = previewHtml;
    
    // 승인 문서 수정 중이면 업데이트 버튼 표시
    if(window.editingApprovedDocId) {
        document.getElementById('updateApprovedDocBtn').style.display = 'block';
    } else {
        document.getElementById('updateApprovedDocBtn').style.display = 'none';
    }
}

function submitDoc(action, areaId, titleId) {
    // 저장 직전 최신 입력·사진으로 문서 본문을 다시 생성 (미리보기 후 사진을 추가해도 누락 방지)
    if (areaId === 'docPreviewArea') generateHWPDoc();
    const docHtml = document.getElementById(areaId).innerHTML;
    if(docHtml.includes("실시간으로 나타납니다")) return uiAlert('문서 내용이 비어 있습니다. 내용을 입력해 주세요.');
    
    const title = document.getElementById(titleId).value || "제목 없음";
    const date = getTodayStr();
    const msg = action === '임시저장' ? '작성 중인 공문을 임시저장하시겠습니까?' : '관리단 결재함으로 올리시겠습니까?';

    uiConfirm(msg, async () => {
        showLoading('사진 업로드 중...');
        try {
            // 사진을 Storage에 업로드
            const docPhotoUrls = await uploadPhotosToStorage(state.currentDocPhotos, 'approvals/doc');
            
            let rawData = {
                type: 'doc',
                docDraftDate: document.getElementById('docDraftDate').value, docDrafter: document.getElementById('docDrafter').value,
                docExecuteDate: document.getElementById('docExecuteDate').value, docNo: document.getElementById('docNo').value,
                docTitle: document.getElementById('docTitle').value, docPurpose: document.getElementById('docPurpose').value,
                docRetention: document.getElementById('docRetention').value,
                docItems: getDocItemsData(), docTableRows: getDocTableData(),
                docAttach: document.getElementById('docAttach').value, docPhotos: docPhotoUrls
            };
            
            // HTML에서도 Base64를 URL로 교체
            let finalHtml = docHtml;
            for (let i = 0; i < state.currentDocPhotos.length; i++) {
                if (state.currentDocPhotos[i].startsWith('data:') && docPhotoUrls[i]) {
                    finalHtml = finalHtml.replaceAll(state.currentDocPhotos[i], docPhotoUrls[i]);
                }
            }

            showLoading('저장 중...');
            await aptCol("approvals").add({ 
                title: title, html: finalHtml, date: date, status: action,
                vpStatus: '대기', presStatus: '대기', rawData: rawData,
                timestamp: firebase.firestore.FieldValue.serverTimestamp() 
            });
            uiAlert(action === '임시저장' ? '임시저장 되었습니다.' : '결재권자에게 정상적으로 올렸습니다.');
            state.currentDocPhotos = [];
            renderPhotos('doc');

            // 승인본 편집 중 임시저장/신규 상신으로 빠져나간 경우에도 편집 상태 해제
            window.editingApprovedDocId = null;
            const updDocBtn = document.getElementById('updateApprovedDocBtn');
            if (updDocBtn) updDocBtn.style.display = 'none';
        } catch (err) { uiAlert('오류가 발생했습니다: ' + err.message); } finally { hideLoading(); }
    });
}

// 승인된 문서 업데이트 (재결재 없이)
async function updateApprovedDoc() {
    if(!window.editingApprovedDocId) return uiAlert('수정 중인 승인 문서가 없습니다.');

    // 저장 직전 최신 입력·사진으로 문서 본문을 다시 생성
    generateHWPDoc();
    const docHtml = document.getElementById('docPreviewArea').innerHTML;
    if(docHtml.includes("실시간으로 나타납니다")) return uiAlert('문서 내용이 비어 있습니다. 내용을 입력해 주세요.');

    const title = document.getElementById('docTitle').value || "제목 없음";

    uiConfirm('승인된 문서를 업데이트하시겠습니까?<br><span style="color:var(--text-sub); font-size:13px;">결재 상태(최종 승인)는 유지됩니다.</span>', async () => {
        showLoading('사진 업로드 중...');
        try {
            // 사진을 Storage에 업로드 (신규 Base64 → URL)
            const docPhotoUrls = await uploadPhotosToStorage(state.currentDocPhotos, 'approvals/doc');

            // HTML 안의 Base64를 업로드된 URL로 치환 (Firestore 1MB 한도 초과 방지)
            let finalHtml = docHtml;
            for (let i = 0; i < state.currentDocPhotos.length; i++) {
                if (state.currentDocPhotos[i].startsWith('data:') && docPhotoUrls[i]) {
                    finalHtml = finalHtml.replaceAll(state.currentDocPhotos[i], docPhotoUrls[i]);
                }
            }

            const rawData = {
                type: 'doc',
                docDraftDate: document.getElementById('docDraftDate').value,
                docDrafter: document.getElementById('docDrafter').value,
                docExecuteDate: document.getElementById('docExecuteDate').value,
                docNo: document.getElementById('docNo').value,
                docTitle: document.getElementById('docTitle').value,
                docPurpose: document.getElementById('docPurpose').value,
                docRetention: document.getElementById('docRetention').value,
                docItems: getDocItemsData(),
                docTableRows: getDocTableData(),
                docAttach: document.getElementById('docAttach').value,
                docPhotos: docPhotoUrls
            };

            showLoading('업데이트 중...');
            await aptCol("approvals").doc(window.editingApprovedDocId).update({
                title: title,
                html: finalHtml,
                rawData: rawData
            });

            uiAlert('문서가 성공적으로 업데이트되었습니다.');

            // 초기화
            window.editingApprovedDocId = null;
            document.getElementById('updateApprovedDocBtn').style.display = 'none';
            state.currentDocPhotos = [];
            renderPhotos('doc');
        } catch (err) {
            uiAlert('오류가 발생했습니다: ' + err.message);
        } finally {
            hideLoading();
        }
    });
}

// 작성 폼 전체 초기화 (사용자 명시 클릭 시에만)
function resetDocForm() {
    uiConfirm('작성 중인 공문을 지울까요?<br><span style="color:var(--text-sub); font-size:13px;">결재함의 임시 저장 문서는 그대로 남습니다.</span>', () => {
        // 기본 입력 필드
        const todayStr = getTodayStr();
        document.getElementById('docDraftDate').value   = todayStr;
        document.getElementById('docDrafter').value     = '';
        document.getElementById('docExecuteDate').value = '';
        document.getElementById('docNo').value          = '';
        docNoTouched = false;   // 새 문서 → 다음 번호를 다시 자동으로 받는다
        document.getElementById('docTitle').value       = '';
        document.getElementById('docPurpose').value     = '';
        document.getElementById('docRetention').value   = '5년';
        document.getElementById('docAttach').value      = '';
        // 문서번호 자동 접두어(한빛 YY-) 다시 채우기 — 비워두면 문서번호 칸이 사라져 보임
        updateDocNoPrefix();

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
        if (preview) preview.innerHTML = '<p style="text-align:center; color:#999; margin-top:100px; font-size:16px;">내용을 입력하면 문서가 여기에 실시간으로 나타납니다.</p>';

        // 승인본 편집 상태 해제
        window.editingApprovedDocId = null;
        const updBtn = document.getElementById('updateApprovedDocBtn');
        if (updBtn) updBtn.style.display = 'none';

        // localStorage 초안 삭제
        clearLocalStorageDraft('doc');

        uiAlert('초기화되었습니다.');
    });
}

export { addDocItem, addDocTableRow, readDocQuote, getDocItemsData, getDocTableData, restoreDocItems, restoreDocTable, restoreDocFromRawData, updateDocNoPrefix, generateHWPDoc, submitDoc, updateApprovedDoc, resetDocForm };
