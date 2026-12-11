// 2026-10-14 데모 QA 의 작은 FAIL 3건 회귀 검사 — 가짜 Firestore 위의 실제 앱 코드로 잰다
//   실행: node scripts/check-edit-and-overdue.mjs            (운영 데이터 접근 없음)
//        node scripts/check-edit-and-overdue.mjs --mutate   (고친 것을 하나씩 되돌려 빨개지는지)
//
//   U01 고치기를 눌러도 입력칸에 새로 쓰던 글은 남는다 (저장 카드 고치기 · 초안 고치기 둘 다)
//   L02 "아니 전화만 한거고 …" 는 취소가 아니라 정정이다 — '아니' 를 떼고 반영. "아니 됐어" 는 취소
//   U07 현황판 법정 점검에 기한 지난 미완료 점검이 보인다
//   U09 PC 저장 카드의 고치기·× 가 누르기 충분히 크고, 글자를 키워도 기록 영역이 가로로 안 넘친다
//   D03 업무 기록 탭에서 한 줄 고치면 그 줄의 시각·분류(workLogs.meta)가 따라간다 · 전혀 다른 말이면 안 따라간다
//   (D01 '조회 중 친 글' 은 check-log-date-race ⑥⑦⑧)
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
// [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['U01 입력 보존', 'today.js', 'if (!input || !input.value.trim() || state.todayPending) return false;', 'return false;', ['U01']],
    ['L02 취소 판정', 'today.js', 'if (EDIT_CANCEL_RE.test(text)) {', 'if (/^(아니|취소|됐어|그만|냅둬|놔둬|말아|안\\s*할|하지\\s*마|그냥\\s*둬)/.test(text)) {', ['L02']],
    ['D03 meta 옮기기', 'worklog.js', 'update(meta ? { ...logDataObj, meta } : logDataObj)', 'update(logDataObj)', ['D03']],
    ['D03 비슷한 줄만', 'worklog.js', 'if (!pairs.length || pairs.filter((p) => flat(to).includes(p)).length * 2 < pairs.length) return null;', '', ['D03']],
    ['U07 기한 지남', 'dashboard.js', 'if (!isCompleted && dashCount < 4) {', 'if (!isCompleted && diff >= 0 && dashCount < 4) {', ['U07']],
];

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1, 4));
    const R = await app.page.evaluate(async () => {
        const store = await import('/js/store.js');
        const today = await import('/js/features/today.js');
        const dash = await import('/js/features/dashboard.js');
        const dom = await import('/js/utils/dom.js');
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const T = window.__T;
        const day = (n) => { const d = new Date(`${T}T12:00:00`); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };
        const input = document.getElementById('todayInput');
        const item = (o) => ({ kind: '일지', location: '', dateOffset: 0, dateISO: null, ask: '', category: '승강기', ...o });
        const lastAi = () => [...store.state.todayMsgs].reverse().find((m) => m.role === 'ai')?.content || '';
        const editBtn = () => document.querySelector('#todayThread [data-action="editSavedItem"]');
        const send = async (text) => { input.value = text; await today.sendTodayMsg(); for (let i = 0; i < 40 && store.state.todayBusy; i++) await sleep(50); };
        const out = {};

        // 준비 — 한 줄 저장
        await window.__say('아침에 엘베 좀 덜컹해서 업체 전화해놨음', { op: 'add', items: [item({ summary: '엘리베이터 덜컹거림 업체 점검 요청' })] });
        await today.autoCommitPending(); await sleep(300);
        out.saved = window.__doc(T)?.content || '';
        out.hasBtn = !!editBtn();

        // U01 — 새 글을 쓰던 중 저장 카드 고치기
        input.value = 'QA 새로 쓰던 글';
        editBtn()?.click(); await sleep(100);
        out.u01 = { input: input.value, pending: !!store.state.todayPending };

        // L02 — 정정 말투 / 취소 말
        input.value = '';
        editBtn()?.click(); await sleep(100);
        out.l02open = { input: input.value, pending: !!store.state.todayPending };
        // ★고치기는 '…안했음' 같은 말끝이면 추출을 탄다(2026-12-11 applySmartEdit · check-smart-edit).
        //   여기선 '아니' 떼기만 재므로 AI 를 실패시켜 예전처럼 그대로 들어가게 한다 — 안 비우면 앞의 엘리베이터 응답이 재사용된다.
        window.__model = null;
        await send('아니 전화만 한거고 점검 부탁은 아직 안했음');
        out.l02fix = { content: window.__doc(T)?.content || '', ai: lastAi() };
        editBtn()?.click(); await sleep(100);
        await send('아니 됐어');
        out.l02cancel = { content: window.__doc(T)?.content || '', ai: lastAi() };

        // U01 — 초안 고치기도 새 글을 덮지 않는다
        await window.__say('오후에 계단 전등 교체했음', { op: 'add', items: [item({ summary: '계단 전등 교체', category: '전기' })] });
        const drafts = store.state.todayDrafts.length;
        input.value = 'QA 초안 옆에 쓰던 글';
        today.fixTodayDraft(); await sleep(50);
        out.u01draft = { input: input.value, drafts, after: store.state.todayDrafts.length };
        input.value = '';

        // D03 — 업무 기록 탭에서 한 줄 고치기 → 그 줄의 시각·분류(meta)가 새 줄로 따라간다
        const worklog = await import('/js/features/worklog.js');
        const Y = day(-1);
        const OLD = '관리비 12만 원 입금 확인', NEW = 'QA-03 관리비 12만원 입금 확인. 영수증은 아직 처리 전';
        window.__rows('workLogs').push({ _id: 'wl-y', date: Y, content: ['QA 순찰', OLD, '직원 회의'].join('\n'), workPhotos: [], tags: [],
            meta: [{ line: 'QA 순찰', at: '08:00', cat: '시설' }, { line: OLD, at: '09:14', cat: '관리비·수납' }, { line: '직원 회의', at: '10:00', cat: '기타' }] });
        const ta = document.getElementById('logContent');
        const saveWith = async (from, to) => {
            for (let i = 0; i < 40 && ta.value.indexOf(from) < 0; i++) await sleep(50);
            ta.value = ta.value.replace(from, to);
            await worklog.saveWorkLog(); await sleep(300);
        };
        worklog.editLogFromList(Y); await sleep(300);
        out.d03open = { content: ta.value, editing: store.state.editingLogId };
        await saveWith(OLD, NEW);
        const metaOf = () => (window.__doc(Y)?.meta || []).map((m) => `${m.line}|${m.at}|${m.cat}`);
        out.d03 = { content: window.__doc(Y)?.content || '', meta: metaOf() };
        // 줄을 전혀 다른 말로 바꾸면 옛 시각·분류가 따라가지 않는다
        await saveWith('직원 회의', '보도블럭 보수 작업');
        out.d03b = { content: window.__doc(Y)?.content || '', meta: metaOf() };

        // U07 — 현황판 법정 점검
        window.__rows('legalCheckups').push(
            { _id: 'lc-over', name: 'QA 지난 승강기 자체점검', date: day(-6), completed: false },
            { _id: 'lc-next', name: 'QA 내일 소방 점검', date: day(1), completed: false },
            { _id: 'lc-done', name: 'QA 끝난 점검', date: day(-3), completed: true });
        dash.initDashboardListeners(); await sleep(100);
        out.u07 = document.getElementById('dashInspList')?.innerText || '';
        dom.changeTab('tabToday', null);
        return out;
    });
    // U09 — PC 1068px 에서 글자 크기별 버튼 높이 · 기록 영역 가로 넘침
    //   ★CSS 는 fake-app 머테이션(features/ 만)이 못 바꾼다 — 옛 CSS 로 바꿔 끼워 재 보니 19/22.5/24px · 넘침 0/11/46px 였다(2026-10-14)
    await app.page.setViewportSize({ width: 1068, height: 800 });
    R.u09 = [];
    for (const fs of ['', 'large', 'xlarge']) {
        R.u09.push(await app.page.evaluate(async (fs) => {
            if (fs) document.documentElement.dataset.fontsize = fs; else delete document.documentElement.dataset.fontsize;
            await new Promise((z) => setTimeout(z, 150));
            const h = (sel) => Math.round((document.querySelector(sel)?.getBoundingClientRect().height || 0) * 10) / 10;
            const th = document.getElementById('todayThread');
            return { fs: fs || 'normal', edit: h('#todayThread .tdy6-acts button'), x: h('#todayThread .tdy6-saved-x'), overflow: th.scrollWidth - th.clientWidth };
        }, fs));
    }
    const errs = app.errs; const hit = app.hit();
    await app.close();
    const checks = [
        ['준비 — 한 줄 저장 · 고치기 버튼', R.saved.includes('업체 점검 요청') && R.hasBtn, R],
        ['U01 저장 카드 고치기 — 쓰던 글이 남는다', R.u01.input === 'QA 새로 쓰던 글' && !R.u01.pending, R.u01],
        ['U01 초안 고치기 — 쓰던 글이 남고 초안도 그대로', R.u01draft.input === 'QA 초안 옆에 쓰던 글' && R.u01draft.after === R.u01draft.drafts && R.u01draft.drafts > 0, R.u01draft],
        ['L02 빈 칸에선 고치기가 그 줄을 채운다 (과잉 차단 아님)', R.l02open.input.includes('업체 점검 요청') && R.l02open.pending, R.l02open],
        ['L02 "아니 …" 정정은 반영된다 · 앞의 아니는 뗀다', R.l02fix.content.includes('전화만 한거고 점검 부탁은 아직 안했음') && !R.l02fix.content.includes('아니 전화') && !R.l02fix.content.includes('업체 점검 요청'), R.l02fix],
        ['L02 "아니 됐어" 는 취소', R.l02cancel.ai === '수정을 취소했어요.' && R.l02cancel.content === R.l02fix.content, R.l02cancel],
        ['D03 준비 — 지난 날짜 일지를 업무 기록 탭으로 불러온다', R.d03open.content.includes('관리비 12만 원 입금 확인') && R.d03open.editing === 'wl-y', R.d03open],
        ['D03 한 줄 고치면 그 줄의 시각·분류가 새 줄로 따라간다', R.d03.content.includes('QA-03 관리비') && R.d03.meta.includes('QA-03 관리비 12만원 입금 확인. 영수증은 아직 처리 전|09:14|관리비·수납') && R.d03.meta.includes('QA 순찰|08:00|시설'), R.d03],
        ['D03 전혀 다른 말로 바꾼 줄에는 옛 시각·분류가 안 붙는다', R.d03b.content.includes('보도블럭 보수 작업') && !R.d03b.meta.some((m) => m.startsWith('보도블럭')), R.d03b],
        ['U07 기한 지난 미완료가 보인다', R.u07.includes('QA 지난 승강기 자체점검') && R.u07.includes('D+6') && R.u07.includes('기한 지남'), R.u07],
        ['U07 다가오는 점검도 그대로 · 완료는 빠진다', R.u07.includes('QA 내일 소방 점검') && R.u07.includes('D-1') && !R.u07.includes('QA 끝난 점검'), R.u07],
        ['U09 고치기·× 누르는 높이 36px 이상 (보통·크게·아주 크게)', R.u09.every((m) => m.edit >= 36 && m.x >= 36), R.u09],
        ['U09 글자를 키워도 기록 영역이 가로로 넘치지 않는다', R.u09.every((m) => m.overflow <= 0), R.u09],
        ['페이지 예외 0', errs.length === 0, errs],
    ];
    return { checks, hit };
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!MUTATE) {
            const { checks } = await run(browser, null);
            let bad = 0;
            for (const [name, ok, detail] of checks) {
                if (!ok) bad++;
                console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '\n      ' + JSON.stringify(detail).slice(0, 400)}`);
            }
            console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${checks.length}항목)`);
            process.exitCode = bad ? 1 : 0;       // ★process.exit() 금지 (§8-4)
            return;
        }
        let missed = 0;
        for (const mut of MUTS) {
            const { checks, hit } = await run(browser, mut);
            const red = checks.filter(([name, ok]) => mut[4].some((p) => name.startsWith(p + ' ')) && !ok).map(([name]) => name);
            const ok = hit && red.length > 0;
            if (!ok) missed++;
            console.log(`${ok ? '잡힘' : '★놓침'}  머테이션 ${mut[0]}${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  빨개진 검사: ${red.join(' / ') || '없음'}`);
        }
        console.log(`\n  ${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
