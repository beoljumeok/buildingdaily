// 카카오 스킬 서버 계약 검사 — 실행: node scripts/check-kakao.mjs
//   실호출까지 하려면: KAKAO_LIVE=1 node scripts/check-kakao.mjs
//
// 스킬 헤더의 인증과 카톡 사용자의 현장 연결을 확인하고 카카오에 돌려주는 응답 형식을 지킨다.
//   그리고 스킬 응답은 형식이 조금만 틀려도 카카오가 "오류가 발생했습니다"만 띄운다 —
//   version/template/outputs 는 눈으로 못 보고 지나가기 쉬워 여기서 고정한다.
//
// ponytail: 카카오 채널·오픈빌더 없이도 서버 쪽은 다 검증된다. 소스 계약 + (선택) 실호출.
//   ★이 저장소는 CRLF다(§8-9). 줄바꿈에 기대지 않게 짰다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { readTodaySrc } from './lib/today-src.mjs';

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
// 스킬 인증 뒤에도 연결되지 않은 사용자는 현장에 글을 쓰지 못한다.
const skill = src.slice(src.indexOf('exports.kakaoSkill'));
assert.ok(/kakaoLinks"\)\.doc\(botUserKey\)/.test(skill),
    '발화 처리에서 kakaoLinks 매핑을 조회하지 않는다');
const linkIdx = skill.indexOf('const link = await db.collection("kakaoLinks").doc(botUserKey).get()');
const writeIdx = skill.indexOf('openPendingRecord(');
assert.ok(linkIdx >= 0 && writeIdx > linkIdx,
    '★매핑 확인보다 저장이 먼저다 — 연결 안 된 사람이 글을 남길 수 있다');
// ★2026-08-28 콜백 전환으로 handleUtterance 가 res.json 대신 **문구를 반환**한다.
//   성질은 그대로다: 매핑이 없으면 저장에 닿기 전에 되돌려보낸다.
const unlinked = /if \(!link\.exists\) \{[\s\S]{0,300}?return "아직 연결되지 않았어요/.exec(skill);
assert.ok(unlinked, '매핑이 없을 때 곧바로 되돌려보내지 않는다');
assert.ok(skill.indexOf(unlinked[0]) < writeIdx, '★미연결 반환이 저장보다 뒤에 있다');

// ── ③ 5초 SLA — AI를 부르지 않는다 ────────────────────────────
//   카카오 스킬 타임아웃은 5초 고정인데 Gemini 추출은 실측 2~8초다.
//   여기서 AI를 부르면 그날 소장 화면에 "오류가 발생했습니다"만 뜬다.
//   ★주석을 먼저 걷어낸다 — 이 파일의 주석이 '왜 AI를 안 부르는지'를 설명하느라
//     'Gemini'라는 낱말을 담고 있어, 낱말만 보면 자기 설명에 걸려 넘어진다(실제로 걸렸다).
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
assert.ok(!/generativelanguage|geminiText|require\(["'].\/gemini/.test(code),
    '★스킬 서버가 AI를 부른다 — 분류 프롬프트는 today.js 하나뿐이다(사본 금지). 분류는 앱에서 할 것');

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
const linkFn = src.slice(src.indexOf('async function linkAccount'), src.indexOf('async function appendWorkPhotos'));
assert.ok(linkFn.length > 100, 'linkAccount 본문을 못 찾았다 — 검사 범위가 낡았다');
assert.ok(!/만료|이미 사용|없는 코드/.test(linkFn.replace(/^[ \t]*\/\/.*$/gm, '')),
    '연결 실패 사유를 구분해 알려 준다 — 무차별 대입에 힌트가 된다');

// ── ⑥ 폭주 방어 ──────────────────────────────────────────────
assert.ok(/DAILY_LINE_LIMIT/.test(src), '하루 상한이 없다 — 오작동 하나가 일지를 뒤덮는다');
assert.ok(/MAX_UTTERANCE/.test(src), '한 줄 길이 상한이 없다');

// ── ⑦ 저장 자리는 앱과 같아야 한다 ──────────────────────────
//   새 컬렉션을 만들면 모아보기·표준일지·본사 관제가 못 읽는다.
//   글 = records 의 '분류 전 기록'(⑨가 모양을 잰다) · 사진 = workLogs 날짜당 1문서의 workPhotos(check-photo-save).
assert.ok(/collection\("workLogs"\)/.test(src), '사진을 workLogs 에 붙이지 않는다');
assert.ok(/where\("date", "==", date\)\.limit\(1\)/.test(src), '날짜당 1문서 규칙을 안 지킨다');

// ── ⑧ 오류 원문을 사용자에게 보이지 않는다(§4.13과 같은 원칙) ──
assert.ok(/catch \(e\)[\s\S]{0,200}logger\.error/.test(src), '오류를 로그에 안 남긴다');
// ★'가까이 있나'가 아니라 '무엇을 넘기나'를 본다 — logger.error 의 String(e) 와
//   그 아래 고정 문구 reply() 가 80자 안에 나란히 있어서, 거리로 재면 멀쩡한 코드가 걸린다(걸렸다).
const replyArgs = [...code.matchAll(/reply\(([^)]*)\)/g)].map((m) => m[1]);
assert.ok(replyArgs.length > 0, 'reply() 호출을 못 찾았다 — 검사가 낡았다');
assert.ok(!replyArgs.some((a) => /\be\b|String\(e\)|err/.test(a)),
    `오류 원문을 그대로 답장에 담는다: ${replyArgs.find((a) => /\be\b|err/.test(a))}`);

// ── ⑨ 분류 전 기록 (2026-10-02 · 카톡은 받아 적기, 분류는 앱 '오늘') ──────
//   글은 records 에 kind:null · aiStatus:'pending' 으로 받아 두고, 앱 today.js classifyKakaoInbox 가
//   오늘 적기와 같은 분류기·확인 화면으로 정리한다. 그래서 **모양이 앱의 원본 즉시 저장과 같아야 한다** —
//   다르면 앱이 못 집거나(source·aiStatus), 저장 뒤 닫는 경로가 어긋난다.
//   ★문자열 일치로 끝내지 않는다(운영 가이드 §8-4). 함수를 **원문에서 잘라 실제로 돌린다.**
{
    const grabFn = (name) => {
        const i = src.indexOf(`async function ${name}(`);
        assert.ok(i >= 0, `${name} 을 못 찾았다 — 검사가 낡았다`);
        const m = /\r?\n\}/.exec(src.slice(i));   // ★CRLF (§9)
        assert.ok(m, `${name} 의 끝을 못 찾았다 — 검사가 낡았다`);
        return src.slice(i, i + m.index + m[0].length);
    };
    // 배선: 글은 handleUtterance 에서 openPendingRecord 로 간다. ★workLogs 에 줄을 쓰지 않는다 —
    //   분류 전 원문을 일지에 넣으면 분류 뒤 같은 내용이 두 벌이 된다.
    const hu = grabFn('handleUtterance').replace(/^[ \t]*\/\/.*$/gm, '');
    assert.ok(/await openPendingRecord\(db, aptId, day, text\)/.test(hu),
        '★handleUtterance 가 글을 분류 전 기록으로 안 남긴다 — 앱이 정리할 것이 없다');
    // ★유일한 저장이라 실패를 삼키면 안 된다. try 로 감싸 두면 "적었습니다"라고 거짓말하게 된다.
    assert.ok(!/try\s*\{[^}]*openPendingRecord/.test(hu),
        '★openPendingRecord 를 try 로 감싸 실패를 삼킨다 — 저장 안 됐는데 "적었습니다"가 나간다');

    // ★동기·콜백 두 경로가 **같은 코드**를 타야 한다. 갈리면 한쪽만 고쳐지는 사고가 난다.
    const body = skill.slice(0, skill.search(/\r?\n\);/));
    assert.ok(body.length > 200, '핸들러 본문을 못 잡았다 — 검사가 낡았다');
    const skillCode = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
    assert.strictEqual((skillCode.match(/safeHandle\(/g) || []).length, 2,
        '★핸들러가 safeHandle 을 두 번(동기·콜백) 부르지 않는다 — 두 경로가 갈렸다');

    // SCHEMA 는 앱과 한 쌍이다. 한쪽만 올리면 두 경로의 문서가 서로 다른 스키마가 된다.
    const recordsJs = read('public/js/api/records.js');
    const appSchema = /const SCHEMA = '([^']+)'/.exec(recordsJs);
    const srvSchema = /const SCHEMA = "([^"]+)"/.exec(src);
    assert.ok(appSchema && srvSchema, 'SCHEMA 상수를 못 찾았다 — 검사가 낡았다');
    assert.strictEqual(srvSchema[1], appSchema[1],
        `★kakao.js SCHEMA(${srvSchema[1]}) 가 records.js(${appSchema[1]}) 와 다르다`);

    // 앱 쪽 모양은 **records.js 원문에서** 읽는다 — 여기 목록을 베껴 두면 앱이 바뀌어도 초록이다.
    const appOpen = recordsJs.slice(recordsJs.indexOf('export async function openPendingRecord'));
    // d503cb7 부터 records 문서 모양은 `const pending = {…}` 한 곳에 있고, 웹·모바일 두 쓰기가 그걸 같이 쓴다.
    const recObj = /const pending = \{([\s\S]*?)\};/.exec(appOpen);
    assert.ok(recObj, "records.js openPendingRecord 의 records 쓰기를 못 찾았다 — 검사가 낡았다");
    const appKeys = [...recObj[1].replace(/\/\/.*$/gm, '').matchAll(/^\s*(\w+)\s*[:,]/gm)].map((m) => m[1]).sort();
    assert.ok(appKeys.length >= 8, `앱 쪽 키를 못 읽었다: ${appKeys}`);

    const openPendingRecord = new Function('FieldValue', 'SCHEMA', `
        ${grabFn('openPendingRecord')}
        return openPendingRecord;`)({ serverTimestamp: () => 'TS' }, srvSchema[1]);

    // 가짜 db — 쓰기 순서·경로·내용을 그대로 받아 적는다
    const writes = [];
    const stub = (onSet) => {
        const doc = (path) => (id) => {
            const at = `${path}/${id ?? 'AUTOID'}`;
            return { id: id ?? 'AUTOID', collection: (c) => ({ doc: doc(`${at}/${c}`) }), set: (d) => onSet(at, d) };
        };
        return { collection: (c) => ({ doc: doc(c) }) };
    };

    const TEXT = '3층 화장실 누수 확인함\n202호 주차등록 해줌';   // ★줄바꿈은 소장이 나눈 경계 — 지우지 않는다
    const id = await openPendingRecord(stub(async (at, d) => { writes.push([at, d]); }), 'apt-1', '2026-08-27', TEXT);
    assert.strictEqual(writes.length, 2, `쓰기가 2건이 아니다: ${writes.length}`);
    const [rawAt, raw] = writes[0], [recAt, rec] = writes[1];
    // ★원문이 먼저다. 뒤집히면 원문 없는 기록이 남는다(증거로서 반쪽).
    assert.ok(rawAt.startsWith('recordRaw/'), `★원문보다 기록을 먼저 쓴다: ${rawAt}`);
    assert.strictEqual(rawAt, `recordRaw/apt-1/items/${id}`, `원문 경로가 앱과 다르다: ${rawAt}`);
    assert.strictEqual(recAt, `apartments/apt-1/records/${id}`, `기록 경로가 앱과 다르다: ${recAt}`);
    assert.strictEqual(raw.rawText, TEXT, '원문이 그대로 안 담긴다(줄바꿈 포함)');
    assert.strictEqual(rec.text, TEXT, '★text 가 원문과 다르다 — 분류기가 받는 글이 바뀐다(줄바꿈 포함)');
    // ★records 문서에 원문을 담지 않는다 — officer 가 읽는 자리다(records.js 주석).
    assert.ok(!('rawText' in rec), '★records 문서에 rawText 를 담는다 — 원문이 officer 에게 노출된다');
    assert.deepStrictEqual(Object.keys(rec).sort(), appKeys,
        `★앱의 원본 즉시 저장과 모양이 다르다\n  서버 ${Object.keys(rec).sort()}\n  앱   ${appKeys}`);
    // ★이 셋이 앱이 집어 가는 조건이다(today.js classifyKakaoInbox). 하나라도 틀리면 영영 정리되지 않는다.
    assert.strictEqual(rec.kind, null, '★kind 가 null 이 아니다 — 분류 전인데 분류된 것처럼 보인다');
    assert.strictEqual(rec.aiStatus, 'pending', "★aiStatus 가 'pending' 이 아니다 — 앱이 이 기록을 정리하지 않는다");
    assert.strictEqual(rec.source, 'kakao', "★source 가 'kakao' 가 아니다 — 앱이 이 기록을 정리하지 않는다");
    assert.strictEqual(rec.inputId, id, 'inputId 가 자기 ID 가 아니다 — 갈라져 나온 기록과 사슬이 끊긴다');
    assert.strictEqual(rec.rawRef, `recordRaw/${id}`, 'rawRef 가 원문 ID 를 안 가리킨다');
    assert.strictEqual(rec.date, '2026-08-27', 'date(보낸 날 = 분류 기준일)가 안 담긴다');

    // ★앱이 집는 조건과 **실제로** 맞물리는가 — today.js 의 필터를 원문에서 읽어 이 기록에 대 본다
    const todayJs = readTodaySrc();
    // 줄 끝까지 잡는다 — 조건 안에 has(r.id) 괄호가 있어 [^)] 로는 중간에서 끊긴다
    const pick = /\.filter\(r => (r\.source === 'kakao' && r\.aiStatus === 'pending'[^\r\n]*)\)\r?\n/.exec(todayJs);
    assert.ok(pick, 'today.js classifyKakaoInbox 의 필터를 못 찾았다 — 검사가 낡았다');
    const picks = new Function('r', 'open', `return ${pick[1]};`);
    assert.ok(picks({ id, ...rec }, new Set()), `★앱이 이 기록을 집지 않는다: ${pick[1]}`);

    // ★실패는 위로 간다 — 유일한 저장이라 삼키면 "적었습니다"가 거짓말이 된다
    await assert.rejects(openPendingRecord(stub(async () => { throw new Error('boom'); }), 'apt-1', '2026-08-27', 'x'),
        /boom/, '★저장 실패를 삼킨다 — 저장 안 됐는데 "적었습니다"가 나간다');
}

// ── ⑩ 콜백 구조 (useCallback:true, 2026-08-28) ────────────────
//   콜드스타트가 5초 SLA 를 넘겨 1001 타임아웃이 뜨던 것을 콜백으로 없앴다.
//   ★여기서 지켜야 하는 건 '순서'와 '절대 안 던진다' 둘이다 —
//     응답을 먼저 보낸 뒤라 예외가 새면 저장도 콜백도 안 되고 되돌릴 길이 없다.
{
    const body = skill.slice(0, skill.search(/\r?\n\);/));
    const bodyCode = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

    // 분기: callbackUrl 이 있을 때만 콜백. 없으면 예전처럼 동기 — 콘솔 설정과 배포 순서를 푼다
    assert.ok(/rawCallbackUrl = String\(body\.userRequest\?\.callbackUrl/.test(bodyCode),
        '★요청에서 callbackUrl 을 읽지 않는다 — 콜백으로 갈 수가 없다');
    assert.ok(/if \(!callbackUrl\) return res\.json/.test(bodyCode),
        '★callbackUrl 이 없을 때 동기로 떨어지는 길이 없다 — 콘솔을 끄면 되돌릴 수 없게 된다');

    // 즉시 응답 형식 — template 을 넣으면 카카오가 콜백으로 안 본다
    const imm = /res\.json\(\{[^}]*useCallback: true[\s\S]{0,120}?\}\);/.exec(bodyCode);
    assert.ok(imm, '즉시 응답(useCallback:true)을 못 찾았다 — 검사가 낡았다');
    assert.ok(!/template/.test(imm[0]),
        '★useCallback 응답에 template 을 넣었다 — 카카오 규격 위반이라 콜백으로 처리되지 않는다');
    assert.ok(/data: \{ text: WAIT_TEXT \}/.test(imm[0]), '대기 문구를 data.text 로 안 보낸다');

    // ★대기 문구가 성공을 단정하면 안 된다 — 응답 뒤 죽으면 사용자는 이것만 보고 끝난다
    const wait = /const WAIT_TEXT = "([^"]+)"/.exec(src);
    assert.ok(wait, 'WAIT_TEXT 를 못 찾았다');
    assert.ok(!/적었습니다|저장했|완료/.test(wait[1]),
        `★대기 문구가 성공을 단정한다: "${wait[1]}" — 응답 뒤 죽으면 거짓말이 된다`);

    // ★순서: 응답 → 저장 → 콜백. 저장이 콜백보다 먼저여야 콜백이 실패해도 기록이 남는다
    const iRes = bodyCode.indexOf('useCallback: true');
    const iHandle = bodyCode.indexOf('safeHandle(', iRes);
    const iPost = bodyCode.indexOf('postCallback(', iRes);
    assert.ok(iHandle > iRes, '★저장이 즉시 응답보다 먼저다 — 그러면 콜백을 쓰는 의미가 없다');
    assert.ok(iPost > iHandle, '★콜백 전송이 저장보다 먼저다 — 실패하면 기록이 안 남는다');

    // ★즉시 응답 뒤로 res 를 다시 만지지 않는다(이미 보낸 응답에 또 쓰면 죽는다)
    assert.ok(!/res\./.test(bodyCode.slice(iRes + 20)),
        '★즉시 응답 뒤에 res 를 또 만진다 — Cannot set headers after they are sent');

    // ★safeHandle · postCallback 은 절대 throw 하지 않는다. 문자열이 아니라 **실제로 터뜨려** 본다.
    const cutFn = (name) => {
        const i = src.indexOf(`async function ${name}(`);
        assert.ok(i >= 0, `${name} 을 못 찾았다 — 검사가 낡았다`);
        const m = /\r?\n\}/.exec(src.slice(i));
        return src.slice(i, i + m.index + m[0].length);
    };
    const logs = [];
    const { safeHandle, postCallback } = new Function('logger', 'reply', 'CALLBACK_CAP_MS', 'handleUtterance', `
        ${cutFn('safeHandle')}
        ${cutFn('postCallback')}
        return { safeHandle, postCallback };`)(
        { error: (t, o) => logs.push({ t, ...o }) },
        (text) => ({ version: '2.0', template: { outputs: [{ simpleText: { text } }] } }),
        50,
        async () => { throw new Error('boom'); });

    const text = await safeHandle({}, 'k', '한 줄');
    assert.ok(typeof text === 'string' && text.length > 0,
        '★safeHandle 이 예외를 위로 던진다 — 응답 뒤라 저장도 콜백도 안 되고 되돌릴 길이 없다');
    assert.ok(!/boom/.test(text), '오류 원문을 사용자 문구에 담는다');

    logs.length = 0;
    assert.strictEqual(await postCallback('https://x', 'y', async () => { throw new Error('net'); }), false,
        '★postCallback 이 네트워크 오류를 위로 던지거나 성공으로 본다');
    assert.strictEqual(logs.length, 2,
        `★콜백 실패를 로그에 안 남긴다(재시도 포함 2건 기대, 실제 ${logs.length}) — 사후 조회가 안 된다`);

    assert.strictEqual(await postCallback('https://x', 'y', async () => ({ ok: true })), true,
        '정상 전송을 실패로 본다');

    let n = 0;
    await postCallback('https://x', 'y', async () => { n++; return { ok: false, status: 500 }; });
    assert.strictEqual(n, 2,
        `★재시도가 1회가 아니다(호출 ${n}회) — URL 이 1분·1회용이라 그 이상은 의미가 없다`);

    // ── ★재시도 '예산'과 함수 상한의 관계 — 2026-10-02 측정으로 확인하고 못 박는다 ──
    //   실측(멎은 서버 + 진짜 fetch · CALLBACK_CAP_MS 원본값): 합계 10,035ms · 시도당 5,018ms.
    //   **시도마다 천장을 새로 쓴다** → 최악은 CALLBACK_CAP_MS × 2 다.
    //   그리고 그 위에 safeHandle 이 **더해진다**(핸들러 꼬리를 원문째 돌려 측정:
    //   800ms + 400ms = 1,211ms. 겹치지 않는다). 텍스트 경로 최악 ≈ 5초(§4.20 표) + 10초
    //   = 약 15초 < 60초 → **지금은 문제가 아니다.** 그래서 코드를 안 고쳤다.
    //   ★그 '문제 아님'이 서 있는 다리는 **timeoutSeconds 가 60이라는 것 하나**다.
    //     10초로 되돌리면 그 순간 §4.20 이 말하는 최악의 실패 모양이 된다 —
    //     **저장은 되는데 답장만 안 가고 에러도 안 난다.** 그래서 산술과 동작을 따로 잰다.

    // 가) 산술 — 둘 다 원문에서 읽는다. 한쪽만 바뀌어도 빨개진다
    const cap = /const CALLBACK_CAP_MS = (\d+)/.exec(src);
    const tmo = /exports\.kakaoSkill = onRequest\(\s*\{[^}]*timeoutSeconds:\s*(\d+)/.exec(src);
    assert.ok(cap && tmo, 'CALLBACK_CAP_MS · timeoutSeconds 를 못 찾았다 — 검사가 낡았다');
    assert.ok(Number(cap[1]) * 2 < Number(tmo[1]) * 1000,
        `★콜백 재시도 최악(${cap[1]}ms × 2)이 함수 상한(${tmo[1]}s)을 넘는다 — 인스턴스가 먼저 죽어\n`
        + '  저장은 됐는데 답장만 안 간다. safeHandle 몫(실측 약 5초)이 여기에 더 얹힌다');

    // 나) 동작 — 첫 시도가 성공하면 두 번째를 **부르지 않는다**.
    //   ★위의 ok:true 검사는 반환값만 본다 — `return true` 를 빼도 통과한다. 호출 횟수를 센다.
    //     1회용 URL 이라 두 번 보내면 말풍선이 둘이 되거나 두 번째가 그냥 버려진다.
    let okN = 0;
    await postCallback('https://x', 'y', async () => { okN++; return { ok: true }; });
    assert.strictEqual(okN, 1, `★첫 시도가 성공했는데 또 보낸다(${okN}회)`);

    // 다) 동작 — 합계가 **시도당 천장 × 2** 로 끝난다.
    //   천장 하나를 두 시도가 나눠 쓰면 1배, 신호를 안 걸면 무한 — 둘 다 여기서 갈린다.
    //   ★천장을 크게 주입해 잰다: 위의 50ms 로는 1배와 2배가 노이즈에 묻힌다.
    const slow = new Function('logger', 'reply', 'CALLBACK_CAP_MS',
        `${cutFn('postCallback')}\nreturn postCallback;`)({ error: () => { } }, (t) => ({ t }), 200);
    const t0 = Date.now();
    await slow('https://x', 'y', (_u, o) => new Promise((_, rej) => {
        // ★AbortSignal.timeout 의 타이머는 unref 다 — 루프를 붙잡을 걸 하나 걸어 둔다.
        //   없으면 abort 가 오기 전에 node 가 그냥 끝나 **출력도 없이 exit 0** 이 된다
        const keep = setTimeout(() => rej(new Error('안 끊긴다')), 3000);
        o.signal.addEventListener('abort', () => { clearTimeout(keep); rej(new Error('aborted')); }, { once: true });
    }));
    const spent = Date.now() - t0;
    assert.ok(spent > 200 * 1.5 && spent < 200 * 2 + 400,
        `★멎은 서버 합계가 시도당 천장(200ms) × 2 를 벗어난다(${spent}ms) — `
        + '1배면 천장 하나를 나눠 쓰는 것이고, 크게 넘으면 천장이 안 걸린 것이다');
}

// ── ⑪ 연결코드 무차별 대입 방어 (2026-10-03) ────────────────────
//   카카오는 서명을 안 해 이 주소는 누구나 POST 한다. 상한이 없으면 1백만 코드 공간을 훑어
//   소장이 코드를 받은 10분 사이에 공격자 키를 그 현장에 이을 수 있다.
//   ★문자열 일치로 끝내지 않고 linkAccount 를 **원문에서 잘라 실제로 돌린다**(§8-4).
{
    // 코드 생성 — Math.random 금지(관측으로 역산·예측). crypto 난수여야 한다.
    assert.ok(/randomInt\(100000, 1000000\)/.test(src),
        '연결코드를 crypto.randomInt 로 만들지 않는다 — Math.random 은 예측된다');
    const codeNoComment = src.replace(/^[ \t]*\/\/.*$/gm, '');
    assert.ok(!/Math\.random\(/.test(codeNoComment),
        'kakao.js 에 Math.random 이 남아 있다 — 보안 토큰은 crypto 난수로');

    const failCapM = /const LINK_FAIL_PER_HOUR = (\d+)/.exec(src);
    assert.ok(failCapM, 'LINK_FAIL_PER_HOUR 상수를 못 찾았다 — 검사가 낡았다');
    const LINK_FAIL = Number(failCapM[1]);

    const i = src.indexOf('async function linkAccount(');
    const j = src.indexOf('async function appendWorkPhotos');
    assert.ok(i >= 0 && j > i, 'linkAccount 본문을 못 잘랐다 — 검사가 낡았다');
    const linkSrc = src.slice(i, j);

    const FieldValue = { serverTimestamp: () => 'TS', increment: (n) => ({ __inc: n }) };
    const runLink = new Function('db', 'code', 'botUserKey', 'FieldValue', 'logger', 'LINK_FAIL_PER_HOUR',
        `${linkSrc}\nreturn linkAccount(db, code, botUserKey);`);
    const silentLog = { info() {}, warn() {}, error() {} };

    // 쓰기·읽기를 그대로 받아 적는 가짜 Firestore (증가·merge 반영)
    const applyMerge = (t, d) => { for (const [k, v] of Object.entries(d)) t[k] = (v && typeof v === 'object' && '__inc' in v) ? (t[k] || 0) + v.__inc : v; };
    function linkDb(seed = {}) {
        const stores = { kakaoLinkCodes: { ...(seed.codes || {}) }, kakaoLinkFails: {}, kakaoLinks: {} };
        const makeDoc = (name, id) => ({
            async get() { const d = stores[name][id]; return { exists: !!d, data: () => d, get: (k) => (d ? d[k] : undefined) }; },
            async set(d) { stores[name][id] = stores[name][id] || {}; applyMerge(stores[name][id], d); },
            async update(d) { stores[name][id] = stores[name][id] || {}; applyMerge(stores[name][id], d); },
        });
        return {
            _stores: stores,
            collection: (name) => ({ doc: (id) => makeDoc(name, id) }),
            async runTransaction(fn) {
                return fn({ get: (r) => r.get(), set: (r, d) => r.set(d), update: (r, d) => r.update(d) });
            },
        };
    }
    const call = (db, code, bot) => runLink(db, code, bot, FieldValue, silentLog, LINK_FAIL);

    // 1) 정상 코드 → 연결 성공
    const valid = () => ({ uid: 'u', aptId: 'apt', used: false, expiresAt: Date.now() + 600000 });
    const db1 = linkDb({ codes: { '123456': valid() } });
    const r1 = await call(db1, '123456', 'botA');
    assert.ok(/연결됐어요/.test(r1), `정상 코드가 연결되지 않는다: ${r1}`);
    assert.ok(db1._stores.kakaoLinks.botA && db1._stores.kakaoLinks.botA.aptId === 'apt', '연결 매핑이 안 생겼다');
    assert.strictEqual(db1._stores.kakaoLinkCodes['123456'].used, true, '코드를 used 처리하지 않았다(재사용 가능)');

    // 2) 잘못된 코드 → 실패 + 실패 적립
    const db2 = linkDb();
    const r2 = await call(db2, '000000', 'botB');
    assert.ok(/연결하지 못했어요/.test(r2), `잘못된 코드에 다른 응답: ${r2}`);
    const failKey = Object.keys(db2._stores.kakaoLinkFails).find(k => k.startsWith('botB__'));
    assert.ok(failKey && db2._stores.kakaoLinkFails[failKey].n === 1, '실패를 1회 적립하지 않았다');

    // 3) 잘못된 코드 반복 → 상한에서 차단 (올바른 코드가 와도 거부)
    for (let n = 2; n <= LINK_FAIL; n++) await call(db2, '000000', 'botB');       // 누적 LINK_FAIL 회
    const blocked = await call(db2, '000000', 'botB');                            // LINK_FAIL+1 번째
    assert.ok(/연결 시도가 많습니다/.test(blocked), `상한 초과인데 안 막힌다: ${blocked}`);
    // 4) 상한 뒤에는 **유효한 코드도** 거부되고, 연결이 생기지 않는다
    db2._stores.kakaoLinkCodes['654321'] = valid();
    const stillBlocked = await call(db2, '654321', 'botB');
    assert.ok(/연결 시도가 많습니다/.test(stillBlocked), `상한 뒤 유효 코드가 통과했다: ${stillBlocked}`);
    assert.ok(!db2._stores.kakaoLinks.botB, '상한에 걸린 키가 연결됐다 — 대입 방어가 뚫렸다');
    assert.strictEqual(db2._stores.kakaoLinkCodes['654321'].used, false, '차단됐는데 코드가 소비됐다');

    // 5) 다른 botUserKey 는 자기 버킷이라 정상 동작
    const r5 = await call(db2, '654321', 'botC');
    assert.ok(/연결됐어요/.test(r5), `다른 사용자가 영향받는다(공유 버킷): ${r5}`);
    assert.ok(db2._stores.kakaoLinks.botC, '다른 사용자의 연결이 안 생겼다');

    console.log(`  ⑪ 연결코드 대입 방어 OK — crypto 난수 · 실패 ${LINK_FAIL}회 상한 · 상한 뒤 유효코드도 거부 · 키별 격리`);
}

// ── ⑫ 연결코드 발급은 소장(staff)만 (2026-10-07 · 2-28) ─────────────
//   연결되면 kakaoSkill 이 admin SDK 로 그 현장 records·workLogs 에 쓴다 — 보안규칙을 안 거친다.
//   규칙상 쓰기는 staff 뿐인데 발급이 aptId 만 보면 관리단(officer)·viewer 가 카톡으로 일지에 쓴다.
//   ★문자열이 아니라 발급 핸들러를 **원문에서 잘라 실제로 돌린다**(§8-4) — 범위는 그 함수 본문(§8-12).
{
    const s = src.indexOf('exports.issueKakaoLinkCode = onRequest(');
    const h = src.indexOf('async (req, res) =>', s);
    const e = src.slice(h).search(/\r?\n\);/);
    assert.ok(s >= 0 && h > s && e > 0, 'issueKakaoLinkCode 핸들러를 못 잘랐다 — 검사가 낡았다');
    const mkHandler = new Function('getAuth', 'getFirestore', 'FieldValue', 'logger', 'randomInt', 'LINK_CODE_TTL_MS',
        `return (${src.slice(h, h + e)});`);

    const TOKENS = {
        staff:   { uid: 'u-staff', aptId: 'apt', role: 'staff' },
        officer: { uid: 'u-off',   aptId: 'apt', role: 'officer' },
        viewer:  { uid: 'u-view',  aptId: 'apt', role: 'viewer' },
        hq:      { uid: 'u-hq',    aptId: 'apt', role: 'hq' },
        norole:  { uid: 'u-none',  aptId: 'apt' },
    };
    const issue = async (token) => {
        const writes = [];
        const getAuth = () => ({ async verifyIdToken(t) { if (!TOKENS[t]) throw new Error('bad'); return TOKENS[t]; } });
        const getFirestore = () => ({ collection: (c) => ({ doc: (id) => ({ async set(d) { writes.push({ c, id, d }); } }) }) });
        const handler = mkHandler(getAuth, getFirestore, { serverTimestamp: () => 'TS' },
            { info() {}, warn() {}, error() {} }, (a) => a, 600000);
        const out = { status: 200 };
        const res = { status(n) { out.status = n; return res; }, json(b) { out.body = b; return res; }, send() { return res; } };
        await handler({ method: 'POST', headers: { authorization: 'Bearer ' + token } }, res);
        return { ...out, writes };
    };

    const ok = await issue('staff');
    assert.strictEqual(ok.status, 200, `소장 발급이 막혔다: ${JSON.stringify(ok.body)}`);
    assert.ok(ok.body?.code && ok.writes.length === 1 && ok.writes[0].c === 'kakaoLinkCodes'
        && ok.writes[0].d.uid === 'u-staff' && ok.writes[0].d.aptId === 'apt', '소장 발급이 코드 문서를 안 만든다');

    for (const who of ['officer', 'viewer', 'hq', 'norole']) {
        const r = await issue(who);
        assert.strictEqual(r.status, 403, `★${who} 계정에 연결코드를 발급했다(${r.status}) — 규칙상 못 쓰는 계정이 카톡으로 일지에 쓴다`);
        assert.ok(/관리소장/.test(r.body?.error || ''), `${who} 거부 문구가 고정 한국어 문구가 아니다: ${JSON.stringify(r.body)}`);
        assert.strictEqual(r.writes.length, 0, `★${who} 를 거부했는데 코드 문서를 썼다`);
    }
    const bad = await issue('garbage');
    assert.ok(bad.status === 401 && bad.writes.length === 0, `잘못된 토큰이 401 이 아니다: ${bad.status}`);

    // 앱 버튼 숨김 — 겉모습일 뿐(진짜 막는 건 위 서버). auth.js 가 manager 가 아니면 .admin-only 를 숨긴다.
    const indexHtml = read('public/index.html');
    assert.ok(/<button[^>]*class="[^"]*\badmin-only\b[^"]*"[^>]*data-action="openKakaoLink"/.test(indexHtml),
        "'카톡 연결' 버튼에 admin-only 가 없다 — 관리단 화면에도 버튼이 보인다");

    console.log('  ⑫ 발급 권한 OK — staff 200 · officer/viewer/hq/role없음 403(문서 미기록) · 잘못된 토큰 401 · 버튼 admin-only');
}

// 실제 웹훅을 호출하고 SDK와 발신만 모의 처리한다. 로컬에서 외부 네트워크 요청은 발생하지 않는다.
{
    let secret = '', approvedOrigin = 'https://callback.example.test', reads = 0, linked = false;
    const events = [];
    const document = (path, id) => ({
        id,
        get: async () => ({ exists: linked && path === 'kakaoLinks', data: () => ({ aptId: 'fixture-site', uid: 'fixture-uid' }) }),
        set: async data => events.push({ write: path, data }),
        collection: name => collection(path + '/' + id + '/' + name),
    });
    const collection = name => ({ doc: (id = 'fixture-record') => document(name, id) });
    const modules = {
        'firebase-functions/https': { onRequest: (_, handler) => handler },
        'firebase-functions/params': {
            defineSecret: () => ({ value: () => secret }),
            defineString: () => ({ value: () => approvedOrigin }),
        },
        'firebase-functions/logger': { error() {}, warn() {}, info() {} },
        'firebase-admin/firestore': { FieldValue: { serverTimestamp: () => 'fixture-time' }, getFirestore() {
            reads++;
            return { collection, runTransaction: fn => fn({ get: ref => ref.get(), set() {} }) };
        } },
        'firebase-admin/auth': { getAuth: () => ({ getUser: async () => ({ disabled: false, customClaims: { role: 'staff', aptId: 'fixture-site' } }) }) },
        'firebase-admin/storage': {},
        'node:crypto': { timingSafeEqual },
    };
    const handler = new Function('require', 'exports', 'fetch', src + '\nreturn exports.kakaoSkill;')(
        name => modules[name], {}, async (url, options) => {
            events.push({ url, options });
            return { ok: true };
        });
    const validUrl = 'https://callback.example.test/reply/local-test';
    const simulate = (header, callbackUrl, utterance = '시설 점검') => {
        const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { events.push(body); this.body = body; } };
        return handler({ method: 'POST', headers: { 'x-kakao-skill-secret': header }, body: {
            userRequest: { user: { id: 'local-test-user' }, utterance, callbackUrl },
        } }, res).then(() => res);
    };
    assert.equal((await simulate(undefined, '')).code, 503, '비밀값이 없으면 열리지 않는다');
    secret = 'local-only-fixture';
    assert.equal((await simulate(undefined, '')).code, 401);
    assert.equal((await simulate('different-value', '')).code, 401);
    assert.equal((await simulate(secret, 'https://other.example.test/reply')).code, 400);
    approvedOrigin = '';
    assert.equal((await simulate(secret, validUrl)).code, 400);
    assert.equal(reads, 0);
    assert.ok(events.every(event => !event.options), '거부 요청은 발신하지 않는다');

    approvedOrigin = 'https://callback.example.test';
    events.length = 0;
    const sync = await simulate(secret, '');
    assert.equal(sync.code, 200);
    assert.match(sync.body.template.outputs[0].simpleText.text, /아직 연결되지/);
    assert.equal(events.length, 1);
    events.length = 0;
    linked = true;
    assert.equal((await simulate(secret, validUrl)).body.useCallback, true);
    assert.deepEqual(events.slice(1, 3).map(e => e.write), ['recordRaw/fixture-site/items', 'apartments/fixture-site/records']);
    assert.equal(events[2].data.text, '시설 점검');
    assert.equal(events[3].url, validUrl);
    assert.equal(events[3].options.redirect, 'error');
    assert.match(JSON.parse(events[3].options.body).template.outputs[0].simpleText.text, /적었습니다/);
    console.log('  ⑬ 웹훅 인증·콜백 출처 OK — 설정 누락·잘못된 인증·다른 출처는 저장/발신 전에 거부 · 인증된 동기와 콜백 응답 확인');
    // ⑭ 버튼 — 답장마다 두 버튼이 붙고, 버튼 말(일지 기록하기 등)은 저장하지 않고 안내만 한다
    events.length = 0;
    const btn = await simulate(secret, validUrl, '📝 일지 기록하기');
    assert.equal(btn.code, 200);
    assert.ok(!btn.body.useCallback, '버튼 안내는 콜백 없이 바로 답한다');
    assert.match(btn.body.template.outputs[0].simpleText.text, /기록하실 내용/);
    assert.ok(!events.some(ev => ev.write), '버튼 말이 기록으로 저장됐다');
    assert.deepEqual(btn.body.template.quickReplies.map(q => q.action), ['message', 'block']);
    console.log('  ⑭ 버튼 OK — 답장마다 일지·사진 버튼 · 버튼 말은 저장 안 함');
}

console.log('check-kakao OK — 배선 · 신원확인 선행 · AI 미호출(5초) · 응답형식 · 1회용 코드 · 상한 · 동일 스키마 · 분류 전 기록(앱과 같은 모양·앱이 집음·실패 전달) · 콜백 구조 · 연결코드 대입 방어 · 발급은 소장만');

// ── (선택) 실호출 ─────────────────────────────────────────────
if (process.env.KAKAO_LIVE === '1') {
    const secret = process.env.KAKAO_SKILL_SECRET;
    assert.ok(secret, '실호출에는 카카오 스킬 헤더의 비밀값 설정이 필요합니다.');
    const URL_ = 'https://us-central1-buildingdaily-app.cloudfunctions.net/kakaoSkill';
    const post = async (utterance, userId) => {
        const r = await fetch(URL_, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Kakao-Skill-Secret': secret },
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
