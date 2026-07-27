const ALL_OK_RE = /(전부|모두|다)\s*(정상|이상\s*없|이상무)|이상\s*없(음|었|고|습니다)|특이사항\s*없/;
const cases = [
  ['점검 다 돌았고 전부 정상', true],
  ['시설물 점검 모두 이상없음', true],
  ['건물 순찰, 이상 없음', true],
  ['점검했고 특이사항 없음', true],
  ['시설물 점검 완료', false],           // 결과 말 안 함 → 채우면 안 됨
  ['건물 시설물 점검', false],
  ['배수펌프 소리 이상해서 업체 불렀음', false],
  ['승강기만 정상', false],              // 부분 언급 → LLM이 처리
];
let fail = 0;
for (const [t, want] of cases) {
  const got = ALL_OK_RE.test(t);
  if (got !== want) { console.log(`FAIL "${t}" → ${got}, 기대 ${want}`); fail++; }
}
console.log(fail ? `${fail}건 실패` : `전부 통과 (${cases.length}건)`);
process.exit(fail ? 1 : 0);
