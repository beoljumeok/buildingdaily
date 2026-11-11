// Gemini 네이티브 출력 제약. 서버와 실모델 검사가 같은 계약을 사용한다.
// 원문 일치·행 번호 중복·의미 일치는 클라이언트에서 별도로 검증한다.
const str = { type: 'STRING' };
const choice = values => ({ type: 'STRING', enum: values });
const object = properties => ({ type: 'OBJECT', properties, required: Object.keys(properties), propertyOrdering: Object.keys(properties) });
const array = items => ({ type: 'ARRAY', items });
const facility = choice(['승강기', '소방설비', '기계설비', '전기설비']);
const role = { ...choice(['state', 'topic', 'activity', 'external']), description: 'state=현장 공용설비 상태 진술, topic=증상 대화 주제만, activity=작업·교육·계획만, external=다른 조직/장소 시설. 상태 진술이 있으면 작업보다 우선한다.' };
const state = choice(['abnormal', 'normal', 'uncertain']);
const party = choice(['author', 'hq', 'management', 'owner', 'government', 'contractor', 'tenant', 'other', 'unknown']);
const event = object({
  kind: choice(['call', 'instruction']), agent: str, agentType: party, recipient: str, recipientType: party,
  direction: choice(['from', 'with', 'to', 'unknown']),
  state: { ...choice(['occurred', 'planned', 'negated', 'uncertain']), description: '각 사건만 판정. 이미 받은 지시는 실행·후속 전화가 예정/불발이어도 occurred다. 함께 있는 다른 사건의 부정을 옮기지 않는다.' },
  evidence: str,
});
module.exports = review => object({ lines: array(review
  ? object({ index: { type: 'INTEGER', minimum: 0, maximum: 79 }, facilities: array(object({ facility, role, state, evidence: str })), events: array(event) })
  : object({ index: { type: 'INTEGER', minimum: 0, maximum: 79 }, quote: str, facilities: array(object({ facility, subject: str, role, state, evidence: str, note: str })), events: array(event) })) });
