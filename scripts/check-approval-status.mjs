// 결재함 상태 표기 검사 — 실행: node scripts/check-approval-status.mjs
//
// 왜 필요한가: 2026-08-22 합의로 결재 상태에서 색(주황 띠·노랑/초록/빨강 배지)을 걷었다.
//   색이 하던 일 — "6건 중 내가 볼 건 어느 것인가" — 는 이제 정렬이 한다. 정렬이 틀리면
//   색도 없고 순서도 없어 화면이 그냥 나빠진다. 그래서 판정과 색 없음을 같이 검사한다.
//
//   ★approvalStatus는 화면이 실제로 쓰는 그 함수를 그대로 부른다(사본 검사 금지 —
//     운영 가이드: 사본을 재면 원본이 바뀌어도 검사가 통과한다).
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { approvalStatus, newRejects, markRejectSeen } from '../public/js/features/approvalStatus.js';

const D = (vp, pres) => ({ vpStatus: vp, presStatus: pres });
const 대기 = '대기';

// ── ① 판정표 ────────────────────────────────────────────────────────────
const cases = [
    // [부회장, 회장, 역할, 기대 statusText, 기대 myTurn, 기대 done]
    [대기,   대기,   'vp',        '결재 요청',       true,  false],
    ['승인', 대기,   'vp',        '결재 대기',       false, false],
    [대기,   대기,   'president', '결재 요청',       true,  false],
    ['승인', 대기,   'president', '결재 요청',       true,  false],
    ['승인', '승인', 'president', '최종 승인',       false, true ],
    ['반려', 대기,   'vp',        '반려',            false, true ],
    [대기,   '반려', 'president', '반려',            false, true ],
    // 소장은 올린 쪽 — 내 차례가 없고, 누가 안 했는지를 읽는다
    [대기,   대기,   'manager',   '결재 대기중',     false, false],
    ['승인', 대기,   'manager',   '회장 결재 대기중',   false, false],
    [대기,   '승인', 'manager',   '부회장 결재 대기중', false, false],
    ['승인', '승인', 'manager',   '최종 승인',       false, true ],
];
for (const [vp, pres, role, text, myTurn, done] of cases) {
    const r = approvalStatus(D(vp, pres), role);
    const 라벨 = `부회장=${vp} 회장=${pres} 역할=${role}`;
    assert.strictEqual(r.statusText, text, `${라벨} → statusText "${r.statusText}" (기대 "${text}")`);
    assert.strictEqual(r.myTurn, myTurn, `${라벨} → myTurn ${r.myTurn} (기대 ${myTurn})`);
    assert.strictEqual(r.done, done, `${라벨} → done ${r.done} (기대 ${done})`);
}
// 끝난 건은 절대 '내 차례'가 아니다 — 최종 승인/반려가 결재함 맨 위로 올라오면 안 된다
for (const role of ['vp', 'president', 'manager'])
    for (const d of [D('승인', '승인'), D('반려', 대기), D(대기, '반려')])
        assert.ok(!approvalStatus(d, role).myTurn, `끝난 건이 내 차례로 잡힌다 (역할=${role})`);

// ── ② 색이 다시 들어오지 않았는가 ────────────────────────────────────────
const src = readFileSync(new URL('../public/js/features/approvals.js', import.meta.url), 'utf8');
// ★범위를 loadApprovals 본문으로 좁힌다 — 파일 끝까지 잡으면 결재 상세·버튼의 무채색
//   테두리까지 걸려 헛경보가 난다(운영 가이드: 낱말·거리로 재지 말 것).
const 렌더 = (() => {
    const at = src.indexOf('function loadApprovals');
    let i = src.indexOf('{', at), depth = 0;
    for (let j = i; j < src.length; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
    }
    throw new Error('loadApprovals 본문을 찾지 못했다');
})();
const 색 = [...렌더.matchAll(/#[0-9A-Fa-f]{6}/g)].map(m => m[0]);
assert.strictEqual(색.length, 0,
    `결재함 렌더에 생 색상값이 ${색.length}개 돌아왔다: ${색.join(', ')}\n` +
    '  상태는 글자·순서·굵기로만 말한다(2026-08-22 합의). 색 띠·색 배지 금지.');
assert.ok(!렌더.includes('border-left:'),
    '결재 행에 왼쪽 색 띠(border-left)가 돌아왔다');

// ── ③ 내 차례가 먼저 그려지고, 건수에 빠지지 않는가 ─────────────────────
const 순서 = 렌더.indexOf('${myTurnCards}') < 렌더.indexOf('${pendingCards}');
assert.ok(순서, '내 차례 묶음이 나머지보다 뒤에 그려진다 — 색을 걷은 자리를 순서가 대신해야 한다');
const flat = 렌더.replace(/\s+/g, '');
assert.ok(flat.includes('pendingCount.textContent=myTurnCards.length+pendingCards.length'),
    '진행중 건수가 내 차례 묶음을 빠뜨린다 — 사이드바 배지와 목록이 어긋난다');
assert.ok(flat.includes('state.approvalCounts={pending:myTurnCards.length+pendingCards.length') && flat.includes('renderApprovalBadge()'),
    '사이드바/탭 배지 건수가 내 차례 묶음을 빠뜨린다');
const 배지 = src.slice(src.indexOf('function renderApprovalBadge'), src.indexOf('function closeApprovalIfHidden')).replace(/\s+/g, '');
assert.ok(배지.includes("(state.approvalCounts?.pending||0)+(state.currentUserRole==='manager'?newRejects(state.approvalsData).length:0)"),
    '배지는 진행중 + (소장만) 안 열어 본 반려여야 한다 — 반려를 빼면 반려되는 순간 숫자가 줄어 끝난 일처럼 보인다');

// ── ③-2 안 열어 본 반려(12-23) — 옛 문서 모양(approvalRound 없음)으로도 본다 ──
{
    const store = {}; globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
    const 회장반려 = { id: 'a', status: '반려', vpStatus: '승인', presStatus: '반려' };
    const 목록 = [회장반려, { id: 'b', status: '대기', vpStatus: '대기' }, { id: 'c', status: '임시저장', vpStatus: '반려' }, { id: 'd', status: '승인', vpStatus: '승인', presStatus: '승인' }];
    const ids = (l) => newRejects(l).map((d) => d.id).join();
    assert.strictEqual(ids(목록), 'a', '반려만 골라야 한다(대기·임시저장·승인 제외)');
    markRejectSeen(회장반려); markRejectSeen(회장반려);
    assert.strictEqual(ids(목록), '', '열어 본 반려는 빠져야 한다');
    assert.strictEqual(ids([{ ...회장반려, approvalRound: 2 }]), 'a', '다시 올렸다가 또 반려되면 새로 떠야 한다');
    globalThis.localStorage = { getItem: () => { throw new Error('막힘'); }, setItem: () => { throw new Error('막힘'); } };
    markRejectSeen(회장반려); assert.strictEqual(ids(목록), 'a', '저장소가 막혀도 터지지 않고 반려를 보여 준다');
    delete globalThis.localStorage;
}

// ── ④ 목록에 결재선 원 없음(12-07 사용자: 소장 "너무 정신없다" → 관리단도 ④ 상태 칸 한 줄) ──
assert.ok(!src.includes('appr-chain'), '결재 목록에 결재선 원(appr-chain)이 돌아왔다 — 상태는 글자 한 줄로 말한다');

console.log(`OK — 결재 상태 ${cases.length}케이스 판정 / 렌더에 생 색상 0 / 내 차례 우선 · 건수 합산`);

// 뮤테이션 확인: approvalStatus 에서 myTurn 의 role==='vp' 를 빼면 ①이,
//   렌더에 배지 배경색을 하나 되붙이면 ②가, pendingCount 를 옛 식으로 되돌리면 ③이 터진다.
