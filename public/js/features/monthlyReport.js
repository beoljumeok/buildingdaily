// ============================================
// 월별 활동 보고서 (시안 C)
//   회의에서 회장님 앞에 종이로 내미는 "이번 달 한 일" 자료.
//   페인포인트: 지출 정당화(#1) + 사고 방패막이(#6).
// ============================================
import { state } from '../store.js';
import { aptCol } from '../api/firebase.js';
import { html, escHtml, uiAlert, showLoading, hideLoading, openImageViewer } from '../utils/dom.js';
import { formatNumber } from '../utils/date.js';

// 보고서가 보고 있는 월 (YYYY-MM). 탭 진입 시 이번 달로 초기화.
state.reportMonth = '';

function pad2(n) { return String(n).padStart(2, '0'); }

function getThisMonthStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

function shiftMonthStr(monthStr, delta) {
    const [y, m] = monthStr.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

function formatMonthLabel(monthStr) {
    const [y, m] = monthStr.split('-');
    return `${y}년 ${Number(m)}월`;
}

// 한 컬렉션을 month 필터로 잘라내기 (모든 도큐먼트의 date 필드는 YYYY-MM-DD 문자열).
function filterByMonth(snap, monthStr) {
    const out = [];
    snap.forEach(doc => {
        const d = doc.data();
        const dateStr = d.date || '';
        if (typeof dateStr === 'string' && dateStr.startsWith(monthStr)) {
            out.push({ id: doc.id, ...d });
        }
    });
    return out;
}

async function loadMonthlyReport(monthStr) {
    if (!monthStr) monthStr = getThisMonthStr();
    state.reportMonth = monthStr;

    const titleEl = document.getElementById('monthlyReportTitle');
    if (titleEl) titleEl.textContent = formatMonthLabel(monthStr) + ' 활동 보고';

    const aptName = state.currentAptName || '한빛프라자';
    const aptEl = document.getElementById('monthlyReportApt');
    if (aptEl) aptEl.textContent = aptName;

    showLoading('월별 보고서 불러오는 중...');
    try {
        const [complaintsSnap, worklogsSnap, maintSnap, meetingsSnap, approvalsSnap] = await Promise.all([
            aptCol('complaints').get(),
            aptCol('workLogs').get(),
            aptCol('maintHistory').get(),
            aptCol('meetings').get(),
            aptCol('approvals').get(),
        ]);

        const complaints = filterByMonth(complaintsSnap, monthStr);
        const worklogs = filterByMonth(worklogsSnap, monthStr);
        const maint = filterByMonth(maintSnap, monthStr);
        const meetings = filterByMonth(meetingsSnap, monthStr);

        // 결재 완료 지출 = approvals 중 (vpStatus=='승인' && presStatus=='승인') && rawData.expTitle 존재
        const approvedExpenses = [];
        approvalsSnap.forEach(doc => {
            const d = doc.data();
            const dateStr = d.date || '';
            if (typeof dateStr !== 'string' || !dateStr.startsWith(monthStr)) return;
            if (d.vpStatus !== '승인' || d.presStatus !== '승인') return;
            const raw = d.rawData || {};
            if (!raw.expTitle) return; // 공문은 제외, 지출품의서만
            approvedExpenses.push({ id: doc.id, ...d, raw });
        });

        renderSummary({ complaints, worklogs, maint, meetings, approvedExpenses });
        renderApprovedExpenses(approvedExpenses);
        renderMaintSection(maint);
        renderPhotoGallery({ complaints, worklogs, maint, meetings, approvedExpenses });
    } catch (e) {
        console.error('월별 보고서 로드 오류:', e);
        uiAlert('보고서를 불러오는 중 오류가 발생했습니다: ' + e.message);
    } finally {
        hideLoading();
    }
}

function renderSummary({ complaints, worklogs, maint, meetings, approvedExpenses }) {
    const el = document.getElementById('monthlyReportSummary');
    if (!el) return;

    const maintTotal = maint.reduce((sum, m) => sum + (Number(m.amount) || 0), 0);

    const cards = [
        { label: '민원', value: complaints.length + '건', sub: '접수' },
        { label: '업무일지', value: worklogs.length + '건', sub: '작성' },
        { label: '결재 완료 지출', value: approvedExpenses.length + '건', sub: '승인 완료' },
        { label: '시설 보수', value: maint.length + '건', sub: formatNumber(maintTotal) + '원' },
        { label: '회의', value: meetings.length + '회', sub: '진행' },
    ];

    el.innerHTML = html`${cards.map(c => html`
        <div style="background:var(--ds-surface); border:1px solid var(--ds-border); border-radius:var(--ds-radius-card); padding:18px 20px; min-width:0;">
            <div style="font-size:13px; color:var(--ds-text-sub); font-weight:500;">${c.label}</div>
            <div style="font-size:28px; font-weight:700; color:var(--ds-text); margin-top:6px; letter-spacing:-0.5px;">${c.value}</div>
            <div style="font-size:12px; color:var(--ds-text-muted); margin-top:4px;">${c.sub}</div>
        </div>
    `)}`;
}

function renderApprovedExpenses(items) {
    const el = document.getElementById('monthlyReportExpenses');
    if (!el) return;

    if (!items.length) {
        el.innerHTML = html`<div style="padding:24px; text-align:center; color:var(--ds-text-muted); font-size:14px;">이 달에 결재 완료된 지출이 없습니다.</div>`;
        return;
    }

    const rows = items.map(item => {
        const photos = Array.isArray(item.raw.expPhotos) ? item.raw.expPhotos : [];
        const photoThumbs = photos.slice(0, 4).map((url, idx) => html`
            <img src="${url}" data-action="openImageViewer"
                 style="width:56px; height:56px; object-fit:cover; border-radius:8px; border:1px solid var(--ds-border); cursor:pointer;"
                 alt="영수증 ${idx + 1}">
        `);
        const moreBadge = photos.length > 4
            ? html`<span style="display:inline-flex; align-items:center; justify-content:center; width:56px; height:56px; border-radius:8px; background:var(--ds-chip); color:var(--ds-chip-text); font-size:12px; font-weight:600;">+${photos.length - 4}</span>`
            : '';

        const dateLabel = item.raw.expDate || item.date || '';
        const note = (item.raw.expNote || '').trim();

        return html`<div style="display:grid; grid-template-columns:1fr auto; gap:16px; padding:16px; border-bottom:1px solid var(--ds-divider);">
            <div style="min-width:0;">
                <div style="font-size:15px; font-weight:600; color:var(--ds-text); line-height:1.4;">${item.raw.expTitle || '(제목 없음)'}</div>
                <div style="font-size:12px; color:var(--ds-text-muted); margin-top:4px;">${dateLabel} · 결재 완료</div>
                ${note ? html`<div style="font-size:13px; color:var(--ds-text-sub); margin-top:6px; line-height:1.5; white-space:pre-wrap;">${note}</div>` : ''}
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; max-width:260px;">
                ${photoThumbs.length ? html`${photoThumbs}${moreBadge}` : html`<span style="font-size:12px; color:var(--ds-text-muted); align-self:center;">영수증 없음</span>`}
            </div>
        </div>`;
    });

    el.innerHTML = html`${rows}`;
}

function renderMaintSection(items) {
    const el = document.getElementById('monthlyReportMaint');
    if (!el) return;

    if (!items.length) {
        el.innerHTML = html`<div style="padding:24px; text-align:center; color:var(--ds-text-muted); font-size:14px;">이 달에 진행된 시설 보수가 없습니다.</div>`;
        return;
    }

    const rows = items.map(item => {
        const before = Array.isArray(item.beforePhotos) ? item.beforePhotos : [];
        const after = Array.isArray(item.afterPhotos) ? item.afterPhotos : [];
        const allPhotos = [...before, ...after];
        const thumbs = allPhotos.slice(0, 4).map((url) => html`
            <img src="${url}" data-action="openImageViewer"
                 style="width:56px; height:56px; object-fit:cover; border-radius:8px; border:1px solid var(--ds-border); cursor:pointer;"
                 alt="보수 사진">
        `);
        const moreBadge = allPhotos.length > 4
            ? html`<span style="display:inline-flex; align-items:center; justify-content:center; width:56px; height:56px; border-radius:8px; background:var(--ds-chip); color:var(--ds-chip-text); font-size:12px; font-weight:600;">+${allPhotos.length - 4}</span>`
            : '';

        const company = (item.company || '').trim() || '자가 보수';
        const vatLabel = item.vatIncluded === false ? 'VAT 별도' : 'VAT 포함';

        return html`<div style="display:grid; grid-template-columns:1fr auto; gap:16px; padding:16px; border-bottom:1px solid var(--ds-divider);">
            <div style="min-width:0;">
                <div style="font-size:15px; font-weight:600; color:var(--ds-text); line-height:1.4;">${item.name || '보수 작업'}</div>
                <div style="font-size:12px; color:var(--ds-text-muted); margin-top:4px;">${item.date || ''} · ${company} · ${formatNumber(item.amount || 0)}원 (${vatLabel})</div>
                ${item.memo ? html`<div style="font-size:13px; color:var(--ds-text-sub); margin-top:6px; line-height:1.5; white-space:pre-wrap;">${item.memo}</div>` : ''}
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; max-width:260px;">
                ${thumbs.length ? html`${thumbs}${moreBadge}` : html`<span style="font-size:12px; color:var(--ds-text-muted); align-self:center;">사진 없음</span>`}
            </div>
        </div>`;
    });

    el.innerHTML = html`${rows}`;
}

// 모든 사진을 한 갤러리에 모음 (출처 라벨 포함, 최대 24장).
function renderPhotoGallery({ complaints, worklogs, maint, meetings, approvedExpenses }) {
    const el = document.getElementById('monthlyReportGallery');
    if (!el) return;

    const collected = [];
    const pushAll = (arr, label) => {
        if (!Array.isArray(arr)) return;
        arr.forEach(url => { if (typeof url === 'string') collected.push({ url, label }); });
    };

    complaints.forEach(c => pushAll(c.photos, '민원'));
    worklogs.forEach(w => {
        pushAll(w.photos, '일지');
        pushAll(w.workPhotos, '일지');
    });
    maint.forEach(m => {
        pushAll(m.beforePhotos, '보수 전');
        pushAll(m.afterPhotos, '보수 후');
    });
    meetings.forEach(mt => pushAll(mt.photos, '회의'));
    approvedExpenses.forEach(e => pushAll(e.raw.expPhotos, '영수증'));

    const totalEl = document.getElementById('monthlyReportGalleryCount');
    if (totalEl) totalEl.textContent = collected.length + '장';

    if (!collected.length) {
        el.innerHTML = html`<div style="padding:24px; text-align:center; color:var(--ds-text-muted); font-size:14px;">이 달에 등록된 사진이 없습니다.</div>`;
        return;
    }

    const limit = 24;
    const shown = collected.slice(0, limit);
    const remaining = collected.length - shown.length;

    const tiles = shown.map(item => html`
        <div style="position:relative;">
            <img src="${item.url}" data-action="openImageViewer"
                 style="width:100%; aspect-ratio:1/1; object-fit:cover; border-radius:8px; border:1px solid var(--ds-border); cursor:pointer; display:block;"
                 alt="${item.label}">
            <span style="position:absolute; bottom:6px; left:6px; padding:2px 8px; background:rgba(15,23,42,0.72); color:#fff; font-size:11px; font-weight:600; border-radius:var(--ds-radius-pill);">${item.label}</span>
        </div>
    `);

    const more = remaining > 0
        ? html`<div style="grid-column:1/-1; text-align:center; color:var(--ds-text-muted); font-size:13px; padding:8px 0;">외 ${remaining}장 (전체는 각 화면에서 확인)</div>`
        : '';

    el.innerHTML = html`${tiles}${more}`;
}

function changeReportMonth(delta) {
    const next = shiftMonthStr(state.reportMonth || getThisMonthStr(), Number(delta) || 0);
    loadMonthlyReport(next);
}

function reportToThisMonth() {
    loadMonthlyReport(getThisMonthStr());
}

function printMonthlyReport() {
    const area = document.getElementById('monthlyReportPrintArea');
    if (!area) return;

    const monthLabel = formatMonthLabel(state.reportMonth || getThisMonthStr());
    const aptName = state.currentAptName || '한빛프라자';

    const win = window.open('', '_blank');
    win.document.write(`
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="UTF-8">
            <title>${escHtml(aptName)} ${escHtml(monthLabel)} 활동 보고</title>
            <style>
                @media print {
                    * { -webkit-print-color-adjust: exact !important; color-adjust: exact !important; print-color-adjust: exact !important; }
                    @page { size: A4; margin: 12mm; }
                    body { margin: 0; padding: 0; }
                    .no-print { display: none !important; }
                }
                body { font-family: 'Pretendard','Malgun Gothic','맑은 고딕',sans-serif; color:#0f172a; padding:0; margin:0; }
                .print-wrap { padding: 0 4mm; }
                h1 { font-size: 20px; margin: 0 0 6px 0; }
                h2 { font-size: 15px; margin: 18px 0 10px 0; padding-bottom:6px; border-bottom:1px solid #e5e8eb; }
                .meta { font-size: 12px; color:#64748b; margin-bottom: 18px; }
                .grid { display:grid; grid-template-columns:repeat(5,1fr); gap:8px; margin-bottom:14px; }
                img { max-width: 100%; }
            </style>
        </head>
        <body>
            <div class="print-wrap">
                <h1>${escHtml(aptName)} — ${escHtml(monthLabel)} 활동 보고</h1>
                <div class="meta">출력일: ${new Date().toLocaleDateString('ko-KR')}</div>
                ${area.innerHTML}
            </div>
        </body>
        </html>
    `);
    win.document.close();
    win.onload = () => win.print();
}

// 탭 진입 시 자동 호출 — main.js의 changeTab 핸들러에서 호출.
function onMonthlyReportTabEnter() {
    if (!state.reportMonth) state.reportMonth = getThisMonthStr();
    loadMonthlyReport(state.reportMonth);
}

export {
    loadMonthlyReport,
    changeReportMonth,
    reportToThisMonth,
    printMonthlyReport,
    onMonthlyReportTabEnter,
    getThisMonthStr,
};
