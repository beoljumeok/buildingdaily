// 결재 조회에 건수 상한(limit)이 없는지 — QA 12-01 §4·§9 '완료가 쌓이면 오래된 대기가 사라짐'
// 실행: node scripts/check-approvals-no-cap.mjs
//
// ★가짜 Firestore(lib/fake-app.mjs)는 limit 을 무시한다. 그 위에서 화면을 돌리면 상한이 있어도 초록이다
//   (운영 가이드 §8-4 '가짜는 결함을 거르는 조건까지 흉내 내야 한다'). 그래서 원인 자체 — 조회 사슬의 limit —
//   을 잰다. 파일 전체가 아니라 aptCol('approvals') 에서 .get()/.onSnapshot( 까지의 **그 사슬 안만** 본다(§8-12).
import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';

const DIR = new URL('../public/js/features/', import.meta.url);

// aptCol('approvals') 로 시작해 .get( 또는 .onSnapshot( 에서 끝나는 사슬들. .doc( / .add( 는 한 건 접근이라 뺀다.
function chains(src) {
    const out = [];
    for (const m of src.matchAll(/aptCol\(\s*['"`]approvals['"`]\s*\)/g)) {
        const rest = src.slice(m.index);
        const end = rest.search(/\.(get|onSnapshot|doc|add)\(/);
        if (end < 0 || /^\.(doc|add)\(/.test(rest.slice(end))) continue;
        out.push(rest.slice(0, end));
    }
    return out;
}
const capped = (src) => chains(src).filter((c) => /\.limit\(/.test(c));

function main() {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.js'));
    let total = 0;
    const bad = [];
    for (const f of files) {
        const src = readFileSync(new URL(f, DIR), 'utf8');
        total += chains(src).length;
        for (const c of capped(src)) bad.push(`${f}: ${c.replace(/\s+/g, ' ').slice(0, 90)}`);
    }
    // 결재함 · 이번 주 · 소장 현황판 · 오늘 알림 — 넷이 다 잡혀야 검사가 무엇을 재는지 안다
    assert.ok(total >= 4, `결재 목록 조회를 ${total}곳밖에 못 찾았다 — 코드 모양이 바뀌었는지 확인`);
    assert.deepEqual(bad, [], `결재 조회에 상한이 있다 — 완료가 쌓이면 오래된 대기가 사라진다:\n  ${bad.join('\n  ')}`);

    // 머테이션 — 상한을 되살리면 이 검사가 실제로 빨개지는가
    const src = readFileSync(new URL('approvals.js', DIR), 'utf8');
    const mutated = src.replace(/(aptCol\("approvals"\)\.orderBy\("timestamp", "desc"\))\.onSnapshot/, '$1.limit(50).onSnapshot');
    assert.notEqual(mutated, src, '머테이션이 아무것도 못 바꿨다');
    assert.equal(capped(mutated).length, 1, '머테이션(limit 50 복원)을 못 잡았다');
    // 한 건 접근(.doc)은 상한과 무관 — 잡으면 안 된다
    assert.equal(capped("aptCol('approvals').doc(id).get()").length, 0, '.doc() 접근을 목록 조회로 오인했다');

    console.log(`check-approvals-no-cap OK (결재 목록 조회 ${total}곳 · 머테이션 1)`);
}
main();
