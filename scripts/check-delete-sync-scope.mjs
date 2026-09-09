// verify-delete-sync ⑤ 의 문서 스코핑 검사 — 실행: node scripts/check-delete-sync-scope.mjs
//
// 무엇을 막는가 (2026-09-06 실측):
//   ⑤ 는 사라진 줄이 아직 살아 있는지를 liveHas(h.date, text) 로 봤다. **전역** 조회라
//   같은 날 같은 문장이 **다른 문서**에 살아 있으면 그 남의 기록을 "삭제가 반영 안 된 증거"로
//   집었다. 실데이터에서 그대로 터졌다 — docA 에서 지운 줄을 docB#0 의 살아 있는 줄이
//   대신 물어 ①②③④⑥ 이 전부 OK 인데 ⑤만 빨간불이었다.
//   무결성 검사가 양치기 소년이 되는 것이 데이터가 깨지는 것 다음으로 나쁘다.
//
// ★판정 함수를 **원문에서 잘라** 돌린다. 베끼면 사본이 낡아 '검사만 통과'가 된다(§8-4).
//   같은 이유로 norm 도 원문에서 가져온다 — 정규화가 어긋나면 판정도 어긋난다.
//
// ★옛 규칙(liveHas)을 나란히 돌려 **대조**한다. 새 규칙만 초록인 것으로는
//   "고쳐서 초록"인지 "원래 초록"인지 알 수 없다.
import { readFileSync } from 'node:fs';
import assert from 'node:assert';

const FILE = 'scripts/verify-delete-sync.mjs';
const src = readFileSync(FILE, 'utf8');

// ── 원문에서 잘라 오기 ────────────────────────────────────────────────
const normLine = (/^const norm = .+$/m.exec(src) || [])[0];
assert.ok(normLine, 'norm 을 못 찾았다 — 검사가 낡았다');

const i = src.search(/^function goneStillLive\(/m);
assert.ok(i >= 0, '★goneStillLive 를 못 찾았다 — ⑤ 가 전역 조회로 되돌아갔을 수 있다');
const end = /\r?\n\}/.exec(src.slice(i));                 // ★CRLF (§9)
assert.ok(end, 'goneStillLive 의 끝을 못 찾았다');
const fnBlock = src.slice(i, i + end.index + end[0].length);

const goneStillLive = new Function(`${normLine}\n${fnBlock}\nreturn goneStillLive;`)();

// 옛 규칙 — 이 검사가 무엇을 고쳤는지 대조용으로만 둔다. 되살리지 말 것.
//   ★norm 은 여기서도 원문 것을 쓴다. 손으로 trim 을 흉내내면 대조가 옛 규칙이 아니게 되고,
//     실제로 그렇게 써서 ⑧ 이 거짓으로 어긋났다(글머리 '- ' 를 옛 규칙은 벗겼다).
const oldLiveHas = new Function(`${normLine}
return (date, text, live) => live.some((r) => r.date === date && norm(r.text) === norm(text));`)();

// ── ① 호출부가 문서를 넘기는지 (주석은 걷고 본다 — §8-4) ──────────────
const codeOnly = src.split(/\r?\n/).map((l) => l.replace(/\/\/.*$/, '')).join('\n');
assert.ok(/goneStillLive\(h\.target,/.test(codeOnly),
    '★⑤ 호출부가 h.target 을 안 넘긴다 — 문서 스코핑이 죽었다');
assert.ok(!/\bliveHas\b/.test(codeOnly), '★liveHas 가 되살아났다');

// ── 시나리오 ─────────────────────────────────────────────────────────
const T = '시설물 점검 결과 이상 없음';
const u = (key, date, text) => ({ key, date, text });
const r = (date, text, legacyRef = null) => ({ date, text, legacyRef });

const CASES = [
    {
        name: '① 실제 오탐 재현 — docA 에서 지운 줄을 docB 가 대신 물던 것',
        target: 'workLogs/docA', date: '2026-08-27', text: T,
        units: [u('workLogs/docB#0', '2026-08-27', T), u('workLogs/docA#0', '2026-08-26', T)],
        live: [r('2026-08-27', T), r('2026-08-26', T, 'workLogs/docA#0')],
        want: false, oldWant: true,          // ★옛 규칙은 여기서 오탐했다
    },
    {
        name: '② 같은 문서 안 진짜 누락 (legacyRef 있음)',
        target: 'workLogs/D', date: '2026-09-01', text: 'A',
        units: [], live: [r('2026-09-01', 'A', 'workLogs/D#0')],
        want: true, oldWant: true,
    },
    {
        name: '③ 같은 문서 안 진짜 누락 (오늘적기 — legacyRef 없음)',
        target: 'workLogs/D', date: '2026-09-01', text: 'A',
        units: [], live: [r('2026-09-01', 'A')],
        want: true, oldWant: true,
    },
    {
        name: '④ 다른 문서에 같은 날짜+본문이 있는데 진짜 누락 — 놓치면 안 된다',
        target: 'workLogs/D', date: '2026-09-01', text: 'A',
        units: [u('workLogs/E#0', '2026-09-01', 'A')],
        live: [r('2026-09-01', 'A'), r('2026-09-01', 'A')],   // E 것 + 안 닫힌 D 것
        want: true, oldWant: true,
    },
    {
        name: '⑤ 다른 문서에 같은 날짜+본문, 삭제는 제대로 반영됨 — 오탐 금지',
        target: 'workLogs/D', date: '2026-09-01', text: 'A',
        units: [u('workLogs/E#0', '2026-09-01', 'A')],
        live: [r('2026-09-01', 'A')],                          // E 것만 살아 있다
        want: false, oldWant: true,          // ★옛 규칙은 여기서도 오탐했다
    },
    {
        name: '⑥ 한 문서 안에 같은 줄이 둘, 하나만 지움 — ⓐ 가 오탐하면 안 된다',
        target: 'workLogs/D', date: '2026-09-01', text: 'A',
        units: [u('workLogs/D#0', '2026-09-01', 'A')],
        live: [r('2026-09-01', 'A', 'workLogs/D#0')],
        want: false, oldWant: true,
    },
    {
        name: '⑦ 민원 target — key 에 # 이 없다',
        target: 'complaints/C1', date: '2026-09-01', text: 'A',
        units: [], live: [r('2026-09-01', 'A', 'complaints/C1')],
        want: true, oldWant: true,
    },
    {
        name: '⑧ 글머리 기호가 붙어도 같은 줄로 본다 (원문 norm 을 쓰는지)',
        target: 'workLogs/D', date: '2026-09-01', text: 'A',
        units: [u('workLogs/D#0', '2026-09-01', 'A')],
        live: [r('2026-09-01', '- A', 'workLogs/D#0')],
        want: false, oldWant: true,
    },
];

function main() {
    let bad = 0, contrast = 0;
    for (const c of CASES) {
        const got = goneStillLive(c.target, c.date, c.text, c.live, c.units);
        const okk = got === c.want;
        if (!okk) bad++;
        console.log(`  ${okk ? 'OK  ' : 'FAIL'} ${c.name}`);
        if (!okk) console.log(`         기대 ${c.want} · 실제 ${got}`);

        // 대조 — 옛 규칙이 이 자리에서 무엇을 냈는지
        const old = oldLiveHas(c.date, c.text, c.live);
        assert.strictEqual(old, c.oldWant,
            `대조가 낡았다: "${c.name}" 에서 옛 규칙이 ${old} (기대 ${c.oldWant})`);
        if (old !== c.want) {
            contrast++;
            console.log(`         ↑ 옛 규칙은 ${old} — 이 자리가 고쳐진 곳이다`);
        }
    }

    // ★대조가 0이면 이 검사는 아무것도 증명하지 못한다 — 고치기 전에도 초록이었다는 뜻이다.
    assert.ok(contrast > 0, '★옛 규칙과 결과가 한 군데도 안 갈린다 — 이 검사는 무의미하다');

    console.log(`\n  ${CASES.length}건 중 어긋남 ${bad} · 옛 규칙과 갈린 자리 ${contrast}`);
    if (bad) console.log('\n  ✗ ⑤ 의 문서 스코핑이 깨졌다');
    else console.log('\n  ✓ ⑤ 는 대상 문서를 스코핑한다 — 다른 문서의 기록을 증거로 집지 않는다');
    process.exitCode = bad ? 1 : 0;         // ★process.exit() 금지 (§8-4)
}
main();
