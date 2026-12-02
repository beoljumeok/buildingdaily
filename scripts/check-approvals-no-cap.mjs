// 미결이 있는 목록 조회에 건수 상한(limit)이 없는지 — QA 12-01 §3·§4·§9 '완료가 쌓이면 오래된 미결이 사라짐'
//   결재·민원·법정점검·보수 이력. 거르지 않고(.where 없이) 통째로 읽어 화면에서 미결을 가르는 조회가 대상이다.
//   .where 로 거른 조회(그날 민원 중복 확인 등)는 결과가 이미 좁혀져 있어 대상이 아니다.
// 실행: node scripts/check-approvals-no-cap.mjs
//
// ★가짜 Firestore(lib/fake-app.mjs)는 limit 을 무시한다. 그 위에서 화면을 돌리면 상한이 있어도 초록이다
//   (운영 가이드 §8-4 '가짜는 결함을 거르는 조건까지 흉내 내야 한다'). 그래서 원인 자체 — 조회 사슬의 limit —
//   을 잰다. 파일 전체가 아니라 aptCol('…') 에서 .get()/.onSnapshot( 까지의 **그 사슬 안만** 본다(§8-12).
import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';

const DIR = new URL('../public/js/features/', import.meta.url);
const COLS = ['approvals', 'complaints', 'legalCheckups', 'maintHistory'];

// aptCol('<col>') 로 시작해 .get( 또는 .onSnapshot( 에서 끝나는 사슬들. .doc( / .add( 는 한 건 접근이라 뺀다.
function chains(src, col) {
    const out = [];
    for (const m of src.matchAll(new RegExp(`aptCol\\(\\s*['"\`]${col}['"\`]\\s*\\)`, 'g'))) {
        const rest = src.slice(m.index);
        const end = rest.search(/\.(get|onSnapshot|doc|add)\(/);
        if (end < 0 || /^\.(doc|add)\(/.test(rest.slice(end))) continue;
        const chain = rest.slice(0, end);
        if (/\.where\(/.test(chain)) continue;   // 걸러 읽는 조회는 대상 아님
        out.push(chain);
    }
    return out;
}
const capped = (src, col) => chains(src, col).filter((c) => /\.limit\(/.test(c));

function main() {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.js'));
    const total = Object.fromEntries(COLS.map((c) => [c, 0]));
    const bad = [];
    for (const f of files) {
        const src = readFileSync(new URL(f, DIR), 'utf8');
        for (const col of COLS) {
            total[col] += chains(src, col).length;
            for (const c of capped(src, col)) bad.push(`${f}: ${c.replace(/\s+/g, ' ').slice(0, 90)}`);
        }
    }
    // 결재 4곳(결재함·이번 주·현황판·오늘) · 민원 3곳(현황판·이번 주·오늘) · 점검 3곳 · 보수 1곳 — 다 잡혀야 검사가 무엇을 재는지 안다
    for (const [col, min] of [['approvals', 4], ['complaints', 3], ['legalCheckups', 3], ['maintHistory', 1]]) {
        assert.ok(total[col] >= min, `${col} 목록 조회를 ${total[col]}곳밖에 못 찾았다 — 코드 모양이 바뀌었는지 확인`);
    }
    assert.deepEqual(bad, [], `미결 목록 조회에 상한이 있다 — 완료가 쌓이면 오래된 미결이 사라진다:\n  ${bad.join('\n  ')}`);

    // 머테이션 — 상한을 되살리면 이 검사가 실제로 빨개지는가
    const a = readFileSync(new URL('approvals.js', DIR), 'utf8');
    const ma = a.replace(/(aptCol\("approvals"\)\.orderBy\("timestamp", "desc"\))\.onSnapshot/, '$1.limit(50).onSnapshot');
    assert.notEqual(ma, a, '머테이션(결재)이 아무것도 못 바꿨다');
    assert.equal(capped(ma, 'approvals').length, 1, '머테이션(결재 limit 50 복원)을 못 잡았다');
    const d = readFileSync(new URL('dashboard.js', DIR), 'utf8');
    const md = d.replace(/(aptCol\("legalCheckups"\)\.orderBy\("date", "asc"\))\.onSnapshot/, '$1.limit(50).onSnapshot');
    assert.notEqual(md, d, '머테이션(점검)이 아무것도 못 바꿨다');
    assert.equal(capped(md, 'legalCheckups').length, 1, '머테이션(점검 limit 50 복원)을 못 잡았다');
    // 한 건 접근(.doc)·걸러 읽는 조회(.where)는 대상 아님 — 잡으면 안 된다
    assert.equal(capped("aptCol('approvals').doc(id).get()", 'approvals').length, 0, '.doc() 접근을 목록 조회로 오인했다');
    assert.equal(capped("aptCol('complaints').where('date', '==', d).limit(200).get()", 'complaints').length, 0, '걸러 읽는 조회를 오인했다');

    console.log(`check-approvals-no-cap OK (결재 ${total.approvals} · 민원 ${total.complaints} · 점검 ${total.legalCheckups} · 보수 ${total.maintHistory}곳 · 머테이션 2)`);
}
main();
