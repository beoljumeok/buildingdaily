import { state } from '../store.js';
import { auth, APT_ID } from '../api/firebase.js';
import { uiAlert, uiConfirm } from '../utils/dom.js';


const todayDraftPrefix = 'danji-draft:v2:';
const todayDraftMaxAge = 24 * 60 * 60 * 1000;

function todayDeviceDraftKey() {
    const uid = auth.currentUser?.uid;
    return uid && APT_ID && state.currentUserRole === 'manager'
        ? todayDraftPrefix + encodeURIComponent(uid) + ':' + encodeURIComponent(APT_ID) + ':today'
        : '';
}

function readTodayDraftByKey(key) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return null;
        const item = JSON.parse(raw);
        const age = Date.now() - item?.savedAt;
        if (Number.isFinite(age) && age >= 0 && age < todayDraftMaxAge && typeof item.data?.text === 'string') {
            return { ...item, key, raw };
        }
        localStorage.removeItem(key);
    } catch { /* 기기 저장소 제한 또는 손상된 초안 */ }
    return null;
}

export function readTodayDeviceDraft() {
    const key = todayDeviceDraftKey();
    return key ? readTodayDraftByKey(key) : null;
}

export function writeTodayDeviceDraft(draft) {
    const key = todayDeviceDraftKey();
    if (!key) return null;
    const hint = document.getElementById('tdmDraftStatus');
    if (hint) hint.style.display = '';
    try {
        const raw = JSON.stringify({ savedAt: Date.now(), data: draft });
        localStorage.setItem(key, raw);
        if (hint) hint.textContent = '이 기기에 임시저장됨';
        return { key, raw };
    } catch {
        if (hint) hint.textContent = '이 기기에 저장하지 못했어요';
        return null;
    }
}

export function clearTodayDeviceDraft(snapshot) {
    const key = todayDeviceDraftKey();
    if (!key) return;
    try {
        if (snapshot && (snapshot.key !== key || localStorage.getItem(key) !== snapshot.raw)) return;
        localStorage.removeItem(key);
        const hint = document.getElementById('tdmDraftStatus');
        if (hint) hint.style.display = 'none';
    } catch { /* 이미 끝난 서버 저장에는 영향이 없다 */ }
}

// 13a·c 탭줄의 자동 저장 표시 갱신 — 저장 주기가 60초라 '방금'이 항상 참
function markAutosaved(hintId) {
    const hint = document.getElementById(hintId);
    if (hint) { hint.textContent = '자동 저장됨 · 방금'; hint.style.display = ''; }
}

function autoSaveToLocalStorage() {
    // 회의록 데이터 저장
    const meetData = {
        meetDate: document.getElementById('meetDate')?.value || '',
        meetTime: document.getElementById('meetTime')?.value || '',
        meetPlace: document.getElementById('meetPlace')?.value || '',
        agendaTitle: document.getElementById('agendaTitle')?.value || '',
        lastMonthReport: document.getElementById('lastMonthReport')?.value || '',
        thisMonthResolution: document.getElementById('thisMonthResolution')?.value || '',
        savedAt: new Date().toISOString()
    };
    
    // 내용이 있을 때만 저장
    if (meetData.lastMonthReport || meetData.thisMonthResolution || meetData.agendaTitle) {
        localStorage.setItem('sample_meet_draft', JSON.stringify(meetData));
        markAutosaved('meetAutosaveHint');
    }
    
    // 기안서 데이터 저장
    const docData = {
        docDraftDate: document.getElementById('docDraftDate')?.value || '',
        docExecuteDate: document.getElementById('docExecuteDate')?.value || '',
        docNo: document.getElementById('docNo')?.value || '',
        docTitle: document.getElementById('docTitle')?.value || '',
        docPurpose: document.getElementById('docPurpose')?.value || '',
        docAttach: document.getElementById('docAttach')?.value || '',
        savedAt: new Date().toISOString()
    };
    
    if (docData.docTitle || docData.docPurpose) {
        localStorage.setItem('sample_doc_draft', JSON.stringify(docData));
        markAutosaved('docAutosaveHint');
    }
    
    // 업무일지 데이터 저장
    const logData = {
        logDate: document.getElementById('logDate')?.value || '',
        logContent: document.getElementById('logContent')?.value || '',
        savedAt: new Date().toISOString()
    };

    if (logData.logContent) {
        localStorage.setItem('sample_log_draft', JSON.stringify(logData));
    }
}

function restoreFromLocalStorage() {
    // 만료(24시간 초과) 초안 자동 정리 — 평문 잔존 시간 최소화
    purgeExpiredDrafts();

    // 회의록 복구
    const meetDraft = localStorage.getItem('sample_meet_draft');
    if (meetDraft) {
        try {
            const data = JSON.parse(meetDraft);
            const savedTime = new Date(data.savedAt);
            const now = new Date();
            const hoursDiff = (now - savedTime) / (1000 * 60 * 60);

            // 24시간 이내 데이터만 복구 제안
            if (hoursDiff < 24 && (data.lastMonthReport || data.thisMonthResolution)) {
                setTimeout(() => {
                    if (state.currentUserRole === 'manager') {
                        uiConfirm({ ok: '이어 쓰기', msg: `작성 중이던 회의록을 이어서 쓸까요?<br><span class="modal-note">${savedTime.toLocaleString('ko-KR')}에 저장한 내용이에요.</span>` }, () => {
                            if (data.meetDate) document.getElementById('meetDate').value = data.meetDate;
                            if (data.meetTime) document.getElementById('meetTime').value = data.meetTime;
                            if (data.meetPlace) document.getElementById('meetPlace').value = data.meetPlace;
                            if (data.agendaTitle) document.getElementById('agendaTitle').value = data.agendaTitle;
                            if (data.lastMonthReport) document.getElementById('lastMonthReport').value = data.lastMonthReport;
                            if (data.thisMonthResolution) document.getElementById('thisMonthResolution').value = data.thisMonthResolution;
                            uiAlert('회의록 데이터가 복구되었습니다.');
                        });
                    }
                }, 1500);
            }
        } catch (e) { console.log('회의록 복구 실패:', e); }
    }
}

// 24시간 넘은 초안은 삭제 (앱 시작 시 호출)
function purgeExpiredDrafts() {
    const keys = ['sample_meet_draft', 'sample_doc_draft', 'sample_log_draft'];
    const now = Date.now();
    try {
        for (const key of Object.keys(localStorage)) {
            if (key.startsWith(todayDraftPrefix) && key.endsWith(':today')) readTodayDraftByKey(key);
        }
    } catch { /* 기기 저장소 제한 */ }
    keys.forEach((key) => {
        const raw = localStorage.getItem(key);
        if (!raw) return;
        try {
            const data = JSON.parse(raw);
            const savedAt = data.savedAt ? new Date(data.savedAt).getTime() : 0;
            if (!savedAt || (now - savedAt) > 24 * 60 * 60 * 1000) {
                localStorage.removeItem(key);
            }
        } catch (e) {
            // 파싱 실패한 손상 데이터는 그냥 삭제
            localStorage.removeItem(key);
        }
    });
}

// 로그아웃 시 모든 초안 삭제 (다른 사용자/공용 PC 보호)
function clearAllDrafts() {
    clearTodayDeviceDraft();
    localStorage.removeItem('sample_meet_draft');
    localStorage.removeItem('sample_doc_draft');
    localStorage.removeItem('sample_log_draft');
}

function clearLocalStorageDraft(type) {
    if (type === 'meet') localStorage.removeItem('sample_meet_draft');
    else if (type === 'doc') localStorage.removeItem('sample_doc_draft');
    else if (type === 'log') localStorage.removeItem('sample_log_draft');
    // 초안이 사라졌으니 '자동 저장됨' 표시도 끔 (남겨두면 거짓 안내)
    const hint = document.getElementById(type === 'meet' ? 'meetAutosaveHint' : type === 'doc' ? 'docAutosaveHint' : '');
    if (hint) hint.style.display = 'none';
}

export { autoSaveToLocalStorage, restoreFromLocalStorage, clearLocalStorageDraft, clearAllDrafts, purgeExpiredDrafts };
