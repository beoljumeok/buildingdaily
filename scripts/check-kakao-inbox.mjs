// 카톡으로 받아 둔 기록을 앱 '오늘'이 정리하는가 — 2-5 (2026-10-02 사용자 결정: 카톡은 받아 적기, 분류는 웹에서)
//
//   node scripts/check-kakao-inbox.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-kakao-inbox.mjs --mutate   고친 곳을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//   MUT=1..9 node scripts/check-kakao-inbox.mjs   그 머테이션 하나를 정상 모드처럼(실패 경로·종료코드 확인용)
//
// 실제 앱 코드(today.js)를 가짜 Firestore 위에 띄운다(lib/fake-app.mjs). 모델 응답은 검사가 정한다(실모델 호출 없음).
// 날짜는 실행일 기준이다(운영 가이드 §8-11). 예시 문장만 쓴다(실사용 현장 데이터 아님).
// 서버가 남기는 기록의 모양은 check-kakao ⑨ 가 앱 원문과 대 본다 — 여기서는 그 기록을 앱이 어떻게 다루는지를 잰다.
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
// 머테이션 — [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['기준일을 초안에 안 넘긴다', 'today.js', 'addDrafts(ex, r.text, r.id, r.date);', 'addDrafts(ex, r.text, r.id);', ['K1']],
    ['기준일을 모델에 안 넘긴다', 'today.js', 'ex = await extractItems(r.text, r.date);', 'ex = await extractItems(r.text);', ['K1p']],
    ['정리 안 된 목록에서 열린 초안을 안 뺀다', 'today.js',
        'const unsorted = (state.todayUnsorted || []).filter(r => !openIds.has(r.id));', 'const unsorted = (state.todayUnsorted || []);', ['K3']],
    ['이미 초안으로 열린 기록을 또 집는다', 'today.js',
        ".filter(r => r.source === 'kakao' && r.aiStatus === 'pending' && !open.has(r.id))", ".filter(r => r.source === 'kakao' && r.aiStatus === 'pending')", ['K5']],
    ['명령을 기록으로 처리한다', 'today.js', "if (ex && ex.op !== 'add') {", 'if (false) {', ['K6']],
    ['들어오지 않았는데 구독만으로 정리한다', 'today.js', 'if (!kakaoWanted || state.todayFeedState', 'if (state.todayFeedState', ['K0']],
    ["'오늘'이 아닌 화면에서도 정리한다", 'today.js', "if (!document.getElementById('tabToday')?.classList.contains('active')) return;", '', ['K9']],
    ['저장 뒤 원래 기록을 닫지 않는다', 'today.js', 'state.todayPendingRecIds.push(r.id);', '', ['K4']],
    ['카톡이 아닌 미분류까지 집는다', 'today.js',
        ".filter(r => r.source === 'kakao' && r.aiStatus === 'pending' && !open.has(r.id))", ".filter(r => r.aiStatus === 'pending' && !open.has(r.id))", ['K2']],
];
const ONLY = process.env.MUT ? MUTS[Number(process.env.MUT) - 1] || null : null;

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1, 4));
    const R = await app.page.evaluate(async () => {
        const store = await import('/js/store.js');
        const today = await import('/js/features/today.js');
        const dom = await import('/js/utils/dom.js');
        const S = store.state;
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const T = window.__T;
        const day = (n) => { const d = new Date(`${T}T12:00:00`); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };
        const Y1 = day(-1), Y2 = day(-2);
        // 모델에게 간 프롬프트를 받아 적는다 — 기준일이 실제로 넘어갔는지 보려고
        const prompts = [];
        const realFetch = window.fetch;
        window.fetch = async (u, o) => {
            if (String((u && u.url) || u).includes('geminiText')) { try { prompts.push(JSON.parse(o.body).prompt || ''); } catch { /* 예열 */ } }
            return realFetch(u, o);
        };
        const recs = () => window.__rows('records');
        const rec = (id) => recs().find((r) => r._id === id);
        const kakao = (id, date, text, extra = {}) => recs().push({ _id: id, date, text, kind: null, aiStatus: 'pending', source: 'kakao',
            inputId: id, rawRef: `recordRaw/${id}`, schema: 'v0.3', createdAt: { seconds: Number(id.replace(/\D/g, '')) || 1 }, ...extra });
        const item = (o) => ({ kind: '일지', location: '', dateOffset: 0, dateISO: null, ask: '', category: '기타', ...o });
        const settle = async () => { await sleep(60); for (let i = 0; i < 200 && S.todayBusy; i++) await sleep(30); await sleep(60); };
        const reset = async () => {
            for (const n of ['workLogs', 'records', 'complaints', 'history']) window.__rows(n).length = 0;
            Object.assign(S, { todayDrafts: [], todayInspection: null, todayMsgs: [], todayPendingRecIds: [], todayRecent: [],
                               todayUnsorted: [], todayBusy: false, todayDraftRaw: '' });
            prompts.length = 0;
            dom.changeTab('tabToday', null);
            // 들어와서 빈 목록으로 한 번 돌게 해 '들어옴' 표식을 써 버린다 — 다음 검사가 깨끗한 상태에서 시작하게
            today.onTodayTabEnter();
            today.initTodayListeners();
            await settle();
        };
        const enter = async () => { today.onTodayTabEnter(); await settle(); };
        const refire = async () => { today.initTodayListeners(); await settle(); };   // 구독이 다시 오는 흉내
        const drafts = () => S.todayDrafts.map((d) => ({ id: d.inputId, date: d.date, kind: d.kind, summary: d.summary }));
        const out = { T, Y1, Y2 };

        // K0 들어오지 않으면 하지 않는다 — 구독만 다시 와서는 정리하지 않는다(자리 비운 PC 가 초안으로 집어 가지 않게)
        await reset();
        window.__model = { op: 'add', items: [item({ summary: '옥상 배수구 청소' })] };
        kakao('k10', T, '옥상 배수구 청소함');
        await refire();
        out.K0 = { before: drafts().length, status: rec('k10').aiStatus };
        await enter();
        out.K0.after = drafts();

        // K1 기준일 = 보낸 날 — 어제 보낸 "어제 …" 는 그저께, 어제 보낸 날짜 없는 글은 어제
        await reset();
        kakao('k20', Y1, '어제 2층 복도등 교체함');
        window.__model = { op: 'add', items: [item({ summary: '2층 복도등 교체', dateOffset: -1 })] };
        await refire(); await enter();
        const first = drafts();
        kakao('k21', Y1, '1층 화장실 휴지 채움');
        window.__model = { op: 'add', items: [item({ summary: '1층 화장실 휴지 보충' })] };
        await refire(); await enter();
        out.K1 = { drafts: drafts(), first };
        out.K1p = prompts.filter((p) => p.includes('기준일은')).map((p) => (p.match(/기준일은 (\S+)/) || [])[1]);

        // K2 집는 조건 — 카톡·정리 전만. 앱에서 적다 만 것(source today)·이미 실패한 것은 건드리지 않는다
        await reset();
        kakao('k30', T, '주차장 입구 쓰레기 치움');
        recs().push({ _id: 'w31', date: T, text: '앱에서 적다 만 글', kind: null, aiStatus: 'pending', source: 'today', inputId: 'w31' });
        kakao('k32', T, '이미 실패한 글', { aiStatus: 'failed' });
        window.__model = { op: 'add', items: [item({ summary: '주차장 입구 쓰레기 정리' })] };
        await refire(); await enter();
        out.K2 = { ids: drafts().map((d) => d.id), w31: rec('w31').aiStatus, k32: rec('k32').aiStatus };

        // K3 상태 전이와 목록 — 정리된 기록은 'ok' 로 바뀌고, 초안으로 열린 동안 '정리 안 된 기록'에는 안 뜬다
        //   (구독은 아직 옛 상태다 — 그래도 열린 초안 기준으로 빠져야 '저장'·'일지로' 두 벌이 안 생긴다)
        today.renderTodayFeed();
        const feed = document.getElementById('todayFeed')?.innerText || '';
        out.K3 = { status: rec('k30').aiStatus, open: S.todayPendingRecIds.slice(), shownK30: feed.includes('주차장 입구 쓰레기 치움'),
                   shownW31: feed.includes('앱에서 적다 만 글') };

        // K5 다시 들어와도(구독은 그대로) 같은 기록을 또 정리하지 않는다
        await enter();
        out.K5 = drafts().filter((d) => d.id === 'k30').length;

        // K4 저장하면 그날 일지에 들어가고, 원래 기록은 '분류됨'으로 닫힌다(지우지 않는다)
        await today.autoCommitPending();
        await sleep(300);
        const doc = window.__doc(T);
        out.K4 = { line: doc ? doc.content : null, superseded: !!rec('k30').supersededAt, deleted: !!rec('k30').deletedAt, left: S.todayDrafts.length };

        // K6 카톡으로 온 명령은 실행하지 않는다 — 'failed' 로 남겨 '정리 안 된 기록'에서 고르게 한다
        await reset();
        kakao('k60', T, '아까 그거 지워줘');
        window.__model = { op: 'delete', ref: '그거' };
        await refire(); await enter();
        out.K6 = { drafts: drafts().length, status: rec('k60').aiStatus, err: rec('k60').aiError || '', open: S.todayPendingRecIds.includes('k60'),
                   superseded: !!rec('k60').supersededAt };

        // K7 분류가 실패해도 기록은 남는다 — 원문 그대로 초안, 날짜는 보낸 날
        await reset();
        kakao('k70', Y1, '지하 기계실 누수 확인 업체 연락함');
        window.__model = {};   // 항목 없음 → 추출 실패
        await refire(); await enter();
        out.K7 = { drafts: drafts(), status: rec('k70').aiStatus };

        // K9 첫 스냅샷이 오기 전에 다른 화면으로 옮겼으면 하지 않는다 — 다시 들어오면 한다
        await reset();
        kakao('k90', T, '정문 화단 물 줌');
        window.__model = { op: 'add', items: [item({ summary: '정문 화단 물 주기' })] };
        S.todayFeedState = {};          // 아직 첫 스냅샷 전
        today.onTodayTabEnter();        // 들어왔다가
        dom.changeTab('tab1', null);    // 곧바로 다른 화면으로
        await refire();                 // 그 뒤에 스냅샷이 온다
        out.K9 = { away: drafts().length };
        dom.changeTab('tabToday', null);
        await enter();
        out.K9.back = drafts().length;
        return out;
    });
    const errs = app.errs, hit = app.hit();
    await app.close();
    const { T, Y1, Y2 } = R;
    const checks = [
        ['K0 들어오지 않으면 안 한다 — 구독만으로는 초안을 안 만들고, 들어오면 만든다',
            R.K0.before === 0 && R.K0.status === 'pending' && R.K0.after.length === 1 && R.K0.after[0].id === 'k10', R.K0],
        ['K1 기준일 = 보낸 날 — 어제 보낸 "어제…"는 그저께, 날짜 말 없는 글은 어제',
            R.K1.drafts.length === 2 && R.K1.drafts[0].date === Y2 && R.K1.drafts[1].date === Y1, { Y1, Y2, ...R.K1 }],
        ['K1p 모델에게 보낸 기준일이 보낸 날이다', R.K1p.length >= 2 && R.K1p.every((d) => d === Y1), { Y1, got: R.K1p }],
        ['K2 카톡·정리 전만 집는다 — 앱에서 적다 만 것·이미 실패한 것은 그대로',
            JSON.stringify(R.K2.ids) === '["k30"]' && R.K2.w31 === 'pending' && R.K2.k32 === 'failed', R.K2],
        ["K3 정리되면 'ok' · 열린 초안은 '정리 안 된 기록'에서 빠진다(다른 미분류는 그대로 보인다)",
            R.K3.status === 'ok' && R.K3.open.includes('k30') && !R.K3.shownK30 && R.K3.shownW31, R.K3],
        ['K5 다시 들어와도 같은 기록을 두 번 정리하지 않는다', R.K5 === 1, R.K5],
        ["K4 저장하면 그날 일지에 들어가고 원래 기록은 '분류됨'으로 닫힌다(지우지 않음)",
            (R.K4.line || '').includes('주차장 입구 쓰레기 정리') && R.K4.superseded && !R.K4.deleted && R.K4.left === 0, R.K4],
        ["K6 카톡으로 온 명령은 실행하지 않고 'failed' 로 남긴다(닫지 않는다)",
            R.K6.drafts === 0 && R.K6.status === 'failed' && /명령/.test(R.K6.err) && !R.K6.open && !R.K6.superseded, R.K6],
        ['K7 분류가 실패해도 원문 그대로 초안 · 날짜는 보낸 날',
            R.K7.drafts.length === 1 && R.K7.drafts[0].summary === '지하 기계실 누수 확인 업체 연락함' && R.K7.drafts[0].date === Y1 && R.K7.status === 'failed',
            { Y1, ...R.K7 }],
        ["K9 '오늘'이 아닌 화면에서는 안 하고, 다시 들어오면 한다", R.K9.away === 0 && R.K9.back === 1, R.K9],
        ['페이지 예외 0', errs.length === 0, errs],
    ];
    return { checks, hit, T };
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!MUTATE) {
            const { checks } = await run(browser, ONLY);
            let bad = 0;
            for (const [name, ok, detail] of checks) {
                if (!ok) bad++;
                console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '\n      ' + JSON.stringify(detail).slice(0, 400)}`);
            }
            console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${checks.length}항목)`);
            process.exitCode = bad ? 1 : 0;
            return;
        }
        let missed = 0;
        for (const mut of MUTS) {
            const { checks, hit } = await run(browser, mut);
            const red = checks.filter(([name, ok]) => mut[4].some((p) => name.startsWith(p + ' ')) && !ok).map(([name]) => name.split(' ')[0]);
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
