// ============================================
// 관리단 '이번 주' 화면 (2026-11-18 · 1단계: 읽기 전용)
//   관리단(회장·부회장)이 로그인하면 처음 보는 화면. 지금도 읽을 수 있는 데이터만 모은다 —
//   보안규칙 변경 없음 · AI 없음 · 어디에도 쓰지 않는다. 설계: docs/관리단_화면_통합안_20261116.md
//   ★업무일지 본문은 보여 주지 않는다(적힌 날 수만) — 윗선 지시·통화 기록이 일지에 남는다(api/records.js 머리 주석).
//   ★'기록 없는 날'은 그때그때 계산만 한다. DB에 쓰지 않는다(운영 가이드 관문 #4).
//   계산은 officerWeekModel.js(순수 함수), 여기는 읽기와 그리기만.
// ============================================
import { aptCol } from '../api/firebase.js';
import { state } from '../store.js';
import { html } from '../utils/dom.js';
import { withTimeout, getTodayStr, dateKo } from '../utils/date.js';
import { buildWeek, weekRange } from './officerWeekModel.js';

const LOAD_CAP_MS = 15000;   // Firestore get()도 오프라인이면 오래 매달린다(§4.13) — 천장
const CARRY_SHOW = 10;
let loadSeq = 0;             // 다시 눌러 겹친 조회는 마지막 것만 그린다

// ★'!=' 쿼리를 쓰지 않는다 — 그 필드가 없는 옛 문서를 결과에서 조용히 뺀다(maintAutogen.js isVisibleMaint 주석).
//   민원·법정점검은 걸러 읽지 않고 통째로 읽어 화면에서 가른다(orderBy 도 그 필드가 없는 문서를 뺀다).
//   ponytail: 민원 500건·법정점검 200건까지. 넘으면 오래된 미완료가 빠질 수 있다 — 그때는 date 범위 쿼리로 나눌 것.
async function fetchWeek(today, start) {
    const docs = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const [ap, cp, mh, wl, lc, ev] = await Promise.all([
        aptCol('approvals').orderBy('timestamp', 'desc').limit(50).get(),   // 결재함(approvals.js)과 같은 범위
        aptCol('complaints').limit(500).get(),
        aptCol('maintHistory').where('date', '>=', start).get(),
        aptCol('workLogs').where('date', '>=', start).get(),
        aptCol('legalCheckups').limit(200).get(),
        aptCol('events').where('date', '>=', today).limit(100).get(),
    ]);
    return { approvals: docs(ap), complaints: docs(cp), maint: docs(mh), logs: docs(wl), legal: docs(lc), events: docs(ev) };
}

export async function onWeekTabEnter() {
    const box = document.getElementById('weekBody');
    if (!box) return;
    const my = ++loadSeq;
    const today = getTodayStr();
    if (!box.childElementCount) box.innerHTML = html`<p class="ow-empty">불러오는 중…</p>`;
    try {
        const data = await withTimeout(fetchWeek(today, weekRange(today).start), LOAD_CAP_MS, '이번 주 현황 조회 시간 초과');
        if (my !== loadSeq) return;
        box.innerHTML = renderWeek(buildWeek({ today, role: state.currentUserRole, ...data }));
    } catch (e) {
        if (my !== loadSeq) return;
        console.error('이번 주 불러오기 실패:', e);
        box.innerHTML = html`<div class="card ow-sec"><p class="ow-empty">이번 주 현황을 불러오지 못했어요. 연결을 확인하고 다시 눌러 주세요.</p>
            <button type="button" class="btn-sub" data-action="changeTab" data-tab="tabWeek">다시 불러오기</button></div>`;
    }
}

const row = (title, meta, stat) => html`
    <div class="appr-row ow-row"><div style="min-width:0;"><div class="appr-ttl">${title}</div><div class="appr-meta">${meta}</div></div>
    <span class="appr-stat">${stat}</span></div>`;
const section = (title, count, body, extra = '') => html`
    <section class="card ow-sec${extra}"><h3 class="ow-h">${title}${count ? html` <span class="ow-n">${count}</span>` : ''}</h3>${body}</section>`;
const ddayText = (n) => (n < 0 ? `${-n}일 지남` : n === 0 ? '오늘' : `D-${n}`);

function renderWeek(m) {
    const r = m.routine;
    const askRows = m.ask.map((a) => html`
        <div class="appr-row" role="button" tabindex="0" data-action="changeTab" data-tab="tab6" data-approval-tab="pending">
            <div style="min-width:0;"><div class="appr-ttl">${a.title}</div><div class="appr-meta">결재 요청${a.date ? ` · ${dateKo(a.date)}` : ''}</div></div>
            <span class="appr-stat mine">보기 ›</span></div>`);
    const carryRows = m.carry.slice(0, CARRY_SHOW).map((c) =>
        row(c.title, c.date ? `민원 · ${dateKo(c.date)} 접수 · ${c.days}일째` : '민원 · 접수일 없음', c.status));
    const more = m.carry.length > CARRY_SHOW ? html`<p class="ow-empty">외 ${m.carry.length - CARRY_SHOW}건</p>` : '';

    return html`<div class="ow-wrap">
        <div class="ow-head"><h2>이번 주</h2><p>${dateKo(m.start, { weekday: true })} ~ ${dateKo(m.end, { weekday: true })}</p></div>
        ${m.ask.length ? section('확인 부탁드려요', m.ask.length, askRows, ' ow-ask') : ''}
        ${section('이번 주 특이사항', m.issues.length, m.issues.length
            ? m.issues.map((i) => row(i.title, `${i.kind} · ${dateKo(i.date)}`, i.status))
            : html`<p class="ow-empty">이번 주에 접수된 민원·보수 기록이 없습니다.</p>`)}
        ${section('지난주부터 이어지는 일', m.carry.length, m.carry.length
            ? html`${carryRows}${more}` : html`<p class="ow-empty">끝나지 않은 지난 민원이 없습니다.</p>`)}
        ${section('다가오는 일정', 0, m.upcoming.length
            ? m.upcoming.map((u) => row(u.title, `${u.kind} · ${dateKo(u.date)}`, ddayText(u.dday)))
            : html`<p class="ow-empty">한 달 안에 잡힌 점검·일정이 없습니다.</p>`)}
        ${section('평소 업무', 0, html`
            <div class="ow-kv"><span>업무일지</span><b>${r.writtenDays}일 기록</b></div>
            <div class="ow-kv"><span>기록 없는 날 (평일)</span><b>${r.missingDays.length ? r.missingDays.map((d) => dateKo(d)).join(', ') : '없음'}</b></div>
            <div class="ow-kv"><span>민원</span><b>${r.received}건 접수 · ${r.resolved}건 완료</b></div>`)}
    </div>`;
}
