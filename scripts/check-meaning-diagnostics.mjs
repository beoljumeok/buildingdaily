// Edge의 실제 IndexedDB로 실패 응답 원문·오류 경로·영속성·계정/현장 격리·20건 상한을 검사.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {openFakeApp} from './lib/fake-app.mjs';
const browser=await chromium.launch({channel:'msedge',headless:true});let app;
try{
 app=await openFakeApp(browser);
 const result=await app.page.evaluate(async()=>{
  const m=await import('/js/features/recordMeaning.js'),fb=await import('/js/api/firebase.js');
  const uid=fb.auth.currentUser.uid,apt=fb.APT_ID,original=window.fetch;
  const raw='{"error":"가상 응답 제한: 원문을 보존해야 함"}';
  let calls=0;
  window.fetch=async(url,opts)=>{
   if(!opts?.body?.includes('"classification":true'))return original(url,opts);
   calls++;return new Response(raw,{status:429,headers:{'Content-Type':'application/json'}});
  };
  const rejected=await m.analyzeMeaning('진단 보존용 가상 문장').then(()=>false,e=>!!e.diagnosticId);
  let logs=await m.readMeaningDiagnostics(),log=logs[0];
  const out={rejected,calls,rawPreserved:log.attempts[0].primary.raw===raw&&log.attempts[0].verification.raw===raw,reason:log.issues[0].code==='proxy_http'&&log.issues[0].status===429&&log.issues[0].lineIndex===0,context:log.uid===uid&&log.aptId===apt,noCredentials:!JSON.stringify(log).includes('Bearer ')};
  fb.setAptId('diagnostic-other-site');out.site=(await m.readMeaningDiagnostics()).length===0;fb.setAptId(apt);
  const old=Object.getOwnPropertyDescriptor(fb.auth,'currentUser');
  Object.defineProperty(fb.auth,'currentUser',{configurable:true,get:()=>({uid:'diagnostic-other-user',getIdToken:async()=> 'fake'})});
  out.user=(await m.readMeaningDiagnostics()).length===0;Object.defineProperty(fb.auth,'currentUser',old);
  const badRaw=JSON.stringify({lines:[{index:0,quote:'펌프 정상 확인',facilities:[{facility:'기계설비',subject:'펌프',role:'state',state:'normal',evidence:'펌프 정상',note:'펌프 정상'}],events:[]},{index:1,quote:'본사 직원과 통화',facilities:[],events:[{kind:'call',agent:'',agentType:'author',recipient:'원문에 없는 상대',recipientType:'hq',direction:'with',state:'occurred',evidence:'본사 직원과 통화'}]}]});
  window.fetch=async(url,opts)=>{
   let body={};try{body=JSON.parse(opts?.body||'{}');}catch{}
   if(!body.classification)return original(url,opts);
   const input=JSON.parse(body.prompt.slice(body.prompt.lastIndexOf('입력 JSON: ')+'입력 JSON: '.length));
   const primary=JSON.parse(badRaw).lines;
   const text=body.quality==='high'?JSON.stringify({lines:input.map((text,index)=>({index,facilities:text==='펌프 정상 확인'?[{facility:'기계설비',role:'state',state:'normal',evidence:text}]:[],events:text==='펌프 정상 확인'?[]:[{kind:'call',agent:'',agentType:'author',recipient:'본사 직원',recipientType:'hq',direction:'with',state:'occurred',evidence:text}]}))}):JSON.stringify({lines:input.map((quote,index)=>({...primary.find(x=>x.quote===quote),index}))});
   return new Response(JSON.stringify({text}),{headers:{'Content-Type':'application/json'}});
  };
  const partial=await m.analyzeMeaning('펌프 정상 확인\n본사 직원과 통화');logs=await m.readMeaningDiagnostics();log=logs.find(x=>x.input[0]==='펌프 정상 확인');
  out.modelRaw=JSON.stringify(JSON.parse(log.attempts[0].primary.raw))===badRaw&&log.issues.some(x=>x.lineIndex===1&&x.path==='events[0].recipient');
  out.partial=partial.lines[0].checkedFacilities[0].status==='정상'&&partial.lines[1].processing.failedScopes.join()==='events';
  window.fetch=async(url,opts)=>opts?.body?.includes('"classification":true')?new Response(raw,{status:429}):original(url,opts);
  for(let i=0;i<21;i++)await m.analyzeMeaning('진단 상한용 가상 문장 '+i).catch(()=>{});
  logs=await m.readMeaningDiagnostics();out.cap=logs.length===20&&!logs.some(x=>x.input[0]==='진단 보존용 가상 문장');
  const transaction=IDBDatabase.prototype.transaction;
  try{
   IDBDatabase.prototype.transaction=function(){throw new Error('가상 저장소 장애');};
   const error=await m.analyzeMeaning('진단 메모리 대체 가상 문장').catch(e=>e);
   out.memoryFallback=error.diagnosticStorage==='memory'&&(await m.readMeaningDiagnostics()).some(x=>x.input[0]==='진단 메모리 대체 가상 문장');
  }finally{IDBDatabase.prototype.transaction=transaction;}
  window.fetch=original;return out;
 });
 const identity=await app.page.evaluate(async()=>{const fb=await import('/js/api/firebase.js');return{uid:fb.auth.currentUser.uid,aptId:fb.APT_ID};});
 await app.page.reload({waitUntil:'networkidle'});
 result.persisted=await app.page.evaluate(async identity=>{const fb=await import('/js/api/firebase.js');Object.defineProperty(fb.auth,'currentUser',{configurable:true,get:()=>({uid:identity.uid,getIdToken:async()=> 'fake'})});fb.setAptId(identity.aptId);const m=await import('/js/features/recordMeaning.js');const logs=await m.readMeaningDiagnostics();return logs.length===20&&logs.every(x=>x.attempts[0].primary.raw.includes('가상 응답 제한'));},identity);
 assert.equal(result.calls,2);for(const [key,value]of Object.entries(result))if(key!=='calls')assert.equal(value,true,key);
 assert.equal(app.errs.length,0,app.errs.join('\n'));console.log('PASS local raw diagnostics, HTTP cause/index, IndexedDB reload, identity isolation, bounded20',JSON.stringify(result));
}finally{await app?.close();await browser.close();}
