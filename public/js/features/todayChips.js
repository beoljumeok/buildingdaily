// ============================================
// '오늘 적기' 추천 입력 칩 — 빈 입력창 앞에서 "뭘 써야 하지"로 막히는 것만 푼다.
//
// 지키는 것:
//   · 누르면 입력창을 **채우기만** 한다. 자동 전송 금지 — 확인 없이 보내지면
//     소장이 안 한 일이 그대로 기록으로 굳는다(일지는 법정 증빙이라 되돌리기가 비싸다).
//   · AI 호출 없음. 이미 구독돼 있는 state(todayComplaints·todaySafety)만 읽는다.
//     새 Firestore 조회도 없다 → 오분류 위험 0.
//   · 상황 데이터가 없으면 고정 칩만. 빈 칩 자리는 만들지 않는다.
//
// today.js와 분리한 이유: today.js는 모듈 로드 시점에 document를 만지므로 Node에서
//   import가 안 된다. 문구 생성 로직만 떼어 두면 scripts/check-today-chips.mjs가
//   그대로 돌려볼 수 있다.
// ============================================
import { state } from '../store.js';
import { html } from '../utils/dom.js';
import { getTodayStr } from '../utils/date.js';

// 실제 저장된 일지에서 반복되는 일 — 단, 개조식("~실시")이 아니라 소장이 말하는 대로.
// 첫 칩은 일부러 "다 정상"을 쓴다: today.js의 ALL_OK_RE가 이 표현을 잡아 설비 점검
// 카드까지 만들어 주므로, 칩 하나로 그 기능을 자연스럽게 보여 준다.
// '업체 방문해서 점검하고 갔어'는 뺐다 — 어디·어느 업체·무슨 문제가 다 빠져 있어
// 그대로 저장되면 증거로서 값이 0인 줄이 일지에 남는다(실제 일지는 "배수 펌프업체 방문
// 압력 에러 체크"처럼 셋 다 있다). 남긴 둘은 실제 저장 문형과 일치한다.
const FIXED_CHIPS = [
    '오늘 시설물 점검 다 정상이야',
    '관리원이랑 전기 검침 했어',
];

const MAX_CHIPS = 4;
// "707호" / "1203 호" — 호수는 숫자만 뽑아 쓴다. 민원 제목 본문은 칩에 넣지 않는다
// (80자로 잘린 제목이 그대로 입력창에 들어가 잘린 채 저장되는 게 더 나쁘다).
const HO_RE = /(\d{1,4})\s*호/;
// 법정점검은 몇 달 뒤 것까지 구독돼 있다. 오늘 적을 만한 건 코앞인 것뿐이라 2주로 끊는다.
const SAFETY_NEAR_DAYS = 14;
// 점검 이름이 길면 칩 하나가 두 줄이 되어 말풍선 영역을 잡아먹는다. 자르면 어중간하게 끊긴
// 문장이 그대로 입력창에 들어가므로, 자르지 말고 그 칩을 통째로 생략한다(고정 칩이 대신 채움).
const SAFETY_NAME_MAX = 14;

// 'YYYY-MM-DD' → 오늘로부터 며칠. 양쪽 다 같은 방식(UTC 자정)으로 파싱하므로 차이는 정확.
function daysFromToday(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return null;
    return Math.round((new Date(dateStr) - new Date(getTodayStr())) / 86400000);
}

/**
 * 지금 보여 줄 칩 문구들. 순서 = 상황(민원 → 점검) 먼저, 고정 칩이 뒤를 채움.
 * @returns {string[]} 최대 MAX_CHIPS개
 */
export function todayChipTexts() {
    const texts = [];

    // ① 미해결 민원 — 호수가 읽히는 첫 건 하나만. (목록은 최신순으로 정렬돼 들어온다)
    for (const c of state.todayComplaints || []) {
        const m = HO_RE.exec(String((c && c.title) || ''));
        // '처리했어'는 민원 상태를 바꿔주지 않는데 완료된 것처럼 들린다("적었는데 왜 아직
        // 진행 중이지?"). 상태를 단정하지 않는 표현으로 — 완료 처리는 알림 카드 탭이 담당.
        if (m) { texts.push(`${m[1]}호 다녀와서 조치했어`); break; }
    }

    // ② 코앞인 법정점검 — 기한이 지난 것 포함(daysFromToday가 음수)
    for (const s of state.todaySafety || []) {
        const d = daysFromToday(s && s.date);
        if (d === null || d > SAFETY_NEAR_DAYS) continue;
        const name = String((s && s.name) || '').trim();
        if (name && name.length <= SAFETY_NAME_MAX) { texts.push(`${name} 업체에 일정 잡았어`); break; }
    }

    // ③ 고정 칩으로 나머지 채우기
    for (const t of FIXED_CHIPS) {
        if (texts.length >= MAX_CHIPS) break;
        texts.push(t);
    }
    return texts.slice(0, MAX_CHIPS);
}

/**
 * 칩 마크업. 문구는 전부 html`` 태그드 템플릿을 지나므로 자동 escape 된다
 * (민원 제목·점검 이름 = 사용자 입력). data-text 값도 같은 경로라 따옴표가 escape 되어
 * 속성이 깨지지 않는다 — today.js의 data-title="${c.title}"과 같은 패턴.
 * @param {string[]} texts
 * @returns {string} HTML 문자열
 */
export function todayChipsHtml(texts) {
    if (!texts || !texts.length) return '';
    const chips = texts.map(t =>
        html`<button type="button" class="tdy6-sug" data-action="applyTodayChip" data-text="${t}">${t}</button>`);
    return String(html`<span class="tdy6-sug-lbl">이렇게 적어 보세요</span>${chips}`);
}

/**
 * 칩 줄 그리기. today.js의 renderThread()·renderTodayFeed()에서 부른다.
 *
 * 숨김 조건 = 챗에 메시지가 한 건이라도 있으면(state.todayMsgs.length). 이유:
 *   1) 칩이 푸는 문제는 '첫 문장을 못 떼는 것' 하나다. 한 번 적어 본 뒤에는 안내가 아니라 잡음.
 *   2) 스트림이 아래 정렬(justify-content:flex-end)이라 칩 줄이 상주하면 말풍선 영역을
 *      영구히 갉아먹는다. 노트북 화면에서 이미 짧다.
 *   3) ★초안 카드([이대로 저장]/[고치기])나 수정 대기 배너가 떠 있는 순간에는 입력창이
 *      이미 채워져 있거나 저장 판단을 기다리는 중이다. 그 옆에 '입력창을 덮어쓰는 버튼'을
 *      두면 오조작이 된다. 메시지 유무로 끊으면 이 두 경우가 한꺼번에 걸러진다.
 * 새로고침하면 todayMsgs가 비므로 칩이 다시 뜬다 — 새 세션의 빈 입력창이라 의도한 동작.
 * off = 몇 번 써 본 사람(today.js examplesOff) — 그때는 아예 안 띄운다(2026-10-07 사용자).
 * 자리는 둘이다: PC = 대화 맨 위 인사 말풍선 안(#todayIntroEx) · 휴대폰 적기 화면 = 입력칸 위 줄(#todaySuggest).
 *   PC 에서 #todaySuggest 는 CSS 가 숨긴다(styles.css 2-30 블록).
 */
export function renderTodayChips(off = false) {
    const markup = (state.todayMsgs || []).length || off ? '' : todayChipsHtml(todayChipTexts());
    const box = document.getElementById('todaySuggest');
    if (box) { box.innerHTML = markup; box.style.display = markup ? '' : 'none'; }
    const intro = document.getElementById('todayIntroEx');   // renderThread 가 빈 화면일 때만 만든다
    if (intro) intro.innerHTML = markup;
}

/** 칩 클릭 — 입력창을 채우고 커서만 옮긴다. 전송은 소장이 직접. */
export function applyTodayChip(el) {
    const input = document.getElementById('todayInput');
    if (!input) return;
    // 이미 적던 글이 있으면 덮어쓰지 않고 다음 줄에 잇는다 — 칩은 todayMsgs가 빌 때만
    // 뜨지만 '입력창에 타이핑 중'은 그 조건에 안 걸려서, 덮어쓰면 조용한 유실이 된다.
    const cur = input.value.trim();
    const text = el.dataset.text || '';
    input.value = cur ? cur + '\n' + text : text;
    // today.js가 input 이벤트에 autoGrow와 entryStart를 걸어 뒀다. 직접 부르는 대신
    // 이벤트를 쏴서 재사용한다(칩을 누른 순간이 '기록 시작'이 맞다 — entryStart는 멱등).
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
}
