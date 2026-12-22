import { state } from '../store.js';
import { aptStorageRef } from '../api/firebase.js';
import { html, uiAlert, showLoading, hideLoading, loadPdfLib } from '../utils/dom.js';
import { geminiText } from '../api/gemini.js';
import { withTimeout } from '../utils/date.js';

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
                await loadPdfLib();      // 쓰는 순간 받는다 (workerSrc 설정 포함)
                const arrayBuffer = await file.arrayBuffer();
                // ★isEvalSupported:false 를 빼지 말 것 — 악성 PDF 가 앱 권한으로 코드를 실행한다(CVE-2024-4367, pdf.js 4.2 미만)
                const pdf = await pdfjsLib.getDocument({ data: arrayBuffer, isEvalSupported: false }).promise;
                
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
        uiAlert(`사진 용량이 커서(${totalSize}KB) 저장이 안 될 수 있어요. 사진을 줄여 주세요.`);
    }
    
    renderPhotos(type);
    input.value = ''; 
    hideLoading();
}

// 타입별 사진 배열 반환 (드래그 재정렬용)
function getPhotoArr(type) {
    if(type === 'work') return state.currentWorkPhotos;
    if(type === 'complaint') return state.currentComplaintPhotos;
    if(type === 'doc') return state.currentDocPhotos;
    if(type === 'meet') return state.currentMeetPhotos;
    if(type === 'today') return state.currentTodayPhotos;
    if(type === 'exp') return state.currentExpPhotos;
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
    // ★따라다니는 복제본은 타일이 아니다. cloneNode 가 data-kind 를 그대로 물려받아서
    //   빼지 않으면 3장짜리 목록이 4개로 잡히고, 맨 뒤에 놓는 자리가 경계 밖으로 밀려
    //   조용히 무시된다(2026-08-28 실측: 끝으로 옮기면 순서가 안 바뀌었다).
    return [...document.querySelectorAll('.photo-wrap:not(.photo-ghost)')].filter(w => w.dataset.kind === type);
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
// 화면 밖 사진까지 옮길 수 있도록 자동 스크롤한다 — 실사용에서 화면 밖 사진을 옮길 수 없다는 불편이 있었다.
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
    // ★지출품의서(exp)는 '집어서 가져다 놓는' 방식이라 아래 공통 경로를 아예 안 탄다(2026-08-31).
    //   공통 경로는 손가락이 지나가는 즉시 배열을 밀어 다시 그리고 .dragging 강조를 붙이는데,
    //   exp 에서는 강조를 그리는 대신 **배치 자체가 놓을 자리를 알려 준다.**
    //   나머지 화면(업무일지·공문·회의록·오늘)은 기존 UX 그대로다 — 변경 범위는 exp 다.
    if (_drag.type === 'exp') { liftMove(e); return; }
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

// ── 집어서 옮기기 (exp 전용) ────────────────────────────────────────────
// ★원칙: 표시를 그리지 않는다. **배치가 곧 표시다.**
//   집으면 그 자리가 빈 칸으로 남고, 들고 이동하면 그 빈 칸이 따라 움직이며 주변이 밀린다.
//   삽입선·선택 테두리·파란 glow 를 다시 넣지 말 것 — 넣는 순간 예전 방식으로 되돌아간다.
// 배열은 여기서 절대 안 바꾼다. 바꾸는 곳은 liftDrop() 한 곳뿐이다.
const HOLD_MS = 280;      // 꾹 누르기. 8px 이동과 함께 '먼저 오는 쪽'이 끌기를 연다

// 접근성 — OS 의 '동작 줄이기'. **CSS 미디어쿼리로는 못 끈다**: 아래 전환들은 JS 가 인라인
//   style 로 박아서 !important 없는 규칙이 이기지 못한다(styles.css 의 그 블록은 그림자만 줄인다).
//   세션 중에 설정을 바꿀 수 있어 값이 아니라 함수다.
const noMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// ★끌고 있는 동안만 네이티브 롱프레스 메뉴를 막는다 — 평소 우클릭(사진 저장)은 그대로 둔다.
//   exp 는 280ms 꾹 누르기로 끌기를 여는데 모바일 브라우저는 500ms 쯤 이미지 메뉴를 띄운다.
//   그 시트가 뜨면 집어 든 사진을 놓을 수가 없다. 예전 방식(8px 이동)엔 정지 롱프레스가
//   아예 없어서 겪지 않던 문제다. iOS 는 이벤트가 아니라 콜아웃이라
//   styles.css 의 `-webkit-touch-callout: none` 과 **한 쌍**이다 — 한쪽만 두면 반쪽만 막힌다.
document.addEventListener('contextmenu', (e) => { if (_drag && _drag.ghost) e.preventDefault(); }, { capture: true });

function liftBegin(cx, cy) {
    if (!_drag || _drag.ghost) return;
    clearTimeout(_drag.hold);
    const src = dragTiles('exp')[_drag.idx];
    if (!src) return;
    _drag.moving = true;
    document.body.style.userSelect = 'none';
    if (!_drag.raf) _drag.raf = requestAnimationFrame(edgeScrollLoop);
    const r = src.getBoundingClientRect();
    // ★.main-content 의 zoom(1.13/1.25) 배율. rect 는 배율이 곱해진 값이고 transform 은
    //   배율 안쪽 값이라, 나눠 주지 않으면 FLIP 이동이 13~25% 오버슈트한다.
    _drag.zoom = (src.offsetWidth ? r.width / src.offsetWidth : 1) || 1;
    const g = src.cloneNode(true);
    g.className = 'photo-wrap photo-ghost';
    g.removeAttribute('data-kind');            // 타일 목록에 섞이지 않게
    g.style.cssText = 'position:fixed; left:0; top:0; margin:0; pointer-events:none; z-index:20000; width:'
        + r.width + 'px; height:' + r.height + 'px;';
    document.body.appendChild(g);
    _drag.ghost = g;
    _drag.gx = cx - r.left;
    _drag.gy = cy - r.top;
    _drag.ph = src;
    src.classList.add('photo-ph');             // 원래 자리 = 빈 칸(크기 유지 → 레이아웃이 안 튄다)
    liftFollow(cx, cy);
}

function liftFollow(cx, cy) {
    const g = _drag.ghost;
    if (g) g.style.transform = 'translate(' + (cx - _drag.gx) + 'px,' + (cy - _drag.gy) + 'px) scale(1.04)';
}

// FLIP — 브라우저가 재배치한 결과의 '차이'만 애니메이션한다.
//   좌우로 밀어 흉내내지 않는 이유: 사진이 두 줄로 접히면 줄 끝 → 다음 줄 첫 칸 이동이
//   가로 이동이 아니라서 그 방식은 깨진다. 배치는 브라우저에 맡기는 게 맞다.
function flipMove(mutate) {
    const tiles = dragTiles('exp');
    // 동작 줄이기 — 자리는 바꾸되 움직임은 그리지 않는다(남은 transform 도 걷는다)
    if (noMotion()) { tiles.forEach((t) => { t.style.transition = 'none'; t.style.transform = ''; }); mutate(); return; }
    const before = tiles.map((t) => t.getBoundingClientRect());   // 지금 '보이는' 위치(transform 포함)
    tiles.forEach((t) => { t.style.transition = 'none'; t.style.transform = ''; });
    mutate();
    const z = _drag.zoom || 1;
    const moved = [];
    tiles.forEach((t, k) => {
        const a = t.getBoundingClientRect();
        const dx = (before[k].left - a.left) / z;
        const dy = (before[k].top - a.top) / z;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
        t.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
        moved.push(t);
    });
    if (!moved.length) return;
    requestAnimationFrame(() => moved.forEach((t) => {
        t.style.transition = 'transform 160ms cubic-bezier(.2,.7,.3,1)';
        t.style.transform = '';
    }));
}

// 놓을 자리 판정 — 손끝이 아니라 **들고 있는 사진의 중심**이 기준이다.
//   손가락으로 대충 잡아도 의도한 자리가 나오게(모바일 우선). elementFromPoint 는
//   타일 사이 간격에 빠지면 null 이라 안 쓴다.
function liftHover() {
    const ph = _drag.ph, g = _drag.ghost;
    if (!ph || !g) return;
    const tiles = dragTiles('exp');
    if (tiles.length < 2) return;
    const gr = g.getBoundingClientRect();
    const px = gr.left + gr.width / 2, py = gr.top + gr.height / 2;
    let best = null, bestD = Infinity;
    for (const t of tiles) {
        if (t === ph) continue;
        const r = t.getBoundingClientRect();
        const d = Math.hypot(px - (r.left + r.width / 2), py - (r.top + r.height / 2));
        if (d < bestD) { bestD = d; best = t; }
    }
    if (!best) return;
    const br = best.getBoundingClientRect();
    // 두 줄 배치까지 본다: 아래 줄이면 뒤, 위 줄이면 앞, 같은 줄이면 좌우 절반
    const after = py > br.bottom ? true : (py < br.top ? false : px > br.left + br.width / 2);
    const ref = after ? best.nextSibling : best;
    if (ref === ph || ph.nextSibling === ref) return;      // 이미 그 자리면 건드리지 않는다
    flipMove(() => best.parentNode.insertBefore(ph, ref));
}

function liftMove(e) {
    if (!_drag.ghost) {
        if (Math.abs(e.clientX - _drag.x) < DRAG_START_PX && Math.abs(e.clientY - _drag.y) < DRAG_START_PX) return;
        liftBegin(e.clientX, e.clientY);     // 8px 이동이 꾹 누르기보다 먼저 왔다
        if (!_drag.ghost) return;
    }
    e.preventDefault();
    liftFollow(e.clientX, e.clientY);
    liftHover();
}

// 끌던 것을 **배열은 그대로 둔 채** 접는다. 다시 그리기 직전에만 쓴다.
function liftCancel() {
    if (!_drag) return;
    if (_drag.ghost) _drag.ghost.remove();
    if (_drag.raf) cancelAnimationFrame(_drag.raf);
    clearTimeout(_drag.hold);
    document.body.style.userSelect = '';
    document.removeEventListener('pointermove', onDragMove);
    document.removeEventListener('pointerup', onDragEnd);
    document.removeEventListener('pointercancel', onDragEnd);
    _drag = null;
}

// ★배열이 바뀌는 유일한 지점. 손을 뗄 때 한 번만 돈다.
//   최종 위치는 placeholder 의 DOM 순서가 그대로 알려 준다 — 따로 계산하지 않는다.
//
// ★★상태 변경은 **동기**로 끝낸다 (2026-09-06). 예전엔 splice 와 renderPhotos 가
//   `setTimeout(finish, 190)` 안에 있었다. 그 190ms 동안 배열은 옛 순서, DOM 은 새 순서라
//   둘이 어긋난 채로 열려 있었고, 그 사이에 ✕(removePhoto)나 사진 추가가 끼어들면
//   `from`/`to` 가 이미 낡은 인덱스여서 **엉뚱한 사진이 옮겨졌다.** 새 pointerdown 이
//   들어오면 dataset.idx 까지 낡아 다른 사진을 집었다. 지출품의서 증빙은 순서가 곧
//   항목 대응이라 조용히 틀리면 알아채기 어렵다.
//   → 타이머에는 **고스트를 지우는 일만** 남긴다. 그건 상태가 아니라 그림이다.
function liftDrop() {
    const a = getPhotoArr('exp');
    const ph = _drag.ph, g = _drag.ghost, from = _drag.idx;
    const to = ph ? dragTiles('exp').indexOf(ph) : -1;
    const r = ph ? ph.getBoundingClientRect() : null;   // 다시 그리기 전에 잡아 둔다(곧 사라질 노드)
    _drag.ghost = null; _drag.ph = null;                // 아래 renderPhotos 가 liftCancel 로 새지 않게
    if (a && to >= 0 && to !== from) { const [m] = a.splice(from, 1); a.splice(to, 0, m); }
    renderPhotos('exp');                                // 배열과 DOM 이 어긋난 창을 남기지 않는다
    // 남은 건 그림뿐 — 고스트를 빈자리로 미끄러뜨린 뒤 지운다.
    if (g && r && !noMotion()) {
        g.style.transition = 'transform 180ms cubic-bezier(.2,.7,.3,1)';
        g.style.transform = 'translate(' + r.left + 'px,' + r.top + 'px) scale(1)';
        setTimeout(() => g.remove(), 190);
    } else if (g) g.remove();
}

function onDragEnd() {
    if (!_drag) return;
    const wasMoving = _drag.moving;
    if (_drag.raf) cancelAnimationFrame(_drag.raf);
    clearTimeout(_drag.hold);
    if (_drag.type === 'exp' && _drag.ghost) liftDrop();   // 배열 변경은 여기서 딱 한 번
    document.removeEventListener('pointermove', onDragMove);
    document.removeEventListener('pointerup', onDragEnd);
    document.removeEventListener('pointercancel', onDragEnd);
    document.body.style.userSelect = '';
    dragTiles(_drag.type).forEach(w => { w.style.opacity = ''; w.classList.remove('dragging'); });
    _drag = null;
    // 끌기 직후의 click 한 번만 삼킨다 — 안 그러면 손을 떼는 순간 사진 크게 보기가 열린다.
    // ★그 click 은 **안 올 때가 더 많다.** 실제로 움직여 끈 경우 pointermove 의 preventDefault 가
    //   호환 click 을 막아 아예 생기지 않는다(2026-09-10 실측: 터치·마우스 둘 다 0건). 그러면
    //   once 리스너가 살아남아 **사용자의 다음 클릭을 페이지 어디서든** 먹었다 — ✕ 가 한 번에
    //   안 먹고 '결재 올리기'가 안 눌리던 것이 이것이다(끌기와 무관한 버튼까지 먹혔다).
    //   → §4.19 와 같은 꼴이다: 빠른 경로(once)와 시간 기반 해제를 **한 쌍**으로 둔다.
    //   창은 250ms — 진짜 오는 경우 pointerup 뒤 6~9ms 에 온다(실측). 사람의 다음 탭보다 훨씬 짧다.
    //   대상도 좁힌다: 이 삼키기가 막아야 하는 건 '사진이 크게 열리는 것' 하나뿐이라, 사진 이미지
    //   위가 아니면 통과시킨다. once 라 통과시켜도 리스너는 그 클릭으로 소모된다.
    if (wasMoving) {
        const eat = (ev) => {
            if (!ev.target.closest || !ev.target.closest('.photo-wrap img')) return;
            ev.stopPropagation(); ev.preventDefault();
        };
        document.addEventListener('click', eat, { capture: true, once: true });
        setTimeout(() => document.removeEventListener('click', eat, { capture: true }), 250);
    }
}

function renderPhotos(type) {
    // ★끌고 있는 중에 다시 그리면 placeholder 노드가 통째로 사라져 _drag.ph 가 허공을 가리킨다.
    //   그러면 고스트만 body 에 남고 놓을 자리를 못 찾는다(indexOf -1). 지금 경로에서는
    //   드래그 중에 이걸 부를 일이 없지만, 나중에 exp 쪽에 렌더 호출이 하나만 늘어도 그렇게 된다.
    //   배열은 건드리지 않고 끌기만 접는다 — 사진이 사라지거나 순서가 틀어지지 않는다.
    //   ★liftDrop 은 이제 **자기가 동기로** 다시 그린다. 부르기 전에 _drag.ghost 를 비워
    //     여기 걸리지 않게 해 두었다 — 그 한 줄을 지우면 liftCancel 이 _drag 를 비우고,
    //     돌아간 onDragEnd 가 `dragTiles(_drag.type)` 에서 TypeError 로 죽는다(실측).
    //     순서는 안 틀어진다(splice 가 먼저다) — 그래서 더 엉뚱한 곳에서 터진다. 둘은 한 쌍이다.
    if (_drag && _drag.ghost && _drag.type === type) liftCancel();
    let container, arr;
    if(type === 'work') { container = document.getElementById('workPreview'); arr = state.currentWorkPhotos; }
    else if(type === 'complaint') { container = document.getElementById('complaintPreview'); arr = state.currentComplaintPhotos; }
    else if(type === 'doc') { container = document.getElementById('docPreviewPhotos'); arr = state.currentDocPhotos; }
    else if(type === 'meet') { container = document.getElementById('meetPreviewPhotos'); arr = state.currentMeetPhotos; }
    else if(type === 'today') { container = document.getElementById('todayPhotoPreview'); arr = state.currentTodayPhotos; }
    // ★지출품의서도 이 공통 경로를 탄다 (2026-08-28). 예전엔 expenses.js 가 타일을 직접 그려서
    //   포인터 끌기 시스템 밖에 있었고, 그래서 그 화면만 순서 변경이 아예 안 됐다.
    else if(type === 'exp')   { container = document.getElementById('expPhotoPreview');   arr = state.currentExpPhotos; }
    if(!container) return;
    // 용량 표시는 이 화면에만 있다. 렌더와 한자리에 둬야 지우기·순서변경 뒤에도 숫자가 따라온다
    // (renderExpPhotos 쪽에 두면 removePhoto 경로에서 갱신이 빠진다).
    if (type === 'exp') {
        const sizeEl = document.getElementById('expPhotoSize');
        if (sizeEl) sizeEl.textContent = `총 용량: 약 ${Math.round(arr.reduce((s, x) => s + x.length, 0) * 0.75 / 1024)}KB`;
    }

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
        // 끌기는 포인터 이벤트라 마우스·터치가 한 경로다.
        wrap.addEventListener('pointerdown', (e) => {
            if (e.button !== undefined && e.button !== 0) return;           // 오른쪽 클릭 제외
            if (e.target.closest('button')) return;                          // ✕ 는 원래 동작
            _drag = { type, idx: Number(wrap.dataset.idx), x: e.clientX, y: e.clientY, lastY: e.clientY, moving: false, raf: 0, scroller: scrollParentOf(wrap) };
            // exp: 꾹 누르기(280ms) 또는 8px 이동 중 **먼저 오는 쪽**이 끌기를 연다.
            //   짧은 탭은 둘 다 아니므로 사진 크게 보기가 그대로 열린다.
            if (type === 'exp') {
                const cx = e.clientX, cy = e.clientY;
                _drag.hold = setTimeout(() => liftBegin(cx, cy), HOLD_MS);
            }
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
    else if(type === 'exp')   { state.currentExpPhotos.splice(idx, 1);   renderPhotos('exp'); }
}

function clearPhotos(type) {
    if(type === 'work') { state.currentWorkPhotos = []; renderPhotos('work'); }
    else if(type === 'complaint') { state.currentComplaintPhotos = []; renderPhotos('complaint'); }
    else if(type === 'doc') { state.currentDocPhotos = []; renderPhotos('doc'); }
    else if(type === 'meet') { state.currentMeetPhotos = []; renderPhotos('meet'); }
    else if(type === 'today') { state.currentTodayPhotos = []; renderPhotos('today'); }
    else if(type === 'exp')   { state.currentExpPhotos = [];   renderPhotos('exp'); }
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
        // 원래 이름을 경로 끝에 남긴다 — 다시 열었을 때 견적서·검수서를 가르는 유일한 근거다(dashboard.js maintFileName · QA 12-01 §3).
        //   경로를 깨는 글자(/ \ # ? % 제어문자)만 바꾸고, 너무 길면 뒤(확장자 쪽)를 남긴다.
        const safe = String(file.name || 'file').replace(/[/\\#?%\x00-\x1f]/g, '_').slice(-80);
        const fileName = folder + '/' + timestamp + '_' + i + '_' + safe;
        const ref = aptStorageRef(fileName);
        await ref.put(file);
        urls.push(await ref.getDownloadURL());
    }
    return urls;
}

// ── 소장 직인 (12-06) ──────────────────────────────────────────────
// 저장 위치 = apartments/{aptId}/seal/<등록시각>.png — 가장 늦은 파일이 지금 직인이다.
// ★바꿀 때 덮어쓰지 않고 새 파일로 올린다. 이미 올린 문서의 HTML·rawData 에 박힌 주소가
//   그대로 살아 있어야 '결재 올린 날의 직인'이 남는다(덮어쓰면 다운로드 토큰이 바뀔 수 있다).
// ★직인은 위조에 쓰일 수 있어 hosting(공개)·git 에 두지 않는다. Storage 규칙이 읽기=현장 사람, 쓰기=소장으로 막는다.
const SEAL_CAP_MS = 15000;
async function loadSeal() {
    try {
        const { items } = await withTimeout(aptStorageRef('seal').listAll(), SEAL_CAP_MS, '직인을 불러오지 못했습니다.');
        const last = items.sort((a, b) => a.name.localeCompare(b.name)).pop();   // 이름 = 13자리 시각이라 글자순 = 시간순
        state.sealUrl = last ? await withTimeout(last.getDownloadURL(), SEAL_CAP_MS) : '';
    } catch (e) { console.error('직인 불러오기 실패:', e); }   // 실패해도 문서는 직인 없이 그대로 쓸 수 있다
    renderSealSlots();
}

// 직인을 찍은 종이 사진 → 붉은 잉크만 남긴 투명 PNG. 종이·그림자는 지우고 잉크 색은 하나로 고른다(조명 얼룩 제거).
// ponytail: '붉은 정도'로만 가른다 — 인주(빨강) 직인 전제. 파랑·검정 도장이면 '도장이 안 보여요'로 거절된다.
async function sealPngFromPhoto(file) {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const cv = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = cv.getContext('2d');
    ctx.drawImage(bmp, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h), d = img.data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0;
    for (let i = 0; i < d.length; i += 4) {
        // 주황·살구색(초록 > 파랑)은 깎는다 — 12-07 한빛 사진: 옆의 주황 천(G−B 29~72)이 도장(G−B −19~−8)보다 커서 직인이 구석에 작게 잘렸다.
        //   15 까지는 봐준다(주홍 인주). 어두운 갈색(R<100 · 천 가장자리 그늘)도 잉크가 아니다(도장 잉크 실측 R 150 이상).
        //   ponytail: 색만 본다 — 빨간 물건(빨간 펜 글씨·빨간 표지)이 같이 찍히면 여전히 섞인다. 그땐 가장 큰 둥근 덩어리만 남기기로.
        const red = d[i] < 100 ? 0 : Math.min(d[i] - d[i + 1], d[i] - d[i + 2] + 30) - Math.max(0, d[i + 1] - d[i + 2] - 15) * 3;
        const a = Math.max(0, Math.min(255, (red - 20) * 6));
        d[i] = 200; d[i + 1] = 25; d[i + 2] = 60; d[i + 3] = a;
        if (a > 128) { const p = i / 4, x = p % w, y = (p - x) / w; n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (n < 300) throw new Error('사진에서 빨간 도장이 안 보여요. 흰 종이에 찍은 도장을 가까이서 다시 찍어 주세요.');
    ctx.putImageData(img, 0, 0);
    const side = Math.max(x1 - x0, y1 - y0) + 8, s = Math.min(1, 400 / side);   // 정사각 · 가장자리 4px 여백
    const out = Object.assign(document.createElement('canvas'), { width: Math.round(side * s), height: Math.round(side * s) });
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    out.getContext('2d').drawImage(cv, cx - side / 2, cy - side / 2, side, side, 0, 0, out.width, out.height);
    return new Promise((ok, no) => out.toBlob(b => b ? ok(b) : no(new Error('직인 이미지를 만들지 못했습니다.')), 'image/png'));
}

async function registerSeal(input) {
    const file = input.files?.[0];
    input.value = '';   // 같은 사진을 다시 골라도 change 가 나게
    if (!file) return false;
    showLoading('직인 등록 중...');
    try {
        const blob = await sealPngFromPhoto(file);
        const ref = aptStorageRef(`seal/${Date.now()}.png`);
        await withTimeout(ref.put(blob, { contentType: 'image/png' }), SEAL_CAP_MS, '직인을 올리지 못했습니다. 인터넷 연결을 확인해 주세요.');
        state.sealUrl = await withTimeout(ref.getDownloadURL(), SEAL_CAP_MS);
        renderSealSlots();
        return true;
    } catch (e) {
        console.error('직인 등록 실패:', e);
        // Firebase 오류(e.code)는 영어 원문이라 화면엔 고정 문구만(§4.13)
        uiAlert(e.code ? '직인을 올리지 못했습니다. 잠시 뒤 다시 해 주세요.' : (e.message || '직인을 등록하지 못했습니다.'));
        return false;
    } finally { hideLoading(); }
}

// 공문·지출품의서 작성 폼의 '소장 직인' 칸
function renderSealSlots() {
    document.querySelectorAll('.seal-slot').forEach(el => {
        el.innerHTML = state.sealUrl
            ? html`<img src="${state.sealUrl}" alt="등록된 소장 직인" class="seal-thumb"><button type="button" class="wl-photo-add" style="margin:0;" data-action="pickSeal">직인 바꾸기</button>`
            : html`<span class="df-hint">결재 올릴 때 찍힐 직인이 없어요</span><button type="button" class="wl-photo-add" style="margin:0;" data-action="pickSeal">직인 등록</button>`;
    });
}

export { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, renderPhotos, removePhoto, clearPhotos, readQuoteFromPhoto, loadSeal, registerSeal };
