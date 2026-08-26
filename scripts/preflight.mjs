// 시연·미팅 전 점검 — 실행:
//   GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/preflight.mjs
//
// 왜: "중요한 순간에 모델이 일하지 않거나 응답이 늦어 무한 로딩되는 것"과
//     "내가 보지 못한 사이에 문제가 터지는 것" — 대표가 말한 두 가지 걱정.
//     앞의 것은 코드로 막았고(천장·탈출구), 뒤의 것은 **미리 눌러 보는 수밖에 없다.**
//     나가기 10분 전에 이거 한 줄이면 지금 상태를 안다.
//
// 특징: 실패해도 끝까지 돈다. 하나 죽었다고 나머지를 못 보면 점검이 아니다.
//
// ponytail: 감시 서버를 두지 않았다. 1인 운영이고 시연은 예정된 일정이라
//   '나가기 전에 한 번'이 실제로 필요한 전부다.
//   ceiling: 무인 감시가 필요해지면(현장이 많아진 뒤) backfillWeather 처럼
//   스케줄 함수로 옮기고 실패 시 카톡으로 알리는 게 다음 단계다.
import { readFileSync } from 'node:fs';

const KEY = process.env.GEMINI_KEY;
const FN = 'https://us-central1-buildingdaily-app.cloudfunctions.net';
const REFERER = 'https://buildingdaily-app.web.app/';
const SITE = process.env.SITE || 'https://buildingdaily.co.kr';

const rows = [];
const t0 = Date.now();
const add = (ok, name, detail) => { rows.push({ ok, name, detail }); console.log(`  ${ok ? '✔' : '✘'} ${name.padEnd(30)} ${detail}`); };

const timed = async (fn, ms = 30000) => {
    const t = Date.now();
    try {
        const v = await Promise.race([fn(),
            new Promise((_, r) => setTimeout(() => r(new Error('시간초과')), ms))]);
        return { ms: Date.now() - t, v };
    } catch (e) { return { ms: Date.now() - t, err: e.message }; }
};

console.log('\n══════ 시연 전 점검 ══════\n');

// ── 1. 앱이 떠 있나 ───────────────────────────────────────────────────
console.log('[앱]');
{
    const r = await timed(async () => {
        const res = await fetch(SITE, { redirect: 'follow' });
        return { status: res.status, html: (await res.text()).length };
    }, 20000);
    add(!r.err && r.v.status === 200, '웹사이트',
        r.err ? `실패 — ${r.err}` : `HTTP ${r.v.status} · ${r.ms}ms · ${Math.round(r.v.html / 1024)}KB`);
}

// ── 2. 함수가 깨어 있나 (콜드스타트를 여기서 태워 둔다) ────────────────
console.log('\n[클라우드 함수]  ※여기서 깨워 두면 시연 때 콜드스타트를 안 맞는다');
for (const [name, url, opts] of [
    ['ping', `${FN}/ping`, {}],
    ['listDemoSites (로그인화면)', `${FN}/listDemoSites`, {}],
]) {
    const r = await timed(async () => (await fetch(url, opts)).status, 30000);
    const slow = r.ms > 3000;
    add(!r.err, name, r.err ? `실패 — ${r.err}` : `HTTP ${r.v} · ${r.ms}ms${slow ? '  ← 느림(콜드스타트였을 수 있음)' : ''}`);
}

// ── 3. 모델이 일하나 ──────────────────────────────────────────────────
console.log('\n[AI 모델]  ※실제로 한 번씩 시켜 본다');
if (!KEY) {
    add(false, '모델 점검', 'GEMINI_KEY 없음 — firebase functions:secrets:access GEMINI_KEY 로 넣고 다시 실행');
} else {
    const fnSrc = readFileSync('functions/gemini.js', 'utf8');
    const MODELS = [
        ['기본(오늘 적기·분류)', (fnSrc.match(/const MODEL = "([^"]+)"/) || [])[1]],
        ['상위(공문·회의안건)', (fnSrc.match(/const MODEL_HIGH = "([^"]+)"/) || [])[1]],
    ];
    for (const [role, model] of MODELS) {
        const r = await timed(async () => {
            const res = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${KEY}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Referer: REFERER },
                    body: JSON.stringify({
                        contents: [{ parts: [{ text: '한 단어로만 답해라: 오늘 날씨' }] }],
                        generationConfig: { temperature: 0, maxOutputTokens: 2048 },
                    }),
                });
            const j = await res.json();
            if (!res.ok) throw new Error(`${res.status} ${((j.error || {}).message || '').slice(0, 50)}`);
            return true;
        }, 60000);
        // 느린 것도 실패로 친다 — 시연에서 15초 기다리는 건 안 멈춘 것이지 괜찮은 게 아니다
        const tooSlow = r.ms > 15000;
        add(!r.err && !tooSlow, `${role} ${model}`,
            r.err ? `✘ ${r.err}` : `${r.ms}ms${tooSlow ? '  ← 너무 느리다. 시연 중 이 등급은 피할 것' : ''}`);
    }
}

// ── 4. 코드가 무한 로딩을 못 내게 돼 있나 (배포본 아님 — 지금 소스 기준) ──
console.log('\n[코드 안전망]  ※로컬 소스 기준. 배포 전이라면 아직 사용자에겐 적용 전이다');
const dat = readFileSync('public/js/utils/date.js', 'utf8');
const body = dat.slice(dat.indexOf('async function fetchWithTimeout'));
add(!/clearTimeout/.test(body.slice(0, body.indexOf('} catch'))),
    '요청 상한이 본문까지', '성공 경로에서 타이머를 안 끈다');
const dom = readFileSync('public/js/utils/dom.js', 'utf8');
add(/armStuckExit/.test(dom) && /loadingEscape/.test(readFileSync('public/index.html', 'utf8')),
    '화면 잠김 탈출구', '12초 뒤 닫기 버튼');

// ── 요약 ──────────────────────────────────────────────────────────────
const bad = rows.filter((r) => !r.ok);
console.log('\n' + '─'.repeat(60));
console.log(`  ${rows.length - bad.length}/${rows.length} 정상 · ${Math.round((Date.now() - t0) / 1000)}초 소요`);
if (bad.length) {
    console.log('\n  ⚠ 확인 필요:');
    for (const b of bad) console.log(`     · ${b.name} — ${b.detail}`);
    console.log('\n  모델이 느리거나 죽었으면: 그 등급을 쓰는 기능(공문 다듬기·회의 안건)은 시연에서 빼거나');
    console.log('  미리 만들어 둔 결과를 보여줄 것. 오늘 적기·기록·결재는 AI 없이도 돈다.');
} else {
    console.log('\n  전부 정상. 함수도 깨워 뒀다.');
}
console.log();
process.exit(bad.length ? 1 : 0);
