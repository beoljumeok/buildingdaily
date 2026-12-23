// 무한 로딩 재발 방지 — 실행: node scripts/check-ai-timeout.mjs   (로컬 서버 5599 필요)
//
// 2026-08-26 실사용 신고 3건이 전부 '무한 로딩'이었다:
//   ① 오늘 적기  ② 공문 기안 AI 변환  ③ 분쟁 도우미
// 원인은 fetchWithTimeout 이 응답 '헤더'가 오는 순간 타이머를 껐다는 것.
// fetch 는 헤더까지만 기다렸다 풀리고 본문은 그 뒤에 온다 — 즉 res.json() 구간엔
// 상한이 없었다. today.js 가 10초를 넘겨줘도 현실에선 무한이었다.
//
// 이 검사는 코드를 읽지 않는다. 헤더만 보내고 본문을 영영 안 끝내는 서버를 실제로 세워 놓고
// 상한 안에 끊기는지를 본다. 안 끊기면 그때가 바로 미팅에서 난 그 상황이다.
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { readTodaySrc } from './lib/today-src.mjs';

const STALL_PORT = 5601;
const fail = [];
const ok = (c, m) => { console.log((c ? '  OK   ' : '  FAIL ') + m); if (!c) fail.push(m); };

console.log('\n══════ AI 무한 로딩 재발 검사 ══════\n');

// 헤더만 200 으로 보내고 본문을 끝내지 않는 서버 = 멎은 Cloud Function 흉내
const stall = createServer((req, res) => {
    res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
    });
    res.write('{"te');          // 본문 일부만 흘리고
    // 끝내지 않는다 — res.end() 를 부르지 않는다
});
await new Promise((r) => stall.listen(STALL_PORT, r));

const browser = await chromium.launch({ channel: 'msedge' });
const page = await (await browser.newContext()).newPage();
await page.goto('http://localhost:5599', { waitUntil: 'domcontentloaded' });

// ── ① 본문이 안 끝나도 상한 안에 끊기는가 (핵심) ──────────────────────
const r = await page.evaluate(async (url) => {
    const { fetchWithTimeout } = await import('/js/utils/date.js');
    const t = Date.now();
    try {
        const res = await fetchWithTimeout(url, {}, 2000);
        await res.json();                       // ← 예전엔 여기서 영원히 멈췄다
        return { ms: Date.now() - t, outcome: 'resolved' };
    } catch (e) {
        return { ms: Date.now() - t, outcome: 'rejected', msg: String(e.message || e).slice(0, 60) };
    }
}, `http://localhost:${STALL_PORT}/`);

ok(r.outcome === 'rejected', `본문이 안 끝나도 끊긴다 (${r.outcome} · ${r.ms}ms · ${r.msg || ''})`);
ok(r.ms < 4000, `상한 2초를 지킨다 — 실측 ${r.ms}ms (예전 동작이면 여기서 안 돌아온다)`);

// ── ② 정상 응답은 그대로 통과하는가 (과잉 차단 아님) ──────────────────
const good = await page.evaluate(async () => {
    const { fetchWithTimeout } = await import('/js/utils/date.js');
    const res = await fetchWithTimeout('/js/utils/date.js', {}, 5000);
    return (await res.text()).length;
});
ok(good > 100, `정상 응답은 멀쩡히 읽힌다 (${good}바이트)`);

// ── ③ withTimeout — fetch 아닌 대기(getIdToken)도 막히는가 ────────────
const wt = await page.evaluate(async () => {
    const { withTimeout } = await import('/js/utils/date.js');
    const t = Date.now();
    try { await withTimeout(new Promise(() => {}), 800, '지연'); return { ms: Date.now() - t, ok: false }; }
    catch { return { ms: Date.now() - t, ok: true }; }
});
ok(wt.ok && wt.ms < 2500, `영영 안 끝나는 프라미스도 상한에 끊긴다 (${wt.ms}ms)`);

await browser.close();
stall.close();

// ── ④ 세 신고 경로에 실제로 천장이 걸려 있는가 (소스 확인) ────────────
const read = (p) => readFileSync(p, 'utf8');
const today = readTodaySrc();
const gem = read('public/js/api/gemini.js');
const dis = read('public/js/features/dispute.js');
const dat = read('public/js/utils/date.js');

// ★호출 모양을 하나로 박지 않는다. 2단 추출(2026-09-11)이 들어오면서 extractDraft 가
//   timeoutMs 를 받게 됐다 — 기본값이 EXTRACT_TIMEOUT_MS 이고 호출이 그 값을 넘기면
//   상한은 그대로인데, 문자열 하나만 보면 동작이 같은데도 빨개진다(check-today-autocommit 과 같은 규칙).
// ★단 찾는 범위를 extractDraft 본문으로 좁힌다. 파일 전체에서 찾으면 **옆집 호출**이 대신 맞아
//   추출 호출이 상한을 잃어도 초록이다 — 이 검사를 쓸 때 머테이션으로 실제로 그러했다
//   (splitSpans 의 geminiText 가 대신 맞았다). 검사기도 신뢰 경계다(운영 가이드 §8-4).
const exNode = parse(today, { ecmaVersion: 2022, sourceType: 'module' }).body
    .find((n) => n.type === 'FunctionDeclaration' && n.id?.name === 'extractDraft');
const exSrc = exNode ? today.slice(exNode.start, exNode.end) : '';
const 상한적용 = /geminiText\([^)]*EXTRACT_TIMEOUT_MS/s.test(exSrc)
    // [,)] — 뒤에 기준일(base)이 붙어도 timeoutMs 기본값이 상한이라는 사실은 같다(2026-10-02 카톡 정리)
    || (/^async function extractDraft\(text, timeoutMs = EXTRACT_TIMEOUT_MS[,)]/.test(exSrc)
        && /geminiText\([^)]*timeoutMs/s.test(exSrc));
ok(/EXTRACT_TIMEOUT_MS\s*=\s*10000/.test(today) && 상한적용,
    '① 오늘 적기 — 추출에 10초 상한을 실제로 넘긴다');

// 2단 추출이 있으면 1차(경계 나누기)도 그 예산 **안**이어야 한다. 1차가 예산을 다 먹으면
// 2차가 바닥값만 받아 전체가 10초를 넘는다 — 상한이 있다는 말이 거짓이 된다.
const split = Number((today.match(/SPLIT_TIMEOUT_MS\s*=\s*(\d+)/) || [])[1] || 0);
if (split) ok(split < 10000, `① 1차 경계 나누기 상한 ${split}ms 가 추출 예산(10000ms) 안이다`);
ok(/withTimeout\(\s*user\.getIdToken\(\)/.test(gem),
    '② 공문 AI — 토큰 발급에도 상한이 있다');
ok(/fetchWithTimeout\(FN_URL[\s\S]{0,400}?CHAT_TIMEOUT_MS/.test(dis) && /CHAT_TIMEOUT_MS\s*=\s*\d+/.test(dis),
    '③ 분쟁 도우미 — 맨 fetch 가 아니라 상한이 걸린 호출이다');
ok(!/\bawait fetch\(FN_URL/.test(dis), '③ 분쟁 도우미에 상한 없는 fetch 가 남아 있지 않다');

// ★핵심 회귀 방지: 성공 경로에서 타이머를 끄면 다시 '헤더까지만' 상한이 된다.
const body = dat.slice(dat.indexOf('async function fetchWithTimeout'));
const successPart = body.slice(0, body.indexOf('} catch'));
ok(!/clearTimeout/.test(successPart),
    'fetchWithTimeout 성공 경로에서 타이머를 끄지 않는다 ← 이걸 되돌리면 무한 로딩이 부활한다');

console.log(fail.length ? `\n  ✗ ${fail.length}건 실패\n` : '\n  ✓ 전부 통과\n');
process.exit(fail.length ? 1 : 0);
