// 일괄 개설 함수 계약 체크 — 실행: node scripts/check-bulk.mjs
//
// 왜 필요한가: provisionBulk는 한 번에 수백 계정을 만든다. 여기서 나는 실수는 크게 셋이다.
//   ① 검사를 뒤로 미뤄 40번째 오타에서 멈추고 **반쪽 상태**로 끝난다
//   ② 이미 쓰고 있는 계정의 **비밀번호를 덮어써** 다음 날 소장이 로그인을 못 한다
//   ③ provisionApartment와 로직이 겹치는데 한쪽만 고쳐 **mustChangePw가 빠진 계정**이 생긴다
//      (그러면 대표가 아는 초기 비밀번호가 그대로 남아 §B5가 무의미해진다)
//
// ponytail: 실제로 호출하지 않는다 — 확인하려면 진짜 계정을 만들어야 한다.
//   소스의 계약(가드 존재 + 순서 + 두 파일의 정합)만 본다.
//   ★이 저장소는 CRLF다(운영 가이드 §8-9) → \r? 필수.
//   ★문자열이 "있나"만 보면 주석 처리된 코드도, 순서가 뒤집힌 코드도 통과한다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const bulk = read('functions/bulk.js');
const index = read('functions/index.js');

// ── ① 배선 ────────────────────────────────────────────────────────────────
assert.ok(/^[ \t]*exports\.provisionBulk = require\("\.\/bulk"\)\.provisionBulk;/m.test(index),
    'index.js가 provisionBulk를 export하지 않는다(또는 주석 처리됨)');

// ── ② 인증 ────────────────────────────────────────────────────────────────
assert.ok(/timingSafeCompare\(provided, adminSecret\.value\(\)\)/.test(bulk),
    'ADMIN_SECRET을 상수시간으로 비교하지 않는다');
assert.ok(/invoker: "public"/.test(bulk),
    'invoker:"public"을 직접 적지 않았다 — Google IAM 401(HTML 페이지)로 막힌다');

// ── ③ ★검사가 모든 생성보다 앞에 있어야 한다 ──────────────────────────────
//   하나라도 걸리면 아무것도 안 만든다. 반쪽 상태를 만들지 않기 위한 핵심 순서다.
//   ★순서 비교는 **핸들러 본문 안에서** 해야 한다. 생성 동작(createUser 등)은 헬퍼
//     provisionUser 안에 있고 그 헬퍼는 파일 위쪽에 정의돼 있어, 파일 전체를 기준으로
//     위치를 재면 "검사보다 앞"으로 잘못 나온다(실제로 이 검사를 처음 짤 때 오탐이 났다).
const handler = bulk.slice(bulk.indexOf('exports.provisionBulk'));
assert.ok(handler.length > 0, 'exports.provisionBulk 를 찾을 수 없다');

const validateIdx = handler.indexOf('const problems = validate(sites);');
assert.ok(validateIdx >= 0, '요청 전체를 미리 검사하는 validate 호출이 없다');
assert.ok(/^[ \t]*return res\.status\(400\)[\s\S]{0,160}?problems/m.test(handler),
    '검사에 걸렸을 때 조기 return이 없다 — 문제가 있어도 그냥 진행한다');

for (const op of ['provisionUser(auth, db,', 'aptRef.set(']) {
    const i = handler.indexOf(op);
    assert.ok(i >= 0, `생성 동작이 없다: ${op}`);
    assert.ok(i > validateIdx, `★${op} 이 validate()보다 앞에 있다 — 검사 전에 만들기 시작한다`);
}
// 생성 동작 자체는 헬퍼에 있다 — 존재만 확인
for (const op of ['createUser(', 'setCustomUserClaims(']) {
    assert.ok(bulk.includes(op), `생성 동작이 없다: ${op}`);
}

// ── ④ ★기존 계정의 비밀번호를 절대 안 건드린다 ────────────────────────────
assert.ok(!/updateUser\(/.test(bulk),
    '★updateUser가 생겼다 — 기존 계정의 비밀번호를 덮어쓸 수 있다. 있으면 claims만 맞출 것');
assert.strictEqual((bulk.match(/createUser\(/g) ?? []).length, 1,
    'createUser 호출이 하나가 아니다 — 계정 생성 경로는 한 곳이어야 추적된다');
assert.ok(bulk.includes('getUserByEmail('),
    '기존 계정을 먼저 찾지 않는다 — 있는 계정을 새로 만들려 든다');
// ★"createUser가 catch 안에 있는가"를 위치로 재는 검사는 두지 않는다. 같은 뜻의 다른 코드
//   (catch로 삼키고 `if (!user)`로 만드는 꼴)를 오탐으로 잡을 뿐, 정작 위험은 못 막는다.
//   실제로 이 검사를 뮤테이션했더니 그 오탐이 났다.
//   진짜 안전은 두 가지가 만든다: ① updateUser가 없다(위) ② Firebase의 createUser는
//   이미 있는 이메일이면 email-already-exists로 **던진다**. 즉 "무조건 새로 만들기"로
//   바뀌어도 조용히 덮어쓰는 일은 없고 요란하게 실패한다.

// ── ⑤ ★drift 가드 — provisionApartment와 같은 보안 속성을 유지하는가 ──────
//   두 곳이 따로 노는 것을 감수한 대신(bulk.js 머리주석 ponytail), 여기서 묶어 둔다.
//   한쪽만 고치면 이 검사가 깨진다. 깨지면 두 파일을 같이 고칠 것.
for (const [name, src] of [['bulk.js', bulk], ['index.js(provisionApartment)', index]]) {
    assert.ok(/mustChangePw: true/.test(src),
        `★${name} 에서 mustChangePw:true 가 사라졌다 — 대표가 아는 초기 비밀번호가 그대로 남는다(§B5 무효화)`);
    assert.ok(/\.\.\.existingClaims/.test(src),
        `★${name} 이 기존 claims를 펼치지 않는다 — setCustomUserClaims는 전체 교체라 기존 claim이 날아간다(§3.5)`);
}

// ── ⑥ 임시 비밀번호는 흘리지 않는다 ───────────────────────────────────────
assert.ok(!/logger\.[a-z]+\([^)]*tempPassword/.test(bulk),
    '★임시 비밀번호가 로그로 나간다 — Cloud Logging에 평문으로 남는다');
assert.ok(!/tempPassword[\s\S]{0,60}userRef\.set|userRef\.set\([\s\S]{0,200}tempPassword/.test(bulk),
    '★임시 비밀번호를 Firestore에 저장한다 — 응답으로 한 번만 보여 주고 버려야 한다');
// dev(전 현장 열람)는 이 경로로 못 만든다
assert.ok(/VALID_ROLES = \["staff", "officer", "viewer"\]/.test(bulk),
    'VALID_ROLES에 dev가 섞였다 — 일괄 개설로 전 현장 열람 권한이 만들어질 수 있다');

console.log('check-bulk OK — 검사 선행 · 기존 비번 불변 · dev 차단 · 비번 미유출 · provisionApartment 정합');
