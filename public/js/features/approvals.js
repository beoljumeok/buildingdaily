import { state } from '../store.js';
import { db, auth, storage, aptCol } from '../api/firebase.js';
import { escHtml, html, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab, uiToast } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout, dateKo } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, renderPhotos, removePhoto, clearPhotos } from './photos.js';
import { restoreExpenseFromRawData } from './expenses.js';
import { restoreDocFromRawData } from './docs.js';
import { restoreNoticeFromRawData } from './notice.js';
import { fitMeetOnePage } from './meetings.js';
import { setSubscription } from '../subscriptions.js';
import { syncMaintFromApprovals } from './maintAutogen.js';
import { refreshSiteSummary } from './summary.js';
import { approvalStatus } from './approvalStatus.js';
import { snapshotApproval, logApprovalChange, listRevisions } from '../api/approvalRevisions.js';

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
    });
}

function loadApprovals() {
    // 상태는 색이 아니라 글자로 말한다(2026-08-22 합의). 색 띠·색 배지·둥근 알약을 걷고,
    // 목록은 카드가 아니라 행으로 둔다 — 항목을 가르는 데는 아래 실선 하나면 충분하다.
    // '내 차례'는 색이 아니라 순서로 드러낸다(맨 위 묶음).
    const ROW  = 'padding:14px 4px; border-bottom:1px solid var(--border); display:flex; justify-content:space-between; align-items:center; gap:12px; cursor:pointer;';
    const STAT = 'font-size:13px; font-weight:700; color:var(--text-sub); white-space:nowrap;';
    const MINE = 'font-size:13px; font-weight:800; color:var(--text-main); white-space:nowrap;';
    const SECT = 'font-size:13px; font-weight:800; color:var(--text-sub); padding:16px 4px 6px;';
    const META = 'font-size:13px; color:var(--text-sub); margin-top:3px;';
    const TTL  = 'font-weight:700; font-size:15px; color:var(--text-main); min-width:0; overflow-wrap:anywhere;';
    // 날짜는 공용 dateKo 하나로 — 화면마다 다른 표기를 만들지 않는다(utils/date.js)

    setSubscription('approvals', aptCol("approvals").orderBy("timestamp", "desc").limit(50).onSnapshot(snapshot => {
        state.approvalsData = [];
        const draftContainer = document.getElementById('draftListContainer');

        const pendingCards = [];
        const myTurnCards = [];   // 내 결재를 기다리는 건 — 색 대신 맨 위 묶음으로 드러낸다
        const finalizedCards = [];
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
                        <div style="${html.raw(ROW)}" class="appr-row" data-action="viewApproval" data-id="${data.id}" data-kind="${kind}">
                            <div style="min-width:0;">
                                <div style="${html.raw(TTL)}">${data.title}</div>
                                <div style="${html.raw(META)}">${kindLabel} · ${dateKo(data.date)}</div>
                            </div>
                            <span style="${html.raw(STAT)}">임시저장</span>
                        </div>`);
                }
            } else {
                const { statusText, myTurn, done } = approvalStatus(data, state.currentUserRole);

                const card = html`
                    <div style="${html.raw(ROW)}" class="appr-row" data-action="viewApproval" data-id="${data.id}" data-kind="${kind}">
                        <div style="min-width:0;">
                            <div style="${html.raw(TTL)}">${data.title}</div>
                            <div style="${html.raw(META)}">${kindLabel} · ${dateKo(data.date)}${data.editedAfterApproval ? ' · 승인 후 수정됨' : ''}</div>
                        </div>
                        <span style="${html.raw(myTurn ? MINE : STAT)}">${statusText}</span>
                    </div>`;

                if (done)                 finalizedCards.push(card);
                else if (myTurn)          myTurnCards.push(card);
                else                      pendingCards.push(card);
            }
        });

        const pendingEl   = document.getElementById('approvalPendingContainer');
        const finalizedEl = document.getElementById('approvalFinalizedContainer');
        // '내가 결재할 차례'를 맨 위 묶음으로 — 색을 걷은 자리를 순서가 대신한다.
        // 소장 화면에는 내 차례가 없으므로 묶음 제목도 안 뜬다(빈 제목은 소음이다).
        const pendingAll = myTurnCards.length
            ? html`<div style="${html.raw(SECT)}">내가 결재할 차례 ${myTurnCards.length}건</div>${myTurnCards}${pendingCards.length ? html`<div style="${html.raw(SECT)}">기다리는 중</div>${pendingCards}` : ''}`
            : html`${pendingCards}`;
        if (pendingEl) pendingEl.innerHTML = (myTurnCards.length + pendingCards.length)
            ? pendingAll
            : html`<p style="text-align:center; color:var(--text-sub); padding:30px;">진행중인 문서가 없습니다.</p>`;
        if (finalizedEl) finalizedEl.innerHTML = finalizedCards.length
            ? html`${finalizedCards}`
            : html`<p style="text-align:center; color:var(--text-sub); padding:30px;">완료된 문서가 없습니다.</p>`;

        const pendingCount   = document.getElementById('approvalTabCountPending');
        const finalizedCount = document.getElementById('approvalTabCountFinalized');
        if (pendingCount)   pendingCount.textContent   = myTurnCards.length + pendingCards.length;
        if (finalizedCount) finalizedCount.textContent = finalizedCards.length;

        // 9d: 진행중 건수를 사이드바 '문서·결재' 배지 + 문서 탭바 배지에 반영 ('사람이 기다리는 일'만 색)
        const n = myTurnCards.length + pendingCards.length;
        const sbBadge = document.getElementById('navApprovalBadge');
        if (sbBadge) { sbBadge.textContent = n; sbBadge.style.display = n ? 'inline-block' : 'none'; }
        document.querySelectorAll('.hub-badge').forEach(b => { b.textContent = n; b.classList.toggle('on', n > 0); });

        draftContainer.innerHTML = draftCards.length
            ? html`${draftCards}`
            : html`<p style="text-align:center; color:var(--text-sub); padding:20px;">임시 저장된 문서가 없습니다.</p>`;

        // 최종 승인된 지출품의서 → 보수 이력 자동 생성 (아래 autoCreateMaintFromApprovals 주석 참고)
        autoCreateMaintFromApprovals();
    }));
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
        onCreated: (n) => uiToast(`결재가 끝난 지출품의서 ${n}건을 보수 이력에 미리 만들어 뒀어요. 시간 될 때 금액과 업체만 채워 주세요.`, 'info', 6000)
    }).catch(e => console.error('보수 이력 자동 생성 실패:', e));   // 결재함 렌더를 막지 않는다
}

// 전자결재함 진행중/완료 탭 전환
function setApprovalTab(tab) {
    state.approvalTab = tab;
    const pendingEl   = document.getElementById('approvalPendingContainer');
    const finalizedEl = document.getElementById('approvalFinalizedContainer');
    if (pendingEl)   pendingEl.style.display   = tab === 'pending'   ? 'flex' : 'none';
    if (finalizedEl) finalizedEl.style.display = tab === 'finalized' ? 'flex' : 'none';

    document.querySelectorAll('[data-action="setApprovalTab"]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-tab') === tab);
    });
}

function viewApproval(id, type = 'approval') {
    const BTN_BASE = 'padding:13px 28px; border-radius: var(--ds-radius-card); cursor:pointer; font-weight:700; font-size:14px; border:none;';
    const BTN_PRI  = BTN_BASE + 'background:#0F172A; color:white;';                                          // 승인 / 상신
    const BTN_SEC  = BTN_BASE + 'background:#F1F5F9; color:#0F172A; border:1.5px solid #E2E8F0;';            // 수정 / 인쇄
    const BTN_DEL  = BTN_BASE + 'background:white; color:#94A3B8; border:1.5px solid #E2E8F0;';              // 삭제 (조용하게)
    const BTN_REJ  = BTN_BASE + 'background:white; color: var(--text-muted); border:1.5px solid #E2E8F0;';              // 반려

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
            const printBtn = `<button data-action="printDoc" data-area="meetDocContent" style="${BTN_SEC}">인쇄 / PDF 저장</button>`;
            let actionHtml = '';

            if (state.currentUserRole === 'manager') {
                if(docStatus === '임시저장') {
                    actionHtml = `
                        <button data-action="editMeeting" data-id="${id}" style="${BTN_SEC}">이어서 작성</button>
                        <button data-action="publishMeetingDraft" data-id="${id}" style="${BTN_PRI}">관리단 공유</button>
                        ${printBtn}
                        <button data-action="deleteMeeting" data-id="${id}" style="${BTN_DEL}">삭제</button>
                    `;
                } else {
                    actionHtml = `
                        <button data-action="editMeeting" data-id="${id}" style="${BTN_SEC}">문서 수정</button>
                        ${printBtn}
                        <button data-action="deleteMeeting" data-id="${id}" style="${BTN_DEL}">삭제</button>
                    `;
                }
            } else {
                // 관리단(officer) 등도 공유된 회의록을 인쇄/PDF 저장할 수 있게
                actionHtml = printBtn;
            }
            document.getElementById('meetActionArea').innerHTML = actionHtml;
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
                        <button data-action="updateApprovalStatus" data-id="${id}" data-status="승인" style="${BTN_PRI}">승인</button>
                        <button data-action="updateApprovalStatus" data-id="${id}" data-status="반려" style="${BTN_REJ}">반려</button>
                    `;
                } else {
                    actionHtml = `<p style="color:var(--text-sub); font-size:14px; font-weight:600;">부회장 승인 완료 · 회장 승인 대기중</p>`;
                }
            } else if (state.currentUserRole === 'president' && docStatus === '대기') {
                if (presStatus !== '승인') {
                    actionHtml = `
                        <button data-action="updateApprovalStatus" data-id="${id}" data-status="승인" style="${BTN_PRI}">승인</button>
                        <button data-action="updateApprovalStatus" data-id="${id}" data-status="반려" style="${BTN_REJ}">반려</button>
                    `;
                } else {
                    actionHtml = `<p style="color:var(--text-sub); font-size:14px; font-weight:600;">회장 승인 완료 · 부회장 승인 대기중</p>`;
                }
            } else if (state.currentUserRole === 'manager') {
                if(docStatus === '임시저장') {
                    actionHtml = `
                        <button data-action="editRejectedApproval" data-id="${id}" style="${BTN_SEC}">이어서 작성</button>
                        <button data-action="updateApprovalStatus" data-id="${id}" data-status="대기" style="${BTN_PRI}">즉시 상신</button>
                        <button data-action="deleteApproval" data-id="${id}" style="${BTN_DEL}">삭제</button>
                    `;
                } else if (docStatus === '대기') {
                    let statusText = '';
                    if(vpStatus === '승인' && presStatus === '대기') statusText = '회장 결재 대기중';
                    else if(vpStatus === '대기' && presStatus === '승인') statusText = '부회장 결재 대기중';
                    else statusText = '결재 대기중';
                    actionHtml = `
                        <div style="display:flex; align-items:center; gap:12px; justify-content:center; flex-wrap:wrap;">
                            <span style="background:#F1F5F9; color: var(--text-muted); padding:10px 18px; border-radius: var(--ds-radius-card); font-weight:700; font-size:13px;">${statusText}</span>
                            <button data-action="printApproval" style="${BTN_SEC}">인쇄 / PDF 저장</button>
                            <button data-action="updateApprovalStatus" data-id="${id}" data-status="임시저장" style="${BTN_DEL}">상신 취소</button>
                        </div>
                    `;
                } else if (docStatus === '반려') {
                    actionHtml = `
                        <button data-action="editRejectedApproval" data-id="${id}" style="${BTN_SEC}">수정 후 재기안</button>
                        <button data-action="deleteApproval" data-id="${id}" style="${BTN_DEL}">삭제</button>
                    `;
                } else if (vpStatus === '승인' && presStatus === '승인') {
                    actionHtml = `
                        <button data-action="editRejectedApproval" data-id="${id}" style="${BTN_SEC}">문서 수정</button>
                        <button data-action="printApproval" style="${BTN_SEC}">인쇄 / PDF 저장</button>
                        <button data-action="deleteApproval" data-id="${id}" style="${BTN_DEL}">삭제</button>
                    `;
                }
            }

            document.getElementById('approvalActionArea').innerHTML = actionHtml;
            document.getElementById('approvalViewArea').style.display = 'block';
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
    uiConfirm('해당 문서를 삭제하시겠습니까?' + (keep ? '<br><span style="color:var(--text-sub); font-size:13px;">지우기 전 내용은 \'이전&nbsp;판\'으로 남습니다.</span>' : ''), async () => {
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
    const go = () => { if (printed) return; printed = true; printWindow.print(); };
    printWindow.onload = go;
    setTimeout(go, 700);
}

function loadDraftDoc(id) {
    const data = state.approvalsData.find(a => a.id === id);
    if(!data || !data.rawData) return;

    restoreDocFromRawData(data.rawData);

    uiConfirm('기존 임시저장 문서를 불러왔습니다. 기존 임시저장본을 삭제할까요?', async () => {
        await aptCol("approvals").doc(id).delete();
    });
}

// approval 문서 타입 → 해당 모듈 form 복원 함수 디스패치
function restoreApprovalForm(doc) {
    if (doc.rawData.type === 'doc') {
        restoreDocFromRawData(doc.rawData);
    } else if (doc.rawData.type === 'notice') {
        restoreNoticeFromRawData(doc.rawData);
    } else if (doc.type === 'expense' || doc.rawData.expTitle) {
        restoreExpenseFromRawData(doc.rawData);
    }
}

function editRejectedApproval(id) {
    const doc = state.approvalsData.find(a => a.id === id);
    if(!doc || !doc.rawData) return uiAlert('구버전 결재 문서는 수정 데이터를 지원하지 않습니다. 삭제 후 새로 작성해 주십시오.');

    // 최종 승인된 문서인지 확인
    const isApproved = doc.vpStatus === '승인' && doc.presStatus === '승인';

    // 2-30: 공고문은 승인본을 제자리에서 고치는 길이 없다 — 내용을 불러와 고쳐서 다시 올린다(원래 문서는 그대로 둔다).
    //   editingApprovedDocId 를 세우지 않는다(§4.10 — 세우면 다른 작성 폼이 그 승인 문서를 덮어쓸 수 있다).
    if (isApproved && doc.rawData.type === 'notice') {
        uiConfirm('승인된 공고문입니다. 내용을 불러와 고쳐서 다시 올릴까요?<br><span style="color:var(--text-sub); font-size:13px;">승인된 원래 문서는 그대로 남습니다.</span>', () => {
            restoreApprovalForm(doc);
            document.getElementById('approvalViewArea').style.display = 'none';
        });
        return;
    }

    if(isApproved) {
        // 최종 승인된 문서: 재결재 없이 수정만
        uiConfirm('승인된 문서를 고칠까요?<br><span style="color:var(--text-sub); font-size:13px;">고치기 전 내용은 \'이전&nbsp;판\'으로 남아요.</span>', async () => {
            showLoading('데이터 불러오는 중...');
            try {
                // 수정할 문서 ID 저장
                window.editingApprovedDocId = id;

                restoreApprovalForm(doc);

                document.getElementById('approvalViewArea').style.display = 'none';
                // 10-19 '짧게 2': 안내창을 띄우지 않는다 — 버튼 위 '승인 문서를 고치는 중이에요.' 한 줄과 버튼 이름(결재 그대로 두고 저장)이 말한다
            } catch(e) { uiAlert('오류 발생: ' + escHtml(e.message)); } finally { hideLoading(); }
        });
    } else {
        // 기존 로직: 반려/임시저장 문서 수정
        // ★원본은 여기서 지우지 않는다 (2026-10-14 QA U04 — 불러오는 순간 지워서, 고치다 그만두면 서버 판이 없었다).
        //   새로 저장·결재 올리기가 성공한 뒤 finishDraftReplace 가 지운다. 반려 문서의 '이전 판'도 그때 남긴다(2-30).
        uiConfirm('이 문서를 작성 폼으로 불러올까요?<br><span style="color:var(--text-sub); font-size:13px;">다시 저장하거나 결재를 올리면 이 문서가 새 문서로 바뀝니다. 그 전까지는 결재함에 그대로 남습니다.</span>', () => {
            try {
                restoreApprovalForm(doc);
                // §4.10 — 승인본을 고치다 그만둔 편집 상태가 남아 있으면, 이 문서를 올릴 때 그 승인본을 덮어쓴다
                window.editingApprovedDocId = null;
                const kind = doc.rawData.type === 'doc' ? 'doc' : doc.rawData.type === 'notice' ? 'notice'
                    : (doc.type === 'expense' || doc.rawData.expTitle) ? 'expense' : null;
                state.replaceDraft = kind ? { id, kind, rejected: doc.status === '반려' } : null;

                document.getElementById('approvalViewArea').style.display = 'none';
                uiToast('문서를 불러왔어요. 고친 뒤 다시 올려 주세요.', 'info', 3500);   // 10-19: 확인창 뒤 안내창을 또 띄우지 않는다
            } catch(e) { uiAlert('오류 발생: ' + escHtml(e.message)); }
        });
    }
}

function updateApprovalStatus(id, actionType) {
    const msg = actionType === '승인' ? '이 문서를 승인하시겠습니까?'
              : actionType === '반려' ? '이 문서를 반려하시겠습니까?'
              : actionType === '대기' ? '이 문서를 결재 올리시겠습니까?'
              // M2: 상신 취소 = 삭제가 아니라 임시 저장함으로 복귀 (버튼 라벨이 약속하는 동작)
              : actionType === '임시저장' ? '결재 올린 것을 취소하고 임시 저장함으로 되돌릴까요?<br><span style="color:var(--text-sub); font-size:13px;">문서는 삭제되지 않으며, 이미 진행된 결재 표시는 초기화됩니다.</span>'
              : `이 문서를 [${actionType}] 처리하시겠습니까?`;
    uiConfirm(msg, async () => {
        showLoading('처리 중...');
        try {
            const docRef = aptCol("approvals").doc(id);
            
            // 트랜잭션으로 동시 결재 충돌 방지
            await db.runTransaction(async (transaction) => {
                const docSnap = await transaction.get(docRef);
                if (!docSnap.exists) throw new Error('문서가 존재하지 않습니다.');
                
                const data = docSnap.data();
                let updateObj = {};
                
                if (actionType === '반려') {
                    updateObj.status = '반려'; 
                    if (state.currentUserRole === 'vp') updateObj.vpStatus = '반려';
                    if (state.currentUserRole === 'president') updateObj.presStatus = '반려';
                } else if (actionType === '승인') {
                    if (state.currentUserRole === 'vp') {
                        updateObj.vpStatus = '승인';
                        if (data.presStatus === '승인') updateObj.status = '승인';
                    }
                    if (state.currentUserRole === 'president') {
                        updateObj.presStatus = '승인';
                        if (data.vpStatus === '승인') updateObj.status = '승인';
                    }
                } else if (actionType === '대기') {
                    updateObj.status = '대기';
                } else if (actionType === '임시저장') {
                    // M2: 상신 취소 — 부분 결재 흔적까지 리셋해 재상신이 처음부터 시작되게
                    updateObj.status = '임시저장';
                    updateObj.vpStatus = '대기';
                    updateObj.presStatus = '대기';
                }

                transaction.update(docRef, updateObj);
            });
            
            uiAlert(actionType === '임시저장' ? '결재 올린 것을 취소했습니다. 임시 저장함에 있습니다.' : '결재가 정상 처리되었습니다.');
            document.getElementById('approvalViewArea').style.display = 'none';
            // 본사 관제뷰 캐시 갱신 — officer(role:'officer')가 승인/반려한 경우는 규칙상 쓰기 권한이 없어
            // permission-denied로 조용히 실패한다(무중단 원칙). 다음에 소장이 뭐라도 저장할 때 다시 맞춰진다.
            refreshSiteSummary().catch(() => {});
        } catch(e) { uiAlert('오류 발생: ' + escHtml(e.message)); } finally { hideLoading(); }
    });
}

// ── 결재함 타입 필터 (전체/공문/지출) ──────────────────────────
// CSS 클래스로 카드만 숨김 — onSnapshot 재렌더 없이 즉시 전환.
function setApprovalTypeFilter(type) {
    const card = document.getElementById('apprListCard');
    if (card) {
        card.classList.remove('filter-official', 'filter-expense');
        if (type === 'official') card.classList.add('filter-official');
        else if (type === 'expense') card.classList.add('filter-expense');
    }
    document.querySelectorAll('[data-action="setApprovalTypeFilter"]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.type === (type || 'all'));
    });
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
    const scale = Math.min(1, avail / APPR_PREVIEW_PAGE_W);
    doc.style.transform = 'scale(' + scale + ')';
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
})();

// setSanitizedHtml 는 검사(scripts/check-stored-html.mjs)가 부른다 —
// 저장 HTML 정화는 눈으로 확인하기 어려운 자리라 자동 점검이 붙어 있다.
export { setSanitizedHtml };
export { loadApprovals, setApprovalTab, setApprovalTypeFilter, viewApproval, deleteApproval, printApproval, loadDraftDoc, editRejectedApproval, updateApprovalStatus, viewApprovalRevisions, showApprovalRevision };
