// node scripts/check-button-navigation.mjs [--before /path/to/public] [--mutation period|warning|scope|approval|safety]
// Actual renderers/handlers, in-memory DOM and read-only fixtures. No Firebase or browser dependency.
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';
import {fileURLToPath} from 'node:url';
const repo=existsSync(resolve('public/index.html'))?resolve('.'):fileURLToPath(new URL('../',import.meta.url));
const before=process.argv.includes('--before')?process.argv[process.argv.indexOf('--before')+1]:null;
const mutation=process.argv[process.argv.indexOf('--mutation')+1];
const read=p=>readFileSync(before&&existsSync(resolve(before,p))?resolve(before,p):resolve(repo,'public',p),'utf8');
const source=p=>read(p).replace(/^import [^\r\n]*;[ \t]*(?:\/\/[^\r\n]*)?\r?$/gm,'').replace(/^export /gm,'').replace(/^export \{[^]*?\};?\s*$/gm,'');
const checks=[];
const unhandled=[];process.on('unhandledRejection',e=>unhandled.push(e.message));
async function check(name,fn){try{await fn();checks.push({name,pass:true});console.log('PASS '+name);}catch(e){checks.push({name,pass:false,error:e.message});console.error('FAIL '+name+': '+e.message);}}
const T=new Date().toISOString().slice(0,10), day=n=>new Date(Date.parse(T)+n*86400000).toISOString().slice(0,10);
const attr=s=>Object.fromEntries([...s.matchAll(/data-([\w-]+)="([^"]*)"/g)].map(([,k,v])=>[k.replace(/-([a-z])/g,(_,c)=>c.toUpperCase()),v]));
const el=()=>({value:'',checked:false,hidden:true,open:false,innerHTML:'',textContent:'',style:{},dataset:{},classList:{contains(){return false},toggle(){}},addEventListener(){},focus(){this.focused=true},scrollIntoView(){this.scrolled=true}});
const elements=new Map(), get=id=>{if(id==='hyphenOverlay')return null;if(!elements.has(id))elements.set(id,el());return elements.get(id)};
const state={hqSites:[],hqOrg:{name:'테스트'},hqToday:T,complaintsData:[],logsData:[]};
const ctx={state,console,document:{getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}},window:{scrollTo(){},matchMedia:()=>({addEventListener(){}})},fetchHqSiteData:async()=>({logs:[],complaints:[],approvals:[]}),changeTab:id=>{ctx.tab=id},uiAlert:m=>{ctx.alert=m},escHtml:s=>s};
runInNewContext(source('js/utils/dom.js').split('const TAB_LABELS')[0].replace(/^import .*$/gm, ''),ctx);
runInNewContext(source('js/features/approvalStatus.js'),ctx);
runInNewContext(source('js/features/hqJudge.js'),ctx);
let hq=source('js/features/hq.js');
if(mutation==='period'){assert(hq.includes("if (['1', 'stale'].includes(el.dataset.period)) period = el.dataset.period;"));hq=hq.replace("if (['1', 'stale'].includes(el.dataset.period)) period = el.dataset.period;",'');}
if(mutation==='warning'){assert(hq.includes("target = result.target ||"));hq=hq.replace("target = result.target || { hqtab: 'log' }","target = { hqtab: 'log' }");}
runInNewContext(hq,ctx);
const data={logs:[],approvals:[],complaints:[
 {id:'old',date:day(-8),status:'처리중',title:'old'}, {id:'edge',date:day(-7),status:'처리중',title:'edge'},
 {id:'recent',date:day(-6),status:'처리중',title:'recent'}, {id:'today-open',date:T,status:'신규',title:'today-open'},
 {id:'today-done',date:T,status:'완료',title:'today-done'}, {id:'old-done',date:day(-8),status:'완료',title:'old-done'},
 {id:'future',date:day(1),status:'신규',title:'future'}, {id:'undated',status:'신규',title:'undated'},
]};
ctx.fetchHqSiteData=async()=>data;
state.hqSites=[{aptId:'site',name:'현장',hasSummary:true,lastLogDate:T,summaryUpdatedAt:T+'T01:00:00Z',staleComplaints:2,openComplaints:6,todayComplaints:2}];
state.hqToday=T; state.hqBusy=false;
const root=get('hqView');
const buttons=()=>[...String(root.innerHTML).matchAll(/<button\b[^>]*data-action="openHqSite"[^>]*>[^]*?<\/button>/g)].map(m=>m[0]);
const records=()=>runInNewContext('filteredRecords().map(r=>r.id).sort().join(",")',ctx);
await check('HQ: stale cell passes 7-day scope; includes exactly day7, excludes completed/future/undated',async()=>{
 ctx.hqNavigate({dataset:{hqtab:'complaint'}});const link=buttons().find(s=>attr(s).period==='stale');assert(link,'stale cell must carry its scope');await ctx.openHqSite({dataset:attr(link)});assert.equal(records(),'edge,old');assert.match(String(root.innerHTML),/value="stale" selected/);
});
await check('HQ: today cell includes both new and completed complaints, clears old scope',async()=>{
 ctx.closeHqSite();const link=buttons().find(s=>attr(s).period==='1');assert(link);await ctx.openHqSite({dataset:attr(link)});assert.equal(records(),'today-done,today-open');
});
await check('HQ: ordinary unresolved count keeps all dates and period control can clear stale scope',async()=>{
 ctx.closeHqSite();const link=buttons().find(s=>attr(s).status==='pending'&&attr(s).period==='all');assert(link);await ctx.openHqSite({dataset:attr(link)});assert.equal(records(),'edge,future,old,recent,today-open,undated');
});
await check('HQ: primary warning target follows displayed severity, not an unrelated lower warning',async()=>{
 const cases=[
  [{staleComplaints:1},'complaint','stale'],[{openComplaints:1,approvalPending:1},'complaint','all'],
  [{approvalPending:1},'approval','all'],[{openComplaints:1,approvalPending:1,approvalMaxWaitDays:7},'approval','all'],
  [{facilityBadDays:3,openComplaints:1},'log','all'],
 ];
 for(const [fields,tab,period]of cases){state.hqSites=[{aptId:'site',name:'현장',hasSummary:true,lastLogDate:T,...fields}];ctx.hqNavigate({dataset:{hqtab:'overview'}});const link=buttons().find(s=>s.includes('hqm-priority-row'));assert(link);const target=attr(link);assert.equal(target.hqtab,tab);assert.equal(target.period||'all',period);await ctx.openHqSite({dataset:target});assert.equal(state.hqTab,tab);}
});
let record=source('js/features/record.js');if(mutation==='scope') record=record.replace('allDates || c.date === date','c.date === date');
runInNewContext(record,ctx);
state.recordDate=T;state.complaintsData=[{id:'now',date:T,status:'신규',content:'today'}, {id:'past',date:day(-40),status:'처리중',content:'past'}, {id:'done',date:day(-40),status:'완료',content:'closed'}];
await check('manager: full-period list finds old unresolved; scope and counts are explicit',()=>{
 get('recordAllComplaintDates').checked=true;ctx.setRecordComplaintTab('진행중');assert.match(String(get('recordComplaintList').innerHTML),/past/);assert.match(String(get('recordComplaintList').innerHTML),new RegExp(day(-40)));assert.equal(get('recordTabCountPending').textContent,2);assert.match(get('recordComplaintTotal').textContent,/전체 기간/);
});
await check('manager: date navigation resets full-period view and regular day filtering survives',()=>{
 ctx.setRecordDate(day(-40),{skipLogLoad:true});assert.equal(get('recordAllComplaintDates').checked,false);assert.match(String(get('recordComplaintList').innerHTML),/past/);assert(!String(get('recordComplaintList').innerHTML).includes('today'));ctx.setRecordComplaintTab('완료');assert.match(String(get('recordComplaintList').innerHTML),/closed/);get('recordAllComplaintDates').checked=true;ctx.setRecordDate(day(-40),{skipLogLoad:true});assert.equal(get('recordAllComplaintDates').checked,false,'selecting the same date also leaves full-period mode');
});
const index=read('index.html');
const navigationPath = 'js/navigation.js';
let navigation = source(navigationPath);
if (before && !existsSync(resolve(before, navigationPath))) {
    const main = read('js/main.js');
    const begin = main.indexOf('function changeTabAction(');
    const end = main.indexOf('\ninitDispatcher();', begin);
    assert(begin >= 0 && end > begin);
    navigation = main.slice(begin, end);
}
if (mutation === 'approval') {
    const call = 'appr.setApprovalTab(el.dataset.approvalTab);';
    assert(navigation.includes(call), '머테이션 문장이 낡았다');
    navigation = navigation.replace(call, '');
}
const calls = [];
const nav = {
    auth: { currentUser: null }, changeTab: ctx.changeTab, dom: { changeTab: ctx.changeTab },
    usage: { tabEnter() {} }, today: { autoCommitPending: () => Promise.resolve() },
    wl: { refreshLogIfUntouched() {} }, renderDocumentPreview() {}, LIVE_PREVIEW: {}, rec: ctx,
    activeSiteMenu() {}, recordMenuMove() {},
    stdlog: { onStdLogTabEnter() {}, holdForTodaySave() {} },
    appr: { setApprovalTab: v => calls.push(['tab', v]), setApprovalTypeFilter: v => calls.push(['type', v]) },
};
Object.assign(ctx, nav);
runInNewContext(navigation, ctx);
await check('manager: actual dashboard complaint markup invokes full scope and resets completed tab',()=>{
 const tag=index.match(/<div[^>]*id="dashMetricComplaint"[^>]+>/)?.[0];assert(tag);get('recordAllComplaintDates').checked=false;ctx.changeTabAction({dataset:attr(tag),matches:()=>false,classList:{contains:()=>false}});assert.equal(get('recordAllComplaintDates').checked,true);assert.equal(state.recordComplaintTab,'진행중');
});
await check('manager: actual dashboard approval markup resets status, type and stale detail',()=>{
 const tag=index.match(/<div[^>]*id="dashMetricApproval"[^>]+>/)?.[0];assert(tag);get('approvalViewArea').style.display='block';ctx.changeTabAction({dataset:attr(tag),matches:()=>false,classList:{contains:()=>false}});assert.deepEqual(calls,[['tab','pending'],['type','all']]);assert.equal(get('approvalViewArea').style.display,'none');
});
let dash=source('js/features/dashboard.js');if(mutation==='safety') dash=dash.replace("document.getElementById('safetyEditForm').open = true;",'');
ctx.aptCol=()=>({doc:()=>({get:async()=>({exists:true,data:()=>({name:'승강기 점검',date:day(3)})})})});runInNewContext(dash,ctx);
await check('safety: edit opens form, exposes existing date/name and cancellation',async()=>{
 await ctx.editSafetyCheck('k1');await new Promise(r=>setImmediate(r));assert.equal(get('safetyEditForm').open,true);assert.equal(get('safetyFormTitle').textContent,'점검 일정 수정');assert.equal(get('editingSafetyId').value,'k1');assert.equal(get('safetyName').value,'승강기 점검');assert.equal(get('safetyDate').value,day(3));assert.equal(get('safetyCancelBtn').hidden,false);assert.equal(get('safetyName').focused,true);
});
await check('safety: cancellation clears edit ID and resets new-registration labels',()=>{
 ctx.cancelSafetyEdit();assert.equal(get('editingSafetyId').value,'');assert.equal(get('safetyName').value,'');assert.equal(get('safetySubmitBtn').textContent,'등록');assert.equal(get('safetyFormTitle').textContent,'새 점검 일정 등록');assert.equal(get('safetyCancelBtn').hidden,true);assert.match(index,/data-action="cancelSafetyEdit"/);assert.match(read('js/main.js'),/cancelSafetyEdit:\s*\(\) => dash.cancelSafetyEdit\(\)/);
});
await check('safety: failed read displays error and does not populate a different record',async()=>{
 ctx.aptCol=()=>({doc:()=>({get:async()=>{throw Error('offline')}})});await ctx.editSafetyCheck('bad');await new Promise(r=>setImmediate(r));assert.match(ctx.alert,/불러오지 못했습니다.*offline/);assert.equal(get('editingSafetyId').value,'');
});
console.log(JSON.stringify({checks:checks.length,failed:checks.filter(x=>!x.pass).length,mutation:process.argv.includes('--mutation')?mutation:null}));
 assert(checks.every(x=>x.pass)&&unhandled.length===0,'navigation regressions');
