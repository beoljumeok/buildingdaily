// Gemini 호출 공통 클라이언트 — 항상 Cloud Function 프록시를 경유한다.
//
// ⚠ 클라이언트에서 generativelanguage.googleapis.com 을 직접 부르지 말 것.
//    요즘 발급되는 Gemini 키는 서비스 계정 바인딩이라 HTTP 리퍼러 제한을 걸 수 없어(콘솔 옵션 비활성),
//    config.js 같은 공개 파일에 키를 두면 누구나 긁어 쓸 수 있다. 서버(functions/gemini.js)가 대신 호출한다.
import { auth } from './firebase.js';
import { fetchWithTimeout, withTimeout } from '../utils/date.js';

const FN_URL = 'https://us-central1-buildingdaily-app.cloudfunctions.net/geminiText';

/**
 * @param {{prompt: string, system?: string, temperature?: number, json?: boolean, maxOutputTokens?: number}} opts
 * @param {number} timeoutMs
 * @returns {Promise<string>} 모델 응답 텍스트 (실패 시 throw)
 */
// timeout 63초 — 서버 timeoutSeconds가 60초라, 그보다 짧게 끊으면 서버는 계속 돌며 과금하는데
// 클라만 포기해 유료 호출을 버리게 된다. 서버 예산(60) + 네트워크 여유(3)로 맞춘다.
// 서버 timeoutSeconds를 바꾸면 이 값도 그보다 크게 유지할 것.
// 토큰 갱신 대기 상한 — 캐시된 토큰이면 즉시 돌아오므로 짧아도 정상 흐름을 안 건드린다.
const TOKEN_TIMEOUT_MS = 10000;

export async function geminiText(opts, timeoutMs = 63000) {
    const user = auth.currentUser;
    if (!user) throw new Error('로그인이 필요합니다.');
    // ★토큰이 만료됐으면 여기서 네트워크를 탄다 — 상한이 없으면 fetch 근처도 못 가고 멎는다.
    const token = await withTimeout(user.getIdToken(), TOKEN_TIMEOUT_MS, '로그인 확인이 늦어요. 잠시 후 다시 시도해 주세요.');

    const res = await fetchWithTimeout(FN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify(opts),
    }, timeoutMs);

    // 분류 실패 진단에는 응답 본문만 보존한다. 인증 헤더·토큰은 포함하지 않는다.
    let data, responseText;
    if (opts.classification) {
        responseText = await res.text();
        try { data = JSON.parse(responseText); }
        catch { throw Object.assign(new Error('분류 프록시 응답 JSON이 잘못됐습니다.'), { code: 'proxy_json', status: res.status, responseText }); }
    } else data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || ('서버 오류 ' + res.status)), { status: res.status, ...(opts.classification ? { code: 'proxy_http', responseText } : {}) });
    if (!data.text) throw Object.assign(new Error('AI 응답이 비어 있습니다.'), opts.classification ? { code: 'empty_response', responseText, status: res.status } : {});
    return data.text;
}

// 컨테이너 예열 — AI 를 부르지 않고 함수만 깨운다(서버가 warmup 분기에서 바로 돌려준다).
// ★2026-08-26 실사용: 분류가 1분 넘게 걸린다는 신고. Gen2 함수는 유휴 뒤 첫 호출에서
//   컨테이너를 새로 띄우느라 수십 초가 든다. '오늘 적기'에 들어올 때 미리 깨워 둔다.
// 실패해도 조용히 넘어간다 — 예열은 있으면 좋은 것이지 없으면 안 되는 것이 아니다.
export async function warmGemini() {
    try {
        const user = auth.currentUser;
        if (!user) return;
        const token = await withTimeout(user.getIdToken(), TOKEN_TIMEOUT_MS, '로그인 확인 지연');
        await fetchWithTimeout(FN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify({ warmup: true }),
        }, 8000);
    } catch (e) { /* 예열 실패는 무시 */ }
}
