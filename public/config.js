// ============================================
// 한빛프라자 - 설정 파일
// ============================================
// [보안 주의] geminiApiKey가 클라이언트에 노출되어 있습니다.
// 프로덕션 환경에서는 Firebase Cloud Functions 등을 통해
// 서버 사이드에서 API를 호출하도록 변경하는 것을 권장합니다.
// (Firebase 설정은 보안 규칙으로 보호되므로 클라이언트에 있어도 됩니다)

const CONFIG = {
    geminiApiKey: "YOUR_FIREBASE_API_KEY",
    
    firebase: {
        apiKey: "YOUR_FIREBASE_API_KEY",
        authDomain: "buildingdaily-app.firebaseapp.com",
        projectId: "buildingdaily-app",
        storageBucket: "buildingdaily-app.firebasestorage.app",
        messagingSenderId: "642581027130",
        appId: "1:642581027130:web:a757ead83e1c9c4c299803"
    }
};
