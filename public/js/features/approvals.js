import { state } from '../store.js';
import { db, auth, storage, aptCol } from '../api/firebase.js';
import { escHtml, html, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab, uiToast } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, movePhoto, renderPhotos, removePhoto, clearPhotos } from './photos.js';
import { restoreExpenseFromRawData } from './expenses.js';
import { restoreDocFromRawData } from './docs.js';
import { setSubscription } from '../subscriptions.js';
import { syncMaintFromApprovals } from './maintAutogen.js';
import { refreshSiteSummary } from './summary.js';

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

    const walk = (node) => {
        Array.from(node.children).forEach((child) => {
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
    document.getElementById(elementId).innerHTML = sanitizeStoredHtml(html);
}

function loadApprovals() {
    const BADGE = 'padding:5px 12px; border-radius:20px; font-size:12px; font-weight:700; white-space:nowrap;';
    const CARD  = 'padding:12px 16px; background:var(--surface); border:1px solid var(--border); border-radius: var(--ds-radius-card); display:flex; justify-content:space-between; align-items:center; gap:10px; cursor:pointer; transition:box-shadow 0.15s;';
    const KINDBADGE = 'font-size:12px; padding:1px 7px; border-radius: var(--ds-radius-input); background:#F1F5F9; color:#64748B; white-space:nowrap;';

    setSubscription('approvals', aptCol("approvals").orderBy("timestamp", "desc").limit(50).onSnapshot(snapshot => {
        state.approvalsData = [];
        const draftContainer = document.getElementById('draftListContainer');

        const pendingCards = [];
        const finalizedCards = [];
        const draftCards = [];

        snapshot.forEach(doc => {
            const data = doc.data(); data.id = doc.id; state.approvalsData.push(data);

            const isExpense = !!(data.rawData && data.rawData.expTitle) || data.type === 'expense';
            const kind = isExpense ? 'expense' : 'official';
            const kindLabel = isExpense ? '지출' : '공문';

            if (data.status === '임시저장') {
                if (state.currentUserRole === 'manager') {
                    draftCards.push(html`
                        <div style="${html.raw(CARD)} border-left:4px solid #CBD5E1;" data-action="viewApproval" data-id="${data.id}" data-kind="${kind}" class="card-hover-shadow">
                            <div style="min-width:0;">
                                <div style="font-weight:700; font-size:14px; color:var(--text-main); min-width:0; overflow-wrap:anywhere;">${data.title}</div>
                                <div style="display:flex; align-items:center; gap:6px; margin-top:4px;">
                                    <span style="${html.raw(KINDBADGE)}">${kindLabel}</span>
                                    <span style="font-size:12px; color:var(--text-sub);">${data.date}</span>
                                </div>
                            </div>
                            <span style="${html.raw(BADGE)} background:#F1F5F9; color:#64748B;">임시저장</span>
                        </div>`);
                }
            } else {
                let borderColor, badgeStyle, badgeText;

                const role      = state.currentUserRole;
                const vpPending   = data.vpStatus   !== '승인';
                const presPending = data.presStatus !== '승인';

                if (data.vpStatus === '승인' && data.presStatus === '승인') {
                    borderColor = '#10B981'; badgeStyle = BADGE + 'background:#D1FAE5; color:#065F46;'; badgeText = '✓ 최종 승인';
                } else if (data.vpStatus === '반려' || data.presStatus === '반려') {
                    borderColor = '#EF4444'; badgeStyle = BADGE + 'background:#FEE2E2; color:#991B1B;'; badgeText = '반려';
                } else if (role === 'manager') {
                    // 소장: 누가 결재 안 했는지 표시
                    borderColor = '#F59E0B'; badgeStyle = BADGE + 'background:#FEF3C7; color:#92400E;';
                    if (!vpPending && presPending)       badgeText = '회장 결재 대기';
                    else if (vpPending && !presPending)  badgeText = '부회장 결재 대기';
                    else                                 badgeText = '결재 대기중';
                } else if (role === 'president') {
                    // 회장: 내 차례면 "결재 요청", 이미 했으면 "결재 대기"
                    if (presPending) {
                        borderColor = '#F59E0B'; badgeStyle = BADGE + 'background:#FEF3C7; color:#92400E;'; badgeText = '결재 요청';
                    } else {
                        borderColor = '#CBD5E1'; badgeStyle = BADGE + 'background:#F1F5F9; color:#64748B;'; badgeText = '결재 대기';
                    }
                } else if (role === 'vp') {
                    // 부회장: 내 차례면 "결재 요청", 이미 했으면 "결재 대기"
                    if (vpPending) {
                        borderColor = '#F59E0B'; badgeStyle = BADGE + 'background:#FEF3C7; color:#92400E;'; badgeText = '결재 요청';
                    } else {
                        borderColor = '#CBD5E1'; badgeStyle = BADGE + 'background:#F1F5F9; color:#64748B;'; badgeText = '결재 대기';
                    }
                } else {
                    borderColor = '#F59E0B'; badgeStyle = BADGE + 'background:#FEF3C7; color:#92400E;'; badgeText = '결재 대기중';
                }

                const isFinalized =
                    (data.vpStatus === '승인' && data.presStatus === '승인') ||
                    data.vpStatus === '반려' || data.presStatus === '반려';

                const card = html`
                    <div style="${html.raw(CARD)} border-left:4px solid ${borderColor};" data-action="viewApproval" data-id="${data.id}" data-kind="${kind}" class="card-hover-shadow">
                        <div style="min-width:0;">
                            <div style="font-weight:700; font-size:14px; color:var(--text-main); min-width:0; overflow-wrap:anywhere;">${data.title}</div>
                            <div style="display:flex; align-items:center; gap:6px; margin-top:4px;">
                                <span style="${html.raw(KINDBADGE)}">${kindLabel}</span>
                                <span style="font-size:12px; color:var(--text-sub);">${data.date}</span>
                            </div>
                        </div>
                        <span style="${html.raw(badgeStyle)}">${badgeText}</span>
                    </div>`;

                if (isFinalized) finalizedCards.push(card);
                else pendingCards.push(card);
            }
        });

        const pendingEl   = document.getElementById('approvalPendingContainer');
        const finalizedEl = document.getElementById('approvalFinalizedContainer');
        if (pendingEl) pendingEl.innerHTML = pendingCards.length
            ? html`${pendingCards}`
            : html`<p style="text-align:center; color:var(--text-sub); padding:30px;">진행중인 문서가 없습니다.</p>`;
        if (finalizedEl) finalizedEl.innerHTML = finalizedCards.length
            ? html`${finalizedCards}`
            : html`<p style="text-align:center; color:var(--text-sub); padding:30px;">완료된 문서가 없습니다.</p>`;

        const pendingCount   = document.getElementById('approvalTabCountPending');
        const finalizedCount = document.getElementById('approvalTabCountFinalized');
        if (pendingCount)   pendingCount.textContent   = pendingCards.length;
        if (finalizedCount) finalizedCount.textContent = finalizedCards.length;

        // 9d: 진행중 건수를 사이드바 '문서·결재' 배지 + 문서 탭바 배지에 반영 ('사람이 기다리는 일'만 색)
        const n = pendingCards.length;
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
    const BTN_REJ  = BTN_BASE + 'background:white; color:#64748B; border:1.5px solid #E2E8F0;';              // 반려

    const dataSet = type === 'meeting' ? state.meetingsData : state.approvalsData;
    const doc = dataSet.find(a => a.id === id);
    
    if(doc) {
        if (type === 'meeting') {
            setSanitizedHtml('meetDocContent', doc.html);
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
                            <span style="background:#F1F5F9; color:#64748B; padding:10px 18px; border-radius: var(--ds-radius-card); font-weight:700; font-size:13px;">${statusText}</span>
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

function deleteApproval(id) {
    uiConfirm('해당 문서를 삭제하시겠습니까?', async () => {
        showLoading('삭제 중...');
        try {
            await aptCol("approvals").doc(id).delete();
            document.getElementById('approvalViewArea').style.display = 'none';
        } catch (err) { uiAlert('오류 발생: ' + err.message); } finally { hideLoading(); }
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
    } else if (doc.type === 'expense' || doc.rawData.expTitle) {
        restoreExpenseFromRawData(doc.rawData);
    }
}

function editRejectedApproval(id) {
    const doc = state.approvalsData.find(a => a.id === id);
    if(!doc || !doc.rawData) return uiAlert('구버전 결재 문서는 수정 데이터를 지원하지 않습니다. 삭제 후 새로 작성해 주십시오.');

    // 최종 승인된 문서인지 확인
    const isApproved = doc.vpStatus === '승인' && doc.presStatus === '승인';
    
    if(isApproved) {
        // 최종 승인된 문서: 재결재 없이 수정만
        uiConfirm('승인된 문서를 수정하시겠습니까?<br><br><span style="color:var(--text-sub); font-size:14px;">※ 결재 상태는 유지되며, 내용만 수정됩니다.</span>', async () => {
            showLoading('데이터 불러오는 중...');
            try {
                // 수정할 문서 ID 저장
                window.editingApprovedDocId = id;

                restoreApprovalForm(doc);

                document.getElementById('approvalViewArea').style.display = 'none';
                uiAlert('데이터를 불러왔습니다. 수정 후 [승인 문서 업데이트] 버튼을 눌러주세요.');
            } catch(e) { uiAlert('오류 발생: ' + e.message); } finally { hideLoading(); }
        });
    } else {
        // 기존 로직: 반려/임시저장 문서 수정
        uiConfirm('문서를 수정하시겠습니까?<br><br><span style="color:var(--danger); font-size:14px;">※ 기존 문서는 삭제되며, 작성 폼으로 데이터를 불러옵니다.</span>', async () => {
            showLoading('데이터 불러오는 중...');
            try {
                await aptCol("approvals").doc(id).delete();

                restoreApprovalForm(doc);

                document.getElementById('approvalViewArea').style.display = 'none';
                uiAlert('데이터를 성공적으로 불러왔습니다. 내용을 변경한 뒤 다시 올려 주십시오.');
            } catch(e) { uiAlert('오류 발생: ' + e.message); } finally { hideLoading(); }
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
        } catch(e) { uiAlert('오류 발생: ' + e.message); } finally { hideLoading(); }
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

export { loadApprovals, setApprovalTab, setApprovalTypeFilter, viewApproval, deleteApproval, printApproval, loadDraftDoc, editRejectedApproval, updateApprovalStatus };
