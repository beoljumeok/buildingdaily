import { state } from '../store.js';
import { auth, APT_ID } from '../api/firebase.js';
import { uiAlert, uiConfirm, uiToast } from '../utils/dom.js';

const prefix = 'danji-draft:v2:';
const maxAge = 24 * 60 * 60 * 1000;
const legacy = ['sample_meet_draft', 'sample_doc_draft', 'sample_log_draft'];
const lastForm = new Map();
const timers = new Map();
let forms = {};

function scope(uid = auth.currentUser?.uid) {
    return uid && APT_ID && state.currentUserRole === 'manager'
        ? prefix + encodeURIComponent(uid) + ':' + encodeURIComponent(APT_ID) + ':' : '';
}

function getDraft(key) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return null;
        const item = JSON.parse(raw);
        const age = Date.now() - item.savedAt;
        if (!Number.isFinite(age) || age < 0 || age >= maxAge || !item.data || typeof item.data !== 'object') {
            localStorage.removeItem(key);
            return null;
        }
        return { ...item, raw };
    } catch { return null; }
}

function readLocalStorageDraft(type) {
    const owner = scope();
    const key = owner && forms[type] ? owner + type : '';
    const item = key ? getDraft(key) : null;
    return item ? { ...item, key } : null;
}

function refreshDraftControls() {
    const owner = scope();
    for (const [type, form] of Object.entries(forms)) {
        const item = owner ? getDraft(owner + type) : null;
        const button = document.querySelector('[data-action="restoreLocalDraft"][data-kind="' + type + '"]');
        if (button) button.hidden = !item;
        const hint = document.getElementById(form.hint || '');
        if (hint) {
            hint.style.display = item ? '' : 'none';
            if (item) hint.textContent = item.partial ? '글·표 저장됨 · 사진 다시 첨부' : '기기에 복구할 초안 있음';
        }
    }
}

function activateDrafts() {
    // 계정·현장 정보가 없는 옛 초안은 복구 화면에 연결하지 않고 기존 24시간 보관 주기만 적용한다.
    try {
        for (const key of legacy) {
            const raw = localStorage.getItem(key);
            if (!raw) continue;
            let age = Infinity;
            try { age = Date.now() - Date.parse(JSON.parse(raw).savedAt); } catch { /* 손상 초안 */ }
            if (!Number.isFinite(age) || age < 0 || age >= maxAge) localStorage.removeItem(key);
        }
        for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) getDraft(key);
    } catch { /* 기기 저장소 제한 */ }
    refreshDraftControls();
}

function initDrafts(config) {
    forms = config;
    const capture = event => {
        const kind = event.target.closest?.('[data-local-draft]')?.dataset.localDraft;
        const owner = scope();
        if (!forms[kind] || !owner) return;
        clearTimeout(timers.get(kind));
        timers.set(kind, setTimeout(() => {
            if (scope() === owner) autoSaveToLocalStorage(kind);
        }, 200));
    };
    document.addEventListener('input', capture);
    document.addEventListener('change', capture);
    window.addEventListener('pagehide', () => autoSaveToLocalStorage());
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') autoSaveToLocalStorage();
    });
    window.addEventListener('storage', e => {
        if (e.key === null || e.key.startsWith(prefix)) refreshDraftControls();
    });
    setInterval(autoSaveToLocalStorage, 60000);
    activateDrafts();
}

// ponytail: 계정·현장·양식마다 최근 한 건. 용량 오류 때 본문·표를 우선 보존한다.
function autoSaveToLocalStorage(type, force = false) {
    const owner = scope();
    if (!owner) return null;
    if (!type) {
        for (const kind of Object.keys(forms)) autoSaveToLocalStorage(kind);
        return null;
    }
    const form = forms[type];
    if (!form) return null;
    const key = owner + type;
    try {
        const data = form.read(force);
        if (!data) return null;
        const signature = JSON.stringify(data);
        if (!force && signature === lastForm.get(key)) return null;
        let partial = false;
        let raw = JSON.stringify({ savedAt: Date.now(), data });
        try {
            localStorage.setItem(key, raw);
        } catch {
            const media = url => typeof url === 'string' && /^(data:|blob:)/i.test(url);
            for (const field of ['docPhotos', 'meetPhotos', 'workPhotos']) {
                if (Array.isArray(data[field])) data[field] = data[field].filter(url => !media(url));
            }
            if (Array.isArray(data.docBodyBlocks)) data.docBodyBlocks = data.docBodyBlocks.filter(block => !media(block.src));
            partial = true;
            raw = JSON.stringify({ savedAt: Date.now(), data, partial });
            if (signature === JSON.stringify(data)) throw new Error('기기 저장 공간 부족');
            localStorage.setItem(key, raw);
        }
        lastForm.set(key, signature);
        refreshDraftControls();
        const hint = document.getElementById(form.hint || '');
        if (hint && !partial) hint.textContent = '이 기기에 자동 저장됨';
        return { key, raw, partial };
    } catch (error) {
        const hint = document.getElementById(form.hint || '');
        if (hint) { hint.textContent = '이 기기에 저장하지 못했어요'; hint.style.display = ''; }
        console.warn('기기 초안 저장 실패:', error.message);
        return null;
    }
}

function restoreLocalDraft(type) {
    const owner = scope(), form = forms[type];
    const item = owner && form ? getDraft(owner + type) : null;
    if (!item) return;
    const detail = item.data.fromExisting
        ? (type === 'doc' ? '새 초안으로 열립니다. 문서 번호를 다시 입력해 주세요.' : '새 초안으로 열립니다.')
        : '현재 작성 칸에 들어 있는 내용이 바뀝니다.';
    uiConfirm({ ok: '복구', msg: '이 기기에 저장된 ' + form.name + ' 초안을 불러올까요?<br><span class="modal-note">' + detail + '</span>' }, async () => {
        if (scope() !== owner) return;
        const current = getDraft(owner + type);
        if (current?.raw !== item.raw) return uiAlert('초안이 바뀌었어요. 복구 버튼을 다시 눌러 주세요.');
        try {
            await form.restore(item.data, () => scope() === owner);
            if (scope() !== owner) return;
            rememberDraftForm(type);
            uiToast(item.partial ? '초안을 복구했어요. 사진은 다시 첨부해 주세요.' : '초안을 복구했어요.', 'info', 4000);
        } catch (err) {
            uiAlert(type === 'log' ? '원래 날짜의 업무일지를 확인하지 못했어요. 초안은 이 기기에 남아 있어요.'
                : '초안을 불러오지 못했어요. 작성 화면에서 다시 시도해 주세요.');
            console.warn('기기 초안 복구 실패:', err.message);
        }
    });
}

function rememberDraftForm(type) {
    const owner = scope();
    try {
        if (owner && forms[type]) lastForm.set(owner + type, JSON.stringify(forms[type].read() || null));
    } catch { /* 초안 표시가 서버 저장에 영향을 주지 않는다 */ }
}

function clearLocalStorageDraft(type, attempted) {
    const owner = scope();
    if (!owner) return;
    const key = owner + type;
    try {
        // 서버 저장 중 다른 탭이 더 새 초안을 썼다면 그 초안은 남긴다.
        if (attempted === undefined || (attempted?.key === key && localStorage.getItem(key) === attempted.raw)) localStorage.removeItem(key);
    } catch { /* 서버 저장은 끝났다 */ }
    rememberDraftForm(type);
    refreshDraftControls();
}

function clearAllDrafts(uid) {
    const owner = scope(uid);
    try {
        legacy.forEach(key => localStorage.removeItem(key));
        if (owner) for (const type of Object.keys(forms)) localStorage.removeItem(owner + type);
    } catch { /* 기기 저장소 제한 */ }
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    lastForm.clear();
}

export { initDrafts, activateDrafts, autoSaveToLocalStorage, readLocalStorageDraft, restoreLocalDraft, rememberDraftForm, clearLocalStorageDraft, clearAllDrafts };
