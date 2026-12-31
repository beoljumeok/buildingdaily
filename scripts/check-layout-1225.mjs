// 12-25 총점검에서 나온 배치 버그 — 실제 화면을 가짜 자료로 띄워 칸의 실제 위치·폭을 잰다(값이 '적혀 있다'가 아니라 '그렇게 보인다').
// 실행: node scripts/check-layout-1225.mjs            (머테이션: --mutate → 고친 줄을 하나씩 되돌려 그 검사가 빨개지는지 본다)
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const PC = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const _noon = new Date(); _noon.setHours(12, 0, 0, 0);
const day = (n) => new Date(_noon.getTime() - n * 864e5).toLocaleDateString('sv-SE');   // 실행일 기준(§8-11)

async function officer(page) {
    await page.evaluate(async ([d3, d14]) => {
        const { state } = await import('/js/store.js');
        document.getElementById('mainDashboard').dataset.officer = ''; state.currentUserRole = 'president';
        document.querySelectorAll('.officer-only').forEach((e) => { e.style.display = ''; });
        const ap = (id, title) => ({ _id: id, title, date: d3, status: '대기', vpStatus: '승인', presStatus: '대기', html: '<p>x</p>' });
        window.__rows('approvals').splice(0, Infinity, ap('a', '지하주차장 배수펌프 교체 공사 시행 및 견적 비교 결과 보고의 건(긴급)'), ap('b', '소방 작동점검 실시 안내의 건'));
        // 상태 칸이 없는 옛 민원도 '진행 중'에 온다(관문 1)
        window.__rows('complaints').splice(0, Infinity, { _id: 'c', date: d14, title: '302호 화장실 천장 누수', status: '처리중' }, { _id: 'c2', date: d14, content: '옛 민원 첫 줄' });
        state.complaintsData = window.__rows('complaints').map((r) => ({ id: r._id, ...r }));
        (await import('/js/features/approvals.js')).loadApprovals();
        (await import('/js/utils/dom.js')).changeTab('tabWeek');
        await (await import('/js/features/officerWeek.js')).onWeekTabEnter();
    }, [day(3), day(14)]);
    await page.waitForTimeout(400);
}
const go = (page, tab, font) => page.evaluate(async ([t, f]) => {
    if (f) document.documentElement.dataset.fontsize = f;
    (await import('/js/utils/dom.js')).changeTab(t);
    await new Promise((r) => setTimeout(r, 200));
}, [tab, font]);
// 입력칸의 글자 자리 폭(확대 전 px)과 줄 밖으로 넘쳤는지
const fields = (page, rowSel, ids) => page.evaluate(([sel, list]) => {
    const row = document.querySelector(sel).getBoundingClientRect();
    return list.map((id) => { const e = document.getElementById(id), c = getComputedStyle(e), r = e.getBoundingClientRect();
        return { id, w: Math.round(e.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight)), over: r.right > row.right + 1, top: r.top, bottom: r.bottom, left: r.left, right: r.right }; });
}, [rowSel, ids]);
const SIZES = [[1024, 'normal'], [1024, 'large'], [1024, 'xlarge'], [1280, 'large'], [1280, 'xlarge'], [1366, 'large'], [1440, 'normal'], [1440, 'xlarge']];

const CASES = [
    { name: "관리단 PC '진행 중' 줄이 표 머리와 같은 칸에 선다", ctx: PC, mut: ['styles.css', '.ow-item > .ow-item-main:first-child { grid-column: 2; }', '.ow-item > .ow-item-main:first-child { }'], run: async (page) => {
        await officer(page);
        const rows = await page.evaluate(() => {
            const card = [...document.querySelectorAll('#tabWeek .ow-card')].find((c) => c.querySelector('h3').textContent === '진행 중');
            const head = [...card.querySelector('.ow-thead').children].map((e) => e.getBoundingClientRect().left);
            return [...card.querySelectorAll('summary.ow-item')].map((s) => ({ head, main: s.querySelector('.ow-item-main').getBoundingClientRect().left, right: s.querySelector('.ow-item-r').getBoundingClientRect().left, w: s.querySelector('.ow-item-main').getBoundingClientRect().width }));
        });
        assert.equal(rows.length, 2, '진행 중 민원 두 줄이 안 떴다');
        for (const r of rows) { assert.ok(Math.abs(r.main - r.head[1]) < 2, `내용이 '내용' 칸이 아니다 ${r.main} vs ${r.head[1]}`); assert.ok(Math.abs(r.right - r.head[2]) < 2, `경과가 '경과' 칸이 아니다 ${r.right} vs ${r.head[2]}`); assert.ok(r.w > 200, '제목 칸이 눌렸다'); }
    } },
    { name: "관리단 PC '회의록'을 누르면 메뉴 불도 회의록에 켜진다", ctx: PC, mut: ['js/features/deskMenu.js', "?.hasAttribute('data-officer')) {", "?.hasAttribute('data-x')) {"], run: async (page) => {
        await officer(page);
        const lit = () => page.$$eval('.sb6-item.active', (es) => es.map((e) => e.dataset.tab));
        for (const t of ['tab7', 'tab6', 'tabWeek']) { await page.locator(`.sb6-item[data-tab="${t}"]`).click(); assert.deepEqual(await lit(), [t]); }
        // 소장은 예전처럼 묶음을 따른다: 회의록 목록 → 문서·결재
        await page.evaluate(() => document.getElementById('mainDashboard').removeAttribute('data-officer'));
        await go(page, 'tab5'); assert.deepEqual(await lit(), ['tab6'], '소장 메뉴 불이 묶음을 안 따른다');
    } },
    { name: '관리단 휴대폰 긴 결재 제목이 다음 문서와 겹치지 않는다', ctx: PHONE, mut: ['styles.css', '.ow-item-t { display: block; white-space: normal; overflow: visible;', '.ow-item-t { white-space: normal; overflow: visible;'], run: async (page) => {
        await officer(page);
        for (const f of ['normal', 'large', 'xlarge']) {
            const r = await page.evaluate((x) => { document.documentElement.dataset.fontsize = x; const [a, b] = document.querySelectorAll('#tabWeek .ow-tap'); const g = document.createRange(); g.selectNodeContents(a.querySelector('.ow-item-t')); return { end: g.getBoundingClientRect().bottom, row: a.getBoundingClientRect().bottom, next: b.getBoundingClientRect().top }; }, f);
            assert.ok(r.end <= r.row + 1 && r.end <= r.next + 1, `${f}: 글자 끝 ${r.end} · 줄 끝 ${r.row} · 다음 줄 ${r.next}`);
        }
    } },
    { name: '소장 PC 회의록·기안 칸이 어느 폭에서도 읽힌다', ctx: PC, mut: ['styles.css', '{ container-type: inline-size; }', '{ }'], run: async (page) => {
        for (const [w, f] of SIZES) {
            await page.setViewportSize({ width: w, height: 900 });
            await go(page, 'tab5', f);
            const m = await fields(page, '#tab5 .meet-when-row', ['meetDate', 'meetTime', 'meetPlace']);
            await go(page, 'tab4');
            const d = await fields(page, '#tab4 .df-grid2', ['docDraftDate', 'docExecuteDate', 'docNo', 'docDrafter']);
            for (const x of [...m, ...d]) { assert.ok(x.w >= 95, `${w} ${f} ${x.id} ${x.w}px`); assert.ok(!x.over, `${w} ${f} ${x.id} 줄 밖으로 넘침`); }
            for (const g of [m, d]) for (const a of g) for (const b of g) if (a !== b) assert.ok(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1, `${w} ${f} ${a.id} 와 ${b.id} 가 겹친다`);
        }
    } },
    { name: "소장 휴대폰 '아주 크게'에서 캘린더가 옆으로 안 넘친다", ctx: PHONE, mut: ['styles.css', '.calendar-layout > .card { min-width: 0; ', '.calendar-layout > .card { '], run: async (page) => {
        for (const f of ['normal', 'large', 'xlarge']) {
            await go(page, 'tab1', f);
            const r = await page.evaluate(() => { const m = document.querySelector('.main-content'); return [m.scrollWidth, m.clientWidth, document.getElementById('eventInput').getBoundingClientRect().width]; });
            assert.ok(r[0] <= r[1] + 1, `${f}: ${r[0]} > ${r[1]}`); assert.ok(r[2] > 120, '일정 입력칸이 너무 좁다');
        }
    } },
    { name: '관리단 휴대폰 결재함 단추 글자가 안 쪼개진다', ctx: PHONE, mut: ['styles.css', '.appr-type-filter { order: 2; display: flex; flex-wrap: wrap;', '.appr-type-filter { order: 2; display: flex;'], run: async (page) => {
        await officer(page);
        for (const [w, f] of [[390, 'normal'], [390, 'xlarge'], [360, 'xlarge'], [320, 'large']]) {   // 12-25 실측: 360px '아주 크게'·320px '크게'부터 쪼개졌다
            await page.setViewportSize({ width: w, height: 844 }); await go(page, 'tab6', f);
            const r = await page.evaluate(() => [...document.querySelectorAll('#tab6 .appr-type-chip')].filter((e) => e.offsetWidth).map((e) => { const g = document.createRange(); g.selectNodeContents(e); return [e.innerText, new Set([...g.getClientRects()].filter((q) => q.width).map((q) => Math.round(q.top))).size, e.getBoundingClientRect().right]; }));
            assert.ok(r.length >= 3, '단추가 안 보인다');
            for (const [t, lines, right] of r) { assert.equal(lines, 1, `${f} '${t}' 글자가 ${lines}줄`); assert.ok(right <= w + 1, `${w} ${f} '${t}' 화면 밖`); }
        }
    } },
    { name: "소장 PC 보수 이력 금액이 한 줄이고 옆 칸을 안 덮는다", ctx: PC, mut: ['styles.css', 'minmax(92px, 1.5fr)', 'minmax(0, 1.5fr)'], run: async (page) => {
        for (const [w, f] of [[910, 'xlarge'], [1024, 'large'], [1100, 'large'], [1280, 'large']]) {
            await page.setViewportSize({ width: w, height: 900 }); await go(page, 'tabMaint', f);
            const r = await page.evaluate(() => [...document.querySelectorAll('#tabMaint .maint-row-amount')].map((e) => { const g = document.createRange(); g.selectNodeContents(e); const c = e.parentElement.querySelector('.maint-row-company').getBoundingClientRect(); return [e.textContent.trim(), new Set([...g.getClientRects()].map((x) => Math.round(x.top))).size, Math.min(g.getBoundingClientRect().left - c.right, e.parentElement.querySelector('.maint-row-cat-chip').getBoundingClientRect().left - g.getBoundingClientRect().right)]; }));
            assert.ok(r.some(([t]) => t.length >= 10), '백만 원대 금액 줄이 없다');
            for (const [t, lines, gap] of r) { assert.equal(lines, 1, `${w} ${f} ${t} ${lines}줄`); assert.ok(gap >= 8, `${w} ${f} ${t} 옆 칸과 ${Math.round(gap)}px`); }
        }
    } },
    { name: "소장 휴대폰 '이달 보수비'의 '원'이 다음 줄로 안 떨어진다", ctx: PHONE, mut: ['styles.css', 'minmax(max-content, 1fr) minmax(0, 1fr) !important;', '1fr 1fr !important;'], run: async (page) => {
        for (const [w, f] of [[390, 'normal'], [390, 'xlarge'], [360, 'xlarge']]) {
            await page.setViewportSize({ width: w, height: 844 }); await go(page, 'tabMaint', f);
            await page.evaluate(() => { document.getElementById('maintMonthlyAmount').firstChild.nodeValue = '1,250,000'; });   // 줄바꿈만 본다 — 월초에는 이달 금액이 0원이라 직접 넣는다
            const r = await page.evaluate(() => { const v = document.getElementById('maintMonthlyAmount'), u = v.querySelector('.v2-u'), box = document.querySelector('#tabMaint .maint-stats').getBoundingClientRect(); const g = document.createRange(); g.selectNodeContents(v.firstChild); return { num: g.getBoundingClientRect().top, unit: u.getBoundingClientRect().top, right: document.getElementById('maintMonthlyCount').getBoundingClientRect().right <= box.right + 1, t: v.textContent }; });
            assert.ok(r.t.length >= 10, '백만 원대 금액이 아니다 ' + r.t); assert.ok(Math.abs(r.unit - r.num) < 8, `${w} ${f} '원'이 숫자와 다른 줄이다(${Math.round(r.num)} · ${Math.round(r.unit)})`); assert.ok(r.right, '처리 건수가 상자 밖');
        }
    } },
];

const MUTATE = process.argv.includes('--mutate');
async function one(browser, c) {
    const app = await openFakeApp(browser, MUTATE ? c.mut : null, c.ctx);
    try {
        assert.ok(app.hit(), '머테이션 위치를 못 찾았다 — 검사가 헛돈다');
        await app.page.evaluate(() => document.body.classList.add('ui-v2'));
        await c.run(app.page);
        assert.deepEqual(app.errs, []);
        return null;
    } catch (e) { return e.message.split('\n')[0]; } finally { await app.close(); }
}
async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    let bad = 0;
    try {
        for (let i = 0; i < CASES.length; i += 3) {   // 세 개씩 — PC 를 붙들지 않게
            const part = CASES.slice(i, i + 3);
            (await Promise.all(part.map((c) => one(browser, c)))).forEach((err, k) => {
                const ok = MUTATE ? err && !/머테이션 위치/.test(err) : !err;
                if (!ok) bad++;
                console.log(`${ok ? 'PASS' : 'FAIL'} ${part[k].name}${err ? `\n     ${MUTATE ? '되돌리면 → ' : ''}${err}` : ''}`);
            });
        }
    } finally { await browser.close(); }
    console.log(bad ? `✗ check-layout-1225 — ${bad}건 실패` : `✓ check-layout-1225 — ${CASES.length}가지${MUTATE ? ' 모두 되돌리면 빨개진다' : ''}`);
    if (bad) process.exitCode = 1;
}
main();
