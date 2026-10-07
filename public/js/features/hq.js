// ============================================
// 본사(HQ) 화면 — 오늘의 브리핑 + 현장 상세(읽기 전용)
//   Black/blue operations view, isolated from the site manager UI (#hqScreen).
//   데이터는 전부 functions/hq.js 경유. Firestore·aptCol 직접 접근 없음.
// ============================================
import { state } from '../store.js';
import { html, nl2br } from '../utils/dom.js';
import { dateKo } from '../utils/date.js';
import { fetchHqSites, fetchHqSiteData } from '../api/hq.js';
import { DEMO_ORG, demoSites, demoSiteData, todayISO as demoToday } from './hq-demo.js';
import { classifySummary } from './hqJudge.js';

state.hqOrg = null;        // {id, name}
state.hqSites = [];        // [{aptId, name, type, openComplaints, lastLogDate, todayLogLines, todayComplaints}]
state.hqToday = '';        // 서버가 준 KST 오늘 (클라 시계에 의존하지 않음)
state.hqCurrent = null;    // 열어본 현장 {aptId, name, type, lastLabel, logGroups, complaints}
state.hqTab = 'log';       // 'log' | 'complaint'
state.hqBusy = false;
state.hqDemo = false;      // 데모 계정이면 auth.js가 true로 — 프론트 내장 데이터 사용

// ── 날짜/라벨 유틸 ────────────────────────────────
const WD = '일월화수목금토';
function fmtHeaderDate(iso) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-').map(Number);
    return `${y}년 ${m}월 ${d}일 ${WD[new Date(y, m - 1, d).getDay()]}요일`;
}
function fmtShort(iso) {
    if (!iso) return '';
    const [, m, d] = iso.split('-').map(Number);
    return `${m}월 ${d}일`;
}
function daysSince(dateStr, today) {
    if (!dateStr) return 9999;
    return Math.round((new Date(today) - new Date(dateStr)) / 86400000);
}
function lastLabel(days) {
    if (days >= 9999) return '기록 없음';
    return days === 0 ? '오늘' : days === 1 ? '어제' : `${days}일 전`;
}
// 배지(정상/주의/위험) — 판정 로직은 hqJudge.js의 순수 함수(classifySummary)로 뺐다.
// site 자체가 summary 필드를 이미 펼쳐서 갖고 있으므로 그대로 넘긴다(hasSummary=false면 null 취급).
const BADGE_CLASS = { 정상: 'normal', 주의: 'warning', 위험: 'danger' };
function judgeSite(s, today) {
    return classifySummary(s.hasSummary === false ? null : s, today);
}

// ── 데이터 로드 ────────────────────────────────
export async function onHqEnter() {
    // 데모 모드(본사 데모 계정) — 프론트 내장 데이터, 백엔드 호출 없음(오프라인에서도 시연 가능)
    if (state.hqDemo) {
        state.hqOrg = DEMO_ORG;
        state.hqSites = demoSites();
        state.hqToday = demoToday();   // KST — 데모 데이터와 같은 '오늘'로 판정해야 배지가 안 틀어진다
        state.hqCurrent = null;
        renderHq();
        return;
    }
    if (state.hqBusy) return;
    state.hqBusy = true;
    renderHq();
    try {
        const data = await fetchHqSites();
        state.hqOrg = data.org;
        state.hqSites = data.sites || [];
        state.hqToday = data.today || new Date().toISOString().slice(0, 10);
    } catch (e) {
        console.error('본사 현장 목록 오류:', e);
        renderHqError(e.message);
        state.hqBusy = false;
        return;
    }
    state.hqBusy = false;
    renderHq();
}

export async function openHqSite(el) {
    const aptId = el.dataset.aptId;
    const site = state.hqSites.find(s => s.aptId === aptId);
    if (!aptId || state.hqBusy) return;

    // 데모 모드 — 내장 데이터에서 바로 상세 구성(이미 렌더용 형태)
    if (state.hqDemo) {
        const d = demoSiteData(aptId);
        const days = site ? daysSince(site.lastLogDate, state.hqToday) : 9999;
        state.hqTab = 'log';
        state.hqCurrent = { aptId, name: site ? site.name : aptId, type: site ? site.type : '',
            lastLabel: lastLabel(days), logGroups: d.logGroups, complaints: d.complaints };
        renderHq();
        return;
    }

    state.hqBusy = true;
    state.hqTab = 'log';
    // 상세 로딩 중에도 헤더/이름은 먼저 보이게 placeholder 세팅
    state.hqCurrent = { aptId, name: site ? site.name : aptId, type: site ? site.type : '', lastLabel: '', logGroups: [], complaints: [], loading: true };
    renderHq();
    try {
        const data = await fetchHqSiteData(aptId);
        // 일지: 문서 1개 = 하루치. content의 각 줄이 개별 기록. (시안의 날짜별 그룹 구조와 일치)
        const logGroups = (data.logs || []).map(l => ({
            date: fmtShort(l.date),
            items: (l.content || '').split('\n').map(s => s.trim()).filter(Boolean),
            photoLabel: l.photoCount ? `사진 ${l.photoCount}장` : '',
        })).filter(g => g.items.length);
        const complaints = (data.complaints || []).map(c => ({
            date: fmtShort(c.date),
            content: c.content || c.title || '',
            isDone: c.status === '완료',
            photoLabel: c.photoCount ? `사진 ${c.photoCount}장` : '',
        }));
        const days = site ? daysSince(site.lastLogDate, state.hqToday) : 9999;
        state.hqCurrent = { aptId, name: site ? site.name : aptId, type: site ? site.type : '', lastLabel: lastLabel(days), logGroups, complaints };
    } catch (e) {
        console.error('본사 현장 열람 오류:', e);
        renderHqError(e.message);
        state.hqBusy = false;
        return;
    }
    state.hqBusy = false;
    renderHq();
}

export function closeHqSite() {
    state.hqCurrent = null;
    renderHq();
}
export function setHqTab(el) {
    state.hqTab = el.dataset.hqtab === 'complaint' ? 'complaint' : 'log';
    renderHq();
}

// ── 렌더 ────────────────────────────────
function hqHeader() {
    return html`<div class="hq-head">
        <div class="hq-head-l">
            <span class="hq-brandname">건물데일리</span>
            <span class="hq-badge">본사 관제</span>
        </div>
        <div class="hq-head-r">
            <span class="hq-date">${fmtHeaderDate(state.hqToday)}</span>
            <span class="hq-org">${state.hqOrg ? state.hqOrg.name : '위탁관리 본사'}</span>
            <button type="button" class="hq-logout" data-action="doLogout">로그아웃</button>
        </div>
    </div>`;
}

function renderHqError(msg) {
    const root = document.getElementById('hqView');
    if (root) root.innerHTML = html`${hqHeader()}<div class="hq-body"><div class="hq-empty">${msg || '불러오지 못했습니다.'}</div></div>`;
}

export function renderHq() {
    const root = document.getElementById('hqView');
    if (!root) return;

    // ── 현장 상세 ──
    if (state.hqCurrent) {
        const c = state.hqCurrent;
        const isLog = state.hqTab === 'log';
        const logCount = c.logGroups.reduce((n, g) => n + g.items.length, 0);
        const meta = [c.type, '관리소장님', `마지막 기록 ${c.lastLabel || '-'}`].filter(Boolean).join(' · ');

        let body;
        if (c.loading) {
            body = html`<div class="hq-empty">불러오는 중…</div>`;
        } else if (isLog) {
            body = c.logGroups.length ? html`${c.logGroups.map(g => html`
                <div class="hq-grp">
                    <span class="hq-grp-date">${dateKo(g.date)}</span>
                    <span class="hq-grp-cnt">${g.items.length}건${g.photoLabel ? ' · ' + g.photoLabel : ''}</span>
                    <span class="hq-grp-line"></span>
                </div>
                ${g.items.map(t => html`<div class="hq-logitem"><span class="hq-dot"></span><span class="hq-logtext">${t}</span></div>`)}
            `)}` : html`<div class="hq-empty">기록된 업무일지가 없습니다.</div>`;
        } else {
            body = c.complaints.length ? html`${c.complaints.map(m => html`
                <div class="hq-comp">
                    <div class="hq-comp-date">${dateKo(m.date)}</div>
                    <div class="hq-comp-main">
                        <div class="hq-comp-text">${nl2br(m.content)}</div>
                        <div class="hq-comp-foot">
                            <span class="hq-chip ${m.isDone ? 'done' : 'open'}">${m.isDone ? '완료' : '처리중'}</span>
                            ${m.photoLabel ? html`<span class="hq-comp-photo">${m.photoLabel}</span>` : ''}
                        </div>
                    </div>
                </div>`)}` : html`<div class="hq-empty">접수된 민원이 없습니다.</div>`;
        }

        root.innerHTML = html`${hqHeader()}
            <div class="hq-body">
                <div class="hq-detail">
                    <div class="hq-dt-top">
                        <div>
                            <div class="hq-dt-name">${c.name}</div>
                            <div class="hq-dt-meta">${meta}</div>
                        </div>
                        <button type="button" class="hq-back" data-action="closeHqSite">‹ 현장 목록</button>
                    </div>
                    <div class="hq-tabs">
                        <button type="button" class="hq-tab ${isLog ? 'on' : ''}" aria-pressed="${isLog ? 'true' : 'false'}" data-action="setHqTab" data-hqtab="log">업무일지 ${logCount}</button>
                        <button type="button" class="hq-tab ${!isLog ? 'on' : ''}" aria-pressed="${isLog ? 'false' : 'true'}" data-action="setHqTab" data-hqtab="complaint">민원 ${c.complaints.length}</button>
                    </div>
                    <div class="hq-dt-body">${body}</div>
                </div>
            </div>`;
        return;
    }

    // ── 오늘의 브리핑 (목록) ──
    if (state.hqBusy && !state.hqSites.length) {
        root.innerHTML = html`${hqHeader()}<div class="hq-body"><div class="hq-empty">불러오는 중…</div></div>`;
        return;
    }
    if (!state.hqSites.length) {
        root.innerHTML = html`${hqHeader()}<div class="hq-body"><div class="hq-empty">연결된 현장이 없습니다.<br>본사 관리자에게 현장 등록을 요청해 주세요.</div></div>`;
        return;
    }

    const today = state.hqToday;
    const sites = state.hqSites;

    const nActive = sites.filter(s => s.todayLogLines > 0).length;
    const nNewComp = sites.reduce((a, s) => a + (s.todayComplaints || 0), 0);
    // 있는 것만 말한다 — 예전엔 일지가 0이어도 "0개 현장에서 업무일지가 올라왔고"가 나왔다.
    const sumParts = [];
    if (nActive)  sumParts.push(`${nActive}개 현장에서 기록`);
    if (nNewComp) sumParts.push(`새 민원 ${nNewComp}건`);
    const summary = sumParts.length ? '오늘 ' + sumParts.join(' · ') : '아직 오늘 올라온 기록이 없어요.';

    // Keep the priority section short; the full inventory remains reachable below.
    // 위험 먼저, 그 다음 주의, 같은 등급이면 이름순.
    const judged = sites.map(s => ({ ...s, judge: judgeSite(s, today) }));
    const LEVEL_ORDER = { 위험: 0, 주의: 1, 정상: 2 };
    const ordered = [...judged]
        .sort((a, b) => LEVEL_ORDER[a.judge.level] - LEVEL_ORDER[b.judge.level] || a.name.localeCompare(b.name, 'ko'));
    const attention = ordered
        .filter(s => s.judge.level !== '정상')
        .slice(0, 5);
    const nDanger = judged.filter(s => s.judge.level === '위험').length;
    const nWarning = judged.filter(s => s.judge.level === '주의').length;

    // 오늘 있었던 일 — 오늘 기록/민원이 있는 현장
    const feedAll = sites
        .filter(s => s.todayLogLines > 0 || s.todayComplaints > 0)
        .map(s => ({ ...s, summary: [
            s.todayLogLines ? `업무일지 ${s.todayLogLines}건` : '',
            // 건수만으로는 "오늘 뭐 있었나"를 알 수 없어 현장을 다 눌러 봐야 했다 — 제목을 붙인다.
            // ★제목뿐이다(본문 금지). 두 건 넘으면 첫 건 + "외 N건".
            s.todayComplaints
                ? (s.todayComplaintTitles && s.todayComplaintTitles.length
                    ? `새 민원 — ${s.todayComplaintTitles[0]}` +
                      (s.todayComplaints > 1 ? ` 외 ${s.todayComplaints - 1}건` : '')
                    : `새 민원 ${s.todayComplaints}건`)
                : '',
        ].filter(Boolean).join(' · ') }));
    const feed = feedAll.slice(0, 12);
    const feedMore = feedAll.length - 12;

    // 유형(상가/오피스텔/…)은 '구분'일 때만 값이 있다. 보이는 카드가 전부 같은 유형이면
    // 다섯 줄에 같은 글자가 반복될 뿐이라 감춘다(2026-08-22).
    const showType = new Set(attention.map(s => s.type).filter(Boolean)).size > 1;
    const attnCards = attention.map(s => html`<button type="button" class="hq-card" data-action="openHqSite" data-apt-id="${s.aptId}">
        <span class="hq-card-top">
            <span class="hq-card-title">
                <span class="hq-card-name">${s.name}</span>
                <span class="hq-badge-lvl ${BADGE_CLASS[s.judge.level]}">${s.judge.level}</span>
            </span>
            <span class="hq-arr" aria-hidden="true">›</span>
        </span>
        ${showType && s.type ? html`<span class="hq-card-type">${s.type}</span>` : ''}
        <span class="hq-card-note">${s.judge.reasons.join(' · ')}</span>
    </button>`);

    const feedRows = feed.map(s => html`<button type="button" class="hq-row" data-action="openHqSite" data-apt-id="${s.aptId}">
        <span class="hq-row-when">오늘</span>
        <span class="hq-row-name">${s.name}</span>
        <span class="hq-row-sum">${s.summary}</span>
        <span class="hq-arr" aria-hidden="true">›</span>
    </button>`);

    const siteRows = ordered.map(s => html`<tr>
        <td><button type="button" class="hq-site-link" data-action="openHqSite" data-apt-id="${s.aptId}">${s.name}<span aria-hidden="true">›</span></button>
            ${s.type ? html`<span class="hq-site-type">${s.type}</span>` : ''}
            <span class="hq-site-mobile">미해결 ${s.hasSummary === false ? '집계 없음' : (s.openComplaints || 0) + '건'}</span></td>
        <td><span class="hq-badge-lvl ${BADGE_CLASS[s.judge.level]}">${s.judge.level}</span></td>
        <td class="hq-site-reason">${s.judge.reasons.join(' · ')}</td>
        <td class="hq-table-number">${s.hasSummary === false ? '—' : (s.openComplaints || 0) + '건'}</td>
        <td class="hq-table-last">${lastLabel(daysSince(s.lastLogDate, today))}</td>
    </tr>`);

    root.innerHTML = html`${hqHeader()}
        <div class="hq-body">
            <div class="hq-overview-head"><h1 class="hq-title">현장 현황</h1><div class="hq-summary">${summary}</div></div>
            <dl class="hq-metrics">
                <div><dt>전체 현장</dt><dd>${sites.length}<span>곳</span></dd></div>
                <div><dt>오늘 기록</dt><dd>${nActive}<span>곳</span></dd></div>
                <div class="hq-metric-danger"><dt>위험</dt><dd>${nDanger}<span>곳</span></dd></div>
                <div class="hq-metric-warning"><dt>주의</dt><dd>${nWarning}<span>곳</span></dd></div>
            </dl>
            <h2 class="hq-sec-t">우선 확인할 현장 <span>${attention.length}곳</span></h2>
            ${attention.length ? html`<div class="hq-grid">${attnCards}</div>`
                : html`<div class="hq-empty">오늘은 모든 현장이 정상이에요.</div>`}
            <h2 class="hq-sec-t">전체 현장 <span>${sites.length}곳</span></h2>
            <div class="hq-table-wrap"><table class="hq-site-table">
                <caption>전체 현장 상태 및 마지막 기록</caption>
                <thead><tr><th scope="col">현장명</th><th scope="col">상태</th><th scope="col">확인 사항</th><th scope="col">미해결 민원</th><th scope="col">최근 기록</th></tr></thead>
                <tbody>${siteRows}</tbody>
            </table></div>
            ${feed.length ? html`
                <h2 class="hq-sec-t">오늘 올라온 기록 <span>${feedAll.length}곳</span></h2>
                <div class="hq-feed">
                    ${feedRows}
                    ${feedMore > 0 ? html`<div class="hq-feed-more">그 외 ${feedMore}개 현장도 오늘 기록을 남겼어요</div>` : ''}
                </div>` : ''}
        </div>`;
}
