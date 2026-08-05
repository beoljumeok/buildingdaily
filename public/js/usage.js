// ============================================
// 사용 계측 — 화면별 체류 시간 + 기록 입력 소요 시간
// ============================================
// 왜: 2026-05~07 실측에서 코드는 74% 늘었는데 일지 건수는 평평했다(월 20건 ≈ 근무일수 = 이미 천장).
//     건수로는 개선이 안 보인다. 실제 개선은 "한 건 넣는 데 걸리는 시간"에 있는데 그걸 안 재고 있었다.
//     경쟁사가 모델 계산으로만 내놓는 절감 시간을 실측으로 낼 수 있는 게 실사용 현장의 유일한 우위다.
// 저장: apartments/{aptId}/usage/{YYYY-MM} 문서 하나에 increment만. 조회·인덱스 불필요.
//     기존 catch-all 쓰기 규칙에 걸리므로 보안규칙 변경 없이 동작한다.
// ponytail: 평균만 낸다(합계÷횟수). 중앙값은 원값 배열이 필요해 문서가 계속 커진다.
//     자리 비움으로 평균이 망가지는 건 MAX_SEC 상한으로 막고, 버린 횟수(dropped)도 같이 남겨
//     "몇 건을 버리고 낸 평균인지" 보이게 한다. 표본이 충분해지면 원값 수집으로 승격.
// ⚠ 외부 건물에 붙일 때는 수집 사실을 고지할 것. 지금은 자기 건물 1곳이라 해당 없음.
import { aptCol } from './api/firebase.js';
import { state } from './store.js';

const MAX_SEC = 300;      // 5분 넘는 입력은 자리 비움으로 보고 버린다
const MIN_TAB_SEC = 2;    // 스쳐 지나간 탭은 안 센다
const MAX_TAB_SEC = 3600; // 창 열어두고 퇴근한 경우 제외

const nowSec = () => Date.now() / 1000;
const monthKey = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const inc = (n) => firebase.firestore.FieldValue.increment(n);

// 계측 때문에 앱이 죽으면 안 된다 — 전부 fire-and-forget
function bump(fields) {
    // officer(회장·부회장)는 규칙상 쓰기가 안 된다 — 시도 자체를 안 해서 탭 바꿀 때마다
    // permission-denied가 콘솔에 쌓이는 걸 막는다(approvals.js의 role 게이트와 같은 취지).
    // 로그인 전(role 미정)은 아래 catch가 처리한다.
    if (state.currentUserRole && state.currentUserRole !== 'manager') return;
    try {
        aptCol('usage').doc(monthKey()).set(fields, { merge: true })
            .catch(e => console.error('사용 계측 기록 실패(무시됨):', e));
    } catch (e) { /* 로그인 전 호출 등 */ }
}

// ── 화면별 체류 ──
let curTab = null, tabAt = 0;

export function tabEnter(tabId) {
    const t = nowSec();
    if (curTab && tabAt) {
        const sec = Math.round(t - tabAt);
        if (sec >= MIN_TAB_SEC && sec <= MAX_TAB_SEC) bump({ tabSec: { [curTab]: inc(sec) } });
    }
    curTab = tabId;
    tabAt = t;
}

// 탭 전환 없이 창을 떠날 때. visibilitychange가 pagehide보다 먼저·확실히 뜬다
// (pagehide 시점엔 비동기 쓰기가 잘려 유실될 수 있다 — 그건 계측 손실로 감수)
export function flushTab() { if (curTab) tabEnter(curTab); }

// ── 기록 입력 소요 ──
// key: 'today'(오늘 적기 챗) | 'form'(업무 기록 폼) — 같은 일을 두 경로로 하는 걸 비교한다
const starts = new Map();

export function entryStart(key) { if (!starts.has(key)) starts.set(key, nowSec()); }
export function entryCancel(key) { starts.delete(key); }

// count = 이번 저장으로 실제 남은 항목 수. sec/n 이 '한 건당 소요'가 되도록 같이 센다
// (오늘 적기는 한 번 말해 여러 건이 들어가는 게 장점이라 건수로 나눠야 공정하다)
export function entryDone(key, count = 1) {
    const s = starts.get(key);
    if (!s) return;
    starts.delete(key);
    const sec = Math.round(nowSec() - s);
    const n = Math.max(1, count | 0);
    if (sec <= 0) return;
    if (sec > MAX_SEC) { bump({ entry: { [key]: { dropped: inc(1) } } }); return; }
    bump({ entry: { [key]: { n: inc(n), sec: inc(sec) } } });
}
