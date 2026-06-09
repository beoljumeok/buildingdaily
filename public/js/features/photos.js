import { state } from '../store.js';
import { db, auth, storage, aptStorageRef } from '../api/firebase.js';
import { escHtml, html, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';

// ============================================
// 사진 관련
// ============================================

// 이미지를 적정 용량으로 압축하는 함수
function compressImage(canvas, maxSizeKB = 150) {
    let quality = 0.7;
    let dataUrl = canvas.toDataURL('image/jpeg', quality);
    
    // 용량이 클 경우 품질을 낮춰가며 재압축
    while (dataUrl.length > maxSizeKB * 1024 * 1.37 && quality > 0.3) {
        quality -= 0.1;
        dataUrl = canvas.toDataURL('image/jpeg', quality);
    }
    
    return dataUrl;
}

// Base64를 Blob으로 변환
function base64ToBlob(base64) {
    const parts = base64.split(';base64,');
    const contentType = parts[0].split(':')[1];
    const raw = window.atob(parts[1]);
    const rawLength = raw.length;
    const uInt8Array = new Uint8Array(rawLength);
    for (let i = 0; i < rawLength; ++i) {
        uInt8Array[i] = raw.charCodeAt(i);
    }
    return new Blob([uInt8Array], { type: contentType });
}

// Storage에 사진 업로드 (Base64 배열 → URL 배열 반환)
async function uploadPhotosToStorage(photosArray, folder) {
    if (!photosArray || photosArray.length === 0) return [];
    
    const urls = [];
    const timestamp = Date.now();
    
    for (let i = 0; i < photosArray.length; i++) {
        const base64 = photosArray[i];
        
        // 이미 URL인 경우 그대로 사용
        if (base64.startsWith('http')) {
            urls.push(base64);
            continue;
        }
        
        const blob = base64ToBlob(base64);
        const fileName = `${folder}/${timestamp}_${i}.jpg`;
        const ref = aptStorageRef(fileName);
        
        await ref.put(blob);
        const url = await ref.getDownloadURL();
        urls.push(url);
    }
    
    return urls;
}

// 총 사진 용량 계산 (KB)
function getTotalPhotoSize(photosArray) {
    let total = 0;
    photosArray.forEach(p => {
        // URL인 경우 무시
        if (p.startsWith('http')) return;
        // Base64 문자열 길이를 바이트로 변환 (약 0.73배)
        total += (p.length * 0.73) / 1024;
    });
    return Math.round(total);
}

async function addPhotos(input, type) {
    if (!input.files || input.files.length === 0) return;
    showLoading('파일 변환 및 압축 중...');
    let filesArr = Array.from(input.files);
    
    let targetArray;
    if(type === 'work') targetArray = state.currentWorkPhotos;
    else if(type === 'complaint') targetArray = state.currentComplaintPhotos;
    else if(type === 'doc') targetArray = state.currentDocPhotos;
    else if(type === 'meet') targetArray = state.currentMeetPhotos;
    else if(type === 'exp') targetArray = state.currentExpPhotos;
    
    for (let file of filesArr) {
        try {
            if (file.type === 'application/pdf') {
                const arrayBuffer = await file.arrayBuffer();
                const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
                
                for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
                    const page = await pdf.getPage(pageNum);
                    const viewport = page.getViewport({ scale: 1.2 });
                    const canvas = document.createElement('canvas');
                    const ctx = canvas.getContext('2d');
                    canvas.height = viewport.height;
                    canvas.width = viewport.width;
                    
                    await page.render({ canvasContext: ctx, viewport: viewport }).promise;
                    
                    const MAX_WIDTH = 800;
                    let finalCanvas = canvas;
                    if (canvas.width > MAX_WIDTH) {
                        finalCanvas = document.createElement('canvas');
                        const ratio = MAX_WIDTH / canvas.width;
                        finalCanvas.width = MAX_WIDTH;
                        finalCanvas.height = canvas.height * ratio;
                        const fctx = finalCanvas.getContext('2d');
                        fctx.drawImage(canvas, 0, 0, finalCanvas.width, finalCanvas.height);
                    }
                    
                    const dataUrl = compressImage(finalCanvas, 150);
                    targetArray.push(dataUrl);
                }
            } else if (file.type.startsWith('image/')) {
                await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = function(e) {
                        const img = new Image();
                        img.onload = function() {
                            const canvas = document.createElement('canvas');
                            const MAX_WIDTH = 800;
                            let width = img.width;
                            let height = img.height;
                            if (width > MAX_WIDTH) { height = Math.round((height * MAX_WIDTH) / width); width = MAX_WIDTH; }
                            canvas.width = width; canvas.height = height;
                            const ctx = canvas.getContext('2d');
                            ctx.drawImage(img, 0, 0, width, height);
                            
                            const dataUrl = compressImage(canvas, 150);
                            targetArray.push(dataUrl);
                            resolve();
                        };
                        img.onerror = reject;
                        img.src = e.target.result;
                    };
                    reader.onerror = reject;
                    reader.readAsDataURL(file);
                });
            } else {
                uiAlert('이미지 또는 PDF 파일만 변환 및 첨부가 가능합니다.');
            }
        } catch (err) {
            console.error("파일 처리 에러:", err);
            uiAlert('일부 파일을 변환하는 중 오류가 발생했습니다.');
        }
    }
    
    // 용량 체크
    const totalSize = getTotalPhotoSize(targetArray);
    if (totalSize > 700) {
        uiAlert(`⚠️ 첨부 사진 용량이 ${totalSize}KB입니다.\n저장 시 오류가 발생할 수 있으니 사진을 줄여주세요.`);
    }
    
    renderPhotos(type);
    input.value = ''; 
    hideLoading();
}

function movePhoto(type, idx, dir) {
    let arr;
    if(type === 'work') arr = state.currentWorkPhotos;
    else if(type === 'complaint') arr = state.currentComplaintPhotos;
    else if(type === 'doc') arr = state.currentDocPhotos;
    else if(type === 'meet') arr = state.currentMeetPhotos;
    else if(type === 'exp') arr = state.currentExpPhotos;

    if (idx + dir < 0 || idx + dir >= arr.length) return;

    let temp = arr[idx];
    arr[idx] = arr[idx + dir];
    arr[idx + dir] = temp;

    renderPhotos(type);
}

// 타입별 사진 배열 반환 (드래그 재정렬용)
function getPhotoArr(type) {
    if(type === 'work') return state.currentWorkPhotos;
    if(type === 'complaint') return state.currentComplaintPhotos;
    if(type === 'doc') return state.currentDocPhotos;
    if(type === 'meet') return state.currentMeetPhotos;
    if(type === 'exp') return state.currentExpPhotos;
    return null;
}

// 드래그 재정렬 상태 (모듈 내부)
let _dragType = null, _dragIdx = null;

function renderPhotos(type) {
    let container, arr;
    if(type === 'work') { container = document.getElementById('workPreview'); arr = state.currentWorkPhotos; }
    else if(type === 'complaint') { container = document.getElementById('complaintPreview'); arr = state.currentComplaintPhotos; }
    else if(type === 'doc') { container = document.getElementById('docPreviewPhotos'); arr = state.currentDocPhotos; }
    else if(type === 'meet') { container = document.getElementById('meetPreviewPhotos'); arr = state.currentMeetPhotos; }
    else if(type === 'exp') { container = document.getElementById('expPreviewPhotos'); arr = state.currentExpPhotos; }
    if(!container) return;

    container.innerHTML = '';
    arr.forEach((src, idx) => {
        const wrap = document.createElement('div');
        wrap.className = 'photo-wrap';
        wrap.draggable = true;          // 끌어서 순서 변경
        wrap.style.cursor = 'grab';
        wrap.innerHTML = html`
            <img src="${src}" data-action="openImageViewer" draggable="false">
            <button class="photo-remove" data-action="removePhoto" data-kind="${type}" data-idx="${idx}">✕</button>
            <div class="photo-controls">
                <button data-action="movePhoto" data-kind="${type}" data-idx="${idx}" data-delta="-1">◀</button>
                <button data-action="movePhoto" data-kind="${type}" data-idx="${idx}" data-delta="1">▶</button>
            </div>
        `;
        // ── 드래그 앤 드롭 재정렬 (◀▶ 버튼은 그대로 유지, 터치기기 대비) ──
        wrap.addEventListener('dragstart', (e) => {
            _dragType = type; _dragIdx = idx;
            wrap.style.opacity = '0.4';
            if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        });
        wrap.addEventListener('dragend', () => {
            wrap.style.opacity = '';
            _dragType = null; _dragIdx = null;
            container.querySelectorAll('.photo-wrap').forEach(w => w.style.outline = '');
        });
        wrap.addEventListener('dragover', (e) => {
            if (_dragType !== type) return;       // 같은 영역 안에서만
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            if (_dragIdx !== idx) wrap.style.outline = '2px dashed var(--primary)';
        });
        wrap.addEventListener('dragleave', () => { wrap.style.outline = ''; });
        wrap.addEventListener('drop', (e) => {
            e.preventDefault();
            wrap.style.outline = '';
            if (_dragType !== type || _dragIdx === null || _dragIdx === idx) return;
            const a = getPhotoArr(type);
            if (!a) return;
            const [moved] = a.splice(_dragIdx, 1);
            a.splice(idx, 0, moved);
            renderPhotos(type);
        });
        container.appendChild(wrap);
    });
}

function removePhoto(type, idx) {
    if(type === 'work') { state.currentWorkPhotos.splice(idx, 1); renderPhotos('work'); }
    else if(type === 'complaint') { state.currentComplaintPhotos.splice(idx, 1); renderPhotos('complaint'); }
    else if(type === 'doc') { state.currentDocPhotos.splice(idx, 1); renderPhotos('doc'); }
    else if(type === 'meet') { state.currentMeetPhotos.splice(idx, 1); renderPhotos('meet'); }
    else if(type === 'exp') { state.currentExpPhotos.splice(idx, 1); renderPhotos('exp'); }
}

function clearPhotos(type) {
    if(type === 'work') { state.currentWorkPhotos = []; renderPhotos('work'); }
    else if(type === 'complaint') { state.currentComplaintPhotos = []; renderPhotos('complaint'); }
    else if(type === 'doc') { state.currentDocPhotos = []; renderPhotos('doc'); }
    else if(type === 'meet') { state.currentMeetPhotos = []; renderPhotos('meet'); }
    else if(type === 'exp') { state.currentExpPhotos = []; renderPhotos('exp'); }
}

async function uploadFilesToStorage(filesArray, folder) {
    if (!filesArray || filesArray.length === 0) return [];
    const timestamp = Date.now();
    const urls = [];
    for (let i = 0; i < filesArray.length; i++) {
        const file = filesArray[i];
        if (typeof file === 'string') { urls.push(file); continue; }
        const ext = file.name.split('.').pop();
        const fileName = folder + '/' + timestamp + '_' + i + '.' + ext;
        const ref = aptStorageRef(fileName);
        await ref.put(file);
        urls.push(await ref.getDownloadURL());
    }
    return urls;
}

export { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, movePhoto, renderPhotos, removePhoto, clearPhotos };
