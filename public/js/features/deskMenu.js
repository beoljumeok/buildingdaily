// 소장 데스크톱 그룹웨어식(ui-v2) 메뉴 열 — 시안 scratch/mobile-gw-1207/소장-데스크톱-시안.html 의 220 열.
// 레일 항목(업무 기록·점검·일정·문서·결재)마다: 파란 단추 하나 + 묶음 제목 + 항목. 항목은 기존 화면·기존 단추로 간다(새 기능 없음).
// 보이기는 CSS 가 정한다(body.ui-v2 · 901px 이상 · 관리단 제외). 휴대폰·파일럿에선 이 열이 그려져도 숨는다.
// ponytail: 건수는 탭을 옮길 때만 다시 센다 — 같은 화면에 머무는 동안 새 민원·결재가 와도 옛 숫자. 실시간이 필요하면 today.js 구독에서 renderDeskMenu 를 부를 것
import { state } from '../store.js';
import { newRejects } from './approvalStatus.js';
import { html } from '../utils/dom.js';

const GROUPS = [
    { rail: 'tab2', title: '업무 기록', tabs: ['tab2', 'tabStdLog', 'tab3', 'tabMaint'],
      btn: { label: '+ 민원 접수', tab: 'tab2', v2: 'c:new' },
      sec: [['기록', [['업무일지', 'tab2'], ['표준 관리일지', 'tabStdLog'], ['타임라인', 'tab3'], ['보수 이력', 'tabMaint']]],
            ['민원', [['진행중', 'tab2', 'c:진행중', () => state.todayComplaints?.length], ['완료', 'tab2', 'c:완료']]]] },
    { rail: 'tabSafety', title: '점검·일정', tabs: ['tabSafety', 'tab1'],
      btn: { label: '+ 새 점검 일정', tab: 'tabSafety', v2: 's:new' },
      sec: [['법정 점검', [['다가오는 점검', 'tabSafety', '', () => state.todaySafety?.length], ['지난 점검', 'tabSafety', 's:past'], ['설비로 일정 만들기', 'tabSafety', 's:profile']]],
            ['일정', [['캘린더', 'tab1']]]] },
    { rail: 'tab6', title: '문서·결재', tabs: ['tab6', 'tab4', 'tabNotice', 'tab8', 'tab5', 'tab7', 'tabMonthly'],
      btn: { label: '+ 새 문서', pop: 'v2NewDoc' },
      sec: [['결재', [['진행중', 'tab6', 'a:pending', () => state.todayApprovalCount], ['완료', 'tab6', 'a:finalized'], ['반려', 'tab6', 'a:rejected', () => newRejects(state.todayRejects).length]]],
            ['종류', [['기안', 'tab4'], ['공고문', 'tabNotice'], ['지출품의', 'tab8'], ['회의록', 'tab7']]],
            ['보고서', [['월별 보고서', 'tabMonthly']]]] },
];

// 지금 화면에서 '켜진' 항목인지 — 같은 탭에 항목이 여럿이면(민원·결재 상태) 화면 상태로 가른다
function isOn(tab, v2, cur) {
    if (tab !== cur && !(tab === 'tab7' && cur === 'tab5')) return false;
    const c = document.getElementById('tab2')?.dataset.v2c;
    if (tab === 'tab2') return v2 ? (v2 === 'c:' + c) : !c;
    if (tab === 'tab6') return v2 === 'a:' + (document.querySelector('#tab6 .record-complaint-tab.active')?.dataset.tab || 'pending');
    if (tab === 'tabSafety') return !v2;
    return true;
}

export function renderDeskMenu(cur) {
    const nav = document.getElementById('v2Menu');
    if (!nav) return;
    if (cur !== 'tab2') closeComplaintModal();
    document.querySelector('.tab-pane[data-v2prev]')?.removeAttribute('data-v2prev');   // 화면을 옮기면 미리보기 창은 닫는다
    if (cur !== 'tab6') document.getElementById('tab6')?.removeAttribute('data-v2big');
    const g = GROUPS.find(x => x.tabs.includes(cur));
    nav.hidden = !g;
    if (!g) { nav.replaceChildren(); return; }
    // 하위 화면(모아보기·캘린더·기안 …)에서도 레일은 제 묶음을 켠다
    // 레일 불은 메뉴 묶음을 따른다 — 표준 관리일지는 옛 사이드바에서 '오늘 적기' 아래였어서 그쪽에 불이 남았다
    // ★관리단은 이 열을 안 쓰고 '회의록' 단추가 따로 있다 — 묶음으로 옮기면 회의록을 눌러도 결재함에 불이 켜졌다(12-25)
    if (!document.getElementById('mainDashboard')?.hasAttribute('data-officer')) {
        document.querySelectorAll('.sb6-item.active').forEach(el => el.classList.toggle('active', el.dataset.tab === g.rail));
        document.querySelector(`.sb6-item[data-tab="${g.rail}"]`)?.classList.add('active');
    }
    const b = g.btn;
    nav.innerHTML = html`<h2>${g.title}</h2>
        ${b.pop ? html`<button type="button" class="v2m-new" popovertarget="${b.pop}">${b.label}</button>`
                : html`<button type="button" class="v2m-new" data-action="changeTab" data-tab="${b.tab}" data-v2="${b.v2}">${b.label}</button>`}
        ${g.sec.map(([t, items]) => html`<div class="v2m-g">${t}</div>${items.map(([label, tab, v2 = '', n]) => {
            const cnt = n?.();
            return html`<button type="button" class="v2m-i${isOn(tab, v2, cur) ? ' on' : ''}" data-action="changeTab" data-tab="${tab}" data-v2="${v2}"${isOn(tab, v2, cur) ? html.raw(' aria-current="page"') : ''}>${label}${cnt ? html`<span>${cnt}</span>` : ''}</button>`;
        })}`)}`;
}

function closeComplaintModal() {
    const t2 = document.getElementById('tab2');
    if (t2?.dataset.v2c) delete t2.dataset.v2c;
}

// 항목의 덧붙은 동작 — changeTab(문서 전체 위임)이 끝난 뒤에 한다. nav 에서 먼저 잡히므로 setTimeout 으로 뒤로 미룬다
function afterGo(v2) {
    const [k, v] = v2.split(':');
    const $ = (s) => document.querySelector(s);
    if (k === 'c') {
        document.getElementById('tab2').dataset.v2c = v;
        if (v === 'new') { $('#complaintSubjectMain')?.focus(); }
        else {
            const all = $('#recordAllComplaintDates');   // 메뉴의 '진행중'은 날짜와 상관없는 전체 — 날짜 칸에 묶이면 숫자와 목록이 어긋난다
            if (all && !all.checked) { all.checked = true; all.dispatchEvent(new Event('change', { bubbles: true })); }
            $(`#tab2 .record-complaint-tab[data-tab="${v}"]`)?.click();
        }
    } else if (k === 'a') $(`#tab6 .record-complaint-tab[data-tab="${v}"]`)?.click();
    else if (k === 's') {
        const d = $(v === 'new' ? '#safetyEditForm' : v === 'past' ? '#tabSafety .insp-completed' : '#tabSafety .wf-inspection');
        if (d) { d.open = true; d.scrollIntoView({ block: 'start' }); }
        if (v === 'new') $('#safetyName')?.focus();
    }
    renderDeskMenu(document.querySelector('.tab-pane.active')?.id);
}

export function initDeskMenu() {
    document.getElementById('v2Menu')?.addEventListener('click', (e) => {
        const b = e.target.closest('[data-v2]');
        if (b?.dataset.v2) setTimeout(() => afterGo(b.dataset.v2), 0);
    });
    // 민원 창 닫기 — × · 바깥(회색 막) · Esc
    document.addEventListener('click', (e) => {
        // 문서 미리보기 창(데스크톱 그룹웨어식) — 열 때 resize 를 한 번 내서 미리보기가 창 폭에 맞춰 다시 줄어들게 한다(documentPreviews.js fit)
        const pv = e.target.closest('[data-v2-prev]')?.closest('.tab-pane');
        if (pv) { pv.dataset.v2prev = '1'; dispatchEvent(new Event('resize')); return; }
        const pc = document.querySelector('.tab-pane[data-v2prev]');
        if (pc && (e.target.closest('[data-v2-prev-close]') || e.target === pc)) { delete pc.dataset.v2prev; return; }
        // 문서·결재 '크게 보기' ↔ '‹ 목록' — 미리보기가 새 폭에 맞춰 다시 줄도록 resize 를 한 번 낸다
        if (e.target.closest('[data-v2-big]')) { document.getElementById('tab6').toggleAttribute('data-v2big'); dispatchEvent(new Event('resize')); return; }
        // 결재 목록 고른 줄 표시(다시 그리면 사라진다 — 표시일 뿐이라 괜찮다)
        const ar = e.target.closest('#tab6 .appr-row');
        if (ar) { document.querySelectorAll('#tab6 .appr-row[aria-current]').forEach((r) => r.removeAttribute('aria-current')); ar.setAttribute('aria-current', 'true'); }
        // 캘린더 '+ 일정 추가' — 시안엔 입력칸이 없어 눌렀을 때만 달력 아래에 편다
        if (e.target.closest('[data-v2-cal-add]')) { document.getElementById('tab1').toggleAttribute('data-v2add'); document.getElementById('eventInput')?.focus(); return; }
        // 업무일지 날짜 글자 = 날짜 고르기(숨긴 date 칸의 달력을 연다 · 시안엔 칸이 없다)
        if (e.target.closest('#tab2 .record-date-title') && getComputedStyle(document.getElementById('v2Menu')).display !== 'none') document.getElementById('recordDatePicker')?.showPicker?.();
        if (e.target.closest('[data-v2-close]') || e.target.id === 'tab2' && e.target.dataset.v2c) { closeComplaintModal(); renderDeskMenu('tab2'); }
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') document.querySelector('.tab-pane[data-v2prev]')?.removeAttribute('data-v2prev');
        if (e.key === 'Escape') document.getElementById('tab6')?.removeAttribute('data-v2big');
        if (e.key === 'Escape' && document.getElementById('tab2')?.dataset.v2c) { closeComplaintModal(); renderDeskMenu('tab2'); }
    });
}
