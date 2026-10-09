// 10-09 검토에서 찾은 데이터 오류 3건의 재현 검사 — 고치기 전 판으로 돌리면 빨개져야 한다.
//   node scripts/check-workflow-fixes.mjs                 → 지금 판(public/js/features)
//   node scripts/check-workflow-fixes.mjs --src <폴더>    → 그 폴더의 calendar.js · workflow.js (고치기 전 판 비교용)
// ①달력: 달을 넘긴 뒤 '입력칸 안내문의 날짜'와 '실제 저장 날짜'가 같아야 한다
// ②승강기: 공단 자동 동기화(elv-)가 있는 현장은 설비 프로필이 승강기 일정을 또 만들지 않는다
// ③기한 변경: 옛 자동 일정만 정리(완료·증빙·점검일·메모가 있으면 보존) · 지난 기한으로 '기한 지남'을 새로 만들지 않는다
// ★오늘 날짜는 실제 시계가 아니라 주입값이다(§8-11 — 날짜 경계로 검사가 썩지 않게).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const at = process.argv.indexOf('--src');
const dir = at > 0 ? process.argv[at + 1] : fileURLToPath(new URL('../public/js/features/', import.meta.url));
const src = name => readFileSync(join(dir, name), 'utf8');
const fn = (code, name) => code.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\r?\\n\\}`))?.[0] || '';
const TODAY = '2026-10-15';
let failed = 0;
const check = async (label, body) => {
    try { await body(); console.log('PASS', label); }
    catch (e) { failed++; console.log('FAIL', label, '—', e.message.split('\n')[0]); }
};

async function main() {
    // ── ① 달력 ──
    const cal = src('calendar.js');
    const ctx = {
        state: { currentViewMonth: new Date(2026, 9, 20), selectedDate: '2026-10-20' }, saved: [],
        input: { placeholder: '', value: '' },
        getTodayStr: () => TODAY, dateKo: d => d, renderCalendar() {}, showLoading() {}, hideLoading() {}, uiAlert() {}, escHtml: s => s,
        formatDt: d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
    };
    ctx.document = { getElementById: () => ctx.input };
    ctx.aptCol = () => ({ add: async data => { ctx.saved.push(data); return { id: 'e' }; } });
    runInNewContext(['selectDate', 'moveMonth', 'addEvent'].map(n => fn(cal, n)).join('\n'), ctx);
    const shown = () => ctx.input.placeholder.match(/\d{4}-\d{2}-\d{2}/)?.[0];
    const addAndRead = async text => { ctx.input.value = text; await ctx.addEvent(); return ctx.saved.at(-1).date; };
    await check('① 달 넘기고 돌아온 뒤 — 안내문 날짜 = 선택일 = 저장 날짜', async () => {
        ctx.selectDate('2026-10-20');
        ctx.moveMonth(1); ctx.moveMonth(-1);
        const savedDate = await addAndRead('관리단 회의');
        assert.equal(shown(), ctx.state.selectedDate, `안내문 ${shown()} · 선택일 ${ctx.state.selectedDate}`);
        assert.equal(savedDate, shown(), `안내문은 ${shown()} 인데 ${savedDate} 에 저장`);
    });
    await check('① 다음 달로 넘긴 직후 — 안내문 날짜 = 저장 날짜', async () => {
        ctx.selectDate('2026-10-20');
        ctx.moveMonth(1);
        const savedDate = await addAndRead('저수조 청소');
        assert.equal(savedDate, shown(), `안내문은 ${shown()} 인데 ${savedDate} 에 저장`);
        assert.equal(savedDate.slice(0, 7), '2026-11');
    });

    // ── ②③ 설비 프로필 ──
    const wf = { getTodayStr: () => TODAY, console };
    runInNewContext(src('workflow.js').replace(/^import .*;\r?$/gm, '').replace(/^export /gm, ''), wf);
    // vm 안에서 만든 배열은 다른 realm 이라 deepEqual 이 프로토타입에서 갈린다 — 바깥 배열로 옮긴다
    const plan = (p, opts) => Array.from(wf.planInspectionSchedules(p, TODAY, opts));
    await check('② 공단 자동 동기화 현장 — 프로필이 승강기 일정을 만들지 않음(소방은 그대로)', async () => {
        const ids = plan({ elevator: 'yes', elevatorDate: '2026-12-01', elevatorMonths: '12', fire: 'yes', fireDate: '2026-11-01', fireMonths: '12' }, { autoElevator: true }).map(s => s.id);
        assert.ok(!ids.some(id => id.includes('elevator')), `승강기 일정이 또 생김: ${ids.join(', ')}`);
        assert.ok(ids.includes('profile-fire-2026-11-01'));
    });
    await check('② 자동 동기화가 없는 현장 — 승강기도 수동 프로필로 만든다', async () => {
        const ids = plan({ elevator: 'yes', elevatorDate: '2026-12-01', elevatorMonths: '0' }, { autoElevator: false }).map(s => s.id);
        assert.deepEqual(ids, ['profile-elevator-2026-12-01']);
    });
    await check('③ 지난 기한(주기 3개월) — 오늘 이후 회차부터, 기한 지남 0건', async () => {
        const dates = plan({ fire: 'yes', fireDate: '2026-01-15', fireMonths: '3' }).map(s => s.date);
        assert.ok(dates.length && dates.every(d => d >= TODAY), `지난 날짜 포함: ${dates.join(', ')}`);
        assert.equal(dates[0], '2026-10-15');
    });
    await check('③ 지난 기한(반복 없음) — 만들지 않고 다음 예정일을 요구', async () => {
        assert.throws(() => plan({ tank: 'yes', tankDate: '2026-09-01', tankMonths: '0' }), /지난 날짜/);
    });
    await check('③ 기한을 바꾸면 옛 자동 일정만 정리 — 완료·증빙·점검일·메모·수동·공단 일정은 보존', async () => {
        assert.equal(typeof wf.staleAutoSchedules, 'function', '정리 기능이 없다');
        const wanted = new Set(plan({ fire: 'yes', fireDate: '2026-11-20', fireMonths: '12' }).map(s => s.id));
        const docs = [
            { id: 'profile-fire-2026-11-01', data: {} },                                  // 옛 기한 — 지울 것
            { id: 'profile-fire-2026-11-20', data: {} },                                  // 새 기한 — 남김
            { id: 'profile-fire-2025-11-01', data: { completed: true } },                 // 완료 기록
            { id: 'profile-fire-2026-05-01', data: { evidence: [{ name: '필증.pdf' }] } }, // 증빙
            { id: 'profile-fire-2026-06-01', data: { checkedDate: '2026-06-02' } },       // 실제 점검일
            { id: 'profile-fire-2026-07-01', data: { evidenceNote: '기관 연기 통보' } },  // 메모
            { id: 'elv-9000002', data: {} }, { id: 'k1', data: {} },                     // 공단 동기화·수동 등록
        ];
        assert.deepEqual(Array.from(wf.staleAutoSchedules(docs, wanted)), ['profile-fire-2026-11-01']);
    });
    await check('③ 월말 보정 — 1월 31일 기준 3개월 주기', async () => {
        const dates = Array.from(wf.planInspectionSchedules({ fire: 'yes', fireDate: '2027-01-31', fireMonths: '3' }, '2026-12-01'), s => s.date);
        assert.deepEqual(dates, ['2027-01-31', '2027-04-30', '2027-07-31', '2027-10-31']);
    });

    console.log(failed ? `FAIL ${failed}건` : 'OK 데이터 오류 3건 재현 검사 통과');
    process.exitCode = failed ? 1 : 0;
}
main();
