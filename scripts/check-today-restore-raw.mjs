// 오늘 적기 — 다시 열어도 '내가 적은 말' 말풍선이 정리 결과 위에 되살아나는가 (2026-12-10)
//   실행: node scripts/check-today-restore-raw.mjs   (자체 서버 — 5599 불필요)
//
//   R1 실제 저장 경로로 두 번 적고 → 대화를 비우고 다시 열면: 원문1 → 그 줄들 → 원문2 → 그 줄들
//   R2 민원은 legacyRef 로 짝짓는다 — 원문 아래 그 민원 줄
//   R3 ★옛 데이터 모양(records 없음 · P0-4 이전) → 원문 말풍선 없이 예전처럼 한 묶음, 줄은 하나도 안 빠진다
//   R4 records 를 못 읽으면(규칙·네트워크) → R3 과 같다. 화면이 죽지 않는다
//   R5 짝 없는 줄(업무 기록 탭에서 적은 줄)은 원문을 추측해 붙이지 않고 맨 위 묶음으로
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    const app = await openFakeApp(browser);
    const R = await app.page.evaluate(async () => {
        const S = (await import('/js/store.js')).state;
        const today = await import('/js/features/today.js');
        const fb = await import('/js/api/firebase.js');
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const settle = async () => { await sleep(60); for (let i = 0; i < 200 && S.todayBusy; i++) await sleep(30); await sleep(80); };
        const T = window.__T;
        const item = (o) => ({ kind: '일지', location: '', dateOffset: 0, dateISO: null, ask: '', category: '기타', ...o });
        const wipe = () => { for (const n of ['workLogs', 'records', 'complaints', 'recordRaw']) window.__rows(n).length = 0; };
        const reopen = async () => {
            Object.assign(S, { todayDrafts: [], todayInspection: null, todayMsgs: [], todayRecent: [], todayPendingRecIds: [], todayBusy: false });
            today.onTodayTabEnter(); await settle();
        };
        // 대화창을 위에서부터 읽는다: ['나:원문', '줄', …]
        const thread = () => [...document.querySelectorAll('#todayThread > .tdy6-me, #todayThread > .tdy6-saved')]
            .map((e) => e.classList.contains('tdy6-me') ? '나:' + e.firstChild.textContent.trim() : e.querySelector('.tdy6-saved-line').textContent.trim());
        const out = {};

        // R1 — 실제 저장 경로
        wipe(); await reopen();
        await window.__say('아침에 저수조 봤는데 괜찮고 펌프도 잘 돌아', { op: 'add', items: [item({ summary: '저수조 수위·펌프 이상 없음' })] });
        await settle(); await today.autoCommitPending(); await settle();
        await window.__say('복도등 두개 갈고 주차장 순찰 두번 돌았어', { op: 'add', items: [item({ summary: '복도등 2개 교체' }), item({ summary: '주차장 순찰 2회' })] });
        await settle(); await today.autoCommitPending(); await settle();
        out.R1live = thread();
        await reopen();
        out.R1 = thread();

        // R2 — 민원(가짜 batch 는 쓰지 않으므로 저장된 모양을 직접 놓는다 — 실제 commitComplaintCreate 가 남기는 꼴)
        window.__rows('complaints').push({ _id: 'c1', date: T, content: '301호 천장 누수 신고', category: '누수', status: '처리중' });
        window.__rows('records').push(
            { _id: 'in9', date: T, text: '301호 천장에서 물 샌대서 업체 불렀어', kind: null, aiStatus: 'ok', source: 'today', inputId: 'in9', supersededAt: 1 },
            { _id: 'r9', date: T, text: '301호 천장 누수 신고', kind: '민원', source: 'today', inputId: 'in9', legacyRef: 'complaints/c1' });
        await reopen();
        out.R2 = thread();

        // R3 — 옛 데이터: 일지 문서만 있고 records 는 없다
        wipe();
        window.__rows('workLogs').push({ _id: 'w1', date: T, content: '옛 줄 하나\n옛 줄 둘' });
        window.__rows('complaints').push({ _id: 'c2', date: T, content: '옛 민원', status: '처리중' });
        await reopen();
        out.R3 = thread();

        // R4 — records 조회가 실패
        const real = fb.db.collection;
        fb.db.collection = (top) => {
            const ap = real(top);
            if (top !== 'apartments') return ap;
            return { ...ap, doc: (x) => { const d = ap.doc(x); return { ...d, collection: (n) => n === 'records'
                ? { where: () => ({ get: async () => { throw new Error('permission-denied'); } }) } : d.collection(n) }; } };
        };
        await reopen();
        out.R4 = thread();
        fb.db.collection = real;

        // R5 — 짝 있는 입력 + 짝 없는 줄(업무 기록 탭)
        wipe();
        window.__rows('workLogs').push({ _id: 'w2', date: T, content: '업무 기록 탭에서 적은 줄\n엘리베이터 점검 입회' });
        window.__rows('records').push(
            { _id: 'in5', date: T, text: '엘베 점검 업체 와서 입회했어', kind: null, source: 'today', inputId: 'in5', supersededAt: 1 },
            { _id: 'r5', date: T, text: '엘리베이터 점검 입회', kind: '일지', source: 'today', inputId: 'in5' },
            { _id: 'r6', date: T, text: '업무 기록 탭에서 적은 줄', kind: '일지', source: 'worklog' });
        await reopen();
        out.R5 = thread();
        return out;
    });
    await app.close(); await browser.close();

    const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const cases = [
        ['R1 다시 열어도 원문1 → 줄 → 원문2 → 줄들', eq(R.R1, ['나:아침에 저수조 봤는데 괜찮고 펌프도 잘 돌아', '저수조 수위·펌프 이상 없음', '나:복도등 두개 갈고 주차장 순찰 두번 돌았어', '복도등 2개 교체', '주차장 순찰 2회']), R.R1],
        ['R1 다시 연 모습 = 적은 직후 모습', eq(R.R1, R.R1live), R.R1live],
        ['R2 민원도 제 원문 아래', R.R2.join('|').includes('나:301호 천장에서 물 샌대서 업체 불렀어|301호 천장 누수 신고'), R.R2],
        ['R3 옛 데이터 — 원문 없이 줄은 전부', eq(R.R3, ['옛 줄 하나', '옛 줄 둘', '옛 민원']), R.R3],
        ['R4 records 실패 — 옛 모습 그대로', eq(R.R4, R.R3), R.R4],
        ['R5 짝 없는 줄은 맨 위, 원문 안 붙음', eq(R.R5, ['업무 기록 탭에서 적은 줄', '나:엘베 점검 업체 와서 입회했어', '엘리베이터 점검 입회']), R.R5],
        ['페이지 오류 없음', !app.errs.length, app.errs],
    ];
    let bad = 0;
    for (const [name, ok, got] of cases) { console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : '\n    받은 것: ' + JSON.stringify(got)}`); if (!ok) bad++; }
    process.exitCode = bad ? 1 : 0;
}
main();
