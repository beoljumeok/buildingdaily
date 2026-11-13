// node scripts/check-record-meaning-app.mjs — 가짜 네트워크로 캐시·계정 격리·실패·상한을 실제로 잰다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';
const browser=await chromium.launch({channel:'msedge',headless:true});let app;
try{
 const mutation=process.env.MUT_PRIMARY_CONFLICT
 ? ['recordMeaning.js', "before.status === '정상' && slot.status !== '정상'", 'false']
 : process.env.MUT_REVIEW_READ ? ['stdlog.js', "before.status === '미기재'", "['미기재', '확인 필요'].includes(before.status)"]
 : process.env.MUT_EARLY_WORK ? ['stdlog.js', '    renderWork(lines, null);', ''] : null;
 app=await openFakeApp(browser,mutation);
 const result=await app.page.evaluate(async()=>{
  const {analyzeMeaning}=await import('/js/features/recordMeaning.js'),fb=await import('/js/api/firebase.js');
  const originalApt=fb.APT_ID;let user={uid:'meaning-A',getIdToken:async()=> 'fake'};
  Object.defineProperty(fb.auth,'currentUser',{configurable:true,get:()=>user});
  const originalFetch=window.fetch;let calls=0,delay=0,stall=false;
  window.fetch=async(url,opts)=>{let body={};try{body=JSON.parse(opts?.body||'{}');}catch{}
   if(body.prompt?.startsWith('건물 업무기록')){calls++;if(stall)return new Promise(()=>{});if(delay)await new Promise(r=>setTimeout(r,delay));}
   return originalFetch(url,opts);
  };
  const out={};
  await Promise.all([analyzeMeaning('가상 시설 점검 하나'),analyzeMeaning('가상 시설 점검 하나')]);out.concurrent=calls;
  await analyzeMeaning('가상 시설 점검 하나');out.cached=calls;
  fb.setAptId('meaning-B');await analyzeMeaning('가상 시설 점검 하나');out.site=calls;
  user={uid:'meaning-B',getIdToken:async()=> 'fake'};await analyzeMeaning('가상 시설 점검 하나');out.user=calls;
  delay=80;const stale=analyzeMeaning('계정 변경 중인 가상 기록').then(()=>false,()=>true);
  await new Promise(r=>setTimeout(r,25));user={uid:'meaning-C',getIdToken:async()=> 'fake'};
  out.stale=await stale;delay=0;
  window.__meaningFailure=true;out.failed=await analyzeMeaning('재시도 가상 기록').then(()=>false,()=>true);
  window.__meaningFailure=false;const before=calls;await analyzeMeaning('재시도 가상 기록');out.retry=calls-before;
  const realTimeout=window.setTimeout.bind(window);let requested=false;
  window.setTimeout=(fn,ms,...args)=>{if(ms>=9000&&ms<=10000)requested=true;return realTimeout(fn,(ms>=9000&&ms<=10000)?40:ms,...args);};
  stall=true;const t=performance.now();out.timeout=await Promise.race([analyzeMeaning('상한 가상 기록').then(()=>false,()=>true),new Promise(r=>realTimeout(()=>r(false),700))]);out.elapsed=performance.now()-t;out.requested=requested;
  stall=false;window.setTimeout=realTimeout;window.fetch=originalFetch;fb.setAptId(originalApt);
  const stdlog=await import('/js/features/stdlog.js'),{state}=await import('/js/store.js');
  const T=window.__T,d=new Date(T+'T12:00:00');d.setDate(d.getDate()-1);const P=d.toLocaleDateString('sv-SE');
  const rows=window.__rows('workLogs');rows.length=0;rows.push({_id:'old',date:P,content:'가상 이전 일지'},{_id:'new',date:T,content:'가상 최근 일지'});
  window.fetch=async(url,opts)=>{if(opts?.body?.includes('가상 이전 일지'))await new Promise(r=>setTimeout(r,400));return originalFetch(url,opts);};
  const oldLoad=stdlog.onStdLogTabEnter(P);
  out.loading=document.getElementById('stdlogWork').textContent.includes('확인하는 중')&&document.getElementById('stdlogDirective').readOnly;
  // AI 판정(400ms 지연)을 기다리는 동안에도 ②는 보이고 ①만 '확인 중'이어야 한다(2026-11-11 — 전부 10초 멈춰 있던 것)
  for(let i=0;i<60&&!document.getElementById('stdlogWork').textContent.includes('가상 이전 일지');i++)await new Promise(r=>setTimeout(r,5));
  await oldLoad;out.early=document.getElementById('stdlogWork').textContent.includes('가상 이전 일지')&&!document.getElementById('stdlogInsp').textContent.includes('확인 중')&&!state.stdlogLoading;
  await stdlog.onStdLogTabEnter(T);await oldLoad;
  out.navigation=state.stdlogDate===T&&document.getElementById('stdlogWork').textContent.includes('가상 최근 일지')&&!document.getElementById('stdlogWork').textContent.includes('가상 이전 일지');
  const uncertainCall='회장님과 통화한 기록 확인';
  window.__meaningFixtures={[uncertainCall]:{facilities:[],events:[{kind:'call',actor:'회장님',authority:true,direction:'with',state:'occurred',evidence:uncertainCall}],verification:{facilities:[],directive:false}}};
  rows.find(x=>x.date===T).content=uncertainCall;
  await (await import('/js/features/recordMeaning.js')).persistLogMeaning(fb.aptCol('workLogs').doc('new'),uncertainCall,T);
  await stdlog.onStdLogTabEnter(T);
  out.disagreement=document.getElementById('stdlogDirectiveAuto').textContent.includes('자동 분류 재처리 필요(지시·통화)')&&!document.getElementById('stdlogDirectiveAuto').textContent.includes('②의 업무 기록에서 자동 연결');
  const today=await import('/js/features/today.js');
  const conflict='배관 누수 확인됐지만 펌프 소음 없음';
  window.__meaningFixtures={[conflict]:{facilities:[{facility:'기계설비',subject:'배관',role:'state',state:'abnormal',evidence:'배관 누수',note:'배관 누수'}],events:[],verification:{facilities:[{facility:'기계설비',state:'abnormal'}],directive:false}}};
  for(const name of ['workLogs','records','recordRaw','history','complaints'])window.__rows(name).length=0;
  Object.assign(state,{todayDrafts:[],todayInspection:null,todayInspectionSaved:null,todayMsgs:[],todayPendingRecIds:[],todayRecent:[]});
  await window.__say(conflict,{op:'add',items:[{kind:'일지',summary:conflict,category:'기계설비',location:'',dateOffset:0,dateISO:null}],inspection:[{facility:'기계설비',status:'정상',note:''}]});
  // 저장은 판정을 기다리지 않는다 — 판정이 뒤에서 점검값에 들어올 때까지만 기다린다.
  await today.autoCommitPending();const conflictOf=()=>window.__doc(T)?.inspection?.find(x=>x.facility==='기계설비')?.status==='확인 필요';
  for(let i=0;i<150&&!conflictOf();i++)await new Promise(r=>setTimeout(r,20));out.primaryConflict=conflictOf();
  await stdlog.onStdLogTabEnter(T);out.storedConflict=document.getElementById('stdlogInsp').textContent.includes('확인 필요');
  const summary=await import('/js/features/summary.js'),judge=await import('/js/features/hqJudge.js');
  await summary.refreshSiteSummary();const savedSummary=window.__rows('summary').at(-1);
  out.hqReview=savedSummary?.facilityReviewCount===1&&judge.classifySummary(savedSummary,T).level==='주의';
  const realOpen=window.open;let opened=0;window.open=()=>{opened++;return null;};state.stdlogLoading=true;stdlog.printStdLog();state.stdlogLoading=false;window.open=realOpen;out.printGuard=opened===0;
  window.fetch=originalFetch;
  return out;
 });
 assert.equal(result.concurrent,2);assert.equal(result.cached,2);assert.equal(result.site,4);assert.equal(result.user,6);
 assert(result.stale&&result.failed);assert.equal(result.retry,2);assert(result.timeout&&result.requested&&result.elapsed<600);
 assert(result.loading&&result.early&&result.navigation&&result.printGuard&&result.disagreement&&result.primaryConflict&&result.storedConflict&&result.hqReview,JSON.stringify(result));
 assert.equal(app.errs.length,0,app.errs.join('\n'));console.log('PASS cache dedupe, site/user isolation, stale rejection, retry, whole-request 10-second ceiling',JSON.stringify(result));
}finally{await app?.close();await browser.close();}
