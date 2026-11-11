// 원문 낱말을 재분류하지 않고 검증된 의미 관계에 표시 정책을 적용한다. 네트워크 호출 없음.
// 판정 불가·미실시·예정·상향 보고를 내려온 지시로 확정하지 않는다.
export function isDirectiveLine(line, fact) {
    return fact?.reviewDirective === false && fact?.quote === line && Array.isArray(fact.events) && fact.events.some(event =>
        event.authority === true && event.state === 'occurred'
        && ['call', 'instruction'].includes(event.kind)
        && ['from', 'with'].includes(event.direction)
        && typeof event.evidence === 'string' && event.evidence.trim() && line.includes(event.evidence));
}

export function autoDirectives(content, meaning) {
    const lines = String(content || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    const selected = (meaning?.lines || []).filter(fact => lines[fact.index] === fact.quote && isDirectiveLine(fact.quote, fact));
    return [...new Set(selected.map(fact => fact.quote.replace(/^[-—–•·*\s]+/, '').trim()))];
}
