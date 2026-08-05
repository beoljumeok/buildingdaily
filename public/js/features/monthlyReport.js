// ============================================
// 월별 활동 보고서 (시안 C)
//   회의에서 회장님 앞에 종이로 내미는 "이번 달 한 일" 자료.
//   페인포인트: 지출 정당화(#1) + 사고 방패막이(#6).
// ============================================
import { state } from '../store.js';
import { aptCol } from '../api/firebase.js';
import { html, escHtml, uiAlert, showLoading, hideLoading, openImageViewer } from '../utils/dom.js';
import { formatNumber } from '../utils/date.js';
import { isVisibleMaint } from './maintAutogen.js';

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
    // 8l 툴바의 현재 월 라벨(인쇄 영역 밖 — 화면 전용)
    const monthLbl = document.getElementById('monthlyReportMonthLabel');
    if (monthLbl) monthLbl.textContent = formatMonthLabel(monthStr);

    const aptName = state.currentAptName || '한빛프라자';
    const aptEl = document.getElementById('monthlyReportApt');
    if (aptEl) aptEl.textContent = aptName;

    showLoading('월별 보고서 불러오는 중...');
    try {
        // 전체 컬렉션을 받아 클라이언트에서 거르던 방식 → 해당 월(date 문자열) 범위만 서버 쿼리.
        // date 필드는 모두 YYYY-MM-DD 문자열이라 worklog.js와 동일하게 '-01'~'-31'로 잘라낸다.
        // (단일 필드 범위 쿼리라 복합 인덱스 불필요. 아래 filterByMonth가 한 번 더 검증해 안전망 역할.)
        const startDate = monthStr + '-01';
        const endDate = monthStr + '-31';
        const monthQuery = (col) => aptCol(col)
            .where('date', '>=', startDate)
            .where('date', '<=', endDate)
            .get();
        const [complaintsSnap, worklogsSnap, maintSnap, meetingsSnap, approvalsSnap] = await Promise.all([
            monthQuery('complaints'),
            monthQuery('workLogs'),
            monthQuery('maintHistory'),
            monthQuery('meetings'),
            monthQuery('approvals'),
        ]);

        const complaints = filterByMonth(complaintsSnap, monthStr);
        const worklogs = filterByMonth(worklogsSnap, monthStr);
        // 보수 이력만 툼스톤 제외 (dashMaint 구독과 별개의 읽기 경로라 여기서 따로 걸러야 한다).
        // filterByMonth 자체는 민원·업무일지·회의록도 함께 쓰므로 건드리지 않는다.
        // 이 한 줄이 요약 건수·보수 섹션·사진 갤러리·인쇄본(state.reportData)까지 전부 덮는다.
        const maint = filterByMonth(maintSnap, monthStr).filter(isVisibleMaint);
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

        // 인쇄용으로도 쓰일 데이터 보관
        state.reportData = { complaints, worklogs, maint, meetings, approvedExpenses, monthStr };

        renderSummary({ complaints, worklogs, maint, meetings, approvedExpenses });
        renderApprovedExpenses(approvedExpenses);
        renderMaintSection(maint);
        renderPhotoGallery({ complaints, worklogs, maint, meetings, approvedExpenses });

        // 13d: 빈 달은 '0건' 카드 나열 대신 안내 한 줄 + 오늘 적기 버튼
        const total = complaints.length + worklogs.length + maint.length + meetings.length + approvedExpenses.length;
        const emptyEl = document.getElementById('monthlyReportEmpty');
        const printArea = document.getElementById('monthlyReportPrintArea');
        if (emptyEl && printArea) {
            const emptyTitle = document.getElementById('monthlyReportEmptyTitle');
            if (emptyTitle) emptyTitle.textContent = `${Number(monthStr.split('-')[1])}월엔 아직 기록이 없어요`;
            emptyEl.style.display = total ? 'none' : 'block';
            printArea.style.display = total ? '' : 'none';
        }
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
    // 13d 카드 구성: 민원은 완결 수 병기, 회의 카드 대신 현장 사진.
    // 시안의 '지출 금액' 카드는 지출품의가 첨부(엑셀 캡처) 기반이라 금액 데이터가 없어 건수 유지
    const resolved = complaints.filter(c => c.status === '완료').length;
    const photoCount = collectMonthPhotos({ complaints, worklogs, maint, meetings, approvedExpenses }).length;

    // S5 이후 점검만 있는 날은 content 빈 workLogs 문서가 생김 — 일지 건수는 내용 있는 것만 (모아보기와 동일 기준)
    const logCount = worklogs.filter(w => w.content && String(w.content).trim()).length;

    const cards = [
        { label: '업무일지', value: logCount + '건', sub: '작성' },
        { label: '민원 (완결)', value: `${complaints.length} (${resolved})`, sub: '접수 (완결)' },
        { label: '결재 완료 지출', value: approvedExpenses.length + '건', sub: '승인 완료' },
        { label: '시설 보수', value: maint.length + '건', sub: formatNumber(maintTotal) + '원' },
        { label: '현장 사진', value: photoCount + '장', sub: '전 기록 합산' },
    ];

    el.innerHTML = html`${cards.map(c => html`
        <div style="background:var(--ds-surface); border:1px solid var(--ds-border); border-radius:var(--ds-radius-card); padding:16px 20px; min-width:0;">
            <div style="font-size:13px; color:var(--ds-text-sub); font-weight:500;">${c.label}</div>
            <div style="font-size:28px; font-weight:700; color:var(--ds-text); margin-top:6px; letter-spacing:-0.5px;">${c.value}</div>
            <div style="font-size:12px; color:var(--ds-text-muted); margin-top:4px;">${c.sub}</div>
        </div>
    `)}`;
}

function renderApprovedExpenses(items) {
    const el = document.getElementById('monthlyReportExpenses');
    if (!el) return;

    const countEl = document.getElementById('monthlyReportExpenseCount');
    if (countEl) countEl.textContent = items.length + '건';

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

    const countEl = document.getElementById('monthlyReportMaintCount');
    if (countEl) {
        const total = items.reduce((s, m) => s + (Number(m.amount) || 0), 0);
        countEl.textContent = items.length + '건' + (items.length ? ' · 합계 ' + formatNumber(total) + '원' : '');
    }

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

// 월 데이터 전체에서 사진 수집 — 갤러리와 13d 요약 카드('현장 사진')가 공유
function collectMonthPhotos({ complaints, worklogs, maint, meetings, approvedExpenses }) {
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
    return collected;
}

// 모든 사진을 한 갤러리에 모음 (출처 라벨 포함, 최대 24장).
function renderPhotoGallery({ complaints, worklogs, maint, meetings, approvedExpenses }) {
    const el = document.getElementById('monthlyReportGallery');
    if (!el) return;

    const collected = collectMonthPhotos({ complaints, worklogs, maint, meetings, approvedExpenses });

    const totalEl = document.getElementById('monthlyReportGalleryCount');
    if (totalEl) totalEl.textContent = collected.length + '장';

    if (!collected.length) {
        el.innerHTML = html`<div style="grid-column:1/-1; padding:24px; text-align:center; color:var(--ds-text-muted); font-size:14px;">이 달에 등록된 사진이 없습니다.</div>`;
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
    const data = state.reportData;
    if (!data) { uiAlert('보고서 데이터를 먼저 불러오세요.'); return; }

    const { complaints, worklogs, maint, meetings, approvedExpenses, monthStr } = data;
    const monthLabel = formatMonthLabel(monthStr);
    const aptName = state.currentAptName || '한빛프라자';
    const today = new Date().toLocaleDateString('ko-KR');

    // 요약 메트릭 (지출품의서엔 금액 필드가 없으므로 지출 합계는 집계하지 않음)
    const maintTotal = maint.reduce((s, m) => s + (Number(m.amount) || 0), 0);
    const complaintsDone = complaints.filter(c => c.status === '완료').length;
    const complaintsOpen = complaints.length - complaintsDone;

    // 사진 모음
    const photos = [];
    const pushAll = (arr, label) => { if (Array.isArray(arr)) arr.forEach(url => { if (typeof url === 'string') photos.push({ url, label }); }); };
    complaints.forEach(c => pushAll(c.photos, '민원'));
    worklogs.forEach(w => { pushAll(w.photos, '일지'); pushAll(w.workPhotos, '일지'); });
    maint.forEach(m => { pushAll(m.beforePhotos, '보수 전'); pushAll(m.afterPhotos, '보수 후'); });
    meetings.forEach(mt => pushAll(mt.photos, '회의'));
    approvedExpenses.forEach(e => pushAll(e.raw?.expPhotos || e.rawData?.expPhotos, '영수증'));

    // 표 행 빌더
    const expenseRows = approvedExpenses.length
        ? approvedExpenses.map((e, i) => {
            const r = e.raw || e.rawData || {};
            return `<tr>
                <td class="dim">${i + 1}</td>
                <td>${escHtml(r.expTitle || '(제목 없음)')}</td>
                <td class="dim">${escHtml(r.expDate || e.date || '')}</td>
            </tr>`;
        }).join('')
        : `<tr><td colspan="3" class="empty">이 달에 결재 완료된 지출이 없습니다.</td></tr>`;

    const maintRows = maint.length
        ? maint.map((m, i) => `<tr>
            <td class="dim">${i + 1}</td>
            <td>${escHtml(m.name || '보수 작업')}</td>
            <td class="dim">${escHtml((m.company || '').trim() || '자가 보수')}</td>
            <td class="dim">${escHtml(m.date || '')}</td>
            <td class="right">${formatNumber(Number(m.amount) || 0)}원</td>
        </tr>`).join('')
        : `<tr><td colspan="5" class="empty">이 달에 진행된 시설 보수가 없습니다.</td></tr>`;

    const photoLimit = 18;
    const photoTiles = photos.slice(0, photoLimit).map(p => `
        <div class="photo-tile">
            <img src="${escHtml(p.url)}" alt="${escHtml(p.label)}">
            <span class="tag">${escHtml(p.label)}</span>
        </div>
    `).join('');
    const photoMore = photos.length > photoLimit
        ? `<div class="photo-more">외 ${photos.length - photoLimit}장</div>`
        : '';

    const photoSection = photos.length
        ? `<h2>현장 사진 <span class="count">${photos.length}장</span></h2>
           <div class="photo-grid">${photoTiles}</div>
           ${photoMore}`
        : '';

    const html = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8">
<title>${escHtml(aptName)} ${escHtml(monthLabel)} 업무 활동 보고</title>
<style>
  @page { size: A4; margin: 16mm 14mm 20mm 14mm; }
  @media print {
    * { -webkit-print-color-adjust: exact !important; color-adjust: exact !important; print-color-adjust: exact !important; }
    body { margin: 0; padding: 0; }
  }
  body {
    font-family: 'Pretendard','Malgun Gothic','맑은 고딕',sans-serif;
    color: #0f172a; font-size: 10.5pt; line-height: 1.55; margin: 0;
  }
  .doc-header {
    display: flex; justify-content: space-between; align-items: flex-end;
    padding-bottom: 12px; border-bottom: 2px solid #0f172a; margin-bottom: 4px;
  }
  .doc-header h1 { font-size: 18pt; font-weight: 700; margin: 0; color: #0f172a; }
  .doc-header .sub { font-size: 9.5pt; color: #64748b; margin-top: 4px; }
  .doc-header .right { text-align: right; font-size: 9.5pt; color: #475569; line-height: 1.7; }
  .doc-header .right b { color: #0f172a; }

  .stamp-row {
    display: flex; justify-content: flex-end; align-items: center; gap: 10px;
    margin-top: 6px; margin-bottom: 22px; font-size: 10pt; color: #475569;
  }
  .stamp-row .stamp-box {
    width: 50px; height: 50px; border: 1.5px solid #0f172a;
    display: inline-flex; align-items: center; justify-content: center;
    font-size: 8pt; color: #94a3b8;
  }

  .summary {
    display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; margin-bottom: 26px;
  }
  .sum-card {
    border: 1px solid #e2e8f0; border-radius: 6px; padding: 12px 14px; background: #fafbfc;
  }
  .sum-card .lbl { font-size: 9pt; color: #64748b; font-weight: 500; }
  .sum-card .val { font-size: 18pt; font-weight: 700; color: #0f172a; margin-top: 2px; letter-spacing: -0.5px; }
  .sum-card .sub { font-size: 9pt; color: #94a3b8; margin-top: 2px; }

  h2 {
    font-size: 12pt; font-weight: 700; color: #0f172a;
    margin: 22px 0 10px 0; padding-bottom: 6px;
    border-bottom: 1px solid #e2e8f0;
    display: flex; align-items: center; gap: 8px;
  }
  h2::before { content: ''; width: 3px; height: 14px; background: #0f172a; display: inline-block; }
  h2 .count { font-size: 9.5pt; color: #64748b; font-weight: 500; }

  table.data { width: 100%; border-collapse: collapse; font-size: 10pt; }
  table.data th {
    background: #f8fafc; color: #475569; font-weight: 600; text-align: left;
    padding: 8px 10px; border-bottom: 1.5px solid #cbd5e1; border-top: 1.5px solid #cbd5e1;
  }
  table.data td {
    padding: 8px 10px; border-bottom: 1px solid #e2e8f0; color: #0f172a;
  }
  table.data td.right { text-align: right; font-variant-numeric: tabular-nums; }
  table.data td.dim { color: #64748b; font-size: 9.5pt; }
  table.data td.empty {
    text-align: center; color: #94a3b8; padding: 18px 10px; font-size: 9.5pt;
  }

  .photo-grid {
    display: grid; grid-template-columns: repeat(6, 1fr); gap: 5px; margin-top: 6px;
  }
  .photo-tile {
    aspect-ratio: 1/1; border: 1px solid #cbd5e1; border-radius: 4px;
    overflow: hidden; position: relative; background: #f1f5f9;
  }
  .photo-tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .photo-tile .tag {
    position: absolute; bottom: 3px; left: 3px;
    background: rgba(15,23,42,0.78); color: white;
    font-size: 7.5pt; font-weight: 600; padding: 1px 5px; border-radius: 8px;
  }
  .photo-more {
    text-align: center; color: #64748b; font-size: 9pt; margin-top: 6px;
  }

  .doc-footer {
    margin-top: 28px; padding-top: 12px; border-top: 1px solid #e2e8f0;
    display: flex; justify-content: space-between; font-size: 9pt; color: #64748b;
  }
</style>
</head>
<body>

<div class="doc-header">
  <div>
    <h1>${escHtml(monthLabel)} 업무 활동 보고</h1>
    <div class="sub">${escHtml(aptName)} 관리사무소</div>
  </div>
  <div class="right">
    <div>보고 기간 &nbsp; <b>${escHtml(monthLabel)}</b></div>
    <div>작 성 자 &nbsp;&nbsp; <b>관리소장 _____________</b></div>
    <div>출 력 일 &nbsp;&nbsp; ${escHtml(today)}</div>
  </div>
</div>

<div class="stamp-row">
  결재 &nbsp;
  <span class="stamp-box">(인)</span>
</div>

<div class="summary">
  <div class="sum-card"><div class="lbl">민원</div><div class="val">${complaints.length}</div><div class="sub">접수 (진행 ${complaintsOpen} / 완료 ${complaintsDone})</div></div>
  <div class="sum-card"><div class="lbl">업무일지</div><div class="val">${worklogs.length}</div><div class="sub">작성</div></div>
  <div class="sum-card"><div class="lbl">결재 완료 지출</div><div class="val">${approvedExpenses.length}</div><div class="sub">승인 완료</div></div>
  <div class="sum-card"><div class="lbl">시설 보수</div><div class="val">${maint.length}</div><div class="sub">${formatNumber(maintTotal)}원</div></div>
  <div class="sum-card"><div class="lbl">회의</div><div class="val">${meetings.length}</div><div class="sub">진행</div></div>
</div>

<h2>결재 완료 지출 <span class="count">${approvedExpenses.length}건</span></h2>
<table class="data">
  <thead>
    <tr>
      <th style="width:5%">#</th>
      <th>항목</th>
      <th style="width:18%">결재일</th>
    </tr>
  </thead>
  <tbody>${expenseRows}</tbody>
</table>

<h2>시설 보수 <span class="count">${maint.length}건${maint.length ? ' · 합계 ' + formatNumber(maintTotal) + '원' : ''}</span></h2>
<table class="data">
  <thead>
    <tr>
      <th style="width:5%">#</th>
      <th>작업명</th>
      <th style="width:20%">업체</th>
      <th style="width:12%">일자</th>
      <th style="width:16%; text-align:right;">금액</th>
    </tr>
  </thead>
  <tbody>${maintRows}</tbody>
</table>

${photoSection}

<div class="doc-footer">
  <div>${escHtml(aptName)} 관리사무소 · 건물데일리</div>
  <div>${escHtml(today)} 출력</div>
</div>

</body>
</html>`;

    const win = window.open('', '_blank');
    win.document.write(html);
    win.document.close();
    // L7: document.close() 후 onload가 안 오는 드문 케이스 — 타이머 폴백 병행 (중복 인쇄 가드)
    let printed = false;
    const go = () => { if (printed) return; printed = true; win.print(); };
    win.onload = go;
    setTimeout(go, 700);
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
