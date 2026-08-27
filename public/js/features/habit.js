/**
 * features/habit.js — 습관 달력 (모바일 '일정' 탭 상단)
 *
 * 무엇: 이번 달 어느 날에 기록을 남겼는지 한 장으로 보여준다.
 *   적은 날 = 파란 동그라미 / 안 적은 날 = 연한 빨강 / 오늘 = 파란 테두리.
 *
 * ★'적은 날'의 뜻 = **건물 관리 기록이 발생한 날**이다(2026-08-27 정의 확정).
 *   일지든 민원이든 하나라도 있으면 적은 날이다. 예전엔 일지만 셌는데, 민원을 접수한 날은
 *   분명히 기록한 날인데도 빨갛게 보여 꾸준함을 **실제보다 낮게** 말하고 있었다.
 *
 * 왜: 이 제품이 파는 건 "매일의 기록이 분쟁 때 증거가 된다"이다. 그런데 정작
 *   소장은 자기가 얼마나 꾸준히 적고 있는지를 볼 데가 없었다. 빈 날이 눈에 보여야
 *   메우고 싶어진다 — 숫자로 "17일 적었습니다"라고 말하는 것보다 이쪽이 먼저 읽힌다.
 *
 * ★모바일 전용이다. 데스크톱 '점검·일정'에는 이미 일정 캘린더(tab1)가 허브탭으로 붙어 있어
 *   달력이 둘이 되면 무엇이 무엇인지 헷갈린다. CSS 가 640px 초과에서 감춘다.
 *
 * ponytail: 월이 바뀔 때마다 그 달을 새로 읽는다(캐시 없음). 한 달치 문서 수는 최대 31개라
 *   가볍다. 상한: 사용자가 화살표를 빠르게 연타하면 매번 읽는다 — 느려지면 월별 Map 캐시를
 *   붙일 것(같은 달 재요청만 막으면 된다).
 */
import { aptCol } from '../api/firebase.js';
import { html } from '../utils/dom.js';
import { getTodayStr } from '../utils/date.js';

// 보고 있는 달. 'YYYY-MM'
let viewMonth = null;
let busy = false;

const pad = (n) => String(n).padStart(2, '0');
const monthOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

/**
 * 그 달에 '내용이 있는' 일지를 남긴 날짜 집합.
 * ★내용 없는 문서는 세지 않는다 — 설비 점검만 있거나 사진만 붙은 빈 문서가 생길 수 있고
 *   (today.js), 그걸 '적은 날'로 세면 달력이 거짓말을 한다. summary.js 의 lastLogDate 와 같은 기준.
 *
 * ── P0-7 ② · 읽기 경로 이전 (workLogs → records) ──────────────────
 * records 는 줄이 있어야 생기므로 '내용 없는 문서를 적은 날로 세는' 문제는 저절로 사라진다.
 * 닫힌 것(deletedAt·supersededAt)과 아직 정리 안 된 것(pending·failed)은 세지 않는다 —
 * 그날 적은 걸 전부 지웠는데도 달력에 파란 동그라미가 남으면 그게 거짓말이다.
 *
 * ★kind 를 가리지 않는다. 일지든 민원이든 기록은 기록이다(위 정의).
 *   이 한 줄이 없던 시절 대비 늘어나는 날은 **정확히 3일**이다
 *   (2026-03-08 · 06-20 · 08-22 — 민원만 있고 일지가 없던 날. 2026-08-27 실측).
 *   검사: node scripts/verify-read-switch.mjs — 그 사흘 말고 다른 날이 움직이면 잡는다.
 *
 * 되돌리기: 이 함수 본문을 workLogs 판으로. 다른 곳은 안 건드렸다.
 * 범례는 그대로 둔다 — '적은 날/안 적은 날'은 일지로 한정하지 않는 말이라 새 정의와 맞는다.
 */
async function writtenDays(month) {
    const days = new Set();
    try {
        const snap = await aptCol('records')
            .where('date', '>=', `${month}-01`)
            .where('date', '<=', `${month}-31`)
            .get();
        snap.forEach((doc) => {
            const r = doc.data();
            // 닫힌 것(지웠거나 분류돼 갈라짐)과 아직 정리 안 된 것은 세지 않는다
            if (r.deletedAt || r.supersededAt) return;
            if (r.aiStatus === 'pending' || r.aiStatus === 'failed') return;
            if (String(r.text || '').trim()) days.add(r.date);
        });
    } catch (e) {
        // 못 읽어도 화면은 살아야 한다(무중단 원칙 §4.11). 빈 집합이면 전부 '안 적은 날'로
        // 보이는데, 그건 거짓말이라 아래에서 아예 달력을 안 그린다.
        console.error('습관 달력 조회 실패:', e);
        return null;
    }
    return days;
}

export async function renderHabitCalendar(month) {
    const box = document.getElementById('habitCal');
    if (!box) return;
    if (busy) return;
    busy = true;

    const today = getTodayStr();
    viewMonth = month || viewMonth || today.slice(0, 7);

    const days = await writtenDays(viewMonth);
    busy = false;
    if (!days) { box.innerHTML = ''; return; }   // 조회 실패 — 빈칸이 거짓 표시보다 낫다

    const [y, m] = viewMonth.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const lastDate = new Date(y, m, 0).getDate();
    const lead = first.getDay();                  // 1일 앞 빈칸 수 (일요일 시작)

    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(html`<div class="hc-cell hc-blank"></div>`);
    for (let d = 1; d <= lastDate; d++) {
        const iso = `${viewMonth}-${pad(d)}`;
        let cls = 'hc-cell';
        if (iso === today) cls += ' hc-today';
        if (days.has(iso)) cls += ' hc-on';
        else if (iso < today) cls += ' hc-off';   // 지난 날인데 안 적음
        else cls += ' hc-future';                 // 아직 오지 않은 날은 판정하지 않는다
        cells.push(html`<div class="${cls}">${String(d)}</div>`);
    }

    const wd = ['일', '월', '화', '수', '목', '금', '토'];
    const heads = wd.map((w, i) =>
        html`<div class="hc-wd${i === 0 ? ' sun' : i === 6 ? ' sat' : ''}">${w}</div>`);

    // 이번 달을 넘어가는 '다음' 은 막는다 — 미래 달은 전부 빈칸이라 볼 이유가 없다
    const atNow = viewMonth >= today.slice(0, 7);

    box.innerHTML = html`
        <div class="hc-hd">
            <div class="hc-title">${`${y}년 ${m}월`}</div>
            <div class="hc-nav">
                <button type="button" data-action="habitPrevMonth" aria-label="이전 달">‹</button>
                <button type="button" data-action="habitNextMonth" aria-label="다음 달"${html.raw(atNow ? ' disabled' : '')}>›</button>
            </div>
        </div>
        <div class="hc-grid">${heads}${cells}</div>
        <div class="hc-legend">
            <span><i class="hc-dot on"></i>적은 날</span>
            <span><i class="hc-dot off"></i>안 적은 날</span>
        </div>`;
}

export function habitPrevMonth() {
    const [y, m] = (viewMonth || getTodayStr().slice(0, 7)).split('-').map(Number);
    renderHabitCalendar(monthOf(new Date(y, m - 2, 1)));
}

export function habitNextMonth() {
    const [y, m] = (viewMonth || getTodayStr().slice(0, 7)).split('-').map(Number);
    const next = monthOf(new Date(y, m, 1));
    if (next > getTodayStr().slice(0, 7)) return;   // 미래 달은 안 간다
    renderHabitCalendar(next);
}

/** '일정' 탭에 들어올 때. 이미 이번 달을 그려 뒀으면 다시 안 읽는다. */
export function onPlanTabEnter() {
    // 화면이 좁을 때만 그린다 — 데스크톱엔 일정 캘린더(tab1)가 따로 있다
    if (window.matchMedia('(min-width: 641px)').matches) return;
    renderHabitCalendar(viewMonth || getTodayStr().slice(0, 7));
}
