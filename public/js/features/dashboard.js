import { state } from '../store.js';
import { aptCol, getAptName } from '../api/firebase.js';
import { escHtml, html, uiAlert, uiConfirm, showLoading, hideLoading, changeTab, uiToast } from '../utils/dom.js';
import { getTodayStr, getMonthStr, formatNumber, withTimeout, dateKo } from '../utils/date.js';
import './tags.js'; // 지우면 drafts·print·meetings 모듈의 평가 순서가 바뀐다.
import { compressImage, uploadPhotosToStorage, uploadFilesToStorage } from './photos.js';
import { parseAccValue } from './meetings.js';
import { setSubscription } from '../subscriptions.js';
import { isVisibleMaint, removeMaintRecord } from './maintAutogen.js';
import { refreshSiteSummary } from './summary.js';
import { commitComplaintStatus } from '../api/records.js';

// ============================================
// 종합 현황판 / 법정 점검 / 보수 이력
// ============================================
state.currentMaintFiles = [];
let safetyV3Filter = 'all';
let safetyItemsCache = [];

function shortMd(dateStr) {
    return /^\d{4}-\d{2}-\d{2}$/.test(dateStr || '') ? dateStr.slice(5).replace('-', '.') : dateKo(dateStr);
}

function dotDate(dateStr) {
    return /^\d{4}-\d{2}-\d{2}$/.test(dateStr || '') ? dateStr.replace(/-/g, '.') : dateKo(dateStr);
}

function setSafetyFilter(filter) {
    safetyV3Filter = ['all', 'over', 'upcoming', 'done'].includes(filter) ? filter : 'all';
    renderSafetyList();
}

function toggleSafetyAddForm() {
    const form = document.getElementById('safetyEditForm');
    if (!form) return;
    form.open = !form.open;
    const addBtn = document.getElementById('safetyV3AddBtn');
    if (addBtn) addBtn.setAttribute('aria-expanded', form.open ? 'true' : 'false');
    if (form.open) {
        form.scrollIntoView({ block: 'nearest' });
        document.getElementById('safetyName')?.focus();
    }
}

function renderSafetyList() {
    const activeItems = safetyItemsCache.filter(it => !it.isCompleted);
    const doneItems = safetyItemsCache.filter(it => it.isCompleted);
    const overItems = activeItems.filter(it => Number.isFinite(it.diff) && it.diff < 0);
    const upcomingItems = activeItems.filter(it => !Number.isFinite(it.diff) || it.diff >= 0);

    const barEl = document.getElementById('safetyV3Bar');
    if (barEl) {
        const chips = [
            ['all', `전체 ${activeItems.length}`],
            ['over', `기한 지남 ${overItems.length}`],
            ['upcoming', `다가오는 ${upcomingItems.length}`],
            ['done', `완료 ${doneItems.length}`]
        ];
        barEl.innerHTML = html`${chips.map(([k, lbl]) =>
            html`<button type="button" class="safety-v3-chip${safetyV3Filter === k ? ' on' : ''}" data-action="setSafetyFilter" data-filter="${k}" aria-pressed="${safetyV3Filter === k ? 'true' : 'false'}">${lbl}</button>`
        )}`;
    }

    const titleEl = document.getElementById('safetyV3ListTitle');
    if (titleEl) {
        const titleMap = {
            all: `점검 목록 ${activeItems.length}`,
            over: `기한 지난 점검 ${overItems.length}`,
            upcoming: `다가오는 점검 ${upcomingItems.length}`,
            done: `완료된 점검 ${doneItems.length}`
        };
        titleEl.textContent = titleMap[safetyV3Filter] || titleMap.all;
    }

    const buildRow = (it) => {
        const { id, d, diff, isCompleted, ddayText, ddayCls } = it;
        const bucket = isCompleted ? 'done' : (Number.isFinite(diff) && diff < 0 ? 'over' : 'upcoming');
        const evidenceCount = (d.evidence || []).length;
        const evidenceBtn = html`<button type="button" class="insp-txt" data-action="workflowAction" data-op="evidence" data-id="${id}">증빙${evidenceCount ? ' ' + evidenceCount : ''}</button>`;
        const completeBtn = isCompleted
            ? html`<button type="button" class="insp-done-btn" data-action="reopenSafetyCheck" data-id="${id}">재개</button>`
            : html`<button type="button" class="insp-done-btn" data-action="workflowAction" data-op="evidence" data-complete="1" data-id="${id}">완료</button>`;

        let v3RowMeta = '';
        if (isCompleted) {
            const doneDate = d.checkedDate ? dotDate(d.checkedDate) : (d.date ? dotDate(d.date) : '');
            v3RowMeta = html`<span class="insp-v3-done-meta">${doneDate ? `${doneDate} 완료` : '완료'}</span>`;
        } else {
            const md = shortMd(d.date);
            let kickerText = md ? `예정 ${md}` : '예정일 미지정';
            let kickerCls = 'later';
            if (Number.isFinite(diff)) {
                if (diff < 0) {
                    kickerText = `기한 ${-diff}일 지남${md ? ` · 예정 ${md}` : ''}`;
                    kickerCls = 'over';
                } else if (diff === 0) {
                    kickerText = `오늘까지${md ? ` · 예정 ${md}` : ''}`;
                    kickerCls = 'over';
                } else if (diff <= 7) {
                    kickerText = `D-${diff}${md ? ` · 예정 ${md}` : ''}`;
                    kickerCls = 'soon';
                } else {
                    kickerText = `D-${diff}${md ? ` · 예정 ${md}` : ''}`;
                    kickerCls = 'later';
                }
            }
            const subText = [
                String(d.evidenceNote || '').trim().slice(0, 44),
                String(d.basis || '').trim().slice(0, 32),
                evidenceCount ? `증빙 ${evidenceCount}건` : ''
            ].filter(Boolean).join(' · ');

            let pillHtml = '';
            if (Number.isFinite(diff) && diff <= 0) {
                pillHtml = html`<span class="insp-v3-pill blue">결과 기록</span>`;
            } else if (evidenceCount > 0) {
                pillHtml = html`<span class="insp-v3-pill">증빙 ${evidenceCount}</span>`;
            } else if (Number.isFinite(diff) && diff <= 7) {
                pillHtml = html`<span class="insp-v3-pill">결과 기록</span>`;
            } else {
                pillHtml = html`<span class="insp-v3-go" aria-hidden="true">›</span>`;
            }

            v3RowMeta = html`<span class="insp-v3-kicker ${kickerCls}">${kickerText}</span>${subText ? html`<span class="insp-v3-sub">${subText}</span>` : ''}${pillHtml}`;
        }

        return html`<div class="insp-row${isCompleted ? ' done' : ''}" data-v3-bucket="${bucket}">
            ${v3RowMeta}
            <span class="insp-name">${d.name || ''}</span>
            <span class="insp-date">${dateKo(d.date)}</span>
            <span class="insp-dday ${ddayCls}">${ddayText}</span>
            <span class="insp-ev v2d">${evidenceCount || '—'}</span>
            <span class="insp-evm">${evidenceCount ? `증빙 ${evidenceCount}` : '증빙 없음'}</span>
            <button type="button" class="insp-open" data-action="workflowAction" data-op="evidence" ${isCompleted ? '' : html.raw('data-complete="1"')} data-id="${id}" aria-label="${d.name || '점검'} ${isCompleted ? '증빙·처리 기록 보기' : '완료 처리'}">›</button>
            <span class="insp-acts">
                ${completeBtn}<details class="insp-more"><summary>관리</summary><div class="insp-more-actions">${evidenceBtn}
                <button type="button" class="insp-txt" data-action="editSafetyCheck" data-id="${id}">수정</button>
                <button type="button" class="insp-txt del" data-action="deleteSafetyCheck" data-id="${id}">삭제</button></div></details>
            </span>
        </div>`;
    };

    const rows = activeItems.map(buildRow);
    const completedRows = doneItems.map(buildRow);

    const listEl = document.getElementById('safetyListArea');
    if (!listEl) return;
    const existingDetails = listEl.querySelector('.insp-completed');
    const isMobileV2 = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 640px)').matches && document.body.classList.contains('ui-v2');
    const completedOpen = isMobileV2
        ? (existingDetails ? (existingDetails.open || safetyV3Filter === 'done') : true)
        : (existingDetails?.open === true);

    const filterEmptyMap = {
        over: overItems.length === 0 ? '기한 지난 점검이 없어요' : '',
        upcoming: upcomingItems.length === 0 ? '다가오는 점검이 없어요' : '',
        done: doneItems.length === 0 ? '완료된 점검이 없어요' : ''
    };
    const filterEmptyMsg = filterEmptyMap[safetyV3Filter] || '';

    listEl.dataset.v3Filter = safetyV3Filter;
    listEl.innerHTML = html`${rows.length ? rows : html`<p class="insp-empty">${completedRows.length ? '진행할 점검이 없습니다.' : '등록된 점검 일정이 없습니다.'}</p>`}${filterEmptyMsg ? html`<p class="insp-v3-empty">${filterEmptyMsg}</p>` : ''}${completedRows.length ? html`<details class="insp-completed" ${completedOpen ? html.raw('open') : ''}><summary>완료된 점검 ${completedRows.length}건</summary>${completedRows}</details>` : ''}`;
}

function setMaintDrawerOpen(open) {
    const overlay = document.getElementById('maintWizardOverlay');
    const drawer = document.getElementById('maintWizardCard');
    if (overlay) overlay.classList.toggle('active', !!open);
    if (drawer) {
        drawer.classList.toggle('active', !!open);
        drawer.setAttribute('aria-hidden', open ? 'false' : 'true');
    }
}

function setMaintListTab(view = 'records') {
    const nextView = view === 'vendors' ? 'vendors' : 'records';
    state.currentMaintListTab = nextView;

    const recordBtn = document.getElementById('maintTabRecordsBtn');
    const vendorBtn = document.getElementById('maintTabVendorsBtn');
    const recordPane = document.getElementById('maintRecordPane');
    const vendorPane = document.getElementById('maintVendorPane');

    if (recordBtn) recordBtn.classList.toggle('active', nextView === 'records');
    if (vendorBtn) vendorBtn.classList.toggle('active', nextView === 'vendors');
    if (recordPane) recordPane.style.display = nextView === 'records' ? 'block' : 'none';
    if (vendorPane) vendorPane.style.display = nextView === 'vendors' ? 'block' : 'none';
}

function initDashboardListeners() {
    renderMaintFileList();
    renderMaintPhotoPreview('before');
    renderMaintPhotoPreview('after');
    setMaintReasonTagStyles();
    setMaintListTab(state.currentMaintListTab || 'records');
    renderMaintVendorHistory('');
    renderMaintReviewSummary();
    syncMaintStepUI();

    // 1. 미해결 민원 (complaints 컬렉션)
    setSubscription('dashComplaints', aptCol("complaints").onSnapshot(snap => {   // 상한 없음 — 최근 N건만 읽으면 그 뒤의 미결이 사라진다(QA 12-01 §9 · approvals.js 주석)
        let pending = 0;
        let todayNew = 0;
        const todayStr = getTodayStr();
        const items = [];
        snap.forEach(doc => {
            const d = doc.data();
            if (d.status !== '완료') {
                pending++;
                if (d.date === todayStr) todayNew++;
                items.push({
                    id: doc.id,
                    title: d.title || (d.content || '').substring(0, 40),
                    date: d.date || '',
                    status: d.status || '신규',
                    createdAt: d.createdAt
                });
            }
        });

        // 메트릭 카드
        const pc = document.getElementById('dashPendingCount');
        if (pc) pc.innerHTML = html`${pending}<small class="v2-u">건</small>`;   // innerText 는 그대로 'N건' — 단위만 데스크톱 그룹웨어식(ui-v2)에서 작게
        // 큰 숫자는 '급한 것'이라는 뜻 — 결재·법정점검 카드와 같은 규칙. 예전엔 HTML 에 urgent 가 박혀 0건도 크게 보였다.
        const pcCard = document.getElementById('dashMetricComplaint');
        if (pcCard) pcCard.classList.toggle('urgent', pending > 0);
        const pb = document.getElementById('dashPendingBadge');
        if (pb) pb.textContent = pending + "건";
        const ph = document.getElementById('dashHeaderPendingCount');
        if (ph) ph.textContent = pending + "건";
        // 데스크톱 그룹웨어식(ui-v2) 제목 옆 한 줄 · 표 제목 옆 건수 — 평소엔 .v2d 로 숨는다
        const v2sub = document.getElementById('dashV2Sub');
        if (v2sub) { const [, m, d] = todayStr.split('-').map(Number); v2sub.textContent = `${getAptName() ? getAptName() + ' · ' : ''}${m}월 ${d}일 (${'일월화수목금토'[new Date(todayStr + 'T12:00:00').getDay()]}) · 미해결 ${pending}건`; }
        const compN = document.getElementById('dashCompN');
        if (compN) compN.textContent = pending;
        const ps = document.getElementById('dashPendingSub');
        if (ps) ps.textContent = todayNew ? `오늘 ${todayNew}건 신규` : '오늘 신규 없음';

        // 최근 민원 (최대 3건, createdAt desc)
        items.sort((a, b) => {
            const ta = a.createdAt?.seconds || 0;
            const tb = b.createdAt?.seconds || 0;
            return tb - ta;
        });
        const top = items.slice(0, 3);
        const rows = top.map(it => {
            const isUrgent = it.status === '신규';
            const meta = it.date ? `${dateKo(it.date)} 접수` : '접수일 미지정';
            return html`<div class="dash-comp-row" data-action="resolveComplaintFromDash" data-id="${it.id}">
                <span class="dash-comp-dot ${isUrgent ? 'urgent' : ''}"></span>
                <div style="flex:1; min-width:0;">
                    <div class="dash-comp-text" style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${it.title}</div>
                    <div class="dash-comp-meta">${meta}</div>
                </div>
                <span class="dash-comp-d v2d">${it.date ? dateKo(it.date) : '—'}</span>
                <span class="dash-comp-st v2d ${isUrgent ? 'new' : ''}">${it.status}</span>
            </div>`;
        });
        const compList = document.getElementById('dashRecentComp');
        if (compList) compList.innerHTML = html`${rows}`;
        const compEmpty = document.getElementById('dashCompEmpty');
        if (compEmpty) compEmpty.style.display = rows.length ? 'none' : 'block';
    }, err => console.error('현황판 민원 오류:', err)));

    // 2. 법정 점검
    setSubscription('dashSafety', aptCol("legalCheckups").orderBy("date", "asc").onSnapshot(snap => {   // 상한 없음 — 최근 N건만 읽으면 그 뒤의 미결이 사라진다(QA 12-01 §9 · approvals.js 주석)
        const cacheItems = [];
        const dashRows = [];
        let closest = Infinity;
        let closestName = '';
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        let dashCount = 0;
        let openCount = 0;

        snap.forEach(doc => {
            const d = doc.data();
            const checkDate = new Date(d.date);
            // 'YYYY-MM-DD' 는 UTC 자정으로 읽힌다 → KST 오늘 자정과 9시간 어긋나 ceil 이면 하루 더해졌다(10-05 '오늘'은 D-3 · 여기는 D-4). round 로 맞춘다
            const diff = Number.isFinite(checkDate.getTime()) ? Math.round((checkDate - today) / (1000 * 60 * 60 * 24)) : NaN;
            const isCompleted = d.completed === true;
            if (!isCompleted && Number.isFinite(diff) && diff < closest) {
                closest = diff;
                closestName = d.name || '';
            }

            // D-day 임박도 — 색은 '경고'에만 쓴다. '주의'는 굵기가 말한다.
            //   기한 지남·D-3 이하 → 빨강 / D-7 이하 → 진한 글자 + 굵게 / 그 밖 → 기본 회색
            //   (색을 세 단계로 쓰면 소장이 색의 의미를 외워야 한다 — 그건 이 앱의 금지사항)
            let ddayText = Number.isFinite(diff) ? `D-${diff}` : '-';
            let ddayCls = '';
            if (isCompleted) ddayText = '완료';
            else if (!Number.isFinite(diff)) ddayText = '-';
            else if (diff < 0) { ddayText = '기한 지남'; ddayCls = 'over'; }
            else if (diff <= 3) ddayCls = 'over';
            else if (diff <= 7) ddayCls = 'soon';

            cacheItems.push({ id: doc.id, d, diff, isCompleted, ddayText, ddayCls });

            // 대시보드 — 미완료 4건. 날짜 오름차순이라 기한 지난 것이 맨 앞에 온다
            //   (2026-10-14 QA U07 — 예전엔 diff >= 0 으로 빠져서 지연된 점검이 현황판에서 안 보였다)
            if (!isCompleted) openCount++;
            if (!isCompleted && dashCount < 4) {
                const isUrgent = Number.isFinite(diff) && diff <= 7;
                dashRows.push(html`<div class="dash-insp-row">
                    <div class="dash-insp-dday ${isUrgent ? 'urgent' : ''}">${!Number.isFinite(diff) ? '-' : (diff < 0 ? `D+${-diff}` : `D-${diff}`)}</div>
                    <div class="dash-insp-info">
                        <div class="dash-insp-name">${d.name || ''}</div>
                        <div class="dash-insp-date">${dateKo(d.date)}</div>
                    </div>
                    ${isUrgent ? html.raw(`<span class="dash-pill-urgent">${diff < 0 ? '기한 지남' : '긴급'}</span>`) : ''}
                </div>`);
                dashCount++;
            }
        });

        safetyItemsCache = cacheItems;

        const closestLabel = closest === Infinity ? '' : (closest < 0 ? `D+${-closest}` : `D-${closest}`);
        const ddayEl = document.getElementById('dashSafetyDday');
        if (ddayEl) {
            ddayEl.innerText = closest === Infinity ? '일정없음' : closestLabel;
        }
        const safetyMetric = document.getElementById('dashMetricSafety');
        if (safetyMetric) safetyMetric.classList.toggle('urgent', closest !== Infinity && closest <= 7);
        const nameEl = document.getElementById('dashSafetyName');
        if (nameEl) nameEl.textContent = closestName || '등록된 점검 일정';

        const sv2 = document.getElementById('safetyV2Sub');
        if (sv2) sv2.textContent = `${openCount}건` + (closest !== Infinity ? ` · 가장 가까운 것 ${closestLabel}` : '');
        const inspN = document.getElementById('dashInspN');
        if (inspN) inspN.textContent = openCount;
        const inspList = document.getElementById('dashInspList');
        if (inspList) inspList.innerHTML = html`${dashRows}`;
        const inspEmpty = document.getElementById('dashInspEmpty');
        if (inspEmpty) inspEmpty.style.display = dashRows.length ? 'none' : 'block';

        renderSafetyList();
    }, err => {
        console.error('법정점검 오류:', err);
        const list = document.getElementById('safetyListArea');
        if (list) list.innerHTML = html`<p class="wf-error" role="alert">점검 일정을 불러오지 못했습니다. 새로고침해 주세요.</p>`;
    }));

    // 3. 보수 이력
    setSubscription('dashMaint', aptCol("maintHistory").orderBy("date", "desc").onSnapshot(snap => {   // 상한 없음 — 최근 N건만 읽으면 그 뒤의 미결이 사라진다(QA 12-01 §9 · approvals.js 주석)
        let monthTotal = 0;
        let monthCount = 0;
        const thisMonth = getMonthStr();
        state.maintHistoryData = [];

        snap.forEach(doc => {
            const d = doc.data();
            // 소장이 지운 자동 생성 항목(툼스톤)은 없는 것처럼 취급.
            // 이 구독이 state.maintHistoryData 의 유일한 공급원이라, 여기 한 곳만 거르면
            // 목록·이번달 합계·업체 자동완성·업체별 이력·업체 요약이 한꺼번에 걸러진다.
            // ponytail: 보수 이력 전량을 구독한다(툼스톤 포함) — 현장당 수백 건까지는 무리 없다. 천 건대면 이번 달 범위 쿼리 + 목록 페이지로 나눌 것.
            if (!isVisibleMaint(d)) return;
            state.maintHistoryData.push({ id: doc.id, ...d });
            if (d.date && d.date.startsWith(thisMonth)) {
                monthTotal += Number(d.amount) || 0;
                monthCount++;
            }
        });

        const costEl = document.getElementById('dashMaintCost');
        if (costEl) costEl.innerHTML = html`${formatNumber(monthTotal)}<small class="v2-u">원</small>`;
        const mAmt = document.getElementById('maintMonthlyAmount');
        if (mAmt) mAmt.innerHTML = html`${formatNumber(monthTotal)}<small class="v2-u">원</small>`;   // 옆 칸(올해 보수비)과 같은 단위 글자 — 평소엔 .v2-u 가 숫자와 똑같다
        const mCnt = document.getElementById('maintMonthlyCount');
        // 자동 생성분(금액 미입력)이 섞이면 "5건 / 320,000원"처럼 건수와 합계가 어긋나 보인다
        // — 소장이 이 숫자를 그대로 회장에게 말하는 자리라 몇 건이 빠진 합계인지 병기한다.
        const noAmtCount = state.maintHistoryData.filter(d => d.autoFromApproval === true && !Number(d.amount) && d.date && d.date.startsWith(thisMonth)).length;
        if (mCnt) mCnt.textContent = monthCount + '건' + (noAmtCount ? ` (금액 안 적은 ${noAmtCount}건 포함)` : '');
        // 데스크톱 그룹웨어식(ui-v2) 숫자 칸 둘 · 제목 옆 건수 — 평소엔 .v2d 로 숨는다
        const year = thisMonth.slice(0, 4);
        const yAmt = document.getElementById('maintYearAmount');
        if (yAmt) yAmt.innerHTML = html`${formatNumber(state.maintHistoryData.filter(d => (d.date || '').startsWith(year)).reduce((a, d) => a + (Number(d.amount) || 0), 0))}<small class="v2-u">원</small>`;
        const catN = {};
        state.maintHistoryData.forEach(d => { const c = (d.reasonTags || [])[0]; if (c) catN[c] = (catN[c] || 0) + 1; });
        const top = Object.entries(catN).sort((a, b) => b[1] - a[1])[0];
        const topEl = document.getElementById('maintTopCat');
        if (topEl) topEl.textContent = top ? `${top[0]} · ${top[1]}건` : '—';
        const v2sub = document.getElementById('maintV2Sub');
        if (v2sub) v2sub.textContent = `전체 ${state.maintHistoryData.length}건`;
        renderMaintHistoryList();
        renderMaintVendorSummaryList();
        renderMaintCompanySuggestions();
        renderMaintVendorHistory();
    }, err => {
        console.error('보수이력 오류:', err);
        const list = document.getElementById('maintHistoryList');
        if (list) list.innerHTML = html`<p class="wf-error" role="alert">보수 이력을 불러오지 못했습니다. 새로고침해 주세요.</p>`;
    }));

    // 4. 미결재 문서 (approvals 중 status === '대기')
    setSubscription('dashApprovals', aptCol("approvals").onSnapshot(snap => {   // 상한 없음(approvals.js 주석)
        let pending = 0;
        snap.forEach(doc => {
            const d = doc.data();
            if ((d.status || '대기') === '대기' && d.status !== '임시저장') pending++;
        });
        const el = document.getElementById('dashApprovalCount');
        if (el) el.innerHTML = html`${pending}<small class="v2-u">건</small>`;
        const card = document.getElementById('dashMetricApproval');
        if (card) card.classList.toggle('urgent', pending > 0);
    }, err => console.error('현황판 결재 오류:', err)));

    // 5. 오늘 일정 (events 컬렉션에서 오늘 날짜 필터)
    setSubscription('dashTodayEvents', aptCol("events").onSnapshot(snap => {
        const todayStr = getTodayStr();
        const todays = [];
        snap.forEach(doc => {
            const d = doc.data();
            if (d.date === todayStr) todays.push(d.text || '');
        });
        // 시간 prefix(HH:MM) 있으면 정렬에 사용
        const parsed = todays.map(t => {
            const m = t.match(/^(\d{1,2}):(\d{2})\s*(.*)$/);
            if (m) return { time: `${m[1].padStart(2, '0')}:${m[2]}`, text: m[3] || t, sortKey: parseInt(m[1]) * 60 + parseInt(m[2]) };
            return { time: '', text: t, sortKey: 9999 };
        }).sort((a, b) => a.sortKey - b.sortKey);

        const rows = parsed.slice(0, 5).map(p => html`<div class="dash-today-row">
            <span class="dash-today-time">${p.time || '·'}</span>
            <span class="dash-today-text">${p.text}</span>
        </div>`);
        const todayN = document.getElementById('dashTodayN');
        if (todayN) todayN.textContent = parsed.length;
        const list = document.getElementById('dashTodayList');
        if (list) list.innerHTML = html`${rows}`;
        const empty = document.getElementById('dashTodayEmpty');
        if (empty) empty.style.display = rows.length ? 'none' : 'block';
    }, err => console.error('현황판 오늘일정 오류:', err)));
}

function resolveComplaintFromDash(id) {
    uiConfirm({ ok: '완료', msg: '민원을 완료 처리할까요?' }, async () => {
        showLoading('처리 중...');
        try {
            await commitComplaintStatus(id, {     // records 상태도 같은 batch 로 따라간다(2-20)
                status: '완료',
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
        } catch (e) { uiAlert('오류: ' + escHtml(e.message)); } finally { hideLoading(); }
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
            await aptCol('legalCheckups').doc(editingId).update(data);
            uiAlert('점검 일정이 수정되었습니다.');
        } else {
            data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
            await aptCol('legalCheckups').add(data);
            uiAlert('점검 일정이 등록되었습니다.');
        }
        cancelSafetyEdit();
        refreshSiteSummary().catch(() => { }); // 본사 관제뷰 캐시 갱신
    } catch (e) { uiAlert('저장 오류: ' + escHtml(e.message)); } finally { hideLoading(); }
}

async function editSafetyCheck(id) {
    try {
        const doc = await aptCol('legalCheckups').doc(id).get();
        if (!doc.exists) return;
        const d = doc.data();
        document.getElementById('safetyName').value = d.name || '';
        document.getElementById('safetyDate').value = d.date || '';
        document.getElementById('editingSafetyId').value = id;
        document.getElementById('safetySubmitBtn').textContent = '수정';
        document.getElementById('safetyEditForm').open = true;
        document.getElementById('safetyFormTitle').textContent = '점검 일정 수정';
        document.getElementById('safetyCancelBtn').hidden = false;
        changeTab('tabSafety');
        document.getElementById('safetyName').focus();
        document.getElementById('safetyEditForm').scrollIntoView({ block: 'nearest' });
    } catch (e) { uiAlert('점검 일정을 불러오지 못했습니다: ' + escHtml(e.message)); }
}

function cancelSafetyEdit() {
    document.getElementById('safetyName').value = '';
    document.getElementById('safetyDate').value = '';
    document.getElementById('editingSafetyId').value = '';
    document.getElementById('safetySubmitBtn').textContent = '등록';
    document.getElementById('safetyFormTitle').textContent = '새 점검 일정 등록';
    document.getElementById('safetyCancelBtn').hidden = true;
}

async function completeSafetyCheck(id) {
    try {
        await aptCol('legalCheckups').doc(id).update({
            completed: true,
            completedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
        uiAlert('완료 처리되었습니다.');
        refreshSiteSummary().catch(() => { }); // 본사 관제뷰 캐시 갱신
    } catch (e) { uiAlert('오류: ' + escHtml(e.message)); }
}

async function reopenSafetyCheck(id) {
    try {
        await aptCol('legalCheckups').doc(id).update({
            completed: false,
            completedAt: null
        });
        uiAlert('재개되었습니다.');
        refreshSiteSummary().catch(() => { }); // 본사 관제뷰 캐시 갱신
    } catch (e) { uiAlert('오류: ' + escHtml(e.message)); }
}

function deleteSafetyCheck(id) {
    uiConfirm({ ok: '삭제', msg: '점검 일정을 삭제할까요?' }, async () => {
        showLoading('삭제 중...');
        try {
            await aptCol('legalCheckups').doc(id).delete();
            refreshSiteSummary().catch(() => { }); // 본사 관제뷰 캐시 갱신
        }
        catch (e) { uiAlert('오류: ' + escHtml(e.message)); } finally { hideLoading(); }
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

// 보수 첨부 이름 — 저장 경로 끝 칸에서 꺼낸다(QA 12-01 §3: 다시 열면 견적서·검수서가 둘 다 저장 경로 앞부분으로 보였다).
//   다운로드 주소는 경로를 %2F 로 한 칸에 담으므로 풀고 나서 마지막 '/' 뒤를 본다.
//   새 파일 = '시각_순번_원래이름'(photos.js uploadFilesToStorage). 옛 파일은 원래 이름이 없어 '첨부 N.확장자'.
function maintFileName(url, idx) {
    let seg = String(url).split('?')[0].split('/').pop();
    try { seg = decodeURIComponent(seg); } catch (e) { /* 그대로 */ }
    const base = seg.split('/').pop();
    const named = base.match(/^\d+_\d+_(.+)$/);
    if (named) return named[1];
    const ext = (base.match(/\.([A-Za-z0-9]{1,5})$/) || [])[1];
    return `첨부 ${idx + 1}${ext ? '.' + ext : ''}`;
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
    const chips = state.currentMaintFiles.map((file, idx) => {
        const name = typeof file === 'string' ? maintFileName(file, idx) : file.name;
        const displayName = name.length > 22 ? name.substring(0, 19) + '...' : name;
        return html`<div class="maint-file-chip">
            <span>${displayName}</span>
            <button type="button" data-action="removeMaintFile" data-idx="${idx}" class="maint-file-x">✕</button>
        </div>`;
    });
    container.innerHTML = html`<div class="maint-chips">${chips}</div>`;
}

function removeMaintFile(idx) {
    state.currentMaintFiles.splice(idx, 1);
    renderMaintFileList();
}

function getMaintPhotoArray(kind) {
    return kind === 'before' ? state.currentMaintBeforePhotos : state.currentMaintAfterPhotos;
}

function setMaintReasonTagStyles() {
    document.querySelectorAll('#maintReasonTagsStep1 button[data-reason]').forEach((button) => {
        button.classList.toggle('on', state.selectedMaintReasonTags.includes(button.dataset.reason));
    });
}

function toggleMaintReasonTag(tag) {
    if (!tag) return;
    if (state.selectedMaintReasonTags.includes(tag)) {
        state.selectedMaintReasonTags = state.selectedMaintReasonTags.filter((item) => item !== tag);
    } else {
        state.selectedMaintReasonTags = [...state.selectedMaintReasonTags, tag];
    }
    setMaintReasonTagStyles();
}

async function fileToCompressedDataUrl(file) {
    return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (event) => {
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const maxWidth = 1200;
                let width = img.width;
                let height = img.height;
                if (width > maxWidth) {
                    height = Math.round((height * maxWidth) / width);
                    width = maxWidth;
                }
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);
                resolve(compressImage(canvas, 180));
            };
            img.onerror = reject;
            img.src = event.target.result;
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

async function handleMaintPhotoFiles(input, kind) {
    if (!input.files || input.files.length === 0) return;
    const targetArray = getMaintPhotoArray(kind);
    showLoading('사진 처리 중...');
    try {
        for (const file of Array.from(input.files)) {
            if (!file.type.startsWith('image/')) {
                uiAlert('작업 사진은 이미지 파일만 첨부할 수 있습니다.');
                continue;
            }
            const dataUrl = await fileToCompressedDataUrl(file);
            targetArray.push(dataUrl);
        }
        renderMaintPhotoPreview(kind);
    } catch (e) {
        console.error(e);
        uiAlert('사진을 처리하는 중 오류가 발생했습니다.');
    } finally {
        input.value = '';
        hideLoading();
    }
}

function renderMaintPhotoPreview(kind) {
    const container = document.getElementById(kind === 'before' ? 'maintBeforePhotoPreview' : 'maintAfterPhotoPreview');
    if (!container) return;
    const arr = getMaintPhotoArray(kind);
    if (!arr.length) {
        container.style.display = 'block';
        container.innerHTML = html`<div class="maint-photo-empty">사진을 추가하면 여기에 표시됩니다</div>`;
        return;
    }
    container.style.display = 'grid';
    const cards = arr.map((src, idx) => html`<div class="maint-thumb">
        <img src="${src}" data-action="openImageViewer">
        <button type="button" data-action="removeMaintPhoto" data-kind="${kind}" data-idx="${idx}" class="maint-thumb-x">✕</button>
    </div>`);
    container.innerHTML = html`${cards}`;
}

function removeMaintPhoto(kind, idx) {
    const arr = getMaintPhotoArray(kind);
    arr.splice(idx, 1);
    renderMaintPhotoPreview(kind);
}

// ── 이미 올린 사진에서 고르기 ────────────────────────────────────────
// 전/후 비교를 위해 **새 컬렉션·새 필드·마이그레이션을 만들지 않는다.** 저장 자리는
// `maintHistory.beforePhotos / afterPhotos` 그대로다 — 읽는 화면 3개(보수이력 2열 ·
// 월별보고서 보수 행 · 인쇄본 갤러리)가 이미 그 필드를 그리고 있다.
// 근거: `uploadPhotosToStorage` 는 'http' 로 시작하는 값을 그대로 통과시킨다(photos.js:50-53).
//   그래서 배열에 URL 문자열만 넣어 두면 저장 경로가 손대지 않고 그대로 작동한다.
// ★한계(알고 고른 것): 의미가 '보수 이력'으로 고정된다. 보수가 아닌 전/후(청소·경과 관찰)도
//   보수이력에 쌓이고, 금액이 0이면 월별보고서에 '자가 보수 · 0원'으로 잡힌다.
//   회장 보고 문서라 오독 여지가 있다 — 실사용에서 그런 건이 실제로 쌓이면 별도 컬렉션(②)으로.
let maintPickKind = 'before';
let maintPickList = [];
let maintPickSel = [];

// 후보 = 최근 업무일지 사진 + 민원 사진. 카톡으로 온 사진도 `workLogs.workPhotos` 로 들어온다.
// ★화면 구독분(`state.logsData`)을 쓰지 않는 이유: 그건 '보고 있는 달'만이라 지난달 사진을
//   못 고른다 — 이 기능의 요점이 바로 그것이다. 단일 orderBy 라 복합 색인이 필요 없다.
async function loadMaintPhotoCandidates() {
    // 이미 이 보수 건에 들어간 사진은 후보에서 뺀다 — 같은 URL 이 전·후 양쪽에 들어가면
    // '전과 후가 같은 사진'이 되어 비교가 무의미해진다.
    const used = new Set([...(state.currentMaintBeforePhotos || []), ...(state.currentMaintAfterPhotos || [])]);
    const seen = new Set();
    const out = [];
    const add = (url, date, from) => {
        if (typeof url !== 'string' || !url.startsWith('http')) return;   // 편집 중 base64 는 후보가 아니다
        if (seen.has(url) || used.has(url)) return;
        seen.add(url);
        out.push({ url, date: date || '', from });
    };
    // ★천장을 씌운다(§4.13) — Firestore SDK 의 get() 은 오프라인이면 거부하지 않고 매달린다.
    const snap = await withTimeout(aptCol('workLogs').orderBy('date', 'desc').limit(60).get(), 15000, '사진 목록');
    snap.forEach((doc) => {
        const d = doc.data() || {};
        (d.workPhotos || []).forEach((url) => add(url, d.date, '업무일지'));
    });
    (state.complaintsData || []).forEach((c) => (c.photos || []).forEach((url) => add(url, c.date, '민원')));
    out.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    return out;
}

function renderMaintPickGrid() {
    const grid = document.getElementById('maintPickGrid');
    if (!grid) return;
    if (!maintPickList.length) {
        grid.innerHTML = html`<div class="maint-pick-empty">고를 사진이 없습니다. 업무일지·민원에 올린 사진과 카톡으로 보낸 사진이 여기에 모입니다.</div>`;
        return;
    }
    // 칸이 104px 라 '2026-09-08 · 업무일지'는 잘려 나간다(실측). 어차피 최근 것만 뜨므로
    // 연도를 떼고 출처도 두 글자로 줄인다 — 잘린 글자보다 짧은 글자가 낫다.
    const md = (d) => (d && d.length >= 10) ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '날짜 없음';
    const cells = maintPickList.map((p, idx) => html`<button type="button" class="maint-pick-cell" data-action="toggleMaintPickPhoto" data-idx="${idx}">
        <img src="${p.url}" loading="lazy" alt="">
        <span class="maint-pick-meta">${md(p.date)} · ${p.from === '민원' ? '민원' : '일지'}</span>
    </button>`);
    grid.innerHTML = html`${cells}`;
}

function updateMaintPickCount() {
    const el = document.getElementById('maintPickCount');
    if (el) el.textContent = maintPickSel.length ? `${maintPickSel.length}장 선택` : '사진을 눌러 고르세요';
}

async function openMaintPhotoPicker(el) {
    maintPickKind = (el && el.dataset && el.dataset.kind === 'after') ? 'after' : 'before';
    maintPickList = [];
    maintPickSel = [];
    const modal = document.getElementById('maintPickModal');
    const grid = document.getElementById('maintPickGrid');
    if (!modal || !grid) return;
    const title = document.getElementById('maintPickTitle');
    if (title) title.textContent = (maintPickKind === 'before' ? '작업 전' : '작업 후') + ' 사진 고르기';
    grid.innerHTML = html`<div class="maint-pick-empty">사진을 찾는 중…</div>`;
    updateMaintPickCount();
    modal.style.display = 'flex';
    try {
        maintPickList = await loadMaintPhotoCandidates();
    } catch (e) {
        // ★모달을 닫아 버리지 않는다 — 닫으면 무엇이 잘못됐는지 화면에 아무것도 안 남는다.
        console.error('사진 후보 조회 실패:', e);
        grid.innerHTML = html`<div class="maint-pick-empty">사진을 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.</div>`;
        return;
    }
    if (modal.style.display === 'none') return;   // 기다리는 사이 닫았으면 그리지 않는다
    renderMaintPickGrid();
}

function toggleMaintPickPhoto(el) {
    const idx = Number(el.dataset.idx);
    if (Number.isNaN(idx)) return;
    const at = maintPickSel.indexOf(idx);
    if (at >= 0) { maintPickSel.splice(at, 1); el.classList.remove('on'); }
    else { maintPickSel.push(idx); el.classList.add('on'); }
    updateMaintPickCount();   // ★격자를 다시 그리지 않는다 — 수십 장이라 스크롤이 맨 위로 튄다
}

function confirmMaintPhotoPick() {
    const arr = getMaintPhotoArray(maintPickKind);
    const kind = maintPickKind;
    const picked = maintPickSel.length;
    // 고른 순서대로 들어간다 — 그 순서가 보수이력 2열과 인쇄본에 그대로 쓰인다.
    maintPickSel.forEach((idx) => {
        const p = maintPickList[idx];
        if (p && !arr.includes(p.url)) arr.push(p.url);
    });
    closeMaintPhotoPicker();
    renderMaintPhotoPreview(kind);
    if (picked) uiToast(`사진 ${picked}장을 넣었습니다.`);
}

function closeMaintPhotoPicker() {
    const modal = document.getElementById('maintPickModal');
    if (modal) modal.style.display = 'none';
    maintPickSel = [];
}

function renderMaintCompanySuggestions() {
    const datalist = document.getElementById('maintCompanySuggestions');
    if (!datalist) return;
    const companies = [...new Set(
        (state.maintHistoryData || [])
            .map((item) => (item.company || '').trim())
            .filter(Boolean)
    )].sort((a, b) => a.localeCompare(b, 'ko'));
    datalist.innerHTML = companies.map((company) => `<option value="${escHtml(company)}"></option>`).join('');
}

function renderMaintVendorHistory(companyName) {
    const card = document.getElementById('maintVendorHistoryCard');
    const emptyEl = document.getElementById('maintVendorHistoryEmpty');
    const titleEl = document.getElementById('maintVendorHistoryTitle');
    const subEl = document.getElementById('maintVendorHistorySub');
    const badgeEl = document.getElementById('maintVendorHistoryBadge');
    const listEl = document.getElementById('maintVendorHistoryList');
    if (!card || !titleEl || !subEl || !badgeEl || !listEl) return;

    const rawName = typeof companyName === 'string' ? companyName : (document.getElementById('maintCompany')?.value || '');
    const normalized = rawName.trim();
    if (!normalized) {
        card.style.display = 'none';
        if (emptyEl) emptyEl.style.display = 'block';
        return;
    }

    const items = (state.maintHistoryData || []).filter((item) => (item.company || '').trim() === normalized);
    if (!items.length) {
        card.style.display = 'none';
        if (emptyEl) emptyEl.style.display = 'block';
        return;
    }

    const sorted = [...items].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const recentCount = sorted.filter((item) => {
        if (!item.date) return false;
        const diff = (Date.now() - new Date(item.date).getTime()) / (1000 * 60 * 60 * 24);
        return diff >= 0 && diff <= 90;
    }).length;

    titleEl.textContent = normalized;
    subEl.textContent = `누적 ${sorted.length}건 · 최근 작업 ${sorted[0].date || '날짜 없음'}`;
    badgeEl.textContent = recentCount ? `3개월 내 ${recentCount}건` : '최근 3개월 이력 없음';
    badgeEl.classList.toggle('is-hot', recentCount >= 2);

    const historyCards = sorted.slice(0, 4).map((item) => {
        const reasonText = Array.isArray(item.reasonTags) && item.reasonTags.length ? item.reasonTags.join(' · ') : '선정 이유 없음';
        const vatLabel = item.vatIncluded === false ? 'VAT 별도' : 'VAT 포함';
        return html`<div class="maint-h-card">
            <div class="maint-v-head">
                <div style="min-width:0;">
                    <div style="font-size:14px; font-weight:800; color:var(--text-main); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${item.name || '보수 작업'}</div>
                    <div style="margin-top:4px; font-size:12px; color:var(--text-sub);">${item.date || '-'} · ${formatNumber(item.amount || 0)}원 · ${vatLabel}</div>
                </div>
                <span class="maint-pill">${Array.isArray(item.beforePhotos) || Array.isArray(item.afterPhotos) ? `사진 ${(item.beforePhotos || []).length + (item.afterPhotos || []).length}장` : '사진 없음'}</span>
            </div>
            <div class="maint-h-note">${reasonText}</div>
            ${item.memo ? html`<div class="maint-h-note">${item.memo}</div>` : ''}
        </div>`;
    });
    listEl.innerHTML = html`${historyCards}`;
    card.style.display = 'block';
    if (emptyEl) emptyEl.style.display = 'none';
}

function renderMaintReviewSummary() {
    const container = document.getElementById('maintReviewSummary');
    if (!container) return;
    const name = document.getElementById('maintName')?.value.trim() || '-';
    const company = document.getElementById('maintCompany')?.value.trim() || '자가 보수/미입력';
    const date = document.getElementById('maintDate')?.value || '-';
    const amount = parseAccValue(document.getElementById('maintAmt'));
    const memo = document.getElementById('maintMemo')?.value.trim() || '메모 없음';
    const photoMemo = document.getElementById('maintPhotoMemo')?.value.trim() || '사진 메모 없음';
    const vatIncluded = document.getElementById('maintVatIncluded')?.checked !== false;
    const reasonTags = state.selectedMaintReasonTags.length
        ? state.selectedMaintReasonTags.map((tag) => html`<span class="maint-rv-tag">${tag}</span>`)
        : html`<span style="font-size:13px; color: var(--text-muted);">선정 이유 없음</span>`;

    container.innerHTML = html`
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:14px; margin-bottom:18px;">
            <div class="maint-rv-cell">
                <div class="maint-cap">작업명</div>
                <div class="maint-big">${name}</div>
            </div>
            <div class="maint-rv-cell">
                <div class="maint-cap">업체</div>
                <div class="maint-big">${company}</div>
            </div>
            <div class="maint-rv-cell">
                <div class="maint-cap">작업 일자</div>
                <div class="maint-mid">${date}</div>
            </div>
            <div class="maint-rv-cell">
                <div class="maint-cap">금액</div>
                <div class="maint-mid">${formatNumber(amount || 0)}원 · ${vatIncluded ? 'VAT 포함' : 'VAT 별도'}</div>
            </div>
        </div>
        <div style="margin-bottom:18px;">
            <div style="font-size:12px; color: var(--text-muted); margin-bottom:8px;">업체 선정 이유</div>
            <div class="maint-chips">${reasonTags}</div>
        </div>
        <div class="maint-rv-cell maint-rv-note"><b>필요성</b><br>${memo}</div>
        <div class="maint-rv-cell maint-rv-note"><b>사진 메모</b><br>${photoMemo}</div>
        <div class="maint-rv-foot">작업 전 ${(state.currentMaintBeforePhotos || []).length}장 / 작업 후 ${(state.currentMaintAfterPhotos || []).length}장 / 첨부파일 ${(state.currentMaintFiles || []).length}개</div>
    `;
}

function syncMaintStepUI() {
    const current = state.currentMaintStep || 1;
    const titles = {
        1: '기본 정보 입력',
        2: '현장 기록',
        3: '최종 확인'
    };
    [1, 2, 3].forEach((step) => {
        const section = document.getElementById(`maintStep${step}`);
        if (section) section.style.display = current === step ? 'block' : 'none';
    });
    const progressBar = document.getElementById('maintStepProgressBar');
    if (progressBar) progressBar.style.width = `${(current / 3) * 100}%`;
    const badge = document.getElementById('maintStepBadge');
    if (badge) badge.textContent = `STEP ${current} / 3`;
    const titleEl = document.getElementById('maintFormTitle');
    if (titleEl) titleEl.textContent = titles[current];
    const subtitleEl = document.getElementById('maintFormSubtitle');
    if (subtitleEl) {
        subtitleEl.textContent = '';
        subtitleEl.style.display = 'none';
    }
    const prevBtn = document.getElementById('maintPrevStepBtn');
    const nextBtn = document.getElementById('maintNextStepBtn');
    const submitBtn = document.getElementById('maintSubmitBtn');
    if (prevBtn) {
        prevBtn.style.display = 'inline-flex';
        prevBtn.disabled = current === 1;
        prevBtn.style.opacity = current === 1 ? '0.45' : '1';
        prevBtn.style.pointerEvents = current === 1 ? 'none' : 'auto';
    }
    if (nextBtn) nextBtn.style.display = current < 3 ? 'inline-flex' : 'none';
    if (submitBtn) submitBtn.style.display = current === 3 ? 'inline-flex' : 'none';
    if (current === 3) renderMaintReviewSummary();
}

function openMaintWizard() {
    clearMaintForm();
    const drawerTitle = document.getElementById('maintDrawerTitle');
    if (drawerTitle) drawerTitle.textContent = '새 작업 기록';
    setMaintDrawerOpen(true);
}

function nextMaintStep() {
    if ((state.currentMaintStep || 1) === 1) {
        const name = document.getElementById('maintName')?.value.trim();
        const date = document.getElementById('maintDate')?.value;
        if (!name || !date) {
            uiAlert('STEP 1에서 작업명과 날짜를 먼저 입력해주세요.');
            return;
        }
    }
    if ((state.currentMaintStep || 1) < 3) {
        state.currentMaintStep += 1;
        syncMaintStepUI();
    }
}

function prevMaintStep() {
    if ((state.currentMaintStep || 1) > 1) {
        state.currentMaintStep -= 1;
        syncMaintStepUI();
    }
}

function toggleMaintCardDetail(id) {
    if (!id) return;
    const restoreFocus = document.activeElement?.classList.contains('maint-row-name') && document.activeElement.dataset.id === id;
    if (state.expandedMaintIds.includes(id)) {
        state.expandedMaintIds = state.expandedMaintIds.filter((item) => item !== id);
    } else {
        state.expandedMaintIds = [...state.expandedMaintIds, id];
    }
    renderMaintHistoryList();
    if (restoreFocus) document.querySelector(`.maint-row-name[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}

function renderMaintHistoryList() {
    const listEl = document.getElementById('maintHistoryList');
    if (!listEl) return;
    if (!state.maintHistoryData.length) {
        listEl.innerHTML = html`<div class="maint-empty-state">등록된 보수 이력이 없습니다.</div>`;
        return;
    }

    const rows = state.maintHistoryData.map((item) => {
        const expanded = state.expandedMaintIds.includes(item.id);
        const reasonTags = Array.isArray(item.reasonTags) ? item.reasonTags : [];
        const beforePhotos = Array.isArray(item.beforePhotos) ? item.beforePhotos : [];
        const afterPhotos = Array.isArray(item.afterPhotos) ? item.afterPhotos : [];
        const files = Array.isArray(item.files) ? item.files : [];
        const vatLabel = item.vatIncluded === false ? 'VAT 별도' : 'VAT 포함';
        // 결재(지출품의서)에서 자동 등록된 항목 — 업체·금액이 비어 있는 게 정상이라
        // '자가 보수'/'0원' 으로 보이면 사실과 다르게 읽힌다 → 미입력임을 그대로 표시.
        const isAuto = item.autoFromApproval === true;
        const companyLabel = (item.company || '').trim() || (isAuto ? '업체 미입력' : '자가 보수');
        const amountLabel = (isAuto && !Number(item.amount)) ? '금액 미입력' : formatNumber(item.amount || 0) + '원';
        // 안내 박스는 아직 빈 칸이 남았을 때만. isAuto만 보면 소장이 다 채운 뒤에도 영원히 남는다
        // (addMaintHistory의 update가 autoFromApproval을 지우지 않는다).
        const isAutoNeedsFill = isAuto && (!Number(item.amount) || !(item.company || '').trim());
        const dateLabel = item.date ? dateKo(item.date) : '-';
        const category = reasonTags.length ? reasonTags[0] : '기타';

        const fileLinks = files.map((url, idx) => {
            const name = maintFileName(url, idx);
            const displayName = name.length > 18 ? name.substring(0, 15) + '...' : name;
            return /^https:\/\//.test(url || '')
                ? html`<a href="${url}" target="_blank" rel="noopener noreferrer" style="padding:6px 10px; border-radius: var(--ds-radius-input); background:var(--ds-bg); color:var(--ds-accent); font-size:12px; font-weight:500;">${displayName}</a>`
                : html`<span style="padding:6px 10px; border-radius: var(--ds-radius-input); background:var(--ds-bg); color:var(--text-sub); font-size:12px;">${displayName}</span>`;
        });
        const beforeImages = beforePhotos.map((src) => html`<img src="${src}" data-action="openImageViewer" class="maint-d-img">`);
        const afterImages = afterPhotos.map((src) => html`<img src="${src}" data-action="openImageViewer" class="maint-d-img">`);

        return html`<div class="maint-record-item">
            <div class="maint-record-row">
                <div class="maint-row-date">${dateLabel}</div>
                <div class="maint-row-info">
                    <button type="button" class="maint-row-name" data-action="toggleMaintCardDetail" data-id="${item.id}" aria-expanded="${expanded}">${item.name || '보수 작업'}</button>
                    <div class="maint-row-company">${companyLabel}${isAuto ? html`<span class="maint-auto-label">결재 자동</span>` : ''}</div>
                </div>
                <div class="maint-row-amount">${amountLabel}</div>
                <div class="maint-row-cat">
                    <span class="maint-row-cat-chip">${category}</span>
                </div>
                    <div class="maint-row-actions">
                        <button class="maint-row-act-btn" type="button" data-action="editMaintHistory" data-id="${item.id}">수정</button>
                        <button class="maint-row-act-btn danger" type="button" data-action="deleteMaintHistory" data-id="${item.id}">삭제</button>
                    </div>
            </div>
            ${expanded ? html`<div class="maint-record-detail">
                <div style="font-size:13px; color:var(--ds-text-sub);">
                    ${vatLabel} · ${reasonTags.length ? reasonTags.join(' · ') : '선정 이유 없음'} · 메모: ${item.memo || '없음'}
                </div>
                ${isAutoNeedsFill ? html`<div class="maint-auto-note">지출품의서로 자동으로 만든 항목입니다. 수정을 눌러 빠진 칸(${[!Number(item.amount) && '금액', !(item.company || '').trim() && '업체'].filter(Boolean).join('·')})을 채워 주세요.</div>` : ''}
                ${(beforePhotos.length || afterPhotos.length) ? html`<div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-top:12px;">
                    <div>
                        <div class="maint-cap">작업 전 사진 (${beforePhotos.length}장)</div>
                        <div class="maint-d-grid">${beforeImages.length ? beforeImages : html`<div class="maint-d-none">없음</div>`}</div>
                    </div>
                    <div>
                        <div class="maint-cap">작업 후 사진 (${afterPhotos.length}장)</div>
                        <div class="maint-d-grid">${afterImages.length ? afterImages : html`<div class="maint-d-none">없음</div>`}</div>
                    </div>
                </div>` : ''}
                ${fileLinks.length ? html`<div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:12px;">${fileLinks}</div>` : ''}
                ${(!beforePhotos.length && !afterPhotos.length && !fileLinks.length) ? html`<div class="maint-d-none" style="margin-top:6px;">첨부된 사진·파일 없음</div>` : ''}
            </div>` : ''}
        </div>`;
    });
    listEl.innerHTML = html`${rows}`;
}

function renderMaintVendorSummaryList() {
    const listEl = document.getElementById('maintVendorSummaryList');
    if (!listEl) return;
    const groups = new Map();
    (state.maintHistoryData || []).forEach((item) => {
        const key = (item.company || '').trim() || '자가 보수';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    });
    const summary = [...groups.entries()]
        .map(([company, items]) => {
            const sorted = [...items].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
            const recentCount = sorted.filter((entry) => {
                if (!entry.date) return false;
                const diff = (Date.now() - new Date(entry.date).getTime()) / (1000 * 60 * 60 * 24);
                return diff >= 0 && diff <= 90;
            }).length;
            return { company, items: sorted, total: sorted.length, recentCount };
        })
        .sort((a, b) => b.total - a.total || a.company.localeCompare(b.company, 'ko'));

    if (!summary.length) {
        listEl.innerHTML = html`<div class="maint-empty-state">업체 이력이 아직 없습니다.</div>`;
        return;
    }

    const cards = summary.map((group) => html`<div class="maint-vendor-card">
        <div class="maint-v-head">
            <div style="min-width:0;">
                <div style="font-size:18px; font-weight:800; color:var(--text-main); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${group.company}</div>
                <div class="maint-v-sub">누적 ${group.total}건 · 최근 ${group.items[0].date || '-'}</div>
            </div>
            <span class="maint-pill${group.recentCount >= 2 ? ' is-hot' : ''}">3개월 내 ${group.recentCount}건</span>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:12px;">
            <span class="maint-pill">최근 작업 ${group.items[0].name || '-'}</span>
        </div>
        <div style="margin-top:16px; display:flex; justify-content:flex-end;">
            <button class="btn outline" type="button" data-action="applyMaintVendor" data-company="${group.company}" style="height:38px; padding:0 14px; border-radius: var(--ds-radius-card); font-size:13px;">이 업체로 기록</button>
        </div>
    </div>`);
    listEl.innerHTML = html`${cards}`;
}

function applyMaintVendor(company) {
    openMaintWizard();
    const companyInput = document.getElementById('maintCompany');
    if (companyInput) companyInput.value = company || '';
    renderMaintVendorHistory(company || '');
}

async function addMaintHistory() {
    const editingId = document.getElementById('editingMaintId').value;
    const name = document.getElementById('maintName').value.trim();
    const company = document.getElementById('maintCompany').value.trim();
    const date = document.getElementById('maintDate').value;
    const amount = parseAccValue(document.getElementById('maintAmt'));
    const memo = document.getElementById('maintMemo').value.trim();
    const photoMemo = document.getElementById('maintPhotoMemo').value.trim();
    const vatIncluded = document.getElementById('maintVatIncluded').checked;
    const reasonTags = [...state.selectedMaintReasonTags];

    if (!name || !date) return uiAlert('작업명과 날짜를 입력해주세요.');

    showLoading('사진 및 파일 업로드 중...');
    try {
        const beforePhotoUrls = await uploadPhotosToStorage(state.currentMaintBeforePhotos, 'maintHistory/before');
        const afterPhotoUrls = await uploadPhotosToStorage(state.currentMaintAfterPhotos, 'maintHistory/after');
        const fileUrls = await uploadFilesToStorage(state.currentMaintFiles, 'maintHistory');
        showLoading(editingId ? '수정 중...' : '등록 중...');
        const data = {
            name: name, company: company, date: date, amount: amount, memo: memo,
            photoMemo: photoMemo,
            vatIncluded: vatIncluded,
            reasonTags: reasonTags,
            beforePhotos: beforePhotoUrls,
            afterPhotos: afterPhotoUrls,
            files: fileUrls,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        };
        if (editingId) {
            await aptCol('maintHistory').doc(editingId).update(data);
            uiAlert('보수 이력이 수정되었습니다.');
        } else {
            data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
            await aptCol('maintHistory').add(data);
            uiAlert('보수 이력이 등록되었습니다.');
        }
        clearMaintForm();
        setMaintDrawerOpen(false);
    } catch (e) {
        uiAlert('저장 오류: ' + escHtml(e.message));
        console.error(e);
    } finally { hideLoading(); }
}

function clearMaintForm() {
    ['maintName', 'maintCompany', 'maintDate', 'maintAmt', 'maintMemo', 'maintPhotoMemo', 'editingMaintId'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    const vatEl = document.getElementById('maintVatIncluded');
    if (vatEl) vatEl.checked = true;
    state.currentMaintFiles = [];
    state.currentMaintBeforePhotos = [];
    state.currentMaintAfterPhotos = [];
    state.selectedMaintReasonTags = [];
    state.currentMaintStep = 1;
    state.currentMaintListTab = state.currentMaintListTab || 'records';
    renderMaintFileList();
    renderMaintPhotoPreview('before');
    renderMaintPhotoPreview('after');
    setMaintReasonTagStyles();
    renderMaintVendorHistory('');
    renderMaintReviewSummary();
    syncMaintStepUI();
}

function cancelMaintEdit() {
    clearMaintForm();
    setMaintDrawerOpen(false);
}

function editMaintHistory(id) {
    aptCol('maintHistory').doc(id).get().then(doc => {
        if (!doc.exists) return;
        openMaintWizard();
        const drawerTitle = document.getElementById('maintDrawerTitle');
        if (drawerTitle) drawerTitle.textContent = '보수 이력 수정';
        const d = doc.data();
        document.getElementById('maintName').value = d.name || '';
        document.getElementById('maintCompany').value = d.company || '';
        document.getElementById('maintDate').value = d.date || '';
        document.getElementById('maintAmt').value = d.amount ? formatNumber(d.amount) + '원' : '';
        document.getElementById('maintMemo').value = d.memo || '';
        document.getElementById('maintPhotoMemo').value = d.photoMemo || '';
        document.getElementById('maintVatIncluded').checked = d.vatIncluded !== false;
        document.getElementById('editingMaintId').value = id;
        state.currentMaintFiles = d.files || [];
        state.currentMaintBeforePhotos = d.beforePhotos || [];
        state.currentMaintAfterPhotos = d.afterPhotos || [];
        state.selectedMaintReasonTags = Array.isArray(d.reasonTags) ? [...d.reasonTags] : [];
        renderMaintFileList();
        renderMaintPhotoPreview('before');
        renderMaintPhotoPreview('after');
        setMaintReasonTagStyles();
        renderMaintVendorHistory(d.company || '');
        renderMaintReviewSummary();
        changeTab('tabMaint');
    });
}

function deleteMaintHistory(id) {
    // 결재에서 자동 생성된 항목만 내부적으로 툼스톤 처리해 다음 로그인에 되살아나지 않게
    // 한다 (maintAutogen.removeMaintRecord 주석 참고). 자동 생성분은 "지워도 또 오겠지"라고
    // 생각하고 지울 수 있어, 되돌아오지 않는다는 것만 확인 문구에서 미리 알린다.
    const target = (state.maintHistoryData || []).find(d => d.id === id);
    const confirmMsg = (target && target.autoFromApproval === true)
        ? '보수 이력을 삭제할까요?<br><span class="modal-note">결재에서 자동으로 만든 항목이라, 지우면 다시 만들어지지 않아요.</span>'
        : '보수 이력을 삭제할까요?';
    uiConfirm({ msg: confirmMsg, ok: '삭제' }, async () => {
        showLoading('삭제 중...');
        try {
            const maintCol = aptCol('maintHistory');
            await removeMaintRecord(id, {
                docRef: (docId) => maintCol.doc(docId),
                serverTimestamp: () => firebase.firestore.FieldValue.serverTimestamp()
            });
        }
        catch (e) { uiAlert('오류: ' + escHtml(e.message)); } finally { hideLoading(); }
    });
}

export { initDashboardListeners, resolveComplaintFromDash, setSafetyFilter, toggleSafetyAddForm, addSafetyCheck, editSafetyCheck, cancelSafetyEdit, deleteSafetyCheck, completeSafetyCheck, reopenSafetyCheck, handleMaintFiles, renderMaintFileList, removeMaintFile, handleMaintPhotoFiles, removeMaintPhoto, openMaintPhotoPicker, toggleMaintPickPhoto, confirmMaintPhotoPick, closeMaintPhotoPicker, toggleMaintReasonTag, renderMaintVendorHistory, openMaintWizard, nextMaintStep, prevMaintStep, toggleMaintCardDetail, applyMaintVendor, addMaintHistory, clearMaintForm, cancelMaintEdit, editMaintHistory, deleteMaintHistory, setMaintListTab };
