// '오늘' 입력칸 마이크 버튼(말로 적기) — 녹음 → 서버(geminiText · audio) 받아쓰기 (2026-10-01)
//
//   node scripts/check-today-mic.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-today-mic.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//   MUT=1..5 node scripts/check-today-mic.mjs  그 머테이션 하나를 정상 모드처럼(실패 경로·종료코드 확인용)
//
// 실제 마이크·실제 Gemini 는 여기서 안 쓴다. getUserMedia·MediaRecorder·서버 응답을 가짜로 갈아 끼우고
// **우리 코드가 녹음과 받아쓴 글을 어떻게 다루는지만** 잰다: 녹음 시작·끝 · 서버에 보내는 모양 ·
// 이어 붙이기 · 듣는 중 '적기' · 실패 시 같은 녹음으로 다시 · 무음([무음])과 지어낸 긴 글 버리기 · 마이크 놓기.
// 실제로 알아듣는지는 휴대폰·PC 실기기에서 사람이 봐야 한다(실측 기록은 운영 가이드 2-24).
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
// [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['실패 시 같은 녹음으로 다시', 'today.js', "uiConfirm({ ok: '다시 하기', msg: '받아 적지 못했어요. 같은 녹음으로 다시 해 볼까요?' }, () => { micSendAfter = sendAfter; transcribe(blob, ms); });", "uiToast('받아 적지 못했어요.', 'error');", ['M6']],
    ['듣는 중 적기 → 받아 적고 보내기', 'today.js', 'if (micTakeSend()) return;', '', ['M5']],
    ['공백으로 이어 붙이기', 'today.js', "input.value = base ? base + ' ' + text : text;", 'input.value = text;', ['M4']],
    ['지어낸 긴 글 버리기', 'today.js', ' || text.length > ms / 1000 * 15 + 20', '', ['M9']],
    ['마이크 놓기', 'today.js', 'stream.getTracks().forEach((tr) => tr.stop());', '', ['M3']],
    ['끝내면 파형 멈추기', 'today.js', '        meterStop();', '', ['M10']],
];
const ONLY = process.env.MUT ? MUTS[Number(process.env.MUT) - 1] || null : null;

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1, 4));
    const { page, errs } = app;
    // 가짜 마이크·녹음기·서버. 서버 응답은 검사가 정한다(__stt: 글자 · 'FAIL' · 'GATE' 면 __gate 가 풀릴 때까지 대기)
    await page.evaluate(() => {
        window.__recs = []; window.__tracks = []; window.__sttCalls = []; window.__stt = '';
        window.__gumFail = null;
        navigator.mediaDevices.getUserMedia = async () => {
            if (window.__gumFail) { const e = new Error('x'); e.name = window.__gumFail; throw e; }
            const tr = { stopped: false, stop() { this.stopped = true; } };
            window.__tracks.push(tr);
            return { getTracks: () => [tr] };
        };
        window.MediaRecorder = class {
            constructor(stream, opts) { this.opts = opts; this.state = 'inactive'; this.mimeType = 'audio/webm;codecs=opus'; window.__recs.push(this); }
            start() { this.state = 'recording'; }
            stop() {
                if (this.state === 'inactive') return;
                this.state = 'inactive';
                this.ondataavailable && this.ondataavailable({ data: new Blob(['fake-opus'], { type: 'audio/webm' }) });
                setTimeout(() => this.onstop && this.onstop(), 0);
            }
        };
        const prev = window.fetch;
        window.fetch = async (url, opt) => {
            const u = String((url && url.url) || url);
            let body = {};
            try { body = JSON.parse((opt && opt.body) || '{}'); } catch (e) { /* 빈 몸통 */ }
            if (!u.includes('geminiText') || !body.audio) return prev(url, opt);
            window.__sttCalls.push(body);
            const mode = window.__stt;
            if (mode === 'GATE') await new Promise((z) => (window.__gate = z));
            const ok = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
            if (mode === 'FAIL') { window.__stt = window.__sttNext || ''; return new Response(JSON.stringify({ error: 'AI 처리에 실패했습니다.' }), { status: 500 }); }
            return ok({ text: mode === 'GATE' ? window.__sttGateText : mode });
        };
    });
    const R = await page.evaluate(async () => {
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const store = await import('/js/store.js');
        const today = await import('/js/features/today.js');
        const btn = document.getElementById('todayMicBtn');
        const input = document.getElementById('todayInput');
        const last = () => window.__recs[window.__recs.length - 1];
        const toast = () => document.getElementById('toastContainer')?.textContent || '';
        const clearToast = () => { const t = document.getElementById('toastContainer'); if (t) t.innerHTML = ''; };
        const settle = async () => { await sleep(20); for (let i = 0; i < 40 && (btn.classList.contains('busy') || store.state.todayBusy); i++) await sleep(25); await sleep(60); };
        const out = {};

        out.M1 = { shown: !btn.hidden && getComputedStyle(btn).display !== 'none', ph: input.placeholder };
        btn.hidden = true; out.M1.hiddenDisplay = getComputedStyle(btn).display; btn.hidden = false;

        // M2·M3 녹음 시작 → 끝 → 서버 → 입력칸
        input.value = '';
        await today.toggleTodayMic();
        const r1 = last();
        out.M2 = { state: r1 && r1.state, bps: r1 && r1.opts && r1.opts.audioBitsPerSecond, on: btn.classList.contains('on'), pressed: btn.getAttribute('aria-pressed'), ph: input.placeholder };
        window.__stt = 'GATE'; window.__sttGateText = '승강기 점검 했음';
        await today.toggleTodayMic();
        // 고정 30ms 는 PC 가 바쁘면 모자란다(11-19 전체 회귀 중 exit 124) — 서버 호출이 올 때까지(최대 2초)
        for (let i = 0; i < 80 && typeof window.__gate !== 'function'; i++) await sleep(25);
        const call = window.__sttCalls[0] || {};
        out.M3 = { busy: btn.classList.contains('busy'), phBusy: input.placeholder, mime: call.audio && call.audio.mimeType, hasData: !!(call.audio && call.audio.data), guard: String(call.prompt || '').includes('[무음]'), temp: call.temperature };
        window.__gate();
        await settle();
        out.M3.value = input.value; out.M3.off = !btn.classList.contains('on') && !btn.classList.contains('busy');
        out.M3.trackStopped = window.__tracks[0] && window.__tracks[0].stopped;

        // M4 두 번째 녹음은 공백으로 이어 붙인다
        window.__stt = '이상 없음';
        await today.toggleTodayMic(); await today.toggleTodayMic(); await settle();
        out.M4 = { value: input.value };

        // M5 듣는 중에 '적기' → 지금은 안 보내고, 받아 적은 뒤 그 글로 보낸다
        input.value = '';
        const before = store.state.todayMsgs.length;
        window.__stt = '누수 확인';
        await today.toggleTodayMic();
        const p = today.sendTodayMsg();
        out.M5 = { sentNow: store.state.todayMsgs.length !== before, recStopped: last().state === 'inactive' };
        await p; await settle(); await sleep(300);
        out.M5.sentAfter = store.state.todayMsgs.some((m) => m.role === 'user' && String(m.content || '').includes('누수 확인'));
        out.M5.inputCleared = input.value === '';

        // M6 서버 실패 → 같은 녹음으로 다시 할지 묻고, 확인하면 같은 녹음을 다시 보낸다
        input.value = ''; window.__sttCalls.length = 0; clearToast();
        window.__stt = 'FAIL'; window.__sttNext = '배수구 청소';
        await today.toggleTodayMic(); await today.toggleTodayMic(); await settle();
        const asked = document.getElementById('uiModal').style.display !== 'none';
        if (asked) document.getElementById('modalConfirm').click();
        await settle();
        out.M6 = { asked, calls: window.__sttCalls.length, sameAudio: window.__sttCalls.length === 2 && window.__sttCalls[0].audio.data === window.__sttCalls[1].audio.data, value: input.value };

        // M7 마이크가 막히면 안내하고 녹음하지 않는다
        clearToast(); const n7 = window.__recs.length;
        window.__gumFail = 'NotAllowedError';
        await today.toggleTodayMic();
        out.M7 = { toast: toast(), noRec: window.__recs.length === n7, off: !btn.classList.contains('on') };
        window.__gumFail = null;

        // M8 무음 → [무음] 이면 입력칸을 건드리지 않는다
        input.value = '그대로'; clearToast(); window.__stt = '[무음]';
        await today.toggleTodayMic(); await today.toggleTodayMic(); await settle();
        out.M8 = { value: input.value, toast: toast() };

        // M9 녹음 길이에 비해 터무니없이 긴 글(지어낸 것) → 버린다
        input.value = '그대로'; clearToast();
        window.__stt = '오늘 오전에는 102동 지하 주차장 형광등 교체 작업을 진행했습니다. 오후에는 304호에서 누수 민원이 들어와서 현장 확인하고 배관 점검했습니다.';
        await today.toggleTodayMic(); await today.toggleTodayMic(); await settle();
        out.M9 = { value: input.value, toast: toast() };

        // M10 진짜 소리(600Hz 사인파)를 마이크로 넣으면 막대가 올라가고 시간이 간다 · 끝내면 막대가 내려간다
        const ac = new AudioContext();
        const osc = ac.createOscillator(); osc.frequency.value = 600;
        const dst = ac.createMediaStreamDestination(); osc.connect(dst); osc.start();
        const fakeGum = navigator.mediaDevices.getUserMedia;
        navigator.mediaDevices.getUserMedia = async () => dst.stream;
        input.value = ''; window.__stt = '테스트';
        await today.toggleTodayMic();
        await sleep(1300);
        const bars = [...document.querySelectorAll('#todayMicBtn .tdy6-mic-bars i')];
        const scale = (b) => Number((b.style.transform.match(/scaleY\(([\d.]+)\)/) || [0, 0])[1]);
        out.M10 = { peak: Math.max(...bars.map(scale)), ph: input.placeholder, shown: getComputedStyle(document.querySelector('#todayMicBtn .tdy6-mic-bars')).display };
        await today.toggleTodayMic(); await settle();
        out.M10.after = bars.map((b) => b.style.transform).join('|');
        out.M10.phAfter = input.placeholder; out.M10.value = input.value;
        osc.stop(); ac.close(); navigator.mediaDevices.getUserMedia = fakeGum;
        return out;
    });
    await app.close();

    const checks = [
        ['M1 녹음이 되면 버튼이 보이고 안내가 "말해 주세요"', R.M1.shown && R.M1.ph.includes('말해 주세요'), R.M1],
        ['M1 hidden 이면 정말 안 보인다(display 가 [hidden] 을 이기지 않는다)', R.M1.hiddenDisplay === 'none', R.M1],
        ['M2 누르면 32kbps 로 녹음 시작 · 버튼 켜짐 · "듣고 있어요"', R.M2.state === 'recording' && R.M2.bps === 32000 && R.M2.on && R.M2.pressed === 'true' && R.M2.ph.includes('듣고 있어요'), R.M2],
        ['M3 다시 누르면 녹음을 서버로 보낸다(webm · [무음] 약속 · 온도 0) · 그동안 "받아 적는 중"', R.M3.busy && R.M3.phBusy.startsWith('받아 적는 중') && String(R.M3.mime).startsWith('audio/webm') && R.M3.hasData && R.M3.guard && R.M3.temp === 0, R.M3],
        ['M3 받아쓴 글이 입력칸에 들어가고 버튼이 꺼지며 마이크를 놓는다', R.M3.value === '승강기 점검 했음' && R.M3.off && R.M3.trackStopped === true, R.M3],
        ['M4 두 번째 녹음은 공백으로 이어 붙인다', R.M4.value === '승강기 점검 했음 이상 없음', R.M4],
        ['M5 듣는 중 "적기"는 받아 적은 뒤 그 글로 보낸다(그 전엔 안 보낸다)', !R.M5.sentNow && R.M5.recStopped && R.M5.sentAfter && R.M5.inputCleared, R.M5],
        ['M6 서버 실패 → 같은 녹음으로 다시 할지 묻고, 다시 하면 같은 녹음을 보낸다', R.M6.asked && R.M6.sameAudio && R.M6.value === '배수구 청소', R.M6],
        ['M7 마이크가 막히면 안내하고 녹음하지 않는다', R.M7.toast.includes('마이크 사용이 막혀') && R.M7.noRec && R.M7.off, R.M7],
        ['M8 [무음] 이면 입력칸을 건드리지 않고 다시 말하라고 안내', R.M8.value === '그대로' && R.M8.toast.includes('알아듣지 못했어요'), R.M8],
        ['M9 녹음 길이로 말할 수 없는 긴 글(지어낸 것)은 버린다', R.M9.value === '그대로' && R.M9.toast.includes('알아듣지 못했어요'), R.M9],
        ['M10 진짜 소리를 넣으면 막대가 올라가고 녹음 시간이 간다', R.M10.shown !== 'none' && R.M10.peak > 0.5 && /● 0:0[1-9] 듣고 있어요/.test(R.M10.ph), R.M10],
        ['M10 끝내면 막대가 내려가고(파형 멈춤) 받아쓴 글이 들어온다', R.M10.after === '||||' && R.M10.value === '테스트' && !/듣고 있어요/.test(R.M10.phAfter), R.M10],
        ['페이지 예외 0', errs.length === 0, errs],
    ];
    return { checks, hit: app.hit() };
}

async function main() {
    // 자동재생 정책을 풀어 둔다 — 안 풀면 사람 클릭 없이 만든 AudioContext 가 잠겨 파형(M10)을 못 잰다
    const browser = await chromium.launch({ channel: 'msedge', args: ['--autoplay-policy=no-user-gesture-required'] });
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
