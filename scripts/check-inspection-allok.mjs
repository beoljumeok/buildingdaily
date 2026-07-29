// today.js allOkFromText 회귀 체크 — 설비 점검 '전체 정상' 판정 (법정 증거 날조 방지)
// 실행: node scripts/check-inspection-allok.mjs
// ponytail: today.js는 firebase 의존이라 node에서 import 불가 → 로직 사본. today.js 쪽을 고치면 여기도 같이.
const FACILITY_WORD_RE = /승강기|엘리베이터|소방|수신반|급수|배수|펌프|전기|수전|발전기|냉난방|보일러|공조/;
function allOkFromText(text) {
    const t = String(text || '');
    if (/(전부|모두|다)\s*(정상|이상\s*없|이상무)/.test(t)) return true;
    return /이상\s*없(음|었|고|습니다)|특이사항\s*없/.test(t) && !FACILITY_WORD_RE.test(t);
}
const cases = [
  ['점검 다 돌았고 전부 정상', true],
  ['시설물 점검 모두 이상없음', true],
  ['건물 순찰, 이상 없음', true],
  ['점검했고 특이사항 없음', true],
  ['시설물 점검 완료', false],           // 결과 말 안 함 → 채우면 안 됨
  ['건물 시설물 점검', false],
  ['배수펌프 소리 이상해서 업체 불렀음', false],
  ['승강기만 정상', false],              // 부분 언급 → LLM이 처리
  ['소방 수신반 이상 없음 확인했어', false], // 특정 설비 지목 → 전체 채움 금지 (모델 ②경로 몫)
  ['승강기 포함 다 이상무', true],        // 설비명 있어도 명시적 전체-정상은 성립
];
let fail = 0;
for (const [t, want] of cases) {
  const got = allOkFromText(t);
  if (got !== want) { console.log(`FAIL "${t}" → ${got}, 기대 ${want}`); fail++; }
}
console.log(fail ? `${fail}건 실패` : `전부 통과 (${cases.length}건)`);
process.exit(fail ? 1 : 0);
