import { state } from '../store.js';
import { db, auth, storage } from '../api/firebase.js';
import { escHtml, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab, uiToast } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, movePhoto, renderPhotos, removePhoto, clearPhotos } from './photos.js';
import { renderExpPhotos } from './expenses.js';
import { restoreDocItems, restoreDocTable } from './docs.js';

// ============================================
// 결재 관련
// ============================================
state.approvalsUnsubscribe = null;

function sanitizeStoredHtml(html) {
    const template = document.createElement('template');
    template.innerHTML = html || '';

    const allowedTags = new Set([
        'DIV', 'SPAN', 'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U',
        'TABLE', 'TBODY', 'THEAD', 'TR', 'TD', 'TH',
        'IMG', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'
    ]);
    const allowedAttrs = new Set([
        'style', 'class', 'colspan', 'rowspan', 'src', 'alt', 'width', 'height', 'id'
    ]);

    const walk = (node) => {
        Array.from(node.children).forEach((child) => {
            if (!allowedTags.has(child.tagName)) {
                child.replaceWith(document.createTextNode(child.textContent || ''));
                return;
            }

            Array.from(child.attributes).forEach((attr) => {
                const name = attr.name.toLowerCase();
                if (name.startsWith('on') || !allowedAttrs.has(name)) {
                    child.removeAttribute(attr.name);
                    return;
                }

                if (name === 'src' && !/^(https?:|data:image\/|blob:)/i.test(attr.value.trim())) {
                    child.removeAttribute(attr.name);
                }
            });

            walk(child);
        });
    };

    walk(template.content);
    return template.innerHTML;
}

function setSanitizedHtml(elementId, html) {
    document.getElementById(elementId).innerHTML = sanitizeStoredHtml(html);
}

function loadApprovals() {
    if (state.approvalsUnsubscribe) {
        state.approvalsUnsubscribe();
    }

    const BADGE = 'padding:5px 12px; border-radius:20px; font-size:12px; font-weight:700; white-space:nowrap;';
    const CARD  = 'padding:16px 20px; background:var(--surface); border:1px solid var(--border); border-radius:12px; display:flex; justify-content:space-between; align-items:center; cursor:pointer; transition:box-shadow 0.15s;';

    state.approvalsUnsubscribe = db.collection("approvals").orderBy("timestamp", "desc").limit(50).onSnapshot(snapshot => {
        state.approvalsData = [];
        const listContainer  = document.getElementById('approvalListContainer');
        const draftContainer = document.getElementById('draftListContainer');

        listContainer.innerHTML  = '';
        draftContainer.innerHTML = '';

        let hasOfficial = false;
        let hasDraft    = false;

        snapshot.forEach(doc => {
            const data = doc.data(); data.id = doc.id; state.approvalsData.push(data);

            if (data.status === '임시저장') {
                if (state.currentUserRole === 'manager') {
                    hasDraft = true;
                    draftContainer.innerHTML += `
                        <div style="${CARD} border-left:4px solid #CBD5E1;" onclick="viewApproval('${data.id}')" onmouseover="this.style.boxShadow='0 4px 16px rgba(0,0,0,0.08)'" onmouseout="this.style.boxShadow='none'">
                            <div>
                                <div style="font-weight:700; font-size:15px; color:var(--text-main);">${data.title}</div>
                                <div style="font-size:12px; color:var(--text-sub); margin-top:3px;">${data.date}</div>
                            </div>
                            <span style="${BADGE} background:#F1F5F9; color:#64748B;">임시저장</span>
                        </div>`;
                }
            } else {
                hasOfficial = true;
                let borderColor, badgeStyle, badgeText;

                const role      = state.currentUserRole;
                const vpPending   = data.vpStatus   !== '승인';
                const presPending = data.presStatus !== '승인';

                if (data.vpStatus === '승인' && data.presStatus === '승인') {
                    borderColor = '#10B981'; badgeStyle = BADGE + 'background:#D1FAE5; color:#065F46;'; badgeText = '✓ 최종 승인';
                } else if (data.vpStatus === '반려' || data.presStatus === '반려') {
                    borderColor = '#EF4444'; badgeStyle = BADGE + 'background:#FEE2E2; color:#991B1B;'; badgeText = '반려';
                } else if (role === 'manager') {
                    // 소장: 누가 결재 안 했는지 표시
                    borderColor = '#F59E0B'; badgeStyle = BADGE + 'background:#FEF3C7; color:#92400E;';
                    if (!vpPending && presPending)       badgeText = '회장 결재 대기';
                    else if (vpPending && !presPending)  badgeText = '부회장 결재 대기';
                    else                                 badgeText = '결재 대기중';
                } else if (role === 'president') {
                    // 회장: 내 차례면 "결재 요청", 이미 했으면 "결재 대기"
                    if (presPending) {
                        borderColor = '#F59E0B'; badgeStyle = BADGE + 'background:#FEF3C7; color:#92400E;'; badgeText = '결재 요청';
                    } else {
                        borderColor = '#CBD5E1'; badgeStyle = BADGE + 'background:#F1F5F9; color:#64748B;'; badgeText = '결재 대기';
                    }
                } else if (role === 'vp') {
                    // 부회장: 내 차례면 "결재 요청", 이미 했으면 "결재 대기"
                    if (vpPending) {
                        borderColor = '#F59E0B'; badgeStyle = BADGE + 'background:#FEF3C7; color:#92400E;'; badgeText = '결재 요청';
                    } else {
                        borderColor = '#CBD5E1'; badgeStyle = BADGE + 'background:#F1F5F9; color:#64748B;'; badgeText = '결재 대기';
                    }
                } else {
                    borderColor = '#F59E0B'; badgeStyle = BADGE + 'background:#FEF3C7; color:#92400E;'; badgeText = '결재 대기중';
                }

                listContainer.innerHTML += `
                    <div style="${CARD} border-left:4px solid ${borderColor};" onclick="viewApproval('${data.id}')" onmouseover="this.style.boxShadow='0 4px 16px rgba(0,0,0,0.08)'" onmouseout="this.style.boxShadow='none'">
                        <div>
                            <div style="font-weight:700; font-size:15px; color:var(--text-main);">${data.title}</div>
                            <div style="font-size:12px; color:var(--text-sub); margin-top:4px;">${data.date}</div>
                        </div>
                        <span style="${badgeStyle}">${badgeText}</span>
                    </div>`;
            }
        });

        if (!hasOfficial) listContainer.innerHTML  = '<p style="text-align:center; color:var(--text-sub); padding:30px;">상신된 문서가 없습니다.</p>';
        if (!hasDraft)    draftContainer.innerHTML = '<p style="text-align:center; color:var(--text-sub); padding:20px;">임시 저장된 문서가 없습니다.</p>';
    });
}

function viewApproval(id, type = 'approval') {
    const BTN_BASE = 'padding:13px 28px; border-radius:10px; cursor:pointer; font-weight:700; font-size:14px; border:none;';
    const BTN_PRI  = BTN_BASE + 'background:#0F172A; color:white;';                                          // 승인 / 상신
    const BTN_SEC  = BTN_BASE + 'background:#F1F5F9; color:#0F172A; border:1.5px solid #E2E8F0;';            // 수정 / 인쇄
    const BTN_DEL  = BTN_BASE + 'background:white; color:#94A3B8; border:1.5px solid #E2E8F0;';              // 삭제 (조용하게)
    const BTN_REJ  = BTN_BASE + 'background:white; color:#64748B; border:1.5px solid #E2E8F0;';              // 반려

    const dataSet = type === 'meeting' ? state.meetingsData : state.approvalsData;
    const doc = dataSet.find(a => a.id === id);
    
    if(doc) {
        if (type === 'meeting') {
            setSanitizedHtml('meetDocContent', doc.html);
            const docStatus = doc.status || '대기';
            let actionHtml = '';
            
            if (state.currentUserRole === 'manager') {
                if(docStatus === '임시저장') {
                    actionHtml = `
                        <button onclick="editMeeting('${id}')" style="${BTN_SEC}">이어서 작성</button>
                        <button onclick="deleteMeeting('${id}')" style="${BTN_DEL}">삭제</button>
                    `;
                } else {
                    actionHtml = `
                        <button onclick="editMeeting('${id}')" style="${BTN_SEC}">문서 수정</button>
                        <button onclick="deleteMeeting('${id}')" style="${BTN_DEL}">삭제</button>
                    `;
                }
            }
            document.getElementById('meetActionArea').innerHTML = actionHtml;
            document.getElementById('meetViewArea').style.display = 'block';
            document.getElementById('meetViewArea').scrollIntoView({ behavior: 'smooth' });
        } 
        else {
            setSanitizedHtml('approvalDocContent', doc.html);
            const docStatus = doc.status || '대기';
            const vpStatus = doc.vpStatus || '대기';
            const presStatus = doc.presStatus || '대기';
            let actionHtml = '';

            if (state.currentUserRole === 'vp' && docStatus === '대기') {
                if (vpStatus !== '승인') {
                    actionHtml = `
                        <button onclick="updateApprovalStatus('${id}', '승인')" style="${BTN_PRI}">승인</button>
                        <button onclick="updateApprovalStatus('${id}', '반려')" style="${BTN_REJ}">반려</button>
                    `;
                } else {
                    actionHtml = `<p style="color:var(--text-sub); font-size:14px; font-weight:600;">부회장 승인 완료 · 회장 승인 대기중</p>`;
                }
            } else if (state.currentUserRole === 'president' && docStatus === '대기') {
                if (presStatus !== '승인') {
                    actionHtml = `
                        <button onclick="updateApprovalStatus('${id}', '승인')" style="${BTN_PRI}">승인</button>
                        <button onclick="updateApprovalStatus('${id}', '반려')" style="${BTN_REJ}">반려</button>
                    `;
                } else {
                    actionHtml = `<p style="color:var(--text-sub); font-size:14px; font-weight:600;">회장 승인 완료 · 부회장 승인 대기중</p>`;
                }
            } else if (state.currentUserRole === 'manager') {
                if(docStatus === '임시저장') {
                    actionHtml = `
                        <button onclick="editRejectedApproval('${id}')" style="${BTN_SEC}">이어서 작성</button>
                        <button onclick="updateApprovalStatus('${id}', '대기')" style="${BTN_PRI}">즉시 상신</button>
                        <button onclick="deleteApproval('${id}')" style="${BTN_DEL}">삭제</button>
                    `;
                } else if (docStatus === '대기') {
                    let statusText = '';
                    if(vpStatus === '승인' && presStatus === '대기') statusText = '회장 결재 대기중';
                    else if(vpStatus === '대기' && presStatus === '승인') statusText = '부회장 결재 대기중';
                    else statusText = '결재 대기중';
                    actionHtml = `
                        <div style="display:flex; align-items:center; gap:12px; justify-content:center;">
                            <span style="background:#F1F5F9; color:#64748B; padding:10px 18px; border-radius:10px; font-weight:700; font-size:13px;">${statusText}</span>
                            <button onclick="deleteApproval('${id}')" style="${BTN_DEL}">상신 취소</button>
                        </div>
                    `;
                } else if (docStatus === '반려') {
                    actionHtml = `
                        <button onclick="editRejectedApproval('${id}')" style="${BTN_SEC}">수정 후 재기안</button>
                        <button onclick="deleteApproval('${id}')" style="${BTN_DEL}">삭제</button>
                    `;
                } else if (vpStatus === '승인' && presStatus === '승인') {
                    actionHtml = `
                        <button onclick="editRejectedApproval('${id}')" style="${BTN_SEC}">문서 수정</button>
                        <button onclick="printApproval()" style="${BTN_SEC}">인쇄 / PDF 저장</button>
                        <button onclick="deleteApproval('${id}')" style="${BTN_DEL}">삭제</button>
                    `;
                }
            }

            document.getElementById('approvalActionArea').innerHTML = actionHtml;
            document.getElementById('approvalViewArea').style.display = 'block';
            document.getElementById('approvalViewArea').scrollIntoView({ behavior: 'smooth' });
        }
    }
}

function deleteApproval(id) {
    uiConfirm('해당 문서를 삭제하시겠습니까?', async () => {
        showLoading('삭제 중...');
        try {
            await db.collection("approvals").doc(id).delete();
            document.getElementById('approvalViewArea').style.display = 'none';
        } catch (err) { uiAlert('오류 발생: ' + err.message); } finally { hideLoading(); }
    });
}

// 승인된 기안서 첨부사진 수정
state.editingApprovalId = null;

function editApprovalPhotos(id) {
    state.editingApprovalId = id;
    const data = state.approvalsData.find(a => a.id === id);
    if(!data) return;
    
    state.currentDocPhotos = (data.rawData && data.rawData.docPhotos) ? [...data.rawData.docPhotos] : [];
    
    document.getElementById('uiModalMsg').innerHTML = `
        <div style="position:relative;">
            <button onclick="closeModal()" style="position:absolute; top:-10px; right:-10px; background:var(--bg); border:none; width:32px; height:32px; border-radius:50%; cursor:pointer; font-size:18px; color:var(--text-sub);">✕</button>
            <div style="text-align:left; padding-top:10px;">
                <label style="font-size:16px; font-weight:bold; color:var(--text-main); margin-bottom:12px; display:block;">📷 첨부사진 수정</label>
                <p style="font-size:13px; color:var(--text-sub); margin-bottom:15px;">사진을 추가하거나 삭제할 수 있습니다. (결재 상태 유지)</p>
                <div id="editPhotoPreview" style="display:flex; flex-wrap:wrap; gap:8px; margin-bottom:15px;"></div>
                <input type="file" id="editPhotoInput" accept="image/*,application/pdf" multiple onchange="addEditPhotos(this)" style="display:none;">
                <button onclick="document.getElementById('editPhotoInput').click()" style="width:100%; padding:14px; background:var(--primary-light); color:var(--primary); border:none; border-radius:10px; cursor:pointer; font-weight:bold;">+ 사진 추가</button>
            </div>
        </div>
    `;
    document.getElementById('modalCancel').style.display = 'none';
    document.getElementById('modalConfirm').textContent = '저장';
    document.getElementById('modalConfirm').onclick = () => { saveApprovalPhotos(); };
    document.getElementById('uiModal').style.display = 'flex';
    renderEditPhotos();
}

function renderEditPhotos() {
    const container = document.getElementById('editPhotoPreview');
    if(!container) return;
    container.innerHTML = '';
    state.currentDocPhotos.forEach((src, idx) => {
        container.innerHTML += `
            <div style="position:relative; width:80px; height:80px;">
                <img src="${src}" style="width:80px; height:80px; object-fit:cover; border-radius:8px; border:1px solid var(--border);">
                <button onclick="removeEditPhoto(${idx})" style="position:absolute; top:-8px; right:-8px; background:var(--danger); color:white; border:none; width:22px; height:22px; border-radius:50%; cursor:pointer; font-size:12px;">✕</button>
            </div>
        `;
    });
    if(state.currentDocPhotos.length === 0) {
        container.innerHTML = '<p style="color:var(--text-sub); font-size:13px;">첨부된 사진이 없습니다.</p>';
    }
}

function removeEditPhoto(idx) {
    state.currentDocPhotos.splice(idx, 1);
    renderEditPhotos();
}

async function addEditPhotos(input) {
    if (!input.files || input.files.length === 0) return;
    showLoading('사진 처리 중...');
    
    for (let file of Array.from(input.files)) {
        if (file.type.startsWith('image/')) {
            await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onload = function(e) {
                    const img = new Image();
                    img.onload = function() {
                        const canvas = document.createElement('canvas');
                        const MAX_WIDTH = 800;
                        let width = img.width, height = img.height;
                        if (width > MAX_WIDTH) { height = Math.round((height * MAX_WIDTH) / width); width = MAX_WIDTH; }
                        canvas.width = width; canvas.height = height;
                        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
                        state.currentDocPhotos.push(compressImage(canvas, 150));
                        resolve();
                    };
                    img.src = e.target.result;
                };
                reader.readAsDataURL(file);
            });
        }
    }
    
    input.value = '';
    hideLoading();
    renderEditPhotos();
}

async function saveApprovalPhotos() {
    if(!state.editingApprovalId) return;
    showLoading('저장 중...');
    
    try {
        const data = state.approvalsData.find(a => a.id === state.editingApprovalId);
        if(!data) throw new Error('문서를 찾을 수 없습니다.');
        
        // rawData 업데이트
        const newRawData = { ...data.rawData, docPhotos: state.currentDocPhotos };
        
        // HTML에서 첨부 증빙 자료 부분 업데이트
        let newHtml = data.html;
        
        // 기존 첨부 증빙 자료 섹션 제거 (있으면)
        const attachStartIdx = newHtml.indexOf('<div style="width: 100%; max-width: 210mm; margin: 0 auto; padding: 20px 0;');
        if(attachStartIdx > -1) {
            newHtml = newHtml.substring(0, attachStartIdx);
        }
        
        // 새 첨부 증빙 자료 추가
        if(state.currentDocPhotos.length > 0) {
            let attachHtml = `<div style="width: 100%; max-width: 210mm; margin: 0 auto; padding: 20px 0; font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; page-break-before: always; page-break-inside: avoid;">
                <p style="font-weight:bold; font-size:18px; text-align:left; margin-top: 0; margin-bottom: 20px;">※ 첨부 증빙 자료</p>
                <div style="display:flex; flex-direction:column; gap:15px; align-items:center;">`;
            state.currentDocPhotos.forEach(src => {
                attachHtml += `<img src="${src}" style="width: 100%; max-width: 750px; max-height: 230mm; object-fit: contain; border: 1px solid #ccc; border-radius: 4px; page-break-inside: avoid;">`;
            });
            attachHtml += `</div></div>`;
            newHtml += attachHtml;
        }
        
        await db.collection("approvals").doc(state.editingApprovalId).update({
            html: newHtml,
            rawData: newRawData
        });
        
        closeModal();
        uiToast('첨부사진이 수정되었습니다.');
        state.editingApprovalId = null;
    } catch(err) {
        uiAlert('오류 발생: ' + err.message);
    } finally {
        hideLoading();
    }
}

// 기안서 인쇄
function printApproval() {
    const content = document.getElementById('approvalDocContent').innerHTML;
    const printWindow = window.open('', '_blank');
    printWindow.document.write(`
        <html>
        <head>
            <title>기안서 인쇄</title>
            <style>
                @page { size: A4; margin: 10mm; }
                body { margin: 0; padding: 0; font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; }
                @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
            </style>
        </head>
        <body>${content}</body>
        </html>
    `);
    printWindow.document.close();
    printWindow.onload = function() { printWindow.print(); };
}

function loadDraftDoc(id) {
    const data = state.approvalsData.find(a => a.id === id);
    if(!data || !data.rawData) return;
    
    const r = data.rawData;
    
    document.getElementById('docDraftDate').value = r.docDraftDate || '';
    document.getElementById('docDrafter').value = r.docDrafter || '';
    document.getElementById('docExecuteDate').value = r.docExecuteDate || '';
    document.getElementById('docNo').value = r.docNo || '';
    document.getElementById('docTitle').value = r.docTitle || '';
    document.getElementById('docPurpose').value = r.docPurpose || '';
    document.getElementById('docRetention').value = r.docRetention || '5년';
    document.getElementById('docAttach').value = r.docAttach || '';
    
    restoreDocItems(r.docItems);
    restoreDocTable(r.docTableRows);
    
    state.currentDocPhotos = r.docPhotos || [];
    renderPhotos('doc');
    
    changeTab('tab4', document.querySelector('.nav-item[data-tab="tab4"]'));
    
    uiConfirm('기존 임시저장 문서를 불러왔습니다. 기존 임시저장본을 삭제할까요?', async () => {
        await db.collection("approvals").doc(id).delete();
    });
}

function editRejectedApproval(id) {
    const doc = state.approvalsData.find(a => a.id === id);
    if(!doc || !doc.rawData) return uiAlert('구버전 결재 문서는 수정 데이터를 지원하지 않습니다. 삭제 후 새로 작성해 주십시오.');

    // 최종 승인된 문서인지 확인
    const isApproved = doc.vpStatus === '승인' && doc.presStatus === '승인';
    
    if(isApproved) {
        // 최종 승인된 문서: 재결재 없이 수정만
        uiConfirm('승인된 문서를 수정하시겠습니까?<br><br><span style="color:var(--text-sub); font-size:14px;">※ 결재 상태는 유지되며, 내용만 수정됩니다.</span>', async () => {
            showLoading('데이터 불러오는 중...');
            try {
                // 수정할 문서 ID 저장
                window.editingApprovedDocId = id;
                
                if(doc.rawData.type === 'doc') {
                    document.getElementById('docDraftDate').value = doc.rawData.docDraftDate || '';
                    document.getElementById('docDrafter').value = doc.rawData.docDrafter || '관리소장';
                    document.getElementById('docExecuteDate').value = doc.rawData.docExecuteDate || '';
                    document.getElementById('docNo').value = doc.rawData.docNo || '';
                    document.getElementById('docTitle').value = doc.rawData.docTitle || '';
                    document.getElementById('docPurpose').value = doc.rawData.docPurpose || '';
                    document.getElementById('docRetention').value = doc.rawData.docRetention || '5년';
                    document.getElementById('docAttach').value = doc.rawData.docAttach || '';
                    restoreDocItems(doc.rawData.docItems);
                    restoreDocTable(doc.rawData.docTableRows);
                    
                    state.currentDocPhotos = doc.rawData.docPhotos || [];
                    renderPhotos('doc');
                    changeTab('tab4', document.querySelector('.nav-item[data-tab="tab4"]'));
                } else if(doc.type === 'expense' || doc.rawData.expTitle) {
                    // 지출품의서 복원
                    document.getElementById('expDate').value = doc.rawData.expDate || '';
                    document.getElementById('expTitle').value = doc.rawData.expTitle || '';
                    document.getElementById('expNote').value = doc.rawData.expNote || '';
                    state.currentExpPhotos = doc.rawData.expPhotos || [];
                    renderExpPhotos();
                    changeTab('tab8', document.querySelector('.nav-item[data-tab="tab8"]'));
                }
                
                document.getElementById('approvalViewArea').style.display = 'none';
                uiAlert('데이터를 불러왔습니다. 수정 후 [문서 화면 렌더링] → [승인 문서 업데이트] 버튼을 눌러주세요.');
            } catch(e) { uiAlert('오류 발생: ' + e.message); } finally { hideLoading(); }
        });
    } else {
        // 기존 로직: 반려/임시저장 문서 수정
        uiConfirm('문서를 수정하시겠습니까?<br><br><span style="color:var(--danger); font-size:14px;">※ 기존 문서는 삭제되며, 작성 폼으로 데이터를 불러옵니다.</span>', async () => {
            showLoading('데이터 불러오는 중...');
            try {
                await db.collection("approvals").doc(id).delete();
                
                if(doc.rawData.type === 'doc') {
                    document.getElementById('docDraftDate').value = doc.rawData.docDraftDate || '';
                    document.getElementById('docDrafter').value = doc.rawData.docDrafter || '관리소장';
                    document.getElementById('docExecuteDate').value = doc.rawData.docExecuteDate || '';
                    document.getElementById('docNo').value = doc.rawData.docNo || '';
                    document.getElementById('docTitle').value = doc.rawData.docTitle || '';
                    document.getElementById('docPurpose').value = doc.rawData.docPurpose || '';
                    document.getElementById('docRetention').value = doc.rawData.docRetention || '5년';
                    document.getElementById('docAttach').value = doc.rawData.docAttach || '';
                    restoreDocItems(doc.rawData.docItems);
                    restoreDocTable(doc.rawData.docTableRows);
                    
                    state.currentDocPhotos = doc.rawData.docPhotos || [];
                    renderPhotos('doc');
                    changeTab('tab4', document.querySelector('.nav-item[data-tab="tab4"]'));
                } else if(doc.type === 'expense' || doc.rawData.expTitle) {
                    // 지출품의서 복원
                    document.getElementById('expDate').value = doc.rawData.expDate || '';
                    document.getElementById('expTitle').value = doc.rawData.expTitle || '';
                    document.getElementById('expNote').value = doc.rawData.expNote || '';
                    state.currentExpPhotos = doc.rawData.expPhotos || [];
                    renderExpPhotos();
                    changeTab('tab8', document.querySelector('.nav-item[data-tab="tab8"]'));
                }
                
                document.getElementById('approvalViewArea').style.display = 'none';
                uiAlert('데이터를 성공적으로 불러왔습니다. 내용을 변경한 뒤 문서 화면 렌더링 후 다시 상신해 주십시오.');
            } catch(e) { uiAlert('오류 발생: ' + e.message); } finally { hideLoading(); }
        });
    }
}

function updateApprovalStatus(id, actionType) {
    uiConfirm(`이 문서를 [${actionType}] 처리하시겠습니까?`, async () => {
        showLoading('처리 중...');
        try {
            const docRef = db.collection("approvals").doc(id);
            
            // 트랜잭션으로 동시 결재 충돌 방지
            await db.runTransaction(async (transaction) => {
                const docSnap = await transaction.get(docRef);
                if (!docSnap.exists) throw new Error('문서가 존재하지 않습니다.');
                
                const data = docSnap.data();
                let updateObj = {};
                
                if (actionType === '반려') {
                    updateObj.status = '반려'; 
                    if (state.currentUserRole === 'vp') updateObj.vpStatus = '반려';
                    if (state.currentUserRole === 'president') updateObj.presStatus = '반려';
                } else if (actionType === '승인') {
                    if (state.currentUserRole === 'vp') {
                        updateObj.vpStatus = '승인';
                        if (data.presStatus === '승인') updateObj.status = '승인';
                    }
                    if (state.currentUserRole === 'president') {
                        updateObj.presStatus = '승인';
                        if (data.vpStatus === '승인') updateObj.status = '승인';
                    }
                } else if (actionType === '대기') {
                    updateObj.status = '대기';
                }
                
                transaction.update(docRef, updateObj);
            });
            
            uiToast('결재가 정상 처리되었습니다.');
            document.getElementById('approvalViewArea').style.display = 'none';
        } catch(e) { uiAlert('오류 발생: ' + e.message); } finally { hideLoading(); }
    });
}

export { loadApprovals, viewApproval, deleteApproval, editApprovalPhotos, renderEditPhotos, removeEditPhoto, addEditPhotos, saveApprovalPhotos, printApproval, loadDraftDoc, editRejectedApproval, updateApprovalStatus };
