// '오늘 챙길 일' 섹션 검사 — 실행: node scripts/check-today-feed.mjs
//
// 왜 필요한가: 오른쪽 패널은 섹션마다 줄 수를 자른다("민원은 2건까지"). 그런데 섹션 제목에는
//   전체 건수가 붙는다. 자르기만 하고 '나머지 N건 더 보기'를 안 달면 화면이
//   "오늘 일정 4"라고 써 놓고 2줄만 보여 준다 — 소장은 나머지 2건이 어디 갔는지 알 길이 없다.
//   ★2026-08-22에 실제로 두 번 냈다(일정은 링크 자체가 없었고, 민원은 상한을 3→2로 줄이면서
//     '나머지 length-3건'이 그대로 남아 개수가 하나 어긋났다).
//
// ponytail: 정적 검사다. 섹션을 번호 주석(`// 0)` …)으로 잘라 그 안에서만 본다
//   (운영 가이드 — 범위를 좁히고 '무엇을 넘기나'를 볼 것). 실행하지 않으므로 실제 렌더 결과는
//   못 본다. 천장이 걸리면 shot-proposal.mjs 로 눈으로 확인할 것.
import assert from 'node:assert';
import { readTodaySrc } from './lib/today-src.mjs';

const src = readTodaySrc();

// renderTodayFeed 본문만 — 중괄호 균형으로 잘라낸다
const body = (() => {
    const at = src.indexOf('export function renderTodayFeed');
    assert.notStrictEqual(at, -1, 'renderTodayFeed 를 찾지 못했다');
    let i = src.indexOf('{', at), depth = 0;
    for (let j = i; j < src.length; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
    }
    throw new Error('renderTodayFeed 본문이 닫히지 않았다');
})();

// ── ① 공용 more 헬퍼가 있는가 ────────────────────────────────────────────
assert.ok(/const moreLink = \(total, shown, tab\)/.test(body),
    'moreLink 헬퍼가 없다 — 잘라낸 나머지로 가는 길을 섹션마다 따로 쓰면 또 어긋난다');

// ── ② 자르는 섹션은 모두 같은 수로 more 를 단다 ──────────────────────────
// 섹션은 번호 주석으로 나뉜다: `// 0) …`, `// 1) …`
const parts = body.split(/\n\s*\/\/ \d\) /).slice(1);
assert.ok(parts.length >= 4, `섹션을 ${parts.length}개밖에 못 잘랐다 — 번호 주석 형식이 바뀌었나?`);

// '참고' 섹션(몇 달째 반복)은 건수를 안 붙이므로(sec 의 n=0) 어긋날 게 없다 → 검사 제외
const 참고 = (p) => /sec\('반복'/.test(p);

const 문제 = [];
for (const p of parts) {
    if (참고(p)) continue;
    // yesterday.slice(0, 7) 은 날짜에서 '년-월'만 떼는 것 — 줄 수를 자르는 게 아니다(12-18 부터 오인)
    const caps = [...p.matchAll(/(?<!\byesterday)\.slice\(0, (\d+|LIM)\)/g)].map((m) => m[1]);   // LIM = 화면 폭에 따라 2·5줄
    if (!caps.length) continue;                       // 안 자르는 섹션은 볼 게 없다
    const shown = [...p.matchAll(/moreLink\([^,]+, ([^,]+),/g)].map((m) => m[1].trim());
    const 이름 = (p.match(/sec\('([^']+)'/) || [, '(이름 미상)'])[1];
    if (!shown.length) { 문제.push(`${이름}: ${caps[0]}건으로 자르는데 '더 보기'가 없다`); continue; }
    // 자른 수와 more 에 넘기는 '보이는 수'가 같아야 한다(숫자로 넘길 때만 대조 가능)
    for (const s of shown) {
        if (/^(\d+|LIM)$/.test(s) && !caps.includes(s))
            문제.push(`${이름}: ${caps.join('·')}건으로 자르는데 '더 보기'는 ${s}건 기준이다`);
    }
}
assert.strictEqual(문제.length, 0,
    '\n섹션 건수와 보이는 줄 수가 어긋난다:\n  ' + 문제.join('\n  ') + '\n');

// ── ③ 어제 일지는 '비어 있을 때만' ───────────────────────────────────────
// 있는 걸 알리는 줄은 오늘 처리할 일이 아니라 자리만 먹는다(2026-08-22 합의).
assert.ok(!body.includes('저장돼 있어요'),
    "어제 일지 '저장돼 있어요' 줄이 돌아왔다 — 오른쪽은 처리할 것만 남기는 자리다");
assert.ok(body.includes('아직 비어 있어요'),
    '어제 일지가 비었을 때 알려 주는 줄이 사라졌다');

console.log(`OK — 오늘 챙길 일: 섹션 ${parts.length}개, 자른 만큼 '더 보기' 있음 / 어제 일지는 빈 날만`);

// 뮤테이션 확인: 어느 섹션의 slice 상한을 바꾸고 moreLink 를 그대로 두면 ②가 터진다.
//   moreLink 호출을 지워도 ②가 터진다.
