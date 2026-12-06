// 본사 웹(데모·QA 본사 · 데스크톱 1440)이 본사_디자인_기준.md 의 값만 쓰는지 실제 렌더로 잰다.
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
};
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
        if (MUTATE) await page.addStyleTag({ content: '#hqScreen#hqScreen#hqScreen td { font-size: 15px !important; }' });
        const ok = await page.evaluate(() => document.getElementById('hqScreen').classList.contains('hq-theme-web'));
        if (!ok) bad.push('데모 본사가 웹 테마(hq-theme-web)가 아니다 — 검사 전제가 깨졌다');
        const nav = (t) => page.evaluate((t) => window.__hq.hqNavigate({ dataset: { hqtab: t } }), t);
        const wf = (op, extra = {}) => page.evaluate(async ([op, extra]) => (await import('/js/features/workflow.js')).workflowAction({ dataset: { op, ...extra } }), [op, extra]);
        const measure = (name) => page.waitForTimeout(400).then(() => page.evaluate(([name, OK, SKIP]) => {
            const out = [], root = document.getElementById('hqScreen'), work = root.querySelector('.hqm-workarea');
            const D = e => e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/)[0] : '');
            const near = (v, list) => list.some(x => Math.abs(v - x) < 0.6);
            for (const e of root.querySelectorAll('*')) {
                const r = e.getBoundingClientRect(); if (!r.width || !r.height) continue;
                const cs = getComputedStyle(e); if (cs.visibility !== 'visible') continue;
                const fs = parseFloat(cs.fontSize);
                if (fs && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) {
                    if (!OK.fs.includes(fs)) out.push(`${name} · 글자 ${fs}px · ${D(e)}`);
                    const lh = Math.round(parseFloat(cs.lineHeight) / fs * 100) / 100;
                    if (!OK.lh.some(x => Math.abs(lh - x) < 0.03)) out.push(`${name} · 줄간 ${lh} · ${D(e)}`);
                }
                for (const p of ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft']) {
                    const v = parseFloat(cs[p]); if (v && !near(v, OK.pad)) out.push(`${name} · 여백 ${v}px · ${D(e)}`);
                }
                const br = parseFloat(cs.borderTopLeftRadius);
                if (br && br < 50 && !near(br, OK.rad)) out.push(`${name} · 모서리 ${br}px · ${D(e)}`);
                if (work?.contains(e) && /^(BUTTON|INPUT|SELECT)$/.test(e.tagName) && !e.matches(SKIP) && !near(r.height, OK.ctl))
                    out.push(`${name} · 높이 ${Math.round(r.height)}px · ${D(e)} ${(e.getAttribute('aria-label') || e.textContent.trim()).slice(0, 12)}`);
            }
            return [...new Set(out)];
        }, [name, OK, CTL_SKIP]));
        bad.push(...await measure('종합 현황'));
        await nav('messages'); await page.waitForSelector('#workflowDialog .wf-list tbody tr', { timeout: 8000 });
        bad.push(...await measure('업무지시 목록'));
        await wf('detail', { id: 'demo-task-pipe' }); await page.waitForSelector('#workflowDialog .wf-receipts', { timeout: 8000 });
        bad.push(...await measure('업무지시 상세'));
        await wf('compose'); await page.waitForSelector('#wfTitle', { timeout: 8000 });
        bad.push(...await measure('업무지시 작성'));
        await nav('standards'); bad.push(...await measure('회사 기준'));
        await nav('duties'); bad.push(...await measure('교육·자격 기한'));
        await nav('complaint'); bad.push(...await measure('민원 현장별'));
        await page.evaluate(() => window.__hq.openHqSite({ dataset: { aptId: 'demo-0' } }));
        await page.waitForSelector('#hqView .hqm-record-link', { timeout: 8000 });
        bad.push(...await measure('현장 상세'));
    } finally { await app?.close(); await browser.close(); }   // 가짜 서버를 닫아야 자연 종료된다
    if (bad.length) {
        console.log(`✗ check-hq-tokens — 기준표 밖 값 ${bad.length}건${MUTATE ? ' (머테이션: 빨개져야 정상)' : ''}`);
        for (const b of bad.slice(0, 40)) console.log('  ' + b);
        process.exitCode = 1;
    } else console.log('✓ check-hq-tokens — 8화면 글자·줄간·여백·모서리·단추 높이 모두 기준표 안');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
