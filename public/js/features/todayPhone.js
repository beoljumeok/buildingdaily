// ============================================
// 오늘 화면 · 휴대폰(≤640px) — 홈 → 적기 → 분류 확인 → 저장 완료, 아래에서 올라오는 창, 기기 임시저장.
// ★today.js 와 서로 부른다. 맨 바깥(파일이 읽히는 순간)에서는 저쪽 함수를 부르지 말 것 — 아직 준비되지 않았을 수 있다.
// ============================================
import { state } from '../store.js';
import { pendingInbox } from './workflow.js';
import { aptCol, auth, APT_ID } from '../api/firebase.js';
import { html, uiConfirm, uiToast } from '../utils/dom.js';
import { getTodayStr, dateKo } from '../utils/date.js';
import { commitComplaintStatus } from '../api/records.js';
import { refreshSiteSummary } from './summary.js';
import { newRejects } from './approvalStatus.js';
import { autoSaveToLocalStorage, clearLocalStorageDraft, readLocalStorageDraft, rememberDraftForm } from './drafts.js';
import { inspectionSaveNotice, inspChips, dayTitle, renderThread, sendTodayMsg, fixTodayDraft, autoGrow } from './today.js';
import { diffFromToday, dateLabel } from './todayParse.js';
import { findAnchor, svNow } from './todayStore.js';
import { switchSavedKind, editSavedItem, deleteSavedItem, toggleComplaintStatus, cancelTodayPending } from './todayEdit.js';
import { renderTodayFeed } from './todayFeed.js';
import { micRec, micBusy, renderMobileVoice, toggleTodayMic } from './todayMic.js';

// 휴대폰 화면 단계(home → write → review → done) — 아래 '휴대폰 화면' 절 참고. 맨 위에 두는 건
//   renderThread 가 어디서 먼저 불려도 이 값들이 이미 있게 하려고다.
let mScreen = 'home';
let mDeviceDraft = null;
let mDeviceSnapshot = null;
let mFrom = 0;        // '분류 확인'에 들어온 때의 todayMsgs 길이 — 그 뒤 메시지만 이 화면 몫이다
let mSheet = null;    // 아래에서 올라오는 창 { type:'draft', idx, kind } | { type:'saved', k }
let mUndo = null;     // 방금 뺀 초안 { idx, item, timer } — 4초 동안 되돌릴 수 있다
let mDone = null;     // '저장 완료' 문구 { title, sub }

// ══════════════════════════════════════════════════════════════════════
// 휴대폰 화면(≤640px) — 홈 → 적기 → 분류 확인 → 저장 완료 (시안 5a~5c · 2026-10-02)
// ══════════════════════════════════════════════════════════════════════
// ★저장·추출·자동 확정은 하나도 새로 만들지 않는다. 위의 state 와 함수(sendTodayMsg · saveTodayDraft ·
//   fixTodayDraft · 저장한 줄 고치기·지우기 …)를 그대로 부르고, 화면만 넷으로 나눈다.
//   데스크톱은 .tdm-* 를 CSS 로 숨기므로 data-mscreen 이 바뀌어도 아무 일이 없다.
// ★화면은 둘이 정한다: 사람이 옮긴 곳(mScreen)과 상태(renderMobile 맨 위) —
//   ①수정 대기(todayPending)면 적기 ②분류 확인 중 저장이 끝나면 완료.
// ★시안에서 뺀 것: 건물 ▾·종(기능 없음) · 하위 분류 칩(실제 분류는 16가지라 칩으로는 화면을 덮는다 —
//   분류는 줄 아래 회색 글자로만 보여 준다) · 질문 답 칸(답을 본문 끝에 붙이는 건 새 규칙이라 내용 칸을
//   고치게 둔다 — 데스크톱과 같다).
const isPhone = () => window.matchMedia('(max-width: 640px)').matches;

export function readMobileTodayDraft() {
    return isPhone() ? mDeviceDraft : null;
}

function rememberMobileInput(input) {
    if (!isPhone() || state.todayPending || input.readOnly || !auth.currentUser?.uid || !APT_ID || state.currentUserRole !== 'manager') return;
    if (!input.value.trim()) {
        if (mDeviceDraft) finishMobileDraft(mDeviceSnapshot);
        return;
    }
    mDeviceDraft = {
        id: mDeviceDraft?.id || aptCol('records').doc().id,
        text: input.value,
        voice: document.getElementById('tabToday')?.dataset.mvoice === 'review',
        attempt: mDeviceDraft?.attempt,
    };
    mDeviceSnapshot = autoSaveToLocalStorage('today') || mDeviceSnapshot;
}

function restoreMobileDraft() {
    const input = document.getElementById('todayInput');
    if (!isPhone() || !input || input.value || mDeviceDraft || state.todayBusy || state.todayPending || state.todayDrafts.length) return;
    const saved = readLocalStorageDraft('today');
    if (typeof saved?.data.text !== 'string' || !saved.data.text.trim()) return;
    const a = saved.data.attempt;
    const id = typeof saved.data.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(saved.data.id) ? saved.data.id : undefined;
    const attempt = id && a?.id === id && /^\d{4}-\d{2}-\d{2}$/.test(a.date) && typeof a.text === 'string' ? a : undefined;
    mDeviceDraft = { id, text: saved.data.text, voice: saved.data.voice === true, attempt };
    mDeviceSnapshot = saved;
    input.value = mDeviceDraft.text;
    renderMobileVoice(mDeviceDraft.voice ? 'review' : '');
    autoGrow();
    rememberDraftForm('today');
    const hint = document.getElementById('tdmDraftStatus');
    if (hint) { hint.textContent = '이 기기에 임시저장됨'; hint.style.display = ''; }
}

function beginMobileDraftAttempt(input, text) {
    const uid = auth.currentUser?.uid;
    if ((!isPhone() && !mDeviceDraft?.attempt) || !uid || !APT_ID || state.currentUserRole !== 'manager') return null;
    const previous = mDeviceDraft?.attempt;
    const attempt = previous || { id: mDeviceDraft?.id || aptCol('records').doc().id, date: getTodayStr(), text };
    mDeviceDraft = { id: attempt.id, text: input.value, voice: document.getElementById('tabToday')?.dataset.mvoice === 'review', attempt };
    const snapshot = autoSaveToLocalStorage('today', true);
    if (!snapshot && !previous) {
        mDeviceDraft = null;
        mDeviceSnapshot = null;
        return null;  // 브라우저 기기 저장소가 막혀도 기존 원문 저장은 가능하다.
    }
    mDeviceSnapshot = snapshot || mDeviceSnapshot;
    return { draft: mDeviceDraft, attempt: { ...attempt, retry: !!previous }, snapshot: mDeviceSnapshot, uid, aptId: APT_ID };
}

function finishMobileDraft(snapshot) {
    mDeviceDraft = null;
    mDeviceSnapshot = null;
    if (snapshot) clearLocalStorageDraft('today', snapshot);
}

function resumeMobileDraftAttempt(input, submission, message, alreadyStored) {
    state.todayBusy = false;
    state.todayMsgs = state.todayMsgs.filter(item => item !== message);
    const { draft, attempt, snapshot } = submission;
    if (alreadyStored && draft.text.trim() === attempt.text) {
        finishMobileDraft(snapshot);
        setMScreen('home');
        renderThread();
        uiToast('이미 서버에 남은 글이에요. 오늘 적기의 기록을 확인해 주세요.', 'info', 5000);
        return;
    }
    input.value = draft.text;
    renderMobileVoice(draft.voice ? 'review' : '');
    autoGrow();
    setMScreen('write');
    renderThread();
    if (!alreadyStored) {
        uiToast('원문 저장을 확인하지 못했어요. 글은 남아 있으니 다시 눌러 주세요.', 'info', 5000);
        return;
    }
    uiConfirm({ ok: '새 기록으로 정리', msg: '앞서 보낸 글이 이미 서버에 남아 있어요. 이어 쓴 글을 새 기록으로 정리할까요?' }, () => {
        if (mDeviceDraft?.attempt !== draft.attempt || input.value !== draft.text) return;
        mDeviceDraft.id = undefined;
        mDeviceDraft.attempt = undefined;
        sendTodayMsg();
    });
}
// 일지·민원 줄 앞 아이콘 상자는 뺐다(2026-10-02) — 구분은 묶음 제목('일지 2')·회색 줄 첫 낱말이 말한다
const tdmChev = html.raw('<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>');

function setMScreen(s) {
    mScreen = s;
    if (s === 'review') mFrom = state.todayMsgs.length;
    if (s !== 'review') clearUndo();
    closeTodaySheet();
    // 홈에서 내려가 있던 스크롤이 전체 화면 단계로 따라오지 않게(데스크톱에선 건드리지 않는다)
    if (isPhone()) { const mc = document.querySelector('.main-content'); if (mc) mc.scrollTop = 0; }
    renderMobile();
}
// onTodayTabEnter 가 부른다 — mScreen 은 이 파일에서만 바꿀 수 있다.
function settleMScreen() {
    // 휴대폰: 다녀오면 '저장 완료'·빈 '분류 확인'에 머물지 않고 홈으로(초안이나 진행 중인 일이 있으면 그대로 둔다)
    if (mScreen === 'done' || (mScreen === 'review' && !state.todayDrafts.length && !state.todayInspection && !state.todayBusy)) mScreen = 'home';
}
// _sendTodayMsg 가 처리를 시작하는 자리(사진만 · 수정 대기 · 새 입력)에서 부른다 —
// 결과(초안·안내·저장)는 '분류 확인'에 뜬다. 데스크톱은 대화 줄이 그 일을 하므로 그대로 둔다.
function mobileSent() { if (isPhone()) setMScreen('review'); }
function clearUndo() { if (mUndo) clearTimeout(mUndo.timer); mUndo = null; }

let mHeroSlide = 0;
export function setTodayHeroSlide(el) {
    const idx = Number(el?.dataset?.slide);
    mHeroSlide = idx === 1 ? 1 : 0;
    renderMobile();
}
function bindHeroSwipe(pane) {
    const hero = pane.querySelector('.tdm-c-hero');
    if (!hero || hero.dataset.swipeBound) return;
    hero.dataset.swipeBound = '1';
    let startX = null, startY = null;
    hero.addEventListener('touchstart', (e) => { startX = e.touches?.[0]?.clientX ?? null; startY = e.touches?.[0]?.clientY ?? null; }, { passive: true });
    hero.addEventListener('touchend', (e) => {
        if (startX == null) return;
        const dx = (e.changedTouches?.[0]?.clientX ?? startX) - startX;
        const dy = (e.changedTouches?.[0]?.clientY ?? startY) - startY;
        startX = startY = null;
        // 두 번째 장·점 단추는 ui-v2 현장에만 보인다 — 다른 현장에서 넘기면 적기 카드가 사라지고 돌아올 길이 없다
        if (!document.body.classList.contains('ui-v2')) return;
        // 세로 스크롤 중 옆으로 흘러도 넘기지 않는다 — 가로가 세로보다 확실히 클 때만
        if (Math.abs(dx) < 40 || Math.abs(dx) <= Math.abs(dy)) return;
        mHeroSlide = dx < 0 ? 1 : 0;
        renderMobile();
    }, { passive: true });
}

// 홈 1·2페이지 헤더·요약·시트·배지 동기화 (mScreen 상태머신·초안 상태에 영향 없음)
function syncMobileHeroHeader() {
    const pane = document.getElementById('tabToday');
    if (!pane) return;
    pane.dataset.cslide = String(mHeroSlide);
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('tdmSite', (document.getElementById('sbLogoSub')?.textContent || '').trim());
    const day = dayTitle();
    pane.querySelectorAll('[data-tdm-date]').forEach(el => { el.textContent = day; });
    bindHeroSwipe(pane);
    const hero = pane.querySelector('.tdm-c-hero');
    if (hero) {
        hero.dataset.cslide = String(mHeroSlide);
        hero.querySelectorAll('.tdm-c-slide').forEach((s) => { s.hidden = Number(s.dataset.slide) !== mHeroSlide; });
        hero.querySelectorAll('.tdm-c-dot').forEach((d) => {
            const on = Number(d.dataset.slide) === mHeroSlide;
            d.classList.toggle('on', on);
            d.setAttribute('aria-selected', on ? 'true' : 'false');
        });
    }
    const hasHq = !!state.hqLinked;
    const hqPending = hasHq ? pendingInbox() : [];
    const apprList = state.todayApprovals || [];
    const apprCnt = apprList.length || state.todayApprovalCount || 0;
    const safetyOverList = (state.todaySafety || []).filter((s) => diffFromToday(s.date) < 0);
    const hqUrgent = hqPending.filter((m) => m.urgent || (m.preview && m.kind === 'task' && m.due && m.receipts?.[APT_ID]?.status !== 'done' && m.due < getTodayStr())).length;
    const rejects = newRejects(state.todayRejects);   // 안 열어 본 반려(approvalStatus.js)
    const urgentTotal = hqUrgent + safetyOverList.length + rejects.length;
    const urgentEl = document.getElementById('tdmCUrgent');
    if (urgentEl) {
        urgentEl.textContent = urgentTotal > 0 ? String(urgentTotal) : '';
        urgentEl.hidden = urgentTotal <= 0;
    }

    const kickerEl = pane.querySelector('.tdm-c2-kicker');
    if (kickerEl) kickerEl.textContent = hasHq ? '본사 지시 · 결재·점검' : '결재 · 법정점검';
    const c2Parts = [];
    if (hasHq && state.hqInboxError) c2Parts.push('본사 알림 확인 못 함');   // 못 본 것이지 없는 게 아니다
    if (hqPending.length) c2Parts.push(`본사 지시 ${hqPending.length}건`);
    if (rejects.length) c2Parts.push(`반려 ${rejects.length}건`);
    if (apprCnt) c2Parts.push(`결재 대기 ${apprCnt}건`);
    const hasAnyCare = c2Parts.length > 0 || safetyOverList.length > 0;
    set('tdmC2Title', c2Parts.length ? c2Parts.join(' · ') : safetyOverList.length ? `기한 지난 점검 ${safetyOverList.length}건` : '챙길 일이 없어요');
    set('tdmC2Sub', hasAnyCare
        ? (safetyOverList.length ? `기한 지난 점검 ${safetyOverList.length}건을 포함해 바로 확인하세요` : '결재·본사 지시 상세로 바로 이동할 수 있어요')
        : '새 지시나 결재가 올라오면 여기에 모여요');
    const c2Btn = document.getElementById('tdmC2SecondaryBtn');
    if (c2Btn) {
        if (hasHq) {
            c2Btn.textContent = '본사 지시';
            c2Btn.dataset.action = 'workflowAction';
            c2Btn.dataset.op = 'messages';
            delete c2Btn.dataset.tab;
        } else {
            c2Btn.textContent = '문서·결재';
            c2Btn.dataset.action = 'changeTab';
            c2Btn.dataset.tab = 'tab6';
            delete c2Btn.dataset.op;
        }
    }

    const typed = (document.getElementById('todayInput')?.value || '').trim();
    const recs = state.todayRecent.filter(a => !a.deleted);
    const isV2Phone = isPhone() && document.body.classList.contains('ui-v2');
    set('tdmStartTitle', isV2Phone ? '오늘 한 일' : (recs.length || typed ? '오늘 한 일 적기' : '아직 오늘 기록이 없어요'));
    set('tdmCHeadline', typed ? '이어서 남겨보세요' : recs.length ? `오늘 ${recs.length}건 남겼어요` : '말로 편하게 남겨보세요');
    const previewEl = document.getElementById('tdmCPreview');
    if (previewEl) {
        const latest = !typed && recs.length ? recs[0].line : '';
        previewEl.textContent = latest;
        previewEl.hidden = !latest;
    }
    set('tdmPillTextLabel', typed && mDeviceSnapshot ? '이어서 쓰기' : '글로 적기');
    const savedTtl = pane.querySelector('.tdm-saved-ttl');
    if (savedTtl) savedTtl.textContent = isV2Phone ? '오늘 남긴 기록' : '오늘 적은 기록';
    renderV3HomeSheets({ hasHq, hqPending, apprList, apprCnt, safetyOverList, rejects });
}

function normCompStatus(s) {
    if (s === '완료') return '완료';
    if (s === '처리중' || s === '진행중') return '처리중';
    return '신규';
}
function compStatusLabel(s) {
    return { '신규': '접수', '처리중': '처리 중', '완료': '완료' }[normCompStatus(s)];
}

function renderV3HomeSheets({ hasHq, hqPending, apprList, apprCnt, safetyOverList, rejects }) {
    const p1 = document.getElementById('tdmV3P1');
    const p2 = document.getElementById('tdmV3P2');
    if (!p1 || !p2) return;

    const openIds = new Set(state.todayPendingRecIds);
    const unsorted = (state.todayUnsorted || []).filter(r => !openIds.has(r.id));
    const unsortedBlock = unsorted.length ? html`<div class="tdm-v3-block">
        <div class="tdm-v3-head"><h2>정리 안 된 기록 <span class="tdm-v3-cnt">${unsorted.length}</span></h2></div>
        ${unsorted.slice(0, 3).map(r => {
            const why = r.aiStatus === 'failed' ? '정리 실패' : r.aiStatus !== 'pending' ? '분류 안 됨' : r.source === 'kakao' ? '카톡 · 정리 전' : '정리 중단';
            return html`<div class="tdm-v3-unsorted">
                <div class="tdm-v3-txt">
                    <div class="tdm-v3-t">${r.text}</div>
                    <div class="tdm-v3-m">${[r.date ? dateKo(r.date) : '', why].filter(Boolean).join(' · ')}</div>
                </div>
                <button type="button" class="tdm-v3-qbtn blue" data-action="keepUnsortedRecord" data-id="${r.id}">일지로</button>
                <button type="button" class="tdm-v3-qbtn" data-action="dropUnsortedRecord" data-id="${r.id}">지우기</button>
            </div>`;
        })}
    </div><div class="tdm-v3-slab"></div>` : '';

    const comps = state.todayComplaints || [];
    const compBlock = html`<div class="tdm-v3-block">
        <div class="tdm-v3-head">
            <h2>처리 중인 민원${comps.length ? html` <span class="tdm-v3-cnt">${comps.length}</span>` : ''}</h2>
            <button type="button" class="tdm-v3-more" data-action="changeTab" data-tab="tab2">전체 ›</button>
        </div>
        ${comps.length
            ? comps.slice(0, 5).map(c => {
                const sub = [c.subjectMain, c.date ? `${dateKo(c.date)} 접수` : '접수일 미지정', c.memo ? c.memo.slice(0, 24) : compStatusLabel(c.status)].filter(Boolean).join(' · ');
                return html`<button type="button" class="tdm-v3-row" data-action="openComplaintSheet" data-id="${c.id}">
                    <span class="tdm-v3-txt">
                        <span class="tdm-v3-t">${c.title}</span>
                        <span class="tdm-v3-m">${sub}</span>
                    </span>
                    <span class="tdm-v3-go" aria-hidden="true">›</span>
                </button>`;
            })
            : html`<div class="tdm-v3-empty">처리 중인 민원이 없어요</div>`}
    </div>`;
    p1.innerHTML = html`${unsortedBlock}${compBlock}`;

    const hqAll = hasHq ? (hqPending.length ? hqPending : (state.hqInbox || [])) : [];
    const totalCare = apprCnt + rejects.length + hqPending.length + safetyOverList.length;
    if (totalCare === 0 && !hqAll.length && !(hasHq && state.hqInboxError)) {
        p2.innerHTML = html`<div class="tdm-v3-block"><div class="tdm-v3-empty tdm-v3-zero">지금 챙길 일이 없어요</div></div>`;
        p2.hidden = false;
        return;
    }

    const kindOf = a => {
        const isExpense = !!(a.rawData && a.rawData.expTitle) || a.type === 'expense';
        const isNotice = a.type === 'notice' || !!(a.rawData && a.rawData.type === 'notice');
        return isExpense ? '지출품의' : isNotice ? '공고' : '공문 기안';
    };
    const apprRows = apprList.slice(0, 3).map(a => {
        const kindLabel = kindOf(a);
        const stText = a._statusText || '결재 대기중';
        const amt = Number(a.rawData?.expAmount);
        const hasAmt = Number.isFinite(amt) && amt > 0;
        return html`<button type="button" class="tdm-v3-row" data-action="changeTab" data-tab="tab6">
            <span class="tdm-v3-txt">
                <span class="tdm-v3-kicker">${kindLabel} · ${stText}</span>
                <span class="tdm-v3-t">${a.title || '(제목 없음)'}</span>
                <span class="tdm-v3-m">${a.date ? `기안 ${dateKo(a.date)}` : ''}</span>
            </span>
            ${hasAmt
                ? html`<span class="tdm-v3-amt">${amt.toLocaleString('ko-KR')}원</span>`
                : html`<span class="tdm-v3-qbtn">열기</span>`}
        </button>`;
    });

    const apprBlock = html`<div class="tdm-v3-block">
        <div class="tdm-v3-head">
            <h2>결재 진행 중${apprCnt ? html` <span class="tdm-v3-cnt">${apprCnt}</span>` : ''}</h2>
            <button type="button" class="tdm-v3-more" data-action="changeTab" data-tab="tab6">결재함 ›</button>
        </div>
        ${apprRows.length
            ? apprRows
            : apprCnt > 0
                ? html`<button type="button" class="tdm-v3-row" data-action="changeTab" data-tab="tab6"><span class="tdm-v3-txt"><span class="tdm-v3-t">결재 대기 문서 ${apprCnt}건</span><span class="tdm-v3-m">결재함에서 확인하세요</span></span><span class="tdm-v3-go" aria-hidden="true">›</span></button>`
                : html`<div class="tdm-v3-empty">진행 중인 결재가 없어요</div>`}
    </div>`;

    const hqStatusLabel = (m) => {
        const r = m.receipts?.[APT_ID];
        const isLate = !!(m.preview && m.kind === 'task' && m.due && r && r.status !== 'done' && m.due < getTodayStr());
        const isUrgent = !!(m.urgent || isLate);
        const isUnread = !r?.readAt || (m.kind === 'task' && r?.status !== 'done');
        const dotCls = isUrgent ? 'urgent' : isUnread ? 'active' : 'done';
        const kindTxt = m.kind === 'task' ? '업무지시' : m.kind === 'standard' ? '회사 기준' : '공지';
        const stTxt = isLate ? '기한 지남' : !r?.readAt ? '미확인' : m.kind !== 'task' ? '확인함' : r.status === 'done' ? '완료' : r.status === 'progress' ? '진행중' : '처리 전';
        const meta = [m.due ? `기한 ${dateKo(m.due)}` : (m.createdAt ? dateKo(String(m.createdAt).slice(0, 10)) : '')].filter(Boolean).join(' · ');
        return { dotCls, headTxt: `${kindTxt} · ${stTxt}`, meta, isDone: !isUnread && !isUrgent };
    };

    const hqBlock = hasHq ? html`<div class="tdm-v3-slab"></div><div class="tdm-v3-block">
        <div class="tdm-v3-head">
            <h2>본사 공지·지시${hqPending.length ? html` <span class="tdm-v3-cnt">${hqPending.length}</span>` : ''}</h2>
            <button type="button" class="tdm-v3-more" data-action="workflowAction" data-op="messages">모두 보기 ›</button>
        </div>
        ${hqAll.length
            ? hqAll.slice(0, 3).map(m => {
                const { dotCls, headTxt, meta, isDone } = hqStatusLabel(m);
                return html`<button type="button" class="tdm-v3-row tdm-v3-hq${isDone ? ' is-done' : ''}" data-action="workflowAction" data-op="detail" data-id="${m.id}">
                    <span class="tdm-v3-dot ${dotCls}" aria-hidden="true"></span>
                    <span class="tdm-v3-txt">
                        <span class="tdm-v3-kicker ${dotCls}">${headTxt}</span>
                        <span class="tdm-v3-t">${m.title}</span>
                        ${meta ? html`<span class="tdm-v3-m">${meta}</span>` : ''}
                    </span>
                </button>`;
            })
            : html`<div class="tdm-v3-empty">${state.hqInboxError ? '본사 알림을 불러오지 못했어요. ‘모두 보기’를 눌러 다시 확인해 주세요' : '새 본사 공지·지시가 없어요'}</div>`}
    </div>` : '';

    const safetyBlock = safetyOverList.length ? html`<div class="tdm-v3-slab"></div><div class="tdm-v3-block">
        <div class="tdm-v3-head">
            <h2>기한 지난 점검 <span class="tdm-v3-cnt urgent">${safetyOverList.length}</span></h2>
            <button type="button" class="tdm-v3-more" data-action="changeTab" data-tab="tabSafety">법정점검 ›</button>
        </div>
        ${safetyOverList.slice(0, 3).map(s => html`<button type="button" class="tdm-v3-row" data-action="workflowAction" data-op="evidence" data-id="${s.id}">
            <span class="tdm-v3-txt">
                <span class="tdm-v3-kicker urgent">기한 지남</span>
                <span class="tdm-v3-t">${s.name}</span>
                <span class="tdm-v3-m">기한 ${dateKo(s.date)}</span>
            </span>
            <span class="tdm-v3-go" aria-hidden="true">›</span>
        </button>`)}
    </div>` : '';

    const rejectBlock = rejects.length ? html`<div class="tdm-v3-block">
        <div class="tdm-v3-head"><h2>반려된 문서 <span class="tdm-v3-cnt urgent">${rejects.length}</span></h2></div>
        ${rejects.map(a => html`<button type="button" class="tdm-v3-row" data-action="changeTab" data-tab="tab6" data-approval-tab="rejected" data-open-id="${a.id}">
            <span class="tdm-v3-txt">
                <span class="tdm-v3-t">${a.title || '(제목 없음)'}</span>
                <span class="tdm-v3-m">${[kindOf(a), a.date ? `기안 ${dateKo(a.date)}` : ''].filter(Boolean).join(' · ')}</span>
            </span>
            <span class="tdm-v3-go" aria-hidden="true">›</span>
        </button>`)}
    </div><div class="tdm-v3-slab"></div>` : '';

    p2.innerHTML = html`${rejectBlock}${apprBlock}${hqBlock}${safetyBlock}`;
    p2.hidden = false;
}

function renderMobile() {
    const pane = document.getElementById('tabToday');
    const body = document.getElementById('tdmReviewBody');
    if (!pane || !body) return;   // 이 화면이 없는 곳(검사 하네스)에선 아무것도 안 한다
    if (state.todayPending) mScreen = 'write';
    else if (mScreen === 'review' && !state.todayBusy && !state.todayDrafts.length && !state.todayInspection) {
        const saved = state.todayMsgs.slice(mFrom).filter(m => m.role === 'saved').pop();
        if (saved) {
            const c = saved.counts || {};
            const n = (c.log || 0) + (c.comp || 0);
            mDone = { title: n ? `${n}건 저장했어요` : c.inspection ? '시설물 점검을 저장했어요' : '저장했어요',
                      sub: [c.log && `일지 ${c.log}건`, c.comp && `민원 ${c.comp}건`, c.photo && `사진 ${c.photo}장`].filter(Boolean).join(' · '),
                      keys: saved.keys };
            mScreen = 'done';
        }
    }
    if (isPhone() && mScreen === 'home' && state.todayInspection && inspectionSaveNotice) {
        mScreen = 'review';
        mFrom = state.todayMsgs.length;
    }
    pane.dataset.mscreen = mScreen;
    // 창이 가리키던 것이 사라졌으면(다른 경로로 저장·삭제) 창도 닫는다
    if (mSheet && (mSheet.type === 'draft' ? !state.todayDrafts[mSheet.idx]
        : mSheet.type === 'complaint' ? !(state.todayComplaints || []).some(c => c.id === mSheet.id)
        : !findAnchor(mSheet.k) || findAnchor(mSheet.k).deleted)) closeTodaySheet();

    // ── 홈 ──
    syncMobileHeroHeader();
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    const typed = (document.getElementById('todayInput')?.value || '').trim();
    const resume = document.getElementById('tdmResume');
    if (resume) { resume.textContent = typed; resume.hidden = !typed; }
    const recs = state.todayRecent.filter(a => !a.deleted);
    set('tdmSavedCount', recs.length ? String(recs.length) : '');
    const list = document.getElementById('tdmSavedList');
    if (list) list.innerHTML = recs.length
        ? mobileSavedRows(recs)
        : html`<div class="tdm-empty">아직 적은 기록이 없어요</div>`;

    // ── 적기 — 수정 대기면 무엇을 고치는지 위에 붙인다 ──
    const hint = document.getElementById('tdmWriteHint');
    if (hint) hint.innerHTML = state.todayPending
        ? html`<div class="tdm-pend"><div class="tdm-pend-t">이 기록을 고치는 중이에요</div>
            <div class="tdm-pend-l">${state.todayPending.line}</div>
            <div class="tdm-pend-h">아래 칸을 고친 뒤 [다 적었어요]를 누르면 바뀌어요.</div>
            <button type="button" class="tdm-link" data-action="cancelTodayPending">고치지 않기</button></div>`
        : html`<span class="tdm-typing-label">한꺼번에 적으면 업무일지와 민원으로 나뉘어요.</span><span class="tdm-transcript-label">받아쓴 내용 중 틀린 곳을 고쳐 주세요.</span>`;

    if (mScreen === 'review') renderMReview(body);
    if (mScreen === 'done') {
        set('tdmDoneTitle', mDone?.title || '');
        set('tdmDoneSub', mDone?.sub || '');
        const records = (mDone?.keys || []).map(findAnchor).filter(a => a && !a.deleted);
        const doneRecords = document.getElementById('tdmDoneRecords');
        const doneList = document.getElementById('tdmDoneList');
        if (doneRecords && doneList) {
            doneRecords.hidden = !records.length;
            doneList.innerHTML = mobileSavedRows(records);
        }
    }
    syncBackKey();
}

// ★휴대폰 '뒤로'(안드로이드 뒤로 단추·뒤로 밀기). 적기·확인·완료·아래 창은 다른 페이지처럼 보여 뒤로를
//   누르기 쉬운데, 그대로 두면 브라우저가 앱을 떠나 입력칸의 글과 저장 전 초안이 같이 사라진다.
//   그래서 홈을 벗어나 있는 동안 기록 한 칸을 넣어 두고, 뒤로가 오면 앱 안에서 한 단계만 돌아간다.
// ponytail: 홈으로 돌아올 때 그 칸을 지우지(history.back) 않는다 — 비동기라 곧이어 넣는 칸을 대신 지우는
//   경합이 생긴다. 남은 칸은 메뉴 이동에 쓰거나, 홈에서 뒤로 한 번 누르면 지나간다.
function syncBackKey() {
    if (!isPhone() || !document.querySelector('#tabToday.active')?.getClientRects().length || (mScreen === 'home' && !mSheet)) return;
    if (!history.state?.tdm) history.pushState({ ...history.state, tdm: 1 }, '');
}
window.addEventListener('popstate', () => {
    if (!isPhone() || !document.querySelector('#tabToday.active')?.getClientRects().length || (mScreen === 'home' && !mSheet)) return;
    if (mSheet) closeTodaySheet();
    else if (mScreen === 'write') closeTodayWrite();
    else if (mScreen === 'review') todayReviewBack();   // 처리 중이면 그냥 돌아간다 — 아래에서 칸을 다시 넣는다
    else todayDoneOk();
    syncBackKey();
});
// 고치기 창을 연 채 앱을 떠나면(카톡으로 넘어가기 등) 쓰던 것부터 초안에 반영한다 — 데스크톱 autoCommitPending 의
// commitTodayDraftItem 과 같은 자리. ★main.js 의 visibilitychange(자동 확정)보다 **먼저** 돈다:
//   today.js 가 main.js 보다 먼저 평가되어 이 리스너가 먼저 걸린다. autoCommitPending 안에 넣지 않은 건
//   그 함수를 잘라 돌리는 검사(check-delete-complaint-sync)가 이 절의 상태를 모르기 때문이다.
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && mSheet && mSheet.type === 'draft') sheetDraftSave();
});

// 저장한 줄 아래 회색 한 줄 — 오늘이 아닌 날짜로 들어간 것은 날짜부터 말한다(오인식을 잡는 신호)
function savedMeta(a) {
    return [a.date && a.date !== getTodayStr() ? dateLabel(a.date) : '', a.kind, a.category,
        a.kind === '민원' ? (a.status === '완료' ? '완료' : '접수') : '', a.at].filter(Boolean).join(' · ');
}

function mobileSavedRows(records) {
    return html`${records.map(a => html`<button type="button" class="tdm-row" data-action="openSavedSheet" data-k="${a.k}">
        <span class="tdm-row-txt"><span class="tdm-row-t">${a.line}</span><span class="tdm-row-m">${savedMeta(a)}</span></span>
        <span class="tdm-chev">${tdmChev}</span></button>`)}`;
}

function renderMReview(body) {
    const drafts = state.todayDrafts;
    const busy = state.todayBusy;
    const mine = state.todayMsgs.slice(mFrom);
    const srcOpen = !!body.querySelector('details.tdm-src[open]');   // 다시 그려도 펼쳐 둔 '내가 적은 말'은 그대로
    const parts = [];
    if (busy && !drafts.length) {
        const progress = state.todayBusyMsg;
        const label = progress === '저장하는 중' ? '저장하는 중이에요'
            : progress === '원문을 저장하는 중' ? '원문을 저장하고 있어요'
            : /사진/.test(progress || '') ? '사진을 올리고 있어요' : '정리하고 있어요';
        parts.push(html`<div class="tdm-card tdm-wait" role="status">
            <div class="tdm-big">${label}</div>
            <div class="tdm-sub">잠시만 기다려 주세요</div>
            <span class="tdm-skel"></span><span class="tdm-skel" style="width:80%"></span><span class="tdm-skel" style="width:60%"></span></div>`);
    }
    // 이번 입력에 대한 안내(고쳤어요 · 찾지 못했어요 · 일부만 저장 …) — 대화 줄의 회색 말풍선 자리
    for (const m of mine) if (m.role === 'ai') parts.push(html`<div class="tdm-card tdm-note">${m.content}</div>`);
    const choose = state.todayChoose && mine.find(m => m.role === 'choose' && !m.done);
    if (choose) {
        parts.push(html`<div class="tdm-card"><div class="tdm-card-hd">어느 것을 말씀하시는 거예요?</div>
            ${choose.keys.map(k => findAnchor(k)).filter(a => a && !a.deleted).map(a => html`<button type="button" class="tdm-row" data-action="chooseTodayTarget" data-k="${a.k}">
                <span class="tdm-row-txt"><span class="tdm-row-t">${a.line}</span><span class="tdm-row-m">${savedMeta(a)}</span></span></button>`)}</div>`);
    }
    if (drafts.length) {
        const n = drafts.length;
        parts.push(html`<div class="tdm-review-intro">
            <div class="tdm-sub">그냥 나가셔도 자동 저장돼요 · 항목을 누르면 고칠 수 있어요</div>
            ${state.todayDraftRaw ? html`<details class="tdm-src" ${srcOpen ? html.raw('open') : ''}><summary>내가 적은 말</summary><div>${state.todayDraftRaw}</div></details>` : ''}</div>`);
        for (const kind of ['일지', '민원']) {
            const rows = drafts.map((d, i) => [d, i]).filter(([d]) => d.kind === kind);
            if (!rows.length) continue;
            parts.push(html`<div class="tdm-card tdm-review-card"><div class="tdm-card-hd">${kind === '일지' ? '업무일지' : kind} <span class="tdm-n${kind === '민원' ? ' c' : ''}">${rows.length}건</span></div>
                ${rows.map(([d, i]) => {
                    // 오늘이 아닌 날짜는 진하게 앞에 — '어제'로 잘못 알아들은 것을 여기서 잡는다(dateLabel 주석)
                    const past = diffFromToday(d.date) !== 0;
                    const rest = [d.category, d.location].filter(Boolean).join(' · ');
                    return html`<button type="button" class="tdm-row" data-action="openDraftSheet" data-idx="${i}">
                        <span class="tdm-row-txt">
                            <span class="tdm-row-t">${d.summary}</span>
                            <span class="tdm-row-m">${past ? html`<b class="tdm-past">${dateLabel(d.date)}</b>${rest ? ' · ' : ''}` : ''}${rest}</span>
                            ${d.ask ? html`<span class="tdm-row-q">${d.ask}</span>` : ''}
                            ${d.dup && kind === '민원' ? html`<span class="tdm-row-w">같은 내용의 민원이 이미 접수돼 있어요</span>` : ''}
                        </span>
                        <span class="tdm-chev">${tdmChev}</span></button>`;
                })}</div>`);
        }
    }
    if (state.todayInspection) {
        const dates = Object.keys(state.todayInspection).sort();
        parts.push(html`<div class="tdm-card"><div class="tdm-card-hd">시설물 점검</div>
            ${dates.map(d => html`${dates.length > 1 || d !== getTodayStr() ? html`<div class="tdm-sub">${dateLabel(d)}</div>` : ''}<div class="tdy6-fchips">${inspChips(state.todayInspection[d])}</div>`)}
            <div class="tdm-sub tdm-insp-foot">말하지 않은 설비는 '미기재'로 남겨요</div>
            ${inspectionSaveNotice ? html`<div class="tdm-sub" role="status">${inspectionSaveNotice}</div>` : ''}</div>`);
    }
    body.innerHTML = html`${parts}`;

    const back = document.getElementById('tdmReviewBack');
    if (back) back.disabled = busy;
    const foot = document.getElementById('tdmReviewFoot');
    if (!foot) return;
    const undo = mUndo ? html`<div class="tdm-undo" role="status"><span>1건을 뺐어요</span><button type="button" data-action="undoDraftRemove">되돌리기</button></div>` : '';
    foot.innerHTML = drafts.length || state.todayInspection
        ? html`${undo}${drafts.length ? html`<button type="button" class="tdm-btn sub" data-action="todayReviewBack" ${busy ? html.raw('disabled') : ''}>글 고치기</button>` : ''}
        <button type="button" class="tdm-btn" data-action="saveTodayDraft" ${busy ? html.raw('disabled') : ''}>${busy ? '저장하는 중…' : drafts.length ? `${drafts.length}건 저장하기` : '점검 다시 저장'}</button>`
        : busy ? '' : html`<button type="button" class="tdm-btn" data-action="todayDoneOk">확인</button>`;
}

// ── 화면 옮기기 ──
export function openTodayWrite() {
    restoreMobileDraft();
    if (!micRec && !micBusy) renderMobileVoice(mDeviceDraft?.voice ? 'review' : '');
    setMScreen('write');
    // 누른 그 손길 안에서 포커스해야 휴대폰 자판이 올라온다(사파리는 비동기 포커스를 무시한다)
    const t = document.getElementById('todayInput');
    if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
}
export function openTodayVoice() {
    restoreMobileDraft();
    if (!micRec && !micBusy) renderMobileVoice(mDeviceDraft?.voice ? 'review' : '');
    setMScreen('write');
    if (!micRec && !micBusy) toggleTodayMic();   // 누른 손길 안에서 — 마이크 허락·소리 재기가 이걸 요구한다
}
export function closeTodayWrite() {
    if (micRec) micRec.stop();   // 마이크를 놓는다. 받아 적은 글은 입력칸에 남는다
    if (state.todayPending) cancelTodayPending();
    setMScreen('home');
}
// ← : 다시 적기. 초안이 있으면 '고치기'와 같다 — 원문을 입력칸에 되돌리고 초안은 다시 나눈다.
export function todayReviewBack() {
    if (state.todayBusy) return;
    if (state.todayDrafts.length) fixTodayDraft();
    setMScreen('write');
}
export function todayDoneOk() { setMScreen('home'); }

// ── 아래에서 올라오는 창 ──
function showSheet(markup) {
    const sh = document.getElementById('tdmSheet');
    if (!sh) return;
    sh.innerHTML = markup;
    sh.hidden = false;
    sh.querySelector('.tdm-sheet-box')?.focus();
    syncBackKey();
}
export function closeTodaySheet() {
    mSheet = null;
    const sh = document.getElementById('tdmSheet');
    if (sh && !sh.hidden) { sh.hidden = true; sh.innerHTML = ''; }
}
const sheetBg = () => html`<div class="tdm-sheet-bg" data-action="closeTodaySheet"></div>`;

export function openDraftSheet(el) {
    const i = Number(el.dataset.idx);
    const d = state.todayDrafts[i];
    if (!d || state.todayBusy) return;
    mSheet = { type: 'draft', idx: i, kind: d.kind };
    showSheet(html`${sheetBg()}<div class="tdm-sheet-box" role="dialog" aria-modal="true" aria-label="기록 고치기" tabindex="-1">
        <div class="tdm-sheet-hd">기록 고치기</div>
        <div class="tdm-seg" role="group" aria-label="구분">${['일지', '민원'].map(k => html`<button type="button" class="${k === d.kind ? 'on' : ''}" aria-pressed="${k === d.kind ? 'true' : 'false'}" data-action="sheetDraftKind" data-kind="${k}">${k}</button>`)}</div>
        <div class="tdm-sub">${dateLabel(d.date)}${d.category ? ' · ' + d.category : ''}</div>
        ${d.ask ? html`<div class="tdm-row-q">${d.ask}</div>` : ''}
        <label class="tdm-field"><span>위치</span><input type="text" class="tdm-in" id="tdmSheetLoc" maxlength="40" placeholder="예) 509호" value="${d.location}"></label>
        <label class="tdm-field"><span>내용</span><textarea class="tdm-in" id="tdmSheetText" rows="3" maxlength="300">${d.summary}</textarea></label>
        <div class="tdm-btns">
            ${state.todayDrafts.length > 1 ? html`<button type="button" class="tdm-btn sub" data-action="sheetDraftRemove">빼기</button>` : ''}
            <button type="button" class="tdm-btn" data-action="sheetDraftSave">확인</button>
        </div></div>`);
}
// 구분 단추는 창을 다시 그리지 않는다 — 다시 그리면 위치·내용 칸에 쓰던 글이 날아간다
export function sheetDraftKind(el) {
    if (!mSheet || mSheet.type !== 'draft') return;
    mSheet.kind = el.dataset.kind === '민원' ? '민원' : '일지';
    document.querySelectorAll('#tdmSheet .tdm-seg button').forEach(b => {
        const on = b.dataset.kind === mSheet.kind;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
    });
}
export function sheetDraftSave() {
    const d = mSheet && mSheet.type === 'draft' ? state.todayDrafts[mSheet.idx] : null;
    if (!d) { closeTodaySheet(); return; }
    const loc = String(document.getElementById('tdmSheetLoc')?.value || '').trim().slice(0, 40);
    const sum = String(document.getElementById('tdmSheetText')?.value || '').trim().slice(0, 300);
    const changed = (sum && sum !== d.summary) || loc !== d.location || mSheet.kind !== d.kind;
    if (sum && sum !== d.summary) d.ask = '';   // 고쳐 썼으면 확인 질문은 답한 것으로 본다(화면 안내일 뿐 저장 안 됨)
    if (sum) d.summary = sum;                   // 비우면 원래 내용 유지 — commitTodayDraftItem 과 같은 규칙
    d.location = loc;
    d.kind = mSheet.kind;
    // 바뀌었으면 '이미 접수된 민원' 표시는 낡은 사실이다 — 저장 직전에 다시 확인한다(saveTodayDraft)
    if (changed) d.dup = false;
    closeTodaySheet();
    renderThread();
}
// 빼기 — 한 건뿐이면 단추가 없다(데스크톱 ✕ 와 같은 규칙: 다 빼려면 ← 로 돌아가 다시 적는다)
export function sheetDraftRemove() {
    const i = mSheet ? mSheet.idx : -1;
    const item = state.todayDrafts[i];
    if (!item || state.todayDrafts.length < 2 || state.todayBusy) return;
    state.todayDrafts.splice(i, 1);
    state.todayDraftEditIdx = null;
    clearUndo();
    mUndo = { idx: i, item, timer: setTimeout(() => { mUndo = null; renderMobile(); }, 4000) };
    closeTodaySheet();
    renderThread();
}
export function undoDraftRemove() {
    if (!mUndo || state.todayBusy) return;
    state.todayDrafts.splice(Math.min(mUndo.idx, state.todayDrafts.length), 0, mUndo.item);
    clearUndo();
    renderThread();
}

// 홈 '오늘 적은 기록' 한 줄 → 할 수 있는 일. 동작은 전부 대화 줄의 단추와 같은 함수다
export function openSavedSheet(el) {
    const a = findAnchor(el.dataset.k);
    if (!a || a.deleted) return;
    mSheet = { type: 'saved', k: a.k };
    const act = (op, label, cls = '') => html`<button type="button" class="${cls}" data-action="todaySavedAct" data-op="${op}" data-k="${a.k}">${label}</button>`;
    showSheet(html`${sheetBg()}<div class="tdm-sheet-box" role="dialog" aria-modal="true" aria-label="적은 기록" tabindex="-1">
        <div class="tdm-sheet-line">${a.line}</div>
        <div class="tdm-sub">${savedMeta(a)}</div>
        <div class="tdm-acts">
            ${act('edit', '고치기')}
            ${act('kind', a.kind === '민원' ? '일지로 바꾸기' : '민원으로 바꾸기')}
            ${a.kind === '민원' ? act('status', a.status === '완료' ? '접수로 되돌리기' : '완료 표시') : ''}
            ${act('delete', '지우기', 'danger')}
        </div>
        <button type="button" class="tdm-btn sub" data-action="closeTodaySheet">닫기</button></div>`);
}
export function todaySavedAct(el) {
    closeTodaySheet();
    const fn = { edit: editSavedItem, kind: switchSavedKind, status: toggleComplaintStatus, delete: deleteSavedItem }[el.dataset.op];
    if (fn) fn(el);
}

// 홈 V3 '처리 중인 민원' 줄 전체 클릭 → 23 민원 바텀시트 (접수·처리 중·완료 + 메모 + 저장하기)
export function openComplaintSheet(el) {
    const id = el?.dataset?.id;
    const c = (state.todayComplaints || []).find(x => x.id === id);
    if (!c) return;
    const curStatus = normCompStatus(c.status);
    mSheet = { type: 'complaint', id: c.id, status: curStatus };
    const sub = [c.subjectMain, c.date ? `${dateKo(c.date)} 접수` : '접수일 미지정'].filter(Boolean).join(' · ');
    const bodyTxt = c.content && c.content !== c.title ? c.content : '';
    showSheet(html`${sheetBg()}<div class="tdm-sheet-box" role="dialog" aria-modal="true" aria-label="민원 처리 상태" tabindex="-1">
        <div class="tdm-sheet-hd-row">
            <div class="tdm-sheet-hd">민원 처리 상태를 바꿀까요?</div>
            <button type="button" class="tdm-sheet-x" data-action="closeTodaySheet" aria-label="닫기">닫기</button>
        </div>
        <div class="tdm-sheet-line">${c.title}</div>
        <div class="tdm-sub">${sub}</div>
        ${bodyTxt ? html`<div class="tdm-comp-body">${bodyTxt}</div>` : ''}
        <div class="tdm-comp-lbl">진행 상태</div>
        <div class="tdm-comp-slots" role="group" aria-label="진행 상태">
            ${[['신규', '접수'], ['처리중', '처리 중'], ['완료', '완료']].map(([val, lbl]) =>
                html`<button type="button" class="tdm-comp-slot${val === curStatus ? ' on' : ''}" aria-pressed="${val === curStatus ? 'true' : 'false'}" data-action="sheetComplaintStatus" data-status="${val}">${lbl}</button>`
            )}
        </div>
        <label class="tdm-field"><span>조치 메모</span><textarea class="tdm-in" id="tdmCompMemo" rows="3" maxlength="300" placeholder="처리 내용이나 방문 일정을 적어 주세요">${c.memo || ''}</textarea></label>
        <div class="tdm-btns">
            <button type="button" class="tdm-btn" data-action="sheetComplaintSave">저장하기</button>
        </div></div>`);
}
export function sheetComplaintStatus(el) {
    if (!mSheet || mSheet.type !== 'complaint') return;
    const st = el?.dataset?.status;
    mSheet.status = st === '완료' ? '완료' : st === '처리중' ? '처리중' : '신규';
    document.querySelectorAll('#tdmSheet .tdm-comp-slot').forEach(b => {
        const on = b.dataset.status === mSheet.status;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
    });
}
export async function sheetComplaintSave() {
    if (!mSheet || mSheet.type !== 'complaint') return;
    const id = mSheet.id;
    const status = mSheet.status;
    const c = (state.todayComplaints || []).find(x => x.id === id);
    const memo = String(document.getElementById('tdmCompMemo')?.value || '').trim().slice(0, 300);
    const saveBtn = document.querySelector('#tdmSheet [data-action="sheetComplaintSave"]');
    if (saveBtn) saveBtn.disabled = true;
    try {
        await commitComplaintStatus(id, {
            status,
            memo,
            ...(c?.date ? { date: c.date } : {}),
            updatedAt: svNow(),
            resolvedAt: status === '완료' ? svNow() : firebase.firestore.FieldValue.delete(),
        });
        if (c) {
            if (status === '완료') state.todayComplaints = state.todayComplaints.filter(x => x.id !== id);
            else { c.status = status; c.memo = memo; }
        }
        const rec = state.todayRecent.find(a => a.kind === '민원' && a.id === id);
        if (rec) rec.status = status;
        closeTodaySheet();
        renderTodayFeed();
        renderMobile();
        refreshSiteSummary().catch(() => {});
        uiToast('저장했습니다.');
    } catch (e) {
        if (saveBtn) saveBtn.disabled = false;
        console.error('민원 시트 저장 실패:', e);
        uiToast('저장하지 못했어요. 다시 눌러 주세요.', 'error');
    }
}

export {
    settleMScreen, mScreen, isPhone, rememberMobileInput, restoreMobileDraft, beginMobileDraftAttempt,
    finishMobileDraft, resumeMobileDraftAttempt, setMScreen, mobileSent, syncMobileHeroHeader, renderMobile,
};
