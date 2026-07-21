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
// timeout 45초 — 서버가 503이면 2초 뒤 1회 재시도하므로(functions/gemini.js) 그 재시도까지 담을 수 있어야 한다.
// 30초로 끊으면 재시도가 끝나기 전에 클라이언트가 포기해 서버 비용만 쓰고 사용자는 실패를 본다.
export async function geminiText(opts, timeoutMs = 45000) {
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
