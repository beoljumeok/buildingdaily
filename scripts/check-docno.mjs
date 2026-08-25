// 공문 문서번호 점검 — 실행: node scripts/check-docno.mjs
//
// 지키는 것 하나: **한 번 정해진 문서번호는 저절로 바뀌지 않는다.**
//   공문 번호는 대외 발신 이력이다. 상신취소해서 임시저장함에 돌아온 문서의 번호가
//   달라지면 이미 나간 공문과 대장이 어긋난다 — 되돌릴 방법이 없다.
//
// 왜 있나(2026-08-24 실사용 장애): 미리보기(generateHWPDoc)가 키를 칠 때마다 채번 함수를
//   부르는데, 자동으로 채운 번호는 docNoTouched 가 false 라 가드를 못 지났다. 그래서
//   결재함 구독이 갱신될 때마다 화면의 번호가 조용히 바뀌었다. 거기에 비동기 서버 보정까지
//   얹혀 있어 한 번의 렌더에 번호가 두 번 바뀌었다("2개씩 수정된다" — 실사용자 표현).
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/js/features/docs.js', import.meta.url), 'utf8');

// ── ① 확정 잠금이 있는가 ─────────────────────────────────────────────
assert.ok(/let docNoLocked/.test(src), '문서번호 확정 잠금(docNoLocked)이 없다');

const fn = (src.match(/function updateDocNoPrefix\(\)[\s\S]*?\n\}/) || [''])[0];
assert.ok(fn, 'updateDocNoPrefix 를 못 찾았다');
assert.ok(/if \(docNoLocked\) return;/.test(fn),
    '★채번 함수가 잠금을 안 본다 — 미리보기가 다시 그릴 때마다 번호가 바뀐다.\n'
    + '  (generateHWPDoc 이 키 입력마다 이 함수를 부른다)');
assert.ok(/docNoLocked = true/.test(fn),
    '번호를 채운 뒤 잠그지 않는다 — 결재함 구독이 갱신되면 또 바뀐다');

// ── ② 이미 발행된 번호를 불러올 때 잠그는가 ──────────────────────────
const restore = (src.match(/function restoreDocFromRawData\([\s\S]*?\n\}/) || [''])[0];
assert.ok(/docNoTouched = true/.test(restore) && /docNoLocked = true/.test(restore),
    '★임시저장·상신취소 문서를 불러올 때 번호를 잠그지 않는다.\n'
    + '  docNoTouched 만으로는 부족하다 — 값이 빈 문자열이면 가드를 그냥 지나간다');

// ── ③ 새 문서에서는 풀리는가 ─────────────────────────────────────────
assert.ok(/docNoLocked = false/.test(src.slice(src.indexOf('docNoTouched = false'))),
    '새 문서 초기화에서 잠금을 안 푼다 — 두 번째 공문부터 번호가 안 채워진다');

// ── ④ 기록자가 둘이 되지 않았는가 ────────────────────────────────────
// 번호 칸에 값을 쓰는 곳이 여러 군데면 늦게 도착한 쪽이 먼저 것을 덮는다.
const writers = [...src.matchAll(/getElementById\('docNo'\)\s*\.?\s*\n?\s*\.?value\s*=/g)].length
              + [...src.matchAll(/docNoEl\.value\s*=/g)].length;
assert.ok(writers <= 3, `문서번호 칸에 값을 쓰는 곳이 ${writers}군데다 — 비동기 기록자가 끼면 번호가 두 번 바뀐다`);
assert.ok(!/serverBumpDocSeq/.test(src),
    '★비동기 서버 보정(serverBumpDocSeq)이 살아 있다 — 로컬 계산 뒤에 늦게 도착해 번호를 한 번 더 바꾼다');

console.log('check-docno OK — 번호는 한 번 확정되면 안 바뀜 · 발행분 잠금 · 새 문서에서 해제 · 기록자 단일');
