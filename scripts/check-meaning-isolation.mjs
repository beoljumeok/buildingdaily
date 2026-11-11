// 문장/항목 격리, 제한 재시도, 당사자 정책, 진단 원문 보존. 네트워크 없는 자체 검사.
import { reviewFixture } from './lib/meaning-review-fixture.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
let src=readFileSync(new URL('../public/js/features/recordMeaning.js',import.meta.url),'utf8');
if(process.env.MUT_ISOLATION==='1')src=src.replace('fact[scope] = partial[scope];','fact[scope] = [];');
if(process.env.MUT_ISOLATION==='2')src=src.replace('recipientType === \'author\'','recipientType === \'contractor\'');
if(process.env.MUT_ISOLATION==='3')src=src.replace('const scopes = before.processing.failedScopes','const scopes = []');
if(process.env.MUT_ISOLATION==='4')src=src.replace("raw: error.responseText ?? null","raw: null");
const m=await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'));
const processResponses=(p,v,lines,...rest)=>m.processMeaningResponses(p,{lines:v.lines.map(row=>reviewFixture(row,p.lines.find(x=>x.index===row.index),lines[row.index]))},lines,...rest);
const lines=['공용 배관 정상 확인','본사 직원과 통화, 펌프 누수 미확인','승강기 사용 교육 참석','펌프 소음 재발'];
const facility=(quote,state='normal')=>({facility:'기계설비',subject:quote,role:'state',state,evidence:quote,note:quote});
const event=quote=>({kind:'call',actor:'본사 직원',authority:false,direction:'with',state:'occurred',evidence:quote,agent:'',agentType:'author',recipient:'본사 직원',recipientType:'hq'});
const facts=()=>lines.map((quote,index)=>({index,quote,facilities:index===2?[]:[facility(quote,index===1?'uncertain':index===3?'abnormal':'normal')],events:index===1?[event(quote)]:[]}));
const reviews=()=>facts().map(x=>({index:x.index,facilities:x.facilities.map(f=>({facility:f.facility,role:f.role,state:f.state})),directive:x.index===1}));
let count=0;
const test=async(name,fn)=>{await fn();count++;console.log('PASS',name);};
await test('행위자·수신자 소속으로 권한 결정: 담당 직원 포함, 업체 의뢰 제외',()=>{
 for(const type of ['hq','management','owner','government']){
  assert(m.eventAuthority({kind:'instruction',direction:'from',agentType:type,recipientType:'author'}));
  assert(m.eventAuthority({kind:'call',direction:'with',agentType:'author',recipientType:type}));
  assert(!m.eventAuthority({kind:'instruction',direction:'from',agentType:type,recipientType:'contractor'}));
  assert(!m.eventAuthority({kind:'call',direction:'to',agentType:'author',recipientType:type}));
 }
 assert(!m.eventAuthority({kind:'call',direction:'with',agentType:'author',recipientType:'contractor'}));
});
await test('한 사건 근거 오류가 다른 문장·같은 문장 시설 판정을 버리지 않음',()=>{
 const p=facts();p[1].events[0].recipient='원문에 없는 사람';
 const out=processResponses({lines:p},{lines:reviews()},lines);
 assert.equal(out.lines[0].checkedFacilities[0].status,'정상');assert.equal(out.lines[3].checkedFacilities[0].status,'이상');
 assert.equal(out.lines[1].checkedFacilities[0].status,'확인 필요');assert.deepEqual(out.lines[1].processing.failedScopes,['events']);
 assert.equal(out.errors[0].lineIndex,1);assert.equal(out.errors[0].path,'events[0].recipient');
});
await test('독립 판정·중복·누락도 해당 줄에만 적용',()=>{
 for(const alter of [v=>v.splice(1,1),v=>v.push({...v[1]}),v=>v[1].directive='yes']){
  const v=reviews();alter(v);const out=processResponses({lines:facts()},{lines:v},lines);
  assert.equal(out.lines[0].processing.state,'complete');assert.equal(out.lines[3].checkedFacilities[0].status,'이상');assert(out.lines[1].processing.failedScopes.includes('events'));
 }
 const p=facts();p[1].facilities={};const out=processResponses({lines:p},{lines:reviews()},lines);assert(out.lines[1].reviewDirective===false);assert.deepEqual(out.lines[1].processing.failedScopes,['facilities']);
});
await test('본사 담당자 authority:false를 당사자 정책으로 바로잡고 미확인 누수만 보류',()=>{
 const out=processResponses({lines:facts()},{lines:reviews()},lines);
 assert(m.directiveFact(out.lines[1]));assert(!out.lines[1].reviewDirective);assert.equal(out.lines[1].reviewReasons[0].code,'input_uncertain');
});
const inputs=opts=>JSON.parse(opts.prompt.slice(opts.prompt.lastIndexOf('입력 JSON: ')+'입력 JSON: '.length));
function responder({bad=false,permanent=false,disagree=false,calls=[]}={}){
 return async opts=>{const input=inputs(opts),high=opts.quality==='high';calls.push({input,high,prompt:opts.prompt});
  const rows=input.map((quote,index)=>{const original=lines.indexOf(quote);const x=structuredClone(high?reviews()[original]:facts()[original]);x.index=index;
   if(original===1&&(!high)&&(bad&&(permanent||input.length>1)))x.events[0].recipient='가짜 상대';
   if(original===1&&high&&disagree&&(permanent||input.length>1))x.directive=false;
   return high?reviewFixture(x,facts()[original],quote):x;
  });return JSON.stringify({lines:rows});
 };
}
await test('실패 문장만 한 번 재시도, 원문과 원래 번호·오류 필드를 보존',async()=>{
 const calls=[],out=await m.resolveMeaning(lines,responder({bad:true,calls}));
 assert.equal(calls.length,4);assert.deepEqual(calls.slice(2).map(x=>x.input),[[lines[1]],[lines[1]]]);assert(calls[2].prompt.includes('재검토 자료 JSON:'));assert(calls[2].prompt.includes('events[0].recipient'));assert(out.diagnostics.attempts[1].retryContext);
 assert.deepEqual(out.lines.map(x=>x.processing.state),['complete','recovered','complete','complete']);
 assert(out.lines[1].reviewDirective===false);assert.equal(out.diagnostics.attempts[0].primary.raw.includes('가짜 상대'),true);
 const error=out.diagnostics.issues.find(x=>x.code==='ungrounded_party');assert.equal(error.lineIndex,1);assert.equal(error.path,'events[0].recipient');assert.deepEqual(out.diagnostics.attempts[1].lineIndices,[1]);
});
await test('정보 부족은 AI 재질문하지 않음, 불일치만 한 번 재시도',async()=>{
 let calls=[],out=await m.resolveMeaning(lines,responder({calls}));assert.equal(calls.length,2);assert.equal(out.lines[1].checkedFacilities[0].status,'확인 필요');
 calls=[];out=await m.resolveMeaning(lines,responder({disagree:true,calls}));assert.equal(calls.length,4);assert.equal(out.lines[1].processing.state,'recovered');assert(out.diagnostics.issues.some(x=>x.code==='decision_disagreement'));
});
await test('반복 실패도 한 문장·한 항목만 실패 상태, 정상·이상 형제 유지',async()=>{
 const calls=[],out=await m.resolveMeaning(lines,responder({bad:true,permanent:true,calls}));assert.equal(calls.length,4);assert.equal(out.lines[1].processing.state,'failed');
 assert.equal(out.lines[0].checkedFacilities[0].status,'정상');assert.equal(out.lines[3].checkedFacilities[0].status,'이상');assert.equal(out.lines[1].checkedFacilities[0].status,'확인 필요');
});
await test('HTTP 원문·상태 보존 및 4xx 반복 호출 금지',async()=>{
 let calls=0;const out=await m.resolveMeaning(lines,async()=>{calls++;throw Object.assign(new Error('quota'),{status:429,responseText:'{"error":"가상 호출 상한"}',code:'proxy_http'});});
 assert.equal(calls,2);assert.equal(out.diagnostics.attempts[0].primary.raw,'{"error":"가상 호출 상한"}');assert(out.diagnostics.issues.every(x=>x.status===429));
});
await test('전체 JSON 오류에도 문장 복구 최대3개/총8호출 상한',async()=>{
 let calls=0;const out=await m.resolveMeaning([...lines,'추가 문장'],async()=>{calls++;return '{invalid';});assert.equal(calls,8);assert.equal(out.diagnostics.attempts.length,4);assert.equal(out.lines.filter(x=>x.processing.retries===1).length,3);
});
await test('작업·교육/외부 소유 시설은 상태 미확인과 구별',()=>{
 for(const role of ['activity','external']){
  const p=facts(),v=reviews();p[0].facilities[0].role=role;v[0].facilities[0].role=role;
  const out=processResponses({lines:[p[0]]},{lines:[v[0]]},[lines[0]]);
  assert.deepEqual(m.meaningInspections(out),[]);assert.equal(out.lines[0].processing.state,'complete');
 }
});
await test('시설 재시도에서는 요청하지 않은 사건 오류를 만들지 않음',()=>{
 const p=facts()[0],v=reviews()[0];delete p.events;delete v.directive;
 const out=processResponses({lines:[p]},{lines:[v]},[lines[0]],{},'facilities');
 assert.deepEqual(out.errors,[]);assert.equal(out.lines[0].checkedFacilities[0].status,'정상');assert.equal(out.lines[0].processing.state,'complete');
});
await test('시설 이름조차 읽지 못해도 형제 정상은 유지, 미판정 칸은 정상으로 추측 금지',()=>{
 const p=facts(),v=reviews();p[2].facilities={};v[2].facilities=[];
 const out=processResponses({lines:p},{lines:v},lines);const slots=m.meaningInspections({lines:out.lines.slice(0,3)});
 assert.equal(slots.find(x=>x.facility==='기계설비').status,'확인 필요');
 const only=m.meaningInspections({lines:[out.lines[0],out.lines[2]]});assert.equal(only.find(x=>x.facility==='기계설비').status,'정상');assert(only.filter(x=>x.facility!=='기계설비').every(x=>x.status==='확인 필요'));
});
await test('상향 요청 전달 통화를 받은 지시로 바꾸지 않고, 다른 상대·실제 받은 지시는 유지',()=>{
 const quote='회장님께 전화해서 견적 요청 전달',call={kind:'call',agent:'',agentType:'author',recipient:'회장님',recipientType:'management',direction:'with',state:'occurred',evidence:'회장님께 전화해서'};
 const request={...call,kind:'instruction',direction:'to',evidence:'견적 요청 전달'};
 const out=processResponses({lines:[{index:0,quote,facilities:[],events:[call,request]}]},{lines:[{index:0,facilities:[],directive:false}]},[quote]);
 assert(!out.lines[0].reviewDirective);assert(!m.directiveFact(out.lines[0]));assert(out.lines[0].events.every(e=>!e.authority));
 assert(m.eventAuthority(call,[{...request,recipient:'업체',recipientType:'contractor'}]));
 const received={...request,agent:'회장님',agentType:'management',recipient:'',recipientType:'author',direction:'from'};
 assert(m.eventAuthority(received,[call,request,received]));
});
console.log(`${count} isolation checks passed`);
