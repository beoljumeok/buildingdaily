// ============================================
// 표준 관리일지 (6b · 읽기전용) — 그날의 workLogs·complaints·설비점검을 ①~⑤ 골격에 자동 배치
//   소장은 이 서식을 채우지 않는다. 검토·서명·인쇄만. (클로드 디자인 TURN 6)
// ============================================
import { state } from '../store.js';
import { html } from '../utils/dom.js';
import { getTodayStr } from '../utils/date.js';

const STD_FACILITIES = ['승강기', '소방설비', '급배수', '전기설비', '냉난방'];
const WD = '일월화수목금토';

export function onStdLogTabEnter() {
    const today = getTodayStr(); // YYYY-MM-DD
    const d = new Date(today + 'T00:00:00');
    const site = document.getElementById('sbLogoSub');
    document.getElementById('stdlogSite').textContent = site ? site.textContent : '';
    document.getElementById('stdlogDate').textContent =
        `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()} (${WD[d.getDay()]})`;

    // ① 시설물 점검 — 오늘 세션에서 포착한 설비 상태(메모리). 없으면 전부 미기재(추측 금지)
    // ponytail: 영속화 전이라 새로고침하면 미기재로 돌아감 — Firestore 저장은 다음 슬라이스
    const insp = state.todayInspectionSaved || [];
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

    // ② 금일 실시 업무 — 오늘 날짜 workLogs 문서의 줄들을 "1. … 2. …"로
    const log = (state.logsData || []).find(l => l.date === today);
    const lines = log ? (log.content || '').split('\n').map(s => s.replace(/^[-—•\s]+/, '').trim()).filter(Boolean) : [];
    document.getElementById('stdlogWork').innerHTML = lines.length
        ? html`${lines.map((s, i) => `${i + 1}. ${s}`).join(' ')}`
        : '기재 없음';

    // ③ 민원 접수·처리 — 오늘 접수분 + 아직 처리중인 과거 건
    const comps = (state.complaintsData || []).filter(c => c.date === today || c.status !== '완료');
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
