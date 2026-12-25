import { state } from '../store.js';
import { db, aptCol } from '../api/firebase.js';
import { escHtml, html, uiAlert, uiConfirm, showLoading, hideLoading, uiToast } from '../utils/dom.js';
import { dateKo } from '../utils/date.js';
import { restoreExpenseFromRawData } from './expenses.js';
import { fitExpensePaper } from './expensePaper.js';
import { restoreDocFromRawData } from './docs.js';
import { restoreNoticeFromRawData } from './notice.js';
import { fitMeetOnePage } from './meetings.js';
import { setSubscription } from '../subscriptions.js';
import { syncMaintFromApprovals } from './maintAutogen.js';
import { refreshSiteSummary } from './summary.js';
import { approvalStatus, newRejects, isRejected, markRejectSeen } from './approvalStatus.js';
import { approvalDocumentKind, snapshotApproval, logApprovalChange, listRevisions } from '../api/approvalRevisions.js';

// ============================================
// 결재 관련
// ============================================

function sanitizeStoredHtml(html) {
    const template = document.createElement('template');
    template.innerHTML = html || '';

    const allowedTags = new Set([
        'DIV', 'SPAN', 'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U',
        'TABLE', 'TBODY', 'THEAD', 'TR', 'TD', 'TH',
        'IMG', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'
    ]);
    const allowedAttrs = new Set([
        'style', 'class', 'colspan', 'rowspan', 'src', 'alt', 'width', 'height', 'id'
    ]);

    // 안쪽이 '읽을 글'이 아닌 태그 — 벗기면 원문이 본문 글자로 튀어나온다.
    // ★2026-08-24 실사용 장애: 지출품의서를 임시저장함에서 열면 @media print 규칙이
    //   문서 맨 위에 통째로 글자로 찍혔다. 아래 unwrap(텍스트로 치환)이 <style>에도
    //   그대로 걸렸기 때문이다.
    const dropWhole = new Set(['SCRIPT', 'NOSCRIPT', 'TEMPLATE', 'TITLE', 'LINK', 'META', 'HEAD', 'IFRAME', 'OBJECT', 'EMBED']);
    // <style>은 지우지 않고 살린다 — printDoc이 이 DOM을 그대로 인쇄해서, 없으면
    //   첨부 사진 크기 같은 인쇄 전용 규칙(§4.9)이 통째로 빠진다.
    //   다만 CSS는 style="" 속성과 달리 **남의 요소까지** 건드릴 수 있어 두 가지만 막는다:
    //   외부 요청(@import·url())과 옛 IE 표현식. 우리 생성 CSS에는 셋 다 없다(실측).
    const CSS_UNSAFE = /@import|url\s*\(|expression\s*\(|javascript:/i;

    const walk = (node) => {
        Array.from(node.children).forEach((child) => {
            if (dropWhole.has(child.tagName)) { child.remove(); return; }
            if (child.tagName === 'STYLE') {
                if (CSS_UNSAFE.test(child.textContent || '')) child.remove();
                return;   // 살리든 지우든 안쪽은 더 볼 것이 없다
            }
            if (!allowedTags.has(child.tagName)) {
                child.replaceWith(document.createTextNode(child.textContent || ''));
                return;
            }

            Array.from(child.attributes).forEach((attr) => {
                const name = attr.name.toLowerCase();
                if (name.startsWith('on') || !allowedAttrs.has(name)) {
                    child.removeAttribute(attr.name);
                    return;
                }

                if (name === 'src' && !/^(https?:|data:image\/|blob:)/i.test(attr.value.trim())) {
                    child.removeAttribute(attr.name);
                }
            });

            walk(child);
        });
    };

    walk(template.content);
    return template.innerHTML;
}

function setSanitizedHtml(elementId, html) {
    const root = document.getElementById(elementId);
    root.innerHTML = sanitizeStoredHtml(html);
    // 저장된 data-action 은 정제에서 지워진다(허용 목록 그대로). 정제 '뒤에' 사진에만 공통 뷰어를 건다 —
    //   viewerGroup 이 문서 안 사진(본문·붙임)을 한 묶음으로 넘기게 한다(main.js openImageViewer).
    root.dataset.viewerGroup = elementId;
    root.querySelectorAll('img').forEach(img => { img.dataset.action = 'openImageViewer'; });
}

// 문서 맨 바깥 요소에 어절 단위 줄바꿈(10-19) — 10-19 이전에 저장된 기안·지출품의서·이전 판은 글자 단위로 줄이 꺾인다.
//   칸(.hwp-preview)이 아니라 문서 안에 직접 걸어야 [인쇄]도 같이 간다(printApproval 이 이 칸의 innerHTML 을 그대로 인쇄).
//   새 문서는 이미 들고 있다(docs.js · expenses.js · notice.js)
function keepWordsInDoc(elementId) {
    [...document.getElementById(elementId).children].forEach(el => {
        if (el.tagName !== 'STYLE') { el.style.wordBreak = 'keep-all'; el.style.overflowWrap = 'anywhere'; }
        // 기안 바깥 틀 — 쪽마다 테두리를 닫는다(docs.js buildOfficialDocHtml 과 한 쌍, 11-05). 테두리 없는 틀(첨부 사진 칸 등)은 그대로
        if (el.style.borderTopWidth) el.style.boxDecorationBreak = el.style.webkitBoxDecorationBreak = 'clone';
    });
    void fitExpensePaper(document.getElementById(elementId)).catch(error => console.error(error.message));
}

function loadApprovals() {
    // 상태는 색이 아니라 글자로 말한다(2026-08-22 합의). 색 띠·색 배지·둥근 알약을 걷고,
    // 목록은 카드가 아니라 행으로 둔다 — 항목을 가르는 데는 아래 실선 하나면 충분하다.
    // '내 차례'는 색이 아니라 순서로 드러낸다(맨 위 묶음).
    // 날짜는 공용 dateKo 하나로 — 화면마다 다른 표기를 만들지 않는다(utils/date.js)
    //
    // ★결재 조회에 건수 상한(limit)을 걸지 말 것 (2026-12-02, QA 12-01 §4·§9).
    //   최신 50건만 읽었더니 완료 문서가 50건 쌓이는 순간 그보다 오래된 '대기'가 결재함·이번 주·현황판에서
    //   조용히 사라졌다. 결재가 꾸준히 쌓이는 현장이면 곧 닿는 수였다. 결재함·이번 주·소장 현황판·오늘 알림
    //   네 곳이 같은 규칙이다(scripts/check-approvals-no-cap.mjs 가 지킨다). 본사 집계는 functions/approvalTotals.js.
    //   ponytail: 현장의 결재 전량을 구독한다 — 수백 건까지는 무리 없다.
    //   천 건대가 되면 '대기·임시저장' 쿼리 + 최근 N건 쿼리를 합쳐 읽는 쪽으로 바꿀 것.

    setSubscription('approvals', aptCol("approvals").orderBy("timestamp", "desc").onSnapshot(snapshot => {
        state.approvalsData = [];
        const draftContainer = document.getElementById('draftListContainer');

        const pendingCards = [];
        const myTurnCards = [];   // 내 결재를 기다리는 건 — 제목 없이 맨 위로 올린다(12-06 '내 차례' 묶음 제목 걷음)
        const finalizedCards = [];
        const rejectedCards = [];   // 12-06: 완료와 갈랐다 — 반려는 소장이 고쳐 다시 올릴 것이라 따로 찾게
        const draftCards = [];

        snapshot.forEach(doc => {
            const data = doc.data(); data.id = doc.id; state.approvalsData.push(data);

            const isExpense = !!(data.rawData && data.rawData.expTitle) || data.type === 'expense';
            const isNotice = data.type === 'notice' || !!(data.rawData && data.rawData.type === 'notice');   // 2-30 관리단 회장 명의 공고
            const kind = isExpense ? 'expense' : 'official';   // 걸러보기(기안/지출)에서는 공고를 기안 쪽에 둔다
            const kindLabel = isExpense ? '지출' : isNotice ? '공고' : '기안';

            if (data.status === '임시저장') {
                if (state.currentUserRole === 'manager') {
                    draftCards.push(html`
                        <div class="appr-row" role="button" tabindex="0" data-action="viewApproval" data-id="${data.id}" data-kind="${kind}">
                            <div style="min-width:0;">
                                <div class="appr-ttl">${data.title}</div>
                                <div class="appr-meta">${kindLabel} · ${dateKo(data.date)}</div>
                            </div>
                            <span class="appr-stat">임시저장</span>
                        </div>`);
                }
            } else {
                const { statusText, myTurn, done } = approvalStatus(data, state.currentUserRole);
                const rejected = done && statusText === '반려';
                // 찾기 칸이 보는 글 — 화면에서만 계산한다(저장하지 않는다)
                const q = [data.title, data.rawData?.docNo, kindLabel, data.date, dateKo(data.date)].filter(Boolean).join(' ').toLowerCase();
                const isOfficer = state.currentUserRole === 'vp' || state.currentUserRole === 'president';
                const kindFull = isExpense ? '지출품의' : isNotice ? '공고' : isOfficer ? '공문' : '공문 기안';
                const v3State = rejected ? 'rejected' : done ? 'done' : myTurn ? 'mine' : 'pending';
                const v3Md = /^\d{4}-\d{2}-\d{2}$/.test(data.date || '') ? data.date.slice(5).replace('-', '.') : dateKo(data.date);
                const v3Days = data.date ? Math.max(0, Math.floor((Date.now() - new Date(data.date + 'T00:00:00').getTime()) / 864e5)) : NaN;
                const v3DayLbl = Number.isFinite(v3Days) ? (v3Days === 0 ? '오늘' : `${v3Days}일`) : '';
                const waitWho = myTurn ? (state.currentUserRole === 'vp' ? '부회장' : '회장') : (data.vpStatus !== '승인' ? '부회장' : '회장');
                let v3KickerText = '';
                let v3KickerCls = '';
                if (rejected) {
                    v3KickerText = `반려 · ${kindFull}`;
                    v3KickerCls = 'late';
                } else if (!done) {
                    if (isOfficer && myTurn) {
                        v3KickerText = `내 차례${v3DayLbl ? ' ' + v3DayLbl : ''} · ${kindFull}`;
                        v3KickerCls = v3Days >= 30 ? 'mine late' : 'mine';
                    } else {
                        v3KickerText = `${kindFull} · ${waitWho} 대기${v3DayLbl ? ' ' + v3DayLbl : ''}`;
                    }
                }
                const v3SubText = done
                    ? `${rejected ? '반려 · 기안 ' : '최종 승인 '}${v3Md}${data.editedAfterApproval ? ' · 승인 후 수정됨' : ''}`
                    : `${isOfficer ? '기안 관리소장 · ' : '기안 '}${v3Md}${data.editedAfterApproval ? ' · 승인 후 수정됨' : ''}`;
                const v3Amt = Number(String(data.rawData?.expAmount ?? '').replace(/[^0-9.-]/g, ''));
                const v3Right = (Number.isFinite(v3Amt) && v3Amt > 0)
                    ? html`<span class="appr-v3-amt">${v3Amt.toLocaleString('ko-KR')}원</span>`
                    : (!done
                        ? html`<span class="appr-v3-pill${isOfficer && myTurn ? ' mine' : ''}">${isOfficer && myTurn ? '승인하기' : '열기'}</span>`
                        : html`<span class="appr-v3-go" aria-hidden="true">›</span>`);

                const card = html`
                    <div class="appr-row" role="button" tabindex="0" data-action="viewApproval" data-id="${data.id}" data-kind="${kind}" data-q="${q}" data-v3-state="${v3State}">
                        <span class="appr-c appr-c-kind">${isExpense ? '지출품의' : isNotice ? '공고' : '공문'}</span>
                        <div style="min-width:0;">
                            ${v3KickerText ? html`<div class="appr-v3-kicker ${v3KickerCls}">${v3KickerText}</div>` : ''}
                            <div class="appr-ttl">${data.title}</div>
                            <div class="appr-meta">${kindLabel} · ${dateKo(data.date)}${data.editedAfterApproval ? ' · 승인 후 수정됨' : ''}</div>
                            <div class="appr-v3-sub">${v3SubText}</div>
                        </div>
                        <span class="appr-c appr-c-amt">${Number(data.rawData?.expAmount) ? Number(data.rawData.expAmount).toLocaleString('ko-KR') + '원' : '—'}</span>
                        <span class="appr-c appr-c-date">${dateKo(data.date)}</span>
                        <span class="appr-side"><span class="appr-stat${myTurn ? ' mine' : ''}">${statusText}</span></span>
                        ${html.raw(ofcStatusHtml(data, myTurn, done, statusText))}
                        <span class="appr-v3-right">${v3Right}</span>
                    </div>`;

                if (rejected)             rejectedCards.push(card);
                else if (done)            finalizedCards.push(card);
                else if (myTurn)          { card.date = data.date || ''; myTurnCards.push(card); }
                else                      pendingCards.push(card);
            }
        });

        const pendingEl   = document.getElementById('approvalPendingContainer');
        const finalizedEl = document.getElementById('approvalFinalizedContainer');
        const rejectedEl  = document.getElementById('approvalRejectedContainer');
        // 내가 결재할 문서를 맨 위로 — 색 대신 순서. 묶음 제목은 걷었다(12-06 사용자: '내 차례' 별로).
        //   상태 글자 '결재 요청'(굵게)이 그 자리를 말한다.
        // 결재할 문서는 기다린 날 긴 순(시안 — 오래 묵은 것이 맨 위)
        myTurnCards.sort((a, b) => String(a.date).localeCompare(String(b.date)));
        if (pendingEl) pendingEl.innerHTML = (myTurnCards.length + pendingCards.length)
            ? html`${THEAD}${myTurnCards}${pendingCards}`
            : html`<p class="appr-empty">진행중인 문서가 없습니다.</p>`;
        if (finalizedEl) finalizedEl.innerHTML = finalizedCards.length
            ? html`${THEAD}${finalizedCards}`
            : html`<p class="appr-empty">완료된 문서가 없습니다.</p>`;
        if (rejectedEl) rejectedEl.innerHTML = rejectedCards.length
            ? html`${THEAD}${rejectedCards}`
            : html`<p class="appr-empty">반려된 문서가 없습니다.</p>`;
        applyApprovalSearch();   // 목록이 다시 그려져도 찾던 말은 유지
        state.approvalCounts = { pending: myTurnCards.length + pendingCards.length, mine: myTurnCards.length, finalized: finalizedCards.length, rejected: rejectedCards.length };
        renderApprovalHead();

        const pendingCount   = document.getElementById('approvalTabCountPending');
        const finalizedCount = document.getElementById('approvalTabCountFinalized');
        const rejectedCount  = document.getElementById('approvalTabCountRejected');
        if (pendingCount)   pendingCount.textContent   = myTurnCards.length + pendingCards.length;
        if (finalizedCount) finalizedCount.textContent = finalizedCards.length;
        if (rejectedCount)  rejectedCount.textContent  = rejectedCards.length;

        renderApprovalBadge();

        draftContainer.innerHTML = draftCards.length
            ? html`${draftCards}`
            : html`<p class="appr-empty">임시 저장된 문서가 없습니다.</p>`;

        closeApprovalIfHidden();   // 다른 화면에서 지워졌거나 상태가 바뀌어 다른 탭으로 옮겨 간 문서

        // 최종 승인된 지출품의서 → 보수 이력 자동 생성 (아래 autoCreateMaintFromApprovals 주석 참고)
        autoCreateMaintFromApprovals();
    }));
}

// 9d: 진행중 건수를 사이드바 '문서·결재' 배지 + 문서 탭바 배지에 반영 ('사람이 기다리는 일'만 색)
//   소장은 아직 안 열어 본 반려도 센다(12-23) — 진행중만 세면 반려되는 순간 숫자가 줄어 '끝난 일'처럼 보였다.
function renderApprovalBadge() {
    const n = (state.approvalCounts?.pending || 0) + (state.currentUserRole === 'manager' ? newRejects(state.approvalsData).length : 0);
    const sbBadge = document.getElementById('navApprovalBadge');
    if (sbBadge) { sbBadge.textContent = n; sbBadge.style.display = n ? 'inline-block' : 'none'; }
    document.querySelectorAll('.hub-badge').forEach(b => { b.textContent = n; b.classList.toggle('on', n > 0); });
}

// 열어 둔 결재 문서가 지금 목록에서 안 보이면 상세(본문·승인 버튼)를 닫는다 (QA 12-01 §4).
//   대기 문서를 연 채 '완료' 탭·'지출' 걸러보기로 바꿔도 그 문서의 승인 버튼이 남아, 보고 있지 않은
//   문서에 바로 결재할 수 있었다. 탭·걸러보기·목록 갱신 세 곳에서 부른다.
// ★화면에 보이는지(offsetParent)로 재지 말 것 — 소장 모바일은 상세를 여는 동안 목록 자체를 숨긴다
//   (manager-mobile.css). 그렇게 재면 모바일에서는 목록이 갱신될 때마다 열린 문서가 닫힌다.
function closeApprovalIfHidden() {
    const view = document.getElementById('approvalViewArea');
    const id = view?.dataset.openId;
    if (!view || view.style.display === 'none' || !id) return;
    const row = [...document.querySelectorAll('.appr-row[data-action="viewApproval"]')].find((r) => r.dataset.id === id);
    const box = row?.closest('#approvalPendingContainer, #approvalFinalizedContainer, #approvalRejectedContainer');
    const list = document.getElementById('apprListCard');
    const filteredOut = !!row && !!list?.contains(row)
        && ((list.classList.contains('filter-official') && row.dataset.kind === 'expense')
            || (list.classList.contains('filter-expense') && row.dataset.kind === 'official'));
    if (!row || box?.style.display === 'none' || filteredOut) view.style.display = 'none';
}

// ── 지출품의서 최종 승인 → 보수 이력 자동 생성 ────────────────────────────
// 왜 여기(결재 목록 구독)이고 updateApprovalStatus(승인 클릭)가 아닌가:
//   최종 승인 클릭은 부회장/회장(officer) 브라우저에서 일어나는데, firestore.rules 상
//   maintHistory 쓰기는 isStaff(=소장)만 허용된다. 승인 시점에 만들려 하면 officer 세션에서는
//   무조건 permission-denied 라 기능이 조용히 죽는다. 그래서 '소장 세션이 최종 승인된
//   지출품의서를 관측한 시점'에 만든다. loadApprovals 구독은 로그인 직후 걸리므로(auth.js)
//   소장이 앱을 열면 곧바로 채워지고, 열어둔 채라면 승인되는 즉시 채워진다.
const MAINT_AUTOGEN_SINCE = new Date('2026-08-05T00:00:00+09:00');
const maintAutogenTried = new Set();

function autoCreateMaintFromApprovals() {
    // 보안규칙상 maintHistory 를 쓸 수 있는 건 소장뿐 — 다른 역할에서는 시도조차 하지 않는다
    // (officer 세션에서 돌리면 permission-denied 로그만 쌓인다).
    if (state.currentUserRole !== 'manager') return;

    const maintCol = aptCol('maintHistory');
    syncMaintFromApprovals(state.approvalsData, {
        docRef: (docId) => maintCol.doc(docId),
        serverTimestamp: () => firebase.firestore.FieldValue.serverTimestamp(),
        since: MAINT_AUTOGEN_SINCE,
        tried: maintAutogenTried,
        onCreated: (n) => uiToast(`지출품의서 ${n}건을 보수 이력에 옮겨 뒀어요. 비어 있는 칸을 채워 주세요.`, 'info', 6000)
    }).catch(e => console.error('보수 이력 자동 생성 실패:', e));   // 결재함 렌더를 막지 않는다
}

// 관리단 문서 열람 오른쪽 결재선 상자(시안 ③). 승인 시각은 저장하지 않으므로(vpStatus/presStatus 뿐) 상태와 날수만 쓴다.
function renderOfcLine(doc) {
    const el = document.getElementById('apprOfcLine'); if (!el) return;
    const stop = doc.vpStatus === '반려' || doc.presStatus === '반려';
    const days = doc.date ? Math.max(0, Math.floor((Date.now() - new Date(doc.date + 'T00:00:00').getTime()) / 864e5)) : NaN;
    const step = (who, s) => {
        const cls = s === '승인' ? 'ok' : s === '반려' || stop ? '' : 'now';
        const note = s === '승인' ? '승인' : s === '반려' ? '반려' : stop ? '—' : `결재 대기${isNaN(days) ? '' : ` · ${days}일째`}`;
        return html`<li><i class="${cls}"></i><span class="who"><b>${who}</b><small>${note}</small></span></li>`;
    };
    el.innerHTML = html`<h3>결재선</h3><ul>
        <li><i class="ok"></i><span class="who"><b>관리소장</b><small>${doc.date ? dateKo(doc.date) + ' 기안' : '기안'}</small></span></li>
        ${step('부회장', doc.vpStatus)}${step('회장', doc.presStatus)}</ul>`;
}

// 관리단 표의 '상태' 칸 — 결재선 칸 대신 한 줄(12-07 사용자 ④ · 다우 목록 방식): '회장 결재 대기 · 3일'.
//   누가 기다리는지 = 내 차례면 나, 아니면 아직 안 한 사람(부회장 먼저). 끝난 건은 '최종 승인'·'반려' 그대로.
//   날수는 화면에서만 계산한다(저장하지 않는다). 30일 넘으면 late(행 강조) — officerWeek.js ASK_STALE_DAYS 와 같은 선.
//   고정 글자 + 숫자뿐이라 사용자 입력이 섞이지 않는다.
function ofcStatusHtml(data, myTurn, done, statusText) {
    if (done) return `<span class="appr-c appr-c-st">${statusText}</span>`;
    const who = myTurn ? (state.currentUserRole === 'vp' ? '부회장' : '회장') : data.vpStatus !== '승인' ? '부회장' : '회장';
    const days = data.date ? Math.max(0, Math.floor((Date.now() - new Date(data.date + 'T00:00:00').getTime()) / 864e5)) : NaN;
    const cls = myTurn ? (days >= 30 ? 'late mine' : 'mine') : '';
    return `<span class="appr-c appr-c-st ${cls}"><b>${who} 결재 대기</b>${isNaN(days) ? '' : `<small data-d="${days === 0 ? '오늘' : `${days}일째`}"> · ${days === 0 ? '오늘' : `${days}일`}</small>`}</span>`;
}

// 표 머리 — 관리단 데스크톱에서만 보인다(styles.css '관리단 B안'). 소장 목록에선 숨는다.
const THEAD = html`<div class="appr-thead" aria-hidden="true"><span>구분</span><span>제목</span><span>금액</span><span>기안일</span><span>상태</span></div>`;
const HEAD_LABEL = { pending: '진행중', finalized: '완료', rejected: '반려' };
function renderApprovalHead() {
    const el = document.getElementById('apprListHead'); if (!el) return;
    const c = state.approvalCounts || {}, tab = state.approvalTab || 'pending';
    el.innerHTML = html`${HEAD_LABEL[tab]} <small>${c[tab] ?? 0}건${tab === 'pending' && c.mine ? ` · 결재할 문서 ${c.mine}` : ''}</small>`;
}

// 찾기 — 화면에서만 거른다(저장 없음). ★찾기 칸이 안 보이는 묶음(관리단·휴대폰의 진행중)은 거르지 않는다 —
//   칸은 없는데 완료에서 친 말이 남아 결재할 문서만 사라져 보였다(12-25). 친 말은 칸에 남아 완료로 돌아가면 다시 걸린다.
function applyApprovalSearch() {
    const el = document.getElementById('approvalSearch');
    const q = !el || getComputedStyle(el).display === 'none' ? '' : el.value.trim().toLowerCase();
    ['approvalPendingContainer', 'approvalFinalizedContainer', 'approvalRejectedContainer'].forEach((id) => {   // 진행중 찾기 칸은 데스크톱 그룹웨어식(ui-v2)에서만 보인다
        const box = document.getElementById(id); if (!box) return;
        const rows = [...box.querySelectorAll('.appr-row')];
        rows.forEach((r) => r.style.setProperty('display', !q || r.dataset.q.includes(q) ? '' : 'none', 'important'));   // 휴대폰 줄은 display: grid !important 라 보통 none 이 진다(12-25)
        box.querySelector('.appr-nohit')?.remove();
        if (q && rows.length && rows.every((r) => r.style.display === 'none'))
            box.insertAdjacentHTML('beforeend', html`<p class="appr-empty appr-nohit">'${q}'(으)로 찾은 문서가 없습니다.</p>`);
    });
}
document.getElementById('approvalSearch')?.addEventListener('input', applyApprovalSearch);

// 전자결재함 진행중/완료/반려 탭 전환
function setApprovalTab(tab) {
    state.approvalTab = tab;
    const pendingEl   = document.getElementById('approvalPendingContainer');
    const finalizedEl = document.getElementById('approvalFinalizedContainer');
    const rejectedEl  = document.getElementById('approvalRejectedContainer');
    if (pendingEl)   pendingEl.style.display   = tab === 'pending'   ? 'flex' : 'none';
    if (finalizedEl) finalizedEl.style.display = tab === 'finalized' ? 'flex' : 'none';
    if (rejectedEl)  rejectedEl.style.display  = tab === 'rejected'  ? 'flex' : 'none';
    renderApprovalHead();
    const search = document.getElementById('approvalSearch');
    if (search) search.hidden = tab === 'pending';   // 진행중은 몇 건뿐이라 찾을 일이 없다
    applyApprovalSearch();

    document.querySelectorAll('[data-action="setApprovalTab"]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-tab') === tab);
    });
    closeApprovalIfHidden();
}

function viewApproval(id, type = 'approval') {
    const dataSet = type === 'meeting' ? state.meetingsData : state.approvalsData;
    const doc = dataSet.find(a => a.id === id);
    
    if(doc) {
        if (type === 'meeting') {
            setSanitizedHtml('meetDocContent', doc.html);
            // 10-19 이전에 저장된 회의록은 글자 단위로 줄이 꺾였다("시/행하기로"). 문서 안에 직접 걸어야 인쇄·쪽 경계에도 같이 간다
            const meetInner = document.querySelector('#meetDocContent #meetDocInner');
            if (meetInner) { meetInner.style.wordBreak = 'keep-all'; meetInner.style.overflowWrap = 'anywhere'; }
            // 맨 끝 현장명 줄 — 옛 저장본은 위 간격 40px 라 혼자 2쪽으로 밀렸다(meetings.js generateMeetDoc 과 같은 값)
            const meetFooter = meetInner?.lastElementChild;
            if (meetFooter?.style.letterSpacing === '5px') { meetFooter.style.marginTop = '20px'; meetFooter.style.breakBefore = 'avoid'; }
            fitMeetOnePage(meetInner);   // 조금 넘치면 한 장으로(새 문서는 저장 때 이미 맞춰져 있어 그대로)
            const docStatus = doc.status || '대기';
            const printBtn = `<button data-action="printDoc" data-area="meetDocContent" class="appr-btn sec">인쇄 / PDF 저장</button>`;
            let actionHtml = '';

            if (state.currentUserRole === 'manager') {
                if(docStatus === '임시저장') {
                    actionHtml = `
                        <button data-action="editMeeting" data-id="${id}" class="appr-btn sec">이어서 작성</button>
                        <button data-action="publishMeetingDraft" data-id="${id}" class="appr-btn pri">관리단 공유</button>
                        ${printBtn}
                        <button data-action="deleteMeeting" data-id="${id}" class="appr-btn quiet">삭제</button>
                    `;
                } else {
                    actionHtml = `
                        <button data-action="editMeeting" data-id="${id}" class="appr-btn sec">문서 수정</button>
                        ${printBtn}
                        <button data-action="deleteMeeting" data-id="${id}" class="appr-btn quiet">삭제</button>
                    `;
                }
            } else {
                // 관리단(officer) 등도 공유된 회의록을 인쇄/PDF 저장할 수 있게
                actionHtml = printBtn;
            }
            document.getElementById('meetActionArea').innerHTML = actionHtml;
            // meetings.js 구독이 이 둘을 보고, 열린 회의록이 고쳐지거나 지워지면 닫는다 (QA 12-01 §4 — 옛 금액 인쇄 방지)
            document.getElementById('meetViewArea').dataset.openId = id;
            state.openMeetHtml = doc.html;
            document.getElementById('meetViewArea').style.display = 'block';
            document.getElementById('meetViewArea').scrollIntoView({ behavior: 'smooth' });
        } 
        else {
            // 기존 저장된 지출품의서 제목의 💰 이모지 제거 (화면 표시용)
            const cleanedHtml = (doc.html || '').replace(/💰\s*지출품의서/g, '지출품의서');
            setSanitizedHtml('approvalDocContent', cleanedHtml);
            keepWordsInDoc('approvalDocContent');
            renderRevisionNote(doc);
            const docStatus = doc.status || '대기';
            const vpStatus = doc.vpStatus || '대기';
            const presStatus = doc.presStatus || '대기';
            let actionHtml = '';

            if (state.currentUserRole === 'vp' && docStatus === '대기') {
                if (vpStatus !== '승인') {
                    actionHtml = `
                        <button data-action="updateApprovalStatus" data-id="${id}" data-status="승인" class="appr-btn pri">승인</button>
                        <button data-action="updateApprovalStatus" data-id="${id}" data-status="반려" class="appr-btn quiet">반려</button>
                    `;
                } else {
                    actionHtml = `<p class="appr-wait">부회장 승인 완료 · 회장 승인 대기중</p>`;
                }
            } else if (state.currentUserRole === 'president' && docStatus === '대기') {
                if (presStatus !== '승인') {
                    actionHtml = `
                        <button data-action="updateApprovalStatus" data-id="${id}" data-status="승인" class="appr-btn pri">승인</button>
                        <button data-action="updateApprovalStatus" data-id="${id}" data-status="반려" class="appr-btn quiet">반려</button>
                    `;
                } else {
                    actionHtml = `<p class="appr-wait">회장 승인 완료 · 부회장 승인 대기중</p>`;
                }
            } else if (state.currentUserRole === 'manager') {
                if(docStatus === '임시저장') {
                    actionHtml = `
                        <button data-action="editRejectedApproval" data-id="${id}" class="appr-btn sec">이어서 작성</button>
                        <button data-action="updateApprovalStatus" data-id="${id}" data-status="대기" class="appr-btn pri">즉시 상신</button>
                        <button data-action="deleteApproval" data-id="${id}" class="appr-btn quiet">삭제</button>
                    `;
                } else if (docStatus === '대기') {
                    let statusText = '';
                    if(vpStatus === '승인' && presStatus === '대기') statusText = '회장 결재 대기중';
                    else if(vpStatus === '대기' && presStatus === '승인') statusText = '부회장 결재 대기중';
                    else statusText = '결재 대기중';
                    actionHtml = `
                        <div style="display:flex; align-items:center; gap:12px; justify-content:center; flex-wrap:wrap;">
                            <span class="appr-stat-chip">${statusText}</span>
                            <button data-action="printApproval" class="appr-btn sec">인쇄 / PDF 저장</button>
                            <button data-action="updateApprovalStatus" data-id="${id}" data-status="임시저장" class="appr-btn quiet">상신 취소</button>
                        </div>
                    `;
                } else if (docStatus === '반려') {
                    actionHtml = `
                        <button data-action="editRejectedApproval" data-id="${id}" class="appr-btn sec">수정 후 재기안</button>
                        <button data-action="deleteApproval" data-id="${id}" class="appr-btn quiet">삭제</button>
                    `;
                } else if (vpStatus === '승인' && presStatus === '승인') {
                    actionHtml = `
                        <button data-action="editRejectedApproval" data-id="${id}" class="appr-btn sec">문서 수정</button>
                        <button data-action="printApproval" class="appr-btn sec">인쇄 / PDF 저장</button>
                        <button data-action="deleteApproval" data-id="${id}" class="appr-btn quiet">삭제</button>
                    `;
                }
            }

            renderOfcLine(doc);
            const actionArea = document.getElementById('approvalActionArea');
            // 목록 구독이 갱신되어도 열어 둔 문서의 상신 차수는 그대로 기억한다.
            actionArea.dataset.approvalRound = doc.approvalRound ?? 0;
            actionArea.innerHTML = actionHtml;
            document.getElementById('approvalViewArea').dataset.openId = id;   // closeApprovalIfHidden 이 본다
            document.getElementById('approvalViewArea').style.display = 'block';
            renderApprovalV3Summary(doc);
            if (state.currentUserRole === 'manager' && isRejected(doc)) { markRejectSeen(doc); renderApprovalBadge(); }
            document.getElementById('approvalViewArea').scrollIntoView({ behavior: 'smooth' });
        }
    }
}

// ── 2-30 · 이전 판 ─────────────────────────────────────────────
// 승인 뒤 고친 문서(editedAfterApproval) · 덮어쓴 판이 있는 문서(lastRevisionId)에 안내 줄을 붙인다.
// ★안내 줄은 문서 영역(#approvalDocContent) **바깥** 바로 위에 둔다 — 안에 넣으면 printApproval 이
//   그 innerHTML 을 그대로 인쇄해서 안내 글·버튼이 종이에 찍힌다.
// 판 목록은 누를 때 읽는다(결재함 구독에 얹으면 모든 사용자가 매번 읽는다).
function revNoteEl() {
    return document.getElementById('approvalRevNote');   // index.html — 문서 영역(#approvalDocScaler) 바로 위
}
const fmtAt = (ts, withYear) => {
    const d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
    if (!d) return '';
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return withYear ? `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()} ${hm}` : `${d.getMonth() + 1}.${String(d.getDate()).padStart(2, '0')} ${hm}`;
};
function renderRevisionNote(doc) {
    const el = revNoteEl();
    if (!el) return;
    if (!(doc.editedAfterApproval || doc.lastRevisionId)) { el.innerHTML = ''; el.className = ''; return; }
    const when = fmtAt(doc.lastEditedAt, false);
    const label = doc.editedAfterApproval ? '승인 후 수정됨' : '다시 올린 문서';
    el.className = 'appr-rev-note';
    el.innerHTML = html`<span>${label}${when ? ' · ' + when : ''}${doc.editCount > 1 ? ` · ${doc.editCount}번 고침` : ''}</span>
        <button type="button" data-action="viewApprovalRevisions" data-id="${doc.id}">이전 판 보기</button>`;
}

async function viewApprovalRevisions(id) {
    showLoading('이전 판 불러오는 중...');
    try {
        const revs = await listRevisions(id);
        if (!revs.length) { uiToast('남아 있는 이전 판이 없어요.'); return; }
        state.approvalRevs = { id, revs };
        showApprovalRevision(0);
    } catch (e) {
        console.error('이전 판 조회 실패:', e);
        uiAlert('이전 판을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally { hideLoading(); }
}

const REV_REASON = { 'edit-approved': '승인본 수정 전', 'resubmit': '다시 올리기 전', 'delete': '삭제 전', 'redraft-rejected': '반려 후 다시 쓰기 전' };
function showApprovalRevision(i) {
    const st = state.approvalRevs;
    const area = document.getElementById('approvalDocContent');
    const el = revNoteEl();
    if (!st || !area || !el || !st.revs[i]) return;
    const r = st.revs[i];
    const when = fmtAt(r.savedAt, true);
    setSanitizedHtml('approvalDocContent', r.html);
    keepWordsInDoc('approvalDocContent');
    const viewArea = document.getElementById('approvalViewArea');
    const sumEl = document.getElementById('apprV3Summary');
    if (viewArea) viewArea.dataset.v3Mode = 'legacy';
    if (sumEl) { sumEl.hidden = true; sumEl.innerHTML = ''; }
    requestAnimationFrame(() => fitApprovalDocPreview());
    // 옛 판을 보는 동안엔 승인·수정·삭제 버튼을 감춘다 — 옛 판을 보며 지금 문서를 처리하는 일이 없게.
    //   '지금 판으로'(viewApproval)가 버튼을 다시 그린다.
    const act = document.getElementById('approvalActionArea');
    if (act) act.innerHTML = '';
    el.className = 'appr-rev-note is-old';
    el.innerHTML = html`<span>이전 판 ${i + 1}/${st.revs.length} · ${REV_REASON[r.reason] || '바뀌기 전'}${when ? ' · ' + when + ' 보관' : ''} · 결재 ${r.presStatus === '승인' && r.vpStatus === '승인' ? '최종 승인 상태였음' : (r.status || '-')}</span>
        <span class="appr-rev-btns">
            ${i + 1 < st.revs.length ? html`<button type="button" data-action="showApprovalRevision" data-i="${i + 1}">더 이전 판</button>` : ''}
            <button type="button" data-action="viewApproval" data-id="${st.id}">지금 판으로</button>
        </span>`;
}

function deleteApproval(id) {
    const cur = (state.approvalsData || []).find(a => a.id === id);
    const keep = cur && cur.status !== '임시저장';   // 올린 적 있는 문서만 판으로 남긴다(임시저장은 아직 결재 문서가 아니다)
    uiConfirm({ ok: '삭제', msg: '문서를 삭제할까요?' + (keep ? '<br><span class="modal-note">지우기 전 내용은 \'이전&nbsp;판\'으로 남아요.</span>' : '') }, async () => {
        showLoading('삭제 중...');
        try {
            // 2-30: 올린 문서를 지울 때도 지우기 전 판을 먼저 남긴다 — 못 남기면 안 지운다(throw → catch)
            const snap = keep ? await snapshotApproval(id, 'delete') : null;
            await aptCol("approvals").doc(id).delete();
            if (snap) logApprovalChange(id, snap.before, null, 'delete', snap.revId);
            document.getElementById('approvalViewArea').style.display = 'none';
        } catch (err) { uiAlert('오류 발생: ' + escHtml(err.message)); } finally { hideLoading(); }
    });
}

// 기안서 인쇄
function printApproval() {
    const content = document.getElementById('approvalDocContent').innerHTML;
    const printWindow = window.open('', '_blank');
    if (!printWindow) { uiAlert('팝업이 차단되어 인쇄할 수 없습니다. 브라우저 팝업 차단을 해제해 주세요.'); return; }
    printWindow.document.write(`
        <html>
        <head>
            <title>기안서 인쇄</title>
            <style>
                @page { size: A4; margin: 10mm; }
                body { margin: 0; padding: 0; font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; }
                @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
            </style>
        </head>
        <body>${content}</body>
        </html>
    `);
    printWindow.document.close();
    // L7: document.close() 후 onload가 안 오는 드문 케이스 — 타이머 폴백 병행 (중복 인쇄 가드)
    let printed = false;
    const go = async () => {
        if (printed) return;
        printed = true;
        try { await fitExpensePaper(printWindow.document.body); printWindow.print(); }
        catch (error) { uiAlert(escHtml(error.message)); }
    };
    printWindow.onload = go;
    setTimeout(go, 700);
}

function loadDraftDoc(id) {
    const data = state.approvalsData.find(a => a.id === id);
    if(!data || !data.rawData) return;

    state.editingApprovedDocId = null;
    restoreDocFromRawData(data.rawData);

    uiConfirm({ ok: '지우기', msg: '불러온 임시 저장본을 지울까요?<br><span class="modal-note">작성 폼에는 그대로 남아 있어요.</span>' }, async () => {
        await aptCol("approvals").doc(id).delete();
    });
}

// approval 문서 타입 → 해당 모듈 form 복원 함수 디스패치
function restoreApprovalForm(doc, kind) {
    if (kind === 'doc') restoreDocFromRawData(doc.rawData);
    else if (kind === 'notice') restoreNoticeFromRawData(doc.rawData);
    else if (kind === 'expense') restoreExpenseFromRawData(doc.rawData);
}

function editRejectedApproval(id) {
    const doc = state.approvalsData.find(a => a.id === id);
    const kind = approvalDocumentKind(doc);
    if (!kind) return uiAlert('옛 방식으로 저장된 문서라 고칠 수 없어요. 새로 작성해 주세요.');
    const editKey = { doc: 'editingApprovedDocId', expense: 'editingApprovedExpId' }[kind];

    // 최종 승인된 문서인지 확인
    const isApproved = doc.vpStatus === '승인' && doc.presStatus === '승인';

    // 2-30: 공고문은 승인본을 제자리에서 고치는 길이 없다 — 내용을 불러와 고쳐서 다시 올린다(원래 문서는 그대로 둔다).
    if (isApproved && kind === 'notice') {
        uiConfirm({ ok: '불러오기', msg: '공고문을 불러와 고칠까요?<br><span class="modal-note">고친 뒤 다시 올려요. 승인된 원래 문서는 그대로 남아요.</span>' }, () => {
            restoreApprovalForm(doc, kind);
            document.getElementById('approvalViewArea').style.display = 'none';
        });
        return;
    }

    if(isApproved) {
        // 최종 승인된 문서: 재결재 없이 수정만
        uiConfirm({ ok: '고치기', msg: '승인된 문서를 고칠까요?<br><span class="modal-note">고치기 전 내용은 \'이전&nbsp;판\'으로 남아요.</span>' }, async () => {
            showLoading('데이터 불러오는 중...');
            try {
                state[editKey] = id;

                restoreApprovalForm(doc, kind);

                document.getElementById('approvalViewArea').style.display = 'none';
                // 10-19 '짧게 2': 안내창을 띄우지 않는다 — 버튼 위 '승인 문서를 고치는 중이에요.' 한 줄과 버튼 이름(결재 그대로 두고 저장)이 말한다
            } catch(e) {
                state[editKey] = null;
                uiAlert('오류 발생: ' + escHtml(e.message));
            } finally { hideLoading(); }
        });
    } else {
        // 기존 로직: 반려/임시저장 문서 수정
        // ★원본은 여기서 지우지 않는다 (2026-10-14 QA U04 — 불러오는 순간 지워서, 고치다 그만두면 서버 판이 없었다).
        //   새로 저장·결재 올리기가 성공한 뒤 finishDraftReplace 가 지운다. 반려 문서의 '이전 판'도 그때 남긴다(2-30).
        uiConfirm({ ok: '불러오기', msg: '문서를 불러와 고칠까요?<br><span class="modal-note">다시 올리기 전까지 결재함에 그대로 남아요.</span>' }, () => {
            try {
                // 다른 문서를 불러오기 전에 이 폼의 승인본 편집 상태를 해제한다.
                if (editKey) state[editKey] = null;
                restoreApprovalForm(doc, kind);
                state.replaceDraft = { id, kind, rejected: doc.status === '반려' };

                document.getElementById('approvalViewArea').style.display = 'none';
                uiToast('문서를 불러왔어요. 고친 뒤 다시 올려 주세요.', 'info', 3500);   // 10-19: 확인창 뒤 안내창을 또 띄우지 않는다
            } catch(e) { uiAlert('오류 발생: ' + escHtml(e.message)); }
        });
    }
}

function updateApprovalStatus(id, actionType, viewedRound) {
    const role = state.currentUserRole;
    const ownField = role === 'vp' ? 'vpStatus' : role === 'president' ? 'presStatus' : null;
    const otherField = role === 'vp' ? 'presStatus' : 'vpStatus';
    const msg = actionType === '승인' ? '문서를 승인할까요?'
              : actionType === '반려' ? '문서를 반려할까요?'
              : actionType === '대기' ? '결재를 올릴까요?'
              // M2: 상신 취소 = 삭제가 아니라 임시 저장함으로 복귀 (버튼 라벨이 약속하는 동작)
              : actionType === '임시저장' ? '결재를 취소할까요?<br><span class="modal-note">임시 저장함으로 돌아갑니다.</span>'
              : `[${actionType}] 처리할까요?`;
    // 확인창에 대상 문서 제목을 보인다 — 어느 문서에 결재하는지 확인창만 보고도 알 수 있게 (QA 12-01 §4)
    const title = state.approvalsData.find((a) => a.id === id)?.title;
    uiConfirm({ msg: title ? `<b>${escHtml(title)}</b><br>${msg}` : msg, ok: { 승인: '승인', 반려: '반려', 대기: '결재 올리기', 임시저장: '결재 취소' }[actionType] || '확인' }, async () => {
        showLoading('처리 중...');
        const stale = new Error('결재 상태가 바뀌었어요. 결재함에서 문서를 다시 열어 주세요.');
        try {
            if (state.currentUserRole !== role) throw stale;
            const docRef = aptCol('approvals').doc(id);
            await db.runTransaction(async (transaction) => {
                const docSnap = await transaction.get(docRef);
                if (!docSnap.exists) throw stale;
                const data = docSnap.data();
                if (String(data.approvalRound ?? 0) !== viewedRound) throw stale;

                const currentStatus = data.status || '대기'; // status가 없었던 옛 상신도 열 수 있다
                let updateObj;
                if (actionType === '대기') {
                    if (role !== 'manager' || currentStatus !== '임시저장') throw stale;
                    updateObj = {
                        status: '대기', vpStatus: '대기', presStatus: '대기', approvalRound: (data.approvalRound ?? 0) + 1,
                    };
                } else {
                    if (currentStatus !== '대기' || approvalStatus(data, role).done) throw stale;
                    if (actionType === '임시저장' && role === 'manager') {
                        updateObj = { status: '임시저장', vpStatus: '대기', presStatus: '대기' };
                    } else if (ownField && (data[ownField] || '대기') === '대기' && (actionType === '승인' || actionType === '반려')) {
                        const status = actionType === '반려' || data[otherField] === '승인' ? actionType : '대기';
                        updateObj = { status, [ownField]: actionType };
                    } else {
                        throw stale;
                    }
                }
                transaction.update(docRef, updateObj);
            });

            uiToast({ 승인: '승인했어요.', 반려: '반려했어요.', 대기: '결재를 올렸어요.', 임시저장: '결재를 취소했어요. 임시 저장함에 있어요.' }[actionType] || '처리했어요.', 'success');
            document.getElementById('approvalViewArea').style.display = 'none';
            // 결재 건수는 서버가 갱신한다. 소장 화면은 나머지 현장 요약도 최신화한다.
            if (role === 'manager') refreshSiteSummary().catch(() => {});
        } catch (e) {
            if (e === stale) {
                document.getElementById('approvalViewArea').style.display = 'none';
                uiAlert(stale.message);
            } else uiAlert('오류 발생: ' + escHtml(e.message));
        } finally { hideLoading(); }
    });
}

// ── 결재함 타입 필터 (전체/공문/지출) ──────────────────────────
// CSS 클래스로 카드만 숨김 — onSnapshot 재렌더 없이 즉시 전환.
function setApprovalTypeFilter(type) {
    // 관리단 데스크톱 메뉴엔 '전체'가 없다(시안) — 고른 종류를 다시 누르면 풀린다
    if (type !== 'all' && document.querySelector(`[data-action="setApprovalTypeFilter"][data-type="${type}"]`)?.classList.contains('active')) type = 'all';
    const card = document.getElementById('apprListCard');
    if (card) {
        card.classList.remove('filter-official', 'filter-expense');
        if (type === 'official') card.classList.add('filter-official');
        else if (type === 'expense') card.classList.add('filter-expense');
    }
    document.querySelectorAll('[data-action="setApprovalTypeFilter"]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.type === (type || 'all'));
    });
    closeApprovalIfHidden();
}

// ── 결재 문서 미리보기 축소(fit-to-width) ──────────────────────
// 정식 서식 문서를 우측 칸 폭에 맞춰 축소. transform 만 적용 → printApproval(인쇄)엔 영향 없음.
// ponytail: 페이지 폭 794px(A4 근사) 가정. (meetings.js fitMeetDocPreview 와 동일 패턴)
const APPR_PREVIEW_PAGE_W = 794;
function fitApprovalDocPreview() {
    const doc = document.getElementById('approvalDocContent');
    const scaler = document.getElementById('approvalDocScaler');
    if (!doc || !scaler || !doc.innerHTML.trim()) return;
    const avail = scaler.clientWidth;
    if (!avail) return;
    doc.style.width = APPR_PREVIEW_PAGE_W + 'px';
    doc.style.transformOrigin = 'top left';
    // 휴대폰은 폭에 맞추면 0.39배 = 본문 6px 이라 못 읽는다(12-15 실측, 공문 기안용지). 누르면 0.85배로 키우고 옆으로 밀어 본다.
    //   글을 흘려 다시 짜지 않는 이유: 기안용지·지출품의서는 표 서식이라 폭을 줄이면 칸이 깨진다.
    const big = scaler.dataset.zoom === '1' && matchMedia('(max-width: 640px)').matches;
    const scale = big ? 0.85 : Math.min(1, avail / APPR_PREVIEW_PAGE_W);
    doc.style.transform = 'scale(' + scale + ')';
    doc.style.marginRight = big ? -(APPR_PREVIEW_PAGE_W * (1 - scale)) + 'px' : '';   // transform 은 자리를 안 줄인다 — 오른쪽 빈 스크롤을 걷는다
    scaler.style.height = (doc.offsetHeight * scale) + 'px';
}
(function initApprovalDocScaler() {
    const doc = document.getElementById('approvalDocContent');
    if (!doc) return;
    new MutationObserver(() => {
        fitApprovalDocPreview();
        doc.querySelectorAll('img').forEach(img => { if (!img.complete) img.addEventListener('load', fitApprovalDocPreview, { once: true }); });
    }).observe(doc, { childList: true });
    window.addEventListener('resize', fitApprovalDocPreview);
    doc.addEventListener('refit', fitApprovalDocPreview);   // 지출품의서 그림 맞춤 뒤(expensePaper.js)
    const scaler = document.getElementById('approvalDocScaler');
    scaler?.addEventListener('click', (e) => {
        if (!matchMedia('(max-width: 640px)').matches || e.target.closest('a, button, img')) return;
        scaler.dataset.zoom = scaler.dataset.zoom === '1' ? '0' : '1';
        fitApprovalDocPreview();
    });
    new MutationObserver(() => { scaler.dataset.zoom = '0'; fitApprovalDocPreview(); }).observe(doc, { childList: true });   // 다른 문서를 열면 다시 작게
})();

function hasStructuredRawData(doc) {
    const r = doc?.rawData;
    if (!r || typeof r !== 'object') return false;
    return !!(r.expTitle || r.expNote || (Number(r.expAmount) > 0)
        || r.docTitle || r.docPurpose || r.docNo
        || (Array.isArray(r.docItems) && r.docItems.some(x => x && (x.label || x.value)))
        || (Array.isArray(r.docBodyBlocks) && r.docBodyBlocks.length > 0)
        || r.type === 'notice' || r.title || r.what
        || (Array.isArray(r.asks) && r.asks.length > 0)
        || (Array.isArray(r.bodyBlocks) && r.bodyBlocks.length > 0));
}

function renderApprovalV3Summary(doc) {
    const viewArea = document.getElementById('approvalViewArea');
    const sumEl = document.getElementById('apprV3Summary');
    if (!viewArea || !sumEl) return;

    if (!hasStructuredRawData(doc)) {
        viewArea.dataset.v3Mode = 'legacy';
        sumEl.hidden = true;
        sumEl.innerHTML = '';
        requestAnimationFrame(() => fitApprovalDocPreview());
        return;
    }

    const raw = doc.rawData || {};
    const isOfficer = state.currentUserRole === 'vp' || state.currentUserRole === 'president';
    const { statusText, myTurn, done } = approvalStatus(doc, state.currentUserRole);
    const rejected = done && statusText === '반려';
    const isExpense = !!(raw.expTitle) || doc.type === 'expense';
    const isNotice = doc.type === 'notice' || raw.type === 'notice';
    const kindFull = isExpense ? '지출품의서' : isNotice ? '관리단 공고' : '공문 기안';

    const kickerCls = rejected ? 'late' : (isOfficer && myTurn ? 'mine' : done ? 'done' : '');
    const kickerText = done
        ? `${statusText} · ${kindFull}`
        : (isOfficer && myTurn ? `내 차례 · ${statusText}` : `${kindFull} · ${statusText}`);
    const title = doc.title || raw.docTitle || raw.expTitle || raw.title || '문서';
    const expAmt = Number(String(raw.expAmount ?? doc.amount ?? '').replace(/[^0-9.-]/g, ''));
    const hasAmt = Number.isFinite(expAmt) && expAmt > 0;

    const metaRows = [];
    const docNo = raw.docNo || raw.no;
    if (docNo) metaRows.push(['문서번호', docNo]);
    if (raw.docDrafter) metaRows.push(['기안자', raw.docDrafter]);
    else if (isNotice && raw.signer) metaRows.push(['명의', raw.signer]);
    if (raw.docExecuteDate) metaRows.push(['시행일', dateKo(raw.docExecuteDate)]);
    const draftDate = doc.date || raw.expDate || raw.docDraftDate || raw.postDate;
    if (draftDate) metaRows.push(['기안일', dateKo(draftDate)]);
    metaRows.push(['결재선', `부회장(${doc.vpStatus || '대기'}) → 회장(${doc.presStatus || '대기'})`]);
    const attCnt = (Array.isArray(raw.docPhotos) ? raw.docPhotos.length : 0)
        + (Array.isArray(raw.expPhotos) ? raw.expPhotos.length : 0)
        + (Array.isArray(doc.files) ? doc.files.length : 0);
    if (attCnt > 0) metaRows.push(['첨부', `${attCnt}건`]);

    sumEl.innerHTML = html`
        <div class="appr-v3-sum-top">
            <div class="appr-v3-sum-kicker ${kickerCls}">${kickerText}</div>
            <h2 class="appr-v3-sum-title">${title}</h2>
            ${hasAmt ? html`<div class="appr-v3-sum-amt">${expAmt.toLocaleString('ko-KR')}원</div>` : ''}
        </div>
        <div class="appr-v3-sum-slab"></div>
        <dl class="appr-v3-sum-dl">
            ${metaRows.map(([k, v]) => html`<div class="appr-v3-sum-kv"><dt>${k}</dt><dd>${v}</dd></div>`)}
        </dl>
        <div class="appr-v3-sum-slab"></div>
    `;
    sumEl.hidden = false;
    viewArea.dataset.v3Mode = 'summary';
    requestAnimationFrame(() => fitApprovalDocPreview());
}

// setSanitizedHtml 는 검사(scripts/check-stored-html.mjs)가 부른다 —
// 저장 HTML 정화는 눈으로 확인하기 어려운 자리라 자동 점검이 붙어 있다.
export { setSanitizedHtml };
export { loadApprovals, setApprovalTab, setApprovalTypeFilter, viewApproval, deleteApproval, printApproval, loadDraftDoc, editRejectedApproval, updateApprovalStatus, viewApprovalRevisions, showApprovalRevision };
