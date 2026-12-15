import { state } from '../store.js';
import { checkedDocument, clipboardImageFiles, readClipboard, imageFileToJpeg } from './documentBlocks.js';
import { excelClipboardImage, fitExpensePaper } from './expensePaper.js';
import { aptCol, getAptName } from '../api/firebase.js';
import { escHtml, html, nl2br, uiAlert, uiConfirm, showLoading, hideLoading, changeTab, loadPdfLib } from '../utils/dom.js';
import { getTodayStr, formatNumber } from '../utils/date.js';
import { numToKorean } from '../utils/text.js';
import { compressImage, uploadPhotosToStorage, renderPhotos, removePhoto } from './photos.js';
import { snapshotApproval, logApprovalChange, editedMark, finishDraftReplace } from '../api/approvalRevisions.js';

// ============================================
// 지출품의서
// ============================================
state.currentExpPhotos = [];

function pasteHint(message) {
    const hint = document.getElementById('expPasteHint');
    if (hint) hint.textContent = message;
}

// 10-09 실측(Excel 16 + Edge): 엑셀 일반 복사(Ctrl+C)는 그림(PNG)을 같이 준다 → 그대로 붙는다.
//   ★'그림으로 복사'의 기본 형식(그림·EMF)은 브라우저가 아무것도 받지 못한다. 안내를 Ctrl+C 로 하는 이유.
const NO_IMAGE = "복사된 그림을 받지 못했습니다. 엑셀에서 범위를 선택해 Ctrl+C로 복사한 뒤 다시 붙여넣어 주세요. ('그림으로 복사'는 쓰지 않아도 됩니다.)";

export async function pasteExpImage() {
    try {
        await addExpenseClipboard(await readClipboard());
    } catch (error) {
        pasteHint(error.name === 'NotAllowedError' ? '이 칸을 누른 뒤 Ctrl+V로 붙여넣어 주세요.' : error.message);
        document.getElementById('expDropZone')?.focus();
    }
}

async function addExpenseClipboard({ html: raw, files }) {
    // 셀 데이터에는 미리보기의 '1페이지' 표시가 없다. 버튼·Ctrl+V 모두 같은 경로를 쓴다.
    const clean = await excelClipboardImage(raw);
    const pictures = clean ? [clean] : files;
    if (!pictures?.length) throw new Error(NO_IMAGE);
    await addExpPhotos({ files: pictures, value: '' });
}

export function initExpenseClipboard() {
    document.getElementById('tab8')?.addEventListener('paste', event => {
        // ★글자 칸(제목·비고)에서는 손대지 않는다 — 엑셀 칸을 복사해 제목에 붙이면 클립보드에 그림도 같이 있어서,
        //   가로채면 글자 대신 그림이 첨부된다(10-09 실측: 일반 복사에 PNG 포함).
        const zone = event.target.closest('#expDropZone');
        if (!zone && event.target.closest('input, textarea, select, [contenteditable]')) return;
        const files = clipboardImageFiles(event.clipboardData?.items);
        const raw = event.clipboardData?.getData?.('text/html') || '';
        if (files.length || /<table[\s>]/i.test(raw)) {
            event.preventDefault();
            void addExpenseClipboard({ files, html: raw }).catch(error => pasteHint(error.message));
        } else if (zone) {
            event.preventDefault();
            pasteHint(NO_IMAGE);
        }
    });
}

async function addExpPhotos(input) {
    if (!input.files?.length) return;
    showLoading('이미지 처리 중...');
    const before = state.currentExpPhotos.length;
    try {
        for (const file of Array.from(input.files)) {
            if (file.size > 20 * 1024 * 1024) throw new Error('파일은 한 장당 20MB 이하로 넣어 주세요.');
            if (file.type === 'application/pdf') {
                await loadPdfLib();
                const pdf = await pdfjsLib.getDocument({data: await file.arrayBuffer()}).promise;
                for (let i = 1; i <= pdf.numPages; i++) {
                    const page = await pdf.getPage(i), viewport = page.getViewport({scale:2});
                    const canvas = document.createElement('canvas');
                    canvas.width = viewport.width; canvas.height = viewport.height;
                    await page.render({canvasContext:canvas.getContext('2d'), viewport}).promise;
                    state.currentExpPhotos.push(compressImage(canvas, 200));
                }
            } else if (file.type.startsWith('image/')) {
                // 흰 바탕을 깔고 JPEG 로 — 투명 PNG 가 검게 찍히지 않게(documentBlocks.js 공용)
                state.currentExpPhotos.push(await imageFileToJpeg(file));
            } else throw new Error('그림(PNG·JPG) 또는 PDF만 첨부할 수 있습니다.');
        }
        pasteHint(`그림 ${state.currentExpPhotos.length - before}장을 넣었습니다. 오른쪽 미리보기에서 확인하세요.`);
    } catch (error) {
        pasteHint(error.message);
        uiAlert(error.message);
    } finally {
        input.value = '';
        hideLoading(); renderExpPhotos(); previewExpDoc(true);
    }
}

// ★타일을 직접 그리지 않고 photos.js 의 공통 경로에 위임한다 (2026-08-28).
//   예전엔 여기서 인라인 스타일로 <div><img><button> 을 만들어서, 이 화면만 포인터 끌기
//   시스템(.photo-wrap + data-kind) 밖에 있었고 순서 변경이 아예 안 됐다.
//   이름을 남겨 두는 이유: 이 파일 안 8곳이 이미 이 함수를 부르고 있고 뜻도 그대로다.
function renderExpPhotos() {
    renderPhotos('exp');
}

// 공통 경로로 위임. 새 타일은 data-action="removePhoto" data-kind="exp" 를 쓰지만,
// main.js 의 removeExpPhoto 배선도 살려 둔다 — 두 경로가 서로 다른 일을 하면 안 된다.
function removeExpPhoto(idx) {
    removePhoto('exp', idx);
}

// 2-30: 금액 칸 — 선택 입력. 화면 값은 '1,980,000원'처럼 접미어가 붙어 있어 숫자만 뽑는다(§4.6).
//   비었으면 null — 0 과 '안 적음'을 구별한다(0원 품의는 없지만, 안 적은 걸 0원으로 보이면 안 된다).
function readExpAmount() {
    const el = document.getElementById('expAmount');
    const digits = (el ? el.value : '').replace(/[^\d]/g, '');
    return digits ? Number(digits) : null;
}
function fillExpAmount(n) {
    const el = document.getElementById('expAmount');
    if (el) el.value = (typeof n === 'number' && n > 0) ? formatNumber(n) + '원' : '';
}

// silent=true: 라이브 프리뷰용 — 빈 필드여도 알림 없이 자리표시 문구로 렌더 (13b)
// silent 생략(저장 경로): 기존과 동일하게 검증 + 알림. 자리표시 문구는 검증 통과 시 나올 수 없음
function previewExpDoc(silent) {
    const expDate = document.getElementById('expDate').value;
    const expTitle = document.getElementById('expTitle').value;
    const expNote = document.getElementById('expNote').value;

    if (!silent) {
        if(!expDate) { uiAlert('품의 일자를 입력해주세요.'); return false; }
        if(!expTitle) { uiAlert('제목을 입력해주세요.'); return false; }
        if(state.currentExpPhotos.length === 0) { uiAlert('품의서 이미지를 붙여넣거나 파일을 첨부해주세요.'); return false; }
    }

    const docHtml = buildExpenseDocHtml({ expDate, expTitle, expNote, expAmount: readExpAmount(), expPhotos: state.currentExpPhotos, expSealUrl: state.sealUrl || '' }, getAptName());
    document.getElementById('expPreviewArea').innerHTML = docHtml;
    void fitExpensePaper(document.getElementById('expPreviewArea')).catch(error => pasteHint(error.message));
    document.getElementById('expPreviewArea').style.display = 'block';
    document.getElementById('expActionBtns').style.display = 'flex';
    const updateBtn = document.getElementById('updateApprovedExpBtn');
    if (updateBtn) updateBtn.style.display = state.editingApprovedExpId ? 'block' : 'none';
    return true;
}

export function buildExpenseDocHtml(rawData, siteName) {
    const { expDate = '', expTitle = '', expNote = '' } = rawData;
    const formattedDate = expDate.replace(/-/g, '.');
    const expAmount = Number(rawData.expAmount) || 0;
    // 소장 직인(12-06) — 발신명의 위에 겹쳐 찍는다(absolute 라 높이를 안 먹는다 · 인쇄 195mm 경계 무변경).
    //   직인 기능 전 문서는 expSealUrl 이 없다 → 예전 그대로. https 주소만 받는다(저장값이라 신뢰 경계)
    const seal = /^https:\/\//.test(rawData.expSealUrl || '') ? rawData.expSealUrl : '';

    // display:block + margin — 인쇄 시 페이지 분할이 되도록(§4.9). flex 안에 두면 안 넘어간다.
    const photoImgs = (rawData.expPhotos || []).map(src =>
        // 폭은 문서 폭에 맞춘다(2026-10-09) — 엑셀 범위 그림(가로 500px 안팎)이 원래 크기로 작게 찍혀 금액이 안 읽혔다
        html`<img src="${src}" style="display:block; width:100%; height:auto; margin:0 auto 15px; border:1px solid #ddd; border-radius: var(--ds-radius-input);">`
    );

    // 2-30: 금액은 품의일자와 같은 줄(4칸)에 둔다 — 줄을 하나 더하면 인쇄 머리표가 길어져
    //   서명이 2쪽으로 밀린다(첨부 max-height 195mm 가 경계값 · 실측 2026-10-07: 줄 추가 시 2쪽).
    //   금액이 없으면 날짜 칸이 colspan=3 으로 예전 모양 그대로다.
    // .exp-doc 의 word-break: keep-all — 한글을 어절 단위로 꺾는다(10-19 · 기안·회의록과 같은 이유 · 옛 저장본은 viewApproval)
    const docHtml = html`
        <style>
            /* ★§4.9 — 인쇄될 문서에 display:flex 금지(페이지 분할이 안 돼 다음 장으로 못 넘어간다).
               첨부 이미지는 쪼갤 수 없어서, 남은 자리에 안 들어가면 통째로 뒷장으로 밀리고
               앞장이 텅 빈다(실사용자 지적 2026-08-07: 엑셀 사진이 뒤페이지로 — 실측 3쪽).
               A4 10mm 여백 = 인쇄 높이 277mm. 화면용 여백(h2 30px·셀 12px·서명 30px)을
               그대로 쓰면 머리표가 70mm를 먹어 사진이 그만큼 작아진다 — 지출품의서 첨부는
               금액을 확인하는 증빙이라 '들어가기만' 하면 안 되고 읽혀야 한다.
               인쇄 때만 머리표·서명을 압축해 사진에 195mm를 준다(화면 미리보기는 무변경).
               195mm = 실측 경계값 — 200mm면 서명이 2쪽으로 밀린다(scripts/check-exp-print.mjs). */
            @media print {
                .exp-doc h2 { font-size: 20pt !important; margin: 0 0 8mm !important; }
                .exp-doc table { margin-bottom: 4mm !important; }
                .exp-doc table td { padding: 7px 10px !important; }
                .exp-doc-attach-label { margin: 0 0 3mm !important; }
                .exp-doc-attach img { max-height: 195mm; width: 100%; height: auto; object-fit: contain;
                    margin: 0 auto !important; break-inside: avoid; page-break-inside: avoid; }
                .exp-doc-sign { margin-top: 8mm !important; }
            }
        </style>
        <div class="exp-doc" style="font-family:'Malgun Gothic','맑은 고딕',sans-serif; word-break:keep-all; overflow-wrap:anywhere; padding:20px;">
            <h2 style="text-align:center; margin-bottom:30px; font-size:24px;">지출품의서</h2>
            <table style="width:100%; border-collapse:collapse; margin-bottom:20px;">
                <tr>
                    <td style="border:1px solid #ddd; padding:12px; background:#f5f5f5; width:100px; font-weight:bold;">품의일자</td>
                    ${expAmount ? html`<td style="border:1px solid #ddd; padding:12px; white-space:nowrap;">${formattedDate}</td>
                    <td style="border:1px solid #ddd; padding:12px; background:#f5f5f5; width:56px; font-weight:bold; white-space:nowrap;">금액</td>
                    <td style="border:1px solid #ddd; padding:12px; font-weight:bold;">일금${numToKorean(expAmount)}원정(￦${formatNumber(expAmount)})</td>`
                    : html`<td colspan="3" style="border:1px solid #ddd; padding:12px;">${formattedDate}</td>`}
                </tr>
                <tr>
                    <td style="border:1px solid #ddd; padding:12px; background:#f5f5f5; font-weight:bold;">제목</td>
                    <td colspan="3" style="border:1px solid #ddd; padding:12px; ${expTitle ? '' : 'color:#999;'}">${expTitle || '(제목을 적으면 여기 나타납니다)'}</td>
                </tr>
                ${expNote ? html`<tr>
                    <td style="border:1px solid #ddd; padding:12px; background:#f5f5f5; font-weight:bold;">비고</td>
                    <td colspan="3" style="border:1px solid #ddd; padding:12px;">${nl2br(expNote)}</td>
                </tr>` : ''}
            </table>
            <p class="exp-doc-attach-label" style="font-weight:bold; margin-bottom:15px;">첨부 파일</p>
            <div class="exp-doc-attach" style="text-align:center;">
                ${photoImgs.length ? photoImgs : html`<div style="width:100%; padding:36px 0; text-align:center; color:#626976; border:1.5px dashed #ddd; border-radius: var(--ds-radius-input);">${rawData.demoAttachmentNote || '첨부한 품의서가 여기 놓입니다'}</div>`}
            </div>
            <p class="exp-doc-sign" style="text-align:right; margin-top:30px; font-weight:bold;"><span style="position:relative; display:inline-block;">${siteName} 관리사무소${seal ? html`<img src="${seal}" alt="소장 직인" style="position:absolute; right:-18px; top:50%; transform:translateY(-50%); width:56px; height:56px; object-fit:contain;">` : ''}</span></p>
        </div>
    `;

    return docHtml;
}

// 승인된 지출품의서를 재결재 없이 업데이트 (상태 유지)
async function updateApprovedExp() {
    const id = state.editingApprovedExpId;
    if (!id) return uiAlert('수정 중인 승인 문서가 없습니다.');

    // 저장 직전 최신 입력·사진으로 문서 본문을 다시 생성
    if (!previewExpDoc()) return;

    const expDate = document.getElementById('expDate').value;
    const expTitle = document.getElementById('expTitle').value;
    const expNote = document.getElementById('expNote').value;
    const previewHtml = document.getElementById('expPreviewArea').innerHTML;

    uiConfirm({ ok: '저장', msg: '결재는 그대로 두고 저장할까요?<br><span class="modal-note">고치기 전 내용은 \'이전&nbsp;판\'으로 남아요.</span>' }, async () => {
        showLoading('사진 업로드 중...');
        try {
            const expPhotoUrls = await uploadPhotosToStorage(state.currentExpPhotos, 'approvals/expense');
            let finalHtml = previewHtml;
            for (let i = 0; i < state.currentExpPhotos.length; i++) {
                if (state.currentExpPhotos[i].startsWith('data:') && expPhotoUrls[i]) {
                    finalHtml = finalHtml.replaceAll(state.currentExpPhotos[i], expPhotoUrls[i]);
                }
            }

            showLoading('업데이트 중...');
            // 2-30: 고치기 전 모습을 '이전 판'으로 먼저 남긴다 — 못 남기면 덮어쓰지 않는다(throw → 아래 catch)
            //   크기 검사(checkedDocument)가 판 남기기보다 먼저다 — 너무 큰 문서면 판만 쌓이고 수정은 실패한다(docs.js 와 같은 순서).
            if (state.editingApprovedExpId !== id) throw new Error('수정 대상이 바뀌었습니다. 결재함에서 다시 열어 주세요.');
            const rawData = { expDate, expTitle, expNote, expAmount: readExpAmount(), expPhotos: expPhotoUrls, expSealUrl: state.sealUrl || '' };
            const next = checkedDocument({ title: `[지출품의] ${expTitle}`, date: expDate, html: finalHtml, rawData });
            const snap = await snapshotApproval(id, 'edit-approved', 'expense');
            if (!snap) throw new Error('수정할 문서를 찾지 못했습니다. 결재함에서 다시 열어 주세요.');
            await aptCol("approvals").doc(id).update({ ...next, ...editedMark(snap.revId) });
            logApprovalChange(id, snap.before, { title: next.title, rawData }, 'edit-approved', snap.revId);

            uiAlert('지출품의서를 고쳤어요.');

            state.editingApprovedExpId = null;
            document.getElementById('updateApprovedExpBtn').style.display = 'none';
            document.getElementById('expDate').value = getTodayStr();   // 품의일은 대개 쓰는 날 — 비워 두면 '품의 일자를 입력해주세요'에 막혔다(10-19)
            document.getElementById('expTitle').value = '';
            document.getElementById('expNote').value = '';
            fillExpAmount(null);
            state.currentExpPhotos = [];
            renderExpPhotos();
            document.getElementById('expPreviewArea').style.display = 'none';
            document.getElementById('expActionBtns').style.display = 'flex';
        } catch (err) {
            uiAlert('오류 발생: ' + escHtml(err.message));
        } finally {
            hideLoading();
        }
    });
}

function submitExpDoc(status) {
    // 저장 직전 최신 입력·사진으로 문서 본문을 다시 생성 (미리보기 후 사진을 추가해도 누락 방지)
    if (!previewExpDoc()) return;
    // M3: 공문과 같은 보호 수준 — 확인 없이 즉시 상신되던 비일관 해소
    // 승인본을 '수정'으로 불러온 상태면 '결재 올리기'는 새 문서가 아니라 그 승인본을 바꿔 다시 결재받는다(아래 doSubmitExpDoc).
    //   10-19 재현: 승인된 '복도등 LED 교체'를 불러온 채 다른 지출을 써서 올리자 원본이 바뀌고 결재가 '대기'로 돌아갔다 —
    //   확인창은 '결재함으로 올리시겠습니까?'뿐이었다. 무엇을 바꾸는지 밝힌다.
    const id = state.editingApprovedExpId;
    const replacing = !!id && status !== '임시저장';
    const orig = replacing && (state.approvalsData || []).find(a => a.id === id);
    const origName = orig ? `'${String(orig.title || '').replace(/^\[지출품의\]\s*/, '')}' ` : '';
    const msg = replacing
        ? html`승인된 ${origName}지출품의서를 지금 내용으로 바꿀까요?<br><span class="modal-note">결재를 다시 받아요. 바꾸기 전 내용은 '이전&nbsp;판'으로 남아요.</span>`
        : status === '임시저장' ? '지출품의서를 임시 저장할까요?' : '결재를 올릴까요?';
    uiConfirm({ msg, ok: replacing ? '바꾸기' : status === '임시저장' ? '임시 저장' : '결재 올리기' }, () => doSubmitExpDoc(status, id));
}

async function doSubmitExpDoc(status, id) {
    if (state.editingApprovedExpId !== id) return uiAlert('작성 중인 문서가 바뀌었습니다. 다시 저장해 주세요.');

    const expDate = document.getElementById('expDate').value;
    const expTitle = document.getElementById('expTitle').value;
    const expNote = document.getElementById('expNote').value;
    const previewHtml = document.getElementById('expPreviewArea').innerHTML;
    
    showLoading('사진 업로드 중...');
    
    try {
        // 사진을 Storage에 업로드
        const expPhotoUrls = await uploadPhotosToStorage(state.currentExpPhotos, 'approvals/expense');
        
        // HTML에서도 Base64를 URL로 교체
        let finalHtml = previewHtml;
        for (let i = 0; i < state.currentExpPhotos.length; i++) {
            if (state.currentExpPhotos[i].startsWith('data:') && expPhotoUrls[i]) {
                finalHtml = finalHtml.replaceAll(state.currentExpPhotos[i], expPhotoUrls[i]);
            }
        }
        
        showLoading(status === '임시저장' ? '임시 저장 중...' : '결재 올리는 중...');

        // 승인됐던 지출품의서를 수정하여 재상신하는 경우: 원본을 in-place 업데이트 (중복 생성 방지)
        // 단, '임시저장' 클릭으로는 승인본을 덮어쓰지 않음 (결재 상태 손실 방지)
        if (state.editingApprovedExpId !== id) throw new Error('작성 중인 문서가 바뀌었습니다. 다시 저장해 주세요.');
        if (id && status !== '임시저장') {
            // 2-30: 승인됐던 판을 덮어쓰고 결재를 다시 받는 길 — 덮이기 전 판을 남긴다(못 남기면 멈춘다)
            //   크기 검사가 판 남기기보다 먼저다(위 승인본 업데이트와 같은 순서).
            const next = checkedDocument({
                type: 'expense',
                title: `[지출품의] ${expTitle}`,
                date: expDate,
                html: finalHtml,
                status: status,
                vpStatus: '대기',
                presStatus: '대기',
                timestamp: firebase.firestore.FieldValue.serverTimestamp(),
                rawData: {
                    expDate,
                    expTitle,
                    expNote,
                    expAmount: readExpAmount(),
                    expPhotos: expPhotoUrls,
                    expSealUrl: state.sealUrl || ''
                }
            });
            const snap = await snapshotApproval(id, 'resubmit', 'expense');
            if (!snap) throw new Error('다시 올릴 원래 문서를 찾지 못했습니다. 결재함에서 다시 열어 주세요.');
            await aptCol("approvals").doc(id).update({
                ...next,
                approvalRound: firebase.firestore.FieldValue.increment(1),
                lastRevisionId: snap.revId,
                editCount: firebase.firestore.FieldValue.increment(1)
            });
            logApprovalChange(id, snap.before, { title: next.title, rawData: next.rawData }, 'resubmit', snap.revId);
        } else {
            await aptCol("approvals").add(checkedDocument({
                type: 'expense',
                title: `[지출품의] ${expTitle}`,
                date: expDate,
                html: finalHtml,
                status: status,
                vpStatus: '대기',
                presStatus: '대기',
                timestamp: firebase.firestore.FieldValue.serverTimestamp(),
                rawData: {
                    expDate,
                    expTitle,
                    expNote,
                    expAmount: readExpAmount(),
                    expPhotos: expPhotoUrls,
                    expSealUrl: state.sealUrl || ''
                }
            }));
            await finishDraftReplace('expense');   // 이어서 작성한 원본은 새 문서가 저장된 뒤에 지운다(U04)
        }
        
        // 폼 초기화
        document.getElementById('expDate').value = getTodayStr();   // 품의일은 대개 쓰는 날 — 비워 두면 '품의 일자를 입력해주세요'에 막혔다(10-19)
        document.getElementById('expTitle').value = '';
        document.getElementById('expNote').value = '';
        fillExpAmount(null);
        state.currentExpPhotos = [];
        renderExpPhotos();
        document.getElementById('expPreviewArea').style.display = 'none';
        document.getElementById('expActionBtns').style.display = 'flex';

        // 임시저장 경로로도 편집 상태를 확실히 종료 (다음 작성이 승인본 모드로 잘못 동작 방지)
        state.editingApprovedExpId = null;
        const updExpBtn = document.getElementById('updateApprovedExpBtn');
        if (updExpBtn) updExpBtn.style.display = 'none';

        uiAlert(status === '임시저장' ? '임시 저장되었습니다.' : '결재를 올렸습니다.');
    } catch(err) {
        uiAlert('오류 발생: ' + escHtml(err.message));
    } finally {
        hideLoading();
    }
}

// 탭에 들어올 때 품의 일자가 비어 있으면 오늘로(공고문 게시일과 같은 방식). 고친 날짜는 건드리지 않는다
function defaultExpDate() {
    const el = document.getElementById('expDate');
    if (el && !el.value) el.value = getTodayStr();
}

// 지출품의 작성 폼 전체 초기화 (13b — 탭 줄 초기화 버튼)
function resetExpForm() {
    uiConfirm({ ok: '지우기', msg: '작성 중인 지출품의서를 지울까요?' }, () => {
        document.getElementById('expDate').value = getTodayStr();   // 품의일은 대개 쓰는 날 — 비워 두면 '품의 일자를 입력해주세요'에 막혔다(10-19)
        document.getElementById('expTitle').value = '';
        document.getElementById('expNote').value = '';
        fillExpAmount(null);
        state.currentExpPhotos = [];
        renderExpPhotos();
        // 편집 상태 해제 — 안 비우면 다음 저장이 직전 승인 문서를 덮어씀 (§4.10)
        state.editingApprovedExpId = null;
        state.replaceDraft = null;   // 이어 쓰던 원본도 놓는다(U04)
        const updExpBtn = document.getElementById('updateApprovedExpBtn');
        if (updExpBtn) updExpBtn.style.display = 'none';
        // 미리보기는 빈 스켈레톤으로 (지출은 localStorage 초안 미대상이라 초안 삭제 없음)
        previewExpDoc(true);
        uiAlert('초기화되었습니다.');
    });
}

// 지출품의서 form 복원 (rawData → 작성 폼 채우기 + 탭 전환)
// approvals.js 가 expense 내부 필드 이름을 모르도록 캡슐화
function restoreExpenseFromRawData(rawData) {
    if (!rawData) return;
    state.replaceDraft = null;   // 다른 내용으로 채운다 — 결재함 이어서 작성은 이 뒤에 다시 세운다(U04)
    document.getElementById('expDate').value  = rawData.expDate  || '';
    document.getElementById('expTitle').value = rawData.expTitle || '';
    document.getElementById('expNote').value  = rawData.expNote  || '';
    fillExpAmount(rawData.expAmount);   // 금액 칸 생기기 전 문서는 undefined → 빈칸
    state.currentExpPhotos = [...(rawData.expPhotos || [])];
    renderExpPhotos();
    changeTab('tab8');
    // 13b: dom.changeTab 직접 호출이라 main.js 탭 진입 렌더를 안 거침 — 불러온 데이터로 즉시 렌더
    previewExpDoc(true);
}

function addExpAmount(el) {
    const delta = Number(el?.dataset?.add || 0);
    if (!delta) return;
    const cur = readExpAmount() || 0;
    fillExpAmount(cur + delta);
    previewExpDoc(true);
}

export { addExpAmount, addExpPhotos, renderExpPhotos, removeExpPhoto, previewExpDoc, submitExpDoc, updateApprovedExp, restoreExpenseFromRawData, resetExpForm, defaultExpDate };
