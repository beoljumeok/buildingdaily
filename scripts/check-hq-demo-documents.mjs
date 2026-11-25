// 데모와 현장 미리보기가 같은 현행 양식을 사용하는지 실제 DOM으로 확인한다.
// node scripts/check-hq-demo-documents.mjs [--mutation-template]
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const out=process.env.HQ_DOCUMENT_OUT || 'scratch/hq-documents';
await mkdir(out,{recursive:true});
const mut=process.argv.includes('--mutation-template') ? ['hq.js','if (state.hqDemo) {\r\n        const site', 'if (false) {\r\n        const site'] : null;
const browser=await chromium.launch({channel:'msedge',headless:true});
const results={cases:[],layouts:[],mutation:!!mut};
let baseline=null;
if(process.env.HQ_DOC_BASELINE) {
    const root=process.env.HQ_DOC_BASELINE;
    const doc=await readFile(`${root}/public/js/features/docs.js.before`,'utf8');
    const exp=await readFile(`${root}/public/js/features/expenses.js.before`,'utf8');
    baseline={doc:doc.slice(doc.indexOf('function generateHWPDoc()'),doc.indexOf('async function uploadDocImages')),exp:exp.slice(exp.indexOf('function previewExpDoc(silent)'),exp.indexOf('async function updateApprovedExp'))};
}
let app;
try {
    app=await openFakeApp(browser,mut);
    assert.ok(app.hit(),'머테이션이 실제 소스에 적용되어야 한다');
    const p=app.page;
    if(baseline) {
        const same=await p.evaluate(async baseline=>{
            const {state}=await import('/js/store.js'),doc=await import('/js/features/docs.js'),exp=await import('/js/features/expenses.js');
            const dom=await import('/js/utils/dom.js'),date=await import('/js/utils/date.js'),text=await import('/js/utils/text.js'),blocks=await import('/js/features/documentBlocks.js'),fb=await import('/js/api/firebase.js');
            const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO/aP1MAAAAASUVORK5CYII=';
            doc.restoreDocFromRawData({docNo:'검토-2026-12',docDrafter:'검토용 담당',docDraftDate:date.getTodayStr(),docExecuteDate:date.getTodayStr(),docTitle:'비교 검사',docPurpose:'첫 문단.\n둘째 문단.',docItems:[{label:'대상',value:'공용부 조명'},{label:'금액',value:'1320000',vatSeparate:true}],docTableRows:[{name:'검토용 업체',amt:'1320000',note:'VAT 별도',highlight:true}],docPhotos:[png]});
            state.docBodyBlocks=[{type:'text',text:'본문 블록 검증'}];
            doc.generateHWPDoc();
            const docNow=document.getElementById('docPreviewArea').innerHTML;
            const oldDoc=new Function('state','escHtml','getAptName','numToKorean','formatNumber','renderDocumentBlocks',baseline.doc+'; return generateHWPDoc;')(state,dom.escHtml,fb.getAptName,text.numToKorean,date.formatNumber,blocks.renderDocumentBlocks);
            oldDoc();
            exp.restoreExpenseFromRawData({expDate:date.getTodayStr(),expTitle:'비교 검사',expAmount:1980000,expNote:'첫 줄\n둘째 줄',expPhotos:[png]});
            const expNow=document.getElementById('expPreviewArea').innerHTML;
            const oldExp=new Function('state','uiAlert','readExpAmount','html','nl2br','numToKorean','formatNumber','getAptName','escHtml',baseline.exp+'; return previewExpDoc;')(state,dom.uiAlert,()=>1980000,dom.html,dom.nl2br,text.numToKorean,date.formatNumber,fb.getAptName,dom.escHtml);
            oldExp(true);
            return {official:docNow===document.getElementById('docPreviewArea').innerHTML,expense:expNow===document.getElementById('expPreviewArea').innerHTML};
        },baseline);
        assert.deepEqual(same,{official:true,expense:true},'양식 분리 전/후 실제 현장 렌더 DOM 동일');
        results.cases.push('분리 전 실제 현장 생성기 사본과 기안/지출 DOM 동일(문단·항목·비교견적·사진 포함)');
    }
    await p.evaluate(async()=>{
        const {state}=await import('/js/store.js');
        const doc=await import('/js/features/docs.js');
        const exp=await import('/js/features/expenses.js');
        const date=await import('/js/utils/date.js');
        const raw={docNo:'검토-2026-12',docDrafter:'검토용 담당',docDraftDate:date.getTodayStr(),docExecuteDate:date.getTodayStr(),docTitle:'작성 중인 기안 보존 확인',docPurpose:'현재 입력 내용입니다.',docRetention:'5년',docAttach:'견적서 1부',docItems:[{label:'대상',value:'공용부 조명'},{label:'금액',value:'1320000',vatSeparate:true}],docTableRows:[{name:'검토용 업체',amt:'1320000',note:'VAT 별도',highlight:true}],docPhotos:[]};
        doc.restoreDocFromRawData(raw);
        exp.restoreExpenseFromRawData({expDate:date.getTodayStr(),expTitle:'작성 중인 지출 보존 확인',expAmount:1980000,expNote:'검토용 비고',expPhotos:[]});
        state.docBodyBlocks=[{type:'text',text:'작성 중인 본문 블록'}];
        state.currentExpPhotos=[];
        window.__docSnapshot=()=>JSON.stringify({
            inputs:[...document.querySelectorAll('#tab4 input,#tab4 textarea,#tab8 input,#tab8 textarea,#tabNotice input,#tabNotice textarea')].map(e=>[e.id,e.value,e.checked]),
            state:{docPhotos:state.currentDocPhotos,expPhotos:state.currentExpPhotos,blocks:state.docBodyBlocks,notice:state.notice},
            previews:['docPreviewArea','expPreviewArea'].map(id=>document.getElementById(id).innerHTML),
            editing:[state.editingApprovedDocId,state.editingApprovedExpId]
        });
        window.__keptDraft=window.__docSnapshot();
        document.getElementById('mainDashboard').style.display='none';
        document.getElementById('hqScreen').style.display='flex';
        state.hqDemo=true;
        const hq=await import('/js/features/hq.js');
        await hq.onHqEnter();
        await hq.openHqSite({dataset:{aptId:'demo-0',hqtab:'approval'}});
    });
    for(const [id,kind,heading] of [['approval-0','official','기 안 용 지'],['approval-0-exp','expense','지출품의서'],['approval-0-notice','notice','관리단 정기집회 소집 공고']]) {
        await p.locator(`.hqm-record-link[data-id="${id}"]`).click();
        assert.equal(await p.locator('#hqmDrawer .hqm-document-frame').count(),1,'데모 문서는 현행 양식 미리보기');
        const frame=await (await p.locator('.hqm-document-frame').elementHandle()).contentFrame();
        await frame.waitForSelector('.paper');
        assert.ok((await frame.locator('body').innerText()).includes(heading),`${kind} 양식 제목`);
        assert.equal(await p.locator('.hqm-document-frame').getAttribute('sandbox'),'allow-same-origin','문서 스크립트 실행은 허용하지 않음');
        const same=await p.evaluate(async({id,kind})=>{
            const {demoSiteData}=await import('/js/features/hq-demo.js');
            const r=demoSiteData('demo-0').approvals.find(r=>r.id===id),b=r.body;
            let generated;
            const name=(await import('/js/store.js')).state.hqSites.find(s=>s.aptId==='demo-0').name;
            if(kind==='official') generated=(await import('/js/features/docs.js')).buildOfficialDocHtml({docTitle:b.title,docNo:b.number,docDrafter:b.drafter,docDraftDate:b.draftDate,docExecuteDate:b.executeDate,docPurpose:b.purpose,docRetention:b.retention,docAttach:b.attachment,docItems:b.items,docTableRows:b.table.map(row=>({...row,amt:String(row.amount).replace(/[^\d.-]/g,'')}))},name);
            else if(kind==='expense') generated=(await import('/js/features/expenses.js')).buildExpenseDocHtml({expTitle:b.title,expDate:b.expDate,expNote:b.note,expAmount:b.amount,demoAttachmentNote:'데모 첨부 예시 · 실제 품의서 파일은 포함하지 않습니다.'},name);
            else generated=(await import('/js/features/notice.js')).buildNoticeHtml({...b,sk:b.skeleton,style:b.style||'a',no:b.number||'시연 공고',postEnd:b.postEnd||b.date,agenda:b.agenda||[],asks:b.asks||[]},name);
            const expected=document.createElement('div');expected.innerHTML=String(generated);
            return document.querySelector('.hqm-document-frame').contentDocument.querySelector('.paper').innerHTML===expected.innerHTML;
        },{id,kind});
        assert.ok(same,`${kind} 실제 현장 생성기와 DOM 동일`);
        for(const width of [1440,820,390,320]) {
            await p.setViewportSize({width,height:1000});
            await p.waitForTimeout(150);
            const bounds=await p.evaluate(()=>{
                const paper=document.querySelector('.hqm-paper-window'),size=document.querySelector('.hqm-paper-size'),iframe=document.querySelector('.hqm-document-frame'),drawer=document.querySelector('#hqmDrawer');
                return {paper:paper.getBoundingClientRect().width,size:size.getBoundingClientRect().width,drawer:drawer.getBoundingClientRect().width,window:window.innerWidth,inside:iframe.contentDocument.documentElement.scrollWidth};
            });
            assert.ok(bounds.size<=bounds.paper+1 && bounds.drawer<=bounds.window+1,`${kind}/${width} 화면 맞춤`);
            assert.ok(bounds.inside<=795,`${kind} A4 내용 넘침`);
            await p.locator('.hqm-document-size').click();
            assert.equal(await p.locator('.hqm-document-size').getAttribute('aria-pressed'),'true');
            assert.ok(await p.locator('.hqm-paper-window').evaluate(e=>e.scrollWidth>=794),'원본 크기로 확대');
            await p.locator('.hqm-document-size').click();
            assert.equal(await p.locator('.hqm-document-size').getAttribute('aria-pressed'),'false');
            results.layouts.push({kind,width,...bounds});
            if([1440,390].includes(width)) {
                await p.locator('.hqm-document-toolbar').scrollIntoViewIfNeeded();
                await p.screenshot({path:`${out}/${kind}-${width}.png`});
            }
        }
        const paperPage=await browser.newPage({viewport:{width:794,height:1123}});
        await paperPage.setContent(await frame.content());
        await paperPage.screenshot({path:`${out}/${kind}-paper.png`,fullPage:true});
        await paperPage.close();
        await p.locator('.hqm-document-size').focus();
        await p.keyboard.press('Enter');
        assert.equal(await p.locator('.hqm-document-size').getAttribute('aria-pressed'),'true','키보드 원본 크기 전환');
        await p.keyboard.press('Enter');
        await frame.locator('.paper').click({position:{x:100,y:100}});
        await p.keyboard.press('Escape');
        assert.equal(await p.locator('#hqmDrawer').evaluate(e=>e.open),false,'Escape로 문서 닫기');
        assert.equal(await p.evaluate(()=>window.__docSnapshot()),await p.evaluate(()=>window.__keptDraft),'데모 열람은 작성 중인 문서·본문·사진·편집 상태 보존');
        results.cases.push(`${kind}: 현행 생성기 DOM 일치, 4폭 맞춤/원본, Escape, 기존 작성 상태 보존`);
    }
    const safe=await p.evaluate(async()=>{
        const d=await import('/js/features/docs.js'),e=await import('/js/features/expenses.js'),n=await import('/js/features/notice.js');
        const bad='<img src=x onerror="window.__injected=1">';
        const box=document.createElement('div');
        const bodies=[d.buildOfficialDocHtml({docTitle:bad,docPurpose:bad,docItems:[{label:bad,value:bad}],docTableRows:[{name:bad,amt:'1',note:bad}]},bad),e.buildExpenseDocHtml({expTitle:bad,expNote:bad,expAmount:1},bad),n.buildNoticeHtml({title:bad,sk:'meeting',style:'a',agenda:[bad],asks:[bad]},bad)];
        return bodies.every(body=>{box.innerHTML=String(body);return !box.querySelector('img[onerror]') && box.textContent.includes(bad);});
    });
    assert.ok(safe,'공유 양식 생성기의 제목·항목·사이트 이름 이스케이프');
    results.cases.push('세 양식의 제목·항목·발신명 HTML 이스케이프');
    assert.deepEqual(app.errs,[],'문서 열람·리사이즈 pageerror 없음');
    console.log(`PASS: 현행 양식 3종, ${results.layouts.length}폭 조합, 원본/맞춤·작성 상태 보존·이스케이프`);
} finally {
    await writeFile(`${out}/results.json`,JSON.stringify(results,null,2));
    await app?.close();await browser.close();
}
