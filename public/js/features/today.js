// ============================================
// 오늘 (간편 화면) — 기록(챗 입력→초안→저장) + 알림(오늘 챙길 일)
//   기록: 말하듯 입력 → Gemini 추출 → 초안 카드 확인 → 일지/민원 저장
//   알림: 미해결 민원·법정점검 D-day·결재 대기·어제 일지 — 전부 기존 컬렉션 읽기
//   저장 스키마는 기존 화면과 동일 (workLogs 날짜당 1문서 + 줄 append / complaints add)
// ============================================
import { state } from '../store.js';
import { aptCol } from '../api/firebase.js';
import { html, escHtml, uiConfirm, uiToast } from '../utils/dom.js';
import { getTodayStr } from '../utils/date.js';
import { setSubscription } from '../subscriptions.js';
import { geminiText } from '../api/gemini.js';

state.todayMsgs = [];        // {role:'user'|'ai', content}
state.todayDrafts = [];      // [{kind, summary, location, category, date}] — 한 입력이 여러 건일 수 있음
state.todayDraftRaw = '';    // 이 초안들을 만든 원문 (고치기용)
state.todayBusy = false;     // 추출 or 저장 중
state.todayComplaints = [];  // 미해결 민원
state.todaySafety = [];      // 미완료 점검
state.todayApprovalCount = 0;

// ── 날짜 유틸 ────────────────────────────────────
function pad2(n) { return String(n).padStart(2, '0'); }
function shiftDateStr(dateStr, delta) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + delta);
    return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}
function diffFromToday(dateStr) {
    const t = new Date(getTodayStr());
    const d = new Date(dateStr);
    return Math.round((d - t) / 86400000);
}
function dateLabel(dateStr) {
    const diff = diffFromToday(dateStr);
    const [, m, d] = dateStr.split('-').map(Number);
    const wd = '일월화수목금토'[new Date(dateStr).getDay()];
    const rel = diff === 0 ? '오늘' : diff === -1 ? '어제' : diff === -2 ? '그저께' : `${m}월 ${d}일`;
    return `${rel} (${m}/${d} ${wd})`;
}

// ── 기록: 챗 렌더 ────────────────────────────────
function renderThread() {
    const thread = document.getElementById('todayThread');
    if (!thread) return;
    const parts = state.todayMsgs.map(m =>
        m.role === 'user'
            ? html`<div class="tdy-b me">${m.content}</div>`
            : html`<div class="tdy-b ai">${m.content}</div>`
    );
    if (state.todayDrafts.length) {
        const n = state.todayDrafts.length;
        const items = state.todayDrafts.map((d, i) => html`<div class="tdy-item">
            ${n > 1 ? html`<button type="button" class="tdy-item-x" data-action="removeTodayDraftItem" data-idx="${i}" aria-label="이 항목 빼기">✕</button>` : ''}
            <table>
                <tr><th>날짜</th><td class="${diffFromToday(d.date) !== 0 ? 'tdy-date-past' : ''}">${dateLabel(d.date)}</td></tr>
                <tr><th>구분</th><td><span class="tdy-chip">${d.kind}${d.category ? ' · ' + d.category : ''}</span></td></tr>
                ${d.location ? html`<tr><th>위치</th><td>${d.location}</td></tr>` : ''}
                <tr><th>내용</th><td>${d.summary}</td></tr>
            </table>
        </div>`);
        // 여러 건이면 몇 건인지 알려 준다 — AI가 한 문장을 쪼갠 것이므로 사용자가 검토하고 저장
        const head = n > 1 ? `${n}건으로 나눴어요` : (state.todayDrafts[0].kind === '민원' ? '민원 접수 초안을 만들었어요' : '일지 초안을 만들었어요');
        parts.push(html`<div class="tdy-draft">
            <div class="tdy-draft-hd">${head}</div>
            ${items}
            <div class="tdy-draft-btns">
                <button type="button" class="tdy-save" data-action="saveTodayDraft">${n > 1 ? `${n}건 모두 저장` : '이대로 저장'}</button>
                <button type="button" class="tdy-fix" data-action="fixTodayDraft">고치기</button>
            </div>
        </div>`);
    }
    if (state.todayBusy) parts.push(html`<div class="tdy-b ai tdy-thinking">정리하는 중…</div>`);
    thread.innerHTML = html`${parts}`;

    const btn = document.getElementById('todaySendBtn');
    if (btn) btn.disabled = state.todayBusy;
    const sc = document.querySelector('.main-content');
    if (sc) sc.scrollTop = sc.scrollHeight;
}

// ── 기록: 추출 ───────────────────────────────────
// 한 번에 여러 건을 말할 수 있으므로 items 배열로 받는다 (누수 확인 + 주차등록 = 2건).
async function extractDraft(text) {
    const prompt = `당신은 건물 관리소장의 업무일지 비서다. 아래 입력을 분석해 JSON만 출력하라.
소장은 한 번에 여러 건을 말할 수 있다. 서로 다른 일이면 각각 나눠라(예: "옥상 누수 확인했고 203호 주차등록 해줬어" → 2건). 같은 일의 부연 설명이면 합쳐라.
{"items":[{"kind":"일지"|"민원","summary":"개조식 한 줄(존댓말 금지, ~함/~완료/~예정 꼴)","location":"장소·호수(없으면 빈문자열)","category":"누수/전기/배수/소방/승강기/주차/소음/청소/기타 중 하나","dateOffset":0,"dateISO":null}]}
규칙:
- 민원 = 입주민·세입자·상가가 불편이나 요구를 제기한 건. 소장이 스스로 한 작업은 일지.
- 각 건마다 날짜를 따로 판단: "어제"면 dateOffset -1, "그저께"면 -2, 그 외 오늘이면 0. "7월 10일"처럼 명시하면 dateISO에 "2026-07-10" 형식으로(없으면 null).
- summary에 날짜 표현("어제" 등)이나 위치(호수·장소)를 넣지 말 것 — 위치는 location 필드에만. summary는 무엇을 했는지 행동만 적어라.
- 애매하면 나누지 말고 한 건으로 둘 것(과하게 쪼개지 말 것).
입력: ${text}`;
    // 모델·키는 서버(functions/gemini.js)가 쥔다. maxOutputTokens는 서버 기본값(8192).
    const raw = await geminiText({ prompt, temperature: 0, json: true });
    const parsed = JSON.parse(raw);
    // 모델이 {items:[...]} / 배열 그대로 [...] / 단일 객체 {...} 중 무엇을 줘도 배열로 정규화
    const items = Array.isArray(parsed) ? parsed
        : Array.isArray(parsed?.items) ? parsed.items
        : parsed?.summary ? [parsed]
        : [];
    const valid = items.filter(x => x && typeof x.summary === 'string' && x.summary.trim());
    if (!valid.length) throw new Error('empty items');
    return valid;
}

// 추출 항목(dateOffset/dateISO 포함) → 저장용 draft(확정 date)로 정규화
function toDraft(x) {
    let date = getTodayStr();
    if (x.dateISO && /^\d{4}-\d{2}-\d{2}$/.test(x.dateISO) && diffFromToday(x.dateISO) <= 0) date = x.dateISO;
    else if (x.dateOffset === -1 || x.dateOffset === -2) date = shiftDateStr(date, x.dateOffset);
    return {
        kind: x.kind === '민원' ? '민원' : '일지',
        summary: String(x.summary).trim().slice(0, 300),
        location: String(x.location || '').trim().slice(0, 40),
        category: String(x.category || '').trim().slice(0, 12),
        date,
    };
}

export async function sendTodayMsg() {
    const input = document.getElementById('todayInput');
    const text = (input.value || '').trim();
    if (!text || state.todayBusy) return;
    input.value = '';
    autoGrow();
    state.todayMsgs.push({ role: 'user', content: text });
    state.todayDrafts = []; // 새 입력이 오면 이전 미저장 초안은 대체
    state.todayDraftRaw = text;
    state.todayBusy = true;
    renderThread();

    let items;
    try {
        items = await extractDraft(text);
    } catch (e) {
        // 추출 실패 → 원문 그대로 한 건 (무중단 강등: AI가 죽어도 기록은 남는다)
        console.warn('간편기록 추출 폴백:', String(e).slice(0, 120));
        items = [{ kind: '일지', summary: text, location: '', category: '', dateOffset: 0, dateISO: null }];
    }
    state.todayDrafts = items.map(toDraft);
    state.todayBusy = false;
    renderThread();
}

// AI가 과하게 쪼갠 경우 특정 항목만 제거 (여러 건일 때만 ✕ 노출)
export function removeTodayDraftItem(el) {
    const i = Number(el.dataset.idx);
    if (Number.isInteger(i)) state.todayDrafts.splice(i, 1);
    renderThread();
}

export function fixTodayDraft() {
    if (!state.todayDrafts.length) return;
    const input = document.getElementById('todayInput');
    if (input) { input.value = state.todayDraftRaw; autoGrow(); input.focus(); }
    state.todayDrafts = [];
    renderThread();
}

// ── 기록: 저장 ───────────────────────────────────
// 위치를 앞에 붙이되, summary 어디에든 위치가 이미 들어있으면 안 붙인다("옥상 … 옥상 …" 중복 방지).
// startsWith가 아니라 includes — AI가 문장 중간에 위치를 넣는 경우까지 잡는다.
const lineOf = (d) => (d.location && !d.summary.includes(d.location)) ? `${d.location} ${d.summary}` : d.summary;

async function addComplaint(d) {
    const sv = () => firebase.firestore.FieldValue.serverTimestamp();
    const content = lineOf(d);
    await aptCol('complaints').add({
        date: d.date, title: content.split('\n')[0].substring(0, 80), content,
        status: '처리중', memo: '', subjectType: 'tenant', subjectMain: '', subjectSub: '',
        tags: [], photos: [], createdAt: sv(), updatedAt: sv(),
    });
}

// 같은 날짜의 일지 여러 줄은 그 날짜 문서 하나에 모아서 한 번에 append (날짜당 1문서 유지 → 모아보기 통합)
async function appendLogLines(date, lines) {
    const sv = () => firebase.firestore.FieldValue.serverTimestamp();
    const joined = lines.join('\n');
    const snap = await aptCol('workLogs').where('date', '==', date).limit(1).get();
    if (snap.empty) {
        await aptCol('workLogs').add({ date, content: joined, workPhotos: [], tags: [], timestamp: sv() });
    } else {
        const prev = (snap.docs[0].data().content || '').trim();
        await snap.docs[0].ref.update({ content: prev ? prev + '\n' + joined : joined, timestamp: sv() });
    }
}

export async function saveTodayDraft() {
    const drafts = state.todayDrafts;
    if (!drafts.length || state.todayBusy) return;
    const doSave = async () => {
        state.todayBusy = true;
        renderThread();
        try {
            // 민원은 건별 add, 일지는 날짜별로 묶어 append
            const logsByDate = new Map();
            for (const d of drafts) {
                if (d.kind === '민원') await addComplaint(d);
                else (logsByDate.get(d.date) || logsByDate.set(d.date, []).get(d.date)).push(lineOf(d));
            }
            for (const [date, lines] of logsByDate) await appendLogLines(date, lines);

            const nComp = drafts.filter(d => d.kind === '민원').length;
            const nLog = drafts.length - nComp;
            const msg = [nLog && `일지 ${nLog}건`, nComp && `민원 ${nComp}건`].filter(Boolean).join(' · ');
            state.todayDrafts = [];
            state.todayMsgs.push({ role: 'ai', content: `${msg} 저장했어요.` });
            uiToast('저장되었습니다.');
        } catch (e) {
            console.error('간편기록 저장 오류:', e);
            state.todayMsgs.push({ role: 'ai', content: '저장에 실패했어요. 잠시 후 다시 시도해주세요.' });
        } finally {
            state.todayBusy = false;
            renderThread();
            renderTodayFeed();
        }
    };
    // 어느 한 건이라도 사흘 이상 과거면 확인 (오인식으로 과거 일지가 조용히 바뀌는 사고 방지)
    const oldest = drafts.reduce((a, d) => Math.min(a, diffFromToday(d.date)), 0);
    if (oldest < -2) uiConfirm('사흘 이상 지난 날짜가 포함되어 있어요. 그대로 저장할까요?', doSave);
    else doSave();
}

// 알림에서 민원 카드 탭 → 완료 처리 (확인창에 어느 민원인지 이름 표시 — 오조작 방지)
export function resolveTodayComplaint(el) {
    const id = el.dataset.id;
    const title = el.dataset.title || '이 민원';
    if (!id) return;
    // 제목은 사용자 입력이므로 반드시 escape — uiConfirm은 innerHTML로 넣는다(§3.1). <br>은 정적부라 유지
    uiConfirm(`"${escHtml(title)}"<br>이 민원을 완료 처리할까요?`, async () => {
        try {
            await aptCol('complaints').doc(id).update({
                status: '완료',
                updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            });
            uiToast('완료 처리했습니다.');
            // 목록 갱신은 complaints onSnapshot 구독이 자동 처리한다
        } catch (e) {
            console.error('민원 완료 처리 오류:', e);
            uiToast('처리에 실패했어요. 잠시 후 다시 시도해주세요.', 'error');
        }
    });
}

// ── 알림 피드 ────────────────────────────────────
export function initTodayListeners() {
    setSubscription('todayComplaints', aptCol('complaints').limit(200).onSnapshot(snap => {
        const items = [];
        snap.forEach(doc => {
            const c = doc.data();
            if (c.status !== '완료') items.push({ id: doc.id, title: c.title || (c.content || '').substring(0, 40), date: c.date || '', status: c.status || '신규', createdAt: c.createdAt });
        });
        items.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
        state.todayComplaints = items;
        renderTodayFeed();
    }, err => console.error('오늘화면 민원 오류:', err)));

    setSubscription('todaySafety', aptCol('legalCheckups').orderBy('date', 'asc').limit(50).onSnapshot(snap => {
        const items = [];
        snap.forEach(doc => {
            const s = doc.data();
            if (s.completed !== true) items.push({ name: s.name || '점검', date: s.date || '' });
        });
        state.todaySafety = items;
        renderTodayFeed();
    }, err => console.error('오늘화면 점검 오류:', err)));

    setSubscription('todayApprovals', aptCol('approvals').limit(200).onSnapshot(snap => {
        let n = 0;
        snap.forEach(doc => {
            const a = doc.data();
            if ((a.status || '대기') === '대기' && a.status !== '임시저장') n++;
        });
        state.todayApprovalCount = n;
        renderTodayFeed();
    }, err => console.error('오늘화면 결재 오류:', err)));
}

export function renderTodayFeed() {
    const feed = document.getElementById('todayFeed');
    if (!feed) return;

    const cards = [];
    let count = 0;

    // 1) 미해결 민원 (최근 3건) — 탭하면 완료 처리 (80%가 이미 해결하고 기록하는 패턴)
    for (const c of state.todayComplaints.slice(0, 3)) {
        count++;
        cards.push(html`<div class="tdy-card tdy-card-tap" data-action="resolveTodayComplaint" data-id="${c.id}" data-title="${c.title}">
            <div class="tdy-tag"><span class="tdy-dot urgent"></span>진행 중 민원 <span class="tdy-tap-hint">· 탭하면 완료</span></div>
            <div class="tdy-tt">${c.title}</div>
            <div class="tdy-ds">${c.date ? c.date + ' 접수' : '접수일 미지정'} · ${c.status}</div>
        </div>`);
    }
    if (state.todayComplaints.length > 3) {
        cards.push(html`<div class="tdy-more" data-action="changeTab" data-tab="tab2">미해결 민원 ${state.todayComplaints.length}건 전체 보기</div>`);
    }

    // 2) 법정 점검 — 다가오는 것 2건 + 기한 지난 것
    const overdue = state.todaySafety.filter(s => diffFromToday(s.date) < 0);
    const upcoming = state.todaySafety.filter(s => diffFromToday(s.date) >= 0).slice(0, 2);
    for (const s of overdue.slice(0, 2)) {
        count++;
        cards.push(html`<div class="tdy-card" data-action="changeTab" data-tab="tabSafety">
            <div class="tdy-tag"><span class="tdy-dot urgent"></span>법정 점검</div>
            <div class="tdy-tt"><span class="tdy-dday">기한 지남</span>${s.name}</div>
            <div class="tdy-ds">${s.date}</div>
        </div>`);
    }
    for (const s of upcoming) {
        const diff = diffFromToday(s.date);
        if (diff <= 30) count++;
        cards.push(html`<div class="tdy-card" data-action="changeTab" data-tab="tabSafety">
            <div class="tdy-tag"><span class="tdy-dot ${diff <= 7 ? 'urgent' : ''}"></span>법정 점검</div>
            <div class="tdy-tt"><span class="tdy-dday">D-${diff}</span>${s.name}</div>
            <div class="tdy-ds">${s.date}</div>
        </div>`);
    }

    // 3) 결재 대기
    if (state.todayApprovalCount > 0) {
        count++;
        cards.push(html`<div class="tdy-card" data-action="changeTab" data-tab="tab6">
            <div class="tdy-tag"><span class="tdy-dot"></span>결재 대기</div>
            <div class="tdy-tt">결재 기다리는 문서 ${state.todayApprovalCount}건</div>
            <div class="tdy-ds">전자결재함에서 확인하세요</div>
        </div>`);
    }

    // 4) 어제 일지 (logsData는 worklog 'logs' 구독이 채움 — 월 범위)
    const yesterday = shiftDateStr(getTodayStr(), -1);
    const ylog = (state.logsData || []).find(l => l.date === yesterday && (l.content || '').trim());
    if (ylog) {
        const n = ylog.content.trim().split('\n').filter(s => s.trim()).length;
        cards.push(html`<div class="tdy-card" data-action="changeTab" data-tab="tab3">
            <div class="tdy-tag"><span class="tdy-dot done"></span>완료</div>
            <div class="tdy-tt">어제 일지 저장 완료</div>
            <div class="tdy-ds">${yesterday} · 항목 ${n}건${(ylog.workPhotos || []).length ? ` · 사진 ${ylog.workPhotos.length}장` : ''}</div>
        </div>`);
    } else if ((state.logsData || []).length) {
        // ponytail: logsData는 worklog의 월 범위 구독이 채운다. 아직 비었으면(로그인 직후·매월 1일)
        //   '비어 있어요'가 오탐이라 카드 자체를 생략. 정확히 하려면 어제 날짜 단건 get 추가.
        cards.push(html`<div class="tdy-card tdy-quiet">
            <div class="tdy-tag"><span class="tdy-dot"></span>어제 일지</div>
            <div class="tdy-tt">아직 비어 있어요</div>
            <div class="tdy-ds">기록 탭에서 "어제 ..."라고 말하면 채워져요</div>
        </div>`);
    }

    if (!cards.length) cards.push(html`<div class="tdy-card tdy-quiet"><div class="tdy-tt">오늘은 챙길 일이 없어요</div></div>`);
    feed.innerHTML = html`${cards}`;

    const cnt = document.getElementById('todayFeedCount');
    if (cnt) cnt.textContent = count > 0 ? `${count}건` : '';
    const dot = document.getElementById('todayNoticeDot');
    if (dot) dot.style.display = count > 0 ? '' : 'none';
}

// ── 탭/진입 ──────────────────────────────────────
export function setTodayTab(el) {
    const pane = document.getElementById('tabToday');
    if (!pane) return;
    pane.dataset.ttab = el.dataset.ttab === 'notice' ? 'notice' : 'record';
    document.querySelectorAll('#tabToday .today-seg button').forEach(b =>
        b.classList.toggle('on', b.dataset.ttab === pane.dataset.ttab));
}

export function onTodayTabEnter() {
    renderTodayFeed();
    renderThread();
}

// ── 입력창 (Enter=전송, 한글 IME 조합 무시 — dispute.js와 동일 패턴) ──
function autoGrow() {
    const t = document.getElementById('todayInput');
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 132) + 'px';
}
const _todayInput = document.getElementById('todayInput');
if (_todayInput) {
    _todayInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            sendTodayMsg();
        }
    });
    _todayInput.addEventListener('input', autoGrow);
}
