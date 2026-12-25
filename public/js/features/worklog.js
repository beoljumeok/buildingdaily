import { renderManagerLogSummary } from './managerMobile.js';
import { state } from '../store.js';
import { aptCol, logChange, getAptName, writeWorkLogDay } from '../api/firebase.js';
import { buildRecord, dualWriteRecords, softDeleteRecords, findWorkLogRecords, isOnlyWorkLog, normLine, commitComplaintDelete } from '../api/records.js';
import { escHtml, html, uiAlert, uiConfirm, showLoading, hideLoading, changeTab, showSkeleton, uiToast } from '../utils/dom.js';
import { getTodayStr, withTimeout, dateKo } from '../utils/date.js';
import { setTags } from './tags.js';
import { uploadPhotosToStorage, renderPhotos } from './photos.js';

import { renderComplaintCard, splitComplaintContent } from './complaints.js';
import { setSubscription } from '../subscriptions.js';
import { renderTodayFeed, lineFacility } from './today.js';
import { entryStart, entryDone } from '../usage.js';
import { refreshSiteSummary } from './summary.js';
import { setRecordDate } from './record.js';
import { autoSaveToLocalStorage, clearLocalStorageDraft } from './drafts.js';

// ============================================
// 업무일지 관련
// ============================================
// ★사건 C (2026-09-08) — 날짜를 넘겼는데 일지 칸이 안 따라오던 자리.
//   실측 화면: 헤더 '9월 5일 · 업무일지 0건' / 칸에는 9월 8일 5줄 / 버튼은 '수정 저장'.
//   카운트는 state.logsData 에서 **동기로** 계산돼 늘 맞는데, 칸만 이 비동기 왕복에
//   매달려 있어 한 화면이 서로 다른 날짜를 보여 준 것이다. 그 상태로 저장하면 §4.10 ②가
//   신규 저장으로 강등해 주지만, **엉뚱한 날짜에 남의 내용이 새 문서로 들어간다** — 못 막는다.
let logLoadSeq = 0;
const LOG_LOAD_CAP_MS = 8000;

// 폼을 '어느 날짜도 아닌' 빈 상태로 되돌린다.
// ★반드시 **동기**여야 한다. 서버 왕복을 기다리는 사이 화면은 새 날짜 라벨 밑에 옛 날짜
//   내용을 이고 있게 되고, 그 창이 바로 위 사고다. 미저장 타이핑도 같이 지워진다 —
//   이번 수정의 범위는 'stale 을 절대 남기지 않는 것'이고, 타이핑 보존은 별도 draft UX 다.
function clearLogForm() {
    if (document.querySelector?.('[data-manager-mobile]')) renderManagerLogSummary('', false);
    logLoadSeq++;                    // 이미 날아간 조회의 응답을 무효로 만든다
    const ta = document.getElementById('logContent');
    if (ta) ta.value = '';
    state.editingLogId = null;
    state.logLoadedContent = '';
    state.logLoadedDate = null;
    state.logLoadedPhotos = [];
    state.logLoadedTags = [];
    state.currentWorkPhotos = [];
    renderPhotos('work');
    setTags('log', []);
    const btn = document.getElementById('btnSaveLog');
    if (btn) { btn.innerHTML = '저장'; btn.style.background = ''; }
    document.querySelector('.record-journal')?.removeAttribute('data-saved');   // 불러오는 중 — 저장됨도 작성 전도 단정하지 않는다
    if (typeof window.updateHyphenOverlay === 'function') window.updateHyphenOverlay();
}

async function checkExistingLog() {
    const date = document.getElementById('logDate').value;
    // 다른 날짜를 부르는 순간 옛 내용을 **먼저** 지운다. 같은 날짜 재조회(탭 진입 새로고침·
    // 저장 직후)면 건드리지 않는다 — 공연히 비우면 칸이 깜빡이고 쓰던 게 날아간다.
    if (state.logLoadedDate !== date) clearLogForm();
    const seq = ++logLoadSeq;
    // ★조회가 도는 사이 사용자가 친 글은 덮지 않는다 (2026-10-14 QA D01 — 덮여서 사라졌다).
    const ta = document.getElementById('logContent');
    const before = ta.value;

    let snapshot;
    try {
        // ★천장 없는 대기 금지 (§4.13). Firestore compat 의 get() 은 오프라인이면
        //   거부하지 않고 영원히 매달린다 — 그러면 아래가 통째로 안 돌아 화면이 굳는다.
        snapshot = await withTimeout(
            aptCol("workLogs").where("date", "==", date).limit(50).get(),
            LOG_LOAD_CAP_MS, '업무일지 조회 응답이 늦어요');
    } catch (e) {
        // ★실패를 조용히 넘기지 않는다. 넘기면 화면에 남은 내용이 어느 날짜 것인지
        //   아무도 모르는 채로 '수정 저장'이 떠 있게 된다 — 그게 사건 C 였다.
        console.error('업무일지 불러오기 실패:', e);
        if (seq === logLoadSeq) {
            if (ta.value === before) clearLogForm();   // 그 사이 친 글이 있으면 남긴다(편집 상태는 조회 전 그대로)
            uiToast('일지를 불러오지 못했어요. 새로고침 후 다시 확인해 주세요.', 'error', 4000);
        }
        return;
    }
    // 그 사이 날짜가 또 바뀌었으면 이 응답은 옛 날짜 것이다. 새 화면을 덮지 않고 버린다.
    if (seq !== logLoadSeq) return;
    // 같은 날짜 재조회 중에 고친 것이면 아무것도 바꾸지 않는다 — 기준선(logLoadedContent)이 그대로라
    //   저장 직전 S1 대조가 그 사이 서버 변경을 합치거나 묻는다.
    const typed = ta.value !== before ? ta.value : '';
    if (typed && before) return;

    const btn = document.getElementById('btnSaveLog');
    let serverContent = '';

    if(!snapshot.empty) {
        const doc = snapshot.docs[0];
        state.editingLogId = doc.id;
        serverContent = doc.data().content || '';
        // 빈 칸에 친 글은 서버본 뒤에 붙인다 — 저장 때 S1 이 '뒤에 덧붙인 편집'으로 읽는다
        ta.value = typed ? (serverContent ? serverContent + '\n' + typed : typed) : serverContent;

        state.currentWorkPhotos = doc.data().workPhotos || doc.data().photos || [];
        renderPhotos('work');

        setTags('log', doc.data().tags || []);

        btn.innerHTML = '수정 저장';
        document.querySelector('.record-journal')?.setAttribute('data-saved', '1');   // 휴대폰 그룹웨어식 '저장됨' 표시(CSS)
        btn.style.background = '';
    } else {
        state.editingLogId = null;
        ta.value = typed;
        state.currentWorkPhotos = [];
        renderPhotos('work');
        setTags('log', []);

        btn.innerHTML = '저장';
        btn.style.background = '';
        document.querySelector('.record-journal')?.setAttribute('data-saved', '0');
    }
    // S1: 서버에서 마지막으로 불러온 내용 스냅샷 — 진입 새로고침·저장 가드가 "사용자가 손댔는지" 판단 기준
    //   ★칸 값이 아니라 서버본이다. 칸에는 사용자가 친 글이 붙어 있을 수 있다.
    state.logLoadedContent = serverContent;
    state.logLoadedPhotos = [...state.currentWorkPhotos];
    state.logLoadedTags = [...state.selectedLogTags];
    // ★editingLogId · logLoadedContent · logLoadedDate 는 **한 세트**다 (§9).
    //   어느 날짜 문서를 잡고 있는지를 남겨 둬야 폼 날짜와 어긋난 것을 알 수 있다.
    //   이게 없으면 날짜만 바뀐 채 옛 문서를 덮어쓴다(사건 B, 2026-08-27).
    state.logLoadedDate = date;
    if (document.querySelector?.('[data-manager-mobile]')) renderManagerLogSummary(serverContent, !!state.editingLogId);
    // 하이픈 오버레이 동기화
    if (typeof window.updateHyphenOverlay === 'function') window.updateHyphenOverlay();
}

// S1: '오늘 적기' 챗이 같은 날짜 문서에 줄을 직접 추가하므로, tab2에 옛 내용이 남은 채
// 저장하면 그 줄이 덮인다. 탭 진입 시 서버본을 다시 읽되, 타이핑 중(미저장 수정)이면 건드리지
// 않는다 — 그 경우는 saveWorkLog의 저장 직전 대조가 마지막 방어를 맡는다.
function refreshLogIfUntouched() {
    const ta = document.getElementById('logContent');
    if (!ta) return;
    if (ta.value !== (state.logLoadedContent || '')) return;
    checkExistingLog();
}

export function readWorkLogDraft(force = false) {
    const logDate = document.getElementById('logDate').value;
    const logContent = document.getElementById('logContent').value;
    if (!logDate || !logContent.trim()) return null;
    const workPhotos = [...state.currentWorkPhotos];
    const tags = [...state.selectedLogTags];
    const loadedPhotos = state.logLoadedPhotos || [];
    const loadedTags = state.logLoadedTags || [];
    const loadedContent = state.logLoadedContent || '';
    if (!force && logContent === loadedContent && JSON.stringify(workPhotos) === JSON.stringify(loadedPhotos) &&
        JSON.stringify(tags) === JSON.stringify(loadedTags)) return null;
    const sourceId = state.logLoadedDate === logDate ? state.editingLogId : null;
    return { logDate, logContent, workPhotos, tags, sourceId, loadedContent: sourceId ? loadedContent : '', loadedPhotos: sourceId ? loadedPhotos : [] };
}

export async function restoreLocalWorkLogDraft(d, stillOwned) {
    setRecordDate(d.logDate, { skipLogLoad: true });
    changeTab('tab2');
    await checkExistingLog();
    if (!stillOwned()) return;
    if (state.logLoadedDate !== d.logDate || (d.sourceId && state.editingLogId !== d.sourceId)) {
        throw new Error('복구할 날짜의 원래 일지를 확인할 수 없어요.');
    }
    const serverContent = state.logLoadedContent || '';
    const ta = document.getElementById('logContent');
    if (d.sourceId) {
        // 편집을 시작했을 때의 원본으로 저장 직전에 대조한다. 새로 읽은 내용을 기준선으로 삼으면 서버의 새 줄을 지운다.
        state.logLoadedContent = d.loadedContent;
        state.logLoadedPhotos = d.loadedPhotos;
        ta.value = d.logContent;
        state.currentWorkPhotos = d.workPhotos;
        setTags('log', d.tags);
    } else {
        // 처음 쓰던 초안의 날짜에 서버 일지가 새로 생겼으면 뒤에 이어 붙인다.
        ta.value = serverContent ? serverContent + '\n' + d.logContent : d.logContent;
        state.currentWorkPhotos = [...new Set([...state.currentWorkPhotos, ...d.workPhotos])];
        setTags('log', [...new Set([...state.selectedLogTags, ...d.tags])]);
    }
    renderPhotos('work');
    if (typeof window.updateHyphenOverlay === 'function') window.updateHyphenOverlay();
}

async function saveWorkLog() {
    const date = document.getElementById('logDate').value;
    const content = document.getElementById('logContent').value;

    if(!date) return uiAlert('작업 일자를 선택해주세요.');
    if(!content.trim()) return uiAlert('업무 내용을 입력해주세요.');
    const attempted = autoSaveToLocalStorage('log', true);

    // 업로드 전에 편집 대상과 로드 기준선을 고정한다.
    let editingId = state.editingLogId;
    const loaded = state.logLoadedContent || '';
    const loadedPhotos = new Set(state.logLoadedPhotos || []);
    const selectedPhotos = [...state.currentWorkPhotos];
    const selectedTags = [...state.selectedLogTags];
    showLoading('사진 업로드 중...');
    try {
        if (editingId) {
            const snap = await aptCol('workLogs').doc(editingId).get();
            if (snap.exists && snap.data().date !== date) {
                // 다른 날짜에서 열린 ID는 끊고 입력한 날짜에 덧붙인다 (§4.10).
                editingId = state.editingLogId = null;
                state.logLoadedContent = '';
            }
        }
        const workPhotoUrls = await uploadPhotosToStorage(selectedPhotos, 'workLogs/work');
        showLoading('저장 중...');
        const { id, before, patch } = await writeWorkLogDay(date, current => {
            const serverContent = current?.content || '';
            let nextContent = content;
            if (!editingId) {
                if (serverContent) nextContent = serverContent + '\n' + content;
            } else if (serverContent !== loaded && serverContent !== content) {
                if (!loaded) {
                    nextContent = serverContent ? serverContent + '\n' + content : content;
                } else if (content === loaded && serverContent) {
                    nextContent = serverContent;   // 글은 안 고치고 사진·태그만 바꿨다 — 그사이 다른 기기가 적은 글을 그대로 둔다(12-25)
                } else if (!content.startsWith(loaded + '\n')) {
                    throw Object.assign(new Error('업무일지 내용이 바뀌었습니다.'), { code: 'worklog-content-changed' });
                } else {
                    nextContent = serverContent + content.slice(loaded.length);
                }
            }

            const remotePhotos = new Set(current?.workPhotos || current?.photos || []);
            const workPhotos = [...new Set([
                ...workPhotoUrls.filter(url => !editingId || !loadedPhotos.has(url) || remotePhotos.has(url)),
                ...[...remotePhotos].filter(url => !editingId || !loadedPhotos.has(url)),
            ])];
            // 보이는 기존 줄의 메타와 동시 저장으로 추가된 줄의 메타를 함께 보존한다.
            const meta = editingId ? carryLineMeta(current.meta, serverContent, nextContent) : null;
            return {
                content: nextContent, workPhotos,
                tags: editingId ? selectedTags : [...new Set([...(current?.tags || []), ...selectedTags])],
                timestamp: firebase.firestore.FieldValue.serverTimestamp(),
                ...(meta ? { meta } : {}),
            };
        }, editingId);

        if (editingId) {
            const previous = before.content || '';
            logChange(`workLogs/${id}`, previous, patch.content, { date, kind: '일지', op: 'update' });
            // 비교 기준은 폼을 열던 때가 아니라 이번 커밋 직전 값이다. 다른 저장이 추가한 줄은 다시 쓰지 않는다.
            syncRecordsAfterEdit(date, previous, patch.content, id)
                .catch(e => console.error('records 수정 동기화 실패(일지 저장은 정상):', e));
            uiAlert('수정 내용이 저장되었습니다.');
        } else {
            // ── P0-3 dual-write ──────────────────────────────────────
            // ★이 경로가 meta 없는 87% 의 출처다(2026-08-26 실측).
            //   여기를 빠뜨리면 입력의 대부분이 records 에 안 들어간다.
            //   손으로 친 것이라 AI 를 안 거쳤다 → aiStatus:'none' · kind 는 '일지'로 확정
            //   (직접 입력은 AI 실패가 아니라 '분류가 필요 없는' 경우다).
            //   '- ' 글머리는 벗긴다 — 실측상 이 경로 줄의 44% 에 붙어 있다.
            await dualWriteRecords(
                String(content || '').split('\n').map((s) => s.trim()).filter(Boolean)
                    .map((line) => buildRecord({
                        date,
                        rawText: line,
                        text: line.replace(/^[-·•*]\s*/, ''),
                        kind: '일지',
                        aiStatus: 'none',
                        source: 'worklog', workLogId: id,
                    })));
            uiAlert('새 일지가 저장되었습니다.');
        }

        // 오늘 적기(챗)와 같은 잣대로 재려고 '늘어난 줄 수'로 나눈다 — 수정만 했으면 1건으로 센다
        const priorCount = logLines(before?.content).length;
        entryDone('form', Math.max(1, logLines(patch.content).length - priorCount));

        if (document.getElementById('logDate').value === date) {
            document.getElementById('logContent').value = '';
            state.currentWorkPhotos = [];
            renderPhotos('work');
            setTags('log', []);
            checkExistingLog();
        }
        if (Array.isArray(state.currentMonthLogs) && state.currentMonthLogsMonth === date.slice(0, 7)) {
            const idx = state.currentMonthLogs.findIndex(d => d.id === id || d.date === date);
            const entry = { ...(idx >= 0 ? state.currentMonthLogs[idx] : {}), id, date, content: patch.content, workPhotos: patch.workPhotos };
            if (idx >= 0) state.currentMonthLogs[idx] = entry;
            else {
                state.currentMonthLogs.push(entry);
                state.currentMonthLogs.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
            }
        }
        clearLocalStorageDraft('log', attempted);
        loadLogs();
        refreshSiteSummary().catch(() => {}); // 본사 관제뷰 캐시 갱신
    } catch (err) {
        if (err.code === 'worklog-content-changed') {
            uiConfirm({ ok: '불러오기', msg: '업무일지 내용이 바뀌었어요. 다시 불러올까요?<br><span class="modal-note">쓰던 부분은 불러온 뒤에 다시 붙여 주세요.</span>' }, () => { checkExistingLog(); });
        } else uiAlert('저장 오류: ' + escHtml(err.message));
    } finally { hideLoading(); }
}

function editLogFromList(dateStr) {
    setRecordDate(dateStr);
    changeTab('tab2');
}

// 줄 나누기. records.js 의 normLine 과 같은 자여야 한다(글머리 '- ' 포함).
const logLines = (c) => String(c || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);

// 업무 기록 탭에서 **한 줄만** 고쳐 저장했을 때 그 줄의 meta 를 새 줄로 옮긴 배열. 아니면 null(그대로 둔다).
//   meta.line 은 글머리 없는 글자다 — 모아보기(renderLogsFiltered)가 같은 식으로 떼고 찾는다.
// ponytail: '고친 것'인지는 옛 줄의 두 글자 묶음 절반 이상이 새 줄에 남았는지로만 본다.
//   ceiling: 한 줄을 지우고 비슷한 다른 줄을 새로 쓰면 옛 시각·분류가 따라가고, 여러 줄을 한꺼번에 고치면 안 옮긴다.
//   더 필요하면 카드 안 고치기처럼 '어느 줄을 고쳤는지'를 화면에서 직접 받을 것.
const metaKey = (l) => l.replace(/^[-—–•·]\s*/, '');
function carryLineMeta(meta, before, after) {
    if (!Array.isArray(meta) || !meta.length) return null;
    const now = logLines(after).map(metaKey);
    const gone = [];
    for (const l of logLines(before).map(metaKey)) {
        const i = now.indexOf(l);
        if (i >= 0) now.splice(i, 1); else gone.push(l);
    }
    if (gone.length !== 1 || now.length !== 1) return null;
    const [from, to] = [gone[0], now[0]];
    const flat = (s) => s.replace(/\s+/g, '');
    const pairs = Array.from({ length: Math.max(0, flat(from).length - 1) }, (_, i) => flat(from).slice(i, i + 2));
    if (!pairs.length || pairs.filter((p) => flat(to).includes(p)).length * 2 < pairs.length) return null;
    if (!meta.some((m) => m && m.line === from)) return null;
    return meta.map((m) => (m && m.line === from ? { ...m, line: to } : m));
}

// 하루치 content 가 통째로 덮인 뒤, 줄 단위로 무엇이 빠지고 무엇이 늘었는지 대조해
// records 를 따라가게 한다. ★중복 줄까지 세려고 배열에서 하나씩 소진한다 —
//   Set 으로 하면 같은 문장이 두 줄 있다가 한 줄만 지워진 경우를 놓친다.
async function syncRecordsAfterEdit(date, before, after, id) {
    // ★③ before 가 **어느 날짜에서 온 내용인지** 확인한다 (사건 B, 2026-08-27).
    //   로드 당시 날짜와 폼 날짜가 다르면 before 는 다른 날의 내용이다. 그대로 대조하면
    //   그 날의 멀쩡한 record 를 '지워진 줄'로 오인해 닫는다 — 실제로 8/26 줄을 지우면서
    //   8/27 의 같은 문장 record 를 닫았다. 덮어쓰기 방어가 아니라 **증빙 오폐기 방어**다.
    //   ★닫힌 record 는 되돌리기 어렵고, 안 닫힌 record 는 P0-9 대조가 '고아'로 잡아 준다.
    //   그래서 애매하면 **아무것도 안 하는 쪽**으로 실패한다.
    if (state.logLoadedDate && state.logLoadedDate !== date) {
        console.warn('records 동기화 건너뜀 — 로드 날짜와 폼 날짜가 다르다:', state.logLoadedDate, '!=', date);
        return;
    }
    const strip = (l) => l.replace(/^[-·•*]\s*/, '');
    const legacyRef = `workLogs/${id}`;
    const now = logLines(after);
    const remainingKeys = now.map(normLine);
    const removed = new Set();
    for (const key of logLines(before).map(normLine).filter(Boolean)) {
        const i = remainingKeys.indexOf(key);
        if (i >= 0) { remainingKeys.splice(i, 1); now.splice(i, 1); }
        else removed.add(key);
    }
    // 같은 문장이 남은 경우에는 API가 대상 식별을 보류한다.
    for (const line of removed) {
        await softDeleteRecords({ date, text: line, legacyRef, before, after, reason: '업무 기록 수정 — 줄 삭제', kind: '일지' });
    }
    if (now.length) {
        await dualWriteRecords(now.map(strip).map((line) => buildRecord({
            date, rawText: line, text: line, kind: '일지', aiStatus: 'none', source: 'worklog', workLogId: id,
        })));
    }
}

// 이 일지 문서의 줄과 **같은 '오늘 적기' 입력**에서 갈라져 나온, 아직 살아 있는 민원.
// ★날짜로 묶지 않는다(2-20 조사, 2026-09-14). 한 입력이 어제·오늘로 갈리면 날짜 묶음은
//   이 일지와 무관한 같은 날 민원을 집고, 정작 같은 입력에서 나온 다른 날 민원은 놓친다.
//   09-10 실데이터가 그랬다 — 한 입력이 09-09 일지 3줄 + 09-09 민원 2건 + 09-10 민원 1건으로 갈렸다.
// ★잇는 값은 records 의 inputId — 한 입력에서 갈라진 record 가 공유한다(P0-4).
//   민원 탭·업무 기록 폼으로 들어온 민원은 inputId 가 없어 애초에 안 걸린다(관계없는 민원을 묻지 않는다).
// ★일지를 **지우기 전에** 부른다. 지운 뒤엔 이 문서 줄의 record 가 닫혀, 예전에 지운 같은 문장의
//   record 와 구별이 안 된다(같은 문장을 지웠다 다시 적는 일이 실제로 흔하다).
// 못 찾으면 빈 배열 — 아무 말도 하지 않는다. 틀린 수를 말하는 것보다 낫다.
async function todayComplaintsLinkedTo(doc) {
    if (!doc?.id || !doc.date || !doc.content) return [];
    try {
        // ① 이 일지에 속한다고 확인된 기록의 입력 ID로만 같이 들어온 민원을 찾는다.
        const records = await findWorkLogRecords({ date: doc.date, legacyRef: `workLogs/${doc.id}`, before: doc.content });
        const inputIds = [...new Set(records.map(d => d.data()).filter(r => r.source === 'today' && r.inputId).map(r => r.inputId))];
        if (!inputIds.length) return [];
        // ② 그 입력에서 갈라져 나온 민원 record (inputId 는 단일 필드라 색인이 자동으로 있다)
        const snaps = await withTimeout(
            Promise.all(inputIds.map((id) => aptCol('records').where('inputId', '==', id).limit(50).get())),
            LOG_LOAD_CAP_MS, 'records 조회 지연');
        const found = new Map();
        snaps.forEach((snap) => snap.docs.map((d) => d.data())
            .filter((r) => r.kind === '민원' && r.source === 'today' && !r.deletedAt && !r.supersededAt
                && String(r.legacyRef || '').startsWith('complaints/'))
            .forEach((r) => {
                const id = String(r.legacyRef).slice('complaints/'.length);
                if (!found.has(id)) found.set(id, { id, text: String(r.text || ''), date: r.date || '' });
            }));
        return [...found.values()];
    } catch (e) { console.error('남은 민원 찾기 실패:', e); return []; }
}

// 일지를 지운 뒤, 같은 입력에서 갈라져 나온 민원을 같이 지울지 묻는다.
// ★자동으로 지우지 않는다 — 민원은 접수된 뒤 상태·메모·후속 조치가 따로 자라는 문서라
//   "일지를 지웠으니 민원도"로 묶어 지우면 그쪽이 더 큰 유실이다(§4.20 유실 우선).
// ★그렇다고 가만히 두지도 않는다 — 안 지우고 다시 적으면 민원만 두 벌이 되고, 반복할수록 늘어난다
//   (2026-09-10 신고). 그래서 **묻는다.**
// ★무엇이 지워지는지 문장으로 보여 준다 — 고르는 기준이 날짜가 아니라 '같은 입력'이라 눈으로 확인돼야 한다.
// ★'아니오'(민원은 두기)를 골라도 중복이 안 나게, 다시 적을 때 today.js 초안 카드가
//   "이미 접수된 민원"이라고 표시한다 — 저장을 막지는 않는다(§4.20 유실 우선). 한 쌍이다.
function askDeleteLinkedComplaints(items) {
    const lines = items.slice(0, 3).map((c) => html`<br>· ${String(c.text).split('\n')[0].slice(0, 40)}`);
    const more = items.length > 3 ? html`<br>· 외 ${items.length - 3}건` : '';
    uiConfirm({ ok: '민원도 지우기', msg: html`같이 적은 민원 <b>${items.length}건</b>도 지울까요?${lines}${more}<br><span class="modal-note">업무일지는 지웠어요. 민원은 두면 민원 목록에 그대로 남아요.</span>` }, async () => {
        showLoading('민원 지우는 중...');
        try {
            let slow = false;
            for (const it of items) {
                const c = (state.complaintsData || []).find((x) => x.id === it.id);
                const prevText = (c && (c.content || c.title)) || it.text || '';
                const prevDate = (c && c.date) || it.date || '';
                // 민원 삭제와 대응 record 닫기를 batch 한 번에(api/records.js) — 둘을 따로 기다리면
                // 그 사이 창이 닫힐 때 원본 없는 record 가 남는다.
                if ((await commitComplaintDelete(it.id, { reason: '업무일지와 함께 삭제' })).slow) slow = true;
                logChange(`complaints/${it.id}`, prevText, '',
                    { date: prevDate, kind: '민원', op: 'delete' });
            }
            uiToast(slow ? `민원 ${items.length}건은 지우는 중이에요. 연결이 느려 확인이 늦어요.` : `민원 ${items.length}건도 지웠어요.`);
        } catch (e) { uiAlert('민원 삭제 오류: ' + escHtml(e.message)); } finally { hideLoading(); }
    });
    // ★uiConfirm 은 호출 때마다 라벨을 '확인'/'취소'로 리셋한다 — 반드시 호출 **뒤에** 덮는다(§4.3).
    //   '확인/취소'로 두면 무엇이 지워지는지가 안 보인다. 파괴 동작은 버튼에 대상을 적는다.
    const ok = document.getElementById('modalConfirm');
    const no = document.getElementById('modalCancel');
    if (ok) ok.textContent = '민원도 지우기';
    if (no) no.textContent = '민원은 두기';
}

function deleteLogEntry(id) {
    uiConfirm({ ok: '삭제', msg: '업무 기록을 삭제할까요?' }, async () => {
        showLoading('삭제 중...');
        try {
            const docRef = aptCol('workLogs').doc(id);
            const snap = await withTimeout(docRef.get(), LOG_LOAD_CAP_MS, '일지 조회 지연');
            if (!snap.exists) return;
            const log = { ...snap.data(), id };
            // 같은 입력의 민원과 링크 없는 옛 기록의 원본 범위는 지우기 전에 확인한다.
            const [linked, soleSource] = await Promise.all([todayComplaintsLinkedTo(log), isOnlyWorkLog(log.date, id)]);
            const legacyRef = `workLogs/${id}`;
            const { before } = await writeWorkLogDay(log.date, () => null, id);
            if (Array.isArray(state.currentMonthLogs)) {
                const ci = state.currentMonthLogs.findIndex(d => d.id === id);
                if (ci >= 0) state.currentMonthLogs.splice(ci, 1);
            }
            logChange(legacyRef, before.content || '', '', { date: log.date, kind: '일지', op: 'delete' });
            await softDeleteRecords({ date: log.date, legacyRef, before: before.content, soleSource, reason: '원본 일지 문서 삭제', kind: '일지' });
            checkExistingLog();
            refreshSiteSummary().catch(() => {}); // 본사 관제뷰 캐시 갱신

            // ★그날 민원은 이걸로 안 지워진다 — 민원은 workLogs 가 아니라 complaints 에 따로 산다.
            //   소장 눈에는 '오늘 적기'에서 한 번에 친 한 덩어리라 "다 지웠다"로 믿게 되고,
            //   마음에 안 들어 다시 적으면 **민원만 두 벌**이 된다. 지웠다 다시 적기를 반복하면
            //   계속 늘어난다(2026-09-10 실사용 신고 — 세 건 중 1순위로 올라온 것이 이것이다).
            //   ★말만 하고 지우지는 않는다. 민원은 접수된 뒤 상태·메모가 따로 자라는 문서라
            //     "일지를 지웠으니 민원도" 로 묶어 지우면 그쪽이 더 큰 유실이다(§4.20 유실 우선).
            //     이 버그의 실체는 중복이 아니라 **모르는 채로 두는 것**이었다.
            if (linked.length) askDeleteLinkedComplaints(linked);
        } catch(e) { uiAlert('오류 발생: ' + escHtml(e.message)); } finally { hideLoading(); }
    });
}

function loadLogs() {
    tlCache = null;   // 새로 저장된 기록이 타임라인에 빠지지 않게 (월 이동·탭 진입 시 재조회)
    recCache = null;  // ★records 쪽도 같이 버린다. 한쪽만 비우면 검색 결과가 낡은 채로 남는다
    // 월 레이블 초기화
    const monthInput = document.getElementById('searchMonth');
    if (monthInput && !monthInput.value) {
        const now = new Date();
        monthInput.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }
    updateMonthLabel();

    const month = document.getElementById('searchMonth').value;
    const startDate = month + '-01';
    const endDate = month + '-31';

    // 로딩 중 스켈레톤 표시
    showSkeleton('logWorkContainer', 3);

    // 구독 레지스트리에 등록 — 같은 이름 재호출 시 자동으로 이전 리스너 해제됨
    setSubscription('logs', aptCol("workLogs")
        .where("date", ">=", startDate)
        .where("date", "<=", endDate)
        .orderBy("date", "desc")
        .limit(50)
        .onSnapshot(snapshot => {
            state.logsMonth = month;
            state.logsData = [];
            snapshot.forEach(doc => {
                const data = doc.data(); data.id = doc.id; state.logsData.push(data);
            });
            if (month === getTodayStr().slice(0, 7)) {
                state.currentMonthLogs = [...state.logsData];
                state.currentMonthLogsMonth = month;
            }
            renderLogsFiltered();
            renderTodayFeed();  // '오늘' 화면의 어제 일지 카드도 같이 갱신
        })
    );
}

let journalRecentExpanded = false;

function renderJournalRecent() {
    // 안내 배너는 아직 일지를 한 번도 안 쓴 사람에게만 — 몇 달 쓴 소장에게 매일 같은 문장을
    // 띄우는 건 자리만 먹는다(2026-08-22). localStorage 플래그 없이 이미 있는 데이터로 판단한다.
    // ponytail: 이 달 구독분만 본다. 매월 1일 잠깐 다시 보일 수 있는데, 그 값에 전체 조회를
    //   더할 값어치는 없다. 거슬리면 users/{uid}에 'seenJournalTip' 한 칸.
    const recentLogs = state.currentMonthLogs || state.logsData || [];
    const banner = document.getElementById('recordInfoBanner');
    if (banner) banner.style.display = recentLogs.some(d => (d.content || '').trim()) ? 'none' : '';

    const list = document.getElementById('journalRecentList');
    const empty = document.getElementById('journalRecentEmpty');
    const chevron = document.getElementById('journalRecentChevron');
    if (!list) return;
    const today = state.recordDate;
    const all = recentLogs
        .filter(d => d.content && d.content.trim() && d.date !== today)
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const limit = journalRecentExpanded ? 20 : 3;
    const items = all.slice(0, limit);
    const rows = items.map(d => {
        // ★이 줄은 '요약'이다 — 첫 두 줄만 붙인다. 그 사실을 화면에 안 적으면 같은 날짜가
        //   위 칸에는 7줄, 아래 목록에는 2줄로 보여 **저장이 반쯤 된 것처럼 읽힌다**
        //   (2026-09-09 실사용 문의. 대부분의 일지가 3줄 이상이라 늘 겪는 일이었다).
        const allLines = (d.content || '').split('\n').filter(Boolean);
        const summary = allLines.slice(0, 2).join(' ').substring(0, 80);
        const more = allLines.length - 2;
        const dateLabel = formatRecentDate(d.date || '');
        const tagChip = ''; // 태그 숨김 — 실사용자 미사용 (데이터는 보존, 되돌리려면 f0298e2 이전 렌더 복원)
        // ★'외 N줄'을 요약 칸 **안**에 넣지 말 것 — 그 칸은 nowrap + ellipsis 라
        //   길어지면 표시까지 같이 잘려 없느니만 못하다. 형제 요소로 둔다.
        return html`<div class="record-recent-row" data-action="viewLogInMoa" data-date="${d.date}">
            <div class="record-recent-date">${dateLabel}</div>
            <div class="record-recent-summary">${summary}</div>
            ${more > 0 ? html`<div class="record-recent-more">외 ${more}줄</div>` : ''}
            <div class="record-recent-ph v2d">${(d.workPhotos || []).length || '—'}</div>
            ${tagChip}
        </div>`;
    });
    // 표 머리는 데스크톱 그룹웨어식(ui-v2)에서만 보인다(.v2d) — 날짜 | 내용 | 사진
    list.innerHTML = rows.length ? html`<div class="record-recent-row record-recent-thead v2d"><div>날짜</div><div>내용</div><div>사진</div></div>${rows}` : '';
    if (empty) empty.style.display = rows.length ? 'none' : 'block';
    if (chevron) {
        chevron.style.display = all.length > 3 ? 'inline-flex' : 'none';
        chevron.dataset.expanded = journalRecentExpanded ? 'true' : 'false';
        chevron.setAttribute('aria-label', journalRecentExpanded ? '접기' : '전체 보기');
    }
    // 헤더 카운트도 갱신
    if (typeof window.updateRecordCounts === 'function') window.updateRecordCounts();
}

// 날짜 표기는 앱 전체가 공용 dateKo 하나 (utils/date.js) — 여기만 '8.21 (금)'이었다.
const formatRecentDate = (v) => dateKo(v, { weekday: true });

function toggleJournalRecent() {
    journalRecentExpanded = !journalRecentExpanded;
    renderJournalRecent();
}

// 업무일지 본문 줄 앞에 "- " 붙이기 (입력 화면 하이픈 오버레이와 표시 일치 — record.js 와 한 쌍).
// 빈 줄은 유지, 이미 글머리 기호(- — – • ·)로 시작하면 중복 방지로 그대로 둠.
function addLogHyphen(line) {
    const t = line.trim();
    if (t === '') return line;
    if (/^[-—–•·]/.test(t)) return line;
    return '- ' + line;
}

function renderLogsFiltered() {
    renderJournalRecent();
    const workContainer = document.getElementById('logWorkContainer');
    const complaintContainer = document.getElementById('logComplaintContainer');
    const select = document.getElementById('logSelect');
    if (!workContainer) return;

    const searchText = (document.getElementById('logSearchInput')?.value || '').toLowerCase().trim();
    const onlyPending = document.getElementById('onlyPendingComplaints')?.checked || false;

    // 검색어가 있으면 지난 1년 타임라인을 목록 위에 얹는다. 글자마다 1년치를 받지 않도록 디바운스.
    clearTimeout(tlTimer);
    tlTimer = setTimeout(renderTimeline, 350);

    workContainer.innerHTML = '';
    if (complaintContainer) complaintContainer.innerHTML = '';
    if (select) select.innerHTML = '<option value="">-- 일지 선택 --</option>';

    const filtered = state.logsData.filter(data => {
        if (!data.content || data.content.trim() === '') return false;
        if (searchText) {
            const inContent = data.content.toLowerCase().includes(searchText);
            const inTags = (data.tags || []).some(t => t.toLowerCase().includes(searchText));
            if (!inContent && !inTags) return false;
        }
        if (state.logTagFilter.length > 0) {
            const dataTags = data.tags || [];
            const hasAny = state.logTagFilter.some(t => dataTags.includes(t));
            if (!hasAny) return false;
        }
        return true;
    });

    if (filtered.length === 0) {
        workContainer.innerHTML = html`<div style="color:var(--text-sub); text-align:center; padding:30px;">조건에 맞는 업무일지가 없습니다.</div>`;
    } else {
        const cards = filtered.map(data => {
            const photoHtml = (data.workPhotos || data.photos || []).map(p =>
                html`<img src="${p}" style="width:90px; height:90px; object-fit:cover; margin-right:8px; border-radius: var(--ds-radius-card); cursor:pointer; border:1px solid var(--border);" data-action="openImageViewer">`
            );

            const tagHtml = ''; // 태그 숨김 — 실사용자 미사용 (renderTagChipsReadonly(data.tags) 복원하면 재노출)

            // 줄마다 한 행으로 그리고 아래에 '시각 · 분류'를 붙인다.
            //   ★예전엔 content 를 nl2br 로 통째로 찍었다. 그러면 "이 줄을 언제 적었나 / 어떤
            //     종류인가"를 볼 데가 없다 — 그 둘은 today.js 가 meta 에 줄별로 남겨 두고 있었는데
            //     화면이 안 쓰고 있었다.
            //   ★옛 기록에는 at(시각)이 없다(뒤늦게 붙인 필드). 없으면 분류만, 둘 다 없으면
            //     메타 줄을 아예 안 그린다 — 빈 회색 줄이 남으면 그게 더 지저분하다.
            //   매칭은 검색(renderTimeline)과 같은 기준 — 손으로 쓴 줄머리 기호를 떼고 비교한다.
            const lineMeta = Array.isArray(data.meta) ? data.meta : [];
            const subOf = (key) => {
                const m = lineMeta.find((x) => x && x.line === key);
                return m ? [m.at, lineFacility(m.cat || '', `${key} ${m.loc || ''}`)].filter(Boolean).join(' · ') : '';
            };
            const rows = (data.content || '').split('\n')
                .map((s) => s.trim()).filter(Boolean)
                .map((raw) => {
                    const key = raw.replace(/^[-—–•·]\s*/, '');
                    const sub = subOf(key);
                    return html`<div class="moa-row">
                        <div class="moa-row-t">${addLogHyphen(key)}</div>
                        ${sub ? html`<div class="moa-row-m">${sub}</div>` : ''}
                    </div>`;
                });
            const MAX_LINES = 4;
            let contentHtml;
            if (rows.length > MAX_LINES) {
                contentHtml = html`<div class="moa-rows">
                    ${rows.slice(0, MAX_LINES)}
                    <div id="logMore_${data.id}" style="display:none">${rows.slice(MAX_LINES)}</div>
                    <button class="log-expand-btn" data-action="toggleLogMore" data-id="${data.id}">더 보기 ▾</button>
                </div>`;
            } else {
                contentHtml = html`<div class="moa-rows">${rows}</div>`;
            }

            return html`<div class="log-item" data-logdate="${data.date}">
                <button class="btn-small btn-modify" data-action="editLogFromList" data-date="${data.date}">수정</button>
                <button class="btn-small btn-delete" data-action="deleteLogEntry" data-id="${data.id}">삭제</button>
                <div class="log-date-row"><span class="log-date">${dateKo(data.date, { weekday: true })}</span></div>
                ${contentHtml}
                ${photoHtml.length ? html`<div class="photo-preview">${photoHtml}</div>` : ''}
                ${tagHtml ? html`<div style="margin-top:10px;">${html.raw(tagHtml)}</div>` : ''}
            </div>`;
        });
        workContainer.innerHTML = html`${cards}`;

        if (select) {
            const opts = filtered
                .filter(data => data.content)
                .map(data => html`<option value="${data.id}">${data.date} - ${data.content.substring(0,30)}...</option>`);
            // 기존 "-- 일지 선택 --" 유지
            select.innerHTML = html`<option value="">-- 일지 선택 --</option>${opts}`;
        }
    }

    // 민원 필터 (같은 월 기준)
    if (complaintContainer) {
        const month = document.getElementById('searchMonth')?.value;

        const matchFilter = (date, text, tags, status) => {
            if (month && date && !date.startsWith(month)) return false;
            if (onlyPending && status === '완료') return false;
            if (searchText) {
                const inText = (text || '').toLowerCase().includes(searchText);
                const inTags = (tags || []).some(t => t.toLowerCase().includes(searchText));
                if (!inText && !inTags) return false;
            }
            if (state.logTagFilter.length > 0) {
                if (!state.logTagFilter.some(t => (tags || []).includes(t))) return false;
            }
            return true;
        };

        const cards = [];

        state.logsData.forEach(l => {
            if (!l.complaint || l.complaint.trim() === '') return;
            const items = splitComplaintContent(l.complaint);
            const finalItems = items.length > 0 ? items : [l.complaint.trim()];
            const resolvedIdx = Array.isArray(l.legacyResolvedIdx) ? l.legacyResolvedIdx : [];
            const subItems = finalItems.map((text, idx) => {
                const done = resolvedIdx.includes(idx) || (finalItems.length === 1 && l.isResolved === true);
                return { text, idx, done };
            });
            const allDone = subItems.every(s => s.done);
            const anyMatch = subItems.some(s => matchFilter(l.date, s.text, [], s.done ? '완료' : '처리중'));
            if (!anyMatch) return;
            cards.push({ date: l.date, _legacy: true, _realId: l.id, status: allDone ? '완료' : '처리중', subItems, tags: [] });
        });

        (state.complaintsData || []).forEach(c => {
            const raw = c.content || c.title || '';
            const parts = splitComplaintContent(raw);
            const finalParts = parts.length > 0 ? parts : [raw.trim()];
            const subResolved = Array.isArray(c.subResolvedIdx) ? c.subResolvedIdx : [];
            const parentDone = c.status === '완료';
            const subItems = finalParts.map((text, idx) => {
                let done;
                if (finalParts.length === 1) done = parentDone;
                else done = subResolved.length > 0 ? subResolved.includes(idx) : parentDone;
                return { text, idx, done };
            });
            const subjectText = `${c.subjectMain || ''} ${c.subjectSub || ''}`.trim();
            const anyMatch = subItems.some(s => matchFilter(c.date, (s.text || '') + ' ' + subjectText, c.tags || [], s.done ? '완료' : '처리중'));
            if (!anyMatch) return;
            cards.push({
                date: c.date, _legacy: false, _id: c.id,
                status: subItems.every(s => s.done) ? '완료' : '처리중',
                subItems, _multiSub: finalParts.length > 1,
                tags: c.tags || [], memo: c.memo,
                subjectType: c.subjectType,
                subjectMain: c.subjectMain,
                subjectSub: c.subjectSub,
                photos: Array.isArray(c.photos) ? c.photos : []
            });
        });

        cards.sort((a, b) => (b.date || '').localeCompare(a.date || ''));

        // 요약 통계 업데이트
        const totalComplaints = cards.length;
        const doneComplaints = cards.filter(c => c.status === '완료').length;
        const pendingComplaints = totalComplaints - doneComplaints;
        const moaLogCount = document.getElementById('moaLogCount');
        const moaComplaintTotal = document.getElementById('moaComplaintTotal');
        const moaComplaintDetail = document.getElementById('moaComplaintDetail');
        if (moaLogCount) moaLogCount.textContent = filtered.length;
        if (moaComplaintTotal) moaComplaintTotal.textContent = totalComplaints;
        if (moaComplaintDetail && totalComplaints > 0) {
            moaComplaintDetail.textContent = `완료 ${doneComplaints} / 진행중 ${pendingComplaints}`;
        } else if (moaComplaintDetail) {
            moaComplaintDetail.textContent = '';
        }
        // 11b 탭 분리 — 탭 라벨의 건수(네이버 카페 게시판 문법: 탭에 글 수)
        const tw = document.getElementById('moaTabWorkN');
        if (tw) tw.textContent = filtered.length;
        const tc = document.getElementById('moaTabCompN');
        if (tc) tc.textContent = totalComplaints;
        const tcs = document.getElementById('moaTabCompSub');
        if (tcs) tcs.textContent = pendingComplaints > 0 ? ` · 처리 중 ${pendingComplaints}` : '';

        if (cards.length === 0) {
            complaintContainer.innerHTML = html`<div style="color:var(--text-sub); text-align:center; padding:24px; font-size:14px;">해당 월의 민원이 없습니다.</div>`;
        } else {
            complaintContainer.innerHTML = html`${cards.map(card => renderComplaintCard(card))}`;
        }
        moaV2Data = { logs: filtered, comps: cards };
        renderMoaV2();
    }
}

// ui-v2 타임라인(모바일 안 1 + PC-1) — 날짜 축 타임라인 + PC 우측 요약 패널.
//   기존 #logWorkContainer / #logComplaintContainer 와 같은 데이터(filtered·cards)를 쓴다.
//   비-v2 파일럿 현장은 CSS(.v2d)로 #moaV2 가 숨겨져 기존 화면이 0픽셀 그대로 유지된다.
let moaV2Data = { logs: [], comps: [] };
let moaV2Kind = 'all';
let moaRepeatChips = [];
const REPEAT_SVG = '<svg class="v2-tl-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg>';

function syncTimelineHeading() {
    if (!document.body.classList.contains('ui-v2')) return;
    const site = (getAptName() || document.getElementById('sbLogoSub')?.textContent || '').trim();
    const title = site ? `${site} 타임라인` : '타임라인';
    const h1 = document.getElementById('moaV2Title');
    if (h1 && h1.textContent !== title) h1.textContent = title;
    if (document.getElementById('tab3')?.classList.contains('active')) {
        const lbl = document.getElementById('topbarLabel');
        if (lbl && lbl.textContent !== title) lbl.textContent = title;
    }
    document.querySelectorAll('#tab2 .hub-tab[data-tab="tab3"], #tabMaint .hub-tab[data-tab="tab3"], #tab3 > .hub-tabs .hub-tab.on')
        .forEach(t => { if (t.textContent !== '타임라인') t.textContent = '타임라인'; });
}

function parseTlDay(dateStr, todayStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
    if (!m) return { num: '—', wk: '날짜 없음', shortDate: '', isToday: false };
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const wks = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
    const isToday = dateStr === todayStr;
    return {
        num: String(Number(m[3])),
        wk: wks[d.getDay()] || '',
        shortDate: `${Number(m[2])}/${Number(m[3])}`,
        isToday,
    };
}

function elapsedDaysLabel(dateStr, todayStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return '';
    const diff = Math.floor((new Date(todayStr + 'T00:00:00') - new Date(dateStr + 'T00:00:00')) / 86400000);
    if (!Number.isFinite(diff) || diff <= 0) return '오늘';
    return `${diff}일째`;
}

function findRepeatMatch(subj, text) {
    if (!moaRepeatChips.length) return null;
    const hay = `${subj || ''} ${text || ''}`.toLowerCase();
    return moaRepeatChips.find(c => c && c.key && hay.includes(String(c.key).toLowerCase())) || null;
}

function setMoaV2Kind(el) { moaV2Kind = el.dataset.kind || 'all'; renderMoaV2(); }

function renderMoaV2() {
    syncTimelineHeading();
    const box = document.getElementById('moaV2');
    const seg = document.getElementById('moaV2Seg');
    if (!box) return;
    if (!box.dataset.jumpBound) {
        box.dataset.jumpBound = '1';
        box.addEventListener('click', (e) => {
            const btn = e.target.closest('.v2-tl-jump[data-jump-date]');
            if (!btn) return;
            const dateStr = btn.dataset.jumpDate;
            if (!dateStr) return;
            if (moaV2Kind === 'log') { moaV2Kind = 'all'; renderMoaV2(); }
            const target = box.querySelector(`.v2-tl-day[data-logdate="${CSS.escape(dateStr)}"]`);
            if (target) {
                target.scrollIntoView({ behavior: 'smooth', block: 'center' });
                target.classList.add('log-item-flash');
                setTimeout(() => target.classList.remove('log-item-flash'), 1600);
            }
        });
    }

    const { logs, comps } = moaV2Data;
    const totalCount = logs.length + comps.length;
    if (seg) {
        const segItems = [['all', `전체 ${totalCount}`], ['log', `업무 ${logs.length}`], ['comp', `민원 ${comps.length}`]];
        seg.innerHTML = html`${segItems.map(([k, label]) =>
            html`<button type="button" data-action="setMoaV2Kind" data-kind="${k}" class="${moaV2Kind === k ? 'on' : ''}" aria-pressed="${moaV2Kind === k}">${label}</button>`)}`;
    }

    const todayStr = getTodayStr();
    const byDate = new Map();
    const ensureDay = (dateKey) => {
        const k = dateKey || '';
        if (!byDate.has(k)) byDate.set(k, { date: k, logs: [], comps: [] });
        return byDate.get(k);
    };
    if (moaV2Kind !== 'comp') logs.forEach(d => ensureDay(d.date).logs.push(d));
    if (moaV2Kind !== 'log') comps.forEach(c => ensureDay(c.date).comps.push(c));
    const days = [...byDate.values()].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    const dayBlocks = days.map(g => {
        const dp = parseTlDay(g.date, todayStr);
        const compNodes = g.comps.map(c => {
            const isPending = c.status !== '완료';
            const subj = `${c.subjectMain || ''} ${c.subjectSub || ''}`.trim();
            const firstText = c.subItems[0]?.text || '';
            const rep = findRepeatMatch(subj, firstText);
            const subLines = c.subItems.map(s => html`<div class="v2-tl-cline${isPending && c._multiSub && s.done ? ' is-done' : ''}">${s.text}</div>`);
            const cPhotos = (c.photos || []).map(p => html`<img src="${p}" alt="현장 사진" data-action="openImageViewer">`);
            const acts = c._legacy
                ? html`<button type="button" data-action="migrateOneWorkLog" data-id="${c._realId}">이관</button>`
                : html`<button type="button" data-action="editComplaint" data-id="${c._id}">수정</button><span class="v2-tl-dotsep">·</span><button type="button" data-action="deleteComplaint" data-id="${c._id}">삭제</button>`;
            return html`<div class="v2-tl-cbox${isPending ? ' is-hot' : ''}">
                <div class="v2-tl-ctop">
                    <div class="v2-tl-ctop-l">
                        <span class="v2-tl-clab">민원${subj ? ` · ${subj}` : ''}</span>
                        ${rep ? html`<button type="button" class="v2-tl-rtag" data-action="searchTimeline" data-q="${rep.key}">${html.raw(REPEAT_SVG)}${rep.hits}회</button>` : ''}
                    </div>
                    <div class="v2-tl-ctop-r">
                        <span class="v2-tl-acts">${acts}</span>
                        <span class="v2-tl-st ${isPending ? 'is-now' : 'is-done'}">${isPending ? '진행중' : '완료'}</span>
                    </div>
                </div>
                <div class="v2-tl-cbody">${subLines}</div>
                ${c.memo ? html`<div class="v2-tl-cmemo">${c.memo}</div>` : ''}
                ${cPhotos.length ? html`<div class="v2-tl-thumbs">${cPhotos}</div>` : ''}
                <div class="v2-tl-macts">${acts}</div>
            </div>`;
        });

        const logNodes = g.logs.map(d => {
            const lineMeta = Array.isArray(d.meta) ? d.meta : [];
            const catOf = (key) => {
                const m = lineMeta.find((x) => x && x.line === key);
                return (m && m.cat) ? lineFacility(m.cat, `${key} ${m.loc || ''}`) : '';
            };
            const rows = (d.content || '').split('\n')
                .map((s) => s.trim()).filter(Boolean)
                .map((raw) => {
                    const key = raw.replace(/^[-—–•·]\s*/, '');
                    const cat = catOf(key);
                    return html`<div class="v2-tl-wrow">
                        <span class="v2-tl-wdot" aria-hidden="true"></span>
                        <div class="v2-tl-wtxt">${key}${cat ? html`<span class="v2-tl-cat">${cat}</span>` : ''}</div>
                    </div>`;
                });
            const MAX_LINES = 4;
            const listPart = rows.length > MAX_LINES
                ? html`${rows.slice(0, MAX_LINES)}<div id="logMore_v2_${d.id}" style="display:none">${rows.slice(MAX_LINES)}</div><button type="button" class="log-expand-btn v2-tl-more" data-action="toggleLogMore" data-id="v2_${d.id}">더 보기 ▾</button>`
                : rows;
            const wPhotos = (d.workPhotos || d.photos || []).map(p => html`<img src="${p}" alt="현장 사진" data-action="openImageViewer">`);
            const acts = html`<button type="button" data-action="editLogFromList" data-date="${d.date}">수정</button><span class="v2-tl-dotsep">·</span><button type="button" data-action="deleteLogEntry" data-id="${d.id}">삭제</button>`;
            return html`<div class="v2-tl-wgroup">
                <div class="v2-tl-wacts">${acts}</div>
                <div class="v2-tl-wlist">${listPart}</div>
                ${wPhotos.length ? html`<div class="v2-tl-thumbs">${wPhotos}</div>` : ''}
                <div class="v2-tl-macts">${acts}</div>
            </div>`;
        });

        return html`<div class="v2-tl-day${dp.isToday ? ' is-today' : ''}" data-logdate="${g.date}">
            <div class="v2-tl-dcol">
                <div class="v2-tl-dnum">${dp.num}</div>
                <div class="v2-tl-dwk">${dp.isToday ? '오늘' : dp.wk}</div>
            </div>
            <div class="v2-tl-items">${compNodes}${logNodes}</div>
        </div>`;
    });

    // PC 우측 요약 패널 (12월 현황 · 처리 중 민원 · 반복 이력)
    const monthVal = document.getElementById('searchMonth')?.value || '';
    const monthNum = /^\d{4}-(\d{2})$/.test(monthVal) ? Number(monthVal.slice(5, 7)) : null;
    const pendingComps = comps.filter(c => c.status !== '완료');
    const pendingRows = pendingComps.slice(0, 8).map(c => {
        const subj = `${c.subjectMain || ''} ${c.subjectSub || ''}`.trim();
        const firstText = c.subItems[0]?.text || '';
        const showSubj = subj && !firstText.startsWith(subj);
        const dp = parseTlDay(c.date, todayStr);
        const elap = elapsedDaysLabel(c.date, todayStr);
        return html`<button type="button" class="v2-tl-srow v2-tl-jump" data-jump-date="${c.date}">
            <div class="v2-tl-srow-l">
                <div class="v2-tl-srow-t">${showSubj ? html`<b>${subj}</b> ` : ''}${firstText}</div>
                <div class="v2-tl-srow-s">${dp.shortDate ? `${dp.shortDate} 접수` : '접수'}${c.memo ? ` · ${c.memo}` : ''}</div>
            </div>
            ${elap ? html`<span class="v2-tl-st is-now">${elap}</span>` : ''}
        </button>`;
    });
    const repRows = moaRepeatChips.map(c => {
        const label = c.kind === 'vendor' && !c.key.endsWith('업체') ? `${c.key} 업체` : c.key;
        return html`<button type="button" class="v2-tl-srep" data-action="searchTimeline" data-q="${c.key}">
            <b>${label}</b><span>${c.hits}회 · ${c.months}달</span>
        </button>`;
    });

    const feedContent = days.length
        ? html`<div class="v2-tl-feed">${dayBlocks}</div>`
        : html`<div class="v2-moa-empty">조건에 맞는 기록이 없습니다.</div>`;

    box.innerHTML = html`<div class="v2-tl-layout">
        <div class="v2-tl-main">${feedContent}</div>
        <aside class="v2-tl-side" aria-label="이달 타임라인 요약">
            <div class="v2-tl-sbox">
                <h3>${monthNum ? `${monthNum}월 현황` : '이달 현황'}</h3>
                <div class="v2-tl-nums">
                    <div><b>${logs.length}</b><span>업무일지</span></div>
                    <div><b>${comps.length}</b><span>민원</span></div>
                    <div class="${pendingComps.length ? 'is-hot' : ''}"><b>${pendingComps.length}</b><span>처리 중</span></div>
                </div>
            </div>
            <div class="v2-tl-sbox">
                <h3>처리 중 민원</h3>
                ${pendingRows.length ? html`<div class="v2-tl-slist">${pendingRows}</div>` : html`<div class="v2-tl-sempty">처리 중인 민원이 없습니다.</div>`}
            </div>
            ${repRows.length ? html`<div class="v2-tl-sbox">
                <h3>${html.raw(REPEAT_SVG)}반복 이력</h3>
                <div class="v2-tl-slist">${repRows}</div>
            </div>` : ''}
        </aside>
    </div>`;
}

function toggleLogMore(id, btn) {
    const el = document.getElementById('logMore_' + id);
    if (!el) return;
    const hidden = el.style.display === 'none';
    // ★'inline' 로 두면 안 된다 — 접히는 대상이 <span>+<br> 에서 줄별 <div> 묶음으로 바뀌었다.
    //   빈 문자열이면 CSS 기본값(block)으로 돌아간다.
    el.style.display = hidden ? '' : 'none';
    btn.textContent = hidden ? '접기 ▴' : '더 보기 ▾';
}

// 최근 업무일지 행 클릭 → 모아보기(tab3)의 그 날짜 카드로 이동
function viewLogInMoa(dateStr) {
    if (!dateStr) return;
    const monthInput = document.getElementById('searchMonth');
    const month = dateStr.slice(0, 7);
    const needReload = monthInput && monthInput.value !== month;
    if (monthInput) monthInput.value = month;
    // 모아보기 서브탭이 '민원'에 가 있어도 업무 기록 패널이 보이게
    document.querySelectorAll('#moaTabs .hub-tab').forEach(t => t.classList.toggle('on', t.dataset.mode === 'work'));
    const w = document.getElementById('moaPaneWork'); if (w) w.style.display = '';
    const c = document.getElementById('moaPaneComp'); if (c) c.style.display = 'none';
    changeTab('tab3');
    if (needReload) { updateMonthLabel(); loadLogs(); }
    // 구독 렌더가 비동기라 카드가 생길 때까지 짧게 재시도 후 스크롤 + 잠깐 강조
    let tries = 0;
    const seek = () => {
        const isV2 = document.body.classList.contains('ui-v2');
        const el = (isV2 && document.querySelector(`#moaV2 .v2-tl-day[data-logdate="${dateStr}"]`))
            || document.querySelector(`#logWorkContainer .log-item[data-logdate="${dateStr}"]`);
        if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            el.classList.add('log-item-flash');
            setTimeout(() => el.classList.remove('log-item-flash'), 1800);
            return;
        }
        if (++tries < 20) setTimeout(seek, 250); // ponytail: 최대 5초 — 그 안에 못 찾으면 조용히 포기(목록 상단이 보임)
    };
    seek();
}

function shiftMonth(delta) {
    const input = document.getElementById('searchMonth');
    if (!input || !input.value) return;
    const [y, m] = input.value.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    input.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    updateMonthLabel();
    loadLogs();
}

function updateMonthLabel() {
    const input = document.getElementById('searchMonth');
    const label = document.getElementById('monthNavLabel');
    if (!input || !label || !input.value) return;
    const [y, m] = input.value.split('-').map(Number);
    label.textContent = `${y}년 ${m}월`;
}

function onMonthInputChange() {
    updateMonthLabel();
    loadLogs();
}

// ── 단일 사건 타임라인 ────────────────────────────────────────────
// "506호" 한 단어만 치면 지난 1년치에서 그 말이 든 '줄'만 뽑아 시간순으로 세운다.
// 관리단 회의·임대인 보고용 소명 자료 — 요약하지 않고 원문 줄 그대로 둔다(요약하면 증거가 아니게 된다).
// 아래 월별 목록은 손대지 않는다 — 검색어를 지우면 화면이 원래대로 돌아온다.

// 매일 반복되는 정형구("건물 시설물 점검") — 날마다 한 줄씩 쌓여
// "점검"·"건물"로 검색하면 화면이 이걸로 덮인다. 단 "…점검시 펌프 압력 저하 확인"처럼
// 뒤에 실질 내용이 붙은 줄은 사건 기록이므로 남긴다 — 정형구를 뺀 나머지 길이로 가른다.
const TL_ROUTINE = /(건물\s*내?\s*)?시설물\s*점검/;
const isRoutineOnly = (line) => TL_ROUTINE.test(line)
    && line.replace(TL_ROUTINE, '').replace(/[^가-힣A-Za-z0-9]/g, '').length < 6;
// ponytail: 1년치를 통째로 받아 클라이언트에서 문자열 검색. 건물 1개 = 1년 400문서 수준이라
//   인덱스·전문검색 불필요. 상한: 수천 건 넘어가면 느려짐 → 그때 줄 단위 색인 컬렉션으로 승격.
let tlCache = null;   // {from, logs, comps} — 글자 칠 때마다 재조회 방지. loadLogs()에서 무효화
let tlTimer = null;

function tlFromDate() {
    const d = new Date(getTodayStr() + 'T00:00:00');
    d.setFullYear(d.getFullYear() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function ensureTlCache() {
    const from = tlFromDate();
    if (!tlCache || tlCache.from !== from) {
        const [l, c] = await Promise.all([
            aptCol('workLogs').where('date', '>=', from).get(),
            aptCol('complaints').where('date', '>=', from).get(),
        ]);
        tlCache = { from, logs: l.docs.map(d => d.data()), comps: c.docs.map(d => d.data()) };
    }
    return tlCache;
}

async function timelineRows(q) {
    await ensureTlCache();
    // 공백은 AND — "옥상 누수"가 "옥상누수 재발생"·"옥상 피렛침 누수"를 다 잡아야 한다.
    // 통짜 부분일치면 셋 중 하나만 걸려서 반복 이력이 반토막 난다(실데이터 확인).
    const needles = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hitsAll = (hay) => { const h = hay.toLowerCase(); return needles.every(n => h.includes(n)); };
    const rows = [];
    tlCache.logs.forEach(d => {
        const meta = Array.isArray(d.meta) ? d.meta : [];
        (d.content || '').split('\n').forEach(raw => {
            // 손으로 쓴 일지는 줄머리에 "- "가 붙어 있다 — 민원 쪽(splitComplaintContent)과 모양을 맞춘다.
            // AI 저장분은 줄머리가 없어서 아래 meta 매칭에 영향 없음.
            const line = raw.trim().replace(/^[-—•·]\s*/, '');
            if (!line || isRoutineOnly(line)) return;
            const m = meta.find(x => x && x.line === line);
            const cat = (m && m.cat) ? lineFacility(m.cat, `${line} ${m.loc || ''}`) : '';
            // 줄 본문 + (있으면) AI가 남긴 위치·분류까지 훑는다 — meta가 없어도 본문만으로 동작
            if (hitsAll(`${line} ${m ? m.loc + ' ' + cat : ''}`)) {
                rows.push({ date: d.date || '', kind: '일지', line, cat });
            }
        });
    });
    tlCache.comps.forEach(c => {
        const raw = (c.content || c.title || '').trim();
        if (!raw) return;
        const push = line => rows.push({ date: c.date || '', kind: '민원', line, cat: c.category || '', status: c.status || '' });
        // 민원 한 건에 여러 항목이 뭉쳐 있는 실데이터가 많다("506호 …건 - 212호 …건").
        // 모아보기 카드와 같은 기준으로 쪼개 걸리는 항목만 — 안 그러면 무관한 호수가 딸려 나온다.
        const hits = splitComplaintContent(raw).filter(hitsAll);
        if (hits.length) { hits.forEach(push); return; }
        // 본문엔 없고 접수 주체·분류·태그에만 있는 경우(수동 접수분) — 그때만 통짜로 한 줄
        if (hitsAll(`${raw} ${subjText(c.subjectMain)} ${c.category || ''} ${(c.tags || []).join(' ')}`)) push(raw);
    });
    return rows.sort((a, b) => a.date.localeCompare(b.date));  // 오래된 순 = 소명하는 순서
}

// ══════════════════════════════════════════════════════════════════════
// P0-7 ① · 타임라인 읽기 경로 이전 (workLogs+complaints → records)
// ══════════════════════════════════════════════════════════════════════
// 위 timelineRows 는 **지우지 않는다.** 되돌리기가 renderTimeline 의 호출 한 줄이라
// 문제가 생기면 그 줄만 되돌리면 끝이다(P0-7 은 화면별 독립 롤백이 원칙).
//
// 두 컬렉션을 훑던 것을 하나로 줄인다. 같은 rows 를 만들어야 하므로 대응은 이렇다:
//   일지 줄  content 한 줄  → r.text        meta.cat → r.legacyCategory   meta.loc → r.loc
//   민원     content|title  → r.text        category → r.legacyCategory   subjectMain → r.loc
//                                           status   → r.status
//
// ★빠지는 것 하나: 민원 검색의 마지막 그물에 있던 tags. records 에는 태그가 없다.
//   태그가 붙은 민원이 없어 결과가 바뀌지 않는다(2026-08-27 실측).
//   태그를 실제로 쓰기 시작하면 records 에 얹고 여기 haystack 에 되넣을 것.
//
// 검증: node scripts/verify-read-switch.mjs — 15개 검색어의 rows 가 기준선과 같은지 본다.
let recCache = null;
async function ensureRecCache() {
    const from = tlFromDate();
    if (!recCache || recCache.from !== from) {
        const s = await aptCol('records').where('date', '>=', from).get();
        recCache = {
            from,
            // 닫힌 것(사람이 지움·분류돼 갈라짐)과 아직 정리 안 된 것은 뺀다 —
            // 전자는 화면에 없어야 하고, 후자는 '정리 안 된 기록' 목록이 따로 맡는다.
            rows: s.docs.map((d) => d.data()).filter((r) => !r.deletedAt && !r.supersededAt
                && r.kind != null && r.aiStatus !== 'pending' && r.aiStatus !== 'failed'),
        };
    }
    return recCache;
}

async function recordsTimelineRows(q) {
    await ensureRecCache();
    // 공백은 AND — 위 timelineRows 와 같은 규칙이어야 결과가 같다.
    const needles = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hitsAll = (hay) => { const h = hay.toLowerCase(); return needles.every((n) => h.includes(n)); };
    const rows = [];
    for (const r of recCache.rows) {
        const rawCat = r.legacyCategory || '';
        if (r.kind === '민원') {
            const rawText = String(r.text || '').trim();
            if (!rawText) continue;
            const cat = rawCat ? lineFacility(rawCat, `${rawText} ${subjText(r.loc)}`) : '';
            const push = (line) => rows.push({ date: r.date || '', kind: '민원', line, cat, status: r.status || '' });
            // 민원 한 건에 여러 항목이 뭉쳐 있는 실데이터가 많다 — 모아보기 카드와 같은 기준으로 쪼갠다.
            const hits = splitComplaintContent(rawText).filter(hitsAll);
            if (hits.length) { hits.forEach(push); continue; }
            // 본문엔 없고 접수 주체·분류에만 있는 경우(수동 접수분) — 그때만 통짜로 한 줄
            if (hitsAll(`${rawText} ${subjText(r.loc)} ${cat}`)) push(rawText);
            continue;
        }
        // 일지 — 줄머리는 저장 때 이미 벗겨져 있지만, 옛 손입력분을 위해 한 번 더 훑는다
        const line = String(r.text || '').trim().replace(/^[-—•·]\s*/, '');
        if (!line || isRoutineOnly(line)) continue;
        const cat = rawCat ? lineFacility(rawCat, `${line} ${r.loc || ''}`) : '';
        if (hitsAll(`${line} ${r.loc || ''} ${cat}`)) {
            rows.push({ date: r.date || '', kind: '일지', line, cat });
        }
    }
    return rows.sort((a, b) => a.date.localeCompare(b.date));  // 오래된 순 = 소명하는 순서
}

// ── 검색어 제안 칩 ────────────────────────────────
// 빈 검색창은 아무것도 알려주지 않는다 — 3개월 전 일은 기억나지 않는다.
// "많이"가 아니라 "여러 달에 걸쳐" 반복된 것만 띄운다: 재발이라야 공사·소명 근거가 된다.
// 축 셋 — 호실(누가 불편했나) · 부위(어디가 문제인가) · 업체(돈이 나갔거나 나갈 예정이다).
// 설비 점검 5종(승강기·소방·급배수·전기·냉난방) 중 급배수·냉난방·소방이 빠져 있어
// "냉난방 이상"류가 반복 카드에서 통째로 누락됐다. 설비명을 부위 어휘로 편입해 메운다.
const TL_PLACES = ['옥상', '지하', '주차장', '복도', '계단', '화장실', '기계실', '전기실', '보도블럭',
    '외벽', '저수조', '물탱크', '펌프', '승강기', '정화조', '휴게실', '옥탑', '창고', '배관',
    '급배수', '냉난방', '소방', '수전'];
// '이상'은 현장에서 가장 흔한 서술어인데 빠져 있었다. 단 "이상 없음"이 정반대 뜻이라
// 단순 includes로 넣으면 정상 기록이 고장 신호로 뒤집힌다 → hasIssue의 부정 가드와 한 쌍.
const TL_ISSUES = ['누수', '결로', '크랙', '균열', '파손', '고장', '막힘', '오작동', '정전',
    '소음', '악취', '침수', '빗물', '곰팡이', '에러', '누전', '이상'];
// "승강기 이상 없음"·"누수 이상무"를 신호로 오독하지 않게 증상어 바로 뒤의 부정을 본다.
// 한 줄에 여러 번 나오면 부정 아닌 출현이 하나라도 있어야 참("이상 없고 급배수 이상" → 참).
const TL_NEG = /^\s*(?:없|무|아님|아닙)/;
const hasIssue = (line, issue) => {
    for (let at = line.indexOf(issue); at >= 0; at = line.indexOf(issue, at + 1)) {
        if (!TL_NEG.test(line.slice(at + issue.length))) return true;
    }
    return false;
};
// 상호 앞부분만 뽑는다 — "하늘방수"/"하늘 방수" 표기가 갈려서 짧은 핵심어라야 둘 다 잡힌다.
// 뒤에 조사가 붙는 건 정상이므로 막지 않고("하늘방수와"), 다른 낱말이 되는 접미만 제외한다
// (전기실·소방서·전기차·소방법…). 띄어쓴 "지하 전기"는 접미 앞 공백 불허로 걸러진다.
const TL_VENDOR_SUF = '방수|소방|전기|설비|기계|승강기|통신|건설|산업';
const TL_VENDOR = new RegExp(`([가-힣]{2,6})(?:${TL_VENDOR_SUF})(?!실|서|차|법|료|점|기|물|관|국|청)|([가-힣]{2,5})\\s?업체`, 'g');
const TL_VENDOR_TAIL = new RegExp(`(?:${TL_VENDOR_SUF})$`);
const TL_MIN_HITS = 3, TL_MIN_MONTHS = 2;
// 민원 접수 주체가 "709"처럼 호수 숫자만 저장되는 경우가 있다('오늘 적기' AI 추출분 — location 그대로 저장).
// 소장은 "709호"로 검색하므로 둘 다 훑는다. 안 그러면 그 민원이 타임라인에서 통째로 빠지고 호수 칩도 안 생긴다.
// 읽는 쪽에서 흡수하는 이유: 이미 저장된 문서까지 같이 살아난다(저장 쪽만 고치면 앞으로 것만).
const subjText = (s) => { const t = String(s || '').trim(); return /^\d{1,4}$/.test(t) ? `${t} ${t}호` : t; };

async function timelineChips() {
    if (!tlCache) return [];
    const src = [];
    tlCache.logs.forEach(d => (d.content || '').split('\n').forEach(raw => {
        const line = raw.trim().replace(/^[-—•·]\s*/, '');
        if (line && !isRoutineOnly(line)) src.push({ mon: (d.date || '').slice(0, 7), line });
    }));
    tlCache.comps.forEach(c => {
        const line = `${c.content || c.title || ''} ${subjText(c.subjectMain)}`.trim();
        if (line) src.push({ mon: (c.date || '').slice(0, 7), line });
    });

    const bag = new Map();
    const add = (key, kind, mon) => {
        const e = bag.get(key) || { key, kind, hits: 0, months: new Set() };
        e.hits++; e.months.add(mon); bag.set(key, e);
    };
    for (const { mon, line } of src) {
        new Set(line.match(/\d{3,4}호/g) || []).forEach(h => add(h, 'ho', mon));
        for (const p of TL_PLACES) {
            if (!line.includes(p)) continue;
            for (const i of TL_ISSUES) if (hasIssue(line, i)) add(`${p} ${i}`, 'part', mon);
        }
        TL_VENDOR.lastIndex = 0;
        const seen = new Set();
        let m;
        while ((m = TL_VENDOR.exec(line))) {
            // "하늘방수업체"는 두 규칙에 다 걸린다 — 꼬리를 떼어 "하늘" 한 칩으로 합친다.
            // 단 이름 전체가 꼬리인 경우("승강기업체")는 떼면 빈 문자열이라 원본을 쓴다.
            const raw = m[1] || m[2] || '';
            const cut = raw.replace(TL_VENDOR_TAIL, '');
            const v = cut.length >= 2 ? cut : raw;
            if (v.length >= 2 && !seen.has(v)) { seen.add(v); add(v, 'vendor', mon); }
        }
    }
    // 축별 상한 — 안 두면 호실·업체가 여섯 칸을 다 먹고 "옥상 누수" 같은 부위 축이 밀려난다.
    // 부위 축이 곧 공사 근거라 한 자리는 남겨 둔다.
    const CAP = { ho: 3, part: 2, vendor: 2 };
    const left = { ...CAP };
    // 부위 축은 한 부위당 한 칩만. '이상'을 증상 어휘에 넣은 뒤로 "펌프 에러"와 "펌프 이상"이
    // 같은 사건에서 나란히 생기는데, 그 둘이 두 칸을 다 먹으면 "옥상 누수" 같은 다른 부위가
    // 밀려난다(위 CAP 주석의 의도가 깨짐). 점수가 높은 쪽만 남긴다 — 정렬 후라 먼저 온 것이 강한 쪽.
    const seenPlace = new Set();
    const picked = [...bag.values()]
        .filter(e => e.hits >= TL_MIN_HITS && e.months.size >= TL_MIN_MONTHS)
        .map(e => ({ key: e.key, kind: e.kind, hits: e.hits, months: e.months.size }))
        .sort((a, b) => (b.months * 10 + b.hits) - (a.months * 10 + a.hits))
        .filter(e => {
            if (e.kind === 'part') {
                const place = e.key.split(' ')[0];
                if (seenPlace.has(place)) return false;   // 칸을 소모하지 않고 건너뛴다
                seenPlace.add(place);
            }
            return left[e.kind]-- > 0;
        })
        .slice(0, 6);

    // 위 숫자는 후보를 고르려고 정규식·사전으로 센 것이라 실제 검색(공백 AND)과 어긋난다
    // ("하늘" 11 vs 12). 증거로 쓰는 숫자라 눌렀을 때 나오는 줄 수와 같아야 해서 같은 함수로 다시 센다.
    // 후보 6개뿐이라 비용은 캐시 위 스캔 6회.
    const exact = await Promise.all(picked.map(async e => {
        const rows = await timelineRows(e.key);
        if (!rows.length) return null;
        return { ...e, hits: rows.length, months: new Set(rows.map(r => r.date.slice(0, 7))).size };
    }));
    return exact.filter(Boolean).sort((a, b) => (b.months * 10 + b.hits) - (a.months * 10 + a.hits));
}

async function renderTimelineChips(box) {
    state.timeline = null;
    try { await ensureTlCache(); } catch (e) { moaRepeatChips = []; box.innerHTML = ''; renderMoaV2(); return; }   // 조용히 접기 — 아래 목록은 멀쩡하다
    if ((document.getElementById('logSearchInput')?.value || '').trim().length >= 2) return;
    const chips = await timelineChips();
    moaRepeatChips = chips;
    renderMoaV2();
    if (!chips.length) { box.innerHTML = ''; return; }   // 기록이 얕은 신규 건물은 아예 안 띄운다
    box.innerHTML = html`<div class="tl-chips">
        ${chips.map(c => html`<button type="button" class="tl-chip ${c.kind}" data-action="searchTimeline" data-q="${c.key}" title="여러 달에 걸쳐 반복된 기록 보기">
            ${html.raw(REPEAT_SVG)}<b>${c.kind === 'vendor' && !c.key.endsWith('업체') ? c.key + ' 업체' : c.key}</b><em>${c.hits}회·${c.months}달</em></button>`)}
    </div>`;
}

// 칩 클릭 → 그 말을 검색창에 넣고 타임라인으로 (직접 타는 것과 같은 경로)
function searchTimeline(q) {
    const i = document.getElementById('logSearchInput');
    if (!i) return;
    i.value = q;
    i.dispatchEvent(new Event('input', { bubbles: true }));
}

// '오늘' 화면 카드용 — 모아보기까지 안 들어가도 반복 이력이 눈앞에 오게.
// 순환 import 회피: today.js를 부르지 않고 state에 담아만 두면 renderTodayFeed가 읽는다
// (worklog → today 단방향은 이미 있고, 역방향을 만들면 순환이 된다).
export async function refreshRepeatHints() {
    try { await ensureTlCache(); } catch (e) { return; }   // 조용히 — 오늘 화면의 다른 카드는 멀쩡하다
    state.repeatHints = (await timelineChips()).slice(0, 2);       // 알림이 이미 많다 — 두 건까지만
    renderTodayFeed();
}

// 그 카드 클릭 → 모아보기로 옮겨 가 그 말로 검색 (viewLogInMoa와 같은 패널 정리 절차)
function openRepeatTimeline(q) {
    document.querySelectorAll('#moaTabs .hub-tab').forEach(t => t.classList.toggle('on', t.dataset.mode === 'work'));
    const w = document.getElementById('moaPaneWork'); if (w) w.style.display = '';
    const c = document.getElementById('moaPaneComp'); if (c) c.style.display = 'none';
    changeTab('tab3', document.querySelector('.sb6-item[data-tab="tab2"]'));
    searchTimeline(q);
}

async function renderTimeline() {
    const box = document.getElementById('moaTimeline');
    if (!box) return;
    const q = (document.getElementById('logSearchInput')?.value || '').trim();
    const stale = () => (document.getElementById('logSearchInput')?.value || '').trim() !== q;
    if (q.length < 2) { await renderTimelineChips(box); return; }

    box.innerHTML = html`<div class="tl-card tl-msg">"${q}" — 지난 1년 기록을 찾는 중…</div>`;
    let rows;
    try {
        // ★P0-7 ① 되돌리기 = 이 한 줄을 timelineRows(q) 로. 위 함수는 그대로 살아 있다.
        rows = await recordsTimelineRows(q);
    } catch (e) {
        console.error('타임라인 조회 실패:', e);   // 아래 월별 목록은 그대로 쓸 수 있으므로 alert 안 띄움
        if (!stale()) box.innerHTML = html`<div class="tl-card tl-msg">지난 1년 기록을 불러오지 못했어요. 아래 이 달 목록은 그대로 보실 수 있어요.</div>`;
        return;
    }
    if (stale()) return;   // 그 사이 더 입력했으면 옛 결과로 덮지 않는다
    if (!rows.length) {
        // "시설물 점검"처럼 정형구에 걸리는 검색어는 이 카드가 일부러 뺀 것 — "없어요"라고만
        // 하면 일지에 멀쩡히 있는 줄이 없는 게 되어 면책 도구가 거짓말을 하게 된다.
        box.innerHTML = TL_ROUTINE.test(q)
            ? html`<div class="tl-card tl-msg">매일 반복되는 "건물 시설물 점검" 줄은 이 카드에서 빼고 있어요.<br>아래 이 달 목록에는 그대로 있어요.</div>`
            : html`<div class="tl-card tl-msg">지난 1년 기록에 "${q}"은(는) 없어요.</div>`;
        state.timeline = null;
        return;
    }

    const span = rows.length > 1 ? `${rows[0].date} ~ ${rows[rows.length - 1].date}` : rows[0].date;
    const nComp = rows.filter(r => r.kind === '민원').length;
    const months = new Set(rows.map(r => r.date.slice(0, 7))).size;
    state.timeline = { q, rows, span, months, nComp };   // 인쇄용 — "몇 달에 걸쳐"가 이 자료의 논거라 종이에도 실어야 한다

    // 세로 레일 + 월 묶음. 표로 늘어놓으면 "몇 달에 걸쳐 반복됐다"가 안 읽힌다 — 그게 이 화면의 전부다.
    let lastMon = '', lastYear = '';
    const items = rows.map(r => {
        const [y, m, d] = r.date.split('-');
        const head = (`${y}-${m}` !== lastMon)
            ? html`<div class="tl-mon">${y !== lastYear ? `${y}년 ` : ''}${Number(m)}월</div>` : '';
        lastMon = `${y}-${m}`; lastYear = y;
        return html`${head}<div class="tl-row ${r.kind === '민원' ? 'comp' : ''}">
            <i class="tl-dot"></i>
            <span class="tl-d">${Number(d)}일</span>
            <span class="tl-l">${r.line}${r.kind === '민원' ? html`<em class="tl-tag">민원</em>` : ''}${r.cat ? html`<em class="tl-cat">${r.cat}</em>` : ''}</span>
        </div>`;
    });
    box.innerHTML = html`<div class="tl-card">
        <div class="tl-hd">
            <div>
                <div class="tl-q">"${q}" 관련 기록</div>
                <div class="tl-meta"><b>${rows.length}건</b>${months > 1 ? ` · ${months}개월에 걸쳐` : ''}${nComp ? ` · 민원 ${nComp}건` : ''} · ${span.replace(/-/g, '.')}</div>
            </div>
            <button type="button" class="tl-print" data-action="printTimeline">인쇄</button>
        </div>
        <div class="tl-rail">${items}</div>
    </div>`;
}

// 새 창 인쇄 — 앱 셸 안에서 window.print()를 부르면 백지로 나오는 케이스가 있어 표준일지와 같은 방식(S4)
function printTimeline() {
    const t = state.timeline;
    if (!t || !t.rows.length) return;
    const w = window.open('', '_blank');
    if (!w) { uiAlert('팝업이 차단되어 인쇄창을 열지 못했어요. 주소창 오른쪽의 팝업 차단을 풀어 주세요.'); return; }
    const trs = t.rows.map(r => html`<tr><td>${r.date}</td><td>${r.kind}</td><td>${r.line}${r.cat ? ' (' + r.cat + ')' : ''}</td></tr>`).join('');
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escHtml(t.q)} 관련 기록</title>
<style>@page{size:A4;margin:15mm}
body{font-family:'Malgun Gothic','맑은 고딕',sans-serif;margin:0;color:#000}
h1{font-size:15pt;margin:0 0 3px} .sub{font-size:9pt;color:#444;margin-bottom:10px}
table{width:100%;border-collapse:collapse;font-size:10pt}
th,td{border:1px solid #444;padding:4px 6px;vertical-align:top;line-height:1.45}
th{background:#eee;font-weight:700;border-bottom:2px solid #000}
td:first-child{width:78px;white-space:nowrap} td:nth-child(2){width:44px;text-align:center}</style>
</head><body><h1>${escHtml(t.q)} 관련 기록</h1>
<div class="sub">${escHtml(getAptName())} 관리사무소 · ${t.rows.length}건${t.months > 1 ? ` · ${t.months}개월에 걸쳐` : ''}${t.nComp ? ` (민원 ${t.nComp}건)` : ''} · ${escHtml(t.span)} · 출력일 ${getTodayStr()}</div>
<table><thead><tr><th>날짜</th><th>구분</th><th>내용</th></tr></thead>${trs}</table></body></html>`);
    w.document.close();
    let printed = false;
    const go = () => { if (printed) return; printed = true; w.focus(); w.print(); };
    w.onload = go;
    setTimeout(go, 500);   // onload가 안 오는 드문 케이스 폴백 (표준일지와 동일)
}

// complaints.js 가 dispatch 하는 `logs:refresh` 이벤트 수신 — 순환 import 회피용
document.addEventListener('logs:refresh', () => renderLogsFiltered());

// 업무 기록 폼도 같은 잣대로 잰다 — '오늘 적기'와 비교하려면 두 경로를 같은 방식으로 재야 한다.
// 불러오기(checkExistingLog)로 채워지는 값은 input 이벤트를 안 내므로 사용자가 친 것만 잡힌다.
const _logContent = document.getElementById('logContent');
if (_logContent) _logContent.addEventListener('input', () => entryStart('form'));

export { setMoaV2Kind, checkExistingLog, refreshLogIfUntouched, saveWorkLog, editLogFromList, deleteLogEntry, loadLogs, renderLogsFiltered, renderJournalRecent, toggleLogMore, shiftMonth, updateMonthLabel, onMonthInputChange, toggleJournalRecent, viewLogInMoa, printTimeline, searchTimeline, openRepeatTimeline };
