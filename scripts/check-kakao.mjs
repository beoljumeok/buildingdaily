// 카카오 스킬 서버 계약 검사 — 실행: node scripts/check-kakao.mjs
//   실호출까지 하려면: KAKAO_LIVE=1 node scripts/check-kakao.mjs
//
// 왜 필요한가: 이 주소는 **인증이 없다**. 카카오는 요청에 서명을 하지 않으므로
//   "연결된 사용자만 쓸 수 있다"가 유일한 방어선이다. 그 방어선이 코드에 살아 있는지를 본다.
//   그리고 스킬 응답은 형식이 조금만 틀려도 카카오가 "오류가 발생했습니다"만 띄운다 —
//   version/template/outputs 는 눈으로 못 보고 지나가기 쉬워 여기서 고정한다.
//
// ponytail: 카카오 채널·오픈빌더 없이도 서버 쪽은 다 검증된다. 소스 계약 + (선택) 실호출.
//   ★이 저장소는 CRLF다(§8-9). 줄바꿈에 기대지 않게 짰다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const src = read('functions/kakao.js');
const index = read('functions/index.js');

// ── ① 배선 ────────────────────────────────────────────────────
assert.ok(/^[ \t]*exports\.kakaoSkill = require\("\.\/kakao"\)\.kakaoSkill;/m.test(index),
    'index.js가 kakaoSkill을 export하지 않는다(또는 주석 처리됨) — 배포해도 웹훅이 안 생긴다');
assert.ok(/^[ \t]*exports\.issueKakaoLinkCode = require\("\.\/kakao"\)\.issueKakaoLinkCode;/m.test(index),
    'index.js가 issueKakaoLinkCode를 export하지 않는다 — 앱에서 연결코드를 못 받는다');
// §3.6 — setGlobalOptions 상속을 믿지 말 것. issueInviteCode가 IAM 401로 막힌 전례.
assert.strictEqual((src.match(/invoker: "public"/g) || []).length, 2,
    'invoker:"public"을 두 함수에 직접 적지 않았다 — Google IAM 401(우리 JSON이 아닌 HTML)로 막힌다');

// ── ② ★신원 확인이 이 기능의 전부다 ───────────────────────────
//   카카오는 서명을 안 한다. 연결 안 된 botUserKey가 글을 쓸 수 있으면 아무나 남의 현장에 쓴다.
const skill = src.slice(src.indexOf('exports.kakaoSkill'));
assert.ok(/kakaoLinks"\)\.doc\(botUserKey\)/.test(skill),
    '발화 처리에서 kakaoLinks 매핑을 조회하지 않는다');
const linkIdx = skill.indexOf('const link = await linkRef.get()');
const writeIdx = skill.indexOf('appendLine(');
assert.ok(linkIdx >= 0 && writeIdx > linkIdx,
    '★매핑 확인보다 저장이 먼저다 — 연결 안 된 사람이 글을 남길 수 있다');
assert.ok(/if \(!link\.exists\)[\s\S]{0,300}return res\.json/.test(skill),
    '매핑이 없을 때 곧바로 되돌려보내지 않는다');

// ── ③ 5초 SLA — AI를 부르지 않는다 ────────────────────────────
//   카카오 스킬 타임아웃은 5초 고정인데 Gemini 추출은 실측 2~8초다.
//   여기서 AI를 부르면 그날 소장 화면에 "오류가 발생했습니다"만 뜬다.
//   ★주석을 먼저 걷어낸다 — 이 파일의 주석이 '왜 AI를 안 부르는지'를 설명하느라
//     'Gemini'라는 낱말을 담고 있어, 낱말만 보면 자기 설명에 걸려 넘어진다(실제로 걸렸다).
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
assert.ok(!/generativelanguage|geminiText|require\(["'].\/gemini/.test(code),
    '★스킬 서버가 AI를 부른다 — 5초 SLA를 넘긴다. 분류는 앱에서 할 것');

// ── ④ 응답 형식 — 틀리면 카카오가 통째로 오류로 처리한다 ──────
assert.ok(/version: "2\.0"/.test(src), '응답에 version "2.0"이 없다');
assert.ok(/template: \{ outputs: \[\{ simpleText:/.test(src), 'simpleText 응답 형식이 아니다');
assert.ok(/\.slice\(0, 1000\)/.test(src), '응답 1000자 상한을 안 건다(카카오 제한)');

// ── ⑤ 연결코드 — 짧고 1회용이어야 한다 ────────────────────────
assert.ok(/used === true\) return null/.test(src), '연결코드 재사용을 막지 않는다');
assert.ok(/Date\.now\(\) > \(d\.expiresAt \|\| 0\)\) return null/.test(src), '연결코드 만료를 확인하지 않는다');
assert.ok(/tx\.update\(ref, \{ used: true/.test(src), '코드를 쓴 뒤 used 처리를 안 한다');
// 실패 사유를 나눠 말하면 코드 대입을 돕는다.
// ★linkAccount 안에서만 본다 — 파일 전체로 보면 다른 함수의 "로그인이 만료되었습니다"(정당한 문구)에
//   걸린다(실제로 걸렸다). 검사 범위를 안 좁히면 엉뚱한 곳을 고치게 된다.
const linkFn = src.slice(src.indexOf('async function linkAccount'), src.indexOf('async function appendLine'));
assert.ok(linkFn.length > 100, 'linkAccount 본문을 못 찾았다 — 검사 범위가 낡았다');
assert.ok(!/만료|이미 사용|없는 코드/.test(linkFn.replace(/^[ \t]*\/\/.*$/gm, '')),
    '연결 실패 사유를 구분해 알려 준다 — 무차별 대입에 힌트가 된다');

// ── ⑥ 폭주 방어 ──────────────────────────────────────────────
assert.ok(/DAILY_LINE_LIMIT/.test(src), '하루 상한이 없다 — 오작동 하나가 일지를 뒤덮는다');
assert.ok(/MAX_UTTERANCE/.test(src), '한 줄 길이 상한이 없다');

// ── ⑦ 저장 스키마는 앱과 같아야 한다 ──────────────────────────
//   새 컬렉션을 만들면 모아보기·표준일지·본사 관제가 못 읽는다.
assert.ok(/collection\("workLogs"\)/.test(src), 'workLogs에 저장하지 않는다');
assert.ok(/where\("date", "==", date\)\.limit\(1\)/.test(src), '날짜당 1문서 규칙을 안 지킨다');
assert.ok(/content: prev \? prev \+ "\\n" \+ line : line/.test(src), '기존 줄 뒤에 append하지 않는다(덮어쓰기 위험)');

// ── ⑧ 오류 원문을 사용자에게 보이지 않는다(§4.13과 같은 원칙) ──
assert.ok(/catch \(e\)[\s\S]{0,200}logger\.error/.test(src), '오류를 로그에 안 남긴다');
// ★'가까이 있나'가 아니라 '무엇을 넘기나'를 본다 — logger.error 의 String(e) 와
//   그 아래 고정 문구 reply() 가 80자 안에 나란히 있어서, 거리로 재면 멀쩡한 코드가 걸린다(걸렸다).
const replyArgs = [...code.matchAll(/reply\(([^)]*)\)/g)].map((m) => m[1]);
assert.ok(replyArgs.length > 0, 'reply() 호출을 못 찾았다 — 검사가 낡았다');
assert.ok(!replyArgs.some((a) => /\be\b|String\(e\)|err/.test(a)),
    `오류 원문을 그대로 답장에 담는다: ${replyArgs.find((a) => /\be\b|err/.test(a))}`);

console.log('check-kakao OK — 배선 · 신원확인 선행 · AI 미호출(5초) · 응답형식 · 1회용 코드 · 상한 · 동일 스키마');

// ── (선택) 실호출 ─────────────────────────────────────────────
if (process.env.KAKAO_LIVE === '1') {
    const URL_ = 'https://us-central1-buildingdaily-app.cloudfunctions.net/kakaoSkill';
    const post = async (utterance, userId) => {
        const r = await fetch(URL_, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userRequest: { utterance, user: { id: userId, type: 'botUserKey' } } }),
        });
        return { status: r.status, body: await r.json() };
    };
    const unknown = 'check-kakao-' + Date.now();      // 연결된 적 없는 키
    const a = await post('오늘 3층 화장실 누수 확인함', unknown);
    const text = a.body?.template?.outputs?.[0]?.simpleText?.text || '';
    assert.strictEqual(a.status, 200, '스킬이 200을 안 준다 — 카카오는 비200을 오류로 본다');
    assert.ok(/연결되지 않았어요/.test(text), `연결 안 된 사용자에게 저장을 허용한다: ${text.slice(0, 80)}`);

    const b = await post('', unknown);
    assert.ok(b.body?.template?.outputs?.[0]?.simpleText?.text, '빈 발화에도 형식을 갖춘 응답을 줘야 한다');

    console.log('  실호출 OK — 미연결 사용자 저장 거부 · 200 응답 · 빈 발화 처리');
}
