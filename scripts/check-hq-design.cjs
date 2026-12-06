// Run with installed playwright-core. --mutation-layout/--mutation-alignment must exit 1 without rewriting source files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const shots = process.env.HQ_SCREENSHOTS;
const results = [];
(async()=>{
    const browser = await chromium.launch({channel:'msedge',headless:true});
    let app;
    try {
        const {openFakeApp} = await import(pathToFileURL(path.join(__dirname,'lib/fake-app.mjs')).href);
        app = await openFakeApp(browser,process.argv.includes('--mutation-layout') ? ['hq.js','class="hqm-overview"','class="hqm-overview-broken"'] : null);
        const p = app.page;
        if(process.argv.includes('--mutation-alignment'))await p.addStyleTag({content:'#hqScreen .hqm-number .hqm-link { text-align: left; padding-inline: 4px; }'});
        await p.evaluate(async()=>{
            const {state} = await import('/js/store.js');
            document.getElementById('mainDashboard').style.display='none';
            document.getElementById('hqScreen').style.display='flex';
            document.getElementById('toastContainer')?.replaceChildren();
            state.hqDemo=true;
            await (await import('/js/features/hq.js')).onHqEnter();
            await document.fonts.ready;
        });
        for(const width of [1440,1366,1280,820,390,320]){
            await p.setViewportSize({width,height:900});
            await p.waitForTimeout(220);
            const geometry=await p.evaluate(()=>{
                const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};};
                const hq=document.getElementById('hqView');
                // 데스크톱 본사 웹은 그룹웨어식 32·주 36·표 안 28(12-04 사용자 결정) — 휴대폰(≤760)은 손가락 44 그대로
                const small=[...hq.querySelectorAll('button,input,select')].filter(e=>{
                    const r=e.getBoundingClientRect();return !e.disabled&&r.width&&r.height&&r.right>0&&r.left<innerWidth&&r.bottom>0&&r.top<innerHeight&&getComputedStyle(e).visibility==='visible'&&(r.width<(innerWidth>760?27.9:43.9)||r.height<(innerWidth>760?27.9:43.9));
                }).map(e=>e.getAttribute('aria-label')||e.textContent.trim());
                return {width:innerWidth,overflow:hq.scrollWidth-hq.clientWidth,priority:rect('.hqm-priority'),metrics:rect('.hqm-metrics'),comparison:rect('.hqm-comparison'),small};
            });
            assert(geometry.overflow<=1,`HQ root overflow at ${width}`);
            assert.deepEqual(geometry.small,[],`44px controls at ${width}`);
            assert(geometry.metrics.y-geometry.priority.y-geometry.priority.h>=12,'priority queue must lead the overview');
            assert(geometry.comparison.y-geometry.metrics.y-geometry.metrics.h>=12,'comparison must sit under the summary');
            assert(Math.abs(geometry.priority.w-geometry.comparison.w)<2,'priority and comparison must share the same width');
            assert.equal(await p.locator('.hqm-content h1').count(),1,'the page has one title');
            if(width<761) assert(await p.locator('.hqm-site-table').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'mobile comparison must not require horizontal scrolling');
            const numbers=await p.locator('.hqm-comparison .hqm-number .hqm-link').evaluateAll(links=>links.map(link=>{
                const cell=link.closest('td'),header=cell.closest('table').tHead.rows[0].cells[cell.cellIndex];
                const range=document.createRange();range.selectNodeContents(link);
                return {delta:range.getBoundingClientRect().right-(header.getBoundingClientRect().right-parseFloat(getComputedStyle(header).paddingRight)),align:getComputedStyle(link).textAlign,size:getComputedStyle(link).fontSize,weight:getComputedStyle(link).fontWeight};
            }));
            assert(numbers.length>0,'numeric controls must be measured');
            for(const number of numbers){
                if(width>760)assert(Math.abs(number.delta)<1,`numeric text/header alignment at ${width}: ${number.delta}px`);
                else assert.equal(number.align,'left','mobile numeric controls stay left aligned');
                assert.equal(number.size,'14px');assert.equal(number.weight,'400');   // 12-06 굵기 위계 — 웹 본문 400 · 제목 칸만 600
            }
            assert.deepEqual(await p.locator('.hqm-comparison td:first-child .hqm-link').first().evaluate(e=>[getComputedStyle(e).fontSize,getComputedStyle(e).fontWeight]),[width>760?'14px':'16px','600']);   // 데스크톱 본사 웹 = 기준표 14(12-04)
            // 왼쪽 정렬 열: 제목 글자 시작 = 첫 줄 칸 글자 시작(숨긴 ↕ 가 제목을 밀어내면 빨강 · 2026-10-13)
            if(width>760){
                const lefts=await p.locator('.hqm-comparison thead th:not(.hqm-number)').evaluateAll(ths=>ths.map(th=>{
                    const start=el=>{const r=document.createRange();const t=[...el.childNodes].find(n=>n.nodeType===3&&n.textContent.trim());r.selectNodeContents(t||el);return r.getBoundingClientRect().left;};
                    const cell=th.closest('table').tBodies[0].rows[0].cells[th.cellIndex];
                    return {col:th.cellIndex,delta:start(th.querySelector('.hqm-sort'))-start(cell.querySelector('button')||cell)};
                }));
                assert(lefts.length>=2,'left-aligned headers must be measured');
                const head=await p.locator('.hqm-comparison thead th').first().evaluate(e=>({h:e.getBoundingClientRect().height,w:getComputedStyle(e.querySelector('.hqm-sort')).fontWeight}));
                assert(head.h<=46&&head.w==='700',`header row compact and bold at ${width}: ${JSON.stringify(head)}`);
                for(const l of lefts)assert(Math.abs(l.delta)<1,`left header/cell alignment at ${width} col ${l.col}: ${l.delta}px`);
            }
            results.push(geometry);
            if(shots&&[1440,390].includes(width))await p.screenshot({path:path.join(shots,`masterview-final-${width}.png`)});
        }
        await p.setViewportSize({width:1440,height:900});
        await p.locator('#hqmSearch').fill('예시빌딩');
        assert.equal(await p.locator('.hqm-comparison tbody tr').count(),1);
        assert.equal(await p.locator('.hqm-metrics strong').first().innerText(),'1곳');
        assert.equal(await p.locator('.hqm-content').evaluate(e=>getComputedStyle(e).animationName),'none','typing must not animate/reorder the input');
        await p.locator('#hqmSearch').fill('');
        // 데스크톱은 정렬 선택칸을 숨기고(11-19 사용자 — 표 머리와 같은 기능 두 벌) 표 머리로 정렬한다
        await p.locator('.hqm-comparison .hqm-sort[data-value="name"]').click();
        const queue=await p.locator('.hqm-priority-row strong').allTextContents();
        assert(queue.includes('예시빌딩'),'urgent site must survive a name sort');
        // 2026-10-13 걷어낸 군더더기 — 다시 생기면 빨강(반복 캡션·면책 문구·0곳·눌리지 않는 쪽 넘김·↕ 다섯 개·검정 선택)
        assert(!/최근 집계 기준|전체 현장 기준|단정하지 않습니다|확인 필요 0곳/.test(await p.locator('.hqm-content').innerText()),'filler captions stay removed');
        assert.equal(await p.locator('.hqm-comparison .hqm-remarks small').count(),0,'fresh rows carry no 집계 stamp');
        assert.equal(await p.locator('.hqm-comparison .hqm-pagination button').count(),0,'a single page draws no page buttons');
        assert.equal(await p.locator('.hqm-comparison th[aria-sort="none"] .hqm-sort span').first().evaluate(e=>getComputedStyle(e).opacity),'0','inactive sort arrows are hidden');
        assert.deepEqual(await p.locator('.hqm-sidebar [aria-current="page"]').evaluate(e=>{
            const style=getComputedStyle(e);return [getComputedStyle(e,'::before').backgroundColor,style.color];
        }),['rgb(91, 71, 224)','rgb(61, 45, 184)'],'selected rail item = purple icon box + purple label (12-06 C안 · 다우 4.0)');
        await p.locator('.hqm-comparison [data-apt-id="demo-0"]').first().click();
        await p.locator('.hqm-record-link').first().click();
        assert(await p.locator('#hqmDrawer').evaluate(e=>e.open));
        assert.equal(await p.locator('#hqmDrawer').evaluate(e=>getComputedStyle(e).animationName),'hqm-drawer-in','drawer slides in');
        assert((await p.locator('#hqmDrawer').boundingBox()).width>800,'long records need a wider reading surface');
        if(shots)await p.screenshot({path:path.join(shots,'masterview-final-detail.png')});
        await p.keyboard.press('Escape');
        assert(!(await p.locator('#hqmDrawer').evaluate(e=>e.open)));
        assert(await p.locator('.hqm-record-link').first().evaluate(e=>e===document.activeElement),'closing restores record focus');
        for(const tab of ['log','complaint','approval']){
            await p.locator(`.hqm-lnb [data-hqtab="${tab}"]`).click();
            if(tab==='complaint')assert(await p.locator('.hqm-record-table tbody tr').evaluateAll(rows=>rows.length>0&&rows.every(tr=>{const t=tr.querySelector('.hqm-record-link')?.textContent.trim(),pv=tr.querySelector('.hqm-preview')?.textContent.trim();return !pv||!t||!pv.startsWith(t);})),'complaint preview must not repeat its title');
            await p.setViewportSize({width:320,height:900});
            assert(await p.locator('#hqView').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
            const table=p.locator('.hqm-record-table');
            if(await table.count())assert(await table.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'mobile record table');
            await p.locator('.hqm-lnb-back').click();
            await p.locator('.hqm-menu').click();
            assert(await p.locator('.hqm-workarea').evaluate(e=>e.inert));
            await p.keyboard.press('Escape');
            assert(!(await p.locator('.hqm-workarea').evaluate(e=>e.inert)));
            assert(await p.locator('.hqm-menu-table').evaluate(e=>e.scrollWidth<=e.clientWidth+1),`mobile ${tab} summary`);
            assert(await p.locator(".hqm-menu-table").evaluate(e=>!e.closest(".hqm-panel")&&!!e.closest(".has-lnb")),`${tab} menu table sits in the common frame without a box (12-06)`);
            await p.locator('.hqm-menu-table [data-apt-id="demo-0"]').first().click();
            await p.setViewportSize({width:1440,height:900});
        }
        await p.emulateMedia({reducedMotion:'reduce'});
        await p.locator('.hqm-sidebar [data-hqtab="overview"]').click();
        assert.equal(await p.locator('.hqm-content').evaluate(e=>getComputedStyle(e).animationName),'none');
        await p.locator('.hqm-comparison [data-apt-id="demo-0"]').first().click();
        await p.locator('.hqm-record-link').first().click();
        assert.equal(await p.locator('#hqmDrawer').evaluate(e=>getComputedStyle(e).animationName),'none','drawer slide respects reduced motion');
        await p.keyboard.press('Escape');
        await p.locator('.hqm-lnb-back').click();
        await p.locator('.hqm-sidebar [data-hqtab="overview"]').click();
        // API-date injection tests real DOM labels/metrics/queue without changing the system clock.
        for(const day of ['2026-10-10','2026-10-11','2026-10-12']){
            await p.evaluate(async day=>{
                const {state}=await import('/js/store.js');
                state.hqToday=day;
                state.hqSites=[{aptId:'weekend-site',name:'주말 판정 확인',hasSummary:true,lastLogDate:'2026-10-09',summaryUpdatedAt:day+'T01:00:00Z',todayLogLines:0}];
                (await import('/js/features/hq.js')).renderHq();
            },day);
            assert.equal(await p.locator('.hqm-metrics strong').nth(2).innerText(),day==='2026-10-12'?'1곳':'0곳');
            assert.equal(await p.locator('.hqm-comparison [data-hqtab="log"]').innerText(),day==='2026-10-12'?'미작성':'작성 대상 아님');
            assert.equal(await p.locator('.hqm-priority-row').count(),0,'weekend alone must not put Friday log in priority queue');
            if(day!=='2026-10-12')assert.match(await p.locator('.hqm-progress').innerText(),/토·일은 작성 대상 아님/);
        }
        await p.evaluate(async()=>{
            const {DEMO_BUILDINGS}=await import('/js/features/hq-demo.js');
            const base=DEMO_BUILDINGS.slice();
            for(let i=base.length;i<50;i++)DEMO_BUILDINGS.push({...base[i%base.length],name:base[i%base.length].name+' '+(i+1)});
            await (await import('/js/features/hq.js')).onHqEnter();
        });
        assert.equal(await p.locator('.hqm-comparison tbody tr').count(),10);
        for(let i=0;i<4;i++)await p.locator('.hqm-comparison [aria-label="다음 페이지"]').click();
        assert.match(await p.locator('.hqm-comparison .hqm-pagination').innerText(),/41–50 \/ 50곳/);
        assert(await p.locator('.hqm-comparison [aria-label="다음 페이지"]').isDisabled());
        await p.evaluate(async()=>{
            const {DEMO_BUILDINGS}=await import('/js/features/hq-demo.js');DEMO_BUILDINGS.length=3;
            await (await import('/js/features/hq.js')).onHqEnter();
        });
        assert.equal(await p.locator('.hqm-comparison tbody tr').count(),3);
        assert.deepEqual(app.errs,[]);
        if(shots)fs.writeFileSync(path.join(shots,'masterview-final-checks.json'),JSON.stringify({passed:true,geometry:results,browserErrors:app.errs},null,2));
        console.log('check-hq-design OK: 6 widths, numeric text/header alignment, typography, 44px controls, A+B hierarchy, search/sort, 3/50 sites, mobile menus/records, wide dialog/Escape/focus, reduced motion, weekend/Monday DOM policy');
    } finally {if(app)await app.close();await browser.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
