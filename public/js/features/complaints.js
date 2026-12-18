import { state } from '../store.js';
import { db, aptCol, logChange } from '../api/firebase.js';
import { escHtml, html, nl2br, uiAlert, uiConfirm, showLoading, hideLoading, changeTab, showSkeleton, uiToast } from '../utils/dom.js';
import { getTodayStr } from '../utils/date.js';
import { renderTagSelector, setTags, renderTagChipsReadonly } from './tags.js';
import { uploadPhotosToStorage, renderPhotos } from './photos.js';
// NOTE: worklog.js 를 직접 import 하면 worklog ↔ complaints 순환 참조 발생.
// 모아보기 리렌더는 CustomEvent 로 느슨하게 통지 (worklog.js 에서 리스너 등록).
import { setSubscription } from '../subscriptions.js';
import { refreshSiteSummary } from './summary.js';
import { commitComplaintStatus, commitComplaintCreate, commitComplaintUpdate, commitComplaintDelete } from '../api/records.js';

// 천장(8초)에 걸렸을 때의 안내. ★'실패'가 아니다 — 쓰기는 큐에 남아 연결되면 민원·record 가 함께 반영된다.
//   그래서 "다시 저장하세요"라고 하지 않는다(다시 누르면 같은 민원이 두 벌이 된다, §4.13).
const SLOW_SAVE_MSG = '연결이 느려 저장 확인이 늦어지고 있어요.<br>목록에 보이면 저장된 것이니, 창을 닫지 말고 잠시 기다려 주세요.';

function renderComplaintCard(card) {
    const isLegacy = card._legacy;
    // onclick 안의 ID 는 HTML 속성값이라 escHtml 로 충분 (따옴표 이스케이프)
    const actionBtns = isLegacy
        ? html`<button class="btn-mini" data-action="migrateOneWorkLog" data-id="${card._realId}">이관</button>`
        : html`<button class="btn-mini" data-action="editComplaint" data-id="${card._id}">수정</button>
               <button class="btn-mini btn-mini-del" data-action="deleteComplaint" data-id="${card._id}">삭제</button>`;

    const itemsHtml = card.subItems.map(s => {
        const nextStatus = s.done ? '처리중' : '완료';
        const mode = isLegacy ? 'legacy' : (card._multiSub ? 'sub' : 'single');
        const refId = isLegacy ? card._realId : card._id;
        const text = (s.text || '').replace(/^[-•·\s]+/, '').replace(/\n+/g, ' ');
        return html`
            <div class="cl-row ${s.done ? 'cl-done' : ''}">
                <span class="cl-dot ${s.done ? 'done' : ''}" role="checkbox" aria-checked="${s.done}" data-action="complaintToggleDot" data-mode="${mode}" data-id="${refId}" data-next="${nextStatus}" data-idx="${s.idx}"></span>
                <span class="cl-text">${text}</span>
            </div>`;
    });

    const allTags = card.tags || [];
    const tagsBottom = renderTagChipsReadonly(allTags); // 기존 헬퍼 결과(문자열) — 신뢰 HTML 로 취급
    const memoBottom = card.memo
        ? html`<div class="card-memo">${nl2br(card.memo)}</div>`
        : '';

    const total = card.subItems.length;
    const doneCount = card.subItems.filter(s => s.done).length;
    const allDone = doneCount === total;
    const progressBadge = total > 1
        ? html`<span class="card-progress-badge ${allDone ? 'done' : ''}">${doneCount}/${total} 완료</span>`
        : '';

    const subjectLine = renderSubjectLine(card);

    return html`<div class="log-item card-complaint${allDone ? ' card-complaint-done' : ''}">
        <div class="card-action-row">${actionBtns}</div>
        <div class="log-date" style="display:flex; align-items:center; gap:8px;">${card.date || ''}${progressBadge}</div>
        ${subjectLine}
        <div class="cl-lines">${itemsHtml}</div>
        ${memoBottom}
        ${tagsBottom ? html`<div style="margin-top:10px;">${html.raw(tagsBottom)}</div>` : ''}
    </div>`;
}

const SUBJECT_LABELS = { tenant: '임차인', visitor: '건물이용자', agency: '외부기관' };
function renderSubjectLine(card) {
    const t = card.subjectType;
    const main = (card.subjectMain || '').trim();
    const sub = (card.subjectSub || '').trim();
    if (!t && !main && !sub) return '';
    const parts = [];
    if (t && SUBJECT_LABELS[t]) parts.push(SUBJECT_LABELS[t]);
    if (main) parts.push(main);
    if (sub) parts.push(sub);
    if (parts.length === 0) return '';
    return html`<div class="card-subject-line">${parts.join(' · ')}</div>`;
}

// ============================================
// 민원 관리 (complaints 컬렉션)
// ============================================
function initComplaintTab() {
    const dateInput = document.getElementById('complaintDate');
    if (dateInput && !dateInput.value) dateInput.value = getTodayStr();
    renderTagSelector(document.getElementById('complaintTagContainer'), 'complaint');
    loadComplaints();
    loadLegacyComplaintsAll();
}

// 레거시 민원: 개별 항목 완료 토글 (legacyResolvedIdx 배열로 관리)
async function toggleLegacyResolved(workLogId, newStatus, itemIdx) {
    if (!workLogId) return;
    const idx = parseInt(itemIdx, 10);
    showLoading('상태 변경 중...');
    try {
        const ref = aptCol('workLogs').doc(workLogId);
        const snap = await ref.get();
        if (!snap.exists) throw new Error('원본 없음');
        const d = snap.data();
        const arr = Array.isArray(d.legacyResolvedIdx) ? [...d.legacyResolvedIdx] : [];
        const pos = arr.indexOf(idx);
        if (newStatus === '완료' && pos === -1) arr.push(idx);
        if (newStatus === '처리중' && pos !== -1) arr.splice(pos, 1);
        await ref.update({ legacyResolvedIdx: arr });
    } catch (e) { uiAlert('오류: ' + escHtml(e.message)); } finally { hideLoading(); }
}

// 한 workLog 문서를 여러 건의 complaints 문서로 분리 이관
async function migrateOneWorkLog(workLogId) {
    const ref = aptCol('workLogs').doc(workLogId);
    const snap = await ref.get();
    if (!snap.exists) throw new Error('원본을 찾을 수 없습니다.');
    const d = snap.data();
    if (!d.complaint || d.complaint.trim() === '') return 0;

    const items = splitComplaintContent(d.complaint);
    const finalItems = items.length > 0 ? items : [d.complaint.trim()];
    const resolvedIdx = Array.isArray(d.legacyResolvedIdx) ? d.legacyResolvedIdx : [];
    const baseResolved = finalItems.length === 1 ? (d.isResolved === true) : false;

    const batch = db.batch();
    finalItems.forEach((itemText, idx) => {
        const isResolved = resolvedIdx.includes(idx) || baseResolved;
        const newRef = aptCol('complaints').doc();
        batch.set(newRef, {
            date: d.date || getTodayStr(),
            title: itemText.substring(0, 80) || '(제목 없음)',
            content: itemText,
            status: isResolved ? '완료' : '처리중',
            memo: '',
            tags: [],
            photos: idx === 0 ? (d.complaintPhotos || []) : [],
            createdAt: firebase.firestore.FieldValue.serverTimestamp(),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            _migratedFrom: workLogId,
            _migratedItemIdx: idx
        });
    });
    batch.update(ref, {
        complaint: firebase.firestore.FieldValue.delete(),
        complaintPhotos: firebase.firestore.FieldValue.delete(),
        legacyResolvedIdx: firebase.firestore.FieldValue.delete()
    });
    await batch.commit();
    return finalItems.length;
}

// 레거시 민원 전체 로드 (workLogs.complaint 필드 기반, 기존 데이터)
state.legacyComplaintsAll = [];
// 민원 텍스트를 개별 건으로 분리:
//   - 줄바꿈(\n) 한 줄 = 한 항목 (= 체크박스 1개)
//   - 한 줄 안에 inline " - " 가 있으면 그것도 분리
//   - 줄 앞의 bullet(- / • / ·) 은 제거
function splitComplaintContent(text) {
    if (!text) return [];
    const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    const items = [];
    lines.forEach(line => {
        const stripped = line.replace(/^[-•·]\s*/, '');
        const parts = splitOnOuterDashes(stripped);
        parts.forEach(p => {
            const t = p.replace(/^[-•·\s]+/, '').trim();
            if (t) items.push(t);
        });
    });
    return items;
}

// 괄호 밖의 " - " 만 split (예: "A(4/9 일수-계산) - B" → ["A(4/9 일수-계산)", "B"])
function splitOnOuterDashes(str) {
    const result = [];
    let depth = 0, cur = '';
    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (ch === '(' || ch === '[') depth++;
        else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
        if (depth === 0 && ch === ' ' && (str[i + 1] === '-' || str[i + 1] === '•' || str[i + 1] === '·') && str[i + 2] === ' ') {
            result.push(cur);
            cur = '';
            i += 2;
            continue;
        }
        cur += ch;
    }
    if (cur.length > 0) result.push(cur);
    return result;
}

function loadLegacyComplaintsAll() {
    setSubscription('legacyComplaints', aptCol("workLogs").limit(50).onSnapshot(snap => {
        state.legacyComplaintsAll = [];
        snap.forEach(doc => {
            const d = doc.data();
            if (d.complaint && d.complaint.trim() !== '') {
                // 불렛별로 개별 건으로 분리하여 표시
                const items = splitComplaintContent(d.complaint);
                const resolvedIdx = Array.isArray(d.legacyResolvedIdx) ? d.legacyResolvedIdx : [];
                if (items.length === 0) items.push(d.complaint.trim());
                items.forEach((itemText, idx) => {
                    const itemResolved = resolvedIdx.includes(idx) || (items.length === 1 && d.isResolved === true);
                    state.legacyComplaintsAll.push({
                        id: 'legacy_' + doc.id + '_' + idx,
                        _realId: doc.id,
                        _itemIdx: idx,
                        _totalItems: items.length,
                        date: d.date || '',
                        title: itemText.substring(0, 80),
                        content: itemText,
                        status: itemResolved ? '완료' : '처리중',
                        tags: [],
                        photos: idx === 0 ? (d.complaintPhotos || []) : [],
                        memo: '',
                        _legacy: true
                    });
                });
            }
        });
        // 일괄 이관 버튼 표시
        const btn = document.getElementById('btnMigrateAll');
        const countEl = document.getElementById('legacyCount');
        if (btn && countEl) {
            if (state.legacyComplaintsAll.length > 0) {
                btn.style.display = 'inline-block';
                countEl.textContent = state.legacyComplaintsAll.length;
            } else {
                btn.style.display = 'none';
            }
        }
    }, err => console.error('레거시 민원 로드 오류:', err)));
}

// 전체 레거시 민원 일괄 이관 (각 항목은 개별 문서로 분리)
async function migrateAllLegacyComplaints() {
    // 중복된 workLog 제거 (같은 _realId 당 1번만 처리)
    const uniqueWorkLogIds = [...new Set(state.legacyComplaintsAll.map(x => x._realId))];
    const docCount = uniqueWorkLogIds.length;
    const itemCount = state.legacyComplaintsAll.length;
    if (docCount === 0) return uiAlert('이관할 이전 민원이 없습니다.');

    uiConfirm({ ok: '옮기기', msg: `옛 업무일지 ${docCount}건에서 민원 ${itemCount}건을 옮길까요?<br><span class="modal-note">한 줄에 여러 건이 묶여 있으면 각각 나뉘어요.</span>` }, async () => {
        showLoading(`0 / ${docCount} 이관 중...`);
        let success = 0;
        let totalItems = 0;
        let failed = 0;
        for (let i = 0; i < uniqueWorkLogIds.length; i++) {
            const id = uniqueWorkLogIds[i];
            try {
                const n = await migrateOneWorkLog(id);
                success++;
                totalItems += n;
            } catch (e) {
                console.error('이관 실패:', id, e);
                failed++;
            }
            showLoading(`${i + 1} / ${docCount} 이관 중...`);
        }
        hideLoading();
        uiAlert(`이관 완료! ${success}개 업무일지 → ${totalItems}건 민원${failed > 0 ? ` (실패: ${failed}건)` : ''}`);
    });
}

function loadComplaints() {
    // 데이터 도착 전 스켈레톤
    showSkeleton('complaintListContainer', 3);

    // orderBy 없이 전체 로드 후 클라이언트 정렬
    // (orderBy("date") 쓰면 date 필드 없는 문서가 Firestore에서 제외되어 처리중 민원 누락 가능)
    // ★상한 없음 — orderBy 없이 limit(200) 이면 문서 ID 순 앞 200건이라, 200건을 넘는 순간 최근 민원까지 무작위로 빠진다(QA 12-01 §9).
    setSubscription('complaints', aptCol("complaints")
        .onSnapshot(snapshot => {
            state.complaintsData = [];
            snapshot.forEach(doc => {
                const data = doc.data();
                data.id = doc.id;
                state.complaintsData.push(data);
            });
            // 클라이언트 정렬: date 내림차순, date 없으면 맨 뒤
            state.complaintsData.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
            // 통합 탭(오늘의 기록)도 리렌더
            document.dispatchEvent(new CustomEvent('record:refresh'));
            // 모아보기에도 반영
            if (document.getElementById('logComplaintContainer')) {
                document.dispatchEvent(new CustomEvent('logs:refresh'));
            }
        }, err => {
            // permission-denied는 로그아웃 시 정상 발생 → uiAlert 없이 로그만
            console.error('민원 로드 오류:', err);
        })
    );
}

async function saveComplaint() {
    const date = document.getElementById('complaintDate').value;
    const content = document.getElementById('complaintContent').value.trim();
    const status = document.getElementById('complaintStatus').value || '처리중';
    const memo = document.getElementById('complaintMemo').value;
    const subjectEl = document.getElementById('complaintSubjectType');
    const subjectType = subjectEl ? subjectEl.value : 'tenant';   // '' = 주체를 안 적은 옛 민원 그대로(setComplaintSubject)
    const subjectMain = (document.getElementById('complaintSubjectMain') || {}).value || '';
    const subjectSub = (document.getElementById('complaintSubjectSub') || {}).value || '';

    if (!date) return uiAlert('접수 일자를 선택해주세요.');
    if (!content) return uiAlert('민원 내용을 입력해주세요.');

    // 제목은 내용의 첫 줄(검색/요약용)로 자동 생성
    const title = (content.split('\n')[0] || '').substring(0, 80);

    const editingId = state.editingComplaintId;
    showLoading('사진 업로드 중...');
    try {
        const photoUrls = await uploadPhotosToStorage(state.currentComplaintPhotos, 'complaints');

        showLoading('저장 중...');
        const obj = {
            date: date,
            title: title,
            content: content,
            memo: memo,
            subjectType: subjectType,
            subjectMain: subjectMain.trim(),
            subjectSub: subjectSub.trim(),
            tags: [...state.selectedComplaintTags],
            photos: photoUrls,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        };

        if (editingId) {
            // 덮어쓰기 전 원본 스냅샷만 확보하고, 이력은 DB 쓰기 성공 뒤에 남긴다(실패 시 가짜 이력 방지)
            const prev = (state.complaintsData || []).find(x => x.id === editingId);
            const prevText = prev ? (prev.content || prev.title || '') : '';
            const prevDate = prev ? (prev.date || '') : '';
            // ★status 를 쓰지 않는다(2026-09-14). 이 폼의 status 는 숨은 입력(#complaintStatus) =
            //   **폼을 연 때의 값**이라, 그 사이 다른 화면·기기에서 완료된 민원을 '처리중'으로 되돌렸다.
            //   상태는 목록의 점 · 상태 선택 · 완료 버튼(commitComplaintStatus)만 바꾼다.
            //   내용·날짜·접수 주체는 대응 record 도 같은 batch 로 따라간다(api/records.js).
            const up = await commitComplaintUpdate(editingId, obj);
            if (prev) logChange(`complaints/${editingId}`, prevText, content,
                { date: prevDate, kind: '민원', op: 'update' });
            uiAlert(up.slow ? SLOW_SAVE_MSG : '민원이 수정되었습니다.');
        } else {
            obj.status = status;   // 새 민원은 언제나 폼 기본값('처리중')으로 시작한다
            obj.createdAt = firebase.firestore.FieldValue.serverTimestamp();
            const made = await commitComplaintCreate(obj, { source: 'worklog', rawText: content });
            uiAlert(made.slow ? SLOW_SAVE_MSG : '민원이 접수되었습니다.');
        }
        cancelComplaintEdit();
        refreshSiteSummary().catch(() => { }); // 본사 관제뷰 캐시 갱신
    } catch (err) {
        uiAlert('저장 오류: ' + escHtml(err.message));
    } finally { hideLoading(); }
}

function editComplaint(id) {
    const c = state.complaintsData.find(x => x.id === id);
    if (!c) { uiAlert('민원을 찾을 수 없어요.'); return; }
    state.editingComplaintId = id;

    // 통합 탭(tab2)으로 전환
    // ★예전에는 여기서 .nav-item 을 찾아 if(navItem) 로 감쌌다. 사이드바 클래스가
    //   .sb6-item 으로 바뀐 뒤 그 셀렉터가 늘 null 이 되어 **탭 전환이 통째로 죽었다** —
    //   폼은 뒤에서 채워지는데 화면은 모아보기에 그대로라 "수정이 안 먹는다"로 보였다.
    //   찾는 일은 changeTab 이 한다(utils/dom.js). 여기서 다시 찾지 말 것.
    changeTab('tab2');

    document.getElementById('complaintDate').value = c.date || '';
    document.getElementById('complaintContent').value = c.content || '';
    document.getElementById('complaintStatus').value = c.status || '처리중';
    document.getElementById('complaintMemo').value = c.memo || '';
    const mainEl = document.getElementById('complaintSubjectMain');
    const subEl = document.getElementById('complaintSubjectSub');
    if (mainEl) mainEl.value = c.subjectMain || '';
    if (subEl) subEl.value = c.subjectSub || '';
    if (typeof window.setComplaintSubject === 'function') {
        window.setComplaintSubject(c.subjectType || '');   // 비어 있던 주체를 고칠 때 임차인으로 채우지 않는다
    }
    state.currentComplaintPhotos = [...(c.photos || [])];
    renderPhotos('complaint');
    setTags('complaint', c.tags || []);

    document.getElementById('btnSaveComplaint').innerHTML = '수정 저장';
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function cancelComplaintEdit() {
    state.editingComplaintId = null;
    document.getElementById('complaintDate').value = state.recordDate || getTodayStr();
    document.getElementById('complaintContent').value = '';
    document.getElementById('complaintStatus').value = '처리중';
    document.getElementById('complaintMemo').value = '';
    const mainEl = document.getElementById('complaintSubjectMain');
    const subEl = document.getElementById('complaintSubjectSub');
    if (mainEl) mainEl.value = '';
    if (subEl) subEl.value = '';
    if (typeof window.setComplaintSubject === 'function') {
        window.setComplaintSubject('tenant');
    }
    state.currentComplaintPhotos = [];
    renderPhotos('complaint');
    setTags('complaint', []);

    const saveBtn = document.getElementById('btnSaveComplaint');
    if (saveBtn) {
        saveBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg> 민원 등록';
    }
}

function deleteComplaint(id) {
    uiConfirm({ ok: '삭제', msg: '민원을 삭제할까요?' }, async () => {
        showLoading('삭제 중...');
        try {
            const gone = (state.complaintsData || []).find(x => x.id === id);
            const goneText = gone ? (gone.content || gone.title || '') : '';
            const goneDate = gone ? (gone.date || '') : '';
            // 민원 삭제와 대응 record 닫기를 batch 한 번에 — 따로 하면 그 사이 창이 닫힐 때 원본 없는 record 가 남는다
            const del = await commitComplaintDelete(id, { reason: '원본 민원 삭제' });
            if (gone) logChange(`complaints/${id}`, goneText, '', { date: goneDate, kind: '민원', op: 'delete' });
            if (del.slow) uiToast('연결이 느려 확인이 늦어요. 목록에서 사라졌으면 지워진 거예요.', 'info', 6000);
            if (state.editingComplaintId === id) cancelComplaintEdit();
            refreshSiteSummary().catch(() => { }); // 본사 관제뷰 캐시 갱신
        } catch (e) { uiAlert('오류: ' + escHtml(e.message)); } finally { hideLoading(); }
    });
}

async function updateComplaintStatus(id, newStatus) {
    showLoading('상태 변경 중...');
    try {
        const updateData = {
            status: newStatus,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        };
        if (newStatus === '완료') {
            updateData.resolvedAt = firebase.firestore.FieldValue.serverTimestamp();
        } else {
            updateData.resolvedAt = firebase.firestore.FieldValue.delete();
        }
        await commitComplaintStatus(id, updateData);     // records 상태도 같은 batch 로 따라간다(2-20)
        refreshSiteSummary().catch(() => { }); // 본사 관제뷰 캐시 갱신
    } catch (e) { uiAlert('오류: ' + escHtml(e.message)); } finally { hideLoading(); }
}

// 신규 민원 doc 안의 하위 bullet 항목별 완료 토글 (subResolvedIdx 배열)
async function toggleComplaintSubResolved(id, newStatus, subIdx) {
    const idx = parseInt(subIdx, 10);
    showLoading('상태 변경 중...');
    try {
        const ref = aptCol('complaints').doc(id);
        const snap = await ref.get();
        if (!snap.exists) throw new Error('민원 없음');
        const d = snap.data();
        // 총 서브 개수 계산
        const parts = splitComplaintContent(d.content || d.title || '');
        const total = parts.length > 0 ? parts.length : 1;
        let arr = Array.isArray(d.subResolvedIdx)
            ? [...new Set(d.subResolvedIdx.filter(i => Number.isInteger(i) && i >= 0 && i < total))]
            : [];
        // 기존 부모 status 로부터 초기값 추정 (subResolvedIdx 없었을 때 최초 진입)
        if (arr.length === 0 && d.status === '완료' && total > 1) {
            for (let i = 0; i < total; i++) arr.push(i);
        }
        const pos = arr.indexOf(idx);
        if (newStatus === '완료' && pos === -1 && idx >= 0 && idx < total) arr.push(idx);
        if (newStatus === '처리중' && pos !== -1) arr.splice(pos, 1);
        // 부모 status 자동 동기화
        const parentStatus = (arr.length === total) ? '완료' : '처리중';
        await commitComplaintStatus(id, {     // records 에는 부모 상태만 따라간다(2-20)
            subResolvedIdx: arr,
            status: parentStatus,
            resolvedAt: parentStatus === '완료'
                ? firebase.firestore.FieldValue.serverTimestamp()
                : firebase.firestore.FieldValue.delete(),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
        refreshSiteSummary().catch(() => { }); // 본사 관제뷰 캐시 갱신
    } catch (e) { uiAlert('오류: ' + escHtml(e.message)); } finally { hideLoading(); }
}

export { splitComplaintContent, splitOnOuterDashes, renderComplaintCard, loadComplaints, loadLegacyComplaintsAll, toggleLegacyResolved, toggleComplaintSubResolved, migrateOneWorkLog, migrateAllLegacyComplaints, initComplaintTab, saveComplaint, editComplaint, cancelComplaintEdit, deleteComplaint, updateComplaintStatus };
