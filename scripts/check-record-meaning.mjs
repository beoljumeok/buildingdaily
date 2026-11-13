// node scripts/check-record-meaning.mjs — 원문 근거·독립 판정·확인 필요 정책.
import { reviewFixture } from './lib/meaning-review-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
let src=readFileSync(new URL('../public/js/features/recordMeaning.js',import.meta.url),'utf8');
const mutations=[
 ["x.quote === line, 'quote_mismatch'","true, 'quote_mismatch'"],
 ["status: agreed ? (a?.status || '확인 필요') : '확인 필요'","status: '정상'"],
 ["fact.reviewDirective = v.directive === null || directiveFact(fact) !== v.directive;","fact.reviewDirective = false;"],
 ["return { index: x.index, quote: line, facilities, events };","return { ...x, index: x.index, quote: line, facilities, events };"],
 ["|| (grounded && slot.status === '조치 완료')",''],
 ["grounded && slot.status === '조치 완료'","grounded && ['정상', '조치 완료'].includes(slot.status)"],
];
if(process.env.MUT){const [before,after]=mutations[Number(process.env.MUT)-1];assert(src.includes(before));src=src.replace(before,after);}
const m=await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'));
const check=(result,raw,lines)=>m.checkMeaning(result,{lines:raw.lines.map(v=>reviewFixture(v,result.lines[v.index],lines[v.index]))},lines);
const line='기계실 펌프 누수 없음';
const base=()=>({lines:[{index:0,quote:line,facilities:[{facility:'기계설비',subject:'펌프',role:'state',state:'normal',evidence:line,note:line}],events:[]}]});
const parse=value=>m.parseMeaning(JSON.stringify(value),[line]);
let count=0;
const test=(name,fn)=>{fn();count++;console.log('PASS',name);};
test('객체·배열 래핑 모두 원문 근거를 검증',()=>{assert.equal(parse(base()).lines.length,1);assert.equal(parse(base().lines).lines.length,1);});
for(const [name,change]of[
 ['원문 변조',x=>x.lines[0].quote+='변조'],
 ['누락',x=>x.lines=[]],
 ['줄 번호 변조',x=>x.lines[0].index=9],
 ['가짜 근거',x=>x.lines[0].facilities[0].evidence='없는 이야기'],
 ['가짜 대상',x=>x.lines[0].facilities[0].subject='없는 장치'],
 ['다른 시설',x=>x.lines[0].facilities[0].facility='임의 시설'],
 ['알 수 없는 상태',x=>x.lines[0].facilities[0].state='완료'],
 ['관계 누락',x=>delete x.lines[0].facilities[0].role],
])test(name+' 거부',()=>{const x=base();change(x);assert.throws(()=>parse(x));});
test('비고를 바꿔 썼으면 원문 근거로 제한',()=>{const x=base();x.lines[0].facilities[0].note='새로운 주장';assert.equal(parse(x).lines[0].facilities[0].note,line);});
test('모델이 확인 완료 값을 주입해도 제거',()=>{const x=base();x.lines[0].checkedFacilities=[{facility:'기계설비',status:'이상'}];x.lines[0].reviewDirective=false;const p=parse(x);assert.equal(p.lines[0].checkedFacilities,undefined);assert.equal(p.lines[0].reviewDirective,undefined);});
test('대화 주제는 확정 이상이 아님',()=>{const x=base();Object.assign(x.lines[0].facilities[0],{role:'topic',state:'abnormal'});assert.equal(m.meaningInspections(parse(x))[0].status,'확인 필요');});
test('독립 판정과 일치한 정상만 정상',()=>{const p=check(parse(base()),{lines:[{index:0,facilities:[{facility:'기계설비',role:'state',state:'normal'}],directive:false}]},[line]);assert.equal(m.meaningInspections(p)[0].status,'정상');});
test('독립 판정 불일치는 정상·이상으로 확정 안 함',()=>{const p=check(parse(base()),{lines:[{index:0,facilities:[{facility:'기계설비',role:'state',state:'abnormal'}],directive:false}]},[line]);assert.equal(m.meaningInspections(p)[0].status,'확인 필요');});
test('한 판정에서 시설을 누락해도 정상 추측 안 함',()=>{const p=check(parse(base()),{lines:[{index:0,facilities:[],directive:false}]},[line]);assert.equal(m.meaningInspections(p)[0].status,'확인 필요');});
test('지시 판정 불일치는 확인 필요',()=>{const p=check(parse(base()),{lines:[{index:0,facilities:[],directive:true}]},[line]);assert.equal(p.lines[0].reviewDirective,true);});
test('독립 판정의 줄 번호 중복·가짜 상태 거부',()=>{assert.throws(()=>check(parse(base()),{lines:[{index:0,facilities:[{facility:'기계설비',role:'state',state:'아마'}],directive:false}]},[line]));assert.throws(()=>check(parse(base()),{lines:[{index:0,facilities:[],directive:'yes'}]},[line]));});
test('다른 줄의 정상은 확인 필요를 지우지 않음',()=>{const p={lines:[{checkedFacilities:[{facility:'기계설비',status:'확인 필요',note:'확인'}]},{checkedFacilities:[{facility:'기계설비',status:'정상',note:'정상'}]}]};assert.equal(m.meaningInspections(p)[0].status,'확인 필요');});
test('확인된 이상은 다른 미확인보다 우선',()=>{const p={lines:[{checkedFacilities:[{facility:'기계설비',status:'확인 필요',note:'확인'}]},{checkedFacilities:[{facility:'기계설비',status:'이상',note:'누수'}]}]};assert.equal(m.meaningInspections(p)[0].status,'이상');});
const repairText='기계실 출입문 유도등 미점등, 새것으로 바꿈';
const repair=m.parseMeaning(JSON.stringify({lines:[{index:0,quote:repairText,facilities:[{facility:'소방설비',subject:'유도등',role:'state',state:'resolved',evidence:repairText,note:'교체'}],events:[]}]}),[repairText]);
const repairVerdict=state=>({lines:[{index:0,facilities:[{facility:'소방설비',role:'state',state,evidence:repairText}],events:[]}]});
test('교체 조치는 정상 확인과 구분하고 원문 전체를 비고에 보존',()=>{const p=m.checkMeaning(structuredClone(repair),repairVerdict('resolved'),[repairText]);assert.equal(m.meaningInspections(p)[0].status,'조치 완료');assert.equal(m.meaningInspections(p)[0].note,repairText);});
test('완료 여부가 독립 판정과 다르면 확인 필요',()=>{const p=m.checkMeaning(structuredClone(repair),repairVerdict('abnormal'),[repairText]);assert.equal(m.meaningInspections(p)[0].status,'확인 필요');});
test('같은 분야에 남은 이상이나 미확인은 다른 조치 완료로 지우지 않음',()=>{for(const status of ['이상','확인 필요'])assert.equal(m.meaningInspections({lines:[{checkedFacilities:[{facility:'소방설비',status:'조치 완료',note:repairText}]},{checkedFacilities:[{facility:'소방설비',status,note:'남은 다른 설비'}]}]})[0].status,status);});
test('현재 본문에 근거가 있는 옛 이상만 완료 판정으로 갱신',()=>{const p=m.checkMeaning(structuredClone(repair),repairVerdict('resolved'),[repairText]);const merge=note=>m.mergeSavedInspections([{facility:'소방설비',status:'이상',note}],p)[0];assert.equal(merge('출입문 유도등 미점등').status,'조치 완료');assert.equal(merge('별도 수기 이상').status,'이상');});
test('리셋 뒤 정상 판정도 이미 저장된 같은 날 이상·비고는 덮지 않음',()=>{const before={facility:'승강기',status:'이상',note:'승강기 에러 발생'};const p={lines:[{quote:'승강기 에러 발생 후 리셋하여 정상 작동 확인',checkedFacilities:[{facility:'승강기',status:'정상',note:'정상 작동 확인'}]}]};assert.deepEqual(m.mergeSavedInspections([before],p),[before]);});
test('정상 기록과 조치 완료는 서로 반대되는 이상 주장이 아님',()=>{const p=m.checkMeaning(structuredClone(repair),repairVerdict('resolved'),[repairText]);assert.equal(m.mergeSavedInspections([{facility:'소방설비',status:'정상',note:''}],p)[0].status,'조치 완료');});
test('완료 뒤 새 이상은 다시 이상으로 표시',()=>{const p={lines:[{quote:'유도등 다시 미점등',checkedFacilities:[{facility:'소방설비',status:'이상',note:'다시 미점등'}]}]};assert.equal(m.mergeSavedInspections([{facility:'소방설비',status:'조치 완료',note:repairText}],p)[0].status,'이상');});
console.log(`${count} checks passed`);
