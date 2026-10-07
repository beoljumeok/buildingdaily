// '오늘 적기' 저장 줄 메타 — 2-30 (2026-10-07, 시안 ⑤ 합본 중 2026-08-22 결정과 충돌하지 않는 부분만)
//
//   node scripts/check-today-saved-meta.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-today-saved-meta.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//
// ★2026-08-22 결정: 적은 내용이 주인공이다 — "민원으로 접수했어요" 같은 시스템 문장을 앞세우지 않는다.
//   그래서 새 사실은 전부 저장 줄 아래 **회색 메타 한 줄**에 덧붙인다(앞세우는 문장 없음).
// 실제 앱(lib/fake-app.mjs) · 실제 저장 경로(sendTodayMsg → autoCommitPending · 카톡은 classifyKakaoInbox). 날짜는 실행일 기준(§8-11).
// 지키는 것:
//   S1 카톡으로 받은 기록 → 저장 줄 메타에 '카톡' · 보낸 날(어제)이면 '어제'
//   S2 자동 정리가 실패해 원문 그대로 들어간 줄 → 초안에 안내 · 저장 줄 메타에 '쓰신 그대로(자동 정리 안 됨)'
//   S3 보통 줄 → 덧붙는 말 없이 '✓ 저장됨'만 · 앞세우는 시스템 문장 없음
//   S4 ★표시는 화면 전용 — 일지·민원·records 저장 문서에 origin·fallback 이 안 들어간다
//   S5 오른쪽 결재 칸은 '관리단 결재 기다리는 문서'(소장은 올린 쪽이다)
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const SRC = readFileSync(new URL('../public/js/features/today.js', import.meta.url), 'utf8');
const MUTS = [
    ['카톡 표시를 안 붙인다', 'today.js', "            ex.items.forEach((it) => { it.origin = 'kakao'; });   // 2-30 — 저장 줄에 '카톡' 표시(화면 전용)", '', ['S1']],
    ['원문 강등 표시를 안 붙인다', 'today.js', "ex = { op: 'add', ref: '', newText: '', items: [{ kind: '일지', summary: text, location: '', category: '', dateOffset: 0, dateISO: null, fallback: true }] };",
        "ex = { op: 'add', ref: '', newText: '', items: [{ kind: '일지', summary: text, location: '', category: '', dateOffset: 0, dateISO: null }] };", ['S2']],
    ['일지 저장 줄로 표시를 안 옮긴다', 'today.js', "origin: (it.src && it.src.origin) || '', fallback: !!(it.src && it.src.fallback) }));", '}));', ['S1', 'S2']],
    ['저장됨 표시가 빠진다', 'today.js', '<span class="tdy6-saved-ok">✓ 저장됨</span>', '', ['S3']],
];
const ONLY = process.env.MUT ? MUTS[Number(process.env.MUT) - 1] || null : null;
if (!SRC.includes(MUTS[0][2])) console.warn('경고: 첫 머테이션 글자를 원문에서 못 찾음');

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
        const Y1 = day(-1);
        const recs = () => window.__rows('records');
        const settle = async () => { await sleep(60); for (let i = 0; i < 200 && S.todayBusy; i++) await sleep(30); await sleep(60); };
        const reset = async () => {
            for (const n of ['workLogs', 'records', 'complaints', 'history']) window.__rows(n).length = 0;
            Object.assign(S, { todayDrafts: [], todayInspection: null, todayMsgs: [], todayPendingRecIds: [], todayRecent: [], todayUnsorted: [], todayBusy: false, todayDraftRaw: '' });
            dom.changeTab('tabToday', null);
            today.onTodayTabEnter(); today.initTodayListeners();
            await settle();
        };
        const metas = () => [...document.querySelectorAll('#todayThread .tdy6-saved-meta')].map((m) => m.textContent.replace(/\s+/g, ' ').trim());
        const item = (o) => ({ kind: '일지', location: '', dateOffset: 0, dateISO: null, ask: '', category: '기타', ...o });
        const out = {};

        // S1 카톡 — 어제 보낸 글
        await reset();
        recs().push({ _id: 'k1', date: Y1, text: '1층 화장실 휴지 채움', kind: null, aiStatus: 'pending', source: 'kakao', inputId: 'k1', rawRef: 'recordRaw/k1', schema: 'v0.3', createdAt: { seconds: 1 } });
        window.__model = { op: 'add', items: [item({ summary: '1층 화장실 휴지 보충', category: '미화' })] };
        today.initTodayListeners(); await settle(); today.onTodayTabEnter(); await settle();
        await today.autoCommitPending(); await sleep(300);
        out.S1 = metas();

        // S2 자동 정리 실패 — 원문 그대로
        await reset();
        window.__model = {};   // 항목 없음 → 추출 실패 → 원문 강등
        document.getElementById('todayInput').value = 'B동 셔터 끼익 소리남 낼 보기';
        await today.sendTodayMsg(); await settle();
        out.S2draft = (document.getElementById('todayThread').textContent || '').includes('자동 정리가 안 돼서 쓰신 그대로예요');
        await today.autoCommitPending(); await sleep(300);
        out.S2 = metas();

        // S3 보통 줄
        await reset();
        window.__model = { op: 'add', items: [item({ summary: '관리원과 계량기 검침 실시', category: '전기' })] };
        document.getElementById('todayInput').value = '오후에 관리원이랑 전기 검침도 했어';
        await today.sendTodayMsg(); await settle();
        await today.autoCommitPending(); await sleep(300);
        out.S3 = metas();
        out.S3head = [...document.querySelectorAll('#todayThread .tdy6-ai')].map((x) => x.textContent).filter((t) => /저장했어요|접수했어요|기록했어요/.test(t)).length;

        // S4 저장 문서
        out.S4 = ['workLogs', 'records', 'complaints'].map((n) => JSON.stringify(window.__rows(n))).join('\n');

        // S5 결재 칸
        S.todayApprovalCount = 2; today.renderTodayFeed();
        out.S5 = document.getElementById('todayFeed').textContent || '';
        return out;
    });
    const pe = app.errs.filter((e) => !/401/.test(e));
    const hit = app.hit();
    await app.close();
    const checks = [
        ["S1 카톡으로 받은 기록 → 메타에 '카톡'과 보낸 날('어제')", R.S1.length === 1 && R.S1[0].includes('카톡') && R.S1[0].includes('어제'), R.S1],
        ["S2 원문 강등 초안에 안내가 뜬다", R.S2draft === true, R.S2draft],
        ["S2 저장 줄 메타에 '쓰신 그대로(자동 정리 안 됨)' · 카톡 아님", R.S2.length === 1 && R.S2[0].includes('쓰신 그대로(자동 정리 안 됨)') && !R.S2[0].includes('카톡'), R.S2],
        ["S3 보통 줄은 덧붙는 말 없이 '✓ 저장됨'만", R.S3.length === 1 && R.S3[0].includes('✓ 저장됨') && !/카톡|쓰신 그대로|어제/.test(R.S3[0]), R.S3],
        ['S3 ★앞세우는 시스템 문장이 없다(2026-08-22 결정)', R.S3head === 0, R.S3head],
        ['S4 ★저장 문서에 origin·fallback 이 안 들어간다(화면 전용)', !/"origin"|"fallback"/.test(R.S4), (R.S4.match(/"(origin|fallback)"[^,]{0,20}/) || [''])[0]],
        ["S5 결재 칸은 '관리단 결재 기다리는 문서'", R.S5.includes('관리단 결재 기다리는 문서'), R.S5.slice(0, 120)],
        ['S 페이지 예외 0', pe.length === 0, pe],
    ];
    return { checks, hit };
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
