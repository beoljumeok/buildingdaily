// 표준 공고문: 짧으면 본문 중앙, 길면 위부터. 제목/날짜/서명과 인쇄 분할을 확인한다.
// node scripts/check-notice-layout.mjs [--mutation-top]
import assert from 'node:assert/strict';
import { mkdir,writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';
const out=process.env.NOTICE_LAYOUT_OUT||'scratch/notice-layout';
const pdfDir=process.env.NOTICE_PDF_TMP||'scratch/notice-layout-pdfs';
await mkdir(out,{recursive:true});await mkdir(pdfDir,{recursive:true});
const mut=process.argv.includes('--mutation-top')?['notice.js','align-content: center;','align-content: start;']:null;
const browser=await chromium.launch({channel:'msedge',headless:true});
let app;
const evidence={cases:[],mutation:!!mut};
try {
    app=await openFakeApp(browser,mut);assert.ok(app.hit(),'머테이션 적용 확인');
    const p=await browser.newPage({viewport:{width:794,height:1123}});
    let first;
    for(const [name,count] of [['short',1],['medium',4],['long',8],['overflow',28]]) {
        const source=await app.page.evaluate(async({name,count})=>{
            const {buildNoticeHtml}=await import('/js/features/notice.js');
            const asks=Array.from({length:count},(_,i)=>name==='overflow'
                ? `확인 ${i+1}: 시설 점검을 위해 공용부 출입을 협조해 주시고 불편 사항은 관리사무소에 알려 주시기 바랍니다. 점검 이후 각 시설이 정상 작동하는지 다시 확인해 주세요.`
                : `확인 ${i+1}: 점검 후 시설 상태를 확인해 주세요.`);
            if(name==='overflow') asks.push('최종 본문 확인 표시 9876');
            return buildNoticeHtml({sk:'event',style:'a',no:'검토-12',title:'공용시설 점검 안내',what:'공용시설 점검이 예정되어 있습니다. 아래 내용을 확인해 주세요.',date:'2026-10-20',start:'09:00',end:'12:00',target:'건물 전체',postDate:'2026-10-12',postEnd:'2026-10-20',asks,agenda:[],signer:'관리사무소장'},'디자인 검토용 현장');
        },{name,count});
        await p.setContent(`<!doctype html><html lang="ko"><meta charset="utf-8"><style>body{margin:0;background:white}.paper{width:210mm;padding:10mm;box-sizing:border-box}@media print{.paper{width:auto;padding:0}body{margin:0}@page{size:A4;margin:10mm}}</style><div class="paper">${source}</div></html>`);
        const geometry=await p.evaluate(()=>{
            const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {top:r.top,bottom:r.bottom,height:r.height};};
            const body=document.querySelector('.bdn-body');
            return {title:rect('.bdn-hd'),frame:rect('.bdn-frame'),body:rect('.bdn-body'),inner:rect('.bdn-body-inner'),foot:rect('.bdn-foot'),padding:parseFloat(getComputedStyle(body).paddingTop)};
        });
        const gap=geometry.inner.top-geometry.body.top-geometry.padding;
        assert.ok(geometry.inner.bottom<geometry.foot.top-1,`${name}: 본문과 서명 겹침 없음`);
        if(name==='short') {
            assert.ok(gap>80,'짧은 본문은 위쪽에 붙지 않고 중앙으로 내려옴');first=geometry;
        } else if(name!=='overflow') {
            assert.ok(Math.abs(geometry.title.top-first.title.top)<1 && Math.abs(geometry.title.height-first.title.height)<1,'제목 위치 동일');
            assert.ok(Math.abs(geometry.foot.top-first.foot.top)<1,'한 장 안의 날짜·서명 위치 동일');
        } else assert.ok(gap<1,'한 장을 넘는 본문은 위쪽 여백부터 채움');
        const pdf=await p.pdf({path:`${pdfDir}/${name}.pdf`,format:'A4',margin:{top:'10mm',right:'10mm',bottom:'10mm',left:'10mm'},printBackground:true});
        const pages=(pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g)||[]).length;
        assert.ok(name==='overflow'?pages>=2:pages===1,`${name}: 페이지 분할 ${pages}`);
        await p.screenshot({path:`${out}/${name}-screen.png`,fullPage:true});
        evidence.cases.push({name,count,gap,pages,...geometry});
    }
    assert.ok(evidence.cases[2].gap<evidence.cases[0].gap,'내용이 늘수록 위쪽 여백이 줄어듦');
    await p.close();assert.deepEqual(app.errs,[]);
    console.log('PASS: 짧음/보통/많음 위치, 제목·서명 고정, 넘치는 본문 위부터·다음 페이지');
} finally {await writeFile(`${out}/results.json`,JSON.stringify(evidence,null,2));await app?.close();await browser.close();}
