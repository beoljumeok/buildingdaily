// 줄 분류 바로잡기 — today.js lineFacility · toDraft · worklog.js 표시 계층 (2026-12-18 "새빛전기 정기점검 동행" 이 기계설비로 찍힘)
//   node scripts/check-line-facility.mjs            전부 OK 여야 exit 0
//   node scripts/check-line-facility.mjs --mutate   toDraft / 기타 보정 / worklog 표시 보정을 빼면 실패해야 exit 0
// 코드는 today.js 원문에서 잘라 온다(사본 없음). 모델 호출 없음.
import { readFileSync } from 'node:fs';
import { loadTodayApp } from './lib/today-app.mjs';

const SRC = readFileSync(new URL('../public/js/features/today.js', import.meta.url), 'utf8');
const WL_SRC = readFileSync(new URL('../public/js/features/worklog.js', import.meta.url), 'utf8');
const draft = (category, summary) => ({ kind: '일지', summary, location: '', category, dateOffset: 0, dateISO: null });

const CASES = [
    ['실사례: 전기 업체 점검 동행 → 기계설비를 전기설비로', '기계설비', '새빛전기 정기점검 동행', '전기설비'],
    ['맞게 분류된 건 그대로', '전기설비', '새빛전기 정기점검 실시', '전기설비'],
    ['두 설비 낱말이 같이 보이면 모델 판단', '기계설비', '새빛전기 소방점검 동행', '기계설비'],
    ['설비가 아닌 분류는 손대지 않음', '지출·계약', '새빛전기 점검 견적 수령', '지출·계약'],
    ['비설비 분류(주차·관리비·점검순찰) 보호', '주차', '주차장 차단기 고장 확인', '주차'],
    ['비설비 분류(관리비·수납) 보호', '관리비·수납', '한전 전기요금 고지서 확인', '관리비·수납'],
    ['분류 없는 옛 손입력 줄은 빈칸 유지', '', '새빛전기 정기점검 동행', ''],
    ['낱말이 없으면 모델 판단', '기계설비', '정기점검 업체 동행', '기계설비'],
    ['기계실 펌프 = 기계 하나', '전기설비', '지하 급수펌프 소음 확인', '기계설비'],
    ['기타로 빠진 단일 설비 보정 (새빛전기)', '기타', '새빛전기 정기점검 동행', '전기설비'],
    ['추가 전기 키워드: 변압기·발전기·형광등', '기계설비', '지하 변압기 온도 점검', '전기설비'],
    ['추가 기계 키워드: 열교환기·냉동기', '전기설비', '열교환기 압력 확인', '기계설비'],
    ['추가 소방 키워드: 비상벨·제연', '기계설비', '3층 비상벨 오작동 점검', '소방설비'],
    ['LED+유도등 두 설비 겹치면 모델 판단 유지', '소방설비', '계단 LED 유도등 교체', '소방설비'],
];

function checkWorklogWiring(wlSrc, todaySrc) {
    const checks = [
        ['today.js lineFacility export 존재', /export\s*\{\s*lineFacility\s*\}/.test(todaySrc)],
        ['today.js restoreTodayThread 일지·민원 lineFacility 적용', (todaySrc.match(/category:\s*lineFacility\(/g) || []).length >= 3],
        ['worklog.js lineFacility import 존재', /import\s*\{[^}]*\blineFacility\b[^}]*\}\s*from\s*['"]\.\/today\.js['"]/.test(wlSrc)],
        ['worklog.js 모아보기(subOf)·타임라인(catOf)·검색(timelineRows/recordsTimelineRows) 적용', (wlSrc.match(/lineFacility\(/g) || []).length >= 5],
    ];
    return checks.map(([name, ok]) => ({ name, ok, got: ok ? 'wired' : 'missing', want: 'wired' }));
}

function run(src, wlSrc = WL_SRC) {
    const { toDraft } = loadTodayApp({ key: '', model: 'x', todayIso: '2026-12-18', geminiText: () => '', src });
    const draftRes = CASES.map(([name, cat, line, want]) => {
        const got = toDraft(draft(cat, line), line, null).category;
        return { name, ok: got === want, got, want };
    });
    return [...draftRes, ...checkWorklogWiring(wlSrc, src)];
}

function main() {
    if (process.argv.includes('--mutate')) {
        const muts = [
            ['toDraft lineFacility 제거',
                SRC.replace(/category: lineFacility\((String\(x\.category \|\| ''\)\.trim\(\)\.slice\(0, 12\)), [^\n]*\),/, 'category: $1,'),
                WL_SRC],
            ['기타 보정 제거',
                SRC.replace("if (!STD_FACILITIES.includes(cat) && cat !== '기타') return cat;", 'if (!STD_FACILITIES.includes(cat)) return cat;'),
                WL_SRC],
            ['worklog 표시 보정 제거',
                SRC,
                WL_SRC.replace('return (m && m.cat) ? lineFacility(m.cat, `${key} ${m.loc || \'\'}`) : \'\';', "return (m && m.cat) ? m.cat : '';")],
        ];
        let fail = 0;
        for (const [label, s, w] of muts) {
            if (s === SRC && w === WL_SRC) { console.log(`✗ 머테이션 대상을 못 찾음: ${label}`); fail++; continue; }
            const caught = run(s, w).some((r) => !r.ok);
            console.log(caught ? `✓ 머테이션 잡힘 (${label})` : `✗ 머테이션 놓침 (${label})`);
            if (!caught) fail++;
        }
        process.exitCode = fail ? 1 : 0;
        return;
    }
    const res = run(SRC, WL_SRC);
    for (const r of res) console.log(r.ok ? 'PASS' : 'FAIL', r.name, r.ok ? '' : `→ ${r.got} (기대 ${r.want})`);
    const fail = res.filter((r) => !r.ok).length;
    console.log(fail ? `실패 ${fail}건` : `전부 통과 (${res.length}건)`);
    process.exitCode = fail ? 1 : 0;
}
main();
