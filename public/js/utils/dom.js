// DOM / UI helpers: escHtml, tab change, modal alert/confirm, loading overlay, image viewer, toast.

function escHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function changeTab(tabId, el) {
    document.querySelectorAll('.tab-pane').forEach(c => c.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(t => t.classList.remove('active'));
    document.getElementById(tabId).classList.add('active');
    if(el) el.classList.add('active');
    // 모바일에서 탭 선택 시 사이드바 닫기
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebarOverlay');
    if (sidebar && sidebar.classList.contains('open')) {
        sidebar.classList.remove('open');
        overlay.classList.remove('open');
    }
}

function uiAlert(msg) {
    document.getElementById('uiModalMsg').innerHTML = msg;
    document.getElementById('modalCancel').style.display = 'none';
    document.getElementById('modalConfirm').onclick = closeModal;
    document.getElementById('uiModal').style.display = 'flex';
}
function uiConfirm(msg, callback) {
    document.getElementById('uiModalMsg').innerHTML = msg;
    document.getElementById('modalCancel').style.display = 'block';
    document.getElementById('modalConfirm').onclick = () => { closeModal(); callback(); };
    document.getElementById('uiModal').style.display = 'flex';
}
function closeModal() { document.getElementById('uiModal').style.display = 'none'; }
function showLoading(msg) { document.getElementById('loadingMsg').innerText = msg; document.getElementById('loadingOverlay').style.display = 'flex'; }
function hideLoading() { document.getElementById('loadingOverlay').style.display = 'none'; }

function openImageViewer(src) { document.getElementById('viewerImage').src = src; document.getElementById('imageViewerModal').style.display = 'flex'; }
function closeImageViewer() { document.getElementById('imageViewerModal').style.display = 'none'; }

/**
 * 토스트 알림 표시 (성공/정보 메시지용 — 확인 버튼 불필요한 것)
 * @param {string} msg      - 표시할 메시지
 * @param {'success'|'info'|'error'} type - 토스트 종류 (기본 'success')
 * @param {number} duration - 표시 시간 ms (기본 2500)
 */
function uiToast(msg, type = 'success', duration = 2500) {
    const icons = { success: '✅', info: 'ℹ️', error: '❌' };
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `<span class="toast-icon">${icons[type] || '✅'}</span><span>${msg}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
        toast.classList.add('hide');
        toast.addEventListener('animationend', () => toast.remove(), { once: true });
    }, duration);
}

/**
 * 모바일 사이드바 토글
 */
function toggleSidebar() {
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebarOverlay');
    if (!sidebar) return;
    const isOpen = sidebar.classList.toggle('open');
    overlay.classList.toggle('open', isOpen);
}

/**
 * 데이터 로딩 전 스켈레톤 카드를 컨테이너에 삽입
 * @param {string} containerId - 대상 요소 id
 * @param {number} count       - 스켈레톤 카드 개수 (기본 3)
 */
function showSkeleton(containerId, count = 3) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const card = `
        <div class="skeleton-card">
            <div class="skeleton skeleton-line s-short"></div>
            <div class="skeleton skeleton-line s-full"></div>
            <div class="skeleton skeleton-line s-medium"></div>
        </div>`;
    el.innerHTML = card.repeat(count);
}

export { escHtml, changeTab, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, showSkeleton, uiToast, toggleSidebar };
