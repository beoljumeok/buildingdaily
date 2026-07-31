import { state } from '../store.js';
import { db, auth, storage, aptCol } from '../api/firebase.js';
import { escHtml, html, nl2br, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab, showSkeleton, uiToast } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, movePhoto, renderPhotos, removePhoto, clearPhotos } from './photos.js';

import { renderComplaintCard, splitComplaintContent } from './complaints.js';
import { setSubscription } from '../subscriptions.js';
import { renderTodayFeed } from './today.js';

// ============================================
// 업무일지 관련
// ============================================
async function checkExistingLog() {
    const date = document.getElementById('logDate').value;
    const snapshot = await aptCol("workLogs").where("date", "==", date).limit(50).get();
    const btn = document.getElementById('btnSaveLog');

    if(!snapshot.empty) {
        const doc = snapshot.docs[0];
        state.editingLogId = doc.id;
        document.getElementById('logContent').value = doc.data().content || '';

        state.currentWorkPhotos = doc.data().workPhotos || doc.data().photos || [];
        renderPhotos('work');

        setTags('log', doc.data().tags || []);

        btn.innerHTML = '수정 저장';
        btn.style.background = '';
    } else {
        state.editingLogId = null;
        document.getElementById('logContent').value = '';
        state.currentWorkPhotos = [];
        renderPhotos('work');
        setTags('log', []);

        btn.innerHTML = '저장';
        btn.style.background = '';
    }
    // S1: 서버에서 마지막으로 불러온 내용 스냅샷 — 진입 새로고침·저장 가드가 "사용자가 손댔는지" 판단 기준
    state.logLoadedContent = document.getElementById('logContent').value;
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

async function saveWorkLog() {
    const date = document.getElementById('logDate').value;
    let content = document.getElementById('logContent').value;

    if(!date) return uiAlert('작업 일자를 선택해주세요.');
    if(!content.trim()) return uiAlert('업무 내용을 입력해주세요.');

    // S1: 저장 직전 서버본 대조 — 이 화면을 연 뒤 '오늘 적기'가 같은 날짜에 줄을 추가했으면
    // 그대로 덮어쓰지 않는다. 뒤에 덧붙이기만 한 편집이면 서버본+덧붙임으로 자동 합침(유실 0),
    // 그 외 편집이면 묻고 최신본을 다시 불러온다.
    if (state.editingLogId) {
        try {
            const cur = await aptCol("workLogs").doc(state.editingLogId).get();
            const serverContent = cur.exists ? (cur.data().content || '') : '';
            const loaded = state.logLoadedContent || '';
            if (serverContent !== loaded && serverContent !== content) {
                if (content.startsWith(loaded)) {
                    content = serverContent + content.slice(loaded.length);
                    document.getElementById('logContent').value = content;
                } else {
                    uiConfirm('이 날짜 일지가 다른 화면(오늘 적기)에서 갱신되었습니다.<br>지금 내용으로 덮어쓰면 그 기록이 사라져서, 최신 내용을 다시 불러올게요.<br><br><span style="color:var(--text-sub); font-size:13px;">※ 쓰시던 부분은 불러온 내용 뒤에 다시 붙여 주세요.</span>', () => { checkExistingLog(); });
                    return;
                }
            }
        } catch (e) { console.error('일지 저장 전 대조 실패(저장은 계속):', e); }
    }

    showLoading('사진 업로드 중...');
    try {
        const workPhotoUrls = await uploadPhotosToStorage(state.currentWorkPhotos, 'workLogs/work');

        showLoading('저장 중...');
        const logDataObj = {
            date: date,
            content: content,
            workPhotos: workPhotoUrls,
            tags: [...state.selectedLogTags],
            timestamp: firebase.firestore.FieldValue.serverTimestamp()
        };

        if(state.editingLogId) {
            await aptCol("workLogs").doc(state.editingLogId).update(logDataObj);
            uiAlert('수정 내용이 저장되었습니다.');
        } else {
            await aptCol("workLogs").add(logDataObj);
            uiAlert('새 일지가 저장되었습니다.');
        }

        document.getElementById('logContent').value = '';
        state.currentWorkPhotos = [];
        renderPhotos('work');
        setTags('log', []);
        checkExistingLog(); loadLogs();
    } catch (err) { uiAlert('저장 오류: ' + err.message); } finally { hideLoading(); }
}

function editLogFromList(dateStr) {
    document.getElementById('logDate').value = dateStr;
    changeTab('tab2', document.querySelector('.nav-item[data-tab="tab2"]'));
    checkExistingLog();
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function deleteLogEntry(id) {
    uiConfirm(`해당 업무 기록을 완전히 삭제하시겠습니까?`, async () => {
        showLoading('삭제 중...');
        try {
            await aptCol("workLogs").doc(id).delete();
            checkExistingLog();
        } catch(e) { uiAlert('오류 발생: ' + e.message); } finally { hideLoading(); }
    });
}

function loadLogs() {
    tlCache = null;   // 새로 저장된 기록이 타임라인에 빠지지 않게 (월 이동·탭 진입 시 재조회)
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
            state.logsData = [];
            snapshot.forEach(doc => {
                const data = doc.data(); data.id = doc.id; state.logsData.push(data);
            });
            renderLogsFiltered();
        renderTodayFeed();  // '오늘' 화면의 어제 일지 카드도 같이 갱신
        })
    );
}

let journalRecentExpanded = false;

function renderJournalRecent() {
    const list = document.getElementById('journalRecentList');
    const empty = document.getElementById('journalRecentEmpty');
    const chevron = document.getElementById('journalRecentChevron');
    if (!list) return;
    const today = state.recordDate;
    const all = (state.logsData || [])
        .filter(d => d.content && d.content.trim() && d.date !== today)
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const limit = journalRecentExpanded ? 20 : 3;
    const items = all.slice(0, limit);
    const rows = items.map(d => {
        const summary = (d.content || '').split('\n').filter(Boolean).slice(0, 2).join(' ').substring(0, 80);
        const dateLabel = formatRecentDate(d.date || '');
        const tagChip = ''; // 태그 숨김 — 실사용자 미사용 (데이터는 보존, 되돌리려면 f0298e2 이전 렌더 복원)
        return html`<div class="record-recent-row" data-action="viewLogInMoa" data-date="${d.date}">
            <div class="record-recent-date">${dateLabel}</div>
            <div class="record-recent-summary">${summary}</div>
            ${tagChip}
        </div>`;
    });
    list.innerHTML = html`${rows}`;
    if (empty) empty.style.display = rows.length ? 'none' : 'block';
    if (chevron) {
        chevron.style.display = all.length > 3 ? 'inline-flex' : 'none';
        chevron.dataset.expanded = journalRecentExpanded ? 'true' : 'false';
        chevron.setAttribute('aria-label', journalRecentExpanded ? '접기' : '전체 보기');
    }
    // 헤더 카운트도 갱신
    if (typeof window.updateRecordCounts === 'function') window.updateRecordCounts();
}

function formatRecentDate(dateStr) {
    if (!dateStr) return '';
    const [y, m, d] = dateStr.split('-').map(Number);
    if (!y) return dateStr;
    const dt = new Date(y, m - 1, d);
    const wk = ['일','월','화','수','목','금','토'][dt.getDay()];
    return `${m}.${d} (${wk})`;
}

// 모아보기 일지 카드 날짜 옆 요일 표시용 — " (월)" 형태 반환 (날짜 뒤에 붙임).
function logDateWeekday(dateStr) {
    const [y, m, d] = (dateStr || '').split('-').map(Number);
    if (!y) return '';
    const wk = ['일','월','화','수','목','금','토'][new Date(y, m - 1, d).getDay()];
    return ` (${wk})`;
}

function toggleJournalRecent() {
    journalRecentExpanded = !journalRecentExpanded;
    renderJournalRecent();
}

// 업무일지 본문 줄 앞에 "— " 붙이기 (입력 화면 하이픈 오버레이와 표시 일치).
// 빈 줄은 유지, 이미 글머리 기호(- — – • ·)로 시작하면 중복 방지로 그대로 둠.
function addLogHyphen(line) {
    const t = line.trim();
    if (t === '') return line;
    if (/^[-—–•·]/.test(t)) return line;
    return '— ' + line;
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
                html`<img src="${p}" style="width:90px; height:90px; object-fit:cover; margin-right:8px; border-radius:10px; cursor:pointer; border:1px solid var(--border);" data-action="openImageViewer">`
            );

            const tagHtml = ''; // 태그 숨김 — 실사용자 미사용 (renderTagChipsReadonly(data.tags) 복원하면 재노출)

            // 4줄 초과 시 접기 (입력 화면의 하이픈 오버레이와 동일하게 줄마다 "— " 표시)
            const lines = (data.content || '').split('\n').map(addLogHyphen);
            const MAX_LINES = 4;
            let contentHtml;
            if (lines.length > MAX_LINES) {
                const preview = nl2br(lines.slice(0, MAX_LINES).join('\n'));
                const rest = nl2br(lines.slice(MAX_LINES).join('\n'));
                contentHtml = html`<div style="font-size:15px; line-height:1.6; margin-top:8px;">
                    ${preview}
                    <span id="logMore_${data.id}" style="display:none"><br>${rest}</span>
                    <br><button class="log-expand-btn" data-action="toggleLogMore" data-id="${data.id}">더 보기 ▾</button>
                </div>`;
            } else {
                contentHtml = html`<div style="font-size:15px; line-height:1.6; margin-top:8px;">${nl2br(lines.join('\n'))}</div>`;
            }

            return html`<div class="log-item" data-logdate="${data.date}">
                <button class="btn-small btn-modify" data-action="editLogFromList" data-date="${data.date}">수정</button>
                <button class="btn-small btn-delete" data-action="deleteLogEntry" data-id="${data.id}">삭제</button>
                <div class="log-date-row"><span class="log-date">${data.date}${logDateWeekday(data.date)}</span></div>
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
                subjectSub: c.subjectSub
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
    }
}

function toggleLogMore(id, btn) {
    const el = document.getElementById('logMore_' + id);
    if (!el) return;
    const hidden = el.style.display === 'none';
    el.style.display = hidden ? 'inline' : 'none';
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
    changeTab('tab3', document.querySelector('.nav-item[data-tab="tab3"]'));
    if (needReload) { updateMonthLabel(); loadLogs(); }
    // 구독 렌더가 비동기라 카드가 생길 때까지 짧게 재시도 후 스크롤 + 잠깐 강조
    let tries = 0;
    const seek = () => {
        const el = document.querySelector(`#logWorkContainer .log-item[data-logdate="${dateStr}"]`);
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

async function timelineRows(q) {
    const from = tlFromDate();
    if (!tlCache || tlCache.from !== from) {
        const [l, c] = await Promise.all([
            aptCol('workLogs').where('date', '>=', from).get(),
            aptCol('complaints').where('date', '>=', from).get(),
        ]);
        tlCache = { from, logs: l.docs.map(d => d.data()), comps: c.docs.map(d => d.data()) };
    }
    const needle = q.toLowerCase();
    const rows = [];
    tlCache.logs.forEach(d => {
        const meta = Array.isArray(d.meta) ? d.meta : [];
        (d.content || '').split('\n').forEach(raw => {
            // 손으로 쓴 일지는 줄머리에 "- "가 붙어 있다 — 민원 쪽(splitComplaintContent)과 모양을 맞춘다.
            // AI 저장분은 줄머리가 없어서 아래 meta 매칭에 영향 없음.
            const line = raw.trim().replace(/^[-—•·]\s*/, '');
            if (!line || isRoutineOnly(line)) return;
            const m = meta.find(x => x && x.line === line);
            // 줄 본문 + (있으면) AI가 남긴 위치·분류까지 훑는다 — meta가 없어도 본문만으로 동작
            if (`${line} ${m ? m.loc + ' ' + m.cat : ''}`.toLowerCase().includes(needle)) {
                rows.push({ date: d.date || '', kind: '일지', line, cat: (m && m.cat) || '' });
            }
        });
    });
    tlCache.comps.forEach(c => {
        const raw = (c.content || c.title || '').trim();
        if (!raw) return;
        const push = line => rows.push({ date: c.date || '', kind: '민원', line, cat: c.category || '', status: c.status || '' });
        // 민원 한 건에 여러 항목이 뭉쳐 있는 실데이터가 많다("506호 …건 - 212호 …건").
        // 모아보기 카드와 같은 기준으로 쪼개 걸리는 항목만 — 안 그러면 무관한 호수가 딸려 나온다.
        const hits = splitComplaintContent(raw).filter(s => s.toLowerCase().includes(needle));
        if (hits.length) { hits.forEach(push); return; }
        // 본문엔 없고 접수 주체·분류·태그에만 있는 경우(수동 접수분) — 그때만 통짜로 한 줄
        if (`${c.subjectMain || ''} ${c.category || ''} ${(c.tags || []).join(' ')}`.toLowerCase().includes(needle)) push(raw);
    });
    return rows.sort((a, b) => a.date.localeCompare(b.date));  // 오래된 순 = 소명하는 순서
}

async function renderTimeline() {
    const box = document.getElementById('moaTimeline');
    if (!box) return;
    const q = (document.getElementById('logSearchInput')?.value || '').trim();
    const stale = () => (document.getElementById('logSearchInput')?.value || '').trim() !== q;
    if (q.length < 2) { box.innerHTML = ''; state.timeline = null; return; }

    box.innerHTML = html`<div class="tl-card tl-msg">"${q}" — 지난 1년 기록을 찾는 중…</div>`;
    let rows;
    try {
        rows = await timelineRows(q);
    } catch (e) {
        console.error('타임라인 조회 실패:', e);   // 아래 월별 목록은 그대로 쓸 수 있으므로 alert 안 띄움
        if (!stale()) box.innerHTML = html`<div class="tl-card tl-msg">지난 1년 기록을 불러오지 못했어요. 아래 이 달 목록은 그대로 보실 수 있어요.</div>`;
        return;
    }
    if (stale()) return;   // 그 사이 더 입력했으면 옛 결과로 덮지 않는다
    if (!rows.length) {
        box.innerHTML = html`<div class="tl-card tl-msg">지난 1년 기록에 "${q}"은(는) 없어요.</div>`;
        state.timeline = null;
        return;
    }

    const span = rows.length > 1 ? `${rows[0].date} ~ ${rows[rows.length - 1].date}` : rows[0].date;
    state.timeline = { q, rows, span };   // 인쇄용
    const nComp = rows.filter(r => r.kind === '민원').length;
    const months = new Set(rows.map(r => r.date.slice(0, 7))).size;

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
th{background:#eee;font-weight:700}
td:first-child{width:78px;white-space:nowrap} td:nth-child(2){width:44px;text-align:center}</style>
</head><body><h1>${escHtml(t.q)} 관련 기록</h1>
<div class="sub">${t.rows.length}건 · ${escHtml(t.span)} · 출력일 ${getTodayStr()}</div>
<table><tr><th>날짜</th><th>구분</th><th>내용</th></tr>${trs}</table></body></html>`);
    w.document.close();
    let printed = false;
    const go = () => { if (printed) return; printed = true; w.focus(); w.print(); };
    w.onload = go;
    setTimeout(go, 500);   // onload가 안 오는 드문 케이스 폴백 (표준일지와 동일)
}

// complaints.js 가 dispatch 하는 `logs:refresh` 이벤트 수신 — 순환 import 회피용
document.addEventListener('logs:refresh', () => renderLogsFiltered());

export { checkExistingLog, refreshLogIfUntouched, saveWorkLog, editLogFromList, deleteLogEntry, loadLogs, renderLogsFiltered, toggleLogMore, shiftMonth, updateMonthLabel, onMonthInputChange, toggleJournalRecent, viewLogInMoa, printTimeline };
