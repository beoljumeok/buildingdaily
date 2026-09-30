// '오늘' 입력창 마이크 버튼(말로 적기) — today.js toggleTodayMic (2026-09-30)
//
//   node scripts/check-today-mic.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-today-mic.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//   MUT=1..4 node scripts/check-today-mic.mjs  그 머테이션 하나를 정상 모드처럼(실패 경로·종료코드 확인용)
//
// 실제 음성 인식은 여기서 못 돈다(마이크·브라우저 회사 서버). 그래서 SpeechRecognition 을 가짜로 갈아 끼우고
// **우리 코드가 결과를 어떻게 다루는지만** 잰다: 입력창 채우기 · 이어 붙이기 · 끊은 뒤 늦게 온 결과 무시 ·
// 전송/손입력 시 끊기 · 오류 안내. 실제로 알아듣는지는 휴대폰·PC 에서 사람이 확인해야 한다.
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
// [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['끊은 뒤 결과 무시', 'today.js', 'if (micRec !== rec) return;', '', ['M4']],
    ['전송 시 끊기', 'today.js', '    stopTodayMic();', '    ;', ['M5']],
    ['손입력 시 끊기', 'today.js', 'if (e.isTrusted && micRec) stopTodayMic();', 'if (false) stopTodayMic();', ['M6']],
    ['공백으로 이어 붙이기', 'today.js', "[base, said].filter(Boolean).join(' ')", 'said', ['M3']],
];
const ONLY = process.env.MUT ? MUTS[Number(process.env.MUT) - 1] || null : null;

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1, 4));
    const { page, errs } = app;
    // 가짜 인식기 — 결과·끝·오류를 검사가 직접 쏜다. abort 는 실제처럼 비동기로 aborted → end.
    await page.evaluate(() => {
        window.__recs = [];
        class FakeSR {
            constructor() { window.__recs.push(this); this.aborted = false; this.started = false; }
            start() { this.started = true; }
            stop() {}
            abort() { this.aborted = true; setTimeout(() => { this.onerror?.({ error: 'aborted' }); this.onend?.(); }, 0); }
            say(...texts) { this.onresult?.({ results: texts.map((t) => [{ transcript: t }]) }); }
            end() { this.onend?.(); }
            fail(err) { this.onerror?.({ error: err }); this.onend?.(); }
        }
        window.SpeechRecognition = window.webkitSpeechRecognition = FakeSR;
    });
    const R = await page.evaluate(async () => {
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const btn = document.getElementById('todayMicBtn');
        const input = document.getElementById('todayInput');
        const last = () => window.__recs[window.__recs.length - 1];
        const out = {};

        out.M1 = { shown: !btn.hidden && getComputedStyle(btn).display !== 'none', ph: input.placeholder };
        btn.hidden = true;
        out.M1.hiddenDisplay = getComputedStyle(btn).display;
        btn.hidden = false;

        input.value = '';
        btn.click();
        const r1 = last();
        out.M2 = { started: r1.started, lang: r1.lang, on: btn.classList.contains('on'), pressed: btn.getAttribute('aria-pressed'), ph: input.placeholder };
        r1.say('승강기 점검');
        const interim = input.value;
        r1.say('승강기 점검 했음');
        out.M2.interim = interim;
        out.M2.value = input.value;
        r1.end();
        out.M2.offAfterEnd = !btn.classList.contains('on');

        btn.click();
        const r2 = last();
        r2.say('이상 없음');
        r2.end();
        out.M3 = { value: input.value, newRec: r2 !== r1 };

        btn.click();
        const r3 = last();
        r3.say('주차 등록');
        const before = input.value;
        btn.click();                 // 다시 누르면 끊는다
        await sleep(20);
        r3.say('주차 등록 늦은 결과');  // 끊은 뒤 늦게 온 결과
        out.M4 = { aborted: r3.aborted, off: !btn.classList.contains('on'), before, after: input.value };

        input.value = '';
        btn.click();
        const r4 = last();
        r4.say('누수 확인');
        const sending = (await import('/js/features/today.js')).sendTodayMsg();
        out.M5 = { abortedAtSend: r4.aborted };
        await sending;
        await sleep(300);
        r4.say('누수 확인 늦은 결과');
        out.M5.after = input.value;
        return out;
    });

    // M6 손으로 치면 끊는다 — 신뢰 이벤트(isTrusted)가 필요해 페이지 밖에서 친다
    await page.evaluate(() => { document.getElementById('todayInput').value = ''; document.getElementById('todayMicBtn').click(); });
    await page.click('#todayInput');
    await page.keyboard.type('a');
    R.M6 = await page.evaluate(async () => {
        const r = window.__recs[window.__recs.length - 1];
        await new Promise((z) => setTimeout(z, 20));
        r.say('덮어쓰는 결과');
        return { aborted: r.aborted, value: document.getElementById('todayInput').value };
    });

    // M7 오류 — 안내 문구가 뜨고 버튼이 꺼진다
    R.M7 = await page.evaluate(async () => {
        const btn = document.getElementById('todayMicBtn');
        btn.click();
        window.__recs[window.__recs.length - 1].fail('not-allowed');
        await new Promise((z) => setTimeout(z, 50));
        return { toast: document.getElementById('toastContainer')?.textContent || '', off: !btn.classList.contains('on') };
    });
    await app.close();

    const checks = [
        ['M1 인식기가 있으면 버튼이 보이고 안내 문구가 "말해 주세요"로 바뀐다', R.M1.shown && R.M1.ph.includes('말해 주세요'), R.M1],
        ['M1 hidden 이면 정말 안 보인다(display 가 [hidden] 을 이기지 않는다)', R.M1.hiddenDisplay === 'none', R.M1],
        ['M2 누르면 한국어로 듣기 시작 · 버튼 켜짐 · "듣고 있어요"', R.M2.started && R.M2.lang === 'ko-KR' && R.M2.on && R.M2.pressed === 'true' && R.M2.ph.startsWith('듣고 있어요'), R.M2],
        ['M2 중간 결과는 바꿔 쓴다(쌓지 않는다) · 끝나면 버튼 꺼짐', R.M2.interim === '승강기 점검' && R.M2.value === '승강기 점검 했음' && R.M2.offAfterEnd, R.M2],
        ['M3 다시 누르면 새로 듣고 공백으로 이어 붙인다', R.M3.newRec && R.M3.value === '승강기 점검 했음 이상 없음', R.M3],
        ['M4 다시 누르면 끊고, 끊은 뒤 늦게 온 결과는 버린다', R.M4.aborted && R.M4.off && R.M4.after === R.M4.before, R.M4],
        ['M5 적기를 누르면 끊고, 비운 입력창을 늦은 결과가 다시 채우지 않는다', R.M5.abortedAtSend && R.M5.after === '', R.M5],
        ['M6 듣는 중 손으로 치면 끊고, 친 글자를 덮지 않는다', R.M6.aborted && R.M6.value === 'a', R.M6],
        ['M7 마이크가 막히면 안내하고 버튼을 끈다', R.M7.toast.includes('마이크 사용이 막혀') && R.M7.off, R.M7],
        ['페이지 예외 0', errs.length === 0, errs],
    ];
    return { checks, hit: app.hit() };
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
