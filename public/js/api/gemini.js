// Gemini 호출 공통 클라이언트 — 항상 Cloud Function 프록시를 경유한다.
//
// ⚠ 클라이언트에서 generativelanguage.googleapis.com 을 직접 부르지 말 것.
//    요즘 발급되는 Gemini 키는 서비스 계정 바인딩이라 HTTP 리퍼러 제한을 걸 수 없어(콘솔 옵션 비활성),
//    config.js 같은 공개 파일에 키를 두면 누구나 긁어 쓸 수 있다. 서버(functions/gemini.js)가 대신 호출한다.
import { auth } from './firebase.js';
import { fetchWithTimeout } from '../utils/date.js';

const FN_URL = 'https://us-central1-buildingdaily-app.cloudfunctions.net/geminiText';

/**
 * @param {{prompt: string, system?: string, temperature?: number, json?: boolean, maxOutputTokens?: number}} opts
 * @param {number} timeoutMs
 * @returns {Promise<string>} 모델 응답 텍스트 (실패 시 throw)
 */
// timeout 63초 — 서버 timeoutSeconds가 60초라, 그보다 짧게 끊으면 서버는 계속 돌며 과금하는데
// 클라만 포기해 유료 호출을 버리게 된다. 서버 예산(60) + 네트워크 여유(3)로 맞춘다.
// 서버 timeoutSeconds를 바꾸면 이 값도 그보다 크게 유지할 것.
export async function geminiText(opts, timeoutMs = 63000) {
    const user = auth.currentUser;
    if (!user) throw new Error('로그인이 필요합니다.');
    const token = await user.getIdToken();

    const res = await fetchWithTimeout(FN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify(opts),
    }, timeoutMs);

    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('서버 오류 ' + res.status));
    if (!data.text) throw new Error('AI 응답이 비어 있습니다.');
    return data.text;
}
