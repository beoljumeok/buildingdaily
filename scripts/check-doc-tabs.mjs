// 문서 탭 재편 — 2-30 (2026-10-07, 사용자 결정)
//   결재함 · 기안 · 공고문 · 지출품의 · 회의록 · 월별 보고서
//   (공문 작성→기안, 지출 결재→지출품의, 회의록+회의록 조회→회의록, 공고문 신설)
//
//   node scripts/check-doc-tabs.mjs     (전부 PASS 여야 exit 0)
//
// 실제 앱(lib/fake-app.mjs)을 띄워 탭 줄 7벌(화면마다 한 벌씩 복사돼 있다)을 전부 실제로 본다.
// 지키는 것:
//   D1 소장: 어느 문서 화면에서든 탭 줄이 같은 여섯 개 · 켜진 탭은 그 화면 하나(회의록 쓰기 화면에선 '회의록')
//   D2 누르면 그 화면으로 간다 · 위 제목줄 이름도 새 이름(기안·지출품의·공고문)
//   D3 회의록: 목록에서 '새 회의록 쓰기' → 쓰기 화면, 쓰기 화면에서 '회의록' → 목록
//   D4 관리단: 탭은 '결재함 · 회의록' 둘뿐 · '새 회의록 쓰기'는 안 보인다
//   ★7벌 중 한 벌만 고치고 끝나는 일을 막는 검사다 — 예전에 탭 이름을 바꿀 때 한 화면만 옛 이름으로 남은 적이 있다.
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const PANES = ['tab6', 'tab4', 'tabNotice', 'tab8', 'tab5', 'tab7', 'tabMonthly'];
const WANT = ['결재함', '기안', '공고문', '지출품의', '회의록', '월별 보고서'];
const ON = { tab6: '결재함', tab4: '기안', tabNotice: '공고문', tab8: '지출품의', tab5: '회의록', tab7: '회의록', tabMonthly: '월별 보고서' };
const TOP = { tab6: '결재함', tab4: '기안', tab8: '지출품의', tabNotice: '공고문', tab7: '회의록' };   // 10-19: 상단 제목 = 탭 이름(결재함도)

const go = (page, id) => page.evaluate(async (t) => { (await import('/js/utils/dom.js')).changeTab(t, null); }, id);
const barOf = (page, id) => page.evaluate((t) => [...document.querySelectorAll(`#${t} > .hub-tabs .hub-tab`)]
    .filter((x) => x.offsetParent !== null)
    .map((x) => ({ label: x.childNodes[0].textContent.trim(), on: x.classList.contains('on'), tab: x.dataset.tab || '' })), id);
const active = (page) => page.evaluate(() => (document.querySelector('.tab-pane.active') || {}).id || '');

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    const checks = [];
    const ok = (name, cond, detail) => checks.push([name, !!cond, detail]);
    try {
        // ── 소장 ──
        let app = await openFakeApp(browser);
        let { page } = app;
        for (const id of PANES) {
            await go(page, id);
            const bar = await barOf(page, id);
            ok(`D1 ${id} 탭 줄 = ${WANT.join('·')}`, bar.map((b) => b.label).join('·') === WANT.join('·'), bar.map((b) => b.label));
            const on = bar.filter((b) => b.on).map((b) => b.label);
            ok(`D1 ${id} 켜진 탭은 '${ON[id]}' 하나`, on.length === 1 && on[0] === ON[id], on);
        }
        // 누르면 간다 — 결재함 화면의 탭 줄에서 하나씩
        for (const [label, want] of [['기안', 'tab4'], ['공고문', 'tabNotice'], ['지출품의', 'tab8'], ['회의록', 'tab7'], ['월별 보고서', 'tabMonthly']]) {
            await go(page, 'tab6');
            await page.evaluate((l) => { [...document.querySelectorAll('#tab6 > .hub-tabs .hub-tab')].find((x) => x.childNodes[0].textContent.trim() === l).click(); }, label);
            ok(`D2 '${label}' 누르면 ${want}`, (await active(page)) === want, await active(page));
        }
        for (const [id, label] of Object.entries(TOP)) {
            await go(page, id);
            const t = await page.evaluate(() => (document.getElementById('topbarLabel') || {}).textContent || '');
            ok(`D2 ${id} 제목줄 '${label}'`, t === label, t);
        }
        await go(page, 'tab7');
        await page.evaluate(() => document.querySelector('#tab7 [data-tab="tab5"].btn').click());
        ok("D3 회의록 목록 → '새 회의록 쓰기' → 쓰기 화면", (await active(page)) === 'tab5', await active(page));
        await page.evaluate(() => [...document.querySelectorAll('#tab5 > .hub-tabs .hub-tab')].find((x) => x.childNodes[0].textContent.trim() === '회의록').click());
        ok("D3 쓰기 화면에서 '회의록' → 목록", (await active(page)) === 'tab7', await active(page));
        const pe1 = app.errs.filter((e) => !/401/.test(e));
        ok('D 소장 화면 페이지 예외 0', pe1.length === 0, pe1);
        await app.close();

        // ── 관리단 — auth.js 의 officer 분기와 같은 처리(admin-only 숨김) ──
        app = await openFakeApp(browser);
        page = app.page;
        await page.evaluate(async () => {
            (await import('/js/store.js')).state.currentUserRole = 'officer';
            document.querySelectorAll('.admin-only').forEach((t) => { t.style.display = 'none'; });
        });
        await go(page, 'tab6');
        const ob = await barOf(page, 'tab6');
        ok("D4 관리단 탭 줄 = 결재함·회의록", ob.map((b) => b.label).join('·') === '결재함·회의록', ob.map((b) => b.label));
        await page.evaluate(() => [...document.querySelectorAll('#tab6 > .hub-tabs .hub-tab')].find((x) => x.childNodes[0].textContent.trim() === '회의록').click());
        ok("D4 관리단 '회의록' → 목록(tab7)", (await active(page)) === 'tab7', await active(page));
        const ob7 = await barOf(page, 'tab7');
        const write = await page.evaluate(() => { const b = document.querySelector('#tab7 .btn[data-tab="tab5"]'); return !!b && b.offsetParent !== null; });
        ok("D4 관리단 목록에서도 탭은 결재함·회의록 · '새 회의록 쓰기' 안 보임", ob7.map((b) => b.label).join('·') === '결재함·회의록' && !write, { ob7, write });
        const pe2 = app.errs.filter((e) => !/401/.test(e));
        ok('D 관리단 화면 페이지 예외 0', pe2.length === 0, pe2);
        await app.close();
    } finally {
        await browser.close();
    }
    let bad = 0;
    for (const [name, pass, detail] of checks) {
        if (!pass) bad++;
        console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : '\n      ' + JSON.stringify(detail).slice(0, 300)}`);
    }
    console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${checks.length}항목)`);
    process.exitCode = bad ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
