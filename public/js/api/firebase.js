// Firebase is loaded as compat scripts via CDN in index.html (v10.8.1).
// CONFIG is declared in classic-script config.js and is visible to modules
// via the global lexical environment.
firebase.initializeApp(CONFIG.firebase);

export const db = firebase.firestore();
export const auth = firebase.auth();
export const storage = firebase.storage();
