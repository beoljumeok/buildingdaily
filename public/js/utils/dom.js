// DOM / UI helpers: escHtml, tab change, modal alert/confirm, loading overlay, image viewer, toast.

import { renderManagerMobileFrame, setManagerMobileView } from '../features/managerMobile.js';
import { renderDeskMenu } from '../features/deskMenu.js';

function escHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

/**
 * 태그드 템플릿: HTML 안에 꽂히는 ${...} 값을 자동으로 escape 한다.
 *
 * 기본 사용:
 *   el.innerHTML = html`<div class="x">${userInput}</div>`;
 *   // ${userInput} 은 자동 escape 됨 → XSS 안전
 *
 * 배열은 join:
 *   html`<ul>${items.map(i => html`<li>${i.name}</li>`)}</ul>`
 *
 * 의도적으로 HTML 을 주입해야 할 때만 html.raw() 로 명시:
 *   html`<div>${html.raw(trustedHtml)}</div>`
 *
 * html`...` 의 결과는 "안전한 HTML" 을 나타내는 { __html } 객체이며,
 * 바깥 html`...` 에 다시 꽂히면 중복 escape 되지 않는다.
 * innerHTML 에 대입할 때는 문자열로 자동 변환된다 (toString).
 */
function html(strings, ...values) {
    let out = strings[0];
    for (let i = 0; i < values.length; i++) {
        out += _stringifyHtmlValue(values[i]) + strings[i + 1];
    }
    // innerHTML = html`...` 바로 쓸 수 있도록 String 변환 가능한 마커 객체로 반환
    return { __html: out, toString() { return out; } };
}

html.raw = function(s) {
    if (s == null) return { __html: '' };
    if (s && s.__html !== undefined) return s;
    return { __html: String(s) };
};

/**
 * 텍스트를 escape 한 뒤 \n → <br> 로 변환.
 * html`...` 안에서 ${nl2br(text)} 로 쓰면 XSS 안전하면서 줄바꿈 유지.
 */
function nl2br(str) {
    if (str == null) return { __html: '' };
    return { __html: escHtml(String(str)).replace(/\n/g, '<br>') };
}

/**
 * 초경량 마크다운: escape 후 **굵게** → <b>, \n → <br> 만 변환.
 * 분쟁 도우미 등 LLM 응답 표시용 — 프롬프트가 서식을 굵게·목록으로 제한하므로 이거면 충분.
 * ponytail: 그 밖의 md 문법(링크·헤딩 등)은 평문 그대로 노출이 의도된 동작
 */
function mdLite(str) {
    if (str == null) return { __html: '' };
    return { __html: escHtml(String(str)).replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>') };
}

function _stringifyHtmlValue(v) {
    if (v == null || v === false) return '';
    // 안전 마커 (html`...` 의 결과 또는 html.raw)
    if (v && typeof v === 'object' && typeof v.__html === 'string') return v.__html;
    // 배열: 각 요소를 재귀적으로 변환해 이어붙임 (구분자 없음)
    if (Array.isArray(v)) return v.map(_stringifyHtmlValue).join('');
    // 일반 값: escape
    return escHtml(String(v));
}

// 상단 제목 = 그 화면 안 탭 이름과 같은 말(10-19 UX 점검 — '전자결재함'/'결재함', '모아보기'/'기록 모아보기'처럼
//   한 곳이 층마다 이름이 달라 글자로 길을 찾는 사용자가 헷갈렸다). 탭 이름을 바꾸면 여기도 같이.
const TAB_LABELS = {
    tabToday: '오늘 적기',
    tabStdLog: '표준 관리일지', tabLegal: '분쟁 도우미',
    tabDash: '현황판', tab1: '캘린더', tab2: '업무 기록', tab9: '업무 기록',
    tab3: '기록 모아보기', tabSafety: '법정 점검', tabMaint: '보수 이력',
    tab4: '기안', tab8: '지출품의', tab5: '회의록 작성', tabNotice: '공고문',
    tab6: '결재함', tab7: '회의록', tabMonthly: '월별 보고서',
    tabWeek: '이번 주'
};

function changeTab(tabId, el) {
    const changed = !document.getElementById(tabId).classList.contains('active');
    // ★el을 안 주면 사이드바에서 직접 찾는다. 예전에는 호출부마다 셀렉터를 적어 뒀는데,
    //   사이드바 클래스가 .nav-item → .sb6-item 으로 바뀌면서 그 셀렉터 여덟 곳이 한꺼번에
    //   null이 됐다. 대부분은 "사이드바 강조가 안 되는" 정도로 끝났지만, if(navItem) 가드를
    //   걸어 둔 곳(민원 수정)은 탭 전환 자체가 통째로 죽었다 — 눌러도 아무 일이 없었다.
    //   찾는 책임을 여기 한 곳으로 모아 같은 사고가 다시 안 나게 한다.
    if (!el) el = document.querySelector(`.sb6-item[data-tab="${tabId}"], .nav-item[data-tab="${tabId}"]`);
    document.querySelectorAll('.tab-pane').forEach(c => c.classList.remove('active'));
    document.querySelectorAll('.nav-item, .sb6-item').forEach(t => t.classList.remove('active'));
    document.getElementById(tabId).classList.add('active');
    // 같은 화면의 검색·선택은 위치를 유지하고, 다른 화면은 제목부터 보여 준다.
    if (changed) document.querySelector('.main-content')?.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    if(el) el.classList.add('active');
    // 화면 낭독기가 '지금 여기'를 읽게 — 색만으로는 안 들린다(10-19). 휴대폰 탭바는 같은 묶음 버튼에
    document.querySelectorAll('.sb6-item, .m-tabbar button').forEach(t => t.removeAttribute('aria-current'));
    if (el?.dataset.tab) document.querySelectorAll(`.sb6-item[data-tab="${el.dataset.tab}"], .m-tabbar button[data-tab="${el.dataset.tab}"]`).forEach(t => t.setAttribute('aria-current', 'page'));
    // 접힌 '전체 메뉴' 안의 화면으로 이동하면 서랍을 펼쳐 현재 위치를 보이게 (어디로 갔는지 잃지 않도록)
    el?.closest('details')?.setAttribute('open', '');
    // 탑바 라벨 갱신
    const lbl = document.getElementById('topbarLabel');
    if (lbl) {
        if (tabId === 'tab3' && document.body.classList.contains('ui-v2')) {
            const site = (document.getElementById('sbLogoSub')?.textContent || '').trim();
            lbl.textContent = site ? `${site} 타임라인` : '타임라인';
        } else {
            lbl.textContent = TAB_LABELS[tabId] || tabId;
        }
    }
    if (changed && ['tab4', 'tab5', 'tab8', 'tabNotice'].includes(tabId)) setManagerMobileView(tabId, 'write');
    renderManagerMobileFrame(tabId);
    renderDeskMenu(tabId);   // 소장 데스크톱 그룹웨어식 메뉴 열(ui-v2 · CSS 가 보이기를 정한다)
    // 모바일에서 탭 선택 시 사이드바 닫기
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebarOverlay');
    if (sidebar && sidebar.classList.contains('open')) {
        sidebar.classList.remove('open');
        overlay.classList.remove('open');
    }
}

// ★한 줄로 끝나는 문구는 가운데, 두 줄 넘어가는 문구는 왼쪽.
//   .modal-inner 가 text-align:center 라 긴 문장이 줄마다 양끝이 들쭉날쭉해져 읽기 어려웠다
//   (실사용 지적). 팝업 119개 중 19개가 40자를 넘는데, 그것들만 왼쪽으로 보낸다.
//   길이로 재는 이유: 실제 줄 수는 폭·글자확대에 따라 달라져 미리 알 수 없다. 30자면
//   400px 팝업에서 대개 한 줄을 넘는다.
function setModalMsg(msg) {
    const el = document.getElementById('uiModalMsg');
    el.innerHTML = msg;
    const plain = (el.textContent || '').trim();
    el.style.textAlign = (plain.length > 30 || /<br/i.test(String(msg))) ? 'left' : 'center';
}

function uiAlert(msg) {
    setModalMsg(msg);
    const cancelBtn = document.getElementById('modalCancel');
    const confirmBtn = document.getElementById('modalConfirm');
    cancelBtn.style.display = 'none';
    cancelBtn.textContent = '취소';
    confirmBtn.textContent = '확인';
    confirmBtn.onclick = closeModal;
    document.getElementById('uiModal').style.display = 'flex';
}
// 확인 버튼에 동작 이름을 쓰려면 uiConfirm({ msg, ok: '삭제' }, cb). 안 넘기면 '확인' — 매번 되돌려
//   다음 창에 남지 않는다(§4.3). ★'결재 취소' 창에 [취소][확인]이면 어느 쪽이 취소인지 헷갈린다(11-09 사용자 지적).
//   객체로 받는 이유: 콜백이 길어 호출 끝에 인자를 붙이기보다 문구 자리에서 같이 고치는 편이 안전하다.
//   html`` 결과도 객체(__html)라서 'ok' 키로만 가른다.
function uiConfirm(msg, callback) {
    let okLabel = '확인';
    if (msg && typeof msg === 'object' && 'ok' in msg) ({ msg, ok: okLabel } = msg);
    setModalMsg(msg);
    const cancelBtn = document.getElementById('modalCancel');
    const confirmBtn = document.getElementById('modalConfirm');
    cancelBtn.style.display = 'block';
    cancelBtn.textContent = '취소';
    cancelBtn.onclick = closeModal;
    confirmBtn.textContent = okLabel;
    confirmBtn.onclick = () => { closeModal(); callback(); };
    document.getElementById('uiModal').style.display = 'flex';
}
function closeModal() { document.getElementById('uiModal').style.display = 'none'; }
// ★화면 낭독기·키보드(10-19): 확인창이 떠도 초점이 뒤 화면에 남아 낭독기는 아무것도 읽지 않았고,
//   Esc 로도 안 닫혔다. 창을 여는 길이 여럿이라(uiAlert·uiConfirm·openEventModal 등이 display 를 직접 바꾼다)
//   여는 쪽이 아니라 창 자신을 지켜본다 — 열리면 창으로 초점, 닫히면 누른 자리로 되돌린다.
let _modalReturnFocus = null;
const uiModalOpen = () => document.getElementById('uiModal')?.style.display === 'flex';
{
    const m = document.getElementById?.('uiModal');   // ?. — Node 검사(check-dispute-ui)는 가짜 document 로 이 파일을 불러온다
    if (m) new MutationObserver(() => {
        if (uiModalOpen()) {
            if (m.contains(document.activeElement)) return;
            _modalReturnFocus ??= document.activeElement;
            m.querySelector('.modal-inner')?.focus();
        } else if (_modalReturnFocus) {
            const r = _modalReturnFocus; _modalReturnFocus = null;
            // 확인 뒤 동작이 다른 칸으로 초점을 옮겼으면(예: 화면을 바꾸고 입력칸으로) 그쪽을 뺏지 않는다
            const a = document.activeElement;
            if (r.isConnected && (!a || a === document.body || m.contains(a))) r.focus?.();
        }
    }).observe(m, { attributes: true, attributeFilter: ['style'] });
}
document.addEventListener('keydown', (e) => {
    if (!uiModalOpen()) return;
    const m = document.getElementById('uiModal');
    const cancel = document.getElementById('modalCancel'), ok = document.getElementById('modalConfirm');
    if (e.key === 'Escape') {
        // 이름이 '취소'·'확인'인 것만 대신 누른다 — 일정 창은 취소 자리가 '삭제'라서 Esc 가 지우면 안 된다(✕ 를 누른다)
        const shown = (b) => b.style.display !== 'none';
        const target = m.querySelector('.circle-close-btn')
            || (shown(cancel) && cancel.textContent.trim() === '취소' ? cancel : null)
            || (!shown(cancel) && ok.textContent.trim() === '확인' ? ok : null);
        if (target) { e.preventDefault(); target.click(); }
    } else if (e.key === 'Tab') {   // 창 밖(뒤 화면)으로 초점이 새지 않게
        const controls = [...m.querySelectorAll('button, input, textarea, select')].filter(c => c.offsetParent && !c.disabled);
        if (!controls.length) return;
        const at = controls.indexOf(document.activeElement), n = controls.length;
        e.preventDefault(); controls[at < 0 ? (e.shiftKey ? n - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + n) % n].focus();
    }
});
// sub = 아랫줄 보조 문구. 긴 안내("약 5~10초 걸립니다")를 본문에 붙이면
//   ① #loadingMsg::after 의 점 애니메이션이 괄호 뒤에 찍히고
//   ② 부차 정보가 17px 굵은 글씨의 무게를 갖는다.
// ★안 넘기면 기본값으로 되돌린다 — 안 그러면 앞 화면의 보조 문구가 다음 로딩에 남는다
//   (uiAlert/uiConfirm 이 버튼 라벨을 매번 리셋하는 것과 같은 이유, §4.3).
// ── 화면 잠김 방지(탈출구) ────────────────────────────────────────────
// showLoading 호출 52곳 중 응답 상한이 있는 곳이 0곳이었다(scripts/audit-freeze.mjs).
// 응답이 안 오면 오버레이가 영영 안 걷혀 앱이 '뻑난' 것처럼 보인다 — 미팅 시연 중 실제로 났다.
// 최악은 부팅 경로다: auth.js 는 showLoading 을 켜고 onAuthStateChanged 를 기다리는데,
// 네트워크가 막힌 곳(낯선 회의실 와이파이)에서는 콜백이 아예 안 와서 '불러오는 중...'에 멈춘다.
//
// 여기 한 곳에서 막는다 — 호출부 52곳은 건드리지 않는다(업무 로직 회귀 0).
// ponytail: 자동으로 걷지 않고 '닫기'를 내주기만 한다. 저장이 아직 날아가는 중일 수 있어
//   조용히 걷으면 사용자가 실패로 알고 다시 눌러 중복 저장이 난다. 끝낼지는 사람이 정한다.
//   ★버튼은 data-action 을 안 쓰고 직접 바인딩한다 — 앱이 멎은 상황에서 쓰는 탈출구라
//     main.js 의 dispatch 가 살아 있다는 전제를 두면 안 된다.
//   ceiling: 12초는 고정값이다. 사진 업로드처럼 정말 오래 걸리는 작업은 진행 표시로
//     showLoading 을 다시 부르면 타이머가 재무장된다(complaints.js 이관 루프가 그 꼴).
//     그것도 아닌 장기 작업이 생기면 그때 showLoading 에 인자를 하나 더하면 된다.
const STUCK_MS = 12000;
let stuckTimer = null;

function armStuckExit() {
    clearTimeout(stuckTimer);
    stuckTimer = setTimeout(() => {
        const s = document.getElementById('loadingSub');
        if (s) s.innerText = '응답이 늦어요. 인터넷 연결을 확인해 주세요.';
        const b = document.getElementById('loadingEscape');
        if (!b) return;
        b.style.display = 'block';
        if (!b.dataset.bound) { b.dataset.bound = '1'; b.addEventListener('click', hideLoading); }
    }, STUCK_MS);
}

function showLoading(msg, sub) {
    document.getElementById('loadingMsg').innerText = msg;
    const s = document.getElementById('loadingSub');
    if (s) s.innerText = sub || '잠시만 기다려 주세요';
    const b = document.getElementById('loadingEscape');
    if (b) b.style.display = 'none';
    document.getElementById('loadingOverlay').style.display = 'flex';
    armStuckExit();
}
function hideLoading() {
    clearTimeout(stuckTimer);
    const b = document.getElementById('loadingEscape');
    if (b) b.style.display = 'none';
    document.getElementById('loadingOverlay').style.display = 'none';
}

// ── 사진 크게 보기 + 좌우 넘기기 (2-3, 2026-09-13) ─────────────────────────
// ★목록 썸네일은 그대로 잘라서(cover) 둔다. 목록은 '어느 사진인지 고르는' 자리이고 판독은 여기서 한다.
//   예전엔 한 장씩만 열려서 하루 사진 다섯 장을 보려면 닫고-누르기를 다섯 번 해야 했다.
// list·idx 는 **선택**이다 — 인자 하나로 부르던 곳(8개 파일)은 그대로 한 장만 연다.
// ★'비교에 담기'(compare.js)는 담는 순간의 viewerImage src 를 읽는다 — 넘긴 뒤 담으면 넘긴 사진이 담긴다.
let _viewerList = [];
let _viewerIdx = 0;
function showViewerAt(i) {
    const n = _viewerList.length;
    if (!n) return;
    _viewerIdx = Math.max(0, Math.min(n - 1, i));   // 끝에서 돌지 않는다 — 처음으로 돌아가면 몇 장인지 헷갈린다
    document.getElementById('viewerImage').src = _viewerList[_viewerIdx];
    const many = n > 1;
    const prev = document.getElementById('viewerPrev');
    const next = document.getElementById('viewerNext');
    const cnt = document.getElementById('viewerCount');
    if (prev) prev.hidden = !many || _viewerIdx === 0;
    if (next) next.hidden = !many || _viewerIdx === n - 1;
    if (cnt) { cnt.hidden = !many; cnt.textContent = `${_viewerIdx + 1} / ${n}`; }
}
let _viewerReturnFocus = null;
function openImageViewer(src, list, idx) {
    _viewerReturnFocus = document.activeElement;
    _viewerList = Array.isArray(list) && list.length ? list : [src];
    // idx 를 받으면 그걸 믿는다 — 같은 주소가 두 번 들어 있으면 indexOf 는 첫 번째를 가리킨다
    const at = Number.isInteger(idx) && _viewerList[idx] === src ? idx : Math.max(0, _viewerList.indexOf(src));
    document.getElementById('imageViewerModal').style.display = 'flex';
    showViewerAt(at);
    document.querySelector('.viewer-close')?.focus();
}
function viewerStep(d) { if (_viewerList.length > 1) showViewerAt(_viewerIdx + d); }
function closeImageViewer() { document.getElementById('imageViewerModal').style.display = 'none'; _viewerReturnFocus?.focus?.(); }
const viewerOpen = () => { const m = document.getElementById('imageViewerModal'); return !!m && m.style.display === 'flex'; };
document.addEventListener('keydown', (e) => {
    if (!viewerOpen()) return;
    if (e.key === 'Escape') { e.preventDefault(); closeImageViewer(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); viewerStep(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); viewerStep(1); }
    else if (e.key === 'Tab') {
        const controls = [...document.querySelectorAll('#imageViewerModal button')].filter(b => !b.hidden && !b.disabled);
        const at = controls.indexOf(document.activeElement);
        e.preventDefault(); controls[(at + (e.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
    }
});
// 휴대폰은 밀어서 넘긴다. 사진 위만이 아니라 뷰어 어디서 밀어도 된다 — 가로 사진은 위아래가
//   검은 여백이라 거기서 미는 게 자연스럽다. 민 손가락은 click 을 만들지 않으므로 여백의 '닫기'와 안 겹친다.
// ★확대(핀치)한 상태에서는 넘기지 않는다 — 하자 부위를 크게 보려고 끄는 것이 다음 사진으로 넘어가 버리면 판독을 못 한다.
let _swipeX = null;
document.addEventListener('touchstart', (e) => {
    const inViewer = e.target && e.target.closest && e.target.closest('#imageViewerModal');
    _swipeX = viewerOpen() && inViewer && e.touches.length === 1 ? e.touches[0].clientX : null;
}, { passive: true });
document.addEventListener('touchend', (e) => {
    if (_swipeX === null) return;
    const dx = e.changedTouches[0].clientX - _swipeX;
    _swipeX = null;
    if (window.visualViewport && window.visualViewport.scale > 1.01) return;
    if (Math.abs(dx) > 50) viewerStep(dx < 0 ? 1 : -1);
}, { passive: true });

/**
 * 토스트 알림 표시 (성공/정보 메시지용 — 확인 버튼 불필요한 것)
 * @param {string} msg      - 표시할 메시지
 * @param {'success'|'info'|'error'} type - 토스트 종류 (기본 'success')
 * @param {number} duration - 표시 시간 ms (기본 2500)
 */
function uiToast(msg, type = 'success', duration = 2500) {
    // ★이모지 아이콘(✅ℹ️❌)을 두지 않는다 — 앱의 다른 아이콘은 전부 선(SVG)인데 여기만
    //   OS가 그리는 색 스티커라 혼자 튀고, 기기마다 모양이 다르다.
    //   무엇을 알리는지는 이미 배경색이 말한다(성공=먹색·안내=파랑·오류=빨강).
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `<span>${escHtml(msg)}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
        toast.classList.add('hide');
        toast.addEventListener('animationend', () => toast.remove(), { once: true });
        setTimeout(() => toast.remove(), 400);   // 배경 탭은 animationend 가 안 온다(운영 가이드 §4.19)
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

// ── 외부 라이브러리 지연 로딩 (2026-08-28) ──────────────────────────
// 왜: exceljs · FileSaver · pdf.js 가 index.html <head> 에 동기 <script> 로 박혀 있었다.
//   셋 다 첫 화면(로그인 · '오늘')에서는 한 번도 안 쓰이는데 HTML 파싱을 막아
//   부팅 전체를 늦췄다. 실측(콜드 · 느린 3G): 이 셋을 임계 경로에서 빼면
//   window.load 20,497ms → 14,777ms, 첫 페인트 11,536ms → 5,863ms.
//   버튼을 누른 그 순간에 받는다 — 그때는 사용자가 어차피 결과를 기다리는 화면이다.
// ★실패하면 지도에서 지운다. 한 번 못 받았다고 영영 못 쓰게 되면 안 된다(무중단 원칙 §4.11).
const _libs = new Map();
function loadScript(src) {
    if (!_libs.has(src)) {
        _libs.set(src, new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src;
            s.onload = () => resolve();
            s.onerror = () => {
                _libs.delete(src);
                reject(new Error('필요한 기능을 불러오지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.'));
            };
            document.head.appendChild(s);
        }));
    }
    return _libs.get(src);
}

const LIB_CDN = 'https://cdnjs.cloudflare.com/ajax/libs';

// ExcelJS 와 FileSaver 는 한 쌍으로만 쓰인다 — excel.js 가 만든 버퍼를 saveAs 가 저장한다.
function loadExcelLib() {
    return Promise.all([
        loadScript(`${LIB_CDN}/exceljs/4.3.0/exceljs.min.js`),
        loadScript(`${LIB_CDN}/FileSaver.js/2.0.5/FileSaver.min.js`),
    ]);
}

// ★workerSrc 설정은 pdf.js 로딩과 한 쌍이다. 예전엔 index.html 의 인라인 <script> 가 했는데,
//   지연 로딩으로 바꾸면 그 인라인이 pdfjsLib 보다 먼저 돌아 ReferenceError 로 죽는다.
//   그래서 로더 안으로 옮겼다 — 둘을 다시 떼어 놓지 말 것.
async function loadPdfLib() {
    await loadScript(`${LIB_CDN}/pdf.js/2.16.105/pdf.min.js`);
    pdfjsLib.GlobalWorkerOptions.workerSrc = `${LIB_CDN}/pdf.js/2.16.105/pdf.worker.min.js`;
}

export { escHtml, html, nl2br, mdLite, changeTab, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, viewerStep, showSkeleton, uiToast, toggleSidebar, loadScript, loadExcelLib, loadPdfLib };
