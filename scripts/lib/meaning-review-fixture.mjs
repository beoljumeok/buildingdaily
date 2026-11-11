// 이전 bool 기반 고정 fixture만 새 근거 기반 응답으로 옮기는 테스트 전용 어댑터.
// 앱과 실모델 검사는 이 함수를 사용하지 않는다.
export function reviewFixture(value, fact = {}, quote = '') {
 if (Array.isArray(value?.events)) return value;
 const v={...value,facilities:(value?.facilities||[]).map(f=>({role:'state',evidence:quote,...f}))};
 if(![true,false,null].includes(v.directive))return v;
 const normalize=e=>({agent:e.direction==='from'?e.actor:'',agentType:e.direction==='from'?(e.authority?'hq':'contractor'):'author',recipient:e.direction==='from'?'':e.actor,recipientType:e.direction==='from'?'author':(e.authority?'hq':'contractor'),...e});
 const events=(fact?.events||[]).map(normalize).filter(e=>[e.agent,e.recipient,e.evidence].every(x=>typeof x==='string'&&(!x||quote.includes(x))));
 const positive=events.filter(e=>e.state==='occurred'&&((e.direction==='from'&&['hq','management','owner','government'].includes(e.agentType)&&e.recipientType==='author')||(e.direction==='with'&&e.agentType==='author'&&['hq','management','owner','government'].includes(e.recipientType))));
 v.events=v.directive===false?[]:v.directive===true&&positive.length?positive:[{kind:'call',agent:'',agentType:'author',recipient:quote,recipientType:'hq',direction:'with',state:v.directive===null?'uncertain':'occurred',evidence:quote}];
 return v;
}
