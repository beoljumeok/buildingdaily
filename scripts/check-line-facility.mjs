// 줄 분류 바로잡기 — today.js lineFacility · toDraft (2026-12-18 "새빛전기 정기점검 동행" 이 기계설비로 찍힘)
//   node scripts/check-line-facility.mjs            전부 OK 여야 exit 0
//   node scripts/check-line-facility.mjs --mutate   toDraft 에서 바로잡기를 뺀 원문으로 — 실패해야 exit 0
// 코드는 today.js 원문에서 잘라 온다(사본 없음). 모델 호출 없음.
import { readFileSync } from 'node:fs';
import { loadTodayApp } from './lib/today-app.mjs';

const SRC = readFileSync(new URL('../public/js/features/today.js', import.meta.url), 'utf8');
const draft = (category, summary) => ({ kind: '일지', summary, location: '', category, dateOffset: 0, dateISO: null });

const CASES = [
    ['실사례: 전기 업체 점검 동행 → 기계설비를 전기설비로', '기계설비', '새빛전기 정기점검 동행', '전기설비'],
    ['맞게 분류된 건 그대로', '전기설비', '새빛전기 정기점검 실시', '전기설비'],
    ['두 설비 낱말이 같이 보이면 모델 판단', '기계설비', '새빛전기 소방점검 동행', '기계설비'],
    ['설비가 아닌 분류는 손대지 않음', '지출·계약', '새빛전기 점검 견적 수령', '지출·계약'],
    ['낱말이 없으면 모델 판단', '기계설비', '정기점검 업체 동행', '기계설비'],
    ['기계실 펌프 = 기계 하나', '전기설비', '지하 급수펌프 소음 확인', '기계설비'],
];

function run(src) {
    const { toDraft } = loadTodayApp({ key: '', model: 'x', todayIso: '2026-12-18', geminiText: () => '', src });
    return CASES.map(([name, cat, line, want]) => {
        const got = toDraft(draft(cat, line), line, null).category;
        return { name, ok: got === want, got, want };
    });
}

function main() {
    if (process.argv.includes('--mutate')) {
        const mut = SRC.replace(/category: lineFacility\((String\(x\.category \|\| ''\)\.trim\(\)\.slice\(0, 12\)), [^\n]*\),/, 'category: $1,');
        if (mut === SRC) { console.log('머테이션 대상을 못 찾음'); process.exitCode = 1; return; }
        const caught = run(mut).some((r) => !r.ok);
        console.log(caught ? '✓ 머테이션 잡힘(바로잡기를 빼면 실패)' : '✗ 머테이션 놓침');
        process.exitCode = caught ? 0 : 1;
        return;
    }
    const res = run(SRC);
    for (const r of res) console.log(r.ok ? 'PASS' : 'FAIL', r.name, r.ok ? '' : `→ ${r.got} (기대 ${r.want})`);
    const fail = res.filter((r) => !r.ok).length;
    console.log(fail ? `실패 ${fail}건` : '전부 통과');
    process.exitCode = fail ? 1 : 0;
}
main();
