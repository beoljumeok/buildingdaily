// today.js extractDraft 응답 정규화 회귀 체크 — 모델이 내는 4가지 응답 꼴 전부 흡수하는지
// 실행: node scripts/check-extract-shapes.mjs
// ponytail: today.js는 firebase 의존이라 import 불가 → 정규화 로직 사본. 저쪽 고치면 여기도.
import assert from 'node:assert';

function normalize(parsed) {
    if (Array.isArray(parsed) && parsed.length && !parsed[0]?.summary && (parsed[0]?.items || parsed[0]?.op)) {
        parsed = parsed.length === 1 ? parsed[0]
            : { op: 'add', items: parsed.flatMap(p => Array.isArray(p?.items) ? p.items : []),
                inspection: parsed.flatMap(p => Array.isArray(p?.inspection) ? p.inspection : []) };
    }
    const op = ['save', 'edit', 'delete'].includes(parsed?.op) ? parsed.op : 'add';
    if (op !== 'add') return { op, items: [] };
    const items = Array.isArray(parsed) ? parsed
        : Array.isArray(parsed?.items) ? parsed.items
        : parsed?.summary ? [parsed]
        : [];
    const valid = items.filter(x => x && typeof x.summary === 'string' && x.summary.trim());
    const topInsp = (parsed && !Array.isArray(parsed) && Array.isArray(parsed.inspection)) ? parsed.inspection : [];
    const nestedInsp = valid.flatMap(x => Array.isArray(x.inspection) ? x.inspection : []);
    return { op: 'add', items: valid, inspection: [...topInsp, ...nestedInsp] };
}

const item = (s, extra) => ({ kind: '일지', summary: s, location: '', category: '기타', ...extra });

// ① 정상 꼴 {op,items}
assert.equal(normalize({ op: 'add', items: [item('a'), item('b')] }).items.length, 2);
// ② 항목 배열 그대로
assert.equal(normalize([item('a'), item('b')]).items.length, 2);
// ③ 단일 객체
assert.equal(normalize(item('a')).items.length, 1);
// ④ 배열로 한 겹 감싼 [{op,items}] — 긴 멀티 문장 실측 변형 (분류 소실 사고의 원인)
const wrapped = normalize([{ op: 'add', items: [item('펌프'), item('승강기', { inspection: [{ facility: '승강기', status: '정상', note: '' }] }), item('소방')] }]);
assert.equal(wrapped.items.length, 3, '감싼 배열 언랩 실패');
assert.equal(wrapped.inspection.length, 1, '항목 안 inspection 수집 실패');
// ⑤ save/edit 명령 꼴은 그대로
assert.equal(normalize({ op: 'save' }).op, 'save');
assert.equal(normalize([{ op: 'save' }]).op, 'save');
// ⑥ 진짜 빈 응답은 여전히 빈 items (폴백 트리거 유지)
assert.equal(normalize({ op: 'add', items: [] }).items.length, 0);

console.log('check-extract-shapes OK (6꼴)');
