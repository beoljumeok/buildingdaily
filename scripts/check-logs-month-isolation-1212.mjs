// 2026-12-12 모아보기 월 이동 시 오늘·업무기록·본사회신 일지 오염 방지 검증 + 머테이션(--mutate)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readTodaySrc } from './lib/today-src.mjs';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const mutate = process.argv.includes('--mutate');
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        if (mutate) { failed++; console.error(`FAIL [mutate expected red] ${name}`); }
        else console.log(`PASS ${name}`);
    } catch (e) {
        if (mutate) console.log(`PASS [mutate red] ${name} — ${e.message.slice(0, 80)}`);
        else { failed++; console.error(`FAIL ${name}:`, e.message); }
    }
}

// 1. worklog.js: loadLogs 가 현재 달일 때 currentMonthLogs/currentMonthLogsMonth 보존 + renderJournalRecent가 우선 참조
await test('1. worklog.js 이번 달 캐시 저장 및 최근 일지 격리', () => {
    let src = read('public/js/features/worklog.js');
    if (mutate) src = src.replace('state.currentMonthLogs = [...state.logsData];', '');
    assert.ok(src.includes('state.logsMonth = month;'));
    assert.ok(src.includes('state.currentMonthLogs = [...state.logsData];'));
    assert.ok(src.includes('state.currentMonthLogsMonth = month;'));
    assert.ok(src.includes('const recentLogs = state.currentMonthLogs || state.logsData || [];'));
});

// 2. today.js: 모아보기에서 지난달 보고 있어도 '어제 일지' 오탐 방지 + 매월 1일 오탐 방지 + 기존 테스트(logsMonth 없음) 호환
await test('2. today.js 어제 일지 오탐 방지 (지난달 열람 · 매월 1일 · 기존 테스트 호환)', () => {
    let src = readTodaySrc().replace(/\r\n/g, '\n');
    if (mutate) {
        src = src.replace(
            /const yMonth = [\s\S]*?if \(!flat && !ylog && recentLogs\.length\)/,
            `const ylog = (state.logsData || []).find(l => l.date === yesterday && (l.content || '').trim());\n    if (!flat && !ylog && (state.logsData || []).length)`
        );
    }
    const start = src.indexOf('const yesterday = shiftDateStr(getTodayStr(), -1);');
    const end = src.indexOf('secs.push(', start);
    const body = src.slice(start, end);
    const evalYesterdayEmpty = (todayStr, state) => {
        const shiftDateStr = (d, delta) => {
            const [y, m, day] = d.split('-').map(Number);
            const dt = new Date(y, m - 1, day + delta);
            return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
        };
        const fn = new Function('state', 'getTodayStr', 'shiftDateStr', 'flat',
            `${body} return true; } return false;`);
        return fn(state, () => todayStr, shiftDateStr, false);
    };

    // Case A: 12-12에 모아보기로 10월 열람 중(logsData=10월), currentMonthLogs에 12-11 일지 있음 → 오탐(true) 나면 안 됨!
    assert.equal(evalYesterdayEmpty('2026-12-12', {
        logsMonth: '2026-10',
        logsData: [{ date: '2026-10-05', content: '10월 일지' }],
        currentMonthLogsMonth: '2026-12',
        currentMonthLogs: [{ date: '2026-12-11', content: '어제 일지 있음' }],
    }), false, '지난달 열람 중 어제 일지가 있는데 비어있음 오탐');

    // Case B: 매월 1일(12-01, 어제=11-30), 12월만 로드됨 → 11월을 못 읽었으므로 오탐 나면 안 됨!
    assert.equal(evalYesterdayEmpty('2026-12-01', {
        logsMonth: '2026-12',
        logsData: [{ date: '2026-12-01', content: '오늘 일지' }],
        currentMonthLogsMonth: '2026-12',
        currentMonthLogs: [{ date: '2026-12-01', content: '오늘 일지' }],
    }), false, '매월 1일에 지난달 마지막 날을 비어있음으로 오탐');

    // Case C: 12-12에 이번 달 로드됐고 어제(12-11)가 실제로 비어 있음 → 정상 표시(true)
    assert.equal(evalYesterdayEmpty('2026-12-12', {
        logsMonth: '2026-12',
        logsData: [{ date: '2026-12-10', content: '그저께 일지' }],
        currentMonthLogsMonth: '2026-12',
        currentMonthLogs: [{ date: '2026-12-10', content: '그저께 일지' }],
    }), true);

    // Case D: 기존 테스트 호환 (logsMonth 없이 logsData만 세팅)
    assert.equal(evalYesterdayEmpty('2026-12-12', {
        logsData: [{ date: '2026-12-10', content: '그저께 일지' }],
    }), true);
});

// 3. record.js & workflow.js: currentMonthLogs 우선 사용
await test('3. record.js 업무일지 건수 및 workflow.js 내 기록 가져오기 격리', () => {
    let rec = read('public/js/features/record.js');
    let wf = read('public/js/features/workflow.js');
    if (mutate) {
        rec = rec.replace('Array.isArray(state.currentMonthLogs)', 'false');
        wf = wf.replace('state.currentMonthLogs || state.logsData', 'state.logsData');
    }
    assert.ok(rec.includes('Array.isArray(state.currentMonthLogs)'));
    assert.ok(wf.includes('state.currentMonthLogs || state.logsData'));
});

process.exitCode = failed ? 1 : 0;
