// 본사(HQ) 뷰 API — functions/hq.js 호출 헬퍼
// 본사 계정은 Firestore SDK를 쓰지 않는다(aptId claim이 없어 규칙상 아무것도 못 읽음).
// 모든 데이터는 이 두 함수로만 들어온다.
import { auth } from './firebase.js';

const BASE = 'https://us-central1-buildingdaily-app.cloudfunctions.net';
// 서버 timeoutSeconds(60) + 여유 3 — 서버보다 짧으면 응답을 버리고 과금만 된다(§4.13와 동일 원칙)
const TIMEOUT_MS = 63000;

async function callHq(fnName, payload) {
    const user = auth.currentUser;
    if (!user) throw new Error('로그인이 필요합니다.');
    const idToken = await user.getIdToken();

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try {
        res = await fetch(`${BASE}/${fnName}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
            body: JSON.stringify(payload || {}),
            signal: ctrl.signal,
        });
    } catch (e) {
        throw new Error(e.name === 'AbortError' ? '응답이 너무 늦습니다. 잠시 후 다시 시도해 주세요.' : '연결에 실패했습니다.');
    } finally {
        clearTimeout(timer);
    }

    // 서버가 한국어 고정 문구만 내려준다 — 그대로 노출해도 안전
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '불러오지 못했습니다.');
    return data;
}

export const fetchHqSites = () => callHq('hqSites');
export const fetchHqSiteData = (aptId) => callHq('hqSiteData', { aptId });
