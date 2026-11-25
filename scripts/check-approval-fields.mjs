// 관리단 결재 칸 분리 점검 — 실행: node scripts/check-approval-fields.mjs
//
// 지키는 것 하나: **부회장이 회장 결재를 대신 눌러 줄 수 없다.**
//   결재는 이 제품이 파는 것("기록이 분쟁 증거가 된다")의 핵심이라, 위조 가능한 결재는
//   기능이 아니라 부채다.
//
// 왜 검사가 필요한가: 예전엔 클라이언트(approvals.js)만 역할을 가렸고 보안규칙은
//   officer 아무나 세 필드를 다 쓰게 열려 있었다(2026-08-24 발견). 콘솔 한 줄이면 뚫렸다.
//   ★그리고 이 둘은 '회장'이라는 **같은 문자열**에 함께 매달려 있다. 한쪽만 고치면
//   화면에선 버튼이 보이는데 저장이 막히는(또는 그 반대) 사고가 난다 — 그걸 여기서 막는다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');

const rules = read('firestore.rules');
const appr = read('public/js/features/approvals.js');
const auth = read('public/js/features/auth.js');

// ── ① 규칙이 남의 칸을 막는가 ────────────────────────────────────────
const block = (rules.match(/match \/apartments\/\{aptId\}\/approvals\/\{docId\}[\s\S]*?\n {4}\}/) || [''])[0];
assert.ok(block, 'firestore.rules 에서 approvals 블록을 못 찾았다');

assert.ok(/hasOnly\(\['status', 'vpStatus', 'presStatus'\]\)/.test(block),
    'officer 가 쓸 수 있는 필드 목록이 사라졌다 — 결재 문서 전체가 열린다');

assert.ok(/isPresident\(\)/.test(block),
    '★규칙이 직함을 안 본다 — officer 면 누구든 vpStatus·presStatus 를 둘 다 쓸 수 있다.\n'
    + '  부회장이 콘솔에서 회장 결재를 승인으로 바꿀 수 있다는 뜻이다.\n'
    + '  (firestore.rules.new 를 아직 적용하지 않았다면 그것부터)');

assert.ok(/hasAny\(\['vpStatus'\]\)/.test(block) && /hasAny\(\['presStatus'\]\)/.test(block),
    '회장·부회장 양쪽 칸을 모두 막고 있지 않다 — 한쪽 방향만 막으면 반대로 뚫린다');

// isPresident 는 claim 이 아니라 users 문서를 읽는다. title 이 클라이언트로 바뀌면 무의미해진다.
const usersBlock = (rules.match(/match \/users\/\{uid\}[\s\S]*?\n {4}\}/) || [''])[0];
assert.ok(usersBlock.includes("hasOnly(['name'])"),
    '★users/{uid} 쓰기가 name 외로 열렸다 — title 을 본인이 바꿀 수 있으면\n'
    + '  isPresident() 가 통째로 무의미해진다(스스로 회장이 될 수 있다)');

// ── ② 클라이언트도 자기 칸만 쓰는가 ──────────────────────────────────
const changeStatus = appr.slice(appr.indexOf('function updateApprovalStatus('));
assert.ok(changeStatus.includes("ownField = role === 'vp' ? 'vpStatus' : role === 'president' ? 'presStatus' : null"),
    '회장·부회장 역할은 자기 결재칸 하나에만 대응한다');
assert.ok(changeStatus.includes('updateObj = { status, [ownField]: actionType };'),
    '관리단 승인·반려는 자기 결재칸과 합산 상태만 쓸 수 있다');

const expense = read('public/js/features/expenses.js');
assert.ok(/\.\.\.next,\s+approvalRound: firebase\.firestore\.FieldValue\.increment\(1\)/.test(expense),
    '같은 ID로 지출품의서를 재상신할 때 새 상신 차수를 저장해야 한다');

// ── ③ 둘이 같은 문자열로 판정하는가 (한쪽만 바뀌면 조용히 어긋난다) ──
assert.ok(/title === '회장'/.test(auth),
    "auth.js 의 직함 판정이 '회장' 문자열이 아니다 — 규칙과 어긋난다");
assert.ok(/'회장'/.test(block) || /== '회장'/.test(rules),
    "규칙의 직함 판정이 '회장' 문자열이 아니다 — auth.js 와 어긋난다");
// auth.js 는 "'회장'이 아니면 전부 vp" 로 본다. 규칙도 같은 기본값이어야 한다.
assert.ok(/\? '?president'?|'president' : 'vp'/.test(auth),
    "auth.js 가 '회장이 아니면 부회장' 기본값을 안 쓴다 — 규칙의 else 분기와 어긋난다");

console.log('check-approval-fields OK — 규칙이 남의 결재칸을 막음 · 클라이언트와 직함 판정 일치 · title 위조 불가');
