// 고정 비민감 가상 예문만 외부 모델로 전송한다. 실제 앱과 동일한 문장 격리·재시도 경로를 실행.
import{readFileSync,writeFileSync}from'node:fs';
import{createHash}from'node:crypto';
import meaningResponseSchema from '../functions/recordMeaningSchema.js';
const code=readFileSync(new URL('../public/js/features/recordMeaning.js',import.meta.url),'utf8');
const {resolveMeaning,meaningInspections,directiveFact}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
async function main(){
 let cases=JSON.parse(readFileSync(new URL('./fixtures/record-meaning-cases.json',import.meta.url))),source=readFileSync(new URL('../functions/gemini.js',import.meta.url),'utf8');
 const batchSize=Number(process.env.DANJI_TEST_BATCH||5);if(!Number.isInteger(batchSize)||batchSize<1||batchSize>16)throw Error('batch size 1..16');if(process.env.DANJI_TEST_CASE_LIMIT)cases=cases.slice(0,Number(process.env.DANJI_TEST_CASE_LIMIT));
 const lite=source.match(/^const MODEL = "([^"]+)"/m)[1],high=source.match(/^const MODEL_HIGH = "([^"]+)"/m)[1],key=process.env.GEMINI_KEY;
 if(!key)throw Error('GEMINI_KEY 환경변수가 필요합니다.');
 const hash=text=>createHash('sha256').update(text).digest('hex');
 const output={sourceHashes:{recordMeaning:hash(code),schema:hash(readFileSync(new URL('../functions/recordMeaningSchema.js',import.meta.url))),cases:hash(readFileSync(new URL('./fixtures/record-meaning-cases.json',import.meta.url)))},models:{lite,high},batchSize,records:[],diagnostics:[]};
 const save=()=>{output.summary={decisions:output.records.length,wrong:output.records.filter(x=>x.bad).length,technical:output.records.filter(x=>x.technical).length,inputUncertain:output.records.filter(x=>x.inputUncertain).length,pending:output.records.filter(x=>x.pending).length,recovered:output.records.filter(x=>x.fact.processing.state==='recovered').length};if(process.env.DANJI_TEST_OUTPUT)writeFileSync(process.env.DANJI_TEST_OUTPUT,JSON.stringify(output,null,2));};
 const call=async(opts,timeoutMs)=>{
  const model=opts.quality==='high'?high:lite;
  const res=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key,Referer:'https://buildingdaily-app.web.app/'},body:JSON.stringify({contents:[{parts:[{text:opts.prompt}]}],generationConfig:{temperature:0,responseMimeType:'application/json',thinkingConfig:{thinkingLevel:'minimal'},maxOutputTokens:opts.maxOutputTokens,responseSchema:meaningResponseSchema(opts.quality==='high')}}),signal:AbortSignal.timeout(timeoutMs)});
  const raw=await res.text();let data;try{data=JSON.parse(raw);}catch{throw Object.assign(Error('API JSON'),{code:'proxy_json',status:res.status,responseText:raw});}
  if(!res.ok)throw Object.assign(Error(`HTTP ${res.status}`),{code:'proxy_http',status:res.status,responseText:raw});
  const text=data.candidates?.[0]?.content?.parts?.map(x=>x.text||'').join('');
  if(!text)throw Object.assign(Error('empty API response'),{code:'empty_response',responseText:raw});return text;
 };
 for(let repeat=0;repeat<2;repeat++)for(let start=0;start<cases.length;start+=batchSize){
  const batch=cases.slice(start,start+batchSize),lines=batch.map(x=>x[0]);
  const result=await resolveMeaning(lines,call);output.diagnostics.push({repeat,start,...result.diagnostics});
  for(const fact of result.lines){
   const expected=batch[fact.index],facility=meaningInspections({lines:[fact]}).find(x=>x.facility==='기계설비')?.status||'',directive=fact.reviewDirective?null:directiveFact(fact),technical=fact.processing.failedScopes.length>0,inputUncertain=fact.reviewReasons.some(x=>x.code==='input_uncertain');
   const bad=(!fact.processing.failedScopes.includes('facilities')&&facility!==expected[1]&&facility!=='확인 필요')||(directive!==null&&directive!==expected[2]);
   const row={repeat,caseIndex:start+fact.index,text:fact.quote,expected:{mechanical:expected[1],directive:expected[2]},actual:{mechanical:facility,directive},technical,inputUncertain,pending:technical||fact.reviewDirective||facility==='확인 필요',bad,diagnosticId:result.diagnostics.id,fact};output.records.push(row);if(bad)console.log('WRONG',JSON.stringify(row));
  }
  save();console.log(`round ${repeat+1} ${start+1}-${start+batch.length}: ${result.diagnostics.elapsedMs}ms / retries ${result.diagnostics.attempts.length-1}`);
 }
 console.log(JSON.stringify(output.summary));process.exitCode=output.summary.wrong?1:0;
}main().catch(e=>{console.error(e.message);process.exitCode=1;});
