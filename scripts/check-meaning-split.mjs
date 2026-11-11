// 저장된 두 실패 재생과 사실별 판정 검사. --live는 이웃 반례12개만 실제 모델로 2회 검사.
import assert from 'node:assert/strict';
import{readFileSync,writeFileSync}from'node:fs';
import{createHash}from'node:crypto';
import schema from '../functions/recordMeaningSchema.js';
let source=readFileSync(new URL('../public/js/features/recordMeaning.js',import.meta.url),'utf8');
if(process.env.MUT_SPLIT==='1')source=source.replace('|| onlyUnknown;',';');
if(process.env.MUT_SPLIT==='2')source=source.replace("const directive = directiveFact({ events }) ? true : events.some(e => [e.agentType, e.recipientType].some(t => AUTHORITY_TYPES.includes(t)) && (e.state === 'uncertain' || e.direction === 'unknown')) ? null : false;",'const directive = v.directive ?? false;');
if(process.env.MUT_SPLIT==='3')source=source.replace("quoted(line, f.evidence), 'ungrounded_evidence', `facilities[${i}].evidence`", "true, 'ungrounded_evidence', `facilities[${i}].evidence`");
const m=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const fixtures=JSON.parse(readFileSync(new URL('./fixtures/record-meaning-split-failures.json',import.meta.url)));
const lines=fixtures.map(x=>x.lines[x.lineIndex]);
const rawRow=(raw,index)=>{const p=JSON.parse(raw);return (Array.isArray(p)?p:p.lines).find(x=>x.index===index);};
const primary=fixtures.map(f=>({...rawRow(f.primaryRaw,f.lineIndex),index:0}));
const verification=primary.map(p=>({index:0,facilities:p.facilities.map(f=>({facility:f.facility,role:f.role,state:f.state,evidence:f.evidence})),events:p.events}));
const state=f=>m.meaningInspections({lines:[f]}).find(x=>x.facility==='기계설비')?.status||'';
const native=(p,v,line)=>m.processMeaningResponses({lines:[p]},{lines:[v]},[line]);
let count=0;
const test=async(name,fn)=>{await fn();count++;console.log('PASS',name);};
await test('저장된 누수 공유 실패: 근거 있는 미확인 + 반대 주장 없는 생략을 상태 미확인으로 처리',()=>{
 const f=fixtures[0],out=m.processMeaningResponses(f.primaryRaw,f.verificationRaw,f.lines,{},'facilities').lines[f.lineIndex];
 assert.equal(state(out),'확인 필요');assert.equal(out.processing.state,'complete');assert.equal(out.reviewReasons[0].code,'input_uncertain');
});
await test('구형 무근거 directive bool은 수신 지시의 검증 근거로 사용하지 않음',()=>{
 const f=fixtures[1],out=m.processMeaningResponses(f.primaryRaw,f.verificationRaw,f.lines,{},'events');
 assert(out.errors.some(x=>x.lineIndex===f.lineIndex&&x.code==='invalid_events'));assert(out.lines[f.lineIndex].processing.failedScopes.includes('events'));
});
await test('두 실패의 제한 복구 재생: 누수 미확인은 유지, 통화·받은 지시는 독립 확정',async()=>{
 const calls=[];
 const out=await m.resolveMeaning(lines,async opts=>{
  const input=JSON.parse(opts.prompt.slice(opts.prompt.lastIndexOf('입력 JSON: ')+'입력 JSON: '.length));calls.push(input);
  return JSON.stringify({lines:input.map((line,index)=>{const n=lines.indexOf(line),f=fixtures[n];return{...(opts.quality==='high'?(input.length>1?rawRow(f.verificationRaw,f.lineIndex):verification[n]):primary[n]),index};})});
 });
 assert(calls.length<=6);assert(out.diagnostics.issues.some(x=>x.code==='invalid_events'));
 for(const f of out.lines){assert.equal(state(f),'확인 필요');assert(m.directiveFact(f));assert(!f.reviewDirective);assert.equal(f.processing.state,'recovered');}
});
await test('최종 bool 주입과 상태 미확인이 근거 있는 수신 지시를 취소하지 않음',()=>{
 const v={...verification[1],directive:false};const out=native(primary[1],v,lines[1]).lines[0];
 assert(m.directiveFact(out));assert(!out.reviewDirective);assert.equal(state(out),'확인 필요');assert.equal(out.processing.state,'complete');
});
await test('미확인과 명시적 정상/이상 또는 작업/외부 제외가 충돌하면 계속 재처리 필요',()=>{
 for(const change of [{state:'normal'},{state:'abnormal'},{role:'activity'},{role:'external'}]){
  const v=structuredClone(verification[1]);Object.assign(v.facilities[0],change);
  const out=native(primary[1],v,lines[1]).lines[0];assert(out.processing.failedScopes.includes('facilities'));assert(!out.reviewDirective);
 }
});
await test('검증 모델의 시설·사건 원문 근거도 검증, 다른 판정은 보존',()=>{
 const v=structuredClone(verification[1]);v.facilities[0].evidence='원문에 없는 근거';
 const out=native(primary[1],v,lines[1]);assert(out.errors.some(x=>x.stage==='verification'&&x.path==='facilities[0].evidence'));assert(!out.lines[0].reviewDirective);
 const w=structuredClone(verification[1]);w.events[0].recipient='없는 수신자';const other=native(primary[1],w,lines[1]);assert.equal(state(other.lines[0]),'확인 필요');assert.deepEqual(other.lines[0].processing.failedScopes,['events']);
});
console.log(`${count} split checks passed`);

if(process.argv.includes('--live')){
 const cases=JSON.parse(readFileSync(new URL('./fixtures/record-meaning-split-cases.json',import.meta.url))),fn=readFileSync(new URL('../functions/gemini.js',import.meta.url),'utf8');
 const models={lite:fn.match(/^const MODEL = "([^"]+)"/m)[1],high:fn.match(/^const MODEL_HIGH = "([^"]+)"/m)[1]},key=process.env.GEMINI_KEY;
 assert(key,'GEMINI_KEY 환경변수 필요');
 const hash=x=>createHash('sha256').update(x).digest('hex');
 const report={sourceHashes:{meaning:hash(source),schema:hash(readFileSync(new URL('../functions/recordMeaningSchema.js',import.meta.url)))},models,cases:cases.length,records:[],diagnostics:[]};
 const request=async(opts,ms)=>{
  const model=opts.quality==='high'?models.high:models.lite;
  const res=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key,Referer:'https://buildingdaily-app.web.app/'},body:JSON.stringify({contents:[{parts:[{text:opts.prompt}]}],generationConfig:{temperature:0,responseMimeType:'application/json',thinkingConfig:{thinkingLevel:'minimal'},responseSchema:schema(opts.quality==='high'),maxOutputTokens:opts.maxOutputTokens}}),signal:AbortSignal.timeout(ms)});
  const raw=await res.text();let data;try{data=JSON.parse(raw);}catch{throw Object.assign(Error('API JSON'),{code:'proxy_json',status:res.status,responseText:raw});}
  if(!res.ok)throw Object.assign(Error(`HTTP ${res.status}`),{code:'proxy_http',status:res.status,responseText:raw});
  const text=data.candidates?.[0]?.content?.parts?.map(x=>x.text||'').join('');if(!text)throw Object.assign(Error('empty response'),{responseText:raw});return text;
 };
 for(let repeat=0;repeat<2;repeat++)for(let start=0;start<cases.length;start+=3){
  const batch=cases.slice(start,start+3),out=await m.resolveMeaning(batch.map(x=>x[0]),request);report.diagnostics.push({repeat,start,...out.diagnostics});
  for(const fact of out.lines){const expected=batch[fact.index],actual={mechanical:state(fact),directive:fact.reviewDirective?null:m.directiveFact(fact)},technical=fact.processing.failedScopes.length>0;
   const bad=actual.mechanical!==expected[1]||actual.directive!==expected[2]||technical;
   report.records.push({repeat,caseIndex:start+fact.index,text:fact.quote,expected:{mechanical:expected[1],directive:expected[2]},actual,technical,bad,fact,diagnosticId:out.diagnostics.id});if(bad)console.log('FAIL',JSON.stringify(report.records.at(-1)));
  }
  console.log(`live ${repeat+1} ${start+1}-${start+batch.length}: ${out.diagnostics.elapsedMs}ms`);
 }
 report.summary={decisions:report.records.length,wrongOrProcessingFailure:report.records.filter(x=>x.bad).length,factualUnknown:report.records.filter(x=>x.actual.mechanical==='확인 필요').length};
 assert(process.env.DANJI_TEST_OUTPUT,'결과 저장 경로 필요');writeFileSync(process.env.DANJI_TEST_OUTPUT,JSON.stringify(report,null,2));console.log(JSON.stringify(report.summary));if(report.summary.wrongOrProcessingFailure)process.exitCode=1;
}
