// AI 분류 정확도 실측 — 일지/민원 판정(kind)을 실제 저장 위치와 대조한다
//
//   GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/measure-ai-accuracy.mjs
//   옵션: --logs=120  (일지 표본 수, 기본 120 / 0이면 전수)
//
// 왜 이 방식인가:
//   원래 재려던 지표("AI 초안을 소장이 수정 없이 저장한 비율")는 소급 산출이 불가능하다.
//   초안 편집은 세션 메모리에서만 일어나고 최종본만 저장되며, AI 저장분 자체가 아직
//   적다 — 그 전 기록은 '오늘 적기'(today.js) 도입 이전이라
//   AI가 개입한 적이 없다. 그래서 방향을 뒤집었다:
//   이미 쌓인 실제 기록을 지금 모델에 넣고, **실제 저장된 위치를 정답으로** 채점한다.
//
// ★한계(수치를 인용할 때 반드시 같이 적을 것)
//   1) 입력이 실사용자가 '말한' 문장이 아니라 폼에 쓴 개조식 문장이다. 실제 챗 입력과
//      형태가 다르므로 이 수치는 '문장 분류 능력'이지 '현장 사용 정확도'가 아니다.
//   2) location/category는 정답 데이터가 없어 못 잰다. 여기서 재는 건 kind 하나다.
//   3) 민원 표본은 이미 민원으로 접수된 건이라 표현이 민원 쪽으로 치우쳐 있을 수 있다.
//
// ponytail: check-extract-live.mjs의 프롬프트 추출·호출 방식을 그대로 따른다(사본 금지 원칙).
//   표본추출은 고정 시드 없이 상위 N개를 날짜순으로 — 무작위 표본이 필요해지면 그때 시드 추가.
import { readFileSync } from 'node:fs';

const key = process.env.GEMINI_KEY;
if (!key) {
    console.error('GEMINI_KEY 없음\n  GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/measure-ai-accuracy.mjs');
    process.exit(1);
}
const LOG_N = Number((process.argv.find(a => a.startsWith('--logs=')) || '--logs=120').split('=')[1]);

// ── 프롬프트·모델은 원문에서 직접 (사본 두면 조용히 어긋난다) ──
const SRC = new URL('../public/js/features/today.js', import.meta.url);
const GEM = new URL('../functions/gemini.js', import.meta.url);
const MODEL = (readFileSync(GEM, 'utf8').match(/^const MODEL = "([^"]+)"/m) || [])[1];
if (!MODEL) { console.error('functions/gemini.js에서 MODEL 핀을 못 읽음'); process.exit(1); }
const src = readFileSync(SRC, 'utf8');
const m = src.match(/const prompt = `([\s\S]*?)`;\r?\n/);   // CRLF 저장소 — \r? 필수(§8-9)
if (!m) { console.error('today.js에서 프롬프트 블록을 못 찾음'); process.exit(1); }
const TEMPLATE = m[1];
const REFERER = 'https://buildingdaily-app.web.app/';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function ask(text, tries = 3) {
    const body = {
        contents: [{ role: 'user', parts: [{ text: TEMPLATE.replace('${text}', text) }] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 8192 },
    };
    for (let i = 1; ; i++) {
        try {
            const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${key}`,
                { method: 'POST', headers: { 'Content-Type': 'application/json', Referer: REFERER }, body: JSON.stringify(body) });
            const j = await res.json();
            const out = j?.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || '';
            if (!out) throw new Error(JSON.stringify(j).slice(0, 160));
            return JSON.parse(out);
        } catch (e) {
            if (i >= tries) throw e;
            await sleep(4000 * i);
        }
    }
}

// 응답에서 kind만 뽑는다. 배열 래핑 등 변형은 today.js 정규화와 같은 최소치로 흡수.
function kindOf(p) {
    let items = [];
    if (Array.isArray(p)) items = p[0]?.items ? p.flatMap(x => x.items || []) : p;
    else items = Array.isArray(p?.items) ? p.items : [];
    if (!items.length) return null;                       // op:save/edit/delete 등 — 분류 아님
    return items.some(x => x?.kind === '민원') ? '민원' : '일지';
}

// ── 실데이터 ──
// ponytail: gcloud를 Node에서 직접 부르면 윈도우 .cmd라 shell:true가 필요하다 — 호출부에서
//   토큰을 넘기게 해 의존을 하나 줄인다.  GCP_TOKEN=$(gcloud auth print-access-token)
const TOKEN = process.env.GCP_TOKEN;
if (!TOKEN) { console.error('GCP_TOKEN 없음 — GCP_TOKEN=$(gcloud auth print-access-token) 를 같이 넘기세요'); process.exit(1); }
async function fetchAll(coll) {
    const docs = []; let page = null;
    for (;;) {
        let u = `https://firestore.googleapis.com/v1/projects/buildingdaily-app/databases/(default)/documents/apartments/sample-site-1/${coll}?pageSize=300`;
        if (page) u += '&pageToken=' + page;
        const d = await (await fetch(u, { headers: { Authorization: 'Bearer ' + TOKEN } })).json();
        docs.push(...(d.documents || [])); page = d.nextPageToken;
        if (!page) return docs;
    }
}
const sv = (f, k) => f?.[k]?.stringValue || '';

const logDocs = await fetchAll('workLogs');
const compDocs = await fetchAll('complaints');

// 일지: 줄 단위. 손으로 쓴 줄머리('- ')는 떼고, 빈 줄·너무 짧은 줄은 뺀다.
let logLines = [];
for (const d of logDocs) {
    const f = d.fields || {};
    for (const raw of sv(f, 'content').split('\n')) {
        const line = raw.trim().replace(/^[-—•·]\s*/, '');
        if (line.length >= 6) logLines.push({ text: line, truth: '일지', date: sv(f, 'date') });
    }
}
// 민원: 한 건에 여러 항목이 뭉친 실데이터가 있어 줄 단위로 쪼갠다(worklog.js와 같은 기준)
let comps = [];
for (const d of compDocs) {
    const f = d.fields || {};
    const raw = (sv(f, 'content') || sv(f, 'title')).trim();
    for (const line of raw.split('\n').map(s => s.trim().replace(/^[-—•·]\s*/, '')).filter(s => s.length >= 6)) {
        comps.push({ text: line, truth: '민원', date: sv(f, 'date') });
    }
}
logLines.sort((a, b) => a.date.localeCompare(b.date));
comps.sort((a, b) => a.date.localeCompare(b.date));

// 민원은 적으니 전수, 일지는 표본(균등 간격으로 골라 특정 시기 쏠림 방지)
const pick = (arr, n) => (!n || n >= arr.length) ? arr
    : Array.from({ length: n }, (_, i) => arr[Math.floor(i * arr.length / n)]);
const SET = [...pick(logLines, LOG_N), ...comps];

console.log(`모델 ${MODEL} / 표본 ${SET.length}건 (일지 ${Math.min(LOG_N || logLines.length, logLines.length)} · 민원 ${comps.length})`);
console.log(`전체 모집단: 일지 ${logLines.length}줄 · 민원 ${comps.length}줄  [${logLines[0]?.date} ~ ${logLines.at(-1)?.date}]\n`);

// 동시 5개 — 무료 티어 RPM에 걸리지 않을 정도로만
const results = [];
const CONC = 5;
for (let i = 0; i < SET.length; i += CONC) {
    const chunk = SET.slice(i, i + CONC);
    const got = await Promise.all(chunk.map(async c => {
        try { return { ...c, got: kindOf(await ask(c.text)) }; }
        catch (e) { return { ...c, got: null, err: String(e).slice(0, 60) }; }
    }));
    results.push(...got);
    process.stdout.write(`\r  진행 ${results.length}/${SET.length}`);
}
console.log('\n');

// ── 집계 ──
const scored = results.filter(r => r.got);          // 분류를 아예 안 낸 건 별도로 센다
const noKind = results.length - scored.length;
const hit = scored.filter(r => r.got === r.truth).length;
const byTruth = t => {
    const s = scored.filter(r => r.truth === t);
    return { n: s.length, ok: s.filter(r => r.got === t).length };
};
const L = byTruth('일지'), C = byTruth('민원');
const pct = (a, b) => b ? (a / b * 100).toFixed(1) + '%' : '-';

console.log('=== AI 분류 정확도 (일지 vs 민원) ===');
console.log(`  전체         ${hit}/${scored.length}  ${pct(hit, scored.length)}`);
console.log(`  일지 정확도   ${L.ok}/${L.n}  ${pct(L.ok, L.n)}`);
console.log(`  민원 재현율   ${C.ok}/${C.n}  ${pct(C.ok, C.n)}   ← 놓치면 미해결 민원이 추적 안 됨`);
if (noKind) console.log(`  분류 미산출   ${noKind}건 (op:save/edit 등으로 응답 — 정확도 계산에서 제외)`);

const wrong = scored.filter(r => r.got !== r.truth);
if (wrong.length) {
    console.log(`\n=== 틀린 ${wrong.length}건 ===`);
    for (const w of wrong.slice(0, 20)) console.log(`  [정답 ${w.truth} → ${w.got}] ${w.date}  ${w.text.slice(0, 62)}`);
    if (wrong.length > 20) console.log(`  … 외 ${wrong.length - 20}건`);
}
const errs = results.filter(r => r.err);
if (errs.length) console.log(`\n호출 실패 ${errs.length}건: ${errs[0].err}`);
