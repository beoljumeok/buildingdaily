// AI 재시도 예산 실측 — 서버의 재시도 사슬이 클라이언트 상한 안에 들어오는가.
// 실행: GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/measure-ai-retry.mjs
//
// 왜: functions/gemini.js 는 실패하면 모델을 바꿔 다시 시도한다(lite 2회 → high 2회, 사이 600ms).
//     그런데 클라이언트(today.js)는 10초에 무조건 끊는다. 아무것도 이 예산을 맞춰 주지 않는다.
//     서버가 갈아타서 건진 분류를 클라이언트가 버리면 재시도가 통째로 헛일이고 돈만 나간다.
//
// 무엇을: ① 성공 호출 지연 ② 실패 호출 지연 을 실측하고, 그 둘로 사슬의 최악값을 조립한다.
//
// ponytail: 503(과부하)은 불러올 수 없다 — 남의 서버 사정이다. 대신 '실패 응답이 돌아오는
//   왕복 시간'을 없는 모델(404)로 잰다. 503도 생성을 안 하고 즉시 거절이라 왕복 구조가 같다.
//   ★이건 근사다. 그렇게 적어 둔다 — 추측을 실측처럼 보고하지 않기 위해.
import { readFileSync } from 'node:fs';

const KEY = process.env.GEMINI_KEY;
if (!KEY) {
    console.error('GEMINI_KEY 없음. 실행: GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/measure-ai-retry.mjs');
    process.exit(1);
}
const REFERER = 'https://buildingdaily-app.web.app/';   // 키 referrer 제한(§4.11)
const N = 5;

// 서버가 실제로 쓰는 모델 핀과 대기값을 소스에서 읽는다(사본 관리 안 함)
const fnSrc = readFileSync('functions/gemini.js', 'utf8');
const pick = (re, d) => (fnSrc.match(re) || [])[1] || d;
const MODEL = pick(/const MODEL = "([^"]+)"/);
const MODEL_HIGH = pick(/const MODEL_HIGH = "([^"]+)"/);
const RETRY_WAIT = Number(pick(/setTimeout\(r, (\d+)\)/, '600'));

// today.js 의 진짜 프롬프트 — 길이가 지연에 영향을 준다. CRLF 라 \r? 필수(§8-9)
const todaySrc = readFileSync('public/js/features/today.js', 'utf8');
const m = todaySrc.match(/const prompt = `([\s\S]*?)`;\r?\n/);
if (!m) { console.error('today.js 프롬프트 블록을 못 찾음'); process.exit(1); }
const PROMPT = m[1].replace('${text}', '어제 501호 누수 신고 받고 배관 잠갔고 오늘 승강기 점검 업체 불렀어');

const clientCeil = Number((readFileSync('public/js/features/today.js', 'utf8')
    .match(/EXTRACT_TIMEOUT_MS\s*=\s*(\d+)/) || [])[1] || 0);

async function call(model) {
    const t = Date.now();
    const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${KEY}`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Referer: REFERER },
            body: JSON.stringify({
                contents: [{ parts: [{ text: PROMPT }] }],
                generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 8192 },
            }),
        });
    await res.text();                     // 본문까지 읽어야 진짜 왕복이다
    return { ms: Date.now() - t, status: res.status };
}

const stat = (a) => {
    const s = [...a].sort((x, y) => x - y);
    return { min: s[0], med: s[Math.floor(s.length / 2)], max: s[s.length - 1] };
};

console.log('\n══════ AI 재시도 예산 실측 ══════\n');
console.log(`  기본 모델 ${MODEL} · 상위 ${MODEL_HIGH} · 재시도 대기 ${RETRY_WAIT}ms · 클라이언트 상한 ${clientCeil}ms\n`);

const out = {};
for (const [label, model] of [['성공 · lite', MODEL], ['성공 · high', MODEL_HIGH], ['실패 · 없는 모델(404)', 'gemini-does-not-exist']]) {
    const times = []; let status = 0;
    for (let i = 0; i < N; i++) { const r = await call(model); times.push(r.ms); status = r.status; }
    out[label] = stat(times);
    const s = out[label];
    console.log(`  ${label.padEnd(24)} HTTP ${status}   최소 ${String(s.min).padStart(5)}  중앙 ${String(s.med).padStart(5)}  최대 ${String(s.max).padStart(5)} ms`);
}

const errMed = out['실패 · 없는 모델(404)'].med;
const errMax = out['실패 · 없는 모델(404)'].max;
const okMed = out['성공 · lite'].med;
const highMed = out['성공 · high'].med;

// 서버 사슬(functions/gemini.js): callOnce(lite)=2회+1대기 → 교차 callOnce(high)=2회+1대기
const chain = (e, last) => 3 * e + 2 * RETRY_WAIT + last;
console.log('\n[사슬 조립 · 서버가 503 을 만났을 때]');
console.log('  lite 실패 → 대기 → lite 실패 → high 실패 → 대기 → high (마지막)\n');
for (const [label, last, note] of [
    ['최선: 마지막에 살아남(중앙값)', highMed, '← 이때 건진 분류를 버리면 헛일'],
    ['최악: 마지막도 실패(중앙값)', errMed, '  어차피 강등'],
    ['최악: 마지막도 실패(최대값)', errMax, '  어차피 강등'],
]) {
    const total = chain(label.includes('최대') ? errMax : errMed, last);
    const fits = total <= clientCeil;
    console.log(`  ${label.padEnd(30)} ${String(total).padStart(6)}ms  ${fits ? '✔ 상한 안' : '✘ 상한 초과'}  ${note}`);
}

console.log('\n[콜드스타트까지 겹치면]');
console.log('  ★위 값은 함수 컨테이너가 이미 떠 있을 때다. 유휴 뒤 첫 호출이면');
console.log('    scripts/measure-speed.mjs 로 잰 Gen2 콜드스타트(실측 약 3.0~3.4초)가 앞에 더 붙는다.\n');
console.log('  ※ 503 은 불러올 수 없어 404 왕복으로 근사했다. 실제 503 은 이보다 느릴 수 있다(근사값).');
