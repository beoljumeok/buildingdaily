// Firebase is loaded as compat scripts via CDN in index.html (v10.8.1).
// CONFIG is declared in classic-script config.js and is visible to modules
// via the global lexical environment.
firebase.initializeApp(CONFIG.firebase);

export const db = firebase.firestore();
export const auth = firebase.auth();
export const storage = firebase.storage();

// ============================================
// 멀티 테넌시 헬퍼 (Phase 1a)
// ============================================
// 현재는 한빛프라자로 하드코딩. Phase 2에서 Custom Claims로 동적 변경.
export const APT_ID = 'sample-site-1';

// 아파트 스코프 컬렉션: apartments/{aptId}/{collectionName}
export function aptCol(collectionName) {
    return db.collection('apartments').doc(APT_ID).collection(collectionName);
}

// 아파트 스코프 Storage 경로: apartments/{aptId}/{path}
export function aptStorageRef(path) {
    return storage.ref().child(`apartments/${APT_ID}/${path}`);
}
