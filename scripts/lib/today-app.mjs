// 앱의 '오늘 적기' 추출 코드를 **원문 그대로 잘라** Node 에서 돌린다 — 측정·검사 공용.
//   today.js 는 firebase 를 import 하는 브라우저 모듈이라 통째로 못 불러온다. 그래서 필요한
//   함수만 원문에서 잘라 내고, 바깥 의존(geminiText · 날짜)만 바꿔 끼운다.
// ★사본을 두지 않는다(운영 가이드 §8-4). 앱이 돌릴 코드와 여기서 재는 코드가 같다.
// ★geminiText 는 프록시(functions/gemini.js)처럼 503 에 한 번 재시도한다. 교차 모델 강등과
//   하루 상한(DAILY_AI_LIMIT)은 흉내 내지 않는다 — 재는 대상이 프롬프트·경계이지 프록시가 아니다.
import { readFileSync } from 'node:fs';

const SRC_URL = new URL('../../public/js/features/today.js', import.meta.url);
const NAMES = ['extractDraft', 'splitSpans', 'verifySpans', 'lastDateWord', 'extractItems', 'textDates', 'inputOffset', 'toDraft'];
const pad2 = (n) => String(n).padStart(2, '0');

// 설비 점검 정규화(normalizeInspection)를 그 낱말표째 원문에서 잘라 온다 — 순수 코드라 바꿔 끼울 의존이 없다.
//   src 를 넘기면 그 원문으로(머테이션용).
export function loadInspection(src = readFileSync(SRC_URL, 'utf8')) {
    const m = src.match(/const STD_FACILITIES[\s\S]*?\r?\nfunction normalizeInspection\([^)]*\) \{\r?\n[\s\S]*?\r?\n\}/);
    if (!m) throw new Error('today.js 에서 normalizeInspection 을 못 찾음 — 코드 구조가 바뀌었는지 확인');
    return new Function(`${m[0]}\nreturn { normalizeInspection, lineFacility };`)();
}

// geminiText 를 넘기면 그걸 쓴다 — 네트워크 없이 폴백·원문 대조를 재는 검사용(check-extract-items).
export function loadTodayApp({ key, model, todayIso, referer = 'https://buildingdaily-app.web.app/', geminiText: fake = null, src: srcOverride = null }) {
    // src 를 넘기면 그 원문을 쓴다 — 고친 것을 되돌려 검사가 빨개지는지 보는 머테이션용.
    const src = srcOverride ?? readFileSync(SRC_URL, 'utf8');   // 이 저장소는 CRLF — 정규식에 \r? 필수(§9)
    const sliceFn = (name) => {
        const m = src.match(new RegExp(`\\n(?:async )?function ${name}\\([^)]*\\) \\{\\r?\\n[\\s\\S]*?\\r?\\n\\}`));
        if (!m) throw new Error(`today.js 에서 ${name} 을 못 찾음 — 코드 구조가 바뀌었는지 확인`);
        return m[0];
    };
    const constOf = (name) => {
        const v = Number((src.match(new RegExp(`const ${name} = (\\d+)`)) || [])[1]);
        if (!v) throw new Error(`today.js 에서 ${name} 값을 못 찾음`);
        return v;
    };

    let calls = 0;
    async function geminiText({ prompt, temperature = 0, json = false }, timeoutMs) {
        for (let attempt = 1; ; attempt++) {
            calls++;
            const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Referer: referer },
                body: JSON.stringify({
                    contents: [{ role: 'user', parts: [{ text: prompt }] }],
                    generationConfig: { temperature, ...(json ? { responseMimeType: 'application/json' } : {}), maxOutputTokens: 8192 },
                }),
                signal: AbortSignal.timeout(timeoutMs || 10000),
            });
            if (res.status === 503 && attempt < 2) { await new Promise((r) => setTimeout(r, 600)); continue; }
            const j = await res.json().catch(() => ({}));
            const out = j?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
            if (!res.ok || !out) throw new Error(`${res.status} ${JSON.stringify(j).slice(0, 120)}`);
            return out;
        }
    }

    const getTodayStr = () => todayIso;
    const diffFromToday = (s) => Math.round((new Date(s) - new Date(todayIso)) / 86400000);
    const shiftDateStr = (s, d) => {
        const [y, m, dd] = s.split('-').map(Number);
        const t = new Date(y, m - 1, dd + d);
        return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`;
    };
    // eslint-disable-next-line no-new-func
    const gt = fake ? (...a) => { calls++; return fake(...a); } : geminiText;
    const app = new Function('lineFacility', 'geminiText', 'getTodayStr', 'diffFromToday', 'shiftDateStr', 'EXTRACT_TIMEOUT_MS', 'SPLIT_TIMEOUT_MS',
        `${NAMES.map(sliceFn).join('\n')}\nreturn { ${NAMES.join(', ')} };`)(
        loadInspection(src).lineFacility, gt, getTodayStr, diffFromToday, shiftDateStr, constOf('EXTRACT_TIMEOUT_MS'), constOf('SPLIT_TIMEOUT_MS'));

    // 앱이 **실제로 저장할** 모양으로 돌려준다 — 모델의 dateOffset 이 아니라 toDraft 를 거친 날짜.
    //   판정기가 dateOffset 을 보는 검사들(extract-hard 등)이 그대로 쓸 수 있게 dateOffset 에
    //   '저장될 날짜 − 기준일'을 넣고 dateISO 는 비운다.
    const asSaved = (r, text) => ({
        op: r.op,
        items: (r.items || []).map((x) => {
            const finalDate = app.toDraft(x, text, null).date;
            return { ...x, finalDate, dateOffset: diffFromToday(finalDate), dateISO: null };
        }),
        inspection: r.inspection || [],
        spans: r.spans || null,
    });
    return {
        ...app,
        diffFromToday,
        calls: () => calls,
        resetCalls: () => { calls = 0; },
        pipeline: async (text) => asSaved(await app.extractItems(text), text),   // 2단(새 경로)
        // ★한 번에 부르는 예전 경로를 **같은 호출기·같은 10초 상한**으로 — 2단과 공정하게 견주려고.
        //   check-extract-hard 의 기본 모드는 90초 상한이라 시간 초과가 안 보인다(비교가 틀어진다).
        single: async (text) => asSaved(await app.extractDraft(text), text),
    };
}
