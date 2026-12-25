// 본사(HQ) 뷰 API — functions/hq.js 호출 헬퍼
// 본사 계정은 Firestore SDK를 쓰지 않는다(aptId claim이 없어 규칙상 아무것도 못 읽음).
// 모든 데이터는 이 함수들(hqSites · hqSiteData · hqFile)로만 들어온다.
import { auth } from './firebase.js';
import { withTimeout } from '../utils/date.js';

const BASE = 'https://asia-northeast3-buildingdaily-app.cloudfunctions.net';   // 서울 — Firestore 와 같은 지역(12-07 · functions/hq.js 지역 주석)
// 서버 timeoutSeconds(60) + 여유 3 — 서버보다 짧으면 응답을 버리고 과금만 된다(§4.13와 동일 원칙)
const TIMEOUT_MS = 63000;

// blob=true: 성공이면 본문을 Blob 으로 돌려준다(결재 첨부 · 2-30). 실패 응답은 JSON 오류 문구라 아래와 같이 읽는다.
export async function callHq(fnName, payload, { blob = false } = {}) {
    const user = auth.currentUser;
    if (!user) throw new Error('로그인이 필요합니다.');
    // 토큰이 만료됐으면 여기서 네트워크를 탄다 — 상한이 없으면 fetch 근처도 못 가고 멎는다
    const idToken = await withTimeout(user.getIdToken(), 10000, '로그인 확인이 늦습니다. 잠시 후 다시 시도해 주세요.');

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
        const res = await fetch(`${BASE}/${fnName}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
            body: JSON.stringify(payload || {}),
            signal: ctrl.signal,
        });
        // ★res.json() 을 이 try 안에서 읽는다. 예전엔 fetch 직후 finally 로 타이머를 껐는데,
        //   fetch 가 풀리는 시점은 '헤더까지'라 본문을 기다리는 구간엔 상한이 없었다
        //   (utils/date.js 의 fetchWithTimeout 이 앓던 것과 같은 버그 — 본사 관제뷰가
        //    시연 도중 무한 로딩될 수 있었다). 타이머는 본문까지 읽은 뒤에 끈다.
        if (blob && res.ok) {
            const b = await res.blob();   // ★본문까지 읽은 뒤에 타이머를 끈다(아래와 같은 이유)
            clearTimeout(timer);
            return b;
        }
        const data = await res.json();
        clearTimeout(timer);
        // 서버가 한국어 고정 문구만 내려준다 — 그대로 노출해도 안전
        if (!res.ok) throw new Error(data.error || '불러오지 못했습니다.');
        return data;
    } catch (e) {
        clearTimeout(timer);
        if (e.name === 'AbortError') throw new Error('응답이 너무 늦습니다. 잠시 후 다시 시도해 주세요.');
        if (e.name === 'SyntaxError') throw new Error('불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
        if (e instanceof Error && e.message) throw e;   // 위에서 던진 서버 문구는 그대로
        throw new Error('연결에 실패했습니다.');
    }
}

export const fetchHqSites = () => callHq('hqSites');
export const fetchHqSiteData = (aptId, options = {}) => callHq('hqSiteData', { aptId, ...options });
// 결재 첨부 한 장 — Blob. 화면은 URL.createObjectURL 로 그리고 상세창을 닫을 때 revoke 한다.
export const fetchHqFile = (aptId, approvalId, idx) => callHq('hqFile', { aptId, approvalId, idx }, { blob: true });
// 일지·민원 사진 한 장 — kind = 'logs' | 'complaints' · 번호는 목록 photoCount 와 같은 자 (2026-11-16)
export const fetchHqRecordFile = (aptId, kind, id, idx) => callHq('hqFile', { aptId, kind, id, idx }, { blob: true });
// 주간 취합(2026-11-17) — 한 현장 · 한 주(start = 월요일 'YYYY-MM-DD'). 서버가 계산만 하고 저장하지 않는다
// demo = 데모 본사의 예시 일지·민원({logs, complaints}) — 서버가 DB 대신 이걸로 계산만 한다(demo-hq 만 · 11-19)
export const fetchHqWeekly = (aptId, start, demo = null) => callHq('hqWeekly', { aptId, start, ...(demo ? { demo: { logs: demo.logs, complaints: demo.complaints } } : {}) });
// 문제 예측 · 사업장 분석(2026-12-25) — demo = 데모 본사의 예시 기록 [{aptId, logs, complaints}] · 주소는 저장하지 않는다
export const fetchHqForecast = (demo = null) => callHq('hqForecast', demo ? { demo } : {});
export const fetchHqMarket = address => callHq('hqMarket', { address });
