// 로그인 초대코드 계약 체크 — 실행: node scripts/check-login-invite.mjs
//
// 왜 필요한가: 로그인 화면이 현장명과 계정 이메일을 소스에 하드코딩하고 있었다.
//   현장이 수십 곳이 되면 ① 현장 추가가 "코드 수정 후 배포"가 되고 ② 로그인 화면 소스가
//   고객사 직원 명부가 된다(계정 열거를 그냥 내주는 셈). 되살아나면 여기서 걸린다.
//
// ponytail: DOM 없이 소스 계약만 본다. 실제 왕복(코드 입력 → 현장 카드)은 배포된 함수가
//   필요해 자동화하지 않는다 — resolveSite는 curl 한 줄로 확인할 수 있다.
//   ★이 저장소는 CRLF다(§8-9). 줄바꿈을 \n으로만 잡으면 조용히 통과한다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const lm = read('public/js/features/login-multi.js');
const main = read('public/js/main.js');
const fn = read('functions/invite.js');

// ① 고객 정보가 소스에 없다
//    HQ(본사 관제뷰)는 남의 건물이 아니라 제품 기능이라 예외 — buildingdaily.co.kr 계정 하나.
const custom = lm.replace(/hq@buildingdaily\.co\.kr/g, '');
assert.ok(!/@example\.com/.test(custom), 'login-multi.js에 실계정 이메일이 되살아났다');
assert.ok(!/@danjion\.test/.test(custom), 'login-multi.js에 데모 계정 이메일이 되살아났다');
assert.ok(!/한빛프라자|예시빌딩|아인스퀘어|예시빌딩/.test(lm), 'login-multi.js에 현장명이 되살아났다');
assert.ok(!/const SHOWCASE|const SAMPLE/.test(lm), '하드코딩 현장 배열이 되살아났다');

// ② 현장 목록은 기기 저장소에서 온다
assert.ok(/localStorage\.getItem\(SITES_KEY\)/.test(lm), '현장 목록을 localStorage에서 읽지 않는다');
assert.ok(/^let SITES = loadSites\(\);/m.test(lm), 'SITES가 기기 저장소에서 초기화되지 않는다');

// ③ 코드 해석 경로
// ★맨 fetch 가 아니라 상한이 걸린 호출이어야 한다(2026-08-26). 천장 없이 두면 응답이 안 올 때
//   finally 가 안 와서 '현장 불러오기' 버튼이 '불러오는 중…'에 영영 멈춘다 —
//   코드 입력은 시연에서 제일 먼저 하는 동작이라 거기서 멎으면 그 자리가 끝난다.
assert.ok(/RESOLVE_FN/.test(lm) && /fetchWithTimeout\(RESOLVE_FN/.test(lm),
    'resolveSite 를 상한 걸린 호출(fetchWithTimeout)로 부르지 않는다');
assert.ok(!/[^a-zA-Z]fetch\(RESOLVE_FN/.test(lm),
    '상한 없는 맨 fetch 로 resolveSite 를 부르는 자리가 남아 있다');
assert.ok(/^[ \t]*export function loginResolveCode/m.test(lm), 'loginResolveCode를 export하지 않는다');
assert.ok(/^[ \t]*loginResolveCode: \(\) => loginMulti\.loginResolveCode\(\),/m.test(main),
    'main.js에 loginResolveCode 액션이 등록되지 않았다(버튼이 죽는다)');

// ④ 초대링크(?c=)는 처리 후 주소창에서 지운다 — 화면 공유·즐겨찾기로 코드가 새면 안 된다
assert.ok(/searchParams\(location\.search\)\.get\('c'\)|URLSearchParams\(location\.search\)\.get\('c'\)/.test(lm),
    '?c= 초대링크를 읽지 않는다');
assert.ok(/history\.replaceState/.test(lm), '초대링크 코드를 주소창에서 지우지 않는다');

// ⑤ ★기본 선택 사용자 — 반드시 **역할로** 찾아야 한다
//   카드 순서는 두 번 뒤집혔다(소장 우선 → 회장 우선). 그때마다 위치로 잡아 둔 기본 선택이
//   엉뚱한 카드를 골랐다. 위치(0번·length-1)를 금지하고 staff 플래그 조회를 강제한다.
//   ※"length-1만 금지"로 두면 안 된다 — 지금 순서에서는 0번이 회장이라 그게 곧 버그다.
assert.ok(/function defaultUidx\(/.test(lm),
    '기본 선택을 역할로 찾는 defaultUidx가 없다');
assert.ok(/findIndex\(\s*u\s*=>\s*u\.staff\s*\)/.test(lm),
    'defaultUidx가 staff 플래그로 소장 카드를 찾지 않는다');
assert.ok(!/users\.length - 1/.test(lm),
    '기본 사용자 선택이 length-1이다 — 위치로 잡으면 순서가 바뀔 때 깨진다');
assert.ok(!/^[ 	]*st\.uidx = 0;/m.test(lm),
    '★st.uidx = 0 이 남아 있다 — 지금 카드 순서(회장·부회장·소장)에서는 회장이 기본 선택된다');
// 서버가 그 플래그를 실제로 내려보내는가
assert.ok(/staff: u\.role === "staff"/.test(fn),
    'invite.js resolveSite가 staff 플래그를 안 내려보낸다 — 클라이언트가 소장 카드를 못 찾는다');

// ⑤-1 카드 순서와 칩 색 (2026-08-18 사용자 요청: 회장 → 부회장 → 소장, 색도 구분)
assert.ok(/ROLE_ORDER = \{ officer: 0/.test(fn),
    '카드 순서가 관리단 우선이 아니다 (회장·부회장·소장 순이어야 함)');
assert.ok(/TITLE_ORDER = \{ "회장": 0, "부회장": 1 \}/.test(fn),
    '회장/부회장 사이 순서가 정해져 있지 않다 — 같은 officer라 Firestore 순서대로 뒤섞인다');
assert.ok(/OFFICER_AV = \{ "회장": "lp-av-indigo", "부회장": "lp-av-blue" \}/.test(fn),
    '회장·부회장 칩 색이 갈리지 않는다 — 카드 두 장이 같은 파랑으로 보인다');

// ⑥ 서버: 코드 실패 이유를 나누지 않는다(코드 공간 탐색에 힌트를 주지 않기 위해)
assert.ok(/const NOT_FOUND/.test(fn), 'resolveSite가 실패 문구를 하나로 고정하지 않는다');
// 404 응답은 전부 같은 문구여야 한다 — "없는 코드"와 "형식 오류"를 구분해 주면 코드 공간을
// 훑는 쪽에 힌트가 된다. ★문구 자체를 정규식으로 찾으면 주석까지 매치되니 응답문을 센다.
// 공개 함수인 resolveSite에만 해당한다 — issueInviteCode는 ADMIN_SECRET 뒤라 구체적으로 알려도 된다.
// 조회 실패(형식 오류·없는 코드·무효화)는 전부 같은 문구여야 한다. 구분해 주면 코드 공간을
// 훑는 쪽에 힌트가 된다.
// ★예외 둘(유효기간 만료·사용횟수 소진)은 일부러 다르게 말한다 — 코드를 제대로 받은 소장이
//   "오타 났나?"로 헤매지 않고 "새 코드를 받아야 한다"를 바로 알아야 한다. 새는 정보는
//   "이 숫자가 한때 코드였다" 뿐이고, 만료·횟수·시도제한이 이미 걸려 있어 값이 낮다.
const resolveBody = fn.slice(fn.indexOf('exports.resolveSite'), fn.indexOf('exports.issueInviteCode'));
const ALLOWED_DISTINCT = ['코드 유효기간이 지났습니다', '코드 사용 횟수를 모두 썼습니다'];
const notFound404 = (resolveBody.match(/status\(404\)\.json\(\{ error: NOT_FOUND \}\)/g) || []).length;
const txUsed404 = (resolveBody.match(/status\(404\)\.json\(\{ error: used\.error \}\)/g) || []).length;
const all404 = (resolveBody.match(/status\(404\)/g) || []).length;
assert.equal(notFound404 + txUsed404 + ALLOWED_DISTINCT.length, all404,
    `404 응답 ${all404}개 중 공통문구 ${notFound404} + 트랜잭션반환 ${txUsed404} + 허용 예외 ${ALLOWED_DISTINCT.length}가 안 맞는다 — 새 404가 실패 이유를 흘린다`);
for (const msg of ALLOWED_DISTINCT) {
    assert.ok(resolveBody.includes(msg), `예외 문구가 사라졌다: ${msg}`);
}
// invoker 상속에 기대지 않는다 — 실제로 IAM 401로 막힌 전례가 있다
assert.ok(/invoker: "public"/.test(fn), 'issueInviteCode에 invoker가 명시되지 않았다');

// ⑦ 코드는 역할별로 나뉜다 — 하나로 합치면 관리단에게 코드를 주는 순간
//    소장 카드가 그들 로그인 화면에 놓인다(비밀번호는 필요하지만, 보일 이유가 없다)
assert.ok(/codeSnap\.get\("role"\) \|\| "staff"/.test(fn),
    'resolveSite가 코드의 역할을 읽지 않는다 — 코드 하나가 현장 전체 계정을 연다');
assert.ok(/codeRole === "all" \|\| u\.role === codeRole/.test(fn),
    'resolveSite가 역할로 계정을 거르지 않는다');
assert.ok(/codeSnap\.get\("revoked"\) === true/.test(fn),
    '무효화된 코드를 거르지 않는다 — 재발급해도 옛 코드로 계속 들어올 수 있다');
assert.ok(/\["staff", "officer", "all"\]\.includes\(role\)/.test(fn),
    'issueInviteCode가 role 값을 검증하지 않는다');

// ⑧ 숫자 6자리는 만료·사용횟수·시도제한과 한 세트여야 안전하다(1백만 조합뿐이다)
assert.ok(/const CODE_RE = \/\^\[0-9\]\{6\}\$\//.test(fn), '코드 형식이 숫자 6자리가 아니다');
assert.ok(/expiresAt[\s\S]{0,200}toMillis\(\) < Date\.now\(\)/.test(fn), '만료를 검사하지 않는다');
assert.ok(/uses >= maxUses/.test(fn), '사용횟수 상한을 검사하지 않는다');
assert.ok(/ATTEMPTS_PER_MIN/.test(fn) && /status\(429\)/.test(fn), '시도 횟수 제한이 없다');
assert.ok(/uses: (uses|cur) \+ 1/.test(fn), '성공 시 사용횟수를 올리지 않는다 — 상한이 무의미해진다');
// 클라이언트: 숫자 키패드가 뜨고, 받아 적은 하이픈·공백을 흡수해야 한다
assert.ok(/inputmode="numeric"/.test(lm), '코드 입력칸에 숫자 키패드가 안 뜬다');
assert.ok(/replace\(\/\\D\/g, ''\)/.test(lm), '코드에서 숫자 외 문자를 걸러내지 않는다');

// ⑨ 본사 계정도 소스에 없다 — 회사가 둘이 되면 하드코딩 한 줄로는 못 가고,
//    목록을 박으면 로그인 화면이 이번엔 '고객사 명부'가 된다(현장에서 없앤 문제의 재발)
assert.ok(!/hq@buildingdaily\.co\.kr/.test(lm), 'login-multi.js에 본사 계정이 하드코딩돼 있다');
assert.ok(!/const HQ = /.test(lm), '하드코딩 HQ 객체가 되살아났다');
assert.ok(/orgId/.test(fn) && /collection\("orgs"\)/.test(fn), 'resolveSite가 회사(org) 코드를 처리하지 않는다');

// ⑩ 개발자 전체 관제 — 어느 현장이든 확인할 수 있어야 하되 읽기 전용이어야 한다
const hq = read('functions/hq.js');
assert.ok(/isReadOnlyDeveloper\(decoded\)/.test(hq), 'hq 함수가 개발자(dev) 권한을 모른다');
// ★res.set(...)은 CORS 헤더라 Firestore 쓰기가 아니다 — 먼저 걷어내고 본다(오탐으로 한 번 걸렸다)
const hqNoRes = hq.replace(/\bres\.set\(/g, '');
assert.ok(!/\.set\(|\.update\(|\.delete\(|\.add\(/.test(hqNoRes),
    'hq 함수에 Firestore 쓰기 경로가 생겼다 — 본사·개발자 뷰는 읽기 전용이어야 한다');

// ⑪ 데모는 코드 없이 뜬다(영업 시연) — 단 실현장이 섞이면 안 된다
assert.ok(/where\("plan", "==", "demo"\)/.test(fn), 'listDemoSites가 plan=demo로 거르지 않는다 — 실현장이 샐 수 있다');
assert.ok(/where\("demo", "==", true\)/.test(fn), 'listDemoSites가 데모 조직만 거르지 않는다');
// 데모 목록도 상한 걸린 호출로 — 비차단이라 화면은 안 멈추지만, 천장 없는 fetch 를
// 남겨 두면 다음 사람이 그걸 본보기로 복사한다(2026-08-26 천장 전수 정리).
assert.ok(/DEMO_FN/.test(lm) && /fetchWithTimeout\(DEMO_FN/.test(lm),
    '로그인 화면이 데모 목록을 상한 걸린 호출로 받아오지 않는다');

// ⑫ 코드 입력칸에 항상 도달할 수 있어야 한다
//    기억된 현장이 하나뿐이면 목록을 건너뛰고 카드 화면으로 바로 간다. 그 화면에는 코드 칸이
//    없으므로 '현장 변경'을 숨기면 새 코드를 넣을 길이 사라진다(실제로 막혔다).
assert.ok(!/soleSite/.test(lm),
    "현장이 하나뿐일 때 '현장 변경'을 숨기는 분기가 되살아났다 — 코드 입력칸에 도달할 수 없게 된다");
assert.ok(/data-action="loginBackSites"/.test(lm), "'현장 변경'(목록으로 돌아가기)이 없다");

// ⑬ 시도제한 우회(XFF) 방어 + 전역 상한 + crypto 코드 (2026-10-03)
//   예전엔 X-Forwarded-For 의 **첫 값**을 IP 로 썼다 — 앞쪽은 클라이언트가 위조할 수 있어
//   헤더만 바꾸면 per-IP 상한이 무력해졌다. 마지막 값(GFE 가 덧붙인 실제 접속 IP)으로 바꾸고,
//   토폴로지가 달라 공유 IP 가 되는 경우를 대비해 IP 무관 전역 실패 상한을 함께 둔다.

// 가) clientIp 를 **원문에서 잘라 실제로 돌린다**(§8-4) — 마지막 XFF 를 쓰는가
{
    const ci = fn.indexOf('function clientIp(req)');
    assert.ok(ci >= 0, 'clientIp 를 못 찾았다 — 검사가 낡았다');
    const end = fn.indexOf('\n}', ci);
    const clientIp = new Function('req', `${fn.slice(ci, end + 2)}\nreturn clientIp(req);`);
    const ipOf = (xff, ip) => clientIp({ headers: xff === null ? {} : { 'x-forwarded-for': xff }, ip });
    assert.strictEqual(ipOf('1.1.1.1, 2.2.2.2, 3.3.3.3'), '3.3.3.3',
        '★마지막 XFF(실제 접속 IP)를 안 쓴다 — 첫 값은 위조 가능하다');
    // 공격자가 앞에 가짜를 끼워도 버킷이 바뀌지 않아야 한다(= 상한 우회 불가)
    assert.strictEqual(ipOf('9.9.9.9, 3.3.3.3'), ipOf('8.8.8.8, 3.3.3.3'),
        '★앞에 끼운 가짜 IP 가 버킷을 바꾼다 — XFF 를 돌려 상한을 우회할 수 있다');
    assert.strictEqual(ipOf(null, '5.5.5.5'), '5.5.5.5', 'XFF 없을 때 소켓 IP(req.ip)로 안 떨어진다');
    assert.strictEqual(ipOf(null, undefined), 'unknown', 'IP 를 하나도 못 구할 때 unknown 으로 안 떨어진다');
    assert.ok(!/x-forwarded-for"\]\s*\|\|\s*req\.ip[\s\S]{0,40}\[0\]/.test(fn),
        '★X-Forwarded-For 의 첫 값([0])을 아직 IP 로 쓴다');
}

// 나) 전역 실패 상한 — IP 무관. XFF 를 매번 바꿔도 여기서 막힌다
assert.ok(/const GLOBAL_MISS_PER_MIN = \d+/.test(fn), '전역 실패 상한 상수가 없다');
assert.ok(/__global__\$\{bucket\}/.test(fn), '전역 카운터 문서를 읽지 않는다');
{
    const rs = fn.slice(fn.indexOf('exports.resolveSite'), fn.indexOf('exports.issueInviteCode'));
    // 전역 상한 초과 시 429, 없는 코드일 때 전역 실패를 적립
    assert.ok(/GLOBAL_MISS_PER_MIN\)\s*\{[\s\S]{0,120}status\(429\)/.test(rs),
        'resolveSite 가 전역 상한 초과를 429 로 막지 않는다');
    assert.ok(/invite_miss[\s\S]{0,120}bumpGlobalMiss\(db, bucket\)/.test(rs),
        '없는 코드(=열거 시도)를 전역 상한에 적립하지 않는다');
    assert.ok(/clientIp\(req\)/.test(rs), 'resolveSite 가 clientIp 로 IP 를 구하지 않는다');
}
assert.ok(/FieldValue\.increment\(1\)/.test(fn), 'bumpGlobalMiss 가 원자적 증가를 쓰지 않는다');

// 다) 코드 생성 — Math.random 금지(관측으로 역산·예측). crypto 난수여야 한다
assert.ok(/crypto\.randomInt\(0, 1000000\)/.test(fn),
    '초대코드를 crypto.randomInt 로 만들지 않는다 — Math.random 은 예측된다');
assert.ok(!/Math\.random\(/.test(fn.replace(/^[ \t]*\/\/.*$/gm, '')),
    'invite.js 에 Math.random 이 남아 있다 — 보안 토큰은 crypto 난수로');

console.log('check-login-invite OK — 하드코딩 제거 · 코드 해석 배선 · 주소창 정리 · 기본 선택 · 역할 분리 · org/dev 코드 · 데모 상시노출 · XFF 우회 방어 · 전역 상한 · crypto 코드');
