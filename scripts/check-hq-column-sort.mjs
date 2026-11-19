// node scripts/check-hq-column-sort.mjs [--mutation-direction]
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';
const out=process.env.HQ_SORT_OUT||'scratch/hq-column-sort';
await mkdir(out,{recursive:true});
const mutation=process.argv.includes('--mutation-direction')?['hq.js','current === value ? -sortDirection[view] : 1','1']:null;
const browser=await chromium.launch({channel:'msedge',headless:true});
let app;
try {
    app=await openFakeApp(browser,mutation);assert.ok(app.hit());
    const p=app.page;
    await p.evaluate(async()=>{
        const {state}=await import('/js/store.js');
        document.getElementById('mainDashboard').style.display='none';
        document.getElementById('hqScreen').style.display='flex';
        state.hqDemo=true;await (await import('/js/features/hq.js')).onHqEnter();
        const common={hasSummary:true,summaryUpdatedAt:'2026-10-08T01:00:00Z',type:'상가'};
        state.hqToday='2026-10-08';state.hqSites=[
            {...common,aptId:'a',name:'다동',lastLogDate:'2026-10-08',todayLogLines:2,openComplaints:3,staleComplaints:5,todayComplaints:1,approvalPending:1,approvalMaxWaitDays:7},
            {...common,aptId:'b',name:'가동',lastLogDate:'2026-10-07',todayLogLines:0,openComplaints:11,staleComplaints:2,todayComplaints:4,approvalPending:5,approvalMaxWaitDays:2},
            {...common,aptId:'c',name:'나동',lastLogDate:'2026-10-06',todayLogLines:1,openComplaints:0,staleComplaints:0,todayComplaints:0,approvalPending:0,approvalMaxWaitDays:0},
            {aptId:'d',name:'라동',type:'상가',hasSummary:false},
        ];(await import('/js/features/hq.js')).renderHq();
    });
    const ids=async()=>p.locator('.hqm-site-table tbody tr td:first-child button').evaluateAll(es=>es.map(e=>e.dataset.aptId).join(''));
    const header=key=>p.locator(`.hqm-site-table [data-field="columnSort"][data-value="${key}"]`);
    const nav=async tab=>p.locator(`.hqm-sidebar [data-hqtab="${tab}"]`).click();
    // PC 웹 테마에선 정렬 선택칸을 숨긴다(표 머리와 같은 기능 · 11-19) — 휴대폰 카드 보기에선 그대로 쓴다. 숨겨졌으면 값을 넣고 change 를 낸다(같은 처리 길)
    const pick=async v=>{const sel=p.locator('[data-hq-field="sort"]');if(await sel.isVisible())return sel.selectOption(v);await sel.evaluate((el,v)=>{el.value=v;el.dispatchEvent(new Event('change',{bubbles:true}));},v);};
    // 11 must sort numerically above 3; absent data is not a proven zero.
    await header('complaints').click();assert.equal(await ids(),'badc');
    assert.equal(await header('complaints').evaluate(e=>e.closest('th').getAttribute('aria-sort')),'descending');
    await header('complaints').click();assert.equal(await ids(),'cdab');
    assert.equal(await header('complaints').evaluate(e=>e.closest('th').getAttribute('aria-sort')),'ascending');
    assert.equal(await p.locator('[data-hq-field="sort"]').inputValue(),'complaints');
    assert.match(await p.locator('[data-hq-field="sort"] option:checked').innerText(),/역순/);
    await header('name').focus();await p.keyboard.press('Enter');assert.equal(await ids(),'bcad');
    assert.ok(await header('name').evaluate(e=>e===document.activeElement),'keyboard focus survives rerender');
    await p.keyboard.press('Space');assert.equal(await ids(),'dacb');
    await pick('name');assert.equal(await ids(),'bcad','select resets default direction');
    await header('log').click();assert.equal(await ids(),'bdca');
    await header('approvals').click();assert.equal(await ids(),'badc');
    const queue=await p.locator('.hqm-priority-row strong').allTextContents();
    await header('approvals').click();assert.deepEqual(await p.locator('.hqm-priority-row strong').allTextContents(),queue,'priority queue independent');
    for(const [tab,key,forward,reverse] of [
        ['complaint','open','badc','cdab'],['complaint','stale','abdc','cdba'],['complaint','today','badc','cdab'],
        ['log','missing','bdca','acdb'],['log','oldest','dcba','abcd'],
        ['approval','pending','badc','cdab'],['approval','wait','abdc','cdba'],
    ]) {
        await nav(tab);await pick('name');
        await header(key).click();assert.equal(await ids(),forward,`${tab}/${key} first click`);
        await header(key).click();assert.equal(await ids(),reverse,`${tab}/${key} second click`);
        await header('name').click();assert.equal(await ids(),'bcad');
    }
    await nav('complaint');await header('updated').click();assert.equal(await ids(),'bcad');
    await header('updated').click();assert.equal(await ids(),'dbca');
    await p.locator('[data-field="siteFilter"][data-value="open"]').click();
    await header('open').click();assert.equal(await ids(),'ba','filter retained');
    await p.locator('#hqmSearch').fill('다동');assert.equal(await ids(),'a','search retained');
    await p.locator('#hqmSearch').fill('');
    await nav('overview');
    await p.evaluate(async()=>{
        const {state}=await import('/js/store.js');const base=state.hqSites[0];
        state.hqSites=Array.from({length:23},(_,i)=>({...base,aptId:'p'+i,name:'현장 '+String(i).padStart(2,'0'),openComplaints:i}));
        (await import('/js/features/hq.js')).renderHq();
    });
    await p.locator('.hqm-comparison [aria-label="다음 페이지"]').click();
    await header('complaints').click();
    assert.match(await p.locator('.hqm-comparison .hqm-pagination').innerText(),/1–10 \/ 23곳/,'sort resets page');
    assert.equal((await ids()).split('p').filter(Boolean)[0],'22','sort entire result before pagination');
    await p.screenshot({path:`${out}/desktop.png`});
    for(const width of [820,390,320]) {
        await p.setViewportSize({width,height:900});
        assert.ok(await p.locator('#hqView').evaluate(e=>e.scrollWidth<=e.clientWidth+1),`overflow ${width}`);
        if(width<761) {
            assert.equal(await header('name').isVisible(),false,'hidden mobile headers have no focusable controls');
            await pick('name');
            assert.equal((await ids()).split('p').filter(Boolean)[0],'0','mobile select still sorts');
        }
    }
    await p.screenshot({path:`${out}/mobile.png`});
    assert.deepEqual(app.errs,[]);
    console.log('PASS: numeric/name/date/log columns, both directions, keyboard/focus, menus/search/filter/page, mobile select');
} finally {await app?.close();await browser.close();}
