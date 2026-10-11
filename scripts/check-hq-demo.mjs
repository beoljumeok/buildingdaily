// 본사 데모 8곳(hq-demo.js) — 시계를 고정해 배지 배치·날짜를 잰다.  node scripts/check-hq-demo.mjs
//   ① 2026-10-06 11:00 KST: 위험 1(서일) · 주의 3(신원·윤정·성희) · 정상 4(일지 공백은 평일 기준)
//   ② 일지 날짜가 주말·공휴일(추석·대체공휴일 포함)에 떨어지지 않는다
//   ③ KST 오전 8:30(UTC 전날 23:30)에도 '오늘'이 KST 날짜다 — UTC 로 세면 하루 밀린다
import assert from 'node:assert/strict';

const at = (iso) => { Date.now = () => new Date(iso).getTime(); };
async function main() {
    const demo = await import('../public/js/features/hq-demo.js');
    const { classifySummary } = await import('../public/js/features/hqJudge.js');

    at('2026-10-06T02:00:00Z');                       // 10-06 11:00 KST
    const today = demo.todayISO();
    assert.equal(today, '2026-10-06');
    const lv = Object.fromEntries(demo.demoSites().map((s) => [s.name, classifySummary(s, today).level]));
    assert.deepEqual(Object.keys(lv).filter((k) => lv[k] === '위험').sort(), ['예시빌딩'].sort(), JSON.stringify(lv));
    assert.deepEqual(Object.keys(lv).filter((k) => lv[k] === '주의').sort(), ['예시빌딩', '신원스타상가', '예시빌딩'].sort(), JSON.stringify(lv));
    const logGapSite = demo.demoSites().find(s => s.name === '신원스타상가');
    assert.match(classifySummary(logGapSite, today).reasons.join(' '), /평일 3일/, 'demo log gap follows weekday policy without changing the demo records');

    const OFF = new Set(['2026-08-15', '2026-08-17', '2026-09-24', '2026-09-25', '2026-09-26', '2026-10-03', '2026-10-05']);
    for (let bi = 0; bi < demo.DEMO_BUILDINGS.length; bi++) {
        for (const g of demo.demoSiteData(`demo-${bi}`).logGroups) {
            const [m, d] = g.date.match(/\d+/g).map(Number);
            const iso = `2026-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            const w = new Date(iso + 'T00:00:00Z').getUTCDay();
            assert.ok(w !== 0 && w !== 6 && !OFF.has(iso), `${demo.DEMO_BUILDINGS[bi].name} ${iso} 는 쉬는 날`);
        }
    }

    at('2026-10-05T23:30:00Z');                       // 10-06 08:30 KST
    assert.equal(demo.todayISO(), '2026-10-06');
    console.log('check-hq-demo OK —', JSON.stringify(lv));
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; });
