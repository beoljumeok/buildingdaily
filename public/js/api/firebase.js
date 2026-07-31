// Firebase is loaded as compat scripts via CDN in index.html (v10.8.1).
// CONFIG is declared in classic-script config.js and is visible to modules
// via the global lexical environment.
firebase.initializeApp(CONFIG.firebase);

export const db = firebase.firestore();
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
