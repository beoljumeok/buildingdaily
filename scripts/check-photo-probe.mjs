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
    const i = src.search(new RegExp(`^function ${name}\\(`, 'm'));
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
    // ── ① 0-a 는 네트워크를 안 탄다 ───────────────────────────────
    //   이 파일에서 정당한 네트워크는 postCallback 하나뿐이다. 그 밖에서 나오면 0-b 가 새 들어온 것.
    const pc = span('postCallback');
    for (const m of code.matchAll(/\bfetch\b/g)) {
        assert.ok(m.index >= pc.start && m.index < pc.end,
            `★postCallback 밖에서 네트워크를 부른다(offset ${m.index}) — 0-a 는 URL 을 건드리지 않기로 했다`);
    }
    // HEAD·Range 는 이 파일에 있을 이유가 없다(postCallback 은 POST 다)
    assert.ok(!/method:\s*["']HEAD["']|["']Range["']|bytes=/i.test(code),
        '★HEAD/Range 요청이 들어와 있다 — 0-b 는 아직 승인 전이다');

    // ── ② probe 가 사람 것을 로그에 안 넘긴다 ─────────────────────
    const call = /log\.info\("kakao_photo_probe",\s*\{[\s\S]*?\n\s*\}\);/.exec(code);
    assert.ok(call, 'kakao_photo_probe 로그 호출을 못 찾았다 — 검사가 낡았다');
    for (const bad of ['req.body', 'botUserKey', 'utterance', 'JSON.stringify']) {
        assert.ok(!call[0].includes(bad),
            `★probe 로그가 ${bad} 를 넘긴다 — 원문·자격증명이 30일간 로그에 앉는다`);
    }
    // 저장 경로에 닿지 않는다 — 사진이면 되돌려보내는지 본다
    const branch = /if \(safePhotoProbe\(body, logger\)\) \{[\s\S]*?\n    \}/.exec(code);
    assert.ok(branch && /return res\.json\(reply\(/.test(branch[0]),
        '★사진 payload 를 되돌려보내지 않는다 — 사진 메시지가 업무일지에 저장된다');
    const probeFn = span('safePhotoProbe');
    assert.ok(!/appendLine|saveRecordsQuietly|getFirestore|collection\(/.test(
        code.slice(probeFn.start, probeFn.end)),
        '★probe 가 저장·Firestore 에 닿는다 — 승인 범위 밖이다');

    // ── ③ ★리댁트를 실제로 돌린다 ────────────────────────────────
    const { safePhotoProbe, shapeOf, redactUrl, urlList } = new Function(
        `${grab('safePhotoProbe')}\n${grab('shapeOf')}\n${grab('redactUrl')}
         ${grab('urlList')}\n${grab('urlsShape')}
         return { safePhotoProbe, shapeOf, redactUrl, urlList };`)();

    // ★probe 는 절대 throw 하지 않는다 — 이 핸들러엔 최상위 try/catch 가 없어서
    //   여기서 새면 500 이 나가고 그날 소장이 보낸 한 줄이 통째로 저장되지 않는다.
    //   '문자열에 try 가 있다'가 아니라 **실제로 터뜨려** 본다(§8-4).
    const noop = { info() {}, error() {} };
    const poison = { get action() { throw new Error('boom'); } };
    let threw = null;
    // ★던진 예외를 여기서 받아 우리 문구로 바꾼다 — 안 그러면 실패 메시지가 그냥 'boom' 이라
    //   무엇이 왜 빨간지 읽히지 않는다(머테이션 돌려 보고 알았다).
    try { assert.strictEqual(safePhotoProbe(poison, noop), false); }
    catch (e) { threw = e; }
    assert.ok(!threw,
        '★probe 가 예외를 위로 던지거나 true 를 준다 — 이 핸들러엔 최상위 try/catch 가 없어\n'
        + `  500 이 나가고 그날 소장이 보낸 한 줄이 통째로 저장되지 않는다 (${threw && threw.message})`);
    for (const junk of [{}, null, { action: null }, { action: { detailParams: 'x' } }]) {
        assert.strictEqual(safePhotoProbe(junk ?? {}, noop), false, `깨진 body 에서 true 를 준다: ${JSON.stringify(junk)}`);
    }
    // 평소 텍스트 경로는 건드리지 않는다 — 로그도 안 남기고 false
    let logged = 0;
    assert.strictEqual(safePhotoProbe({ userRequest: { utterance: '3층 누수' } },
        { info: () => logged++, error: () => logged++ }), false, '텍스트 발화를 사진으로 본다');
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

    console.log('check-photo-probe OK — 네트워크 미사용 · 원문/자격증명 미기록 · 리댁트 실측 7꼴'
        + ' · List(...) 분리 · 상한 10건');
}

// ★process.exit() 금지(§8-4) — undici 소켓 때문에 Windows 에서 종료코드가 127 로 망가진다
main().catch((e) => { console.error(e.message); process.exitCode = 1; });
