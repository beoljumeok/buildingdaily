// 본사 에이전트의 '문제 예측'·'사업장 분석' 화면 검사 — public/js/features/agentReports.js · hq.js (2026-12-25)
//   node scripts/check-hq-reports.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-hq-reports.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//   node scripts/check-hq-reports.mjs --shot 폴더   화면을 PNG 로도 남긴다(인쇄본은 PDF)
// 실제 앱(Edge)을 데모 본사로 띄운다. 문제 예측 답은 진짜 계산(functions/weekly.js)으로 만들고, 분석 답은 실제 포털에서 받은 모양의 예시다.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const { buildForecast, forecastOrder } = createRequire(import.meta.url)('../functions/weekly.js');
const arg = (name) => { const i = process.argv.indexOf(name); return i < 0 ? '' : process.argv[i + 1]; };
const MUTS = [
    ['예시 기록을 안 보냄', 'hq.js', 'fetchHqForecast(state.hqDemo ?', 'fetchHqForecast(false ?', ['R1']],
    ['지어낸 숫자를 그대로 실음', 'weeklySummary.js', '.some(d => !allowed.has(d))) continue;', '.some(d => !allowed.has(d))) { /* 통과 */ }', ['R2', 'R5']],
    ['AI 줄을 차례대로 붙임(번호 무시)', 'agentReports.js', '.map(l => [l.refs[0].key, l.text])', '.map((l, i) => [i, l.text])', ['R2']],
    ['AI 가 실패하면 결과도 지움', 'hq.js', 'job.summary = { error: true }; }', 'job.result = null; }', ['R3']],
    ['도는 중에 또 누를 수 있음', 'hq.js', 'if (!agentOn() || agent[agent.tool]?.busy) return;', 'if (!agentOn()) return;', ['R4']],
    ['★건물 이름을 글자가 아니라 태그로', 'agentReports.js', "<dd>${v || '기재 없음'}</dd></div>`)}</dl>${b.dongs", "<dd>${html.raw(v || '기재 없음')}</dd></div>`)}</dl>${b.dongs", ['R5']],
    ['★인쇄본에서 건물 이름을 태그로', 'agentReports.js', "<dd>${v || '기재 없음'}</dd></div>`)}</dl>\n", "<dd>${html.raw(v || '기재 없음')}</dd></div>`)}</dl>\n", ['R5']],
    ['빈 값을 0 으로 보임', 'agentReports.js', "b.lifts ? `${b.lifts}대` : ''", '`${b.lifts}대`', ['R5']],
    ['못 받은 칸을 빈칸으로(종이)', 'agentReports.js', "if (m.error) return missing('map', '주변 상권', m.error);", 'if (m.error) return html``;', ['R6']],
    ['못 받은 칸을 빈칸으로(화면)', 'agentReports.js', "if (m.error) return refused('주변 상권', m.error);", 'if (m.error) return html``;', ['R6']],
    ['★일부만 센 달이 있는데 늘었다고 함', 'agentReports.js', 'sure = !gap && !t.cut', 'sure = !gap', ['R6']],
    ['★못 본 달이 있는데 거래가 없다고 잘라 말함', 'agentReports.js', "sure ? '최근 12개월간' : '조회된 자료에'", "'최근 12개월간'", ['R6']],
    ['차이가 거의 없는데 다르다고 함', 'agentReports.js', 'const FAR = 0.05;', 'const FAR = 0;', ['R6']],
    ['주변보다 적은 업종을 안 뽑음', 'agentReports.js', 'less = rows.find(x => x.b - x.a >= FAR)', 'less = rows.find(x => x.b - x.a >= 9)', ['R5']],
    ['★AI 재료에서 차이가 큰 업종이 빠짐', 'agentReports.js', '${far ? ` · 주변과 차이가 큰 업종은 ${far}` : \'\'}', '', ['R5 ★AI 재료']],
    ['AI 줄에 엉뚱한 근거 이름표', 'agentReports.js', "'주변 거래': 't'", "'주변 거래': 'b'", ['R5']],
    ['긴 요약이 답을 첫 화면 밖으로 밂', 'agentReports.js', '${D}say2 p + p{margin-top:4px}', '${D}say2 p + p{margin-top:64px}', ['R5']],
    ['차이가 큰 업종 순이 아님', 'agentReports.js', '.sort((x, y) => Math.abs(y.a - y.b) - Math.abs(x.a - x.b))', '', ['R5']],
    ['긴 요약을 인쇄에서 안 줄임', 'agentReports.js', '19 : 25, 860 / long)', '25 : 25)', ['R7']],
    ['막대를 배경색으로 그림(흑백 인쇄에서 사라짐)', 'agentReports.js', 'border-top:8px solid #BFC3CA', 'height:8px;background:#BFC3CA', ['R7']],
    ['본사 화면에 종이 문서가 같이 나옴', 'agentReports.js', '${D}in{display:none}', '', ['R7']],
    ['종이에 화면 문서가 같이 찍힘', 'agentReports.js', '${D}web{display:none}', '', ['R7']],
    ['종이에 조작 안내가 찍힘', 'agentReports.js', ',${D}scr{display:none}', '{display:none}', ['R6']],
    ['인쇄 문서에 모양이 빠짐', 'agentReports.js', '<div id="hqMarketDoc">${html.raw(DOC_CSS)}', '${html.raw(DOC_CSS)}<div id="hqMarketDoc">', ['R7']],
];

const MARKET = { address: '서울특별시 중구 태평로1가 31', today: '2026-12-25',
    building: { name: '예시빌딩 <img src=x onerror="window.__xss=1">', road: '서울특별시 중구 세종대로 110', use: '업무시설, 근린생활시설', structure: '철근콘크리트구조', up: 13, down: 5, area: 83625.55, approved: '2012-08-31', lifts: 0, parking: 95, households: 0, units: 0, dongs: 2 },
    market: { month: '202609', radius: 500, total: 3220, kinds: [['음식', 827], ['소매', 707], ['시설관리·임대', 649], ['과학·기술', 600], ['보건·의료', 113], ['수리·개인', 94], ['교육', 75], ['숙박', 56], ['부동산', 50], ['예술·스포츠', 49]].map(([name, count]) => ({ name, count })), own: { total: 41, kinds: [{ name: '음식', count: 20 }, { name: '교육', count: 21 }] } },
    trades: { dong: '태평로1가', count: 36, from: '202601', to: '202612', unknownMonths: 0, cut: false, recent: 19, before: 17, median: 405, medianOf: 34, here: 1,
        rows: [{ date: '2026-12-11', use: '제2종근린생활', kind: '집합', jibun: '31', floor: '4', area: 115.96, price: 19500, perM2: 168, share: false, here: true }, { date: '2026-07-10', use: '업무', kind: '일반', jibun: '2*', floor: '', area: 9519.39, price: 12100000, perM2: 1271, share: false, here: false },
            ...Array.from({ length: 4 }, (_, i) => ({ date: `2026-06-0${i + 1}`, use: '제2종근린생활', kind: '집합', jibun: '81' + i, floor: '3', area: 80, price: 30000, perM2: 375, share: false, here: false }))] } };

const until = (page, fn, a = null, ms = 8000) => page.waitForFunction(fn, a, { timeout: ms }).then(() => true, () => false);
const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.textContent.replace(/\s+/g, ' ') || '', sel);
const click = (page, sel) => page.evaluate((s) => document.querySelector(s).click(), sel);
const tool = (page, name) => click(page, `.hqm-lnb [data-value="${name}"]`);

async function open(browser, mut) {
    const app = await openFakeApp(browser, mut ? [mut[1], mut[2], mut[3]] : null), { page } = app;
    await page.context().addInitScript(() => { window.print = () => { window.__printed = true; }; });   // 인쇄 대화상자만 막는다(PDF 저장과 겹친다)
    await page.exposeFunction('__forecast', (demo, today) => {
        const items = (demo || []).flatMap((s) => buildForecast(today, s.logs, s.complaints).map((x) => ({ aptId: s.aptId, ...x }))).sort(forecastOrder);
        return { today, days: 90, sites: (demo || []).length, total: items.length, items, truncated: false };
    });
    await page.evaluate(async (market) => {
        window.__calls = []; window.__say = () => ({ lines: [] }); window.__market = market; window.__fail = {}; window.__hold = null;
        const before = window.fetch;
        window.fetch = async (url, opt) => {
            const fn = String((url && url.url) || url).match(/\/(hqForecast|hqMarket|geminiText)$/)?.[1];
            if (!fn) return before(url, opt);
            const body = JSON.parse(opt?.body || '{}');
            if (body.warmup) return before(url, opt);
            window.__calls.push({ fn, body });
            const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });
            if (window.__hold === fn) await new Promise((r) => { window.__release = r; });
            if (window.__fail[fn]) return json({ error: window.__fail[fn] }, 500);
            if (fn === 'geminiText') return json({ text: JSON.stringify(window.__say(body.prompt)) });
            return json(fn === 'hqMarket' ? window.__market : await window.__forecast(body.demo, new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)));
        };
        document.getElementById('toastContainer')?.remove();
        document.getElementById('mainDashboard').style.display = 'none';
        document.getElementById('hqScreen').style.display = 'flex';
        const store = await import('/js/store.js'), hq = await import('/js/features/hq.js');
        Object.assign(store.state, { hqDemo: true, currentUserRole: 'hq' });
        window.__state = store.state;
        await hq.onHqEnter();
        hq.hqNavigate({ dataset: { hqtab: 'agent' } });
    }, MARKET);
    return app;
}

async function run(browser, mut = null, shots = '') {
    const out = [], ok = (name, cond, detail) => out.push([name, !!cond, detail]);
    const app = await open(browser, mut), { page } = app;
    try {
        // ── 문제 예측 ──
        const menus = await page.evaluate(() => [...document.querySelectorAll('.hqm-lnb button span')].map((x) => x.textContent));
        await tool(page, 'forecast');
        // AI: 2번 건에 맞는 줄 하나 · 1번 건에 없는 숫자(37%)를 지어낸 줄 하나
        await page.evaluate(() => { window.__say = () => ({ lines: [{ text: '다음 달 재발 37% 예상, 배관 확인', refs: [1] }, { text: '배관공 방문 결과 확인', refs: [2] }] }); });
        await click(page, '.hqa-run');
        const got = await until(page, () => document.querySelectorAll('.hqa-forecast > li').length && document.querySelector('.hqa-hint'));
        const list = await page.evaluate(() => [...document.querySelectorAll('.hqa-forecast > li')].map((x) => x.textContent.replace(/\s+/g, ' ')));
        const sent = await page.evaluate(() => window.__calls.find((c) => c.fn === 'hqForecast')?.body.demo?.map((s) => [s.aptId, s.logs.length]));
        ok('R1 메뉴 셋(주간 취합·문제 예측·사업장 분석) · 데모 본사는 예시 8곳을 보내 계산한다', menus.join() === '주간 취합,문제 예측,사업장 분석' && sent?.length === 8 && sent.every(([, n]) => n > 5), [menus, sent]);
        ok('R1 많이 되풀이된 것부터 — 예시빌딩 4층 누수 3번 · 간격 · 날짜마다 기록과 원문 단추', list.length >= 3 && list[0].includes('예시빌딩 · 4층 누수') && list[0].includes('3회 발생') && list[0].includes('일 간격') && (list[0].match(/원문/g) || []).length === 3, list);
        ok('R2 ★지어낸 숫자(37%)가 든 AI 줄은 안 싣고, 맞는 줄은 자기 번호의 건에 붙는다', got && !list.join().includes('37') && list[1]?.includes('우선 확인배관공 방문 결과 확인') && !list[0]?.includes('우선 확인'), list.slice(0, 2));
        if (shots) await page.screenshot({ path: join(shots, 'forecast.png') });
        await click(page, '.hqa-forecast .hqa-src');
        ok("R2 '원문' 은 그 현장의 기록 상세를 연다", await until(page, () => document.getElementById('hqmDrawer')?.open) && /예시빌딩/.test(await text(page, '#hqmDrawer')), await text(page, '#hqmDrawer'));
        await page.evaluate(() => document.getElementById('hqmDrawer')?.close());

        await page.evaluate(() => { window.__fail = { geminiText: 'AI 사용량이 많습니다.' }; });
        await click(page, '.hqa-run');
        await until(page, () => /작성하지 못했습니다|재발 우려 건을/.test(document.querySelector('.hqa-wide')?.textContent || ''));
        ok('R3 AI 가 실패해도 기록은 남고, 못 만든 것은 말해 준다', await page.evaluate(() => document.querySelectorAll('.hqa-forecast > li').length >= 3 && document.querySelector('.hqa-wide').textContent.includes('작성하지 못했습니다')), await text(page, '.hqa-wide'));

        await page.evaluate(() => { window.__fail = {}; window.__hold = 'hqForecast'; window.__calls = []; });
        await click(page, '.hqa-run');
        const locked = await page.evaluate(() => document.querySelector('.hqa-run').disabled);
        await page.evaluate(async () => { const hq = await import('/js/features/hq.js'); hq.hqAgentRun(); hq.hqAgentRun(); await new Promise((r) => setTimeout(r, 50)); });
        const calls = await page.evaluate(() => window.__calls.filter((c) => c.fn === 'hqForecast').length);
        await tool(page, 'weekly');
        await page.evaluate(() => { window.__hold = null; window.__release(); });
        await page.waitForTimeout(200);
        const stay = await page.evaluate(() => !!document.querySelector('.hqa-grid') && !document.querySelector('.hqa-forecast'));
        await tool(page, 'forecast');
        ok('R4 도는 중엔 잠기고 한 번만 부른다 · 다른 메뉴로 가 있어도 그 화면을 안 덮고, 돌아오면 결과가 있다', locked && calls === 1 && stay && await until(page, () => document.querySelectorAll('.hqa-forecast > li').length >= 3), [locked, calls, stay]);
        await page.evaluate(() => { window.__fail = { hqForecast: '문제 예측을 만들지 못했습니다.' }; });
        await click(page, '.hqa-run');
        ok('R4 서버가 실패하면 까닭을 보이고 다시 누를 수 있다', await until(page, () => document.querySelector('.hqa-wide [role=alert]')?.textContent.includes('문제 예측을 만들지 못했습니다') && !document.querySelector('.hqa-run').disabled), await text(page, '.hqa-wide'));

        // ── 사업장 분석 ──
        await page.evaluate(() => { window.__fail = {}; window.__calls = []; window.__say = () => ({ lines: [{ text: '이 건물은 음식 비중이 주변보다 높음', refs: [2, 3] }, { text: '임대료 월 250만원 수준으로 추정됨', refs: [1] }, { text: '최근 6개월 거래 19건으로 앞선 17건보다 늘었음', refs: [4] }] }); });
        await tool(page, 'market');
        await click(page, '.hqa-run');
        const blank = await page.evaluate(() => window.__calls.length === 0 && document.activeElement?.dataset.hqField === 'agentAddress');
        await page.locator('.hqa-address').fill('  서울 중구 태평로1가 31 ');
        await page.locator('.hqa-address').press('Enter');
        await until(page, () => /AI 작성/.test(document.querySelector('.mkt-doc')?.textContent || ''));
        const doc = await text(page, '.mkt-web'), sentTo = await page.evaluate(() => window.__calls.find((c) => c.fn === 'hqMarket')?.body);
        ok('R5 빈칸이면 안 부르고 주소칸으로 · Enter 로도 만들고 앞뒤 빈칸을 떼어 보낸다 · 주소는 남아 있다', blank && sentTo?.address === '서울 중구 태평로1가 31' && (await page.locator('.hqa-address').inputValue()).includes('태평로1가 31'), [blank, sentTo]);
        ok('R5 네 칸과 출처 — 건물 · 상권(음식 49% · 주변 26%) · 거래(1억 9,500만원 · 통건물 1,210억원) · 임대료는 비워 둔다', ['건물 개요', '83,626㎡', '2012. 08. 31', '음식49% 20곳26% 827곳', '1억 9,500만원', '1,210억원', '건물 전체', '31 (이 건물)', '국토교통부 건축물대장', '소상공인시장진흥공단', '2026년 9월 기준', '신고 기한(30일)', '공공자료로 제공되지 않아'].every((s) => doc.includes(s)), doc);
        ok("R5 대장에 0 으로 적힌 승강기는 '0대'가 아니라 '기재 없음'", doc.includes('승강기기재 없음') && !doc.includes('0대기재') && !/승강기0대/.test(doc), doc.slice(0, 400));
        const says = await page.evaluate(() => [...document.querySelectorAll('.mkt-line')].map((x) => [x.querySelector('img').getAttribute('src').match(/(\w+)\.webp/)[1], x.textContent]));
        const lastPrompt = () => page.evaluate(() => window.__calls.filter((c) => c.fn === 'geminiText' && c.body.prompt).at(-1)?.body.prompt || '');
        const given = await lastPrompt();   // 많은 업종만 주면 이 건물에 적은 업종이 빠져 AI 가 '주변과 유사'라고 쓴다(12-25 실측)
        ok('R5 ★AI 재료에도 화면 결론과 같은 두 업종 — 유독 많은 것과 적은 것', given.includes('주변과 차이가 큰 업종은 교육(이 건물 51%, 주변 2%), 소매(이 건물 0%, 주변 22%)'), given.slice(-700));
        const lines = await page.evaluate(() => [...document.querySelectorAll('.mkt-say2 p')].map((x) => x.textContent));
        ok('R5 화면의 AI 줄마다 근거 자료 이름표', lines.join('|') === '이 건물은 음식 비중이 주변보다 높음상가정보|최근 6개월 거래 19건으로 앞선 17건보다 늘었음실거래가', lines);
        ok('R5 ★AI 줄은 근거에 있는 숫자만 — 지어낸 임대료 250만원은 빠지고 두 줄이 근거에 맞는 그림(지도·악수)과 함께', !doc.includes('250만원') && says.length === 2 && says[0][0] === 'map' && says[0][1].includes('음식 비중이 주변보다 높음') && says[1][0] === 'deal' && says[1][1].includes('19건으로 앞선 17건보다'), says);
        // 결론은 자료에서 바로 — 이 건물에 가장 많은 쪽(교육 51% · 주변 2%)과 가장 적은 쪽(소매 0% · 주변 22%) 하나씩
        const top = await page.evaluate(() => ({ say: [...document.querySelectorAll('.mkt-web h4')].map((x) => x.textContent), chart: [...document.querySelectorAll('.mkt-chart li')].map((x) => [x.querySelector('h5').textContent, ...[...x.querySelectorAll('b')].map((b) => b.textContent)]), bars: [...document.querySelectorAll('.mkt-chart i')].map((i) => Math.round(i.getBoundingClientRect().width)), all: [...document.querySelectorAll('.mkt-web tbody td:first-child')].map((x) => x.textContent), open: document.querySelectorAll('.mkt-web details[open]').length }));
        ok('R5 ★맨 위 답 — 유독 많은 업종과 적은 업종 하나씩, 거래는 늘었는지 줄었는지 · 나머지 업종은 접어 둔다', top.say.join('|') === '주변보다 교육 비중이 높고, 소매 비중이 낮습니다.상가정보|최근 6개월 거래가 2건 늘었습니다.실거래가' && top.chart.join('|') === '교육,51%,2%|소매,0%,22%' && top.bars.length === 3 && top.bars[0] > 200 && top.bars[0] > top.bars[2] && top.all.length === 10 && top.open === 0, top);
        const kinds = await page.evaluate(() => [...document.querySelectorAll('.mkt-bars li')].map((x) => [x.firstElementChild.textContent, ...[...x.querySelectorAll('i')].map((i) => parseFloat(i.style.getPropertyValue('--v')))]));   // 종이 문서는 화면에서 숨어 있어 폭 대신 비율(--v)로
        ok('R5 업종은 이 건물과 주변의 차이가 큰 것부터 · 종이에선 가장 큰 비율(교육 51%)의 막대가 가장 길다', top.all.slice(0, 3).join() === '교육,음식,소매' && kinds.length === 10 && kinds[0][0] === '교육' && kinds[1][0] === '음식' && kinds.every((k) => k[1] <= kinds[0][1] && k[2] <= kinds[0][1]) && kinds[0][1] === 1, kinds);
        ok('R5 ★건물 이름의 태그는 글자로', doc.includes('<img src=x') && !(await page.evaluate(() => window.__xss)), await page.evaluate(() => window.__xss));
        if (shots) await page.screenshot({ path: join(shots, 'market.png'), fullPage: false });

        const faces = (p) => p.evaluate(() => ['.mkt-web', '.mkt-in'].map((s) => getComputedStyle(document.querySelector(s)).display).join());   // 화면 문서 · 종이 문서 중 하나만 보인다
        const screen = await faces(page);
        const [paper] = await Promise.all([page.waitForEvent('popup', { timeout: 8000 }), page.click('.hqa-doc-tools button')]);   // 사람이 누르는 그 단추 → 실제 인쇄 창
        await paper.waitForSelector('.mkt-doc');
        const printed = await until(paper, () => window.__printed === true);
        const sheets = async (p, file) => ((await p.pdf({ format: 'A4', margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' }, printBackground: true, ...(shots ? { path: join(shots, file) } : {}) })).toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
        await paper.emulateMedia({ media: 'print' });
        const look = await paper.evaluate(() => { const css = (s) => getComputedStyle(document.querySelector(s)); return { card: css('.mkt-card').borderTopWidth, wide: Math.round(document.querySelector('.mkt-in .mkt-own i').getBoundingClientRect().width), bar: css('.mkt-bar.mkt-own i').borderTopWidth + css('.mkt-bar.mkt-own i').borderTopColor, near: css('.mkt-bar:not(.mkt-own) i').borderTopWidth, emo: css('.mkt-emo').display, font: css('.mkt-doc').fontFamily, faces: [...document.fonts].some((f) => /Pretendard/.test(f.family)), imgs: [...document.images].every((i) => i.naturalWidth), buttons: document.querySelectorAll('button').length, sheet: document.querySelector('.mkt-doc').innerText.replace(/\s+/g, ' ') }; });
        const paperFace = await faces(paper);
        const pages = await sheets(paper, 'market.pdf');
        ok('R7 인쇄 창(앱 모양이 없는 문서)에서도 카드·글꼴·그림이 그대로 · 막대는 배경색이 아니라 테두리(흑백 인쇄에서 남는다) · 단추 없음 · 화면 문서와 종이 문서는 하나씩만 보인다 · ★A4 한 장', look.card === '1px' && look.bar === '11pxrgb(91, 71, 224)' && look.near === '11px' && look.wide > 100 && look.emo === 'block' && screen === 'block,none' && paperFace === 'none,block' && ['건물 개요', '83,626㎡', '1,210억원', '49%', '827곳'].every((s) => look.sheet.includes(s)) && look.font.includes('Pretendard Variable') && look.faces && look.imgs && look.buttons === 0 && printed && pages === 1, { ...look, screen, paperFace, printed, pages });
        await paper.close();

        // 긴 요약 세 줄이어도 큰 숫자 여섯 개(업종 넷 · 거래 둘)가 1440×900 첫 화면에
        await page.evaluate(() => { window.__say = () => ({ lines: [{ text: '이 건물은 교육과 음식 업종이 대부분을 차지하고 주변은 음식과 소매와 시설관리 업종이 많은 편임', refs: [2, 3] }, { text: '최근 6개월 상업용 매매는 19건으로 직전 6개월 17건보다 늘었고 이 건물 지번의 거래는 1건 있었음', refs: [4] }, { text: '호실 단위 거래 34건의 가운데 가격은 405만원이며 최근 12개월 매매는 모두 36건임', refs: [4, 5] }] }); });
        await click(page, '.hqa-run'); await until(page, () => document.querySelectorAll('.mkt-say2 p').length === 3);
        const fold = await page.evaluate(() => [innerHeight, ...[...document.querySelectorAll('.mkt-chart b, .mkt-half b')].map((x) => Math.round(x.getBoundingClientRect().bottom))]);
        ok('R5 ★요약이 길어도(세 줄) 두 답의 큰 숫자가 스크롤 없이 첫 화면에', fold.length === 7 && fold.slice(1).every((y) => y <= fold[0]), fold);

        // 가장 긴 경우 — 건물명 30자 · 업종 10줄 · 거래 6줄이 모두 '건물 전체·지분' · 안내 두 줄 · AI 요약 50자 안팎 세 줄
        await page.evaluate((m) => {
            window.__market = { ...m, building: { ...m.building, name: '나성스퀘어프리미엄비즈니스센터예시빌딩앤드오피스동별관' }, trades: { ...m.trades, cut: true, rows: m.trades.rows.map((r) => ({ ...r, kind: '일반', share: true, use: '제2종근린생활', area: 9519, price: 12105963 })) } };
            window.__say = () => ({ lines: [{ text: '이 건물은 교육과 음식 업종이 대부분을 차지하고 주변은 음식과 소매와 시설관리 업종이 많은 편임', refs: [2, 3] }, { text: '최근 6개월 상업용 매매는 19건으로 직전 6개월 17건보다 늘었고 이 건물 지번의 거래는 1건 있었음', refs: [4] }, { text: '호실 단위 거래 34건의 가운데 가격은 405만원이며 최근 12개월 상업용 매매 건수는 모두 36건으로 집계됨', refs: [4, 5] }] });
        }, MARKET);
        await click(page, '.hqa-run');
        await until(page, () => document.querySelectorAll('.mkt-line').length === 3);
        const [long] = await Promise.all([page.waitForEvent('popup', { timeout: 8000 }), page.click('.hqa-doc-tools button')]);
        await until(long, () => window.__printed === true);
        const worst = [await long.evaluate(() => document.querySelectorAll('.mkt-line').length), await sheets(long, 'market-long.pdf')];
        ok('R7 ★가장 긴 경우(건물명 30자 · 업종 10줄 · 거래 6줄 · AI 53~61자 세 줄)도 A4 한 장', worst[0] === 3 && worst[1] === 1, worst);
        await long.close();

        await page.evaluate((m) => { window.__market = { ...m, building: { error: '이 지번의 건축물대장(표제부)이 없습니다. 지번을 확인해 주세요.' }, market: { error: '이 지번에 등록된 상가가 없어 위치를 확인할 수 없습니다. 주변 상권은 생략합니다.' }, trades: { ...m.trades, count: 0, rows: [], recent: undefined, before: undefined, median: undefined, unknownMonths: 3, here: 0 } }; window.__say = () => ({ lines: [] }); }, MARKET);
        await click(page, '.hqa-run');
        await until(page, () => /표제부\)이 없습니다/.test(document.querySelector('.mkt-doc')?.textContent || '') && !/작성 중/.test(document.querySelector('.mkt-doc').textContent));
        const part = await text(page, '.mkt-web');
        ok('R6 못 받은 칸은 까닭을 적고, 비교할 수 없는 달이 있으면 비교하지도 "없다"고 잘라 말하지도 않는다', part.includes('등록된 상가가 없어') && part.includes('3개월 있어') && part.includes('조회된 자료에 태평로1가의 상업·업무용 매매가 없습니다') && !/직전 6개월|늘었|줄었|최근 12개월간/.test(part) && !/undefined|NaN/.test(part), part);
        const [sheet] = await Promise.all([page.waitForEvent('popup', { timeout: 8000 }), page.click('.hqa-doc-tools button')]);
        await until(sheet, () => window.__printed === true); await sheet.emulateMedia({ media: 'print' });
        const onPaper = await sheet.evaluate(() => document.querySelector('.mkt-doc').innerText);
        ok("R6 못 받은 칸의 조작 안내('지번을 확인해 주세요')는 화면에만 — 종이에는 까닭만", part.includes('지번을 확인해 주세요') && onPaper.includes('표제부)이 없습니다') && onPaper.includes('등록된 상가가 없어') && !onPaper.includes('확인해 주세요'), onPaper);
        await sheet.close();
        // 일부만 센 달 · 주변과 똑같은 업종 구성 · AI 실패 — 셋을 한 번에
        await page.evaluate((m) => { window.__fail = { geminiText: 'AI 사용량이 많습니다.' }; window.__market = { ...m, market: { ...m.market, own: { total: m.market.total, kinds: m.market.kinds } }, trades: { ...m.trades, cut: true } }; }, MARKET);
        await click(page, '.hqa-run'); await until(page, () => /AI 요약은 작성하지 못했습니다/.test(document.querySelector('.mkt-web')?.textContent || ''));
        const even = await text(page, '.mkt-web');
        ok('R6 ★AI 가 실패해도 답은 남는다 · 차이가 없으면 비슷하다고 · 일부만 센 달이 있으면 늘었다고 하지 않는다', even.includes('주변과 업종 구성이 비슷합니다') && even.includes('조회된 태평로1가의 상업·업무용 매매는 36건입니다') && even.includes('일부만 집계해') && !/비중이|늘었|줄었|직전 6개월/.test(even) && !(await lastPrompt()).includes('차이가 큰 업종'), even);
        await page.evaluate(() => { window.__fail = { hqMarket: '시·도부터 적어 주세요.' }; });
        await click(page, '.hqa-run');
        ok('R6 주소를 못 찾으면 서버의 까닭을 그대로 보인다', await until(page, () => document.querySelector('.hqa-wide [role=alert]')?.textContent.includes('시·도부터')), await text(page, '.hqa-wide'));

        // ── 휴대폰 폭 ──
        await page.evaluate((m) => { window.__fail = {}; window.__market = m; }, MARKET);
        await click(page, '.hqa-run'); await until(page, () => !!document.querySelector('.mkt-doc'));
        await page.setViewportSize({ width: 390, height: 844 });
        const wide = async () => page.evaluate(() => { const c = document.querySelector('.hqm-content'); return [c.scrollWidth - c.clientWidth, document.documentElement.scrollWidth - innerWidth]; });
        const a = await wide(); if (shots) await page.screenshot({ path: join(shots, 'market-phone.png') });
        await tool(page, 'forecast'); await click(page, '.hqa-run'); await until(page, () => document.querySelectorAll('.hqa-forecast > li').length >= 3);
        const b = await wide(); if (shots) await page.screenshot({ path: join(shots, 'forecast-phone.png') });
        ok('R8 휴대폰(390)에서 옆으로 안 넘친다 · 화면 오류 없음', [...a, ...b].every((v) => v <= 1) && !app.errs.length, [a, b, app.errs]);
        if (mut && !app.hit()) ok('머테이션 글자를 못 찾음', false, mut[0]);
    } catch (e) { out.push(['실행 오류', false, e.message.slice(0, 300)]); }
    await app.close();
    return out;
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    try {
        if (!process.argv.includes('--mutate')) {
            const res = await run(browser, null, arg('--shot')), bad = res.filter(([, p]) => !p);
            for (const [name, pass, detail] of res) console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : '\n      ' + JSON.stringify(detail)?.slice(0, 900)}`);
            console.log(`\n  ${bad.length ? '★' + bad.length + '건 실패' : '전부 통과'} (${res.length}항목)`);
            process.exitCode = bad.length ? 1 : 0;
            return;
        }
        let missed = 0; const word = arg('--mutate'), muts = word && !word.startsWith('--') ? MUTS.filter((m) => m[0].includes(word)) : MUTS;   // --mutate 뒤에 낱말을 적으면 그 고장만
        for (let i = 0; i < muts.length; i += 3) await Promise.all(muts.slice(i, i + 3).map(async (m) => {   // 셋씩 — Edge 를 쓰는 검사는 넷까지가 안전
            const red = (await run(browser, m)).filter(([n, p]) => !p);
            const lost = red.some(([n]) => n.startsWith('머테이션 글자')), hit = !lost && red.some(([n]) => m[4].some((h) => n.startsWith(h)));   // '실행 오류'는 잡은 것으로 안 친다(12-25: 인쇄가 깨졌는데 전부 잡힘으로 나왔다)
            if (!hit) missed++;
            console.log(`${hit ? '잡힘' : '★놓침'}  머테이션 ${m[0]}${lost ? ' — 되돌릴 글자를 못 찾음' : ''}  →  ${red.map(([n, , d]) => n === '실행 오류' ? `실행 오류(${String(d).split('\n')[0].slice(0, 90)})` : n.slice(0, 34)).join(' / ') || '없음'}`);
        }));
        console.log(`\n  ${missed ? '★' + missed + '개 놓침' : '머테이션 전부 잡힘'} (${muts.length}개)`);
        process.exitCode = missed ? 1 : 0;
    } finally { await browser.close(); }
}
main();
