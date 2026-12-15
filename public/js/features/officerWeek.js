// ============================================
// 관리단 '이번 주' 화면 (2026-11-18 · 1단계: 읽기 전용)
//   관리단(회장·부회장)이 로그인하면 처음 보는 화면. 지금도 읽을 수 있는 데이터만 모은다 —
//   보안규칙 변경 없음 · AI 없음 · 어디에도 쓰지 않는다. 설계: docs/관리단_화면_통합안_20261116.md
//   ★업무일지 본문은 보여 주지 않는다(쓴 날만) — 윗선 지시·통화 기록이 일지에 남는다(api/records.js 머리 주석).
//   ★'미작성'은 그때그때 계산만 한다. DB에 쓰지 않는다(운영 가이드 관문 #4).
//   계산은 officerWeekModel.js(순수 함수), 여기는 읽기와 그리기만.
//   화면 문법: SaaS 그룹웨어 대시보드 — 숫자 타일 + 위젯 + 태그. 문장형 안내 문구는 쓰지 않는다(11-18 사용자).
// ============================================
import { aptCol } from '../api/firebase.js';
import { state } from '../store.js';
import { html, nl2br } from '../utils/dom.js';
import { withTimeout, getTodayStr, formatNumber } from '../utils/date.js';
import { buildWeek, weekRange } from './officerWeekModel.js';

const LOAD_CAP_MS = 15000;   // Firestore get()도 오프라인이면 오래 매달린다(§4.13) — 천장
const ASK_SHOW = 3;          // 결재 대기는 최근 3건만 — 나머지는 결재함(11-18)
const ASK_STALE_DAYS = 30;   // 결재 경과일은 30일부터 빨강 — 7일로 두면 밀린 현장은 목록 전체가 경고색(11-18 시안 검토)
                             // ponytail: 민원은 본사와 같은 7일(STALE_COMPLAINT_DAYS)을 그대로 쓴다 — 둘을 하나로 묶지 말 것
const CARRY_SHOW = 8;
let loadSeq = 0;             // 다시 눌러 겹친 조회는 마지막 것만 그린다

// ★'!=' 쿼리를 쓰지 않는다 — 그 필드가 없는 옛 문서를 결과에서 조용히 뺀다(maintAutogen.js isVisibleMaint 주석).
//   민원·법정점검은 걸러 읽지 않고 통째로 읽어 화면에서 가른다(orderBy 도 그 필드가 없는 문서를 뺀다).
//   ponytail: 민원·법정점검 전량(상한 없음 — 500·200건에서 오래된 미완료가 빠졌다, QA 12-01 §9). 천 건대면 date 범위 쿼리로 나눌 것.
async function fetchWeek(today, start) {
    const docs = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const [ap, cp, mh, wl, lc, ev] = await Promise.all([
        aptCol('approvals').orderBy('timestamp', 'desc').get(),   // 결재함(approvals.js)과 같은 범위 — 상한 없음(approvals.js 주석)
        aptCol('complaints').get(),
        aptCol('maintHistory').where('date', '>=', start).get(),
        aptCol('workLogs').where('date', '>=', start).get(),
        aptCol('legalCheckups').get(),
        aptCol('events').where('date', '>=', today).limit(100).get(),
    ]);
    return { approvals: docs(ap), complaints: docs(cp), maint: docs(mh), logs: docs(wl), legal: docs(lc), events: docs(ev) };
}

// 지난주 — 그 주에 있었던 일만 읽는다. date 범위 쿼리라 날짜 칸이 없거나 깨진 문서는 빠지는데,
//   그런 문서는 어느 주에도 넣을 수 없어 계산(inWeek)에서도 어차피 빠진다.
async function fetchPast(start, end) {
    const docs = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const [ap, cp, mh, wl] = await Promise.all(['approvals', 'complaints', 'maintHistory', 'workLogs']
        .map((col) => aptCol(col).where('date', '>=', start).where('date', '<=', end).get()));
    return { approvals: docs(ap), complaints: docs(cp), maint: docs(mh), logs: docs(wl) };
}

let weekOffset = 0;   // 0 = 이번 주, -1 = 지난주 … 탭에 들어올 때마다 이번 주로 돌아온다
const DAY_MS = 864e5;
const shiftDate = (d, days) => new Date(Date.parse(d + 'T00:00:00Z') + days * DAY_MS).toISOString().slice(0, 10);
const weekLabel = (n) => (n === 0 ? '이번 주' : n === -1 ? '지난주' : `${-n}주 전`);

// 상단바 ‹ › (index.html .topbar-week · main.js weekShift). 앞날 주는 없다 — › 는 이번 주에서 숨는다(자리는 남긴다)
export function shiftWeek(el) {
    weekOffset = Math.min(0, weekOffset + Number(el.dataset.shift || 0));
    return loadWeek();
}

export function onWeekTabEnter() {
    weekOffset = 0;
    return loadWeek();
}

async function loadWeek() {
    const box = document.getElementById('weekBody');
    if (!box) return;
    const my = ++loadSeq;
    const today = getTodayStr();
    const offset = weekOffset;
    const weekOf = shiftDate(today, offset * 7);
    const { start, end } = weekRange(weekOf);
    // 상단바 — 범위·제목은 조회 전에 바로 바꾼다(누른 게 먹혔는지 바로 보이게)
    const range = document.getElementById('topbarWeekRange');
    if (range) range.textContent = `${md(start)} – ${md(end)}`;
    const label = document.getElementById('topbarLabel');
    if (label) label.textContent = weekLabel(offset);
    const next = document.getElementById('weekNextBtn');
    if (next) next.style.visibility = offset < 0 ? 'visible' : 'hidden';
    if (!box.childElementCount || offset !== 0) box.innerHTML = html`<p class="ow-none">불러오는 중…</p>`;
    try {
        const data = await withTimeout(offset === 0 ? fetchWeek(today, start) : fetchPast(start, end),
            LOAD_CAP_MS, '주간 현황 조회 시간 초과');
        if (my !== loadSeq) return;
        const m = buildWeek({ today, weekOf, role: state.currentUserRole, ...data });
        lookup = new Map([...data.complaints.map((c) => [`민원:${c.id}`, c]), ...data.maint.map((x) => [`보수:${x.id}`, x])]);
        box.innerHTML = offset === 0 ? renderWeek(m) : renderPast(m);
    } catch (e) {
        if (my !== loadSeq) return;
        console.error('이번 주 불러오기 실패:', e);
        box.innerHTML = html`<div class="ow-card ow-err"><span>불러오지 못함</span>
            <button type="button" class="btn-sub" data-action="weekShift" data-shift="0">다시 시도</button></div>`;
    }
}

const md = (d) => (d ? `${Number(d.slice(5, 7))}.${Number(d.slice(8, 10))}` : '—');
const mdKo = (d) => (isDay(d) ? `${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일` : '—');
const KIND_OFC = { 지출: '지출품의', 기안: '공문' };   // 12-06 시안 — 관리단 화면의 종류 말
const kindTag = (k) => tag(KIND_OFC[k] || k, ' kind');
const thead = (...cols) => html`<li class="ow-thead" aria-hidden="true">${cols.map((c) => html`<span>${c}</span>`)}</li>`;
const tag = (text, cls = '') => html`<span class="ow-tag${cls}">${text}</span>`;
const dday = (n) => (n < 0 ? tag(`D+${-n}`, ' warn') : n === 0 ? tag('D-day', ' strong') : tag(`D-${n}`));
const none = html`<p class="ow-none">없음</p>`;
const toAppr = html.raw('data-action="changeTab" data-tab="tab6" data-approval-tab="pending"');

// order = 휴대폰 한 줄 순서(결재 대기가 맨 위). PC 에서는 좌우 열 안의 순서로만 쓰인다
const card = (order, title, count, body, right = '') => html`
    <section class="ow-card" style="order:${order}">
        <header class="ow-card-h"><h3>${title}</h3>${count == null ? '' : html`<span class="ow-count">${count}</span>`}${right}</header>
        ${body}</section>`;
const rowInner = (lead, title, sub, right) => html`${lead}<div class="ow-item-main"><div class="ow-item-t">${title}</div>${sub ? html`<div class="ow-item-s">${sub}</div>` : ''}</div>
    <div class="ow-item-r">${right}</div>`;
const item = (...a) => html`<li class="ow-item">${rowInner(...a)}</li>`;
// 누르면 그 자리에서 펼쳐지는 줄 — 네이티브 <details>. 겹쳐 뜨는 판을 쓰지 않는 이유: .main-content 의 글자 확대(zoom)
//   안에서 position:fixed + vh 는 화면 밖으로 밀린다(운영 가이드 §9 보수 이력 서랍). 펼침은 그 함정이 없다.
const itemX = (detail, ...a) => html`<li class="ow-li"><details><summary class="ow-item">${rowInner(...a)}<span class="ow-chev" aria-hidden="true">›</span></summary>
    <div class="ow-detail" data-viewer-group>${detail}</div></details></li>`;   // 사진 보기에서 전·후를 한 묶음으로 넘긴다

// ── 한 건 보기(11-19) — 읽기 전용. 이미 적힌 칸만 보여 준다 ──
//   ★메모(소장이 적은 처리 메모·보수 메모)는 넣지 않는다 — 관리단에게 보일지 사용자 결정 전(윗선 지시·통화가 섞일 수 있다)
let lookup = new Map();   // '민원:id' · '보수:id' → 원본 문서. 그릴 때 채운다
const SUBJECT = { tenant: '임차인', visitor: '건물이용자', agency: '외부기관' };   // complaints.js SUBJECT_LABELS 와 같은 글자
const str = (v) => String(v ?? '').trim();
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
// https 주소만 — 옛 문서의 빈 값·base64 는 빼고, 다른 스킴은 img 에 넣지 않는다
const photoUrls = (a) => (Array.isArray(a) ? a : []).filter((u) => typeof u === 'string' && u.startsWith('https://'));
const photoGrid = (label, urls) => (urls.length ? html`<div class="ow-ph"><span>${label} 사진 ${urls.length}</span><div class="ow-photos">${urls.map((u) =>
    html`<img src="${u}" alt="${label} 사진" loading="lazy" data-action="openImageViewer">`)}</div></div>` : '');
const dl = (pairs) => html`<dl class="ow-dl">${pairs.filter(([, v]) => v).map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>`;

function detailOf(kind, id, shownTitle) {
    const d = lookup.get(`${kind}:${id}`);
    if (!d) return none;
    if (kind === '민원') {
        const body = str(d.content);
        // ★subjectSub(민원인 성명)는 넣지 않는다 — 입주민 개인정보. 유형·호수까지만
        return html`${dl([['위치', [SUBJECT[d.subjectType], str(d.subjectMain)].filter(Boolean).join(' · ')],
                          ['접수', isDay(d.date) ? md(d.date) : '날짜 없음'], ['상태', d.status || '신규']])}
            ${body && body !== shownTitle ? html`<p class="ow-body">${nl2br(body)}</p>` : ''}${photoGrid('현장', photoUrls(d.photos))}`;
    }
    const amt = Number(d.amount) || 0;
    return html`${dl([['날짜', isDay(d.date) ? md(d.date) : '날짜 없음'], ['업체', str(d.company)],
                      ['금액', amt ? `${formatNumber(amt)}원 · ${d.vatIncluded === false ? 'VAT 별도' : 'VAT 포함'}` : ''],
                      ['선정 이유', Array.isArray(d.reasonTags) ? d.reasonTags.filter(Boolean).join(' · ') : '']])}
        ${photoGrid('전', photoUrls(d.beforePhotos))}${photoGrid('후', photoUrls(d.afterPhotos))}`;
}
const list = (rows, head = '') => (rows.length ? html`<ul class="ow-list">${head}${rows}</ul>` : none);
const kpi = (label, value, foot, link) => (link
    ? html`<button type="button" class="ow-kpi" ${toAppr}><span class="ow-kpi-l">${label}</span><span class="ow-kpi-v">${value}</span><span class="ow-kpi-f">${foot}</span></button>`
    : html`<div class="ow-kpi"><span class="ow-kpi-l">${label}</span><span class="ow-kpi-v">${value}</span><span class="ow-kpi-f">${foot}</span></div>`);

const DAY_LABEL = { done: '작성', miss: '미작성', today: '오늘', off: '—', future: '' };

const issueRow = (i) => itemX(detailOf(i.kind, i.id, i.title), tag(i.kind, ' kind'), i.title, '', html`<span class="ow-date">${mdKo(i.date)}</span>${i.status === '완료' || i.kind === '보수' ? tag('완료', ' done') : ''}`);
const weekStrip = (m) => card(5, '업무일지', null, html`<div class="ow-week">${m.days.map((d) => html`
    <div class="ow-day ${d.state}"><span>${d.dow}</span><b>${Number(d.date.slice(8, 10))}</b><i>${DAY_LABEL[d.state]}</i></div>`)}</div>`,
    html`<span class="ow-card-r">작성 ${m.days.filter((d) => d.state === 'done').length}일</span>`);

// 지난주 — 그 주에 있었던 일만. '결재 대기·진행 중·법정 점검 D-day' 같은 지금 상태는 넣지 않는다(오늘 숫자가 섞이면 헷갈린다)
const titleRow = (m) => html`<div class="ow-ttl"><h1>${weekLabel(weekOffset)}</h1><span class="ow-ttl-m">${mdKo(m.start)} – ${mdKo(m.end)}</span>
    <span class="ow-ttl-r"><button type="button" class="ow-btn" data-action="weekShift" data-shift="-1">‹ 지난주</button>${weekOffset < 0 ? html`<button type="button" class="ow-btn" data-action="weekShift" data-shift="1">다음 주 ›</button>` : ''}</span></div>`;

function renderPast(m) {
    const r = m.routine;
    const maintN = m.issues.filter((i) => i.kind === '보수').length;
    const apprRows = m.submitted.map((a) =>
        item(kindTag(a.kind), a.title, '', html`<span class="ow-date">${mdKo(a.date)}</span>${a.done ? tag(a.statusText) : ''}`));
    return html`<div class="ow">${titleRow(m)}
        <div class="ow-kpis">
            ${kpi('접수 민원', r.received, `완료 ${r.resolved}`)}
            ${kpi('올라온 결재', m.submitted.length, `승인 ${m.submitted.filter((a) => a.statusText === '최종 승인').length}`)}
            ${kpi('시설 보수', maintN, '—')}
            ${kpi('일지 작성', `${r.writtenDays}일`, `미작성 ${r.missingDays.length}일`)}
        </div>
        <div class="ow-grid">
            <div class="ow-col">
                ${card(1, '민원·보수', m.issues.length, list(m.issues.map(issueRow)))}
                ${weekStrip(m)}
            </div>
            <div class="ow-col">
                ${card(2, '올라온 결재', m.submitted.length, list(apprRows))}
            </div>
        </div>
    </div>`;
}

function renderWeek(m) {
    const k = m.kpi;
    const ln = k.legalNext;
    const legalValue = !ln ? '—' : ln.dday < 0 ? `D+${-ln.dday}` : ln.dday === 0 ? 'D-day' : `D-${ln.dday}`;

    // 줄을 누르면 그 문서가 바로 열린다(12-14 사용자 "정보 배치") — 목록만 보이고 못 누르던 줄이었다
    const askRows = m.ask.slice(0, ASK_SHOW).map((a) => html`<li class="ow-item ow-tap" role="button" tabindex="0" data-action="changeTab" data-tab="tab6" data-approval-tab="pending" data-open-id="${a.id}">${rowInner(kindTag(a.kind), a.title, '', html`<span class="ow-date">${mdKo(a.date)}</span>${a.days == null ? '' : tag(`${a.days}일`, a.days >= ASK_STALE_DAYS ? ' warn' : '')}`)}</li>`);
    // 민원·보수 — 상태 태그는 '완료'만. 처리중·신규는 붙이지 않는다(11-18 사용자) — 진행 중인 건 '진행 중' 칸이 따로 보여 준다
    const issueRows = m.issues.map(issueRow);
    const carryRows = m.carry.slice(0, CARRY_SHOW).map((c) =>
        itemX(detailOf('민원', c.id, c.title), '', c.title, c.date ? `${md(c.date)} 접수` : '접수일 없음', html`${c.days == null ? '' : tag(`${c.days}일`, c.days > 7 ? ' warn' : '')}${tag(c.status)}`));
    const schedRows = m.upcoming.map((u) =>
        item(html`<span class="ow-dblk"><b>${md(u.date)}</b><small>${u.kind}</small></span>`, u.title, '', dday(u.dday)));

    const siteName = (document.getElementById('sbLogoSub')?.textContent || '관리단').trim();
    const heroTitle = m.ask.length ? `결재 기다리는 문서 ${m.ask.length}건` : '결재 기다리는 문서가 없어요';
    const heroSub = m.ask.length ? '확인 후 바로 승인·반려하실 수 있어요' : '새 결재가 올라오면 여기에 표시돼요';

    // 페이지 제목 줄은 두지 않는다 — 상단바가 이미 '이번 주'라 두 번 나왔다(11-18 시안 검토)
    return html`<div class="ow">${titleRow(m)}
        <div class="ow-c-hero">
            <div class="ow-c-top">
                <span class="ow-c-site">${siteName}</span>
                <span class="ow-c-range">${mdKo(m.start)} – ${mdKo(m.end)}</span>
            </div>
            <div class="ow-c-kicker">이번 주 결재 브리핑</div>
            <div class="ow-c-title">${heroTitle}</div>
            <div class="ow-c-sub">${heroSub}</div>
        </div>
        <div class="ow-kpis">
            ${kpi('결재 대기', k.pending, k.pending ? `가장 오래된 것 ${k.oldest}일` : '—', true)}
            ${kpi('이번 주 민원', k.received, `완료 ${k.resolved}`)}
            ${kpi('진행 중 민원', k.open, `지난주 이전 ${m.carry.length}`)}
            ${kpi('법정 점검', legalValue, ln ? ln.title : '—')}
        </div>
        <div class="ow-grid">
            <div class="ow-col">
                ${card(1, '결재 대기', m.ask.length, list(askRows, thead('구분', '제목', '기안일', '대기일수')),
                    html`<button type="button" class="ow-more" ${toAppr}>결재함에서 보기</button>`)}
                ${card(2, '이번 주 민원·보수', m.issues.length, list(issueRows, thead('구분', '내용', '날짜', '상태')))}
                ${card(3, '진행 중', m.carry.length, html`${list(carryRows, thead('', '내용', '경과', '상태'))}${m.carry.length > CARRY_SHOW ? html`<p class="ow-none">+${m.carry.length - CARRY_SHOW}</p>` : ''}`)}
            </div>
            <div class="ow-col">
                ${weekStrip(m)}
                ${card(4, '일정', m.upcoming.length, list(schedRows))}
            </div>
        </div>
    </div>`;
}
