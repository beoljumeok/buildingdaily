// ============================================================
// Event Dispatcher (이벤트 위임 라우터)
// ============================================================
// 목적: `onclick="fn(...)"` 같은 HTML 인라인 핸들러 → `data-action="..."` 로 이전
// 기대 효과:
//   1) window 전역 의존 제거 (ES 모듈 경계 복구)
//   2) 함수 이름 변경/이동 시 빌드 타임(ESLint)에 잡힘
//   3) 동적으로 생성된 DOM에도 자동 적용 (delegation이라 재바인딩 불필요)
//
// 사용법:
//   1) feature 모듈이 `registerAction('changeTab', (el, ev) => {...})` 로 핸들러 등록
//   2) HTML 에서 `<div data-action="changeTab" data-tab="tab1">` 처럼 마크업
//   3) 필요한 파라미터는 element 의 data-* 속성에서 꺼냄
//
// 점진적 전환 중에는 기존 onclick="fn()" 과 공존 가능.

const actions = new Map();

/**
 * 액션 핸들러 등록. 같은 이름으로 두 번 등록하면 콘솔 경고 후 덮어씀.
 * @param {string} name  - data-action 속성값과 매칭
 * @param {(el: HTMLElement, ev: Event) => void} handler
 */
export function registerAction(name, handler) {
    if (actions.has(name)) {
        console.warn(`[dispatch] action "${name}" 가 중복 등록됨. 이전 핸들러가 덮어써집니다.`);
    }
    actions.set(name, handler);
}

/**
 * 여러 액션을 한 번에 등록할 때 편의용.
 * @param {Record<string, (el: HTMLElement, ev: Event) => void>} map
 */
export function registerActions(map) {
    for (const [name, handler] of Object.entries(map)) {
        registerAction(name, handler);
    }
}

/**
 * 문서 전체에 click 위임 리스너를 설치.
 * main.js 에서 한 번만 호출.
 */
export function initDispatcher() {
    document.addEventListener('click', (ev) => {
        // data-action 속성을 가진 가장 가까운 조상(또는 자신)
        const el = ev.target.closest('[data-action]');
        if (!el) return;

        const name = el.dataset.action;
        const handler = actions.get(name);

        if (!handler) {
            // 등록 안 된 액션은 조용히 무시하지 않고 경고 — 오타/미등록 감지
            console.warn(`[dispatch] 등록되지 않은 action: "${name}"`, el);
            return;
        }

        try {
            // async 핸들러의 거부도 같은 자리에서 기록한다(동기 try 로는 안 잡힌다)
            Promise.resolve(handler(el, ev)).catch(err => console.error(`[dispatch] action "${name}" 실행 중 오류:`, err));
        } catch (err) {
            console.error(`[dispatch] action "${name}" 실행 중 오류:`, err);
        }
    });
    // 키보드: 버튼 아닌 요소에 role="button" 을 단 곳(허브 탭·사이드바 div, 파일 고르기 label)은
    //   Enter·Space 로도 누른다(10-19 화면 낭독기 점검). 달력 칸은 workflow.js 가 따로 처리한다 — 두 번 눌리지 않게 뺀다
    document.addEventListener('keydown', (ev) => {
        const el = ev.target;
        if ((ev.key !== 'Enter' && ev.key !== ' ') || ev.isComposing || ev.defaultPrevented) return;
        if (el.getAttribute?.('role') !== 'button' || /^(BUTTON|A|INPUT|SELECT|TEXTAREA|SUMMARY)$/.test(el.tagName) || el.classList.contains('cal-cell')) return;
        ev.preventDefault();
        el.click();
    });
}
