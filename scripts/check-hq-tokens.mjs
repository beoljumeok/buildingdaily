// 본사 웹(데모·QA 본사 · 데스크톱 1440)과 관리단 데스크톱(회장·부회장 이번 주·결재함 · 12-07)이 본사_디자인_기준.md 의 값만 쓰는지 실제 렌더로 잰다.
//   node scripts/check-hq-tokens.mjs            → 기준 밖 값이 하나라도 있으면 exitCode 1
//   node scripts/check-hq-tokens.mjs --mutate   → 표 칸 하나를 15px 로 바꿔 넣고 빨개지는지(검사의 검사)
// 왜: 12-04 측정에서 글자 9가지·줄간 8가지·여백 11가지가 섞여 있었다 — 소스를 읽는 검사로는 덮어쓰기 순서를 못 본다.
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const OK = {
    fs: [12, 13, 14, 16, 18, 20],          // 글자 6단계
    lh: [1.4, 1.5, 1.7],                   // 제목 · 화면 · 문서 본문
    pad: [4, 8, 12, 16, 24, 32],           // 여백
    rad: [4, 6, 8],                        // 모서리(50 이상 = 둥근 점·라디오는 제외)
    ctl: [28, 32, 36],                     // 표 안 · 기본 · 주 행동
    // 색 — 기준서 '색' 표 + 흰색. 표에 없는 색이 필요하면 기준서를 먼저 고치고 여기에 더한다(12-06 "색은 갑자기 블루?")
    color: ['#17133A', '#2E2866', '#A9A5CF', '#5B47E0', '#4A37C9', '#EFEDFD', '#3D2DB8', '#1C1C1C', '#4A4B4C', '#6B6C70', '#EAECEF', '#9B9C9E', '#F5F6F8', '#F7F7FB', '#1F8F4E', '#FFFFFF',
        '#241F55', '#3A3474', '#D5D6D8', '#F7F6FE', '#E6E3FB', '#B5B6B9'],   // 12-06 표에 더함(틀 올림·틀 구분선·입력 선·줄 올림·숫자 칩·회색 점)
};
// 주변 시장 리포트(.mkt-doc)는 화면에서 같은 표를 쓰고 둘만 더한다 — 핵심 숫자 28 · 주변 막대 회색(기준서 '주변 시장 리포트' 절 · 12-25)
OK.doc = { ...OK, fs: [...OK.fs, 28], color: [...OK.color, '#BFC3CA'] };
const CTL_SKIP = '.hqm-priority-row, .wf-card-open, textarea, input[type="checkbox"], input[type="radio"], input[type="file"]';
const MUTATE = process.argv.includes('--mutate');

async function main() {
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    const bad = [];
    let app;
    try {
        app = await openFakeApp(browser);
        const { page } = app;
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate(async () => {
            document.getElementById('toastContainer')?.remove();
            document.getElementById('mainDashboard').style.display = 'none';
            document.getElementById('hqScreen').style.display = 'flex';
            const store = await import('/js/store.js'); const hq = await import('/js/features/hq.js');
            window.__hq = hq; store.state.hqDemo = true; store.state.currentUserRole = 'hq'; await hq.onHqEnter();
        });
        if (MUTATE) await page.addStyleTag({ content: '#hqScreen#hqScreen#hqScreen td { font-size: 15px !important; } #hqScreen .wf-primary { background: #2563EB !important; } #mainDashboard[data-officer] .ow-ttl h1 { font-size: 15px !important; }' });
        const ok = await page.evaluate(() => document.getElementById('hqScreen').classList.contains('hq-theme-web'));
        if (!ok) bad.push('데모 본사가 웹 테마(hq-theme-web)가 아니다 — 검사 전제가 깨졌다');
        const nav = (t) => page.evaluate((t) => window.__hq.hqNavigate({ dataset: { hqtab: t } }), t);
        const wf = (op, extra = {}) => page.evaluate(async ([op, extra]) => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op, ...extra } }), [op, extra]);
        const measure = (name, rootId = 'hqScreen') => page.waitForTimeout(400).then(() => page.evaluate(([name, OK, SKIP, rootId]) => {
            const out = [], root = document.getElementById(rootId), work = root.querySelector('.hqm-workarea');
            const D = e => e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/)[0] : '');
            const near = (v, list) => list.some(x => Math.abs(v - x) < 0.6);
            const hex = (c) => { const m = c.match(/rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)/); if (!m || m[4] === '0') return null; return '#' + [1, 2, 3].map(i => (+m[i]).toString(16).padStart(2, '0')).join('').toUpperCase() + (m[4] ? ' 반투명' : ''); };
            const okC = (c, T) => { const h = hex(c); return !h || T.color.includes(h); };
            for (const e of root.querySelectorAll('*')) {
                const r = e.getBoundingClientRect(); if (!r.width || !r.height) continue;
                const cs = getComputedStyle(e); if (cs.visibility !== 'visible') continue;
                const T = e.closest('.mkt-doc') ? OK.doc : OK, fs = parseFloat(cs.fontSize);
                if (fs && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) {
                    if (!T.fs.includes(fs)) out.push(`${name} · 글자 ${fs}px · ${D(e)}`);
                    const lh = Math.round(parseFloat(cs.lineHeight) / fs * 100) / 100;
                    if (!T.lh.some(x => Math.abs(lh - x) < 0.03)) out.push(`${name} · 줄간 ${lh} · ${D(e)}`);
                }
                for (const p of ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft']) {
                    const v = parseFloat(cs[p]); if (v && !near(v, T.pad) && !(p === 'paddingTop' && v === 52 && e.matches('.sidebar, .main-content'))) out.push(`${name} · 여백 ${v}px · ${D(e)}`);   // 관리단 52 = 위 막대 밑으로 내리는 자리(여백 아님)
                }
                const hasText = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
                const cols = [hasText && ['글자', cs.color], ['바탕', cs.backgroundColor], ...['Top', 'Right', 'Bottom', 'Left'].map(k => parseFloat(cs['border' + k + 'Width']) && ['선', cs['border' + k + 'Color']]),
                    e.matches('input[type="checkbox"], input[type="radio"]') && ['체크', cs.accentColor], e instanceof SVGElement && cs.stroke !== 'none' && ['선(아이콘)', cs.stroke]];
                for (const [k, c] of cols.filter(Boolean)) if (!okC(c, T)) out.push(`${name} · 색 ${k} ${hex(c)} · ${D(e)}`);
                const br = parseFloat(cs.borderTopLeftRadius);
                if (br && br < 50 && !near(br, T.rad)) out.push(`${name} · 모서리 ${br}px · ${D(e)}`);
                if (work?.contains(e) && /^(BUTTON|INPUT|SELECT)$/.test(e.tagName) && !e.matches(SKIP) && !near(r.height, OK.ctl))
                    out.push(`${name} · 높이 ${Math.round(r.height)}px · ${D(e)} ${(e.getAttribute('aria-label') || e.textContent.trim()).slice(0, 12)}`);
            }
            return [...new Set(out)];
        }, [name, OK, CTL_SKIP, rootId]));
        bad.push(...await measure('종합 현황'));
        await nav('messages'); await page.waitForSelector('#workflowDialog .wf-list tbody tr', { timeout: 8000 });
        bad.push(...await measure('업무지시 목록'));
        await wf('detail', { id: 'demo-task-pipe' }); await page.waitForSelector('#workflowDialog .wf-receipts', { timeout: 8000 });
        bad.push(...await measure('업무지시 상세'));
        await wf('compose'); await page.waitForSelector('#wfTitle', { timeout: 8000 });
        bad.push(...await measure('업무지시 작성'));
        await nav('standards'); bad.push(...await measure('회사 기준'));
        await nav('duties'); bad.push(...await measure('교육·자격 기한'));
        await wf('dutyEdit'); await page.waitForSelector('#wfDutyTitle', { timeout: 8000 });
        bad.push(...await measure('기한 등록'));
        // 에이전트의 두 보고(12-25) — 서버 대신 그 자리에서 답을 준다(문제 예측은 모양만 · 계산은 check-weekly)
        await page.evaluate(() => {
            const before = window.fetch, json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
            const item = { aptId: 'demo-1', key: '4층 누수', field: '시설', times: 3, gaps: [12, 11], open: true, closed: false, refixed: true, evidence: [{ date: '2026-12-01', text: '4층 누수 발견', source: { kind: 'logs', id: 'x', line: 0 } }] };
            window.fetch = async (u, o) => {
                const fn = String((u && u.url) || u).match(/(hqForecast|hqMarket|geminiText)$/)?.[1];
                if (fn === 'geminiText' && !JSON.parse(o?.body || '{}').warmup) return json({ text: JSON.stringify({ lines: [{ text: '배관 점검 결과 확인', refs: [1] }] }) });
                if (fn === 'hqForecast') return json({ today: '2026-12-25', days: 90, sites: 8, total: 1, items: [item], truncated: false });
                if (fn === 'hqMarket') return json({ address: '서울특별시 중구 태평로1가 31', today: '2026-12-25', building: { name: '예시', use: '업무시설', up: 5, down: 1, area: 900, approved: '2012-08-31', structure: '철근콘크리트구조', road: '', lifts: 1, parking: 3, units: 0, households: 0, dongs: 2 },
                    market: { month: '202609', radius: 500, total: 10, kinds: [{ name: '음식', count: 8 }, { name: '교육', count: 2 }], own: { total: 1, kinds: [{ name: '교육', count: 1 }] } },
                    trades: { dong: '태평로1가', count: 12, from: '202601', to: '202612', unknownMonths: 0, recent: 7, before: 5, median: 405, medianOf: 9, here: 1, rows: [{ date: '2026-12-11', use: '업무', kind: '집합', jibun: '31', floor: '4', area: 90, price: 19500, here: true }] } });
                return before(u, o);
            };
        });
        for (const [tool, name, done] of [['forecast', '문제 예측', '.hqa-hint'], ['market', '사업장 분석', '.mkt-half']]) {
            await nav('agent'); await page.click(`.hqm-lnb [data-value="${tool}"]`);
            if (tool === 'market') await page.fill('.hqa-address', '서울특별시 중구 태평로1가 31');
            await page.click('.hqa-run'); await page.waitForSelector(done, { timeout: 8000 });
            await page.evaluate(() => document.querySelectorAll('.mkt-web details').forEach((x) => { x.open = true; }));   // 접어 둔 표도 잰다
            bad.push(...await measure(name));
        }
        await nav('complaint'); bad.push(...await measure('민원 현장별'));
        await page.evaluate(() => window.__hq.openHqSite({ dataset: { aptId: 'demo-0' } }));
        await page.waitForSelector('#hqView .hqm-record-link', { timeout: 8000 });
        bad.push(...await measure('현장 상세'));
        // 관리단(회장) 데스크톱 — auth.js enterApp 의 관리단 갈래를 같은 페이지에서 흉내 낸다
        const day = n => new Date(Date.now() - n * 864e5).toLocaleDateString('sv-SE');
        await page.evaluate(async (rows) => {
            document.getElementById('hqScreen').style.display = 'none';
            const md = document.getElementById('mainDashboard'); md.style.display = 'flex'; md.toggleAttribute('data-officer', true);
            const { state } = await import('/js/store.js'); state.currentUserRole = 'president';
            document.getElementById('navApprovalText').textContent = '결재함'; document.getElementById('navApproval').dataset.tab = 'tab6';
            document.getElementById('draftSection').style.display = 'none';
            document.querySelectorAll('.admin-only').forEach(t => t.style.display = 'none');
            document.querySelectorAll('.officer-only').forEach(t => t.style.display = '');
            window.__rows('approvals').splice(0, Infinity, ...rows);
            (await import('/js/utils/dom.js')).changeTab('tabWeek', document.querySelector('.sb6-item[data-tab="tabWeek"]'));
            (await import('/js/navigation.js')).refreshSiteTab('tabWeek');
        }, [{ _id: 'p1', title: '옥상 방수 지출품의', date: day(3), status: '대기', vpStatus: '승인', presStatus: '대기', type: 'expense', rawData: { expTitle: 'x', expAmount: 3200000 }, html: '<p>x</p>' },
            { _id: 'p2', title: '소방 점검 공문', date: day(1), status: '대기', vpStatus: '대기', presStatus: '대기', html: '<p>x</p>' }]);
        await page.waitForSelector('#tabWeek .ow-ttl h1', { timeout: 8000 });
        bad.push(...await measure('관리단 이번 주', 'mainDashboard'));
        await page.evaluate(async () => { (await import('/js/utils/dom.js')).changeTab('tab6', document.getElementById('navApproval')); (await import('/js/features/approvals.js')).loadApprovals(); });
        await page.waitForSelector('#apprListHead', { state: 'attached', timeout: 8000 });
        bad.push(...await measure('관리단 결재함', 'mainDashboard'));
    } finally { await app?.close(); await browser.close(); }   // 가짜 서버를 닫아야 자연 종료된다
    if (bad.length) {
        console.log(`✗ check-hq-tokens — 기준표 밖 값 ${bad.length}건${MUTATE ? ' (머테이션: 빨개져야 정상)' : ''}`);
        for (const b of bad.slice(0, 40)) console.log('  ' + b);
        process.exitCode = 1;
    } else console.log('✓ check-hq-tokens — 본사 9화면 + 관리단 2화면 글자·줄간·여백·모서리·단추 높이·색 모두 기준표 안');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
