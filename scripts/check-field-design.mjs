// 네 화면의 실제 DOM·동작 검사. 운영 요청은 fake-app에서 가로챈다.
// node scripts/check-field-design.mjs [--mutation-date | --mutation-fold | --mutation-category]
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const out = process.env.FIELD_DESIGN_OUT || 'scratch/field-design';
await mkdir(out, { recursive: true });
const mutation = process.argv.find(a => a.startsWith('--mutation-'));
const mut = mutation === '--mutation-date'
    ? ['record.js', 'if (picker) picker.value = state.recordDate;', 'if (picker) picker.value = "";']
    : mutation === '--mutation-fold'
    ? ['today.js', "group === 'upcoming' || group === 'reference'", 'false'] : null;
const browser = await chromium.launch({ channel: 'msedge', headless: true });
let app;
const evidence = { mutation: mutation || null, cases: [], widths: [], interactions: [] };
try {
    app = await openFakeApp(browser, mut);
    const p = app.page;
    assert.ok(app.hit(), '머테이션이 실제 소스에 적용되어야 한다');
    const loading=await p.request.get(p.url());
    const initialHtml=await loading.text();
    assert.ok(initialHtml.includes('점검 일정을 불러오는 중') && initialHtml.includes('보수 이력을 불러오는 중'),'최초 조회 중 안내');
    await p.evaluate(async () => {
        const { state } = await import('/js/store.js');
        const dash = await import('/js/features/dashboard.js');
        const { auth } = await import('/js/api/firebase.js');
        // 증빙 화면은 로그인 주체의 객체 동일성으로 오래된 응답을 거른다. 기본 fake-app getter는 매번 새 객체라 고정한다.
        const testUser={uid:'test',getIdToken:async()=> 'tok'};
        Object.defineProperty(auth,'currentUser',{configurable:true,get:()=>testUser});
        window.__fieldDay = n => {
            const d = new Date(window.__T + 'T12:00:00'); d.setDate(d.getDate() + n);
            return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
        };
        window.__rows('maintHistory').push(...['최저가 견적','기존 유지보수 업체','자체 인력 활용','긴급 조치'].map((category, i) => ({
            _id:`maint-${i}`, date:window.__fieldDay(-i-1), name:['주차장 LED 등기구 교체','승강기 메인로프 교체','공용화장실 센서 교체','옥상 방수층 부분 보수'][i],
            company:'검토용 예시 업체', amount:340000+i*100000, reasonTags:[category], memo:'디자인 검사 예시', autoFromApproval:i===0
        })));
        window.__rows('legalCheckups').push(...[-3,4,9,17,30,-30,-40].map((n,i) => ({
            _id:`check-${i}`, name:['승강기 자체점검','소방시설 작동점검','승강기 정기검사','전기설비 정기검사','저수조 청소','소방시설 종합점검','저수조 수질검사'][i], date:window.__fieldDay(n), completed:i>=5, evidence:[]
        })));
        dash.initDashboardListeners();
        window.__fieldFeed = async () => {
            const today = await import('/js/features/today.js');
            Object.assign(state, {
                todaySafety:window.__rows('legalCheckups').filter(r=>!r.completed).map(r=>({id:r._id,...r})),
                todayComplaints:[0,1,2].map(i=>({id:`c${i}`,title:['출입문 차량 등록 확인','공용 복도 유리문 파손 확인','주차장 안내판 보수 요청'][i],date:window.__fieldDay(-2)})),
                todayEvents:[], todayUnsorted:[], todayApprovalCount:4,
                // '어제 일지' 안내는 12-12 부터 이번 달 전용 칸을 본다
                currentMonthLogs:[{date:window.__fieldDay(-3),content:'검토용 예시 기록'}], currentMonthLogsMonth:window.__fieldDay(-1).slice(0,7), repeatHints:[],
                todayFeedState:Object.fromEntries(['complaints','safety','events','approvals','unsorted_byStatus','unsorted_byKind'].map(k=>[k,'ok']))
            });
            today.renderTodayFeed();
        };
        document.body.insertAdjacentHTML('beforeend','<div id="fieldExampleLabel" style="position:fixed;bottom:4px;left:4px;z-index:10000;background:#fff;color:#1B1F27;padding:4px 8px;font-size:14px;border:1px solid #626976">디자인 검토 · 예시 데이터</div>');
    });
    if (mutation === '--mutation-category') await p.addStyleTag({content:'#tabMaint .maint-row-cat-chip { white-space:normal; max-width:36px; overflow-wrap:anywhere; }'});
    const tab = async name => {
        await p.evaluate(async name => (await import('/js/utils/dom.js')).changeTab(name,null),name);
        await p.waitForTimeout(350);
    };
    await tab('tab2');
    await p.locator('#recordDatePicker').fill('2026-02-27');
    await p.waitForTimeout(100);
    assert.equal(await p.locator('#logDate').inputValue(),'2026-02-27');
    assert.equal(await p.locator('#complaintDate').inputValue(),'2026-02-27');
    await p.locator('[data-action=recordNextDay]').click();
    assert.equal(await p.locator('#recordDatePicker').inputValue(),'2026-02-28');
    await p.locator('[data-action=recordNextDay]').click();
    assert.equal(await p.locator('#recordDatePicker').inputValue(),'2026-03-01');
    await p.locator('[data-action=recordPrevDay]').click();
    assert.equal(await p.locator('#recordDatePicker').inputValue(),'2026-02-28');
    await p.locator('[data-action=recordToday]').click();
    assert.equal(await p.locator('#recordDatePicker').inputValue(),await p.evaluate(()=>window.__T));
    const before = await p.locator('#logDate').inputValue();
    await p.evaluate(async()=> (await import('/js/features/record.js')).setRecordDate('2026-02-30'));
    assert.equal(await p.locator('#logDate').inputValue(),before,'유효하지 않은 날짜는 기존 날짜 유지');
    evidence.interactions.push('날짜 선택 → hidden 두 칸, 월 경계 이전/다음 → picker, 오늘, 잘못된 날짜 거절');

    await tab('tabMaint');
    const name = p.locator('.maint-row-name').first();
    await name.focus(); await p.keyboard.press('Enter');
    assert.equal(await p.locator('.maint-record-detail').count(),1);
    assert.equal(await p.evaluate(()=>document.activeElement?.className),'maint-row-name','상세 펼침 뒤 버튼 포커스 유지');
    await p.locator('[data-action=editMaintHistory]').first().click();
    await p.waitForTimeout(100);
    assert.equal(await p.locator('#maintName').inputValue(),'주차장 LED 등기구 교체');
    await p.evaluate(async()=> (await import('/js/features/dashboard.js')).cancelMaintEdit());
    await p.locator('[data-action=deleteMaintHistory]').first().click();
    assert.ok(await p.locator('#uiModal').isVisible());
    await p.locator('#modalCancel').click();
    assert.equal(await p.locator('.maint-record-row').count(),4,'취소하면 원본 보존');
    evidence.interactions.push('보수 상세 Enter 열기, 수정 폼 원본 로드, 삭제 취소');

    await tab('tabSafety');
    assert.equal(await p.locator('.insp-completed').count(),1);
    assert.equal(await p.locator('.insp-completed').evaluate(e=>e.open),false);
    assert.equal(await p.locator('#safetyListArea > .insp-row').count(),5);
    const manage=p.locator('#safetyListArea > .insp-row .insp-more summary').first();
    await manage.focus(); await p.keyboard.press('Enter');
    assert.equal(await p.locator('#safetyListArea > .insp-row .insp-more').first().evaluate(e=>e.open),true);
    assert.ok(await manage.evaluate(e=>parseFloat(getComputedStyle(e).outlineWidth)>=1.5),'글자 확대에서도 키보드 포커스 표시');
    await p.locator('#safetyListArea > .insp-row [data-action=editSafetyCheck]').first().click();
    assert.equal(await p.locator('#safetyName').inputValue(),'승강기 자체점검');
    await p.evaluate(async()=> (await import('/js/features/dashboard.js')).cancelSafetyEdit());
    await p.locator('#safetyListArea > .insp-row .insp-txt[data-op=evidence]').first().click();   // '관리' 안의 증빙 — 휴대폰용 줄 단추(.insp-open)는 PC 에서 숨어 있다
    await p.waitForTimeout(100);
    assert.ok(await p.locator('#wfEvidenceNote').isVisible(),'증빙 편집 화면 연결');
    await p.keyboard.press('Escape');
    // 12-02: 목록의 완료는 증빙 창으로 간다(실제 점검일 필수 — QA 12-01 §3). 날짜를 넣고 저장해야 완료된다
    await p.locator('#safetyListArea > .insp-row .insp-done-btn[data-complete="1"]').first().click();
    await p.locator('#wfEvidenceDate').fill('2026-11-27');
    await p.locator('[data-op=saveEvidence]').click();
    await p.waitForTimeout(300);
    assert.equal(await p.evaluate(()=>window.__rows('legalCheckups')[0].completed),true,'완료가 실제 가짜 DB에 저장');
    await p.evaluate(async()=> (await import('/js/features/dashboard.js')).initDashboardListeners());
    await p.locator('.insp-completed > summary').click();
    await p.locator('.insp-completed [data-action=reopenSafetyCheck][data-id=check-0]').click();
    await p.locator('#modalConfirm').click();
    assert.equal(await p.evaluate(()=>window.__rows('legalCheckups')[0].completed),false,'재개가 실제 가짜 DB에 저장');
    await p.evaluate(async()=> (await import('/js/features/dashboard.js')).initDashboardListeners());
    await p.locator('.insp-completed > summary').click();
    await manage.click();
    await p.locator('#safetyListArea > .insp-row [data-action=deleteSafetyCheck]').first().click();
    await p.locator('#modalCancel').click();
    await manage.click();
    await p.locator('.insp-completed > summary').focus(); await p.keyboard.press('Enter');
    assert.equal(await p.locator('.insp-completed .insp-row').count(),2);
    await p.locator('.insp-completed > summary').click();
    evidence.interactions.push('점검 관리·완료 기록 Enter 펼치기, 수정 폼, 증빙 열기/Escape, 완료·재개 저장, 삭제 취소');
    await p.evaluate(async()=>{
        const row=window.__rows('legalCheckups')[0]; const original=row.name;
        row.name='<img src=x onerror="window.__bad=1">';
        const dash=await import('/js/features/dashboard.js'); dash.initDashboardListeners();
        if(document.querySelector('.insp-name').textContent!==row.name || document.querySelector('.insp-name img')) throw Error('점검 이름 HTML 미이스케이프');
        row.name=original; dash.initDashboardListeners();
    });
    evidence.cases.push('점검 이름 HTML 문자 이스케이프');
    await p.evaluate(async()=>{
        const { db }=await import('/js/api/firebase.js'); const original=db.collection;
        const dash=await import('/js/features/dashboard.js');
        db.collection=(...args)=>{
            const top=original(...args);
            if(args[0]!=='apartments') return top;
            return {...top,doc(...dargs){const doc=top.doc(...dargs); return {...doc,collection(name){
                const col=doc.collection(name);
                if(!['legalCheckups','maintHistory'].includes(name)) return col;
                const q={...col,onSnapshot(_cb,fail){fail(Error('검사: 연결 실패'));return()=>{};}};
                q.orderBy=q.limit=()=>q; return q;
            }};}};
        };
        try {
            dash.initDashboardListeners();
            for(const id of ['safetyListArea','maintHistoryList']) if(!document.querySelector('#'+id+' [role=alert]')?.textContent.includes('불러오지 못했습니다')) throw Error('조회 실패 안내 누락: '+id);
        } finally {db.collection=original;dash.initDashboardListeners();}
    });
    evidence.cases.push('점검·보수 초기 조회 중 안내, 실제 구독 실패 콜백 → 화면 오류 안내');

    await tab('tabToday'); await p.evaluate(()=>window.__fieldFeed());
    assert.equal(await p.locator('#todayFeed details[data-feed-group]').count(),2,'예정/참고는 접는 목록');
    assert.equal(await p.locator('#todayFeed details[open]').count(),0);
    await p.locator('[data-feed-group=upcoming] > summary').focus(); await p.keyboard.press('Enter');
    await p.evaluate(async()=> (await import('/js/features/today.js')).renderTodayFeed());
    assert.equal(await p.locator('[data-feed-group=upcoming]').evaluate(e=>e.open),true,'재렌더 후 사용자의 열림 상태 유지');
    assert.equal(await p.evaluate(()=>document.activeElement?.parentElement?.dataset.feedGroup),'upcoming','재렌더 후 접기 버튼 포커스 유지');
    await p.locator('[data-feed-group=upcoming] > summary').click();
    await p.locator('[data-action=resolveTodayComplaint]').first().click();
    assert.ok(await p.locator('#uiModal').isVisible());
    await p.locator('#modalCancel').click();
    assert.equal(await p.locator('[data-action=resolveTodayComplaint]').count(),2);
    await p.locator('#todayFeed .tdy-more[data-tab=tab2]').click();
    assert.ok(await p.locator('#tab2').evaluate(e=>e.classList.contains('active')));
    await tab('tabToday'); await p.evaluate(()=>window.__fieldFeed());
    await p.locator('.tdy-hd-link').filter({ visible: true }).first().click();   // 소장 모바일 화면이 같은 링크를 하나 더 둔다(숨김)
    assert.ok(await p.locator('#tabDash').evaluate(e=>e.classList.contains('active')));
    evidence.interactions.push('오늘 예정 Enter, 열림 상태 보존, 민원 완료 취소, 더 보기·전체 현황 이동');
    await p.waitForTimeout(3000); // 검토 캡처에 이전 작업의 알림이 남지 않도록 기다린다.

    for (const width of [1440,1280,820,640,390,320]) {
        await p.setViewportSize({width,height:900});
        for (const font of ['normal','xlarge']) {
            await p.locator(`.sb-fs-btn[data-size=${font}]`).evaluate(e=>e.click());
            for (const screen of ['tab2','tabMaint','tabSafety','tabToday']) {
                await tab(screen);
                if(screen==='tabToday') await p.evaluate(()=>window.__fieldFeed());
                const measured = await p.locator('#'+screen).evaluate(el=>{
                    const pane=el.getBoundingClientRect();
                    const nodes=[...el.querySelectorAll('.record-dateheader, .record-date-picker input, .record-date-actions, .maint-record-row, .maint-row-cat-chip, .insp-row, #todayFeed, #todayFeed .tdy-r')].filter(e=>e.getClientRects().length);
                    const bad=nodes.filter(e=>{const r=e.getBoundingClientRect();return r.left<pane.left-1 || r.right>pane.right+1;}).map(e=>e.className||e.id);
                    return {bad,scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth};
                });
                assert.deepEqual(measured.bad,[],`${width}/${font}/${screen} 영역 넘침`);
                assert.ok(measured.scroll<=measured.client+1,`${width}/${font} 가로 스크롤`);
                if(width===1440 && font==='normal') {
                    const contrast=await p.locator('#'+screen).evaluate(root=>{
                        const rgb=s=>[...s.matchAll(/[\d.]+/g)].map(m=>Number(m[0]));
                        const lum=c=>c.slice(0,3).map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((a,x,i)=>a+x*[.2126,.7152,.0722][i],0);
                        const bad=[]; let tested=0,min=Infinity;
                        const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
                        for(let n; (n=walker.nextNode());) {
                            if(!n.textContent.trim()) continue;
                            const el=n.parentElement,range=document.createRange(); range.selectNode(n);
                            if(!range.getBoundingClientRect().width || ['STYLE','SCRIPT'].includes(el.tagName)) continue;
                            const st=getComputedStyle(el),fg=rgb(st.color);
                            let bg=[255,255,255];
                            for(let parent=el;parent;parent=parent.parentElement) {
                                const c=rgb(getComputedStyle(parent).backgroundColor);
                                if(c.length===3 || c[3]===1) {bg=c;break;}
                            }
                            const l1=lum(fg),l2=lum(bg),ratio=(Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05);
                            const large=parseFloat(st.fontSize)>=24 || (parseFloat(st.fontSize)>=18.66 && Number(st.fontWeight)>=700);
                            min=Math.min(min,ratio); tested++;
                            if(ratio<(large?3:4.5)) bad.push({text:n.textContent.trim().slice(0,40),ratio,color:st.color});
                        }
                        return {tested,min,bad};
                    });
                    assert.deepEqual(contrast.bad,[],`${screen} 표시 글자 대비`);
                    evidence.cases.push(`${screen}: 표시 글자 ${contrast.tested}개 대비 검사, 최소 ${contrast.min.toFixed(2)}:1`);
                }
                if(screen==='tabMaint') {
                    const chips=await p.locator('.maint-row-cat-chip').evaluateAll(es=>es.map(e=>{const r=document.createRange();r.selectNodeContents(e);return [...r.getClientRects()].length;}));
                    assert.ok(chips.every(n=>n===1),`${width}/${font} 분류는 낱자 줄바꿈 없이 한 줄`);
                }
                if(screen==='tab2' && width>=1280) {
                    const pos=await p.evaluate(()=>({a:document.querySelector('.record-date-picker').getBoundingClientRect().right,b:document.querySelector('.record-date-actions').getBoundingClientRect().left,
                        inBottom:document.querySelector('#recordDatePicker').getBoundingClientRect().bottom,navBottom:document.querySelector('.record-date-nav').getBoundingClientRect().bottom}));
                    assert.ok(pos.a<pos.b,'날짜 선택 왼쪽·이동 오른쪽');
                    assert.ok(Math.abs(pos.inBottom-pos.navBottom)<=1,`${font} 날짜 칸과 이동 버튼 한 줄(${pos.inBottom} vs ${pos.navBottom})`);
                }
                const targets = screen==='tab2' ? '.record-date-actions button, #recordDatePicker'
                    : screen==='tabMaint' ? '.maint-row-name, .maint-row-act-btn'
                    : screen==='tabSafety' ? '.insp-done-btn, .insp-more > summary, .insp-completed > summary'
                    : '#todayFeed button, #todayFeed summary, .tdy-hd-link';
                const short=await p.locator(targets).evaluateAll(es=>es.filter(e=>e.getClientRects().length && e.getBoundingClientRect().height<43.9).map(e=>e.textContent));
                assert.deepEqual(short,[],`${width}/${font}/${screen} 최소 44px 타겟`);
                if(font==='normal' && [1440,390].includes(width)) await p.screenshot({path:`${out}/${screen}-${width}.png`});
                evidence.widths.push(`${width}/${font}/${screen}`);
            }
        }
    }
    assert.deepEqual(app.errs,[],'실제 화면 pageerror');
    evidence.cases.push('실제 DOM: 날짜·접기·분류·이동·키보드·44px·6폭×2글자×4화면');
    console.log(`PASS: ${evidence.widths.length} 화면 조합, ${evidence.interactions.length} 동작 묶음`);
} finally {
    await writeFile(`${out}/results.json`,JSON.stringify(evidence,null,2));
    await app?.close(); await browser.close();
}
