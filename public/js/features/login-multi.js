// ============================================
// 멀티빌딩 로그인 — claude.ai/design "로그인 멀티빌딩" 구현
//   현장 선택(검색 + 이 기기 고정/최근) → 사용자 카드 + 비밀번호 → 기존 doLogin.
//   ★인증 로직(auth.js doLogin)은 손대지 않는다. 이 파일은 '선택 UI'만 담당.
//   사용자 카드 클릭 = window._selectedLoginEmail 세팅(기존 흐름과 동일).
//   쇼케이스 상가(실계정 없음)는 스케일 인상용 — 누르면 비번화면(dead-end, 의도됨).
// ============================================
import { html } from '../utils/dom.js';

// ── 아이콘 ──
const SVG = {
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
  chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>',
  check: '<svg viewBox="0 0 12 12" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="2,6 5,9 10,3"/></svg>',
  grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6L3.3 9.4l6-.9z"/></svg>',
  starOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6L3.3 9.4l6-.9z"/></svg>',
};

// ── 현장 데이터 ──
// 실제 로그인되는 현장
const SAMPLE = { id: 'sample', name: '한빛프라자', sub: '운영 중 · 관리사무소', kind: 'live', recent: true, users: [
  { email: 'vice@example.com', av: 'lp-av-blue', avt: '회장', role: '회장', org: '관리단' },
  { email: 'chair@example.com', av: 'lp-av-blue', avt: '부회장', role: '부회장', org: '관리단' },
  { email: 'staff@example.com', av: 'lp-av-teal', avt: '소장', role: '관리소장', org: '관리사무소' },
] };
const DEMO = { id: 'demo', name: '데모 건물', sub: '영업 시연용 · 샘플 데이터', kind: 'demo', recent: true, users: [
  { email: 'demo@example.test', av: 'lp-av-teal', avt: '소장', role: '관리소장', org: '데모' },
  { email: 'demo-chair@example.test', av: 'lp-av-blue', avt: '회장', role: '회장', org: '데모' },
] };
// 쇼케이스 상가 — 실계정 없음(가짜 이메일 → 로그인 시도 시 접근제어처럼 막힘). 스케일 인상용.
const SHOWCASE = ['예시빌딩', '예시빌딩', '예시빌딩', '예시빌딩', '예시빌딩', '신원스타상가', '아인스퀘어', '예시빌딩']
  .map((name, i) => ({ id: 'sc' + i, name, sub: '운영 중 · 관리사무소', kind: 'live', users: [
    { email: 'locked@example.com', av: 'lp-av-teal', avt: '소장', role: '관리소장', org: '관리사무소' },
  ] }));
// 본사 관제뷰 진입 (별도 pseudo-site)
const HQ = { id: 'hq', name: '본사 관제뷰', control: true, users: [
  { email: 'hq@example.com', av: 'lp-av-blue', avt: '본사', role: '관제 관리자', org: '위탁 본사' },
] };

// 영업용 현장(데모 건물·쇼케이스 8곳)은 기본 숨김.
// 회장님이 로그인할 때 남의 건물이 줄줄이 보이면 실사용자(소장)가 부담스러워한다.
// 켜고 끄기: 주소 끝에 ?demo=1 (켬) / ?demo=0 (끔) — 한 번 누르면 이 기기에 유지된다(핀과 같은 방식).
// 화면에 토글을 두지 않는 이유: 토글 자체가 "숨긴 게 있다"는 신호가 된다.
// 본사 관제뷰는 여기서 제외 — 남의 건물이 아니라 제품 기능이라 항상 띄운다.
// ponytail: 로그인 전이라 서버 판단이 불가해 기기 저장 플래그. 가려지지만 비밀은 아니다.
//   진짜 숨겨야 하면 로그인 후 화면으로 시연을 옮길 것.
const DEMO_KEY = 'bd_show_demo';
const demoQS = new URLSearchParams(location.search).get('demo');
if (demoQS !== null) { try { localStorage.setItem(DEMO_KEY, demoQS === '0' ? '' : '1'); } catch (e) { /* 시크릿모드 등 저장불가 무시 */ } }
let SHOW_DEMO = false;
try { SHOW_DEMO = !!localStorage.getItem(DEMO_KEY); } catch (e) { /* 읽기 불가면 숨김 유지 */ }
const SITES = SHOW_DEMO ? [SAMPLE, DEMO, ...SHOWCASE] : [SAMPLE];

// ── 이 기기 고정(별표) — localStorage 영속. 껐다 켜도 유지 ──
const PIN_KEY = 'bd_login_pins';
function loadPins() {
  try { const v = JSON.parse(localStorage.getItem(PIN_KEY)); if (Array.isArray(v)) return new Set(v); } catch (e) { /* 파싱 실패 시 기본값 */ }
  return new Set(['sample']); // 기본: 한빛 고정
}
function savePins() { try { localStorage.setItem(PIN_KEY, JSON.stringify([...st.pins])); } catch (e) { /* 시크릿모드 등 저장불가 무시 */ } }

// ── 모듈 상태 ──
const st = {
  site: null,       // 선택된 현장(또는 HQ). null이면 현장 목록 화면
  query: '',
  pins: loadPins(), // 이 기기 고정
  uidx: 0,          // 선택된 사용자 카드 인덱스
};

const kindChip = (kind) => kind === 'demo'
  ? html`<span class="bld-badge demo"><span class="dot"></span>데모</span>`
  : html`<span class="bld-badge live"><span class="dot"></span>운영중</span>`;

// 현장 행 (배지 제거 — 이름 옆 배지가 정렬상 떠 보여서 뺌. 데모 여부는 sub 텍스트로 전달)
function siteRow(s) {
  const pinned = st.pins.has(s.id);
  return html`<div class="bld-row compact" data-action="loginPickSite" data-site-id="${s.id}">
    <div class="bld-thumb${s.kind === 'demo' ? ' demo' : ''}"></div>
    <div class="bld-main">
      <div class="bld-name"><b>${s.name}</b></div>
      <div class="bld-sub">${s.sub}</div>
    </div>
    <span class="fav-star${pinned ? '' : ' off'}" data-action="loginTogglePin" data-site-id="${s.id}" title="이 기기에 고정">${html.raw(pinned ? SVG.star : SVG.starOff)}</span>
    <span class="bld-chev">${html.raw(SVG.chev)}</span>
  </div>`;
}

// 현장 목록(검색 결과 반영) — 검색 중 포커스 유지 위해 이 부분만 갱신
function siteListInner() {
  const q = st.query.trim();
  const filtered = SITES.filter(s => s.name.includes(q));
  if (q) {
    return html`<div class="site-count-note">'${q}' 검색 결과 ${filtered.length}곳</div>
      ${filtered.map(siteRow)}
      ${filtered.length === 0 ? html`<div style="text-align:center;color:#94A3B8;font-size:13px;padding:24px 0;">'${q}' 현장을 찾을 수 없습니다</div>` : ''}`;
  }
  // 현장이 하나뿐이면 묶음 머리글을 뺀다 — "전체 현장 (1곳)"이 오히려 "다른 데도 있나?"를 묻게 만든다
  if (SITES.length === 1) return html`${filtered.map(siteRow)}`;
  const quick = filtered.filter(s => st.pins.has(s.id) || s.recent)
    .sort((a, b) => (st.pins.has(b.id) ? 1 : 0) - (st.pins.has(a.id) ? 1 : 0));
  const rest = filtered.filter(s => !(st.pins.has(s.id) || s.recent));
  return html`
    <div class="bld-group-h">이 기기 최근 · 고정<span class="line"></span></div>
    ${quick.map(siteRow)}
    <div class="bld-group-h">전체 현장 <span style="text-transform:none;letter-spacing:0;font-weight:600;color:#B6C0CE;">(${SITES.length}곳)</span><span class="line"></span></div>
    ${rest.map(siteRow)}`;
}

// 사용자 카드 그리드
function userCards(users) {
  const cols = Math.min(users.length, 3);
  return html`<div class="login-profile-grid" style="grid-template-columns:repeat(${cols},1fr);">
    ${users.map((u, i) => html`<div class="lp-card${st.uidx === i ? ' selected' : ''}" data-action="loginPickUser" data-idx="${i}" data-email="${u.email}">
      <div class="lp-check">${html.raw(SVG.check)}</div>
      <div class="lp-avatar ${u.av}">${u.avt}</div>
      <span class="lp-card-role">${u.role}</span>
      <span class="lp-card-org">${u.org}</span>
    </div>`)}
  </div>`;
}

// 비번 + 로그인 버튼 — 앱 기존 lp-pw-* 사용(좌측 자물쇠 아이콘 없음, 마스킹·눈토글 검증된 구조)
function authBlock(labelIcon, btnLabel) {
  return html`
    <div class="lp-pw-wrap" style="margin-top:14px;">
      <input class="lp-pw-input" type="text" id="loginPass" placeholder="비밀번호 입력"
             autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-form-type="other">
      <button class="lp-pw-toggle" type="button" data-action="loginToggleEye">${html.raw(SVG.eye)}</button>
    </div>
    <button class="lp-btn" data-action="doLogin">${html.raw(labelIcon)} ${btnLabel}</button>
    <p id="loginError" style="color:#EF4444;font-size:13px;margin-top:10px;display:none;text-align:center;font-weight:600;"></p>`;
}

// 좌측 브랜드 문구도 토글을 따른다. 기본(index.html)은 실사용 문구 — 현장이 하나만 보이는데
// "여러 현장을"이라고 적혀 있으면 회장님이 "여기 다른 건물도 있나?"를 묻게 되어 숨긴 의미가 없다.
// 시연 때만 영업 문구로 바꾼다. 고정 문자열이라 사용자 입력이 섞이지 않는다(XSS 무관).
const DEMO_BADGES = ['다현장 지원', '본사 관제뷰', '전자결재', '실시간 민원'];
function applyBrandCopy() {
  if (!SHOW_DEMO) return;   // 기본 문구는 마크업 그대로 — 흔한 경로에서 DOM을 안 건드린다
  const h = document.querySelector('.brand-headline');
  const d = document.querySelector('.brand-desc');
  const b = document.querySelector('.brand-badges');
  if (h) h.innerHTML = '여러 현장을<br>하나의 계정으로<br><em>한 화면에.</em>';
  if (d) d.innerHTML = '현장 관리소장부터 위탁 본사 관제까지<br>이메일 입력 없이 카드로 바로 로그인';
  if (b) b.innerHTML = DEMO_BADGES.map(t => `<div class="brand-badge"><div class="brand-badge-dot"></div>${t}</div>`).join('');
}

// 본사 관제뷰 진입 줄 — 현장 목록 아래에도, 현장이 하나뿐일 땐 사용자 카드 아래에도 붙는다
function hqRow() {
  return html`<div class="bld-row" style="margin-top:12px;flex-shrink:0;" data-action="loginHqEntry">
      <div class="bld-thumb plain" style="background:#000;color:#93B4FF;border:none;">${html.raw(SVG.grid)}</div>
      <div class="bld-main">
        <div class="bld-name"><b>본사 관제뷰로 로그인</b></div>
        <div class="bld-sub">여러 현장을 한 번에 통합 관제 · 관리자 로그인</div>
      </div>
      <span class="bld-chev">${html.raw(SVG.chev)}</span>
    </div>`;
}

export function renderLogin() {
  const panel = document.getElementById('loginPanel');
  if (!panel) return;

  // ── 현장 상세: 사용자 카드 + 비번 ──
  if (st.site) {
    const s = st.site;
    const isHq = s.control;
    // 현장이 하나뿐이면 이 화면이 곧 첫 화면이다 — 돌아갈 목록이 없으니 '현장 변경'을 빼고,
    // 대신 본사 관제뷰 줄을 여기에 붙인다(목록 화면에 있던 것).
    const soleSite = SITES.length === 1 && !isHq;
    panel.innerHTML = html`
      <div class="user-pick-head">
        <span class="who">${s.name}</span>
        ${isHq ? html`<span class="bld-badge"><span class="dot"></span>HQ</span>` : kindChip(s.kind)}
        ${soleSite ? '' : html`<span class="back" data-action="loginBackSites">${isHq ? '뒤로' : '현장 변경'}</span>`}
      </div>
      ${isHq ? html`<div class="demo-enter-note" style="background:#F1F5F9;border-color:#E2E8F0;color:#475569;">${html.raw(SVG.grid)} 위탁 본사 관리자 계정으로 로그인하면 담당 현장 전체가 보입니다</div>` : ''}
      <div class="login-field-label" style="margin-top:2px;">${isHq ? '관리자' : '사용자 선택'}</div>
      ${userCards(s.users)}
      ${authBlock(isHq ? SVG.grid : SVG.lock, isHq ? '관제뷰 로그인' : '로그인')}
      ${soleSite ? hqRow() : ''}`;
    // 첫 사용자 자동 선택(이메일 세팅) — 카드 안 눌러도 비번만 치면 되게
    window._selectedLoginEmail = s.users[st.uidx] ? s.users[st.uidx].email : '';
    return;
  }

  // ── 현장 목록 ──
  panel.innerHTML = html`
    <h2 class="login-greeting">현장 선택</h2>
    ${SITES.length > 1 ? html`<div class="site-search" style="margin-top:18px;">
      ${html.raw(SVG.search)}
      <input type="text" id="loginSearch" placeholder="현장 이름 검색 (예: 한빛, 예시빌딩…)" value="${st.query}">
    </div>` : ''}
    <div class="site-list-scroll" id="loginSiteList">${siteListInner()}</div>
    ${hqRow()}`;
}

// ── 액션 핸들러 (main.js에서 등록) ──
export function loginPickSite(el) {
  const s = SITES.find(x => x.id === el.dataset.siteId);
  if (!s) return;
  st.site = s;
  // 운영 현장은 소장(마지막), 데모는 첫 계정을 기본 선택
  st.uidx = s.kind === 'live' ? s.users.length - 1 : 0;
  renderLogin();
  focusPass();
}
export function loginHqEntry() {
  st.site = HQ;
  st.uidx = 0;
  renderLogin();
  focusPass();
}
export function loginBackSites() {
  st.site = null;
  renderLogin();
  const s = document.getElementById('loginSearch');
  if (s) s.focus();
}
export function loginTogglePin(el, ev) {
  if (ev) ev.stopPropagation();
  const id = el.dataset.siteId;
  st.pins.has(id) ? st.pins.delete(id) : st.pins.add(id);
  savePins(); // 이 기기에 영속 — 껐다 켜도 유지
  const list = document.getElementById('loginSiteList');
  if (list) list.innerHTML = siteListInner(); // 목록만 갱신
}
export function loginPickUser(el) {
  const i = Number(el.dataset.idx);
  st.uidx = i;
  window._selectedLoginEmail = el.dataset.email || '';
  // 선택 표시만 갱신 (전체 재렌더 시 비번 입력 내용이 날아가므로 클래스만 토글)
  document.querySelectorAll('#loginPanel .lp-card').forEach((c, ci) => c.classList.toggle('selected', ci === i));
  focusPass();
}

function focusPass() {
  setTimeout(() => { const p = document.getElementById('loginPass'); if (p) p.focus(); }, 60);
}

// ── 초기화: 검색 input(타이핑)·Enter는 위임 리스너로 (click 위임과 별도) ──
export function initLoginMulti() {
  const panel = document.getElementById('loginPanel');
  if (!panel) return;
  // 현장이 하나뿐이면 '현장 선택' 단계를 건너뛰고 바로 사용자 카드(회장·부회장·소장) — 기존 로그인 흐름.
  // 1곳짜리 목록은 한 번 더 누르게 만들 뿐이고, 그 자체로 "다른 데도 있나?"를 묻게 한다.
  if (SITES.length === 1) { st.site = SITES[0]; st.uidx = SITES[0].users.length - 1; }
  applyBrandCopy();
  panel.addEventListener('input', (e) => {
    if (e.target && e.target.id === 'loginSearch') {
      st.query = e.target.value;
      const list = document.getElementById('loginSiteList');
      if (list) list.innerHTML = siteListInner(); // 목록만 갱신 → 검색창 포커스 유지
    }
  });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target && e.target.id === 'loginPass') {
      e.preventDefault();
      const btn = panel.querySelector('[data-action="doLogin"]');
      if (btn) btn.click();
    }
  });
  renderLogin();
}
