// 비밀번호 정책 검사 — 실행: node scripts/check-pw-policy.mjs
//   유출 검사(HIBP 실호출)까지: PW_LIVE=1 node scripts/check-pw-policy.mjs
//
// 왜 필요한가 (2026-10-03): 비밀번호 최소 길이를 6 → 8자로 올렸다. 두 자리에 산다 —
//   ① 사용자 화면 auth.js validatePwChange(앱에서 바꿀 때)
//   ② 관리자 도구 set-password.mjs(내가 지정할 때, MIN_PW_LEN)
//   한쪽만 올리면 앱에선 막히는데 도구로는 짧은 값이 들어가는 드리프트가 생긴다 — 둘 다 본다.
//   유출 비밀번호 거부는 set-password.mjs 의 leaked(HIBP k-익명성)를 **재사용**한다(중복 구현 금지).
//
// ponytail: DOM·Firebase 없이 validatePwChange 를 **원문에서 잘라 실제로 돌린다**(§8-4) —
//   문자열 일치는 "값이 있다"까지만 증명하므로, 동작을 재야 정책이 산다.
//   ★이 저장소는 CRLF다(§8-9). 줄바꿈에 기대지 않는다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { MIN_PW_LEN, leaked } from './set-password.mjs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const auth = read('public/js/features/auth.js');

// ── ① 정책 상수가 8자인가 (두 자리 일치) ──────────────────────
assert.strictEqual(MIN_PW_LEN, 8, `set-password.mjs MIN_PW_LEN 이 8이 아니다: ${MIN_PW_LEN}`);
const lenM = /np\.length < (\d+)\) return/.exec(auth);
assert.ok(lenM, 'auth.js validatePwChange 의 길이 검사를 못 찾았다 — 검사가 낡았다');
assert.strictEqual(Number(lenM[1]), MIN_PW_LEN,
    `★앱(auth.js np.length < ${lenM[1]})과 도구(MIN_PW_LEN ${MIN_PW_LEN})의 최소 길이가 다르다 — 드리프트`);
// set-password.mjs 가 실제로 그 상수로 막는가(숫자를 안 박았는가)
const sp = read('scripts/set-password.mjs');
assert.ok(/pw\.length < MIN_PW_LEN/.test(sp), 'set-password.mjs 가 MIN_PW_LEN 으로 길이를 막지 않는다');

// ── ② validatePwChange 를 원문에서 잘라 실제로 돌린다 ──────────
const vi = auth.indexOf('function validatePwChange(');
assert.ok(vi >= 0, 'validatePwChange 를 못 찾았다 — 검사가 낡았다');
const ve = auth.indexOf('\n}', vi);
const validate = new Function('cur', 'np', 'np2', 'forced', 'needCur',
    `${auth.slice(vi, ve + 2)}\nreturn validatePwChange(cur, np, np2, forced, needCur);`);

// 123456(6자) → 거부, 그리고 메시지가 길이 사유여야 한다
let r = validate('', '123456', '123456', true);
assert.ok(r && /8자/.test(r), `'123456'(6자)이 거부되지 않는다: "${r}"`);
// 7자 → 거부
r = validate('', '1234567', '1234567', true);
assert.ok(r && /8자/.test(r), `7자 비밀번호가 거부되지 않는다: "${r}"`);
// 8자 정상 → 통과(빈 문자열)
assert.strictEqual(validate('', 'abcd1234', 'abcd1234', true), '',
    '8자 비밀번호가 기존 정책을 통과하지 못한다');
// 기존 다른 조건은 그대로 — 서로 다름/현재값과 동일/현재값 누락
assert.ok(validate('', 'abcd1234', 'abcd9999', true), '확인 입력 불일치를 안 잡는다(회귀)');
assert.ok(validate('abcd1234', 'abcd1234', 'abcd1234', false), '현재값과 같은 새 비번을 안 잡는다(회귀)');
assert.ok(validate('', 'abcd1234', 'abcd1234', false), '일반 변경에서 현재 비번 누락을 안 잡는다(회귀)');
// 강제 변경이라도 '지금 비밀번호' 칸이 붙었으면(세션이 오래됨) 비우면 막는다 — 두 경로가 같은 기준(QA 12-01 §7)
assert.ok(validate('', 'abcd1234', 'abcd1234', true, true), '강제 변경의 지금 비밀번호 칸이 비어도 통과한다(빈 값으로 재인증 시도)');
assert.strictEqual(validate('', 'abcd1234', 'abcd1234', true, false), '', '칸이 없는 강제 변경은 지금 비밀번호 없이 통과해야 한다');
// 일반 변경(현재값 있음, 8자, 다른 값) → 통과
assert.strictEqual(validate('old12345', 'abcd1234', 'abcd1234', false), '',
    '정상적인 일반 비밀번호 변경이 막힌다(회귀)');

console.log(`check-pw-policy OK — 최소 ${MIN_PW_LEN}자(앱·도구 일치) · 6/7자 거부 · 8자 통과 · 기존 검증 회귀 없음`);

// ── ③ (선택) 유출 비밀번호 거부 — set-password.mjs 의 HIBP 를 재사용 ──
if (process.env.PW_LIVE === '1') {
    const n = await leaked('123456');
    assert.ok(n > 0, `'123456'(대표적 유출 비번)이 유출 목록에서 안 잡힌다(n=${n}) — HIBP 경로 확인`);
    const strong = 'Zq7' + Math.random().toString(36).slice(2) + Date.now().toString(36) + 'X!';
    const m = await leaked(strong);
    assert.strictEqual(m, 0, `무작위 강한 비번이 유출로 잡힌다(n=${m}) — 오탐`);
    console.log(`  ③ 유출 검사 OK — '123456' 거부(${n.toLocaleString()}회) · 무작위 비번 통과`);
}
