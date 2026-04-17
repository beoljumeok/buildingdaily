import { state } from '../store.js';
import { db, auth, storage } from '../api/firebase.js';
import { escHtml, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab, uiToast } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, movePhoto, renderPhotos, removePhoto, clearPhotos } from './photos.js';
import { parseAccValue } from './meetings.js';

// ============================================
// 종합 현황판 / 법정 점검 / 보수 이력
// ============================================
state.dashboardUnsubscribes = [];
state.currentMaintFiles = [];

function initDashboardListeners() {
    state.dashboardUnsubscribes.forEach(u => u());
    state.dashboardUnsubscribes = [];

    // 1. 미해결 민원 (complaints 컬렉션)
    const complaintUnsub = db.collection("complaints").limit(200).onSnapshot(snap => {
        let pending = 0;
        let html = '';
        snap.forEach(doc => {
            const d = doc.data();
            if (d.status !== '완료') {
                pending++;
                const title = d.title || (d.content || '').substring(0, 40);
                html += '<div class="dash-complaint-card" onclick="resolveComplaintFromDash(\'' + doc.id + '\')">' +
                    '<div style="flex:1; min-width:0;">' +
                    '<div style="font-weight:700; font-size:15px; color:var(--danger); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + escHtml(title) + '</div>' +
                    '<div style="font-size:13px; color:var(--text-sub); margin-top:4px;">' + escHtml(d.date || '') + ' 접수</div>' +
                    '</div>' +
                    '<span style="font-size:12px; color:var(--text-sub); white-space:nowrap;">클릭하여 완료</span>' +
                    '</div>';
            }
        });
        const pc = document.getElementById('dashPendingCount');
        if (pc) pc.innerText = pending + "건";
        const pb = document.getElementById('dashPendingBadge');
        if (pb) pb.textContent = pending + "건";
        const dl = document.getElementById('dashComplaintList');
        if (dl) dl.innerHTML = html;
        const de = document.getElementById('dashComplaintEmpty');
        if (de) de.style.display = html ? 'none' : 'flex';
    }, err => console.error('현황판 민원 오류:', err));
    state.dashboardUnsubscribes.push(complaintUnsub);

    // 2. 법정 점검
    const safetyUnsub = db.collection("legalCheckups").orderBy("date", "asc").limit(50).onSnapshot(snap => {
        let html = '';
        let closest = Infinity;
        const today = new Date();
        today.setHours(0,0,0,0);

        snap.forEach(doc => {
            const d = doc.data();
            const checkDate = new Date(d.date);
            const diff = Math.ceil((checkDate - today) / (1000*60*60*24));
            if (diff >= 0 && diff < closest) closest = diff;

            let badgeClass = 'gray';
            if (diff >= 0 && diff <= 7) badgeClass = 'red';
            else if (diff > 7 && diff <= 30) badgeClass = 'orange';

            html += '<div class="item-row" style="flex-wrap:wrap;">' +
                '<div class="item-info"><b>' + escHtml(d.name || '') + '</b><span>예정일: ' + escHtml(d.date || '') + '</span></div>' +
                '<span class="badge ' + badgeClass + '">D-' + (diff < 0 ? '지남' : diff) + '</span>' +
                '<div style="display:flex; gap:6px;">' +
                '<button class="btn-small btn-modify" style="position:static;" onclick="editSafetyCheck(\'' + doc.id + '\')">수정</button>' +
                '<button class="btn-small btn-delete" style="position:static;" onclick="deleteSafetyCheck(\'' + doc.id + '\')">삭제</button>' +
                '</div></div>';
        });

        const ddayEl = document.getElementById('dashSafetyDday');
        if (ddayEl) {
            if (closest === Infinity) { ddayEl.innerText = '일정없음'; ddayEl.className = 'stat-value'; }
            else { ddayEl.innerText = 'D-' + closest; ddayEl.className = closest <= 7 ? 'stat-value color-red' : 'stat-value'; }
        }
        const listEl = document.getElementById('safetyListArea');
        if (listEl) listEl.innerHTML = html || '<p style="text-align:center; padding:24px; color:var(--text-sub);">등록된 점검 일정이 없습니다.</p>';
    }, err => console.error('법정점검 오류:', err));
    state.dashboardUnsubscribes.push(safetyUnsub);

    // 3. 보수 이력
    const maintUnsub = db.collection("maintHistory").orderBy("date", "desc").limit(50).onSnapshot(snap => {
        let monthTotal = 0;
        let html = '';
        let recentHtml = '';
        const thisMonth = getMonthStr();
        let count = 0;

        snap.forEach(doc => {
            const d = doc.data();
            if (d.date && d.date.startsWith(thisMonth)) {
                monthTotal += Number(d.amount) || 0;
            }
            let fileLinks = '';
            if (d.files && d.files.length > 0) {
                fileLinks = d.files.map(url => {
                    const raw = url.split('/').pop().split('?')[0];
                    let name = raw;
                    try { name = decodeURIComponent(raw); } catch(e) {}
                    const displayName = name.length > 18 ? name.substring(0, 15) + '...' : name;
                    return '<a href="' + escHtml(url) + '" target="_blank" style="color:var(--primary); font-size:13px; margin-right:8px;">📄' + escHtml(displayName) + '</a>';
                }).join('');
            }
            const subInfo = [d.company, d.memo].filter(Boolean).map(escHtml).join(' | ');
            const rowHtml = '<div class="item-row" style="flex-wrap:wrap;">' +
                '<div class="item-info" style="flex:1; min-width:200px;">' +
                '<b>' + escHtml(d.name || '') + '</b>' +
                '<span>' + escHtml(d.date || '') + ' | ' + formatNumber(d.amount || 0) + '원' + (subInfo ? ' | ' + subInfo : '') + '</span>' +
                (fileLinks ? '<div style="margin-top:6px;">' + fileLinks + '</div>' : '') +
                '</div>' +
                '<div style="display:flex; gap:6px;">' +
                '<button class="btn-small btn-modify" style="position:static;" onclick="editMaintHistory(\'' + doc.id + '\')">수정</button>' +
                '<button class="btn-small btn-delete" style="position:static;" onclick="deleteMaintHistory(\'' + doc.id + '\')">삭제</button>' +
                '</div></div>';
            html += rowHtml;
            if (count < 5) {
                recentHtml += '<div class="item-row"><div class="item-info"><b>' + escHtml(d.name || '') + '</b><span>' + escHtml(d.date || '') + ' | ' + formatNumber(d.amount || 0) + '원</span></div></div>';
                count++;
            }
        });

        const costEl = document.getElementById('dashMaintCost');
        if (costEl) costEl.innerText = formatNumber(monthTotal) + '원';
        const listEl = document.getElementById('maintHistoryList');
        if (listEl) listEl.innerHTML = html || '<p style="text-align:center; padding:24px; color:var(--text-sub);">등록된 보수 이력이 없습니다.</p>';
        const recentEl = document.getElementById('dashRecentMaint');
        if (recentEl) recentEl.innerHTML = recentHtml;
        const me = document.getElementById('dashMaintEmpty');
        if (me) me.style.display = recentHtml ? 'none' : 'flex';
    }, err => console.error('보수이력 오류:', err));
    state.dashboardUnsubscribes.push(maintUnsub);
}

function resolveComplaintFromDash(id) {
    uiConfirm('이 민원을 완료 처리하시겠습니까?', async () => {
        showLoading('처리 중...');
        try {
            await db.collection('complaints').doc(id).update({
                status: '완료',
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
        } catch (e) { uiAlert('오류: ' + e.message); } finally { hideLoading(); }
    });
}

// ============================================
// 법정 점검 CRUD
// ============================================
async function addSafetyCheck() {
    const editingId = document.getElementById('editingSafetyId').value;
    const name = document.getElementById('safetyName').value.trim();
    const date = document.getElementById('safetyDate').value;
    if (!name || !date) return uiAlert('점검명과 예정일을 입력해주세요.');

    showLoading(editingId ? '수정 중...' : '등록 중...');
    try {
        const data = { name, date, updatedAt: firebase.firestore.FieldValue.serverTimestamp() };
        if (editingId) {
            await db.collection('legalCheckups').doc(editingId).update(data);
            uiToast('점검 일정이 수정되었습니다.');
        } else {
            data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
            await db.collection('legalCheckups').add(data);
            uiToast('점검 일정이 등록되었습니다.');
        }
        cancelSafetyEdit();
    } catch (e) { uiAlert('저장 오류: ' + e.message); } finally { hideLoading(); }
}

function editSafetyCheck(id) {
    db.collection('legalCheckups').doc(id).get().then(doc => {
        if (!doc.exists) return;
        const d = doc.data();
        document.getElementById('safetyName').value = d.name || '';
        document.getElementById('safetyDate').value = d.date || '';
        document.getElementById('editingSafetyId').value = id;
        document.getElementById('safetySubmitBtn').textContent = '수정';
        changeTab('tabSafety', document.querySelector('.nav-item[data-tab="tabSafety"]'));
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
}

function cancelSafetyEdit() {
    document.getElementById('safetyName').value = '';
    document.getElementById('safetyDate').value = '';
    document.getElementById('editingSafetyId').value = '';
    document.getElementById('safetySubmitBtn').textContent = '등록';
}

function deleteSafetyCheck(id) {
    uiConfirm('해당 점검 일정을 삭제하시겠습니까?', async () => {
        showLoading('삭제 중...');
        try { await db.collection('legalCheckups').doc(id).delete(); }
        catch (e) { uiAlert('오류: ' + e.message); } finally { hideLoading(); }
    });
}

// ============================================
// 보수 이력 CRUD
// ============================================
function handleMaintFiles(input) {
    if (!input.files || input.files.length === 0) return;
    Array.from(input.files).forEach(f => state.currentMaintFiles.push(f));
    renderMaintFileList();
    input.value = '';
}

function renderMaintFileList() {
    const container = document.getElementById('maintFileList');
    const countEl = document.getElementById('maintFileCount');
    if (!container) return;
    if (state.currentMaintFiles.length === 0) {
        container.innerHTML = '';
        if (countEl) countEl.textContent = '';
        return;
    }
    if (countEl) countEl.textContent = state.currentMaintFiles.length + '개 파일';
    let html = '<div style="display:flex; flex-wrap:wrap; gap:8px;">';
    state.currentMaintFiles.forEach((file, idx) => {
        const isUrl = typeof file === 'string';
        let name;
        if (isUrl) {
            const raw = file.split('/').pop().split('?')[0];
            try { name = decodeURIComponent(raw); } catch(e) { name = raw; }
        } else {
            name = file.name;
        }
        const displayName = name.length > 22 ? name.substring(0, 19) + '...' : name;
        html += '<div style="display:flex; align-items:center; gap:6px; padding:8px 12px; background:var(--bg); border-radius:8px; font-size:13px;">' +
            '<span>📄 ' + escHtml(displayName) + '</span>' +
            '<button type="button" onclick="removeMaintFile(' + idx + ')" style="background:none; border:none; color:var(--danger); cursor:pointer; font-size:16px;">✕</button>' +
            '</div>';
    });
    html += '</div>';
    container.innerHTML = html;
}

function removeMaintFile(idx) {
    state.currentMaintFiles.splice(idx, 1);
    renderMaintFileList();
}


async function addMaintHistory() {
    const editingId = document.getElementById('editingMaintId').value;
    const name = document.getElementById('maintName').value.trim();
    const company = document.getElementById('maintCompany').value.trim();
    const date = document.getElementById('maintDate').value;
    const amount = parseAccValue(document.getElementById('maintAmt'));
    const memo = document.getElementById('maintMemo').value.trim();

    if (!name || !date) return uiAlert('작업명과 날짜를 입력해주세요.');

    showLoading('파일 업로드 중...');
    try {
        const fileUrls = await uploadFilesToStorage(state.currentMaintFiles, 'maintHistory');
        showLoading(editingId ? '수정 중...' : '등록 중...');
        const data = {
            name: name, company: company, date: date, amount: amount, memo: memo,
            files: fileUrls,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        };
        if (editingId) {
            await db.collection('maintHistory').doc(editingId).update(data);
            uiToast('보수 이력이 수정되었습니다.');
        } else {
            data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
            await db.collection('maintHistory').add(data);
            uiToast('보수 이력이 등록되었습니다.');
        }
        clearMaintForm();
    } catch (e) {
        uiAlert('저장 오류: ' + e.message);
        console.error(e);
    } finally { hideLoading(); }
}

function clearMaintForm() {
    ['maintName','maintCompany','maintDate','maintAmt','maintMemo','editingMaintId'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    state.currentMaintFiles = [];
    renderMaintFileList();
    document.getElementById('maintFormTitle').textContent = '수리/공사 이력 등록';
    document.getElementById('maintSubmitBtn').textContent = '등록';
    document.getElementById('maintCancelBtn').style.display = 'none';
}

function cancelMaintEdit() { clearMaintForm(); }

function editMaintHistory(id) {
    db.collection('maintHistory').doc(id).get().then(doc => {
        if (!doc.exists) return;
        const d = doc.data();
        document.getElementById('maintName').value = d.name || '';
        document.getElementById('maintCompany').value = d.company || '';
        document.getElementById('maintDate').value = d.date || '';
        document.getElementById('maintAmt').value = d.amount ? formatNumber(d.amount) : '';
        document.getElementById('maintMemo').value = d.memo || '';
        document.getElementById('editingMaintId').value = id;
        state.currentMaintFiles = d.files || [];
        renderMaintFileList();
        document.getElementById('maintFormTitle').textContent = '보수 이력 수정';
        document.getElementById('maintSubmitBtn').textContent = '수정';
        document.getElementById('maintCancelBtn').style.display = 'inline-block';
        changeTab('tabMaint', document.querySelector('.nav-item[data-tab="tabMaint"]'));
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
}

function deleteMaintHistory(id) {
    uiConfirm('해당 보수 이력을 삭제하시겠습니까?', async () => {
        showLoading('삭제 중...');
        try { await db.collection('maintHistory').doc(id).delete(); }
        catch (e) { uiAlert('오류: ' + e.message); } finally { hideLoading(); }
    });
}

export { initDashboardListeners, resolveComplaintFromDash, addSafetyCheck, editSafetyCheck, cancelSafetyEdit, deleteSafetyCheck, handleMaintFiles, renderMaintFileList, removeMaintFile, addMaintHistory, clearMaintForm, cancelMaintEdit, editMaintHistory, deleteMaintHistory };
