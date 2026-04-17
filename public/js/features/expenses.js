import { state } from '../store.js';
import { db, auth, storage } from '../api/firebase.js';
import { escHtml, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, movePhoto, renderPhotos, removePhoto, clearPhotos } from './photos.js';

// ============================================
// 지출품의서
// ============================================
state.currentExpPhotos = [];

async function addExpPhotos(input) {
    if (!input.files || input.files.length === 0) return;
    showLoading('파일 처리 중...');
    
    for (let file of Array.from(input.files)) {
        if (file.type === 'application/pdf') {
            // PDF를 이미지로 변환
            const arrayBuffer = await file.arrayBuffer();
            const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
            for (let i = 1; i <= pdf.numPages; i++) {
                const page = await pdf.getPage(i);
                const scale = 2;
                const viewport = page.getViewport({ scale });
                const canvas = document.createElement('canvas');
                canvas.width = viewport.width;
                canvas.height = viewport.height;
                await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
                state.currentExpPhotos.push(compressImage(canvas, 200));
            }
        } else if (file.type.startsWith('image/')) {
            await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onload = function(e) {
                    const img = new Image();
                    img.onload = function() {
                        const canvas = document.createElement('canvas');
                        const MAX_WIDTH = 1200;
                        let width = img.width, height = img.height;
                        if (width > MAX_WIDTH) { height = Math.round((height * MAX_WIDTH) / width); width = MAX_WIDTH; }
                        canvas.width = width; canvas.height = height;
                        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
                        state.currentExpPhotos.push(compressImage(canvas, 200));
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
    renderExpPhotos();
}

function renderExpPhotos() {
    const container = document.getElementById('expPhotoPreview');
    container.innerHTML = '';
    state.currentExpPhotos.forEach((src, idx) => {
        container.innerHTML += `
            <div style="position:relative; width:100px; height:100px;">
                <img src="${escHtml(src)}" style="width:100px; height:100px; object-fit:cover; border-radius:8px; border:1px solid var(--border); cursor:pointer;" onclick="openImageViewer(this.src)">
                <button onclick="removeExpPhoto(${idx})" style="position:absolute; top:-8px; right:-8px; background:var(--danger); color:white; border:none; width:24px; height:24px; border-radius:50%; cursor:pointer; font-size:14px;">✕</button>
            </div>
        `;
    });
    
    // 용량 표시
    const totalSize = state.currentExpPhotos.reduce((sum, src) => sum + src.length, 0);
    const sizeKB = Math.round(totalSize * 0.75 / 1024);
    document.getElementById('expPhotoSize').textContent = `총 용량: 약 ${sizeKB}KB`;
}

function removeExpPhoto(idx) {
    state.currentExpPhotos.splice(idx, 1);
    renderExpPhotos();
}

function previewExpDoc() {
    const expDate = document.getElementById('expDate').value;
    const expTitle = document.getElementById('expTitle').value;
    const expNote = document.getElementById('expNote').value;
    
    if(!expDate) return uiAlert('품의 일자를 입력해주세요.');
    if(!expTitle) return uiAlert('제목을 입력해주세요.');
    if(state.currentExpPhotos.length === 0) return uiAlert('지출품의서 파일을 첨부해주세요.');
    
    const formattedDate = expDate.replace(/-/g, '.');
    const safeTitle = escHtml(expTitle);
    const safeNote = escHtml(expNote).replace(/\n/g, '<br>');
    
    let html = `
        <div style="font-family:'Malgun Gothic','맑은 고딕',sans-serif; padding:20px;">
            <h2 style="text-align:center; margin-bottom:30px; font-size:24px;">💰 지출품의서</h2>
            <table style="width:100%; border-collapse:collapse; margin-bottom:20px;">
                <tr>
                    <td style="border:1px solid #ddd; padding:12px; background:#f5f5f5; width:100px; font-weight:bold;">품의일자</td>
                    <td style="border:1px solid #ddd; padding:12px;">${formattedDate}</td>
                </tr>
                <tr>
                    <td style="border:1px solid #ddd; padding:12px; background:#f5f5f5; font-weight:bold;">제목</td>
                    <td style="border:1px solid #ddd; padding:12px;">${safeTitle}</td>
                </tr>
                ${expNote ? `<tr>
                    <td style="border:1px solid #ddd; padding:12px; background:#f5f5f5; font-weight:bold;">비고</td>
                    <td style="border:1px solid #ddd; padding:12px;">${safeNote}</td>
                </tr>` : ''}
            </table>
            <p style="font-weight:bold; margin-bottom:15px;">📎 첨부 파일</p>
            <div style="display:flex; flex-direction:column; gap:15px; align-items:center;">
    `;
    
    state.currentExpPhotos.forEach(src => {
        html += `<img src="${src}" style="max-width:100%; border:1px solid #ddd; border-radius:8px;">`;
    });
    
    html += `
            </div>
            <p style="text-align:right; margin-top:30px; font-weight:bold;">한빛프라자 관리사무소</p>
        </div>
    `;
    
    document.getElementById('expPreviewArea').innerHTML = html;
    document.getElementById('expPreviewArea').style.display = 'block';
    document.getElementById('expActionBtns').style.display = 'flex';
}

async function submitExpDoc(status) {
    const expDate = document.getElementById('expDate').value;
    const expTitle = document.getElementById('expTitle').value;
    const expNote = document.getElementById('expNote').value;
    const previewHtml = document.getElementById('expPreviewArea').innerHTML;
    
    if(!previewHtml) return uiAlert('먼저 미리보기를 확인해주세요.');
    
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
        
        showLoading(status === '임시저장' ? '임시 저장 중...' : '결재 상신 중...');
        
        await db.collection("approvals").add({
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
                expPhotos: expPhotoUrls
            }
        });
        
        // 폼 초기화
        document.getElementById('expDate').value = '';
        document.getElementById('expTitle').value = '';
        document.getElementById('expNote').value = '';
        state.currentExpPhotos = [];
        renderExpPhotos();
        document.getElementById('expPreviewArea').style.display = 'none';
        document.getElementById('expActionBtns').style.display = 'none';
        
        uiAlert(status === '임시저장' ? '임시 저장되었습니다.' : '결재 상신이 완료되었습니다.');
    } catch(err) {
        uiAlert('오류 발생: ' + err.message);
    } finally {
        hideLoading();
    }
}

export { addExpPhotos, renderExpPhotos, removeExpPhoto, previewExpDoc, submitExpDoc };
