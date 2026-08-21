import { state } from '../store.js';
import { db, auth, storage, aptStorageRef } from '../api/firebase.js';
import { escHtml, html, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { geminiText } from '../api/gemini.js';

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
    else if(type === 'today') targetArray = state.currentTodayPhotos;
    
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
        uiAlert(`첨부 사진 용량이 ${totalSize}KB입니다.\n저장 시 오류가 발생할 수 있으니 사진을 줄여주세요.`);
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
    else if(type === 'today') arr = state.currentTodayPhotos;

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
    if(type === 'today') return state.currentTodayPhotos;
    return null;
}

// ── 순서 변경: 포인터 기반(마우스·터치 공용) ──────────────────
// 기존 HTML5 draggable은 터치에서 dragstart 자체가 안 뜬다 — 폰에서는 순서 변경이
// 아예 불가능했다(실사용자 지적 2026-08-07). Pointer Events는 마우스·터치·펜이 한 경로다.
// 문서(document)에 move/up을 걸어 두는 이유: 재정렬하면 renderPhotos가 DOM을 새로 그려
// 타일 자신에 건 리스너가 사라지기 때문. 모듈 상태로 인덱스를 이어 간다.
let _drag = null;   // {type, idx, x, y, moving, raf, lastY}
const DRAG_START_PX = 8;    // 이만큼 움직여야 '끌기' — 그 전엔 탭(사진 크게 보기)
const EDGE_PX = 70;         // 화면 위/아래 이 안으로 들어오면 자동 스크롤
const EDGE_SPEED = 14;

function dragTiles(type) {
    return [...document.querySelectorAll('.photo-wrap')].filter(w => w.dataset.kind === type);
}

// 실제로 스크롤되는 조상을 찾는다. 이 앱은 window가 아니라 .main-content가 스크롤 주체라
// window.scrollBy를 부르면 아무 일도 안 일어난다(2026-08-07 실측).
function scrollParentOf(el) {
    for (let p = el && el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowY;
        if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight + 4) return p;
    }
    return null;   // null = window
}

// 끌고 있는 동안 화면 끝에 닿으면 스크롤 — 손가락이 멈춰 있어도 굴러가야 하므로 rAF 루프.
// "사진이 화면 밖에 있어서 못 옮긴다"가 실사용자 요청의 본체다.
function edgeScrollLoop() {
    if (!_drag || !_drag.moving) return;
    const box = _drag.scroller;
    const top = box ? box.getBoundingClientRect().top : 0;
    const bottom = box ? box.getBoundingClientRect().bottom : window.innerHeight;
    const y = _drag.lastY;
    if (y < top + EDGE_PX) (box || window).scrollBy(0, -EDGE_SPEED);
    else if (y > bottom - EDGE_PX) (box || window).scrollBy(0, EDGE_SPEED);
    _drag.raf = requestAnimationFrame(edgeScrollLoop);
}

function onDragMove(e) {
    if (!_drag) return;
    _drag.lastY = e.clientY;
    if (!_drag.moving) {
        if (Math.abs(e.clientX - _drag.x) < DRAG_START_PX && Math.abs(e.clientY - _drag.y) < DRAG_START_PX) return;
        _drag.moving = true;
        document.body.style.userSelect = 'none';
        const t0 = dragTiles(_drag.type)[_drag.idx];
        if (t0) t0.classList.add('dragging');
        _drag.raf = requestAnimationFrame(edgeScrollLoop);
    }
    e.preventDefault();   // 터치 스크롤이 끌기를 가로채지 않게
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const tile = under && under.closest ? under.closest('.photo-wrap') : null;
    if (!tile || tile.dataset.kind !== _drag.type) return;
    const to = Number(tile.dataset.idx);
    if (Number.isNaN(to) || to === _drag.idx) return;
    const a = getPhotoArr(_drag.type);
    if (!a) return;
    const [moved] = a.splice(_drag.idx, 1);
    a.splice(to, 0, moved);
    _drag.idx = to;
    renderPhotos(_drag.type);          // 다시 그려도 문서에 건 리스너라 끌기가 안 끊긴다
    const t2 = dragTiles(_drag.type)[to];
    if (t2) t2.style.opacity = '0.45';
}

function onDragEnd() {
    if (!_drag) return;
    const wasMoving = _drag.moving;
    if (_drag.raf) cancelAnimationFrame(_drag.raf);
    document.removeEventListener('pointermove', onDragMove);
    document.removeEventListener('pointerup', onDragEnd);
    document.removeEventListener('pointercancel', onDragEnd);
    document.body.style.userSelect = '';
    dragTiles(_drag.type).forEach(w => { w.style.opacity = ''; w.classList.remove('dragging'); });
    _drag = null;
    // 끌기 직후의 click 한 번만 삼킨다 — 안 그러면 손을 떼는 순간 사진 크게 보기가 열린다
    if (wasMoving) document.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); }, { capture: true, once: true });
}

function renderPhotos(type) {
    let container, arr;
    if(type === 'work') { container = document.getElementById('workPreview'); arr = state.currentWorkPhotos; }
    else if(type === 'complaint') { container = document.getElementById('complaintPreview'); arr = state.currentComplaintPhotos; }
    else if(type === 'doc') { container = document.getElementById('docPreviewPhotos'); arr = state.currentDocPhotos; }
    else if(type === 'meet') { container = document.getElementById('meetPreviewPhotos'); arr = state.currentMeetPhotos; }
    else if(type === 'today') { container = document.getElementById('todayPhotoPreview'); arr = state.currentTodayPhotos; }
    if(!container) return;

    container.innerHTML = '';
    arr.forEach((src, idx) => {
        const wrap = document.createElement('div');
        wrap.className = 'photo-wrap';
        wrap.dataset.kind = type;       // elementFromPoint로 끌어놓을 자리를 찾을 때 쓴다
        wrap.dataset.idx = idx;
        // 번호는 늘 보인다 — '순서'가 이 타일들의 요점인데, 예전엔 ◀▶ 버튼만 있고
        // 지금 몇 번째인지는 어디에도 없었다. 화살표를 누르기 전에 순서가 먼저 보여야 한다.
        wrap.innerHTML = html`
            <img src="${src}" data-action="openImageViewer" draggable="false">
            <span class="photo-no">${idx + 1}</span>
            <button class="photo-remove" data-action="removePhoto" data-kind="${type}" data-idx="${idx}" title="사진 빼기">✕</button>
            <span class="photo-hint">끌어서 순서 바꾸기</span>
        `;
        // 순서 변경은 '끌기' 하나다. ◀▶ 버튼은 2026-08-21 제거 —
        // 한 칸씩 눌러 옮기는 건 사진이 서너 장만 돼도 못 할 짓이고, 버튼이 늘 떠 있어서
        // 정작 끌 수 있다는 신호를 가렸다("방향키 하나하나 누르고 있어야 하는 건 에바").
        // 끌기는 포인터 이벤트라 마우스·터치가 한 경로다(movePhoto 함수는 남겨 둔다 — 되돌릴 때 쓴다).
        wrap.addEventListener('pointerdown', (e) => {
            if (e.button !== undefined && e.button !== 0) return;           // 오른쪽 클릭 제외
            if (e.target.closest('button')) return;                          // ✕ 는 원래 동작
            _drag = { type, idx: Number(wrap.dataset.idx), x: e.clientX, y: e.clientY, lastY: e.clientY, moving: false, raf: 0, scroller: scrollParentOf(wrap) };
            document.addEventListener('pointermove', onDragMove, { passive: false });
            document.addEventListener('pointerup', onDragEnd);
            document.addEventListener('pointercancel', onDragEnd);
        });
        container.appendChild(wrap);
    });
}

function removePhoto(type, idx) {
    if(type === 'work') { state.currentWorkPhotos.splice(idx, 1); renderPhotos('work'); }
    else if(type === 'complaint') { state.currentComplaintPhotos.splice(idx, 1); renderPhotos('complaint'); }
    else if(type === 'doc') { state.currentDocPhotos.splice(idx, 1); renderPhotos('doc'); }
    else if(type === 'meet') { state.currentMeetPhotos.splice(idx, 1); renderPhotos('meet'); }
    else if(type === 'today') { state.currentTodayPhotos.splice(idx, 1); renderPhotos('today'); }
}

function clearPhotos(type) {
    if(type === 'work') { state.currentWorkPhotos = []; renderPhotos('work'); }
    else if(type === 'complaint') { state.currentComplaintPhotos = []; renderPhotos('complaint'); }
    else if(type === 'doc') { state.currentDocPhotos = []; renderPhotos('doc'); }
    else if(type === 'meet') { state.currentMeetPhotos = []; renderPhotos('meet'); }
    else if(type === 'today') { state.currentTodayPhotos = []; renderPhotos('today'); }
}

// ── 사진에서 읽어오기 (견적서·영수증) ─────────────────────────
// ★버튼을 눌렀을 때만 부른다. 사진을 붙이는 것만으로는 전송하지 않는다 —
//   개인정보 처리방침에 그렇게 적어 두었고, 견적서에는 거래처 대표자 성명·연락처·
//   계좌번호가 함께 찍혀 있을 수 있다.
// ★결과는 '채워 넣기'까지다. 저장은 소장이 확인한 뒤에 한다(금액이 틀리면 손으로 치는 것만 못하다).
// ponytail: 방금 붙인 사진(data: URL)만 읽는다. 이미 저장돼 http URL이 된 사진은
//   Storage CORS에 기대야 해서 다루지 않는다 — 필요해지면 그때 붙일 것.
const READ_PROMPT = `이 이미지는 건물 관리소장이 받은 견적서·영수증 사진이다.
아래 JSON만 출력하라. 못 읽은 항목은 빈 문자열로 둔다. 추측해서 채우지 마라.
{"vendor":"업체명","title":"공사·품목명","amount":"숫자만(쉼표 없이)","date":"YYYY-MM-DD","note":"그 밖에 적힌 참고 한 줄"}`;

async function readQuoteFromPhoto(dataUrl) {
    if (!dataUrl || !dataUrl.startsWith('data:image/')) {
        throw new Error('방금 붙이신 사진에서만 읽을 수 있어요. 사진을 다시 붙여 주세요.');
    }
    const [head, b64] = dataUrl.split(',');
    const mimeType = (head.match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
    // temperature 0 · json — 같은 사진이면 같은 답이 나오게(금액이 흔들리면 안 된다)
    const raw = await geminiText({ prompt: READ_PROMPT, temperature: 0, json: true,
                                   image: { mimeType, data: b64 } });
    let d = {};
    try { d = JSON.parse(raw); } catch { throw new Error('사진을 읽지 못했어요. 다시 시도해 주세요.'); }
    if (Array.isArray(d)) d = d[0] || {};
    const s = (v) => String(v ?? '').trim();
    return {
        vendor: s(d.vendor), title: s(d.title),
        amount: s(d.amount).replace(/[^0-9]/g, ''),   // 쉼표·'원'이 남아 와도 숫자만
        date: s(d.date), note: s(d.note),
    };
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

export { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, movePhoto, renderPhotos, removePhoto, clearPhotos, readQuoteFromPhoto };
