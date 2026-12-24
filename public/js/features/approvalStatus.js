// 결재 한 건의 상태를 '글자'로 정한다 — 화면과 검사가 같은 함수를 쓰게 따로 두었다.
// 의존성 없음(Firebase를 안 붙인다) — 그래야 검사 스크립트가 그대로 import 해서 돌린다.
// 검사: node scripts/check-approval-status.mjs

// 결재 한 건의 상태를 글자로 정한다 — 화면과 검사가 같은 함수를 쓰도록 밖으로 뺐다.
// 색은 여기서 정하지 않는다(2026-08-22 합의: 상태는 글자·순서·굵기로만 말한다).
//   myTurn = 내 결재를 기다리는 건. 결재함은 회장·부회장이 하루 한 번 열어 '내 것'만
//   골라내는 화면이라, 색을 걷은 만큼을 정렬(맨 위 묶음)로 갚는다. 소장은 올린 쪽이라
//   내 차례가 없다 — 소장 화면에는 묶음 제목도 뜨지 않는다.
export function approvalStatus(data, role) {
    const vpPending   = data.vpStatus   !== '승인';
    const presPending = data.presStatus !== '승인';
    const rejected    = data.vpStatus === '반려' || data.presStatus === '반려';
    const approved    = data.vpStatus === '승인' && data.presStatus === '승인';
    const myTurn = !approved && !rejected &&
        ((role === 'president' && presPending) || (role === 'vp' && vpPending));

    let statusText;
    if (approved)      statusText = '최종 승인';
    else if (rejected) statusText = '반려';
    else if (myTurn)   statusText = '결재 요청';
    else if (role === 'manager') {
        // 12-07 사용자: 결재선 원·'1/3' 대신 예전처럼 글자로 — 아무도 안 했으면 '결재 대기중', 한 사람만 했으면 남은 사람
        if (!vpPending && presPending)      statusText = '회장 결재 대기중';
        else if (vpPending && !presPending) statusText = '부회장 결재 대기중';
        else                                statusText = '결재 대기중';
    } else statusText = '결재 대기';

    return { statusText, myTurn, done: approved || rejected };
}

// 소장이 아직 안 열어 본 반려(12-23) — '오늘'과 결재함 빨간 숫자가 같은 함수를 쓴다. 문서를 열면 빠지고, 결재함 '반려' 탭에는 그대로 남는다.
//   다시 올렸다가 또 반려되면 상신 차수(approvalRound)가 달라져 새 반려로 잡힌다.
// ponytail: 열어 봤는지는 이 기기에만 적는다 — 폰에서 연 반려가 PC '오늘'엔 한 번 더 뜬다. 거슬리면 approvals 문서에 적을 것.
const REJECT_SEEN_KEY = 'bd_reject_seen';
const rejectKey = (d) => `${d.id}:${d.approvalRound ?? 0}`;
function seenRejects() {
    try { const v = JSON.parse(localStorage.getItem(REJECT_SEEN_KEY)); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function isRejected(data) {
    return data.status !== '임시저장' && approvalStatus(data, 'manager').statusText === '반려';
}
export function newRejects(list) {
    const seen = seenRejects();
    return (list || []).filter((d) => isRejected(d) && !seen.includes(rejectKey(d)));
}
export function markRejectSeen(data) {
    const seen = seenRejects(), key = rejectKey(data);
    if (seen.includes(key)) return;
    try { localStorage.setItem(REJECT_SEEN_KEY, JSON.stringify([...seen, key].slice(-200))); } catch { /* 저장소 막힘 — 다음에도 뜬다(놓치는 것보다 낫다) */ }
}
