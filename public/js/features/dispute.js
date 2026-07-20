// ============================================
// 분쟁 도우미 — 집합건물 분쟁 상담 챗
//   백엔드: Cloud Function disputeChat (functions/dispute.js, 운영 가이드 §4.11)
//   대화는 세션 메모리(state)에만 둔다 — 백엔드가 stateless라 저장/불러오기 없음.
//   ponytail: 영속·스트리밍은 후속 — aptCol('disputeChats') + onSnapshot이 자연스러운 경로
// ============================================
import { state } from '../store.js';
import { auth } from '../api/firebase.js';
import { html, mdLite, uiConfirm } from '../utils/dom.js';

const FN_URL = 'https://us-central1-buildingdaily-app.cloudfunctions.net/disputeChat';

state.disputeMsgs = [];       // {role:'user'|'assistant', content, refs?, error?}
state.disputeSending = false;

function renderRefs(refs) {
    if (!refs || !refs.length) return '';
    return html`<details class="dsp-refs"><summary>참고한 자료 ${refs.length}건</summary><ul>${refs.map(r =>
        html`<li>(${r.type}) ${r.source}${r.title ? ` — ${r.title}` : ''}</li>`)}</ul></details>`;
}

function render() {
    const thread = document.getElementById('dspThread');
    if (!thread) return;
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

    try {
        const token = await auth.currentUser.getIdToken();
        const res = await fetch(FN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify({ message: msg, history }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        state.disputeMsgs.push({ role: 'assistant', content: data.reply, refs: data.refs || [] });
    } catch (e) {
        console.error('disputeChat 오류:', e);
        state.disputeMsgs.push({ role: 'assistant', error: true, content: '일시적인 오류로 답변을 받지 못했어요. 잠시 후 다시 시도해주세요.' });
    } finally {
        state.disputeSending = false;
        render();
    }
}

export function askDisputeExample(el) {
    const input = document.getElementById('dspInput');
    if (!input) return;
    input.value = el.textContent.trim();
    sendDisputeMsg();
}

export function newDisputeChat() {
    if (!state.disputeMsgs.length) return;
    uiConfirm('지금 대화를 지우고 새로 시작할까요?', () => {
        state.disputeMsgs = [];
        render();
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
