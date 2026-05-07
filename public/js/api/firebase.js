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
