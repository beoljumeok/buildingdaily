// 휴대폰 '오늘' 화면 단계(홈 → 적기 → 분류 확인 → 완료) — 2-26 (2026-10-02, Claude Design 5a~5c)
//
//   node scripts/check-today-mobile.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-today-mobile.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//   MUT=1..5 node scripts/check-today-mobile.mjs  그 머테이션 하나를 정상 모드처럼(실패 경로·종료코드 확인용)
//
// 가짜 Firestore·가짜 모델 위에 실제 앱 코드를 띄우고(lib/fake-app.mjs · 서버 불필요) 실제로 누른다.
// 지키는 것 — 화면을 나눈 것이 저장 흐름을 바꾸지 않는다:
//   T1 흐름: 적기 → 분류 확인(묶음) → 고치기 창 → 저장 → 완료 → 홈 목록. 창에서 바꾼 구분대로 저장된다
//   T2 ★자동 확정 순서: 남은 초안이 있는 채로 새로 적어도 끝 화면은 새 초안의 '분류 확인'이다
//      (mobileSent 를 자동 확정 앞에 부르면 그 저장을 이번 분류의 저장으로 읽어 '완료'로 샌다 — 새 초안이 안 보인다)
//   T3 뒤로 키: 적기 → 홈(쓰던 글 유지) · 분류 확인 → 적기(원문 복귀). 안 막으면 브라우저가 앱을 떠난다
//   T4 앱 전환: 고치기 창에 쓰던 것이 자동 확정보다 먼저 초안에 들어간다
//   T5 데스크톱: 같은 입력이 기록(history)을 늘리지 않고 화면 단계도 안 바뀐다 — 대화 줄 그대로
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const SRC = readFileSync(new URL('../public/js/features/today.js', import.meta.url), 'utf8');
const EOL = SRC.includes('\r\n') ? '\r\n' : '\n';
// T2 머테이션은 '순서'라 한 줄 바꾸기로는 못 만든다 — 원문에서 그 구간을 잘라 mobileSent 를 앞으로 옮긴 사본을 만든다
const A = '    await autoCommitPending({ waitForSend: false });';
const B = '    mobileSent();' + EOL + '    state.todayBusy = true;';
const span = SRC.includes(A) && SRC.includes(B, SRC.indexOf(A)) ? SRC.slice(SRC.indexOf(A), SRC.indexOf(B, SRC.indexOf(A)) + B.length) : '\u0000없음';
const moved = '    mobileSent();' + EOL + span.replace(B, '    state.todayBusy = true;');
// [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['mobileSent 를 자동 확정 앞으로', 'today.js', span, moved, ['T2']],
    ['고치기 창 → 앱 전환 때 반영', 'today.js', "document.visibilityState === 'hidden' && mSheet && mSheet.type === 'draft'", 'false', ['T4']],
    ['뒤로 키 기록 한 칸', 'today.js', "history.pushState({ ...history.state, tdm: 1 }, '');", ';', ['T3']],
    ['휴대폰 폭에서만', 'today.js', "const isPhone = () => window.matchMedia('(max-width: 640px)').matches;", 'const isPhone = () => true;', ['T5']],
    ['저장이 끝나면 완료 화면', 'today.js', "            mScreen = 'done';", '', ['T1']],
];
const ONLY = process.env.MUT ? MUTS[Number(process.env.MUT) - 1] || null : null;

const MODEL = { op: 'add', items: [
    { kind: '일지', summary: '시설물 점검 실시', location: '', category: '점검·순찰', dateOffset: 0, dateISO: null, ask: '' },
    { kind: '민원', summary: '방문차량 등록 요청 처리', location: '509호', category: '주차', dateOffset: 0, dateISO: null, ask: '' },
] };
const SAY = '시설물 점검하고 509호 방문차량 등록해 달라고 해서 해줬어';

const scr = (page) => page.evaluate(() => document.getElementById('tabToday').dataset.mscreen);
const st = (page) => page.evaluate(async () => {
    const s = (await import('/js/store.js')).state;
    return { drafts: s.todayDrafts.map((d) => d.kind + ':' + d.summary), busy: s.todayBusy };
});
const until = (page, fn, arg, ms = 15000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const phone = async (app) => { await app.page.setViewportSize({ width: 390, height: 844 }); await app.page.waitForTimeout(150); };
const rows = (page) => page.locator('#tdmReviewBody [data-action="openDraftSheet"]');
async function sendFromWrite(page, text) {
    await page.evaluate((m) => { window.__model = m; }, MODEL);
    await page.click('#tdmPillText');
    await page.fill('#todayInput', text);
    await page.click('#todaySendBtn');
    return until(page, () => document.querySelectorAll('#tdmReviewBody [data-action="openDraftSheet"]').length > 0);
}

const TESTS = {
    async T1(app) {
        const { page } = app; await phone(app);
        await page.click('#tdmPillText');
        const write = await scr(page);
        const focused = await page.evaluate(() => document.activeElement && document.activeElement.id);
        await page.evaluate((m) => { window.__model = m; }, MODEL);
        await page.fill('#todayInput', SAY);
        await page.click('#todaySendBtn');
        const got = await until(page, () => document.querySelectorAll('#tdmReviewBody [data-action="openDraftSheet"]').length === 2);
        const groups = await page.$$eval('#tdmReviewBody .tdm-card-hd', (h) => h.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
        // 민원 줄 → 창에서 일지로 바꾸고 확인
        await rows(page).nth(1).click();
        await page.click('#tdmSheet [data-kind="일지"]');
        await page.click('#tdmSheet [data-action="sheetDraftSave"]');
        const afterSheet = (await st(page)).drafts;
        await page.click('#tdmReviewFoot [data-action="saveTodayDraft"]');
        const done = await until(page, () => document.getElementById('tabToday').dataset.mscreen === 'done');
        const doneTitle = await page.textContent('#tdmDoneTitle');
        await page.click('[data-action="todayDoneOk"]');
        const home = await scr(page);
        const listed = await page.$$eval('#tdmSavedList .tdm-row-t', (x) => x.map((e) => e.textContent));
        const db = await page.evaluate(() => ({ log: (window.__doc(window.__T) || {}).content || '', comp: window.__rows('complaints').length }));
        return [
            ['T1 홈 → 적기(입력칸에 커서)', write === 'write' && focused === 'todayInput', { write, focused }],
            ['T1 다 적었어요 → 분류 확인에 일지·민원 묶음', got && groups.some((g) => g.startsWith('업무일지')) && groups.some((g) => g.startsWith('민원')), groups],
            ['T1 고치기 창에서 바꾼 구분이 초안에 들어간다', afterSheet.every((d) => d.startsWith('일지:')), afterSheet],
            ['T1 저장 → 완료 화면 "2건 저장했어요"', done && /2건 저장했어요/.test(doneTitle || ''), doneTitle],
            ['T1 확인 → 홈 · 오늘 적은 기록에 두 줄', home === 'home' && listed.some((l) => l.includes('509호 방문차량 등록 요청 처리')) && listed.length >= 2, listed],
            ['T1 저장소: 바꾼 구분대로 일지에 두 줄 · 민원 0건', db.log.includes('509호 방문차량 등록 요청 처리') && db.log.includes('시설물 점검 실시') && db.comp === 0, db],
        ];
    },
    async T2(app) {
        const { page } = app; await phone(app);
        // 앞서 적다 남긴 초안(저장 전) — 새 입력이 오면 자동 확정된다(§4.14)
        await page.evaluate(async () => {
            const s = (await import('/js/store.js')).state;
            s.todayDrafts = [{ kind: '일지', summary: '앞서 남은 초안', location: '', category: '', ask: '', date: window.__T, rawInput: '앞서 남은 초안', inputId: null }];
        });
        const got = await sendFromWrite(page, SAY);
        await page.waitForTimeout(300);
        const screen = await scr(page);
        const s = await st(page);
        const saved = await page.evaluate(() => (window.__doc(window.__T) || {}).content || '');
        return [
            ['T2 남은 초안은 자동 확정으로 저장된다', saved.includes('앞서 남은 초안'), saved],
            ['T2 ★끝 화면은 새 초안의 분류 확인 — 완료로 새지 않는다', got && screen === 'review' && s.drafts.length === 2, { screen, drafts: s.drafts }],
        ];
    },
    async T3(app) {
        const { page } = app; await phone(app);
        const url0 = page.url();
        const back = async () => { await page.evaluate(() => history.back()); await page.waitForTimeout(400); };
        const alive = () => page.evaluate(() => !!document.getElementById('tabToday')).catch(() => false);
        await page.click('#tdmPillText');
        await page.fill('#todayInput', '복도등 교체했어');
        await back();
        const a1 = await alive();
        const r1 = a1 ? { screen: await scr(page), text: await page.inputValue('#todayInput'), url: page.url() } : { left: true };
        let r2 = { left: true };
        if (a1) {
            await page.evaluate(() => { document.getElementById('todayInput').value = ''; });
            const got = await sendFromWrite(page, SAY);
            await back();
            if (await alive()) r2 = { got, screen: await scr(page), text: await page.inputValue('#todayInput'), drafts: (await st(page)).drafts.length };
        }
        return [
            ['T3 적기에서 뒤로 → 앱 안 홈 · 쓰던 글 유지', a1 && r1.screen === 'home' && r1.text === '복도등 교체했어' && r1.url === url0, r1],
            ['T3 분류 확인에서 뒤로 → 적기 · 원문이 입력칸으로 · 초안은 비움', r2.screen === 'write' && r2.text === SAY && r2.drafts === 0, r2],
        ];
    },
    async T4(app) {
        const { page } = app; await phone(app);
        const got = await sendFromWrite(page, SAY);
        await rows(page).first().click();
        await page.fill('#tdmSheetText', '창에 고쳐 쓴 문장');
        await page.evaluate(() => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await until(page, () => document.getElementById('tabToday').dataset.mscreen === 'done', null, 8000);
        const log = await page.evaluate(() => (window.__doc(window.__T) || {}).content || '');
        return [['T4 앱 전환 — 고치기 창에 쓰던 문장이 자동 확정 저장본에 들어간다', got && log.includes('창에 고쳐 쓴 문장'), log]];
    },
    async T5(app) {
        const { page } = app;   // 1440 폭 그대로
        const h0 = await page.evaluate(() => history.length);
        await page.evaluate(async ([m, say]) => { await window.__say(say, m); }, [MODEL, SAY]);
        await page.waitForTimeout(400);
        const r = await page.evaluate(() => ({ h: history.length, screen: document.getElementById('tabToday').dataset.mscreen,
            card: !!document.querySelector('#todayThread .tdy6-draft') }));
        return [['T5 데스크톱 — 기록이 안 늘고 화면 단계 그대로 · 대화 줄에 초안 카드', r.h === h0 && r.screen === 'home' && r.card, { ...r, h0 }]];
    },
};

async function run(browser, mut) {
    const checks = [];
    let hit = true;
    for (const [name, fn] of Object.entries(TESTS)) {
        const app = await openFakeApp(browser, mut && mut.slice(1, 4));
        try {
            const got = await fn(app);
            const pe = app.errs.filter((e) => !/401/.test(e));
            checks.push(...got, [`${name} 페이지 예외 0`, pe.length === 0, pe]);
        } catch (e) {
            checks.push([`${name} 실행 중 오류`, false, String(e).slice(0, 300)]);
        } finally {
            if (mut && !app.hit()) hit = false;
            await app.close().catch(() => {});
        }
    }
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
