/**
 * '오늘' 피드가 데이터 지연을 '업무 없음'으로 오표시하지 않는지 — 실제 렌더로 검증한다.
 *
 * 왜 문자열 검사가 아니라 렌더인가(§8-4): 소스에 플래그가 있다는 건 적용된다는 뜻이 아니다.
 * 실제로 today.js 를 브라우저에 태우고 state 를 조작해 renderTodayFeed() 를 돌린 뒤
 * #todayFeed 에 무엇이 찍혔는지를 본다.
 *
 *   node scripts/check-today-empty.mjs            정상 검사
 *   node scripts/check-today-empty.mjs --mutate   가드를 되돌린 사본으로 검사(빨개져야 정상)
 */
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'public');
const MUTATE = process.argv.includes('--mutate');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

// 머테이션: 가드를 원래의 한 줄로 되돌린 채로 서빙한다(파일은 건드리지 않는다).
const MUT_FROM = 'const [t, m] = failed ?';
const MUT_TO = 'const [t, m] = true ? [\'오늘은 챙길 일이 없어요\', \'\'] : failed ?';

const server = createServer(async (req, res) => {
    try {
        const parts = decodeURIComponent(req.url.split('?')[0]).split('/').filter((x) => x && x !== '..');
        const file = parts.length ? join(ROOT, ...parts) : join(ROOT, 'index.html');
        if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
        let body = await readFile(file);
        if (MUTATE && file.endsWith(join('features', 'todayFeed.js'))) body = Buffer.from(String(body).replace(MUT_FROM, MUT_TO));
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
    } catch { res.writeHead(404).end(); }
});

const ALL = ['complaints', 'safety', 'events', 'approvals', 'unsorted_byStatus', 'unsorted_byKind'];
const CASES = [
    { name: '① 0개 도착 · 데이터 없음        -> 없어요 금지, 불러오는 중', arrived: [], want: ['불러오는 중'], deny: ['챙길 일이 없어요'] },
    { name: '② 5/6 도착 · 데이터 없음        -> 아직 없어요 금지', arrived: ALL.slice(0, 5), want: ['불러오는 중'], deny: ['챙길 일이 없어요'] },
    { name: '③ 6/6 도착 · 데이터 없음        -> 없어요 표시', arrived: ALL, want: ['오늘은 챙길 일이 없어요'], deny: ['불러오는 중', '불러오지 못했어요'] },
    { name: '④ 0개 도착 · 민원 있음          -> 민원 섹션, 빈 문구 없음', arrived: [], complaints: 1, want: ['진행 중 민원'], deny: ['챙길 일이 없어요', '불러오는 중'] },
    { name: '⑤ 1개 실패 + 5개 도착 · 없음    -> 못 불러왔어요', arrived: ALL.slice(0, 5), failed: ['unsorted_byKind'], want: ['불러오지 못했어요'], deny: ['챙길 일이 없어요'] },
    { name: '⑥ 1개 실패 + 5개 미도착 · 없음  -> 실패가 우선', arrived: [], failed: ['complaints'], want: ['불러오지 못했어요'], deny: ['챙길 일이 없어요'] },
    { name: '⑦ 미도착 12초 경과 · 없음       -> 느려요, 그래도 없어요 금지', arrived: [], ageMs: 13000, want: ['연결이 느려요'], deny: ['챙길 일이 없어요'] },
];

async function main() {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    const browser = await chromium.launch({ channel: 'msedge' });
    const page = await browser.newPage();
    await page.goto(base + '/index.html', { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => !!document.getElementById('todayFeed'), null, { timeout: 30000 });

    let bad = 0;
    for (const c of CASES) {
        const text = await page.evaluate(async (c) => {
            const store = await import('/js/store.js');
            const today = await import('/js/features/today.js');
            const st = store.state;
            st.todayFeedState = {};
            for (const k of c.arrived) st.todayFeedState[k] = 'ok';
            for (const k of (c.failed || [])) st.todayFeedState[k] = 'fail';
            st.todayFeedAt = Date.now() - (c.ageMs || 0);
            st.todayComplaints = c.complaints
                ? [{ id: 'x1', title: '3층 누수', date: '2026-09-09', status: '처리중', createdAt: null }] : [];
            st.todaySafety = []; st.todayEvents = []; st.todayUnsorted = [];
            st.todayApprovalCount = 0; st.logsData = []; st.repeatHints = [];
            today.renderTodayFeed();
            return document.getElementById('todayFeed').textContent;
        }, c);
        const miss = (c.want || []).filter((w) => !text.includes(w));
        const hit = (c.deny || []).filter((d) => text.includes(d));
        const ok = !miss.length && !hit.length;
        if (!ok) bad++;
        console.log(`  ${ok ? 'PASS' : '★FAIL'}  ${c.name}`);
        if (!ok) console.log(`         없어야 할 게 있음: ${JSON.stringify(hit)} · 있어야 할 게 없음: ${JSON.stringify(miss)}\n         실제: ${JSON.stringify(text.trim().slice(0, 110))}`);
    }

    // ⑧ 재구독하면 도착 표식이 비워지는가 — 남아 있으면 재로그인 첫 화면이 곧바로 '없어요' 를 주장한다
    const reset = await page.evaluate(async () => {
        const store = await import('/js/store.js');
        const today = await import('/js/features/today.js');
        store.state.todayFeedState = { complaints: 'ok', safety: 'ok', events: 'ok', approvals: 'ok', unsorted_byStatus: 'ok', unsorted_byKind: 'ok' };
        try { today.initTodayListeners(); } catch { /* 로그인 전이라 구독은 실패해도 된다 — 리셋은 그 앞줄이다 */ }
        return Object.keys(store.state.todayFeedState).length;
    });
    const okReset = reset === 0;
    if (!okReset) bad++;
    console.log(`  ${okReset ? 'PASS' : '★FAIL'}  ⑧ 재구독 시 도착 표식 초기화 (남은 키 ${reset}개)`);

    console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'}${MUTATE ? '  (머테이션 모드 — 여기서 실패가 나야 검사가 살아 있는 것)' : ''}`);
    process.exitCode = MUTATE ? (bad ? 0 : 1) : (bad ? 1 : 0);
    await browser.close();
    server.close();
}
main().catch((e) => { console.error('EXCEPTION: ' + e.message); process.exitCode = 1; server.close(); });
