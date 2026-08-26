// 공문 다듬기 품질 비교 — 결과물을 '보여준다'. 판단은 사람이 한다.
// 실행:
//   GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) \
//   ANTHROPIC_API_KEY=... node scripts/compare-doc-quality.mjs
//
// 왜: thinking 을 끄면 11.4초 → 5.4초가 된다. 그런데 '품질이 유지되나'를
//     글자수로 판단하면 안 된다(2026-08-26 실제로 그 실수를 했다 — 글자수가 늘었다고
//     품질이 늘었다고 보고했다. 글자수는 품질이 아니다).
//
// 그래서 두 가지를 나눈다:
//   ① 객관 채점 — 프롬프트가 '반드시'라고 못박은 형식. 지켰나 안 지켰나로 갈린다.
//   ② 문체 — 채점하지 않는다. 전문을 그대로 찍어 사람이 읽게 한다.
//
// ★프롬프트는 ai.js 원문에서 잘라 쓴다. 사본을 만들면 조용히 어긋나 비교가 무의미해진다.
import { readFileSync } from 'node:fs';

const GK = process.env.GEMINI_KEY;
const AK = process.env.ANTHROPIC_API_KEY;
if (!GK) { console.error('GEMINI_KEY 없음'); process.exit(1); }

const REFERER = 'https://buildingdaily-app.web.app/';

// ── ai.js 에서 진짜 프롬프트 추출 (CRLF 대비 \r?) ──
const aiSrc = readFileSync('public/js/features/ai.js', 'utf8');
const m = aiSrc.match(/const prompt = `([\s\S]*?)`;\r?\n/);
if (!m) { console.error('ai.js 에서 프롬프트 블록을 못 찾음 — 코드 구조 변경 확인'); process.exit(1); }
const TEMPLATE = m[1];
const build = (original) => TEMPLATE.replace('${original}', original);

// 서버가 실제로 쓰는 모델 핀
const fnSrc = readFileSync('functions/gemini.js', 'utf8');
const LITE = (fnSrc.match(/const MODEL = "([^"]+)"/) || [])[1];
const HIGH = (fnSrc.match(/const MODEL_HIGH = "([^"]+)"/) || [])[1];

// 실사용에서 소장이 실제로 칠 법한 거친 입력
const INPUTS = [
    '3층 복도 형광등 여러개 깜빡여서 교체해야됨. 다음주 화요일 오전에 작업하고 그동안 통행 불편할수 있음',
    '옥상 방수 들뜬데 있어서 장마 전에 보수해야함 견적 3군데 받았고 제일 싼데가 480만원',
    '주차장 차단기 자꾸 고장나서 수리 여러번 했는데 이번엔 노후라 교체가 나을듯. 업체말로는 320',
];

const ENDING = '하고자 하오니 아래 사항을 검토 후 승인하여 주시기 바랍니다.';

async function gemini(model, original, thinkingBudget, builder = build) {
    const gc = { temperature: 0.7, maxOutputTokens: 8192 };
    if (thinkingBudget !== null) gc.thinkingConfig = { thinkingBudget };
    const t = Date.now();
    const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GK}`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Referer: REFERER },
            body: JSON.stringify({ contents: [{ parts: [{ text: builder(original) }] }], generationConfig: gc }),
            signal: AbortSignal.timeout(120000),
        });
    const j = await res.json();
    if (!res.ok) return { ms: Date.now() - t, text: '', err: (j.error || {}).message || res.status };
    const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text).filter(Boolean).join('');
    return { ms: Date.now() - t, text: text.trim() };
}

async function claude(model, original) {
    const t = Date.now();
    const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-api-key': AK,
            'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
            model, max_tokens: 2000,
            messages: [{ role: 'user', content: build(original) }],
        }),
        signal: AbortSignal.timeout(120000),
    });
    const j = await res.json();
    if (!res.ok) return { ms: Date.now() - t, text: '', err: (j.error || {}).message || res.status };
    const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    return { ms: Date.now() - t, text: text.trim() };
}

// ① 객관 채점 — 프롬프트가 '반드시'라고 한 것만
function score(text) {
    const t = (text || '').trim();
    return {
        단일문단: !/\n/.test(t),
        지정종결: t.endsWith(ENDING),
        상투시작없음: !/^위와\s*같이/.test(t),
        설명없음: !/^(다음은|아래는|결과|출력)/.test(t),
    };
}

// ★마크다운 오염 — 결과가 textarea 로 들어가고 문서에선 변환 없이 그대로 그려진다.
//   회의 안건 쪽에서 3.5-flash·lite 둘 다 '**굵게**'를 뱉는 것이 실측됐다(2026-08-26).
//   공문도 같은지 봐야 완결이다.
const checkMarkdown = (t) => {
    const x = t || ''; const h = [];
    if (/\*\*/.test(x)) h.push('**굵게**');
    if (/^\s*\*\s+/m.test(x)) h.push('* 불릿');
    if (/^\s*#{1,6}\s/m.test(x)) h.push('# 제목');
    return h;
};

// ② 사실 보존 — 이것도 취향이 아니라 객관이다.
// ★글자수로 품질을 재면 안 된다(2026-08-26 실측: thinking 끔이 320만원을 통째로 빠뜨렸는데
//   그 답이 가장 짧았다 = 글자수로는 '간결'로 보인다). 입력에 있던 숫자가 결과에 남았나로 잰다.
//   지출 승인 공문에서 금액이 빠지면 문서로서 결함이다.
function facts(original, text) {
    const t = (text || '');
    // 입력의 숫자(금액·층·요일 등)를 뽑는다
    const nums = [...new Set((original.match(/\d+/g) || []))];
    const kept = nums.filter((n) => {
        if (t.includes(n)) return true;
        // 320 → 3,200,000 / 4,800,000 처럼 자릿수를 바꿔 적는 경우도 보존으로 친다
        const asWon = (Number(n) * 10000).toLocaleString('en-US');
        return t.includes(asWon) || t.replace(/,/g, '').includes(String(Number(n) * 10000));
    });
    return { nums, kept, lost: nums.filter((n) => !kept.includes(n)) };
}

// ★지어낸 숫자 — 사실 보존의 반대 방향이다.
//   "입력 숫자가 남았나"만 보면 **없던 숫자를 만들어낸 것**은 영영 못 잡는다.
//   2026-08-26 실측: 입력이 '다음주 화요일'인데 출력이 '2024년 5월 21일(화)'였다.
//   지출 승인 공문에 없던 날짜·금액이 박히면 사실 누락보다 나쁘다.
//   ※'사실보존 한 절'이 이걸 유발할 수 있다 — 숫자를 남기라는 지시가
//     막연한 표현을 구체 숫자로 메우게 만들 수 있어서, 그 절을 넣을 때 반드시 같이 본다.
function invented(original, text) {
    const inNums = new Set((original.match(/\d+/g) || []));
    // 입력 숫자의 만원 표기(480 → 4,800,000)는 지어낸 것이 아니다
    for (const n of [...inNums]) inNums.add(String(Number(n) * 10000));
    const out = [...new Set(((text || '').replace(/,/g, '').match(/\d+/g) || []))];
    return out.filter((n) => !inNums.has(n));
}

// thinking 을 끄면 빨라지는데 숫자를 빠뜨린다(실측 2/12). 그 실패가 '숫자를 흘리는' 것뿐이라면
// 프롬프트 한 절로 막힐 수 있다 — 그러면 속도와 정확도를 둘 다 가진다. 그걸 시험하는 변형.
// ★온건한 한 절만 더한다(§4.14 의 브리틀함 경고와 같은 태도). 강한 절대어·few-shot 금지.
const KEEP_FACTS = '\n- 원본에 있는 금액·수량·날짜·업체 수는 결과에도 반드시 남길 것';
// ★위 절은 lite 에서 날짜 환각을 유발했다(2026-08-26 실측: '다음주 화요일' → '2024년 5월 21일').
//   "날짜를 남기라"는 지시가 막연한 표현을 구체 숫자로 메우게 만든 것이다.
//   고친 절: 날짜를 보존 목록에서 빼고, 지어내지 말라는 금지를 명시한다.
const KEEP_SAFE = '\n- 원본에 있는 금액·수량은 결과에도 반드시 남길 것'
    + '\n- 원본에 없는 날짜·금액·수치를 새로 지어내지 말 것. 원본이 "다음 주 화요일"처럼 막연하면 그대로 둘 것';
const withClause = (clause) => (original) =>
    TEMPLATE.replace('- 결과물만 출력 (설명 없이)', '- 결과물만 출력 (설명 없이)' + clause)
        .replace('${original}', original);
const buildKeep = withClause(KEEP_FACTS);
const buildSafe = withClause(KEEP_SAFE);

const RUNS = [
    [`${HIGH} · thinking 켬(지금 배포본)`, (s) => gemini(HIGH, s, null)],
    [`${HIGH} · thinking 끔`, (s) => gemini(HIGH, s, 0)],
    [`${HIGH} · thinking 끔 + 사실보존 한 절`, (s) => gemini(HIGH, s, 0, buildKeep)],
    [`${LITE} · 사실보존 한 절`, (s) => gemini(LITE, s, null, buildKeep)],
    [`${LITE} · 사실보존(날짜 뺌)+지어내기 금지`, (s) => gemini(LITE, s, null, buildSafe)],
    [`${LITE} · (참고)`, (s) => gemini(LITE, s, null)],
];
if (AK) RUNS.push(['claude-sonnet-5', (s) => claude('claude-sonnet-5', s)]);
else console.log('\n  ※ ANTHROPIC_API_KEY 없음 — Claude 비교는 건너뜀');

// ONLY='켬|사실보존' 처럼 주면 해당 설정만 돌린다 — 문체를 나란히 읽을 때 쓴다
if (process.env.ONLY) {
    const re = new RegExp(process.env.ONLY);
    for (let i = RUNS.length - 1; i >= 0; i--) if (!re.test(RUNS[i][0])) RUNS.splice(i, 1);
}

const REPEAT = Number(process.env.REPEAT || 3);   // 한 번은 우연일 수 있다 — 같은 입력을 여러 번
const tally = {};
for (const [label] of RUNS) tally[label] = { ms: [], pass: 0, total: 0, lost: 0, numTotal: 0, losses: [] };

for (let i = 0; i < INPUTS.length; i++) {
    console.log('\n' + '═'.repeat(78));
    console.log(`입력 ${i + 1}: ${INPUTS[i]}`);
    console.log('═'.repeat(78));
    for (const [label, fn] of RUNS) {
        for (let rep = 0; rep < REPEAT; rep++) {
            const r = await fn(INPUTS[i]);
            tally[label].ms.push(r.ms);
            if (r.err) { console.log(`\n── ${label} #${rep + 1}   ✘ ${r.err}`); break; }
            const s = score(r.text);
            const bad = Object.entries(s).filter(([, v]) => !v).map(([k]) => k);
            const f = facts(INPUTS[i], r.text);
            const md = checkMarkdown(r.text);
            const inv = invented(INPUTS[i], r.text);
            if (inv.length) { tally[label].inv = (tally[label].inv || 0) + 1; (tally[label].invList = tally[label].invList || []).push(`입력${i+1}#${rep+1}:${inv.join(',')}`); }
            if (md.length) tally[label].md = (tally[label].md || 0) + 1;
            tally[label].total++;
            if (!bad.length) tally[label].pass++;
            tally[label].numTotal += f.nums.length;
            tally[label].lost += f.lost.length;
            if (f.lost.length) tally[label].losses.push(`입력${i + 1}#${rep + 1}:${f.lost.join(',')}`);
            console.log(`\n── ${label} #${rep + 1}   (${r.ms}ms · ${r.text.length}자)`);
            console.log(`   형식 ${bad.length ? '✘ ' + bad.join(', ') : '✔'}   사실 ${f.lost.length ? '✘ 누락[' + f.lost.join(', ') + ']' : '✔'}   마크다운 ${md.length ? '✘ ' + md.join(',') : '✔'}   지어냄 ${inv.length ? '✘ ' + inv.join(',') : '✔'}`);
            console.log(`   ${r.text}`);
        }
    }
}

console.log('\n' + '═'.repeat(78));
console.log('요약  (형식은 객관 채점 · 문체는 위 본문을 직접 읽고 판단할 것)');
console.log('═'.repeat(78));
for (const [label] of RUNS) {
    const t = tally[label];
    if (!t.total) { console.log(`  ${label.padEnd(38)} — 호출 실패`); continue; }
    const ms = [...t.ms].sort((a, b) => a - b);
    console.log(`  ${label.padEnd(38)} 형식 ${t.pass}/${t.total}   숫자누락 ${t.lost}/${t.numTotal}   마크다운 ${t.md || 0}/${t.total}   지어낸숫자 ${t.inv || 0}/${t.total}   지연 중앙 ${ms[Math.floor(ms.length / 2)]}ms  최대 ${ms[ms.length - 1]}ms`);
    if (t.losses.length) console.log(`  ${' '.repeat(38)} └ 누락 ${t.losses.join('  ')}`);
    if (t.invList) console.log(`  ${' '.repeat(38)} └ 지어냄 ${t.invList.join('  ')}`);
}
console.log('\n  ★형식 점수가 같아도 문체가 같다는 뜻이 아니다. 본문을 읽을 것.\n');
