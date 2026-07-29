// ============================================
// 표준 관리일지 (6b · 읽기전용) — 그날의 workLogs·complaints·설비점검을 ①~⑤ 골격에 자동 배치
//   소장은 이 서식을 채우지 않는다. 검토·서명·인쇄만. (클로드 디자인 TURN 6)
//   S5: 설비 점검은 workLogs 날짜 문서의 inspection 필드에서 읽음(영속) — 세션 메모리는 당일 폴백
//   날짜 이동(‹ 전날/다음 ›)으로 과거 일지도 같은 서식으로 열람 — 감사·증빙 용도
// ============================================
import { state } from '../store.js';
import { aptCol } from '../api/firebase.js';
import { html } from '../utils/dom.js';
import { getTodayStr } from '../utils/date.js';

const STD_FACILITIES = ['승강기', '소방설비', '급배수', '전기설비', '냉난방'];
const WD = '일월화수목금토';

export async function onStdLogTabEnter(dateStr) {
    // 인자 없이(탭 진입) 열면 항상 오늘 — 지난 조회 날짜가 눌어붙지 않게
    const today = getTodayStr();
    const date = dateStr || today;
    state.stdlogDate = date;
    const d = new Date(date + 'T00:00:00');
    const site = document.getElementById('sbLogoSub');
    document.getElementById('stdlogSite').textContent = site ? site.textContent : '';
    document.getElementById('stdlogDate').textContent =
        `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()} (${WD[d.getDay()]})`;
    // 오늘을 보는 중엔 '다음 ›' 숨김 (미래 일지는 없다)
    const nextBtn = document.getElementById('stdlogNextBtn');
    if (nextBtn) nextBtn.style.visibility = date < today ? 'visible' : 'hidden';

    // 그 날짜의 일지 문서(내용 + 설비 점검)를 서버에서 직접 읽음
    let logDoc = null;
    try {
        const snap = await aptCol('workLogs').where('date', '==', date).limit(1).get();
        if (!snap.empty) logDoc = snap.docs[0].data();
    } catch (e) { console.error('표준일지 로드 실패:', e); }

    // ① 시설물 점검 — 문서의 inspection 필드(영속). 오늘 것이 아직 저장 전이면 세션 메모리 폴백.
    //   없으면 전부 미기재(추측 금지 — 법정 증거)
    const insp = (logDoc && Array.isArray(logDoc.inspection)) ? logDoc.inspection
        : (date === today ? (state.todayInspectionSaved || []) : []);
    const byFac = {};
    for (const f of insp) byFac[f.facility] = f;
    const alias = { '소방': '소방설비', '전기': '전기설비' }; // 6a 추출명 → 서식 표기
    for (const k of Object.keys(alias)) if (byFac[k]) byFac[alias[k]] = byFac[k];
    const inspRows = STD_FACILITIES.map(fac => {
        const f = byFac[fac];
        if (!f || f.status === '미기재') return html`<div class="stdlog-tr"><div class="c-fac">${fac}</div><div class="c-st st-na">미기재</div><div class="c-note"></div></div>`;
        if (f.status === '이상') return html`<div class="stdlog-tr bad"><div class="c-fac">${fac}</div><div class="c-st st-bad">이상</div><div class="c-note">${f.note}</div></div>`;
        return html`<div class="stdlog-tr"><div class="c-fac">${fac}</div><div class="c-st">정상</div><div class="c-note"></div></div>`;
    });
    document.getElementById('stdlogInsp').innerHTML =
        html`<div class="stdlog-tr stdlog-th"><div class="c-fac">설비</div><div class="c-st">상태</div><div class="c-note">비고</div></div>${inspRows}`;

    // ② 실시 업무 — 그 날짜 workLogs 문서의 줄들을 "1. … 2. …"로
    const lines = logDoc ? (logDoc.content || '').split('\n').map(s => s.replace(/^[-—•\s]+/, '').trim()).filter(Boolean) : [];
    document.getElementById('stdlogWork').innerHTML = lines.length
        ? html`${lines.map((s, i) => `${i + 1}. ${s}`).join(' ')}`
        : '기재 없음';

    // ③ 민원 접수·처리 — 그 날짜 접수분 + (오늘 볼 때만) 아직 처리중인 과거 건
    const comps = (state.complaintsData || []).filter(c => c.date === date || (date === today && c.status !== '완료'));
    const compRows = comps.slice(0, 8).map(c => {
        const done = c.status === '완료';
        const label = (c.title || c.content || '').split('\n')[0];
        return html`<div class="stdlog-tr c2"><div class="c-txt${done ? ' done' : ''}">${label}</div><div class="c-stat"><span class="stat ${done ? 'gray' : 'red'}">${done ? '완결' : '처리중'}</span></div></div>`;
    });
    document.getElementById('stdlogComp').innerHTML = compRows.length
        ? html`${compRows}`
        : html`<div class="stdlog-tr c2"><div class="c-txt done">접수된 민원 없음</div></div>`;

    // ④ 특이사항 — ①의 이상 항목 자동 승격
    const bad = insp.filter(f => f.status === '이상');
    document.getElementById('stdlogNote').innerHTML = bad.length
        ? html`${bad.map(f => `${f.facility} ${f.note || '이상'}`).join(' · ')} <span class="stdlog-dim">(①의 이상 항목에서 자동 승격)</span>`
        : '해당 없음';

    // ⑤ 익일 예정 — 데이터 소스 없음(기재 없음 고정). ponytail: 예정 추출은 별도 트랙
}

// S4: 앱 셸(고정 높이 flex 레이아웃)이 Chromium 인쇄 파이프라인에서 백지를 만들어
// 통짜 window.print() 대신 새 창 인쇄로 우회 — 서식 DOM + styles.css만 실은 깨끗한 문서.
// (monthlyReport 인쇄와 같은 패턴. @media print 보정은 Ctrl+P 대비로 유지)
export function printStdLog() {
    const docEl = document.querySelector('.stdlog-doc');
    if (!docEl) return;
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>관리일지</title>
<link rel="stylesheet" href="${location.origin}/styles.css">
<style>@page{size:A4;margin:10mm} body{background:#fff;margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.stdlog-doc{display:block;box-shadow:none;border:none;border-radius:0;max-width:none}</style>
</head><body>${docEl.outerHTML}</body></html>`);
    w.document.close();
    // 스타일시트 로드 대기 + 타이머 폴백 (onload가 안 오는 드문 케이스 대비)
    let printed = false;
    const go = () => { if (printed) return; printed = true; w.focus(); w.print(); };
    w.onload = go;
    setTimeout(go, 700);
}

// ‹ 전날 / 다음 › — 오늘 이후로는 못 감
export function shiftStdLogDate(delta) {
    const cur = state.stdlogDate || getTodayStr();
    const d = new Date(cur + 'T00:00:00');
    d.setDate(d.getDate() + delta);
    const next = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (next > getTodayStr()) return;
    onStdLogTabEnter(next);
}
