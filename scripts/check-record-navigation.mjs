// node scripts/check-record-navigation.mjs [--mutation-date | --mutation-scroll]
// 실제 탭/수정 버튼을 눌러 날짜 동기화와 스크롤을 확인한다. 저장은 모의 DB만 사용한다.
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const mode=process.argv.find(a=>a.startsWith('--mutation-'));
const out='scratch/record-navigation';await mkdir(out,{recursive:true});
const browser=await chromium.launch({channel:'msedge',headless:true});
let app, scrollHit=false;
const host=mode==='--mutation-scroll'?{
    newContext:async options=>{
        const context=await browser.newContext(options);
        const source=await readFile(new URL('../public/js/utils/dom.js',import.meta.url),'utf8');
        const line="if (changed) document.querySelector('.main-content')?.scrollTo({ top: 0, left: 0, behavior: 'instant' });";
        assert.ok(source.includes(line),'스크롤 머테이션 대상');
        await context.route('**/js/utils/dom.js*',route=>{scrollHit=true;return route.fulfill({contentType:'text/javascript',body:source.replace(line,'// mutation: scroll reset removed')});});
        return context;
    }
}:browser;
try{
    app=await openFakeApp(host,mode==='--mutation-date'?['worklog.js','    setRecordDate(dateStr);',"    document.getElementById('logDate').value = dateStr;\n    checkExistingLog();"]:null);
    assert.ok(app.hit());if(mode==='--mutation-scroll')assert.ok(scrollHit);
    const p=app.page;await p.setViewportSize({width:1280,height:740});
    await p.evaluate(async()=>{
        const day=n=>{const d=new Date(window.__T+'T12:00:00');d.setDate(d.getDate()+n);return d.toLocaleDateString('sv-SE');};
        window.__prev=day(-1);
        window.__rows('workLogs').push({_id:'today',date:day(0),content:'오늘 점검 기록'}, {_id:'previous',date:day(-1),content:'어제 순찰 기록'});
        const {state}=await import('/js/store.js');
        state.complaintsData=[{id:'prev-c1',date:day(-1),content:'어제 민원 하나'}, {id:'prev-c2',date:day(-1),content:'어제 민원 둘'}, {id:'today-c',date:day(0),content:'오늘 민원'}];
        const wl=await import('/js/features/worklog.js');wl.loadLogs();await wl.checkExistingLog();
    });
    const go=async id=>{
        await p.evaluate(id=>document.querySelector(`[data-action="changeTab"][data-tab="${id}"]`).click(),id);
        await p.waitForTimeout(200);
    };
    await go('tab3');await p.locator('#tab3 [data-action="editLogFromList"]').nth(1).click();
    await p.waitForFunction(()=>document.getElementById('logContent').value==='어제 순찰 기록');
    const dates=await p.evaluate(async()=>{
        const {state}=await import('/js/store.js');
        return {expected:window.__prev,picker:document.getElementById('recordDatePicker').value,log:document.getElementById('logDate').value,complaint:document.getElementById('complaintDate').value,state:state.recordDate,loaded:state.logLoadedDate,editing:state.editingLogId,label:document.getElementById('recordDateLabel').textContent,counts:document.getElementById('recordCountsSummary').textContent};
    });
    for(const key of ['picker','log','complaint','state','loaded'])assert.equal(dates[key],dates.expected,`${key}: 편집 날짜 일치`);
    const [y,m,d]=dates.expected.split('-').map(Number);
    assert.equal(dates.label,`${y}년 ${m}월 ${d}일`);assert.equal(dates.editing,'previous');
    assert.equal(dates.counts,'업무일지 1건 · 민원 2건');
    assert.equal(await p.locator('#btnSaveLog').innerText(),'수정 저장');
    assert.equal(await p.locator('#logContent').evaluate(e=>e.spellcheck),false);
    await p.screenshot({path:`${out}/past-log-edit.png`});
    // 저장 대상이 실제로 선택한 문서인지도 확인. 오늘 문서는 그대로 남아야 한다.
    await p.locator('#logContent').fill('어제 순찰 기록 수정');await p.locator('#btnSaveLog').click();
    await p.waitForFunction(()=>window.__doc(window.__prev)?.content==='어제 순찰 기록 수정');
    assert.equal(await p.evaluate(()=>window.__doc(window.__T).content),'오늘 점검 기록');
    await p.evaluate(()=>document.getElementById('modalConfirm').click());
    await go('tab4');await p.locator('#docTitle').fill('탭을 옮겨도 보존할 제목');
    const down=await p.locator('.main-content').evaluate(e=>{e.scrollTop=e.scrollHeight;return e.scrollTop;});
    assert.ok(down>100,'스크롤 가능한 실제 화면');
    await go('tabNotice');assert.equal(await p.locator('.main-content').evaluate(e=>e.scrollTop),0,'다른 탭은 맨 위에서 시작');
    await p.screenshot({path:`${out}/notice-from-top.png`});
    await go('tab4');assert.equal(await p.locator('#docTitle').inputValue(),'탭을 옮겨도 보존할 제목');
    const same=await p.locator('.main-content').evaluate(e=>{e.scrollTop=180;return e.scrollTop;});
    await p.evaluate(async()=>{(await import('/js/utils/dom.js')).changeTab('tab4');});
    assert.equal(await p.locator('.main-content').evaluate(e=>e.scrollTop),same,'같은 화면에서는 위치 보존');
    await p.setViewportSize({width:390,height:844});
    for(const size of ['normal','xlarge']){
        await p.evaluate(size=>{document.documentElement.dataset.fontsize=size;},size);
        await go('tab4');await p.locator('.main-content').evaluate(e=>{e.scrollTop=e.scrollHeight;});
        await go('tabNotice');assert.equal(await p.locator('.main-content').evaluate(e=>e.scrollTop),0,`휴대폰 ${size} 스크롤 초기화`);
    }
    assert.deepEqual(app.errs,[]);console.log('PASS: past edit header/date/content/save target, new-tab scroll, same-tab position, draft preservation, mobile font zoom');
}finally{if(app)await app.close();await browser.close();}
