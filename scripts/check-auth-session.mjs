// 자동 로그인 배선 계약 체크 — 실행: node scripts/check-auth-session.mjs
//
// 왜 필요한가: 예전엔 새로고침할 때마다 로그인 화면으로 돌아가 비밀번호를 다시 쳐야 했다.
//   Firebase 세션은 살아 있는데 앱이 onAuthStateChanged를 안 보고 있었기 때문이다.
//   자동 로그인을 켜면서 두 가지가 동시에 중요해졌다:
//     ① 화면 진입 경로가 하나여야 한다(doLogin과 자동 로그인이 각자 진입하면 어긋난다)
//     ② 진입 실패 시 반드시 signOut 해야 한다 — 안 하면 새로고침마다 같은 실패를 반복하면서
//        Firebase 상으로는 로그인 상태로 남는다(운영 가이드 §6-8 부채가 실제 증상이 되는 지점)
//
// ponytail: DOM 없이 소스 계약만 본다. 실제 왕복(로그인→새로고침→자동 진입)은 비밀번호가 있어야
//   해서 자동화하지 않는다 — 배포 후 실기기에서 한 번 확인할 것.
//   ★이 저장소는 CRLF다(§8-9). 줄바꿈을 \n으로만 잡으면 조용히 통과한다 → \r? 필수.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const auth = read('public/js/features/auth.js');
const main = read('public/js/main.js');

// ① 배선 — main.js가 부팅 때 감시를 건다
assert.ok(/export \{[^}]*initAuthWatch/.test(auth), 'auth.js가 initAuthWatch를 export하지 않는다');
// ★줄 첫머리가 주석이면 호출이 아니다 — 그냥 문자열 매치로 두면 `// authMod.initAuthWatch();`도
//   통과해 검사가 헛돈다(실제로 뮤테이션 확인에서 이 구멍이 드러났다).
assert.ok(/^[ \t]*authMod\.initAuthWatch\(\);/m.test(main),
    'main.js가 initAuthWatch()를 호출하지 않는다(또는 주석 처리됨) — 자동 로그인이 죽는다');
// 폼 기본값보다 먼저 걸어야 세션 확인 중 로그인 화면이 번쩍이지 않는다
const loadIdx = main.indexOf("window.addEventListener('load'");
const watchIdx = main.indexOf('authMod.initAuthWatch()');
const logDateIdx = main.indexOf("getElementById('logDate')");
assert.ok(loadIdx >= 0 && watchIdx > loadIdx, 'initAuthWatch가 load 핸들러 안에 없다');
assert.ok(watchIdx < logDateIdx, 'initAuthWatch가 폼 기본값 세팅보다 뒤에 있다 (로그인 화면 깜빡임)');

// ② 진입 경로는 하나 — 로그인 후 시퀀스는 enterApp에만 있어야 한다
const fn = (name) => {
    const i = auth.indexOf(`function ${name}(`);
    assert.ok(i >= 0, `${name} 이 없다`);
    // 다음 최상위 함수 선언 전까지를 본문으로 본다
    const rest = auth.slice(i + 1);
    const next = rest.search(/\r?\n(async )?function \w+\(/);
    return next < 0 ? rest : rest.slice(0, next);
};
const enterApp = fn('enterApp');
const doLogin = fn('doLogin');
assert.ok(/setAptId\(/.test(enterApp), 'enterApp에 setAptId가 없다 — 진입 시퀀스가 딴 데 있다');
assert.ok(!/setAptId\(/.test(doLogin), 'doLogin이 아직 직접 진입한다 — 자동 로그인과 두 경로가 된다');
assert.ok(/signInWithEmailAndPassword/.test(doLogin), 'doLogin이 로그인을 안 한다');
assert.ok(!/signInWithEmailAndPassword/.test(enterApp), 'enterApp이 로그인을 시도한다(진입 전용이어야 함)');

// ③ 진입 실패 시 세션을 끊는다
const watch = fn('initAuthWatch');
assert.ok(/onAuthStateChanged/.test(watch), 'initAuthWatch가 onAuthStateChanged를 안 건다');
// 범위를 넉넉히 — catch 안에 비밀번호 강제변경 예외 분기가 먼저 온다
assert.ok(/catch[\s\S]{0,1200}auth\.signOut\(\)/.test(watch),
    '진입 실패 경로에 signOut이 없다 — 권한 없는 계정이 새로고침마다 같은 실패를 반복한다');
// 로그아웃 상태에서 로딩 오버레이가 남으면 화면이 영영 덮인다
assert.ok(/if \(!user\)[\s\S]{0,200}hideLoading\(\)/.test(watch),
    '로그아웃 상태 분기에 hideLoading이 없다 — 로그인 화면이 오버레이에 덮인다');

// ④ 비밀번호 변경 안내 문구 — 자동 로그인을 켜면 '1시간 안에 끊긴다'가 거짓이 된다
assert.ok(!/1시간 안에 끊기고/.test(auth),
    '비밀번호 변경 안내가 아직 "1시간 안에 끊긴다"고 말한다 — 자동 로그인은 세션을 갱신하므로 거짓');


// ── 최초 로그인 비밀번호 변경 강제 ────────────────────────────
// 초기 비밀번호는 계정을 만든 사람이 알고 있다. 안 바꾸면 그 사람이 계속 들어갈 수 있어
// "기록은 사후에 조작되지 않는다"가 성립하지 않는다(판매 전 점검 B5).
const inv = read('functions/invite.js');
const idx = read('functions/index.js');

// ① 플래그는 서버만 지운다 — 클라이언트가 지울 수 있으면 강제가 강제가 아니다
// ★2026-08-22: users/{uid} 는 이제 완전 닫힘이 아니다 — 실명(name) 한 칸만 본인이 쓴다.
//   그래서 'allow write: if false' 유무로 재면 안 되고, **무엇을 쓸 수 있는가**를 봐야 한다.
//   지켜야 할 것은 하나다: mustChangePw 를 클라이언트가 못 지운다.
const rules = read('firestore.rules');
const usersBlock = (rules.match(/match \/users\/\{uid\}\s*\{([\s\S]*?)\n\s{4}\}/) || [, ''])[1];
assert.ok(usersBlock, 'firestore.rules 에서 users/{uid} 블록을 못 찾았다');
assert.ok(usersBlock.includes("hasOnly(['name'])"),
    "users/{uid} 쓰기가 hasOnly(['name']) 로 좁혀져 있지 않다 — 이 한 줄이 빠지면"
    + ' 같은 규칙으로 role 을 staff 로 바꾸거나 mustChangePw 를 스스로 지울 수 있다');
// 이름 말고 다른 필드가 쓰기 목록에 슬쩍 들어오지 않았는지
assert.ok(!/hasOnly\(\[[^\]]*(role|aptId|title|mustChangePw)/.test(usersBlock),
    'users/{uid} 쓰기 허용 목록에 role·aptId·title·mustChangePw 가 들어갔다 — 권한 상승 경로다');
assert.ok(/allow create, delete: if false/.test(usersBlock),
    'users/{uid} 문서 생성·삭제가 열려 있다 — claims 없이 문서만 심어 두는 우회가 생긴다');
assert.ok(/clearMustChangePw/.test(inv), '플래그 해제 함수가 없다');
assert.ok(/auth_time/.test(inv),
    '해제 함수가 토큰 신선도를 안 본다 — 비밀번호를 안 바꾸고 플래그만 지우는 우회가 열린다');

// ② 신규 계정은 자동으로 플래그가 붙는다
assert.ok(/mustChangePw: true/.test(idx), '신규 계정에 강제 플래그가 안 붙는다');

// ③ 진입 차단 — 바꾸기 전에는 앱으로 못 들어간다
assert.ok(/claims\.mustChangePw === true/.test(auth), 'enterApp이 강제 플래그를 확인하지 않는다');
// ★users 문서가 아니라 claims에서 봐야 한다 — 본사·개발자는 aptId가 없어 보안규칙상
//   자기 users 문서를 못 읽는다(실제로 그 계정들엔 강제가 조용히 안 걸렸다).
assert.ok(!/userData\.mustChangePw/.test(auth),
    'enterApp이 아직 users 문서로 플래그를 본다 — 본사·개발자 계정엔 강제가 안 걸린다');
// HQ/개발자 분기보다 먼저 봐야 한다 — 그 분기는 return으로 빠져나간다
assert.ok(auth.indexOf('claims.mustChangePw === true') < auth.indexOf("claims.role === 'dev'"),
    '강제 플래그 검사가 HQ/개발자 분기보다 뒤에 있다 — 그 계정들은 검사 전에 빠져나간다');
// 서버는 claims까지 지워야 한다 — 문서만 지우면 다음 로그인에서 또 막힌다
assert.ok(/setCustomUserClaims\([\s\S]{0,120}mustChangePw: false/.test(inv),
    'clearMustChangePw가 claims를 안 지운다 — 비밀번호를 바꿔도 계속 막힌다');
assert.ok(/__PW_CHANGE_REQUIRED__/.test(auth), '진입 중단 신호가 없다');

// ④ ★강제 변경 중에는 signOut 하면 안 된다 — 변경에 필요한 세션이 끊겨 영영 못 바꾼다
const watchBody = auth.slice(auth.indexOf('function initAuthWatch'), auth.indexOf('async function enterApp'));
assert.ok(/__PW_CHANGE_REQUIRED__[\s\S]{0,200}return;/.test(watchBody),
    '강제 변경 신호를 signOut 경로에서 빼내지 않는다 — 세션이 끊겨 비밀번호를 바꿀 수 없게 된다');

// ⑤ ★불변식은 "취소 버튼이 없다"가 아니라 **"건너뛰고 앱에 들어갈 수 없다"** 이다.
//   2026-08-20 이전엔 버튼을 숨겨서 이걸 지켰는데, 그러면 잘못 들어온 사람이 진짜로 갇힌다:
//   자동 로그인(§4.15)이라 탭을 닫고 다시 열어도 같은 자리고, 앱에 못 들어갔으니 로그아웃
//   버튼에도 닿지 못한다. 남는 길이 브라우저 저장소 비우기뿐이었다(실제로 파일럿 실계정으로
//   잘못 들어가 갇혔고, 그대로 바꿨으면 소장에게 줄 임시 비밀번호가 죽었다).
//   그래서 지금은 버튼이 '나가기'다 — 반드시 signOut 해야 하고, 그냥 닫기만 해서는 안 된다.
const cancelWiring = /cancelBtn\.onclick = async \(\) => \{([\s\S]{0,400}?)\};/.exec(fn('openForcedPwChange'));
assert.ok(cancelWiring, '강제 변경 모달의 나가기 버튼 배선을 못 찾았다');
assert.ok(/auth\.signOut\(\)/.test(cancelWiring[1]),
    '★나가기 버튼이 signOut 하지 않는다 — 닫기만 하면 비밀번호를 안 바꾸고 세션이 살아 있는 상태가 된다(건너뛰기)');
assert.ok(!/cancelBtn\.onclick = closeModal/.test(fn('openForcedPwChange')),
    '강제 변경 모달의 취소가 단순 닫기다 — 그건 건너뛰기다');

// ⑥ 강제 변경 화면은 처음부터 '지금 비밀번호'를 묻지 않는다 (2026-08-19 실사용자 실패)
//   제목도 안내문도 "새로 정해 주세요"인데 첫 칸만 옛 비밀번호를 요구하면 거기에 새
//   비밀번호를 치게 된다. 재인증이 실패하고, 몇 번 더 하면 Firebase가 계정을 잠근다 —
//   파일럿 소장의 첫인상이 "로그인이 막힌 앱"으로 끝난다.
//   ★다만 칸이 아예 없어도 안 된다. 세션이 오래됐으면(자동 로그인으로 들어왔거나 모달
//     앞에서 지체했으면) updatePassword 가 requires-recent-login 으로 거절한다.
//     그때만 칸을 붙여 이어서 하게 한다 — 로그아웃시키면 첫 로그인 사용자는 임시
//     비밀번호로 다시 들어와 같은 자리에 선다(실제로 그렇게 막혔다).
//   즉 불변식은 "칸이 없다"가 아니라 **"칸이 forcedNeedCur 뒤에만 있다"** 이다.
const forcedBody = fn('openForcedPwChange');
assert.ok(/\$\{forcedNeedCur \? html`[\s\S]*?pwField\('pwCur'/.test(forcedBody),
    "★강제 화면의 '지금 비밀번호' 칸이 forcedNeedCur 조건 밖으로 나왔다 — 처음부터 뜨면 거기에 새 비밀번호를 치게 된다");
assert.ok(/pwField\('pwNew'/.test(forcedBody) && /pwField\('pwNew2'/.test(forcedBody),
    '강제 변경 화면에 새 비밀번호 칸 두 개가 없다');
assert.ok(/if \(!forced \|\| forcedNeedCur\) \{/.test(auth),
    '★재인증 조건이 틀렸다 — 칸이 붙은 뒤에는 반드시 재인증해야 하고, 그 전에는 건너뛰어야 한다');
assert.ok(/error\.code === 'auth\/requires-recent-login' && !forcedNeedCur/.test(auth),
    '★세션 만료 시 칸을 붙여 재시도하는 분기가 없다 — 사용자가 로그아웃 안내에서 막힌다');
// ★선언문(let forcedNeedCur = false)에도 같은 문자열이 있다 — 그것만 보면 헛통과한다.
//   되돌리는 코드가 **성공 경로 안**에 있는지를 본다(실제로 이 구멍이 뮤테이션에서 드러났다).
const okBranch = auth.slice(auth.indexOf("uiToast('비밀번호가 바뀌었습니다") - 400,
                            auth.indexOf("uiToast('비밀번호가 바뀌었습니다"));
assert.ok(/forcedNeedCur = false;/.test(okBranch),
    '★성공 후 forcedNeedCur 를 되돌리지 않는다 — 다음 계정에도 칸이 계속 뜬다');
// 일반 변경(openPwChange)은 그대로 옛 비밀번호를 확인해야 한다 — 남이 열어둔 화면 방어
assert.ok(/reauthenticateWithCredential/.test(auth), '일반 변경의 재인증까지 사라졌다');

console.log('check-auth-session OK — 진입 경로 단일화 · 실패 시 signOut · 부팅 배선 · 최초 비번 변경 강제 · 강제 화면 재인증 생략');
