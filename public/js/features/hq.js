// ============================================
// 본사(HQ) 화면 — 오늘의 브리핑 + 현장 상세(읽기 전용)
//   디자인: claude.ai/design "건물데일리 본사 대시보드" 시안을 그대로 구현.
//   Toss 스타일 팔레트 + Pretendard. 소장 화면과 완전 분리(#hqScreen 스코프).
//   데이터는 전부 functions/hq.js 경유. Firestore·aptCol 직접 접근 없음.
// ============================================
import { state } from '../store.js';
import { html, nl2br } from '../utils/dom.js';
import { fetchHqSites, fetchHqSiteData } from '../api/hq.js';
import { DEMO_ORG, demoSites, demoSiteData } from './hq-demo.js';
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
const BADGE_COLOR = { 정상: '#10B981', 주의: '#F59E0B', 위험: '#EF4444' };
function judgeSite(s, today) {
    return classifySummary(s.hasSummary === false ? null : s, today);
}

// ── 데이터 로드 ────────────────────────────────
export async function onHqEnter() {
    // 데모 모드(본사 데모 계정) — 프론트 내장 데이터, 백엔드 호출 없음(오프라인에서도 시연 가능)
    if (state.hqDemo) {
        state.hqOrg = DEMO_ORG;
        state.hqSites = demoSites();
        state.hqToday = new Date().toISOString().slice(0, 10);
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
            <span class="hq-logo"></span>
            <span class="hq-brandname">건물데일리</span>
            <span class="hq-badge">본사</span>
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
                    <span class="hq-grp-date">${g.date}</span>
                    <span class="hq-grp-cnt">${g.items.length}건${g.photoLabel ? ' · ' + g.photoLabel : ''}</span>
                    <span class="hq-grp-line"></span>
                </div>
                ${g.items.map(t => html`<div class="hq-logitem"><span class="hq-dot"></span><span class="hq-logtext">${t}</span></div>`)}
            `)}` : html`<div class="hq-empty">기록된 업무일지가 없습니다.</div>`;
        } else {
            body = c.complaints.length ? html`${c.complaints.map(m => html`
                <div class="hq-comp">
                    <div class="hq-comp-date">${m.date}</div>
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
                        <button type="button" class="hq-tab ${isLog ? 'on' : ''}" data-action="setHqTab" data-hqtab="log">업무일지 ${logCount}</button>
                        <button type="button" class="hq-tab ${!isLog ? 'on' : ''}" data-action="setHqTab" data-hqtab="complaint">민원 ${c.complaints.length}</button>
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
    const summary = (nActive || nNewComp)
        ? `오늘 ${nActive}개 현장에서 업무일지가 올라왔고, 새 민원 ${nNewComp}건이 접수됐어요.`
        : '아직 오늘 올라온 기록이 없어요.';

    // 위험·주의만 상단에 — 60개를 다 보는 화면이 아니라 오늘 볼 5개만 보는 화면.
    // 위험 먼저, 그 다음 주의, 같은 등급이면 이름순.
    const judged = sites.map(s => ({ ...s, judge: judgeSite(s, today) }));
    const LEVEL_ORDER = { 위험: 0, 주의: 1, 정상: 2 };
    const attention = judged
        .filter(s => s.judge.level !== '정상')
        .sort((a, b) => LEVEL_ORDER[a.judge.level] - LEVEL_ORDER[b.judge.level] || a.name.localeCompare(b.name, 'ko'))
        .slice(0, 5);

    // 오늘 있었던 일 — 오늘 기록/민원이 있는 현장
    const feedAll = sites
        .filter(s => s.todayLogLines > 0 || s.todayComplaints > 0)
        .map(s => ({ ...s, summary: [
            s.todayLogLines ? `업무일지 ${s.todayLogLines}건` : '',
            s.todayComplaints ? `새 민원 ${s.todayComplaints}건` : '',
        ].filter(Boolean).join(' · ') }));
    const feed = feedAll.slice(0, 12);
    const feedMore = feedAll.length - 12;

    const attnCards = attention.map(s => html`<div class="hq-card" data-action="openHqSite" data-apt-id="${s.aptId}">
        <div class="hq-card-top">
            <span class="hq-card-title">
                <span class="hq-card-name">${s.name}</span>
                <span class="hq-badge-lvl" style="background:${BADGE_COLOR[s.judge.level]}22; color:${BADGE_COLOR[s.judge.level]};">${s.judge.level}</span>
            </span>
            <span class="hq-arr">›</span>
        </div>
        ${s.type ? html`<div class="hq-card-type">${s.type}</div>` : ''}
        <div class="hq-card-note">${s.judge.reasons.join(' · ')}</div>
    </div>`);

    const feedRows = feed.map(s => html`<div class="hq-row" data-action="openHqSite" data-apt-id="${s.aptId}">
        <span class="hq-row-when">오늘</span>
        <span class="hq-row-name">${s.name}</span>
        <span class="hq-row-sum">${s.summary}</span>
        <span class="hq-arr">›</span>
    </div>`);

    root.innerHTML = html`${hqHeader()}
        <div class="hq-body">
            <div class="hq-summary">${summary}</div>
            <div class="hq-sec-t">한 번 살펴보시면 좋은 현장</div>
            ${attention.length ? html`<div class="hq-grid">${attnCards}</div>`
                : html`<div class="hq-empty">오늘은 모든 현장이 정상이에요.</div>`}
            ${feed.length ? html`
                <div class="hq-sec-t">현장에서 오늘 있었던 일</div>
                <div class="hq-feed">
                    ${feedRows}
                    ${feedMore > 0 ? html`<div class="hq-feed-more">그 외 ${feedMore}개 현장도 오늘 기록을 남겼어요</div>` : ''}
                </div>` : ''}
        </div>`;
}
