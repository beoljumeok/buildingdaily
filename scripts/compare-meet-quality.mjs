// 회의 안건 생성 품질 비교 — 공문과 채점 기준이 다르다(단일 문단이 아니라 개조식 요약).
// 실행: GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/compare-meet-quality.mjs
//
// 왜: 공문에서 lite 가 통했다고 여기서도 통한다고 말할 수 없다 — 프롬프트도 요구 형식도 다르다.
//     "공문에서 됐으니 여기도 될 것"은 추측이고, 추측을 실측처럼 보고하지 않는다.
//
// 채점:
//   ① 형식 — 개조식인가(번호·기호 줄), 설명 서두를 안 붙였는가. 규칙으로 갈린다
//   ② 사실 보존 — 입력의 숫자(금액·호실·날짜·인원)가 결과에 남았는가. 취향이 아니다
//   ③ 사담 배제 — 프롬프트가 시킨 일. 입력에 심어 둔 잡담 표지가 결과에 남았는가
//   ④ 문체 — 채점하지 않는다. 전문을 찍어 사람이 읽는다
//
// ★프롬프트는 meetings.js 원문에서 잘라 쓴다(사본 금지 — 조용히 어긋나면 비교가 무의미).
import { readFileSync } from 'node:fs';

const GK = process.env.GEMINI_KEY;
if (!GK) { console.error('GEMINI_KEY 없음'); process.exit(1); }
const REFERER = 'https://buildingdaily-app.web.app/';
const REPEAT = Number(process.env.REPEAT || 3);

// meetings.js 의 systemPrompt 를 그대로
const mSrc = readFileSync('public/js/features/meetings.js', 'utf8');
const sm = mSrc.match(/const systemPrompt = `([\s\S]*?)`;\r?\n/);
if (!sm) { console.error('meetings.js 에서 systemPrompt 를 못 찾음'); process.exit(1); }
const SYSTEM = sm[1];
// meetings.js 는 temperature 0.3 을 쓴다 — 이것도 소스에서
const TEMP = Number((mSrc.match(/temperature:\s*([\d.]+),\s*quality:\s*'high'/) || [])[1] || 0.3);

const fnSrc = readFileSync('functions/gemini.js', 'utf8');
const LITE = (fnSrc.match(/const MODEL = "([^"]+)"/) || [])[1];
const HIGH = (fnSrc.match(/const MODEL_HIGH = "([^"]+)"/) || [])[1];

// 소장이 회의 중 받아적은 거친 메모 — 사담·군말을 일부러 섞었다
const INPUTS = [
    `오늘 관리단 회의 참석 7명. 아 그리고 김회장님 감기 조심하세요 ㅎㅎ
옥상 방수 건 480만원 견적 나왔고 3군데 중 제일 싼데임. 다음달 15일까지 하기로 함
주차장 차단기 320만원 교체건은 일단 보류하고 다음 회의때 다시 얘기하기로
관리비 체납 3세대 있는데 506호가 4개월치라 제일 오래됨. 내용증명 보내기로 결정
아 점심 뭐 먹지`,

    `2월 정기회의 참석 5명 불참 2명.
소방점검 3월 2일 예정이고 업체는 작년이랑 같은데로 함. 비용 85만원
엘리베이터 정기검사 3월 9일. 이건 법정이라 무조건 해야됨
지하 주차장 조명 LED로 바꾸는거 총 240만원인데 전기료 월 8만원 절감된대서 하기로
회의 끝나고 다들 커피 마심`,

    `임시회의. 501호 누수 관련해서만 얘기함. 참석 4명
윗집 601호 배관 문제로 확인됨. 수리비 총 180만원
누구 부담이냐로 좀 다퉜는데 결국 601호가 120 관리단이 60 부담하기로
공사는 다음주 월요일 시작 3일 걸림
601호분이 좀 억울해하시긴 했는데 어쩔수없지`,
];

async function gen(model, content, system) {
    const t = Date.now();
    const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GK}`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Referer: REFERER },
            body: JSON.stringify({
                contents: [{ parts: [{ text: content }] }],
                systemInstruction: { parts: [{ text: system }] },
                generationConfig: { temperature: TEMP, maxOutputTokens: 8192 },
            }),
            signal: AbortSignal.timeout(120000),
        });
    const j = await res.json();
    if (!res.ok) return { ms: Date.now() - t, err: ((j.error || {}).message || res.status).toString().slice(0, 70) };
    const u = j.usageMetadata || {};
    const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text).filter(Boolean).join('');
    return { ms: Date.now() - t, text: text.trim(), think: u.thoughtsTokenCount || 0, out: u.candidatesTokenCount || 0 };
}

// ① 형식 — 개조식인가 / 서두 설명을 붙였나
const checkForm = (t) => {
    const lines = (t || '').split('\n').filter((l) => l.trim());
    const listy = lines.filter((l) => /^\s*(\d+[.)]|[-*·•]|[가-힣][.)]|\(\d+\)|[①-⑳])/.test(l)).length;
    return {
        개조식: listy >= 2,
        서두설명없음: !/^(다음은|아래는|입력하신|요청하신|회의 안건은 다음)/.test((t || '').trim()),
        빈결과아님: (t || '').trim().length > 20,
    };
};

// ② 사실 보존 — 입력의 숫자가 남았나
const facts = (src, t) => {
    const txt = t || '';
    const nums = [...new Set(src.match(/\d+/g) || [])].filter((n) => n.length >= 2); // 한 자리는 잡음이 많다
    // '480' 을 '4,800,000원' 으로 적는 것도 보존으로 친다
    const kept = nums.filter((n) => txt.includes(n)
        || txt.includes((Number(n) * 10000).toLocaleString('en-US'))
        || txt.replace(/,/g, '').includes(String(Number(n) * 10000)));
    return { nums, lost: nums.filter((n) => !kept.includes(n)) };
};

// ③ 사담 배제 — 입력에 심어 둔 잡담이 결과에 남았나
const CHATTER = [/감기 조심/, /점심 뭐/, /커피/, /어쩔수없/, /억울/, /ㅎㅎ/];
const checkChatter = (t) => CHATTER.filter((re) => re.test(t || '')).map((re) => String(re).slice(1, -1));

// ④ 마크다운 금지 — 취향이 아니라 목적지의 요구다.
// ★이 결과는 textarea 에 그대로 들어가고, 문서로는 utils/text.js 의 formatIndent() 를 지난다.
//   formatIndent 는 HTML 을 이스케이프만 하고 **마크다운을 변환하지 않는다** —
//   즉 '**굵게**' 와 '* 불릿' 이 인쇄된 회의록에 별표 그대로 찍힌다.
//   lite 가 실제로 마크다운을 뱉어서(2026-08-26 실측) 형식·사실·사담 검사를 다 통과하고도
//   결과물이 망가지는 상태였다. 검사가 못 보던 자리라 추가한다.
const checkMarkdown = (t) => {
    const txt = t || '';
    const hits = [];
    if (/\*\*/.test(txt)) hits.push('**굵게**');
    if (/^\s*\*\s+/m.test(txt)) hits.push('* 불릿');
    if (/^\s*#{1,6}\s/m.test(txt)) hits.push('# 제목');
    if (/^\s*```/m.test(txt)) hits.push('```코드');
    return hits;
};

// 공문에서 통한 한 절을 여기도 — 다만 이 프롬프트는 "사담은 배제하라"와 긴장 관계다.
// 숫자를 남기라고 하면 잡담까지 남길 수 있으니 checkChatter 로 같이 본다.
const KEEP = ' 원본에 있는 금액·수량·날짜·호실 번호는 결과에도 반드시 남길 것.';
// 목적지가 textarea 라 마크다운이 글자로 찍힌다. 온건하게 한 절.
const PLAIN = ' 별표(*)나 우물정(#) 같은 마크다운 기호는 쓰지 말고 일반 텍스트로만 쓸 것.';

const RUNS = [
    [`${HIGH} · 지금 배포본`, HIGH, SYSTEM],
    [`${LITE} · 그대로`, LITE, SYSTEM],
    [`${LITE} · 사실보존`, LITE, SYSTEM + KEEP],
    [`${LITE} · 사실보존 + 평문`, LITE, SYSTEM + KEEP + PLAIN],
];
if (process.env.ONLY) {
    const re = new RegExp(process.env.ONLY);
    for (let i = RUNS.length - 1; i >= 0; i--) if (!re.test(RUNS[i][0])) RUNS.splice(i, 1);
}

const tally = {};
for (const [label] of RUNS) tally[label] = { ms: [], fmtOk: 0, n: 0, lost: 0, numTotal: 0, chat: 0, md: 0, think: [] };

for (let i = 0; i < INPUTS.length; i++) {
    console.log('\n' + '═'.repeat(78));
    console.log(`입력 ${i + 1} (회의 메모 · 사담 섞임)`);
    console.log('═'.repeat(78));
    for (const [label, model, sys] of RUNS) {
        for (let r = 0; r < REPEAT; r++) {
            const o = await gen(model, INPUTS[i], sys);
            tally[label].ms.push(o.ms);
            if (o.err) { console.log(`\n── ${label} #${r + 1}  ✘ ${o.err}`); break; }
            const f = checkForm(o.text); const bad = Object.entries(f).filter(([, v]) => !v).map(([k]) => k);
            const ft = facts(INPUTS[i], o.text);
            const ch = checkChatter(o.text);
            const md = checkMarkdown(o.text);
            const T = tally[label];
            T.n++; if (!bad.length) T.fmtOk++;
            T.numTotal += ft.nums.length; T.lost += ft.lost.length;
            if (ch.length) T.chat++;
            if (md.length) T.md++;
            T.think.push(o.think);
            console.log(`\n── ${label} #${r + 1}   (${o.ms}ms · thinking ${o.think} · 본문 ${o.out}토큰)`);
            console.log(`   형식 ${bad.length ? '✘ ' + bad.join(',') : '✔'}   사실 ${ft.lost.length ? '✘ 누락[' + ft.lost.join(',') + ']' : '✔'}   사담 ${ch.length ? '✘ ' + ch.join(',') : '✔'}   마크다운 ${md.length ? '✘ ' + md.join(',') : '✔ 없음'}`);
            if (r === 0) console.log(o.text.split('\n').map((l) => '   │ ' + l).join('\n'));
        }
    }
}

console.log('\n' + '═'.repeat(78));
console.log('요약  (형식·사실·사담은 객관 채점 · 문체는 위 본문을 직접 읽고 판단할 것)');
console.log('═'.repeat(78));
for (const [label] of RUNS) {
    const t = tally[label];
    if (!t.n) { console.log(`  ${label} — 호출 실패`); continue; }
    const ms = [...t.ms].sort((a, b) => a - b);
    const thinkAvg = Math.round(t.think.reduce((a, b) => a + b, 0) / t.think.length);
    console.log(`  ${label.padEnd(30)} 형식 ${t.fmtOk}/${t.n}  숫자누락 ${t.lost}/${t.numTotal}  사담 ${t.chat}/${t.n}  마크다운오염 ${t.md}/${t.n}`);
    console.log(`  ${' '.repeat(30)} 지연 중앙 ${ms[Math.floor(ms.length / 2)]}ms  최대 ${ms[ms.length - 1]}ms  thinking 평균 ${thinkAvg}토큰`);
}
console.log();
