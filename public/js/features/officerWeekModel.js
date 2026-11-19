// 관리단 '이번 주' — 화면에 그릴 내용을 계산하는 순수 함수 (2026-11-18 · 1단계 읽기 전용)
// 의존성은 순수 모듈 둘뿐(Firebase·DOM 없음) — scripts/check-officer-week.mjs 가 그대로 import 해서 돈다.
// ★옛 문서 모양을 전제로 쓴다(운영 가이드 관문 #1): 상태·제목·날짜가 비어 있어도 빠지거나 깨지지 않게.
import { approvalStatus } from './approvalStatus.js';
import { isVisibleMaint } from './maintAutogen.js';

const DAY = 864e5;
const TITLE_MAX = 40;    // 본사 요약(summary.js)과 같은 상한 — 민원 제목이 본문 첫 줄일 때가 있다
const LEGAL_AHEAD = 30;  // 법정점검은 30일 안쪽까지(지난 것은 기간 없이 남긴다 — 놓친 점검이라서)
const EVENT_AHEAD = 14;

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const toUtc = (s) => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fmt = (t) => new Date(t).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((toUtc(to) - toUtc(from)) / DAY);

// 한 주 = 월~일. ponytail: 주 경계는 아직 미결정(통합안 '아직 정할 것' 6) — 월~금으로 바꾸면 여기와 routine 만.
export function weekRange(today) {
    const t = toUtc(today);
    const start = t - ((new Date(t).getUTCDay() + 6) % 7) * DAY;   // 월=0 … 일=6
    return { start: fmt(start), end: fmt(start + 6 * DAY) };
}

const cut = (s, fallback) => {
    const line = String(s || '').trim().split('\n')[0].trim();
    return line ? (line.length > TITLE_MAX ? line.slice(0, TITLE_MAX) + '…' : line) : fallback;
};

// weekOf = 보고 싶은 주의 아무 날(기본 오늘). 지난주를 볼 때도 today 는 진짜 오늘이다 —
//   요일 칸의 '오늘·앞날'과 경과일은 오늘 기준이라야 맞다. 지난주 화면은 issues·submitted·days·routine 만 쓴다.
export function buildWeek({ today, weekOf = today, role, approvals = [], complaints = [], maint = [], logs = [], legal = [], events = [] }) {
    const { start, end } = weekRange(weekOf);
    const inWeek = (d) => isDate(d) && d >= start && d <= end;
    const comps = complaints.filter(Boolean);

    // 종류 판정은 결재함(approvals.js loadApprovals)과 같은 기준
    const kindOf = (a) => (a.rawData && a.rawData.expTitle) || a.type === 'expense' ? '지출'
        : a.type === 'notice' || (a.rawData && a.rawData.type === 'notice') ? '공고' : '기안';
    const ask = approvals
        .filter((a) => a && a.status !== '임시저장' && approvalStatus(a, role).myTurn)
        .map((a) => ({ id: a.id, title: cut(a.title, '(제목 없음)'), date: isDate(a.date) ? a.date : '',
                       kind: kindOf(a), days: isDate(a.date) ? daysBetween(a.date, today) : null }));

    // 그 주에 올라온 결재(기안일 기준) — 상태 글자는 결재함과 같은 approvalStatus
    const submitted = approvals
        .filter((a) => a && a.status !== '임시저장' && inWeek(a.date))
        .map((a) => ({ id: a.id, title: cut(a.title, '(제목 없음)'), date: a.date, kind: kindOf(a), ...approvalStatus(a, role) }))
        .sort((a, b) => b.date.localeCompare(a.date));

    const issues = [
        ...comps.filter((c) => inWeek(c.date))
            .map((c) => ({ id: c.id, kind: '민원', title: cut(c.title || c.content, '(제목 없음)'), date: c.date, status: c.status || '신규' })),
        ...maint.filter((m) => isVisibleMaint(m) && inWeek(m.date))
            .map((m) => ({ id: m.id, kind: '보수', title: cut(m.name, '보수 작업'), date: m.date, status: '보수 기록' })),
    ].sort((a, b) => b.date.localeCompare(a.date));

    // 상태가 비어 있는 옛 민원도 '끝나지 않은 일'로 본다 — '완료'라고 적힌 것만 끝난 것이다.
    // 날짜가 없거나 깨진 민원은 언제 들어왔는지 몰라도 빠뜨리지 않는다(맨 뒤에 '접수일 없음').
    const carry = comps
        .filter((c) => c.status !== '완료' && !inWeek(c.date) && !(isDate(c.date) && c.date > end))
        .map((c) => ({ id: c.id, title: cut(c.title || c.content, '(제목 없음)'), date: isDate(c.date) ? c.date : '',
                       days: isDate(c.date) ? daysBetween(c.date, today) : null, status: c.status || '신규' }))
        .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));

    const upcoming = [
        ...legal.filter((s) => s && s.completed !== true && isDate(s.date))
            .map((s) => ({ kind: '법정 점검', title: cut(s.name, '법정 점검'), date: s.date, dday: daysBetween(today, s.date) }))
            .filter((x) => x.dday <= LEGAL_AHEAD),
        ...events.filter((e) => e && isDate(e.date))
            .map((e) => ({ kind: '일정', title: cut(e.text, '일정'), date: e.date, dday: daysBetween(today, e.date) }))
            .filter((x) => x.dday >= 0 && x.dday <= EVENT_AHEAD),
    ].sort((a, b) => a.dday - b.dday);

    // 내용이 있는 일지만 '쓴 날'이다 — 설비 점검만·사진만 붙은 빈 문서가 생길 수 있다(summary.js 와 같은 기준).
    const written = new Set(logs.filter((l) => l && isDate(l.date) && String(l.content || '').trim()).map((l) => l.date));
    // 기록 없는 날 = 이번 주 월요일부터 '어제'까지의 평일 중 쓴 날이 아닌 날. 오늘은 아직 안 끝났으니 세지 않는다.
    // ponytail: 토·일은 세지 않는다 — 본사 일지 경보와 같은 기준(2026-10-11 사용자 확정). 토요일 근무 현장은 못 잡는다.
    const missingDays = [];
    for (let t = toUtc(start); t < toUtc(today) && t <= toUtc(end); t += DAY) {
        const w = new Date(t).getUTCDay();
        if (w !== 0 && w !== 6 && !written.has(fmt(t))) missingDays.push(fmt(t));
    }
    const weekComps = comps.filter((c) => inWeek(c.date));

    // 주간 스트립 — 요일 칸 7개. done(쓴 날) · miss(지난 평일 미작성) · today · off(주말) · future
    const days = Array.from({ length: 7 }, (_, i) => {
        const date = fmt(toUtc(start) + i * DAY);
        const state = written.has(date) ? 'done' : date > today ? 'future' : date === today ? 'today'
            : i >= 5 ? 'off' : 'miss';
        return { date, dow: '월화수목금토일'[i], state };
    });

    // 법정 점검 타일 — 30일 안쪽 제한 없이, 지난 것(음수) 먼저 그다음 가까운 순
    const legalNext = legal.filter((s) => s && s.completed !== true && isDate(s.date))
        .map((s) => ({ title: cut(s.name, '법정 점검'), dday: daysBetween(today, s.date) }))
        .sort((a, b) => a.dday - b.dday)[0] || null;

    return {
        start, end, ask, submitted, issues, carry, upcoming, days,
        kpi: {
            pending: ask.length,
            oldest: ask.reduce((m, a) => (a.days != null && a.days > m ? a.days : m), 0),
            received: weekComps.length,
            resolved: weekComps.filter((c) => c.status === '완료').length,
            open: comps.filter((c) => c.status !== '완료' && !(isDate(c.date) && c.date > end)).length,
            legalNext,
        },
        routine: {
            writtenDays: [...written].filter(inWeek).length,
            missingDays,
            received: weekComps.length,
            resolved: weekComps.filter((c) => c.status === '완료').length,
        },
    };
}
