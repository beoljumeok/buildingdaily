// Gemini 네이티브 출력 제약. 서버와 실모델 검사가 같은 계약을 사용한다.
// 원문 일치·행 번호 중복·의미 일치는 클라이언트에서 별도로 검증한다.
const str = { type: 'STRING' };
const choice = values => ({ type: 'STRING', enum: values });
const object = properties => ({ type: 'OBJECT', properties, required: Object.keys(properties), propertyOrdering: Object.keys(properties) });
const array = items => ({ type: 'ARRAY', items });
const facility = choice(['승강기', '소방설비', '기계설비', '전기설비']);
const role = { ...choice(['state', 'topic', 'activity', 'external']), description: 'state=현장 공용설비 정상·이상·의심 상태 진술, topic=증상 대화 주제만, activity=작업·교육·계획만, external=다른 조직/장소 시설. 의심·미확인도 상태 진술이며, 이후 확인 예정이 함께 있어도 activity로 제외하지 않는다.' };
const state = { ...choice(['abnormal', 'normal', 'resolved', 'uncertain']), description: '현재 정상·이상 없음이 명시 확인되면 normal을 우선한다. resolved=같은 대상의 교체·수리·복구 조치는 마쳤으나 이후 정상 상태는 기록되지 않음. 예정·부분 조치·이상 지속은 resolved가 아니다.' };
const party = choice(['author', 'hq', 'management', 'owner', 'government', 'contractor', 'tenant', 'other', 'unknown']);
const event = object({
  kind: choice(['call', 'instruction']), agent: { ...str, description: '이 사건의 행위자·발신자 원문. 작성자가 생략됐다면 빈 문자열이며 작성자·관리소장 같은 명칭을 지어내지 않는다.' }, agentType: party,
  recipient: { ...str, description: '이 사건의 상대·수신자 원문. 작성자가 생략됐다면 빈 문자열이며 작성자·관리소장 같은 명칭을 지어내지 않는다.' }, recipientType: party,
  direction: choice(['from', 'with', 'to', 'unknown']),
  state: { ...choice(['occurred', 'planned', 'negated', 'uncertain']), description: '각 사건만 판정. 이미 받은 지시는 실행·후속 전화가 예정/불발이어도 occurred다. 함께 있는 다른 사건의 부정을 옮기지 않는다.' },
  evidence: str,
});
module.exports = review => object({ lines: array(review
  ? object({ index: { type: 'INTEGER', minimum: 0, maximum: 79 }, facilities: { ...array(object({ facility, role, state, evidence: str })), description: '설비 종류마다 한 항목. 같은 분야 여러 대상의 상태는 abnormal, uncertain, resolved, normal 순으로 집계하고 선택한 상태의 원문 근거를 남긴다.' }, events: array(event) })
  : object({ index: { type: 'INTEGER', minimum: 0, maximum: 79 }, quote: str, facilities: array(object({ facility, subject: str, role, state, evidence: str, note: str })), events: array(event) })) });
