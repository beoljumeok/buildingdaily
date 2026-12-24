// ============================================
// 오늘 화면 · 챙길 일 — 구독(미해결 민원·법정점검·결재·정리 안 된 기록)과 '오늘 챙길 일' 목록.
// ★today.js 와 서로 부른다. 맨 바깥(파일이 읽히는 순간)에서는 저쪽 함수를 부르지 말 것 — 아직 준비되지 않았을 수 있다.
// ============================================
import { state } from '../store.js';
import { renderInboxNotice, pendingInbox } from './workflow.js';
import { aptCol, auth } from '../api/firebase.js';
import { html, escHtml, uiConfirm, uiToast } from '../utils/dom.js';
import { getTodayStr, fetchWithTimeout, withTimeout, dateKo } from '../utils/date.js';
import { closePendingRecords, discardRecord, unsortedQueries, commitComplaintStatus } from '../api/records.js';
import { setSubscription } from '../subscriptions.js';
import { renderCalendar } from './calendar.js';
import { renderTodayChips } from './todayChips.js';
import { approvalStatus, isRejected, newRejects } from './approvalStatus.js';
import { examplesOff, renderThread, classifyKakaoInbox } from './today.js';
import { shiftDateStr, diffFromToday } from './todayParse.js';
import { appendLogLines } from './todayStore.js';
import { isPhone, syncMobileHeroHeader } from './todayPhone.js';

// ── 피드 소스별 최초 도착 표식 ────────────────────────────────
// ★`[]` 와 `0` 만으로는 '아직 안 왔다' 와 '와 봤더니 0건' 이 구별되지 않는다.
//   2026-09-09 실측: 첫 스냅샷이 10~80초 늦는 회차에 화면이 '오늘은 챙길 일이 없어요' 를 띄웠다
//   — 미해결 민원 11건이 있는 상태에서. 스피너가 아니라 '답' 으로 보여서 소장은 느리다가 아니라
//   "데이터가 사라졌다" 로 겪는다. 그래서 소스마다 도착을 따로 적는다.
//   값: 'ok'(첫 스냅샷 도착) | 'fail'(에러 콜백). 키가 없으면 아직 미도착.
// ★state 에 두는 이유: 모듈 지역 변수면 바깥에서 못 건드려 동작 검증이 불가능하다
//   (scripts/check-today-empty.mjs 가 이 값을 세팅해 renderTodayFeed 를 직접 돌린다).
const FEED_SRC = ['complaints', 'safety', 'events', 'approvals', 'unsorted_byStatus', 'unsorted_byKind'];
const FEED_SLOW_MS = 12000;  // 이 이상 안 오면 문구만 바꾼다. ★도착으로 치지 않는다(§4.13 '느림'과 '실패'는 다르다)
state.todayFeedState = {};
state.todayFeedAt = Date.now();
let feedSlowTimer = null;
const feedOk = (k) => { state.todayFeedState[k] = 'ok'; };
// 에러도 '정해진 상태'다 — 여기서 다시 그리지 않으면 화면이 '불러오는 중' 에 영영 머문다.
const feedFail = (k, err) => { state.todayFeedState[k] = 'fail'; console.error('오늘화면 오류(' + k + '):', err); renderTodayFeed(); };

// ── P0-6 · 정리 안 된 기록의 두 갈래 ───────────────────────────────
// [일지로] 원문을 그대로 그날 일지에 넣는다. AI 를 다시 부르지 않는다 —
//   여기까지 온 건 AI 가 이미 한 번 실패했거나 중단된 것이라, 확실한 쪽으로 건진다.
//   저장은 평소와 같은 경로(appendLogLines)를 탄다. 그 경로가 새 record 를 만들고,
//   원래의 미분류 문서는 '분류됨'으로 닫힌다 — 중복이 안 생긴다.
export function keepUnsortedRecord(el) {
    const r = (state.todayUnsorted || []).find(x => x.id === el.dataset.id);
    if (!r || state.todayBusy) return;
    uiConfirm({ ok: '저장', msg: `"${escHtml(r.text)}"<br>이 내용을 ${escHtml(dateKo(r.date))} 일지로 저장할까요?` }, async () => {
        state.todayBusy = true;
        renderThread();
        try {
            await appendLogLines(r.date, [{ line: r.text, category: '', src: {} }]);
            await closePendingRecords([r.id], '정리 안 된 기록 → 일지로 저장');
            uiToast('일지에 저장했어요.');
        } catch (e) {
            console.error('미분류 기록 저장 실패:', e);
            uiToast('저장하지 못했어요. 잠시 후 다시 눌러 주세요.', 'error');
        } finally {
            state.todayBusy = false;
            renderThread();
            renderTodayFeed();
        }
    });
}

// [지우기] 기록으로 안 남긴다. ★원문(recordRaw)은 지워지지 않는다 — 표시만 바뀐다.
export function dropUnsortedRecord(el) {
    const r = (state.todayUnsorted || []).find(x => x.id === el.dataset.id);
    if (!r || state.todayBusy) return;
    uiConfirm({ ok: '넘기기', msg: `"${escHtml(r.text)}"<br>이 내용은 기록하지 않고 넘길까요?` }, async () => {
        if (await discardRecord(r.id, '정리 안 된 기록 — 소장이 버림')) uiToast('목록에서 뺐어요.');
        else uiToast('처리하지 못했어요. 다시 눌러 주세요.', 'error');
        renderTodayFeed();
    });
}

// 알림에서 민원 카드 탭 → 완료 처리 (확인창에 어느 민원인지 이름 표시 — 오조작 방지)
export function resolveTodayComplaint(el) {
    const id = el.dataset.id;
    const title = el.dataset.title || '이 민원';
    if (!id) return;
    // 제목은 사용자 입력이므로 반드시 escape — uiConfirm은 innerHTML로 넣는다(§3.1). <br>은 정적부라 유지
    uiConfirm({ ok: '완료', msg: `"${escHtml(title)}"<br>이 민원을 완료 처리할까요?` }, async () => {
        try {
            await commitComplaintStatus(id, {     // records 상태도 같은 batch 로 따라간다(2-20)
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
    // ★재구독마다 리셋한다. 로그아웃->재로그인이면 여기로 다시 오는데 표식이 남아 있으면
    //   첫 렌더가 곧바로 '오늘은 챙길 일이 없어요' 를 주장한다(§4.4 의 재구독 함정과 같은 종류).
    state.todayFeedState = {};
    state.todayFeedAt = Date.now();
    clearTimeout(feedSlowTimer);
    feedSlowTimer = setTimeout(renderTodayFeed, FEED_SLOW_MS);  // 문구만 바꾸러 한 번 더 그린다

    setSubscription('todayComplaints', aptCol('complaints').onSnapshot(snap => {   // 상한 없음 — 최근 N건만 읽으면 그 뒤의 미결이 사라진다(QA 12-01 §9 · approvals.js 주석)
        const items = [];
        snap.forEach(doc => {
            const c = doc.data();
            if (c.status !== '완료') items.push({
                id: doc.id,
                title: c.title || (c.content || '').substring(0, 40),
                content: c.content || '',
                subjectMain: c.subjectMain || '',
                memo: c.memo || '',
                date: c.date || '',
                status: c.status || '신규',
                createdAt: c.createdAt,
            });
        });
        items.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
        state.todayComplaints = items;
        feedOk('complaints');
        renderTodayFeed();
    }, err => feedFail('complaints', err)));

    setSubscription('todaySafety', aptCol('legalCheckups').orderBy('date', 'asc').onSnapshot(snap => {   // 상한 없음 — 최근 N건만 읽으면 그 뒤의 미결이 사라진다(QA 12-01 §9 · approvals.js 주석)
        const items = [];
        state.calendarSafety = [];
        snap.forEach(doc => {
            const s = doc.data();
            const item = { id: doc.id, name: s.name || '점검', date: s.date || '', completed: s.completed === true };
            state.calendarSafety.push(item);
            if (s.completed !== true) items.push(item);
        });
        state.todaySafety = items;
        feedOk('safety');
        renderTodayFeed();
        // 달력의 '점검 · ○○' 표시 — 달력이 실패해도 오늘 화면은 이미 그렸다(순서가 그 보장이다)
        try { renderCalendar(); } catch (e) { console.error('calendar safety render', e); }
    }, err => feedFail('safety', err)));

    // 오늘 잡혀 있는 일정(캘린더) — 법정 점검과 성격이 다르다. 점검은 '법으로 정해진 것',
    // 일정은 '내가 잡아 둔 것'이라 둘 다 봐야 하루가 보인다. 오늘 날짜만 읽는다.
    setSubscription('todayEvents', aptCol('events').where('date', '==', getTodayStr()).onSnapshot(snap => {
        const items = [];
        snap.forEach(doc => { const t = String(doc.data().text || '').trim(); if (t) items.push({ id: doc.id, text: t }); });
        state.todayEvents = items;
        feedOk('events');
        renderTodayFeed();
    }, err => feedFail('events', err)));

    // ── P0-6 · 정리 안 된 기록 ────────────────────────────────────────
    // aiStatus 가 pending/failed 이거나 kind 가 null 인 기록. 두 조건을 한 쿼리로 묶을 수
    // 없어(compat SDK 는 OR 이 없다) 둘로 나눠 읽고 ID 로 합친다.
    // ★kind == null 쪽을 빼면 안 된다 — 그 기록은 일지에도 민원에도 안 걸려
    //   '분류 보류'가 조용한 유실이 된다(v0.3 ②의 전제).
    const q = unsortedQueries();
    const unsortedParts = { byStatus: [], byKind: [] };
    const mergeUnsorted = () => {
        const seen = new Map();
        for (const r of [...unsortedParts.byStatus, ...unsortedParts.byKind]) {
            if (r.deletedAt || r.supersededAt) continue;   // 버렸거나 이미 분류돼 닫힌 것
            seen.set(r.id, r);
        }
        state.todayUnsorted = [...seen.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
        renderTodayFeed();
        classifyKakaoInbox();   // '오늘'에 들어와 첫 스냅샷을 기다리던 중이면 지금 정리한다
    };
    for (const key of ['byStatus', 'byKind']) {
        setSubscription(`todayUnsorted_${key}`, q[key].onSnapshot(snap => {
            unsortedParts[key] = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            // ★두 쿼리를 합쳐야 한 답이 된다 — 하나만 온 건 부분 답이라 '없음' 의 근거가 못 된다
            feedOk('unsorted_' + key);
            mergeUnsorted();
        }, err => feedFail('unsorted_' + key, err)));
    }

    setSubscription('todayApprovals', aptCol('approvals').onSnapshot(snap => {   // 상한 없음(approvals.js 주석)
        let n = 0;
        const list = [], rejects = [];
        snap.forEach(doc => {
            const a = doc.data();
            if (isRejected(a)) rejects.push({ id: doc.id, ...a });
            if ((a.status || '대기') === '대기' && a.status !== '임시저장') n++;
            if (a.status !== '임시저장' && a.status !== '완료' && a.status !== '반려') {
                const st = approvalStatus(a, 'manager');
                if (!st.done) list.push({ id: doc.id, ...a, _statusText: st.statusText });
            }
        });
        list.sort((a, b) => (b.timestamp?.seconds || b.timestamp || 0) - (a.timestamp?.seconds || a.timestamp || 0));
        state.todayApprovals = list;
        state.todayRejects = rejects;
        state.todayApprovalCount = n;
        feedOk('approvals');
        renderTodayFeed();
    }, err => feedFail('approvals', err)));
}

export function renderTodayFeed() {
    const feed = document.getElementById('todayFeed');
    if (!feed) return;
    const openGroups = new Set([...feed.querySelectorAll('details[data-feed-group][open]')].map(el => el.dataset.feedGroup));
    const focusedGroup = feed.contains(document.activeElement) && document.activeElement?.matches('summary') ? document.activeElement.parentElement.dataset.feedGroup : null;

    // 섹션 → 목록 → 상태. 예전엔 흰 패널 안에 흰 카드가 최대 10장이었다(카드 안의 카드).
    // 무엇이 급한지는 상자 테두리가 아니라 점 색과 오른쪽 상태 글자가 말한다. (디자인 검토 19·25번)
    const secs = [];
    const groups = { overdue: [], today: [], upcoming: [], reference: [] };
    const inboxNotice = renderInboxNotice();
    // 처리할 본사 알림이 있으면 '오늘 처리·확인할 일', 없으면 지난 알림으로 가는 길만 '참고할 기록'에.
    //   본사가 없는 현장은 renderInboxNotice 가 빈 값이라 아무것도 안 붙는다.
    if (inboxNotice) { secs.push(inboxNotice); groups[pendingInbox().length ? 'today' : 'reference'].push(inboxNotice); }
    // 날짜 표기는 앱 전체가 공용 dateKo 하나를 쓴다(2026-08-22 합의) — 예전엔 여기만 '8/19'로
    //   줄였는데, 화면마다 8/19 · 8.19 · 2026-08-19 로 갈려 같은 날짜가 세 얼굴이었다.
    //   좁은 칸에서 두 글자 손해를 보더라도 읽고 바로 아는 쪽을 택한다.
    const md = dateKo;
    // ref=참고 묶음(지금 할 일이 아님) — 배경 톤을 달리해 '할 일'과 성격을 가른다
    const sec = (key, label, n, rows, more, ref, extra, group) => { const markup = html`<div class="tdy-sec${ref ? ' ref' : ''}${extra ? ' ' + extra : ''}" data-k="${key}">
            <div class="tdy-sec-hd">
                <span>${label}</span>${n ? html`<span class="tdy-sec-n">${n}건</span>` : ''}
            </div>
            ${rows}${more || ''}
        </div>`; groups[group || (ref ? 'reference' : 'today')].push(markup); return markup; };
    // 소장 데스크톱 그룹웨어식(ui-v2)은 묶음 없이 한 표로(시안 '먼저 확인할 일') — 예정된 점검도 접지 않는다
    // ponytail: 창 폭이 901px 을 넘나들면 다음 그리기 때 바뀐다(구독이 자주 다시 그려 실사용엔 충분). 즉시가 필요하면 matchMedia change 에 renderTodayFeed 를 건다
    // 한 표에선 묶음마다 2줄로 자르지 않고 5줄까지 — 넘치면 '나머지 N건' 길은 그대로 남는다
    const flat = document.body.classList.contains('ui-v2') && matchMedia('(min-width: 901px)').matches;
    const LIM = flat ? 5 : 2;
    const GO = html.raw('<span class="tdy-r-go">›</span>');
    // ★잘라낸 나머지는 반드시 길을 남긴다. 섹션 제목의 건수와 보이는 줄 수가 어긋나면
    //   "4건이라더니 2줄뿐"인 화면이 된다 — 소장은 나머지가 어디 갔는지 알 수 없다.
    const moreLink = (total, shown, tab) => total > shown
        ? html`<button type="button" class="tdy-more" data-action="changeTab" data-tab="${tab}">나머지 ${total - shown}건 더 보기 ›</button>`
        : '';


    // ★맨 위 · 정리 안 된 기록 (P0-6)
    //   AI 가 실패했거나 분류가 안 끝난 원문이다. 여기 안 띄우면 어느 목록에도 안 걸려
    //   소장은 "적었는데 없다"로 겪는다 — 오늘 적기의 무중단 강등이 지켜 낸 원문을
    //   화면이 다시 흘려 보내는 셈이다. 그래서 일정·민원보다 위다.
    // ★지금 초안으로 열려 있는 입력(todayPendingRecIds)은 뺀다 — 같은 화면에 '저장'과 '일지로'가 같이 있으면
    //   둘 다 눌러 두 벌이 된다. 카톡 기록은 '오늘'을 열자마자 초안이 되므로(classifyKakaoInbox) 특히 그렇다.
    const openIds = new Set(state.todayPendingRecIds);
    const unsorted = (state.todayUnsorted || []).filter(r => !openIds.has(r.id));
    if (unsorted.length) {
        const rows = unsorted.slice(0, 3).map(r => {
            const why = r.aiStatus === 'failed' ? '정리 실패'
                : r.aiStatus !== 'pending' ? '분류 안 됨'
                : r.source === 'kakao' ? '카톡 · 정리 전' : '정리 중단';
            return html`<div class="tdy-r tdy-r-act">
                <span class="tdy-r-body">
                    <span class="tdy-r-t">${r.text}</span>
                    <span class="tdy-r-sub">${r.date ? md(r.date) : ''} · ${why}</span>
                </span>
                <button type="button" class="tdy-r-done" data-action="keepUnsortedRecord" data-id="${r.id}">일지로</button>
                <button type="button" class="tdy-r-drop" data-action="dropUnsortedRecord" data-id="${r.id}">지우기</button>
            </div>`;
        });
        // tdy-sec-raw = 원문 줄이라 두 줄 자르기를 푼다(styles.css)
        secs.push(sec('일지', '정리 안 된 기록', unsorted.length, rows, '', false, 'tdy-sec-raw'));
    }

    // 0) 오늘 잡힌 일정 — 오늘 하루가 어떻게 생겼는지가 맨 위에 와야 한다
    if ((state.todayEvents || []).length) {
        const rows = state.todayEvents.slice(0, LIM).map(e => {
            return html`<button type="button" class="tdy-r" data-action="changeTab" data-tab="tab1">
                <span class="tdy-r-t">${e.text}</span>${GO}
            </button>`;
        });
        secs.push(sec('일정', '오늘 일정', state.todayEvents.length, rows,
                      moreLink(state.todayEvents.length, LIM, 'tab1')));
    }

    // 1) 미해결 민원 (최근 3건)
    // ★'완료'를 버튼으로 내놓는다. 예전엔 줄 전체가 버튼이고 안내는 섹션 제목에 한 번뿐이라,
    //   ① 누를 수 있다는 걸 모르고 ② 알더라도 제목을 읽으려다 잘못 눌러 완료돼 버릴 수 있었다.
    //   민원 완료는 되돌리기가 비싼 상태 변경이라 "명시적으로 누른 것"이어야 한다.
    if (state.todayComplaints.length) {
        const rows = state.todayComplaints.slice(0, LIM).map(c => {
            return html`<div class="tdy-r tdy-r-act">
                <span class="tdy-r-body">
                    <span class="tdy-r-t">${c.title}</span>
                    <span class="tdy-r-sub">${c.date ? md(c.date) + ' 접수' : '접수일 미지정'}</span>
                </span>
                <button type="button" class="tdy-r-done" data-action="resolveTodayComplaint" data-id="${c.id}" data-title="${c.title}">완료</button>
            </div>`;
        });
        const more = moreLink(state.todayComplaints.length, LIM, 'tab2');
        secs.push(sec('민원', '진행 중 민원', state.todayComplaints.length, rows, more));
    }

    // 2) 법정 점검 — 기한 지남/오늘/예정을 각각 표시하고 전체 목록으로 연결한다.
    const overdue = state.todaySafety.filter(s => diffFromToday(s.date) < 0);
    const todayChecks = state.todaySafety.filter(s => diffFromToday(s.date) === 0);
    const upcomingAll = state.todaySafety.filter(s => diffFromToday(s.date) > 0);
    for (const [group, items] of [['overdue', overdue], ['today', todayChecks], ['upcoming', upcomingAll]]) {
        const safetyRows = items.slice(0, LIM).map(s => {
            const diff = diffFromToday(s.date);
            return html`<button type="button" class="tdy-r" data-action="workflowAction" data-op="evidence" data-id="${s.id}"><span class="tdy-r-body"><span class="tdy-r-t">${s.name}</span><span class="tdy-r-sub"><span class="tdy-pre">기한 </span>${md(s.date)}</span></span><span class="tdy-r-m ${diff <= 7 ? 'urgent' : ''}">${diff < 0 ? '기한 지남' : diff === 0 ? '오늘 마감' : 'D-' + diff}</span>${GO}</button>`;
        });
        if (safetyRows.length) secs.push(sec('점검', '법정 점검', items.length, safetyRows, moreLink(items.length, safetyRows.length, 'tabSafety'), false, '', group));
    }

    // 3) 반려된 문서 — 소장이 고쳐 다시 올려야 하는데 결재함 '반려' 탭을 열어야만 알 수 있었다(12-23). 열어 보면 빠진다.
    const rejects = newRejects(state.todayRejects);
    if (rejects.length) {
        const rows = rejects.slice(0, LIM).map(a => html`<button type="button" class="tdy-r" data-action="changeTab" data-tab="tab6" data-approval-tab="rejected" data-open-id="${a.id}">
            <span class="tdy-r-t">${a.title || '(제목 없음)'}</span><span class="tdy-r-m urgent">반려</span>${GO}
        </button>`);
        secs.push(sec('결재', '반려된 문서', rejects.length, rows, moreLink(rejects.length, LIM, 'tab6')));
    }

    // 3) 결재 대기
    if (state.todayApprovalCount > 0) {
        // 2-30: 소장은 결재하는 쪽이 아니라 올린 쪽이다 — '관리단이 아직 결재 안 한 문서'라고 말한다
        secs.push(sec('결재', '관리단 결재 기다리는 문서', 0, html`<button type="button" class="tdy-r" data-action="changeTab" data-tab="tab6">
            <span class="tdy-r-t">문서 ${state.todayApprovalCount}건</span>
            <span class="tdy-r-m">결재함</span>${GO}
        </button>`));
    }

    // 4) 몇 달째 반복되는 건 — 모아보기까지 안 들어가도 눈앞에 오게(관리단 보고·공사 근거).
    //    worklog.refreshRepeatHints가 state에 채운다(순환 import 회피). 오늘 처리할 일이 아니라
    //    참고 자료라 상단 'N건' 배지에는 넣지 않는다 — 매일 같은 게 떠서 배지가 무의미해진다.
    const HINT_AXIS = { ho: '같은 호실', part: '같은 부위', vendor: '같은 업체' };
    const hintRows = (state.repeatHints || []).slice(0, 1).map(h => html`<button type="button" class="tdy-r tdy-r-tap" data-action="openRepeatTimeline" data-q="${h.key}">
            <span class="tdy-r-t">${h.kind === 'vendor' && !h.key.endsWith('업체') ? h.key + ' 업체' : h.key}</span>
            <span class="tdy-r-m">${HINT_AXIS[h.kind] || ''} · ${h.months}개월간 ${h.hits}건</span>${GO}
        </button>`);
    // 안내 문구는 '진행 중 민원'에만 남긴다 — 거기만 누르는 순간 상태가 바뀌어서(완료 처리)
    // 모르고 누르면 곤란하다. 나머지 줄은 눌러도 그 화면으로 넘어가는 게 전부라,
    // 줄마다 안내를 달면 회색 글자만 늘어난다(실사용 지적).
    if (hintRows.length) secs.push(sec('반복', '몇 달째 반복', 0, hintRows, '', true));

    // 5) 어제 일지 (모아보기에서 지난 달을 보고 있어도 이번 달 캐시 currentMonthLogs 를 우선 본다)
    const yesterday = shiftDateStr(getTodayStr(), -1);
    const yMonth = yesterday.slice(0, 7);
    const recentLogs = (Array.isArray(state.currentMonthLogs) && state.currentMonthLogsMonth === yMonth)
        ? state.currentMonthLogs
        : (!state.logsMonth || state.logsMonth === yMonth ? (state.logsData || []) : []);
    const ylog = recentLogs.find(l => l.date === yesterday && (l.content || '').trim());
    // ★어제 일지가 '있다'는 건 오늘 할 일이 아니다 — 채워져 있으면 줄 자체를 내지 않는다.
    //   오른쪽은 참고 패널이라, 처리할 게 없는 줄이 자리를 먹으면 기록이 밀린다(2026-08-22).
    // 데스크톱 그룹웨어식(flat)에선 뺀다 — 할 일이 아닌 안내 줄이다(12-10 사용자 "이거 빼주삼"). 휴대폰은 그대로.
    if (!flat && !ylog && recentLogs.length) {
        // ponytail: logsData는 worklog의 월 범위 구독이 채운다. 아직 비었으면(로그인 직후·매월 1일)
        //   '비어 있어요'가 오탐이라 줄 자체를 생략. 정확히 하려면 어제 날짜 단건 get 추가.
        secs.push(sec('일지', '어제 일지', 0, html`<div class="tdy-r quiet">
            <span class="tdy-r-t">아직 비어 있어요</span>
            <span class="tdy-r-m">"어제 …"라고 적으면 채워져요</span>
        </div>`, '', true));
    }

    if (!secs.length) {
        // ★'없다' 고 말할 권한은 여섯 소스가 전부 성공적으로 도착한 뒤에만 생긴다.
        //   실패가 하나라도 있으면 남은 게 다 와도 '없음' 이 아니다 — 못 본 것이지 없는 게 아니다.
        //   시간(FEED_SLOW_MS)은 문구만 바꾼다. 기다리다 지쳐 '없음' 으로 넘어가면 처음 버그로 되돌아간다.
        const st = state.todayFeedState || {};
        const failed = FEED_SRC.filter(k => st[k] === 'fail').length;
        const arrived = FEED_SRC.filter(k => st[k] === 'ok').length;
        const slow = Date.now() - (state.todayFeedAt || Date.now()) >= FEED_SLOW_MS;
        const [t, m] = failed ? ['일부 정보를 불러오지 못했어요', '새로고침하면 다시 불러와요']
            : arrived === FEED_SRC.length ? ['오늘은 챙길 일이 없어요', '']
            : slow ? ['연결이 느려요 · 계속 불러오는 중', '']
            : ['오늘 업무를 불러오는 중…', ''];
        secs.push(html`<div class="tdy-r quiet"><span class="tdy-r-t">${t}</span>${m ? html`<span class="tdy-r-m">${m}</span>` : ''}</div>`);
    }
    const groupLabels = { overdue: '기한이 지난 일', today: '오늘 확인할 일', upcoming: '예정된 일', reference: '참고할 기록' };
    const grouped = Object.entries(groups).filter(([, rows]) => rows.length);
    // 데스크톱 한 표(flat)도 머리 'N건'에 안 세는 예정·참고 줄은 작은 제목 아래로 뺀다 — 예전엔 '6건' 아래 11줄이 섞여 나왔다(12-10 점검)
    const later = [...groups.upcoming, ...groups.reference];
    const flatRows = () => html`${secs.filter(s => !later.includes(s))}${['upcoming', 'reference'].map(g => groups[g].length ? html`<h3 class="tdy-flat-sub">${groupLabels[g]}</h3>${groups[g]}` : '')}`;
    feed.innerHTML = flat ? flatRows() : grouped.length ? html`${grouped.map(([group, rows]) => group === 'upcoming' || group === 'reference'
        ? html`<details class="wf-feed-group wf-${group}" data-feed-group="${group}" ${openGroups.has(group) ? html.raw('open') : ''}><summary>${groupLabels[group]}</summary>${rows}</details>`
        : html`<section class="wf-feed-group wf-${group}"><h3>${groupLabels[group]}</h3>${rows}</section>`)}` : html`${secs}`;
    if (focusedGroup) feed.querySelector(`details[data-feed-group="${CSS.escape(focusedGroup)}"] > summary`)?.focus({ preventScroll: true });
    const failedSources = FEED_SRC.filter(k => state.todayFeedState?.[k] === 'fail');
    if (grouped.length && failedSources.length) feed.insertAdjacentHTML('beforeend', html`<p class="wf-error">일부 업무를 불러오지 못했어요. 표시된 목록은 확인된 범위입니다.</p>`);

    // 머리 건수 = 펼쳐 보이는 '기한이 지난 일'·'오늘 확인할 일' 칸 숫자의 합(10-19 UX 점검). 예전엔 보이는 줄 수만 세어
    //   '7건' 바로 아래에 '오늘 일정 4건 · 민원 2건 · 문서 2건'이 나왔다 — 합이 안 맞는 숫자는 믿지 않는다.
    //   접혀 있는 '예정된 일'·'참고할 기록'은 세지 않는다(오늘 챙길 일이 아니다).
    const count = pendingInbox().length + unsorted.length + (state.todayEvents || []).length + state.todayComplaints.length
        + overdue.length + todayChecks.length + rejects.length + (state.todayApprovalCount > 0 ? state.todayApprovalCount : 0);
    const evExcluded = isPhone() && document.body.classList.contains('ui-v2') ? (state.todayEvents || []).length : 0;
    const mobileTotal = Math.max(0, count - evExcluded);
    const cnt = document.getElementById('todayFeedCount');
    if (cnt) cnt.textContent = count > 0 ? `${count}건` : '';
    const mobileCount = document.getElementById('tdmFeedCount');
    if (mobileCount) mobileCount.textContent = mobileTotal > 0 ? `${mobileTotal}건` : '';
    const dot = document.getElementById('todayNoticeDot');
    if (dot) dot.style.display = count > 0 ? '' : 'none';
    renderTodayChips(examplesOff()); // 민원·점검·일지 구독이 늦게 도착해도 칩이 상황을 반영하도록
    renderTodayKpis();
    syncMobileHeroHeader();
}

// 데스크톱 그룹웨어식(ui-v2) 숫자 네 칸 — 오늘 일정·진행 중 민원·결재 대기·다음 법정 점검. 보이기는 CSS 가 정한다(.v2-kpis).
//   피드와 같은 state 를 읽는다 — 숫자가 아래 목록과 어긋나면 안 믿는다. 못 읽은 칸은 '—'(0 이라고 단정하지 않는다)
function renderTodayKpis() {
    const box = document.getElementById('todayKpis');
    if (!box) return;
    const ok = k => state.todayFeedState?.[k] === 'ok';
    const ev = state.todayEvents || [], cp = state.todayComplaints || [];
    const next = (state.todaySafety || []).filter(s => s.date).sort((a, b) => a.date.localeCompare(b.date))[0];
    const d = next ? diffFromToday(next.date) : null;
    const kpi = (tab, l, v, unit, f, pri) => html`<button type="button" class="v2-kpi" data-action="changeTab" data-tab="${tab}"><span class="l">${l}</span><span class="v${pri ? ' p' : ''}">${v}${unit ? html`<small>${unit}</small>` : ''}</span><span class="f">${f}</span></button>`;
    box.innerHTML = html`${kpi('tab1', '오늘 일정', ok('events') ? ev.length : '—', ok('events') ? '건' : '', ev[0] ? '다음 · ' + ev[0].text : '오늘 잡힌 일정 없음', ev.length > 0)}
        ${kpi('tab2', '진행 중 민원', ok('complaints') ? cp.length : '—', ok('complaints') ? '건' : '', '오늘 접수 ' + cp.filter(c => c.date === getTodayStr()).length)}
        ${kpi('tab6', '결재 대기', ok('approvals') ? state.todayApprovalCount : '—', ok('approvals') ? '건' : '', '결재함에서 보기')}
        ${kpi('tabSafety', '다음 법정 점검', !ok('safety') ? '—' : !next ? '없음' : d < 0 ? '기한 지남' : d === 0 ? '오늘' : 'D-' + d, '', next ? next.name + ' · ' + dateKo(next.date) : '등록된 점검 없음')}`;
}

// 승강기 정기검사 만료일을 legalCheckups에 채워 넣는다(functions/elevator.js).
// 서버가 3일 간격으로 스스로 걸러내므로 클라는 탭 들어올 때 그냥 부르면 된다.
// 실패해도 조용히 넘어간다 — 이건 '있으면 좋은' 자동 채움이지 화면이 죽을 이유가 아니다(§4.11).
// 갱신되면 onSnapshot 구독이 알아서 알림 카드를 다시 그린다.
let elevatorSyncTried = false;
async function syncElevatorCheckups() {
    if (elevatorSyncTried) return;
    elevatorSyncTried = true;
    try {
        const user = auth.currentUser;
        if (!user) return;
        const token = await withTimeout(user.getIdToken(), 10000, '로그인 확인 지연');
        await fetchWithTimeout('https://us-central1-buildingdaily-app.cloudfunctions.net/syncElevatorCheckups', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        }, 63000); // 서버 timeoutSeconds(60)보다 크게 — api/gemini.js와 같은 이유
    } catch (e) {
        console.error('승강기 검사일 동기화 건너뜀:', e);
    }
}

export { syncElevatorCheckups };
