// 카카오 사진 저장 검사 — 실행: node scripts/check-photo-save.mjs
//
// 왜 필요한가: 사진 경로는 **네 가지를 동시에 만족**해야 한다.
//   ① 보안 — 카카오 서명 URL(3년짜리)이 Firestore 어디에도 남으면 안 되고,
//      허용목록 밖 호스트를 대신 불러 주면 안 된다(이 주소는 서명이 없어 body 가 공격자 제어다).
//   ② 정합성 — workLogs 줄과 records.text 가 같아야 verify-p0 가 짝을 찾는다.
//      줄이 비면 원본 단위가 안 생겨 고아가 된다.
//   ③ 묶음 — 사진들과 뒤따르는 글이 같은 inputId 여야 화면에서 하나로 보인다.
//   ④ 타입 — 파일 종류는 CDN 헤더가 아니라 **바이트**로 정해야 한다.
//
// ★'값이 있다'가 아니라 **동작을 잰다**(§8-4). 원문에서 함수를 잘라 가짜 Firestore·가짜 fetch 로
//   실제로 돌리고, 남은 문서를 들여다본다. 베끼면 사본이 낡아 '검사만 통과'가 된다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../functions/kakao.js', import.meta.url), 'utf8');
// ★"무엇이 없다"를 볼 때는 주석을 걷고 본다 — 이 파일 주석에 'talk.kakaocdn.net' 이 있어서
//   안 걷으면 검사가 제 주석에 걸린다(§8-4 의 그 함정). CRLF 라 \r 도 같이 먹는다(§8-9).
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

const grab = (name) => {
    const i = src.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
    assert.ok(i >= 0, `${name} 을 못 찾았다 — 검사가 낡았다`);
    const m = /\r?\n\}/.exec(src.slice(i));
    assert.ok(m, `${name} 의 끝을 못 찾았다`);
    return src.slice(i, i + m.index + m[0].length);
};
// 사진 구역은 통째로 가져온다 — 상수(PHOTO_HOSTS·MAGIC 등)까지 와야 사본이 안 생긴다.
const photoSection = (() => {
    const i = src.indexOf('// 사진 (2026-09-07)');
    assert.ok(i >= 0, '사진 구역을 못 찾았다 — 검사가 낡았다');
    return src.slice(src.lastIndexOf('// ═', i));
})();

// ── 가짜 Firestore — 경로별 문서를 그대로 받아 적는다 ──────────────
function makeDb() {
    const docs = new Map();                       // path → data
    const mk = (path) => ({
        id: path.split('/').pop(),
        collection: (c) => col(`${path}/${c}`),
        async get() { return { exists: docs.has(path), data: () => docs.get(path) }; },
        async set(d, o) { docs.set(path, o && o.merge ? { ...(docs.get(path) || {}), ...d } : d); },
        async update(d) { docs.set(path, { ...(docs.get(path) || {}), ...d }); },
        async delete() { docs.delete(path); },
    });
    let auto = 0;
    const col = (path) => ({
        doc: (id) => mk(`${path}/${id ?? `auto${++auto}`}`),
        async add(d) { const r = mk(`${path}/auto${++auto}`); await r.set(d); return r; },
        where(f, _op, v) {
            return { limit: () => ({ async get() {
                const hit = [...docs.entries()].filter(([k, d]) => k.startsWith(path + '/') && d[f] === v);
                return { empty: !hit.length, docs: hit.map(([k, d]) => ({ ref: mk(k), data: () => d })) };
            } }) };
        },
    });
    return {
        docs, collection: col,
        async runTransaction(fn) { return fn({ async get(r) { return r.get(); }, set(r, d, o) { r.set(d, o); } }); },
    };
}

const SIG = 'credential=C&expires=1883387510&signature=S';
const TALK = `https://talk.kakaocdn.net/dna/A/b/c/d/p.png?${SIG}`;
const SECURE = `https://secure.kakaocdn.net/dna/A/b/c/d/e/q.jpg?${SIG}`;

// 매직 바이트를 앞에 깔아 진짜 파일처럼 만든다 — 안 깔면 판정이 전부 null 이다.
const MAGIC = {
    jpg: [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0],
    png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0],
    gif: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0],
    webp: [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
    junk: [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0, 0, 0, 0],      // %PDF-1.7
    // ★'거의 맞지만 틀린' 것들 — 양성 표본만 재면 시그니처를 짧게 잘라도 초록이 된다(머테이션으로 발견).
    png4: [0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x00, 0, 0, 0, 0],   // PNG 앞 4바이트만 같다
    riff: [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45],   // RIFF 이지만 WAVE
};
const bodyOf = (kind, bytes = 1000, type = 'image/png', status = 200, len = null) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: (k) => (k === 'content-length' ? (len ?? String(bytes)) : k === 'content-type' ? type : null) },
    body: (async function* () {
        const u = new Uint8Array(bytes);
        (MAGIC[kind] || []).forEach((b, i) => { u[i] = b; });
        yield u;
    })(),
});
const body = (bytes = 1000, type = 'image/png', status = 200, len = null) => bodyOf('png', bytes, type, status, len);
const nolog = { info() { }, error() { } };

async function main() {
    // ── 정적 ① 원문 자리 ──────────────────────────────────────────
    const ar = code.slice(code.indexOf('async function appendRecords'));
    assert.ok(/rawText: line/.test(ar), 'recordRaw 가 line 이 아닌 것을 원문으로 쓴다 — 검사가 낡았다');

    // ── 정적 ② ★배선 — 핸들러가 넘긴 photos 가 handleUtterance 까지 흘러야 한다
    //   CRLF 를 모르는 치환이 조용히 no-op 되어 이 고리가 끊긴 채 배포된 적이 있다(2026-09-07).
    //   그때 검사는 handleUtterance 를 직접 불러서 초록이었다 — 그래서 사슬을 본다.
    assert.ok(/safeHandle\(db, botUserKey, utterance, photos\)/.test(code),
        '★핸들러가 safeHandle 에 photos 를 안 넘긴다 — 사진이 텍스트로 저장된다');
    // ★호출부가 둘이다(동기·콜백). 하나만 보면 나머지가 끊겨도 초록이다 — 부정형으로 본다.
    assert.ok(!/safeHandle\(db, botUserKey, utterance\)/.test(code),
        '★photos 를 안 넘기는 safeHandle 호출이 남아 있다 — 그 경로로 온 사진은 텍스트로 저장된다');
    assert.ok(/async function safeHandle\(db, botUserKey, utterance, photos/.test(code),
        '★safeHandle 이 photos 를 안 받는다 — 핸들러가 넘겨도 버려진다');
    assert.ok(/return await handleUtterance\(db, botUserKey, utterance, photos\)/.test(code),
        '★safeHandle 이 photos 를 handleUtterance 로 안 넘긴다');

    // ── 실행 준비 — 원문에서 잘라 진짜로 돌린다 ─────────────────────
    const stored = [];                              // Storage 에 올라간 것
    const fakeStorage = () => ({
        bucket: () => ({
            name: 'buildingdaily-app.appspot.com',
            file: (name) => ({ async save(buf, o) { stored.push({ name, bytes: buf.length, type: o?.contentType }); } }),
        }),
    });
    const build = (fetchImpl) => new Function(
        'logger', 'FieldValue', 'SCHEMA', 'RECORDS_CAP_MS', 'DAILY_LINE_LIMIT', 'MAX_UTTERANCE',
        'getStorage', 'randomUUID', 'fetch', 'Buffer',
        `const kstDay = () => '2026-09-07';   // 날짜를 고정한다 — 자정 경계에 검사가 흔들리지 않게
         ${grab('appendLine')}
         ${grab('appendWorkPhotos')}
         ${grab('appendRecords')}
         ${grab('saveRecordsQuietly')}
         ${grab('handleUtterance')}
         ${grab('safeHandle')}
         ${photoSection}
         return { handleUtterance, safeHandle, isPhotoUrl, extractPhotoUrls, urlList, fetchPhoto,
                  storePhoto, photoInputId, takePendingInputId, savePhotos, sniffImage,
                  PHOTO_LINE, PHOTO_FAIL_LINE, PHOTO_MAX_BYTES, PENDING_TTL_MS, PHOTO_HOSTS };`
    )({ info() { }, error() { } }, { serverTimestamp: () => 'TS' }, 'v0.3',
        Number(/RECORDS_CAP_MS = (\d+)/.exec(src)[1]),
        Number(/DAILY_LINE_LIMIT = (\d+)/.exec(src)[1]),
        Number(/MAX_UTTERANCE = (\d+)/.exec(src)[1]),
        fakeStorage, () => 'uuid-' + Math.random().toString(36).slice(2, 10), fetchImpl, Buffer);

    const P = build(async () => body());

    // ── ① talk.kakaocdn.net 직접 첨부 URL 감지 ────────────────────
    assert.deepStrictEqual(P.extractPhotoUrls({ userRequest: { utterance: TALK } }), [TALK],
        '★직접 첨부 URL 을 사진으로 못 알아본다');
    assert.ok(P.PHOTO_HOSTS.has('talk.kakaocdn.net'), '★허용목록에 talk.kakaocdn.net 이 없다');

    // ── ② 허용 호스트 밖은 사진으로 보지 않는다 ────────────────────
    for (const bad of [
        `https://evil.com/x.png?${SIG}`,
        `https://talk.kakaocdn.net.evil.com/x.png?${SIG}`,     // 접미사 위장
        `https://evil-talk.kakaocdn.net/x.png?${SIG}`,         // ★접두사 위장 — endsWith 면 통과한다
        'https://talk.kakaocdn.net/x.png',                     // 서명 없음
        `이거 봐 ${TALK}`,                                      // 글에 섞인 링크
        `${TALK} 3층 누수`,
        'http://169.254.169.254/computeMetadata/v1/',
        '3층 천장 누수', '',
    ]) {
        assert.strictEqual(P.extractPhotoUrls({ userRequest: { utterance: bad } }).length, 0,
            `★사진이 아닌 것을 사진으로 본다: ${String(bad).slice(0, 50)}`);
    }
    let calls = 0;
    await P.fetchPhoto('http://169.254.169.254/computeMetadata/v1/', nolog,
        async () => { calls++; return body(); });
    assert.strictEqual(calls, 0, '★허용목록 밖 URL 을 불렀다(SSRF)');

    // ── ③~⑦ 사진 저장을 실제로 돌린다 (사진 2장) ──────────────────
    const db = makeDb();
    await db.collection('kakaoLinks').doc('U1').set({ aptId: 'demo-apt' });
    await P.safeHandle(db, 'U1', TALK, [TALK, SECURE]);

    const recs = [...db.docs.entries()].filter(([k]) => k.includes('/records/')).map(([k, d]) => ({ k, ...d }));
    const raws = [...db.docs.entries()].filter(([k]) => k.startsWith('recordRaw/')).map(([k, d]) => ({ k, ...d }));
    const wl = [...db.docs.entries()].filter(([k]) => k.includes('/workLogs/'))[0][1];

    // ③ 서명 URL 이 Firestore 어디에도 없다
    const dump = JSON.stringify([...db.docs.entries()]);
    for (const leak of ['talk.kakaocdn.net', 'secure.kakaocdn.net', 'credential=', 'signature=']) {
        assert.ok(!dump.includes(leak),
            `★카카오 서명 URL 이 Firestore 에 남는다: ${leak}\n  3년짜리 링크가 recordRaw 까지 박힌다`);
    }

    // ④ Storage 경로가 aptId 격리를 지킨다 (admin SDK 는 storage.rules 를 우회한다)
    assert.strictEqual(stored.length, 2, `Storage 업로드가 2건이 아니다: ${stored.length}`);
    stored.forEach((f) => assert.ok(f.name.startsWith('apartments/demo-apt/'),
        `★Storage 경로가 격리를 안 지킨다: ${f.name}`));

    // ⑤ 다운로드 URL 이 records.photos 에 들어간다 (앱이 <img src> 로 그대로 쓴다)
    recs.forEach((r) => {
        assert.ok(Array.isArray(r.photos) && r.photos.length === 1, `★records.photos 가 없다: ${r.k}`);
        assert.ok(/^https:\/\/firebasestorage\.googleapis\.com\/.*[?&]token=/.test(r.photos[0]),
            `★photos 가 다운로드 URL 이 아니다: ${r.photos[0]}`);
    });

    // ⑥ workLogs 와 records 가 같은 문자열로 짝지어진다 (verify-p0 가 date|text 로 짝짓는다)
    const lines = String(wl.content || '').split('\n').map((s) => s.trim()).filter(Boolean);
    assert.deepStrictEqual(lines, [P.PHOTO_LINE, P.PHOTO_LINE],
        `★workLogs 줄이 사진 줄과 다르다: ${JSON.stringify(lines)}`);
    assert.ok(P.PHOTO_LINE.trim(), '★사진 줄이 비어 있다 — verify-p0 가 원본 단위를 못 만든다');
    assert.deepStrictEqual(recs.map((r) => r.text).sort(), [...lines].sort(),
        '★records.text 가 workLogs 줄과 다르다 — verify-p0 가 고아로 잡는다');
    assert.deepStrictEqual(raws.map((r) => r.rawText).sort(), [...lines].sort(),
        '★recordRaw.rawText 가 줄과 다르다');
    recs.forEach((r) => {
        assert.strictEqual(r.kind, '일지', '★kind 가 일지가 아니다 — 모아보기에서 사라진다');
        assert.strictEqual(r.aiStatus, 'none', '★aiStatus 가 none 이 아니다 — 습관 달력에서 사라진다');
        assert.ok(!('rawText' in r), '★records 문서에 rawText 를 담는다');
    });

    // ⑦ 여러 사진이 같은 inputId 로 묶인다
    const ids = [...new Set(recs.map((r) => r.inputId))];
    assert.strictEqual(ids.length, 1, `★사진 2장이 서로 다른 묶음이다: ${JSON.stringify(ids)}`);
    assert.ok(ids[0], '★inputId 가 비었다');

    // ⑧-a ★기존 화면 호환 — workLogs.workPhotos 에도 **같은 URL** 이 쌓여야 한다.
    //   앱에서 사진을 읽는 곳은 전부 여기다(업무기록·표준일지·월별보고서·엑셀).
    //   records.photos 만 쓰고 읽는 쪽을 안 봐서 사진이 어디에도 안 뜼 적이 있다(2026-09-08).
    const wp = wl.workPhotos;
    assert.ok(Array.isArray(wp), '★workLogs.workPhotos 가 배열이 아니다 — 네 화면이 다 깨진다');
    assert.strictEqual(wp.length, 2, `★사진 2장인데 workPhotos 가 ${wp.length}개다`);
    // ★모양이 앱과 같아야 한다 — 평평한 다운로드 URL **문자열** 배열(Firestore 실측).
    //   monthlyReport 는 typeof url === 'string' 으로 거르고, worklog 는 <img src> 에 그대로 넣는다.
    wp.forEach((u) => {
        assert.strictEqual(typeof u, 'string', `★workPhotos 원소가 문자열이 아니다: ${typeof u}`);
        assert.ok(/^https:\/\/firebasestorage\.googleapis\.com\/.*[?&]token=/.test(u),
            `★workPhotos 가 다운로드 URL 이 아니다: ${u}`);
    });
    // ★records.photos 와 **같은** URL 이어야 한다(이중 저장이지 따로 올리는 게 아니다).
    assert.deepStrictEqual([...wp].sort(), recs.flatMap((r) => r.photos || []).sort(),
        '★workPhotos 와 records.photos 의 URL 이 다르다 — 같은 사진이 둘로 갈라졌다');

    // ⑧-b ★이미 있던 사진을 덮지 않는다. 소장이 앱에서 올린 사진 위에
    //   카톡 사진이 덮이면 그게 곳 유실이다 — 한 번에 보낸 것만 재면 덮어도 초록이다(머테이션으로 발견).
    const wlKey = [...db.docs.entries()].filter(([k]) => k.includes('/workLogs/'))[0][0];
    const MINE = 'https://firebasestorage.googleapis.com/v0/b/b/o/app%2Fold.jpg?alt=media&token=t';
    db.docs.set(wlKey, { ...db.docs.get(wlKey), workPhotos: [MINE] });   // 앱이 먼저 올린 사진
    await P.safeHandle(db, 'U1', TALK, [TALK]);
    const wpAfter = db.docs.get(wlKey).workPhotos;
    assert.ok(wpAfter.includes(MINE),
        '★카톡 사진이 앱에서 올린 사진을 덮어버렸다 — 유실이다');
    assert.strictEqual(wpAfter.length, 2, `★덮지는 않았지만 개수가 이상하다: ${wpAfter.length}`);

    // ⑦-b ★따로 온 사진도 5분 안이면 같은 묶음이다 — 한 번에 보낸 것만 재면
    //      photoInputId 가 늘 새 값을 내도 초록이 된다(머테이션으로 발견).
    await P.safeHandle(db, 'U1', TALK, [TALK]);
    const ids2 = [...new Set([...db.docs.entries()]
        .filter(([k]) => k.includes('/records/')).map(([, d]) => d.inputId))];
    assert.strictEqual(ids2.length, 1,
        `★따로 온 사진이 다른 묶음이 된다 — pending 을 재사용하지 않는다: ${JSON.stringify(ids2)}`);

    // ── ⑧ 다음 텍스트가 같은 inputId 로 저장된다 ───────────────────
    await P.safeHandle(db, 'U1', '3층 천장 누수', []);
    const after = [...db.docs.entries()].filter(([k]) => k.includes('/records/')).map(([, d]) => d);
    const textRec = after.find((r) => r.text === '3층 천장 누수');
    assert.ok(textRec, '뒤따른 글이 저장되지 않았다');
    assert.strictEqual(textRec.inputId, ids[0],
        '★뒤따른 글이 사진과 다른 묶음이다 — 화면에서 하나로 못 묶는다');
    assert.ok(!db.docs.has('kakaoPending/U1'), '★묶은 뒤에도 pending 이 남는다 — 다음 글까지 붙는다');

    // ── ⑨ 5분 만료 후에는 새 묶음 ─────────────────────────────────
    await P.safeHandle(db, 'U1', TALK, [TALK]);
    const old = db.docs.get('kakaoPending/U1').inputId;
    db.docs.set('kakaoPending/U1', { inputId: old, expiresAt: Date.now() - 1 });   // 만료시킨다
    await P.safeHandle(db, 'U1', '만료 뒤 글', []);
    const late = [...db.docs.values()].find((d) => d.text === '만료 뒤 글');
    assert.ok(late && !late.inputId,
        `★만료된 pending 에 글이 붙었다 — 5분 지난 새 기록이 옛 사진 묶음에 들어간다 (${late && late.inputId})`);
    assert.strictEqual(P.PENDING_TTL_MS, 5 * 60 * 1000, `★pending 창이 5분이 아니다: ${P.PENDING_TTL_MS}`);

    // ── ⑩ 다운로드 실패 시 '사진 1장 (받지 못함)' 이 남는다 ────────
    const F = build(async () => body(0, '', 404));
    const db2 = makeDb();
    await db2.collection('kakaoLinks').doc('U2').set({ aptId: 'demo-apt' });
    const msg = await F.safeHandle(db2, 'U2', TALK, [TALK]);
    const wl2 = [...db2.docs.entries()].filter(([k]) => k.includes('/workLogs/'))[0];
    assert.ok(wl2, '★다운로드 실패인데 workLogs 문서가 아예 없다 — 줄이 통째로 유실됐다');
    assert.deepStrictEqual(String(wl2[1].content).split('\n'), [F.PHOTO_FAIL_LINE],
        `★실패 줄이 다르다: ${JSON.stringify(String(wl2[1].content))}`);
    const failRec = [...db2.docs.entries()].filter(([k]) => k.includes('/records/'))[0][1];
    assert.strictEqual(failRec.text, F.PHOTO_FAIL_LINE, '실패 줄이 records 와 다르다');
    assert.ok(!failRec.photos, '★실패했는데 photos 가 붙었다');
    assert.ok(/저장하지 못했습니다/.test(msg), `★실패를 사용자에게 안 알린다: ${msg}`);

    // ── ⑪ 크기 상한이 두 겹인가 (헤더만 믿으면 상한이 아니다) ──────
    // ★본문을 2000바이트로 두는 이유: 10바이트로 두면 매직 바이트 가드(12바이트 미만 거절)가
    //   먼저 걸려서, content-length 가드를 지워도 null 이 나온다 — 두 가드가 서로를 가려
    //   검사가 초록이 된다(머테이션으로 발견).
    assert.strictEqual(
        await P.fetchPhoto(TALK, nolog, async () => body(2000, 'image/png', 200, String(P.PHOTO_MAX_BYTES + 1))),
        null, '★content-length 가 상한을 넘는데 받는다');
    assert.strictEqual(
        await P.fetchPhoto(TALK, nolog, async () => body(P.PHOTO_MAX_BYTES + 1024, 'image/png', 200, '10')),
        null, '★content-length 가 거짓일 때 실제 바이트로 안 끊는다 — 헤더만 믿으면 상한이 아니다');

    // ── ⑫ ★파일 종류는 바이트로 정한다 — CDN 헤더·확장자를 믿지 않는다 ──────
    for (const [kind, wantType, wantExt] of [
        ['jpg', 'image/jpeg', 'jpg'], ['png', 'image/png', 'png'],
        ['gif', 'image/gif', 'gif'], ['webp', 'image/webp', 'webp'],
    ]) {
        const got = await P.fetchPhoto(TALK, nolog, async () => bodyOf(kind, 2000, 'application/octet-stream'));
        assert.ok(got, `★${kind} 매직 바이트를 못 알아본다`);
        assert.strictEqual(got.type, wantType, `★${kind} 타입 판정이 틀리다: ${got.type}`);
        assert.strictEqual(got.ext, wantExt, `★${kind} 확장자 판정이 틀리다: ${got.ext}`);
    }
    // ★실측 그대로 — CDN 이 .png / image/png 라고 하는데 내용은 JPEG 인 경우(2026-09-07)
    const lied = await P.fetchPhoto(TALK, nolog, async () => bodyOf('jpg', 2000, 'image/png'));
    assert.strictEqual(lied.type, 'image/jpeg',
        `★CDN 이 image/png 라 해도 바이트가 JPEG 면 JPEG 여야 한다: ${lied.type}`);
    assert.strictEqual(lied.ext, 'jpg', `★확장자도 바이트를 따라야 한다: ${lied.ext}`);
    // ★'거의 맞는' 바이트도 거절한다 — 시그니처를 짧게 잡으면 이것들이 통과한다.
    for (const bad of ['png4', 'riff']) {
        assert.strictEqual(await P.fetchPhoto(TALK, nolog, async () => bodyOf(bad, 2000, 'image/png')), null,
            `★${bad} 를 이미지로 받아들인다 — 매직 바이트를 끝까지 안 본다`);
    }
    // ★모르는 형식은 **전용 진단**을 남긴다. 그냥 null 이면 뭐가 왜 버려졌는지 모른다.
    const tags = [];
    await P.fetchPhoto(TALK, { info() { }, error: (t) => tags.push(t) }, async () => bodyOf('junk', 2000, 'image/png'));
    assert.ok(tags.includes('kakao_photo_unknown_type'),
        `★알 수 없는 형식을 전용 진단으로 안 남긴다: ${JSON.stringify(tags)}`);
    // ★알 수 없는 형식은 이미지로 가정하지 않는다 — 실패 경로로 강등한다
    assert.strictEqual(await P.fetchPhoto(TALK, nolog, async () => bodyOf('junk', 2000, 'image/png')), null,
        '★이미지가 아닌 파일을 이미지로 받아들인다 — 헤더만 믿은 것이다');
    // 그때도 '받지 못함' 줄은 남는다(유실 없음)
    const J = build(async () => bodyOf('junk', 2000, 'image/png'));
    const db3 = makeDb();
    await db3.collection('kakaoLinks').doc('U3').set({ aptId: 'demo-apt' });
    await J.safeHandle(db3, 'U3', TALK, [TALK]);
    assert.strictEqual(
        String([...db3.docs.entries()].filter(([k]) => k.includes('/workLogs/'))[0][1].content).trim(),
        J.PHOTO_FAIL_LINE, '★알 수 없는 형식일 때 받지 못함 줄이 안 남는다');
    // ★Storage 파일명·contentType 이 판정 결과를 따르는가
    stored.length = 0;
    const S2 = build(async () => bodyOf('jpg', 2000, 'image/png'));
    const db4 = makeDb();
    await db4.collection('kakaoLinks').doc('U4').set({ aptId: 'demo-apt' });
    await S2.safeHandle(db4, 'U4', TALK, [TALK]);
    assert.ok(stored[0].name.endsWith('.jpg'), `★Storage 파일명이 바이트 판정과 다르다: ${stored[0].name}`);
    assert.strictEqual(stored[0].type, 'image/jpeg', `★Storage contentType 이 바이트 판정과 다르다: ${stored[0].type}`);

    console.log('check-photo-save OK — 배선 4종 · 직접첨부 감지 · 허용목록 9종 차단 · 서명URL 미저장 ·'
        + ' apt 격리 · photos=다운로드URL · workLogs↔records 짝 · 묶음(한번에/따로/글) · 만료 ·'
        + ' 실패 강등 · 상한 2겹 · 매직바이트 4종+거짓헤더+미상');
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
