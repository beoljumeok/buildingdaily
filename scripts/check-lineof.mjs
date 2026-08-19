// 간편기록 위치 붙이기 체크 — 실행: node scripts/check-lineof.mjs
//
// 왜 필요한가: 2026-08-18 시연 중 민원이 이렇게 저장됐다.
//   "207호, 307호 207호 누수 발생, 307호 원인 파악 및 조치 완료"
//   호실이 두 번 찍혀 문장이 뭉개졌고, 보는 사람에게는 AI가 잘못 알아들은 것처럼 보였다.
//   실제로는 요약이 맞았고 위치를 앞에 한 번 더 붙인 쪽이 틀렸다.
//   중복 방지 가드는 **있었지만** 위치가 "207호, 307호"처럼 여러 곳일 때
//   통짜 비교(summary.includes(location))가 실패했다 — 요약에는 나뉘어 들어가 있어서다.
import assert from 'node:assert';
import { lineOf } from '../public/js/utils/text.js';

const cases = [
    // ★실제로 터진 그 케이스
    [{ location: '207호, 307호', summary: '207호 누수 발생, 307호 원인 파악 및 조치 완료' },
     '207호 누수 발생, 307호 원인 파악 및 조치 완료'],
    // 위치가 요약에 없으면 앞에 붙인다(원래 동작)
    [{ location: '506호', summary: '천장 누수 확인, 업체 접수함' },
     '506호 천장 누수 확인, 업체 접수함'],
    // 통짜로 들어 있으면 안 붙인다(원래 가드)
    [{ location: '506호', summary: '506호 천장 누수 확인' }, '506호 천장 누수 확인'],
    // 여러 곳 중 하나만 요약에 있으면 붙인다 — 빠진 정보를 버리면 안 된다
    [{ location: '301호, 302호', summary: '301호 배관 점검함' }, '301호, 302호 301호 배관 점검함'],
    // 가운뎃점·'및' 구분자
    [{ location: '지하1층·지하2층', summary: '지하1층 집수정 청소, 지하2층 배수구 준설' },
     '지하1층 집수정 청소, 지하2층 배수구 준설'],
    [{ location: '옥상 및 계단실', summary: '옥상 방수 점검, 계단실 등기구 교체' },
     '옥상 방수 점검, 계단실 등기구 교체'],
    // 위치가 없으면 요약 그대로
    [{ location: '', summary: '분리수거장 정리' }, '분리수거장 정리'],
    [{ summary: '소화기 점검' }, '소화기 점검'],
];
for (const [d, want] of cases) {
    const got = lineOf(d);
    assert.strictEqual(got, want,
        `\n  입력: ${JSON.stringify(d)}\n  기대: ${JSON.stringify(want)}\n  실제: ${JSON.stringify(got)}`);
}

// 저장 경로가 실제로 이 함수를 쓰는가
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../public/js/features/today.js', import.meta.url), 'utf8');
assert.ok(/import \{ lineOf \} from '\.\.\/utils\/text\.js';/.test(src), 'today.js가 lineOf를 import하지 않는다');
assert.ok(/const content = lineOf\(d\);/.test(src), '민원 저장이 lineOf를 안 거친다');

console.log(`check-lineof OK — 여러 호실 중복 방지 · 누락 시 부착 (${cases.length}케이스)`);
