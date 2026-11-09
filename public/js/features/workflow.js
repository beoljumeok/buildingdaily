// ============================================
// 본사 공지·업무지시(B형) · 법정점검 설비 프로필·증빙 (2026-10-08 Codex · 10-09 정리)
//   본사 메시지는 서버 함수 hqMessages 하나로만 오간다(규칙 무변경 · default-deny 경로).
//   ★본사 소속이 확인된 현장만 함수를 부른다 — 서버가 발송 때 apartments/{aptId}.hqInboxAt 을 남긴다.
// ============================================
import { state } from '../store.js';
import { db, auth, aptCol, aptStorageRef, APT_ID } from '../api/firebase.js';
import { html, uiAlert } from '../utils/dom.js';
import { getTodayStr, withTimeout, dateKo } from '../utils/date.js';
import { callHq } from '../api/hq.js';
import { refreshSiteSummary } from './summary.js';
import { renderTableHtml } from './documentBlocks.js';

let dialog, list = [], cursor = null, current = null, hqMode = false, busy = false;
let inboxFor = null, inboxAt = 0, inboxLoading = null, refreshFeed = null, sessionSeq = 0, linkCheckedAt = 0;
let composeId = null, replyId = null, viewSeq = 0;
const STATUS = { pending: '처리 전', progress: '진행 중', done: '완료' };
// 화면 날짜는 앱 공용 dateKo 로(2026-08-22 합의). 시각이 있는 값은 KST 로 바꿔 '10월 9일 14:05'.
const stamp = value => {
    const v = typeof value === 'string' ? value : value?.seconds ? new Date(value.seconds * 1000).toISOString() : '';
    if (!v || !Number.isFinite(Date.parse(v))) return '미확인';
    const kst = new Date(Date.parse(v) + 9 * 3600000).toISOString();
    return dateKo(kst.slice(0, 10)) + ' ' + kst.slice(11, 16);
};
const dueText = m => m.due ? ' · 기한 ' + dateKo(m.due) : '';
const request = payload => callHq('hqMessages', payload);
const button = (op, text, extra = '') => html`<button type="button" data-action="workflowAction" data-op="${op}" ${html.raw(extra)}>${text}</button>`;
const error = message => { const node = dialog?.querySelector('.wf-error'); if (node) node.textContent = message; };

function show(title, body) {
    if (!dialog) {
        dialog = document.createElement('dialog'); dialog.id = 'workflowDialog'; dialog.className = 'wf-dialog';
        dialog.setAttribute('aria-labelledby', 'workflowTitle'); document.body.append(dialog);
        dialog.addEventListener('close', () => { current = null; viewSeq++; });
        dialog.addEventListener('cancel', e => { if (busy) e.preventDefault(); });
    }
    dialog.innerHTML = html`<div class="wf-head"><h2 id="workflowTitle">${title}</h2>${button('close', '닫기')}</div>${body}<p class="wf-error" role="alert"></p>`;
    if (!dialog.open) dialog.showModal();
}

// 본사 소속 표시 — 서버(hqMessages create)가 쓰고 클라이언트는 읽기만 한다(apartments/{aptId} 쓰기 규칙 없음).
//   ponytail: 이것은 '함수를 부를지' 고르는 힌트일 뿐 권한이 아니다. 권한은 서버가 매번 orgs/{orgId}/buildings 로 다시 본다.
//   없으면 5분에 한 번만 다시 확인한다(첫 공지를 받은 뒤 새로고침 없이도 뜨게).
async function hqLinked() {
    if (state.hqLinked) return true;
    if (Date.now() - linkCheckedAt < 300000) return false;
    linkCheckedAt = Date.now();
    const snap = await withTimeout(db.collection('apartments').doc(APT_ID).get(), 10000, '현장 정보를 불러오지 못했습니다.');
    return state.hqLinked = !!snap.data()?.hqInboxAt;
}

export function loadHqInbox(callback) {
    refreshFeed = callback || refreshFeed;
    if (!auth.currentUser || state.currentUserRole !== 'manager' || !APT_ID) return;
    const owner = auth.currentUser.uid + ':' + APT_ID;
    if (inboxFor !== owner) { sessionSeq++; inboxFor = owner; inboxAt = 0; linkCheckedAt = 0; state.hqLinked = false; state.hqInbox = []; state.hqInboxError = ''; inboxLoading = null; }
    if (inboxLoading || Date.now() - inboxAt < 30000) return inboxLoading;
    const seq = sessionSeq, user = auth.currentUser;
    inboxLoading = (async () => {
        try {
            // ★본사가 없는 현장은 여기서 끝난다 — 함수 호출 0 · 오류 상자 0
            if (!(await hqLinked())) return;
            const data = await request({ action: 'list' });
            if (seq !== sessionSeq || auth.currentUser !== user) return;
            state.hqInbox = data.messages; state.hqInboxMore = !!data.cursor; state.hqInboxError = ''; inboxAt = Date.now();
        } catch (e) {
            // 소속 확인 단계의 실패(오프라인 등)는 조용히 넘긴다 — 본사 없는 현장에 오류 상자를 띄우지 않는다
            if (seq === sessionSeq && auth.currentUser === user && state.hqLinked) state.hqInboxError = e.message;
        } finally {
            if (seq === sessionSeq) { inboxLoading = null; if (state.hqLinked) refreshFeed?.(); }
        }
    })();
    return inboxLoading;
}

export function pendingInbox() {
    return (state.hqInbox || []).filter(m => !m.receipts?.[APT_ID]?.readAt || (m.kind === 'task' && m.receipts?.[APT_ID]?.status !== 'done'));
}

// 오늘 챙길 일의 본사 묶음. 처리할 것이 없어도 소속 현장이면 지난 공지로 가는 길을 남긴다.
export function renderInboxNotice() {
    if (!state.hqLinked) return '';
    if (state.hqInboxError) return html`<div class="tdy-sec"><div class="tdy-sec-hd"><span>본사 공지·업무지시</span></div><p class="wf-meta">${state.hqInboxError}</p>${button('messages', '다시 불러오기')}</div>`;
    const pending = pendingInbox();
    if (!pending.length) return state.hqInbox?.length ? html`<div class="tdy-sec"><div class="tdy-sec-hd"><span>본사 공지·업무지시</span></div><p class="wf-meta">새로 확인할 본사 알림이 없습니다.</p>${button('messages', '지난 본사 알림 보기')}</div>` : '';
    return html`<div class="tdy-sec"><div class="tdy-sec-hd"><span>본사 공지·업무지시</span><span class="tdy-sec-n">${pending.length}${state.hqInboxMore ? '+' : ''}건</span></div>${pending.slice(0, 3).map(m => html`<button type="button" class="wf-msg" data-action="workflowAction" data-op="detail" data-id="${m.id}"><strong>${m.title}</strong><span class="wf-meta">${m.kind === 'task' ? '업무지시' : '공지'} · ${!m.receipts?.[APT_ID]?.readAt ? '미확인' : STATUS[m.receipts[APT_ID].status]}${dueText(m)}</span></button>`)}${button('messages', '본사 알림 전체 보기')}</div>`;
}

async function openMessages(more = false) {
    const ticket = ++viewSeq;
    const user = auth.currentUser;
    if (!user) return uiAlert('로그인이 필요합니다.');
    hqMode = state.currentUserRole === 'hq';
    if (!more) { list = []; cursor = null; show('공지·업무지시', html`<p>불러오는 중…</p>`); }
    try {
        const data = await request({ action: 'list', ...(more && cursor ? { cursor } : {}) });
        if (auth.currentUser !== user || !dialog.open || ticket !== viewSeq) return;
        list = [...new Map([...list, ...data.messages].map(m => [m.id, m])).values()]; cursor = data.cursor;
        showList();
    } catch (e) { error(e.message); }
}

function showList() {
    show('공지·업무지시', html`<div class="wf-head"><p class="wf-meta">${hqMode ? '현장에 요청하고 읽음·처리 상태를 확인하세요.' : '본사 요청을 확인하고 처리 결과를 회신하세요.'}</p>${hqMode ? button('compose', '공지·업무지시 작성', 'class="wf-primary"') : ''}</div>
        ${list.length ? list.map(m => {
            const receipts = Object.values(m.receipts || {}), read = receipts.filter(r => r.readAt).length, done = receipts.filter(r => r.status === 'done').length;
            return html`<button type="button" class="wf-msg" data-action="workflowAction" data-op="detail" data-id="${m.id}"><strong>${m.title}</strong><span class="wf-meta">${m.kind === 'task' ? '업무지시' : '공지'}${dueText(m)} · ${hqMode ? `열람 ${read}/${receipts.length} · 완료 ${done}/${receipts.length}` : !receipts[0]?.readAt ? '미확인' : STATUS[receipts[0].status]} · ${stamp(m.createdAt)}</span></button>`;
        }) : html`<p>받은 공지·업무지시가 없습니다.</p>`}${cursor ? button('more', '이전 공지 더 보기') : ''}`);
}

function compose() {
    composeId = crypto.randomUUID();
    show('공지·업무지시 작성', html`<div class="wf-cols"><label>구분<select id="wfKind"><option value="notice">공지</option><option value="task">업무지시</option></select></label><label>처리 기한 · 선택<input type="date" id="wfDue"></label></div>
        <label>제목<input id="wfTitle" type="text" maxlength="200" placeholder="예: 점검 결과 제출 요청"></label><label>내용<textarea id="wfBody" rows="5" maxlength="6000"></textarea></label>
        <h3>보낼 현장</h3>${button('selectAll', '전체 선택 / 해제')}
        <div class="wf-profile-grid">${(state.hqSites || []).map(s => html`<label class="wf-site"><input type="checkbox" name="wfSite" value="${s.aptId}">${s.name}</label>`)}</div>
        <label>첨부 · 최대 5개 / 전체 6MB<input id="wfFiles" type="file" accept=".pdf,.xlsx,.docx,.jpg,.jpeg,.png" multiple></label><p class="wf-meta">보낸 뒤에는 원본을 고치지 않습니다. 바뀐 내용은 새 공지로 보내 주세요.</p>${button('send', '선택한 현장에 보내기', 'class="wf-primary"')}`);
}

async function fileData(input) {
    const files = [...(input?.files || [])];
    if (files.length > 5 || files.reduce((n, f) => n + f.size, 0) > 6 * 1024 * 1024) throw new Error('첨부는 5개·전체 6MB까지 가능합니다.');
    return Promise.all(files.map(async f => ({ name: f.name, data: await new Promise((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(reader.result.split(',')[1]); reader.onerror = () => reject(new Error('첨부를 읽지 못했습니다.')); reader.readAsDataURL(f);
    }) })));
}

async function detail(id) {
    const ticket = ++viewSeq;
    const user = auth.currentUser; hqMode = state.currentUserRole === 'hq';
    show('공지·업무지시', html`<p>불러오는 중…</p>`);
    try {
        const data = await request({ action: 'detail', id });
        if (auth.currentUser !== user || !dialog.open || ticket !== viewSeq) return;
        current = data.message; replyId = crypto.randomUUID(); renderDetail();
    } catch (e) { error(e.message); }
}

function renderDetail() {
    const m = current; if (!m) return;
    // index 는 서버 DTO 의 첨부 순서(본문 첨부 → 회신 첨부)와 같다
    let fileIndex = 0;
    const fileButton = f => html`<button type="button" class="wf-file" data-action="workflowAction" data-op="file" data-index="${fileIndex++}">${f.name} (${Math.ceil(f.size / 1024)}KB) 내려받기</button>`;
    show(m.title, html`${button('messages', '목록으로')}<p class="wf-meta">${m.kind === 'task' ? '업무지시' : '공지'} · ${stamp(m.createdAt)}${dueText(m)}</p><p class="wf-copy">${m.body}</p>${(m.files || []).map(fileButton)}
        ${hqMode ? html`<h3>현장별 확인·처리 현황</h3><div class="wf-table-scroll"><table class="wf-receipts"><thead><tr><th>현장</th><th>열람 시각</th><th>처리 상태</th></tr></thead><tbody>${Object.entries(m.receipts || {}).map(([aptId, r]) => html`<tr><td>${m.recipientNames?.[aptId] || aptId}</td><td>${stamp(r.readAt)}</td><td>${STATUS[r.status] || '처리 전'}</td></tr>`)}</tbody></table></div>` : html`<p class="wf-meta">열람: ${stamp(m.receipts?.[APT_ID]?.readAt)} · ${STATUS[m.receipts?.[APT_ID]?.status] || '처리 전'}</p>${!m.receipts?.[APT_ID]?.readAt ? button('read', '내용 확인했습니다', 'class="wf-primary"') : ''}`}
        <h3>댓글·처리 결과</h3>${(m.replies || []).length ? '' : html`<p class="wf-meta">아직 회신이 없습니다.</p>`}${(m.replies || []).map(r => html`<div class="wf-reply"><strong>${m.recipientNames?.[r.aptId] || r.aptId} · ${r.status === 'comment' ? '댓글' : STATUS[r.status]}</strong><p class="wf-meta">${stamp(r.at)}</p><p class="wf-copy">${r.text}</p>${r.link ? html`<button type="button" data-action="workflowAction" data-op="linked" data-reply-id="${r.id}">연결된 ${r.link.collection === 'workLogs' ? '업무일지' : '결재 문서'} 열기</button>` : ''}${(r.files || []).map(fileButton)}</div>`)}
        ${!hqMode ? html`<label>회신 상태<select id="wfReplyStatus"><option value="comment">댓글·질문</option><option value="progress">진행 중</option><option value="done">처리 완료</option></select></label><label>댓글·처리 결과<textarea id="wfReply" rows="4" maxlength="4000"></textarea></label><label>기존 기록 연결 · 선택<select id="wfLink"><option value="">연결 안 함</option>${(state.logsData || []).slice(0, 30).map(r => html`<option value="workLogs:${r.id}">${dateKo(r.date)} 업무일지</option>`)}${(state.approvalsData || []).filter(r => r.status !== '임시저장').slice(0, 30).map(r => html`<option value="approvals:${r.id}">${r.title}</option>`)}</select></label><label>회신 증빙 첨부<input type="file" id="wfReplyFiles" accept=".pdf,.xlsx,.docx,.jpg,.jpeg,.png" multiple></label>${button('reply', '회신 저장', 'class="wf-primary"')}` : ''}`);
    current = m;
}

async function mutate(op) {
    if (busy) return; busy = true; error('');
    const user = auth.currentUser;
    const btn = dialog.querySelector(`[data-op="${op}"]`); if (btn) btn.disabled = true;
    try {
        if (op === 'send') {
            const payload = { action: 'create', requestId: composeId, title: document.getElementById('wfTitle').value,
                body: document.getElementById('wfBody').value, kind: document.getElementById('wfKind').value,
                due: document.getElementById('wfDue').value, aptIds: [...dialog.querySelectorAll('[name=wfSite]:checked')].map(n => n.value), files: await fileData(document.getElementById('wfFiles')) };
            if (!payload.title.trim() || !payload.body.trim() || !payload.aptIds.length) throw new Error('제목·내용·보낼 현장을 입력해 주세요.');
            const result = await request(payload); if (auth.currentUser === user && dialog.open) await detail(result.id);
        } else {
            const payload = { action: op, id: current.id };
            if (op === 'reply') {
                const linked = document.getElementById('wfLink').value;
                Object.assign(payload, { requestId: replyId, text: document.getElementById('wfReply').value,
                    status: document.getElementById('wfReplyStatus').value, files: await fileData(document.getElementById('wfReplyFiles')),
                    link: linked ? { collection: linked.split(':')[0], id: linked.split(':')[1] } : null });
                if (!payload.text.trim()) throw new Error('댓글·처리 결과를 입력해 주세요.');
            }
            await request(payload); if (auth.currentUser === user && dialog.open) await detail(payload.id); inboxAt = 0; await loadHqInbox();
        }
    } catch (e) { error(e.message); } finally { busy = false; if (btn?.isConnected) btn.disabled = false; }
}

async function download(index) {
    const id = current?.id, files = [...(current?.files || []), ...(current?.replies || []).flatMap(r => r.files || [])];
    const f = files[index]; if (!id || !f) return;
    try {
        const blob = await callHq('hqMessages', { action: 'file', id, index }, { blob: true });
        const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = f.name; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { error(e.message); }
}

// ============================================
// 법정점검 — 설비 프로필로 '대상 후보'만 보이고, 기한은 검사필증·기관 안내로 확인된 값만 쓴다
// ============================================
const EQUIPMENT = [['elevator', '승강기'], ['fire', '소방시설'], ['electric', '전기설비'], ['mechanical', '기계설비'], ['tank', '저수조']];
const CYCLES = [[0, '반복 없음 · 1회'], [3, '3개월마다'], [6, '6개월마다'], [12, '12개월마다'], [24, '24개월마다'], [36, '36개월마다']];
const AUTO_PREFIX = 'profile-';   // 프로필이 만든 일정의 문서 id 머리 — 정리 대상은 이것뿐이다

export function inspectionCandidates(profile) {
    return EQUIPMENT.map(([id, name]) => ({ id, name,
        status: profile[id] === 'yes' ? '대상 후보 · 법정 대상·기한은 검사필증으로 확인' : profile[id] === 'no' ? '설비 없음으로 입력됨' : '설비 정보 확인 필요' }));
}

// 'YYYY-MM-DD' 에 k개월 — 월말 보정(1월 31일 + 1개월 = 2월 28/29일)
function addMonths(date, k) {
    const [y, m, d] = date.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1 + k, 1));
    t.setUTCDate(Math.min(d, new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate()));
    return t.toISOString().slice(0, 10);
}
const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && addMonths(s, 0) === s;

// ponytail: 법령 주기를 추측하지 않는다. 확인된 다음 기한·주기로 '오늘부터 1년'만 만든다.
//   ★지난 기한을 넣으면 주기대로 굴려 오늘 이후 첫 회차부터 만든다 — '기한 지남'을 새로 쌓지 않는다.
//     반복 없는 1회짜리인데 지난 날짜면 거절한다(만들 일정이 없다).
//   ★승강기는 공단 자동 동기화(elv-번호, apartments/{aptId}.elevators)가 있으면 만들지 않는다 — 같은 검사가 두 번 뜬다.
export function planInspectionSchedules(profile, today = getTodayStr(), { autoElevator = false } = {}) {
    const result = [], horizon = addMonths(today, 12);
    for (const [id, name] of EQUIPMENT) {
        if (id === 'elevator' && autoElevator) continue;
        const date = profile[id + 'Date'], months = Number(profile[id + 'Months'] || 0);
        if (profile[id] !== 'yes' || !date) continue;
        if (!validDate(date) || !CYCLES.some(([v]) => v === months)) throw new Error(`${name}: 점검 기한·주기를 확인해 주세요.`);
        if (!months && date < today) throw new Error(`${name}: 지난 날짜입니다. 다음 점검 예정일을 넣어 주세요.`);
        let made = 0;
        for (let n = 0; n <= 1200; n++) {
            const deadline = addMonths(date, n * months);
            if (deadline < today) continue;
            if (made && deadline > horizon) break;
            result.push({ id: `${AUTO_PREFIX}${id}-${deadline}`, name: `${name} 점검`, date: deadline, equipment: id });
            made++;
            if (!months) break;
        }
    }
    return result;
}

// 기한을 바꿔 더는 만들지 않게 된 자동 일정 중 지워도 되는 것. 완료·증빙·실제 점검일·메모가 하나라도 있으면 기록이라 남긴다.
//   손으로 등록한 일정·공단 동기화 일정(elv-)은 id 머리가 달라 대상이 아니다.
export function staleAutoSchedules(docs, wantedIds) {
    return docs.filter(({ id, data: d }) => id.startsWith(AUTO_PREFIX) && !wantedIds.has(id)
        && !d.completed && !(d.evidence || []).length && !d.checkedDate && !String(d.evidenceNote || '').trim()).map(x => x.id);
}

async function aptElevatorCount() {
    const snap = await withTimeout(db.collection('apartments').doc(APT_ID).get(), 10000, '현장 정보를 불러오지 못했습니다.');
    const list = snap.data()?.elevators;
    return Array.isArray(list) ? list.length : 0;
}

export async function loadInspectionProfile() {
    const root = document.getElementById('inspectionProfile'); if (!root || !auth.currentUser || state.currentUserRole !== 'manager') return;
    try {
        const user = auth.currentUser;
        const [snap, elevators] = await Promise.all([
            withTimeout(aptCol('settings').doc('inspectionProfile').get(), 10000, '설비 정보를 불러오지 못했습니다.'),
            aptElevatorCount(),
        ]);
        if (auth.currentUser !== user) return;
        const p = snap.exists ? snap.data() : {};
        root.innerHTML = html`<details class="wf-inspection"><summary>설비 정보로 점검 일정 만들기</summary>
            <p class="wf-meta">있는 설비를 고르고, 검사필증·점검기관 안내에 적힌 다음 기한과 주기를 넣으면 앞으로 1년 일정이 점검 목록과 달력에 들어갑니다. 법적 대상인지는 검사필증으로 확인해 주세요.</p>
            <div class="wf-equip-table" role="table" aria-label="설비별 점검 기한">
                <div class="wf-equip-row wf-equip-head" role="row"><span>설비</span><span>있나요?</span><span>다음 점검 기한</span><span>주기</span></div>
                ${inspectionCandidates(p).map(c => c.id === 'elevator' && elevators
                ? html`<div class="wf-equip-row" role="row"><span class="wf-equip-name"><strong>${c.name}</strong></span><span class="wf-equip-note">승강기안전공단 검사 일정이 자동으로 들어옵니다(${elevators}대). 따로 넣지 않아도 됩니다.</span></div>`
                : html`<div class="wf-equip-row" role="row"><span class="wf-equip-name"><strong>${c.name}</strong>${p[c.id] === 'yes' ? html`<small>대상 후보 · 기한은 검사필증 기준</small>` : ''}</span>
                    <select data-equipment="${c.id}" aria-label="${c.name} 있나요?"><option value="unknown">확인 필요</option><option value="yes" ${html.raw(p[c.id] === 'yes' ? 'selected' : '')}>있음</option><option value="no" ${html.raw(p[c.id] === 'no' ? 'selected' : '')}>없음</option></select>
                    <input type="date" data-equipment="${c.id}Date" value="${p[c.id + 'Date'] || ''}" aria-label="${c.name} 다음 점검 기한">
                    <select data-equipment="${c.id}Months" aria-label="${c.name} 주기">${CYCLES.map(([value, label]) => html`<option value="${value}" ${html.raw(Number(p[c.id + 'Months'] || 0) === value ? 'selected' : '')}>${label}</option>`)}</select></div>`)}
            </div>
            <label class="wf-basis">기한을 확인한 근거<input type="text" id="wfInspectionSource" maxlength="1000" value="${p.source || ''}" placeholder="예: 검사필증, 점검기관 안내 문자"></label>
            ${button('saveProfile', '설비 정보 저장', 'class="wf-primary"')}<p id="wfProfileError" class="wf-error" role="alert"></p></details>`;
        root.dataset.elevators = String(elevators);
    } catch (e) { root.innerHTML = html`<p class="wf-error">${e.message}</p>${button('loadProfile', '설비 정보 다시 불러오기')}`; }
}

async function saveProfile() {
    const errBox = document.getElementById('wfProfileError');
    try {
        const data = Object.fromEntries([...document.querySelectorAll('#inspectionProfile [data-equipment]')].map(n => [n.dataset.equipment, n.value]));
        data.source = document.getElementById('wfInspectionSource').value; data.updatedAt = firebase.firestore.FieldValue.serverTimestamp();
        const autoElevator = Number(document.getElementById('inspectionProfile').dataset.elevators || 0) > 0;
        const schedules = planInspectionSchedules(data, getTodayStr(), { autoElevator });
        if (schedules.length && !data.source.trim()) throw new Error('일정의 근거(검사필증·점검기관 안내)를 적어 주세요.');
        const existing = await withTimeout(aptCol('legalCheckups').get(), 10000, '점검 일정을 불러오지 못했습니다.');
        const stale = staleAutoSchedules(existing.docs.map(d => ({ id: d.id, data: d.data() })), new Set(schedules.map(s => s.id)));
        const batch = db.batch(); batch.set(aptCol('settings').doc('inspectionProfile'), data);
        // 이미 있는 같은 회차는 merge — 완료·증빙을 덮지 않는다. source 는 공단 동기화('auto-elevator')와 같은 자리(만든 곳 표시)다.
        for (const { id, ...record } of schedules) batch.set(aptCol('legalCheckups').doc(id), { ...record, source: 'auto-profile', basis: data.source.trim(), updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
        for (const id of stale) batch.delete(aptCol('legalCheckups').doc(id));
        await batch.commit();
        refreshSiteSummary().catch(() => {});   // 본사 관제뷰 캐시 갱신(dashboard.js 완료 버튼과 같은 패턴)
        await loadInspectionProfile(); document.querySelector('.wf-inspection')?.setAttribute('open', '');
        uiAlert(`설비 정보를 저장했습니다. 점검 일정 ${schedules.length}건을 연결했습니다.${stale.length ? `\n기한이 바뀌어 쓰지 않게 된 옛 일정 ${stale.length}건을 정리했습니다(완료·증빙이 있는 일정은 그대로 둡니다).` : ''}`);
    } catch (e) { if (errBox) errBox.textContent = e.message; }
}

async function inspectionEvidence(id) {
    const ticket = ++viewSeq, user = auth.currentUser;
    show('점검 증빙·처리 기록', html`<p class="wf-ev">불러오는 중…</p>`);
    try {
        const snap = await withTimeout(aptCol('legalCheckups').doc(id).get(), 10000, '점검 정보를 불러오지 못했습니다.');
        if (ticket !== viewSeq || auth.currentUser !== user || !dialog.open) return;
        if (!snap.exists) throw new Error('점검 일정을 찾을 수 없습니다.');
        const d = snap.data();
        // basis = 설비 프로필로 만든 일정의 기한 근거(검사필증 등) — 저장만 하고 안 보이면 없는 필드다(§9)
        // 11-09 사용자 "여기 ui는 왜이려": 저장된 증빙(h3)·파일 추가(label)를 '증빙 파일' 한 칸으로, 완료 표시와 저장 버튼을 아래 한 줄로.
        //   파일 칸 title="" — 크롬이 빈 파일 칸에 '선택된 파일 없음' 말풍선을 띄운다. 창 폭은 workflow.css 의 .wf-ev 가 좁힌다.
        show(d.name, html`<p class="wf-meta wf-ev">기한 ${dateKo(d.date)} · ${d.completed ? '완료' : '처리 전'}${d.basis ? ' · 근거: ' + d.basis : ''}</p><label>실제 점검일<input type="date" id="wfEvidenceDate" value="${d.checkedDate || ''}"></label><label>점검 결과·근거 메모<textarea id="wfEvidenceNote" rows="4" maxlength="4000">${d.evidenceNote || ''}</textarea></label><div class="wf-evidence"><div class="wf-evidence-hd">증빙 파일 <span class="wf-meta">PDF·엑셀·사진</span></div>${(d.evidence || []).length ? (d.evidence || []).map(f => /^https:\/\//.test(f.url || '') ? html`<a class="wf-file" href="${f.url}" target="_blank" rel="noopener noreferrer">${f.name}</a>` : html`<p class="wf-meta">${f.name}</p>`) : html`<p class="wf-meta">아직 없어요.</p>`}<input type="file" id="wfEvidenceFiles" accept=".pdf,.xlsx,.docx,.jpg,.jpeg,.png" multiple title="" aria-label="증빙 파일 추가"></div><div class="wf-foot"><label class="wf-site"><input type="checkbox" id="wfEvidenceComplete" ${html.raw(d.completed ? 'checked' : '')}>점검 완료로 표시</label>${button('saveEvidence', '저장', html`class="wf-primary" data-id="${id}"`)}</div>`);
    } catch (e) { error(e.message); }
}

async function saveEvidence(id) {
    if (busy) return; busy = true;
    const btn = dialog.querySelector('[data-op=saveEvidence]'); btn.disabled = true;
    try {
        const checkedDate = document.getElementById('wfEvidenceDate').value, note = document.getElementById('wfEvidenceNote').value;
        const completed = document.getElementById('wfEvidenceComplete').checked;
        if (completed && !checkedDate) throw new Error('완료할 점검의 실제 점검일을 넣어 주세요.');
        const files = [...document.getElementById('wfEvidenceFiles').files];
        if (files.length > 5 || files.reduce((n, f) => n + f.size, 0) > 6 * 1024 * 1024) throw new Error('증빙은 5개·전체 6MB까지 추가할 수 있습니다.');
        if (files.some(f => !/\.(pdf|xlsx|docx|jpe?g|png)$/i.test(f.name))) throw new Error('증빙은 PDF·xlsx·docx·JPG·PNG 파일만 첨부할 수 있습니다.');
        const snap = await withTimeout(aptCol('legalCheckups').doc(id).get(), 10000, '점검 정보를 불러오지 못했습니다.');
        if (!snap.exists) throw new Error('점검 일정이 삭제되었습니다.');
        const prior = snap.data().evidence || [];
        if (prior.length + files.length > 20) throw new Error('증빙은 점검당 20개까지 저장할 수 있습니다.');
        const evidence = [];
        for (const f of files) {
            const ref = aptStorageRef(`inspectionEvidence/${id}/${crypto.randomUUID()}_${f.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`);
            await ref.put(f); evidence.push({ name: f.name, url: await ref.getDownloadURL(), size: f.size });
        }
        // 다른 기기의 증빙 추가를 덮지 않도록 arrayUnion 으로 더한다
        const data = { checkedDate, evidenceNote: note, completed, completedAt: completed ? firebase.firestore.FieldValue.serverTimestamp() : null, updatedAt: firebase.firestore.FieldValue.serverTimestamp() };
        if (evidence.length) data.evidence = firebase.firestore.FieldValue.arrayUnion(...evidence);
        await aptCol('legalCheckups').doc(id).update(data);
        refreshSiteSummary().catch(() => {});   // 본사 관제뷰 캐시 갱신
        dialog.close();
    } catch (e) { error(e.message); } finally { busy = false; if (btn.isConnected) btn.disabled = false; }
}

export function initWorkflow() {
    for (const tab of ['tab4', 'tab8']) {
        const pane = document.getElementById(tab), twoPane = pane?.querySelector('.doc-2pane');
        if (!twoPane) continue;   // 화면 구조가 바뀌어도 앱 부팅은 막지 않는다
        pane.dataset.wfView = 'write';
        const controls = document.createElement('div'); controls.className = 'wf-document-view';
        controls.innerHTML = html`${button('documentWrite', '작성', html`data-tab="${tab}" aria-pressed="true"`)}${button('documentPreview', '미리보기·결재', html`data-tab="${tab}" aria-pressed="false"`)}`;
        twoPane.before(controls);
    }
    document.addEventListener('keydown', e => {
        if (e.target.classList?.contains('cal-cell') && ['Enter', ' '].includes(e.key)) { e.preventDefault(); e.target.click(); }
    });
    auth.onAuthStateChanged?.(user => {
        sessionSeq++; viewSeq++; inboxLoading = null; inboxFor = null; linkCheckedAt = 0; state.hqLinked = false; state.hqInbox = []; state.hqInboxError = ''; inboxAt = 0;
        if (!user && dialog?.open) dialog.close();
    });
}

export async function workflowAction(el) {
    const op = el.dataset.op;
    if (op === 'close') { if (!busy) { viewSeq++; dialog.close(); } return; }
    if (op === 'messages') return openMessages();
    if (op === 'more') return openMessages(true);
    if (op === 'detail') return detail(el.dataset.id);
    if (op === 'compose') return compose();
    if (op === 'selectAll') { const checks = [...dialog.querySelectorAll('[name=wfSite]')], selected = checks.every(n => n.checked); checks.forEach(n => n.checked = !selected); return; }
    if (['send', 'read', 'reply'].includes(op)) return mutate(op);
    if (op === 'file') return download(Number(el.dataset.index));
    if (op === 'linked') {
        const id = current?.id; if (!id) return;
        const ticket = ++viewSeq, user = auth.currentUser;
        try {
            const { record: r } = await request({ action: 'linked', id, replyId: el.dataset.replyId });
            if (ticket !== viewSeq || auth.currentUser !== user || !dialog.open) return;
            show(r.title, html`${button('detail', '업무지시로 돌아가기', html`data-id="${id}"`)}<p class="wf-meta">${dateKo(r.date)}</p><p class="wf-copy">${r.content}</p>${(r.blocks || []).map(b => b.type === 'text' ? html`<p class="wf-copy">${b.text}</p>` : b.type === 'table' ? html`<div class="wf-table-scroll">${renderTableHtml(b)}</div>` : html`<p class="wf-meta">[본문 사진${b.caption ? ' · ' + b.caption : ''} — 현장 결재함에서 볼 수 있습니다]</p>`)}`);
        } catch (e) { error(e.message); }
        return;
    }
    if (op === 'documentWrite' || op === 'documentPreview') {
        const pane = document.getElementById(el.dataset.tab); pane.dataset.wfView = op === 'documentWrite' ? 'write' : 'preview';
        pane.querySelectorAll('.wf-document-view button').forEach(b => b.setAttribute('aria-pressed', String(b === el)));
        window.dispatchEvent(new Event('resize')); return;
    }
    if (op === 'loadProfile') return loadInspectionProfile();
    if (op === 'saveProfile') return saveProfile();
    if (op === 'evidence') return inspectionEvidence(el.dataset.id);
    if (op === 'saveEvidence') return saveEvidence(el.dataset.id);
}
