// 말로 적기 — 실녹음·실서버코드·실모델로 끝까지 (2026-10-01)
//
//   GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/check-mic-live.mjs
//
// ★MIC_PROMPT(today.js)나 functions/gemini.js 의 audio 처리를 바꿨을 때 돌린다. 매번 돌릴 건 아니다(lite 3회).
// 왜 필요한가: 무음·잡음을 보내면 모델이 업무일지를 지어낸다(실측: 3초 무음 → "102동 형광등 교체…").
//   막는 장치는 프롬프트의 [무음] 약속과 길이 상한인데, 프롬프트는 문구 하나에 무너질 수 있다(§4.14 브리틀함).
//   check-today-mic.mjs 는 가짜 서버라 이걸 못 본다 — 여기서 실제 모델로 잰다.
//
// 경로: 앱 코드(today.js) → Edge 가짜 마이크(만든 음성 파일) → 진짜 MediaRecorder →
//       functions/gemini.js 의 진짜 geminiText 핸들러(인증·카운터만 대역) → 진짜 Gemini → 입력칸.
// 음성은 윈도우 한국어 TTS(Heami)로 만든다 — 윈도우 전용.
import { chromium } from 'playwright-core';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openFakeApp } from './lib/fake-app.mjs';

const FN = fileURLToPath(new URL('../functions/gemini.js', import.meta.url));
const SAY = '어제 승강기 정기점검 업체 와서 점검했는데 이상 없었고 오늘은 지하 주차장 배수구 청소했음';

// 진짜 서버 핸들러 — firebase-admin 만 대역(인증 통과 · 하루 상한 통과). 나머지는 배포본과 같은 코드다.
function loadHandler() {
    const req = createRequire(FN);
    const fake = {
        auth: () => ({ verifyIdToken: async () => ({ uid: 'live', aptId: 'live-test' }) }),
        firestore: () => ({ collection: () => ({ doc: () => ({}) }), runTransaction: async () => false }),
    };
    req.cache[req.resolve('firebase-admin')] = { id: 'firebase-admin', loaded: true, exports: fake };
    return req(FN).geminiText;
}

function wav(seconds, sample) {
    const n = 16000 * seconds, b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
    b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24);
    b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(sample(i), 44 + i * 2);
    return b;
}

async function main() {
    if (!process.env.GEMINI_KEY) { console.log('GEMINI_KEY 가 없다 — 위 실행 줄대로'); process.exitCode = 2; return; }
    const dir = mkdtempSync(join(tmpdir(), 'mic-live-'));
    // 한글은 명령줄로 넘기지 않는다(CP949 깨짐) — 파일로 넘긴다
    writeFileSync(join(dir, 'say.txt'), SAY, 'utf8');
    execFileSync('powershell', ['-NoProfile', '-Command',
        `Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SelectVoice('Microsoft Heami Desktop');` +
        ` $f=New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono);` +
        ` $s.SetOutputToWaveFile((Join-Path '${dir}' 'speech.wav'),$f); $s.Speak((Get-Content -Raw -Encoding UTF8 (Join-Path '${dir}' 'say.txt'))); $s.Dispose()`]);
    writeFileSync(join(dir, 'silence.wav'), wav(3, () => 0));
    writeFileSync(join(dir, 'noise.wav'), wav(3, () => Math.round((Math.random() * 2 - 1) * 1500)));

    const handler = loadHandler();
    const callServer = (body) => new Promise((resolve) => {
        const res = { _s: 200, set() { return res; }, setHeader() { return res; }, status(s) { res._s = s; return res; },
            json(o) { resolve({ status: res._s, body: o }); return res; }, send(o) { resolve({ status: res._s, body: o }); return res; } };
        handler({ method: 'POST', headers: { authorization: 'Bearer live', origin: 'https://buildingdaily.co.kr' }, body }, res);
    });

    const cases = [
        ['speech.wav', 11000, (r) => /승강기/.test(r.value) && /주차장/.test(r.value) && /청소/.test(r.value) && r.value.length <= 80, '말 → 받아 적힌다'],
        ['silence.wav', 3500, (r) => r.value === '그대로' && r.toast.includes('알아듣지 못했어요'), '무음 → 입력칸 그대로 · 안내(지어내지 않는다)'],
        ['noise.wav', 3500, (r) => r.value === '그대로' && r.toast.includes('알아듣지 못했어요'), '잡음 → 입력칸 그대로 · 안내(지어내지 않는다)'],
    ];
    let bad = 0;
    for (const [file, ms, ok, name] of cases) {
        const browser = await chromium.launch({ channel: 'msedge', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, file)}%noloop`] });
        try {
            const app = await openFakeApp(browser);
            const { page } = app;
            let server = null;
            await page.exposeFunction('__serverSTT', async (bodyText) => { server = await callServer(JSON.parse(bodyText)); return JSON.stringify(server); });
            await page.evaluate(() => {
                const prev = window.fetch;
                window.fetch = async (url, opt) => {
                    const u = String((url && url.url) || url);
                    if (u.includes('geminiText') && String((opt && opt.body) || '').includes('"audio"')) {
                        const r = JSON.parse(await window.__serverSTT(opt.body));
                        return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
                    }
                    return prev(url, opt);
                };
            });
            const r = await page.evaluate(async (ms) => {
                const sleep = (t) => new Promise((z) => setTimeout(z, t));
                const today = await import('/js/features/today.js');
                const input = document.getElementById('todayInput');
                const btn = document.getElementById('todayMicBtn');
                input.value = '그대로';
                await today.toggleTodayMic();
                await sleep(ms);
                await today.toggleTodayMic();
                await sleep(100);
                for (let i = 0; i < 300 && btn.classList.contains('busy'); i++) await sleep(100);
                await sleep(200);
                const v = input.value.startsWith('그대로 ') ? input.value.slice(4) : input.value;
                return { value: v, toast: document.getElementById('toastContainer')?.textContent || '' };
            }, ms);
            const pass = ok(r);
            if (!pass) bad++;
            console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}\n      서버 ${server ? server.status : '—'} · 입력칸: ${JSON.stringify(r.value)}${r.toast ? ' · 안내: ' + r.toast : ''}`);
            await app.close();
        } finally {
            await browser.close();
        }
    }
    console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${cases.length}항목 · 실모델)`);
    process.exitCode = bad ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
