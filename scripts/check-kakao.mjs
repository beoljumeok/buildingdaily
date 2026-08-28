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
const linkIdx = skill.indexOf('const link = await db.collection("kakaoLinks").doc(botUserKey).get()');
const writeIdx = skill.indexOf('appendLine(');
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

// ── ⑨ records dual-write (P0-3 서버판) ────────────────────────
//   P0-7 에서 모아보기·습관 달력이 records 를 읽게 바뀌었다. workLogs 에만 쓰면
//   카톡으로 적은 줄이 그 두 화면에서 조용히 사라진다 — 그래서 여기가 검사 대상이다.
//   ★문자열 일치로 끝내지 않는다(운영 가이드 §8-4). 함수를 **원문에서 잘라 실제로 돌린다.**
{
    // 배선: 저장은 handleUtterance 안에 있고, records 는 **workLogs 다음**이다.
    // ★2026-08-28 콜백 전환으로 저장이 핸들러 본문에서 handleUtterance 로 옮겨졌다.
    //   그래서 그 함수를 본다 — 핸들러 본문만 보면 이제 아무것도 없어 검사가 헛돈다.
    const grabFn = (name) => {
        const i = src.indexOf(`async function ${name}(`);
        assert.ok(i >= 0, `${name} 을 못 찾았다 — 검사가 낡았다`);
        const m = /\r?\n\}/.exec(src.slice(i));
        return src.slice(i, i + m.index + m[0].length);
    };
    const hu = grabFn('handleUtterance').replace(/^[ \t]*\/\/.*$/gm, '');
    const iLog = hu.indexOf('appendLine(');
    const iRec = hu.indexOf('saveRecordsQuietly(');
    assert.ok(iRec >= 0,
        '★handleUtterance 가 saveRecordsQuietly 를 안 부른다 — 카톡 기록이 모아보기·습관 달력에서 사라진다');
    assert.ok(iLog >= 0 && iRec > iLog,
        '★records 쓰기가 workLogs 저장보다 먼저다 — 기존 저장이 우선이어야 한다');

    // ★동기·콜백 두 경로가 **같은 코드**를 타야 한다. 갈리면 한쪽만 고쳐지는 사고가 난다.
    const body = skill.slice(0, skill.search(/\r?\n\);/));
    assert.ok(body.length > 200, '핸들러 본문을 못 잡았다 — 검사가 낡았다');
    const skillCode = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
    assert.strictEqual((skillCode.match(/safeHandle\(/g) || []).length, 2,
        '★핸들러가 safeHandle 을 두 번(동기·콜백) 부르지 않는다 — 두 경로가 갈렸다');

    // SCHEMA 는 앱과 한 쌍이다. 한쪽만 올리면 두 경로의 문서가 서로 다른 스키마가 된다.
    const appSchema = /const SCHEMA = '([^']+)'/.exec(read('public/js/api/records.js'));
    const srvSchema = /const SCHEMA = "([^"]+)"/.exec(src);
    assert.ok(appSchema && srvSchema, 'SCHEMA 상수를 못 찾았다 — 검사가 낡았다');
    assert.strictEqual(srvSchema[1], appSchema[1],
        `★kakao.js SCHEMA(${srvSchema[1]}) 가 records.js(${appSchema[1]}) 와 다르다`);

    // 원문에서 잘라 온다 — 베끼면 사본이 낡아 '검사만 통과'가 된다.
    const grab = (name) => {
        const i = src.indexOf(`async function ${name}(`);
        assert.ok(i >= 0, `${name} 을 못 찾았다 — 검사가 낡았다`);
        const m = /\r?\n\}/.exec(src.slice(i));   // ★CRLF (§9)
        assert.ok(m, `${name} 의 끝을 못 찾았다 — 검사가 낡았다`);
        return src.slice(i, i + m.index + m[0].length);
    };
    const logs = [];
    const make = () => new Function('FieldValue', 'SCHEMA', 'logger', 'RECORDS_CAP_MS', `
        ${grab('appendRecords')}
        ${grab('saveRecordsQuietly')}
        return { appendRecords, saveRecordsQuietly };`)(
        { serverTimestamp: () => 'TS' }, srvSchema[1],
        { error: (tag, o) => logs.push({ tag, ...o }) },
        Number(/RECORDS_CAP_MS = (\d+)/.exec(src)[1]));
    const { appendRecords, saveRecordsQuietly } = make();

    // 가짜 db — 쓰기 순서·경로·내용을 그대로 받아 적는다
    const writes = [];
    const stub = (onSet) => {
        const doc = (path) => (id) => {
            const at = `${path}/${id ?? 'AUTOID'}`;
            return { id: id ?? 'AUTOID', collection: (c) => ({ doc: doc(`${at}/${c}`) }), set: (d) => onSet(at, d) };
        };
        return { collection: (c) => ({ doc: doc(c) }) };
    };

    const id = await appendRecords(stub(async (at, d) => { writes.push([at, d]); }), 'apt-1', '2026-08-27', '3층 화장실 누수 확인함');
    assert.strictEqual(writes.length, 2, `쓰기가 2건이 아니다: ${writes.length}`);

    const [rawAt, raw] = writes[0], [recAt, rec] = writes[1];
    // ★원문이 먼저다. 뒤집히면 원문 없는 기록이 남는다(증거로서 반쪽).
    assert.ok(rawAt.startsWith('recordRaw/'), `★원문보다 기록을 먼저 쓴다: ${rawAt}`);
    assert.strictEqual(rawAt, `recordRaw/apt-1/items/${id}`, `원문 경로가 앱과 다르다: ${rawAt}`);
    assert.strictEqual(recAt, `apartments/apt-1/records/${id}`, `기록 경로가 앱과 다르다: ${recAt}`);
    assert.strictEqual(raw.rawText, '3층 화장실 누수 확인함', '원문이 그대로 안 담긴다');
    // ★records 문서에 원문을 담지 않는다 — officer 가 읽는 자리다(records.js 주석).
    assert.ok(!('rawText' in rec), '★records 문서에 rawText 를 담는다 — 원문이 officer 에게 노출된다');
    assert.strictEqual(rec.rawRef, `recordRaw/${id}`, 'rawRef 가 원문 ID 를 안 가리킨다');
    // ★이 세 값이 이 기능의 전부다. pending/null 이면 두 화면이 이 줄을 세지 않는다.
    assert.strictEqual(rec.kind, '일지',
        '★kind 가 일지가 아니다 — ensureRecCache 가 kind:null 을 빼서 모아보기에 안 뜬다');
    assert.strictEqual(rec.aiStatus, 'none',
        '★aiStatus 가 none 이 아니다 — habit.js 가 pending/failed 를 빼서 습관 달력에 안 찍힌다');
    assert.strictEqual(rec.source, 'kakao', 'source 가 kakao 가 아니다');
    assert.strictEqual(rec.date, '2026-08-27', 'date 가 안 담긴다');
    assert.strictEqual(rec.text, '3층 화장실 누수 확인함', 'text 가 안 담긴다');

    // ★답장을 막지 않는다 — 터져도, 영영 안 돌아와도.
    //   문자열로 "try/catch 가 있다"를 보는 대신 실제로 터뜨리고 매달아 본다.
    const guard = (p) => Promise.race([p.then(() => 'done'),
        new Promise((r) => setTimeout(() => r('HUNG'), 6000))]);

    // ★멀쩡한 db 에서는 조용히·빨리 끝나야 한다.
    //   이걸 안 재면 Promise.race 를 Promise.all 로 바꿔도 검사가 초록이다(실제로 뚫렸다) —
    //   all 은 타이머까지 기다리므로 **정상 저장마다** 1.5초를 태우고 실패로 기록한다.
    logs.length = 0;
    const tOk = Date.now();
    await saveRecordsQuietly(stub(async () => {}), 'apt-1', '2026-08-27', 'x');
    assert.strictEqual(logs.length, 0, `★정상 저장을 실패로 기록한다: ${JSON.stringify(logs[0])}`);
    assert.ok(Date.now() - tOk < 500,
        `★정상 저장이 천장까지 기다린다(${Date.now() - tOk}ms) — 메시지마다 그만큼 5초 예산을 태운다`);

    logs.length = 0;
    assert.strictEqual(await guard(saveRecordsQuietly(stub(async () => { throw new Error('boom'); }), 'apt-1', '2026-08-27', 'x')),
        'done', '★records 실패가 위로 던져진다 — 소장 화면에 "오류가 발생했습니다"만 뜬다');
    assert.strictEqual(logs.length, 1, '실패를 로그에 안 남긴다 — 사후 조회가 안 된다');
    assert.strictEqual(logs[0].capped, false, '진짜 실패를 천장으로 표시한다');

    logs.length = 0;
    const t0 = Date.now();
    assert.strictEqual(await guard(saveRecordsQuietly(stub(() => new Promise(() => {})), 'apt-1', '2026-08-27', 'x')),
        'done', '★천장이 없다 — 느린 쓰기 하나가 5초 SLA 를 넘겨 답장을 통째로 죽인다');
    assert.ok(Date.now() - t0 < 5000, `천장이 너무 높다: ${Date.now() - t0}ms (5초 SLA)`);
    assert.strictEqual(logs[0]?.capped, true, '천장에 걸린 것을 진짜 실패와 구별해 남기지 않는다');
}

// ── ⑩ 콜백 구조 (useCallback:true, 2026-08-28) ────────────────
//   콜드스타트가 5초 SLA 를 넘겨 1001 타임아웃이 뜨던 것을 콜백으로 없앴다.
//   ★여기서 지켜야 하는 건 '순서'와 '절대 안 던진다' 둘이다 —
//     응답을 먼저 보낸 뒤라 예외가 새면 저장도 콜백도 안 되고 되돌릴 길이 없다.
{
    const body = skill.slice(0, skill.search(/\r?\n\);/));
    const bodyCode = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

    // 분기: callbackUrl 이 있을 때만 콜백. 없으면 예전처럼 동기 — 콘솔 설정과 배포 순서를 푼다
    assert.ok(/callbackUrl = String\(body\.userRequest\?\.callbackUrl/.test(bodyCode),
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
}

console.log('check-kakao OK — 배선 · 신원확인 선행 · AI 미호출(5초) · 응답형식 · 1회용 코드 · 상한 · 동일 스키마 · records dual-write · 콜백 구조');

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
