import { state } from '../store.js';
import { db, auth, storage, aptCol, logChange } from '../api/firebase.js';
import { escHtml, html, nl2br, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab, showSkeleton, uiToast } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, movePhoto, renderPhotos, removePhoto, clearPhotos } from './photos.js';
// NOTE: worklog.js 를 직접 import 하면 worklog ↔ complaints 순환 참조 발생.
// 모아보기 리렌더는 CustomEvent 로 느슨하게 통지 (worklog.js 에서 리스너 등록).
import { setSubscription } from '../subscriptions.js';
import { refreshSiteSummary } from './summary.js';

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
    const sub  = (card.subjectSub  || '').trim();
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
    } catch (e) { uiAlert('오류: ' + e.message); } finally { hideLoading(); }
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
        if (depth === 0 && ch === ' ' && (str[i+1] === '-' || str[i+1] === '•' || str[i+1] === '·') && str[i+2] === ' ') {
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
        renderComplaints();
    }, err => console.error('레거시 민원 로드 오류:', err)));
}

// 전체 레거시 민원 일괄 이관 (각 항목은 개별 문서로 분리)
async function migrateAllLegacyComplaints() {
    // 중복된 workLog 제거 (같은 _realId 당 1번만 처리)
    const uniqueWorkLogIds = [...new Set(state.legacyComplaintsAll.map(x => x._realId))];
    const docCount = uniqueWorkLogIds.length;
    const itemCount = state.legacyComplaintsAll.length;
    if (docCount === 0) return uiAlert('이관할 이전 민원이 없습니다.');

    uiConfirm(`이전 업무일지 ${docCount}건(총 ${itemCount}개 민원 항목)을 새 민원 시스템으로 이관하시겠습니까?<br><span style="font-size:13px; color:var(--text-sub);">불렛(-)으로 묶인 여러 민원은 각각 별도 건으로 자동 분리됩니다.</span>`, async () => {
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
    setSubscription('complaints', aptCol("complaints")
        .limit(200)
        .onSnapshot(snapshot => {
            state.complaintsData = [];
            snapshot.forEach(doc => {
                const data = doc.data();
                data.id = doc.id;
                state.complaintsData.push(data);
            });
            // 클라이언트 정렬: date 내림차순, date 없으면 맨 뒤
            state.complaintsData.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
            renderComplaints();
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

function filterComplaints(filter, btn) {
    state.currentComplaintFilter = filter;
    document.querySelectorAll('#tab9 .filter-btn').forEach(b => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    renderComplaints();
}

function renderComplaints() {
    const container = document.getElementById('complaintListContainer');
    if (!container) return;

    const searchText = (document.getElementById('complaintSearch')?.value || '').toLowerCase().trim();

    // 각 개별 건(레거시 bullet + 신규 민원)을 수집
    const allItems = [];
    (state.complaintsData || []).forEach(c => {
        // 신규 민원도 content 안에 " - "로 여러 건이 묶여 있으면 분리
        const parts = splitComplaintContent(c.content || c.title || '');
        const finalParts = parts.length > 0 ? parts : [(c.content || c.title || '').trim()];
        const subResolved = Array.isArray(c.subResolvedIdx) ? c.subResolvedIdx : [];
        const parentDone = c.status === '완료';
        finalParts.forEach((text, idx) => {
            let itemDone;
            if (finalParts.length === 1) {
                itemDone = parentDone;
            } else {
                // 다건: subResolvedIdx 우선, 없으면 부모 status 상속
                itemDone = subResolved.length > 0 ? subResolved.includes(idx) : parentDone;
            }
            allItems.push({
                date: c.date,
                resolvedAt: c.resolvedAt || null,
                text: text,
                status: itemDone ? '완료' : '처리중',
                tags: c.tags || [],
                memo: idx === 0 ? (c.memo || '') : '',
                _legacy: false,
                _id: c.id,
                _subIdx: idx,
                _totalSubs: finalParts.length,
                _groupKey: 'new_' + c.id,
            });
        });
    });
    (state.legacyComplaintsAll || []).forEach(c => {
        allItems.push({
            date: c.date,
            text: (c.content || c.title || '').replace(/^[-•·\s]+/, ''),
            status: c.status,
            tags: c.tags || [],
            memo: '',
            _legacy: true,
            _realId: c._realId,
            _itemIdx: c._itemIdx || 0,
            _groupKey: 'legacy_' + c._realId, // 같은 workLog = 같은 카드
        });
    });

    // 필터
    const filtered = allItems.filter(it => {
        if (state.currentComplaintFilter !== 'all' && it.status !== state.currentComplaintFilter) return false;
        if (searchText) {
            const inText = (it.text || '').toLowerCase().includes(searchText);
            const inTags = (it.tags || []).some(t => t.toLowerCase().includes(searchText));
            const inMemo = (it.memo || '').toLowerCase().includes(searchText);
            if (!inText && !inTags && !inMemo) return false;
        }
        return true;
    });

    // 날짜별 카드 분류 기준:
    //   - 레거시: 같은 workLog doc = 한 카드 (_groupKey 동일)
    //   - 신규: 같은 날짜의 신규 민원들도 한 카드로 묶어서 보여줌
    // 처리중 / 완료 기준으로 아이템 단위로 컬럼 분기
    const buildGroups = (items) => {
        // 먼저 날짜 기반 그룹 + 레거시는 워크로그별 그룹
        const groups = new Map();
        items.forEach(it => {
            const key = it._legacy ? it._groupKey : ('new_' + it.date);
            if (!groups.has(key)) groups.set(key, { date: it.date, _legacy: it._legacy, _realId: it._realId, items: [] });
            groups.get(key).items.push(it);
        });
        return [...groups.values()].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    };

    const pendingItems = filtered.filter(it => it.status !== '완료');
    const doneItems   = filtered.filter(it => it.status === '완료');

    // 완료 컷오프: resolvedAt(완료 처리 시각) 우선, 없으면 date(기입일) 사용
    const today  = new Date();
    const cutoff = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);

    const getResolvedDate = it => {
        if (it.resolvedAt) {
            return typeof it.resolvedAt.toDate === 'function'
                ? it.resolvedAt.toDate()
                : new Date(it.resolvedAt);
        }
        return it.date ? new Date(it.date) : null;
    };

    const recentDoneItems = doneItems.filter(it => {
        const d = getResolvedDate(it);
        return d && d >= cutoff;
    });
    const olderDoneItems  = doneItems.filter(it => {
        const d = getResolvedDate(it);
        return !d || d < cutoff;
    });

    const showAll = !!state.showAllDoneComplaints;
    const displayedDoneItems = showAll ? doneItems : recentDoneItems;

    const pendingGroups = buildGroups(pendingItems);
    const doneGroups    = buildGroups(displayedDoneItems);

    const renderCol = (groups, emptyMsg) =>
        groups.length === 0
            ? html`<div class="kanban-empty">${emptyMsg}</div>`
            : groups.map(g => renderComplaintDateCard(g));

    const olderCount  = olderDoneItems.length;
    const doneFooter  = showAll
        ? html`<button class="done-toggle-btn" data-action="toggleShowAllDone">최근만 보기 ▴</button>`
        : (olderCount > 0
            ? html`<button class="done-toggle-btn" data-action="toggleShowAllDone">이전 기록 더 보기 (${olderCount}건) ▾</button>`
            : '');

    const doneLabel = showAll
        ? '완료 (전체)'
        : html`완료 <span style="font-weight:500; font-size:12px; color:var(--text-sub);">(최근 30일)</span>`;

    container.innerHTML = html`
        <div class="kanban">
            <div class="kanban-col kanban-pending">
                <div class="kanban-head">
                    <span class="kanban-title"><span class="kanban-title-dot"></span>처리중</span>
                    <span class="kanban-count">${pendingItems.length}</span>
                </div>
                <div class="kanban-body">${renderCol(pendingGroups, '처리중인 민원이 없습니다.')}</div>
            </div>
            <div class="kanban-col kanban-done">
                <div class="kanban-head">
                    <span class="kanban-title"><span class="kanban-title-dot"></span>${doneLabel}</span>
                    <span class="kanban-count">${displayedDoneItems.length}</span>
                </div>
                <div class="kanban-body">${renderCol(doneGroups, '완료된 민원이 없습니다.')}</div>
                ${doneFooter}
            </div>
        </div>
    `;
}

// 날짜별 카드 (업무일지 .log-item 스타일)
function renderComplaintDateCard(group) {
    const isLegacy = group._legacy;
    // 카드 우상단 액션: 레거시는 이관, 신규는 첫 민원 기준 수정/삭제
    let headerActions;
    if (isLegacy) {
        headerActions = html`<button class="btn-mini" data-action="migrateOneWorkLog" data-id="${group._realId}">이관</button>`;
    } else {
        const first = group.items[0];
        headerActions = html`<button class="btn-mini" data-action="editComplaint" data-id="${first._id}">수정</button>
                             <button class="btn-mini btn-mini-del" data-action="deleteComplaint" data-id="${first._id}">삭제</button>`;
    }

    const itemsHtml = group.items.map(it => {
        const isDone = it.status === '완료';
        const nextStatus = isDone ? '처리중' : '완료';
        const mode = isLegacy ? 'legacy' : (it._totalSubs > 1 ? 'sub' : 'single');
        const refId = isLegacy ? it._realId : it._id;
        const idx = isLegacy ? it._itemIdx : it._subIdx;
        const text = (it.text || '').replace(/\n+/g, ' ');
        return html`
            <div class="cl-row ${isDone ? 'cl-done' : ''}">
                <span class="cl-dot ${isDone ? 'done' : ''}" role="checkbox" aria-checked="${isDone}" data-action="complaintToggleDot" data-mode="${mode}" data-id="${refId}" data-next="${nextStatus}" data-idx="${idx}"></span>
                <span class="cl-text">${text}</span>
            </div>`;
    });

    const allTags = [...new Set(group.items.flatMap(i => i.tags || []))];
    const tagsHtml = renderTagChipsReadonly(allTags);
    const firstMemo = group.items.find(i => i.memo)?.memo;
    const memoBottom = firstMemo ? html`<div class="card-memo">${nl2br(firstMemo)}</div>` : '';

    // 사진 렌더링: 신규 민원은 complaintsData에서, 레거시는 legacyComplaintsAll에서
    let photos = [];
    if (isLegacy) {
        const leg = (state.legacyComplaintsAll || []).find(l => l._realId === group._realId);
        photos = leg?.photos || [];
    } else {
        const orig = (state.complaintsData || []).find(c => c.id === group.items[0]?._id);
        photos = orig?.photos || [];
    }
    const photosHtml = photos.length
        ? html`<div class="photo-preview">${photos.map(p => html`<img src="${p}" style="width:90px;height:90px;object-fit:cover;margin-right:8px;border-radius: var(--ds-radius-card);cursor:pointer;border:1px solid var(--border);" data-action="openImageViewer">`)}</div>`
        : '';

    return html`
        <div class="log-item card-complaint">
            <div class="card-action-row">${headerActions}</div>
            <div class="log-date">${group.date || ''}</div>
            <div class="cl-lines">${itemsHtml}</div>
            ${memoBottom}
            ${photosHtml}
            ${tagsHtml ? html`<div style="margin-top:10px;">${html.raw(tagsHtml)}</div>` : ''}
        </div>`;
}

async function saveComplaint() {
    const date = document.getElementById('complaintDate').value;
    const content = document.getElementById('complaintContent').value.trim();
    const status = document.getElementById('complaintStatus').value || '처리중';
    const memo = document.getElementById('complaintMemo').value;
    const subjectType = (document.getElementById('complaintSubjectType') || {}).value || 'tenant';
    const subjectMain = (document.getElementById('complaintSubjectMain') || {}).value || '';
    const subjectSub  = (document.getElementById('complaintSubjectSub') || {}).value || '';

    if (!date) return uiAlert('접수 일자를 선택해주세요.');
    if (!content) return uiAlert('민원 내용을 입력해주세요.');

    // 제목은 내용의 첫 줄(검색/요약용)로 자동 생성
    const title = (content.split('\n')[0] || '').substring(0, 80);

    showLoading('사진 업로드 중...');
    try {
        const photoUrls = await uploadPhotosToStorage(state.currentComplaintPhotos, 'complaints');

        showLoading('저장 중...');
        const obj = {
            date: date,
            title: title,
            content: content,
            status: status,
            memo: memo,
            subjectType: subjectType,
            subjectMain: subjectMain.trim(),
            subjectSub: subjectSub.trim(),
            tags: [...state.selectedComplaintTags],
            photos: photoUrls,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        };

        if (state.editingComplaintId) {
            // 덮어쓰기 전 원본을 이력에 남긴다 (목록에 이미 있는 데이터라 추가 읽기 없음)
            const prev = (state.complaintsData || []).find(x => x.id === state.editingComplaintId);
            if (prev) logChange(`complaints/${state.editingComplaintId}`, prev.content || prev.title || '', content,
                { date: prev.date || '', kind: '민원', op: 'update' });
            await aptCol("complaints").doc(state.editingComplaintId).update(obj);
            uiAlert('민원이 수정되었습니다.');
        } else {
            obj.createdAt = firebase.firestore.FieldValue.serverTimestamp();
            await aptCol("complaints").add(obj);
            uiAlert('민원이 접수되었습니다.');
        }
        cancelComplaintEdit();
        refreshSiteSummary().catch(() => {}); // 본사 관제뷰 캐시 갱신
    } catch (err) {
        uiAlert('저장 오류: ' + err.message);
    } finally { hideLoading(); }
}

function editComplaint(id) {
    const c = state.complaintsData.find(x => x.id === id);
    if (!c) { uiAlert('해당 민원을 찾을 수 없습니다.'); return; }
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
        window.setComplaintSubject(c.subjectType || 'tenant');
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
    uiConfirm('해당 민원을 완전히 삭제하시겠습니까?', async () => {
        showLoading('삭제 중...');
        try {
            const gone = (state.complaintsData || []).find(x => x.id === id);
            if (gone) logChange(`complaints/${id}`, gone.content || gone.title || '', '', { date: gone.date || '', kind: '민원', op: 'delete' });
            await aptCol("complaints").doc(id).delete();
            if (state.editingComplaintId === id) cancelComplaintEdit();
            refreshSiteSummary().catch(() => {}); // 본사 관제뷰 캐시 갱신
        } catch (e) { uiAlert('오류: ' + e.message); } finally { hideLoading(); }
    });
}

function toggleShowAllDone() {
    state.showAllDoneComplaints = !state.showAllDoneComplaints;
    renderComplaints();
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
        await aptCol("complaints").doc(id).update(updateData);
        refreshSiteSummary().catch(() => {}); // 본사 관제뷰 캐시 갱신
    } catch (e) { uiAlert('오류: ' + e.message); } finally { hideLoading(); }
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
        let arr = Array.isArray(d.subResolvedIdx) ? [...d.subResolvedIdx] : [];
        // 기존 부모 status 로부터 초기값 추정 (subResolvedIdx 없었을 때 최초 진입)
        if (arr.length === 0 && d.status === '완료' && total > 1) {
            for (let i = 0; i < total; i++) arr.push(i);
        }
        const pos = arr.indexOf(idx);
        if (newStatus === '완료' && pos === -1) arr.push(idx);
        if (newStatus === '처리중' && pos !== -1) arr.splice(pos, 1);
        // 부모 status 자동 동기화
        const parentStatus = (arr.length === total) ? '완료' : '처리중';
        await ref.update({
            subResolvedIdx: arr,
            status: parentStatus,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
    } catch (e) { uiAlert('오류: ' + e.message); } finally { hideLoading(); }
}

export { splitComplaintContent, splitOnOuterDashes, renderComplaints, renderComplaintCard, renderComplaintDateCard, loadComplaints, loadLegacyComplaintsAll, toggleLegacyResolved, toggleComplaintSubResolved, migrateOneWorkLog, migrateAllLegacyComplaints, initComplaintTab, saveComplaint, editComplaint, cancelComplaintEdit, deleteComplaint, updateComplaintStatus, filterComplaints, toggleShowAllDone };
