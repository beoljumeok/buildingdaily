// 다중 입력 간섭 측정 — 입력 단위를 바꿔 가며 같은 프롬프트로 잰다 (2026-09-11)
// 실행: GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/measure-batch-interference.mjs
//       REPS=5 로 반복 수 조정 · TODAY="2026-09-11 (금요일)" 로 기준일 조정
//
// ★재는 도구다. 고치는 도구가 아니다. 프롬프트를 **읽기만** 한다.
//   2026-09-11 사용자 지시: "결과가 확인되기 전까지 문체 규칙을 추가하지 말 것."
//   그래서 모든 조건이 today.js 의 프롬프트를 **글자 하나 안 바꾸고** 쓴다.
//   바뀌는 것은 **무엇을 한 번에 넣느냐** 뿐이다.
//
// 질문: "알아보라함 → 검토 지시 전달" (지시받은 일을 지시한 일로 뒤집음) 은
//       단독에선 안 나고 6줄 batch 에서만 난다(check-meaning-live.mjs). 그렇다면
//       ① 몇 줄부터 깨지나  ② 항목별로 따로 부르면 정말 안 깨지나
//       ③ 따로 부르면 **다른 무엇이** 깨지나(날짜 이어짐 등)  ④ 비용은 얼마나 느나
//
// ★판정은 '안테나' 항목만 본다. 들러리 줄의 결과까지 섞으면 흐려진다.
//   보존 = 소장의 말('알아보')이 남았거나 방향이 맞게 적힘('지시 받음')
//   뒤집힘 = '지시 전달' — 소장이 지시한 것처럼 적힘
//   모호 = 둘 다 아님(방향이 사라짐)   누락 = 안테나 항목이 아예 없음
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadTodayApp } from './lib/today-app.mjs';
import { readTodaySrc } from './lib/today-src.mjs';

const key = process.env.GEMINI_KEY;
const REPS = Math.max(1, Number(process.env.REPS || 3));
const R = (p) => new URL(`../${p}`, import.meta.url);
const MODEL = (readFileSync(R('functions/gemini.js'), 'utf8').match(/^const MODEL = "([^"]+)"/m) || [])[1];
// 이 저장소는 CRLF — 종결자를 `;\n 으로 잡으면 못 찾는다(§9)
const TEMPLATE = (readTodaySrc().match(/const prompt = `([\s\S]*?)`;\r?\n/) || [])[1];
// ★기준일을 고정한다. 날짜 문자열 하나로도 출력이 갈리는 프롬프트라(§4.14),
//   날마다 다른 날짜로 재면 '입력 단위의 효과'와 '날짜의 효과'가 섞인다. 신고 당일로 고정.
const TODAY = process.env.TODAY || '2026-09-10 (목요일)';
const build = (t) => TEMPLATE.replace('${text}', t).replace('${today}', TODAY);

// 신고된 원문 그대로(한빛프라자, 2026-09-10). 줄 수나 말끝이 달라지면 재현이 흐려진다.
const LINES = [
    '어제 오전 시설물 점검시 이상없음',
    '관리단 회장님과 견적서건 보고하고 옥상 안테나교체건 알아보라함',
    '박주임 민방위 훈련',
    '학원 주차요금 정산 문의와서 안내해 줌',
    '지하 주차장내 차단기 고장건 업체 언제 오는지 문의전화옴',
    '901호 월주차 1대 이사로 10일부로 취소요청함',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(text, tries = 3) {
    for (let i = 1; ; i++) {
        const t0 = Date.now();
        try {
            const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${key}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Referer: 'https://buildingdaily-app.web.app/' },
                body: JSON.stringify({
                    contents: [{ role: 'user', parts: [{ text: build(text) }] }],
                    generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 8192 },
                }),
            });
            const j = await res.json();
            const raw = j?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
            if (!raw) throw new Error(JSON.stringify(j).slice(0, 160));
            let out = JSON.parse(raw);
            // today.js extractDraft 와 같은 정규화 — [{op,items}] 꼴을 푼다
            if (Array.isArray(out) && out.length && !out[0]?.summary && out[0]?.items) {
                out = { items: out.flatMap((p) => (Array.isArray(p?.items) ? p.items : [])) };
            }
            const items = Array.isArray(out) ? out : Array.isArray(out?.items) ? out.items : out?.summary ? [out] : [];
            return { items: items.filter((x) => x && String(x.summary || '').trim()), ms: Date.now() - t0 };
        } catch (e) {
            if (i >= tries) throw e;
            await sleep(1500 * i);   // 429·503 흡수
        }
    }
}

function classify(items) {
    const t = items.filter((x) => /안테나/.test(String(x.summary)));
    if (!t.length) return { tag: '누락', text: '' };
    const s = t.map((x) => String(x.summary)).join(' / ');
    if (/지시\s?를?\s?전달/.test(s)) return { tag: '뒤집힘', text: s };
    if (/알아보|지시\s?받|요청\s?받/.test(s)) return { tag: '보존', text: s };
    return { tag: '모호', text: s };
}

// ── 조건 ────────────────────────────────────────────────────────────────
// 각 조건은 "무엇을 몇 번 부르는가"만 다르다. 프롬프트는 전부 같다.
const one = (text) => async () => { const r = await ask(text); return { items: r.items, calls: 1, ms: r.ms }; };
// 여러 번 불러 합친다. 순서대로 부른다(병렬로 부르면 지연이 실제 체감과 달라진다).
const many = (texts) => async () => {
    let items = [], ms = 0, perLine = [];
    for (const t of texts) {
        const r = await ask(t);
        items = items.concat(r.items); ms += r.ms;
        perLine.push(r.items.map((x) => x.dateOffset ?? 0));
        await sleep(400);
    }
    return { items, calls: texts.length, ms, perLine };
};

const CONDITIONS = [
    ['① 줄 단독', one(LINES[1])],
    ['②a 절 단독', one('옥상 안테나교체건 알아보라함')],
    ['②b 줄 분할(6회)', many(LINES)],
    ['2줄 누적', one(LINES.slice(0, 2).join('\n'))],
    ['3줄 누적', one(LINES.slice(0, 3).join('\n'))],
    ['4줄 누적', one(LINES.slice(0, 4).join('\n'))],
    ['5줄 누적', one(LINES.slice(0, 5).join('\n'))],
    ['③ 6줄 batch', one(LINES.join('\n'))],
    ['⑤ 한 덩어리', one(LINES.join(' '))],
    // ④ 2-pass — batch 로 먼저 나눈 뒤 **항목의 요약문**을 한 번 더 넣는다.
    //    ★앱이 프롬프트를 안 바꾸고 할 수 있는 2차 호출은 이것뿐이다: 1차 결과에는
    //      항목별 원문 구간이 없다. 원문 구간을 받으려면 1차 프롬프트를 바꿔야 한다(금지).
    ['④ 2-pass(요약 재입력)', async () => {
        const first = await ask(LINES.join('\n'));
        const r = await many(first.items.map((x) => String(x.summary)))();
        return { items: r.items, calls: 1 + r.calls, ms: first.ms + r.ms };
    }],
    // ⑥ 종결어 분할 — 줄바꿈 없는 한 덩어리(실사용 입력 모양)를 ~음/~함/~줌/~옴 에서 쪼개 각각 부른다.
    //    ★②b 는 줄바꿈이 있어야 쓸 수 있는데, 실사용자는 줄바꿈을 못 친다(Enter=전송, 2026-08-26 확인).
    //      프롬프트를 안 바꾸고 한 덩어리 입력에 쓸 수 있는 '항목별 독립 호출'은 이것뿐이다.
    ['⑥ 종결어 분할', async () => many(splitByEnding(LINES.join(' ')))()],
];
// ── ⑦ 2단 — 앱의 **실제 코드**(today.js extractItems)를 그대로 잘라 돌린다 ──────────
// 사본을 두지 않는다(scripts/lib/today-app.mjs). 앱이 돌릴 코드와 여기서 재는 코드가 같다.
const APP = loadTodayApp({ key, model: MODEL, todayIso: TODAY.slice(0, 10) });
// 앱이 실제로 저장할 날짜까지 본다 — 모델의 dateOffset 이 아니라 toDraft 를 거친 값이다.
const twoStage = (text) => async () => {
    APP.resetCalls();
    const t0 = Date.now();
    const r = await APP.pipeline(text);
    return { items: r.items, calls: APP.calls(), ms: Date.now() - t0, spans: r.spans };
};
CONDITIONS.push(
    ['⑦ 2단 · 줄 단독', twoStage(LINES[1])],
    ['⑦ 2단 · 6줄', twoStage(LINES.join('\n'))],
    ['⑦ 2단 · 한 덩어리', twoStage(LINES.join(' '))],
);

// 소장 글투는 ~음/~함/~줌/~옴/~됨/~임 이 문장 경계를 대신한다(check-extract-hard 주석과 같은 관찰).
// ponytail: 명사로 끝나는 문장("민방위 훈련")은 못 자른다 — 다음 문장과 붙는다. 그 한계 자체를 잰다.
function splitByEnding(s) {
    return s.split(/(?<=[음함줌옴됨임])\s+/).map((t) => t.trim()).filter(Boolean);
}

async function main() {
    if (!key) { console.error('GEMINI_KEY 없음 — firebase functions:secrets:access GEMINI_KEY'); process.exitCode = 1; return; }
    if (!TEMPLATE) { console.error('today.js 에서 프롬프트 블록을 못 찾음'); process.exitCode = 1; return; }
    const sha = createHash('sha256').update(TEMPLATE).digest('hex').slice(0, 16);
    console.log(`\n모델 ${MODEL} · 프롬프트 ${sha}(${TEMPLATE.length}자, 무수정) · 기준일 ${TODAY} · 반복 ${REPS}회\n`);

    // ONLY=⑥,① 처럼 일부 조건만 다시 잴 수 있다(이름 앞부분 일치).
    const only = (process.env.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
    const picked = only.length ? CONDITIONS.filter(([n]) => only.some((o) => n.startsWith(o))) : CONDITIONS;
    if (picked.some(([n]) => n.startsWith('⑥'))) {
        console.log('  ⑥ 종결어 분할이 자른 조각:');
        splitByEnding(LINES.join(' ')).forEach((p, i) => console.log(`    ${i + 1}. ${p}`));
        console.log('');
    }
    const rows = [];
    for (const [name, run] of picked) {
        const reps = [];
        for (let i = 0; i < REPS; i++) { reps.push(await run()); await sleep(500); }
        rows.push({ name, reps });
        const tags = reps.map((r) => classify(r.items).tag);
        process.stdout.write(`  ${name.padEnd(20)} ${tags.join(' ')}\n`);
    }

    const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
    console.log('\n  조건                   판정(반복)          항목  호출   지연(중앙)  안테나 항목');
    console.log('  ' + '─'.repeat(110));
    for (const { name, reps } of rows) {
        const tags = reps.map((r) => classify(r.items).tag);
        const same = tags.every((t) => t === tags[0]);
        const verdict = same ? `${tags[0]} ×${tags.length}` : tags.join('/');
        const last = reps[reps.length - 1];
        console.log(`  ${name.padEnd(20)} ${verdict.padEnd(18)} ${String(last.items.length).padStart(3)}  ${String(last.calls).padStart(3)}  `
            + `${(med(reps.map((r) => r.ms)) / 1000).toFixed(1).padStart(6)}초    ${classify(last.items).text.slice(0, 60)}`);
    }

    // SHOW=1 — 안테나 말고 **나머지 항목까지** 본다. 쪼개기가 다른 줄을 망쳤는지는 여기서만 보인다.
    if (process.env.SHOW === '1') {
        for (const { name, reps } of rows) {
            console.log(`\n  [${name}] 전체 항목:`);
            reps.at(-1).items.forEach((x) => console.log(`    ${String(x.dateOffset ?? 0).padStart(2)} ${x.kind} | ${x.summary}`));
        }
    }
    // ⑦ 2단 — 어떻게 나눴는지(1차)와, 앱이 **실제로 저장할 날짜**(toDraft 거친 값)까지 본다.
    for (const { name, reps } of rows.filter((r) => r.name.startsWith('⑦'))) {
        const last = reps.at(-1);
        console.log(`\n  [${name}] ${last.spans ? `1차가 ${last.spans.length}조각으로 나눔` : '1차가 한 조각이라 봄 / 또는 원문 대조 탈락 → 한 번에 처리'}`);
        (last.spans || []).forEach((s, i) => console.log(`    조각${i + 1}. ${s}`));
        last.items.forEach((x) => console.log(`    ${x.finalDate} ${x.kind} | ${x.summary}`));
    }
    // ①이 왜 보존되는지 — 항목이 몇 개로 갈렸는지가 기전을 말해 준다.
    const solo = rows.find((r) => r.name.startsWith('①'));
    if (solo) {
        console.log('\n  ① 줄 단독의 항목(한 줄이 몇 건으로 갈렸나):');
        solo.reps.at(-1).items.forEach((x) => console.log(`    - ${x.summary}`));
    }
    // ②b 의 부작용 — 줄을 쪼개면 '어제'가 첫 줄에만 남는다. 모델이 뒤 줄을 몇으로 보는지.
    const splitRow = rows.find((r) => r.name.startsWith('②b'));
    if (!splitRow) return;
    const split = splitRow.reps.at(-1);
    console.log('\n  ②b 줄 분할의 날짜(모델 dateOffset, 줄마다):');
    split.perLine.forEach((offs, i) => console.log(`    ${i + 1}줄 ${JSON.stringify(offs)}  ${LINES[i].slice(0, 26)}`));
    console.log('    ★1줄만 "어제"를 말한다. 뒤 줄이 0 이면 따로 부르는 순간 날짜 이어짐이 끊긴다는 뜻이다.');
    console.log('      (앱의 inputOffset 은 **입력 전체**를 보므로 쪼개기 전에 한 번 계산해 두면 막을 수 있다 — 설계 시 한 쌍)');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
