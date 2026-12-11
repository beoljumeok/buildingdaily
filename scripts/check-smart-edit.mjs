// 오늘 적기 '고치기'가 새 기록처럼 쓴 말을 평소처럼 정리하는지 — 가짜 Firestore 위의 실제 앱 코드로 잰다
//   실행: node scripts/check-smart-edit.mjs            (운영 데이터 접근 없음)
//        node scripts/check-smart-edit.mjs --mutate   (고친 것을 하나씩 되돌려 빨개지는지)
//
//   배경: 2026-12-10 한빛. 민원 "관리단 임시총회 차량 등록 요청 처리"를 고치며 소장이
//   "211호, 901호 방문차량 등록 요청 처리했고, 11월 관리단 임시총회 진행했어" → 다시 앞에 "어제"를 붙였고,
//   그 말이 그대로 12-09 표준일지 ③민원 칸에 인쇄됐다(today.js applySmartEdit 주석).
//
//   S1 실제 사고 ③단계 — 민원은 제자리에서 정리된 문장으로, 회의는 같은 날 일지로. 날짜 말이 없으니 어제 그대로
//   S2 실제 사고 ④단계 — "어제 …했어" 로 한 번 더 고쳐도 '어제' 가 안 남고 날짜도 어제 그대로(연속 고치기)
//   S3 짧은 정정("결로였어") · 날짜만 남는 말("어제였어")은 AI 를 안 타고 그대로 바뀐다
//   S4 같은 구분이 없어도 민원은 민원으로 남고 말투만 빠진다
//   S5 AI 가 delete 로 읽어도 지우지 않는다 · AI 실패면 그대로 바뀐다
//   S6 일지를 "어제 …했어" 로 고치면 어제 문서로 옮겨지고 오늘 문서에서 빠진다
//   S7 사흘 이상 지난 날짜로 새로 가면 묻는다 · 취소하면 아무것도 안 바뀐다
//   S8 나눈 기록 저장이 실패하면 원래 기록은 그대로다
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
// [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['고치기 경로 연결', 'today.js', 'await applySmartEdit(a, text.replace(EDIT_NO_PREFIX_RE, \'\'));', 'await applyEdit(a, text.replace(EDIT_NO_PREFIX_RE, \'\'), false);', ['S1', 'S2']],
    ['기준일 = 원래 날짜', 'today.js', 'const base = said ? getTodayStr() : origDate;', 'const base = getTodayStr();', ['S1']],
    ['날짜만 남는 말 제외', 'today.js', '    if (!rest) return false;\r\n', '', ['S3']],
    // ('명령은 실행 안 함'은 머테이션을 걸지 않는다 — op 검사를 풀어도 바로 뒤 items 배열 검사가 같은 걸 막고,
    //   applySmartEdit 안에는 지우는 경로 자체가 없다. S5 가 결과만 지킨다.)
    ['호실별로 나뉜 민원 합치기', 'today.js', 'const twin = d.kind === a.kind && drafts.find(', 'const twin = false && drafts.find(', ['S1', 'S2']],
    ['사흘 과거 확인', 'today.js', 'if (moves.length) {', 'if (false) {', ['S7']],
    // 저장 실패 뒤 return 을 빼면 원래 기록까지 고쳐진다(유실 창) — S8 이 잡아야 한다
    ['나머지 먼저 저장', 'today.js', `            return;\r\n        } finally {\r\n            state.todayBusy = false;\r\n            state.todayBusyMsg = '';\r\n            renderThread();\r\n        }\r\n        const nC`, `        } finally {\r\n            state.todayBusy = false;\r\n            state.todayBusyMsg = '';\r\n            renderThread();\r\n        }\r\n        const nC`, ['S8']],
];

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1, 4));
    const R = await app.page.evaluate(async () => {
        const store = await import('/js/store.js');
        const today = await import('/js/features/today.js');
        const { db } = await import('/js/api/firebase.js');
        // ★공용 가짜(fake-app)의 batch 는 빈 껍데기다 — 민원 생성·수정이 batch 라 그대로면 민원이 안 남는다.
        //   이 검사에서만 실제로 반영한다(§8-4 가짜는 검사 대상이 기대는 동작까지 흉내).
        db.batch = () => { const ops = []; return {
            set: (ref, d) => ops.push(() => ref.set(d)), update: (ref, u) => ops.push(() => ref.update(u)), delete: (ref) => ops.push(() => ref.delete()),
            commit: async () => { for (const op of ops) await op(); } }; };
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const T = window.__T;
        const day = (n) => { const d = new Date(`${T}T12:00:00`); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };
        const Y = day(-1);
        const input = document.getElementById('todayInput');
        const item = (o) => ({ kind: '일지', location: '', dateOffset: 0, dateISO: null, ask: '', category: '', ...o });
        const wait = async () => { for (let i = 0; i < 80 && store.state.todayBusy; i++) await sleep(50); await sleep(150); };
        const anchor = (pred) => store.state.todayRecent.find((a) => !a.deleted && pred(a));
        // 저장 카드의 고치기 단추를 실제로 눌러 수정 대기로 들어간 뒤, model 을 응답으로 두고 text 를 보낸다
        const edit = async (a, text, model) => {
            if (!a) { out.noAnchor = (out.noAnchor || []).concat([[text, store.state.todayRecent.map((x) => [x.kind, x.line, x.deleted]), store.state.todayDrafts.length, !!store.state.todayPending]]); return false; }
            const btn = document.querySelector(`#todayThread [data-action="editSavedItem"][data-k="${a.k}"]`);
            out.btn = (out.btn || []).concat([[a.k, !!btn, document.querySelectorAll("#todayThread [data-action=editSavedItem]").length, [...document.querySelectorAll("#todayThread [data-k]")].map((e) => e.dataset.k + ":" + e.dataset.action).slice(0, 12).join(",")]]);
            btn?.click();
            await sleep(80);
            const pending = !!store.state.todayPending;
            out.pend = (out.pend || []).concat([[text.slice(0, 12), pending, input.value.slice(0, 20), store.state.todayBusy, store.state.todayDrafts.length]]);
            window.__model = model;
            input.value = text;
            await today.sendTodayMsg();
            await wait();
            return pending;
        };
        const comps = () => window.__rows('complaints').filter((c) => !c.deletedAt);
        const modalOpen = () => { const m = document.getElementById('uiModal'); return !!m && m.style.display !== 'none'; };
        const out = {};

        // 준비 — 12-10 원래 입력과 그때의 AI 결과(회의를 주차 민원에 붙임)
        await window.__say('어제 건물 점검했는데 이상없었어. 관리단 임시총회 차량등록요청처리(211호/901호)', { op: 'add', items: [
            item({ summary: '시설물 점검 결과 이상 없음', category: '점검·순찰', dateOffset: -1 }),
            item({ kind: '민원', summary: '관리단 임시총회 차량 등록 요청 처리', location: '211호, 901호', category: '주차', dateOffset: -1 }),
        ] });
        await today.autoCommitPending(); await wait();
        const ca = anchor((a) => a.kind === '민원');
        out.prep = { comps: comps().map((c) => [c.date, c.content]), log: window.__doc(Y)?.content || '' };

        // S1
        out.s1pending = await edit(ca, '211호, 901호 방문차량 등록 요청 처리했고, 11월 관리단 임시총회 진행했어', { op: 'add', items: [
            // 실모델 응답 모양 그대로(2026-12-11 3/3) — 호실마다 한 건씩 나눈다
            item({ kind: '민원', summary: '방문차량 등록 요청 처리', location: '211호', category: '주차' }),
            item({ kind: '민원', summary: '방문차량 등록 요청 처리', location: '901호', category: '주차' }),
            item({ summary: '11월 관리단 임시총회 진행', category: '관리단·회의' }),
        ] });
        out.s1 = { comps: comps().map((c) => ({ id: c._id, date: c.date, content: c.content, title: c.title, room: c.subjectMain })), logY: window.__doc(Y)?.content || '', logT: window.__doc(T)?.content || '',
            rec: window.__rows('records').filter((r) => r.legacyRef === `complaints/${ca.id}` && !r.deletedAt).map((r) => r.text) };

        // S2 — 같은 카드를 한 번 더(사고의 18:26)
        await edit(ca, '어제 211호, 901호 방문차량 등록 요청 처리했어', { op: 'add', items: [
            item({ kind: '민원', summary: '방문차량 등록 요청 처리', location: '211호', category: '주차', dateOffset: -1 }),
            item({ kind: '민원', summary: '방문차량 등록 요청 처리', location: '901호', category: '주차', dateOffset: -1 }),
        ] });
        out.s2 = { comps: comps().map((c) => ({ id: c._id, date: c.date, content: c.content })) };

        // S4 — 민원인데 AI 가 일지로만 줌
        await edit(ca, '어제 211호 차량 등록 처리했어', { op: 'add', items: [item({ summary: '차량 등록 처리', location: '211호', category: '주차', dateOffset: -1 })] });
        out.s4 = { comps: comps().map((c) => ({ id: c._id, date: c.date, content: c.content })), logY: window.__doc(Y)?.content || '' };

        // S5 — 명령으로 읽힘 / 실패
        await edit(ca, '어제 그거 삭제했어', { op: 'delete', ref: '211호' });
        out.s5del = { comps: comps().map((c) => c.content) };
        await edit(ca, '211호, 901호 차량 등록 요청 처리했음', null);
        out.s5fail = { comps: comps().map((c) => c.content) };

        // S7 — 5일 전으로 새로 감 → 확인창. 취소하면 그대로
        const D5 = day(-5);
        const before7 = comps().map((c) => [c.date, c.content]);
        await edit(ca, '5일 전 211호 차량 등록 요청 처리했어', { op: 'add', items: [item({ kind: '민원', summary: '차량 등록 요청 처리', location: '211호', category: '주차', dateOffset: -5 })] });
        out.s7 = { asked: modalOpen(), busy: store.state.todayBusy };
        if (modalOpen()) { document.getElementById('modalCancel').click(); await sleep(150); }
        out.s7after = { same: JSON.stringify(comps().map((c) => [c.date, c.content])) === JSON.stringify(before7), busy: store.state.todayBusy, D5 };

        // S8 — 나눈 일지 저장 실패 → 원래 민원 그대로
        const run = db.runTransaction;
        db.runTransaction = () => Promise.reject(new Error('시험용 일지 쓰기 거부'));
        const before8 = comps().map((c) => c.content);
        await edit(ca, '211호 차량 등록 처리했고 정기회의 자료 배부했어', { op: 'add', items: [
            item({ kind: '민원', summary: 'QA-S8 차량 등록 처리', location: '211호', category: '주차' }),
            item({ summary: 'QA-S8 정기회의 자료 배부', category: '관리단·회의' }),
        ] });
        db.runTransaction = run;
        out.s8 = { same: JSON.stringify(comps().map((c) => c.content)) === JSON.stringify(before8), busy: store.state.todayBusy };
        // ↓ 새 기록을 만드는 사례는 뒤에 — 새 저장 말풍선이 생기면 앞 카드의 고치기 단추가 빠진다(마지막 묶음에만 붙음)
        // S3 — 짧은 정정 · 날짜만 남는 말. AI 를 타면 'QA-AI-탔음' 이 들어간다
        const tripwire = { op: 'add', items: [item({ summary: 'QA-AI-탔음' })] };
        await window.__say('오늘 507호 천장 누수 확인', { op: 'add', items: [item({ summary: '천장 누수 확인', location: '507호', category: '누수·방수' })] });
        await today.autoCommitPending(); await wait();
        const la = anchor((a) => a.kind === '일지' && a.line.includes('507호'));
        await edit(la, '507호 결로였어', tripwire);
        out.s3a = window.__doc(T)?.content || '';
        await edit(la, '어제였어', tripwire);
        out.s3b = window.__doc(T)?.content || '';

        // S6 — 오늘 일지를 어제 일로 고침
        await window.__say('복도등 교체', { op: 'add', items: [item({ summary: '복도등 교체', category: '전기설비' })] });
        await today.autoCommitPending(); await wait();
        const lb = anchor((a) => a.kind === '일지' && a.line === '복도등 교체');
        await edit(lb, '어제 3층 복도등 교체했어', { op: 'add', items: [item({ summary: '복도등 교체', location: '3층', category: '전기설비', dateOffset: -1 })] });
        out.s6 = { logT: window.__doc(T)?.content || '', logY: window.__doc(Y)?.content || '', anchor: { date: lb?.logDate, line: lb?.line } };

        return out;
    });
    const errs = app.errs; const hit = app.hit();
    await app.close();
    const c1 = R.s1.comps;
    const checks = [
        ['준비 민원 1건 · 회의가 민원 안에', R.prep.comps.length === 1 && R.prep.comps[0][1].includes('관리단 임시총회'), R.prep],
        ['S1 고치기 단추로 수정 대기', R.s1pending, R.s1pending],
        ['S1 민원 제자리 · 정리된 문장 · 어제 그대로', c1.length === 1 && c1[0].content === '211호, 901호 방문차량 등록 요청 처리' && c1[0].title === '방문차량 등록 요청 처리'
            && !c1[0].content.includes('했어') && c1[0].room === '211호, 901호' && R.prep.comps[0][0] === c1[0].date, c1],
        ['S1 회의는 같은 날(어제) 일지로', R.s1.logY.includes('11월 관리단 임시총회 진행') && !R.s1.logT.includes('임시총회'), R.s1],
        ['S1 기록(records)도 같은 문장', R.s1.rec.length === 1 && R.s1.rec[0] === '211호, 901호 방문차량 등록 요청 처리', R.s1.rec],
        ['S2 연속 고치기 · 어제 안 남음 · 날짜·문서 그대로', R.s2.comps.length === 1 && R.s2.comps[0].id === c1[0].id && R.s2.comps[0].date === c1[0].date
            && !R.s2.comps[0].content.includes('어제') && !R.s2.comps[0].content.includes('했어'), R.s2],
        ['S3 짧은 정정은 그대로', R.s3a.includes('507호 결로였어') && !R.s3a.includes('QA-AI-탔음'), R.s3a],
        ['S3 날짜만 남는 말은 AI 안 탐', R.s3b.includes('어제였어') && !R.s3b.includes('QA-AI-탔음'), R.s3b],
        ['S4 민원은 민원으로 · 말투만 빠짐', R.s4.comps.length === 1 && R.s4.comps[0].id === c1[0].id && R.s4.comps[0].content === '211호 차량 등록 처리', R.s4],
        ['S5 delete 로 읽어도 안 지움', R.s5del.comps.length === 1, R.s5del],
        ['S5 AI 실패면 그대로 바뀜', R.s5fail.comps[0] === '211호, 901호 차량 등록 요청 처리했음', R.s5fail],
        ['S6 일지 어제로 옮김 · 오늘에선 빠짐', R.s6.logY.includes('3층 복도등 교체') && !R.s6.logT.includes('복도등') && R.s6.anchor.line === '3층 복도등 교체', R.s6],
        ['S7 사흘 이상 과거면 묻고 · 입력칸 안 잠김', R.s7.asked && !R.s7.busy, R.s7],
        ['S7 취소하면 그대로', R.s7after.same && !R.s7after.busy, R.s7after],
        ['S8 나눈 기록 저장 실패면 원래 민원 그대로', R.s8.same && !R.s8.busy, R.s8],
        ["고치기마다 수정 대기로 들어감", (R.pend || []).every((p) => p[1]), R.pend],
        ["앵커를 모두 찾음", !R.noAnchor, R.noAnchor],
        ['페이지 오류 없음', errs.length === 0, errs],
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
                console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : '\n    ' + JSON.stringify(detail).slice(0, 600)}`);
                if (!ok) bad++;
            }
            console.log(bad ? `\n실패 ${bad}건` : '\n전부 통과');
            process.exitCode = bad ? 1 : 0;
            return;
        }
        let bad = 0;
        for (const m of MUTS) {
            const { checks, hit } = await run(browser, m);
            const red = checks.filter(([name, ok]) => !ok && m[4].some((h) => name.startsWith(h))).map(([n]) => n);
            const ok = hit && red.length > 0;
            console.log(`${ok ? '✓ 빨강' : '✗ 안 빨개짐'} ${m[0]}${hit ? '' : ' (글자를 못 찾음)'}${red.length ? ' — ' + red.join(' / ') : ''}`);
            if (!ok) bad++;
        }
        process.exitCode = bad ? 1 : 0;
    } finally {
        await browser.close();
    }
}
main();
