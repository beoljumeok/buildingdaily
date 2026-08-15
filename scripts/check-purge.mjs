// 파기 함수 안전장치 계약 체크 — 실행: node scripts/check-purge.mjs
//
// 왜 필요한가: purgeApartment는 이 저장소에서 **유일하게 되돌릴 수 없는** 함수다.
//   틀린 aptId 한 번이면 살아 있는 현장의 기록·사진·계정이 한꺼번에 사라진다.
//   백업(PITR 7일)으로 되살릴 수는 있지만 그건 사고 수습이지 정상 동작이 아니다.
//   그래서 검사 대상은 "지워지는가"가 아니라 **"안 지워지는 조건이 지켜지는가"** 다.
//
// ponytail: 실제로 호출해 보지 않는다 — 검증하려면 진짜 현장을 지워야 하기 때문이다.
//   소스의 계약(가드 존재 + 순서)만 본다. 실호출 확인은 데모 현장을 하나 만들어
//   지워 보는 방식으로 사람이 한 번 할 것(§배포 후).
//   ★이 저장소는 CRLF다(운영 가이드 §8-9). \n으로만 잡으면 조용히 통과한다 → \r? 필수.
//   ★문자열이 "있나"만 보면 헛돈다 — 주석 처리된 코드도, 순서가 뒤집힌 코드도 통과한다.
//     이 파일은 전부 앵커(^[ \t]*)나 위치 비교(indexOf)로 본다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const purge = read('functions/purge.js');
const index = read('functions/index.js');

// ── ① 배선 ────────────────────────────────────────────────────────────────
assert.ok(/^[ \t]*exports\.purgeApartment = require\("\.\/purge"\)\.purgeApartment;/m.test(index),
    'index.js가 purgeApartment를 export하지 않는다(또는 주석 처리됨) — 배포해도 함수가 안 생긴다');

// ── ② 인증 ────────────────────────────────────────────────────────────────
assert.ok(/timingSafeCompare\(provided, adminSecret\.value\(\)\)/.test(purge),
    'ADMIN_SECRET을 상수시간으로 비교하지 않는다');
// 운영 가이드 §3.6 — setGlobalOptions 상속을 믿지 말 것. issueInviteCode가 IAM 401로 막힌 전례.
assert.ok(/invoker: "public"/.test(purge),
    'invoker:"public"을 직접 적지 않았다 — Google IAM 401(우리 JSON이 아닌 HTML 페이지)로 막힌다');

const authIdx = purge.indexOf('timingSafeCompare(provided');
const bodyIdx = purge.indexOf('const { aptId, confirm');
assert.ok(authIdx >= 0 && bodyIdx > authIdx,
    '인증 검사가 요청 본문 처리보다 뒤에 있다 — 인증 전에 일이 시작된다');

// ── ③ ★핵심. confirm 가드가 모든 삭제보다 앞에 있어야 한다 ─────────────────
//   기본 동작은 언제나 "안 지움"이어야 한다. 이 순서가 뒤집히면 목록만 보려던 호출이
//   현장을 지운다.
const guardIdx = purge.indexOf('if (confirm !== aptId)');
assert.ok(guardIdx >= 0, 'confirm !== aptId 가드가 없다 — 확인 문자열 없이 지워진다');
assert.ok(/^[ \t]*return res\.json\(\{$[\s\S]{0,200}?dryRun: true/m.test(purge),
    'confirm 불일치 시 조기 return(dryRun)이 없다 — 가드가 있어도 그냥 통과한다');

const DESTRUCTIVE = ['deleteUsers(', 'batch.commit()', 'recursiveDelete(', 'deleteFiles('];
for (const op of DESTRUCTIVE) {
    const i = purge.indexOf(op);
    assert.ok(i >= 0, `삭제 동작이 없다: ${op}`);
    assert.ok(i > guardIdx, `★${op} 이 confirm 가드보다 앞에 있다 — 확인 없이 지워진다`);
}

// ── ④ 순서: 계정을 먼저 없앤다 ────────────────────────────────────────────
//   지우는 도중에 로그인해 새 기록을 남기면 그 기록만 살아남아 "지웠다"가 거짓이 된다.
assert.ok(purge.indexOf('deleteUsers(') < purge.indexOf('recursiveDelete('),
    '계정 삭제가 기록 삭제보다 뒤에 있다 — 파기 중에 쓴 기록이 살아남는다');

// ── ⑤ 다섯 군데를 빠짐없이 본다 ───────────────────────────────────────────
//   하나라도 빠지면 파기가 아니다(purge.js 머리주석 참고).
for (const [what, re] of [
    ['users 계정 문서', /collection\("users"\)\.where\("aptId", "==", aptId\)/],
    ['inviteCodes(죽은 현장을 가리키는 코드)', /collection\("inviteCodes"\)\.where\("aptId", "==", aptId\)/],
    ['orgs 소속 문서(본사 화면의 유령)', /collection\("buildings"\)\.doc\(aptId\)/],
    ['Storage 사진 원본', /apartments\/\$\{aptId\}\//],
]) assert.ok(re.test(purge), `파기 대상이 빠졌다: ${what}`);

// ── ⑥ 증빙 ────────────────────────────────────────────────────────────────
//   위탁계약서 제8조 3항 "파기 결과를 서면으로 확인해 준다"의 근거가 된다.
assert.ok(/collection\("purgeLogs"\)\.add\(/.test(purge), '파기 증빙을 남기지 않는다');
assert.ok(!/collection\("apartments"\)\.doc\(aptId\)[\s\S]{0,80}purgeLogs/.test(purge),
    '증빙을 지워지는 곳 안에 남긴다 — 파기와 함께 증빙도 사라진다');
// 증빙이 지운 내용을 품고 있으면 그건 파기가 아니다. 이메일은 가려 쓴다.
assert.ok(/email: maskEmail\(/.test(purge),
    '증빙에 이메일 원문이 들어간다 — 파기했다는 기록이 개인정보를 다시 보관하게 된다');

const evidenceIdx = purge.indexOf('collection("purgeLogs").add(');
assert.ok(evidenceIdx > purge.indexOf('deleteFiles('),
    '증빙을 삭제가 끝나기 전에 남긴다 — 실패한 파기도 성공으로 기록된다');

console.log('check-purge OK — confirm 가드 선행 · 계정 우선 삭제 · 5개 대상 · 증빙 분리보관');
