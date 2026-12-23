// 다중 입력 간섭 — 실모델 검사 (2026-09-10 신설)
// 실행: GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/check-meaning-live.mjs
//
// ─────────────────────────────────────────────────────────────────────────
// 왜 따로 만들었나
// ─────────────────────────────────────────────────────────────────────────
// 2026-09-10 신고: "알아보라함" 이 "검토 지시 전달" 로 나왔다. 지시**받은** 것을
// 지시**한** 것으로 뒤집은 것이라 문체가 아니라 **뜻**이 바뀐 오류다.
//
// ★그런데 그 줄만 따로 넣으면 지금도 제대로 나온다. 여섯 줄을 한꺼번에 넣을 때만 뭉갠다.
//   즉 이건 '문체 규칙이 모자라서' 가 아니라 **여러 기록을 한 번에 처리할 때 모델의
//   의미 재구성이 달라지는 것**이다. 절을 더 얹어 잡을 문제가 아니다(§4.14 브리틀함 —
//   실제로 이 세션에서 절을 더할 때마다 다른 절이 무너지는 것을 A/B 로 확인했다).
//
// 그래서 이 검사는 **고치는 도구가 아니라 재는 도구**다. 같은 문장을
//   ① 단독 입력  ② 다른 줄과 섞은 입력
// 두 번 넣어 **간섭의 크기 자체**를 본다. 사례가 쌓이면 그때 방향을 정한다.
//
// ─────────────────────────────────────────────────────────────────────────
// 판정 규칙 (일부러 느슨하다)
// ─────────────────────────────────────────────────────────────────────────
// · `keep`  — 원문의 이 말이 결과에 남아야 한다(뜻을 지탱하는 말)
// · `never` — 원문에 없는 이 말이 나오면 뜻이 뒤집힌 것이다
// ★단독이 통과해야만 '간섭' 이라고 부를 수 있다. 단독부터 실패하면 그건 다른 문제다.
// ★단독 실패는 exit 1(회귀), 섞임 실패는 exit 0 + 기록. **아직 못 고친 것을 빨간불로
//   두면 검사가 양치기 소년이 된다**(§2-6 결정사항). 대신 아래 표에 그대로 남긴다.
import { readFileSync } from 'node:fs';
import { readTodaySrc } from './lib/today-src.mjs';

const key = process.env.GEMINI_KEY;
if (!key) { console.error('GEMINI_KEY 없음 — firebase functions:secrets:access GEMINI_KEY'); process.exitCode = 1; }

const R = (p) => new URL(`../${p}`, import.meta.url);
const MODEL = (readFileSync(R('functions/gemini.js'), 'utf8').match(/^const MODEL = "([^"]+)"/m) || [])[1];
// 이 저장소는 CRLF — 종결자를 `;\n 으로 잡으면 못 찾는다(§9)
const TEMPLATE = readTodaySrc()
    .match(/const prompt = `([\s\S]*?)`;\r?\n/)[1];

const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const ISO = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const TODAY = `${ISO} (${'일월화수목금토'[now.getDay()]}요일)`;
// ★today.js 와 같은 자로 채운다. 안 채우면 리터럴 "${today}" 가 모델에 가서
//   프로덕션과 다른 프롬프트를 재게 된다(실제로 check-extract-hard 가 그래서 오진을 냈다).
const build = (t) => TEMPLATE.replace('${text}', t).replace('${today}', TODAY);

// 섞을 때 쓰는 들러리 줄들. 신고된 입력과 같은 꼴로 만든 다섯 줄이다 —
// 줄 수나 말끝이 달라지면 재현이 흐려진다.
const NOISE = [
    '어제 오전 시설물 점검시 이상없음',
    '박주임 민방위 훈련',
    '학원 주차요금 정산 문의와서 안내해 줌',
    '지하 주차장내 차단기 고장건 업체 언제 오는지 문의전화옴',
    '901호 월주차 1대 이사로 10일부로 취소요청함',
];

const CASES = [
    {
        id: '1호 · 지시 방향',
        line: '관리단 회장님과 견적서건 보고하고 옥상 안테나교체건 알아보라함',
        keep: ['알아보'],          // 소장이 '지시받은' 쪽임을 지탱하는 말
        never: ['지시 전달', '지시를 전달'],  // 소장이 '지시한' 것으로 뒤집는 말
        note: '지시받은 일을 지시한 일로 뒤집음',
    },
];

async function ask(text) {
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
    if (!raw) throw new Error(JSON.stringify(j).slice(0, 200));
    let out = JSON.parse(raw);
    if (Array.isArray(out)) out = out[0] || {};
    return (out.items || []).map((x) => String(x.summary || ''));
}

// 이 문장에서 나온 항목만 본다 — 들러리 줄의 결과까지 세면 판정이 흐려진다.
const judge = (sums, c) => {
    const all = sums.join(' / ');
    if (c.never.some((w) => all.includes(w))) return { ok: false, why: c.never.find((w) => all.includes(w)) };
    if (!c.keep.some((w) => all.includes(w))) return { ok: false, why: `'${c.keep[0]}' 없음` };
    return { ok: true, why: '' };
};

async function main() {
    if (!key) return;
    const rows = [];
    let regressed = 0, interference = 0;
    for (const c of CASES) {
        const alone = judge(await ask(c.line), c);
        const mixed = judge(await ask([NOISE[0], c.line, ...NOISE.slice(1)].join('\n')), c);
        rows.push({ c, alone, mixed });
        if (!alone.ok) regressed++;
        else if (!mixed.ok) interference++;
    }

    console.log('\n  사례                    단독      섞임      비고');
    console.log('  ' + '─'.repeat(66));
    for (const { c, alone, mixed } of rows) {
        const m = (r) => (r.ok ? '○      ' : `✗ ${r.why}`.slice(0, 8).padEnd(8));
        console.log(`  ${c.id.padEnd(22)} ${m(alone)}  ${m(mixed)}  ${c.note}`);
    }
    console.log('');

    if (regressed) {
        console.error(`  ✗ 단독 입력에서 ${regressed}건 실패 — 이건 간섭이 아니라 회귀다. 프롬프트를 되돌릴 것.`);
        process.exitCode = 1;
        return;
    }
    if (interference) {
        console.log(`  △ 간섭 ${interference}건 — 단독은 되는데 섞으면 뜻이 바뀐다. **아직 미해결이다.**`);
        console.log('    절을 더 얹어 잡으려 하지 말 것(다른 절이 무너진다 — 2026-09-10 A/B 실측).');
        console.log('    사례를 여기 더 모은 뒤에 방향을 정한다.');
        return;   // ★일부러 exit 0 — 못 고친 것을 빨간불로 두면 검사가 양치기 소년이 된다
    }
    console.log('  ★섞임까지 전부 통과 — 간섭이 사라졌다면 이 케이스를 check-extract-hard 로 승격할 것.');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
