// Firebase is loaded as compat scripts via CDN in index.html (v10.8.1).
// CONFIG is declared in classic-script config.js and is visible to modules
// via the global lexical environment.
firebase.initializeApp(CONFIG.firebase);

export const db = firebase.firestore();
// ★전송 방식을 롱폴링으로 고정한다 (2026-09-09 실측).
//   기본 WebChannel 은 첫 스냅샷이 간헐적으로 10~80초 늦었다 — 46회차 중 22회(48%)만 배달됐고,
//   느린 회선에서 빈도가 크게 올랐다. 강제 롱폴링은 44회차 전부(100%) 배달, 404·재연결 0건.
//   정상 회차 손해는 구독→첫 +0.08초 · 화면 표시 +0.13초로 작고, idle 5분 유지 비용은 사실상 같다.
//   ★`experimentalAutoDetectLongPolling` 을 켜는 건 의미 없다 — SDK 10.8.1 에서 이미 기본 true 다.
//     실제 대조군은 이 플래그뿐이었다(실측으로 확인).
//   ★settings() 는 첫 작업 전에 불러야 한다. 이 줄을 db 생성보다 뒤로 미루지 말 것.
//   되돌리기: 이 한 줄을 지우면 예전 동작으로 돌아간다. 검사: node scripts/check-longpolling.mjs
db.settings({ experimentalForceLongPolling: true });
export const auth = firebase.auth();
export const storage = firebase.storage();

// ============================================
// 멀티 테넌시 헬퍼 (Phase 2 / 3)
// ============================================
// 로그인 시:
//   - Custom Claims에서 aptId 읽고 setAptId()
//   - apartments/{aptId} 문서에서 name 읽고 setAptName() (사이드바/양식 표시용)
// 로그인 전에는 둘 다 비어있음.
let APT_ID = null;
let APT_NAME = '';

export { APT_ID, APT_NAME };

export function setAptId(id) { APT_ID = id; }
export function setAptName(name) { APT_NAME = name || ''; }
// 양식/사이드바에서 매번 최신 값을 읽기 위한 getter (live binding 의존 X)
export function getAptName() { return APT_NAME; }

// 아파트 스코프 컬렉션: apartments/{aptId}/{collectionName}
export function aptCol(collectionName) {
    if (!APT_ID) throw new Error('aptCol: 로그인 전 호출 불가');
    return db.collection('apartments').doc(APT_ID).collection(collectionName);
}

// 옛 날짜는 기존 문서 ID를 유지하고, 비어 있는 날짜는 카톡과 같은 날짜 ID를 사용한다.
// Firestore 웹 SDK는 트랜잭션 안에서 쿼리 대신 문서 참조만 읽을 수 있다.
export async function writeWorkLogDay(date, makePatch, editingId = null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('업무일지 날짜가 올바르지 않습니다.');
    const col = aptCol('workLogs');
    const daily = col.doc(date);
    const old = editingId ? null : (await col.where('date', '==', date).limit(1).get()).docs[0]?.ref;
    const target = editingId ? col.doc(editingId) : old || daily;
    return db.runTransaction(async tx => {
        let ref = target;
        let snap = await tx.get(ref);
        if (!snap.exists && !editingId && ref.id !== daily.id) {
            ref = daily;
            snap = await tx.get(ref);
        }
        const before = snap.exists ? snap.data() : null;
        if ((editingId && !before) || (before && before.date !== date)) {
            throw new Error('업무일지를 다시 불러온 후 저장해 주세요.');
        }
        const patch = makePatch(before);
        if (patch === null) tx.delete(ref);
        else if (snap.exists) tx.update(ref, patch);
        else tx.set(ref, { date, content: '', workPhotos: [], tags: [], timestamp: firebase.firestore.FieldValue.serverTimestamp(), ...patch });
        return { id: ref.id, before, patch };
    });
}

// 아파트 스코프 Storage 경로: apartments/{aptId}/{path}
export function aptStorageRef(path) {
    if (!APT_ID) throw new Error('aptStorageRef: 로그인 전 호출 불가');
    return storage.ref().child(`apartments/${APT_ID}/${path}`);
}

// ============================================
// 기록 변경 이력 (history) — append-only
// ============================================
// 왜: 타임라인·인쇄물을 분쟁 소명 자료로 쓰려면 "사후에 고쳐지지 않았다"를 보여야 한다.
//     지금까지는 일지를 고치면 이전 내용이 흔적 없이 덮여서, "그거 지금 만든 거 아니냐"에
//     반박할 근거가 없었다. 소급이 안 되는 종류라 값이 필요해지기 전에 쌓아 둔다.
// 규칙: firestore.rules에서 create만 허용하고 update/delete는 막아야 로그 자체가 증거가 된다.
//     규칙을 아직 안 올렸으면 여기 쓰기는 permission-denied로 조용히 실패한다(본 작업은 정상).
// 화면 표시는 아직 없음 — 필요해질 때 타임라인 줄 옆 '수정됨' 배지로 붙인다.
// ponytail: 클라이언트가 쓰는 이력이라 "고치거나 지울 수 없다"까지만 보장한다.
//     소장이 없는 이력을 새로 만들어 넣는 것은 못 막는다(규칙상 create는 열려 있어야 하므로).
//     진짜 무결성이 필요해지면 Cloud Function에서만 쓰도록 옮기고 클라이언트 create를 닫을 것.
export function logChange(target, before, after, meta = {}) {
    try {
        const b = String(before ?? ''), a = String(after ?? '');
        if (b === a) return;   // 안 바뀌었으면 남기지 않는다
        aptCol('history').add({
            target,                          // 예: 'workLogs/abc123'
            before: b.slice(0, 5000),        // 5,000자 상한 — 사진 base64 같은 게 섞여도 문서가 안 터지게
            after: a.slice(0, 5000),
            ...meta,                         // date, kind 등 조회용 부가정보
            by: auth.currentUser ? auth.currentUser.uid : '',
            at: firebase.firestore.FieldValue.serverTimestamp(),
        }).catch(e => console.error('변경 이력 기록 실패(본 작업은 정상 완료):', e));
    } catch (e) {
        // 이력 때문에 사용자의 수정·삭제가 죽으면 안 된다 — 무중단 원칙(§4.11)
        console.error('변경 이력 기록 실패(본 작업은 정상 완료):', e);
    }
}
