// ============================================================
// Subscription Registry (Firestore onSnapshot 리스너 중앙 관리)
// ============================================================
// 목적:
//   1) 리스너 해제 누락/누수 방지 — doLogout 에서 한 줄로 전체 해제
//   2) 재구독 시 이전 리스너 자동 해제 (재로그인, 월 변경 등)
//   3) 새 구독 추가 시 실수로 cleanup 빠뜨리는 위험 제거
//
// 사용:
//   import { setSubscription, clearAllSubscriptions } from '../subscriptions.js';
//
//   setSubscription('logs', db.collection('workLogs').onSnapshot(...));
//   // 같은 이름으로 다시 호출하면 이전 리스너 자동 unsubscribe 후 교체.
//
//   clearAllSubscriptions();  // 전체 해제 (로그아웃 시)

const slots = new Map();

export function setSubscription(name, unsub) {
    if (typeof unsub !== 'function') {
        console.warn(`[subscriptions] "${name}": unsubscribe 가 함수가 아님`, unsub);
        return;
    }
    // 같은 이름 기존 리스너가 있으면 먼저 해제
    const prev = slots.get(name);
    if (prev) {
        try { prev(); }
        catch (e) { console.error(`[subscriptions] "${name}" 이전 unsubscribe 오류:`, e); }
    }
    slots.set(name, unsub);
}

export function clearSubscription(name) {
    const unsub = slots.get(name);
    if (!unsub) return;
    try { unsub(); }
    catch (e) { console.error(`[subscriptions] "${name}" unsubscribe 오류:`, e); }
    slots.delete(name);
}

export function clearAllSubscriptions() {
    for (const [name, unsub] of slots) {
        try { unsub(); }
        catch (e) { console.error(`[subscriptions] "${name}" unsubscribe 오류:`, e); }
    }
    slots.clear();
}

export function hasSubscription(name) {
    return slots.has(name);
}

// 디버그용
export function listSubscriptions() {
    return [...slots.keys()];
}
