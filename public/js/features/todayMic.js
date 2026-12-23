// ============================================
// 오늘 적기 · 말로 적기 — 녹음 → 서버가 글자로 → 입력칸에 이어 붙인다.
// ★today.js 와 서로 부른다. 맨 바깥(파일이 읽히는 순간)에서는 저쪽 함수를 부르지 말 것 — 아직 준비되지 않았을 수 있다.
// ============================================
import { uiConfirm, uiToast } from '../utils/dom.js';
import { geminiText } from '../api/gemini.js';
import { sendTodayMsg } from './today.js';

// ── 말로 적기 (마이크 버튼) ─────────────────────────────
// 녹음 → 우리 서버(geminiText · audio)가 글자로 → 입력칸 끝에 이어 붙인다 (2026-10-01).
// ★브라우저 내장 음성 인식(Web Speech API)을 쓰지 않는다 — 삼성 인터넷은 그 기능 이름은 있는데
//   실제 받아쓰기가 안 됐다(09-30 실기기 · 갤럭시 기본 브라우저). 녹음(MediaRecorder)은 삼성 인터넷·
//   크롬·사파리·엣지가 다 되고, 글자로 바꾸는 건 서버라 브라우저마다 결과가 갈리지 않는다.
// ★무음·잡음을 보내면 모델이 업무일지를 지어낸다(실측: 3초 무음 → "102동 형광등 교체…" 세 문장).
//   막는 건 둘이다: ①프롬프트가 [무음] 한 단어를 약속받는다(무음·잡음 4/4) ②말할 수 있는 양보다
//   긴 글은 버린다(1초에 15자 + 20자). ★프롬프트에 맥락('건물 관리소장이…')을 넣지 말 것 —
//   지어낸 글이 그 맥락대로 더 그럴듯해졌다. 바꿀 땐 무음·잡음 녹음으로 다시 재 볼 것.
// ★받아쓴 글은 입력칸에만 넣는다(전송은 '적기'). 단, 듣는 중에 '적기'를 누르면 받아 적은 뒤 보낸다.
// ★녹음은 버리지 않는다 — 서버가 실패하면 같은 녹음으로 다시 할지 묻는다(말한 걸 다시 말하게 하지 않는다).
// ★이어 붙일 때 줄바꿈이 아니라 공백이다. 줄바꿈은 소장이 나눈 업무 경계라(autoGrow 위 주석),
//   두 번에 나눠 말한 것을 두 건으로 쪼개면 안 된다.
// ponytail: 말이 끝난 걸 스스로 알아채지 않는다 — 버튼을 다시 눌러 끝내고, 1분이면 저절로 끝난다.
//   알아채게 하려면 AnalyserNode 로 소리 크기를 재서 1~2초 조용하면 멈추면 된다(시끄러운 현장에선 안 멈추는 게 천장).
const MIC_MAX_MS = 60000;
const MIC_PROMPT = '이 음성에서 사람이 한 말을 들리는 그대로 받아 적어 주세요. 받아 적은 글만 쓰세요. 사람 말소리가 없거나 알아들을 수 없으면 [무음] 이라고만 쓰세요. 들리지 않은 내용은 절대 지어내지 마세요.';
const MIC_PH = '오늘 한 일을 적거나 말해 주세요';   // 마이크가 보일 때의 안내(없으면 index.html 의 '적어 주세요')
let micRec = null;          // 녹음 중인 MediaRecorder
let micBusy = false;        // 받아 적는 중
let micSendAfter = false;   // 듣는 중에 '적기'를 눌렀다 — 받아 적은 뒤 보낸다
const micOk = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);

function renderMobileVoice(mode) {
    const pane = document.getElementById('tabToday');
    if (pane) pane.dataset.mvoice = mode;
    if (mode === 'on') {
        const time = document.getElementById('tdmRecordingTime');
        if (time) time.textContent = '00:00';
    }
}

function micUi(mode) {   // 'off' | 'on' | 'busy' — 버튼 문구는 CSS 가 바꾼다(.on · .busy)
    renderMobileVoice(mode === 'off' ? '' : mode);
    const b = document.getElementById('todayMicBtn');
    const t = document.getElementById('todayInput');
    if (b) { b.classList.toggle('on', mode === 'on'); b.classList.toggle('busy', mode === 'busy'); b.setAttribute('aria-pressed', String(mode === 'on')); }
    // ★듣는 중 안내는 짧게 — 휴대폰 입력칸은 한 줄에 16자 안팎이라 길면 접혀 잘린다. '끝내기'는 버튼이 말한다
    if (t) t.placeholder = mode === 'on' ? '● 0:00 듣고 있어요' : mode === 'busy' ? '받아 적는 중…' : MIC_PH;
}

// 듣는 중 파형 — 버튼 안 막대 다섯 개가 소리 크기를 따라 움직이고, 안내에 녹음 시간이 간다.
// ★덤이다: 무엇이 실패해도(AudioContext 없음·잠김) 녹음은 그대로 간다. 그래서 전부 try 안에 있다.
// ponytail: 막대는 주파수 다섯 칸(약 0.4~1.9kHz, 말소리 대역)의 세기다 — 진짜 파형(시간축)이 아니다. 신호로는 충분.
// 감도(실측 2026-10-01, Edge 가짜 마이크 + TTS): 말소리 칸 값 중앙 179 · 10~90% 107~233 / 무음 90% 74 이하.
//   → 90 아래는 바닥, 230 근처가 꼭대기. 예전 값/180 은 말하는 내내 꽉 차서 신호가 안 됐다.
//   ★실제 폰 마이크는 자동 음량 조절이 있어 다를 수 있다 — 늘 꽉 차거나 안 움직이면 이 두 숫자부터 볼 것.
const METER_BINS = [2, 3, 5, 7, 10];   // fftSize 256 · 48kHz 기준 한 칸 ≈ 190Hz
const METER_FLOOR = 90, METER_SPAN = 140;
let micMeter = null;                   // { ctx, raf }
function meterStart(ctx, stream) {
    if (!ctx) return;
    meterStop();   // 혹시 남은 게 있으면 걷고 시작(겹쳐 돌면 막대가 둘에게 끌려다닌다)
    try {
        const an = ctx.createAnalyser();
        an.fftSize = 256;
        ctx.createMediaStreamSource(stream).connect(an);
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        const bins = new Uint8Array(an.frequencyBinCount);
        const bars = document.querySelectorAll('#todayMicBtn .tdy6-mic-bars i');
        const mobileBars = document.querySelectorAll('.tdm-voice-meter i');
        const time = document.getElementById('tdmRecordingTime');
        const input = document.getElementById('todayInput');
        const t0 = Date.now();
        let shown = -1;
        const frame = () => {
            an.getByteFrequencyData(bins);
            bars.forEach((b, i) => {
                const scale = Math.max(0.15, Math.min(1, (bins[METER_BINS[i]] - METER_FLOOR) / METER_SPAN));
                b.style.transform = `scaleY(${scale})`;
                mobileBars[i]?.style.setProperty('--voice-level', scale);
            });
            const s = Math.floor((Date.now() - t0) / 1000);
            if (s !== shown) {
                shown = s;
                const minutes = String(Math.floor(s / 60));
                const seconds = String(s % 60).padStart(2, '0');
                if (input) input.placeholder = `● ${minutes}:${seconds} 듣고 있어요`;
                if (time) time.textContent = `${minutes.padStart(2, '0')}:${seconds}`;
            }
            micMeter.raf = requestAnimationFrame(frame);
        };
        micMeter = { ctx, raf: requestAnimationFrame(frame) };
    } catch (e) {
        ctx.close().catch(() => {});
    }
}
function meterStop() {
    if (!micMeter) return;
    cancelAnimationFrame(micMeter.raf);
    micMeter.ctx.close().catch(() => {});
    micMeter = null;
    document.querySelectorAll('#todayMicBtn .tdy6-mic-bars i').forEach((b) => { b.style.transform = ''; });
}

// sendTodayMsg 가 먼저 부른다. 녹음·받아쓰기 중이면 '적기'를 맡아 두고 true — 지금은 보내지 않는다.
function micTakeSend() {
    if (!micRec && !micBusy) return false;
    micSendAfter = true;
    if (micRec) micRec.stop();
    return true;
}

let micStarting = false;
export async function toggleTodayMic() {
    if (micBusy || micStarting) return;
    if (micRec) { micRec.stop(); return; }
    micStarting = true;
    // 파형용 AudioContext 는 누른 그 순간(await 전)에 만든다 — 사파리는 사용자 동작 밖에서 만든 걸 잠가 둔다
    let ctx = null;
    try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { /* 파형 없이 간다 */ }
    let stream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
        micStarting = false;
        if (ctx) ctx.close().catch(() => {});
        uiToast(e && e.name === 'NotFoundError' ? '마이크를 찾지 못했어요. 마이크가 연결돼 있는지 확인해 주세요.'
            : '마이크 사용이 막혀 있어요. 브라우저 설정에서 이 사이트의 마이크를 허용해 주세요.', 'error', 5000);
        return;
    }
    micStarting = false;
    const rec = new MediaRecorder(stream, { audioBitsPerSecond: 32000 });   // 말소리엔 충분 — 1분 ≈ 240KB
    const chunks = [];
    const t0 = Date.now();
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const cap = setTimeout(() => { if (rec.state !== 'inactive') rec.stop(); }, MIC_MAX_MS);
    rec.onstop = () => {
        clearTimeout(cap);
        meterStop();
        stream.getTracks().forEach((tr) => tr.stop());   // 마이크를 놓는다(휴대폰 녹음 표시가 꺼진다)
        micRec = null;
        transcribe(new Blob(chunks, { type: rec.mimeType || 'audio/webm' }), Date.now() - t0);
    };
    micRec = rec;
    rec.start();
    micUi('on');
    meterStart(ctx, stream);
}

async function transcribe(blob, ms) {
    if (!blob.size) { micSendAfter = false; micUi('off'); return; }
    micBusy = true;
    micUi('busy');
    let text;
    try {
        const data = await new Promise((ok, no) => {
            const r = new FileReader();
            r.onload = () => ok(String(r.result).split(',')[1] || '');
            r.onerror = no;
            r.readAsDataURL(blob);
        });
        text = (await geminiText({ prompt: MIC_PROMPT, temperature: 0, audio: { data, mimeType: blob.type } })).trim();
    } catch (e) {
        micBusy = false;
        micUi('off');
        const sendAfter = micSendAfter;
        micSendAfter = false;   // 취소하면 그걸로 끝 — 다음 녹음이 엉뚱하게 보내지지 않게
        uiConfirm({ ok: '다시 하기', msg: '받아 적지 못했어요. 같은 녹음으로 다시 해 볼까요?' }, () => { micSendAfter = sendAfter; transcribe(blob, ms); });
        return;
    }
    micBusy = false;
    micUi('off');
    // ★말할 수 있는 양보다 긴 글은 지어낸 것이다(무음 3초에 120자가 나왔다).
    if (!text || text.includes('[무음]') || text.length > ms / 1000 * 15 + 20) {
        micSendAfter = false;
        uiToast('말소리를 알아듣지 못했어요. 버튼을 누르고 다시 말해 주세요.', 'error', 5000);
        return;
    }
    const input = document.getElementById('todayInput');
    if (!input) return;
    const base = input.value.trimEnd();
    input.value = base ? base + ' ' + text : text;
    renderMobileVoice('review');
    input.dispatchEvent(new Event('input'));   // 높이 맞춤(autoGrow) + '기록 시작' 계측
    if (micSendAfter) { micSendAfter = false; sendTodayMsg(); }
}
const _micBtn = document.getElementById('todayMicBtn');
if (_micBtn && micOk()) { _micBtn.hidden = false; micUi('off'); }
const _pillMic = document.getElementById('tdmPillMic');   // 휴대폰 홈 카드의 마이크 — 같은 조건으로만 보인다
if (_pillMic && micOk()) _pillMic.hidden = false;

export { micRec, micBusy, renderMobileVoice, micTakeSend };
