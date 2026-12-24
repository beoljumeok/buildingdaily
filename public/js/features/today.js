// ============================================
// 오늘 (간편 화면) — 기록(챗 입력→초안→저장) + 알림(오늘 챙길 일)
//   기록: 말하듯 입력 → Gemini 추출 → 초안 카드 확인 → 일지/민원 저장
//   알림: 미해결 민원·법정점검 D-day·결재 대기·어제 일지 — 전부 기존 컬렉션 읽기
//   저장 스키마는 기존 화면과 동일 (workLogs 날짜당 1문서 + 줄 append / complaints add)
//   ★파일 지도(2026-12-23 나눔) — 이 파일은 대화·초안·저장·들어올 때의 흐름만 맡는다:
//     todayParse 글 분류(프롬프트·낱말표) · todayStore 저장 부품 · todayEdit 고치기·지우기
//     todayFeed 챙길 일 · todayPhone 휴대폰 화면 · todayMic 말로 적기
//     밖에서는 전부 이 파일에서 가져간다(맨 아래 다시 내보내기)
// ============================================
import { state } from '../store.js';
import { loadHqInbox } from './workflow.js';
import { aptCol, auth, APT_ID } from '../api/firebase.js';
import { entryStart, entryDone } from '../usage.js';
import { html, escHtml, uiConfirm, uiToast } from '../utils/dom.js';
import { lineOf } from '../utils/text.js';
import { getTodayStr, withTimeout } from '../utils/date.js';
import { openPendingRecord, markRecordAi, closePendingRecords, normLine } from '../api/records.js';
import { warmGemini } from '../api/gemini.js';
import { renderTodayChips } from './todayChips.js';
import { refreshSiteSummary } from './summary.js';
import {
    STD_FACILITIES, lineFacility, allOkFromText, symptomInspection, inspectionByDate, diffFromToday, dateLabel,
    extractItems, markDuplicateComplaints, toDraft,
} from './todayParse.js';
import {
    INSPECTION_SLOW, mkAnchor, findAnchor, timeLabel, addComplaint, saveInspectionDraft, flushTodayPhotos,
    appendLogLines,
} from './todayStore.js';
import {
    EDIT_CANCEL_RE, EDIT_NO_PREFIX_RE, matchCandidates, applyEdit, applySmartEdit, applyDelete,
    expireChooseCards,
} from './todayEdit.js';
import { renderTodayFeed, syncElevatorCheckups } from './todayFeed.js';
import {
    settleMScreen, mScreen, isPhone, rememberMobileInput, restoreMobileDraft, beginMobileDraftAttempt,
    finishMobileDraft, resumeMobileDraftAttempt, setMScreen, mobileSent, renderMobile,
} from './todayPhone.js';
import { micTakeSend } from './todayMic.js';
// main.js의 import 블록을 건드리지 않으려고 여기서 재수출한다 — data-action 등록은
// today.applyTodayChip으로 잡힌다(main.js에 이미 today 모듈이 import돼 있음).
export { applyTodayChip } from './todayChips.js';

state.todayMsgs = [];        // {role:'user'|'ai', content} | {role:'saved', head, keys} | {role:'choose', keys}
state.todayDrafts = [];      // [{kind, summary, location, category, date}] — 한 입력이 여러 건일 수 있음
state.todayDraftRaw = '';    // 이 초안들을 만든 원문 (고치기용)
state.todayPendingRecIds = []; // P0-4: 아직 안 닫힌 '원본 즉시 저장' 문서들
state.todayUnsorted = [];    // P0-6: 정리 안 된 기록(pending/failed/kind null)
state.todayInspection = null; // 6a 설비 점검 구조화 — { 'YYYY-MM-DD': [{facility,status,note}×4] } 날짜별 4칸, 언급 안 된 설비는 미기재(추측 금지)
state.todayInspectionSaved = null; // 저장이 확인된 오늘 설비 상태(세션 메모리) — 표준서식(6b)이 읽음
let inspectionSaveNotice = '';
state.todayBusy = false;     // 추출 or 저장 중
state.todayBusyMsg = '';     // 진행 중 말풍선 문구 — 비면 '정리하는 중…'(기본)
// 사진 업로드 대기 상한. Storage 업로드 + Firestore 쓰기라 records.js 의 8초보다 넉넉하다.
// 짧게 잡으면 느린 회선에서 '아직 올라가는 중' 안내가 자주 떠 오히려 헷갈린다.
const PHOTO_CAP_MS = 45000;
state.todayComplaints = [];  // 미해결 민원
state.todaySafety = [];      // 미완료 점검
state.todayApprovals = [];   // 진행 중 결재
state.todayRejects = [];     // 반려된 결재 — 안 열어 본 것만 newRejects 로 걸러 쓴다
state.todayApprovalCount = 0;

// ── 말로 수정/삭제용 세션 맥락 ──
// todayRecent: 이번 세션에 저장(또는 후보로 떠오른) 항목의 앵커 스택. 새로고침 시 휘발 —
//   그 전 것은 "탭에서 직접"으로 안내 (원거리 텍스트 매칭이 오삭제 최대 위험이라 의도적 제한)
state.todayRecent = [];      // [{k, kind:'일지'|'민원', id?, logDate?, line, date, deleted?}]
state.todayPending = null;   // 수정 대기 앵커 — 다음 입력을 교체 내용으로 소비
state.todayChoose = null;    // 후보 2건+ 선택 대기 {op, newText}
state.todayDraftEditIdx = null; // 초안 항목 인라인 편집 중인 인덱스

// 설비 점검 칩(정상=회색, 이상=빨강, 미기재=옅은 회색) — 대화 줄과 휴대폰 '분류 확인'이 같이 쓴다
function inspChips(slots) {
    return slots.map(f => {
        const cls = f.status === '이상' ? 'bad' : (f.status === '미기재' ? 'na' : 'ok');
        const label = f.status === '이상' ? `${f.facility} 이상${f.note ? ' · ' + f.note : ''}` : `${f.facility} ${f.status}`;
        return html`<span class="tdy6-fchip ${cls}">${label}</span>`;
    });
}
// '10월 2일 금요일' — 오늘 화면 머리(데스크톱)와 휴대폰 홈 카드가 같이 쓴다
function dayTitle() {
    const d = new Date(getTodayStr() + 'T00:00:00');
    return `${d.getMonth() + 1}월 ${d.getDate()}일 ${'일월화수목금토'[d.getDay()]}요일`;
}

// 2-30 — 몇 번 써 본 사람에겐 예시 칩을 안 띄운다(2026-10-07). 기준 = 일지 3일치.
//   logsData 는 모아보기의 월 범위 구독이라 월초엔 비어 있다 → 한 번 넘으면 현장·계정별로 기억한다.
// ponytail: 기억은 이 기기 localStorage 뿐. 새 기기에선 그 달 일지가 3일치 보이는 순간 다시 꺼진다.
const EX_OFF_DAYS = 3;
function examplesOff() {
    const key = `bd_tdy_ex_off_${APT_ID}_${(auth.currentUser || {}).uid || ''}`;
    try { if (localStorage.getItem(key)) return true; } catch { /* 저장소 막힘 — 아래 기준만 쓴다 */ }
    if ((state.logsData || []).filter(l => String(l.content || '').trim()).length < EX_OFF_DAYS) return false;
    try { localStorage.setItem(key, '1'); } catch { /* 다음에 다시 센다 */ }
    return true;
}

// 2-30 — 저장 줄 메타에 덧붙이는 사실들. ★문장을 앞세우지 않는다(2026-08-22: 적은 내용이 주인공).
//   오늘이 아닌 날짜로 들어간 줄 · 카톡에서 온 줄 · 자동 정리가 안 돼 쓰신 그대로 들어간 줄.
function savedExtra(a) {
    const d = a.logDate || a.date || '';
    // 글자는 그대로(' · 어제' …) — 조각마다 감싸 두면 데스크톱 그룹웨어식(ui-v2)이 작은 표시로 따로 그린다
    const ex = (t) => html`<span class="tdy6-saved-ex"><i> · </i>${t}</span>`;
    return html`${d && d !== getTodayStr() ? ex(dateLabel(d)) : ''}${a.origin === 'kakao' ? ex('카톡') : ''}${a.fallback ? ex('쓰신 그대로(자동 정리 안 됨)') : ''}`;
}

// ── 기록: 챗 렌더 ────────────────────────────────
function renderThread() {
    const thread = document.getElementById('todayThread');
    if (!thread) return;
    // 갱신 전에 판단해야 한다 — innerHTML을 갈고 나면 '읽던 위치'가 이미 사라져 있다
    const nearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
    // 10a 말풍선 문법: 내 말=오른쪽 파랑(원문 보존), AI=왼쪽 흰 풍선(저장 결과·칩·고치기)
    // 액션은 '방금 적은 것'에만 — 기능을 줄이는 게 아니라, 안 쓰는 기능의 존재감을 줄인다.
    // ★'줄 하나'가 아니라 '직전 적기 묶음' 기준이다. 한 번에 세 줄을 적으면 세 줄 다
    //   고칠 수 있어야 분류 오류 되돌리기(90.2% 정확도의 안전장치)가 살아 있다.
    //   새로고침 뒤 복원된 줄은 전부 '이전'이라 ×만 남는다 — 그때는 민원·모아보기 화면에서 고친다.
    let lastSavedIdx = -1;
    state.todayMsgs.forEach((m, i) => { if (m.role === 'saved' && m.keys.length) lastSavedIdx = i; });
    const parts = state.todayMsgs.map((m, mi) => {
        if (m.role === 'user') {
            return html`<div class="tdy6-me">${m.content}<div class="tdy6-me-t">${m.t || ''}</div></div>`;
        }
        if (m.role === 'saved') {
            // 저장 결과 — 한 줄씩 왼쪽 풍선. 칩(구분·카테고리) + 고치기·지우기
            const rows = m.keys.map(k => {
                const a = findAnchor(k);
                if (!a) return '';
                if (a.deleted) return html`<div class="tdy6-ai tdy6-gone">지웠어요 — ${a.line}</div>`;
                // 적은 내용이 주인공이다. "민원으로 접수했어요" 같은 시스템 문장을 앞세우면
                // 소장이 '기록하는 사람'이 아니라 'AI 분류를 검토하는 사람'이 된다(2026-08-22).
                // 분류·상태는 아래 한 줄 회색 메타로 내리고 색은 쓰지 않는다.
                // × 는 글과 같은 줄의 제 칸에 둔다 — 겹쳐 띄우면 긴 글 끝을 덮는다(2026-10-07)
                return html`<div class="tdy6-ai tdy6-saved">
                    <div class="tdy6-saved-top">
                        <div class="tdy6-saved-line">${a.line}</div>
                        <button type="button" class="tdy6-saved-x" data-action="deleteSavedItem" data-k="${a.k}"
                                aria-label="이 기록 지우기" title="지우기">×</button>
                    </div>
                    <div class="tdy6-saved-meta" data-kind="${a.kind}"><span class="tdy6-saved-kc">${a.kind}${a.category ? ' · ' + a.category : ''}${a.kind === '민원' ? (a.status === '완료' ? ' · 완료' : ' · 접수') : ''}</span>${savedExtra(a)}<span class="tdy6-saved-ok">✓ 저장됨</span></div>
                    ${mi === lastSavedIdx || (m.restored && state.todayMsgs[lastSavedIdx]?.restored) ? html`<div class="tdy6-acts">
                        <button type="button" data-action="editSavedItem" data-k="${a.k}">고치기</button>
                        <button type="button" data-action="switchSavedKind" data-k="${a.k}">${a.kind === '민원' ? '일지로 바꾸기' : '민원으로 바꾸기'}</button>
                        ${a.kind === '민원' ? html`<button type="button" data-action="toggleComplaintStatus" data-k="${a.k}">${a.status === '완료' ? '접수로 되돌리기' : '완료 표시'}</button>` : ''}
                    </div>` : ''}
                </div>`;
            });
            return html`${rows}`;
        }
        if (m.role === 'choose') {
            if (m.done) return html`<div class="tdy6-ai tdy6-gone">(지난 요청이에요)</div>`;
            // 후보 2건+ — 자동선택 금지, 탭으로만 진행 (확인창 반사탭 방어)
            const rows = m.keys.map(k => {
                const a = findAnchor(k);
                if (!a || a.deleted) return '';
                return html`<button type="button" class="tdy6-gate-btn" data-action="chooseTodayTarget" data-k="${a.k}">${a.line}</button>`;
            });
            return html`<div class="tdy6-ai tdy6-gate"><div class="tdy6-gate-q">어느 것을 말씀하시는 거예요?</div><div class="tdy6-gate-btns">${rows}</div></div>`;
        }
        return html`<div class="tdy6-ai">${m.content}</div>`;
    });
    if (state.todayPending) {
        parts.push(html`<div class="tdy6-ai tdy6-gate">
            <div class="tdy6-gate-q">고치는 중: ${state.todayPending.line}</div>
            <div class="tdy6-gate-hint">아래에 새 내용을 적어 보내면 바뀌어요.</div>
            <div class="tdy6-gate-btns"><button type="button" class="tdy6-gate-btn" data-action="cancelTodayPending">취소</button></div>
        </div>`);
    }
    if (state.todayInspection) {
        // ① 설비 점검 — 왼쪽 흰 풍선 안에 가로 설비 칩(정상=회색, 이상=빨강, 미기재=옅은 회색)
        // ★날짜별로 한 줄씩(③). 오늘 하나뿐이면 예전 모양 그대로, 지난 날짜가 끼면 줄마다 날짜를 붙인다.
        const dates = Object.keys(state.todayInspection).sort();
        const rows = dates.map(d => {
            const head = dates.length > 1 || d !== getTodayStr() ? html`<div class="tdy6-insp-foot">${dateLabel(d)}</div>` : '';
            return html`${head}<div class="tdy6-fchips">${inspChips(state.todayInspection[d])}</div>`;
        });
        parts.push(html`<div class="tdy6-ai tdy6-insp">
            <div class="tdy6-insp-hd">시설물 점검으로 정리했어요</div>
            ${rows}
            <div class="tdy6-insp-foot">말하지 않은 설비는 '미기재'로 남겨요</div>
            ${inspectionSaveNotice ? html`<div class="tdy6-insp-foot" role="status">${inspectionSaveNotice}</div>` : ''}
            ${!state.todayDrafts.length ? html`<div class="tdy6-gate-btns">
                <button type="button" class="tdy6-gate-btn on" data-action="saveTodayDraft" ${state.todayBusy ? html.raw('disabled') : ''}>${state.todayBusy ? '저장 확인 중…' : '점검 다시 저장'}</button>
            </div>` : ''}
        </div>`);
    }
    if (state.todayDrafts.length) {
        const n = state.todayDrafts.length;
        const items = state.todayDrafts.map((d, i) => html`<div class="tdy-item">
            <span class="tdy-item-acts">
                <button type="button" class="tdy-item-edit" data-action="editTodayDraftItem" data-idx="${i}" aria-label="이 항목 고치기">${html.raw('<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/></svg>')}</button>
                ${n > 1 ? html`<button type="button" class="tdy-item-x" data-action="removeTodayDraftItem" data-idx="${i}" aria-label="이 항목 빼기">${html.raw('<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>')}</button>` : ''}
            </span>
            <table>
                <tr><th>날짜</th><td class="${diffFromToday(d.date) !== 0 ? 'tdy-date-past' : ''}">${dateLabel(d.date)}</td></tr>
                <tr><th>구분</th><td><span class="tdy-chip">${d.kind}${d.category ? ' · ' + d.category : ''}</span><button type="button" class="tdy-kind-sw" data-action="toggleDraftKind" data-idx="${i}">${d.kind === '민원' ? '일지로 바꾸기' : '민원으로 바꾸기'}</button></td></tr>
                ${d.location ? html`<tr><th>위치</th><td>${d.location}</td></tr>` : ''}
                ${state.todayDraftEditIdx === i
                    ? html`<tr><th>내용</th><td><textarea class="tdy-item-editta" rows="2">${d.summary}</textarea>
                        <button type="button" class="tdy-item-ok" data-action="commitTodayDraftItem">확인</button></td></tr>`
                    : html`<tr><th>내용</th><td>${d.summary}</td></tr>`}
            </table>
            ${d.dup && d.kind === '민원' ? html`<div class="tdy-ask">같은 내용의 민원이 이미 접수돼 있어요 — 새로 들어온 건이 아니면 저장하지 마세요.</div>` : ''}
            ${d.ask ? html`<div class="tdy-ask">${d.ask} 다르면 연필 버튼으로 고쳐 주세요.</div>` : ''}
            ${d.fallback ? html`<div class="tdy-ask">자동 정리가 안 돼서 쓰신 그대로예요${d.origin === 'kakao' ? '(카톡)' : ''}. 필요하면 연필 버튼으로 고쳐 주세요.</div>` : ''}
        </div>`);
        // 여러 건이면 몇 건인지 알려 준다 — AI가 한 문장을 쪼갠 것이므로 사용자가 검토하고 저장
        const head = n > 1 ? `${n}건으로 나눴어요` : (state.todayDrafts[0].kind === '민원' ? '민원 접수 초안을 만들었어요' : '일지 초안을 만들었어요');
        parts.push(html`<div class="tdy6-ai tdy6-draft">
            <div class="tdy6-gate-q">${head}</div>
            ${items}
            <div class="tdy6-gate-btns">
                <button type="button" class="tdy6-gate-btn on" data-action="saveTodayDraft">${n > 1 ? `${n}건 모두 저장` : '이대로 저장'}</button>
                <button type="button" class="tdy6-gate-btn" data-action="fixTodayDraft">고치기</button>
            </div>
        </div>`);
    }
    if (state.todayBusy) parts.push(html`<div class="tdy6-ai tdy6-thinking">${state.todayBusyMsg || '적어 주신 내용을 정리하는 중'}</div>`);
    // 아직 아무것도 안 적은 화면은 '빈 화면'이 아니라 '적으라는 화면'이어야 한다(2026-08-22).
    // ★2026-08-06에 실사용자 요청으로 뺐던 자리다 — 그때 문제는 '몇 줄짜리 설명문'이었으므로
    //   한 줄만 둔다. 되돌리려면 이 삼항의 뒷항을 다시 ''로.
    // 2-30(2026-10-07): 맨 위 인사 말풍선으로 — 입력칸 위에 칩 줄이 갑자기 튀어나온 느낌이라
    //   예시 칩도 이 말풍선 안으로 옮겼다(#todayIntroEx 는 renderTodayChips 가 채운다 · PC 만).
    thread.innerHTML = parts.length ? html`${parts}`
        : html`<div class="tdy6-ai tdy6-intro">오늘 있었던 일을 편하게 적어 주세요.<div class="tdy6-intro-ex" id="todayIntroEx"></div></div>`;

    const btn = document.getElementById('todaySendBtn');
    if (btn) btn.disabled = state.todayBusy;
    // 채팅방: 바닥 근처에 있었을 때만 맨 아래로. 위로 올려 읽는 중에 재렌더(저장 완료·구독)가
    // 스크롤을 낚아채면 "위로 안 올라가는" 증상이 된다. 재렌더 직전 위치를 기준으로 판단.
    if (nearBottom) thread.scrollTop = thread.scrollHeight;
    // 오늘 N건 = 저장된 앵커 수
    const cnt = document.getElementById('todayHdCount');
    if (cnt) { const n = state.todayRecent.filter(a => !a.deleted).length; cnt.textContent = n ? `기록 ${n}건` : ''; }
    renderTodayChips(examplesOff()); // 첫 메시지가 들어오는 순간 칩이 사라진다
    // ★휴대폰 화면도 같은 state 로 그린다. 여기서 던지면 저장 경로의 finally 까지 같이 죽으므로 가둔다.
    try { renderMobile(); } catch (e) { console.error('휴대폰 화면 그리기 실패:', e); }
}

// 진행 중인 입력 처리(추출 포함). 탭을 옮길 때 이걸 기다렸다가 저장해야 초안이 안 샌다.
// ★2026-08-26 실사용 장애: 분류가 1분 넘게 걸리는 동안 소장이 '업무 기록' 탭으로 옮기면
//   autoCommitPending 이 todayBusy 를 보고 그냥 돌아가, 방금 친 내용이 통째로 유실됐다.
//   저장이 안 된 줄 알고 같은 내용을 다시 쳐서 중복 저장까지 났다.
let sendInFlight = null;

export function sendTodayMsg() {
    // 녹음·받아쓰기 중이면 '적기'를 맡아 둔다 — 받아 적은 글까지 넣어서 보낸다(말한 게 빠지지 않게)
    if (micTakeSend()) return;
    // ★P0-5: 이전 입력이 아직 분류 중이어도 **버리지 않고 줄을 세운다.**
    //   예전엔 _sendTodayMsg 첫 줄의 todayBusy 검사에 걸려 그냥 return 했다 —
    //   버튼이 죽은 것처럼 보이고, 실사용자는 같은 말을 다시 쳐서 중복 저장이 났다.
    //   순서를 지키려고 병렬로 풀지 않고 직렬로 잇는다(초안이 뒤섞이면 더 나쁘다).
    const prev = sendInFlight;
    const p = (async () => {
        if (prev) { try { await prev; } catch (e) { /* 앞 건이 실패해도 내 차례는 온다 */ } }
        return _sendTodayMsg();
    })();
    sendInFlight = p;
    p.catch(() => {}).finally(() => { if (sendInFlight === p) sendInFlight = null; });
    return p;
}

async function _sendTodayMsg() {
    const input = document.getElementById('todayInput');
    const text = (input.value || '').trim();
    if (state.todayBusy) return;
    // 사진만 붙이고 '적기'를 누른 경우 — 글이 없어도 그날 일지에 사진은 남긴다.
    // (현장에서 찍고 나서 글은 나중에 쓰는 흐름이 실제로 흔하다)
    if (!text) {
        if (!(state.currentTodayPhotos || []).length) return;
        // ★사진만 보낼 때도 '무슨 일이 일어났는지'가 화면에 남아야 한다 (2026-08-28 실사용 신고).
        //   예전엔 업로드 동안 아무 표시가 없었고, 끝나면 flushTodayPhotos 가 미리보기까지
        //   비워서 화면에 흔적이 0이 됐다 — 소장 눈에는 "눌렀는데 아무 일도 안 일어남"이었다.
        //   정작 workLogs 에는 정상 저장돼 '업무 기록에는 있는데 오늘 화면엔 없다'가 됐다.
        //   ★PDF 특유의 문제가 아니다 — 사진만 붙여도 같다. PDF 는 변환이 느려 더 오래 멎어 보일 뿐이다.
        //   전체 화면 오버레이 대신 이 화면의 기존 관용구(todayBusy 말풍선)를 쓴다 — 전송 버튼도 같이 잠긴다.
        mobileSent();
        state.todayBusy = true;
        state.todayBusyMsg = '사진을 올리는 중';
        renderThread();
        try {
            // ★천장을 씌운다 (§4.13). Storage 업로드와 Firestore 쓰기는 오프라인이면
            //   거부하지 않고 **영원히 매달린다** — 그러면 위 '올리는 중…' 말풍선이 영영 안 걷히고
            //   전송 버튼도 잠긴 채로 남는다(실측: 오프라인에서 안 돌아옴).
            //   사진은 원본 PDF/이미지까지 변환해 올리므로 records.js 의 8초보다 넉넉히 잡는다.
            const n = await withTimeout(flushTodayPhotos(getTodayStr()), PHOTO_CAP_MS, '__CAPPED__');
            if (n) {
                state.todayMsgs.push({ role: 'ai', content: `사진 ${n}장을 오늘 일지에 붙였어요.` });
                uiToast(`사진 ${n}장을 오늘 일지에 붙였어요.`);
            }
        } catch (e) {
            console.error('사진 저장 실패:', e);
            // ★'느린 것'과 '실패한 것'을 구별한다. 천장에 걸려도 쓰기는 취소되지 않아서,
            //   느림을 실패로 말해 버리면 소장이 다시 눌러 **같은 사진이 두 벌** 붙는다.
            //   그래서 천장일 때는 '다시 눌러라'가 아니라 '확인해 보라'고 말한다.
            const capped = String(e && e.message) === '__CAPPED__';
            const msg = capped
                ? '사진이 아직 올라가는 중이에요. 업무 기록에서 확인하고, 없으면 다시 눌러 주세요.'
                : '사진을 저장하지 못했어요. 사진은 그대로 두었으니 다시 눌러 주세요.';
            state.todayMsgs.push({ role: 'ai', content: msg });
            uiToast(msg, capped ? 'info' : 'error');
        } finally {
            state.todayBusy = false;
            state.todayBusyMsg = '';
            renderThread();
        }
        return;
    }
    const mobile = state.todayPending ? null : beginMobileDraftAttempt(input, text);
    if (mobile) input.readOnly = true;
    input.value = '';
    autoGrow();
    const message = { role: 'user', content: text, t: timeLabel() };
    state.todayMsgs.push(message);

    // ① 수정 대기 중이면 이 입력은 교체 내용 (취소어면 취소) — 추출 안 거침
    if (state.todayPending) {
        const a = state.todayPending;
        state.todayPending = null;
        mobileSent();
        if (EDIT_CANCEL_RE.test(text)) {
            state.todayMsgs.push({ role: 'ai', content: '수정을 취소했어요.' });
            renderThread();
            return;
        }
        // "아니 전화만 한거고…" — 앞의 '아니'는 정정 말버릇이라 떼고 나머지를 새 내용으로 쓴다
        // ★새 기록처럼 말한 고치기는 평소 입력처럼 정리한다(applySmartEdit · 2026-12-11 표준일지 민원 칸 사고)
        await applySmartEdit(a, text.replace(EDIT_NO_PREFIX_RE, '')); // 버튼/선택으로 대상을 이미 확정 → 확인창 생략
        return;
    }
    state.todayChoose = null; // 새 입력이 오면 이전 후보 선택은 무효
    expireChooseCards();      // 지난 카드 버튼도 비활성 — 나중 명령의 op와 꼬이는 것 방지

    // 이어서 적는 입력: 새 입력이 오면 이전 초안을 먼저 자동 확정 — "저장할까요?"에
    // 답 안 해도 유실 없음. (사흘 이상 과거 포함 시엔 자동 저장 안 함 — autoCommitPending 참고)
    // ★여기서는 진행 중인 입력을 기다리지 않는다 — 그 '진행 중인 입력'이 바로 나 자신이라 교착된다.
    await autoCommitPending({ waitForSend: false });
    // 자동 확정 결과는 방금 친 말 '위'로 — 안 그러면 새 입력 아래에 이전 건 저장 결과가 붙어 순서가 밀린다
    if (state.todayMsgs.at(-1)?.role === 'saved') state.todayMsgs.splice(-1, 0, state.todayMsgs.pop());

    // ★자동 확정 '뒤'에 부른다 — 앞에서 부르면 그 저장 결과를 이번 분류의 저장으로 읽어 '완료'로 넘어간다
    mobileSent();
    state.todayBusy = true;
    renderThread(); // ★초안은 여기서 안 버림 — 명령이면 기존 초안 유지 (실사용 초안유실 사고 방지)

    // ★finally 로 내린다 — 예전엔 마지막 줄에서 내려서, 이 사이에서 뭐라도 던지면
    //   todayBusy 가 true 로 굳었다. 그러면 '적기' 버튼이 영영 안 눌리고 "정리하는 중…"만
    //   떠 있어, 소장이 보기엔 분류가 끝없이 걸리는 것과 구별되지 않는다.
    // ★P0-4 · 원본 즉시 저장 — AI 를 부르기 **전에** 친 문장을 그대로 남긴다.
    //   여기까지 왔으면 브라우저를 닫든 AI 가 죽든 기록은 남는다.
    //   실패해도(null) 흐름은 그대로 간다 — 이건 안전망이지 관문이 아니다.
    //   날짜는 오늘로 둔다: 진짜 날짜는 AI 가 정하는데 아직 안 불렀다. 분류가 끝나면
    //   갈라져 나온 기록이 제 날짜를 갖고, 이 문서는 supersededAt 으로 닫힌다.
    const base = mobile?.attempt.date;
    if (mobile) {
        state.todayBusyMsg = '원문을 저장하는 중';
        renderThread();
    }
    const inputRecId = await openPendingRecord({ date: base || getTodayStr(), rawText: text, source: 'today', attempt: mobile?.attempt });
    if (mobile) {
        input.readOnly = false;
        state.todayBusyMsg = '';
        if (auth.currentUser?.uid !== mobile.uid || APT_ID !== mobile.aptId) {
            state.todayBusy = false;
            renderThread();
            return;
        }
        if (!inputRecId) {
            state.todayBusy = false;
            resumeMobileDraftAttempt(input, mobile, message, inputRecId === false);
            return;
        }
        finishMobileDraft(mobile.snapshot);
        renderThread();
    }
    if (inputRecId) state.todayPendingRecIds.push(inputRecId);

    const t0 = Date.now();
    let ex;
    try {
        try {
            // ★2단(업무 경계 → 조각별)으로 부른다 (2026-09-11). 어디서 틀어지든 안에서 예전 경로로
            //   돌아가므로, 여기서 보는 모양·실패(throw)는 extractDraft 와 똑같다.
            //   근거: 같은 조건 30케이스 26→29(한 덩어리) · 28→29(줄바꿈), 11케이스 11/11 유지,
            //   신고 사례 '뒤집힘→보존'(scripts/measure-batch-interference.mjs ⑦).
            ex = await extractItems(text, base);
            markRecordAi(inputRecId, 'ok');
        } catch (e) {
            // 추출 실패 → 원문 그대로 한 건 (무중단 강등: AI가 죽어도 기록은 남는다. 파괴 동작은 절대 안 함)
            console.warn('간편기록 추출 폴백:', String(e).slice(0, 120));
            // ★상태 전이를 남긴다. 'failed' 로 남은 채 저장까지 못 가면 P0-6 목록에 뜬다.
            markRecordAi(inputRecId, 'failed', String(e && e.message ? e.message : e));
            ex = { op: 'add', ref: '', newText: '', items: [{ kind: '일지', summary: text, location: '', category: '', dateOffset: 0, dateISO: null, fallback: true }] };
        }
    } finally {
        // 느린 사례를 나중에 추적하려면 실제 숫자가 있어야 한다("체감 1분"으로는 원인을 못 좁힌다)
        const ms = Date.now() - t0;
        if (ms > 5000) console.warn(`간편기록 추출 ${ms}ms — 느림`);
        state.todayBusy = false;
    }

    // ★명령은 기록이 아니다 — "저장해줘"·"아까 그거 지워"가 일지로 남으면 안 된다.
    //   지우지 않고 닫는다(원문은 recordRaw 에 그대로 남는다).
    if (ex.op !== 'add' && inputRecId) {
        state.todayPendingRecIds = state.todayPendingRecIds.filter((x) => x !== inputRecId);
        closePendingRecords([inputRecId], `명령(${ex.op}) — 기록이 아님`);
    }

    if (ex.op === 'save') {
        if (state.todayDrafts.length) { renderThread(); saveTodayDraft(); }
        else {
            state.todayMsgs.push({ role: 'ai', content: '저장할 초안이 없어요. 방금 하신 말씀이 이미 저장됐다면 그대로 두시면 돼요.' });
            renderThread();
        }
        return;
    }

    if (ex.op === 'edit' || ex.op === 'delete') {
        const cands = matchCandidates(ex.ref);
        if (!cands.length) {
            state.todayMsgs.push({ role: 'ai', content: (ex.ref ? `"${ex.ref}"에 해당하는 ` : '') + '최근 기록을 찾지 못했어요. 이 화면에서는 오늘 저장한 것만 고칠 수 있어요 — 그 전 것은 업무 기록·민원 탭에서 직접 고쳐 주세요.' });
            renderThread();
            return;
        }
        if (cands.length === 1) { startCommand(ex.op, cands[0], ex.newText); return; }
        // 2건 이상 → 자동선택 금지, 탭으로 고르게 (오삭제 방지의 핵심)
        state.todayChoose = { op: ex.op, newText: ex.newText };
        state.todayMsgs.push({ role: 'choose', keys: cands.slice(0, 4).map(a => a.k) });
        renderThread();
        return;
    }

    addDrafts(ex, text, inputRecId, base);
}

// 추출 결과(op:add)를 초안에 쌓는다 — 오늘 적기(_sendTodayMsg)와 카톡 정리(classifyKakaoInbox)가 **같이** 쓴다.
//   ★두 입력 경로가 갈리면 한쪽만 고쳐진다. base = 기준일(카톡은 보낸 날, 없으면 오늘).
function addDrafts(ex, text, inputRecId, base) {
    // add — 이전 미저장 초안 뒤에 이어 붙인다.
    // (교체하면 연속으로 보낸 앞 메시지의 초안이 조용히 사라짐 — 실사용 "마지막 것만 남는" 사고)
    const hadPending = state.todayDrafts.length > 0;
    const newDrafts = ex.items.map(x => toDraft(x, text, inputRecId, base));
    state.todayDrafts = [...state.todayDrafts, ...newDrafts];
    // 점검 서술이면 설비 카드. "전부 정상"을 말했는데 LLM이 놓쳤으면 결정적 규칙으로 보완
    // (단, 점검·순찰 항목이 실제로 있을 때만 — "형광등 이상 없음" 같은 단건에 4설비를 채우지 않게)
    let insp = ex.inspection;
    const hasInspectionItem = ex.items.some(x => /점검|순찰/.test(`${x.summary || ''}${x.category || ''}`));
    if ((!insp || !insp.length) && hasInspectionItem && allOkFromText(text)) {
        insp = STD_FACILITIES.map(f => ({ facility: f, status: '정상', note: '' }));
    }
    insp = [...(insp || []), ...symptomInspection(newDrafts, insp)];
    // 설비 상태도 병합 — 새 메시지가 말한 설비만 갱신, 안 말한 설비는 이전 미저장 상태 유지.
    // ★같은 날짜끼리만 합친다(B10) — 날짜가 다른 같은 설비는 서로 덮지 않는다.
    const newInsp = inspectionByDate(insp, newDrafts);
    if (newInsp) {
        const next = { ...(state.todayInspection || {}) };
        for (const [d, slots] of Object.entries(newInsp)) {
            next[d] = !next[d] ? slots : next[d].map((p, i) => (slots[i].status !== '미기재' ? slots[i] : p));
        }
        state.todayInspection = next;
    }
    // 고치기용 원문도 이어 붙임 (여러 메시지의 초안이 한 세트가 됐으므로)
    state.todayDraftRaw = hadPending && state.todayDraftRaw ? state.todayDraftRaw + '\n' + text : text;
    state.todayDraftEditIdx = null;
    renderThread();
    // 초안을 먼저 그리고 나서 조용히 확인한다 — 이 조회 때문에 화면이 늦으면 안 된다.
    // 걸린 항목에만 한 줄이 뒤늦게 붙는다(저장 버튼은 그대로 열려 있다).
    markDuplicateComplaints(state.todayDrafts).then(renderThread).catch(() => {});
}

// ── 카톡으로 받아 둔 기록 정리 (2-5 · 2026-10-02: 분류는 웹에서) ──────────
// 카톡(functions/kakao.js)은 받아 적기만 한다 — 오늘 적기의 '원본 즉시 저장'과 같은 모양
//   (kind:null · aiStatus:'pending' · source:'kakao')으로 남긴다. 분류는 여기서 한다.
// ★서버에서 분류하지 않는 이유: 프롬프트(동결)·확인 화면·저장 경로를 오늘 적기와 **하나로** 쓰려고.
//   서버에 사본을 두면 한쪽만 고쳐진다(§4.14 브리틀함). 저장도 그대로다 — 초안이 되면 autoCommitPending·
//   doSaveCore 가 평소처럼 저장하고, 원래 기록은 todayPendingRecIds 로 '분류됨' 닫힌다.
// ★'오늘'에 들어올 때 한 번만 돈다(kakaoWanted). 구독이 올 때마다 돌리면, '오늘'을 띄워 둔 채 자리를 비운
//   PC 가 카톡 기록을 저장 안 된 초안으로 집어 가 휴대폰에선 안 보이게 된다.
// ★기준일은 오늘이 아니라 **보낸 날**(r.date) — 저녁에 "어제"라고 보낸 걸 다음 날 정리하면 하루가 밀린다.
// ★"저장해줘"·"아까 그거 지워" 같은 명령은 실행하지 않는다. 카톡에선 무엇을 가리키는지 이 화면이 모른다 —
//   'failed' 로 남겨 '정리 안 된 기록'에서 소장이 고르게 한다(지우는 쪽으로 기울지 않는다).
// ponytail: 두 기기에서 같은 순간(분류 1~2초 안)에 '오늘'을 열면 같은 기록을 둘 다 정리해 두 벌이 될 수 있다.
//   유실보다 중복이 낫다(§4.20). 실제로 겪으면 records 에 claimedAt 트랜잭션을 걸 것.
// ponytail: 한 건씩 차례로 돈다(건당 1~3초). 며칠 밀려 수십 건이면 그만큼 '정리하는 중'이 길어진다 —
//   그때는 동시 호출 수에 상한을 두고 병렬로.
let kakaoWanted = false;
function classifyKakaoInbox() {
    if (!kakaoWanted || state.todayFeedState.unsorted_byStatus !== 'ok') return;   // 첫 스냅샷 전엔 '없다'를 모른다
    // 첫 스냅샷이 오기 전에 다른 탭으로 옮겼으면 하지 않는다 — 보지 않는 화면에 초안을 쌓지 않는다(다시 들어오면 한다)
    if (!document.getElementById('tabToday')?.classList.contains('active')) return;
    const open = new Set(state.todayPendingRecIds);
    const todo = (state.todayUnsorted || [])
        .filter(r => r.source === 'kakao' && r.aiStatus === 'pending' && !open.has(r.id))
        .sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));   // 보낸 순서대로
    kakaoWanted = false;
    if (!todo.length) return;
    // 오늘 적기와 같은 줄에 선다 — 앞 입력이 분류 중이면 기다리고, autoCommitPending 도 이걸 기다린다
    const prev = sendInFlight;
    const p = (async () => {
        if (prev) { try { await prev; } catch (e) { /* 앞 건이 실패해도 내 차례는 온다 */ } }
        await runKakaoInbox(todo);
    })();
    sendInFlight = p;
    p.catch(e => console.error('카톡 기록 정리 실패:', e)).finally(() => { if (sendInFlight === p) sendInFlight = null; });
}

async function runKakaoInbox(todo) {
    if (state.todayBusy) { kakaoWanted = true; return; }   // 저장 중 — 저장이 끝나 구독이 다시 오면 그때 한다
    if (isPhone() && mScreen === 'home') setMScreen('review');   // 적는 중(write)이면 끌어가지 않는다
    state.todayBusy = true;
    let n = 0;
    try {
        for (const [i, r] of todo.entries()) {
            state.todayBusyMsg = `카톡으로 보내신 기록을 정리하는 중 (${i + 1}/${todo.length})`;
            renderThread();
            let ex = null, err = '';
            try { ex = await extractItems(r.text, r.date); }
            catch (e) { err = String(e && e.message ? e.message : e); console.warn('카톡 기록 추출 폴백:', err.slice(0, 120)); }
            if (ex && ex.op !== 'add') {
                markRecordAi(r.id, 'failed', `명령(${ex.op})으로 읽힘 — 카톡 기록은 실행하지 않는다`);
                continue;
            }
            markRecordAi(r.id, ex ? 'ok' : 'failed', err);
            // 추출 실패 → 원문 그대로 한 건(오늘 적기와 같은 무중단 강등). 날짜는 보낸 날.
            if (!ex) ex = { op: 'add', items: [{ kind: '일지', summary: r.text, location: '', category: '', dateOffset: 0, dateISO: null, fallback: true }] };
            ex.items.forEach((it) => { it.origin = 'kakao'; });   // 2-30 — 저장 줄에 '카톡' 표시(화면 전용)
            state.todayPendingRecIds.push(r.id);
            addDrafts(ex, r.text, r.id, r.date);
            n++;
        }
    } finally {
        state.todayBusy = false;
        state.todayBusyMsg = '';
    }
    if (n) state.todayMsgs.push({ role: 'ai', content: `카톡으로 보내신 ${n}건을 정리했어요. 확인하고 저장해 주세요.` });
    // 전부 명령이라 초안이 없으면 빈 '분류 확인'에 세워 두지 않는다 — 남은 건 홈의 '정리 안 된 기록'에 있다
    else if (isPhone() && mScreen === 'review' && !state.todayDrafts.length) setMScreen('home');
    renderThread();
    renderTodayFeed();
}

// 대상 1건 확정 후 명령 실행 분기 (음성 1건 매칭·후보 선택 공용)
function startCommand(op, a, newText) {
    if (op === 'delete') { applyDelete(a); return; }
    if (newText) { applyEdit(a, newText, true); return; } // 대상을 AI가 추론 → 바꾸기 전 확인
    // 새 내용을 안 말함 → 수정 대기 모드 (입력창에 현재 내용을 채워 그 자리에서 고치게)
    const input = document.getElementById('todayInput');
    if (keepTyped(input)) return;
    state.todayPending = a;
    if (input) { input.value = a.line; autoGrow(); input.focus(); }
    renderThread();
}

// 입력칸에 새로 쓰던 글이 있으면 고치기가 그 칸을 덮지 않는다 (2026-10-14 QA U01 — 덮여서 사라졌다).
// 수정 대기 중인 칸은 고치던 줄이라 덮어도 된다.
function keepTyped(input) {
    if (!input || !input.value.trim() || state.todayPending) return false;
    uiToast('쓰시던 글이 있어요. 먼저 보내거나 지운 뒤 고쳐 주세요.', 'info', 4000);
    input.focus();
    return true;
}

// AI가 과하게 쪼갠 경우 특정 항목만 제거 (여러 건일 때만 ✕ 노출)
export function removeTodayDraftItem(el) {
    const i = Number(el.dataset.idx);
    if (Number.isInteger(i)) state.todayDrafts.splice(i, 1);
    state.todayDraftEditIdx = null; // 인덱스가 밀리므로 편집 중이던 칸은 닫는다
    renderThread();
}

// ✏️ → 그 항목의 내용만 그 자리에서 고치기 (전체 다시 말하기 부담 제거)
export function editTodayDraftItem(el) {
    if (state.todayBusy) return;
    state.todayDraftEditIdx = Number(el.dataset.idx);
    renderThread();
    const ta = document.querySelector('.tdy-item-editta');
    if (ta) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
        // renderThread가 innerHTML로 다시 그리므로 리스너는 열 때마다 새로 단다 (Enter=확인, IME 조합 무시)
        ta.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                commitTodayDraftItem();
            }
        });
    }
}
export function commitTodayDraftItem() {
    const ta = document.querySelector('.tdy-item-editta');
    const i = state.todayDraftEditIdx;
    if (ta && i != null && state.todayDrafts[i]) {
        const v = ta.value.trim();
        if (v) state.todayDrafts[i].summary = v.slice(0, 300); // 비우면 원래 내용 유지
        // 내용이 바뀌면 '이미 접수된 민원' 표시는 낡은 사실이 된다. 다시 확인하게 비운다.
        state.todayDrafts[i].dup = false;
    }
    state.todayDraftEditIdx = null;
    renderThread();
}

export function fixTodayDraft() {
    if (state.todayBusy || !state.todayDrafts.length) return;
    const input = document.getElementById('todayInput');
    if (keepTyped(input)) return;
    state.todayPending = null; // 고치기는 초안 재작성 의도 — 수정 대기가 입력을 가로채면 안 됨
    if (input) { input.value = state.todayDraftRaw; autoGrow(); input.focus(); }
    state.todayDrafts = [];
    if (!inspectionSaveNotice) state.todayInspection = null; // 저장을 확인하지 못한 점검은 남긴다.
    renderThread();
}

// 연속 입력 대응: "저장할까요?"에 답 안 하고 계속 입력하는 흐름 — 새 입력이 오거나
// 탭을 떠나면 이전 초안을 자동 확정한다. 사흘 이상 과거가 섞였으면 자동 저장하지 않음
// (그 경우는 확인창이 필요한 위험 케이스라 수동 저장 때 묻는다). 실패 시 초안 보존(M1).
export async function autoCommitPending({ waitForSend = true } = {}) {
    // 추출이 아직 돌고 있으면 끝날 때까지 기다린다 — 예전엔 여기서 그냥 돌아가서,
    // 분류가 느린 동안 탭을 옮기면 초안이 통째로 유실됐다(2026-08-26).
    // 실패해도 그냥 진행한다: 추출이 실패해도 원문 그대로 초안이 남기 때문이다(무중단 §4.14).
    if (waitForSend && sendInFlight) { try { await sendInFlight; } catch (e) { /* 초안은 남는다 */ } }
    if (!state.todayDrafts.length || state.todayBusy) return;
    if (state.todayDraftEditIdx != null) commitTodayDraftItem();
    const oldest = state.todayDrafts.reduce((a, d) => Math.min(a, diffFromToday(d.date)), 0);
    if (oldest < -2 || Object.keys(state.todayInspection || {}).some(date => diffFromToday(date) < -2)) {
        // ★조용히 넘기지 않는다(2026-08-26). 보류 자체는 유지한다 — 사흘 이상 지난 일지를
        //   오인식으로 조용히 바꾸는 쪽이 더 위험하다. 다만 아무 말 없이 안 저장하면
        //   소장은 "적었는데 없다"로 겪는다. 오늘 실제로 그 사고가 났다.
        uiToast('지난 날짜가 섞여 있어 아직 저장하지 않았어요. 오늘 적기에서 확인해 주세요.', 'info', 5000);
        return;
    }
    // ★이미 접수된 민원과 같다고 **표시된** 초안이 있으면 자동으로 확정하지 않는다 (2-20 B).
    //   여기선 **묻지 않는다** — 탭을 옮기거나 창을 닫는 중에 뜨는 확인창은 소장이
    //   못 본 채 지나간다. 보류하고 알리기만 하고, 판단은 '오늘 적기'에서 저장을 누를 때 받는다.
    //   사흘-과거 보류와 같은 태도다: 조용히 넘기지도, 묻지도 않는다.
    // ★여기서는 **새로 조회하지 않는다.** 이 경로는 창을 닫거나 앱을 전환할 때
    //   초안이 통째로 사라지는 것을 막는 자리라(§4.14), 그 앞에 서버 왕복(천장 8초)을
    //   끼우면 **유실을 막으려던 장치가 유실의 원인**이 된다. 입력 직후에 도는 조회가
    //   이미 표시를 붙였으면 여기서 걸리고, 아직 안 끝났으면 그냥 저장된다 —
    //   중복보다 유실이 나쁘므로 모를 때 기울어야 할 쪽이 그쪽이다(§4.20).
    if (state.todayDrafts.some((d) => d.dup && d.kind === '민원')) {
        renderThread();
        uiToast('같은 내용의 민원이 이미 있어 아직 저장하지 않았어요. 오늘 적기에서 확인해 주세요.', 'info', 5000);
        return;
    }
    await doSaveCore();
    return true;   // 저장을 시도했다 — 표준일지가 이걸 보고 다시 읽는다(stdlog.holdForTodaySave)
}

// 초안 일괄 저장 본문 — saveTodayDraft(수동)와 autoCommitPending(자동 확정)이 공유
async function doSaveCore() {
    const drafts = state.todayDrafts;
    if ((!drafts.length && !state.todayInspection) || state.todayBusy) return;
    {
        state.todayBusy = true;
        state.todayBusyMsg = '저장하는 중';
        renderThread();
        // M1: 저장 성공한 draft 추적 — 뒤쪽이 실패해도 재시도 시 성공분이 중복 등록되지 않게
        const savedSet = new Set();
        try {
            // 민원은 건별 add, 일지는 날짜별로 묶어 append. 저장 성공한 것만 앵커로 남긴다.
            const savedAnchors = [];
            const logsByDate = new Map();
            for (const d of drafts) {
                if (d.kind === '민원') { savedAnchors.push(await addComplaint(d)); savedSet.add(d); }
                else (logsByDate.get(d.date) || logsByDate.set(d.date, []).get(d.date)).push({ line: lineOf(d), category: d.category, src: d });
            }
            for (const [date, items] of logsByDate) {
                const logId = await appendLogLines(date, items);
                items.forEach(it => savedSet.add(it.src));
                // 폴백 저장 등으로 한 draft가 여러 줄일 수 있음 — 실제 저장 줄 단위로 앵커
                // (통짜 앵커면 findLogLine이 못 찾아 수정/삭제 버튼이 죽는다)
                for (const it of items) for (const line of it.line.split('\n').filter(s => s.trim())) {
                    savedAnchors.push(mkAnchor({ kind: '일지', logId, logDate: date, line, category: it.category, date, inputId: (it.src && it.src.inputId) || null, at: timeLabel(),
                        origin: (it.src && it.src.origin) || '', fallback: !!(it.src && it.src.fallback) }));
                }
            }

            // 붙여 둔 사진도 같이 올린다. 실패해도 글 저장은 이미 끝났으므로 초안만 남긴다
            // (여기서 throw 하면 저장된 글까지 실패로 보여 사용자가 다시 쓰게 된다).
            // ★사진은 '오늘'이 아니라 **줄이 저장된 날짜**에 붙인다. "어제 506호 조치했어"처럼
            //   과거로 저장되면 줄은 어제 문서, 사진은 오늘 문서로 갈라져 증빙이 따로 논다.
            //   날짜가 여러 개 섞이면 어느 날 사진인지 알 길이 없어 오늘로 둔다(추측 금지).
            const logDates = [...logsByDate.keys()];
            const photoDate = logDates.length === 1 ? logDates[0] : getTodayStr();
            let nPhoto = 0;
            try { if (drafts.length) nPhoto = await withTimeout(flushTodayPhotos(photoDate), PHOTO_CAP_MS, '__CAPPED__'); }
            catch (e) {
                console.error('사진 저장 실패:', e);
                const capped = String(e && e.message) === '__CAPPED__';
                uiToast(capped
                    ? '글은 저장했지만 사진이 아직 올라가는 중이에요. 업무 기록에서 확인해 주세요.'
                    : '글은 저장했지만 사진은 못 올렸어요. 다시 눌러 주세요.', capped ? 'info' : 'error', 6000);
            }

            const nComp = drafts.filter(d => d.kind === '민원').length;
            const nLog = drafts.length - nComp;
            const msg = [nLog && `일지 ${nLog}건`, nComp && `민원 ${nComp}건`, nPhoto && `사진 ${nPhoto}장`]
                .filter(Boolean).join(' · ');
            state.todayDrafts = [];
            // ★P0-4: 초안이 개별 기록으로 다 갈라져 저장됐으니 '원본 즉시 저장' 문서를 닫는다.
            //   지우지 않는다 — 원문은 recordRaw 에 남고, 같은 inputId 로 따라갈 수 있다.
            if (drafts.length && state.todayPendingRecIds.length) {
                closePendingRecords(state.todayPendingRecIds, '분류됨 — 개별 기록으로 저장');
                state.todayPendingRecIds = [];
            }
            // 날짜별 점검은 저장을 확인한 것만 뺀다. 먼저 저장된 일지·민원·사진은 재시도에 포함하지 않는다.
            const inspections = Object.entries(state.todayInspection || {});
            const outcomes = await Promise.allSettled(inspections.map(([date, slots]) => saveInspectionDraft(date, slots)));
            const errors = outcomes.filter(result => result.status === 'rejected');
            const nInspection = inspections.length - errors.length;
            const slow = errors.some(result => result.reason?.message === INSPECTION_SLOW);
            for (const { reason } of errors) console.error('시설물 점검 저장 확인 실패:', reason);
            if (!Object.keys(state.todayInspection || {}).length) state.todayInspection = null;
            inspectionSaveNotice = slow
                ? '시설물 점검 저장 확인이 늦어요. 점검 다시 저장을 눌러 진행을 확인해 주세요.'
                : errors.length ? '시설물 점검을 저장하지 못했어요. 남은 점검을 다시 저장해 주세요.' : '';
            if (drafts.length) entryDone('today', savedAnchors.length);
            // counts — 휴대폰 '저장 완료' 화면이 읽는다(문구를 다시 파싱하지 않으려고)
            if (savedAnchors.length || nPhoto || (!errors.length && nInspection)) {
                state.todayMsgs.push({ role: 'saved', head: msg ? `${msg} 저장했어요.` : '시설물 점검을 저장했어요.',
                    keys: savedAnchors.map(a => a.k), counts: { log: nLog, comp: nComp, photo: nPhoto, inspection: nInspection } });
            }
            if (inspectionSaveNotice) uiToast(inspectionSaveNotice, slow ? 'info' : 'error', 6000);
            else uiToast(drafts.length ? '저장되었습니다.' : '시설물 점검을 저장했어요.');
            refreshSiteSummary().catch(() => {}); // 본사 관제뷰 캐시 갱신(실패해도 저장은 이미 끝남)
        } catch (e) {
            console.error('간편기록 저장 오류:', e);
            // M1: 성공분은 초안에서 제거 — "다시 저장"이 실패분만 다시 시도하게
            if (savedSet.size) {
                state.todayDrafts = state.todayDrafts.filter(d => !savedSet.has(d));
                // ★부분 실패 — 아직 못 저장한 초안이 딸린 입력은 **열어 둔다.**
                //   닫아 버리면 그 원문이 P0-6 목록에서도 사라져 조용히 새는 길이 된다.
                const stillOpen = new Set(state.todayDrafts.map(d => d.inputId).filter(Boolean));
                const done = state.todayPendingRecIds.filter(id => !stillOpen.has(id));
                if (done.length) closePendingRecords(done, '분류됨 — 개별 기록으로 저장');
                state.todayPendingRecIds = state.todayPendingRecIds.filter(id => stillOpen.has(id));
                state.todayMsgs.push({ role: 'ai', content: `일부(${savedSet.size}건)는 저장됐어요. 남은 ${state.todayDrafts.length}건만 다시 저장해 주세요.` });
            } else {
                state.todayMsgs.push({ role: 'ai', content: '저장에 실패했어요. 잠시 후 다시 시도해주세요.' });
            }
        } finally {
            state.todayBusy = false;
            state.todayBusyMsg = '';
            renderThread();
            renderTodayFeed();
        }
    }
}

export async function saveTodayDraft() {
    // 편집 칸이 열린 채 저장을 누르면 쓰던 내용부터 반영 (조용한 유실 방지)
    if (state.todayDraftEditIdx != null) commitTodayDraftItem();
    const drafts = state.todayDrafts;
    if ((!drafts.length && !state.todayInspection) || state.todayBusy) return;
    // ★표시(dup)는 입력 직후 조용히 붙지만, 그 조회는 화면을 안 늦추려고 비동기로 돈다 —
    //   적자마자 저장을 누르면 아직 안 끝나 있다. 저장 직전에 한 번 더 기다려야
    //   '표시는 없는데 중복'인 채 지나가는 자리가 없어진다 (2-20 B).
    //   이미 본 초안은 다시 조회하지 않고(dup 이 붙은 것은 건너뛴다), 못 보면 아무 말도 안 한다.
    await markDuplicateComplaints(drafts);
    renderThread();
    // 어느 한 건이라도 사흘 이상 과거면 확인 (오인식으로 과거 일지가 조용히 바뀌는 사고 방지)
    const minDiff = (a, date) => { const d = diffFromToday(date); return Number.isFinite(d) ? Math.min(a, d) : a; };
    const oldest = Object.keys(state.todayInspection || {}).reduce(minDiff,
        drafts.reduce((a, d) => minDiff(a, d.date), 0));
    const saveWithDateGate = () => (oldest < -2
        ? uiConfirm({ ok: '저장', msg: '사흘 이상 지난 날짜가 있어요. 그대로 저장할까요?' }, () => doSaveCore())
        : doSaveCore());
    // ★막지 않고 묻는다(§4.20). 같은 문장이라도 실제로 별개의 민원일 수 있다("누수 또 났어요") —
    //   증빙 시스템에서는 중복보다 유실이 나쁘다. 판단은 소장이 하고 화면은 사실만 말한다.
    //   확인하면 그대로 새 민원으로 저장하고, 취소하면 저장하지 않는다 — 초안은 그대로 남아
    //   ✕ 로 빼거나 '일지로 바꾸기'를 할 수 있다.
    const dup = drafts.filter((d) => d.dup && d.kind === '민원');
    if (dup.length) {
        const more = dup.length > 1 ? ` 외 ${dup.length - 1}건` : '';
        uiConfirm({ ok: '저장', msg: `같은 내용의 민원이 이미 접수돼 있어요.<br>"${escHtml(lineOf(dup[0]))}"${more}<br>새로 들어온 건이면 저장할까요?` },
            saveWithDateGate);
        return;
    }
    await saveWithDateGate();
}

// ── 탭/진입 ──────────────────────────────────────
export function setTodayTab(el) {
    const pane = document.getElementById('tabToday');
    if (!pane) return;
    pane.dataset.ttab = el.dataset.ttab === 'notice' ? 'notice' : 'record';
    document.querySelectorAll('#tabToday .today-seg button').forEach(b =>
        b.classList.toggle('on', b.dataset.ttab === pane.dataset.ttab));
}

// ★오늘 이미 저장된 기록을 스레드로 되살린다.
//   state.todayMsgs 는 세션 메모리라, 아침에 세 건 적고 점심에 새로고침하면 기록은 남아 있는데
//   화면만 텅 비었다. 소장 눈에는 "적은 게 사라졌다"로 보이고, 하루 대부분을 큰 빈 상자만
//   보게 된다. 채팅이라 아래에서 위로 쌓이는데, 되살릴 게 없으면 영원히 안 쌓인다.
//   ★앵커를 같이 만든다 — 그래야 되살린 줄에서도 '고치기·지우기'가 그대로 동작한다
//     원본 일지 ID를 함께 보관해야 같은 날짜의 다른 일지와 섞이지 않는다.
//   ponytail: 오늘 것만 읽는다(일지 1문서 + 그날 민원). 과거는 '모아보기'가 할 일이다.
let restoreInFlight = false;
async function restoreTodayThread() {
    if (restoreInFlight || state.todayMsgs.length || state.todayDrafts.length) return;   // 이미 대화가 있거나 복원 중이면 건드리지 않는다
    restoreInFlight = true;
    try {
        const date = getTodayStr();
        const [logSnap, compSnap, recs] = await Promise.all([
            aptCol('workLogs').where('date', '==', date).limit(1).get(),
            aptCol('complaints').where('date', '==', date).get(),
            // 원문 말풍선용(12-10). ★덤이다 — 못 읽으면 예전처럼 정리된 줄만 되살린다
            withTimeout(aptCol('records').where('date', '==', date).get(), 8000, '오늘 원문 불러오기 지연')
                .then(snap => snap.docs.map(d => ({ id: d.id, ...d.data() })))
                .catch(e => { console.warn('오늘 원문 말풍선 건너뜀:', e.message); return []; }),
        ]);
        if (state.todayMsgs.length || state.todayDrafts.length) return;   // 기다리는 동안 새 입력이 왔으면 끼어들지 않는다
        const anchors = [];
        if (!logSnap.empty) {
            const meta = logSnap.docs[0].data().meta;
            const byLine = new Map((Array.isArray(meta) ? meta : []).map(m => [m && m.line, m || {}]));
            for (const line of String(logSnap.docs[0].data().content || '').split('\n').map(s => s.trim()).filter(Boolean)) {
                const m = byLine.get(line) || {};
                anchors.push(mkAnchor({ kind: '일지', logId: logSnap.docs[0].id, logDate: date, line, category: lineFacility(m.cat || '', `${line} ${m.loc || ''}`), date, at: m.at || '' }));
            }
        }
        compSnap.forEach(doc => {
            const c = doc.data();
            const ts = c.createdAt && typeof c.createdAt.toDate === 'function' ? c.createdAt.toDate() : null;
            const cLine = c.content || c.title || '';
            anchors.push(mkAnchor({ kind: '민원', id: doc.id, line: cLine,
                                 category: lineFacility(c.category || '', `${cLine} ${c.subjectMain || ''}`), date, status: c.status || '처리중', at: ts ? timeLabel(ts) : '' }));
        });
        if (!anchors.length) return;
        // ★원문 말풍선도 되살린다(12-10 사용자 "카톡 같은 메신저"). 적은 직후엔 '내 말 → 정리 결과'로 보이다가
        //   다시 열면 정리 결과만 남아 대화가 반쪽이었다.
        //   원문 = '원본 즉시 저장' 기록(kind null · inputId 가 자기 ID)의 text — 분류 전이라 친 그대로다(records.js).
        //   정리된 줄은 같은 inputId 를 단 records 로 짝짓는다: 민원은 legacyRef, 일지는 줄 글자.
        //   ★짝이 없는 줄(P0-4 이전 옛 기록·손으로 고친 줄·업무 기록 탭에서 적은 줄)은 예전처럼 맨 위 한 묶음으로 —
        //     원문을 추측해 붙이지 않는다. 그래서 records 가 비면 화면은 예전과 똑같다.
        // ponytail: 같은 글자의 일지 줄이 둘이면 먼저 온 짝부터 쓴다 — 순서가 바뀌어도 둘 다 같은 줄이라 보이는 건 같다.
        const ts = (r) => (r.createdAt && typeof r.createdAt.toDate === 'function' ? r.createdAt.toDate() : null);
        const inputs = new Map(recs.filter(r => r.kind == null && r.inputId === r.id && r.text && !r.deletedAt).map(r => [r.id, r]));
        const kids = recs.filter(r => r.kind && inputs.has(r.inputId) && !r.deletedAt && !r.supersededAt);
        const groups = new Map(), loose = [];
        for (const a of anchors) {
            const i = kids.findIndex(r => r.kind === a.kind
                && (a.kind === '민원' ? r.legacyRef === `complaints/${a.id}` : normLine(r.text) === normLine(a.line)));
            if (i < 0) { loose.push(a.k); continue; }
            const [r] = kids.splice(i, 1);
            if (!groups.has(r.inputId)) groups.set(r.inputId, []);
            groups.get(r.inputId).push(a.k);
        }
        if (loose.length) state.todayMsgs.push({ role: 'saved', head: '오늘 적어 두신 것이에요.', keys: loose, restored: true });
        [...groups.keys()].map(id => inputs.get(id)).sort((x, y) => (ts(x) || 0) - (ts(y) || 0)).forEach(r => {
            const t = ts(r);
            state.todayMsgs.push({ role: 'user', content: r.text, t: t ? timeLabel(t) : '' });
            state.todayMsgs.push({ role: 'saved', head: '', keys: groups.get(r.id), restored: true });
        });
        renderThread();
    } finally {
        restoreInFlight = false;
    }
}

export function onTodayTabEnter() {
    restoreMobileDraft();
    loadHqInbox(renderTodayFeed);
    // AI 함수 예열 — 소장이 글을 다 칠 때쯤엔 컨테이너가 살아 있게. 기다리지 않는다.
    // (Gen2 는 유휴 뒤 첫 호출에서 컨테이너를 새로 띄우느라 수십 초가 든다 — 2026-08-26 신고)
    warmGemini();
    const hd = document.getElementById('todayHdDate');
    if (hd) hd.textContent = dayTitle();
    settleMScreen();
    renderTodayFeed();
    renderThread();
    restoreTodayThread().catch(e => console.error('오늘 기록 불러오기 실패:', e));
    syncElevatorCheckups();
    refreshSiteSummary().catch(() => {}); // 본사 관제뷰 캐시 — '오늘' 탭 진입할 때마다 최신화
    kakaoWanted = true;      // 카톡으로 받아 둔 기록 — 들어올 때마다 한 번(classifyKakaoInbox 주석)
    classifyKakaoInbox();
}

// ── 입력창 ──
// ★Enter 는 **줄바꿈**이다. 전송은 '적기' 버튼으로만 한다 (2026-09-11).
//   예전엔 Enter=전송이라 소장이 줄을 나눌 방법이 없었고, 여러 일을 한 덩어리로 칠 수밖에
//   없었다. 그 한 덩어리가 모델 안에서 서로 간섭해 뜻이 바뀐다(2줄부터 깨짐 — 실측,
//   scripts/measure-batch-interference.mjs). 이제 **줄바꿈은 소장이 직접 나눈 업무 경계**이고,
//   그대로 AI 처리에 넘어간다(extractItems 가 줄을 넘는 조각을 만들지 않는다).
// ★keydown 핸들러를 **지운 것**이 변경의 전부다 — textarea 는 원래 Enter·Shift+Enter 모두
//   줄바꿈을 넣는다. 여기에 Enter 핸들러를 다시 달지 말 것. 달면 경계가 다시 사라진다.
//   (초안 한 줄 고치기 칸 .tdy-item-editta 의 Enter=확인 은 별개다 — 한 줄짜리 편집기라 그대로 둔다)
function autoGrow() {
    const t = document.getElementById('todayInput');
    if (!t) return;
    // 비었으면 CSS 기본 높이로 — 크롬은 빈 칸의 scrollHeight 에 안내 문구(placeholder) 줄 수까지 센다.
    //   좁은 폭에서 문구가 접히면 빈 칸이 5줄로 부풀었다(2026-09-30 실측)
    if (!t.value) { t.style.height = ''; return; }
    t.style.height = 'auto';
    const maxHeight = parseFloat(getComputedStyle(t).maxHeight) || 132;
    t.style.height = Math.min(t.scrollHeight, maxHeight) + 'px';
}
const _todayInput = document.getElementById('todayInput');
if (_todayInput) {
    _todayInput.addEventListener('input', autoGrow);
    _todayInput.addEventListener('input', () => rememberMobileInput(_todayInput));
    // 첫 글자를 친 순간이 '기록 시작'. 저장 완료까지의 실시간을 잰다(AI 대기 포함 — 그게 실제 체감이다)
    _todayInput.addEventListener('input', () => entryStart('today'));
    // 휴대폰 홈 카드는 입력칸의 글을 보여 준다 — 닫은 뒤에 받아쓰기가 끝나 글이 붙는 경우도 여기서 따라온다
    _todayInput.addEventListener('input', () => { if (mScreen === 'home') renderMobile(); });
}

// 떼어 낸 파일들이 쓰는 것
export { inspectionSaveNotice, inspChips, dayTitle, examplesOff, renderThread, classifyKakaoInbox, startCommand, autoGrow };
// 떼어 낸 파일의 함수도 여기서 가져간다 — main.js·navigation.js·worklog.js 는 today 하나만 안다
export {
    switchSavedKind, toggleDraftKind, editSavedItem, deleteSavedItem, toggleComplaintStatus, chooseTodayTarget,
    cancelTodayPending,
} from './todayEdit.js';
export {
    keepUnsortedRecord, dropUnsortedRecord, resolveTodayComplaint, initTodayListeners, renderTodayFeed,
} from './todayFeed.js';
export {
    readMobileTodayDraft, setTodayHeroSlide, openTodayWrite, openTodayVoice, closeTodayWrite, todayReviewBack,
    todayDoneOk, closeTodaySheet, openDraftSheet, sheetDraftKind, sheetDraftSave, sheetDraftRemove,
    undoDraftRemove, openSavedSheet, todaySavedAct, openComplaintSheet, sheetComplaintStatus,
    sheetComplaintSave,
} from './todayPhone.js';
export { toggleTodayMic } from './todayMic.js';
export { lineFacility };
