import { state } from '../store.js';
import { aptCol, getAptName, APT_ID } from '../api/firebase.js';
import { escHtml, html, uiAlert, uiConfirm, showLoading, hideLoading, changeTab, uiToast } from '../utils/dom.js';
import { getTodayStr, formatNumber, dateKo } from '../utils/date.js';
import { formatIndent } from '../utils/text.js';
import { uploadPhotosToStorage, renderPhotos } from './photos.js';
import { autoSaveToLocalStorage, clearLocalStorageDraft, rememberDraftForm } from './drafts.js';
import { setSubscription } from '../subscriptions.js';
import { geminiText } from '../api/gemini.js';
import { markPageBreaks, printHtml } from './print.js';

// ============================================
// 회의 유형 토글
// ============================================
// 첨부 사진 배치 — 한 쪽에 몇 장(10-19). 'auto' = 사진 수에 맞춰 한 쪽에 모으기
//   rawData.photoPerPage 로 저장해 '문서 수정'에서 되살린다. 폼 초기화는 'auto' 로(§4.10 체크리스트).
let _meetPhotoPerPage = 'auto';
function setMeetPhotoPerPage(v) {
    _meetPhotoPerPage = ['1', '2', '4'].includes(String(v)) ? String(v) : 'auto';
    document.querySelectorAll('[data-action="setMeetPhotoPerPage"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.n === _meetPhotoPerPage)));
}

let _meetType = 'regular';
function setMeetType(type) {
    _meetType = type;
    const btnR = document.getElementById('meetTypeRegular');
    const btnT = document.getElementById('meetTypeTemp');
    const regularSec = document.getElementById('meetRegularSection');
    const accSec = document.getElementById('meetAccSection');
    const label = document.getElementById('meetResolutionLabel');
    const btnLoadReport = document.getElementById('btnLoadToReport');
    if (type === 'regular') {
        btnR.classList.add('on');
        btnT.classList.remove('on');
        if(regularSec) regularSec.style.display = 'block';
        if(accSec) accSec.style.display = 'block';
        if(label) label.textContent = '당월 의결사항'; // L2: 힌트는 옆 span에 이미 있음 — 중복 제거
        if(btnLoadReport) btnLoadReport.style.display = '';
    } else {
        // 13c: 선택 상태도 파랑 하나 — 유채색은 파랑+빨강뿐(주황 토글 제거)
        btnT.classList.add('on');
        btnR.classList.remove('on');
        if(regularSec) regularSec.style.display = 'none';
        if(accSec) accSec.style.display = 'none';
        if(label) label.textContent = '의결사항';
        if(btnLoadReport) btnLoadReport.style.display = 'none';
    }
}

// ============================================
// 회의록 새 서식(12-09) — 안건마다 제안 사유·추진 내용·의결 요청·기대 효과·회의 결과. 회계표 없음.
//   ui-v2 현장은 새 서식으로 쓴다(12-25 부터 전 현장 기본) — uiV2:false 로 되돌린 현장만 옛 서식.
//   저장본은 rawData.agendas 가 있으면 새 서식, 없으면 옛 서식으로 되살린다(어느 현장이든 옛 회의록은 옛 칸으로 고친다).
//   입력값은 화면(#meetAgendaList)이 원본이다 — 따로 든 배열이 없어 화면과 저장값이 어긋날 일이 없다.
// ============================================
let _meetV2 = null;   // null = 현장 설정(body.ui-v2)을 따른다 · true/false = 불러온 회의록의 서식
const meetV2 = () => _meetV2 ?? document.body.classList.contains('ui-v2');
const AG_FIELDS = [['reason', '제안 사유'], ['plan', '추진 내용'], ['request', '의결 요청 사항'], ['effect', '기대 효과']];
const AG_RESULTS = ['원안 가결', '수정 가결', '부결', '보류'];
const circ = i => '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'[i] || `${i + 1}.`;

function syncMeetMode() {
    document.querySelector('#tab5 .doc-form')?.classList.toggle('meet-v2', meetV2());
    if (meetV2() && !document.querySelector('#meetAgendaList .meet-ag')) renderAgendas([{}]);
}

function readAgendas() {
    return [...document.querySelectorAll('#meetAgendaList .meet-ag')].map(card => {
        const v = f => card.querySelector(`[data-f="${f}"]`)?.value || '';
        return { title: v('title'), reason: v('reason'), plan: v('plan'), request: v('request'), effect: v('effect'),
            result: card.querySelector('input[type="radio"]:checked')?.value || '', note: v('note') };
    });
}

function renderAgendas(list) {
    const box = document.getElementById('meetAgendaList');
    if (!box) return;
    const n = list.length;
    box.innerHTML = html`${list.map((_, i) => html`
        <div class="meet-ag" data-i="${i}">
            <div class="meet-ag-h">
                <span class="meet-ag-no">${i + 1}</span>
                <input type="text" id="meetAg${i}_title" data-f="title" placeholder="안건 제목 (예: 화장실 벽면 균열 보수공사의 건)" aria-label="안건 ${i + 1} 제목">
                ${n > 1 ? html`<button type="button" class="meet-ag-btn" data-action="moveMeetAgenda" data-i="${i}" data-d="-1" aria-label="안건 ${i + 1} 위로" ${i ? '' : 'disabled'}>↑</button>
                <button type="button" class="meet-ag-btn" data-action="moveMeetAgenda" data-i="${i}" data-d="1" aria-label="안건 ${i + 1} 아래로" ${i < n - 1 ? '' : 'disabled'}>↓</button>
                <button type="button" class="meet-ag-btn" data-action="delMeetAgenda" data-i="${i}">삭제</button>` : ''}
            </div>
            <div class="meet-ag-f">
                ${AG_FIELDS.map(([f, label]) => html`
                    <label class="k" for="meetAg${i}_${f}">${label}${f === 'effect' ? html` <small>선택</small>` : ''}</label>
                    <div><textarea id="meetAg${i}_${f}" data-f="${f}" rows="2"></textarea>
                    ${f === 'reason' || f === 'plan' ? html`<button type="button" class="df-ai" data-action="aiRefineMeet" data-target="meetAg${i}_${f}">AI로 다듬기</button>` : ''}</div>`)}
                <span class="k">회의 결과</span>
                <div><div class="meet-ag-res" role="radiogroup" aria-label="안건 ${i + 1} 회의 결과">
                    ${AG_RESULTS.map(r => html`<label><input type="radio" name="meetAg${i}_res" value="${r}">${r}</label>`)}
                </div><input type="text" data-f="note" placeholder="결과 메모 (선택) — 회의 전엔 비워 두세요" aria-label="안건 ${i + 1} 결과 메모"></div>
            </div>
        </div>`)}`;
    // 값은 그린 뒤 넣는다 — 줄바꿈이 든 글을 속성으로 옮기지 않는다
    list.forEach((a, i) => {
        const card = box.children[i];
        ['title', 'note', ...AG_FIELDS.map(([f]) => f)].forEach(f => { card.querySelector(`[data-f="${f}"]`).value = a[f] || ''; });
        const resVal = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(a.result || '')) : String(a.result || '').replace(/["\\]/g, '\\$&');
        const r = a.result ? card.querySelector(`input[type="radio"][value="${resVal}"]`) : null;
        if (r) r.checked = true;
    });
}

function addMeetAgenda() {
    renderAgendas([...readAgendas(), {}]);
    document.querySelector('#meetAgendaList .meet-ag:last-child input')?.focus();
}
function moveMeetAgenda(i, d) {
    const list = readAgendas(), j = i + d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    renderAgendas(list);
    document.querySelector(`#meetAgendaList [data-action="moveMeetAgenda"][data-i="${j}"][data-d="${d}"]`)?.focus();
}
function delMeetAgenda(i) {
    const list = readAgendas();
    const drop = () => { list.splice(i, 1); renderAgendas(list.length ? list : [{}]); document.getElementById('meetAgendaList').dispatchEvent(new Event('input', { bubbles: true })); };
    if (!Object.values(list[i] || {}).some(Boolean)) return drop();
    uiConfirm({ ok: '삭제', msg: html`안건 ${i + 1}을 지울까요?<br><span class="modal-note">${list[i].title || '제목 없는 안건'}</span>` }, drop);
}

// 전월 기록에서 골라 넣기(12-09) — 일지 전체를 붙이던 '전월 일지에서 초안 생성'을 새 서식에선 이걸로.
//   법정 점검(완료) · 보수(합친 한 줄 + 건별) · 민원(합친 한 줄 + 처리 중) · 일지(매일 하는 일 뺀 줄)를 보여 주고 고른 줄만 넣는다.
//   처음 체크: 점검 · 보수 합계 · 민원 합계 — 관리단 보고에 들어가는 줄. 건별·일지는 골라야 들어간다.
async function pickPrevRecords() {
    const prevStr = prevMonthStr(), prevMonthNum = Number(prevStr.split('-')[1]);
    const inMonth = col => aptCol(col).where('date', '>=', prevStr + '-01').where('date', '<=', prevStr + '-31').get();
    const md = d => d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '';
    showLoading(`${prevMonthNum}월 기록 불러오는 중...`);
    let groups;
    try {
        const [chk, mt, cp, wl] = await Promise.all(['legalCheckups', 'maintHistory', 'complaints', 'workLogs'].map(inMonth));
        const rows = snap => { const a = []; snap.forEach(d => a.push(d.data())); return a.sort((x, y) => String(x.date || '').localeCompare(String(y.date || ''))); };
        const checks = rows(chk).filter(c => c.completed && c.name);
        const maints = rows(mt).filter(m => m.name);
        const comps = rows(cp);
        const sum = maints.reduce((t, m) => t + (Number(m.amount) || 0), 0);
        // 매일 하는 일 거르기 — 같은 줄이 3일 이상 나오면 일과로 본다(순찰·청소 입회 등)
        // ponytail: 글자가 조금만 달라도 다른 줄로 센다. 일과가 새어 나오면 비슷한 줄 묶기(앞 10자 비교 등)로
        // 줄머리는 글머리(- · ① 1.)만 지운다 — 숫자째 지우면 '305호'·'5층'이 '호'·'층'이 됐다(12-09 확인)
        const days = new Map();
        rows(wl).forEach(l => new Set(String(l.content || '').split('\n').map(t => t.replace(/^\s*(?:[-•·*]|[①-⑳]|\d{1,2}[.)])\s*/, '').trim()).filter(t => t.length >= 4))
            .forEach(t => days.set(t, [...(days.get(t) || []), l.date])));
        const extra = [...days].filter(([, ds]) => ds.length < 3);   // 자르지 않는다 — 10줄로 잘랐더니 달 초 이틀치만 보였다(12-09 한빛). 창이 스크롤된다
        groups = [
            ['법정 점검', checks.map(c => ({ t: `${c.name} 완료 (${md(c.date)})`, on: true }))],
            ['시설 보수', maints.length ? [{ t: maints.length === 1 ? `${maints[0].name} · ${formatNumber(sum)}원` : `${maints[0].name} 외 보수 ${maints.length - 1}건 · ${formatNumber(sum)}원`, on: true },
                ...(maints.length > 1 ? maints.map(m => ({ t: `${m.name} · ${formatNumber(Number(m.amount) || 0)}원`, sub: true })) : [])] : []],
            ['민원', comps.length ? [{ t: `민원 ${comps.length}건 접수 · ${comps.filter(c => c.status === '완료').length}건 처리 완료`, on: true },
                ...comps.filter(c => c.status !== '완료').slice(0, 5).map(c => ({ t: `${c.title || c.content || '민원'} — 처리 중`, sub: true }))] : []],
            ['업무일지 (매일 하는 일은 뺐어요)', extra.map(([t, ds]) => ({ t: `${t} (${md(ds[0])})` }))],
        ].filter(([, items]) => items.length);
    } catch (e) { return uiAlert('기록을 불러오지 못했습니다: ' + escHtml(e.message)); } finally { hideLoading(); }
    if (!groups.length) return uiAlert(`${prevMonthNum}월 점검·보수·민원·일지 기록이 없습니다.`);
    const items = groups.flatMap(([, it]) => it);
    let k = 0;
    uiConfirm({ ok: '고른 줄 넣기', msg: html`<b>${prevMonthNum}월 기록에서 골라 넣기</b><div class="meet-pick">${groups.map(([g, it]) => html`<h4>${g}</h4>${it.map(x => html`
        <label class="${x.sub ? 'sub' : ''}"><input type="checkbox" data-k="${k++}" ${x.on ? 'checked' : ''}><span>${x.t}</span></label>`)}`)}</div>` }, () => {
        const picked = [...document.querySelectorAll('#uiModal .meet-pick input:checked')].map(c => items[Number(c.dataset.k)].t);
        if (!picked.length) return;
        const ta = document.getElementById('lastMonthReport');
        const put = () => { ta.value = picked.map((t, i) => `${circ(i)} ${t}`).join('\n'); ta.dispatchEvent(new Event('input', { bubbles: true })); };
        if (ta.value.trim()) uiConfirm({ ok: '덮어쓰기', msg: '전월 업무보고를 고른 줄로 바꿀까요?<br><span class="modal-note">지금 적힌 내용은 지워져요.</span>' }, put);
        else put();
    });
}

// 새 서식 인쇄본 — 옛 서식과 같은 머리표(회의일시·참석자) + 전월 업무보고 + 안건 목록 + 안건별 표.
//   안건 하나(제목+표)는 쪽 사이에서 안 쪼개진다(break-inside). 한 장 맞추기(fitMeetOnePage)는 안 한다 — 안건 수만큼 쪽이 는다.
//   meet-v2 class 가 그 표시다(저장본 정제에서 class 는 남는다 · approvals.js sanitizeStoredHtml).
function meetDocV2Html({ docTitle, meetDateStr, meetTime, meetPlace, room, isTemp, attachedImagesHtml }) {
    const H = 'background-color: #E8EAF6; border: 1px solid #000; text-align: center; padding: 7px; font-weight: bold; vertical-align: middle; -webkit-print-color-adjust: exact; print-color-adjust: exact;';
    const D = 'border: 1px solid #000; padding: 7px 10px; vertical-align: top; text-align: left;';
    const agendas = readAgendas().filter(a => Object.values(a).some(v => String(v).trim()));
    const boxes = a => AG_RESULTS.map(r => `${a.result === r ? '■' : '□'} ${r}`).join(' &nbsp; ');
    const lastReport = formatIndent(document.getElementById('lastMonthReport').value);
    const agendaTables = agendas.map((a, i) => `
        <div style="break-inside: avoid; page-break-inside: avoid; margin-top: 16px;">
            <div style="font-size: 12pt; font-weight: bold; padding: 4px 0 6px; border-bottom: 2px solid #000; margin-bottom: -1px;"><span style="display: inline-block; background: #000; color: #fff; padding: 1px 8px; margin-right: 8px; -webkit-print-color-adjust: exact; print-color-adjust: exact;">안건 ${i + 1}</span>${escHtml(a.title)}</div>
            <table style="width: 100%; border-collapse: collapse; border: 1px solid #000; font-size: 11pt; table-layout: fixed;">
                ${AG_FIELDS.filter(([f]) => f !== 'effect' || a.effect.trim()).map(([f, label]) => `<tr><td style="${H} width: 16%;">${label === '의결 요청 사항' ? '의결<br>요청 사항' : label}</td><td style="${D}">${formatIndent(a[f])}</td></tr>`).join('')}
                <tr><td style="${H} width: 16%;">회의 결과</td><td style="${D}"><div>${boxes(a)}</div>${a.note.trim() ? `<div style="margin-top: 4px;">${formatIndent(a.note)}</div>` : '<div style="border-bottom: 1px dotted #000; height: 24px;"></div>'}</td></tr>
            </table>
        </div>`).join('');
    return `
        <div id="meetDocInner" class="meet-v2" style="padding: 0 3mm; background: #fff; font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; color: #000; word-break: keep-all; overflow-wrap: anywhere; width: 100%; max-width: 210mm; margin: 0 auto; box-sizing: border-box;">
            <div style="text-align: center; font-size: 18pt; font-weight: bold; background-color: #E8EAF6; border: 1px solid #000; padding: 12px; margin-bottom: 16px; -webkit-print-color-adjust: exact; print-color-adjust: exact;">${docTitle}</div>
            <table style="width: 100%; border-collapse: collapse; border: 1px solid #000; font-size: 11pt; table-layout: fixed;">
                <tr>
                    <td style="${H} width: 16%;">회의일시</td><td style="${D} width: 28%; text-align: center; vertical-align: middle;">${meetDateStr}</td>
                    <td style="${H} width: 10%;">시 간</td><td style="${D} width: 14%; text-align: center; vertical-align: middle;">${meetTime}</td>
                    <td style="${H} width: 14%;">회의장소</td><td style="${D} width: 18%; text-align: center; vertical-align: middle;">${meetPlace}</td>
                </tr>
                <tr>
                    <td style="${H}">참석자</td>
                    <td colspan="5" style="border: 1px solid #000; padding: 0;">
                        <table style="width: 100%; border-collapse: collapse; text-align: center; font-size: 11pt; border: none;">
                            <tr><td style="width: 50%; padding: 6px; border-right: 1px solid #000; border-bottom: 1px solid #000; font-weight: bold;">■ 회장${room.chair}</td><td style="width: 50%; padding: 6px; border-bottom: 1px solid #000; font-weight: bold;">■ 부회장${room.vice}</td></tr>
                            <tr><td style="padding: 14px 6px; border-right: 1px solid #000; color: #999;">(서 명)</td><td style="padding: 14px 6px; color: #999;">(서 명)</td></tr>
                        </table>
                    </td>
                </tr>
                ${isTemp ? '' : `<tr><td style="${H}">전월<br>업무보고</td><td colspan="5" style="${D}">${lastReport}</td></tr>`}
                <tr>
                    <td style="${H}">회의안건</td>
                    <td colspan="5" style="border: 1px solid #000; padding: 0;">
                        <table style="width: 100%; border-collapse: collapse; font-size: 11pt; border: none;">
                            <tr><td style="width: 66%; padding: 5px; border-right: 1px solid #000; border-bottom: 1px solid #000; text-align: center; font-weight: bold;">안 건</td><td style="padding: 5px; border-bottom: 1px solid #000; text-align: center; font-weight: bold;">회의 결과</td></tr>
                            ${agendas.map((a, i) => `<tr><td style="padding: 5px 8px; border-right: 1px solid #000; ${i < agendas.length - 1 ? 'border-bottom: 1px solid #000;' : ''}">${circ(i)} ${escHtml(a.title)}</td><td style="padding: 5px; text-align: center; ${i < agendas.length - 1 ? 'border-bottom: 1px solid #000;' : ''}">${a.result ? `■ ${escHtml(a.result)}` : '□가결 □수정 □부결'}</td></tr>`).join('')}
                        </table>
                    </td>
                </tr>
            </table>
            ${agendaTables}
            <div style="margin-top: 28px; text-align: center; break-inside: avoid; break-before: avoid; page-break-before: avoid;">
                <div style="font-size: 12pt;">${meetDateStr}</div>
                <div style="margin-top: 6px; font-size: 18pt; font-weight: bold; letter-spacing: 4px;">${escHtml(getAptName())}</div>
            </div>
        </div>
        ${attachedImagesHtml}
    `;
}

// ============================================
// 13c: 전월 데이터 불러오기 — "기록이 문서가 됨"
// ============================================
// 기준 월: 회의 일자가 있으면 그 전 달, 없으면 오늘 기준 전 달
function prevMonthStr() {
    const base = document.getElementById('meetDate').value || getTodayStr();
    const [y, m] = base.split('-').map(Number);
    const prev = new Date(y, m - 2, 1);
    return `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
}

// 전월 업무일지를 모아 '전월 업무보고' 초안으로 (정리는 기존 [AI 다듬기] 버튼 몫)
async function loadWorklogsToReport() {
    const prevStr = prevMonthStr();
    const prevMonthNum = Number(prevStr.split('-')[1]);
    showLoading('전월 일지 불러오는 중...');
    try {
        const snap = await aptCol('workLogs').where('date', '>=', prevStr + '-01').where('date', '<=', prevStr + '-31').get();
        const logs = [];
        snap.forEach(d => { const x = d.data(); if (x.content && x.content.trim()) logs.push({ date: x.date || '', content: x.content.trim() }); });
        if (!logs.length) { uiAlert(`${prevMonthNum}월 일지가 없습니다.`); return; }
        logs.sort((a, b) => a.date.localeCompare(b.date));
        // ponytail: 서버 프록시 입력 상한(2만자) 아래로 자름 — 넘치면 조용히 뒤를 버리는 대신 안내를 남김
        let joined = logs.map(l => l.content).join('\n');
        if (joined.length > 15000) joined = joined.slice(0, 15000) + '\n(분량이 많아 뒷부분 생략)';
        const ta = document.getElementById('lastMonthReport');
        const put = () => {
            ta.value = joined;
            ta.dispatchEvent(new Event('input', { bubbles: true })); // 라이브 프리뷰 갱신
            uiAlert(`${prevMonthNum}월 일지 ${logs.length}건을 불러왔습니다. [AI 다듬기]로 정리하세요.`);
        };
        if (ta.value.trim()) uiConfirm({ ok: '덮어쓰기', msg: '전월 업무보고를 덮어쓸까요?<br><span class="modal-note">지금 적힌 내용은 지워져요.</span>' }, put);
        else put();
    } catch (e) { uiAlert('일지를 불러오지 못했습니다: ' + escHtml(e.message)); } finally { hideLoading(); }
}

// 전월 회의록의 누적(합계)을 이월 — 이월된 칸은 calcAcc가 '이월 + 당월 발생액'으로 자동 합산.
// 누적 칸을 수기로 고치면 이월이 풀린다(main.js 리스너) — 수기 보정 우선.
// exp6 = 법인세(2026-08-11 추가). 번호가 순서와 어긋나는 이유는 index.html의 주석 참고 —
// 이미 저장된 문서의 exp3(주차운영비)을 보호하려고 번호 대신 표시 순서만 중간에 뒀다.
const ACC_KEYS = ['inc1', 'inc2', 'inc3', 'inc4', 'inc5', 'inc6', 'inc7', 'exp1', 'exp2', 'exp6', 'exp3', 'exp4', 'exp5'];
function clearAccCarry() {
    document.querySelectorAll('.acc-input[id$="_acc"]').forEach(el => { delete el.dataset.carry; });
}
async function loadPrevAccCarry() {
    const prevStr = prevMonthStr();
    const prevMonthNum = Number(prevStr.split('-')[1]);
    showLoading('전월 회의록 찾는 중...');
    try {
        const snap = await aptCol('meetings').where('date', '>=', prevStr + '-01').where('date', '<=', prevStr + '-31').get();
        const found = [];
        snap.forEach(d => { const x = d.data(); if (x.rawData) found.push(x); });
        found.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        const pick = found.find(x => (x.rawData.meetType || 'regular') === 'regular' && x.status === '최종저장')
            || found.find(x => (x.rawData.meetType || 'regular') === 'regular') || found[0];
        if (!pick) { uiAlert(`${prevMonthNum}월 회의록이 없습니다.`); return; }
        let carried = 0;
        ACC_KEYS.forEach(p => {
            const accEl = document.getElementById(p + '_acc');
            if (!accEl) return;
            const carry = Number(pick.rawData[p + '_acc']) || 0;
            if (!carry) { delete accEl.dataset.carry; return; }
            accEl.dataset.carry = String(carry);
            carried++;
        });
        if (!carried) { uiAlert(`${prevMonthNum}월 회의록에 회계 누적액이 없습니다.`); return; }
        // 전월에 쓰던 추가 항목명도 이어받음 (현재 칸이 비어 있을 때만)
        ['inc7_label', 'exp5_label'].forEach(id => {
            const el = document.getElementById(id);
            if (el && !el.value && pick.rawData[id]) el.value = pick.rawData[id];
        });
        calcAcc();
        uiAlert(`${prevMonthNum}월 누적액을 이월했어요.`);
    } catch (e) { uiAlert('이월하지 못했습니다: ' + escHtml(e.message)); } finally { hideLoading(); }
}

// 저장 버튼 라벨 전환 — 공유된(기존) 회의록 수정 중이면 '수정 저장'으로
// (새 작성·임시저장 편집은 '최종 저장 (관리단 공유)' 유지)
function setMeetSaveLabel(isEditingShared) {
    const btn = document.getElementById('meetFinalSaveBtn');
    if (btn) btn.textContent = isEditingShared ? '수정 저장' : '최종 저장 (관리단 공유)';
}

// ============================================
// 회계 계산
// ============================================

// 실시간 콤마 포맷팅
function formatAccInput(el) {
    // 숫자만 추출
    let value = el.value.replace(/[^\d]/g, '');
    if (value === '') {
        el.value = '';
        return;
    }
    // 콤마 추가
    el.value = Number(value).toLocaleString('ko-KR');
}

// 콤마 제거하고 숫자 반환
function parseAccValue(el) {
    return Number(el.value.replace(/[^\d]/g, '')) || 0;
}

function calcAcc() {
    // 13c: 이월(carry)이 걸린 누적 칸은 '전월 누적 + 당월 발생액'으로 자동 계산
    document.querySelectorAll('.acc-input[id$="_acc"]').forEach(accEl => {
        const carry = Number(accEl.dataset.carry);
        if (!carry) return;
        const curEl = document.getElementById(accEl.id.replace('_acc', '_cur'));
        accEl.value = formatNumber(carry + (curEl ? parseAccValue(curEl) : 0));
    });

    let incCurSum = 0; let incAccSum = 0; let expCurSum = 0; let expAccSum = 0;

    // 수익 - 당월
    ['inc1_cur', 'inc2_cur', 'inc3_cur', 'inc4_cur', 'inc5_cur', 'inc6_cur', 'inc7_cur'].forEach(id => {
        const el = document.getElementById(id);
        if (el) incCurSum += parseAccValue(el);
    });
    // 수익 - 누적
    ['inc1_acc', 'inc2_acc', 'inc3_acc', 'inc4_acc', 'inc5_acc', 'inc6_acc', 'inc7_acc'].forEach(id => {
        const el = document.getElementById(id);
        if (el) incAccSum += parseAccValue(el);
    });
    // 비용 - 당월
    ['exp1_cur', 'exp2_cur', 'exp6_cur', 'exp3_cur', 'exp4_cur', 'exp5_cur'].forEach(id => {
        const el = document.getElementById(id);
        if (el) expCurSum += parseAccValue(el);
    });
    // 비용 - 누적
    ['exp1_acc', 'exp2_acc', 'exp6_acc', 'exp3_acc', 'exp4_acc', 'exp5_acc'].forEach(id => {
        const el = document.getElementById(id);
        if (el) expAccSum += parseAccValue(el);
    });
    
    document.getElementById('incCurTotal').value = formatNumber(incCurSum);
    document.getElementById('incAccTotal').value = formatNumber(incAccSum);
    document.getElementById('expCurTotal').value = formatNumber(expCurSum);
    document.getElementById('expAccTotal').value = formatNumber(expAccSum);
}

function getAccVal(id) { 
    const el = document.getElementById(id);
    return el ? parseAccValue(el) : 0; 
}

// ============================================
// 회의록 렌더링 - 서식 100% 유지
// ============================================
function generateMeetDoc() {
    const dateVal = document.getElementById('meetDate').value;
    const yyyy = dateVal ? dateVal.split('-')[0] : "YYYY";
    const mm = dateVal ? dateVal.split('-')[1] : "MM";
    const dd = dateVal ? dateVal.split('-')[2] : "DD";
    
    const isTemp = (_meetType === 'temp');
    const docTitle = isTemp ? `${yyyy}년 ${mm}월 임시 회의록` : `${yyyy}년 ${mm}월 정기운영 회의록`;

    const meetDateStr = dateVal ? `${yyyy}년 ${mm}월 ${dd}일` : "";
    // 사용자 입력값은 HTML escape 처리 (XSS 방지)
    const meetTime = escHtml(document.getElementById('meetTime').value || "");
    const meetPlace = escHtml(document.getElementById('meetPlace').value || "");
    const agendaTitle = escHtml(document.getElementById('agendaTitle').value || "");
    
    const lastReport = formatIndent(document.getElementById('lastMonthReport').value);
    const thisRes = formatIndent(document.getElementById('thisMonthResolution').value);

    const ic1=getAccVal('inc1_cur'), ia1=getAccVal('inc1_acc');
    const ic2=getAccVal('inc2_cur'), ia2=getAccVal('inc2_acc');
    const ic3=getAccVal('inc3_cur'), ia3=getAccVal('inc3_acc');
    const ic4=getAccVal('inc4_cur'), ia4=getAccVal('inc4_acc');
    const ic5=getAccVal('inc5_cur'), ia5=getAccVal('inc5_acc');
    const ic6=getAccVal('inc6_cur'), ia6=getAccVal('inc6_acc');
    const ic7=getAccVal('inc7_cur'), ia7=getAccVal('inc7_acc');

    const ec1=getAccVal('exp1_cur'), ea1=getAccVal('exp1_acc');
    const ec2=getAccVal('exp2_cur'), ea2=getAccVal('exp2_acc');
    const ec3=getAccVal('exp3_cur'), ea3=getAccVal('exp3_acc');
    const ec4=getAccVal('exp4_cur'), ea4=getAccVal('exp4_acc');
    const ec5=getAccVal('exp5_cur'), ea5=getAccVal('exp5_acc');
    const ec6=getAccVal('exp6_cur'), ea6=getAccVal('exp6_acc');   // 법인세

    // 사용자가 직접 입력하는 추가 항목명 (XSS escape) — 값/이름이 있을 때만 표시
    const inc7Label = escHtml(document.getElementById('inc7_label')?.value || '');
    const exp5Label = escHtml(document.getElementById('exp5_label')?.value || '');
    const showInc7 = !!(inc7Label || ic7 || ia7);
    const showExp5 = !!(exp5Label || ec5 || ea5);

    const iCurTotal = ic1+ic2+ic3+ic4+ic5+ic6+ic7;
    const iAccTotal = ia1+ia2+ia3+ia4+ia5+ia6+ia7;
    // ec6=법인세. 인쇄 문서의 합계는 입력폼(calcAcc)과 별개로 여기서 다시 더한다 —
    // 항목을 추가하면 반드시 양쪽 다 고쳐야 한다. 한쪽만 고치면 화면 합계와 인쇄 합계가
    // 어긋난 채로 관리단에 나간다(실제로 이번에 여기서 6,000원이 누락됐다).
    const eCurTotal = ec1+ec2+ec3+ec4+ec5+ec6;
    const eAccTotal = ea1+ea2+ea3+ea4+ea5+ea6;

    // 첨부 사진 — 사진 수에 맞춰 한 쪽에 모은다(10-19).
    //   1장 = 크게 · 2장 = 위아래 · 3~4장 = 2×2 · 5~6장 = 2×3 · 7장 이상 = 2×4(쪽마다 8장, 넘치면 다음 쪽).
    //   예전엔 사진마다 종이 폭으로 한 쪽씩 차지했다(7장 = 7쪽).
    //   표로 짠다 — 인쇄에서 flex 는 쪽을 못 나누고(§4.9), 표는 줄 단위로 넘어간다. 높이 상한(mm)은 A4 인쇄 칸 277mm 에서
    //   제목 몫을 뺀 것을 줄 수로 나눈 값 — scripts/check-meet-pages.mjs ⑥ 이 사진 수별 쪽 수를 실제 조각내기로 잰다.
    let attachedImagesHtml = '';
    const meetPhotos = state.currentMeetPhotos || [];
    if (meetPhotos.length > 0) {
        // 고른 배치가 있으면 그대로(1장 = 크게 · 2장 = 위아래 · 4장 = 2×2), '자동'이면 사진 수로 정한다
        const n = meetPhotos.length, per = _meetPhotoPerPage === 'auto' ? 0 : Number(_meetPhotoPerPage);
        const cols = per ? (per >= 4 ? 2 : 1) : n <= 2 ? 1 : 2;
        const rows = per ? (per === 1 ? 1 : 2) : n === 1 ? 1 : n <= 4 ? 2 : n <= 6 ? 3 : 4;
        const maxH = { 1: 230, 2: 126, 3: 82, 4: 61 }[rows];
        const cell = src => `<td style="width: ${100 / cols}%; padding: 2mm; text-align: center; vertical-align: middle;"><img src="${escHtml(src)}" style="display: block; margin: 0 auto; max-width: 100%; max-height: ${maxH}mm; object-fit: contain; border: 1px solid #ccc;"></td>`;
        let photoRows = '';
        for (let i = 0; i < n; i += cols) photoRows += `<tr style="break-inside: avoid; page-break-inside: avoid;">${meetPhotos.slice(i, i + cols).map(cell).join('')}${i + cols > n ? '<td></td>' : ''}</tr>`;
        attachedImagesHtml = `<div style="width: 100%; max-width: 210mm; margin: 0 auto; padding: 20px 0 0; font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; page-break-before: always;">
            <p style="font-weight:bold; font-size:18px; text-align:left; margin-top: 0; margin-bottom: 12px;">※ 첨부 증빙 자료</p>
            <table style="width: 100%; border-collapse: collapse; table-layout: fixed;">${photoRows}</table></div>`;
    }

    // 참석자란 호수 — 한빛만 고정(10-19). 다른 현장은 직함만.
    // ponytail: 현장 하나라 하드코딩. 현장마다 호수를 넣게 되면 apartments 문서(또는 users title)에 두고 읽는다
    const room = APT_ID === 'sample-site-1' ? { chair: ' (209호)', vice: ' (707호)' } : { chair: '', vice: '' };
    // 맨 끝 현장명 줄 — 위 간격 40→20px(10-19 · 아래 여백을 위 여백에 맞춤): 40px 이면 보통 분량에서 이 줄만 2쪽으로 밀려
    //   1쪽 아래가 28mm 비었다(위는 10mm). break-before:avoid — 그래도 안 들어가면 혼자 넘어가지 말고 앞 칸(회계보고)과 같이 간다.
    //   approvals.js viewApproval 이 옛 저장본에도 같은 값을 건다(한 쌍)

    const meetDocHtml = meetV2() ? meetDocV2Html({ docTitle, meetDateStr, meetTime, meetPlace, room, isTemp, attachedImagesHtml }) : `
        <div id="meetDocInner" style="padding: 0 3mm; background: #fff; font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; color: #000; word-break: keep-all; overflow-wrap: anywhere; width: 100%; max-width: 210mm; min-height: calc(297mm - 24mm); margin: 0 auto; box-sizing: border-box;">
            
            <div style="text-align: center; font-size: 18pt; font-weight: bold; background-color: #E8EAF6; border: 1px solid #000; padding: 12px; margin-bottom: 20px; -webkit-print-color-adjust: exact;">
                ${docTitle}
            </div>

            <table style="width: 100%; border-collapse: collapse; border: 1px solid #000; font-size: 12pt;">
                <tr>
                    <td style="width: 15%; background-color: #E8EAF6; border: 1px solid #000; text-align: center; padding: 8px; font-weight: bold; -webkit-print-color-adjust: exact;">회의일시</td>
                    <td style="width: 30%; border: 1px solid #000; text-align: center; padding: 8px;">${meetDateStr}</td>
                    <td style="width: 10%; background-color: #E8EAF6; border: 1px solid #000; text-align: center; padding: 8px; font-weight: bold; -webkit-print-color-adjust: exact;">시 간</td>
                    <td style="width: 15%; border: 1px solid #000; text-align: center; padding: 8px;">${meetTime}</td>
                    <td style="width: 15%; background-color: #E8EAF6; border: 1px solid #000; text-align: center; padding: 8px; font-weight: bold; -webkit-print-color-adjust: exact;">회의장소</td>
                    <td style="width: 15%; border: 1px solid #000; text-align: center; padding: 8px;">${meetPlace}</td>
                </tr>
                <tr>
                    <td style="background-color: #E8EAF6; border: 1px solid #000; text-align: center; padding: 8px; font-weight: bold; -webkit-print-color-adjust: exact;">참석자</td>
                    <td colspan="5" style="border: 1px solid #000; padding: 0;">
                        <table style="width: 100%; border-collapse: collapse; text-align: center; font-size: 12pt; border: none;">
                            <tr>
                                <td style="width: 50%; padding: 6px 12px; border-right: 1px solid #000; border-bottom: 1px solid #000; font-weight: bold;">■ 회장${room.chair}</td>
                                <td style="width: 50%; padding: 6px 12px; border-bottom: 1px solid #000; font-weight: bold;">■ 부회장${room.vice}</td>
                            </tr>
                            <tr>
                                <td style="width: 50%; padding: 15px 12px; border-right: 1px solid #000; font-weight: bold; color: #999999;">(서 명)</td>
                                <td style="width: 50%; padding: 15px 12px; font-weight: bold; color: #999999;">(서 명)</td>
                            </tr>
                        </table>
                    </td>
                </tr>
                <tr>
                    <td style="background-color: #E8EAF6; border: 1px solid #000; text-align: center; padding: 8px; font-weight: bold; -webkit-print-color-adjust: exact;">회의안건</td>
                    <td colspan="5" style="border: 1px solid #000; padding: 8px;">■ ${agendaTitle}</td>
                </tr>
                ${!isTemp ? `<tr>
                    <td style="background-color: #E8EAF6; border: 1px solid #000; text-align: center; padding: 8px; font-weight: bold; -webkit-print-color-adjust: exact;">전월<br>업무보고</td>
                    <td colspan="5" style="border: 1px solid #000; padding: 15px; font-size: 13pt; line-height: 1.6; vertical-align: top; text-align: left; min-height: 90px;">
                        ${lastReport}
                    </td>
                </tr>` : ''}
                ${isTemp ? `
                <tr>
                    <td style="background-color: #E8EAF6; border: 1px solid #000; text-align: center; padding: 8px; font-weight: bold; -webkit-print-color-adjust: exact;">의결<br>사항</td>
                    <td colspan="5" style="border: 1px solid #000; padding: 15px; font-size: 13pt; line-height: 1.6; vertical-align: top; text-align: left; min-height: 480px;">
                        ${thisRes}
                    </td>
                </tr>` : `
                <tr>
                    <td style="background-color: #E8EAF6; border: 1px solid #000; text-align: center; padding: 8px; font-weight: bold; -webkit-print-color-adjust: exact;">당월<br>의결사항</td>
                    <td colspan="5" style="border: 1px solid #000; padding: 15px; font-size: 13pt; line-height: 1.6; vertical-align: top; text-align: left; min-height: 90px;">
                        ${thisRes}
                    </td>
                </tr>`}
                ${!isTemp ? `<tr>
                    <td style="background-color: #E8EAF6; border: 1px solid #000; text-align: center; padding: 8px; font-weight: bold; -webkit-print-color-adjust: exact;">전월<br>회계보고</td>
                    <td colspan="5" style="border: 1px solid #000; padding: 0; vertical-align: top;">
                        <table style="width: 100%; border-collapse: collapse; text-align: center; font-size: 10pt; border-bottom: 2px solid #000;">
                            <tr>
                                <th colspan="3" style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 5px;">관리외수익</th>
                                <th colspan="3" style="border-bottom: 1px solid #000; padding: 5px;">관리외비용</th>
                            </tr>
                            <tr style="background-color: #f9f9f9; -webkit-print-color-adjust: exact;">
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px; width: 16%;">구 분</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px; width: 17%;">당월발생액</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px; width: 17%;">합 계</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px; width: 16%;">구 분</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px; width: 17%;">당월발생액</td>
                                <td style="border-bottom: 1px solid #000; padding: 4px; width: 17%;">합 계</td>
                            </tr>
                            <tr>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">이자수입</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ic1===0?'-':formatNumber(ic1)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ia1===0?'-':formatNumber(ia1)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">잡지출</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ec1===0?'-':formatNumber(ec1)}</td>
                                <td style="border-bottom: 1px solid #000; text-align: right; padding: 4px 6px;">${ea1===0?'-':formatNumber(ea1)}</td>
                            </tr>
                            <tr>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">연체료수입</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ic2===0?'-':formatNumber(ic2)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ia2===0?'-':formatNumber(ia2)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">부과차손</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ec2===0?'-':formatNumber(ec2)}</td>
                                <td style="border-bottom: 1px solid #000; text-align: right; padding: 4px 6px;">${ea2===0?'-':formatNumber(ea2)}</td>
                            </tr>
                            <tr>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">잡수입</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ic3===0?'-':formatNumber(ic3)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ia3===0?'-':formatNumber(ia3)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">법인세</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ec6===0?'-':formatNumber(ec6)}</td>
                                <td style="border-bottom: 1px solid #000; text-align: right; padding: 4px 6px;">${ea6===0?'-':formatNumber(ea6)}</td>
                            </tr>
                            <tr>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">부과차익</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ic4===0?'-':formatNumber(ic4)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ia4===0?'-':formatNumber(ia4)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">주차운영비</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ec3===0?'-':formatNumber(ec3)}</td>
                                <td style="border-bottom: 1px solid #000; text-align: right; padding: 4px 6px;">${ea3===0?'-':formatNumber(ea3)}</td>
                            </tr>
                            <tr>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">광고수입</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ic5===0?'-':formatNumber(ic5)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ia5===0?'-':formatNumber(ia5)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">기 타</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ec4===0?'-':formatNumber(ec4)}</td>
                                <td style="border-bottom: 1px solid #000; text-align: right; padding: 4px 6px;">${ea4===0?'-':formatNumber(ea4)}</td>
                            </tr>
                            <tr>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">주차수입</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ic6===0?'-':formatNumber(ic6)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ia6===0?'-':formatNumber(ia6)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">${showExp5 ? exp5Label : ''}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${showExp5 ? (ec5===0?'-':formatNumber(ec5)) : ''}</td>
                                <td style="border-bottom: 1px solid #000; text-align: right; padding: 4px 6px;">${showExp5 ? (ea5===0?'-':formatNumber(ea5)) : ''}</td>
                            </tr>
                            ${showInc7 ? `<tr>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;">${inc7Label}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ic7===0?'-':formatNumber(ic7)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${ia7===0?'-':formatNumber(ia7)}</td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; padding: 4px;"></td>
                                <td style="border-bottom: 1px solid #000; border-right: 1px solid #000; text-align: right; padding: 4px 6px;"></td>
                                <td style="border-bottom: 1px solid #000; text-align: right; padding: 4px 6px;"></td>
                            </tr>` : ''}
                            <tr style="font-weight: bold; background-color: #f9f9f9; border-top: 2px solid #000; -webkit-print-color-adjust: exact;">
                                <td style="border-right: 1px solid #000; padding: 4px;">합 계</td>
                                <td style="border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${iCurTotal===0?'-':formatNumber(iCurTotal)}</td>
                                <td style="border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${iAccTotal===0?'-':formatNumber(iAccTotal)}</td>
                                <td style="border-right: 1px solid #000; padding: 4px;">합 계</td>
                                <td style="border-right: 1px solid #000; text-align: right; padding: 4px 6px;">${eCurTotal===0?'-':formatNumber(eCurTotal)}</td>
                                <td style="text-align: right; padding: 4px 6px;">${eAccTotal===0?'-':formatNumber(eAccTotal)}</td>
                            </tr>
                        </table>
                        <div style="text-align:left; font-size:10pt; padding: 5px;">※ 자료첨부(대차대조표, 손익계산서 통장잔고)</div>
                    </td>
                </tr>` : ''}
            </table>
            
            <div style="margin-top: 20px; margin-bottom: 0; text-align: center; font-size: 20pt; font-weight: bold; letter-spacing: 5px; page-break-inside: avoid; break-before: avoid; page-break-before: avoid;">${escHtml(getAptName())}</div>
        </div>
        ${attachedImagesHtml}
    `;
    document.getElementById('meetPreviewArea').innerHTML = meetDocHtml;
    fitMeetOnePage(document.querySelector('#meetPreviewArea #meetDocInner'));
}

// 본문 한 장 맞추기(10-19) — 인쇄 한 쪽(190×277mm)을 넘으면 본문 전체를 zoom 으로 줄여 한 장에 넣는다.
//   2%씩 내려 가며 들어가는 가장 큰 배율을 고른다. 80% 아래로는 안 줄인다(12pt → 9.6pt — 더 작으면 회장님들이 못 읽는다):
//   그보다 길면 줄이지 않고 지금처럼 다음 쪽으로 넘긴다.
//   zoom 은 문서(#meetDocInner) 안에 인라인으로 남아 저장·인쇄·쪽 경계 재기에 그대로 간다.
//   ★화면이 아니라 인쇄 창과 같은 문서(print.js printHtml)를 화면 밖 틀에 그려서 잰다 — 앱 화면은 줄 간격이 인쇄보다 넓고
//   (앱 1.73배 · 인쇄 기본 약 1.3배), 미리보기 폭도 처음엔 A4 가 아니라 화면에서 재면 틀린다(10-19 실측: 줄여야 할 때 안 줄였다).
//   동기로 잰다(document.write) — submitMeeting 이 생성 직후 바로 innerHTML 을 저장한다. 틀은 스크립트를 못 돌린다(sandbox).
//   approvals.js viewApproval 이 옛 저장본에도 부른다.
const MEET_PAGE_H = 277 * 96 / 25.4, MEET_MIN_ZOOM = 0.8;
let meetFitFrame = null;
function fitMeetOnePage(inner) {
    if (!inner || inner.classList.contains('meet-v2')) return;   // 새 서식은 줄이지 않고 쪽을 늘린다(meetDocV2Html)
    // max-width(210mm)도 같이 푼다 — 안 풀면 배율 0.9 아래에서 폭이 210mm×배율로 묶여 표가 종이보다 좁아진다(10-19 실측 163mm)
    const zoomTo = (el, z) => { el.style.zoom = z; el.style.maxWidth = z ? 'none' : ''; };
    zoomTo(inner, '');
    if (!meetFitFrame) {
        meetFitFrame = document.createElement('iframe');
        meetFitFrame.setAttribute('sandbox', 'allow-same-origin');
        meetFitFrame.setAttribute('aria-hidden', 'true'); meetFitFrame.tabIndex = -1;
        meetFitFrame.style.cssText = 'position:fixed; left:-10000px; top:0; width:190mm; height:277mm; border:0; visibility:hidden;';
        document.body.appendChild(meetFitFrame);
    }
    const d = meetFitFrame.contentDocument;
    d.open(); d.write(printHtml(`<div style="width:190mm;">${inner.outerHTML}</div>`).replace('</head>', '<style>body{margin:0}</style></head>')); d.close();
    const copy = d.getElementById('meetDocInner');
    if (!copy?.lastElementChild) return;
    const height = () => copy.lastElementChild.getBoundingClientRect().bottom - copy.getBoundingClientRect().top;
    if (height() <= MEET_PAGE_H - 4) return;
    for (let z = 0.98; z >= MEET_MIN_ZOOM - 0.001; z -= 0.02) {
        zoomTo(copy, z.toFixed(2));
        if (height() <= MEET_PAGE_H - 4) { zoomTo(inner, z.toFixed(2)); return; }
    }
}

function readMeetingForm() {
    return {
        type: 'meet', meetType: _meetType || 'regular', meetDate: document.getElementById('meetDate').value,
        meetTime: document.getElementById('meetTime').value, meetPlace: document.getElementById('meetPlace').value,
        agendaTitle: document.getElementById('agendaTitle').value, lastMonthReport: document.getElementById('lastMonthReport').value,
        thisMonthResolution: document.getElementById('thisMonthResolution').value,
        inc1_cur: getAccVal('inc1_cur'), inc1_acc: getAccVal('inc1_acc'),
        inc2_cur: getAccVal('inc2_cur'), inc2_acc: getAccVal('inc2_acc'),
        inc3_cur: getAccVal('inc3_cur'), inc3_acc: getAccVal('inc3_acc'),
        inc4_cur: getAccVal('inc4_cur'), inc4_acc: getAccVal('inc4_acc'),
        inc5_cur: getAccVal('inc5_cur'), inc5_acc: getAccVal('inc5_acc'),
        inc6_cur: getAccVal('inc6_cur'), inc6_acc: getAccVal('inc6_acc'),
        inc7_cur: getAccVal('inc7_cur'), inc7_acc: getAccVal('inc7_acc'), inc7_label: (document.getElementById('inc7_label')?.value || ''),
        exp1_cur: getAccVal('exp1_cur'), exp1_acc: getAccVal('exp1_acc'),
        exp2_cur: getAccVal('exp2_cur'), exp2_acc: getAccVal('exp2_acc'),
        exp3_cur: getAccVal('exp3_cur'), exp3_acc: getAccVal('exp3_acc'),
        exp4_cur: getAccVal('exp4_cur'), exp4_acc: getAccVal('exp4_acc'),
        exp5_cur: getAccVal('exp5_cur'), exp5_acc: getAccVal('exp5_acc'), exp5_label: (document.getElementById('exp5_label')?.value || ''),
        exp6_cur: getAccVal('exp6_cur'), exp6_acc: getAccVal('exp6_acc'),   // 법인세
        meetPhotos: [...state.currentMeetPhotos],
        photoPerPage: _meetPhotoPerPage,   // 사진 배치(자동·1·2·4장) — 문서 수정에서 되살림
        ...(meetV2() ? meetV2Raw() : {})
    };
}
// 새 서식 저장값 — agendaTitle(목록 제목)·thisMonthResolution(소장 휴대폰 요약 managerMobile.js)은 안건에서 만든다
function meetV2Raw() {
    const agendas = readAgendas();
    const named = agendas.filter(a => a.title.trim());
    return { fmt: 'v2', agendas, agendaTitle: named[0]?.title.trim() || '',
        thisMonthResolution: named.map((a, i) => `${circ(i)} ${a.title.trim()}${a.result ? ` — ${a.result}` : ''}`).join('\n') };
}

export function readMeetingDraft() {
    const d = readMeetingForm();
    return d.agendaTitle || d.lastMonthReport || d.thisMonthResolution || d.meetPhotos.length ||
        d.agendas?.some(a => Object.values(a).some(v => String(v).trim())) ||
        Object.entries(d).some(([key, value]) => /^(inc|exp)\d+_(cur|acc|label)$/.test(key) && value)
        ? { ...d, fromExisting: !!state.editingMeetId } : null;
}

function submitMeeting(action) {
    // 저장 직전 최신 입력·사진으로 회의록 본문을 다시 생성 (미리보기 후 사진을 추가해도 누락 방지)
    generateMeetDoc();
    const docHtml = document.getElementById('meetPreviewArea').innerHTML;
    if(docHtml.includes("실시간으로 나타납니다")) return uiAlert('문서 내용이 비어 있습니다. 내용을 입력해 주세요.');
    
    const formSnap = readMeetingForm();
    const editingId = state.editingMeetId;
    const photosSnap = [...(state.currentMeetPhotos || [])];
    const title = formSnap.agendaTitle || "정기운영 회의록";
    // M4: 목록·월별 집계·누적액 이월이 전부 이 date를 쓰므로 '저장한 날'이 아니라 '회의일'로.
    // (7월 회의록을 8월에 저장해도 7월로 집계. 기존 문서는 소급되지 않음)
    const date = document.getElementById('meetDate').value || getTodayStr();
    // 고치는 중이면 무엇을 바꾸는지 밝힌다(10-19 — '공유하시겠습니까?'만 보고 저장해 옛 회의록이 덮였다)
    // 방금 저장한 것과 글자까지 같은 새 회의록이면 한 번 더 묻는다 — 공유 뒤 폼이 남아 있어 다시 누르면
    //   같은 제목·날짜 공유본이 두 건 생겼다(QA 12-01 §3). 막지는 않는다(일부러 하나 더 만들 수도 있다).
    const fp = JSON.stringify([title, date, action, formSnap]);
    const again = !editingId && state.lastMeetSavedFp === fp;
    const msg = editingId
        ? html`${editingMeetName()}을 지금 내용으로 바꿀까요?<br><span class="modal-note">${action === '임시저장' ? '임시 저장만 하고 공유는 안 해요.' : '바꾼 내용이 관리단과 공유돼요.'}</span>`
        : again ? html`방금 ${action === '임시저장' ? '임시 저장한' : '공유한'} 회의록과 내용이 같아요.<br><span class="modal-note">계속하면 같은 회의록이 하나 더 생겨요.</span>`
        : action === '임시저장' ? '회의록을 임시 저장할까요?' : '회의록을 관리단과 공유할까요?';

    uiConfirm({ msg, ok: editingId ? '바꾸기' : again ? '하나 더 만들기' : action === '임시저장' ? '임시 저장' : '공유' }, async () => {
        const attempted = autoSaveToLocalStorage('meet', true);
        showLoading('사진 업로드 중...');
        try {
            // 사진을 Storage에 업로드
            const meetPhotoUrls = await uploadPhotosToStorage(photosSnap, 'meetings');
            
            const rawData = { ...formSnap, meetPhotos: meetPhotoUrls };
            
            // HTML에서도 Base64를 URL로 교체
            let finalHtml = docHtml;
            for (let i = 0; i < photosSnap.length; i++) {
                if (photosSnap[i].startsWith('data:') && meetPhotoUrls[i]) {
                    finalHtml = finalHtml.replaceAll(photosSnap[i], meetPhotoUrls[i]);
                }
            }

            showLoading('저장 중...');
            if (editingId) {
                await aptCol("meetings").doc(editingId).update({ 
                    title: title, html: finalHtml, date: date, status: action, rawData: rawData,
                    timestamp: firebase.firestore.FieldValue.serverTimestamp() 
                });
                if (state.editingMeetId === editingId) state.editingMeetId = null;
            } else {
                await aptCol("meetings").add({
                    title: title, html: finalHtml, date: date, status: action, rawData: rawData,
                    timestamp: firebase.firestore.FieldValue.serverTimestamp()
                });
                state.lastMeetSavedFp = fp;   // 다음에 똑같이 누르면 위 확인창이 알린다
            }
            uiAlert(action === '임시저장' ? '임시저장 되었습니다.' : '회의록이 등록되어 관리단과 공유됩니다.');
            state.currentMeetPhotos = [];
            renderPhotos('meet');
            setMeetSaveLabel(false);
            clearLocalStorageDraft('meet', attempted);
        } catch (err) { uiAlert('오류가 발생했습니다: ' + escHtml(err.message)); } finally { hideLoading(); }
    });
}

// ============================================
// 회의록 로드
// ============================================
// 열어 둔 회의록이 다른 세션에서 고쳐지거나 지워지면(또는 관리단에게 안 보이는 임시저장으로 돌아가면) 본문·인쇄 버튼을 닫는다.
//   ★닫기만 한다 — 다시 그려 주면 보던 사람이 바뀐 줄 모른 채 인쇄할 수 있다. 다시 열면 최신본이다.
function closeMeetIfChanged() {
    const view = document.getElementById('meetViewArea');
    const id = view?.dataset.openId;
    if (!view || view.style.display === 'none' || !id) return;
    const doc = state.meetingsData.find(m => m.id === id);
    const hidden = doc && doc.status === '임시저장' && state.currentUserRole !== 'manager';
    if (doc && !hidden && doc.html === state.openMeetHtml) return;
    view.style.display = 'none';
    delete view.dataset.openId;
    uiToast(doc && !hidden ? '보던 회의록이 고쳐졌어요. 목록에서 다시 열어 주세요.' : '보던 회의록이 삭제됐어요.', 'info');
}

function loadMeetings() {

    setSubscription('meetings', aptCol("meetings").orderBy("timestamp", "desc").onSnapshot(snapshot => {
        state.meetingsData = [];
        const listContainer  = document.getElementById('meetHistoryListContainer');
        const draftContainer = document.getElementById('meetDraftListContainer');

        listContainer.innerHTML  = '';
        draftContainer.innerHTML = '';

        const officialCards = [];
        const draftCards = [];

        snapshot.forEach(doc => { const data = doc.data(); data.id = doc.id; state.meetingsData.push(data); });
        // 회의일 순(최근 회의가 위) — 저장 순이면 옛 회의록을 고친 순간 맨 위로 올라와 '7월 15일'로 보여
        //   "오늘 쓴 게 어디 갔지?"가 됐다(10-16 · 10-19 UX 점검). 같은 날이면 저장 순(쿼리 순서, 안정 정렬)
        state.meetingsData.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
        // 날짜에 이름표 — 회의일과 마지막 저장일이 다르면 둘 다(어느 날짜인지 몰라 헷갈렸다)
        const when = (d) => {
            const saved = d.timestamp?.toDate?.()?.toLocaleDateString('sv-SE');
            return saved && saved !== d.date ? `회의일 ${dateKo(d.date)} · 마지막 저장 ${dateKo(saved)}` : `회의일 ${dateKo(d.date)}`;
        };

        // 데스크톱 그룹웨어식(ui-v2) 표 칸 — 회의일 · 구분. 평소엔 .v2d 로 숨는다
        const v2Cols = (d) => html`<span class="meet-card-d v2d">${dateKo(d.date)}</span><span class="meet-card-k v2d">${(d.rawData?.meetType || 'regular') === 'temp' ? '임시회의' : '정기회의'}</span>`;
        const v2n = document.getElementById('meetV2Sub');
        if (v2n) v2n.textContent = `관리단과 공유된 ${state.meetingsData.filter(d => d.status !== '임시저장').length}건`;
        state.meetingsData.forEach(data => {
            if (data.status === '임시저장') {
                if (state.currentUserRole === 'manager') {
                    draftCards.push(html`
                        <div class="meet-card card-hover-shadow" data-action="viewApproval" data-id="${data.id}" data-type="meeting">
                            <div>
                                <div class="meet-card-ttl">${data.title}</div>
                                <div class="meet-card-meta">${when(data)}</div>
                            </div>
                            ${v2Cols(data)}
                            <span class="meet-badge">임시저장</span>
                        </div>`);
                }
            } else {
                officialCards.push(html`
                    <div class="meet-card card-hover-shadow" data-action="viewApproval" data-id="${data.id}" data-type="meeting">
                        <div>
                            <div class="meet-card-ttl">${data.title}</div>
                            <div class="meet-card-meta">${when(data)}</div>
                        </div>
                        ${v2Cols(data)}
                        <span class="meet-badge">공유됨</span>
                    </div>`);
            }
        });
        const hasOfficial = officialCards.length > 0;
        const hasDraft    = draftCards.length > 0;
        if (hasOfficial) listContainer.innerHTML  = html`${officialCards}`;
        if (hasDraft)    draftContainer.innerHTML = html`${draftCards}`;
        closeMeetIfChanged();

        if (!hasOfficial) listContainer.innerHTML  = html`<p class="appr-empty">등록된 회의록이 없습니다.</p>`;
        if (!hasDraft)    draftContainer.innerHTML = html`<p class="appr-empty">임시 저장된 회의록이 없습니다.</p>`;

        // 임시 저장함은 들어 있을 때만 — 비어 있는 큰 칸이 실제 목록을 아래로 밀었다(10-19 UX 점검 · 휴대폰에서 더 밀림)
        const draftSection = document.getElementById('meetDraftSection');
        if (draftSection) {
            draftSection.style.display = (state.currentUserRole === 'manager' && hasDraft) ? 'block' : 'none';
        }
    }));
}

function publishMeetingDraft(id) {
    uiConfirm({ ok: '공유', msg: '회의록을 관리단과 공유할까요?' }, async () => {
        showLoading('공유 중...');
        try {
            await aptCol("meetings").doc(id).update({
                status: '최종저장',
                timestamp: firebase.firestore.FieldValue.serverTimestamp()
            });
            document.getElementById('meetViewArea').style.display = 'none';
            uiAlert('회의록이 관리단과 공유되었습니다.');
        } catch (err) { uiAlert('오류 발생: ' + escHtml(err.message)); } finally { hideLoading(); }
    });
}

function deleteMeeting(id) {
    uiConfirm({ ok: '삭제', msg: '회의록을 삭제할까요?' }, async () => {
        showLoading('삭제 중...');
        try {
            await aptCol("meetings").doc(id).delete();
            document.getElementById('meetViewArea').style.display = 'none';
        } catch (err) { uiAlert('오류 발생: ' + escHtml(err.message)); } finally { hideLoading(); }
    });
}

function restoreMeetingForm(rawData) {
    _meetV2 = Array.isArray(rawData.agendas);   // 불러온 회의록의 서식대로(옛 회의록은 옛 칸으로)
    renderAgendas(_meetV2 && rawData.agendas.length ? rawData.agendas : [{}]);
    syncMeetMode();
    setMeetType(rawData.meetType || 'regular');
    setMeetPhotoPerPage(rawData.photoPerPage || 'auto');
    document.getElementById('meetDate').value = rawData.meetDate || '';
    document.getElementById('meetTime').value = rawData.meetTime || '';
    document.getElementById('meetPlace').value = rawData.meetPlace || '';
    document.getElementById('agendaTitle').value = rawData.agendaTitle || '';
    document.getElementById('lastMonthReport').value = rawData.lastMonthReport || '';
    document.getElementById('thisMonthResolution').value = rawData.thisMonthResolution || '';

    document.getElementById('inc1_cur').value = rawData.inc1_cur || ''; document.getElementById('inc1_acc').value = rawData.inc1_acc || '';
    document.getElementById('inc2_cur').value = rawData.inc2_cur || ''; document.getElementById('inc2_acc').value = rawData.inc2_acc || '';
    document.getElementById('inc3_cur').value = rawData.inc3_cur || ''; document.getElementById('inc3_acc').value = rawData.inc3_acc || '';
    document.getElementById('inc4_cur').value = rawData.inc4_cur || ''; document.getElementById('inc4_acc').value = rawData.inc4_acc || '';
    document.getElementById('inc5_cur').value = rawData.inc5_cur || ''; document.getElementById('inc5_acc').value = rawData.inc5_acc || '';
    document.getElementById('inc6_cur').value = rawData.inc6_cur || ''; document.getElementById('inc6_acc').value = rawData.inc6_acc || '';
    document.getElementById('inc7_cur').value = rawData.inc7_cur || ''; document.getElementById('inc7_acc').value = rawData.inc7_acc || ''; document.getElementById('inc7_label').value = rawData.inc7_label || '';

    document.getElementById('exp1_cur').value = rawData.exp1_cur || ''; document.getElementById('exp1_acc').value = rawData.exp1_acc || '';
    document.getElementById('exp2_cur').value = rawData.exp2_cur || ''; document.getElementById('exp2_acc').value = rawData.exp2_acc || '';
    document.getElementById('exp3_cur').value = rawData.exp3_cur || ''; document.getElementById('exp3_acc').value = rawData.exp3_acc || '';
    document.getElementById('exp4_cur').value = rawData.exp4_cur || ''; document.getElementById('exp4_acc').value = rawData.exp4_acc || '';
    document.getElementById('exp5_cur').value = rawData.exp5_cur || ''; document.getElementById('exp5_acc').value = rawData.exp5_acc || ''; document.getElementById('exp5_label').value = rawData.exp5_label || '';
    // 법인세 추가(2026-08-11) 이전 문서엔 이 필드가 없다 — 없으면 빈칸(0으로 채우면 없는 사실이 생긴다)
    document.getElementById('exp6_cur').value = rawData.exp6_cur || ''; document.getElementById('exp6_acc').value = rawData.exp6_acc || '';
    clearAccCarry(); // 13c: 남아 있던 이월이 불러온 누적값을 덮어쓰지 않게
    calcAcc();
    // ★회계표는 이제 항상 펼쳐져 있다(2026-08-26).
    //   예전엔 여기서 accDetails.open 을 켰다. <details> 가 <div> 로 바뀌어 죽은 줄이라 지웠다.

    state.currentMeetPhotos = [...(rawData.meetPhotos || [])];
    renderPhotos('meet');

    document.getElementById('meetViewArea').style.display = 'none';
    changeTab('tab5');
    // 13c: dom.changeTab 직접 호출이라 main.js 탭 진입 렌더를 안 거침 — 불러온 데이터로 즉시 렌더
    generateMeetDoc();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    rememberDraftForm('meet');
}

export function restoreLocalMeetingDraft(data) {
    state.editingMeetId = null;
    setMeetSaveLabel(false);
    restoreMeetingForm(data);
}

function editMeeting(id) {
    const doc = state.meetingsData.find(a => a.id === id);
    if(!doc || !doc.rawData) return uiAlert('옛 방식으로 저장된 문서라 고칠 수 없어요.');

    uiConfirm({ ok: '불러오기', msg: '회의록을 불러와 고칠까요?' }, () => {
        state.editingMeetId = id;
        setMeetSaveLabel(doc.status === '최종저장'); // 공유된 문서 수정이면 '수정 저장'
        restoreMeetingForm(doc.rawData);
        // 확인창 뒤에 안내창을 또 띄우지 않는다 — 두 번 눌러야 했고 '아래 문서'는 PC(문서가 오른쪽)에서 틀렸다(10-19 UX 점검).
        //   무엇을 고치는 중인지는 저장 버튼('수정 저장')과 저장 확인창(editingMeetName)이 말한다
        uiToast(doc.status === '최종저장' ? '회의록을 불러왔어요. 고친 뒤 [수정 저장]을 눌러 주세요.' : '임시 저장한 회의록을 불러왔어요. 이어서 쓰면 돼요.', 'info', 3500);
    });
}


async function aiRefineMeet(targetId) {
    const content = document.getElementById(targetId).value;
    if(!content.trim()) return uiAlert('내용을 입력해주세요.');
    showLoading('AI 회의 안건 생성 중...');
    
    // ★마지막 두 문장이 각각 실측으로 들어온 것이다(scripts/compare-ai-quality.mjs, 8케이스×3회):
    //   · '지어내지 말 것' — 없으면 막연한 표현을 구체 숫자로 메운다
    //   · '마크다운 금지' — 이 결과는 textarea 로 들어가고 문서에선 utils/text.js 의 formatIndent() 를
    //     지나는데, 그 함수는 HTML 이스케이프만 하고 마크다운을 변환하지 않는다.
    //     즉 '**굵게**' 가 인쇄된 회의록에 별표 그대로 찍힌다. 지금 배포본(3.5-flash)이 22/24 오염이었다.
    //     이 한 절로 0/24. ★formatIndent 가 마크다운을 렌더하게 바뀌면 이 절은 빼도 된다(한 쌍).
    const systemPrompt = `입력된 텍스트를 회의 안건 형식에 맞게 명확한 개조식(번호 매기기 등)으로 요약 및 변환하시오. 격식 있는 문어체를 사용하며 불필요한 사담은 배제할 것. 결과 텍스트만 출력할 것. 원본에 있는 금액·수량은 결과에도 반드시 남기고, 원본에 없는 날짜·금액·수치를 새로 지어내지 말 것. 별표(*)나 우물정(#) 같은 마크다운 기호는 쓰지 말고 일반 텍스트로만 쓸 것.`;

    try {
        // ★quality:'high' 를 뗐다(2026-08-26). 실측에서 lite 가 전 항목 우위였다 —
        //   형식 24/24 동률, 사실누락 0/69, 지어냄 1/24(상위 9/24), 마크다운 0/24(상위 22/24),
        //   중앙 1.3초(상위 7.9초). 상위 모델은 같은 날 503 을 세 번 냈다.
        const text = await geminiText({ prompt: content, system: systemPrompt, temperature: 0.3 });
        const targetEl = document.getElementById(targetId);
        targetEl.value = text.trim();
        // 13c: .value 직접 대입은 input 이벤트가 없어 라이브 프리뷰가 못 봄 — 수동 발화
        targetEl.dispatchEvent(new Event('input', { bubbles: true }));
    } catch (err) { uiAlert(err.message); } finally { hideLoading(); }
}

// 회의록 작성 폼 전체 초기화
function resetMeetForm() {
    uiConfirm({ ok: '지우기', msg: '작성 중인 회의록을 지울까요?<br><span class="modal-note">임시 저장한 문서는 그대로 남아요.</span>' }, () => {
        clearMeetForm();
        uiAlert('초기화되었습니다.');
    });
}

// '새 회의록 쓰기'(10-19) — 고치던 회의록이 폼에 남아 있으면 '새로 쓰기'가 곧 그 회의록 고치기였다:
//   새로 쓴 10월 내용이 7월 회의록을 통째로 덮고 원본은 남지 않았다(예시 데이터로 재현 · §4.10).
//   고치던 중이면 그만둘지 묻고 폼을 비운다. 고치던 게 없으면 쓰던 새 초안은 그대로 둔다.
//   open = main.js 의 탭 이동(진입 훅까지 타야 미리보기가 그려진다)
function newMeeting(open) {
    if (!state.editingMeetId) return open();
    uiConfirm({ ok: '새로 쓰기', msg: html`${editingMeetName()}을 그만 고치고 새로 쓸까요?<br><span class="modal-note">고치던 내용은 저장되지 않아요. 원래 회의록은 그대로예요.</span>` }, () => { clearMeetForm(); open(); });
}

// 고치는 회의록 이름 — "7월 15일 회의록 '급수펌프 점검의 건'"(확인창에서 무엇을 바꾸는지 밝힌다)
function editingMeetName() {
    const m = (state.meetingsData || []).find(x => x.id === state.editingMeetId);
    return m ? `${dateKo(m.date)} 회의록 '${m.title || ''}'` : '저장된 회의록';
}

// 작성 폼 비우기 — 초기화와 '새 회의록 쓰기'가 같이 쓴다(비우는 항목이 갈리면 한쪽만 고쳐진다 · §9 체크리스트)
function clearMeetForm() {
        // 회의 유형: 기본 정기회의로 · 사진 배치: 자동으로
        setMeetType('regular');
        setMeetPhotoPerPage('auto');

        // 기본 정보
        document.getElementById('meetDate').value     = '';
        document.getElementById('meetTime').value     = '18:00';
        document.getElementById('meetPlace').value    = '관리실';
        document.getElementById('agendaTitle').value  = '';

        // 본문
        document.getElementById('lastMonthReport').value     = '';
        document.getElementById('thisMonthResolution').value = '';

        // 회계 입력 모두 비우고 합계 재계산
        const accIds = [
            'inc1_cur','inc2_cur','inc3_cur','inc4_cur','inc5_cur','inc6_cur','inc7_cur',
            'inc1_acc','inc2_acc','inc3_acc','inc4_acc','inc5_acc','inc6_acc','inc7_acc',
            'inc7_label',
            'exp1_cur','exp2_cur','exp6_cur','exp3_cur','exp4_cur','exp5_cur',
            'exp1_acc','exp2_acc','exp6_acc','exp3_acc','exp4_acc','exp5_acc',
            'exp5_label'
        ];
        accIds.forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
        clearAccCarry(); // 13c: 이월 상태도 함께 해제
        calcAcc();
        // (회계표 접기는 없앴다 — 항상 펼쳐져 있어 초기화할 상태가 없다)

        // 사진 비움
        state.currentMeetPhotos = [];
        renderPhotos('meet');

        // 미리보기 영역 안내문 복원
        const preview = document.getElementById('meetPreviewArea');
        if (preview) preview.innerHTML = '<p class="df-preview-empty">내용을 입력하면 문서가 여기에 실시간으로 나타납니다.</p>';

        // 편집 상태 해제 — 안 비우면 초기화 후 새로 작성해 저장 시
        // 직전 편집하던(공유된) 회의록을 덮어쓰는 사고가 남
        state.editingMeetId = null;
        setMeetSaveLabel(false);

        // 서식: 현장 설정으로 되돌리고 안건 칸 하나로
        _meetV2 = null;
        renderAgendas([{}]);
        syncMeetMode();

        // localStorage 초안 삭제
        clearLocalStorageDraft('meet');
}

// ── 회의록 미리보기 축소(fit-to-width) ─────────────────────────────
// 정식 A4 서식 문서를 우측 칸 폭에 맞춰 "작은 페이지"처럼 축소. transform 만 적용하므로
// meetDocContent.innerHTML 은 원본 그대로 → printDoc(인쇄/PDF)에는 영향 없음.
// ponytail: 페이지 폭을 794px(A4 96dpi 근사)로 가정. 서식이 크게 바뀌면 이 값만 조정.
const MEET_PREVIEW_PAGE_W = 794;
function fitMeetDocPreview() {
    const doc = document.getElementById('meetDocContent');
    const scaler = document.getElementById('meetDocScaler');
    if (!doc || !scaler || !doc.innerHTML.trim()) return;
    const avail = scaler.clientWidth;
    if (!avail) return; // 숨겨진 상태(placeholder)면 패스 — 표시될 때 다시 호출됨
    doc.style.width = MEET_PREVIEW_PAGE_W + 'px';
    doc.style.transformOrigin = 'top left';
    const scale = Math.min(1, avail / MEET_PREVIEW_PAGE_W);
    doc.style.transform = 'scale(' + scale + ')';
    scaler.style.height = (doc.offsetHeight * scale) + 'px';
    // 쪽 경계(A4) — 기안 미리보기와 같은 방식(main.js initPreviewScaler). 다 그은 뒤 높이를 다시 맞춘다
    markPageBreaks(doc, scaler, scale).then(() => { scaler.style.height = (doc.offsetHeight * scale) + 'px'; }, e => console.error('쪽 경계', e));
}
(function initMeetDocScaler() {
    const doc = document.getElementById('meetDocContent');
    if (!doc) return;
    new MutationObserver(() => {
        fitMeetDocPreview();
        // 사진 등 늦게 로드되는 요소가 있으면 로드 후 한 번 더 맞춤
        doc.querySelectorAll('img').forEach(img => { if (!img.complete) img.addEventListener('load', fitMeetDocPreview, { once: true }); });
    }).observe(doc, { childList: true });
    window.addEventListener('resize', fitMeetDocPreview);
})();

export { syncMeetMode, addMeetAgenda, moveMeetAgenda, delMeetAgenda, pickPrevRecords, setMeetType, setMeetPhotoPerPage, fitMeetOnePage, newMeeting, formatAccInput, parseAccValue, calcAcc, getAccVal, generateMeetDoc, submitMeeting, loadMeetings, deleteMeeting, publishMeetingDraft, editMeeting, aiRefineMeet, resetMeetForm, loadWorklogsToReport, loadPrevAccCarry };
