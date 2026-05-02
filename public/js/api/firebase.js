// Firebase is loaded as compat scripts via CDN in index.html (v10.8.1).
// CONFIG is declared in classic-script config.js and is visible to modules
// via the global lexical environment.
firebase.initializeApp(CONFIG.firebase);

export const db = firebase.firestore();
export const auth = firebase.auth();
export const storage = firebase.storage();

// ============================================
// 멀티 테넌시 헬퍼 (Phase 2)
// ============================================
// 로그인 시 Custom Claims에서 aptId를 읽어 setAptId()로 설정.
// 로그인 전에는 null — aptCol()/aptStorageRef() 호출 시 에러 발생하므로
// 반드시 로그인 후 데이터 로드해야 함 (현재 흐름 그대로).
let APT_ID = null;

export { APT_ID };

export function setAptId(id) { APT_ID = id; }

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
