// 본사 주간 취합 요약 — '이번 주 핵심' 2~3줄(2026-11-19 · 사용자 "주간 취합 요약").
//   업무표는 그대로 두고(낱말 규칙 · functions/weekly.js) 그 위에 AI 가 고른 핵심만 얹는다. 화면에서만 쓰고 저장하지 않는다(운영 가이드 관문 4).
//   ★근거가 없거나 원문에 없는 숫자가 든 줄은 버린다 — '지키라'(원본 숫자 그대로)와 '지어내지 말라'를 한 쌍으로 말하고(§4.13),
//     말한 대로 했는지는 프롬프트가 아니라 이 파일이 다시 센다(§4.14 '지어낸 숫자를 세는 반대 방향 검사').
//   검사: node scripts/check-weekly-summary.mjs
const WD = ['일', '월', '화', '수', '목', '금', '토'];
const day = (iso) => { const [, m, d] = String(iso).split('-').map(Number); return `${m}월 ${d}일(${WD[new Date(`${iso}T00:00:00Z`).getUTCDay()]})`; };
const short = (iso) => { const [, m, d] = String(iso).split('-').map(Number); return `${m}/${d}`; };

// 근거 목록 — 업무표 줄 · 이 주 전부터 남은 민원 · 반복. 번호 = 화면에서 원문을 여는 열쇠
export function weeklyEvidence(r) {
    const items = [];
    for (const x of r.rows || []) items.push({ text: `${day(x.date)} · ${x.field} · ${x.text}${x.status ? ` · ${x.status}` : ''}${x.open ? ' · 이어질 일' : ''}`, source: x.source });
    const inRows = new Set((r.rows || []).map(x => `${x.source.kind}:${x.source.id}:${x.source.line ?? ''}`));
    for (const f of r.followUps || []) {
        if (inRows.has(`${f.source.kind}:${f.source.id}:${f.source.line ?? ''}`)) continue;   // 이 주 줄이면 이미 위에
        items.push({ text: `${day(f.date)} 접수 · 민원 · ${f.text} · ${f.ageDays}일째 ${f.status || '미완료'}`, source: f.source });
    }
    for (const p of r.repeats || []) items.push({ text: `반복 · ${p.key} · ${p.weeks}주째 · ${p.dates.map(short).join(', ')}`, source: p.sources[0] });
    return items.map((it, i) => ({ ...it, n: i + 1 }));
}

export function weeklyPrompt(site, r, items = weeklyEvidence(r)) {
    return `다음은 건물 관리 현장 '${site}'의 ${day(r.week.start)}~${day(r.week.end)} 업무 기록이다. 본사 담당자가 30초 안에 읽을 '이번 주 핵심'을 2~3줄로 쓴다.
- 각 줄은 개조식 한 문장(~함, ~필요, ~중으로 끝냄), 45자 안팎.
- 중요한 순서: 아직 안 끝난 일·이어질 일·반복되는 문제 → 처리를 마친 일 → 일상 점검.
- 각 줄의 근거 번호를 refs 에 단다(아래 [번호]). 근거가 없는 줄은 쓰지 않는다.
- 원본에 있는 날짜·수량·층·호수는 그대로 쓰고, 원본에 없는 날짜·금액·수치·업체명을 새로 지어내지 않는다.
- 별표(*)나 우물정(#) 같은 기호는 쓰지 않는다.
- JSON 으로만 답한다: {"lines":[{"text":"...","refs":[1,3]}]}
기록:
${items.map(it => `[${it.n}] ${it.text}`).join('\n')}`;
}

// 모델 답 → 화면에 실을 줄. 근거 번호가 없거나 범위 밖이면 버리고, 숫자는 근거 원문(+근거 개수)에 있는 것만 허락한다
export function groundSummary(raw, items, max = 3) {
    let data;
    try { data = typeof raw === 'string' ? JSON.parse(raw.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '')) : raw; } catch { return []; }
    const lines = Array.isArray(data?.lines) ? data.lines : Array.isArray(data) ? data : [];
    const byN = new Map(items.map(it => [it.n, it]));
    const out = [];
    for (const l of lines) {
        const text = String(l?.text || '').replace(/[*#]/g, '').replace(/\s+/g, ' ').trim();
        const refs = [...new Set((Array.isArray(l?.refs) ? l.refs : []).map(Number))].filter(n => byN.has(n));
        if (!text || text.length > 90 || !refs.length) continue;
        const allowed = new Set([String(refs.length), ...refs.flatMap(n => byN.get(n).text.match(/\d+/g) || [])]);
        if ((text.match(/\d+/g) || []).some(d => !allowed.has(d))) continue;   // 지어낸 숫자
        out.push({ text, refs: refs.map(n => byN.get(n)) });
        if (out.length === max) break;
    }
    return out;
}
