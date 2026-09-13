// firestore.rules.new 를 **배포 없이** 검증한다.
//   실행: TOKEN=$(gcloud auth print-access-token) node scripts/test-rules.mjs
//   FILE=firestore.rules 로 현재 배포본과 비교도 가능
//
// ★배포가 아니다. Firebase Rules API 의 projects:test 는 규칙 원문과 요청을 받아
//   허용/거부만 계산해 돌려준다. 릴리스도, 룰셋 저장도 하지 않는다.
//   (문법 오류도 여기서 잡힌다 — 배포해서 알아내는 것보다 훨씬 싸다)
//
// 검증 대상: staff / officer / member 각각이 어디를 읽고 쓸 수 있는가.
import { readFileSync } from 'node:fs';

const TOKEN = process.env.TOKEN;
if (!TOKEN) { console.error('TOKEN 없음'); process.exit(1); }
// 기본은 적용된 규칙. 배포 전 후보를 검증하려면 FILE=firestore.rules.new 로 준다.
const FILE = process.env.FILE || 'firestore.rules';
const APT = 'sample-site-1';
const OTHER = 'other-apt';
const source = readFileSync(FILE, 'utf8');

// 역할별 토큰
const who = (role, aptId) => ({
    sub: 'u1', aud: 'buildingdaily-app', iss: 'https://securetoken.google.com/buildingdaily-app',
    user_id: 'u1', aptId, role, exp: 4102444800, iat: 1700000000, auth_time: 1700000000,
    firebase: { sign_in_provider: 'password', identities: {} },
});

const D = 'projects/buildingdaily-app/databases/(default)/documents';
const req = (method, path, auth, data) => ({
    request: {
        method,                            // 'get' | 'list' | 'create' | 'update' | 'delete'
        path: `/databases/(default)/documents/${path}`,
        auth: auth ? { uid: 'u1', token: auth } : null,
        ...(data ? { resource: { data } } : {}),
    },
});

// 검사 목록: [설명, method, path, 토큰, 기대(true=허용), data?]
const CASES = [
    // ── records ──
    ['records  read   · staff', 'get', `apartments/${APT}/records/r1`, who('staff', APT), true],
    ['records  read   · officer', 'get', `apartments/${APT}/records/r1`, who('officer', APT), true],
    ['records  create · staff', 'create', `apartments/${APT}/records/r1`, who('staff', APT), true, { date: '2026-08-26' }],
    ['records  create · officer', 'create', `apartments/${APT}/records/r1`, who('officer', APT), false, { date: '2026-08-26' }],
    ['records  update · staff', 'update', `apartments/${APT}/records/r1`, who('staff', APT), true, { text: 'x' }],
    ['records  DELETE · staff', 'delete', `apartments/${APT}/records/r1`, who('staff', APT), false],
    ['records  read   · 남의 아파트', 'get', `apartments/${APT}/records/r1`, who('staff', OTHER), false],

    // ── recordRaw (staff 전용) ──
    ['recordRaw read  · staff', 'get', `recordRaw/${APT}/items/r1`, who('staff', APT), true],
    ['recordRaw read  · officer ★', 'get', `recordRaw/${APT}/items/r1`, who('officer', APT), false],
    ['recordRaw read  · viewer ★', 'get', `recordRaw/${APT}/items/r1`, who('viewer', APT), false],
    ['recordRaw create· staff', 'create', `recordRaw/${APT}/items/r1`, who('staff', APT), true, { rawText: 'a' }],
    ['recordRaw create· officer', 'create', `recordRaw/${APT}/items/r1`, who('officer', APT), false, { rawText: 'a' }],
    ['recordRaw UPDATE· staff ★', 'update', `recordRaw/${APT}/items/r1`, who('staff', APT), false, { rawText: 'b' }],
    ['recordRaw DELETE· staff ★', 'delete', `recordRaw/${APT}/items/r1`, who('staff', APT), false],
    ['recordRaw read  · 남의 아파트 ★', 'get', `recordRaw/${APT}/items/r1`, who('staff', OTHER), false],
    ['recordRaw 비로그인', 'get', `recordRaw/${APT}/items/r1`, null, false],

    // ── recordFailures ──
    ['recordFailures create· staff', 'create', `apartments/${APT}/recordFailures/f1`, who('staff', APT), true, { reason: 'x' }],
    ['recordFailures update· staff', 'update', `apartments/${APT}/recordFailures/f1`, who('staff', APT), false, { reason: 'y' }],
    ['recordFailures delete· staff', 'delete', `apartments/${APT}/recordFailures/f1`, who('staff', APT), false],

    // ── comparisons (전후 비교, compare.js) ──
    //   ★규칙 파일에 이 이름이 없다 — apartments/{aptId}/{col}/{docId} 와일드카드에 얹혀 있다.
    //     "규칙을 안 바꿔도 된다"와 "안전하다"는 다른 말이라, 여기서 실제로 평가한다.
    ['comparisons read   · staff', 'get', `apartments/${APT}/comparisons/c1`, who('staff', APT), true],
    ['comparisons read   · officer', 'get', `apartments/${APT}/comparisons/c1`, who('officer', APT), true],
    ['comparisons create · staff', 'create', `apartments/${APT}/comparisons/c1`, who('staff', APT), true, { before: 'https://a', after: 'https://b', date: '2026-09-11' }],
    ['comparisons create · officer', 'create', `apartments/${APT}/comparisons/c1`, who('officer', APT), false, { before: 'https://a', after: 'https://b', date: '2026-09-11' }],
    ['comparisons DELETE · staff (비교 빼기)', 'delete', `apartments/${APT}/comparisons/c1`, who('staff', APT), true],
    ['comparisons read   · 남의 아파트', 'get', `apartments/${APT}/comparisons/c1`, who('staff', OTHER), false],
    ['comparisons create · 남의 아파트 staff', 'create', `apartments/${APT}/comparisons/c1`, who('staff', OTHER), false, { before: 'https://a', after: 'https://b', date: '2026-09-11' }],
    ['comparisons read   · 비로그인', 'get', `apartments/${APT}/comparisons/c1`, null, false],

    // ── 기존 컬렉션이 그대로인가 (회귀) ──
    ['workLogs read   · officer', 'get', `apartments/${APT}/workLogs/w1`, who('officer', APT), true],
    ['workLogs write  · staff', 'create', `apartments/${APT}/workLogs/w1`, who('staff', APT), true, { date: '2026-08-26' }],
    ['workLogs write  · officer', 'create', `apartments/${APT}/workLogs/w1`, who('officer', APT), false, { date: '2026-08-26' }],
    ['workLogs read   · 남의 아파트', 'get', `apartments/${APT}/workLogs/w1`, who('staff', OTHER), false],
    ['★아파트 문서 자체 read (auth.js:442)', 'get', `apartments/${APT}`, who('staff', APT), true],
    ['history  update · staff (append-only)', 'update', `apartments/${APT}/history/h1`, who('staff', APT), false, { after: 'x' }],
];

const res = await fetch(`https://firebaserules.googleapis.com/v1/projects/buildingdaily-app:test`, {
    method: 'POST',
    headers: {
        Authorization: `Bearer ${TOKEN}`,
        'x-goog-user-project': 'buildingdaily-app',
        'Content-Type': 'application/json',
    },
    body: JSON.stringify({
        source: { files: [{ name: 'firestore.rules', content: source }] },
        testSuite: { testCases: CASES.map(([, m, p, a, want, d]) => ({
            expectation: want ? 'ALLOW' : 'DENY',
            request: req(m, p, a, d).request,
        })) },
    }),
    signal: AbortSignal.timeout(60000),
});
const j = await res.json();

console.log(`\n══════ 규칙 검증 (배포 아님) · ${FILE} ══════\n`);

if (j.issues && j.issues.length) {
    console.log('  ✘ 문법/의미 오류:');
    j.issues.forEach((i) => console.log(`     ${i.severity} ${i.description} (line ${i.sourcePosition?.line})`));
    process.exit(1);
}
console.log('  ✔ 문법 오류 없음\n');

const results = j.testResults || [];
const pad = (s, n) => String(s).padEnd(n);
let fail = 0;
CASES.forEach(([label, , , , want], i) => {
    const st = results[i]?.state;                    // 'SUCCESS' = 기대와 일치
    const okc = st === 'SUCCESS';
    if (!okc) fail++;
    console.log(`  ${okc ? 'OK  ' : 'FAIL'} ${pad(label, 40)} 기대 ${want ? '허용' : '거부'}${okc ? '' : `  ← 실제 ${want ? '거부됨' : '허용됨'}`}`);
});

console.log(fail ? `\n  ✗ ${fail}건 불일치\n` : '\n  ✓ 전부 기대대로\n');

// ★process.exit() 를 부르지 않는다. Windows 에서 fetch(undici) 핸들이 닫히는 중에
//   강제 종료하면 libuv 가 assertion 으로 죽어 **종료코드 127** 이 된다 —
//   화면에는 "전부 기대대로"가 찍히는데 게이트로는 실패로 보이는 최악의 조합이다
//   (2026-08-26 실측: 통과했는데 127 로 나와 머테이션 복원 확인이 헛돌았다).
//   exitCode 만 세우고 node 가 스스로 끝나게 둔다.
process.exitCode = fail ? 1 : 0;
