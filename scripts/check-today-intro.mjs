// '오늘 적기' PC 대화 모양 — 2-30 (2026-10-07 사용자 지적 3가지)
//
//   node scripts/check-today-intro.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-today-intro.mjs --mutate   고친 것을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//
// 실제 앱(lib/fake-app.mjs, 1440px)을 띄워 렌더 결과를 잰다. 지키는 것:
//   I1 빈 대화 = 맨 위 인사 말풍선 · 처음 쓰는 사람에겐 그 안에 예시 칩 · 아래 칩 줄은 PC 에서 안 보인다
//   I2 ★몇 번 써 본 사람(일지 3일치)에겐 예시를 안 띄우고, 일지 목록이 비어도(월초) 계속 안 띄운다
//   I3 왼쪽 말풍선 아이콘은 연달아 오는 묶음의 첫 칸에만
//   I4 ★저장 말풍선의 × 는 글과 같은 줄의 제 칸 — 긴 글을 덮지 않는다 · 짧은 글도 말풍선 폭은 넉넉히
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const SRC = readFileSync(new URL('../public/js/features/today.js', import.meta.url), 'utf8');
// [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['인사 말풍선 대신 옛 한 줄', 'today.js',
        '<div class="tdy6-ai tdy6-intro">오늘 있었던 일을 편하게 적어 주세요.<div class="tdy6-intro-ex" id="todayIntroEx"></div></div>',
        '<div class="tdy6-empty">오늘 있었던 일을 편하게 적어 주세요.</div>', ['I1']],
    ['써 본 사람도 예시를 띄움', 'today.js',
        "if ((state.logsData || []).filter(l => String(l.content || '').trim()).length < EX_OFF_DAYS) return false;", 'return false;', ['I2']],
    ['인사 말풍선에 칩을 안 채움', 'todayChips.js', '    if (intro) intro.innerHTML = markup;', '', ['I1']],
    ['× 를 글 줄 밖으로', 'today.js', '<div class="tdy6-saved-top">', '<div class="tdy6-saved-top-x">', ['I4']],
];
if (!SRC.includes(MUTS[0][2]) || !SRC.includes(MUTS[1][2])) console.warn('경고: 머테이션 글자를 today.js 원문에서 못 찾음');

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1, 4));
    const R = await app.page.evaluate(async () => {
        const store = await import('/js/store.js');
        const today = await import('/js/features/today.js');
        const dom = await import('/js/utils/dom.js');
        const S = store.state;
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const settle = async () => { await sleep(60); for (let i = 0; i < 200 && S.todayBusy; i++) await sleep(30); await sleep(60); };
        const enter = async (logs) => {
            for (const n of ['workLogs', 'records', 'complaints', 'history']) window.__rows(n).length = 0;
            Object.assign(S, { todayDrafts: [], todayInspection: null, todayMsgs: [], todayPendingRecIds: [], todayRecent: [], todayUnsorted: [], todayBusy: false, todayDraftRaw: '', logsData: logs });
            dom.changeTab('tabToday', null);
            today.onTodayTabEnter(); today.initTodayListeners();
            await settle();
            S.logsData = logs; today.renderTodayFeed();   // 구독이 늦게 도착한 것처럼 — 칩은 피드 갱신 때도 다시 그려진다
            await sleep(60);
        };
        const view = () => {
            const th = document.getElementById('todayThread');
            const intro = th.querySelector('.tdy6-intro');
            const sug = document.getElementById('todaySuggest');
            return {
                intro: !!intro, introFirst: th.firstElementChild === intro,
                introTopGap: intro ? Math.round(intro.getBoundingClientRect().top - th.getBoundingClientRect().top) : null,
                chips: intro ? intro.querySelectorAll('.tdy6-sug').length : 0,
                barShown: !!sug && getComputedStyle(sug).display !== 'none',
            };
        };
        const out = {};
        try { localStorage.clear(); } catch { /* 없음 */ }

        // I1 처음 쓰는 사람
        await enter([]);
        out.I1 = view();
        const chip = document.querySelector('#todayThread .tdy6-intro .tdy6-sug');
        if (chip) { chip.click(); out.I1.filled = document.getElementById('todayInput').value === chip.dataset.text; }
        document.getElementById('todayInput').value = '';

        // I2 써 본 사람 → 기억 → 월초(일지 목록 빔)
        const logs = ['a', 'b', 'c'].map((x, i) => ({ id: x, date: `2026-01-0${i + 1}`, content: '순찰' }));
        await enter(logs);
        out.I2a = view();
        await enter([]);
        out.I2b = view();
        try { localStorage.clear(); } catch { /* 없음 */ }

        // I3·I4 적고 저장 — 내 말 하나 + 저장 줄 둘(하나는 아주 긴 글, 하나는 짧은 글)
        await enter([]);
        const LONG = '지하 2층 기계실 배수펌프 2호기 압력 저하 확인 후 업체에 점검 의뢰하고 임시로 1호기 단독 운전 전환, 내일 오전 업체 방문 예정이라 관리단에 보고함';
        window.__model = { op: 'add', items: [
            { kind: '일지', summary: LONG, location: '', category: '기계', dateOffset: 0, dateISO: null, ask: '' },
            { kind: '일지', summary: '복도등 교체', location: '', category: '전기', dateOffset: 0, dateISO: null, ask: '' },
        ] };
        document.getElementById('todayInput').value = '기계실 배수펌프 보고 복도등도 갈았어';
        await today.sendTodayMsg(); await settle();
        await today.autoCommitPending(); await sleep(300);
        const kids = [...document.getElementById('todayThread').children];
        out.I3 = kids.map((k) => ({ cls: k.className.split(' ')[0], icon: getComputedStyle(k, '::before').content }));
        out.I4 = [...document.querySelectorAll('#todayThread .tdy6-saved')].map((b) => {
            const line = b.querySelector('.tdy6-saved-line').getBoundingClientRect();
            const x = b.querySelector('.tdy6-saved-x').getBoundingClientRect();
            return { w: Math.round(b.getBoundingClientRect().width), sameRow: x.top < line.bottom - 4, clear: x.left >= line.right - 0.5 };
        });
        return out;
    });
    const pe = app.errs.filter((e) => !/401/.test(e));
    const hit = app.hit();
    await app.close();
    const ais = R.I3.filter((k) => k.cls === 'tdy6-ai');
    const checks = [
        ['I1 빈 대화엔 인사 말풍선이 맨 위(첫 칸 · 스트림 위 끝 40px 안)', R.I1.intro && R.I1.introFirst && R.I1.introTopGap !== null && R.I1.introTopGap < 40, R.I1],
        ['I1 처음 쓰는 사람에겐 말풍선 안에 예시 칩', R.I1.chips >= 2, R.I1.chips],
        ['I1 칩을 누르면 입력칸이 채워진다(전송은 안 함)', R.I1.filled === true, R.I1.filled],
        ['I1 PC 에선 아래 칩 줄이 안 보인다', R.I1.barShown === false, R.I1.barShown],
        ['I2 ★일지 3일치면 예시를 안 띄운다(인사는 남는다)', R.I2a.intro && R.I2a.chips === 0, R.I2a],
        ['I2 ★한 번 넘으면 일지 목록이 비어도(월초) 계속 안 띄운다', R.I2b.intro && R.I2b.chips === 0, R.I2b],
        ['I3 왼쪽 말풍선 묶음의 첫 칸에만 아이콘', ais.length >= 2 && ais[0].icon !== 'none' && ais.slice(1).every((k) => k.icon === 'none'), R.I3],
        ['I3 내 말풍선엔 아이콘 없음', R.I3.filter((k) => k.cls === 'tdy6-me').every((k) => k.icon === 'none'), R.I3],
        ['I4 ★× 는 글과 같은 줄, 글 오른쪽 제 칸(겹치지 않음)', R.I4.length === 2 && R.I4.every((b) => b.sameRow && b.clear), R.I4],
        ['I4 짧은 글도 말풍선 폭 340px 이상', R.I4.length === 2 && R.I4.every((b) => b.w >= 340), R.I4.map((b) => b.w)],
        ['I 페이지 예외 0', pe.length === 0, pe],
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
