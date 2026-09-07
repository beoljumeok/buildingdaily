// 0-a probe 안전 검사 — 실행: node scripts/check-photo-probe.mjs
//
// 왜 필요한가: probe 가 남기는 로그에서 **사진이 열리면 안 된다.**
//   secureUrl 은 사진 원본을 여는 접근 토큰이라, redactUrl 이 한 번 새면 로그를 읽을 수 있는
//   사람이 곧 사진을 볼 수 있는 사람이 된다(Cloud Logging 기본 보존 30일).
//   그래서 '리댁트 함수가 있다'로 끝내지 않고 **원문에서 잘라 실제로 돌려** 본다(§8-4).
//
// ★0-a 의 경계도 여기서 못 박는다 — URL 을 건드리지 않기로 승인받았다.
//   이 주소는 서명이 없어(kakao.js 머리말) payload 의 URL 을 가져오면 임의 URL 을 대신
//   불러 주는 SSRF 가 된다. 0-b 는 host 허용목록과 함께 별도 승인 뒤에 붙인다.
//
// probe 를 지울 때 이 파일도 같이 지운다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../functions/kakao.js', import.meta.url), 'utf8');

// ★"무엇이 없다"를 볼 때는 주석을 걷고 본다 — 이 파일의 주석이 'fetch·HEAD·Range 금지'라고
//   써 있어서, 안 걷으면 검사가 제 주석에 걸려 넘어진다(§8-4 에 적힌 그 함정).
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

// 함수 본문을 원문에서 잘라 온다 — 베끼면 사본이 낡아 '검사만 통과'가 된다.
const grab = (name) => {
    const i = src.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
    assert.ok(i >= 0, `${name} 을 못 찾았다 — probe 가 지워졌거나 검사가 낡았다`);
    const m = /\r?\n\}/.exec(src.slice(i));      // ★CRLF (§8-9)
    assert.ok(m, `${name} 의 끝을 못 찾았다`);
    return src.slice(i, i + m.index + m[0].length);
};
const span = (name) => {
    const i = code.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
    assert.ok(i >= 0, `${name} 을 못 찾았다 — 검사가 낡았다`);
    const m = /\r?\n\}/.exec(code.slice(i));
    return { start: i, end: i + m.index + m[0].length };
};

async function main() {
    // ── ① 네트워크는 두 곳에서만 — postCallback(답장) · safeUrlProbe(0-b) ────
    //   그 밖에서 나오면 통제 밖 호출이 새로 생긴 것이다.
    const allowed = [span('postCallback'), span('safeUrlProbe'), span('safePhotoFollowUp')];
    for (const m of code.matchAll(/\bfetch\b/g)) {
        assert.ok(allowed.some((s) => m.index >= s.start && m.index < s.end),
            `★postCallback·safeUrlProbe 밖에서 네트워크를 부른다(offset ${m.index})`);
    }
    // ★0-b 의 경계(2026-09-06 승인) — HEAD 와 `Range: bytes=0-0` GET 까지.
    //   본문은 한 바이트도 읽지 않는다. 사진 저장·분석 로직은 아직 승인 밖이다.
    const hp = code.slice(allowed[1].start, allowed[1].end);
    assert.ok(/method:\s*"HEAD"/.test(hp), '★safeUrlProbe 가 HEAD 를 쓰지 않는다');
    assert.ok(/method:\s*"GET"/.test(hp),
        '★GET 이 없다 — HEAD 404 가 "메서드 문제"인지 "아예 못 받는 것"인지 가를 수 없다');
    // Range 는 **정확히 1바이트**여야 한다. 다른 범위를 적는 순간 그건 다운로드다.
    const ranges = [...hp.matchAll(/Range:\s*"([^"]*)"/g)].map((m) => m[1]);
    assert.deepStrictEqual(ranges, ['bytes=0-0'],
        `★Range 가 1바이트가 아니다: ${JSON.stringify(ranges)} — 승인 범위는 bytes=0-0 뿐이다`);
    // ★본문 수신 호출은 한 줄도 없어야 한다. `.body?.cancel()` 은 '읽기'가 아니라 '끊기'라 예외다.
    assert.ok(!/\.arrayBuffer\(|\.blob\(|\.text\(|\.json\(|for await|getReader\(|pipeTo\(|pipeThrough\(/.test(hp),
        '★본문을 읽는 코드가 있다 — 서버가 Range 를 무시하고 200+전체를 보내면 그대로 메모리에 들어온다');
    assert.ok(/\.body\?\.cancel\(\)/.test(hp),
        '★본문 스트림을 안 끊는다 — Range 가 무시되면 전체를 계속 받는다(승인 조건 5·6)');
    assert.ok(/AbortSignal\.timeout\(/.test(hp), '★요청에 천장이 없다(§4.13)');

    // ── ② probe 가 사람 것을 로그에 안 넘긴다 ─────────────────────
    const call = /log\.info\("kakao_photo_probe",\s*\{[\s\S]*?\n\s*\}\);/.exec(code);
    assert.ok(call, 'kakao_photo_probe 로그 호출을 못 찾았다 — 검사가 낡았다');
    for (const bad of ['req.body', 'botUserKey', 'utterance', 'JSON.stringify']) {
        assert.ok(!call[0].includes(bad),
            `★probe 로그가 ${bad} 를 넘긴다 — 원문·자격증명이 30일간 로그에 앉는다`);
    }
    // ★callbackUrl 은 **불리언으로만** 남긴다. 원문은 이 invocation 의 답장 채널 주소라
    //   로그에 앉으면 그 자체가 답장을 가로챌 수 있는 값이 된다(§4.20).
    assert.ok(/hasCallbackUrl:\s*!!/.test(call[0]),
        '★callbackUrl 을 불리언으로 안 만든다 — 주소 원문이 로그에 남는다');
    assert.ok(!/callbackUrl(?!:)/.test(call[0].replace(/hasCallbackUrl/g, '').replace(/\?\?\s*""/g, '')) ||
        /!!String\(body\.userRequest\?\.callbackUrl \?\? ""\)\.trim\(\)/.test(call[0]),
        '★callbackUrl 원문이 로그 인자에 그대로 들어간다');
    // 저장 경로에 닿지 않는다 — 사진이면 되돌려보내는지 본다
    const branch = /const photo = safePhotoProbe\(body, logger\);[\s\S]*?\n    \}/.exec(code);
    assert.ok(branch && /res\.json\(out\)/.test(branch[0]),
        '★사진 payload 를 되돌려보내지 않는다 — 사진 메시지가 업무일지에 저장된다');
    // ★내보내는 그 객체를 그대로 재서 남긴다 — 다른 걸 재면 진단이 거짓말을 한다(2104 추적).
    assert.ok(/const out = reply\([\s\S]*?logger\.info\("kakao_reply_shape",[\s\S]*?shapeOfReply\(out\)[\s\S]*?res\.json\(out\)/.test(branch[0]),
        '★보내는 객체와 재는 객체가 다르다 — 실제로 나간 응답을 증명하지 못한다');
    // ★HEAD 는 응답 **뒤**여야 한다 — 앞에 두면 5초 SLA 를 먹어 답장이 통째로 죽는다
    assert.ok(branch[0].indexOf('safePhotoFollowUp(') > branch[0].indexOf('res.json('),
        '★HEAD 를 응답보다 먼저 한다 — 5초 SLA 를 먹어 "오류가 발생했습니다"만 뜬다');
    // ★핸들러가 safeUrlProbe 를 직접 부르면 연결 확인을 통째로 건너뛴다
    assert.ok(!branch[0].includes('safeUrlProbe('),
        '★핸들러가 safeUrlProbe 를 직접 부른다 — 미연결 요청이 그대로 바깥으로 나간다');
    const probeFn = span('safePhotoProbe');
    assert.ok(!/appendLine|saveRecordsQuietly|getFirestore|collection\(/.test(
        code.slice(probeFn.start, probeFn.end)),
        '★probe 가 저장·Firestore 에 닿는다 — 승인 범위 밖이다');

    // ── ③ ★리댁트를 실제로 돌린다 ────────────────────────────────
    const hosts = /const PHOTO_HOSTS = new Set\((\[[^\]]*\])\)/.exec(src);
    assert.ok(hosts, 'PHOTO_HOSTS 를 못 찾았다 — 검사가 낡았다');
    assert.deepStrictEqual(JSON.parse(hosts[1].replace(/"/g, '"')), ['secure.kakaocdn.net'],
        `★허용 호스트가 실측값과 다르다: ${hosts[1]}`);

    // ★예산을 밖에서 넣는다 — 타이밍 검사(④-나)를 7초씩 기다리지 않으려고.
    //   진짜 값(PROBE_BUDGET_MS)은 ④-가 가 원문에서 읽어 따로 잰다. 사본을 두지 않는다.
    const build = (budget) => new Function('PROBE_BUDGET_MS',
        `${grab('safePhotoProbe')}\n${grab('shapeOf')}\n${grab('redactUrl')}
         ${grab('urlList')}\n${grab('urlsShape')}\n${grab('qGuard')}
         ${grab('safeUrlProbe')}\n${grab('safePhotoFollowUp')}\n${grab('shapeOfReply')}
         const PHOTO_HOSTS = new Set(${hosts[1]});
         return { safePhotoProbe, shapeOf, redactUrl, urlList, safeUrlProbe, safePhotoFollowUp, shapeOfReply };`)(budget);
    const { safePhotoProbe, shapeOf, redactUrl, urlList, safeUrlProbe, safePhotoFollowUp, shapeOfReply } = build(7000);

    // ★★SSRF 가드 — 허용목록 밖은 **부르지 않는다**. 이 주소는 서명이 없어 body 가
    //   통째로 공격자 제어다. '있다'가 아니라 실제로 불러 보고 호출 0회를 확인한다.
    for (const bad of [
        'http://169.254.169.254/computeMetadata/v1/',      // GCP 메타데이터 — 최악의 표적
        'http://localhost:8080/', 'https://evil.example.com/x.jpg',
        'https://secure.kakaocdn.net.evil.com/x.jpg',      // 접미사 위장
        // ★접두사 위장 — endsWith 로 비교하면 이게 통과한다. 공격자가 실제로 등록할 수 있는
        //   도메인이라 정확히 일치가 아니면 뚫린다(머테이션으로 발견).
        'https://evil-secure.kakaocdn.net/x.jpg',
        'https://xsecure.kakaocdn.net/x.jpg',
        'https://evil.com/?x=secure.kakaocdn.net',         // 쿼리 위장
        'https://user@evil.com/x.jpg',                     // userinfo 위장
        'not-a-url', '',
    ]) {
        let calls = 0;
        const errs = [];
        await safeUrlProbe([bad], { info: () => { }, error: (t, o) => errs.push(o) },
            async () => { calls++; return { ok: true, status: 200, headers: { get: () => null } }; });
        assert.strictEqual(calls, 0, `★허용목록 밖 URL 을 불렀다(SSRF): ${bad}`);
    }
    // 허용된 호스트는 정상적으로 부른다 — 가드가 전부를 막아 버리면 잴 수가 없다
    let okCalls = 0;
    await safeUrlProbe(['https://secure.kakaocdn.net/a/b/c/d/e.jpg?credential=X'],
        { info: () => { }, error: () => { } },
        async () => { okCalls++; return { ok: true, status: 200, headers: { get: () => null } }; });
    assert.strictEqual(okCalls, 1, `★허용 호스트를 못 부른다(호출 ${okCalls}회) — 0-b 를 잴 수 없다`);

    // ★HEAD 가 실패하면 GET + Range 로 간다 — 이게 0-b 의 목적 전부다.
    //   (referer 변형은 뺐다: 실측에서 plain·referer 가 똑같이 404 였고 guards 도 비어 있었다.
    //    남은 예산을 가르는 시도 쪽에 몰아준다)
    const sent = [];
    await safeUrlProbe(['https://secure.kakaocdn.net/a/b/c/d/e.jpg'],
        { info: () => { }, error: () => { } },
        async (_u, o) => {
            sent.push({ method: o.method, range: o.headers && o.headers.Range });
            return { ok: false, status: 404, headers: { get: () => null } };
        });
    assert.deepStrictEqual(sent, [
        { method: 'HEAD', range: undefined },
        { method: 'GET', range: 'bytes=0-0' },
    ], `★HEAD 404 뒤에 GET+Range 로 안 간다: ${JSON.stringify(sent)}`);

    // ★★승인 조건 6 — 서버가 Range 를 **무시하고** 200 + 전체를 보내려 해도
    //   본문을 읽지 않고 곧바로 끊는다. '읽으면 터지는' 스트림으로 실제로 확인한다.
    let cancelled = 0, readTried = 0;
    await safeUrlProbe(['https://secure.kakaocdn.net/a.jpg'], { info: () => { }, error: () => { } },
        async () => ({
            ok: true, status: 200,                       // ← Range 무시. 5MB 를 통째로 보내려는 서버
            headers: { get: (k) => (k === 'content-length' ? '5242880' : null) },
            body: {
                cancel: async () => { cancelled++; },
                getReader: () => { readTried++; throw new Error('본문을 읽으면 안 된다'); },
                arrayBuffer: () => { readTried++; throw new Error('본문을 읽으면 안 된다'); },
            },
        }));
    assert.strictEqual(readTried, 0, '★본문을 읽었다 — 5MB 가 함수 메모리에 들어온다');
    assert.strictEqual(cancelled, 1, `★본문 스트림을 안 끊었다(cancel ${cancelled}회) — 전체를 계속 받는다`);

    // ★성공하면 두 번 부르지 않는다 — 쓸데없이 1회용 URL 을 한 번 더 건드리지 않는다
    let n2 = 0;
    await safeUrlProbe(['https://secure.kakaocdn.net/a/b/c/d/e.jpg'], { info: () => { }, error: () => { } },
        async () => { n2++; return { ok: true, status: 200, headers: { get: () => null } }; });
    assert.strictEqual(n2, 1, `★200 인데도 또 부른다(${n2}회)`);

    // ── ③-b ★응답 구조 진단이 '빈 말풍선'을 실제로 잡아내는가 ──────────
    //   2104("전송할 내용이 없습니다. 필드에 내용을 채워 주세요")가 가리키는 게 그것이다.
    //   ★진단이 못 잡으면 초록인 채로 원인을 놓친다 — 그래서 빈 꼴을 실제로 먹여 본다.
    const replyFn = (t) => ({ version: '2.0', template: { outputs: [{ simpleText: { text: String(t).slice(0, 1000) } }] } });
    for (const [what, obj, wantEmpty] of [
        ['정상 문구', replyFn('점검 중이라 사진은 아직 저장되지 않아요.'), false],
        ['빈 문자열', replyFn(''), true],
        ['공백만', replyFn('   '), true],
        ['text 없음', { version: '2.0', template: { outputs: [{ simpleText: {} }] } }, true],
        ['text 가 null', { version: '2.0', template: { outputs: [{ simpleText: { text: null } }] } }, true],
    ]) {
        const sh = shapeOfReply(obj);
        assert.strictEqual(sh.bubbles[0].textEmpty, wantEmpty,
            `★빈 말풍선 판정이 틀리다(${what}): textEmpty=${sh.bubbles[0].textEmpty}`);
        assert.strictEqual(sh.bubbles[0].kind, 'simpleText', `말풍선 종류를 못 읽는다(${what})`);
    }
    // outputs 자체가 비거나 없는 꼴도 '전송할 내용 없음'이다
    assert.strictEqual(shapeOfReply({ version: '2.0', template: { outputs: [] } }).outputsCount, 0,
        '★빈 outputs 를 못 센다');
    assert.strictEqual(shapeOfReply({ version: '2.0', template: {} }).outputsIsArray, false,
        '★outputs 가 없는 응답을 못 알아본다');
    assert.strictEqual(shapeOfReply({ version: '2.0', useCallback: true, data: { text: 'x' } }).outputsIsArray, false,
        '★useCallback 응답을 template 응답으로 본다');
    // ★진단이 문구 자체를 남기면 안 된다 — 민원 원문이 실릴 수 있는 자리다
    const secret = '303호 김씨 연락처 010-0000-0000';
    assert.ok(!JSON.stringify(shapeOfReply(replyFn(secret))).includes('303호'),
        '★응답 구조 진단이 문구 원문을 남긴다');

    // ── ④ ★HEAD 두 번의 **합계**가 함수 상한을 못 넘는다 ─────────────
    //   예전엔 '한 번당 8000ms' 라 최악 16초였는데 그때 timeoutSeconds 는 10초였다(지금은 60초).
    //   느려지는 경우가 곧 allow_ip 가 의심되는 경우라, 재고 싶은 바로 그 상황에서만
    //   두 번째 로그가 사라졌다. 두 방향으로 잰다 — 산술(진짜 상수)과 동작(구조).

    // ④-가) 진짜 상수끼리의 산술. 둘 다 원문에서 읽는다(둘 중 하나만 바뀌어도 빨개진다)
    const budget = /const PROBE_BUDGET_MS = (\d+)/.exec(src);
    assert.ok(budget, 'PROBE_BUDGET_MS 를 못 찾았다 — 검사가 낡았다');
    const tmo = /exports\.kakaoSkill = onRequest\(\s*\{[^}]*timeoutSeconds:\s*(\d+)/.exec(src);
    assert.ok(tmo, 'kakaoSkill 의 timeoutSeconds 를 못 찾았다 — 검사가 낡았다');
    assert.ok(Number(budget[1]) < Number(tmo[1]) * 1000,
        `★HEAD 예산(${budget[1]}ms)이 함수 상한(${tmo[1]}s)을 넘는다 — 인스턴스가 먼저 죽어\n`
        + '  두 번째(referer) 시도의 로그가 통째로 사라진다. URL 이 10분짜리라 다시 못 잰다');

    // ④-나) 동작. 응답이 영영 안 오는 서버를 세워 **합계**가 예산 안에서 끝나는지 재고,
    //   그러면서도 **GET+Range 가 반드시 한 번은 나가는지** 함께 본다.
    //   ★한쪽만 재면 안 된다 — 예산만 보면 "두 번째를 아예 안 보내기"로도 통과하고,
    //     시도 횟수만 보면 예전의 16초짜리도 통과한다.
    //   ★그리고 늘어지는 경우가 곧 가르고 싶은 경우다. HEAD 가 매달려 GET 이 안 나가면
    //     '메서드 문제인지 아예 못 받는지'를 재려던 그 판별이 통째로 사라진다.
    const small = build(400);
    const tried = [];
    // ★`AbortSignal.timeout` 의 타이머는 **unref** 다 — 이벤트 루프를 붙잡지 않는다.
    //   붙잡는 걸 하나 걸어 두지 않으면 abort 가 오기 전에 node 가 그냥 끝나 버리고,
    //   main() 이 안 끝난 채 **출력도 없이 exit 0** 이 된다(실제로 한 번 그렇게 초록이었다).
    const hang = (_u, o) => new Promise((_, rej) => {
        const keep = setTimeout(() => rej(new Error('안 끊긴다')), 5000);
        o.signal.addEventListener('abort', () => { clearTimeout(keep); rej(new Error('aborted')); }, { once: true });
    });
    const t0 = Date.now();
    await small.safeUrlProbe(['https://secure.kakaocdn.net/a.jpg'],
        { info: () => { }, error: (_t, o) => tried.push(o.tag) },
        (u, o) => { tried.push(o.method === 'GET' ? 'sent-get' : 'sent-head'); return hang(u, o); });
    const spent = Date.now() - t0;
    assert.ok(spent < 400 * 1.6,
        `★멎은 서버에 예산(400ms)의 1.6배를 넘겨 매달린다(${spent}ms) — 시도마다 예산을 새로 쓴다`);
    assert.ok(tried.includes('sent-head') && tried.includes('sent-get'),
        `★첫 시도가 늘어지자 GET+Range 를 아예 못 보냈다: ${tried} — 가르려던 그 판별이 사라진다`);

    // ④-다) 첫 시도가 **제 몫을 넘겨** 끝나면 두 번째 몫이 줄어야 한다(합계 천장).
    //   ★AbortSignal 이 잡아 주니 필요 없어 보이지만, abort 전파·body cancel 대기처럼
    //     신호 밖의 지연이 쌓이면 합계가 예산을 넘는다. 시도마다 예산을 새로 쓰면 최악 2배고,
    //     그러면 timeoutSeconds 안에 못 끝나 인스턴스가 먼저 죽는다(값은 ④-가 가 원문에서 읽는다).
    //   ★④-나 만으로는 못 잡는다 — 거기선 두 시도가 다 제 몫 안에 끝나 차이가 안 난다(머테이션으로 발견).
    const slow = build(400);
    let nth = 0;
    const t2 = Date.now();
    await slow.safeUrlProbe(['https://secure.kakaocdn.net/a.jpg'],
        { info: () => { }, error: () => { } },
        () => {                                   // ★signal 을 일부러 무시하는 서버
            nth++;
            return new Promise((_, rej) => setTimeout(() => rej(new Error('늦게 끝남')), nth === 1 ? 500 : 200));
        });
    const spent2 = Date.now() - t2;
    assert.ok(spent2 < 400 * 1.6,
        `★첫 시도가 제 몫을 넘겼는데 두 번째가 예산을 새로 쓴다(${spent2}ms) — 합계가 최악 2배가 된다`);

    // ── ⑤ ★리디렉션을 따라가지 않는다 ────────────────────────────
    //   허용목록은 **최초 URL** 에만 걸린다. 기본값(follow)이면 3xx 한 번으로 가드 밖
    //   호스트에 때려가는데, 그 요청은 우리 코드가 아니라 위 SSRF 검사 7종이 못 본다.
    let opts = null;
    await safeUrlProbe(['https://secure.kakaocdn.net/a.jpg'], { info: () => { }, error: () => { } },
        async (_u, o) => { opts = o; return { ok: true, status: 200, headers: { get: () => null } }; });
    assert.strictEqual(opts && opts.redirect, 'manual',
        `★fetch 에 redirect:"manual" 이 없다(${opts && opts.redirect}) — 302 를 따라 허용목록 밖으로 나간다`);

    const hops = [];
    await safeUrlProbe(['https://secure.kakaocdn.net/a.jpg'], { info: () => { }, error: () => { } },
        async (u) => {
            hops.push(u);
            return { ok: false, status: 302, headers: { get: (k) => (/^location$/i.test(k) ? 'https://evil.example.com/x' : null) } };
        });
    for (const u of hops) {
        assert.strictEqual(new URL(u).host, 'secure.kakaocdn.net',
            `★302 의 Location 을 따라 허용목록 밖 호스트를 불렀다: ${u}`);
    }

    // ── ⑥ ★미연결 요청은 바깥으로 나가지 않는다 ──────────────────
    //   이 주소는 서명이 없어(머리말) 아무나 POST 할 수 있다. 사진 분기가 kakaoLinks 조회보다
    //   앞에 있으면 미연결 요청 한 건이 인스턴스를 HEAD 예산만큼 붙잡는다 —
    //   512MiB · no-cpu-throttling 이라 그 시간이 그대로 돈이다.
    //   ★저장이 아니라 '나가는 요청'이라 check-kakao 의 신원확인 검사(저장 기준)엔 안 걸린다.
    const fakeDb = (exists) => ({ collection: () => ({ doc: () => ({ get: async () => ({ exists }) }) }) });
    const photoArg = { urls: ['https://secure.kakaocdn.net/a.jpg'] };
    const okRes = async () => ({ ok: true, status: 200, headers: { get: () => null } });
    let out = 0;
    await safePhotoFollowUp(fakeDb(false), 'stranger', photoArg, { info: () => { }, error: () => { } },
        async () => { out++; return okRes(); });
    assert.strictEqual(out, 0, `★연결된 적 없는 botUserKey 가 외부 HEAD 를 일으킨다(${out}회)`);

    await safePhotoFollowUp(fakeDb(true), 'known', photoArg, { info: () => { }, error: () => { } },
        async () => { out++; return okRes(); });
    assert.strictEqual(out, 1, `★연결된 기기인데 재지 않는다(${out}회) — 0-b 가 아무것도 못 얻는다`);

    // 조회가 터지면 **닫는 쪽**으로. 못 재는 건 다시 하면 되지만 과금은 못 되돌린다.
    let threwF = null;
    try {
        await safePhotoFollowUp({ collection() { throw new Error('boom'); } }, 'k', photoArg,
            { info: () => { }, error: () => { } }, async () => { out++; return okRes(); });
    } catch (e) { threwF = e; }
    assert.ok(!threwF, `★safePhotoFollowUp 이 예외를 위로 던진다 — 응답 뒤라 잡을 곳이 없다 (${threwF && threwF.message})`);
    assert.strictEqual(out, 1, '★연결 조회가 실패했는데도 외부로 나간다 — 실패는 닫는 쪽이어야 한다');

    // ★응답 뒤에 도는 코드다 — 터지면 잡을 곳이 없다. 실제로 터뜨려 본다.
    //   ★안쪽(fetch 실패)과 바깥쪽(그 밖의 모든 것) 둘 다 봐야 한다 — 안쪽만 재면
    //     바깥 catch 를 지워도 검사가 초록이다(머테이션으로 발견).
    for (const [what, urls, fetcher] of [
        ['네트워크 실패', ['https://secure.kakaocdn.net/a.jpg'], async () => { throw new Error('net down'); }],
        ['urls 접근 자체가 터짐', { get 0() { throw new Error('boom'); } }, async () => ({ ok: true, status: 200, headers: { get: () => null } })],
    ]) {
        let threw2 = null;
        try { await safeUrlProbe(urls, { info() { }, error() { } }, fetcher); }
        catch (e) { threw2 = e; }
        assert.ok(!threw2,
            `★safeUrlProbe 가 예외를 위로 던진다(${what}) — 응답 뒤라 잡을 곳이 없다 (${threw2 && threw2.message})`);
    }

    // ★probe 는 절대 throw 하지 않는다 — 이 핸들러엔 최상위 try/catch 가 없어서
    //   여기서 새면 500 이 나가고 그날 소장이 보낸 한 줄이 통째로 저장되지 않는다.
    //   '문자열에 try 가 있다'가 아니라 **실제로 터뜨려** 본다(§8-4).
    const noop = { info() {}, error() {} };
    const poison = { get action() { throw new Error('boom'); } };
    let threw = null;
    // ★던진 예외를 여기서 받아 우리 문구로 바꾼다 — 안 그러면 실패 메시지가 그냥 'boom' 이라
    //   무엇이 왜 빨간지 읽히지 않는다(머테이션 돌려 보고 알았다).
    try { assert.ok(!safePhotoProbe(poison, noop)); }
    catch (e) { threw = e; }
    assert.ok(!threw,
        '★probe 가 예외를 위로 던지거나 사진으로 본다 — 이 핸들러엔 최상위 try/catch 가 없어\n'
        + `  500 이 나가고 그날 소장이 보낸 한 줄이 통째로 저장되지 않는다 (${threw && threw.message})`);
    for (const junk of [{}, null, { action: null }, { action: { detailParams: 'x' } }]) {
        assert.ok(!safePhotoProbe(junk ?? {}, noop), `깨진 body 를 사진으로 본다: ${JSON.stringify(junk)}`);
    }
    // 평소 텍스트 경로는 건드리지 않는다 — 로그도 안 남기고 빠져나간다
    let logged = 0;
    assert.ok(!safePhotoProbe({ userRequest: { utterance: '3층 누수' } },
        { info: () => logged++, error: () => logged++ }), '텍스트 발화를 사진으로 본다');
    assert.strictEqual(logged, 0, '★텍스트 발화마다 로그를 남긴다 — 평소 경로에 부담을 준다');

    // ★로그 한 건 크기는 어떤 입력에도 묶여 있어야 한다. 이 주소는 서명이 없어 누구나
    //   아무 모양이나 보낼 수 있다 — detailParams 를 긴 문자열로 주면 Object.keys 가
    //   글자 인덱스를 통째로 내놓아 로그가 부푼다(실호출에서 실제로 나왔다).
    const seen = [];
    const spy = { info: (t, o) => seen.push(o), error: () => {} };
    safePhotoProbe({ action: { detailParams: 'x'.repeat(5000) } }, spy);
    safePhotoProbe({ action: { detailParams: Object.fromEntries([...Array(500)].map((_, i) => [`k${i}`, {}])) } }, spy);
    for (const o of seen) {
        assert.ok((o.detailKeys || []).length <= 20,
            `★detailKeys 에 상한이 없다(${o.detailKeys.length}건) — 요청 한 방으로 로그가 부푼다`);
    }

    const TOKEN = 'SUPERSECRETTOKEN123';
    const SIG = 'DEADBEEFSIGNATURE';
    const SEG = 'a1b2c3secretpathseg';
    const URL_ = `https://dn-media.kakao.example.com/talk/secure/${SEG}/photo.jpg`
        + `?token=${TOKEN}&sig=${SIG}&expire=1756400000`;

    // ★카카오 공식 예시 꼴 — value 는 JSON 문자열이고 그 안의 secureUrls 는 `List(...)` 문자열이다.
    //   배열이 아니다. 이걸 배열로 가정하면 여러 장이 1건으로 뭉개지고 host 를 잃는다.
    const OFFICIAL = JSON.stringify({
        privacyAgreement: 'Y', imageQuantity: '2', secureUrls: `List(${URL_}, ${URL_}2)`,
    });
    const cases = [
        OFFICIAL,
        JSON.stringify({ secureUrls: [URL_], imageQuantity: '1', privacyAgreement: 'Y', expire: 1756400000 }),
        { secureUrls: [URL_, URL_], imageQuantity: 2, expire: '2026-08-28T12:00:00+0900' },
        { secureUrls: URL_ },
        { secureUrls: [{ url: URL_, thumb: URL_ }] },
        '{깨진 JSON',
        null,
    ];
    for (const value of cases) {
        const out = JSON.stringify(shapeOf({ value }));
        for (const leak of [TOKEN, SIG, SEG, URL_, 'token=', 'photo.jpg']) {
            assert.ok(!out.includes(leak),
                `★리댁트가 샌다 — 로그에서 사진이 열린다\n  샌 값: ${leak}\n  출력: ${out.slice(0, 300)}`);
        }
    }

    // ★공식 꼴에서 List(...) 를 갈라 세고 host 까지 건져야 한다 — 0-b 허용목록의 유일한 재료다
    const off = shapeOf({ origin: `List(${URL_})`, value: OFFICIAL });
    assert.strictEqual(off.urlsShape, 'List()', `List(...) 를 못 알아본다: ${off.urlsShape}`);
    assert.strictEqual(off.urlCount, 2,
        `★List(...) 를 안 갈랐다(${off.urlCount}건) — 여러 장이 1건으로 뭉개지고 host 를 잃는다`);
    assert.strictEqual(off.urlUnique, 2, '서로 다른 URL 을 같은 것으로 센다');
    assert.strictEqual(off.urls[0].host, 'dn-media.kakao.example.com', 'host 를 안 남긴다 — 0-b 를 못 짠다');
    assert.deepStrictEqual(off.urls[0].queryKeys, ['expire', 'sig', 'token'], '쿼리 키 이름을 안 남긴다');
    assert.strictEqual(off.imageQuantity, '2', 'imageQuantity 를 안 남긴다');
    assert.deepStrictEqual(off.secureKeys, ['origin', 'value'],
        '★detailParams.secureimage 자체의 키(origin·value)를 안 남긴다');

    // ★쿼리스트링 안의 쉼표에 걸려 잘리면 안 된다
    const comma = 'https://h.example.com/a.jpg?tags=x,y,z&sig=Q';
    assert.strictEqual(urlList(`List(${comma}, ${comma})`).length, 2,
        '★쉼표로 그냥 잘라 URL 안의 쉼표에 걸린다');

    // 배열로 오던 옛 꼴도 계속 받는다(형식이 바뀌어도 깨지지 않게)
    const one = shapeOf({ value: cases[1] });
    assert.strictEqual(one.urlsShape, 'array', '배열 꼴을 못 알아본다');
    assert.strictEqual(one.urlCount, 1, 'urlCount 가 틀리다');
    assert.strictEqual(one.expire, 1756400000, 'expire 를 안 남긴다');
    const two = shapeOf({ value: cases[2] });
    assert.strictEqual(two.urlCount, 2, '여러 장에서 개수를 못 센다');
    assert.strictEqual(two.urlUnique, 1, '중복 URL 을 구별 못 한다');

    // ★로그 한 건 크기를 묶어 둔다 — 상한은 플러그인 최대 장수(10장)에 맞춘다
    const many = shapeOf({ value: { secureUrls: Array(50).fill(URL_) } });
    assert.strictEqual(many.urlCount, 50, '개수는 그대로 세야 한다');
    assert.strictEqual(many.urls.length, 10, `★urls 상한이 없다(${many.urls.length}건) — 로그 한 건이 무한정 커진다`);

    // 파싱 실패해도 원문을 안 남긴다
    assert.strictEqual(redactUrl('not a url').host, null, '파싱 실패를 host 로 처리한다');
    assert.ok(!JSON.stringify(redactUrl(URL_)).includes(TOKEN), 'redactUrl 이 토큰을 남긴다');

    // ★probe 가 URL 을 실제로 돌려줘야 HEAD 가 돈다 — 빈 배열이면 0-b 가 조용히 안 잰다
    const got = safePhotoProbe({
        action: { detailParams: { secureimage: { origin: 'x', value: OFFICIAL } } },
    }, noop);
    assert.ok(got && Array.isArray(got.urls), 'probe 가 urls 를 안 돌려준다 — HEAD 가 돌 수 없다');
    assert.strictEqual(got.urls.length, 2, `★urls 를 ${got.urls.length}건 돌려준다 — List(...) 를 안 갈랐다`);
    assert.ok(got.urls[0].startsWith('http'), 'urls 원소가 URL 이 아니다');

    console.log('check-photo-probe OK — 원문/자격증명 미기록 · 리댁트 실측 7꼴 · List(...) 분리'
        + ' · 상한 10건 · SSRF 허용목록 7종 차단 · HEAD+GET(Range 1B, 본문 미수신·즉시 cancel)');
}

// ★process.exit() 금지(§8-4) — undici 소켓 때문에 Windows 에서 종료코드가 127 로 망가진다
// ★★기본값을 실패로 둔다. main() 이 끝까지 못 가면(예: 안 풀리는 await 하나로 node 가
//   조용히 끝나면) 아무 출력 없이 **exit 0** 이 나온다 — 검사가 없는 것만 못한 상태다.
//   실제로 겪었다: AbortSignal.timeout 의 타이머가 unref 라 루프가 먼저 말랐다.
process.exitCode = 1;
main().then(() => { process.exitCode = 0; }).catch((e) => { console.error(e.message); process.exitCode = 1; });
