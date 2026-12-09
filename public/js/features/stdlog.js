// ============================================
// 표준 관리일지 (6b · 읽기전용) — 그날의 workLogs·complaints·설비점검을 ①~⑥ 골격에 자동 배치
//   소장은 이 서식을 채우지 않는다. 검토·서명·인쇄만. (클로드 디자인 TURN 6)
//   S5: 설비 점검은 workLogs 날짜 문서의 inspection 필드에서 읽음(영속) — 세션 메모리는 당일 폴백
//   날짜 이동(‹전날 / 다음› / 날짜 바로가기)으로 과거 일지도 같은 서식으로 열람 — 감사·증빙 용도
// ============================================
import { state } from '../store.js';
import { aptCol, auth } from '../api/firebase.js';
import { html, uiConfirm, uiAlert, uiToast, showLoading, hideLoading } from '../utils/dom.js';
import { getTodayStr, fetchWithTimeout, withTimeout } from '../utils/date.js';
import { autoDirectives } from './stdlogDirective.js';

// 4분야 — 각각 소관 법률이 다르면서(모델 v3 §4-1 '법률 축'), 동시에 건축물관리법 정기점검
// (국토부 고시 제2020-361호)의 '기능 유지'·'화재안전'에 통째로 포섭된다(§7-5-2).
// 서식에 근거를 박아두면 "왜 이 4개를 매일 보는가"가 자명해지고, 감사·분쟁 시 그 자체가 증빙이 된다.
//
// ★2026-08-11 소장 인터뷰 반영 — 6분야 → 4분야:
//   ㅇ 급배수 + 냉난방 → '기계설비'로 통합. 소장들이 "카테고리가 많으면 부담"이라 했고,
//     둘 다 기계설비법 소관(4~8군 / 1~3군)이라 법률 축이 안 깨진다. 저수조·집수정·펌프·
//     냉난방이 한 칸으로 들어온다.
//   ㅇ 건축·방수 제거 — "매일 볼 필요가 없다". 누수·방수 기록은 ⑤ 특이사항으로 올라간다.
//     (그 칸만 매일 '미기재'로 남아 서식 전체의 신뢰를 깎던 문제도 같이 사라진다)
const STD_FACILITIES = ['승강기', '소방설비', '기계설비', '전기설비'];
const STD_LAWS = {
    '승강기': '승강기 안전관리법 §31',
    '소방설비': '화재예방법 §24⑤',
    // 통합 칸이라 근거도 둘이다. 기계설비법 8개군(1~3 냉난방·환기 / 4~8 급배수 계열)에
    // 더해, 저수조 위생점검은 수도법 §33이 별도 근거다(모델 v3 §4-1). 한쪽만 적으면 틀린다.
    '기계설비': '기계설비법 1~8군 · 수도법 §33',
    '전기설비': '전기안전관리법 시행규칙 §30',
};
const WD = '일월화수목금토';
const WEATHER_FN = 'https://us-central1-buildingdaily-app.cloudfunctions.net/getWeather';

// 민원이 며칠 넘게 안 끝나면 특이사항으로 올린다. 7일 = 실측에서 온 값
// (민원 평균 처리 2.5일 · 7일내 종결 85%). 3일로 잡으면 정상 처리 건의 15%가 매일 올라와
// 특이사항이 소음이 된다.
const STALE_COMPLAINT_DAYS = 7;

// ── 순수 함수 (scripts/check-stdlog-facility.mjs가 직접 호출해 검증한다) ────────

// ⓪ 그날 점검 기록 → 서식 4분야. today.js가 이미 4분야로 접어서 저장하지만, 2026-08-11 이전에
//   저장된 옛 기록(급배수·냉난방·소방·전기 등 6분야 시절 명칭)이 그대로 남아 있으므로
//   과거 일지를 열 때도 표에 뜨도록 여기서 흡수한다. 지우면 옛 기록이 조용히 사라진다.
// ★여럿이 한 칸으로 모이면 '이상'이 이긴다(2026-11-25). 예전엔 먼저 온 것 하나만 넣어서
//   '급배수 정상 + 냉난방 이상'인 날이 기계설비 '이상 무'로 찍혔다 — 있었던 이상을 서식이 지웠다.
//   둘 다 이상이면 비고를 잇는다(한쪽 비고를 버리지 않는다). 저장된 값은 건드리지 않는다 — 표시만.
const FACILITY_ALIAS = {
    '소방': '소방설비', '전기': '전기설비',
    '급배수': '기계설비', '냉난방': '기계설비', '기계': '기계설비',
};
export function mergeFacilities(insp) {
    const byFac = {};
    for (const f of insp) byFac[f.facility] = f;
    for (const [k, to] of Object.entries(FACILITY_ALIAS)) {
        const f = byFac[k], cur = byFac[to];
        if (!f) continue;
        if (!cur || (f.status === '이상' && cur.status !== '이상')) byFac[to] = f;
        else if (f.status === '이상' && cur.status === '이상' && f.note && f.note !== cur.note) {
            byFac[to] = { ...cur, note: [cur.note, f.note].filter(Boolean).join(' · ') };
        }
    }
    return byFac;
}

// ① 한 설비 줄의 표시 상태. 순서가 곧 규칙이다 — **기록 > 보유설정 > 이상 무**.
//   '해당없음'으로 꺼둔 설비라도 그날 실제로 본 기록이 있으면 기록이 이긴다
//   (설정이 사실을 덮으면 증빙이 거짓이 된다).
//
// ★2026-08-11 소장 인터뷰 — '미기재' → '이상 무'로 바꾼다.
//   소장들은 모든 설비를 매일 구체적으로 점검하진 않지만 **한 번씩은 꼭 본다**. 그런데
//   기록을 안 남기면 그날 칸이 통째로 '미기재'가 되어, 실제로는 확인했는데 서식상으로는
//   아무것도 안 한 날처럼 보였다. 감사·분쟁에서 오히려 불리해지는 표기다.
//   → 관련 기록이 있든 없든 이상이 아니면 '이상 무'.
//   ⚠ 이건 서식이 "육안 확인 결과 이상 없었음"을 대신 진술하는 것이므로, 표 아래
//     각주(stdlog-foot)로 그 의미를 반드시 같이 밝힌다 — 각주 없이 이 표기만 쓰면
//     "매일 다 봤다는 증거가 뭐냐"에 답할 수 없다. 둘은 한 쌍이다.
//
// ★표시 상태는 '이상' · '이상 무' · '해당없음' 셋뿐이다(2026-08-18 지시).
//   예전에는 기록이 있으면 '정상', 없으면 '이상 무'로 갈랐다. 그런데 읽는 사람에게 둘은
//   같은 말이고, 한 표에 섞여 있으면 "무슨 차이냐"만 남는다. 각주도 '이상 무' 하나만
//   설명하고 있어서 표와 각주가 어긋나 있었다.
//   기록을 남긴 분야 수가 필요하면 표시 라벨이 아니라 facilityLogged로 센다.
//
// ★2026-11-09 사용자 지적 — 그날 기록이 하나도 없으면 '이상 무'가 아니라 '-'.
//   '이상 무'는 "소장이 그날 근무하며 한 번씩 봤다"는 전제 위의 진술인데, 업무 한 줄·점검 기록
//   하나 없는 날(주말·휴무)엔 그 전제가 없다. 그런 날 '이상 무'를 찍으면 보지 않은 날을
//   봤다고 서식이 대신 거짓 진술한다. '해당없음'은 건물 사정이라 그날 기록과 무관하게 남긴다.
//   ⑤가 아니라 ②·①만 본다 — 민원 접수만 있는 날도 설비를 봤다는 근거는 아니다.
export function facilityState(f, isExcluded, noRecord) {
    if (f && f.status === '이상') return '이상';
    if (f && f.status && f.status !== '미기재') return '이상 무';
    if (isExcluded) return '해당없음';
    return noRecord ? '-' : '이상 무';
}
// 그날 실제로 기록을 남긴 설비인가 — 요약의 "기록 N건"이 쓰는 값.
// 표시 라벨에서 '정상'이 사라졌으므로 이걸로 따로 센다.
export const facilityLogged = (f) => !!(f && f.status && f.status !== '미기재');

// ⑤ 특이사항 승격 규칙. '이상'만 올리면 장기 미처리 민원이 새어 나간다.
//   승격 대상은 넷 — ①의 이상 · 민원 7일 이상 미종결 · 안전사고 · 관리단 보고 필요.
//   (뒤의 둘은 아직 데이터 축이 없어 미구현. 생기면 여기에 붙인다.)
export function promoteNotes(insp, comps, date) {
    const out = [];
    for (const f of (insp || [])) {
        if (f && f.status === '이상') out.push(`${f.facility} — ${f.note || '이상'}`);
    }
    const base = new Date(date + 'T00:00:00').getTime();
    for (const c of (comps || [])) {
        if (!c || c.status === '완료' || !c.date) continue;
        const days = Math.round((base - new Date(c.date + 'T00:00:00').getTime()) / 86400000);
        if (days < STALE_COMPLAINT_DAYS) continue;
        const label = (c.title || c.content || '').split('\n')[0];
        const unit = c.subjectMain ? `${c.subjectMain} ` : '';
        out.push(`민원 — ${unit}${label}, 접수 ${days}일째 미종결`);
    }
    return out;
}

// 금일 출입·연락 업체. 사고 시 "그 설비를 누가 만졌나"가 책임 소재를 가른다.
//   ②에 '수행자' 열을 붙이지 않는 이유: "2층 복도등 교체"는 수행자가 소장 본인이라
//   매 줄에 '관리소장'이 반복된다. 본문에 이미 있는 상호를 뽑아 한 줄로 요약한다.
//   ★AI 추출 프롬프트는 건드리지 않는다 — 지시 하나로 무너지는 이력이 있다(운영 가이드 §4.14).
const VENDOR_SUFFIX = '전기|방수|소방|설비|승강기|엘리베이터|산업|건설|테크|시스템|이엔지|기계|냉동|통신|위생|방역|청소|보안|environment';
// 뒤따르는 표지가 있어야 상호로 본다. 없으면 '전기설비 점검'의 '전기설비'까지 업체로 잡힌다.
const VENDOR_MARK = '와|과|에게|에서|에|측|사장|과장|기사|님|\\s*담당|\\s*유선|\\s*통보|\\s*연락|\\s*방문|\\s*견적|\\s*직원';
const VENDOR_RE = new RegExp(`([가-힣]{2,6}(?:${VENDOR_SUFFIX}))(?=${VENDOR_MARK})`, 'g');
export function extractVendors(lines) {
    const seen = new Set();
    for (const line of (lines || [])) {
        for (const m of String(line).matchAll(VENDOR_RE)) seen.add(m[1]);
    }
    return [...seen];
}

// ── 화면 ──────────────────────────────────────────────────────────────

// ★날짜 전환 보호 셋 — 2026-11-11 판에 있다가 11/13 의미 판정 철회 때 같이 빠져서 다시 넣었다.
//   ①동기 비우기: 날짜를 바꾸는 순간 옛 날짜 내용이 새 날짜 제목 아래 남지 않는다.
//   ②순번 검증: 늦게 온 옛 날짜 응답이 지금 화면을 덮지 않는다(await 마다 stale()).
//   ③인쇄 가드: 다 그리기 전·읽기 실패 시 printStdLog 가 이 화면을 베끼지 않는다(stdlogLoading).
//   ①과 ②는 서로를 못 대신한다 — ①을 빼도 결국 새 응답이 덮어 주므로 ②의 검사는 초록이다.
//   검사: node scripts/check-stdlog-date-race.mjs (--mutation clear|seq|print 로 각각 빨개지는지)
let stdlogLoadSeq = 0;

// ── 오늘 적기 자동 저장과의 경합 (2026-11-25) ──
//   '오늘'에서 적기만 누르고 이 탭으로 오면 자동 저장은 배경에서 돌고(navigation.js), 이 화면은
//   저장 전 DB 를 읽어 방금 쓴 줄이 빠진 채 그려졌다. 하루 인쇄는 그 화면을 베끼니 같이 빠졌다
//   (11-21 Codex 실측: 첫 화면·하루 인쇄 0/7). 8-26 에 '업무 기록'만 다시 읽게 고치면서 여기가 빠졌었다.
//   → 저장이 끝나면 다시 그리고, 끝나기 전엔 인쇄를 막는다.
//   ★④ 지시 칸을 쓰는 중이면 다시 그리지 않는다 — 다시 그리면 칸이 비워진다. 대신 인쇄를 막고 다시 열라고 한다.
let pendingTodaySave = null;
let stdlogMissesSave = false;
let rangePrinting = false;
export function holdForTodaySave(saving) {
    pendingTodaySave = saving;
    saving.then((saved) => {
        if (pendingTodaySave !== saving) return;   // 그새 새 저장이 시작됐다 — 그쪽이 끝날 때 다시 그린다
        pendingTodaySave = null;
        if (!saved || !document.getElementById('tabStdLog')?.classList.contains('active')) return;
        if (rangePrinting || document.activeElement === document.getElementById('stdlogDirective')) { stdlogMissesSave = true; return; }
        onStdLogTabEnter(state.stdlogDate).catch(e => console.error('표준일지 다시 읽기 실패:', e));
    }, () => { if (pendingTodaySave === saving) pendingTodaySave = null; });
}
function todaySaveBlocksPrint() {
    if (pendingTodaySave) { uiAlert('방금 적은 기록을 저장하는 중입니다. 잠시 뒤 인쇄해 주세요.'); return true; }
    if (stdlogMissesSave) { uiAlert('방금 저장된 기록이 아직 화면에 없어요. 표준 관리일지를 다시 연 뒤 인쇄해 주세요.'); return true; }
    return false;
}

export async function onStdLogTabEnter(dateStr) {
    const seq = ++stdlogLoadSeq;
    const stale = () => seq !== stdlogLoadSeq;
    state.stdlogLoading = true;
    stdlogMissesSave = false;   // 지금부터 읽는 것은 저장된 뒤의 DB 다
    // 인자 없이(탭 진입) 열면 항상 오늘 — 지난 조회 날짜가 눌어붙지 않게
    const today = getTodayStr();
    const date = dateStr || today;
    state.stdlogDate = date;
    state.stdlogLoadFailed = false;   // 여러 날 인쇄가 본다 — 못 읽은 날을 '기록 없는 날'로 빼면 안 된다
    for (const id of ['stdlogInsp', 'stdlogWork', 'stdlogComp', 'stdlogNote', 'stdlogPlan', 'stdlogSummary', 'stdlogEvidence']) document.getElementById(id).textContent = '기록을 확인하는 중입니다.';
    const auto0 = document.getElementById('stdlogDirectiveAuto');
    if (auto0) { auto0.innerHTML = ''; auto0.style.display = 'none'; }
    const dv0 = document.getElementById('stdlogDirective');
    if (dv0) { dv0.value = ''; dv0.readOnly = true; dv0.dataset.date = ''; }
    renderWeather(null);
    const d = new Date(date + 'T00:00:00');
    const site = document.getElementById('sbLogoSub');
    document.getElementById('stdlogSite').textContent = site ? site.textContent : '';
    document.getElementById('stdlogDate').textContent =
        `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()} (${WD[d.getDay()]})`;
    // 오늘을 보는 중엔 '다음 ›' 숨김 (미래 일지는 없다)
    const nextBtn = document.getElementById('stdlogNextBtn');
    if (nextBtn) nextBtn.style.visibility = date < today ? 'visible' : 'hidden';
    // 날짜 바로가기 — ‹전날만 있으면 두 달 전 일지를 뽑는 데 59번 눌러야 한다.
    //   보험사가 특정 날짜 기록을 요구하는 게 실제 수요라(모델 v3 §6 D군) 그 경로가 막혀 있었다.
    const jump = document.getElementById('stdlogJump');
    if (jump) { jump.value = date; jump.max = today; }
    // 데스크톱 그룹웨어식(ui-v2) 왼쪽 달 목록 — 서식과 따로 그린다(서식 렌더를 기다리지도, 건드리지도 않는다)
    renderStdLogMonth(!dateStr).catch((e) => console.error('표준일지 달 목록', e));

    // 그 날짜의 일지 문서(내용 + 설비 점검 + 날씨)를 서버에서 직접 읽음
    let logDoc = null, logRef = null;
    try {
        const snap = await aptCol('workLogs').where('date', '==', date).limit(1).get();
        if (!snap.empty) { logDoc = snap.docs[0].data(); logRef = snap.docs[0].ref; }
    } catch (e) { if (!stale()) state.stdlogLoadFailed = true; console.error('표준일지 로드 실패:', e); }
    if (stale()) return;

    // ① 시설물 점검 — 오늘 문서에 필드가 없으면 이 세션에서 저장 확인된 값만 사용한다.
    //   없으면 전부 미기재(추측 금지 — 법정 증거)
    const insp = (logDoc && Array.isArray(logDoc.inspection)) ? logDoc.inspection
        : (date === today ? (state.todayInspectionSaved || []) : []);
    const byFac = mergeFacilities(insp);

    // 건물이 안 가진 설비를 매일 '이상 무'로 두면 없는 설비를 확인했다고 진술하는 셈이 된다.
    // 없는 것은 '해당없음'이어야 한다.
    // 기계설비법 성능확인서의 '해당여부' 열과 같은 장치(모델 v3 §7-4-①).
    let excluded = [];
    try {
        const s = await aptCol('settings').doc('stdlog').get();
        if (s.exists && Array.isArray(s.data().excludedFacilities)) excluded = s.data().excludedFacilities;
    } catch (e) { if (!stale()) state.stdlogLoadFailed = true; console.error('설비 보유 설정 로드 실패:', e); }
    if (stale()) return;
    state.stdlogExcluded = excluded;

    // 사진은 분쟁·보험에서 실제로 힘을 쓰는 증빙이다. 데이터가 이미 있으므로 세기만 하면 된다.
    const logPhotos = (logDoc?.workPhotos || logDoc?.photos || []).length;

    // ② 실시 업무 줄 — ①의 '기록 없는 날' 판정도 이걸 본다
    const lines = logDoc ? (logDoc.content || '').split('\n').map(s => s.replace(/^[-—•\s]+/, '').trim()).filter(Boolean) : [];
    const noRecord = !lines.length && !insp.length;

    const editable = date === today;   // 과거 일지에서 설비 구성을 바꾸면 그날 기록의 뜻이 달라진다
    const inspRows = STD_FACILITIES.map(fac => {
        const f = byFac[fac];
        const law = STD_LAWS[fac] || '';
        const st = facilityState(f, excluded.includes(fac), noRecord);
        if (st === '이상') return html`<div class="stdlog-tr bad"><div class="c-fac">${fac}</div><div class="c-law">${law}</div><div class="c-st st-bad">이상</div><div class="c-note">${f.note}</div></div>`;
        // '이상 무'는 이제 확정 상태다(기록이 없을 뿐 확인은 했다는 뜻) — 흐릿하게 두지 않는다.
        // 토글은 '해당없음'(그 설비를 보유하지 않음) 전환용으로만 남긴다.
        const cell = editable
            ? html`<button type="button" class="stdlog-fac-btn" data-action="toggleStdLogFacility" data-fac="${fac}" title="이 현장에 없는 설비면 눌러서 '해당없음'으로">${st}</button>`
            : html`${st}`;
        const cls = st === '해당없음' ? 'st-na' : '';
        return html`<div class="stdlog-tr"><div class="c-fac">${fac}</div><div class="c-law">${law}</div><div class="c-st ${cls}">${cell}</div><div class="c-note"></div></div>`;
    });
    document.getElementById('stdlogInsp').innerHTML =
        html`<div class="stdlog-tr stdlog-th"><div class="c-fac">설비</div><div class="c-law">근거 법령</div><div class="c-st">상태</div><div class="c-note">비고</div></div>${inspRows}`;

    // ② 실시 업무 — 그 날짜 workLogs 문서의 줄들을 "1. … 2. …"로
    // 한 문단으로 이으면 항목 경계가 사라진다(데스크톱 실측). 실물 양식은 전부 줄 단위 — ⑥과 같은 처리.
    document.getElementById('stdlogWork').innerHTML = lines.length
        ? html`${lines.map((s, i) => html`<div>${i + 1}. ${s}</div>`)}`
        : '기재 없음';

    // ③ 민원 접수·처리 — 그 날짜 접수분 + (오늘 볼 때만) 아직 처리중인 과거 건
    //   ★접수일 열이 필수다 — 여기엔 '오늘 접수분'만 오는 게 아니라 미종결 과거분이 함께 온다.
    //   날짜가 없으면 열흘 된 누수 신고가 오늘 신고처럼 보인다. 보험·분쟁에서 접수 시점은 핵심 사실이다.
    const comps = (state.complaintsData || []).filter(c => c.date === date || (date === today && c.status !== '완료'));
    const baseMs = new Date(date + 'T00:00:00').getTime();
    const compRows = comps.slice(0, 8).map(c => {
        const done = c.status === '완료';
        const label = (c.title || c.content || '').split('\n')[0];
        const days = c.date ? Math.round((baseMs - new Date(c.date + 'T00:00:00').getTime()) / 86400000) : 0;
        const stat = done ? '완결' : (days >= 1 ? `처리중 · ${days}일째` : '처리중');
        return html`<div class="stdlog-tr c3"><div class="c-day">${c.date ? c.date.slice(5).replace('-', '. ') : ''}</div><div class="c-unit">${c.subjectMain || ''}</div><div class="c-txt${done ? ' done' : ''}">${label}</div><div class="c-stat"><span class="stat ${done ? 'gray' : 'red'}">${stat}</span></div></div>`;
    });
    document.getElementById('stdlogComp').innerHTML =
        html`<div class="stdlog-tr c3 stdlog-th"><div class="c-day">접수일</div><div class="c-unit">호실</div><div class="c-txt">내용</div><div class="c-stat">처리 상태</div></div>` +
        (compRows.length ? html`${compRows}` : html`<div class="stdlog-tr c3"><div class="c-txt done">접수된 민원 없음</div></div>`);

    // ④ 지시·전달 — 두 부분이다: 위 = ②의 줄 중 '위에서 내려온 것'을 자동으로 가리킨 목록(stdlogDirective.js),
    //   아래 = 소장이 직접 쓰는 칸. ★둘은 섞지 않는다 — 자동 목록을 textarea 에 넣으면 blur 저장 때
    //   수기 directive 로 흘러 들어가 저장된다(그 뒤로는 ②를 고쳐도 ④에 옛 글자가 남는다).
    //   자동 목록은 저장하지 않고 열 때마다 ②에서 다시 가린다 — 지난 일지에도 그대로 걸린다(2026-10-06).
    const autoEl = document.getElementById('stdlogDirectiveAuto');
    if (autoEl) {
        const auto = autoDirectives(logDoc && logDoc.content);
        // 출처 문구는 ⑤처럼 — 인쇄 제출본에도 찍히므로 화면 조작 안내는 넣지 않는다
        autoEl.innerHTML = auto.length
            ? html`${auto.map(t => html`<div>· ${t}</div>`)}<div class="stdlog-dim">②의 업무 기록에서 자동 연결</div>`
            : '';
        autoEl.style.display = auto.length ? '' : 'none';
    }
    // 수기 칸 — 업체와의 통화는 ②(금일 업무)로 간다. 통화는 채널이지 분류가 아니라서, 여기는 '위에서 내려온 것'만.
    //   관공서(소방서 예방점검 통보·구청 시정명령)도 '위에서 내려온 것'이라 여기 들어간다.
    //   과거 일지는 잠근다 — 지나간 날의 지시를 나중에 고칠 수 있으면 증빙으로서 값이 떨어진다.
    const dv = document.getElementById('stdlogDirective');
    if (dv) {
        dv.value = (logDoc && logDoc.directive) || '';
        dv.readOnly = date !== today;
        dv.dataset.date = date;
        dv.placeholder = date === today
            ? '예) 관리단 회장 — 옥상 배수로 8월 중 보수, 견적 3곳'
            : '지난 일지는 읽기 전용이에요';
    }

    // ⑤ 특이사항 — ①의 이상 + 민원 장기 미종결 자동 승격
    const notes = promoteNotes(insp, comps, date);
    document.getElementById('stdlogNote').innerHTML = notes.length
        ? html`${notes.map(t => html`<div>${t}</div>`)}<div class="stdlog-dim">①의 이상 · 민원 ${STALE_COMPLAINT_DAYS}일 이상 미종결에서 자동 승격</div>`
        : '해당 없음';

    // ⑥ 예정 업무 — 법정점검 기한을 D-day로. 모델 v1 6번("앱이 법정 기한을 자동 계산해
    //   이 칸을 채우면 '24시간 관리 공백' 해소의 입구")이 여기서 실행된다.
    //   ponytail: today.js가 이미 걸어 둔 legalCheckups 구독(state.todaySafety, 미완료만)을 재사용한다.
    //     새 쿼리 0. 대신 today.js 구독에 의존 — auth.js가 로그인 시 initTodayListeners를 부르므로
    //     탭 진입 시점엔 항상 채워져 있다. 그 호출이 사라지면 이 칸이 조용히 빈다(그때 직접 조회로 승격).
    const plans = (state.todaySafety || [])
        .filter(s => s.date && s.date >= date)
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(0, 4);
    // 한 줄에 '·'로 이으면 점검명 자체의 '·'("승강기 정기검사 · 1호기")와 섞여 경계가 사라진다 → 줄 단위
    document.getElementById('stdlogPlan').innerHTML = plans.length
        ? html`${plans.map(s => html`<div>${ddayFrom(s.date, date)} ${s.name}</div>`)}`
        : '기재 없음';

    // 하단 증빙 요약 — 없으면 0으로 둔다. 없는 것을 채우지 않는다는 원칙이 지면에서 보여야 증거로 읽힌다.
    const compPhotos = comps.reduce((n, c) => n + (c.photos || []).length, 0);
    const vendors = extractVendors(lines);
    const ev = document.getElementById('stdlogEvidence');
    if (ev) {
        ev.innerHTML = html`<b>증빙 연계</b> 사진 ${logPhotos + compPhotos}장`
            + (vendors.length ? html` · <b>금일 출입 업체</b> ${vendors.join(' · ')}` : '');
    }

    // 오늘 요약 — 사건이 없는 날에도 "무엇을 확인했고 이상이 없었다"가 첫 줄에서 성립해야 한다.
    //   기존 데이터를 재구성할 뿐이라 수기 부담 0. 블록 순서를 바꾸지 않고 같은 문제를 푼다.
    renderSummary(date, insp, excluded, comps, lines.length, plans, baseMs, noRecord);
    // 여러 날 인쇄가 건너뛰는 날 — 서식에 남는 게 하나도 없는 날(업무·점검·그날 접수 민원·지시·사진 모두 없음)
    state.stdlogBlank = noRecord && !logPhotos && !(logDoc && logDoc.directive) && !comps.some(c => c.date === date);

    // 날씨 — 문서에 없으면 한 번만 받아와 박아둔다(그날 값 고정 = 증빙).
    //   ★오늘은 조회하지 않는다 — ASOS 일자료는 익일 확정이라 당일엔 항상 빈 응답이다(2026-08-07 실측).
    //     오늘 일지의 날씨는 내일 그 일지를 열 때 채워진다. 확정값만 박는 편이 증빙에도 맞다.
    //   못 받아오면 빈칸. 추측으로 채우지 않는다.
    //   읽는 순서: ① 일지 문서에 박힌 값(옛 기록) ② weatherLog/{date}(매일 07시 자동 기록)
    //   ★예전엔 '일지 문서가 있을 때만' 저장했다. 그래서 주말·연차처럼 일지를 안 쓴 날은
    //     열 때마다 다시 조회했고, 아무도 안 열면 영영 비어 있었다.
    //     지금은 functions/weather.js 의 backfillWeather 가 매일 대신 채운다.
    let w = logDoc?.weather || null;
    if (!w) {
        try {
            const ws = await aptCol('weatherLog').doc(date).get();
            if (ws.exists) w = ws.data();
        } catch (e) { console.error('날씨 캐시 읽기 실패:', e); }
    }
    if (stale()) return;
    renderWeather(w);
    state.stdlogLoading = false;   // 날씨까지 그린 뒤에 인쇄를 연다
    if (!w && date < today && !weatherTried.has(date)) {
        weatherTried.add(date);   // 자료가 없는 날짜를 탭 열 때마다 다시 부르지 않는다
        fetchWeather(date);
    }
}

// 이 세션에서 이미 조회를 시도한 날짜 (관측 자료가 없는 날의 반복 호출 방지)
const weatherTried = new Set();

function renderWeather(w) {
    const el = document.getElementById('stdlogWeather');
    if (!el) return;
    el.textContent = w
        ? [w.summary, Number.isFinite(w.ta) ? `${w.ta}℃` : ''].filter(Boolean).join(' · ')
        : '';
}

// 기상청 ASOS 일자료 — 서버(functions/weather.js)가 Secret Manager 키로 대신 부른다.
// 실패해도 조용히 넘어간다: 날씨를 못 받아도 일지는 살아야 한다(무중단 원칙 §4.11).
async function fetchWeather(date) {
    try {
        const user = auth.currentUser;
        if (!user) return;
        const token = await withTimeout(user.getIdToken(), 10000, '로그인 확인 지연');
        const res = await fetchWithTimeout(WEATHER_FN, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify({ date }),
        }, 20000);
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.weather) return;
        if (state.stdlogDate === date) renderWeather(data.weather);   // 그새 날짜를 옮겼으면 그리지 않는다
        // 어느 날짜든 저장한다 — weatherLog 는 일지와 별개 컬렉션이라 문서가 생겨도
        // 본사 관제의 'N일째 기록 없음' 판정에 영향이 없다(그래서 옛 제약이 풀렸다).
        await aptCol('weatherLog').doc(date).set({ ...data.weather, date });
    } catch (e) { console.error('날씨 조회 실패:', e); }
}

function renderSummary(date, insp, excluded, comps, workCount, plans, baseMs, noRecord) {
    const el = document.getElementById('stdlogSummary');
    if (!el) return;
    // '미기재'가 없어졌으므로(전부 이상/정상/이상 무/해당없음) 옛 "N분야 확인" 카운터는
    // 항상 만점이 되어 의미를 잃는다. 대신 **실제로 기록을 남긴 분야 수**를 센다 —
    // 이게 그날 소장이 무엇을 구체적으로 봤는지를 나타내는 유일한 값이다.
    const states = STD_FACILITIES.map(f => facilityState(insp.find(x => x.facility === f), excluded.includes(f), noRecord));
    const logged = STD_FACILITIES.filter(f => facilityLogged(insp.find(x => x.facility === f))).length;
    const inScope = states.filter(st => st !== '해당없음').length;
    const bad = insp.filter(f => f.status === '이상').length;
    const open = comps.filter(c => c.status !== '완료');
    const stale = open.filter(c => c.date &&
        Math.round((baseMs - new Date(c.date + 'T00:00:00').getTime()) / 86400000) >= STALE_COMPLAINT_DAYS).length;
    const newToday = comps.filter(c => c.date === date).length;
    const next = plans[0];
    el.innerHTML = html`
        <div class="sl-sum-k">시설 점검</div><div class="sl-sum-v">${noRecord ? '-' : html`${inScope}분야 확인${logged ? ` · 기록 ${logged}건` : ''}${bad ? html` · <b class="bad">이상 ${bad}건</b>` : ' · 이상 없음'}`}</div>
        <div class="sl-sum-k">민원</div><div class="sl-sum-v">신규 ${newToday} · 처리중 ${open.length}${stale ? html` (<b class="bad">${STALE_COMPLAINT_DAYS}일 이상 ${stale}건</b>)` : ''}</div>
        <div class="sl-sum-k">금일 업무</div><div class="sl-sum-v">${workCount}건 기록</div>
        <div class="sl-sum-k">법정 예정</div><div class="sl-sum-v">${next ? `${ddayFrom(next.date, date)} ${next.name}` : '예정 없음'}</div>`;
}

// ④ 지시·전달 저장 — 포커스를 뗄 때만(타이핑마다 쓰면 Firestore 쓰기가 폭주한다).
// 날짜 문서가 없으면 만들지 않고 건너뛴다: 일지 한 줄도 없는 날에 지시만 있는 문서가 생기면
// 모아보기·월별보고가 빈 일지를 세게 된다. 그런 날은 '오늘 적기'에 한 줄 남기면 저장된다.
export async function saveStdLogDirective(el) {
    const date = el?.dataset?.date;
    if (!date || el.readOnly) return;
    const text = el.value.trim().slice(0, 2000);
    try {
        const snap = await aptCol('workLogs').where('date', '==', date).limit(1).get();
        if (snap.empty) {
            // ★조용히 버리지 않는다(2026-08-26). 예전엔 그냥 return 이라, 일지 한 줄도 없는 날에
            //   지시사항만 적으면 화면엔 글자가 남아 저장된 것처럼 보이고 실제로는 사라졌다.
            //   문서를 새로 만들지 않는 판단 자체는 유지한다 — 빈 일지 문서가 생기면
            //   모아보기·월별보고가 그걸 '기록한 날'로 센다.
            if (text) uiToast('그날 업무일지가 아직 없어 지시사항만은 저장되지 않아요. 일지를 한 줄 먼저 적어 주세요.', 'info', 5000);
            return;
        }
        const doc0 = snap.docs[0];
        if ((doc0.data().directive || '') === text) return;   // 변경 없음 — 쓰기 생략
        await doc0.ref.update({ directive: text });
    } catch (e) {
        // 실패를 알리지 않으면 화면의 글자 때문에 저장된 줄 안다 — 다음에 열었을 때 없어져 있다
        console.error('지시사항 저장 실패:', e);
        uiToast('지시사항을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.', 'error', 5000);
    }
}

// 설비 보유/미보유 전환 — 건물에 없는 설비를 '해당없음'으로 고정한다(단지 설정, 날짜 무관).
// 온보딩 화면을 따로 만들지 않고 서식 안에서 끝낸다: 실제로 '미기재'를 보는 순간이 결정할 순간이다.
export async function toggleStdLogFacility(el) {
    const fac = el?.dataset?.fac;
    if (!fac || state.stdlogDate !== getTodayStr()) return;
    const cur = state.stdlogExcluded || [];
    const off = cur.includes(fac);
    uiConfirm(
        off ? `'${fac}'을(를) 다시 점검 대상으로 되돌릴까요?`
            : `이 건물에는 '${fac}' 설비가 없나요?\n앞으로 일지에 '해당없음'으로 표시됩니다.`,
        async () => {
            const next = off ? cur.filter(f => f !== fac) : [...cur, fac];
            try {
                await aptCol('settings').doc('stdlog').set({ excludedFacilities: next }, { merge: true });
                onStdLogTabEnter(state.stdlogDate);
            } catch (e) {
                console.error('설비 보유 설정 저장 실패:', e);
                uiAlert('저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
            }
        });
}

// 기준일(보고 있는 일지 날짜) 대비 남은 일수. 과거 일지를 열면 그날 기준으로 계산된다.
function ddayFrom(target, base) {
    const n = Math.round((new Date(target + 'T00:00:00') - new Date(base + 'T00:00:00')) / 86400000);
    return n <= 0 ? '오늘' : n === 1 ? '내일' : `D-${n}`;
}

// S4: 앱 셸(고정 높이 flex 레이아웃)이 Chromium 인쇄 파이프라인에서 백지를 만들어
// 통짜 window.print() 대신 새 창 인쇄로 우회 — 서식 DOM + styles.css만 실은 깨끗한 문서.
// (monthlyReport 인쇄와 같은 패턴. @media print 보정은 Ctrl+P 대비로 유지)
export function printStdLog() {
    if (state.stdlogLoading) return uiAlert('기록을 확인하는 중입니다. 확인이 끝난 뒤 인쇄해 주세요.');
    if (state.stdlogLoadFailed) return uiAlert('일지를 읽지 못했습니다. 다시 조회한 뒤 인쇄해 주세요.');
    if (todaySaveBlocksPrint()) return;
    const docEl = document.querySelector('.stdlog-doc');
    if (!docEl) return;
    const w = window.open('', '_blank');
    if (!w) return;
    writePrintWindow(w, printCopy(docEl));
}

// 화면의 서식 한 장 → 인쇄용 사본 HTML
function printCopy(docEl) {
    // ★textarea 는 현재 값이 outerHTML 에 실리지 않는다(초기 내용과 placeholder 만 실린다).
    //   그대로 쓰면 인쇄본 ④칸에 적은 지시 대신 입력 예시 문구가 찍혔다(2026-09-22 Edge 인쇄 PDF 실측).
    //   ★인쇄용 사본에서는 같은 모양의 글상자(div)로 바꾼다 — textarea 는 인쇄에서도 rows=3 높이가 고정이라
    //   긴 지시가 4줄째부터 잘렸다(같은 날 실측). 글상자는 내용만큼 늘고 쪽도 넘길 수 있다(운영 가이드 §4.9).
    //   화면의 textarea 는 건드리지 않는다.
    // ponytail: 최소 높이는 .stdlog-input 의 3줄(line-height 1.8)+위아래 여백·테두리(22px)를 그대로 옮겨 적었다 —
    //   그 CSS 를 바꾸면 여기도 같이 바꿀 것(어긋나도 모양만 달라지고 잘리지는 않는다).
    const printEl = docEl.cloneNode(true);
    const shown = docEl.querySelectorAll('textarea');
    printEl.querySelectorAll('textarea').forEach((t, i) => {
        const box = document.createElement('div');
        box.id = t.id;
        box.className = t.className;
        box.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;min-height:calc(5.4em + 22px)';
        box.textContent = shown[i] ? shown[i].value : '';
        t.replaceWith(box);
    });
    return printEl.outerHTML;
}

function writePrintWindow(w, bodyHtml) {
    // open() — 여러 날 인쇄는 '모으는 중' 안내를 먼저 써 둔다. 그걸 지우고 새로 쓴다(안 지우면 안내문이 1쪽에 찍힌다)
    w.document.open();
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>관리일지</title>
<link rel="stylesheet" href="${location.origin}/styles.css">
<style>@page{size:A4;margin:10mm} body{background:#fff;margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.stdlog-doc{display:block;box-shadow:none;border:none;border-radius:0;max-width:none}
/* 이 창은 애초에 제출본이라 서명·날인란을 항상 켠다(화면 쪽은 .stdlog-signonly로 숨김) */
.stdlog-signonly{display:block !important}
/* 미기재↔해당없음 전환 버튼도 여기선 그냥 글자 (@media print는 실제 인쇄 때만 걸린다) */
.stdlog-fac-btn{border:none;padding:0;min-height:0;background:none}
/* 여러 날 인쇄 — 하루 = 새 쪽에서 시작 */
.stdlog-doc+.stdlog-doc{break-before:page}</style>
</head><body>${bodyHtml}</body></html>`);
    w.document.close();
    // 스타일시트 로드 대기 + 타이머 폴백 (onload가 안 오는 드문 케이스 대비)
    let printed = false;
    const go = () => { if (printed) return; printed = true; w.focus(); w.print(); };
    w.onload = go;
    setTimeout(go, 700);
}

// ── 데스크톱 그룹웨어식(ui-v2) 왼쪽 달 목록: 일자 | 금일 업무 | 민원 | 시설 점검 ──
//   화면에서만 센다(저장 없음). 목록 칸(#stdlogMonthList)이 안 보이면(파일럿·휴대폰) 조회도 하지 않는다.
//   옛 일지(inspection·content 없는 문서)는 '—' 로 둔다 — 서식의 '기재 없음'과 같은 뜻이다.
let monthListSeq = 0, monthListCache = null;   // { month, logs: Map(date → workLogs 문서) }
export async function renderStdLogMonth(refresh = false, follow = true) {
    const box = document.getElementById('stdlogMonthList');
    if (!box || getComputedStyle(box).display === 'none') return;
    const today = getTodayStr(), date = state.stdlogDate || today;
    if (follow || !state.stdlogListMonth) state.stdlogListMonth = date.slice(0, 7);   // 날짜를 열면 목록도 그 달로
    const month = state.stdlogListMonth;
    const [y, m] = month.split('-').map(Number);
    const lbl = document.getElementById('stdlogMonthLabel');
    if (lbl) lbl.textContent = `${y}년 ${m}월`;
    const nextBtn = document.getElementById('stdlogMonthNext');
    if (nextBtn) nextBtn.disabled = month >= today.slice(0, 7);
    const dd = new Date(date + 'T00:00:00');
    const hd = document.getElementById('stdlogPrevDate');
    if (hd) hd.textContent = `${dd.getMonth() + 1}월 ${dd.getDate()}일 (${WD[dd.getDay()]})`;
    const seq = ++monthListSeq;
    if (refresh || monthListCache?.month !== month) {
        box.innerHTML = html`<p class="sl-ml-empty">불러오는 중…</p>`;
        const snap = await withTimeout(aptCol('workLogs').where('date', '>=', month + '-01').where('date', '<=', month + '-31').get(), 12000, '일지 목록을 불러오지 못했습니다.')
            .catch((e) => { if (seq === monthListSeq) box.innerHTML = html`<p class="sl-ml-empty">${e.message || '일지 목록을 불러오지 못했습니다.'}</p>`; throw e; });
        if (seq !== monthListSeq) return;
        const logs = new Map();
        snap.forEach((d) => { const v = d.data(); if (v.date && !logs.has(v.date)) logs.set(v.date, v); });
        monthListCache = { month, logs };
    }
    const { logs } = monthListCache;
    const dayOf = (ts) => ts?.toDate?.()?.toLocaleDateString('sv-SE') || '';
    const last = month === today.slice(0, 7) ? Number(today.slice(8, 10)) : new Date(y, m, 0).getDate();
    let missing = 0;
    const rows = [];
    for (let d = last; d >= 1; d--) {
        const key = `${month}-${String(d).padStart(2, '0')}`;
        const log = logs.get(key);
        const lines = log ? String(log.content || '').split('\n').map((s) => s.replace(/^[-—•\s]+/, '').trim()).filter(Boolean).length : 0;
        const insp = Array.isArray(log?.inspection) ? log.inspection : [];
        // 서식 ①과 같은 규칙 — 옛 분야명은 mergeFacilities 로 4분야에 접고, 기록 한 줄 없는 날만 '—'(facilityState 주석 11-09)
        const byFac = mergeFacilities(insp.filter(Boolean));
        const bad = STD_FACILITIES.filter((fac) => byFac[fac]?.status === '이상').length;
        const inspText = bad ? `이상 ${bad}` : (!lines && !insp.length) ? '—' : '이상 무';
        const newC = (state.complaintsData || []).filter((c) => c.date === key).length;
        const doneC = (state.complaintsData || []).filter((c) => c.status === '완료' && dayOf(c.resolvedAt) === key).length;
        const compText = [newC && `신규 ${newC}`, doneC && `처리 ${doneC}`].filter(Boolean).join(' · ') || '—';
        if (!lines && !insp.length) missing++;
        const wd = new Date(key + 'T00:00:00').getDay();
        rows.push(html`<button type="button" class="sl-ml-row${key === date ? ' on' : ''}" data-action="openStdLogDay" data-date="${key}">
            <span>${m}월 ${d}일 (${WD[wd]})</span><span>${lines ? lines + '건' : '—'}</span><span>${compText}</span><span class="${bad ? 'bad' : ''}">${inspText}</span></button>`);
    }
    box.innerHTML = html`<div class="sl-ml-row sl-ml-th"><span>일자</span><span>금일 업무</span><span>민원</span><span>시설 점검</span></div>${rows}
        <p class="sl-ml-foot">날짜를 누르면 오른쪽에 그날 일지가 보여요${missing ? ` · 빠진 날 ${missing}일` : ''}</p>`;
}
export function shiftStdLogMonth(delta) {
    const [y, m] = (state.stdlogListMonth || getTodayStr().slice(0, 7)).split('-').map(Number);
    const t = new Date(y, m - 1 + delta, 1);
    const next = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`;
    if (next > getTodayStr().slice(0, 7)) return;
    state.stdlogListMonth = next;
    renderStdLogMonth(false, false).catch((e) => console.error('표준일지 달 목록', e));
}

// ‹ 전날 / 다음 › — 오늘 이후로는 못 감
export function shiftStdLogDate(delta) {
    const next = addDays(state.stdlogDate || getTodayStr(), delta);
    if (next > getTodayStr()) return;
    onStdLogTabEnter(next);
}

function addDays(dateStr, n) {
    const d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ── 여러 날 묶어 인쇄 (2026-11-09 사용자 요청 — "나중에 한 번씩 확인할 때 일별로 뽑는 게 부담") ──
//   서식을 새로 만들지 않는다. 화면 서식을 날짜마다 다시 그려 한 장씩 떠서 한 창에 잇는다 —
//   그래서 하루치 인쇄와 묶음 인쇄가 다를 수 없다(서식이 두 벌이면 한쪽만 고쳐진다).
//   기록이 하나도 없는 날(주말·휴무)은 빼고, 뺀 날짜는 맨 끝에 적는다 — 종이만 보고도
//   "빠진 쪽"이 아니라 "기록 없는 날"인 걸 알 수 있어야 한다.
// ponytail: 하루씩 차례로 읽어 그린다(하루 = 서버 왕복 3번 · 한 달이면 수 초~십여 초).
//   천장 = MAX_RANGE_DAYS. 더 길게 뽑아야 하면 조회를 where('date' 범위) 한 번으로 묶고 렌더를 떼어낼 것.
const MAX_RANGE_DAYS = 31;

// <summary> 를 눌러 펼치는 순간 기본 기간 = 보고 있는 날짜의 그달 1일 ~ 그 날짜
export function openStdLogRange(el) {
    const det = el.closest('details');
    if (!det || det.open) return;   // 클릭이 펼침보다 먼저 온다 — open 이면 지금 접는 중
    const cur = state.stdlogDate || getTodayStr();
    const from = document.getElementById('stdlogFrom');
    const to = document.getElementById('stdlogTo');
    if (!from || !to) return;
    from.value = cur.slice(0, 8) + '01';
    to.value = cur;
    from.max = to.max = getTodayStr();
}

export async function printStdLogRange() {
    const from = document.getElementById('stdlogFrom')?.value;
    const to = document.getElementById('stdlogTo')?.value;
    const today = getTodayStr();
    if (!from || !to || from > to) return uiAlert('시작 날짜와 끝 날짜를 확인해 주세요.');
    if (to > today) return uiAlert('오늘 이후의 일지는 없어요. 끝 날짜를 오늘까지로 골라 주세요.');
    const days = [];
    for (let d = from; d <= to && days.length <= MAX_RANGE_DAYS; d = addDays(d, 1)) days.push(d);
    if (days.length > MAX_RANGE_DAYS) return uiAlert(`한 번에 ${MAX_RANGE_DAYS}일까지 묶을 수 있어요. 기간을 나눠서 뽑아 주세요.`);
    if (pendingTodaySave) return uiAlert('방금 적은 기록을 저장하는 중입니다. 잠시 뒤 인쇄해 주세요.');   // 날마다 다시 읽으니 저장만 끝나면 된다

    // ★창은 누른 그 순간에 연다 — await 뒤에 열면 브라우저가 팝업으로 막는다
    const w = window.open('', '_blank');
    if (!w) return uiAlert('인쇄 창이 막혔어요. 브라우저의 팝업 차단을 풀고 다시 눌러 주세요.');
    w.document.write('<p id="m" style="font:18px sans-serif;padding:32px">일지를 모으는 중이에요…</p>');
    w.document.close();

    const back = state.stdlogDate || today;
    const docEl = document.querySelector('.stdlog-doc');
    const pages = [], blank = [];
    let failed = null;
    rangePrinting = true;   // 날짜를 넘기는 중에 저장 후 다시 그리기가 끼어들면 그날 화면이 덜 그려진 채 베껴진다
    try {
        for (const day of days) {
            if (w.closed) break;   // 인쇄 창을 닫았다 = 그만두겠다
            const n = `${pages.length + blank.length + 1} / ${days.length}일`;
            showLoading('일지 모으는 중...', n);
            const m = w.document.getElementById('m');
            if (m) m.textContent = `일지를 모으는 중이에요… ${n}`;
            await onStdLogTabEnter(day);
            // ★못 읽은 날을 '기록 없는 날'로 빼면 그날 기록이 인쇄본에서 조용히 사라진다 — 멈추고 알린다
            // 그 사이 다른 날짜 조회가 끼어들었으면(stdlogDate 가 다르다) 이 화면은 그날 것이 아니다 — 같이 멈춘다
            if (state.stdlogLoadFailed || state.stdlogDate !== day) { failed = day; break; }
            if (state.stdlogBlank) blank.push(day);
            else pages.push(printCopy(docEl));
        }
    } catch (e) {
        console.error('여러 날 인쇄 실패:', e);
        failed = failed || '일부 날짜의';
    } finally {
        rangePrinting = false;
        hideLoading();
        onStdLogTabEnter(back).catch(e => console.error('표준일지 복귀 실패:', e));   // 보던 날짜로 되돌린다
    }
    if (w.closed) return;
    if (failed) { w.close(); return uiAlert(`${failed} 일지를 불러오지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.`); }
    if (!pages.length) { w.close(); return uiAlert('그 기간에는 남긴 기록이 없어요.'); }
    const fmt = (s) => { const d = new Date(s + 'T00:00:00'); return `${d.getMonth() + 1}. ${d.getDate()} (${WD[d.getDay()]})`; };
    const tail = blank.length
        ? html`<div class="stdlog-foot" style="margin:6mm 36px 0">※ 기록이 없어 빼고 인쇄한 날 (${blank.length}일): ${blank.map(fmt).join(' · ')}</div>`
        : '';
    writePrintWindow(w, pages.join('') + tail);
}
