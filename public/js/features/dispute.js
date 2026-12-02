// ============================================
// 분쟁 도우미 — 집합건물 분쟁 상담 챗
//   백엔드: Cloud Function disputeChat (functions/dispute.js, 운영 가이드 §4.11)
//   대화는 세션 메모리(state)에만 둔다 — 백엔드가 stateless라 저장/불러오기 없음.
//   ponytail: 영속·스트리밍은 후속 — aptCol('disputeChats') + onSnapshot이 자연스러운 경로
// ============================================
import { state } from '../store.js';
import { auth } from '../api/firebase.js';
import { html, mdLite, uiConfirm } from '../utils/dom.js';
import { fetchWithTimeout, withTimeout } from '../utils/date.js';

const FN_URL = 'https://us-central1-buildingdaily-app.cloudfunctions.net/disputeChat';

// ★2026-08-26 실사용 장애: 여기가 무한 로딩이었다. 맨 fetch 라 상한이 아예 없었고,
//   서버(functions/dispute.js)는 timeoutSeconds:120 이라 최악 2분을 그냥 기다렸다.
//   §4.13 의 "클라이언트 상한 > 서버 상한" 원칙에서 의도적으로 벗어난 자리다 —
//   today.js 가 추출에서 같은 선택을 했다. 버려진 응답에 과금될 수 있지만,
//   2분 동안 화면이 멎어 있는 쪽이 훨씬 비싸다(영업 시연 중 실제로 났다).
//   45초 = 검색(임베딩)+생성이 정상일 때의 몇 배 여유. 더 줄이려면 실측부터 할 것.
const CHAT_TIMEOUT_MS = 45000;
const TOKEN_TIMEOUT_MS = 10000;

state.disputeMsgs = [];       // {role:'user'|'assistant', content, refs?, error?}
state.disputeSending = false;
// 상담 번호 — '새 상담'마다 올린다. 답을 기다리는 사이 새 상담을 열면, 늦게 온 이전 질문의 답이
//   새 상담에 붙었다(QA 12-01 §7). 응답은 자기 상담 번호가 지금과 같을 때만 화면·대화에 넣는다.
let chatSeq = 0;

function renderRefs(refs) {
    if (!refs || !refs.length) return '';
    return html`<details class="dsp-refs"><summary>참고한 자료 ${refs.length}건</summary><ul>${refs.map(r =>
        html`<li>(${r.type}) ${r.source}${r.title ? ` — ${r.title}` : ''}</li>`)}</ul></details>`;
}

// ── 타자기 연출: 전문은 이미 state에 있고(진짜 스트리밍 아님) 표시만 점진 ──
const TYPE_CHUNK = 4, TYPE_MS = 20; // ≈초당 200자
let typingTimer = null;

function finishTyping() {
    if (typingTimer) { clearInterval(typingTimer); typingTimer = null; }
}

// 방금 질문 버블의 스크롤 목표 위치 (질문이 스크롤 상단에 오는 scrollTop)
function lastQuestionOffset() {
    const sc = document.getElementById('dspScroll');
    const qs = document.querySelectorAll('#dspThread .dsp-bubble.user');
    const q = qs[qs.length - 1];
    if (!sc || !q) return null;
    return q.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 8;
}

// 마지막 assistant 버블을 비우고 점진 표시. refs 접기는 다 친 뒤에 붙임.
// 스크롤: 답변은 처음부터 읽도록, 내용이 자라는 동안 질문을 상단까지 끌어올려 고정하고
// (도착 직후엔 내용이 짧아 한 번에 못 올림) 목표 도달 후엔 손대지 않는다(사용자 스크롤 자유).
function typeOutLast() {
    const bubbles = document.querySelectorAll('#dspThread .dsp-bubble.assistant');
    const el = bubbles[bubbles.length - 1];
    const msg = state.disputeMsgs[state.disputeMsgs.length - 1];
    if (!el || !msg || msg.role !== 'assistant') return;
    const refsEl = el.querySelector('.dsp-refs');
    const refsHtml = refsEl ? refsEl.outerHTML : '';
    const sc = document.getElementById('dspScroll');
    const full = msg.content;
    let pos = 0;
    let pin = lastQuestionOffset();
    el.innerHTML = '';
    if (sc && pin != null) sc.scrollTop = pin; // 지금 가능한 만큼 위로 (부족분은 틱에서)
    typingTimer = setInterval(() => {
        pos += TYPE_CHUNK;
        el.innerHTML = mdLite(full.slice(0, pos)).__html + (pos >= full.length ? refsHtml : '');
        if (sc && pin != null) {
            const max = sc.scrollHeight - sc.clientHeight;
            sc.scrollTop = Math.min(pin, Math.max(0, max));
            if (max >= pin) pin = null;
        }
        if (pos >= full.length) finishTyping();
    }, TYPE_MS);
}

function render() {
    const thread = document.getElementById('dspThread');
    if (!thread) return;
    finishTyping(); // 진행 중이던 타자기는 즉시 전문 표시로 (재렌더가 전문을 그림)
    const empty = document.getElementById('dspEmpty');
    if (empty) empty.style.display = state.disputeMsgs.length || state.disputeSending ? 'none' : '';

    const bubbles = state.disputeMsgs.map(m =>
        m.role === 'user'
            ? html`<div class="dsp-bubble user">${mdLite(m.content)}</div>`
            : html`<div class="dsp-bubble assistant${m.error ? ' dsp-error' : ''}">${mdLite(m.content)}${renderRefs(m.refs)}</div>`
    );
    if (state.disputeSending) {
        bubbles.push(html`<div class="dsp-bubble assistant dsp-thinking">답변을 찾고 있어요… (자료 검토 중, 최대 30초)</div>`);
    }
    thread.innerHTML = html`${bubbles}`;

    const btn = document.getElementById('dspSendBtn');
    if (btn) btn.disabled = state.disputeSending;
    const sc = document.getElementById('dspScroll');
    if (sc) sc.scrollTop = sc.scrollHeight;
}

// FAB/닫기 버튼 — 패널 열고 닫기
export function toggleDisputeChat() {
    const panel = document.getElementById('dspPanel');
    if (!panel) return;
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
        const sc = document.getElementById('dspScroll');
        if (sc) sc.scrollTop = sc.scrollHeight;
        // 모바일은 키보드가 바로 떠서 첫 화면을 가리므로 데스크톱만 자동 포커스
        if (!window.matchMedia('(max-width: 640px)').matches) {
            const input = document.getElementById('dspInput');
            if (input) input.focus();
        }
    }
}

export async function sendDisputeMsg() {
    const input = document.getElementById('dspInput');
    const msg = (input.value || '').trim();
    if (!msg || state.disputeSending) return;

    // 이전 턴만 history로 (현재 질문은 message로 별도 전송, 오류 버블은 제외)
    const history = state.disputeMsgs.filter(m => !m.error).map(m => ({ role: m.role, content: m.content }));
    input.value = '';
    autoGrow();
    state.disputeMsgs.push({ role: 'user', content: msg });
    state.disputeSending = true;
    render();
    say('답변을 찾고 있어요.');

    let replied = false;
    const my = chatSeq;
    try {
        // 세션이 끊겼으면 currentUser 가 null 이다 — 그대로 두면 TypeError 가 화면까지 올라온다.
        // §4.11 무중단 원칙: 죽는 것보다 무슨 일인지 말해 주는 쪽.
        if (!auth.currentUser) throw new Error('로그인이 풀렸어요. 새로고침한 뒤 다시 물어봐 주세요.');
        const token = await withTimeout(auth.currentUser.getIdToken(), TOKEN_TIMEOUT_MS,
            '로그인 확인이 늦어요. 잠시 후 다시 물어봐 주세요.');
        const res = await fetchWithTimeout(FN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify({ message: msg, history }),
        }, CHAT_TIMEOUT_MS);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        if (my !== chatSeq) return;   // 그사이 새 상담 — 이전 답은 버린다(finally 도 건너뛴다)
        state.disputeMsgs.push({ role: 'assistant', content: data.reply, refs: data.refs || [] });
        replied = true;
    } catch (e) {
        if (my !== chatSeq) return;
        console.error('disputeChat 오류:', e);
        state.disputeMsgs.push({ role: 'assistant', error: true, content: '일시적인 오류로 답변을 받지 못했어요. 잠시 후 다시 시도해주세요.' });
    } finally {
        if (my === chatSeq) {   // 새 상담이 열렸으면 그쪽 화면·버튼을 건드리지 않는다
            state.disputeSending = false;
            render();
            if (replied) typeOutLast();
            say(state.disputeMsgs[state.disputeMsgs.length - 1]?.content || '');
        }
    }
}

// 화면 낭독기에 한 번 읽힌다(#dspLive) — 한 자씩 써지는 말풍선은 낭독기가 조각조각 읽어서 따로 둔다(10-19)
function say(text) {
    const live = document.getElementById('dspLive');
    if (live) live.textContent = text.replace(/[*#>`]/g, '');
}

export function askDisputeExample(el) {
    const input = document.getElementById('dspInput');
    if (!input) return;
    input.value = el.textContent.trim();
    sendDisputeMsg();
}

export function newDisputeChat() {
    if (!state.disputeMsgs.length) return;
    uiConfirm({ ok: '새 상담', msg: '새 상담을 시작할까요?<br><span class="modal-note">지금 대화는 지워져요.</span>' }, () => {
        chatSeq++;                       // 기다리던 이전 답은 이제 이 상담에 붙지 않는다
        state.disputeMsgs = [];
        state.disputeSending = false;    // 이전 질문을 기다리느라 잠긴 보내기 버튼을 푼다
        render();
        say('');
    });
}

// 입력창 높이 자동 조절 (최대 132px 후 스크롤)
function autoGrow() {
    const t = document.getElementById('dspInput');
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 132) + 'px';
}

// Enter=전송, Shift+Enter=줄바꿈. 한글 IME 조합 중 Enter(keyCode 229)는 무시
const _dspInput = document.getElementById('dspInput');
if (_dspInput) {
    _dspInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            sendDisputeMsg();
        }
    });
    _dspInput.addEventListener('input', autoGrow);
}
