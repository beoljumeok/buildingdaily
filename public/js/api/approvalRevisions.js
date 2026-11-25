// ============================================
// 결재 문서의 '이전 판' — 2-30 (2026-10-07: 승인 뒤 고치면 이력만 남기고 승인 유지)
// ============================================
// 왜: 승인된 공문·지출품의를 소장이 고치면 예전엔 내용이 흔적 없이 덮였다(결재 상태는 '최종 승인' 그대로).
//     감사 때 "승인한 그 문서가 맞나"에 답할 수 없다. 그래서 바꾸기 **직전** 모습을 통째로 남긴다.
//     덮어쓰기(승인본 업데이트 · 지출품의 재상신)와 지우기(삭제 · 반려 문서 다시 쓰기) 모두.
//
// 어디에: apartments/{aptId}/approvalRevisions — 규칙 catch-all 로 소장만 쓰고 단지 멤버가 읽는다
//   (보안규칙 무변경 — 이번엔 앱 코드만).
//   ★한계: 그 catch-all 은 update·delete 도 열어 둬서 '이전 판' 문서 자체는 소장이 지울 수 있다.
//     그래서 요약을 history(append-only · by=본인 · at=서버시각 강제)에도 한 줄 남긴다 — 판을 지워도 '고쳤다'는 사실은 남는다.
//     진짜 불변이 필요해지면 규칙에서 approvalRevisions 의 update·delete 를 막을 것.
//
// ★실패하면 본 작업을 멈춘다(호출부가 throw 를 받아 수정·삭제를 안 한다).
//   이전 판을 못 남긴 채 덮어쓰면 그게 곧 이 기능이 막으려는 유실이다 — 유실 방지가 편의보다 먼저다.
import { aptCol, auth, logChange } from './firebase.js';
import { state } from '../store.js';

// history 에 남길 한 줄 요약 — 판 문서가 사라져도 무엇이 바뀌었는지 가늠할 수 있을 만큼만.
//   html 은 넣지 않는다(5,000자 상한 · 스타일 덩어리라 사람이 못 읽는다).
export function approvalSummary(d) {
    if (!d) return '';
    const r = d.rawData || {};
    const parts = [d.title || ''];
    if (r.expAmount) parts.push(`금액 ${r.expAmount}`);
    if (r.docPurpose) parts.push(String(r.docPurpose).slice(0, 300));
    if (r.expNote) parts.push(String(r.expNote).slice(0, 300));
    if (Array.isArray(r.docItems)) parts.push(r.docItems.map((it) => `${it.label || ''}:${it.value || ''}`).join(' / ').slice(0, 600));
    if (Array.isArray(r.docTableRows)) parts.push(r.docTableRows.map((t) => `${t.name || ''} ${t.amt || ''}`).join(' / ').slice(0, 600));
    const photos = r.docPhotos || r.expPhotos;
    if (Array.isArray(photos)) parts.push(`첨부 ${photos.length}장`);
    return parts.filter(Boolean).join(' | ');
}

export function approvalDocumentKind(doc) {
    const raw = doc?.rawData;
    if (!raw) return null;
    if (raw.type === 'doc' || raw.type === 'notice') return raw.type;
    return doc.type === 'expense' || raw.expTitle ? 'expense' : null;
}

// 지금 저장돼 있는 모습을 판으로 남기고 { revId, before } 를 돌려준다. 문서가 없으면 null.
//   reason: 'edit-approved'(승인본 업데이트) · 'resubmit'(재상신으로 덮어씀) · 'delete' · 'redraft-rejected'
export async function snapshotApproval(id, reason, expectedKind) {
    const snap = await aptCol('approvals').doc(id).get();
    if (!snap.exists) return null;
    const d = snap.data();
    if (expectedKind && (approvalDocumentKind(d) !== expectedKind || d.vpStatus !== '승인' || d.presStatus !== '승인')) {
        throw new Error('문서 종류나 결재 상태가 바뀌었습니다. 결재함에서 다시 열어 주세요.');
    }
    const ref = await aptCol('approvalRevisions').add({
        approvalId: id,
        reason,
        title: d.title || '',
        date: d.date || '',
        type: d.type || (d.rawData && d.rawData.type) || '',
        html: d.html || '',
        rawData: d.rawData || null,
        status: d.status || '',
        vpStatus: d.vpStatus || '',
        presStatus: d.presStatus || '',
        savedBy: auth.currentUser ? auth.currentUser.uid : '',
        savedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    // before 는 복사해서 돌려준다 — 호출부가 덮어쓴 뒤 history 요약에 쓰는데, 읽은 객체를 그대로 넘기면
    //   저장소 구현에 따라 덮어쓴 값이 비쳐 '옛 = 새'가 되고 logChange 가 조용히 건너뛴다(가짜 DB 에서 실측).
    return { revId: ref.id, before: { ...d, rawData: d.rawData ? JSON.parse(JSON.stringify(d.rawData)) : null } };
}

// 덮어쓰기·지우기가 끝난 뒤 history 에 한 줄 — after 는 새 내용 요약(지웠으면 '').
export function logApprovalChange(id, before, afterData, reason, revId) {
    logChange(`approvals/${id}`, approvalSummary(before), afterData ? approvalSummary(afterData) : '',
        { kind: '결재문서', op: reason, revisionId: revId || '', date: (before && before.date) || '' });
}

// 승인본을 고칠 때 approvals 문서에 같이 얹는 표시 — 결재함·본사 화면이 '승인 후 수정됨'을 띄운다.
export function editedMark(revId) {
    return {
        editedAfterApproval: true,
        lastEditedAt: firebase.firestore.FieldValue.serverTimestamp(),
        lastEditedBy: auth.currentUser ? auth.currentUser.uid : '',
        editCount: firebase.firestore.FieldValue.increment(1),
        lastRevisionId: revId,
    };
}

// 임시저장·반려 문서를 '이어서 작성'하면 원본은 새 문서가 저장된 **뒤에** 지운다 (2026-10-14 QA U04).
//   예전엔 폼으로 불러오는 순간 지웠다 — 고치다 그만두면 서버에는 아무 판도 안 남았다.
//   state.replaceDraft = { id, kind, rejected } 는 approvals.js editRejectedApproval 이 세우고,
//   그 폼을 비우거나 다른 내용으로 채우는 곳(reset·restore·지난 공고 쓰기)이 비운다(§4.10).
//   kind 가 다르면 손대지 않는다 — 공문을 이어 쓰다 지출품의를 올렸는데 공문 원본이 지워지면 안 된다.
// ★던지지 않는다 — 새 문서는 이미 저장됐다. 실패하면 옛 판이 하나 더 남을 뿐이다(안전한 쪽의 실패).
//   반려 문서는 지우기 전 판을 남기고, 판을 못 남기면 지우지 않는다(위 '실패하면 멈춘다'와 같은 원칙).
export async function finishDraftReplace(kind) {
    const r = state.replaceDraft;
    if (!r || r.kind !== kind) return;
    state.replaceDraft = null;
    try {
        const snap = r.rejected ? await snapshotApproval(r.id, 'redraft-rejected') : null;
        await aptCol('approvals').doc(r.id).delete();
        if (snap) logApprovalChange(r.id, snap.before, null, 'redraft-rejected', snap.revId);
    } catch (e) { console.error('이어서 작성한 원본 정리 실패(새 문서는 저장됨 · 옛 판이 남음):', e); }
}

// 이 문서의 이전 판들(최신 먼저). ★orderBy 를 안 건다 — where + 다른 필드 orderBy 는 복합 색인이 필요하다.
export async function listRevisions(id) {
    const snap = await aptCol('approvalRevisions').where('approvalId', '==', id).get();
    const out = snap.docs.map((x) => ({ id: x.id, ...x.data() }));
    const ms = (r) => (r.savedAt && typeof r.savedAt.toMillis === 'function' ? r.savedAt.toMillis() : 0);
    return out.sort((a, b) => ms(b) - ms(a));
}
