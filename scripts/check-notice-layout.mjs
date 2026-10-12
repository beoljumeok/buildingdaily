// 설명문은 제목 아래, '- 아래 -' 이하만 짧을 때 내려온다. 실제 A4 인쇄 분할도 확인한다.
// node scripts/check-notice-layout.mjs [--mutation-top|--mutation-lead]
import assert from 'node:assert/strict';
import { mkdir,writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';
const out=process.env.NOTICE_LAYOUT_OUT||'scratch/notice-layout';
const pdfDir=process.env.NOTICE_PDF_TMP||'scratch/notice-layout-pdfs';
await mkdir(out,{recursive:true});await mkdir(pdfDir,{recursive:true});
const mut=process.argv.includes('--mutation-top')?['notice.js','align-self: center;','align-self: start;']:
    process.argv.includes('--mutation-lead')?['notice.js','grid-template-rows: auto 1fr; row-gap: 6mm;','grid-template-rows: auto auto; align-content: center; row-gap: 6mm;']:null;
const browser=await chromium.launch({channel:'msedge',headless:true});
let app;
const evidence={cases:[],mutation:!!mut};
try {
    app=await openFakeApp(browser,mut);assert.ok(app.hit(),'머테이션 적용 확인');
    const p=await browser.newPage({viewport:{width:794,height:1123}});
    let first;
    for(const [name,count] of [['short',1],['medium',4],['long',8],['long-lead',4],['overflow',28]]) {
        const source=await app.page.evaluate(async({name,count})=>{
            const {buildNoticeHtml}=await import('/js/features/notice.js');
            const asks=Array.from({length:count},(_,i)=>name==='overflow'
                ? `확인 ${i+1}: 시설 점검을 위해 공용부 출입을 협조해 주시고 불편 사항은 관리사무소에 알려 주시기 바랍니다. 점검 이후 각 시설이 정상 작동하는지 다시 확인해 주세요.`
                : `확인 ${i+1}: 점검 후 시설 상태를 확인해 주세요.`);
            if(name==='overflow') asks.push('최종 본문 확인 표시 9876');
            const what='공용시설 점검이 예정되어 있습니다. 아래 내용을 확인해 주세요.'.repeat(name==='long-lead'?5:1);
            return buildNoticeHtml({sk:'event',style:'a',no:'검토-12',title:'공용시설 점검 안내',what,date:'2026-10-20',start:'09:00',end:'12:00',target:'건물 전체',postDate:'2026-10-12',postEnd:'2026-10-20',asks,agenda:[],signer:'관리사무소장'},'디자인 검토용 현장');
        },{name,count});
        await p.setContent(`<!doctype html><html lang="ko"><meta charset="utf-8"><style>body{margin:0;background:white}.paper{width:210mm;padding:10mm;box-sizing:border-box}@media print{.paper{width:auto;padding:0}body{margin:0}@page{size:A4;margin:10mm}}</style><div class="paper">${source}</div></html>`);
        const geometry=await p.evaluate(()=>{
            const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {top:r.top,bottom:r.bottom,height:r.height};};
            const body=document.querySelector('.bdn-body');
            return {title:rect('.bdn-hd'),frame:rect('.bdn-frame'),body:rect('.bdn-body'),lead:rect('.bdn-lead'),inner:rect('.bdn-body-inner'),foot:rect('.bdn-foot'),padding:parseFloat(getComputedStyle(body).paddingTop),rowGap:parseFloat(getComputedStyle(body).rowGap)};
        });
        const gap=geometry.inner.top-geometry.lead.bottom-geometry.rowGap;
        assert.ok(Math.abs(geometry.lead.top-geometry.body.top-geometry.padding)<1,`${name}: 설명문은 제목 아래 작은 여백에 고정`);
        assert.ok(geometry.padding>=20 && geometry.padding<=25,'설명문 시작 여백 6mm');
        assert.ok(gap>=-1,`${name}: 설명문과 '- 아래 -' 사이 최소 6mm`);
        assert.ok(geometry.inner.bottom<geometry.foot.top-1,`${name}: 본문과 서명 겹침 없음`);
        if(name==='short') {
            assert.ok(gap>80,"짧을 때 '- 아래 -' 이하만 내려옴");first=geometry;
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
    assert.ok(evidence.cases[3].lead.height>evidence.cases[0].lead.height,'긴 설명문도 여러 줄로 자연 확장');
    console.log("PASS: 설명문 제목 아래 고정, '- 아래 -' 이하만 양에 따라 이동, 제목·서명·인쇄 분할");
} finally {await writeFile(`${out}/results.json`,JSON.stringify(evidence,null,2));await app?.close();await browser.close();}
