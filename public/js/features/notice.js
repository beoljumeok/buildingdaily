// ============================================
// 공고문 — 2-30 (2026-10-07, 샘플위탁사 파일럿 · 시안 docs/mockups_20261007/ ①②⑥)
//   승강기·게시판에 붙이는 A4 한 장. 종류마다 서식을 만들지 않는다 —
//   뼈대 3개(일정형·당부형·소집형) × 모양 2가지(공문형·안내문형). 종류는 미리 채워 주는 문구일 뿐이다.
//
// ★날짜·시간은 사람이 고른다. 종류(프리셋)도, 지난 공고 불러오기도, AI 다듬기도 날짜 칸을 채우지 않는다.
//   공고문은 날짜가 전부인데, AI 는 막연한 날짜를 구체 날짜로 '메우는' 버릇이 실측됐다(운영 가이드 §4.13).
// ★인쇄 문서에 display:flex 금지(§4.9) — 아래 NOTICE_CSS 는 블록 흐름과 표만 쓴다.
// ★목록 태그(ol·ul·li)를 쓰지 않는다 — 결재함 살균기(approvals.js sanitizeStoredHtml, 손대지 않는 곳)가
//   그 태그를 글자로 펼쳐서, 회장 명의 공고를 결재함에서 열거나 인쇄하면 안건·당부가 한 줄로 붙는다. div + 번호 글자로 쓴다.
// ★직인 그림은 넣지 않는다. '(인)' 자리만 두고 실제 도장을 찍는다 — 앱이 직인을 그려 내면 안 된다.
// ★관리단 회장 명의는 결재를 거친다(시안 ① 결정) — 결재함에 type:'notice' 로 올라가고, 승인 뒤 결재함에서 인쇄한다.
// ============================================
import { state } from '../store.js';
import { aptCol, auth, getAptName } from '../api/firebase.js';
import { html, escHtml, uiAlert, uiConfirm, uiToast, showLoading, hideLoading, changeTab } from '../utils/dom.js';
import { getTodayStr } from '../utils/date.js';
import { printDoc } from './print.js';
import { geminiText } from '../api/gemini.js';

// ── 뼈대와 종류 ─────────────────────────────────────
// sk: 'event'(일정형 — 언제 무슨 일) · 'ask'(당부형 — 날짜 없이 당부만) · 'meeting'(소집형 — 관리단 집회)
const SK_LABEL = { event: '일정형', ask: '당부형', meeting: '소집형' };
// 종류 = 미리 채워 주는 문구. 날짜·시간·장소·안건은 절대 채우지 않는다.
export const NOTICE_PRESETS = {
    water:    { label: '단수',        sk: 'event', title: '단수 안내', target: '건물 전체',
                what: '저수조 청소·소독 작업으로 아래 시간 동안 물이 나오지 않습니다.',
                asks: ['필요한 물은 미리 받아 두세요', '작업 중에는 수도꼭지를 잠가 주세요', '끝난 뒤 처음 나오는 물은 1~2분 흘려보내 주세요'] },
    power:    { label: '정전',        sk: 'event', title: '정전 안내', target: '건물 전체',
                what: '전기설비 정기점검으로 아래 시간 동안 전기가 끊깁니다.',
                asks: ['승강기가 멈춥니다 — 미리 내려와 주세요', '컴퓨터는 미리 저장하고 꺼 주세요', '냉장·냉동고 문은 열지 말아 주세요'] },
    elevator: { label: '승강기 점검', sk: 'event', title: '승강기 점검 안내', target: '',
                what: '승강기 정기점검으로 점검 시간 동안 승강기 운행이 멈춥니다.',
                asks: ['점검 중에는 계단을 이용해 주세요', '짐 옮기실 일은 점검 시간을 피해 주세요'] },
    pest:     { label: '소독·방역',   sk: 'event', title: '소독 안내', target: '공용부 및 각 호실',
                what: '건물 공용부와 각 호실 소독을 실시합니다.',
                asks: ['소독 시간에 계시지 않으면 관리사무소에 미리 알려 주세요', '소독 뒤 30분 정도 환기해 주세요'] },
    fire:     { label: '소방 점검',   sk: 'event', title: '소방시설 점검 안내', target: '',
                what: '소방시설 작동점검으로 점검 중 경보음이 울릴 수 있습니다.',
                asks: ['경보음이 울려도 놀라지 마세요', '점검자가 호실을 방문할 수 있습니다'] },
    works:    { label: '공사·소음',   sk: 'event', title: '공사 안내', target: '',
                what: '공사로 소음과 먼지가 생길 수 있습니다.',
                asks: ['통행에 주의해 주세요', '불편을 드려 죄송합니다'] },
    parking:  { label: '주차장',      sk: 'event', title: '주차장 이용 안내', target: '지하 주차장',
                what: '주차장 바닥 작업으로 아래 시간 동안 주차장을 이용할 수 없습니다.',
                asks: ['작업 전까지 차량을 옮겨 주세요'] },
    freeze:   { label: '동파 주의',   sk: 'ask', title: '동파 주의', what: '겨울철 수도 동파를 막아 주세요',
                asks: ['퇴근·외출 때 수도꼭지를 조금 틀어 두세요', '계량기함 보온재가 빠졌는지 봐 주세요', '화장실·탕비실 창문은 꼭 닫아 주세요', '물이 안 나오면 뜨거운 물을 붓지 말고 관리사무소에 알려 주세요'] },
    recycle:  { label: '분리수거',    sk: 'ask', title: '분리수거 안내', what: '정해진 곳에 나누어 내놓아 주세요',
                asks: ['종이·플라스틱·캔은 따로 묶어 주세요', '음식물은 전용 수거함에 넣어 주세요', '대형 폐기물은 관리사무소에 먼저 알려 주세요'] },
    smoking:  { label: '금연',        sk: 'ask', title: '금연 안내', what: '건물 안과 출입구 주변은 금연 구역입니다',
                asks: ['계단·화장실·복도에서 흡연하지 말아 주세요', '지정된 흡연 구역을 이용해 주세요'] },
    assembly: { label: '관리단 집회', sk: 'meeting', title: '관리단 정기집회 소집 공고', signer: '관리단 회장',
                what: '관리규약에 따라 관리단 정기집회를 아래와 같이 소집하오니 구분소유자 여러분께서는 참석하여 주시기 바랍니다.',
                asks: ['참석이 어려우시면 위임장을 관리사무소에 미리 제출하여 주시기 바랍니다', '안건 자료는 관리사무소에서 열람하실 수 있습니다'] },
    free:     { label: '직접 쓰기',   sk: 'event', title: '', target: '', what: '', asks: [] },
};
// 소집 통지 기간의 기본값 — 집합건물법은 집회일 1주일 전 통지가 기본이고 관리규약으로 달리 정할 수 있다.
//   ★현장 규약이 다르면 이 경고는 '확인하세요'일 뿐 막지 않는다(사람이 판단한다).
export const MEETING_NOTICE_DAYS = 7;

state.notice = { sk: 'event', style: 'b', preset: '', signer: '관리사무소장', lastSavedKey: '' };

// ── 폼 ↔ 값 ─────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const val = (id) => (($(id) || {}).value || '').trim();
const lines = (id) => val(id).split(/\r?\n/).map((s) => s.replace(/^\s*(?:[-•·*]|\d+[.)])\s*/, '').trim()).filter(Boolean);

export function readNotice() {
    const n = state.notice;
    return {
        sk: n.sk, style: n.style, preset: n.preset, signer: n.signer,
        title: val('noticeTitle'), date: val('noticeDate'), start: val('noticeStart'), end: val('noticeEnd'),
        target: val('noticeTarget'), place: val('noticePlace'), what: val('noticeWhat'),
        asks: lines('noticeAsks'), agenda: lines('noticeAgenda'), contact: val('noticeContact'),
        postDate: val('noticePostDate') || getTodayStr(),
    };
}

function fillFields(f, { keepDates }) {
    const set = (id, v) => { const el = $(id); if (el) el.value = v || ''; };
    set('noticeTitle', f.title); set('noticeTarget', f.target); set('noticePlace', f.place);
    set('noticeWhat', f.what); set('noticeAsks', (f.asks || []).join('\n')); set('noticeAgenda', (f.agenda || []).join('\n'));
    set('noticeContact', f.contact);
    if (!keepDates) { set('noticeDate', ''); set('noticeStart', ''); set('noticeEnd', ''); }
}

// ── 날짜·시각 글자 ──────────────────────────────────
const WD = '일월화수목금토';
function dparts(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return { y, mo, d, w: WD[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()] };
}
export function korTime(hm) {
    const m = String(hm || '').match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return '';
    const h = Number(m[1]), mi = Number(m[2]);
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h < 12 ? '오전' : '오후'} ${h12}시${mi ? ` ${mi}분` : ''}`;
}
const longDate = (iso) => { const p = dparts(iso); return p ? `${p.y}년 ${p.mo}월 ${p.d}일(${p.w})` : ''; };
const dotDate = (iso) => { const p = dparts(iso); return p ? `${p.y}. ${String(p.mo).padStart(2, '0')}. ${String(p.d).padStart(2, '0')}.` : ''; };
const timeRange = (s, e) => [s, e].filter(Boolean).join(' ~ ');
const korRange = (s, e) => [korTime(s), korTime(e)].filter(Boolean).join(' ~ ');
// 게시일 → 집회일 며칠 전인가(달력 일수). 둘 다 있어야 잰다.
export function daysBefore(postIso, eventIso) {
    const a = dparts(postIso), b = dparts(eventIso);
    if (!a || !b) return null;
    return Math.round((Date.UTC(b.y, b.mo - 1, b.d) - Date.UTC(a.y, a.mo - 1, a.d)) / 86400000);
}

// ── 인쇄물 ───────────────────────────────────────────
// ★자체 완결이어야 한다 — printDoc·printApproval 이 앱 CSS 없는 새 창에 이 HTML 만 넣어 인쇄한다.
//   그래서 스타일을 <style> 로 같이 싣는다(지출품의서와 같은 방식). url()·@import 금지 — 결재함 살균기가 지운다.
//   단위는 mm/pt — 인쇄 폭(A4 − 여백 10mm×2 = 190mm)에 맞춘다. 화면 미리보기는 main.js 가 폭에 맞춰 줄인다.
const NOTICE_CSS = `
.bdn { box-sizing: border-box; width: 100%; max-width: 190mm; margin: 0 auto; color: #111; background: #fff;
  font-family: 'Malgun Gothic', '맑은 고딕', 'Pretendard Variable', sans-serif; word-break: keep-all; }
.bdn * { box-sizing: border-box; }
.bdn .ph { color: #9AA2AF; }
.bdn-a .bdn-frame { border: 2px solid #111; min-height: 262mm; padding: 13mm 13mm 10mm; }
.bdn-a .bdn-head { text-align: center; font-size: 36pt; font-weight: 800; letter-spacing: .5em; padding-left: .5em; }
.bdn-a .bdn-title { text-align: center; font-size: 19pt; font-weight: 700; margin-top: 4mm; padding-bottom: 5mm; border-bottom: 4px double #111; }
.bdn-a .bdn-lead { font-size: 12.5pt; line-height: 1.8; margin: 6mm 0 0; }
.bdn-a table.bdn-tbl { width: 100%; border-collapse: collapse; margin-top: 6mm; font-size: 12.5pt; }
.bdn-a .bdn-tbl th { width: 28mm; background: #F1F1F1; border: 1.5px solid #111; padding: 3.5mm 0; font-weight: 700; letter-spacing: .4em; padding-left: .4em; }
.bdn-a .bdn-tbl td { border: 1.5px solid #111; padding: 3.5mm 5mm; line-height: 1.55; }
.bdn-a .bdn-tbl td b { font-size: 14pt; font-weight: 800; }
.bdn-a .bdn-tbl .bdn-ag + .bdn-ag { margin-top: 1mm; }
.bdn-a .bdn-asks { margin: 5mm 0 0; font-size: 12pt; line-height: 1.9; }
.bdn-a .bdn-asks.num { font-size: 13pt; line-height: 2; }
.bdn-a .bdn-contact { margin-top: 5mm; font-size: 12pt; }
.bdn-a .bdn-thanks { text-align: center; font-size: 13.5pt; font-weight: 600; margin-top: 10mm; }
.bdn-a .bdn-date { text-align: center; font-size: 13.5pt; margin-top: 6mm; letter-spacing: .08em; }
.bdn-a .bdn-sign { text-align: center; font-size: 18pt; font-weight: 800; margin-top: 6mm; letter-spacing: .06em; }
.bdn-sign .in { font-size: 12pt; font-weight: 400; color: #555; margin-left: 3mm; letter-spacing: 0; }
.bdn-b { border: 1px solid #DDD; min-height: 262mm; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.bdn-b .bdn-band { background: #17305E; color: #fff; padding: 12mm 14mm 10mm; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.bdn-b .bdn-kicker { font-size: 12.5pt; font-weight: 600; }
.bdn-b .bdn-big { font-size: 50pt; font-weight: 900; line-height: 1.12; margin-top: 2mm; letter-spacing: -.02em; }
.bdn-b .bdn-big.m { font-size: 38pt; }
.bdn-b .bdn-big.s { font-size: 28pt; }
.bdn-b .bdn-when { margin: 10mm 14mm 0; border: 3px solid #17305E; border-radius: 4mm; padding: 6mm 8mm; }
.bdn-b .bdn-when .d { font-size: 28pt; font-weight: 900; letter-spacing: -.02em; }
.bdn-b .bdn-when .d span { font-size: 18pt; font-weight: 800; margin-left: 2mm; }
.bdn-b .bdn-when .t { font-size: 24pt; font-weight: 800; margin-top: 1mm; letter-spacing: -.02em; }
.bdn-b .bdn-when .p { font-size: 15pt; font-weight: 700; margin-top: 2mm; }
.bdn-b .bdn-why { margin: 9mm 14mm 0; font-size: 16pt; line-height: 1.55; font-weight: 500; }
.bdn-b .bdn-sub { margin: 10mm 14mm 0; font-size: 21pt; font-weight: 800; letter-spacing: -.02em; }
.bdn-b .bdn-h { margin: 8mm 14mm 0; font-size: 13pt; font-weight: 800; color: #17305E; }
.bdn-b .bdn-list { margin: 6mm 14mm 0; }
.bdn-b .bdn-li { position: relative; padding-left: 12mm; margin-bottom: 4mm; font-size: 15.5pt; font-weight: 600; line-height: 1.45; }
.bdn-b .bdn-li .n { position: absolute; left: 0; top: .5mm; width: 8.5mm; height: 8.5mm; border-radius: 50%;
  background: #17305E; color: #fff; text-align: center; line-height: 8.5mm; font-size: 12.5pt; font-weight: 800;
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.bdn-b .bdn-contact { margin: 6mm 14mm 0; font-size: 13pt; font-weight: 700; }
.bdn-b .bdn-foot { margin: 14mm 14mm 10mm; border-top: 2px solid #111; padding-top: 6mm; }
.bdn-b .bdn-foot .thx { font-size: 15pt; font-weight: 700; }
.bdn-b .bdn-foot .from { font-size: 12pt; color: #333; margin-top: 3mm; }
.bdn-b.mtg .bdn-band { padding: 9mm 14mm 7mm; }
.bdn-b.mtg .bdn-when { margin-top: 7mm; padding: 4.5mm 7mm; }
.bdn-b.mtg .bdn-when .d { font-size: 24pt; }
.bdn-b.mtg .bdn-when .t { font-size: 20pt; }
.bdn-b.mtg .bdn-when .p { font-size: 13pt; }
.bdn-b.mtg .bdn-why { margin-top: 6mm; font-size: 12.5pt; }
.bdn-b.mtg .bdn-h { margin-top: 6mm; }
.bdn-b.mtg .bdn-list { margin-top: 3mm; }
.bdn-b.mtg .bdn-li { font-size: 13.5pt; margin-bottom: 2.5mm; }
.bdn-b.mtg .bdn-li .n { width: 7.5mm; height: 7.5mm; line-height: 7.5mm; font-size: 11pt; }
.bdn-b.mtg .bdn-notes { margin: 5mm 14mm 0; font-size: 12pt; line-height: 1.7; }
.bdn-b.mtg .bdn-foot { margin-top: 9mm; }
`;

// 비었을 때 보여 줄 자리표시(회색) — 인쇄 전에 채우게 한다
const or = (v, ph) => (v ? v : html`<span class="ph">${ph}</span>`);
const bigClass = (t) => ((t || '').length > 12 ? 's' : (t || '').length > 7 ? 'm' : '');

export function buildNoticeHtml(f, aptName) {
    const site = aptName || '';
    const signer = f.signer || '관리사무소장';
    const signLine = html`${site} ${signer}<span class="in">(인)</span>`;
    const isMeeting = f.sk === 'meeting', isAsk = f.sk === 'ask';
    const when = isMeeting
        ? [longDate(f.date), f.start].filter(Boolean).join(' ')
        : [longDate(f.date), timeRange(f.start, f.end)].filter(Boolean).join(' ');
    let body;
    if (f.style === 'a') {
        const head = isMeeting ? '소집공고' : isAsk ? '안내' : '공고';
        const lead = isMeeting ? f.what : (f.what ? html`항상 건물 관리에 협조해 주시는 입주자 여러분께 감사드립니다.<br>${f.what}` : '');
        const rows = isAsk ? '' : html`
            <table class="bdn-tbl">
                <tr><th>일시</th><td>${when ? html`<b>${when}</b>` : or('', '날짜를 고르면 여기 나타납니다')}</td></tr>
                ${isMeeting ? html`<tr><th>장소</th><td>${or(f.place, '장소')}</td></tr>`
                    : (f.target ? html`<tr><th>대상</th><td>${f.target}</td></tr>` : '')}
                ${isMeeting ? html`<tr><th>안건</th><td>${f.agenda.length ? f.agenda.map((a, i) => html`<div class="bdn-ag">${i + 1}. ${a}</div>`) : or('', '안건을 한 줄에 하나씩')}</td></tr>` : ''}
            </table>`;
        const asks = f.asks.length
            ? (isAsk ? html`<div class="bdn-asks num">${f.asks.map((a, i) => html`<div>${i + 1}. ${a}</div>`)}</div>`
                     : html`<div class="bdn-asks">${f.asks.map((a) => html`<div>※ ${a}</div>`)}</div>`)
            : '';
        body = html`<div class="bdn bdn-a"><div class="bdn-frame">
            <div class="bdn-head">${head}</div>
            <div class="bdn-title">${or(f.title, '제목을 적으면 여기 나타납니다')}</div>
            ${lead ? html`<p class="bdn-lead">${lead}</p>` : ''}
            ${rows}${asks}
            ${f.contact ? html`<div class="bdn-contact">문의: ${f.contact}</div>` : ''}
            <div class="bdn-thanks">${isAsk ? '함께 지켜 주셔서 감사합니다.' : isMeeting ? '구분소유자 여러분의 많은 참석을 바랍니다.' : '입주자 여러분의 양해와 협조를 부탁드립니다.'}</div>
            <div class="bdn-date">${dotDate(f.postDate)}</div>
            <div class="bdn-sign">${signLine}</div>
        </div></div>`;
    } else {
        const p = dparts(f.date);
        const kicker = `${site} ${isMeeting ? '관리단' : '관리사무소'} ${isAsk ? '당부' : '알림'}`;
        const whenBox = isAsk ? '' : html`<div class="bdn-when">
                ${p ? html`<div class="d">${p.mo}월 ${p.d}일<span>${p.w}요일</span></div>` : html`<div class="d ph">날짜를 고르세요</div>`}
                ${f.start ? html`<div class="t">${isMeeting ? korTime(f.start) : korRange(f.start, f.end)}</div>` : ''}
                ${isMeeting ? html`<div class="p">장소 · ${or(f.place, '장소')}</div>` : (f.target ? html`<div class="p">${f.target}</div>` : '')}
            </div>`;
        const listItems = isMeeting ? f.agenda : f.asks;
        body = html`<div class="bdn bdn-b${isMeeting ? ' mtg' : ''}">
            <div class="bdn-band"><div class="bdn-kicker">${kicker}</div><div class="bdn-big ${bigClass(f.title)}">${or(f.title, '제목')}</div></div>
            ${whenBox}
            ${isAsk ? (f.what ? html`<div class="bdn-sub">${f.what}</div>` : '') : (f.what ? html`<div class="bdn-why">${f.what}</div>` : '')}
            ${isMeeting ? html`<div class="bdn-h">안건</div>` : ''}
            ${listItems.length ? html`<div class="bdn-list">${listItems.map((a, i) => html`<div class="bdn-li"><span class="n">${i + 1}</span>${a}</div>`)}</div>` : (isMeeting ? html`<div class="bdn-why ph">안건을 한 줄에 하나씩</div>` : '')}
            ${isMeeting && f.asks.length ? html`<div class="bdn-notes">${f.asks.map((a) => html`※ ${a}<br>`)}</div>` : ''}
            ${f.contact ? html`<div class="bdn-contact">문의 · ${f.contact}</div>` : ''}
            <div class="bdn-foot"><div class="thx">${isAsk ? '함께 지켜 주셔서 감사합니다.' : isMeeting ? '많은 참석을 바랍니다.' : '양해와 협조 부탁드립니다.'}</div>
                <div class="from">${dotDate(f.postDate)} · ${signLine}</div></div>
        </div>`;
    }
    return `<style>${NOTICE_CSS}</style>` + body;
}

// ── 화면 ─────────────────────────────────────────────
function syncControls() {
    const n = state.notice;
    document.querySelectorAll('#tabNotice [data-action="setNoticeSk"]').forEach((b) => b.classList.toggle('on', b.dataset.sk === n.sk));
    document.querySelectorAll('#tabNotice [data-action="setNoticeStyle"]').forEach((b) => b.classList.toggle('on', b.dataset.style === n.style));
    document.querySelectorAll('#tabNotice [data-action="pickNoticePreset"]').forEach((b) => b.classList.toggle('on', b.dataset.k === n.preset));
    document.querySelectorAll('#tabNotice input[name="noticeSigner"]').forEach((r) => { r.checked = r.value === n.signer; });
    // 뼈대마다 쓰는 칸만 보인다
    document.querySelectorAll('#tabNotice [data-sk-only]').forEach((el) => {
        el.style.display = el.dataset.skOnly.split(' ').includes(n.sk) ? '' : 'none';
    });
    const lbl = (id, t) => { const el = $(id); if (el) el.textContent = t; };
    lbl('noticeWhatLabel', n.sk === 'ask' ? '한 줄 요약' : n.sk === 'meeting' ? '알리는 말' : '무슨 일인가요');
    lbl('noticeAsksLabel', n.sk === 'meeting' ? '덧붙일 말(한 줄에 하나)' : '당부(한 줄에 하나)');
    lbl('noticeStartLabel', n.sk === 'meeting' ? '시각' : '시작');
    // 결재: 관리단 회장 명의면 결재함으로, 관리사무소장 명의면 바로 인쇄
    const viaApproval = n.signer === '관리단 회장';
    const pr = $('noticePrintBtn'), sb = $('noticeSubmitBtn'), hint = $('noticeSignerHint');
    if (pr) pr.style.display = viaApproval ? 'none' : '';
    if (sb) sb.style.display = viaApproval ? '' : 'none';
    if (hint) hint.textContent = viaApproval
        ? '관리단 회장 이름으로 붙이는 공고는 결재를 받은 뒤 결재함에서 인쇄합니다.'
        : '관리사무소장 이름이면 바로 인쇄합니다.';
}

function renderDeadline(f) {
    const el = $('noticeDeadline');
    if (!el) return;
    if (f.sk !== 'meeting') { el.style.display = 'none'; return; }
    const n = daysBefore(f.postDate, f.date);
    el.style.display = '';
    if (n === null) { el.className = 'notice-dl'; el.textContent = '게시일과 집회일을 고르면 며칠 전 공고인지 셉니다.'; return; }
    const ok = n >= MEETING_NOTICE_DAYS;
    el.className = 'notice-dl ' + (ok ? 'ok' : 'warn');
    el.textContent = ok
        ? `✓ 게시 ${f.postDate.slice(5).replace('-', '.')} → 집회 ${f.date.slice(5).replace('-', '.')} · ${n}일 전 — 1주일 전 기준 충족`
        : `집회 ${n}일 전 게시 — 1주일 전 기준보다 짧습니다. 관리규약에서 기간을 달리 정했는지 확인하세요.`;
}

export function renderNoticePreview() {
    const area = $('noticePreviewArea');
    if (!area) return;
    const f = readNotice();
    syncControls();
    renderDeadline(f);
    area.innerHTML = buildNoticeHtml(f, getAptName());
}

export function onNoticeTabEnter() {
    const pd = $('noticePostDate');
    if (pd && !pd.value) pd.value = getTodayStr();
    renderNoticePreview();
}

export function setNoticeSk(el) {
    const sk = el.dataset.sk;
    if (!SK_LABEL[sk]) return;
    state.notice.sk = sk;
    // 모양 기본값 — 소집형은 공문형, 나머지는 안내문형(사용자가 바꾸면 그대로 둔다)
    if (sk === 'meeting') { state.notice.style = 'a'; state.notice.signer = '관리단 회장'; }
    renderNoticePreview();
}
export function setNoticeStyle(el) {
    state.notice.style = el.dataset.style === 'a' ? 'a' : 'b';
    renderNoticePreview();
}
export function setNoticeSigner(el) {
    state.notice.signer = el.value === '관리단 회장' ? '관리단 회장' : '관리사무소장';
    renderNoticePreview();
}

const hasContent = () => ['noticeTitle', 'noticeWhat', 'noticeAsks', 'noticeAgenda', 'noticeTarget', 'noticePlace'].some((id) => val(id));
export function pickNoticePreset(el) {
    const p = NOTICE_PRESETS[el.dataset.k];
    if (!p) return;
    const apply = () => {
        state.notice.preset = el.dataset.k;
        state.notice.sk = p.sk;
        state.notice.style = p.sk === 'meeting' ? 'a' : 'b';
        state.notice.signer = p.signer || '관리사무소장';
        // ★날짜·시각은 그대로 둔다 — 프리셋은 문구만 채운다
        fillFields({ title: p.title, target: p.target || '', place: '', what: p.what, asks: p.asks, agenda: [], contact: val('noticeContact') }, { keepDates: true });
        renderNoticePreview();
    };
    if (hasContent()) uiConfirm(`지금 쓴 내용을 '${escHtml(p.label)}' 문구로 바꿀까요?<br><span style="color:var(--text-sub); font-size:13px;">날짜·시간은 그대로 둡니다.</span>`, apply);
    else apply();
}

export function resetNoticeForm() {
    uiConfirm('작성 중인 공고문을 지울까요?', () => {
        fillFields({}, { keepDates: false });
        const pd = $('noticePostDate'); if (pd) pd.value = getTodayStr();
        Object.assign(state.notice, { sk: 'event', style: 'b', preset: '', signer: '관리사무소장', lastSavedKey: '' });
        window.editingApprovedDocId = null;   // §4.10 — 다른 문서의 편집 상태를 이 폼이 물고 가지 않게
        renderNoticePreview();
    });
}

// ── 검증 · 저장 · 인쇄 · 결재 ─────────────────────────
function validate(f) {
    if (!f.title) return '제목을 적어 주세요.';
    if (f.sk !== 'ask' && !f.date) return '날짜를 골라 주세요.';
    if (f.sk === 'meeting' && !f.place) return '집회 장소를 적어 주세요.';
    if (f.sk === 'meeting' && !f.agenda.length) return '안건을 한 줄에 하나씩 적어 주세요.';
    return '';
}
// 소집형은 1주일 전 기준보다 짧으면 한 번 묻는다(막지는 않는다 — 규약이 다를 수 있다)
function confirmDeadline(f, go) {
    if (f.sk !== 'meeting') return go();
    const n = daysBefore(f.postDate, f.date);
    if (n !== null && n < MEETING_NOTICE_DAYS) {
        return uiConfirm(`집회 ${n}일 전 게시입니다 — 1주일 전 기준보다 짧습니다.<br><span style="color:var(--text-sub); font-size:13px;">관리규약에서 기간을 달리 정했다면 그대로 진행하세요.</span>`, go);
    }
    return go();
}
const savedKey = (f) => JSON.stringify(f);
// 지난 공고 불러오기용으로 남긴다. 같은 내용을 여러 번 인쇄해도 한 번만 남긴다.
async function saveNotice(f, extra = {}) {
    const key = savedKey(f);
    if (state.notice.lastSavedKey === key && !extra.approvalId) return;
    await aptCol('notices').add({ ...f, ...extra, createdBy: auth.currentUser ? auth.currentUser.uid : '',
        createdAt: firebase.firestore.FieldValue.serverTimestamp() });
    state.notice.lastSavedKey = key;
}

export function printNotice() {
    const f = readNotice();
    const err = validate(f);
    if (err) return uiAlert(err);
    confirmDeadline(f, async () => {
        renderNoticePreview();
        // 남기기는 인쇄를 막지 않는다 — 저장이 실패해도 종이는 나가야 한다(지난 공고 목록에만 빠진다)
        saveNotice(f).catch((e) => { console.error('공고문 저장 실패(인쇄는 진행):', e); uiToast('지난 공고 목록에 남기지 못했어요. 인쇄는 그대로 됩니다.'); });
        printDoc('noticePreviewArea');
    });
}

export function submitNotice() {
    const f = readNotice();
    const err = validate(f);
    if (err) return uiAlert(err);
    confirmDeadline(f, () => uiConfirm('관리단 결재함으로 올리시겠습니까?', async () => {
        showLoading('결재 올리는 중...');
        try {
            renderNoticePreview();
            const ref = await aptCol('approvals').add({
                type: 'notice',
                title: `[공고] ${f.title}`,
                html: buildNoticeHtml(f, getAptName()),
                date: getTodayStr(),
                status: '대기', vpStatus: '대기', presStatus: '대기',
                rawData: { type: 'notice', ...f },
                timestamp: firebase.firestore.FieldValue.serverTimestamp(),
            });
            window.editingApprovedDocId = null;   // §4.10
            saveNotice(f, { approvalId: ref.id }).catch((e) => console.error('공고문 저장 실패(결재는 올라감):', e));
            uiAlert('결재권자에게 올렸습니다. 승인되면 결재함에서 인쇄하세요.');
        } catch (e) {
            uiAlert('오류가 발생했습니다: ' + escHtml(e.message));
        } finally { hideLoading(); }
    }));
}

// ── 지난 공고 불러오기 ─────────────────────────────────
// ★날짜·시각은 비워서 가져온다 — 작년 날짜가 그대로 붙어 나가는 사고를 막는다. 게시일은 오늘로.
export async function openNoticeHistory() {
    const box = $('noticeHistory');
    if (!box) return;
    if (box.style.display === 'block') { box.style.display = 'none'; return; }
    box.style.display = 'block';
    box.innerHTML = html`<div class="notice-hist-empty">불러오는 중…</div>`;
    try {
        const snap = await aptCol('notices').orderBy('createdAt', 'desc').limit(20).get();
        state.noticeHistory = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (!state.noticeHistory.length) { box.innerHTML = html`<div class="notice-hist-empty">아직 남긴 공고가 없습니다. 인쇄하거나 결재를 올리면 여기 쌓입니다.</div>`; return; }
        box.innerHTML = html`${state.noticeHistory.map((n) => html`<div class="notice-hist-row">
            <span class="t">${n.title || '(제목 없음)'}<small>${dotDate(n.postDate)} · ${SK_LABEL[n.sk] || ''}${n.approvalId ? ' · 결재' : ''}</small></span>
            <button type="button" class="btn outline" data-action="useNotice" data-id="${n.id}">이걸로 새로 쓰기</button>
        </div>`)}`;
    } catch (e) {
        console.error('지난 공고 조회 실패:', e);
        box.innerHTML = html`<div class="notice-hist-empty">불러오지 못했습니다. 잠시 후 다시 시도해 주세요.</div>`;
    }
}
export function useNotice(el) {
    const n = (state.noticeHistory || []).find((x) => x.id === el.dataset.id);
    if (!n) return;
    const go = () => {
        Object.assign(state.notice, { sk: SK_LABEL[n.sk] ? n.sk : 'event', style: n.style === 'a' ? 'a' : 'b', preset: n.preset || '', signer: n.signer || '관리사무소장', lastSavedKey: '' });
        fillFields(n, { keepDates: false });   // ★날짜·시각 비움
        const pd = $('noticePostDate'); if (pd) pd.value = getTodayStr();
        const box = $('noticeHistory'); if (box) box.style.display = 'none';
        renderNoticePreview();
        uiToast('불러왔어요. 날짜와 시간은 새로 골라 주세요.');
    };
    if (hasContent()) uiConfirm('지금 쓴 내용을 지우고 이 공고를 불러올까요?', go); else go();
}

// 결재함 → 반려·승인된 공고를 다시 쓸 때(approvals.js restoreApprovalForm)
export function restoreNoticeFromRawData(raw) {
    if (!raw) return;
    Object.assign(state.notice, { sk: SK_LABEL[raw.sk] ? raw.sk : 'event', style: raw.style === 'a' ? 'a' : 'b', preset: raw.preset || '', signer: raw.signer || '관리사무소장', lastSavedKey: '' });
    fillFields(raw, { keepDates: true });
    const set = (id, v) => { const el = $(id); if (el) el.value = v || ''; };
    set('noticeDate', raw.date); set('noticeStart', raw.start); set('noticeEnd', raw.end); set('noticePostDate', raw.postDate || getTodayStr());
    window.editingApprovedDocId = null;   // ★공고는 승인본을 제자리에서 고치지 않는다 — 다시 올린다(§4.10)
    changeTab('tabNotice', null);
    renderNoticePreview();   // dom.changeTab 직접 호출이라 main.js 탭 진입 렌더를 안 거친다
}

// ── AI 다듬기 ─────────────────────────────────────────
// ★문장만 다듬는다. 날짜·시간·장소·안건은 보내지도 않는다(칸이 따로 있다).
// ★아래 절들은 ai.js·meetings.js 와 같은 이유로 한 쌍이다(§4.13, scripts/check-ai-prompt-guards.mjs 가 지킨다):
//   '금액·수량 보존' ↔ '지어내지 말 것' · '마크다운 금지'(인쇄물에 별표가 글자로 찍힌다)
// ★실모델 검증 전이다(2026-10-07 — 이 세션엔 키가 없다). 배포 전에 실제 응답으로 확인할 것.
export function noticePrompt(what, asks) {
    return `당신은 집합건물 관리사무소의 공고문 작성을 돕는 AI입니다.
아래 [무슨 일]과 [당부]를 승강기·게시판에 붙이는 공고문 문장으로 다듬어 주세요.

[필수]
- 입주자에게 공손하고 짧은 문장으로 쓸 것
- [무슨 일]은 한두 문장, [당부]는 한 줄에 하나씩 최대 5줄
- 원본에 있는 금액·수량은 결과에도 반드시 남길 것
- 원본에 없는 날짜·금액·수치를 새로 지어내지 말 것. 원본이 막연하면 그대로 둘 것
- 별표(*)나 우물정(#) 같은 마크다운 기호는 쓰지 말 것
- 결과는 JSON 하나로만: {"what": "...", "asks": ["...", "..."]}

[무슨 일]
${what || '(없음)'}

[당부]
${(asks || []).join('\n') || '(없음)'}`;
}
// 모델 응답 변형은 프롬프트가 아니라 여기서 흡수한다(§4.14) — 코드펜스·배열 래핑·문자열 asks·글머리
export function parseNoticeRefine(text) {
    let t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    let o;
    try { o = JSON.parse(t); } catch { const m = t.match(/\{[\s\S]*\}/); if (!m) return null; try { o = JSON.parse(m[0]); } catch { return null; } }
    if (Array.isArray(o)) o = o[0];
    if (o && typeof o === 'object' && !('what' in o) && o.result) o = o.result;
    if (!o || typeof o !== 'object') return null;
    const clean = (s) => String(s || '').replace(/[*#`]/g, '').replace(/^\s*(?:[-•·]|\d+[.)])\s*/, '').trim();
    const asks = (Array.isArray(o.asks) ? o.asks : String(o.asks || '').split(/\r?\n/)).map(clean).filter(Boolean).slice(0, 5);
    const what = clean(o.what);
    if (!what && !asks.length) return null;
    return { what, asks };
}
export async function aiRefineNotice() {
    const what = val('noticeWhat');
    const asks = lines('noticeAsks');
    if (!what && !asks.length) return uiAlert('다듬을 내용을 먼저 적어 주세요.');
    showLoading('AI가 공고문 문장을 다듬고 있습니다', '약 5~10초 걸립니다');
    try {
        const out = parseNoticeRefine(await geminiText({ prompt: noticePrompt(what, asks), json: true }));
        if (!out) { uiAlert('AI 정리가 잘 안 됐어요. 쓰신 내용은 그대로 있어요.'); return; }
        if (out.what) $('noticeWhat').value = out.what;
        if (out.asks.length) $('noticeAsks').value = out.asks.join('\n');
        renderNoticePreview();
    } catch (e) {
        uiAlert('AI 처리 중 오류가 발생했습니다: ' + escHtml(e.message));
    } finally { hideLoading(); }
}
