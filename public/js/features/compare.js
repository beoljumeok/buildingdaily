// ============================================
// 전후 비교 — 어떤 화면의 사진이든 두 장을 골라 크게 맞대 본다
// ============================================
// 현장 사진은 대개 둘 중 하나다 — ①문제가 있는 부분 ②같은 부분의 작업 전·후.
// 그 둘을 크게 비교하는 기능이다. 사진은 화면마다 다른 배열(workPhotos·photos·expPhotos…)에
// 흩어져 있지만 전부 공용 이미지 뷰어로 모이므로, 진입점은 뷰어 한 곳에만 둔다.
//
//   사진 클릭 → 뷰어 → [비교에 담기]   첫 장: 짧은 안내만 · 둘째 장: 곧바로 비교 화면
//
// ★담아 둔 첫 장은 state 에만 둔다(localStorage ✗). 어제 담다 만 사진이 오늘 튀어나오면
//   다시 고르는 것보다 헷갈린다. 로그아웃은 새로고침이라 다른 현장으로 새지도 않는다.
// ★저장은 [저장]을 눌렀을 때만. 모양은 최소로:
//     apartments/{aptId}/comparisons/{id} = { before, after, date:'YYYY-MM-DD', createdAt }
//   기존 사진 배열은 건드리지 않는다 — URL 문자열을 가리키기만 하고, 출처는 적지 않는다.
//   ★읽는 곳: monthlyReport.js 의 '전후 비교' 섹션과 인쇄본. 쓰기만 있는 필드를 만들지 않는다(§9).
//   ★규칙은 firestore.rules 의 apartments/{aptId}/{col}/{docId} 와일드카드에 얹혀 있다
//     (읽기=그 현장 멤버, 쓰기=그 현장 staff). 규칙 파일에는 이 컬렉션 이름이 안 나온다.
// ★note 는 없다 — 입력칸이 없는데 필드만 두면 쓰기만 있는 필드가 된다. 붙일 땐 둘을 같이.
// ★삭제는 실제 delete 다. 비교는 원본 기록이 아니라 기존 사진을 가리키는 묶음일 뿐이라
//   지워도 증빙이 사라지지 않는다(§4.13 '기록은 지우지 않는다'의 대상이 아니다).
import { aptCol } from '../api/firebase.js';
import { state } from '../store.js';
import { closeImageViewer, uiToast, uiConfirm } from '../utils/dom.js';
import { getTodayStr, withTimeout } from '../utils/date.js';
import { loadMonthlyReport } from './monthlyReport.js';

// §4.13 — Firestore compat 의 add()/delete() 는 오프라인이면 거부하지 않고 영원히 매달린다
const CAP_MS = 15000;
const capped = (e) => String(e && e.message).startsWith('compare: ');

// 저장된 사진만 담는다. 수정 폼 미리보기(photos.js)의 사진은 아직 base64(data:)일 수 있고,
//   그걸 저장하면 수 MB 가 comparisons 문서에 박힌다(§9 — Base64 를 Firestore 에 넣지 않는다).
const isStored = (u) => /^https?:\/\//.test(u || '');

function addToCompare() {
    const src = document.getElementById('viewerImage').getAttribute('src') || '';
    // ★디스패처는 가장 가까운 data-action 하나만 돌린다 — 이 버튼을 눌러도 뷰어는 저절로 안 닫힌다
    closeImageViewer();
    if (!isStored(src)) { uiToast('저장된 사진만 비교할 수 있어요. 먼저 저장해 주세요.', 'info'); return; }
    const first = state.comparePick;
    if (!first) { state.comparePick = src; uiToast('첫 번째 사진을 담았습니다', 'info'); return; }
    if (first === src) { uiToast('이미 담은 사진이에요. 비교할 다른 사진을 열어 주세요.', 'info'); return; }
    state.comparePick = null;
    openCompare({ before: first, after: src });   // 먼저 담은 쪽이 '전'
}

// cur = { before, after, id? } — id 가 있으면 저장된 비교(월별보고서에서 연 것)
function openCompare(cur) {
    state.compareCur = cur;
    document.getElementById('cmpBefore').src = cur.before;
    document.getElementById('cmpAfter').src = cur.after;
    syncBar();
    document.getElementById('compareModal').hidden = false;
}

// 저장 전: [↔ 바꾸기] [저장] · 저장 후(또는 저장된 것): [삭제].
//   ★저장한 뒤엔 바꾸기를 숨긴다 — 남겨 두면 화면의 순서와 저장된 순서가 어긋난다.
function syncBar() {
    const saved = !!(state.compareCur && state.compareCur.id);
    const m = document.getElementById('compareModal');
    m.querySelector('[data-action="swapCompare"]').hidden = saved;
    const save = m.querySelector('[data-action="saveCompare"]');
    save.hidden = saved;
    save.disabled = false;
    m.querySelector('[data-action="deleteCompare"]').hidden = !saved;
}

function swapCompare() {
    const cur = state.compareCur;
    if (!cur || cur.id) return;
    [cur.before, cur.after] = [cur.after, cur.before];
    openCompare(cur);
}

function closeCompare() {
    document.getElementById('compareModal').hidden = true;
    // 다음에 열 때 옛 사진이 새 사진 옆에 잠깐 비치지 않게 비운다
    document.getElementById('cmpBefore').removeAttribute('src');
    document.getElementById('cmpAfter').removeAttribute('src');
    state.compareCur = null;
}

async function saveCompare(btn) {
    const cur = state.compareCur;
    if (!cur || cur.id) return;
    // 신뢰 경계 — 담기에서 이미 걸렀지만 쓰기 직전에 한 번 더
    if (!isStored(cur.before) || !isStored(cur.after)) { uiToast('저장된 사진만 비교할 수 있어요.', 'error'); return; }
    btn.disabled = true;   // 두 번 눌러 두 벌이 되는 것을 막는다
    try {
        const ref = await withTimeout(aptCol('comparisons').add({
            before: cur.before,
            after: cur.after,
            // ★KST 'YYYY-MM-DD'. 월별보고서가 이 문자열로 범위 조회한다(date >= 'YYYY-MM-01').
            //   toISOString() 은 UTC 라 오전 9시 전엔 어제가 되고, 1일 아침엔 지난달 보고서로 샌다.
            date: getTodayStr(),
            createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        }), CAP_MS, 'compare: 저장이 늦어지고 있어요');
        cur.id = ref.id;
        syncBar();
        uiToast('저장했습니다. 이번 달 월별보고서에 들어갑니다.');
        refreshReport();
    } catch (e) {
        if (capped(e)) {
            // ★느린 것과 실패한 것은 다르다(§4.13). 쓰기는 취소되지 않아 나중에 들어갈 수 있다 —
            //   여기서 다시 누르게 두면 같은 비교가 두 벌이 된다. 버튼을 막아 둔 채로 알린다.
            uiToast('저장이 늦어지고 있어요. 잠시 뒤 월별보고서에서 확인해 주세요.', 'info', 4000);
            return;
        }
        console.error('전후 비교 저장 실패:', e);
        btn.disabled = false;
        uiToast('저장하지 못했습니다. 다시 눌러 주세요.', 'error');
    }
}

function deleteCompare() {
    const cur = state.compareCur;
    if (!cur || !cur.id) return;
    uiConfirm({ ok: '빼기', msg: '전후 비교를 월별 보고서에서 뺄까요?<br><span class="modal-note">사진은 그대로 남아요.</span>' }, async () => {
        try {
            await withTimeout(aptCol('comparisons').doc(cur.id).delete(), CAP_MS, 'compare: 삭제가 늦어지고 있어요');
            closeCompare();
            uiToast('뺐습니다.');
            refreshReport();
        } catch (e) {
            console.error('전후 비교 삭제 실패:', e);
            uiToast(capped(e) ? '삭제가 늦어지고 있어요. 잠시 뒤 다시 확인해 주세요.' : '빼지 못했습니다. 다시 시도해 주세요.', 'error');
        }
    });
}

// 월별보고서에서 누른 비교를 크게 연다 — loadMonthlyReport 가 state.reportData 에 둔 목록을 쓴다
function openSavedCompare(id) {
    const c = ((state.reportData && state.reportData.comparisons) || []).find((x) => x.id === id);
    if (c) openCompare({ id: c.id, before: c.before, after: c.after });
}

// 월별보고서를 보고 있을 때만 다시 그린다 — 안 그러면 방금 저장·삭제한 것이 달을 바꾸기 전까지 안 보인다.
//   다른 화면이면 건드리지 않는다(loadMonthlyReport 는 로딩 막을 띄운다). 탭에 들어갈 때 어차피 다시 읽는다.
function refreshReport() {
    const tab = document.getElementById('tabMonthly');
    if (tab && tab.classList.contains('active') && state.reportMonth) loadMonthlyReport(state.reportMonth);
}

export { addToCompare, swapCompare, saveCompare, closeCompare, deleteCompare, openSavedCompare };
