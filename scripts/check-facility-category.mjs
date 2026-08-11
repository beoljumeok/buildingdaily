// 설비 4분야 분류 — 실모델 검증 (2026-08-11 소장 인터뷰 반영분)
//
//   GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/check-facility-category.mjs
//
// 왜 필요한가: 6분야(승강기·소방·급배수·전기·냉난방·건축방수) → 4분야(승강기·소방설비·
//   기계설비·전기설비)로 통합하면서 프롬프트의 category 목록과 inspection enum을 함께 바꿨다.
//   §4.14 경고대로 이 프롬프트는 지시 한 절만 더해도 설비 추출이 무너지므로, 파서가 아니라
//   실제 모델 응답으로 확인해야 한다. 케이스는 소장 인터뷰에서 나온 말을 바탕으로 만든 예문이다.
//
// 프롬프트·모델 핀은 원문에서 직접 읽는다(사본 금지 — check-extract-live.mjs와 같은 방식).
import { readFileSync } from 'node:fs';

const key = process.env.GEMINI_KEY;
if (!key) {
    console.error('GEMINI_KEY 없음\n  GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/check-facility-category.mjs');
    process.exit(1);
}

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

const norm = (p) => {
    if (Array.isArray(p)) {
        if (p.length && !p[0]?.summary && (p[0]?.items || p[0]?.op)) {
            return { items: p.flatMap((x) => x.items || []), inspection: p.flatMap((x) => x.inspection || []) };
        }
        return { items: p, inspection: [] };
    }
    const items = Array.isArray(p?.items) ? p.items : [];
    const insp = [...(Array.isArray(p?.inspection) ? p.inspection : []), ...items.flatMap((x) => x.inspection || [])];
    return { items, inspection: insp };
};

// 소장 인터뷰에서 나온 말을 바탕으로 만든 예문 — cat=기대 카테고리, insp=inspection 기대(null=없어야 함)
const CASES = [
    { name: '① 등기구·복도등 → 전기설비',
      text: '4층 등기구 나감, 복도등 이상', cat: '전기설비' },
    { name: '② 기계실 인버터 → 기계설비 (에어컨 인버터여도 냉난방이라 기계설비)',
      text: '기계실 인버터 점검', cat: '기계설비' },
    { name: '③ 방화셔터 → 소방설비',
      text: '방화셔터 작동 확인', cat: '소방설비' },
    { name: '④ ★교육은 시설물 점검이 아니다 (category는 소방설비, inspection 없음)',
      text: '관리원 대상 소방설비 교육 실시', cat: '소방설비', insp: null },
    { name: '⑤ 저수조 → 기계설비',
      text: '옥상 저수조 청소 상태 확인', cat: '기계설비' },
    { name: '⑥ 집수정 → 기계설비',
      text: '지하 집수정 배수펌프 작동 점검', cat: '기계설비' },
    { name: '⑦ EPS실 → 전기설비',
      text: 'EPS실 배전반 상태 확인', cat: '전기설비' },
    { name: '⑧ 승강기는 그대로',
      text: '승강기 정기점검 업체 방문', cat: '승강기' },
];

const FACS = ['승강기', '소방설비', '기계설비', '전기설비'];
let fail = 0;
console.log(`모델 ${MODEL} / ${CASES.length}케이스\n`);

for (const c of CASES) {
    let r;
    try { r = norm(await ask(c.text)); }
    catch (e) { console.log(`  실패 ${c.name}\n       호출 오류: ${String(e).slice(0, 90)}`); fail++; continue; }

    const cats = r.items.map(x => x.category).filter(Boolean);
    const okCat = cats.includes(c.cat);
    let okInsp = true, inspMsg = '';
    if (c.insp === null) {
        okInsp = !r.inspection.length;
        if (!okInsp) inspMsg = ` / inspection이 있으면 안 되는데 ${JSON.stringify(r.inspection)}`;
    }
    // 카테고리는 4분야 밖 값이 와도 안 된다(목록에서 지운 옛 값이 살아있는지 확인)
    const stale = cats.filter(x => ['전기', '소방·안전', '급수·펌프', '냉난방·환기', '저수조'].includes(x));
    if (stale.length) inspMsg += ` / 폐기된 옛 카테고리: ${stale.join(',')}`;

    if (okCat && okInsp && !stale.length) console.log(`  ok   ${c.name}`);
    else { console.log(`  실패 ${c.name}\n       category=${JSON.stringify(cats)} 기대=${c.cat}${inspMsg}`); fail++; }
    await sleep(700);
}

console.log(fail ? `\n${fail}건 실패` : `\n전부 통과 (${CASES.length}건)`);
process.exit(fail ? 1 : 0);
