// ============================================
// 멀티빌딩 로그인 — claude.ai/design "로그인 멀티빌딩" 구현
//   현장 선택(검색 + 이 기기 고정/최근) → 사용자 카드 + 비밀번호 → 기존 doLogin.
//   ★인증 로직(auth.js doLogin)은 손대지 않는다. 이 파일은 '선택 UI'만 담당.
//   사용자 카드 클릭 = window._selectedLoginEmail 세팅(기존 흐름과 동일).
//   쇼케이스 상가(실계정 없음)는 스케일 인상용 — 누르면 비번화면(dead-end, 의도됨).
// ============================================
import { html } from '../utils/dom.js';
import { fetchWithTimeout } from '../utils/date.js';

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
// ★현장·계정은 더 이상 소스에 없다. 초대코드(6자)로 서버에서 받아 이 기기에 저장한다.
//   예전엔 SITES 배열에 현장명과 계정 이메일이 평문으로 박혀 있었다. 현장이 수십 곳이 되면
//   ① 현장 추가가 "코드 수정 후 배포"가 되고 ② 로그인 화면 소스가 고객사 직원 명부가 된다.
//   코드는 인증이 아니라 "어느 현장인지"를 고르는 열쇠다 — 비밀번호는 그대로 필요하다.
//   서버 쪽 계약은 functions/invite.js 주석 참고.
// ★사용자 카드 순서는 서버가 정한다 — 회장 → 부회장 → 소장 (2026-08-18).
//   기본 선택은 **위치가 아니라 역할**로 찾는다(defaultUidx). 위치로 잡으면 순서를
//   건드릴 때마다 엉뚱한 카드가 기본이 된다 — 0번이었다가 length-1이었다가 두 번 뒤집혔다.
const SITES_KEY = 'bd_sites';          // 이 기기가 기억하는 현장들 [{id,name,sub,kind,users}]
const RESOLVE_FN = 'https://us-central1-buildingdaily-app.cloudfunctions.net/resolveSite';

// ★본사 계정도 더 이상 소스에 없다. 회사(org)마다 코드를 따로 준다 —
//   계약 회사가 둘이 되는 순간 하드코딩 한 줄로는 못 가고, 목록을 박으면 이번엔
//   로그인 화면이 '고객사 명부'가 된다(현장에서 없앤 문제가 그대로 돌아온다).
// 데모(현장·회사)만 예외로 코드 없이 띄운다 — 영업 다니며 매번 코드를 치는 건 마찰이고,
//   데모는 우리 샘플이라 가릴 것이 없다. 비밀번호는 그대로 필요하다.
const DEMO_FN = 'https://us-central1-buildingdaily-app.cloudfunctions.net/listDemoSites';
let DEMOS = [];

// 로그인 화면의 두 호출은 사람이 버튼을 누르고 기다리는 자리다 — 짧게 끊고 말을 해 주는 쪽이 맞다.
// 서버(resolveSite/listDemoSites)는 Firestore 한 번 읽는 게 전부라 정상이면 1~2초다.
const RESOLVE_TIMEOUT_MS = 15000;
const DEMO_TIMEOUT_MS = 15000;

function loadSites() {
  try {
    const v = JSON.parse(localStorage.getItem(SITES_KEY));
    // 낯선 값은 조용히 버린다 — 옛 버전이 남긴 형식이 섞여도 로그인 화면이 깨지면 안 된다
    if (Array.isArray(v)) return v.filter(s => s && s.id && s.name && Array.isArray(s.users));
  } catch (e) { /* 파싱 실패 시 빈 목록 */ }
  return [];
}
function saveSites(list) {
  try { localStorage.setItem(SITES_KEY, JSON.stringify(list)); } catch (e) { /* 시크릿모드 무시 */ }
}
// 같은 현장을 다시 받으면 최신 정보로 갈아끼운다(계정이 늘거나 이름이 바뀌었을 수 있다)
function rememberSite(site) {
  const list = loadSites().filter(s => s.id !== site.id);
  list.unshift(site);
  saveSites(list);
  SITES = list;
  return site;
}
let SITES = loadSites();

// ── 이 기기 고정(별표) — localStorage 영속. 껐다 켜도 유지 ──
const PIN_KEY = 'bd_login_pins';
function loadPins() {
  try { const v = JSON.parse(localStorage.getItem(PIN_KEY)); if (Array.isArray(v)) return new Set(v); } catch (e) { /* 파싱 실패 시 기본값 */ }
  return new Set();   // 기본 고정 없음 — 현장 id를 소스에 두지 않는다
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
  return html`<div class="bld-row compact" role="button" tabindex="0" data-action="loginPickSite" data-site-id="${s.id}">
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
      ${filtered.length === 0 ? html`<div class="lp-empty">'${q}' 현장을 찾을 수 없습니다</div>` : ''}`;
  }
  // 현장이 하나뿐이면 묶음 머리글을 뺀다 — "전체 현장 (1곳)"이 오히려 "다른 데도 있나?"를 묻게 만든다
  if (SITES.length === 1) return html`${filtered.map(siteRow)}`;
  const quick = filtered.filter(s => st.pins.has(s.id) || s.recent)
    .sort((a, b) => (st.pins.has(b.id) ? 1 : 0) - (st.pins.has(a.id) ? 1 : 0));
  const rest = filtered.filter(s => !(st.pins.has(s.id) || s.recent));
  // ★비어 있는 묶음의 머리글은 그리지 않는다 — 처음 쓰는 기기는 '이 기기 최근·고정'
  //   아래에 아무것도 없는 채로 줄만 하나 놓여 화면이 시끄러워진다(실사용 지적).
  //   quick 이 비면 '전체 현장' 머리글도 뺀다: 묶음이 하나뿐인데 이름표를 달 이유가 없다.
  if (!quick.length) return html`${rest.map(siteRow)}`;
  return html`
    <div class="bld-group-h">이 기기 최근 · 고정<span class="line"></span></div>
    ${quick.map(siteRow)}
    <div class="bld-group-h">전체 현장 <span class="bld-group-n">(${SITES.length}곳)</span><span class="line"></span></div>
    ${rest.map(siteRow)}`;
}

// 사용자 카드 그리드
function userCards(users) {
  const cols = Math.min(users.length, 3);
  return html`<div class="login-profile-grid" style="grid-template-columns:repeat(${cols},1fr);">
    ${users.map((u, i) => html`<div class="lp-card${st.uidx === i ? ' selected' : ''}" role="button" tabindex="0" data-action="loginPickUser" data-idx="${i}" data-email="${u.email}">
      <div class="lp-check">${html.raw(SVG.check)}</div>
      <div class="lp-avatar ${u.av}">${u.avt}</div>
      <span class="lp-card-role">${u.role}</span>
      <span class="lp-card-org">${u.org}</span>
    </div>`)}
  </div>`;
}

// 계정(읽기전용) + 비번 + 로그인 버튼
// ★2026-08-27 복원: f6e23ec(2026-04-28, '유출 경고 회피')가 넣었던 억제 속성 6개를 걷었다.
//   type=text·autocomplete=off·data-lpignore·data-form-type 이 브라우저 비밀번호 관리자를
//   통째로 막고 있었고, 그래서 소장이 매일 손으로 쳤고, 그 불편이 자동 로그인을 낳았다.
//   ★전제: 비밀번호가 유출 목록에 없는 값이어야 한다(scripts/set-password.mjs 로 확인).
//   유출된 값 그대로 되돌리면 Chrome 경고만 다시 뜬다.
// ★readonly 계정 칸을 두는 이유: 한 오리진에 계정이 3개인데 username 필드가 없으면
//   브라우저가 '이 비번이 누구 것인지' 구분하지 못해 자동완성이 엉킨다. 타이핑은 안 시킨다 —
//   카드로 고른 값을 그대로 보여줄 뿐이고, 덤으로 '지금 누구로 로그인하는지'가 화면에 남는다.
function authBlock(labelIcon, btnLabel) {
  return html`
    <input class="lp-user-input" id="loginUser" type="text" readonly aria-label="로그인 계정"
           value="${st.site && st.site.users[st.uidx] ? st.site.users[st.uidx].email : ''}"
           autocomplete="username">
    <div class="lp-pw-wrap" style="margin-top:10px;">
      <input class="lp-pw-input" type="password" id="loginPass" placeholder="비밀번호 입력"
             autocomplete="current-password">
      <button class="lp-pw-toggle" type="button" data-action="loginToggleEye" aria-label="비밀번호 보기" title="비밀번호 보기">${html.raw(SVG.eye)}</button>
    </div>
    <button class="lp-btn" data-action="doLogin">${html.raw(labelIcon)} ${btnLabel}</button>
    <p id="loginError" class="form-err" style="margin-top:10px;display:none;text-align:center;"></p>`;
}

// 본사 관제뷰 진입 줄 — 현장 목록 아래에도, 현장이 하나뿐일 땐 사용자 카드 아래에도 붙는다
// 데모 진입 줄 — 코드 없이 항상 보인다(영업 시연용)
function demoRows() {
  // ★이 기기가 이미 기억하는 현장은 데모 줄로 또 그리지 않는다.
  //   서버는 plan=="demo" 인 현장을 전부 내려보내므로, 기기에 저장된 현장이 데모이기도 하면
  //   같은 이름이 위 목록과 아래 데모 줄에 두 번 나온다(실사용 지적 — 화면이 시끄러워진다).
  const shown = new Set(SITES.map(s => s.id));
  const list = DEMOS.filter(d => !shown.has(d.id));
  if (!list.length) return '';
  return html`${list.map(d => html`<div class="bld-row" role="button" tabindex="0" style="margin-top:12px;flex-shrink:0;" data-action="loginPickDemo" data-demo-id="${d.id}">
      <div class="bld-thumb${d.control ? ' plain' : ' demo'}" ${d.control ? 'style="background:#000;color:#93B4FF;border:none;"' : ''}>${d.control ? html.raw(SVG.grid) : ''}</div>
      <div class="bld-main">
        <div class="bld-name"><b>${d.name}</b></div>
        <div class="bld-sub">${d.sub}</div>
      </div>
      <span class="bld-chev">${html.raw(SVG.chev)}</span>
    </div>`)}`;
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
    // ★'현장 변경'을 항상 띄운다. 예전엔 현장이 하나뿐이면 숨겼는데(돌아갈 목록이 없다고 봤다),
    //   지금은 목록 화면에 **코드 입력칸**이 있다. 숨기면 새 코드를 넣을 길이 아예 사라져
    //   막다른 화면이 된다(2026-08-14 실제로 막혔다).
    panel.innerHTML = html`
      <div class="user-pick-head">
        <span class="who">${s.name}</span>
        ${isHq ? html`<span class="bld-badge"><span class="dot"></span>HQ</span>` : kindChip(s.kind)}
        <span class="back" role="button" tabindex="0" data-action="loginBackSites">${isHq ? '뒤로' : '현장 변경'}</span>
      </div>
      ${isHq ? html`<div class="demo-enter-note is-hq">${html.raw(SVG.grid)} 위탁 본사 관리자 계정으로 로그인하면 담당 현장 전체가 보입니다</div>` : ''}
      <div class="login-field-label" style="margin-top:2px;">${isHq ? '관리자' : '사용자 선택'}</div>
      ${userCards(s.users)}
      ${authBlock(isHq ? SVG.grid : SVG.lock, isHq ? '관제뷰 로그인' : '로그인')}
`;
    // 첫 사용자 자동 선택(이메일 세팅) — 카드 안 눌러도 비번만 치면 되게
    window._selectedLoginEmail = s.users[st.uidx] ? s.users[st.uidx].email : '';
    return;
  }

  // ── 현장 목록 ──
  //   이 기기가 기억하는 현장만 보여준다. 처음 쓰는 기기면 목록이 비어 있고 코드 입력만 뜬다.
  const empty = SITES.length === 0;
  panel.innerHTML = html`
    <h2 class="login-greeting">${empty ? '현장 코드 입력' : '현장 선택'}</h2>
    ${SITES.length > 1 ? html`<div class="site-search" style="margin-top:18px;">
      ${html.raw(SVG.search)}
      <input type="text" id="loginSearch" placeholder="현장 이름 검색" value="${st.query}">
    </div>` : ''}
    ${empty ? '' : html`<div class="site-list-scroll" id="loginSiteList">${siteListInner()}</div>`}
    <div class="login-field-label" style="margin-top:${empty ? '16' : '20'}px;">
      ${empty ? '관리사무소에서 받은 숫자 6자리를 넣어 주세요' : '다른 현장 추가'}
    </div>
    <div class="lp-pw-wrap" style="margin-top:8px;">
      <input class="lp-pw-input" id="loginCode" type="text" inputmode="numeric" pattern="[0-9]*"
             placeholder="예) 471829"
             style="-webkit-text-security:none; text-security:none; letter-spacing:.22em; font-weight:800; font-size:18px;"
             maxlength="9" autocomplete="one-time-code" autocorrect="off" spellcheck="false">
    </div>
    <button class="lp-btn" type="button" data-action="loginResolveCode">현장 불러오기</button>
    <p id="loginCodeErr" class="form-err" style="display:none; margin:8px 0 0;"></p>
    ${demoRows()}`;
}

// ── 액션 핸들러 (main.js에서 등록) ──

// 기본 선택은 언제나 **소장 카드**다. 이 앱을 매일 쓰는 사람이 소장이기 때문이다.
// ★위치(0번이나 length-1)로 잡지 말 것 — 카드 순서(회장·부회장·소장)를 건드릴 때마다
//   엉뚱한 카드가 기본이 되는 사고가 난다. 실제로 두 번 뒤집혔다.
//   서버가 내려주는 staff 플래그로 찾는다(functions/invite.js). 없으면 0번으로 물러난다.
function defaultUidx(site) {
  const i = (site && site.users || []).findIndex(u => u.staff);
  return i >= 0 ? i : 0;
}

export function loginPickSite(el) {
  const s = SITES.find(x => x.id === el.dataset.siteId);
  if (!s) return;
  st.site = s;
  st.uidx = defaultUidx(s);
  renderLogin();
  focusPass();
}
export function loginPickDemo(el) {
  const d = DEMOS.find(x => x.id === el.dataset.demoId);
  if (!d) return;
  st.site = d;
  st.uidx = defaultUidx(d);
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
  // 계정 칸도 같이 갱신 — 여기선 전체 재렌더를 안 하므로 직접 써야 한다
  const uEl = document.getElementById('loginUser');
  if (uEl) uEl.value = el.dataset.email || '';
  // 선택 표시만 갱신 (전체 재렌더 시 비번 입력 내용이 날아가므로 클래스만 토글)
  document.querySelectorAll('#loginPanel .lp-card').forEach((c, ci) => c.classList.toggle('selected', ci === i));
  focusPass();
}

function focusPass() {
  setTimeout(() => { const p = document.getElementById('loginPass'); if (p) p.focus(); }, 60);
}

// ── 초대코드로 현장 불러오기 ────────────────────────────────
// 성공하면 이 기기에 저장하고 바로 그 현장의 사용자 카드로 넘어간다. 다음부터는 코드가 필요 없다.
async function resolveCode(code, errEl) {
  const fail = (msg) => {
    if (!errEl) return;
    errEl.textContent = msg;
    errEl.style.display = 'block';
  };
  // 숫자만 남긴다 — 받아 적으면서 '471-829'처럼 하이픈·공백을 넣는 경우가 실제로 흔하다
  const clean = String(code || '').replace(/\D/g, '');
  if (clean.length !== 6) { fail('숫자 6자리를 입력해 주세요.'); return false; }

  const btn = document.querySelector('[data-action="loginResolveCode"]');
  if (btn) { btn.disabled = true; btn.textContent = '불러오는 중…'; }
  try {
    // ★천장 없이 두면 안 된다 — 응답이 안 오면 finally 가 안 와서 버튼이 '불러오는 중…'에
    //   영영 멈춘다. 코드 입력은 시연에서 제일 먼저 하는 동작이라 여기서 멎으면 그 자리가 끝난다.
    const res = await fetchWithTimeout(RESOLVE_FN, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: clean }),
    }, RESOLVE_TIMEOUT_MS);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.site) { fail(data.error || '코드를 찾을 수 없습니다.'); return false; }

    const site = rememberSite(data.site);
    st.site = site;
    st.uidx = defaultUidx(site);
    renderLogin();
    focusPass();
    return true;
  } catch (e) {
    console.error('현장 불러오기 실패:', e);
    fail('인터넷 연결을 확인해 주세요.');
    return false;
  } finally {
    const b = document.querySelector('[data-action="loginResolveCode"]');
    if (b) { b.disabled = false; b.textContent = '현장 불러오기'; }
  }
}

export function loginResolveCode() {
  const input = document.getElementById('loginCode');
  return resolveCode(input ? input.value : '', document.getElementById('loginCodeErr'));
}

// 데모 목록처럼 늦게 오는 응답으로 화면을 다시 그릴 때, 치던 코드·비밀번호·검색어와 커서를 지키지 않으면
// 입력이 통째로 지워진다(QA 12-01 §7). ★maxlength 9 — '471-829'·'471 829' 처럼 받아 적은 꼴이 잘리지 않게(숫자만 쓴다, resolveCode)
function renderKeepingInput() {
  const keep = ['loginCode', 'loginPass', 'loginSearch'].map(id => document.getElementById(id)).filter(Boolean)
    .map(el => ({ id: el.id, value: el.value, focus: document.activeElement === el, at: el.selectionStart }));
  renderLogin();
  for (const k of keep) {
    const el = document.getElementById(k.id);
    if (!el) continue;
    el.value = k.value;
    if (k.focus) { el.focus(); try { el.setSelectionRange(k.at, k.at); } catch { /* 비밀번호 칸 등 */ } }
  }
}

// ── 초기화: 검색 input(타이핑)·Enter는 위임 리스너로 (click 위임과 별도) ──
export function initLoginMulti() {
  const panel = document.getElementById('loginPanel');
  if (!panel) return;
  // 현장이 하나뿐이면 '현장 선택' 단계를 건너뛰고 바로 사용자 카드(회장·부회장·소장) — 기존 로그인 흐름.
  // 1곳짜리 목록은 한 번 더 누르게 만들 뿐이고, 그 자체로 "다른 데도 있나?"를 묻게 한다.
  if (SITES.length === 1) { st.site = SITES[0]; st.uidx = defaultUidx(SITES[0]); }

  // 초대링크(?c=코드)로 들어온 경우 — 코드를 자동으로 풀고 주소창에서 지운다.
  // 주소창에 남겨두면 화면 공유·즐겨찾기로 코드가 새어 나간다.
  // 데모 목록은 코드 없이 받아 온다 — 실패해도 로그인 화면은 그대로 뜬다(치명적이지 않다)
  fetchWithTimeout(DEMO_FN, {}, DEMO_TIMEOUT_MS)
    .then(r => r.json())
    .then(d => { if (Array.isArray(d.demos) && d.demos.length) { DEMOS = d.demos; renderKeepingInput(); } })
    .catch(e => console.warn('데모 목록 로드 실패:', e));

  const qsCode = new URLSearchParams(location.search).get('c');
  if (qsCode) {
    history.replaceState(null, '', location.pathname + location.hash);
    renderLogin();
    resolveCode(qsCode, document.getElementById('loginCodeErr'));
  }
  panel.addEventListener('input', (e) => {
    if (e.target && e.target.id === 'loginSearch') {
      st.query = e.target.value;
      const list = document.getElementById('loginSiteList');
      if (list) list.innerHTML = siteListInner(); // 목록만 갱신 → 검색창 포커스 유지
    }
  });
  panel.addEventListener('keydown', (e) => {
    // 현장 코드 칸도 Enter 로 불러온다(QA 12-01 §7 — 6자리를 다 치고 Enter 를 눌러도 아무 일이 없었다)
    if (e.key === 'Enter' && !e.isComposing && e.target && e.target.id === 'loginCode') {
      e.preventDefault();
      panel.querySelector('[data-action="loginResolveCode"]')?.click();
      return;
    }
    if (e.key === 'Enter' && e.target && e.target.id === 'loginPass') {
      e.preventDefault();
      const btn = panel.querySelector('[data-action="doLogin"]');
      if (btn) btn.click();
    }
  });
  renderLogin();
}
