// 2단 추출(extractItems) — 네트워크 없이 도는 결정적 검사 (2026-09-11)
// 실행: node scripts/check-extract-items.mjs
//
// 무엇을 지키나 — 모델이 무엇을 내든 **기록을 잃거나 지어내지 않는다**:
//   ① 1차가 원문을 한 글자라도 고쳐 쓰면 그 조각은 쓰지 않는다 (verifySpans)
//   ② 낱말 가운데서 자른 조각도 쓰지 않는다 — '박주임'을 '박주'|'임…'으로 자르면 2차가
//      빈자리를 지어낸다(측정 ⑥: "박주임 업무 복귀 및 근무 시작")
//   ③ 어디서 틀어지든 **예전 경로(한 번에 부르기)** 로 돌아간다 — 새 경로가 기록을 잃게 하는 길이 없다
//   ④ 따로 부르면 모델이 앞 조각의 "어제"를 못 본다 → 날짜 이어짐은 코드가 한다
//
// 모델 품질(뜻이 지켜지나)은 여기서 안 잰다. 그건 실모델이 필요하다:
//   GEMINI_KEY=… node scripts/measure-batch-interference.mjs   (ONLY=⑦)
//   GEMINI_KEY=… PIPELINE=1 node scripts/check-extract-live.mjs · check-extract-hard.mjs
//
// ★사본을 두지 않는다 — today.js 원문에서 잘라 돌린다(scripts/lib/today-app.mjs).
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { loadTodayApp } from './lib/today-app.mjs';

const TODAY = '2026-09-10';
const SRC = readFileSync(new URL('../public/js/features/today.js', import.meta.url), 'utf8');
// 1차 프롬프트는 문구가 바뀔 수 있다 — 응답 모양({"spans"})으로 알아본다
const isSplit = (prompt) => prompt.includes('{"spans"');

// 가짜 모델. 프롬프트 끝의 '입력: …' 에서 무엇을 받았는지 읽고, 시나리오대로 답한다.
// 2차(추출)는 **자기 조각만 보는** 모델처럼 군다 — 조각 안에 "어제"가 있어야만 -1 을 준다.
function fakeModel({ split, extract = defaultExtract }) {
    return async ({ prompt }) => {
        const input = prompt.slice(prompt.lastIndexOf('입력: ') + 4);
        if (isSplit(prompt)) return JSON.stringify({ spans: split(input) });
        return JSON.stringify(extract(input));
    };
}
function defaultExtract(text) {
    const m = text.match(/(\d{1,2})월 (\d{1,2})일/);
    return {
        op: 'add',
        items: [{
            kind: '일지', summary: text.replace(/\s+/g, ' ').trim(), location: '', category: '기타',
            dateOffset: /그저께/.test(text) ? -2 : /어제/.test(text) ? -1 : 0,
            dateISO: m ? `2026-${String(m[1]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}` : null,
        }],
    };
}
const app = (scenario, src) => loadTodayApp({ todayIso: TODAY, geminiText: fakeModel(scenario), src });
const final = (a, r, text) => r.items.map((x) => a.toDraft(x, text, null).date);

async function main() {
    // ── ① ② verifySpans — 원문 대조 ─────────────────────────────────────
    const { verifySpans } = app({ split: () => [] });
    const T = '어제 오전 시설물 점검시 이상없음 박주임 민방위 훈련 학원 문의 안내해 줌';
    assert.deepEqual(verifySpans(T, ['어제 오전 시설물 점검시 이상없음', '박주임 민방위 훈련', '학원 문의 안내해 줌']),
        ['어제 오전 시설물 점검시 이상없음', '박주임 민방위 훈련', '학원 문의 안내해 줌'], '①-1 원문 그대로의 분할을 거부했다');
    assert.equal(verifySpans(T, ['어제 오전 시설물 점검 결과 이상 없음', '박주임 민방위 훈련', '학원 문의 안내해 줌']), null,
        '①-2 고쳐 쓴 조각을 받았다 — 1차는 경계만 찾아야 한다');
    assert.equal(verifySpans(T, ['어제 오전 시설물 점검시 이상없음', '학원 문의 안내해 줌']), null,
        '①-3 가운데를 빠뜨린 분할을 받았다 — "박주임 민방위 훈련"가 기록에서 사라진다');
    assert.equal(verifySpans(T, ['어제 오전 시설물 점검시 이상없음', '박주임 민방위 훈련']), null,
        '①-4 끝을 빠뜨린 분할을 받았다');
    assert.equal(verifySpans(T, ['학원 문의 안내해 줌', '어제 오전 시설물 점검시 이상없음', '박주임 민방위 훈련']), null,
        '①-5 순서가 뒤바뀐 분할을 받았다');
    assert.equal(verifySpans(T, ['어제 오전 시설물 점검시 이상없음 박주', '임 민방위 훈련', '학원 문의 안내해 줌']), null,
        '② 낱말 가운데서 자른 조각을 받았다 — 2차가 빈자리를 지어낸다(측정 ⑥)');
    assert.deepEqual(verifySpans('순찰 돌았음\n형광등 교체함', ['순찰 돌았음\n형광등 교체함']), ['순찰 돌았음', '형광등 교체함'],
        '①-6 줄바꿈을 넘은 조각을 코드가 안 잘랐다 — 줄바꿈은 소장이 나눈 경계다');
    assert.equal(verifySpans(T, null), null, '①-7 모양이 틀린 응답을 받았다');
    assert.equal(verifySpans(T, []), null, '①-8 빈 응답을 받았다');
    // ★앞을 가리키는 말로 시작하는 조각은 앞에 도로 붙는다 — "같은 날"이 어느 날인지 잃지 않게(hard #7)
    const A = '어제 903호 콜센터에 접수함  같은 날 직원회의 진행함 오늘은 특이사항 없음';
    assert.deepEqual(verifySpans(A, ['어제 903호 콜센터에 접수함', '같은 날 직원회의 진행함', '오늘은 특이사항 없음']),
        ['어제 903호 콜센터에 접수함  같은 날 직원회의 진행함', '오늘은 특이사항 없음'],
        '①-9 "같은 날"로 시작하는 조각을 앞에 안 붙였다 — 따로 부르면 그날이 어제인 걸 모른다');
    // 붙인 결과도 원문의 연속 구간이어야 한다(공백 두 칸까지 그대로) — '원문 그대로' 보장
    assert.ok(A.includes(verifySpans(A, ['어제 903호 콜센터에 접수함', '같은 날 직원회의 진행함', '오늘은 특이사항 없음'])[0]),
        '①-10 붙인 조각이 원문의 연속 구간이 아니다');
    // ★줄바꿈 다음 줄이 "같은 날…"이어도 앞에 붙는다 — 단 **줄바꿈 문자는 조각 안에 남는다.**
    //   2차는 여전히 두 건으로 보고, "같은 날"이 어제라는 것도 본다(줄바꿈 입력의 hard #7).
    assert.deepEqual(verifySpans('어제 접수함\n같은 날 회의함', ['어제 접수함', '같은 날 회의함']), ['어제 접수함\n같은 날 회의함'],
        '①-11 줄바꿈 다음 "같은 날" 줄을 앞에 안 붙였다 — 그날이 어제인 걸 잃는다');
    assert.deepEqual(verifySpans('어제 접수함\r\n같은 날 회의함', ['어제 접수함\r\n같은 날 회의함']), ['어제 접수함\r\n같은 날 회의함'],
        '①-12 CRLF 줄바꿈에서 붙이기가 깨졌다');
    // 앞을 안 가리키는 줄은 예전처럼 줄바꿈에서 갈린다 — 모델이 한 조각으로 줘도
    assert.deepEqual(verifySpans('어제 접수함\n오늘 순찰함', ['어제 접수함\n오늘 순찰함']), ['어제 접수함', '오늘 순찰함'],
        '①-13 줄바꿈 경계를 무시했다');

    // ── ③ 폴백 — 어디서 틀어지든 예전 경로로 ─────────────────────────────────
    const L = ['어제 오전 시설물 점검시 이상없음', '관리단 회장님과 견적서건 보고하고 옥상 안테나교체건 알아보라함', '박주임 민방위 훈련'];
    const blob = L.join(' ');
    const ok = (t) => L.filter((l) => t.includes(l));

    // 1차가 '한 조각'이라 하면 예전 경로 결과를 그대로 쓴다 — 호출은 1차 + 예전 경로 2번뿐
    {
        const a = app({ split: (t) => [t] });
        const r = await a.extractItems(blob);
        assert.equal(r.spans, undefined, '③-1 한 조각인데 2단으로 갔다');
        assert.equal(r.items.length, 1, '③-1 예전 경로 결과가 아니다');
        assert.equal(a.calls(), 2, `③-1 호출 수가 ${a.calls()} — 한 조각이면 2번이어야 한다`);
    }
    // 1차가 실패하면 예전 경로
    {
        const a = app({ split: () => { throw new Error('503'); } });
        const r = await a.extractItems(blob);
        assert.equal(r.spans, undefined, '③-2 1차 실패인데 2단으로 갔다');
        assert.equal(r.items.length, 1, '③-2 예전 경로로 안 돌아갔다');
    }
    // 1차가 고쳐 쓰면 예전 경로
    {
        const a = app({ split: (t) => ok(t).map((s) => s.replace('점검시', '점검 시')) });
        const r = await a.extractItems(blob);
        assert.equal(r.spans, undefined, '③-3 고쳐 쓴 경계를 믿고 2단으로 갔다');
    }
    // 정상 — 조각마다 따로 불러 합친다
    {
        const a = app({ split: ok });
        const r = await a.extractItems(blob);
        assert.deepEqual(r.spans, L, '③-4 조각이 원문과 다르다');
        assert.equal(r.items.length, 3, '③-4 조각별 결과를 안 합쳤다');
        assert.equal(a.calls(), 2 + L.length, `③-4 호출 수 ${a.calls()} — 1차 + 예전 경로 + 조각 ${L.length}`);
    }
    // 조각 하나가 실패하면 **통째로** 예전 경로 — 반쪽 결과를 내지 않는다
    {
        const a = app({ split: ok, extract: (t) => { if (t.includes('박주임') && !t.includes('회장님')) throw new Error('boom'); return defaultExtract(t); } });
        const r = await a.extractItems(blob);
        assert.equal(r.spans, undefined, '③-5 조각 하나가 실패했는데 반쪽 결과를 냈다');
        assert.equal(r.items.length, 1, '③-5 예전 경로로 안 돌아갔다');
    }
    // 명령("저장해줘")이 조각에 섞이면 예전 경로 — 서술+명령은 한 번에 처리해야 add 로 묶인다
    {
        const a = app({ split: (t) => ['옥상 누수 확인함', '저장해줘'], extract: (t) => (t === '저장해줘' ? { op: 'save' } : defaultExtract(t)) });
        const r = await a.extractItems('옥상 누수 확인함 저장해줘');
        assert.equal(r.spans, undefined, '③-6 명령이 섞였는데 2단 결과를 냈다');
    }
    // 조각이 너무 많으면(MAX_SPANS 초과) 2단을 포기한다 — 하루 AI 한도를 입력 하나가 먹지 않게(2026-11-10 리뷰)
    const MANY = ['복도등 교체함', '배수로 낙엽 치움', '관리단 회장님께 보고함', '박주임 민방위 훈련', '학원 문의 안내해 줌',
        '302호 누수 민원 접수', '옥상 방수 견적 요청함'];
    {
        const a = app({ split: () => MANY });
        const r = await a.extractItems(MANY.join(' '));
        assert.equal(r.spans, undefined, `③-8 조각 ${MANY.length}개인데 2단으로 갔다 — 조각 수 상한이 없다`);
        assert.equal(a.calls(), 2, `③-8 호출 수 ${a.calls()} — 상한을 넘으면 1차 + 예전 경로 2번뿐이어야 한다`);
    }
    // 예전 경로까지 죽으면 던진다 — 부르는 쪽(_sendTodayMsg)이 원문 그대로 초안으로 강등한다(§4.14)
    {
        const a = app({ split: () => { throw new Error('offline'); }, extract: () => { throw new Error('offline'); } });
        await assert.rejects(a.extractItems(blob), '③-7 전부 죽었는데 조용히 빈 결과를 냈다 — 원문 강등이 안 돈다');
    }

    // ── ④ 날짜 이어짐 — 따로 부르면 모델이 앞 조각의 날짜를 못 본다 ─────────────
    // 날짜 말이 섞인 입력(어제 … 오늘 …) — inputOffset 이 비켜서므로 이어짐이 전부 코드 몫이다
    {
        const S = ['어제 승강기 점검함', '펌프 압력계 봄', '오늘 순찰 돌았음', '형광등 교체함'];
        const text = S.join(' ');
        const a = app({ split: () => S });
        const r = await a.extractItems(text);
        assert.deepEqual(final(a, r, text), ['2026-09-09', '2026-09-09', '2026-09-10', '2026-09-10'],
            `④-1 날짜가 안 이어졌다: ${JSON.stringify(final(a, r, text))}`);
    }
    // 월을 밝힌 조각은 이어짐이 덮지 않는다
    {
        const S = ['어제 방수 업체 통화함', '9월 3일 옥상 점검 결과 정리함'];
        const text = S.join(' ');
        const a = app({ split: () => S });
        const r = await a.extractItems(text);
        assert.equal(final(a, r, text)[1], '2026-09-03', '④-2 월을 밝힌 날짜를 이어짐이 덮었다');
    }
    // 날짜 말이 입력 전체에 하나뿐이면 앞뒤 가리지 않고 전부 그날(inputOffset — "끝에 써도 된다")
    {
        const S = ['순찰 돌았음', '형광등 갈았음 다 어제 일임'];
        const text = S.join(' ');
        const a = app({ split: () => S });
        const r = await a.extractItems(text);
        assert.deepEqual(final(a, r, text), ['2026-09-09', '2026-09-09'], '④-3 끝에 쓴 "어제"가 앞 조각에 안 갔다');
    }
    // ★lastDateWord 와 inputOffset 은 같은 낱말 목록이다(한 쌍) — 날짜 말이 하나일 때 같은 답을 내야 한다
    {
        const a = app({ split: () => [] });
        for (const s of ['어제 순찰', '그저께 청소', '그제 통화', '엊그제 방문']) {
            assert.equal(a.lastDateWord(s), a.inputOffset(s), `④-4 두 날짜 목록이 어긋났다: "${s}"`);
        }
    }
    // 앞으로 할 일("내일·모레 …예정")은 앞 조각의 '어제'를 잇지 않는다 — 그 뒤 조각은 여전히 잇는다 (2026-11-09, hard #31)
    const FUT = ['어제 지하 기계실 급수펌프 점검했고 이상 없었음', '내일 오전에 배관 밸브 교체 예정임', '배수로 낙엽 치웠음'];
    {
        const text = FUT.join(' ');
        const a = app({ split: () => FUT });
        const r = await a.extractItems(text);
        assert.deepEqual(final(a, r, text), ['2026-09-09', '2026-09-10', '2026-09-09'],
            `④-5 '내일 …예정'이 어제 일지로 갔다(또는 뒤 조각의 이어짐이 끊겼다): ${JSON.stringify(final(a, r, text))}`);
        const S = ['어제 펌프 점검함', '모레 업체 방문 예정'];
        const b = app({ split: () => S });
        assert.deepEqual(final(b, await b.extractItems(S.join(' ')), S.join(' ')), ['2026-09-09', '2026-09-10'], "④-5 '모레 …예정'이 어제 일지로 갔다");
    }
    // 한 번에 부르는 경로 — 입력에 '모레'가 있으면 inputOffset 이 '어제'로 통째로 못 박지 않는다
    {
        const a = app({ split: () => [] });
        for (const s of ['어제 펌프 점검했고 내일 밸브 교체 예정', '어제 펌프 점검했고 모레 밸브 교체 예정']) {
            assert.equal(a.inputOffset(s), null, `④-6 "${s}" 를 통째로 어제로 못 박았다`);
        }
    }

    // 모델이 '내일'을 지웠으면 앞에 도로 붙인다 — 확실할 때만 (2026-11-10, hard #31·#36)
    const plan = (summary, extra = {}) => () => ({ op: 'add', items: [{ kind: '일지', summary, location: '', category: '기계설비', dateOffset: 0, dateISO: null, ...extra }] });
    const draftOf = async (text, extract) => (await app({ split: () => [], extract }).extractDraft(text)).items.map((x) => x.summary);
    {
        assert.deepEqual(await draftOf('내일 오전에 배관 밸브 교체 예정임', plan('배관 밸브 교체 예정')), ['내일 오전 배관 밸브 교체 예정'],
            "④-7 요약에서 빠진 '내일 오전'을 안 붙였다");
        assert.deepEqual(await draftOf('어제 업체에 연락했더니 내일 온다고 함', plan('업체 방문 예정', { dateOffset: -1 })), ['업체 방문 예정'],
            "④-7 어제 일지로 가는 항목에 '내일'을 붙였다 — 어제 일지에서 '내일'은 오늘이다");
        assert.deepEqual(await draftOf('내일 밸브 교체하고 모레 도색 예정', plan('밸브 교체 및 도색 예정')), ['밸브 교체 및 도색 예정'],
            '④-7 앞날 말이 둘인데 하나를 골라 붙였다');
        assert.deepEqual(await draftOf('내일 오전에 밸브 교체 예정', plan('내일 오전 밸브 교체 예정')), ['내일 오전 밸브 교체 예정'],
            "④-7 이미 남아 있는 '내일'을 또 붙였다");
    }

    // ── 머테이션 — 고친 것을 되돌리면 실제로 빨개지는가 ─────────────────────────
    const mut = (from, to, label) => {
        const out = SRC.replace(from, to);
        assert.notEqual(out, SRC, `머테이션 ${label} 이 아무것도 못 바꿨다`);
        return out;
    };
    // M1 낱말 가운데 가드를 빼면 ②가 뚫린다
    {
        const a = app({ split: () => [] }, mut(/\n\s*if \(i > 0 && !\/\\s\/\.test\(src\[i - 1\]\)\) return null;[^\n]*/, '', 'M1'));
        assert.notEqual(a.verifySpans(T, ['어제 오전 시설물 점검시 이상없음 박주', '임 민방위 훈련', '학원 문의 안내해 줌']), null,
            'M1 이 재현되지 않았다 — ②는 낱말 가운데 가드를 재고 있지 않다');
    }
    // M2 조각 실패 폴백을 빼면 ③-5 가 던진다
    {
        const a = app({ split: ok, extract: (t) => { if (t === L[2]) throw new Error('boom'); return defaultExtract(t); } },
            // ★줄바꿈은 \r?\n — today.js 가 LF 로 체크아웃되면 '\r\n' 문자열은 못 찾는다(2026-11-09 실제로 깨져 있었다)
            mut(/console\.warn\('조각별 정리 실패 — 한 번에 처리:', String\(e\)\.slice\(0, 100\)\);\r?\n\s*return whole;/,
                "throw e;", 'M2'));
        await assert.rejects(a.extractItems(blob), 'M2 가 재현되지 않았다 — ③-5 는 폴백을 재고 있지 않다');
    }
    // M3 날짜 이어짐을 빼면 ④-1 이 틀린다
    {
        const S = ['어제 승강기 점검함', '펌프 압력계 봄', '오늘 순찰 돌았음', '형광등 교체함'];
        const text = S.join(' ');
        const a = app({ split: () => S }, mut('for (const x of p.items) if (!x.dateISO) x.dateOffset = carried;', '', 'M3'));
        const r = await a.extractItems(text);
        assert.notDeepEqual(final(a, r, text), ['2026-09-09', '2026-09-09', '2026-09-10', '2026-09-10'],
            'M3 가 재현되지 않았다 — ④-1 은 이어짐을 재고 있지 않다');
    }

    // M5 이어짐의 '내일·모레' 비켜서기를 빼면 ④-5 가 틀린다
    {
        const text = FUT.join(' ');
        const a = app({ split: () => FUT }, mut('/\\d\\s*월\\s*\\d|내일|명일|모레/.test(spans[i])', '/\\d\\s*월\\s*\\d/.test(spans[i])', 'M5'));
        const r = await a.extractItems(text);
        assert.notDeepEqual(final(a, r, text), ['2026-09-09', '2026-09-10', '2026-09-09'],
            'M5 가 재현되지 않았다 — ④-5 는 내일 조각의 비켜서기를 재고 있지 않다');
    }

    // M6 '내일' 붙이기를 빼면 ④-7 이 틀린다
    {
        const a = app({ split: () => [], extract: plan('배관 밸브 교체 예정') },
            mut("plans[0].summary = `${fut[0].replace(/\\s+/g, ' ')} ${plans[0].summary.trim()}`;", '', 'M6'));
        assert.notDeepEqual((await a.extractDraft('내일 오전에 배관 밸브 교체 예정임')).items.map((x) => x.summary), ['내일 오전 배관 밸브 교체 예정'],
            'M6 가 재현되지 않았다 — ④-7 은 내일 붙이기를 재고 있지 않다');
    }

    // M7 조각 수 상한을 빼면 ③-8 이 뚫린다
    {
        const a = app({ split: () => MANY }, mut(' || spans.length > MAX_SPANS) return whole;', ') return whole;', 'M7'));
        const r = await a.extractItems(MANY.join(' '));
        assert.equal(r.spans?.length, MANY.length, 'M7 이 재현되지 않았다 — ③-8 은 조각 수 상한을 재고 있지 않다');
    }

    // M4 붙이기를 빼면 ①-9 가 뚫린다
    {
        const a = app({ split: () => [] }, mut(/if \(out\.length && ANAPHORA_START\.test\(src\.slice\(a, b\)\)\)[^\n]*\n\s*else /, '', 'M4'));
        assert.notDeepEqual(a.verifySpans(A, ['어제 903호 콜센터에 접수함', '같은 날 직원회의 진행함', '오늘은 특이사항 없음']),
            ['어제 903호 콜센터에 접수함  같은 날 직원회의 진행함', '오늘은 특이사항 없음'],
            'M4 가 재현되지 않았다 — ①-9 는 붙이기를 재고 있지 않다');
    }

    // ── 설계가 무너지지 않았는지 (소스 수준) ─────────────────────────────────
    assert.equal((SRC.match(/const prompt = `/g) || []).length, 1,
        '`const prompt = ` 가 두 곳이 됐다 — 프롬프트를 잘라 쓰는 스크립트들이 엉뚱한 것을 자른다(1차는 splitPrompt 로 둘 것)');
    assert.ok(/ex = await extractItems\(text\);/.test(SRC) || process.env.ALLOW_UNWIRED === '1',
        '_sendTodayMsg 가 extractItems 를 안 부른다 — 2단이 배선돼 있지 않다');

    console.log('check-extract-items OK (원문 대조 14 · 폴백 8 · 날짜 7 · 머테이션 7 · 설계 2)');
}
main().catch((e) => { console.error(e.message || e); process.exitCode = 1; });
