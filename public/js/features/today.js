// ============================================
// 오늘 (간편 화면) — 기록(챗 입력→초안→저장) + 알림(오늘 챙길 일)
//   기록: 말하듯 입력 → Gemini 추출 → 초안 카드 확인 → 일지/민원 저장
//   알림: 미해결 민원·법정점검 D-day·결재 대기·어제 일지 — 전부 기존 컬렉션 읽기
//   저장 스키마는 기존 화면과 동일 (workLogs 날짜당 1문서 + 줄 append / complaints add)
// ============================================
import { state } from '../store.js';
import { loadHqInbox, renderInboxNotice, pendingInbox } from './workflow.js';
import { aptCol, logChange, auth, APT_ID, writeWorkLogDay } from '../api/firebase.js';
import { entryStart, entryDone } from '../usage.js';
import { html, escHtml, uiConfirm, uiToast } from '../utils/dom.js';
import { lineOf } from '../utils/text.js';
import { getTodayStr, fetchWithTimeout, withTimeout, dateKo } from '../utils/date.js';
import {
    buildRecord, dualWriteRecords,
    openPendingRecord, markRecordAi, closePendingRecords,
    softDeleteRecords, updateRecordText, isOnlyWorkLog, discardRecord, unsortedQueries, normLine,
    commitComplaintStatus, commitComplaintCreate, commitComplaintUpdate, commitComplaintDelete,
} from '../api/records.js';
import { setSubscription } from '../subscriptions.js';
import { renderCalendar } from './calendar.js';
import { geminiText, warmGemini } from '../api/gemini.js';
import { uploadPhotosToStorage, renderPhotos } from './photos.js';
import { renderTodayChips } from './todayChips.js';
import { approvalStatus } from './approvalStatus.js';
import { refreshSiteSummary } from './summary.js';
import { autoSaveToLocalStorage, clearLocalStorageDraft, readLocalStorageDraft, rememberDraftForm } from './drafts.js';
// main.js의 import 블록을 건드리지 않으려고 여기서 재수출한다 — data-action 등록은
// today.applyTodayChip으로 잡힌다(main.js에 이미 today 모듈이 import돼 있음).
export { applyTodayChip } from './todayChips.js';

state.todayMsgs = [];        // {role:'user'|'ai', content} | {role:'saved', head, keys} | {role:'choose', keys}
state.todayDrafts = [];      // [{kind, summary, location, category, date}] — 한 입력이 여러 건일 수 있음
state.todayDraftRaw = '';    // 이 초안들을 만든 원문 (고치기용)
state.todayPendingRecIds = []; // P0-4: 아직 안 닫힌 '원본 즉시 저장' 문서들
state.todayUnsorted = [];    // P0-6: 정리 안 된 기록(pending/failed/kind null)
state.todayInspection = null; // 6a 설비 점검 구조화 — { 'YYYY-MM-DD': [{facility,status,note}×4] } 날짜별 4칸, 언급 안 된 설비는 미기재(추측 금지)
state.todayInspectionSaved = null; // 저장이 확인된 오늘 설비 상태(세션 메모리) — 표준서식(6b)이 읽음
let inspectionSaveNotice = '';
const INSPECTION_SLOW = '시설물 점검 저장 확인 지연';
const INSPECTION_CAP_MS = 12000;
const inspectionWrites = new Map(); // 날짜별 서버 확인 대기 — 같은 요청을 중복 전송하지 않는다.
state.todayBusy = false;     // 추출 or 저장 중
state.todayBusyMsg = '';     // 진행 중 말풍선 문구 — 비면 '정리하는 중…'(기본)
// 사진 업로드 대기 상한. Storage 업로드 + Firestore 쓰기라 records.js 의 8초보다 넉넉하다.
// 짧게 잡으면 느린 회선에서 '아직 올라가는 중' 안내가 자주 떠 오히려 헷갈린다.
const PHOTO_CAP_MS = 45000;
state.todayComplaints = [];  // 미해결 민원
state.todaySafety = [];      // 미완료 점검
state.todayApprovals = [];   // 진행 중 결재
state.todayApprovalCount = 0;

// ── 피드 소스별 최초 도착 표식 ────────────────────────────────
// ★`[]` 와 `0` 만으로는 '아직 안 왔다' 와 '와 봤더니 0건' 이 구별되지 않는다.
//   2026-09-09 실측: 첫 스냅샷이 10~80초 늦는 회차에 화면이 '오늘은 챙길 일이 없어요' 를 띄웠다
//   — 미해결 민원 11건이 있는 상태에서. 스피너가 아니라 '답' 으로 보여서 소장은 느리다가 아니라
//   "데이터가 사라졌다" 로 겪는다. 그래서 소스마다 도착을 따로 적는다.
//   값: 'ok'(첫 스냅샷 도착) | 'fail'(에러 콜백). 키가 없으면 아직 미도착.
// ★state 에 두는 이유: 모듈 지역 변수면 바깥에서 못 건드려 동작 검증이 불가능하다
//   (scripts/check-today-empty.mjs 가 이 값을 세팅해 renderTodayFeed 를 직접 돌린다).
const FEED_SRC = ['complaints', 'safety', 'events', 'approvals', 'unsorted_byStatus', 'unsorted_byKind'];
const FEED_SLOW_MS = 12000;  // 이 이상 안 오면 문구만 바꾼다. ★도착으로 치지 않는다(§4.13 '느림'과 '실패'는 다르다)
state.todayFeedState = {};
state.todayFeedAt = Date.now();
let feedSlowTimer = null;
const feedOk = (k) => { state.todayFeedState[k] = 'ok'; };
// 에러도 '정해진 상태'다 — 여기서 다시 그리지 않으면 화면이 '불러오는 중' 에 영영 머문다.
const feedFail = (k, err) => { state.todayFeedState[k] = 'fail'; console.error('오늘화면 오류(' + k + '):', err); renderTodayFeed(); };
// ── 말로 수정/삭제용 세션 맥락 ──
// todayRecent: 이번 세션에 저장(또는 후보로 떠오른) 항목의 앵커 스택. 새로고침 시 휘발 —
//   그 전 것은 "탭에서 직접"으로 안내 (원거리 텍스트 매칭이 오삭제 최대 위험이라 의도적 제한)
state.todayRecent = [];      // [{k, kind:'일지'|'민원', id?, logDate?, line, date, deleted?}]
state.todayPending = null;   // 수정 대기 앵커 — 다음 입력을 교체 내용으로 소비
// 수정 대기 중 입력이 '취소'인가 — 취소 말만 있을 때만이다(2026-10-14 QA L02).
// ★첫머리만 보면 "아니 전화만 한거고 …" 같은 정정이 취소로 버려진다. 반대로 넓히면
//   "됐어 그냥"이 기록 내용으로 들어가므로 '그냥'·말끝까지 취소 말로 친다.
const EDIT_CANCEL_RE = /^(?:(?:아니(?:요|야)?|아냐|취소(?:해|할게|해줘|해요)?|됐어요?|그만(?:해|할게|해요)?|냅둬요?|놔둬요?|말아요?|안\s*할(?:래|게)?요?|하지\s*마(?:세요|요)?|그냥(?:\s*둬요?)?)[\s.,!?~…]*)+$/;
const EDIT_NO_PREFIX_RE = /^(?:아니(?:요|야)?|아냐)[\s,.…]+(?=\S)/;
state.todayChoose = null;    // 후보 2건+ 선택 대기 {op, newText}
state.todayDraftEditIdx = null; // 초안 항목 인라인 편집 중인 인덱스

// 휴대폰 화면 단계(home → write → review → done) — 아래 '휴대폰 화면' 절 참고. 맨 위에 두는 건
//   renderThread 가 어디서 먼저 불려도 이 값들이 이미 있게 하려고다.
let mScreen = 'home';
let mDeviceDraft = null;
let mDeviceSnapshot = null;
let mFrom = 0;        // '분류 확인'에 들어온 때의 todayMsgs 길이 — 그 뒤 메시지만 이 화면 몫이다
let mSheet = null;    // 아래에서 올라오는 창 { type:'draft', idx, kind } | { type:'saved', k }
let mUndo = null;     // 방금 뺀 초안 { idx, item, timer } — 4초 동안 되돌릴 수 있다
let mDone = null;     // '저장 완료' 문구 { title, sub }

let anchorSeq = 0;
const mkAnchor = (o) => { const a = { ...o, k: 'a' + (++anchorSeq) }; state.todayRecent.unshift(a); return a; };
const findAnchor = (k) => state.todayRecent.find(a => a.k === k);
const timeLabel = (d = new Date()) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');

// 6a 설비 점검 — 표준 4분야(2026-08-11 소장 인터뷰로 6→4 통합, stdlog.js와 같은 축).
//   급배수+냉난방 → 기계설비 / 건축·방수 제거. LLM이 준 것만 반영한다(추측 금지).
const STD_FACILITIES = ['승강기', '소방설비', '기계설비', '전기설비'];
// 모델이 뭐라고 부르든 4분야로 접는다. 소장이 실제로 쓰는 말이 기준 —
// "기계실 인버터"는 냉난방이든 급수든 기계설비, "복도등·EPS실"은 전기설비, "방화셔터"는 소방설비.
// includes 매칭이라 순서가 곧 우선순위다(먼저 걸리는 쪽이 이긴다).
const FACILITY_ALIAS = [
    ['승강기', ['승강기', '엘리베이터', '엘베', 'E/V', 'EV']],
    ['소방설비', ['소방', '방화', '화재', '스프링클러', '감지기', '수신반', '소화', '피난', '유도등', '비상벨', '제연']],
    ['기계설비', ['기계', '급배수', '급수', '배수', '펌프', '저수조', '물탱크', '집수정', '정화조',
        '냉난방', '보일러', '공조', '환기', '인버터', '배관', '난방', '냉방', '에어컨', '열교환기', '냉동기', '칠러', '팬코일']],
    ['전기설비', ['전기', 'EPS', '등기구', '복도등', '콘센트', '배전', '수전', '분전', '누전', '차단기', '센서등',
        '변압기', '한전', '발전기', '형광등', 'LED', '전등', '안정기']],
];
// ★장치가 설비를 정한다 — 놓인 곳이 아니다 (2026-11-09 실사용: "기계실 출입문 유도등 미점등"이 기계설비 이상으로 찍힘).
//   모델은 '기계실'을 보고 facility 를 기계설비로, 비고를 "출입문 유도등 미점등"으로 냈다. 비고에 놓인 곳과 상관없이
//   설비가 정해지는 장치가 **한 설비 것만** 보이면 그 설비로 옮긴다. 둘 이상이면("수신반 전원 차단기") 모델 판단을 둔다.
//   근거: 「집합건물 관리업무 매뉴얼」 시설물 점검 리스트(소방시설 전기분야 6 "피난유도등 점등").
//   일부러 뺀 것(같은 매뉴얼): 펌프(소방펌프·스프링클러펌프가 급수 펌프실 항목) · 맨 '감지기'(보일러실 CO감지기,
//   승강기 기계실 온도감지기) · '콘센트'(비상콘센트는 소방 전기분야) · '조명'(비상조명등은 소방).
// ponytail: 낱말 목록이다. 놓친 장치가 나오면 더할 것 — FACILITY_ALIAS 에도 있어야 FACILITY_WORD_RE 가 같이 본다.
//   검사: node scripts/check-inspection-device.mjs
const DEVICE_FACILITY = [
    ['소방설비', ['유도등', '화재감지기', '연기감지기', '열감지기', '수신반', '스프링클러', '소화기', '소화전']],
    ['전기설비', ['복도등', '등기구', '센서등', '차단기']],
];
// 줄 분류(category) 바로잡기 — 모델이 설비로 분류했는데 글에 다른 한 설비의 낱말만 보이면 그 설비로 (2026-12-18).
//   실사용: "새빛전기 정기점검 동행" 이 기계설비로 찍힘. 글에 '전기' 하나만 있으니 전기설비다.
//   두 설비 낱말이 같이 보이거나("새빛전기 소방점검") 모델이 설비가 아닌 분류(점검·순찰 등)를 냈으면 손대지 않는다.
// ponytail: FACILITY_ALIAS 낱말 포함 여부만 본다 — 업체명이 작업과 다른 설비를 가리키면("○○전기 펌프 수리" 는 두 설비라 안전)
//   한 설비 낱말만 있는 오판은 못 거른다. 사례가 나오면 낱말표를 좁힐 것. 검사: node scripts/check-line-facility.mjs
function lineFacility(cat, text) {
    if (!STD_FACILITIES.includes(cat) && cat !== '기타') return cat;
    const hits = FACILITY_ALIAS.filter(([, words]) => words.some(w => String(text || '').includes(w)));
    return hits.length === 1 ? hits[0][0] : cat;
}
function deviceFacility(note) {
    const hits = DEVICE_FACILITY.filter(([, words]) => words.some(w => String(note || '').includes(w)));
    return hits.length === 1 ? hits[0][0] : null;
}
// 소장이 "전부 정상"이라고 명시한 경우만 잡는 결정적 규칙.
// LLM(lite)이 이 총괄 표현을 자주 놓쳐 설비 카드가 안 뜨던 것 — 실모델 검증에서 확인.
// 추측이 아니라 "말한 것을 그대로 읽는" 처리라 미기재 원칙과 충돌하지 않는다.
const ALL_OK_RE = /(전부|모두|다)\s*(정상|이상\s*없|이상무)|이상\s*없(음|었|고|습니다)|특이사항\s*없/; // scripts/check-inspection-allok.mjs와 한 쌍
// 특정 설비를 지목한 "이상 없음"("소방 수신반 이상 없음")은 그 설비 얘기지 전체-정상이 아니다.
// 설비명이 보이면 단독 "이상 없음" 문구로 네 설비를 채우지 않는다(법정 증거 날조 방지) — 그 경우는 모델 ②경로 몫이고,
// 모델이 놓치면 표준일지에서 '이상 무'로 남는다(없는 정상보다 안전). "전부/모두/다 정상"처럼 명시적 전체-정상은 설비명이 있어도 성립.
// FACILITY_ALIAS와 같은 어휘를 쓴다 — 한쪽만 늘리면 "복도등 이상 없음"이 4설비를 채우는 사고가 난다.
const FACILITY_WORD_RE = new RegExp(FACILITY_ALIAS.flatMap(([, w]) => w).join('|'));
function allOkFromText(text) {
    const t = String(text || '');
    if (/(전부|모두|다)\s*(정상|이상\s*없|이상무)/.test(t)) return true;
    return /이상\s*없(음|었|고|습니다)|특이사항\s*없/.test(t) && !FACILITY_WORD_RE.test(t);
}
function normalizeInspection(arr) {
    if (!Array.isArray(arr) || !arr.length) return null;
    const byFac = {};
    for (const x of arr) {
        if (!x || typeof x.facility !== 'string') continue;
        // 정식 명칭이 그대로 오면 그걸 쓰고, 아니면 별칭으로 접는다("소방"→"소방설비", "펌프"→"기계설비")
        const f = deviceFacility(x.note)
            || STD_FACILITIES.find(s => x.facility.includes(s))
            || (FACILITY_ALIAS.find(([, words]) => words.some(w => x.facility.includes(w))) || [])[0];
        // ★이상 우선(①, 2026-09-22) — 같은 날짜 안에서 한 설비에 이상·정상이 같이 오면 이상을 남긴다.
        //   예전엔 뒤에 온 값이 덮어 "에러 확인 → 리셋 후 이상 없음"이 정상 하나로 남았다. 날짜는 inspectionByDate 가 먼저 가른다.
        if (f && !(byFac[f] && byFac[f].status === '이상' && x.status !== '이상')) {
            // ★한 설비에 이상이 둘이면 비고를 잇는다 — 뒤의 것이 앞의 것을 지우면 "3층 유도등"이 사라진다(2026-11-09)
            const prev = byFac[f]?.status === '이상' && x.status === '이상' ? byFac[f].note : '';
            const note = String(x.note || '').trim();
            byFac[f] = { status: x.status === '이상' ? '이상' : '정상', note: prev && note && !prev.includes(note) ? `${prev}, ${note}` : (prev || note) };
        }
    }
    if (!Object.keys(byFac).length) return null;
    return STD_FACILITIES.map(f => byFac[f]
        ? { facility: f, status: byFac[f].status, note: byFac[f].note }
        : { facility: f, status: '미기재', note: '' });
}

// ★설비 상태를 그 상태를 말한 날짜의 일지로(③, 2026-09-22). 예전엔 저장할 때 무조건 오늘이었다 —
//   "어제 오전 시설물 점검시 이상없음"이 오늘 표준일지 ①에 찍혔다(실데이터 · 데모 실UI 재현).
//   설비 항목마다 날짜를 정하고 (날짜, 설비)로 묶은 뒤 날짜마다 normalizeInspection(①)을 따로 돌린다 → { 날짜: 4칸 }.
//   ★날짜가 다른 같은 설비는 서로 덮지 않는다(B10) — "어제 승강기 정상 / 오늘 승강기 멈춤"은 두 칸이다.
//   날짜는 추측하지 않는다(entryDate). 못 정한 항목은 예전처럼 오늘.
// 설비 상태를 '말한' 문장인가 — entryDate 가 쓴다(이상=증상어, 정상=이상 없음류). 한쪽만 늘리지 말 것.
const SYMPTOM_RE = /점멸|고장|불량|미작동|오작동|작동\s*(안|않|불능|멈)|에러|오류|누수|누전|트립|파손|멈춤|멈춰|멈추|정지|압력\s*(미달|저하|낮)|부족|소음|균열|끊김|이상\s*(발생|증상|징후)/;
const NORMAL_RE = /이상\s*(없|무)|문제\s*없|특이사항\s*없|(^|[^비])정상/;
// 한 항목(설비·상태)의 날짜: ①초안 날짜가 하나면 그 날짜 ②그 설비로 분류된 초안 → 없으면 '점검·순찰' 초안 중
//   그 상태를 말한 초안의 날짜가 하나면 그 날짜 ③말한 초안이 없으면 그 초안들의 날짜가 하나일 때만. 아니면 null.
//   분류를 '점검·순찰'보다 먼저 보는 이유: "오늘 점검 전부 정상 / 어제 조명 나가서 교체"에서 전기 '이상'은
//   분류가 같은 어제 초안의 것이고, 전기 '정상'은 '정상'을 말한 오늘 점검 초안의 것이다(실측 hard-4).
function entryDate(slot, drafts) {
    const datesOf = (list) => [...new Set(list.map(d => d.date))];
    if (datesOf(drafts).length === 1) return drafts[0].date;
    const says = (d) => {
        const s = String(d.summary || '');
        return slot.status === '이상' ? SYMPTOM_RE.test(s) : NORMAL_RE.test(s) && !SYMPTOM_RE.test(s);
    };
    const pools = [drafts.filter(d => d.category === slot.facility), drafts.filter(d => d.category === '점검·순찰')];
    for (const p of pools) { const ds = datesOf(p.filter(says)); if (ds.length === 1) return ds[0]; }
    const pool = pools.find(p => p.length);
    return pool && datesOf(pool).length === 1 ? pool[0].date : null;
}
// ★증상을 적었는데 모델이 그 설비 칸을 안 줬으면 '이상'으로 채운다 (2026-11-10 대표 결정 · check-extract-hard #33).
//   "급수펌프 소음으로 업체 호출"만 있고 점검 칸이 비면 표준일지가 기계설비를 '이상 무'로 찍는다 — 같은 종이에 서로 다른 말.
//   전부 맞을 때만 채운다: ①일지 줄(민원은 세입자 전용부 일이 많아 뺀다) ②분류가 네 설비 중 하나 ③요약에 증상어
//   ④부정·정상 말이 없음("누수 없음"·"고장 아님"·"정상") ⑤모델이 그 설비를 아직 말하지 않음(정상이라 했으면 뒤집지 않는다).
//   '정지'는 증상으로 안 본다 — 청소·작업 때문에 세운 것(단수·정전)도 정지다.
//   비고는 요약에서 증상어까지(앞 쉼표 뒤부터) — "기계실 급수펌프 소음". 날짜는 entryDate 가 증상 말한 초안으로 정한다.
// ponytail: 부정 판정은 낱말(아니·아님·없) 하나라도 있으면 비켜서는 거친 규칙이다. 놓치면 예전처럼 칸이 빌 뿐이다.
//   검사: node scripts/check-inspection-date.mjs (B11)
function symptomInspection(items, insp) {
    const said = new Set((normalizeInspection(insp) || []).filter(s => s.status !== '미기재').map(s => s.facility));
    const out = [];
    for (const x of items || []) {
        const f = STD_FACILITIES.find(s => s === x.category);
        const s = String(x.summary || '');
        const m = s.replace(/정지/g, '  ').match(SYMPTOM_RE);   // 같은 길이로 지워 위치를 지킨다
        if (x.kind === '민원' || !f || said.has(f) || !m || NORMAL_RE.test(s) || /아니|아님|없/.test(s)) continue;
        const note = s.slice(s.lastIndexOf(',', m.index) + 1, m.index + m[0].length).trim().slice(-40);
        out.push({ facility: f, status: '이상', note });
        said.add(f);
    }
    return out;
}
function inspectionByDate(arr, drafts) {
    if (!Array.isArray(arr) || !arr.length) return null;
    const groups = {};
    for (const x of arr) {
        const slot = (normalizeInspection([x]) || []).find(s => s.status !== '미기재');   // 설비 이름 접기는 normalizeInspection 한 곳
        if (!slot) continue;
        (groups[entryDate(slot, drafts) || getTodayStr()] ||= []).push(x);
    }
    const out = {};
    for (const [d, xs] of Object.entries(groups)) out[d] = normalizeInspection(xs);
    return Object.keys(out).length ? out : null;
}
// 저장할 때 — 오늘은 예전처럼 덮어쓴다(기존 동작). 지난 날짜는 말한 설비만 바꾸고 그날 이미 적힌 다른 설비(옛 6분야 이름 포함)는 둔다 —
//   덮어쓰면 "어제 기계설비 압력 낮음" 한 줄이 어제 기록된 다른 설비를 '미기재'로 지운다. 읽는 쪽(stdlog·hqJudge·summary)은 이름으로 찾는다.
function mergeInspection(cur, insp, isToday) {
    if (isToday || !Array.isArray(cur)) return insp;
    const said = insp.filter(s => s.status !== '미기재');
    return [...cur.filter(c => !said.some(s => s.facility === c.facility)), ...said];
}

// ── 날짜 유틸 ────────────────────────────────────
function pad2(n) { return String(n).padStart(2, '0'); }
function shiftDateStr(dateStr, delta) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + delta);
    return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}
function diffFromToday(dateStr) {
    const t = new Date(getTodayStr());
    const d = new Date(dateStr);
    return Math.round((d - t) / 86400000);
}
// 초안 카드의 날짜 — '오늘/어제/그저께'는 오인식을 잡아내는 신호라 남기고,
// 실제 날짜는 앱 공용 표기(dateKo)를 붙인다. 예전엔 여기만 '(8/22 토)'였다.
function dateLabel(dateStr) {
    const diff = diffFromToday(dateStr);
    const rel = diff === 0 ? '오늘' : diff === -1 ? '어제' : diff === -2 ? '그저께' : '';
    const abs = dateKo(dateStr, { weekday: true });
    return rel ? `${rel} · ${abs}` : abs;
}
// 설비 점검 칩(정상=회색, 이상=빨강, 미기재=옅은 회색) — 대화 줄과 휴대폰 '분류 확인'이 같이 쓴다
function inspChips(slots) {
    return slots.map(f => {
        const cls = f.status === '이상' ? 'bad' : (f.status === '미기재' ? 'na' : 'ok');
        const label = f.status === '이상' ? `${f.facility} 이상${f.note ? ' · ' + f.note : ''}` : `${f.facility} ${f.status}`;
        return html`<span class="tdy6-fchip ${cls}">${label}</span>`;
    });
}
// '10월 2일 금요일' — 오늘 화면 머리(데스크톱)와 휴대폰 홈 카드가 같이 쓴다
function dayTitle() {
    const d = new Date(getTodayStr() + 'T00:00:00');
    return `${d.getMonth() + 1}월 ${d.getDate()}일 ${'일월화수목금토'[d.getDay()]}요일`;
}

// 2-30 — 몇 번 써 본 사람에겐 예시 칩을 안 띄운다(2026-10-07). 기준 = 일지 3일치.
//   logsData 는 모아보기의 월 범위 구독이라 월초엔 비어 있다 → 한 번 넘으면 현장·계정별로 기억한다.
// ponytail: 기억은 이 기기 localStorage 뿐. 새 기기에선 그 달 일지가 3일치 보이는 순간 다시 꺼진다.
const EX_OFF_DAYS = 3;
function examplesOff() {
    const key = `bd_tdy_ex_off_${APT_ID}_${(auth.currentUser || {}).uid || ''}`;
    try { if (localStorage.getItem(key)) return true; } catch { /* 저장소 막힘 — 아래 기준만 쓴다 */ }
    if ((state.logsData || []).filter(l => String(l.content || '').trim()).length < EX_OFF_DAYS) return false;
    try { localStorage.setItem(key, '1'); } catch { /* 다음에 다시 센다 */ }
    return true;
}

// 2-30 — 저장 줄 메타에 덧붙이는 사실들. ★문장을 앞세우지 않는다(2026-08-22: 적은 내용이 주인공).
//   오늘이 아닌 날짜로 들어간 줄 · 카톡에서 온 줄 · 자동 정리가 안 돼 쓰신 그대로 들어간 줄.
function savedExtra(a) {
    const d = a.logDate || a.date || '';
    // 글자는 그대로(' · 어제' …) — 조각마다 감싸 두면 데스크톱 그룹웨어식(ui-v2)이 작은 표시로 따로 그린다
    const ex = (t) => html`<span class="tdy6-saved-ex"><i> · </i>${t}</span>`;
    return html`${d && d !== getTodayStr() ? ex(dateLabel(d)) : ''}${a.origin === 'kakao' ? ex('카톡') : ''}${a.fallback ? ex('쓰신 그대로(자동 정리 안 됨)') : ''}`;
}

// ── 기록: 챗 렌더 ────────────────────────────────
function renderThread() {
    const thread = document.getElementById('todayThread');
    if (!thread) return;
    // 갱신 전에 판단해야 한다 — innerHTML을 갈고 나면 '읽던 위치'가 이미 사라져 있다
    const nearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
    // 10a 말풍선 문법: 내 말=오른쪽 파랑(원문 보존), AI=왼쪽 흰 풍선(저장 결과·칩·고치기)
    // 액션은 '방금 적은 것'에만 — 기능을 줄이는 게 아니라, 안 쓰는 기능의 존재감을 줄인다.
    // ★'줄 하나'가 아니라 '직전 적기 묶음' 기준이다. 한 번에 세 줄을 적으면 세 줄 다
    //   고칠 수 있어야 분류 오류 되돌리기(90.2% 정확도의 안전장치)가 살아 있다.
    //   새로고침 뒤 복원된 줄은 전부 '이전'이라 ×만 남는다 — 그때는 민원·모아보기 화면에서 고친다.
    let lastSavedIdx = -1;
    state.todayMsgs.forEach((m, i) => { if (m.role === 'saved' && m.keys.length) lastSavedIdx = i; });
    const parts = state.todayMsgs.map((m, mi) => {
        if (m.role === 'user') {
            return html`<div class="tdy6-me">${m.content}<div class="tdy6-me-t">${m.t || ''}</div></div>`;
        }
        if (m.role === 'saved') {
            // 저장 결과 — 한 줄씩 왼쪽 풍선. 칩(구분·카테고리) + 고치기·지우기
            const rows = m.keys.map(k => {
                const a = findAnchor(k);
                if (!a) return '';
                if (a.deleted) return html`<div class="tdy6-ai tdy6-gone">지웠어요 — ${a.line}</div>`;
                // 적은 내용이 주인공이다. "민원으로 접수했어요" 같은 시스템 문장을 앞세우면
                // 소장이 '기록하는 사람'이 아니라 'AI 분류를 검토하는 사람'이 된다(2026-08-22).
                // 분류·상태는 아래 한 줄 회색 메타로 내리고 색은 쓰지 않는다.
                // × 는 글과 같은 줄의 제 칸에 둔다 — 겹쳐 띄우면 긴 글 끝을 덮는다(2026-10-07)
                return html`<div class="tdy6-ai tdy6-saved">
                    <div class="tdy6-saved-top">
                        <div class="tdy6-saved-line">${a.line}</div>
                        <button type="button" class="tdy6-saved-x" data-action="deleteSavedItem" data-k="${a.k}"
                                aria-label="이 기록 지우기" title="지우기">×</button>
                    </div>
                    <div class="tdy6-saved-meta" data-kind="${a.kind}"><span class="tdy6-saved-kc">${a.kind}${a.category ? ' · ' + a.category : ''}${a.kind === '민원' ? (a.status === '완료' ? ' · 완료' : ' · 접수') : ''}</span>${savedExtra(a)}<span class="tdy6-saved-ok">✓ 저장됨</span></div>
                    ${mi === lastSavedIdx || (m.restored && state.todayMsgs[lastSavedIdx]?.restored) ? html`<div class="tdy6-acts">
                        <button type="button" data-action="editSavedItem" data-k="${a.k}">고치기</button>
                        <button type="button" data-action="switchSavedKind" data-k="${a.k}">${a.kind === '민원' ? '일지로 바꾸기' : '민원으로 바꾸기'}</button>
                        ${a.kind === '민원' ? html`<button type="button" data-action="toggleComplaintStatus" data-k="${a.k}">${a.status === '완료' ? '접수로 되돌리기' : '완료 표시'}</button>` : ''}
                    </div>` : ''}
                </div>`;
            });
            return html`${rows}`;
        }
        if (m.role === 'choose') {
            if (m.done) return html`<div class="tdy6-ai tdy6-gone">(지난 요청이에요)</div>`;
            // 후보 2건+ — 자동선택 금지, 탭으로만 진행 (확인창 반사탭 방어)
            const rows = m.keys.map(k => {
                const a = findAnchor(k);
                if (!a || a.deleted) return '';
                return html`<button type="button" class="tdy6-gate-btn" data-action="chooseTodayTarget" data-k="${a.k}">${a.line}</button>`;
            });
            return html`<div class="tdy6-ai tdy6-gate"><div class="tdy6-gate-q">어느 것을 말씀하시는 거예요?</div><div class="tdy6-gate-btns">${rows}</div></div>`;
        }
        return html`<div class="tdy6-ai">${m.content}</div>`;
    });
    if (state.todayPending) {
        parts.push(html`<div class="tdy6-ai tdy6-gate">
            <div class="tdy6-gate-q">고치는 중: ${state.todayPending.line}</div>
            <div class="tdy6-gate-hint">아래에 새 내용을 적어 보내면 바뀌어요.</div>
            <div class="tdy6-gate-btns"><button type="button" class="tdy6-gate-btn" data-action="cancelTodayPending">취소</button></div>
        </div>`);
    }
    if (state.todayInspection) {
        // ① 설비 점검 — 왼쪽 흰 풍선 안에 가로 설비 칩(정상=회색, 이상=빨강, 미기재=옅은 회색)
        // ★날짜별로 한 줄씩(③). 오늘 하나뿐이면 예전 모양 그대로, 지난 날짜가 끼면 줄마다 날짜를 붙인다.
        const dates = Object.keys(state.todayInspection).sort();
        const rows = dates.map(d => {
            const head = dates.length > 1 || d !== getTodayStr() ? html`<div class="tdy6-insp-foot">${dateLabel(d)}</div>` : '';
            return html`${head}<div class="tdy6-fchips">${inspChips(state.todayInspection[d])}</div>`;
        });
        parts.push(html`<div class="tdy6-ai tdy6-insp">
            <div class="tdy6-insp-hd">시설물 점검으로 정리했어요</div>
            ${rows}
            <div class="tdy6-insp-foot">말하지 않은 설비는 '미기재'로 남겨요</div>
            ${inspectionSaveNotice ? html`<div class="tdy6-insp-foot" role="status">${inspectionSaveNotice}</div>` : ''}
            ${!state.todayDrafts.length ? html`<div class="tdy6-gate-btns">
                <button type="button" class="tdy6-gate-btn on" data-action="saveTodayDraft" ${state.todayBusy ? html.raw('disabled') : ''}>${state.todayBusy ? '저장 확인 중…' : '점검 다시 저장'}</button>
            </div>` : ''}
        </div>`);
    }
    if (state.todayDrafts.length) {
        const n = state.todayDrafts.length;
        const items = state.todayDrafts.map((d, i) => html`<div class="tdy-item">
            <span class="tdy-item-acts">
                <button type="button" class="tdy-item-edit" data-action="editTodayDraftItem" data-idx="${i}" aria-label="이 항목 고치기">${html.raw('<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/></svg>')}</button>
                ${n > 1 ? html`<button type="button" class="tdy-item-x" data-action="removeTodayDraftItem" data-idx="${i}" aria-label="이 항목 빼기">${html.raw('<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>')}</button>` : ''}
            </span>
            <table>
                <tr><th>날짜</th><td class="${diffFromToday(d.date) !== 0 ? 'tdy-date-past' : ''}">${dateLabel(d.date)}</td></tr>
                <tr><th>구분</th><td><span class="tdy-chip">${d.kind}${d.category ? ' · ' + d.category : ''}</span><button type="button" class="tdy-kind-sw" data-action="toggleDraftKind" data-idx="${i}">${d.kind === '민원' ? '일지로 바꾸기' : '민원으로 바꾸기'}</button></td></tr>
                ${d.location ? html`<tr><th>위치</th><td>${d.location}</td></tr>` : ''}
                ${state.todayDraftEditIdx === i
                    ? html`<tr><th>내용</th><td><textarea class="tdy-item-editta" rows="2">${d.summary}</textarea>
                        <button type="button" class="tdy-item-ok" data-action="commitTodayDraftItem">확인</button></td></tr>`
                    : html`<tr><th>내용</th><td>${d.summary}</td></tr>`}
            </table>
            ${d.dup && d.kind === '민원' ? html`<div class="tdy-ask">같은 내용의 민원이 이미 접수돼 있어요 — 새로 들어온 건이 아니면 저장하지 마세요.</div>` : ''}
            ${d.ask ? html`<div class="tdy-ask">${d.ask} 다르면 연필 버튼으로 고쳐 주세요.</div>` : ''}
            ${d.fallback ? html`<div class="tdy-ask">자동 정리가 안 돼서 쓰신 그대로예요${d.origin === 'kakao' ? '(카톡)' : ''}. 필요하면 연필 버튼으로 고쳐 주세요.</div>` : ''}
        </div>`);
        // 여러 건이면 몇 건인지 알려 준다 — AI가 한 문장을 쪼갠 것이므로 사용자가 검토하고 저장
        const head = n > 1 ? `${n}건으로 나눴어요` : (state.todayDrafts[0].kind === '민원' ? '민원 접수 초안을 만들었어요' : '일지 초안을 만들었어요');
        parts.push(html`<div class="tdy6-ai tdy6-draft">
            <div class="tdy6-gate-q">${head}</div>
            ${items}
            <div class="tdy6-gate-btns">
                <button type="button" class="tdy6-gate-btn on" data-action="saveTodayDraft">${n > 1 ? `${n}건 모두 저장` : '이대로 저장'}</button>
                <button type="button" class="tdy6-gate-btn" data-action="fixTodayDraft">고치기</button>
            </div>
        </div>`);
    }
    if (state.todayBusy) parts.push(html`<div class="tdy6-ai tdy6-thinking">${state.todayBusyMsg || '적어 주신 내용을 정리하는 중'}</div>`);
    // 아직 아무것도 안 적은 화면은 '빈 화면'이 아니라 '적으라는 화면'이어야 한다(2026-08-22).
    // ★2026-08-06에 실사용자 요청으로 뺐던 자리다 — 그때 문제는 '몇 줄짜리 설명문'이었으므로
    //   한 줄만 둔다. 되돌리려면 이 삼항의 뒷항을 다시 ''로.
    // 2-30(2026-10-07): 맨 위 인사 말풍선으로 — 입력칸 위에 칩 줄이 갑자기 튀어나온 느낌이라
    //   예시 칩도 이 말풍선 안으로 옮겼다(#todayIntroEx 는 renderTodayChips 가 채운다 · PC 만).
    thread.innerHTML = parts.length ? html`${parts}`
        : html`<div class="tdy6-ai tdy6-intro">오늘 있었던 일을 편하게 적어 주세요.<div class="tdy6-intro-ex" id="todayIntroEx"></div></div>`;

    const btn = document.getElementById('todaySendBtn');
    if (btn) btn.disabled = state.todayBusy;
    // 채팅방: 바닥 근처에 있었을 때만 맨 아래로. 위로 올려 읽는 중에 재렌더(저장 완료·구독)가
    // 스크롤을 낚아채면 "위로 안 올라가는" 증상이 된다. 재렌더 직전 위치를 기준으로 판단.
    if (nearBottom) thread.scrollTop = thread.scrollHeight;
    // 오늘 N건 = 저장된 앵커 수
    const cnt = document.getElementById('todayHdCount');
    if (cnt) { const n = state.todayRecent.filter(a => !a.deleted).length; cnt.textContent = n ? `기록 ${n}건` : ''; }
    renderTodayChips(examplesOff()); // 첫 메시지가 들어오는 순간 칩이 사라진다
    // ★휴대폰 화면도 같은 state 로 그린다. 여기서 던지면 저장 경로의 finally 까지 같이 죽으므로 가둔다.
    try { renderMobile(); } catch (e) { console.error('휴대폰 화면 그리기 실패:', e); }
}

// ── 기록: 추출 ───────────────────────────────────
// 한 번에 여러 건을 말할 수 있으므로 items 배열로 받는다 (누수 확인 + 주차등록 = 2건).
// op 분류를 얹어 "저장해줘/그거 지워/바꿔줘" 같은 명령을 새 기록과 구분한다.
// 정규식 게이트를 쓰지 않는 이유: "502호 형광등 갈아줌" 류가 명령으로 오분류되면 기록이
// 조용히 유실된다. LLM 분류는 실패해도 op:add 초안으로 강등되어 무해.
// timeoutMs — 조각별 2차 호출(extractItems)이 남은 시간만 넘긴다. 기본은 예전 그대로.
// ★아래 프롬프트는 2026-09-11 부터 **동결**이다(지문 03fcdccf58bd5ac7).
//   문체 문제는 규칙을 더해서가 아니라 입력 단위를 바꿔서 푼다 — extractItems 참고.
async function extractDraft(text, timeoutMs = EXTRACT_TIMEOUT_MS, base) {
    // ★모델에게 오늘이 며칠인지 알려 준다 (2026-09-10 실사용 신고).
    //   기준일이 없으면 상대 날짜를 셀 수가 없다. 9/9 에 적은 "10일부로 해지"가
    //   2026-07-10 으로 저장됐는데, 그 7월은 프롬프트 안의 예시("7월 10일"→"2026-07-10")에서
    //   그대로 베낀 것이다. 예시를 지우는 것만으로는 부족하다 —
    //   기준일이 없으면 모델은 또 다른 무언가를 베껴 채운다.
    // base — 카톡으로 받아 둔 기록은 **보낸 날**이 기준일이다(classifyKakaoInbox). 없으면 오늘.
    //   ★기본값을 괄호 안에 쓰지 않는다 — 검사 하네스(scripts/lib/today-app.mjs)가 `\([^)]*\)` 로 자른다.
    const day = base || getTodayStr();
    const _t = new Date(day + 'T00:00:00');
    const today = `${day} (${'일월화수목금토'[_t.getDay()]}요일)`;
    const prompt = `당신은 건물 관리소장의 업무일지 비서다. 기준일은 ${today}. 아래 입력을 분석해 JSON만 출력하라.
입력은 넷 중 하나다:
1) 새 업무·민원 서술 → {"op":"add","items":[항목,...]}
2) 새 사실 없이 저장하라는 말만(예: "저장해줘","이대로 저장","위에 거랑 연결해서 저장해줘") → {"op":"save"}
3) 이미 저장한 것을 고치라는 말(예: "아까 507호 거 누수 아니고 결로로 바꿔줘") → {"op":"edit","ref":"대상을 가리키는 말(호수·장소·키워드만)","newText":"바꿀 내용 개조식 한 줄(새 내용을 말 안 했으면 빈문자열)"}
4) 이미 저장한 것을 지우라는 말(예: "아까 그거 지워","507호 민원 삭제해줘") → {"op":"delete","ref":"대상을 가리키는 말"}
항목 = {"kind":"일지"|"민원","summary":"개조식 한 줄(존댓말 금지). 종결어는 '~완료'만 반복하지 말고 내용에 맞는 명사로 다양하게: 제거/교체/전달/확인/조치/의뢰/발주/예정/보류/이상 없음 등. 원문의 상태·결과('이상 없음','압력 저하')와 금액·업체명은 지우지 말 것","location":"장소·호수(없으면 빈문자열)","category":"승강기/소방설비/기계설비/전기설비/점검·순찰/누수·방수/방재·CCTV/청소·조경/주차/관리비·수납/지출·계약/인사·근무/관리단·회의/임차인·상가/법무·행정/기타 중 가장 가까운 하나(상가·오피스 건물이라 '입주민'은 없음). 설비 넷의 범위 — 기계설비=저수조·급배수·집수정·펌프·냉난방·환기·인버터, 전기설비=EPS실·복도등·등기구·콘센트·배전, 소방설비=방화셔터·감지기·수신반·소화설비·유도등(설비는 놓인 곳이 아니라 장치로 가른다)","dateOffset":0,"dateISO":null,"ask":"소장에게 확인할 짧은 질문 한 문장(중의적 구절을 원문대로 남겼을 때만, 그 외엔 빈문자열)"}
규칙:
- 서술과 "저장해줘"가 한 입력에 섞이면 op는 "add"로 하고, 저장 명령 문구는 items의 summary에 절대 넣지 말 것.
- 소장은 한 번에 여러 건을 말할 수 있다. 서로 다른 일이면 각각 나눠라(예: "옥상 누수 확인했고 203호 주차등록 해줬어" → 2건). 같은 일의 부연 설명이면 합쳐라.
- 민원 = 입주민·세입자·상가가 먼저 불편이나 요구를 제기해 접수된 건("~민원 들어옴", "~해달라고 함"). 소장이 먼저 시작한 일(점검·순찰·수리·수납·검색)은 상대가 세입자·소유주·업체여도 일지다. ★다만 상대의 용무를 받아 처리해 준 건(요청·문의·신청·취소·등록·변경을 안내·전달·처리)은 문장이 소장의 조치로만 적혀 있어도 민원이다. 예: "213호 소유주와 세입자에게 미납 관리비 건으로 통화함" → 일지, "조경업체 사장과 화단 건으로 통화함" → 일지, "507호에서 천정 누수 민원 들어옴" → 민원, "507호 방문차량 등록 주소 전송" → 민원.
- 월까지 밝힌 날짜만 dateISO에 "YYYY-MM-DD"로 적어라(그 외에는 null).
- 각 건마다 날짜를 따로 판단: "어제"면 dateOffset -1, "그저께"면 -2, 그 외 오늘이면 0. ★앞에 나온 날짜는 뒤에 다른 날짜가 나오기 전까지 이어진다 — "어제 A하고 B했고 C함 D함"이면 넷 다 -1.
- summary에 기록일을 가리키는 말("어제"·"오늘"·"그저께")이나 위치(호수·장소)를 넣지 말 것 — 위치는 location 필드에만. 단 효력일("10일부로"·"이달 말까지")은 날짜가 아니라 내용이므로 그대로 남긴다. summary는 무엇을 했는지 행동만 적어라.
- summary를 명사 사슬로 압축하지 말 것: "~로 인한"·"~관련"으로 명사를 이어 붙이지 말고 조사로 풀어 쓰고, 사건과 조치가 같이 있으면 쉼표로 구분. 예: "변압기 점검으로 인한 전원 차단 관련 민원 접수 및 방문 내용 전달"(나쁨) → "변압기 점검으로 전원 차단됐다는 민원 접수, 세대 방문해 조치 내용 안내"(좋음).
- ★소장이 쓴 낱말을 그대로 두고 최소한만 다듬어라: 조사와 띄어쓰기를 정리해 읽히게 하는 정도가 전부다. 원문에 있는 말을 공문투로 갈아 끼우지 말고("알아보라 함"을 "검토 지시 전달"로 바꾸는 식), 누가 누구에게 한 일인지(주체와 방향)도 그대로 둬라 — 소장이 지시받은 일을 소장이 지시한 것처럼 적지 마라. 다만 원문에 없는 "완료"를 끝에 붙이는 것도 갈아 끼우는 것이다 — 원문이 말한 대로 끝내라.
- 다듬되 뜻은 바꾸지 말 것: 원문에 없는 사실을 만들어 넣지 말 것. 목적어가 빠진 서술은 대상을 지어내지 말고 원문 표현 그대로 둘 것(예: "일단 잠가놓고"는 무엇을 잠갔는지 원문에 없으므로 "출입문 잠금"처럼 채우지 말고 "잠금 조치"로). 특히 여러 뜻으로 읽히는 구절은 한쪽으로 확정하지 말고 그 구절만 원문 표현 그대로 둘 것. 예: "소유주와 세입자 관리비 미납건으로 통화했어"는 통화 상대가 소유주 한쪽인지 둘 다인지 원문이 애매하므로 "소유주 및 세입자 대상 통화"로 확정하지 말고 "소유주와 세입자 관리비 미납건 통화 완료"처럼 애매함을 유지하고, 그 항목의 ask에 "통화 상대가 소유주 한 분인가요, 세입자도 포함인가요?"처럼 짧은 확인 질문을 넣어라. 뜻이 분명한 항목은 ask를 반드시 빈문자열로(사소한 것까지 묻지 말 것).
- 애매하면 나누지 말고 한 건으로 둘 것(과하게 쪼개지 말 것). 수정/삭제인지 애매하면 "add"로 둘 것(기록이 남는 쪽이 안전).
- 감정·평가 표현은 사실로 바꿔 적을 것: 일지는 보험사·분쟁에 제출될 수 있는 증빙이라 감정이 남으면 불리하게 쓰인다. 상대를 탓하거나 화를 표현한 말은 무슨 일이 있었는지로 환원하라(예: "자꾸 안 와서 한소리 했어" → "요청분 미이행 확인, 방문 재요청"). 단 사실 자체는 지우지 말 것 — 미이행·지연·거부는 그대로 남긴다.
- ★설비(승강기·소방설비·기계설비·전기설비)의 상태(정상/이상)를 말했으면 op:add 응답에 반드시 "inspection":[{"facility":"승강기|소방설비|기계설비|전기설비 중 하나","status":"정상"|"이상","note":"이상일 때만 어디의 무엇인지 짧게(조치했으면 조치도), 정상이면 빈문자열"}] 을 함께 넣어라. 판단 순서:
  ① "전부 정상", "다 이상없음"처럼 전체가 정상이라고 말했으면 → 네 설비 모두 넣되, 따로 이상을 말한 설비만 "이상"으로.
  ② 특정 설비의 상태만 말했으면 → 그 설비만 넣는다(예: "소방 수신반 이상 없음" → 소방설비 하나).
  ③ 결과 없이 "점검 완료"·"순찰함"처럼 행위만 말했으면 → inspection 키를 아예 넣지 마라.
  ③-1 교육·훈련·회의는 설비를 실제로 본 것이 아니다 → inspection에 넣지 마라(예: "소방설비 교육 실시"는 category만 소방설비, inspection 없음).
  ★언급 안 된 설비를 정상으로 채우지 마라. 이 기록은 법정 점검 증거라 추측은 금지다.
입력: ${text}`;
    // 모델·키는 서버(functions/gemini.js)가 쥔다. maxOutputTokens는 서버 기본값(8192).
    // ★추출은 63초(기본값)를 쓰지 않는다. 이 작업은 실측 1.6초짜리다 —
    //   네트워크가 한 번 막히면 소장이 63초를 멍하니 기다리게 되고, 안 들어간 줄 알고
    //   같은 내용을 다시 쳐서 중복 저장이 난다(2026-08-26 실사용 신고 "1분 이상").
    //   10초면 정상 응답은 다 들어오고, 안 오면 원문 그대로 초안으로 강등된다(§4.14 무중단).
    //   ★§4.13 의 "서버(60초)보다 길게" 원칙에서 의도적으로 벗어난 자리다. 버려진 응답에
    //     과금이 될 수 있지만 lite 모델이라 무시 가능하고, 기다리게 두는 쪽이 훨씬 비싸다.
    const raw = await geminiText({ prompt, temperature: 0, json: true }, timeoutMs);
    let parsed = JSON.parse(raw);
    // 모델 응답 변형 흡수 1: 최상위를 배열로 한 겹 감싼 [{op,items:[...]}] 꼴 (긴 멀티 문장에서 실측)
    // — 이걸 항목 배열로 오인하면 summary가 없어 전부 무효 → 원문 강등(분류 소실) 사고
    if (Array.isArray(parsed) && parsed.length && !parsed[0]?.summary && (parsed[0]?.items || parsed[0]?.op)) {
        parsed = parsed.length === 1 ? parsed[0]
            : { op: 'add', items: parsed.flatMap(p => Array.isArray(p?.items) ? p.items : []),
                inspection: parsed.flatMap(p => Array.isArray(p?.inspection) ? p.inspection : []) };
    }
    const op = ['save', 'edit', 'delete'].includes(parsed?.op) ? parsed.op : 'add';
    if (op !== 'add') {
        return { op, ref: String(parsed?.ref || '').trim(), newText: String(parsed?.newText || '').trim(), items: [] };
    }
    // 모델이 {items:[...]} / 배열 그대로 [...] / 단일 객체 {...} 중 무엇을 줘도 배열로 정규화
    const items = Array.isArray(parsed) ? parsed
        : Array.isArray(parsed?.items) ? parsed.items
        : parsed?.summary ? [parsed]
        : [];
    const valid = items.filter(x => x && typeof x.summary === 'string' && x.summary.trim());
    if (!valid.length) throw new Error('empty items');
    // ★'내일 …예정'에서 모델이 '내일'을 지우면 코드가 앞에 도로 붙인다 (2026-11-10 대표 결정 · check-extract-hard #31·#36).
    //   빠지면 언제 할 일인지가 일지에서 사라진다. 프롬프트는 안 건드린다(§4.14 브리틀함 — 바꾸면 40건 재측정이 따라온다).
    //   확실할 때만 붙인다: 입력에 앞날 말이 **하나뿐**, 그 말을 담은 요약이 하나도 없음, '예정'류 요약이 **정확히 하나**,
    //   그 항목이 어제·그저께·날짜 지정이 아님(어제 일지에서 '내일'은 오늘이 된다). 아니면 그대로 둔다.
    // ponytail: 앞날 말은 내일·명일·모레뿐이다. '낼'은 '보낼'에 걸려 뺐다.
    const fut = String(text).match(/(내일|명일|모레)(\s*(오전|오후|아침|저녁))?/g) || [];
    const plans = valid.filter(x => /예정|하기로|계획/.test(x.summary));
    if (fut.length === 1 && plans.length === 1 && !valid.some(x => /내일|명일|모레/.test(x.summary))
        && !plans[0].dateISO && !(plans[0].dateOffset < 0)) {
        plans[0].summary = `${fut[0].replace(/\s+/g, ' ')} ${plans[0].summary.trim()}`;
    }
    // 모델 응답 변형 흡수 2: inspection을 최상위가 아니라 항목 안에 붙여 보내는 꼴도 수용
    const topInsp = (parsed && !Array.isArray(parsed) && Array.isArray(parsed.inspection)) ? parsed.inspection : [];
    const nestedInsp = valid.flatMap(x => Array.isArray(x.inspection) ? x.inspection : []);
    return { op: 'add', ref: '', newText: '', items: valid, inspection: [...topInsp, ...nestedInsp] };
}

// 추출 대기 상한 10초. 실측: 모델 1.6초 + 콜드스타트 2.8초 = 최악 4.4초라 두 배 여유다.
// ★20초였다가 10초로 줄였다(2026-08-26) — 실사용에서 20초도 길다는 반응이었다.
//   넘으면 기다리게 두지 않고 원문 그대로 초안으로 강등한다. 기록은 절대 안 잃는다(§4.14).
const EXTRACT_TIMEOUT_MS = 10000;

// ══════════════════════════════════════════════════════════════════════
// 2단 추출 — 1차는 업무 경계만, 2차는 조각마다 따로 (2026-09-11)
// ══════════════════════════════════════════════════════════════════════
// ★왜: 여러 일을 한 번에 넣으면 모델이 업무 경계를 제멋대로 다시 짜면서 뜻을 바꾼다.
//   "회장님과 견적서건 보고하고 옥상 안테나교체건 알아보라함" 이 단독이면 제대로 나오는데,
//   앞에 한 줄만 붙여도 "검토 지시 전달"(지시받은 일을 지시한 일로)이 된다 — 2줄부터 3/3 실측.
//   scripts/measure-batch-interference.mjs 가 그 표를 만든다.
// ★1차는 **고치지 않는다.** 원문을 그대로 잘라 돌려줄 뿐이고, verifySpans 가 원문의 글자
//   그대로인지를 대 본다. 2차는 기존 추출 프롬프트(동결)를 조각마다 따로 부른다.
// ★1차가 나누는 단위는 '가장 작은 일'이 아니라 **맥락이 끊기는 자리**다.
//   "옥상 안테나교체건 알아보라함" 만 떼어 부르면 누가 시켰는지가 사라져 **3/3 뒤집혔다**(측정 ②a).
//   같은 줄을 통째로 부르면 모델이 스스로 두 건으로 나누고 뜻도 지켰다(측정 ①).
const SPLIT_TIMEOUT_MS = 5000;

async function splitSpans(text, timeoutMs) {
    // ★나누는 기준은 '일이 바뀌는 곳'이 아니라 **상대가 바뀌는 곳**이다 (2026-09-11 실측으로 고침).
    //   처음엔 일마다 나누게 했더니 두 가지가 깨졌다:
    //   · "복도등 갈았고 / 배수로 낙엽 치웠고 / 견적 요청했어" 를 셋으로 잘라 따로 부르자
    //     셋 다 "~완료"로 끝났다 — '종결어를 다양하게'는 한 응답 안의 항목끼리 견줄 때만 먹는다.
    //   · "어제 … 접수함 / 같은 날 직원회의 …" 를 자르자 "같은 날"이 어제라는 걸 잃었다.
    //   간섭이 난 건 **누가 누구에게** 가 섞일 때였다(회장님과 … 알아보라함). 그러니 거기서만 자른다.
    const splitPrompt = `너는 건물 관리소장이 적은 업무 기록을 맥락 단위로 나누기만 한다. 고치거나 요약하지 않는다.
입력을 맥락이 바뀌는 곳에서 조각으로 나눠 JSON만 출력하라: {"spans":["조각", ...]}
- 조각은 입력에서 글자를 그대로 잘라 낸 것이어야 한다. 한 글자도 바꾸거나 빼거나 보태지 말고 순서도 입력 그대로 둬라. 조각을 모두 이어 붙이면 입력 전체가 되어야 한다.
- 줄바꿈은 소장이 직접 나눈 경계다. 조각이 줄바꿈을 넘지 않게 하라.
- 나누는 곳은 일의 상대(누구와·누구에게·누구의 요청으로)가 바뀌는 곳이다. 소장 혼자 이어서 한 일은 나누지 마라(예: "A 갈았고 B 치웠고").
- 한 사람과 이어서 한 일도 나누지 마라(예: "회장님과 A 보고하고 B 알아보라함"). 떼어 내면 누가 누구에게 한 일인지가 사라진다.
- 앞 내용을 가리키는 말("같은 날"·"그날"·"이어서"·"그 건")로 시작하는 부분은 앞과 한 조각으로 둬라.
- 나눌 곳이 애매하면 나누지 마라.
입력: ${text}`;
    const raw = await geminiText({ prompt: splitPrompt, temperature: 0, json: true }, timeoutMs);
    const j = JSON.parse(raw);
    return Array.isArray(j) ? j : j?.spans;
}

// 1차가 돌려준 조각을 원문에 대 본다. **원문의 글자 그대로, 순서대로, 빠짐없이** 나눈 게 아니면 null.
// ★'비슷하면 쓴다'가 아니라 '같지 않으면 버린다'. 한 글자라도 고쳐 쓴 조각을 2차가 다듬으면
//   원문에 없던 말이 기록이 된다. 버려도 잃는 건 없다 — 한 번에 처리하는 예전 경로로 간다.
// ★낱말 가운데서 자른 조각도 버린다. 종결어 규칙으로 자르다 '박주임'의 '임'을 끝으로 오인해
//   떼어 냈더니 모델이 "박주임 업무 복귀 및 근무 시작"을 **지어냈다**(측정 ⑥). 조각이 망가지면
//   2차가 빈자리를 채운다 — 그래서 경계는 반드시 공백·줄바꿈 위여야 한다.
// ★줄바꿈은 코드가 한 번 더 자른다. 소장이 나눈 경계라 모델 판단에 맡기지 않는다.
// ★앞을 가리키는 말("같은 날"·"그날"·"그 건"…)로 시작하는 조각은 **앞 조각에 도로 붙인다.**
//   떼어 부르면 "같은 날"이 어느 날인지 모델이 모른다 — "어제 … 접수함 / 같은 날 직원회의"에서
//   직원회의가 오늘로 저장됐다(check-extract-hard #7, 한 번에 부를 땐 맞혔다). 1차 프롬프트에도
//   적었지만 모델은 상대가 바뀌는 쪽을 먼저 보고 자른다(실측) — 그래서 코드가 못 박는다.
//   붙인 결과도 원문의 **연속 구간**(src.slice)이라 '원문 그대로' 보장은 그대로다.
// ★순서가 중요하다: **줄바꿈으로 먼저 자르고, 그다음 붙인다.** 줄바꿈 다음 줄이 "같은 날…"로
//   시작하면 앞 줄에 붙이되 줄바꿈 문자는 조각 안에 **그대로 남는다** — 2차는 여전히 두 건으로 본다.
//   (줄바꿈이 있는 입력에서 "어제 …접수함\n같은 날 직원회의"가 떨어져 직원회의가 오늘로 갔다 — 실측)
// ponytail: 앞을 가리키는 말은 목록이다. 새 표현("아까 그")이 나오면 여기 더할 것.
function verifySpans(text, spans) {
    if (!Array.isArray(spans)) return null;
    const ANAPHORA_START = /^(같은\s?날|그날|당일|그\s?건|이어서)/;   // 함수 안에 둔다 — 검사가 이 함수만 잘라 간다
    const src = String(text);
    const ranges = [];   // 모델 조각의 원문 구간 [시작, 끝]
    let at = 0;
    for (const raw of spans) {
        const s = String(raw ?? '').trim();
        if (!s) continue;
        const i = src.indexOf(s, at);
        if (i < 0) return null;                                  // 원문에 없는 글자 = 고쳐 쓴 것
        if (src.slice(at, i).trim()) return null;                // 사이에 빠뜨린 글자가 있다
        if (i > 0 && !/\s/.test(src[i - 1])) return null;        // 낱말 가운데서 잘랐다
        ranges.push([i, i + s.length]);
        at = i + s.length;
    }
    if (!ranges.length || src.slice(at).trim()) return null;    // 끝에 빠뜨린 글자가 있다
    // ① 줄바꿈으로 자른다(소장이 나눈 경계) → ② 앞을 가리키는 줄은 앞에 붙인다
    const pieces = [];
    for (const [a, b] of ranges) {
        let p = a;
        for (const line of src.slice(a, b).split('\n')) {
            const t = line.replace(/\r$/, '');
            const lead = t.length - t.trimStart().length;
            if (t.trim()) pieces.push([p + lead, p + t.trimEnd().length]);
            p += line.length + 1;
        }
    }
    const out = [];
    for (const [a, b] of pieces) {
        if (out.length && ANAPHORA_START.test(src.slice(a, b))) out[out.length - 1][1] = b;
        else out.push([a, b]);
    }
    return out.map(([a, b]) => src.slice(a, b));
}

// 조각 안에서 **마지막으로** 나온 날짜 말. 없으면 null.
// 따로 부르면 모델은 앞 조각의 "어제"를 못 본다 — 이어짐은 코드가 한다(측정: 뒤 조각이 전부 0).
// ★inputOffset 과 같은 낱말 목록이다(한 쌍). 한쪽에 날짜 말을 더하면 다른 쪽도 더할 것.
function lastDateWord(s) {
    let off = null, pos = -1;
    for (const [re, v] of [[/그저께|그제|엊그제/g, -2], [/어제/g, -1], [/오늘|금일/g, 0]]) {
        for (const m of String(s).matchAll(re)) if (m.index > pos) { pos = m.index; off = v; }
    }
    return off;
}

// extractDraft 와 같은 모양({op, ref, newText, items, inspection})을 돌려준다 — 부르는 쪽은 안 바뀐다.
// ★예전 경로(한 번에 부르기)를 **처음부터 같이 띄워 둔다.** 1차가 '한 조각'이라 하면 그걸 그대로 쓰고
//   (늘어나는 지연 0), 여러 조각이면 조각별 2차로 가되, 그게 어디서든 틀어지면 그게 안전망이다.
//   즉 최악이라도 **오늘까지의 동작**으로 돌아간다. 새 경로가 기록을 잃게 만드는 길은 없다.
// ★전체 상한은 예전과 같은 EXTRACT_TIMEOUT_MS 다(§4.13 '상한은 요청 전체'). 1차에 쓴 만큼 2차가 덜 받는다.
// ponytail: 호출이 조각 수 + 2 번이다(1차 · 예전 경로 · 조각별). lite 라 비용은 무시할 만하고,
//   지연은 조각을 **동시에** 불러 한 번 분량으로 막는다.
// ★조각이 MAX_SPANS 를 넘으면 2단을 포기하고 예전 경로로 간다 (2026-11-10 리뷰).
//   하루 AI 한도(functions/gemini.js DAILY_AI_LIMIT=100)는 테넌트 공용이라, 잘게 나뉜 긴 입력 몇 번이면
//   카톡 정리·공문까지 같이 막힌다. 한 입력의 호출은 최대 MAX_SPANS + 2 번이다.
//   한 조각이 실패해도 이미 나간 나머지 호출은 취소되지 않는다(geminiText 에 취소가 없다) — 이 상한이 그 손해의 천장이다.
async function extractItems(text, base) {
    const MAX_SPANS = 6;   // 함수 안에 둔다 — 검사가 이 함수만 잘라 간다
    const t0 = Date.now();
    const whole = extractDraft(text, undefined, base);
    whole.catch(() => {});   // 안 쓰게 되더라도 '처리 안 된 거부' 경고를 내지 않게
    let spans = null;
    try { spans = verifySpans(text, await splitSpans(text, SPLIT_TIMEOUT_MS)); }
    catch (e) { console.warn('업무 경계 찾기 실패 — 한 번에 처리:', String(e).slice(0, 100)); }
    if (!spans || spans.length < 2 || spans.length > MAX_SPANS) return whole;

    let parts;
    try {
        const left = Math.max(3000, EXTRACT_TIMEOUT_MS - (Date.now() - t0));
        parts = await Promise.all(spans.map((s) => extractDraft(s, left, base)));
    } catch (e) {
        console.warn('조각별 정리 실패 — 한 번에 처리:', String(e).slice(0, 100));
        return whole;
    }
    // "저장해줘"·"그거 지워" 같은 명령이 섞였으면 한 번에 처리한 쪽이 맞게 다룬다(서술+명령 = add 규칙)
    if (parts.some((p) => p.op !== 'add')) return whole;

    // 날짜 이어짐 — 날짜 말이 없는 조각은 앞 조각의 날짜를 잇는다. 월을 밝힌 조각은 건드리지 않는다.
    // ★앞으로 할 일("내일·모레 …예정")을 말한 조각도 건드리지 않는다 (2026-11-09 실측 · check-extract-hard #31).
    //   모델은 맞게 0(오늘)을 주는데 여기서 앞 조각의 '어제'로 덮어 "내일 밸브 교체 예정"이 어제 일지에
    //   들어갔다 — 어제 일지에서 '내일'은 오늘이라 하루가 밀린다. 잇는 날짜(carried)는 그대로 둔다:
    //   뒤 조각이 어제 일인지 오늘 일인지는 이 말로 알 수 없다. ★inputOffset 의 비켜서는 목록과 한 쌍.
    let carried = 0;
    parts.forEach((p, i) => {
        const said = lastDateWord(spans[i]);
        if (said !== null) { carried = said; return; }
        if (/\d\s*월\s*\d|내일|명일|모레/.test(spans[i]) || textDates(spans[i], base || getTodayStr()).found) return;
        for (const x of p.items) if (!x.dateISO) x.dateOffset = carried;
    });
    return {
        op: 'add', ref: '', newText: '',
        items: parts.flatMap((p) => p.items),
        inspection: parts.flatMap((p) => p.inspection || []),
        spans,   // 화면에는 안 쓴다. 측정(measure-batch-interference)이 어떻게 나눴는지 보려고 둔다
    };
}

// 추출 항목(dateOffset/dateISO 포함) → 저장용 draft(확정 date)로 정규화
// ★rawInput = 소장이 실제로 친 문장. AI 결과(summary)와 **다르다** —
//   "순찰 돌았어" → "건물 순찰 실시" 처럼 다듬어지고, 감정 표현은 중화된다(§4.14).
//   records 스키마 v0.3 의 rawText 는 그 **중화 전 원문**이어야 한다.
//   여기서 안 실어 보내면 appendLogLines 에는 AI 결과밖에 안 남아
//   rawText 가 text 의 복사본이 된다(2026-08-27 첫 실입력에서 실제로 그랬다).
// 이미 접수된 민원과 같은 내용인 초안에 표시만 남긴다.
// ★배경(2026-09-10): 업무일지를 지워도 민원은 `complaints` 에 따로 남는다. 소장이
//   '민원은 두기'를 고른 뒤 같은 내용을 다시 적으면 민원만 두 벌이 되고, 반복하면 늘어난다.
// ★그런데 **저장을 막지는 않는다**(§4.20). 같은 문장이라도 실제로 별개의 민원일 수 있다
//   ("누수 또 났어요"). 증빙 시스템에서는 중복보다 유실이 나쁘다 — 판단은 소장이 하고
//   화면은 사실만 말한다. 빼는 길은 이미 있다: 초안 카드의 ✕ 와 '일지로 바꾸기'.
// ★못 보면 아무 말도 하지 않는다. 틀린 경고는 없는 경고보다 나쁘다.
async function markDuplicateComplaints(drafts) {
    const norm = (s) => String(s || '').trim().replace(/\s+/g, '');
    const todo = drafts.filter((d) => d.kind === '민원' && !d.dup);
    if (!todo.length) return;
    try {
        for (const date of [...new Set(todo.map((d) => d.date))]) {
            const snap = await withTimeout(aptCol('complaints').where('date', '==', date).limit(200).get(),
                8000, '민원 조회 지연');
            const have = new Set(snap.docs.map((s) => norm(s.data().content || s.data().title)));
            for (const d of todo) if (d.date === date && have.has(norm(lineOf(d)))) d.dup = true;
        }
    } catch (e) { console.error('중복 민원 확인 건너뜀:', e); }
}

// 한 입력 전체가 한 날짜일 때 그 날짜. 아니면 null(항목별 판단에 맡긴다).
// ★'이어짐'을 모델에 맡기지 않는다 (2026-09-10). "어제 A / B / C …"를 넣으면 첫 항목만
//   -1 이고 나머지가 0 으로 흩어지는 일이 3회 연속 실측됐다. 프롬프트로 밀어 보니
//   절 하나를 더할 때마다 다른 절이 무너지는 누적 예산 문제였다(§4.14 브리틀함) —
//   이건 확률로 풀 규칙이 아니다. 소장이 '어제'를 앞에 쓰든 끝에 쓰든 같게 동작한다.
// ★섞인 입력에는 손대지 않는다: 날짜 말이 둘 이상이거나 월을 밝힌 날짜가 있으면
//   항목별 판단이 맞다. 확실할 때만 못 박고, 애매하면 비켜선다.
// ★'모레'도 비켜선다(2026-11-09) — 없으면 "어제 펌프 점검, 모레 밸브 교체 예정"이 통째로 어제가 된다.
//   extractItems 의 날짜 이어짐이 비켜서는 목록과 한 쌍이다.
function inputOffset(rawInput, day) {
    const s = String(rawInput || '');
    if (/오늘|금일|내일|명일|모레|\d\s*월\s*\d/.test(s) || textDates(s, day).found) return null;
    let off = null, n = 0;
    for (const [re, v] of [[/그저께|그제|엊그제/g, -2], [/어제/g, -1]]) {
        const m = s.match(re);
        if (m) { n += m.length; off = v; }
    }
    return n === 1 ? off : null;
}

// 원문이 스스로 밝힌 지난 날짜 (2026-12-02 · QA 501호: '11/27'·'4일 전'·'지난주 목요일'이 전부 오늘로 저장됐다).
// ★해석기가 아니라 '확인용 자'다. toDraft 는 모델이 준 날짜를 이 목록으로 확인하고, 원문의 날짜가
//   딱 하나일 때만 그것을 쓴다. 숫자를 넓게 날짜로 읽다 '2.2kW'를 2월 2일로 저장한 12-01 배포의 반대 방향이다.
// ponytail: 형식은 넷뿐 — 'M월 D일' · 'M/D' · 'N일 전'(하루~이레 포함) · '지난(저번)주 X요일'.
//   'D일'만 쓴 건 안 읽는다('10일부로'는 효력일이다 — 2026-09-10 사고). 더 읽어야 하면 여기 한 곳에 더한다.
//   ★inputOffset·extractItems 의 '비켜서기'가 found 를 같이 본다(한 쌍).
function textDates(rawInput, day) {
    let s = String(rawInput || '');
    const out = [];
    let found = 0;
    const p2 = (n) => String(n).padStart(2, '0');
    const push = (iso) => {
        const back = Math.round((new Date(day) - new Date(iso)) / 86400000);
        if (back >= 0 && back <= 92 && !out.includes(iso)) out.push(iso);   // 미래·석 달 넘은 날은 안 받는다
    };
    const md = (m, d) => {
        m = Number(m); d = Number(d);
        if (m < 1 || m > 12 || d < 1 || d > 31) return;
        let y = Number(day.slice(0, 4));
        if (`${y}-${p2(m)}-${p2(d)}` > day) y -= 1;   // 1월에 적은 '12월 28일' = 작년
        const ymd = `${y}-${p2(m)}-${p2(d)}`;
        if (shiftDateStr(ymd, 0) === ymd) push(ymd);  // 2/30 같은 없는 날은 거른다
    };
    const eat = (re, fn) => { s = s.replace(re, (...a) => { found++; fn(...a); return ' '; }); };
    eat(/(20\d\d)-(\d\d)-(\d\d)/g, (_, y, m, d) => { const ymd = `${y}-${m}-${d}`; if (shiftDateStr(ymd, 0) === ymd) push(ymd); });
    eat(/(?<!\d)(\d{1,2})\s*월\s*(\d{1,2})\s*일/g, (_, m, d) => md(m, d));
    eat(/(?<![\d./])(\d{1,2})\s*\/\s*(\d{1,2})(?![\d/])/g, (_, m, d) => md(m, d));
    const WORD = { 하루: 1, 이틀: 2, 사흘: 3, 나흘: 4, 닷새: 5, 엿새: 6, 이레: 7 };
    eat(/(?:(?<!\d)(\d{1,2})\s*일|(하루|이틀|사흘|나흘|닷새|엿새|이레))\s*전(?:에|부터)?(?![가-힣])/g,
        (_, n, w) => push(shiftDateStr(day, -(n ? Number(n) : WORD[w]))));
    eat(/(?:지난|저번)\s*주\s*([월화수목금토일])요일/g, (_, w) => {
        const mon = shiftDateStr(day, -((new Date(day + 'T00:00:00').getDay() + 6) % 7));   // 이번 주 월요일
        push(shiftDateStr(mon, '월화수목금토일'.indexOf(w) - 7));
    });
    // 'D일에 …했어'·'D일날' — 이번 달. 오늘보다 뒤인 D 는 지난달인데, 그건 2주 안까지만 받는다
    //   (9/9 에 쓴 '10일에 해지'가 8/10 이 되면 안 된다). '부로'·'까지'는 효력일이라 안 읽는다(2026-09-10 사고).
    //   '예정'이 있는 입력은 앞으로의 일일 수 있어 아예 안 읽는다 — 남은 'D일'이 bare 로 걸려 못 박지도 않는다.
    if (!/예정/.test(s)) eat(/(?<![\d./])(\d{1,2})\s*일\s*(?:에|날)/g, (_, n) => {
        const d = Number(n), [y, m, today] = day.split('-').map(Number);
        const ymd = d <= today ? `${y}-${p2(m)}-${p2(d)}` : shiftDateStr(`${y}-${p2(m)}-01`, -1).slice(0, 8) + p2(d);
        const back = Math.round((new Date(day) - new Date(ymd)) / 86400000);
        if (d >= 1 && shiftDateStr(ymd, 0) === ymd && (d <= today || back <= 14)) push(ymd);
    });
    // 읽지 않은 'D일'이 남았으면 그 입력엔 다른 날짜가 더 있다 — 원문 하나로 못 박지 않는다.
    return { dates: out, found, bare: /(?<!\d)\d{1,2}\s*일/.test(s) };
}

// base — 기준일(카톡 기록은 보낸 날). 없으면 오늘. 상대 날짜·지어낸 날짜 판정이 전부 이 날 기준이다.
function toDraft(x, rawInput, inputId, base) {
    const day = base || getTodayStr();
    let date = day;
    // ★절대 날짜(dateISO)는 **근거가 있을 때만** 받는다 (2026-09-10 실사용 신고).
    //   9/9 에 적은 "10일부로 취소요청함"이 2026-07-10 로 저장됐다 — 원문 어디에도 7월이 없다.
    //   근거는 둘 중 하나뿐이다: ①원문이 그 달을 말했다("9월 3일") ②사흘 이내라
    //   어차피 dateOffset 이 닿는 범위다. 둘 다 아니면 모델이 달을 **지어낸** 것이다.
    //   ★거절이 아니라 dateOffset 으로 **강등**한다(§4.10 과 같은 태도) — 최악이라도
    //     오늘 언저리에 남지, 두 달 전 남의 일지에 줄을 끼워 넣지 않는다.
    //   ★프롬프트에 기준일을 넣은 것과 **한 쌍**이다. 프롬프트는 확률이라 또 샐 수 있고,
    //     여기가 마지막 자다. 한쪽만 두지 말 것.
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(String(x.dateISO || '')) ? x.dateISO : '';
    const diff = iso ? diffFromToday(iso) - diffFromToday(day) : 1;   // 기준일로부터 며칠
    const raw = String(rawInput || '');
    const seen = textDates(raw, day);   // ③ 원문이 그 날짜를 직접 말했다('11/27'·'4일 전'·'지난주 목요일')
    const said = !!iso && (seen.dates.includes(iso) || new RegExp(`(^|\\D)0?${Number(iso.slice(5, 7))}\\s*월`).test(raw) || raw.includes(iso));
    const offDate = Number(x.dateOffset) < -2 ? shiftDateStr(day, Number(x.dateOffset)) : '';
    // 모델이 날짜를 비우거나 틀려도, 입력에 날짜가 그것 하나뿐이면 그 날이다('어제' 한 번 = 전부 어제와 같은 규칙).
    const only = seen.found === 1 && seen.dates.length === 1 && !seen.bare
        && !/오늘|금일|어제|그저께|그제|내일|명일|모레/.test(raw) ? seen.dates[0] : '';
    const forced = inputOffset(raw, day);
    if (forced !== null) date = shiftDateStr(date, forced);   // 입력 전체가 한 날짜다 — 모델 판단보다 세다
    else if (iso && diff <= 0 && (said || diff >= -2)) date = iso;
    else if (offDate && seen.dates.includes(offDate)) date = offDate;
    else if (only) date = only;
    else if (x.dateOffset === -1 || x.dateOffset === -2) date = shiftDateStr(date, x.dateOffset);
    if (iso && date !== iso) console.warn('지어낸 날짜로 보여 무시함:', iso, '← 원문:', raw.slice(0, 40));
    return {
        kind: x.kind === '민원' ? '민원' : '일지',
        summary: String(x.summary).trim().slice(0, 300),
        location: String(x.location || '').trim().slice(0, 40),
        category: lineFacility(String(x.category || '').trim().slice(0, 12), `${x.summary} ${x.location || ''}`),
        ask: String(x.ask || '').trim().slice(0, 120), // 중의성 확인 질문 — 초안 카드 힌트로만 쓰고 저장 안 함
        date,
        // 화면에는 안 쓴다. records dual-write 가 recordRaw 로 보낼 원문이다.
        rawInput: String(rawInput || ''),
        // ★P0-4: 이 초안이 어느 입력에서 갈라져 나왔는지. 저장될 record 에 그대로 들어가
        //   '원본 즉시 저장' 문서와 한 사슬이 된다(같은 inputId).
        inputId: inputId || null,
        // 2-30 화면 전용 표시 — 어디서 왔는지(카톡) · 자동 정리가 실패해 원문 그대로인지.
        //   저장 문서에는 안 들어간다(addComplaint·appendLogLines 는 필드를 골라 쓴다). 저장 기록 줄의 회색 메타로만 보인다.
        origin: x.origin === 'kakao' ? 'kakao' : '',
        fallback: x.fallback === true,
    };
}

// 진행 중인 입력 처리(추출 포함). 탭을 옮길 때 이걸 기다렸다가 저장해야 초안이 안 샌다.
// ★2026-08-26 실사용 장애: 분류가 1분 넘게 걸리는 동안 소장이 '업무 기록' 탭으로 옮기면
//   autoCommitPending 이 todayBusy 를 보고 그냥 돌아가, 방금 친 내용이 통째로 유실됐다.
//   저장이 안 된 줄 알고 같은 내용을 다시 쳐서 중복 저장까지 났다.
let sendInFlight = null;

export function sendTodayMsg() {
    // 녹음·받아쓰기 중이면 '적기'를 맡아 둔다 — 받아 적은 글까지 넣어서 보낸다(말한 게 빠지지 않게)
    if (micTakeSend()) return;
    // ★P0-5: 이전 입력이 아직 분류 중이어도 **버리지 않고 줄을 세운다.**
    //   예전엔 _sendTodayMsg 첫 줄의 todayBusy 검사에 걸려 그냥 return 했다 —
    //   버튼이 죽은 것처럼 보이고, 실사용자는 같은 말을 다시 쳐서 중복 저장이 났다.
    //   순서를 지키려고 병렬로 풀지 않고 직렬로 잇는다(초안이 뒤섞이면 더 나쁘다).
    const prev = sendInFlight;
    const p = (async () => {
        if (prev) { try { await prev; } catch (e) { /* 앞 건이 실패해도 내 차례는 온다 */ } }
        return _sendTodayMsg();
    })();
    sendInFlight = p;
    p.catch(() => {}).finally(() => { if (sendInFlight === p) sendInFlight = null; });
    return p;
}

async function _sendTodayMsg() {
    const input = document.getElementById('todayInput');
    const text = (input.value || '').trim();
    if (state.todayBusy) return;
    // 사진만 붙이고 '적기'를 누른 경우 — 글이 없어도 그날 일지에 사진은 남긴다.
    // (현장에서 찍고 나서 글은 나중에 쓰는 흐름이 실제로 흔하다)
    if (!text) {
        if (!(state.currentTodayPhotos || []).length) return;
        // ★사진만 보낼 때도 '무슨 일이 일어났는지'가 화면에 남아야 한다 (2026-08-28 실사용 신고).
        //   예전엔 업로드 동안 아무 표시가 없었고, 끝나면 flushTodayPhotos 가 미리보기까지
        //   비워서 화면에 흔적이 0이 됐다 — 소장 눈에는 "눌렀는데 아무 일도 안 일어남"이었다.
        //   정작 workLogs 에는 정상 저장돼 '업무 기록에는 있는데 오늘 화면엔 없다'가 됐다.
        //   ★PDF 특유의 문제가 아니다 — 사진만 붙여도 같다. PDF 는 변환이 느려 더 오래 멎어 보일 뿐이다.
        //   전체 화면 오버레이 대신 이 화면의 기존 관용구(todayBusy 말풍선)를 쓴다 — 전송 버튼도 같이 잠긴다.
        mobileSent();
        state.todayBusy = true;
        state.todayBusyMsg = '사진을 올리는 중';
        renderThread();
        try {
            // ★천장을 씌운다 (§4.13). Storage 업로드와 Firestore 쓰기는 오프라인이면
            //   거부하지 않고 **영원히 매달린다** — 그러면 위 '올리는 중…' 말풍선이 영영 안 걷히고
            //   전송 버튼도 잠긴 채로 남는다(실측: 오프라인에서 안 돌아옴).
            //   사진은 원본 PDF/이미지까지 변환해 올리므로 records.js 의 8초보다 넉넉히 잡는다.
            const n = await withTimeout(flushTodayPhotos(getTodayStr()), PHOTO_CAP_MS, '__CAPPED__');
            if (n) {
                state.todayMsgs.push({ role: 'ai', content: `사진 ${n}장을 오늘 일지에 붙였어요.` });
                uiToast(`사진 ${n}장을 오늘 일지에 붙였어요.`);
            }
        } catch (e) {
            console.error('사진 저장 실패:', e);
            // ★'느린 것'과 '실패한 것'을 구별한다. 천장에 걸려도 쓰기는 취소되지 않아서,
            //   느림을 실패로 말해 버리면 소장이 다시 눌러 **같은 사진이 두 벌** 붙는다.
            //   그래서 천장일 때는 '다시 눌러라'가 아니라 '확인해 보라'고 말한다.
            const capped = String(e && e.message) === '__CAPPED__';
            const msg = capped
                ? '사진이 아직 올라가는 중이에요. 업무 기록에서 확인하고, 없으면 다시 눌러 주세요.'
                : '사진을 저장하지 못했어요. 사진은 그대로 두었으니 다시 눌러 주세요.';
            state.todayMsgs.push({ role: 'ai', content: msg });
            uiToast(msg, capped ? 'info' : 'error');
        } finally {
            state.todayBusy = false;
            state.todayBusyMsg = '';
            renderThread();
        }
        return;
    }
    const mobile = state.todayPending ? null : beginMobileDraftAttempt(input, text);
    if (mobile) input.readOnly = true;
    input.value = '';
    autoGrow();
    const message = { role: 'user', content: text, t: timeLabel() };
    state.todayMsgs.push(message);

    // ① 수정 대기 중이면 이 입력은 교체 내용 (취소어면 취소) — 추출 안 거침
    if (state.todayPending) {
        const a = state.todayPending;
        state.todayPending = null;
        mobileSent();
        if (EDIT_CANCEL_RE.test(text)) {
            state.todayMsgs.push({ role: 'ai', content: '수정을 취소했어요.' });
            renderThread();
            return;
        }
        // "아니 전화만 한거고…" — 앞의 '아니'는 정정 말버릇이라 떼고 나머지를 새 내용으로 쓴다
        // ★새 기록처럼 말한 고치기는 평소 입력처럼 정리한다(applySmartEdit · 2026-12-11 표준일지 민원 칸 사고)
        await applySmartEdit(a, text.replace(EDIT_NO_PREFIX_RE, '')); // 버튼/선택으로 대상을 이미 확정 → 확인창 생략
        return;
    }
    state.todayChoose = null; // 새 입력이 오면 이전 후보 선택은 무효
    expireChooseCards();      // 지난 카드 버튼도 비활성 — 나중 명령의 op와 꼬이는 것 방지

    // 이어서 적는 입력: 새 입력이 오면 이전 초안을 먼저 자동 확정 — "저장할까요?"에
    // 답 안 해도 유실 없음. (사흘 이상 과거 포함 시엔 자동 저장 안 함 — autoCommitPending 참고)
    // ★여기서는 진행 중인 입력을 기다리지 않는다 — 그 '진행 중인 입력'이 바로 나 자신이라 교착된다.
    await autoCommitPending({ waitForSend: false });
    // 자동 확정 결과는 방금 친 말 '위'로 — 안 그러면 새 입력 아래에 이전 건 저장 결과가 붙어 순서가 밀린다
    if (state.todayMsgs.at(-1)?.role === 'saved') state.todayMsgs.splice(-1, 0, state.todayMsgs.pop());

    // ★자동 확정 '뒤'에 부른다 — 앞에서 부르면 그 저장 결과를 이번 분류의 저장으로 읽어 '완료'로 넘어간다
    mobileSent();
    state.todayBusy = true;
    renderThread(); // ★초안은 여기서 안 버림 — 명령이면 기존 초안 유지 (실사용 초안유실 사고 방지)

    // ★finally 로 내린다 — 예전엔 마지막 줄에서 내려서, 이 사이에서 뭐라도 던지면
    //   todayBusy 가 true 로 굳었다. 그러면 '적기' 버튼이 영영 안 눌리고 "정리하는 중…"만
    //   떠 있어, 소장이 보기엔 분류가 끝없이 걸리는 것과 구별되지 않는다.
    // ★P0-4 · 원본 즉시 저장 — AI 를 부르기 **전에** 친 문장을 그대로 남긴다.
    //   여기까지 왔으면 브라우저를 닫든 AI 가 죽든 기록은 남는다.
    //   실패해도(null) 흐름은 그대로 간다 — 이건 안전망이지 관문이 아니다.
    //   날짜는 오늘로 둔다: 진짜 날짜는 AI 가 정하는데 아직 안 불렀다. 분류가 끝나면
    //   갈라져 나온 기록이 제 날짜를 갖고, 이 문서는 supersededAt 으로 닫힌다.
    const base = mobile?.attempt.date;
    if (mobile) {
        state.todayBusyMsg = '원문을 저장하는 중';
        renderThread();
    }
    const inputRecId = await openPendingRecord({ date: base || getTodayStr(), rawText: text, source: 'today', attempt: mobile?.attempt });
    if (mobile) {
        input.readOnly = false;
        state.todayBusyMsg = '';
        if (auth.currentUser?.uid !== mobile.uid || APT_ID !== mobile.aptId) {
            state.todayBusy = false;
            renderThread();
            return;
        }
        if (!inputRecId) {
            state.todayBusy = false;
            resumeMobileDraftAttempt(input, mobile, message, inputRecId === false);
            return;
        }
        finishMobileDraft(mobile.snapshot);
        renderThread();
    }
    if (inputRecId) state.todayPendingRecIds.push(inputRecId);

    const t0 = Date.now();
    let ex;
    try {
        try {
            // ★2단(업무 경계 → 조각별)으로 부른다 (2026-09-11). 어디서 틀어지든 안에서 예전 경로로
            //   돌아가므로, 여기서 보는 모양·실패(throw)는 extractDraft 와 똑같다.
            //   근거: 같은 조건 30케이스 26→29(한 덩어리) · 28→29(줄바꿈), 11케이스 11/11 유지,
            //   신고 사례 '뒤집힘→보존'(scripts/measure-batch-interference.mjs ⑦).
            ex = await extractItems(text, base);
            markRecordAi(inputRecId, 'ok');
        } catch (e) {
            // 추출 실패 → 원문 그대로 한 건 (무중단 강등: AI가 죽어도 기록은 남는다. 파괴 동작은 절대 안 함)
            console.warn('간편기록 추출 폴백:', String(e).slice(0, 120));
            // ★상태 전이를 남긴다. 'failed' 로 남은 채 저장까지 못 가면 P0-6 목록에 뜬다.
            markRecordAi(inputRecId, 'failed', String(e && e.message ? e.message : e));
            ex = { op: 'add', ref: '', newText: '', items: [{ kind: '일지', summary: text, location: '', category: '', dateOffset: 0, dateISO: null, fallback: true }] };
        }
    } finally {
        // 느린 사례를 나중에 추적하려면 실제 숫자가 있어야 한다("체감 1분"으로는 원인을 못 좁힌다)
        const ms = Date.now() - t0;
        if (ms > 5000) console.warn(`간편기록 추출 ${ms}ms — 느림`);
        state.todayBusy = false;
    }

    // ★명령은 기록이 아니다 — "저장해줘"·"아까 그거 지워"가 일지로 남으면 안 된다.
    //   지우지 않고 닫는다(원문은 recordRaw 에 그대로 남는다).
    if (ex.op !== 'add' && inputRecId) {
        state.todayPendingRecIds = state.todayPendingRecIds.filter((x) => x !== inputRecId);
        closePendingRecords([inputRecId], `명령(${ex.op}) — 기록이 아님`);
    }

    if (ex.op === 'save') {
        if (state.todayDrafts.length) { renderThread(); saveTodayDraft(); }
        else {
            state.todayMsgs.push({ role: 'ai', content: '저장할 초안이 없어요. 방금 하신 말씀이 이미 저장됐다면 그대로 두시면 돼요.' });
            renderThread();
        }
        return;
    }

    if (ex.op === 'edit' || ex.op === 'delete') {
        const cands = matchCandidates(ex.ref);
        if (!cands.length) {
            state.todayMsgs.push({ role: 'ai', content: (ex.ref ? `"${ex.ref}"에 해당하는 ` : '') + '최근 기록을 찾지 못했어요. 이 화면에서는 오늘 저장한 것만 고칠 수 있어요 — 그 전 것은 업무 기록·민원 탭에서 직접 고쳐 주세요.' });
            renderThread();
            return;
        }
        if (cands.length === 1) { startCommand(ex.op, cands[0], ex.newText); return; }
        // 2건 이상 → 자동선택 금지, 탭으로 고르게 (오삭제 방지의 핵심)
        state.todayChoose = { op: ex.op, newText: ex.newText };
        state.todayMsgs.push({ role: 'choose', keys: cands.slice(0, 4).map(a => a.k) });
        renderThread();
        return;
    }

    addDrafts(ex, text, inputRecId, base);
}

// 추출 결과(op:add)를 초안에 쌓는다 — 오늘 적기(_sendTodayMsg)와 카톡 정리(classifyKakaoInbox)가 **같이** 쓴다.
//   ★두 입력 경로가 갈리면 한쪽만 고쳐진다. base = 기준일(카톡은 보낸 날, 없으면 오늘).
function addDrafts(ex, text, inputRecId, base) {
    // add — 이전 미저장 초안 뒤에 이어 붙인다.
    // (교체하면 연속으로 보낸 앞 메시지의 초안이 조용히 사라짐 — 실사용 "마지막 것만 남는" 사고)
    const hadPending = state.todayDrafts.length > 0;
    const newDrafts = ex.items.map(x => toDraft(x, text, inputRecId, base));
    state.todayDrafts = [...state.todayDrafts, ...newDrafts];
    // 점검 서술이면 설비 카드. "전부 정상"을 말했는데 LLM이 놓쳤으면 결정적 규칙으로 보완
    // (단, 점검·순찰 항목이 실제로 있을 때만 — "형광등 이상 없음" 같은 단건에 4설비를 채우지 않게)
    let insp = ex.inspection;
    const hasInspectionItem = ex.items.some(x => /점검|순찰/.test(`${x.summary || ''}${x.category || ''}`));
    if ((!insp || !insp.length) && hasInspectionItem && allOkFromText(text)) {
        insp = STD_FACILITIES.map(f => ({ facility: f, status: '정상', note: '' }));
    }
    insp = [...(insp || []), ...symptomInspection(newDrafts, insp)];
    // 설비 상태도 병합 — 새 메시지가 말한 설비만 갱신, 안 말한 설비는 이전 미저장 상태 유지.
    // ★같은 날짜끼리만 합친다(B10) — 날짜가 다른 같은 설비는 서로 덮지 않는다.
    const newInsp = inspectionByDate(insp, newDrafts);
    if (newInsp) {
        const next = { ...(state.todayInspection || {}) };
        for (const [d, slots] of Object.entries(newInsp)) {
            next[d] = !next[d] ? slots : next[d].map((p, i) => (slots[i].status !== '미기재' ? slots[i] : p));
        }
        state.todayInspection = next;
    }
    // 고치기용 원문도 이어 붙임 (여러 메시지의 초안이 한 세트가 됐으므로)
    state.todayDraftRaw = hadPending && state.todayDraftRaw ? state.todayDraftRaw + '\n' + text : text;
    state.todayDraftEditIdx = null;
    renderThread();
    // 초안을 먼저 그리고 나서 조용히 확인한다 — 이 조회 때문에 화면이 늦으면 안 된다.
    // 걸린 항목에만 한 줄이 뒤늦게 붙는다(저장 버튼은 그대로 열려 있다).
    markDuplicateComplaints(state.todayDrafts).then(renderThread).catch(() => {});
}

// ── 카톡으로 받아 둔 기록 정리 (2-5 · 2026-10-02: 분류는 웹에서) ──────────
// 카톡(functions/kakao.js)은 받아 적기만 한다 — 오늘 적기의 '원본 즉시 저장'과 같은 모양
//   (kind:null · aiStatus:'pending' · source:'kakao')으로 남긴다. 분류는 여기서 한다.
// ★서버에서 분류하지 않는 이유: 프롬프트(동결)·확인 화면·저장 경로를 오늘 적기와 **하나로** 쓰려고.
//   서버에 사본을 두면 한쪽만 고쳐진다(§4.14 브리틀함). 저장도 그대로다 — 초안이 되면 autoCommitPending·
//   doSaveCore 가 평소처럼 저장하고, 원래 기록은 todayPendingRecIds 로 '분류됨' 닫힌다.
// ★'오늘'에 들어올 때 한 번만 돈다(kakaoWanted). 구독이 올 때마다 돌리면, '오늘'을 띄워 둔 채 자리를 비운
//   PC 가 카톡 기록을 저장 안 된 초안으로 집어 가 휴대폰에선 안 보이게 된다.
// ★기준일은 오늘이 아니라 **보낸 날**(r.date) — 저녁에 "어제"라고 보낸 걸 다음 날 정리하면 하루가 밀린다.
// ★"저장해줘"·"아까 그거 지워" 같은 명령은 실행하지 않는다. 카톡에선 무엇을 가리키는지 이 화면이 모른다 —
//   'failed' 로 남겨 '정리 안 된 기록'에서 소장이 고르게 한다(지우는 쪽으로 기울지 않는다).
// ponytail: 두 기기에서 같은 순간(분류 1~2초 안)에 '오늘'을 열면 같은 기록을 둘 다 정리해 두 벌이 될 수 있다.
//   유실보다 중복이 낫다(§4.20). 실제로 겪으면 records 에 claimedAt 트랜잭션을 걸 것.
// ponytail: 한 건씩 차례로 돈다(건당 1~3초). 며칠 밀려 수십 건이면 그만큼 '정리하는 중'이 길어진다 —
//   그때는 동시 호출 수에 상한을 두고 병렬로.
let kakaoWanted = false;
function classifyKakaoInbox() {
    if (!kakaoWanted || state.todayFeedState.unsorted_byStatus !== 'ok') return;   // 첫 스냅샷 전엔 '없다'를 모른다
    // 첫 스냅샷이 오기 전에 다른 탭으로 옮겼으면 하지 않는다 — 보지 않는 화면에 초안을 쌓지 않는다(다시 들어오면 한다)
    if (!document.getElementById('tabToday')?.classList.contains('active')) return;
    const open = new Set(state.todayPendingRecIds);
    const todo = (state.todayUnsorted || [])
        .filter(r => r.source === 'kakao' && r.aiStatus === 'pending' && !open.has(r.id))
        .sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));   // 보낸 순서대로
    kakaoWanted = false;
    if (!todo.length) return;
    // 오늘 적기와 같은 줄에 선다 — 앞 입력이 분류 중이면 기다리고, autoCommitPending 도 이걸 기다린다
    const prev = sendInFlight;
    const p = (async () => {
        if (prev) { try { await prev; } catch (e) { /* 앞 건이 실패해도 내 차례는 온다 */ } }
        await runKakaoInbox(todo);
    })();
    sendInFlight = p;
    p.catch(e => console.error('카톡 기록 정리 실패:', e)).finally(() => { if (sendInFlight === p) sendInFlight = null; });
}

async function runKakaoInbox(todo) {
    if (state.todayBusy) { kakaoWanted = true; return; }   // 저장 중 — 저장이 끝나 구독이 다시 오면 그때 한다
    if (isPhone() && mScreen === 'home') setMScreen('review');   // 적는 중(write)이면 끌어가지 않는다
    state.todayBusy = true;
    let n = 0;
    try {
        for (const [i, r] of todo.entries()) {
            state.todayBusyMsg = `카톡으로 보내신 기록을 정리하는 중 (${i + 1}/${todo.length})`;
            renderThread();
            let ex = null, err = '';
            try { ex = await extractItems(r.text, r.date); }
            catch (e) { err = String(e && e.message ? e.message : e); console.warn('카톡 기록 추출 폴백:', err.slice(0, 120)); }
            if (ex && ex.op !== 'add') {
                markRecordAi(r.id, 'failed', `명령(${ex.op})으로 읽힘 — 카톡 기록은 실행하지 않는다`);
                continue;
            }
            markRecordAi(r.id, ex ? 'ok' : 'failed', err);
            // 추출 실패 → 원문 그대로 한 건(오늘 적기와 같은 무중단 강등). 날짜는 보낸 날.
            if (!ex) ex = { op: 'add', items: [{ kind: '일지', summary: r.text, location: '', category: '', dateOffset: 0, dateISO: null, fallback: true }] };
            ex.items.forEach((it) => { it.origin = 'kakao'; });   // 2-30 — 저장 줄에 '카톡' 표시(화면 전용)
            state.todayPendingRecIds.push(r.id);
            addDrafts(ex, r.text, r.id, r.date);
            n++;
        }
    } finally {
        state.todayBusy = false;
        state.todayBusyMsg = '';
    }
    if (n) state.todayMsgs.push({ role: 'ai', content: `카톡으로 보내신 ${n}건을 정리했어요. 확인하고 저장해 주세요.` });
    // 전부 명령이라 초안이 없으면 빈 '분류 확인'에 세워 두지 않는다 — 남은 건 홈의 '정리 안 된 기록'에 있다
    else if (isPhone() && mScreen === 'review' && !state.todayDrafts.length) setMScreen('home');
    renderThread();
    renderTodayFeed();
}

// 대상 1건 확정 후 명령 실행 분기 (음성 1건 매칭·후보 선택 공용)
function startCommand(op, a, newText) {
    if (op === 'delete') { applyDelete(a); return; }
    if (newText) { applyEdit(a, newText, true); return; } // 대상을 AI가 추론 → 바꾸기 전 확인
    // 새 내용을 안 말함 → 수정 대기 모드 (입력창에 현재 내용을 채워 그 자리에서 고치게)
    const input = document.getElementById('todayInput');
    if (keepTyped(input)) return;
    state.todayPending = a;
    if (input) { input.value = a.line; autoGrow(); input.focus(); }
    renderThread();
}

// 입력칸에 새로 쓰던 글이 있으면 고치기가 그 칸을 덮지 않는다 (2026-10-14 QA U01 — 덮여서 사라졌다).
// 수정 대기 중인 칸은 고치던 줄이라 덮어도 된다.
function keepTyped(input) {
    if (!input || !input.value.trim() || state.todayPending) return false;
    uiToast('쓰시던 글이 있어요. 먼저 보내거나 지운 뒤 고쳐 주세요.', 'info', 4000);
    input.focus();
    return true;
}

// AI가 과하게 쪼갠 경우 특정 항목만 제거 (여러 건일 때만 ✕ 노출)
export function removeTodayDraftItem(el) {
    const i = Number(el.dataset.idx);
    if (Number.isInteger(i)) state.todayDrafts.splice(i, 1);
    state.todayDraftEditIdx = null; // 인덱스가 밀리므로 편집 중이던 칸은 닫는다
    renderThread();
}

// ✏️ → 그 항목의 내용만 그 자리에서 고치기 (전체 다시 말하기 부담 제거)
export function editTodayDraftItem(el) {
    if (state.todayBusy) return;
    state.todayDraftEditIdx = Number(el.dataset.idx);
    renderThread();
    const ta = document.querySelector('.tdy-item-editta');
    if (ta) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
        // renderThread가 innerHTML로 다시 그리므로 리스너는 열 때마다 새로 단다 (Enter=확인, IME 조합 무시)
        ta.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                commitTodayDraftItem();
            }
        });
    }
}
export function commitTodayDraftItem() {
    const ta = document.querySelector('.tdy-item-editta');
    const i = state.todayDraftEditIdx;
    if (ta && i != null && state.todayDrafts[i]) {
        const v = ta.value.trim();
        if (v) state.todayDrafts[i].summary = v.slice(0, 300); // 비우면 원래 내용 유지
        // 내용이 바뀌면 '이미 접수된 민원' 표시는 낡은 사실이 된다. 다시 확인하게 비운다.
        state.todayDrafts[i].dup = false;
    }
    state.todayDraftEditIdx = null;
    renderThread();
}

export function fixTodayDraft() {
    if (state.todayBusy || !state.todayDrafts.length) return;
    const input = document.getElementById('todayInput');
    if (keepTyped(input)) return;
    state.todayPending = null; // 고치기는 초안 재작성 의도 — 수정 대기가 입력을 가로채면 안 됨
    if (input) { input.value = state.todayDraftRaw; autoGrow(); input.focus(); }
    state.todayDrafts = [];
    if (!inspectionSaveNotice) state.todayInspection = null; // 저장을 확인하지 못한 점검은 남긴다.
    renderThread();
}

// ── 기록: 저장 ───────────────────────────────────
// 위치를 앞에 붙이되, summary 어디에든 위치가 이미 들어있으면 안 붙인다("옥상 … 옥상 …" 중복 방지).
// startsWith가 아니라 includes — AI가 문장 중간에 위치를 넣는 경우까지 잡는다.

async function addComplaint(d) {
    const sv = () => firebase.firestore.FieldValue.serverTimestamp();
    const content = lineOf(d);
    // 추출된 위치(호수·장소)는 민원 접수 폼과 같은 구조화 필드로 — 카드 메타줄("… · 506호")에 뜬다.
    // 제목은 위치 없이(메타줄과 중복 방지), content·앵커에는 위치 유지(말로 "506호 거 지워" 매칭용).
    // 주체(임차인/건물이용자)·상호는 추측하지 않고 비움 — 원문에 없는 확정 금지.
    const title = (d.summary || content).split('\n')[0].substring(0, 80);
    const data = {
        date: d.date, title, content,
        status: '처리중', memo: '', subjectType: '', subjectMain: String(d.location || '').trim(), subjectSub: '',
        // AI가 뽑은 분류를 같이 남긴다 — 타임라인 검색의 의미 축("주차" 계열이 표기 5갈래로 흩어짐).
        // 새 필드라 기존 민원 화면·엑셀은 모르는 채로 그대로 동작한다.
        category: String(d.category || '').trim().slice(0, 12),
        tags: [], photos: [], createdAt: sv(), updatedAt: sv(),
    };
    // ★민원 문서와 record 를 **batch 한 번**에 쓴다(api/records.js). 예전엔 민원을 먼저 쓰고
    //   dual-write 를 따로 기다려, 그 사이 창이 닫히면 record 없는 민원이 남았다 —
    //   모아보기·습관 달력은 records 를 읽으므로 그 민원이 두 화면에서 통째로 빠진다.
    //   d.rawInput = 소장이 친 원문. 없으면(옛 경로) 정리된 문장으로 대체한다.
    const made = await commitComplaintCreate(data, {
        source: 'today',
        aiStatus: 'ok',
        rawText: d.rawInput || content,
        inputId: d.inputId || null,     // ★P0-4: '원본 즉시 저장' 문서와 같은 사슬
        legacyCategory: String(d.category || '').trim(),
    });
    // ★천장에 걸린 것은 실패가 아니다 — 쓰기는 큐에 남아 민원·record 가 함께 반영된다.
    //   실패로 치면 초안이 그대로 남아, 다시 저장할 때 같은 민원이 두 벌이 된다(§4.13).
    if (made.slow) uiToast('연결이 느려 저장 확인이 늦어요. 창을 닫지 말고 잠시 기다려 주세요.', 'info', 6000);
    // 문서 ID를 앵커로 남긴다 — "아까 507호 거 지워" 참조해소용
    // ★inputId 도 같이 들고 다닌다 — '구분 바꾸기'로 옮겨도 같은 입력에서 나왔다는 사슬이 안 끊긴다.
    //   업무일지를 지울 때 "같은 입력의 민원도 지울까요"를 묻는 근거가 이 값이다(worklog.js).
    return mkAnchor({ kind: '민원', id: made.id, line: content, category: d.category, date: d.date, status: '처리중', inputId: d.inputId || null, at: timeLabel(),
        origin: d.origin || '', fallback: !!d.fallback });

}

// 같은 날짜의 일지 여러 줄은 그 날짜 문서 하나에 모아서 한 번에 append (날짜당 1문서 유지 → 모아보기 통합)
// S5: 설비 점검을 그 날짜 workLogs 문서의 inspection 필드로 저장 (표준서식 6b가 읽음)
// ★P0-3 dual-write 를 여기 붙이지 않는다 — 빠뜨린 게 아니라 뺀 것이다.
//   근거(2026-08-26 라이브 실측): inspection 이 있는 workLogs 문서 10건이 **전부 content 를 갖고 있다**
//   (content 가 빈 inspection 문서 0건). 설비 점검은 항상 일지 줄과 함께 들어오므로
//   그 줄이 appendLogLines 에서 이미 records 로 간다. 여기서 또 만들면 같은 사건이 두 번 기록된다.
//   inspection 은 '그 기록의 부가 정보'이지 별도 기록이 아니다 — P0-7 에서 records.facility 로 흡수한다.
//   ※ 이 판단을 뒤집으려면 먼저 위 실측을 다시 할 것(scripts/probe-live-schema.mjs).
//     scripts/check-dualwrite.mjs 가 "여기 dual-write 가 없음"을 검사로 지키고 있다.
async function persistInspection(date, insp) {
    const isToday = date === getTodayStr();
    const { id, before, patch } = await writeWorkLogDay(date, current => ({
        inspection: current ? mergeInspection(current.inspection, insp, isToday) : insp,
    }));
    if (date === getTodayStr()) state.todayInspectionSaved = patch.inspection;
    // 재시도 중 역사를 중복 기록하지 않도록 커밋이 끝나고 이전 값을 남긴다.
    if (before) logChange(`workLogs/${id}`, JSON.stringify(before.inspection || ''), JSON.stringify(patch.inspection), { date, kind: '점검', op: 'update' });
}

async function saveInspectionDraft(date, slots) {
    let write = inspectionWrites.get(date);
    if (write && write.slots !== slots) {
        // 앞선 쓰기가 끝난 뒤 새 내용을 보낸다. 느린 옛 요청이 뒤늦게 덮지 않게 한다.
        await withTimeout(write.result, INSPECTION_CAP_MS, INSPECTION_SLOW);
        inspectionWrites.delete(date);
        write = null;
    }
    if (!write) {
        // 대기 상한 이후에도 서버 쓰기는 끝날 수 있다. 다시 눌러도 먼저 같은 응답을 확인한다.
        // 실패로 끝나면 캐시를 바로 비워, 다음 재시도가 옛 에러를 되돌려 주지 않게 한다.
        const entry = { slots, result: null };
        entry.result = persistInspection(date, slots).then(
            () => ({ ok: true }),
            error => { if (inspectionWrites.get(date) === entry) inspectionWrites.delete(date); return { error }; }
        );
        write = entry;
        inspectionWrites.set(date, write);
    }
    const result = await withTimeout(write.result, INSPECTION_CAP_MS, INSPECTION_SLOW);
    inspectionWrites.delete(date);
    if (!result.ok) throw result.error;
    if (state.todayInspection?.[date] === slots) delete state.todayInspection[date];
}

// meta = AI가 뽑은 위치·분류를 줄 단위로 같이 남긴 것(타임라인 검색·칩용).
// content는 손대지 않으므로 모아보기·인쇄·표준일지·엑셀 전부 무영향.
// 사용자가 일지를 손으로 고쳐 줄이 어긋나면 meta는 그 줄에서 못 찾을 뿐이고,
// 검색은 content 문자열 경로로 그대로 동작한다(조용한 열화 — 깨지지 않음).
// 붙인 사진을 그 날짜 일지 문서의 workPhotos 로 올린다.
// ★줄이 아니라 '하루' 단위다 — workPhotos 는 문서 필드고, 업무 기록 화면·표준일지가 읽는
//   자리도 같다. 어느 줄의 사진인지까지 나누려면 스키마를 바꿔야 하는데, 소장이 하루에
//   찍는 사진은 그날 일의 증빙이지 특정 문장의 증빙이 아니라 그럴 값어치가 없다.
// 실패해도 글은 이미 저장된 뒤다 — 사진만 초안에 남겨 다시 시도할 수 있게 둔다.
// 모아보기가 과거 월을 보고 있어도 당월 캐시(currentMonthLogs)가 어긋나지 않게 갱신·내림차순 유지한다(2026-12-18).
function syncCurrentMonthLog(id, date, patch) {
    if (!Array.isArray(state.currentMonthLogs) || state.currentMonthLogsMonth !== String(date || '').slice(0, 7)) return;
    const idx = state.currentMonthLogs.findIndex(d => (id && d.id === id) || d.date === date);
    if (patch === null) {
        if (idx >= 0) state.currentMonthLogs.splice(idx, 1);
        return;
    }
    const entry = { ...(idx >= 0 ? state.currentMonthLogs[idx] : {}), ...(id ? { id } : {}), date, ...patch };
    if (idx >= 0) state.currentMonthLogs[idx] = entry;
    else {
        state.currentMonthLogs.push(entry);
        state.currentMonthLogs.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    }
}

async function flushTodayPhotos(date) {
    const arr = state.currentTodayPhotos || [];
    if (!arr.length) return 0;
    const urls = await uploadPhotosToStorage(arr, 'worklogs');
    const { id: logId, patch } = await writeWorkLogDay(date, before => {
        const photos = before?.workPhotos || before?.photos;
        return { workPhotos: [...(Array.isArray(photos) ? photos : []), ...urls] };
    });
    syncCurrentMonthLog(logId, date, { workPhotos: patch.workPhotos });
    state.currentTodayPhotos = [];
    renderPhotos('today');
    return urls.length;
}

async function appendLogLines(date, items) {
    const sv = () => firebase.firestore.FieldValue.serverTimestamp();
    const joined = items.map(x => x.line).join('\n');
    // 폴백 저장 등으로 한 항목이 여러 줄일 수 있어 실제 저장 줄 단위로 펼친다 (앵커 로직과 같은 기준)
    // at = 적은 시각('HH:MM'). 일지는 하루에 문서 하나라 문서의 timestamp 로는 "이 줄을 언제
    //   적었나"를 알 수 없다 — 줄마다 남겨야 모아보기에서 '15:10 · 시설·수리'로 보여줄 수 있다.
    //   ★옛 기록에는 없다(뒤늦게 붙인 필드). 읽는 쪽은 없을 때를 반드시 견뎌야 한다.
    const at = timeLabel();
    const meta = items.flatMap(x => String(x.line).split('\n').map(s => s.trim()).filter(Boolean)
        .map(line => ({ line, cat: x.category || '', loc: (x.src && x.src.location) || '', at })));
    const { id: logId, patch } = await writeWorkLogDay(date, before => {
        const prev = (before?.content || '').trim();
        return {
            content: prev ? prev + '\n' + joined : joined,
            meta: [...(Array.isArray(before?.meta) ? before.meta : []), ...meta],
            timestamp: sv(),
        };
    });
    syncCurrentMonthLog(logId, date, { content: patch.content });

    // ── P0-3 dual-write ──────────────────────────────────────────────
    // ★기존 저장이 끝난 뒤에 부른다. 이 호출은 절대 throw 하지 않으며,
    //   실패해도 위 workLogs 저장은 이미 끝나 있다. 실패는 recordFailures 에 남는다.
    //   읽는 쪽은 아직 records 를 안 본다(P0-7 에서 화면을 옮긴다).
    //
    // ★meta 가 아니라 items 에서 만든다. meta 는 workLogs 에 저장되는 필드라
    //   거기에 원문을 넣으면 **기존 컬렉션의 형태가 바뀐다**(P0-3 승인 조건 위반).
    //   items[].src 가 draft 이고 draft.rawInput 이 소장이 친 원문이다.
    //   한 draft 가 여러 줄이면 그 줄들이 같은 원문을 공유한다(같은 입력에서 나왔으므로).
    await dualWriteRecords(items.flatMap((it) => {
        const src = it.src || {};
        return String(it.line).split('\n').map((s) => s.trim()).filter(Boolean)
            .map((line) => buildRecord({
                date,
                rawText: src.rawInput || line,   // 원문이 없으면(옛 경로) 줄로 대체
                text: line,
                kind: '일지',
                aiStatus: 'ok',            // 오늘 적기는 AI 추출을 거친 결과다
                source: 'today',
                inputId: src.inputId || null,   // ★P0-4: '원본 즉시 저장' 문서와 같은 사슬
                loc: src.location || '', at,
                legacyCategory: it.category || '',
                workLogId: logId,
            }));
    }));
    return logId;
}

// 연속 입력 대응: "저장할까요?"에 답 안 하고 계속 입력하는 흐름 — 새 입력이 오거나
// 탭을 떠나면 이전 초안을 자동 확정한다. 사흘 이상 과거가 섞였으면 자동 저장하지 않음
// (그 경우는 확인창이 필요한 위험 케이스라 수동 저장 때 묻는다). 실패 시 초안 보존(M1).
export async function autoCommitPending({ waitForSend = true } = {}) {
    // 추출이 아직 돌고 있으면 끝날 때까지 기다린다 — 예전엔 여기서 그냥 돌아가서,
    // 분류가 느린 동안 탭을 옮기면 초안이 통째로 유실됐다(2026-08-26).
    // 실패해도 그냥 진행한다: 추출이 실패해도 원문 그대로 초안이 남기 때문이다(무중단 §4.14).
    if (waitForSend && sendInFlight) { try { await sendInFlight; } catch (e) { /* 초안은 남는다 */ } }
    if (!state.todayDrafts.length || state.todayBusy) return;
    if (state.todayDraftEditIdx != null) commitTodayDraftItem();
    const oldest = state.todayDrafts.reduce((a, d) => Math.min(a, diffFromToday(d.date)), 0);
    if (oldest < -2 || Object.keys(state.todayInspection || {}).some(date => diffFromToday(date) < -2)) {
        // ★조용히 넘기지 않는다(2026-08-26). 보류 자체는 유지한다 — 사흘 이상 지난 일지를
        //   오인식으로 조용히 바꾸는 쪽이 더 위험하다. 다만 아무 말 없이 안 저장하면
        //   소장은 "적었는데 없다"로 겪는다. 오늘 실제로 그 사고가 났다.
        uiToast('지난 날짜가 섞여 있어 아직 저장하지 않았어요. 오늘 적기에서 확인해 주세요.', 'info', 5000);
        return;
    }
    // ★이미 접수된 민원과 같다고 **표시된** 초안이 있으면 자동으로 확정하지 않는다 (2-20 B).
    //   여기선 **묻지 않는다** — 탭을 옮기거나 창을 닫는 중에 뜨는 확인창은 소장이
    //   못 본 채 지나간다. 보류하고 알리기만 하고, 판단은 '오늘 적기'에서 저장을 누를 때 받는다.
    //   사흘-과거 보류와 같은 태도다: 조용히 넘기지도, 묻지도 않는다.
    // ★여기서는 **새로 조회하지 않는다.** 이 경로는 창을 닫거나 앱을 전환할 때
    //   초안이 통째로 사라지는 것을 막는 자리라(§4.14), 그 앞에 서버 왕복(천장 8초)을
    //   끼우면 **유실을 막으려던 장치가 유실의 원인**이 된다. 입력 직후에 도는 조회가
    //   이미 표시를 붙였으면 여기서 걸리고, 아직 안 끝났으면 그냥 저장된다 —
    //   중복보다 유실이 나쁘므로 모를 때 기울어야 할 쪽이 그쪽이다(§4.20).
    if (state.todayDrafts.some((d) => d.dup && d.kind === '민원')) {
        renderThread();
        uiToast('같은 내용의 민원이 이미 있어 아직 저장하지 않았어요. 오늘 적기에서 확인해 주세요.', 'info', 5000);
        return;
    }
    await doSaveCore();
    return true;   // 저장을 시도했다 — 표준일지가 이걸 보고 다시 읽는다(stdlog.holdForTodaySave)
}

// 초안 일괄 저장 본문 — saveTodayDraft(수동)와 autoCommitPending(자동 확정)이 공유
async function doSaveCore() {
    const drafts = state.todayDrafts;
    if ((!drafts.length && !state.todayInspection) || state.todayBusy) return;
    {
        state.todayBusy = true;
        state.todayBusyMsg = '저장하는 중';
        renderThread();
        // M1: 저장 성공한 draft 추적 — 뒤쪽이 실패해도 재시도 시 성공분이 중복 등록되지 않게
        const savedSet = new Set();
        try {
            // 민원은 건별 add, 일지는 날짜별로 묶어 append. 저장 성공한 것만 앵커로 남긴다.
            const savedAnchors = [];
            const logsByDate = new Map();
            for (const d of drafts) {
                if (d.kind === '민원') { savedAnchors.push(await addComplaint(d)); savedSet.add(d); }
                else (logsByDate.get(d.date) || logsByDate.set(d.date, []).get(d.date)).push({ line: lineOf(d), category: d.category, src: d });
            }
            for (const [date, items] of logsByDate) {
                const logId = await appendLogLines(date, items);
                items.forEach(it => savedSet.add(it.src));
                // 폴백 저장 등으로 한 draft가 여러 줄일 수 있음 — 실제 저장 줄 단위로 앵커
                // (통짜 앵커면 findLogLine이 못 찾아 수정/삭제 버튼이 죽는다)
                for (const it of items) for (const line of it.line.split('\n').filter(s => s.trim())) {
                    savedAnchors.push(mkAnchor({ kind: '일지', logId, logDate: date, line, category: it.category, date, inputId: (it.src && it.src.inputId) || null, at: timeLabel(),
                        origin: (it.src && it.src.origin) || '', fallback: !!(it.src && it.src.fallback) }));
                }
            }

            // 붙여 둔 사진도 같이 올린다. 실패해도 글 저장은 이미 끝났으므로 초안만 남긴다
            // (여기서 throw 하면 저장된 글까지 실패로 보여 사용자가 다시 쓰게 된다).
            // ★사진은 '오늘'이 아니라 **줄이 저장된 날짜**에 붙인다. "어제 506호 조치했어"처럼
            //   과거로 저장되면 줄은 어제 문서, 사진은 오늘 문서로 갈라져 증빙이 따로 논다.
            //   날짜가 여러 개 섞이면 어느 날 사진인지 알 길이 없어 오늘로 둔다(추측 금지).
            const logDates = [...logsByDate.keys()];
            const photoDate = logDates.length === 1 ? logDates[0] : getTodayStr();
            let nPhoto = 0;
            try { if (drafts.length) nPhoto = await withTimeout(flushTodayPhotos(photoDate), PHOTO_CAP_MS, '__CAPPED__'); }
            catch (e) {
                console.error('사진 저장 실패:', e);
                const capped = String(e && e.message) === '__CAPPED__';
                uiToast(capped
                    ? '글은 저장했지만 사진이 아직 올라가는 중이에요. 업무 기록에서 확인해 주세요.'
                    : '글은 저장했지만 사진은 못 올렸어요. 다시 눌러 주세요.', capped ? 'info' : 'error', 6000);
            }

            const nComp = drafts.filter(d => d.kind === '민원').length;
            const nLog = drafts.length - nComp;
            const msg = [nLog && `일지 ${nLog}건`, nComp && `민원 ${nComp}건`, nPhoto && `사진 ${nPhoto}장`]
                .filter(Boolean).join(' · ');
            state.todayDrafts = [];
            // ★P0-4: 초안이 개별 기록으로 다 갈라져 저장됐으니 '원본 즉시 저장' 문서를 닫는다.
            //   지우지 않는다 — 원문은 recordRaw 에 남고, 같은 inputId 로 따라갈 수 있다.
            if (drafts.length && state.todayPendingRecIds.length) {
                closePendingRecords(state.todayPendingRecIds, '분류됨 — 개별 기록으로 저장');
                state.todayPendingRecIds = [];
            }
            // 날짜별 점검은 저장을 확인한 것만 뺀다. 먼저 저장된 일지·민원·사진은 재시도에 포함하지 않는다.
            const inspections = Object.entries(state.todayInspection || {});
            const outcomes = await Promise.allSettled(inspections.map(([date, slots]) => saveInspectionDraft(date, slots)));
            const errors = outcomes.filter(result => result.status === 'rejected');
            const nInspection = inspections.length - errors.length;
            const slow = errors.some(result => result.reason?.message === INSPECTION_SLOW);
            for (const { reason } of errors) console.error('시설물 점검 저장 확인 실패:', reason);
            if (!Object.keys(state.todayInspection || {}).length) state.todayInspection = null;
            inspectionSaveNotice = slow
                ? '시설물 점검 저장 확인이 늦어요. 점검 다시 저장을 눌러 진행을 확인해 주세요.'
                : errors.length ? '시설물 점검을 저장하지 못했어요. 남은 점검을 다시 저장해 주세요.' : '';
            if (drafts.length) entryDone('today', savedAnchors.length);
            // counts — 휴대폰 '저장 완료' 화면이 읽는다(문구를 다시 파싱하지 않으려고)
            if (savedAnchors.length || nPhoto || (!errors.length && nInspection)) {
                state.todayMsgs.push({ role: 'saved', head: msg ? `${msg} 저장했어요.` : '시설물 점검을 저장했어요.',
                    keys: savedAnchors.map(a => a.k), counts: { log: nLog, comp: nComp, photo: nPhoto, inspection: nInspection } });
            }
            if (inspectionSaveNotice) uiToast(inspectionSaveNotice, slow ? 'info' : 'error', 6000);
            else uiToast(drafts.length ? '저장되었습니다.' : '시설물 점검을 저장했어요.');
            refreshSiteSummary().catch(() => {}); // 본사 관제뷰 캐시 갱신(실패해도 저장은 이미 끝남)
        } catch (e) {
            console.error('간편기록 저장 오류:', e);
            // M1: 성공분은 초안에서 제거 — "다시 저장"이 실패분만 다시 시도하게
            if (savedSet.size) {
                state.todayDrafts = state.todayDrafts.filter(d => !savedSet.has(d));
                // ★부분 실패 — 아직 못 저장한 초안이 딸린 입력은 **열어 둔다.**
                //   닫아 버리면 그 원문이 P0-6 목록에서도 사라져 조용히 새는 길이 된다.
                const stillOpen = new Set(state.todayDrafts.map(d => d.inputId).filter(Boolean));
                const done = state.todayPendingRecIds.filter(id => !stillOpen.has(id));
                if (done.length) closePendingRecords(done, '분류됨 — 개별 기록으로 저장');
                state.todayPendingRecIds = state.todayPendingRecIds.filter(id => stillOpen.has(id));
                state.todayMsgs.push({ role: 'ai', content: `일부(${savedSet.size}건)는 저장됐어요. 남은 ${state.todayDrafts.length}건만 다시 저장해 주세요.` });
            } else {
                state.todayMsgs.push({ role: 'ai', content: '저장에 실패했어요. 잠시 후 다시 시도해주세요.' });
            }
        } finally {
            state.todayBusy = false;
            state.todayBusyMsg = '';
            renderThread();
            renderTodayFeed();
        }
    }
}

export async function saveTodayDraft() {
    // 편집 칸이 열린 채 저장을 누르면 쓰던 내용부터 반영 (조용한 유실 방지)
    if (state.todayDraftEditIdx != null) commitTodayDraftItem();
    const drafts = state.todayDrafts;
    if ((!drafts.length && !state.todayInspection) || state.todayBusy) return;
    // ★표시(dup)는 입력 직후 조용히 붙지만, 그 조회는 화면을 안 늦추려고 비동기로 돈다 —
    //   적자마자 저장을 누르면 아직 안 끝나 있다. 저장 직전에 한 번 더 기다려야
    //   '표시는 없는데 중복'인 채 지나가는 자리가 없어진다 (2-20 B).
    //   이미 본 초안은 다시 조회하지 않고(dup 이 붙은 것은 건너뛴다), 못 보면 아무 말도 안 한다.
    await markDuplicateComplaints(drafts);
    renderThread();
    // 어느 한 건이라도 사흘 이상 과거면 확인 (오인식으로 과거 일지가 조용히 바뀌는 사고 방지)
    const minDiff = (a, date) => { const d = diffFromToday(date); return Number.isFinite(d) ? Math.min(a, d) : a; };
    const oldest = Object.keys(state.todayInspection || {}).reduce(minDiff,
        drafts.reduce((a, d) => minDiff(a, d.date), 0));
    const saveWithDateGate = () => (oldest < -2
        ? uiConfirm({ ok: '저장', msg: '사흘 이상 지난 날짜가 있어요. 그대로 저장할까요?' }, () => doSaveCore())
        : doSaveCore());
    // ★막지 않고 묻는다(§4.20). 같은 문장이라도 실제로 별개의 민원일 수 있다("누수 또 났어요") —
    //   증빙 시스템에서는 중복보다 유실이 나쁘다. 판단은 소장이 하고 화면은 사실만 말한다.
    //   확인하면 그대로 새 민원으로 저장하고, 취소하면 저장하지 않는다 — 초안은 그대로 남아
    //   ✕ 로 빼거나 '일지로 바꾸기'를 할 수 있다.
    const dup = drafts.filter((d) => d.dup && d.kind === '민원');
    if (dup.length) {
        const more = dup.length > 1 ? ` 외 ${dup.length - 1}건` : '';
        uiConfirm({ ok: '저장', msg: `같은 내용의 민원이 이미 접수돼 있어요.<br>"${escHtml(lineOf(dup[0]))}"${more}<br>새로 들어온 건이면 저장할까요?` },
            saveWithDateGate);
        return;
    }
    await saveWithDateGate();
}

// ── 말로 수정/삭제 ───────────────────────────────
const svNow = () => firebase.firestore.FieldValue.serverTimestamp();

// 참조해소 후보 = 이번 세션 저장분(todayRecent)만.
// 세션 밖 민원(민원탭에서 작성된 장문·다건 문서)은 의도적으로 제외 — 앵커 line이 80자 제목뿐이라
// 확인창이 제목만 보여준 채 본문 전체가 한 줄로 덮이거나 사진·메모째 삭제된다(리뷰 확정).
// 그 전 것은 알림 카드(탭→완료)나 민원 탭에서 처리 — "오늘 저장한 것만" 안내문과 범위 일치.
function candidateList() {
    return state.todayRecent.filter(a => !a.deleted);
}

// ref("507호", "옥상 누수")의 토큰이 전부 들어간 항목 우선, 없으면 일부 일치로 완화.
// ref가 비거나 지시대명사뿐이면("아까 그거") 최근 것 몇 개를 후보로 — 자동선택은 안 한다.
function matchCandidates(ref) {
    const cands = candidateList();
    // "그거/아까/방금" 류는 본문과 매칭이 안 되므로 토큰에서 제거 (실측: 모델이 ref="그거"를 반환)
    const toks = (ref || '').split(/\s+/).filter(Boolean)
        .filter(t => !/^(그거|그것|저거|이거|이것|아까|방금|마지막|최근|항목|거|것|민원|일지|기록)$/.test(t));
    if (!toks.length) return cands.slice(0, 4);
    const all = cands.filter(a => toks.every(t => a.line.includes(t)));
    return all.length ? all : cands.filter(a => toks.some(t => a.line.includes(t)));
}

// 일지 줄 찾기 — 정확히 같은 줄이 1개일 때만 성공.
// 0개(NOT_FOUND)·2개 이상(DUP)이면 던진다: 텍스트 역매칭 오삭제가 최대 위험이라 탭으로 위임
async function findLogId(a, date) {
    if (a.logId) return a.logId;
    const snap = await withTimeout(aptCol('workLogs').where('date', '==', date).limit(2).get(), 8000, '일지 조회 지연');
    if (snap.empty) throw new Error('NOT_FOUND');
    if (snap.docs.length !== 1) throw new Error('DUP');
    return snap.docs[0].id;
}

function findLogLine(data, a) {
    const lines = (data.content || '').split('\n');
    const hits = lines.reduce((acc, s, i) => (s.trim() === a.line.trim() ? [...acc, i] : acc), []);
    if (!hits.length) throw new Error('NOT_FOUND');
    if (hits.length > 1) throw new Error('DUP');
    return { lines, idx: hits[0] };
}

const CMD_ERR = {
    NOT_FOUND: '그 기록을 찾지 못했어요. 이미 지워졌거나 다른 화면에서 고쳐진 것 같아요. 업무 기록 탭에서 확인해 주세요.',
    DUP: '같은 날짜의 일지가 여러 개이거나 같은 내용이 두 줄 이상 있어요. 업무 기록에서 직접 확인해 주세요.',
};

// extra — 민원일 때만 쓴다(applySmartEdit): {title, date, subjectMain, category}. 빈 값은 안 넘긴다.
async function applyEdit(a, newText, confirmFirst, extra = {}) {
    const run = async () => {
        state.todayBusy = true;
        renderThread();
        try {
            if (a.kind === '민원') {
                // 민원 문서와 대응 record 를 batch 한 번에 고친다(api/records.js) — 예전엔 record 쪽을
                // 기다리지 않고 넘어가, 그 사이 창이 닫히면 record 에 옛 문장이 남았다(모아보기가 그걸 읽는다).
                const up = await commitComplaintUpdate(a.id, {
                    content: newText, title: newText.split('\n')[0].substring(0, 80), ...extra, updatedAt: svNow(),
                });
                logChange(`complaints/${a.id}`, a.line, newText, { date: extra.date || a.date || '', kind: '민원', op: 'update' });
                if (extra.date) a.date = extra.date;
                if (extra.category) a.category = extra.category;
                if (up.slow) uiToast('연결이 느려 확인이 늦어요. 잠시 뒤 목록에서 확인해 주세요.', 'info', 6000);

            } else {
                const date = a.logDate || a.date;
                const logId = await findLogId(a, date);
                const legacyRef = `workLogs/${logId}`;
                const { before, patch } = await writeWorkLogDay(date, data => {
                    const { lines, idx } = findLogLine(data, a);
                    const wasLine = lines[idx];
                    lines[idx] = newText;
                    const meta = Array.isArray(data.meta)
                        ? { meta: data.meta.map(m => (m && m.line === wasLine.trim() ? { ...m, line: newText.trim() } : m)) } : {};
                    return { content: lines.join('\n'), ...meta, timestamp: svNow() };
                }, logId);
                syncCurrentMonthLog(logId, date, { content: patch.content });
                logChange(legacyRef, a.line, newText, { date, kind: '일지', op: 'update' });
                await updateRecordText({ date, legacyRef, before: before.content, after: patch.content, oldText: a.line, newText, kind: '일지' });
            }
            a.line = newText;
            state.todayMsgs.push({ role: 'ai', content: '고쳤어요.' });
            uiToast('수정되었습니다.');
        } catch (e) {
            console.error('간편기록 수정 오류:', e);
            state.todayMsgs.push({ role: 'ai', content: CMD_ERR[e.message] || '수정에 실패했어요. 잠시 후 다시 시도해주세요.' });
        } finally {
            state.todayBusy = false;
            renderThread();
            renderTodayFeed();
        }
    };
    if (confirmFirst) uiConfirm({ ok: '바꾸기', msg: `"${escHtml(a.line)}"<br>↓<br>"${escHtml(newText)}"<br>이렇게 바꿀까요?` }, run);
    else run();
}

// ══════════════════════════════════════════════════════════════════════
// 고치기 입력도 알아듣기 (2026-12-11 · 한빛 12-09 표준일지 민원 칸 사고)
// ══════════════════════════════════════════════════════════════════════
// ★사고: 연필을 누른 뒤의 입력칸은 겉모습이 평소와 같은데 '받아 적기만' 했다. 소장은 평소처럼
//   "어제 211호, 901호 방문차량 등록 요청 처리했고, 11월 관리단 임시총회 진행했어"라고 고쳐 말했고,
//   그 말투와 '어제'가 법정 서식 ③민원 칸에 그대로 인쇄됐다. 회의는 민원 안에 남아 일지와 겹쳤다.
// ★그래서 새 기록처럼 말한 고치기만 평소 추출(extractItems)을 태운다. 짧은 정정("결로였어",
//   "누수 아니고 결로")은 원래 문장 없이는 뜻을 잃으므로 지금처럼 그대로 바꾼다.
// ★프롬프트는 안 건드린다(§4.14 브리틀함). 원래 문장도 같이 보내지 않는다 — 2단 추출이 두 사건으로 자르고
//   inputOffset·textDates 같은 코드 판정이 오염된다.
// 신호: 날짜 말 · 동작을 말하는 말끝 · 일을 잇는 말. '~였어/이야'(지정사)는 신호가 아니다("결로였어").
//   '아니고/말고'는 잇는 말 목록에 일부러 없다 — "누수 아니고 결로"는 짧은 정정이다.
// ponytail: 규칙 기반 판별이라 놓치는 말투가 있다(그때는 예전처럼 그대로 들어갈 뿐 잃지는 않는다).
//   새 말끝이 실사용에서 나오면 EDIT_ACT_END_RE 에 더할 것.
const EDIT_DATE_RE = /그저께|그제|엊그제|어제|오늘|금일/;
const EDIT_ACT_END_RE = /(?:[했됐왔갔봤줬났쳤었](?:어요?|음|다|네요?|지요?)|(?:했|됐|합|됩)니다|해요|돼요|(?:라고|달라고|보라|하라)\s*(?:함|해|했))(?=[\s.,!?~…)]|$)/;
const EDIT_JOIN_RE = /(?:했고|하고|됐고|왔고|갔고|봤고|줬고|났고|했는데|했으며)(?=[\s,])/;
function editNeedsAi(text) {
    const s = String(text || '').trim();
    if (!s) return false;
    // 날짜 말만 남는 말("어제였어", "어제 한 거야")은 혼자서 뜻이 없다 — AI 로 보내면 빈 결과나 환각이다.
    const rest = s.replace(new RegExp(EDIT_DATE_RE.source, 'g'), '').replace(/[\s.,!?~…]/g, '')
        .replace(/^(?:한)?(?:거|것)?(?:였어요?|이었어요?|였음|이야|이에요|예요|야|임|에|요)?$/, '');
    if (!rest) return false;
    return EDIT_DATE_RE.test(s) || EDIT_ACT_END_RE.test(s) || EDIT_JOIN_RE.test(s);
}

// 원래 문장과 가장 많이 겹치는 항목 — 두 글자 이상 어절의 겹침 수. 동점이면 앞의 것.
function editOverlap(a, b) {
    const ta = new Set(String(a).split(/[\s,.·/()]+/).filter(w => w.length >= 2));
    return String(b).split(/[\s,.·/()]+/).filter(w => w.length >= 2 && ta.has(w)).length;
}
function pickEditMain(a, drafts) {
    const same = drafts.filter(d => d.kind === a.kind);
    const pool = same.length ? same : drafts;
    return pool.reduce((best, d) => (editOverlap(a.line, lineOf(d)) > editOverlap(a.line, lineOf(best)) ? d : best), pool[0]);
}

async function applySmartEdit(a, text) {
    if (!editNeedsAi(text)) { await applyEdit(a, text, false); return; }
    const origDate = a.logDate || a.date || getTodayStr();
    // 기준일: 입력에 날짜 말이 있으면 오늘(말한 시점 기준), 없으면 원래 기록 날짜를 지킨다.
    //   ★무조건 오늘로 두면 "…처리했고 …진행했어"(날짜 말 없음)가 어제 기록을 오늘로 밀어낸다.
    const said = lastDateWord(text) !== null || textDates(text, getTodayStr()).found > 0;
    const base = said ? getTodayStr() : origDate;
    let ex = null;
    state.todayBusy = true;
    state.todayBusyMsg = '고친 내용을 정리하는 중';
    renderThread();
    try { ex = await extractItems(text, base); }
    catch (e) { console.warn('고치기 정리 실패 — 그대로 바꿈:', String(e).slice(0, 120)); }
    finally { state.todayBusy = false; state.todayBusyMsg = ''; }
    // AI 가 '고쳐라'로 읽었으면 대상은 이미 정해져 있다 — 그 새 문장만 쓴다.
    if (ex && ex.op === 'edit' && String(ex.newText || '').trim()) { await applyEdit(a, String(ex.newText).trim(), false); return; }
    // 실패 · 명령(save/delete) · 빈 결과 → 예전처럼 그대로. ★명령은 절대 실행하지 않는다.
    if (!ex || ex.op !== 'add' || !Array.isArray(ex.items) || !ex.items.length) { await applyEdit(a, text, false); return; }
    // 설비 점검(ex.inspection)은 적용하지 않는다 — 고치기에서 ①설비 칸이 바뀌면 안 된다.
    // ★모델은 "211호, 901호 …처리"를 호실마다 한 건씩 나눈다(2026-12-11 실측 3/3). 그대로 두면 원래 한 건이던
    //   민원이 고칠 때마다 한 건씩 늘어난다(연속 고치기면 901호 민원이 두 벌). 원래 구분·같은 날·같은 문장이면
    //   위치만 합쳐 한 건으로 되돌린다.
    const drafts = [];
    for (const d of ex.items.map(x => toDraft(x, text, a.inputId || null, base))) {
        const twin = d.kind === a.kind && drafts.find(m => m.kind === d.kind && m.date === d.date && m.summary === d.summary);
        if (!twin) { drafts.push(d); continue; }
        if (d.location && !twin.location.split(/\s*,\s*/).includes(d.location)) twin.location = twin.location ? `${twin.location}, ${d.location}` : d.location;
    }
    const main = pickEditMain(a, drafts);
    const extras = drafts.filter(d => d !== main);
    // ★구분은 바꾸지 않는다 — 민원이 일지로 사라지면 미해결 민원이 알림에서 조용히 빠진다.
    //   다듬은 문장·날짜·위치만 가져온다(같은 구분 항목이 없어도).
    const mainLine = lineOf(main);
    // 사흘 이상 지난 날짜로 **새로** 가는 것만 묻는다(오인식으로 과거 일지가 조용히 바뀌는 사고 방지 · saveTodayDraft 와 같은 자).
    //   원래 기록 날짜 그대로인 것은 옛 기록을 고치는 정상 경우라 묻지 않는다.
    const moves = [main, ...extras].filter(d => d.date !== origDate && diffFromToday(d.date) < -2);
    const go = () => commitSmartEdit(a, main, mainLine, extras, origDate);
    if (moves.length) {
        renderThread();   // busy 를 내린 화면 — 취소해도 입력칸이 잠기지 않는다
        uiConfirm({ ok: '저장', msg: '사흘 이상 지난 날짜가 있어요. 그대로 저장할까요?' }, go);
        return;
    }
    await go();
}

// ★순서: 나머지를 **먼저 저장**하고 그다음 원래 기록을 고친다('구분 바꾸기'와 같은 불변식).
//   뒤집으면 원래 기록에서 빠진 내용이 저장되기 전에 창이 닫힐 때 사라진다. 이 순서면 최악이 중복이다.
// ★초안(todayDrafts)으로 넘기지 않는다 — 메모리에만 있다가 새로고침에 사라지고, 사흘-과거면 자동 저장도 보류된다.
async function commitSmartEdit(a, main, mainLine, extras, origDate) {
    if (extras.length) {
        state.todayBusy = true;
        state.todayBusyMsg = '나눈 기록을 저장하는 중';
        renderThread();
        const saved = [];
        try {
            for (const d of extras.filter(x => x.kind === '민원')) saved.push(await addComplaint(d));
            const byDate = new Map();
            for (const d of extras.filter(x => x.kind !== '민원')) (byDate.get(d.date) || byDate.set(d.date, []).get(d.date)).push({ line: lineOf(d), category: d.category, src: d });
            for (const [date, items] of byDate) {
                const logId = await appendLogLines(date, items);
                for (const it of items) saved.push(mkAnchor({ kind: '일지', logId, logDate: date, line: it.line, category: it.category, date, inputId: it.src.inputId || null, at: timeLabel() }));
            }
        } catch (e) {
            console.error('고치기 — 나눈 기록 저장 실패:', e);
            // 원래 기록은 건드리지 않는다(유실 0). 먼저 저장된 것은 아래 말풍선에서 지울 수 있다.
            state.todayMsgs.push({ role: 'ai', content: '나눈 기록을 저장하지 못해 원래 기록은 그대로 두었어요. 잠시 후 다시 고쳐 주세요.' });
            if (saved.length) state.todayMsgs.push({ role: 'saved', head: `${saved.length}건은 먼저 저장됐어요.`, keys: saved.map(x => x.k) });
            return;
        } finally {
            state.todayBusy = false;
            state.todayBusyMsg = '';
            renderThread();
        }
        const nC = saved.filter(x => x.kind === '민원').length, nL = saved.length - nC;
        // ★원래 기록(a.k)도 이 말풍선에 같이 넣는다 — 고치기·× 단추는 마지막 저장 말풍선에만 붙어서
        //   (renderThread lastSavedIdx), 빼면 방금 고친 원래 카드를 다시 못 고친다(사고 때 소장은 두 번 연달아 고쳤다).
        state.todayMsgs.push({ role: 'saved', head: `${[nL && `일지 ${nL}건`, nC && `민원 ${nC}건`].filter(Boolean).join(' · ')}을 나눠 저장했어요.`, keys: [a.k, ...saved.map(x => x.k)] });
    }
    if (a.kind === '민원') {
        await applyEdit(a, mainLine, false, {
            title: String(main.summary || mainLine).split('\n')[0].substring(0, 80),
            ...(main.date !== origDate ? { date: main.date } : {}),
            ...(main.location ? { subjectMain: main.location } : {}),
            ...(main.category ? { category: main.category } : {}),
        });
        return;
    }
    if (main.date === origDate) { await applyEdit(a, mainLine, false); return; }
    // 일지는 날짜마다 문서가 하나라 그 자리에서 날짜를 못 바꾼다 — 새 날짜에 넣고, 그다음 원래 줄을 걷어낸다.
    state.todayBusy = true;
    renderThread();
    try {
        const logId = await appendLogLines(main.date, [{ line: mainLine, category: main.category, src: main }]);
        try { await removeStored(a); }
        catch (e2) { console.error('고치기 — 원래 줄 정리 실패:', e2); uiToast('옮기긴 했는데 원래 날짜에 한 줄이 남았어요. 확인해 주세요.', 'error'); }
        Object.assign(a, { line: mainLine, date: main.date, logId, logDate: main.date, category: main.category || a.category });
        state.todayMsgs.push({ role: 'ai', content: `${dateLabel(main.date)} 일지로 옮겨 고쳤어요.` });
        uiToast('수정되었습니다.');
    } catch (e) {
        console.error('고치기 — 날짜 옮기기 실패:', e);
        state.todayMsgs.push({ role: 'ai', content: CMD_ERR[e.message] || '수정에 실패했어요. 잠시 후 다시 시도해주세요.' });
    } finally {
        state.todayBusy = false;
        renderThread();
        renderTodayFeed();
    }
}

// 저장된 항목을 원래 자리에서 걷어낸다 — 삭제와 '구분 바꾸기'가 공유한다.
// 일지 줄 스플라이스는 사진·태그·설비점검을 보존해야 해서, 복제하면 한쪽만 고쳐지기 쉽다.
async function removeStored(a) {
    if (a.kind === '민원') {
        // ★민원 삭제와 대응 record 닫기를 batch 한 번에(api/records.js). 예전엔 record 쪽을
        //   기다리지 않아, 그 사이 창이 닫히면 원본 없는 record(고아)가 남았다.
        //   record 는 지우지 않고 닫는다 — 증거 시스템에서는 '지웠다'는 사실도 기록이어야 한다.
        const del = await commitComplaintDelete(a.id, { reason: '원본 민원 삭제' });
        logChange(`complaints/${a.id}`, a.line, '', { date: a.date || '', kind: '민원', op: 'delete' });
        if (del.slow) uiToast('연결이 느려 확인이 늦어요. 목록에서 사라졌으면 지워진 거예요.', 'info', 6000);

        return;
    }
    const date = a.logDate || a.date;
    const logId = await findLogId(a, date);
    const soleSource = await isOnlyWorkLog(date, logId);
    const legacyRef = `workLogs/${logId}`;
    const { before, patch } = await writeWorkLogDay(date, data => {
        const { lines, idx } = findLogLine(data, a);
        lines.splice(idx, 1);
        const rest = lines.some(line => line.trim()) ? lines.join('\n') : '';
        // 마지막 줄을 지워도 옛 사진·태그·점검·수기 지시가 있으면 문서를 남긴다.
        if (rest || data.workPhotos?.length || data.photos?.length || data.tags?.length || data.inspection || data.directive) {
            return { content: rest, timestamp: svNow() };
        }
        return null;
    }, logId);
    syncCurrentMonthLog(logId, date, patch === null ? null : { content: patch.content });
    logChange(legacyRef, a.line, '', { date, kind: '일지', op: 'delete' });
    await softDeleteRecords({ date, text: a.line, legacyRef, before: before.content, after: patch?.content, soleSource,
        reason: '원본 일지 줄 삭제', kind: '일지' });
}

// 분류가 틀렸을 때 저장한 뒤에도 되돌린다. AI 분류는 실측 90%대라 열 줄에 한 줄쯤 어긋나는데,
// ★민원이 일지로 들어가면 '오늘 챙길 일'에서 조용히 빠져 소장이 잊는다. 반대 방향은 알림이
//   하나 더 뜰 뿐이라 훨씬 가볍다 — 그래서 되돌리는 길이 반드시 있어야 한다.
// 컬렉션이 달라 update로는 못 옮긴다. ★반드시 '넣고 나서 걷어낸다' — 순서를 뒤집으면 뒤쪽이
//   실패했을 때 기록이 사라진다. 이 순서면 최악이 눈에 보이는 중복이고, 그건 지우면 그만이다.
export function switchSavedKind(el) {
    const a = findAnchor(el.dataset.k);
    if (!a || a.deleted || state.todayBusy) return;
    const to = a.kind === '민원' ? '일지' : '민원';
    uiConfirm({ ok: '옮기기', msg: `"${escHtml(a.line)}"<br>이 기록을 ${to === '민원' ? '민원으로' : '일지로'} 옮길까요?` }, async () => {
        state.todayBusy = true;
        renderThread();
        try {
            const date = a.logDate || a.date || getTodayStr();
            const from = { ...a };   // 걷어낼 원본 좌표 — 아래에서 a를 갈아끼우므로 미리 복사
            let newId = null;
            if (to === '민원') {
                // addComplaint가 앵커를 새로 만들지만 말풍선은 기존 키(a.k)를 들고 있다.
                // 새 앵커는 id만 취하고 스택에서 뺀다 — 안 빼면 같은 줄이 후보 목록에 두 번 뜬다.
                // ★inputId 를 같이 넘긴다 — 같은 입력에서 나왔다는 사슬(P0-4)이 구분을 바꿔도 안 끕긴다
                // 위치 — 일지 줄에는 따로 안 남아 있어 줄에서 호수를 집는다. 빈칸이면 민원 카드에 호수가 안 떴다(QA 12-01 §3)
                // ponytail: 'N호'만 집는다(승강기 '1호기'·지하철 'N호선' 제외). 층·상호 등은 비운다 — 원문에 있으니 내용엔 남는다
                const room = (String(a.line).match(/\d{1,4}\s*호(?![기선])/) || [''])[0].replace(/\s+/g, '');
                const na = await addComplaint({ date, summary: a.line, location: a.location || room, category: a.category, inputId: a.inputId || null });
                state.todayRecent = state.todayRecent.filter(x => x !== na);
                newId = na.id;
            } else {
                newId = await appendLogLines(date, [{ line: a.line, category: a.category, src: { inputId: a.inputId || null } }]);
            }
            // 여기부터는 이미 새 자리에 들어간 뒤다. 걷어내기가 실패해도 기록은 살아 있으므로
            // 되돌리지 않고, 중복이 남았다고 알린다(조용히 두면 같은 건이 두 곳에서 센다).
            try { await removeStored(from); }
            catch (e2) {
                console.error('구분 변경 — 원래 자리 정리 실패:', e2);
                uiToast('옮기긴 했는데 원래 자리에 하나가 남았어요. 확인해 주세요.', 'error');
            }
            Object.assign(a, to === '민원'
                ? { kind: '민원', id: newId, date, logId: null, logDate: null, status: '처리중' }
                : { kind: '일지', id: null, date, logId: newId, logDate: date });
            state.todayMsgs.push({ role: 'ai', content: `${to === '민원' ? '민원으로' : '일지로'} 옮겼어요.` });
            uiToast('옮겼습니다.');
        } catch (e) {
            console.error('구분 변경 오류:', e);
            state.todayMsgs.push({ role: 'ai', content: CMD_ERR[e.message] || '옮기지 못했어요. 잠시 후 다시 시도해주세요.' });
        } finally {
            state.todayBusy = false;
            renderThread();
            renderTodayFeed();
        }
    });
}

// 초안 단계에서 구분을 바꾼다 — 아직 저장 전이라 화면 상태만 건드리면 된다.
export function toggleDraftKind(el) {
    const d = state.todayDrafts[Number(el.dataset.idx)];
    if (!d || state.todayBusy) return;
    d.kind = d.kind === '민원' ? '일지' : '민원';
    renderThread();
}

function applyDelete(a) {
    // 지울 그 문장을 그대로 보여주고 확인 — 파괴 동작의 유일한 관문
    uiConfirm({ ok: '지우기', msg: `"${escHtml(a.line)}"<br>이 ${a.kind === '민원' ? '민원을' : '기록을'} 지울까요? 되돌릴 수 없어요.` }, async () => {
        state.todayBusy = true;
        renderThread();
        try {
            await removeStored(a);
            a.deleted = true;
            // 같은 항목이 수정 대기 중이었다면 해제 (유령 배너 → 다음 입력이 NOT_FOUND로 새는 것 방지)
            if (state.todayPending && state.todayPending.k === a.k) state.todayPending = null;
            state.todayMsgs.push({ role: 'ai', content: '지웠어요.' });
            uiToast('삭제되었습니다.');
        } catch (e) {
            console.error('간편기록 삭제 오류:', e);
            state.todayMsgs.push({ role: 'ai', content: CMD_ERR[e.message] || '삭제에 실패했어요. 잠시 후 다시 시도해주세요.' });
        } finally {
            state.todayBusy = false;
            renderThread();
            renderTodayFeed();
        }
    });
}

// 저장 카드의 [수정]/[삭제] 버튼 — 대상이 명시적이라 참조해소 불필요
export function editSavedItem(el) {
    const a = findAnchor(el.dataset.k);
    if (!a || a.deleted || state.todayBusy) return;
    startCommand('edit', a, '');
}
export function deleteSavedItem(el) {
    const a = findAnchor(el.dataset.k);
    if (!a || a.deleted || state.todayBusy) return;
    applyDelete(a);
}
// 민원 상태를 접수 ↔ 완료로 바꾼다.
// ★저장할 때는 언제나 '처리중'으로 들어간다. 소장이 "조치함"이라고 말해도 그게 정말
//   종결인지는 모델이 정할 일이 아니다 — 오판해서 완료로 넣으면 미해결 민원이 알림에서
//   조용히 사라진다(반대 방향 오류는 한 번 눌러 지우면 그만이라 훨씬 가볍다).
//   그래서 안전한 쪽을 기본값으로 두고, 판단은 초안 카드에서 사람이 한 번 누른다.
export async function toggleComplaintStatus(el) {
    const a = findAnchor(el.dataset.k);
    if (!a || a.kind !== '민원' || a.deleted || state.todayBusy) return;
    const prev = a.status === '완료' ? '완료' : '처리중';
    const next = prev === '완료' ? '처리중' : '완료';
    a.status = next;
    renderThread();                       // 누른 즉시 반영 — 저장은 뒤따라간다
    try {
        await commitComplaintStatus(a.id, {     // records 상태도 같은 batch 로 따라간다(2-20)
            status: next,
            updatedAt: svNow(),
            // 완료 시각은 민원 화면·통계가 쓰는 필드다. 되돌리면 같이 지운다
            resolvedAt: next === '완료' ? svNow() : firebase.firestore.FieldValue.delete(),
        });
        refreshSiteSummary().catch(() => {});   // 본사 관제뷰 캐시 갱신
    } catch (e) {
        a.status = prev;                  // 저장이 안 됐으면 화면도 되돌린다
        renderThread();
        console.error('민원 상태 변경 실패:', e);
        uiToast('상태를 바꾸지 못했어요. 다시 눌러 주세요.');
    }
}

// 후보 2건+에서 하나를 탭으로 선택
// ── P0-6 · 정리 안 된 기록의 두 갈래 ───────────────────────────────
// [일지로] 원문을 그대로 그날 일지에 넣는다. AI 를 다시 부르지 않는다 —
//   여기까지 온 건 AI 가 이미 한 번 실패했거나 중단된 것이라, 확실한 쪽으로 건진다.
//   저장은 평소와 같은 경로(appendLogLines)를 탄다. 그 경로가 새 record 를 만들고,
//   원래의 미분류 문서는 '분류됨'으로 닫힌다 — 중복이 안 생긴다.
export function keepUnsortedRecord(el) {
    const r = (state.todayUnsorted || []).find(x => x.id === el.dataset.id);
    if (!r || state.todayBusy) return;
    uiConfirm({ ok: '저장', msg: `"${escHtml(r.text)}"<br>이 내용을 ${escHtml(dateKo(r.date))} 일지로 저장할까요?` }, async () => {
        state.todayBusy = true;
        renderThread();
        try {
            await appendLogLines(r.date, [{ line: r.text, category: '', src: {} }]);
            await closePendingRecords([r.id], '정리 안 된 기록 → 일지로 저장');
            uiToast('일지에 저장했어요.');
        } catch (e) {
            console.error('미분류 기록 저장 실패:', e);
            uiToast('저장하지 못했어요. 잠시 후 다시 눌러 주세요.', 'error');
        } finally {
            state.todayBusy = false;
            renderThread();
            renderTodayFeed();
        }
    });
}

// [지우기] 기록으로 안 남긴다. ★원문(recordRaw)은 지워지지 않는다 — 표시만 바뀐다.
export function dropUnsortedRecord(el) {
    const r = (state.todayUnsorted || []).find(x => x.id === el.dataset.id);
    if (!r || state.todayBusy) return;
    uiConfirm({ ok: '넘기기', msg: `"${escHtml(r.text)}"<br>이 내용은 기록하지 않고 넘길까요?` }, async () => {
        if (await discardRecord(r.id, '정리 안 된 기록 — 소장이 버림')) uiToast('목록에서 뺐어요.');
        else uiToast('처리하지 못했어요. 다시 눌러 주세요.', 'error');
        renderTodayFeed();
    });
}

export function chooseTodayTarget(el) {
    const sel = state.todayChoose;
    const a = findAnchor(el.dataset.k);
    if (!sel || !a || a.deleted) { uiToast('이미 지난 요청이에요. 다시 말씀해 주세요.'); return; }
    state.todayChoose = null;
    expireChooseCards();
    startCommand(sel.op, a, sel.newText);
}
// 후보 카드는 최신 1장만 유효 — 소비되거나 새 입력이 오면 지난 카드로 강등
function expireChooseCards() {
    state.todayMsgs.forEach(m => { if (m.role === 'choose') m.done = true; });
}
export function cancelTodayPending() {
    state.todayPending = null;
    const input = document.getElementById('todayInput');
    if (input) { input.value = ''; autoGrow(); }
    renderThread();
}

// 알림에서 민원 카드 탭 → 완료 처리 (확인창에 어느 민원인지 이름 표시 — 오조작 방지)
export function resolveTodayComplaint(el) {
    const id = el.dataset.id;
    const title = el.dataset.title || '이 민원';
    if (!id) return;
    // 제목은 사용자 입력이므로 반드시 escape — uiConfirm은 innerHTML로 넣는다(§3.1). <br>은 정적부라 유지
    uiConfirm({ ok: '완료', msg: `"${escHtml(title)}"<br>이 민원을 완료 처리할까요?` }, async () => {
        try {
            await commitComplaintStatus(id, {     // records 상태도 같은 batch 로 따라간다(2-20)
                status: '완료',
                updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            });
            uiToast('완료 처리했습니다.');
            // 목록 갱신은 complaints onSnapshot 구독이 자동 처리한다
        } catch (e) {
            console.error('민원 완료 처리 오류:', e);
            uiToast('처리에 실패했어요. 잠시 후 다시 시도해주세요.', 'error');
        }
    });
}

// ── 알림 피드 ────────────────────────────────────
export function initTodayListeners() {
    // ★재구독마다 리셋한다. 로그아웃->재로그인이면 여기로 다시 오는데 표식이 남아 있으면
    //   첫 렌더가 곧바로 '오늘은 챙길 일이 없어요' 를 주장한다(§4.4 의 재구독 함정과 같은 종류).
    state.todayFeedState = {};
    state.todayFeedAt = Date.now();
    clearTimeout(feedSlowTimer);
    feedSlowTimer = setTimeout(renderTodayFeed, FEED_SLOW_MS);  // 문구만 바꾸러 한 번 더 그린다

    setSubscription('todayComplaints', aptCol('complaints').onSnapshot(snap => {   // 상한 없음 — 최근 N건만 읽으면 그 뒤의 미결이 사라진다(QA 12-01 §9 · approvals.js 주석)
        const items = [];
        snap.forEach(doc => {
            const c = doc.data();
            if (c.status !== '완료') items.push({
                id: doc.id,
                title: c.title || (c.content || '').substring(0, 40),
                content: c.content || '',
                subjectMain: c.subjectMain || '',
                memo: c.memo || '',
                date: c.date || '',
                status: c.status || '신규',
                createdAt: c.createdAt,
            });
        });
        items.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
        state.todayComplaints = items;
        feedOk('complaints');
        renderTodayFeed();
    }, err => feedFail('complaints', err)));

    setSubscription('todaySafety', aptCol('legalCheckups').orderBy('date', 'asc').onSnapshot(snap => {   // 상한 없음 — 최근 N건만 읽으면 그 뒤의 미결이 사라진다(QA 12-01 §9 · approvals.js 주석)
        const items = [];
        state.calendarSafety = [];
        snap.forEach(doc => {
            const s = doc.data();
            const item = { id: doc.id, name: s.name || '점검', date: s.date || '', completed: s.completed === true };
            state.calendarSafety.push(item);
            if (s.completed !== true) items.push(item);
        });
        state.todaySafety = items;
        feedOk('safety');
        renderTodayFeed();
        // 달력의 '점검 · ○○' 표시 — 달력이 실패해도 오늘 화면은 이미 그렸다(순서가 그 보장이다)
        try { renderCalendar(); } catch (e) { console.error('calendar safety render', e); }
    }, err => feedFail('safety', err)));

    // 오늘 잡혀 있는 일정(캘린더) — 법정 점검과 성격이 다르다. 점검은 '법으로 정해진 것',
    // 일정은 '내가 잡아 둔 것'이라 둘 다 봐야 하루가 보인다. 오늘 날짜만 읽는다.
    setSubscription('todayEvents', aptCol('events').where('date', '==', getTodayStr()).onSnapshot(snap => {
        const items = [];
        snap.forEach(doc => { const t = String(doc.data().text || '').trim(); if (t) items.push({ id: doc.id, text: t }); });
        state.todayEvents = items;
        feedOk('events');
        renderTodayFeed();
    }, err => feedFail('events', err)));

    // ── P0-6 · 정리 안 된 기록 ────────────────────────────────────────
    // aiStatus 가 pending/failed 이거나 kind 가 null 인 기록. 두 조건을 한 쿼리로 묶을 수
    // 없어(compat SDK 는 OR 이 없다) 둘로 나눠 읽고 ID 로 합친다.
    // ★kind == null 쪽을 빼면 안 된다 — 그 기록은 일지에도 민원에도 안 걸려
    //   '분류 보류'가 조용한 유실이 된다(v0.3 ②의 전제).
    const q = unsortedQueries();
    const unsortedParts = { byStatus: [], byKind: [] };
    const mergeUnsorted = () => {
        const seen = new Map();
        for (const r of [...unsortedParts.byStatus, ...unsortedParts.byKind]) {
            if (r.deletedAt || r.supersededAt) continue;   // 버렸거나 이미 분류돼 닫힌 것
            seen.set(r.id, r);
        }
        state.todayUnsorted = [...seen.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
        renderTodayFeed();
        classifyKakaoInbox();   // '오늘'에 들어와 첫 스냅샷을 기다리던 중이면 지금 정리한다
    };
    for (const key of ['byStatus', 'byKind']) {
        setSubscription(`todayUnsorted_${key}`, q[key].onSnapshot(snap => {
            unsortedParts[key] = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            // ★두 쿼리를 합쳐야 한 답이 된다 — 하나만 온 건 부분 답이라 '없음' 의 근거가 못 된다
            feedOk('unsorted_' + key);
            mergeUnsorted();
        }, err => feedFail('unsorted_' + key, err)));
    }

    setSubscription('todayApprovals', aptCol('approvals').onSnapshot(snap => {   // 상한 없음(approvals.js 주석)
        let n = 0;
        const list = [];
        snap.forEach(doc => {
            const a = doc.data();
            if ((a.status || '대기') === '대기' && a.status !== '임시저장') n++;
            if (a.status !== '임시저장' && a.status !== '완료' && a.status !== '반려') {
                const st = approvalStatus(a, 'manager');
                if (!st.done) list.push({ id: doc.id, ...a, _statusText: st.statusText });
            }
        });
        list.sort((a, b) => (b.timestamp?.seconds || b.timestamp || 0) - (a.timestamp?.seconds || a.timestamp || 0));
        state.todayApprovals = list;
        state.todayApprovalCount = n;
        feedOk('approvals');
        renderTodayFeed();
    }, err => feedFail('approvals', err)));
}

export function renderTodayFeed() {
    const feed = document.getElementById('todayFeed');
    if (!feed) return;
    const openGroups = new Set([...feed.querySelectorAll('details[data-feed-group][open]')].map(el => el.dataset.feedGroup));
    const focusedGroup = feed.contains(document.activeElement) && document.activeElement?.matches('summary') ? document.activeElement.parentElement.dataset.feedGroup : null;

    // 섹션 → 목록 → 상태. 예전엔 흰 패널 안에 흰 카드가 최대 10장이었다(카드 안의 카드).
    // 무엇이 급한지는 상자 테두리가 아니라 점 색과 오른쪽 상태 글자가 말한다. (디자인 검토 19·25번)
    const secs = [];
    const groups = { overdue: [], today: [], upcoming: [], reference: [] };
    const inboxNotice = renderInboxNotice();
    // 처리할 본사 알림이 있으면 '오늘 처리·확인할 일', 없으면 지난 알림으로 가는 길만 '참고할 기록'에.
    //   본사가 없는 현장은 renderInboxNotice 가 빈 값이라 아무것도 안 붙는다.
    if (inboxNotice) { secs.push(inboxNotice); groups[pendingInbox().length ? 'today' : 'reference'].push(inboxNotice); }
    // 날짜 표기는 앱 전체가 공용 dateKo 하나를 쓴다(2026-08-22 합의) — 예전엔 여기만 '8/19'로
    //   줄였는데, 화면마다 8/19 · 8.19 · 2026-08-19 로 갈려 같은 날짜가 세 얼굴이었다.
    //   좁은 칸에서 두 글자 손해를 보더라도 읽고 바로 아는 쪽을 택한다.
    const md = dateKo;
    // ref=참고 묶음(지금 할 일이 아님) — 배경 톤을 달리해 '할 일'과 성격을 가른다
    const sec = (key, label, n, rows, more, ref, extra, group) => { const markup = html`<div class="tdy-sec${ref ? ' ref' : ''}${extra ? ' ' + extra : ''}" data-k="${key}">
            <div class="tdy-sec-hd">
                <span>${label}</span>${n ? html`<span class="tdy-sec-n">${n}건</span>` : ''}
            </div>
            ${rows}${more || ''}
        </div>`; groups[group || (ref ? 'reference' : 'today')].push(markup); return markup; };
    // 소장 데스크톱 그룹웨어식(ui-v2)은 묶음 없이 한 표로(시안 '먼저 확인할 일') — 예정된 점검도 접지 않는다
    // ponytail: 창 폭이 901px 을 넘나들면 다음 그리기 때 바뀐다(구독이 자주 다시 그려 실사용엔 충분). 즉시가 필요하면 matchMedia change 에 renderTodayFeed 를 건다
    // 한 표에선 묶음마다 2줄로 자르지 않고 5줄까지 — 넘치면 '나머지 N건' 길은 그대로 남는다
    const flat = document.body.classList.contains('ui-v2') && matchMedia('(min-width: 901px)').matches;
    const LIM = flat ? 5 : 2;
    const GO = html.raw('<span class="tdy-r-go">›</span>');
    // ★잘라낸 나머지는 반드시 길을 남긴다. 섹션 제목의 건수와 보이는 줄 수가 어긋나면
    //   "4건이라더니 2줄뿐"인 화면이 된다 — 소장은 나머지가 어디 갔는지 알 수 없다.
    const moreLink = (total, shown, tab) => total > shown
        ? html`<button type="button" class="tdy-more" data-action="changeTab" data-tab="${tab}">나머지 ${total - shown}건 더 보기 ›</button>`
        : '';


    // ★맨 위 · 정리 안 된 기록 (P0-6)
    //   AI 가 실패했거나 분류가 안 끝난 원문이다. 여기 안 띄우면 어느 목록에도 안 걸려
    //   소장은 "적었는데 없다"로 겪는다 — 오늘 적기의 무중단 강등이 지켜 낸 원문을
    //   화면이 다시 흘려 보내는 셈이다. 그래서 일정·민원보다 위다.
    // ★지금 초안으로 열려 있는 입력(todayPendingRecIds)은 뺀다 — 같은 화면에 '저장'과 '일지로'가 같이 있으면
    //   둘 다 눌러 두 벌이 된다. 카톡 기록은 '오늘'을 열자마자 초안이 되므로(classifyKakaoInbox) 특히 그렇다.
    const openIds = new Set(state.todayPendingRecIds);
    const unsorted = (state.todayUnsorted || []).filter(r => !openIds.has(r.id));
    if (unsorted.length) {
        const rows = unsorted.slice(0, 3).map(r => {
            const why = r.aiStatus === 'failed' ? '정리 실패'
                : r.aiStatus !== 'pending' ? '분류 안 됨'
                : r.source === 'kakao' ? '카톡 · 정리 전' : '정리 중단';
            return html`<div class="tdy-r tdy-r-act">
                <span class="tdy-r-body">
                    <span class="tdy-r-t">${r.text}</span>
                    <span class="tdy-r-sub">${r.date ? md(r.date) : ''} · ${why}</span>
                </span>
                <button type="button" class="tdy-r-done" data-action="keepUnsortedRecord" data-id="${r.id}">일지로</button>
                <button type="button" class="tdy-r-drop" data-action="dropUnsortedRecord" data-id="${r.id}">지우기</button>
            </div>`;
        });
        // tdy-sec-raw = 원문 줄이라 두 줄 자르기를 푼다(styles.css)
        secs.push(sec('일지', '정리 안 된 기록', unsorted.length, rows, '', false, 'tdy-sec-raw'));
    }

    // 0) 오늘 잡힌 일정 — 오늘 하루가 어떻게 생겼는지가 맨 위에 와야 한다
    if ((state.todayEvents || []).length) {
        const rows = state.todayEvents.slice(0, LIM).map(e => {
            return html`<button type="button" class="tdy-r" data-action="changeTab" data-tab="tab1">
                <span class="tdy-r-t">${e.text}</span>${GO}
            </button>`;
        });
        secs.push(sec('일정', '오늘 일정', state.todayEvents.length, rows,
                      moreLink(state.todayEvents.length, LIM, 'tab1')));
    }

    // 1) 미해결 민원 (최근 3건)
    // ★'완료'를 버튼으로 내놓는다. 예전엔 줄 전체가 버튼이고 안내는 섹션 제목에 한 번뿐이라,
    //   ① 누를 수 있다는 걸 모르고 ② 알더라도 제목을 읽으려다 잘못 눌러 완료돼 버릴 수 있었다.
    //   민원 완료는 되돌리기가 비싼 상태 변경이라 "명시적으로 누른 것"이어야 한다.
    if (state.todayComplaints.length) {
        const rows = state.todayComplaints.slice(0, LIM).map(c => {
            return html`<div class="tdy-r tdy-r-act">
                <span class="tdy-r-body">
                    <span class="tdy-r-t">${c.title}</span>
                    <span class="tdy-r-sub">${c.date ? md(c.date) + ' 접수' : '접수일 미지정'}</span>
                </span>
                <button type="button" class="tdy-r-done" data-action="resolveTodayComplaint" data-id="${c.id}" data-title="${c.title}">완료</button>
            </div>`;
        });
        const more = moreLink(state.todayComplaints.length, LIM, 'tab2');
        secs.push(sec('민원', '진행 중 민원', state.todayComplaints.length, rows, more));
    }

    // 2) 법정 점검 — 기한 지남/오늘/예정을 각각 표시하고 전체 목록으로 연결한다.
    const overdue = state.todaySafety.filter(s => diffFromToday(s.date) < 0);
    const todayChecks = state.todaySafety.filter(s => diffFromToday(s.date) === 0);
    const upcomingAll = state.todaySafety.filter(s => diffFromToday(s.date) > 0);
    for (const [group, items] of [['overdue', overdue], ['today', todayChecks], ['upcoming', upcomingAll]]) {
        const safetyRows = items.slice(0, LIM).map(s => {
            const diff = diffFromToday(s.date);
            return html`<button type="button" class="tdy-r" data-action="workflowAction" data-op="evidence" data-id="${s.id}"><span class="tdy-r-body"><span class="tdy-r-t">${s.name}</span><span class="tdy-r-sub"><span class="tdy-pre">기한 </span>${md(s.date)}</span></span><span class="tdy-r-m ${diff <= 7 ? 'urgent' : ''}">${diff < 0 ? '기한 지남' : diff === 0 ? '오늘 마감' : 'D-' + diff}</span>${GO}</button>`;
        });
        if (safetyRows.length) secs.push(sec('점검', '법정 점검', items.length, safetyRows, moreLink(items.length, safetyRows.length, 'tabSafety'), false, '', group));
    }

    // 3) 결재 대기
    if (state.todayApprovalCount > 0) {
        // 2-30: 소장은 결재하는 쪽이 아니라 올린 쪽이다 — '관리단이 아직 결재 안 한 문서'라고 말한다
        secs.push(sec('결재', '관리단 결재 기다리는 문서', 0, html`<button type="button" class="tdy-r" data-action="changeTab" data-tab="tab6">
            <span class="tdy-r-t">문서 ${state.todayApprovalCount}건</span>
            <span class="tdy-r-m">결재함</span>${GO}
        </button>`));
    }

    // 4) 몇 달째 반복되는 건 — 모아보기까지 안 들어가도 눈앞에 오게(관리단 보고·공사 근거).
    //    worklog.refreshRepeatHints가 state에 채운다(순환 import 회피). 오늘 처리할 일이 아니라
    //    참고 자료라 상단 'N건' 배지에는 넣지 않는다 — 매일 같은 게 떠서 배지가 무의미해진다.
    const HINT_AXIS = { ho: '같은 호실', part: '같은 부위', vendor: '같은 업체' };
    const hintRows = (state.repeatHints || []).slice(0, 1).map(h => html`<button type="button" class="tdy-r tdy-r-tap" data-action="openRepeatTimeline" data-q="${h.key}">
            <span class="tdy-r-t">${h.kind === 'vendor' && !h.key.endsWith('업체') ? h.key + ' 업체' : h.key}</span>
            <span class="tdy-r-m">${HINT_AXIS[h.kind] || ''} · ${h.months}개월간 ${h.hits}건</span>${GO}
        </button>`);
    // 안내 문구는 '진행 중 민원'에만 남긴다 — 거기만 누르는 순간 상태가 바뀌어서(완료 처리)
    // 모르고 누르면 곤란하다. 나머지 줄은 눌러도 그 화면으로 넘어가는 게 전부라,
    // 줄마다 안내를 달면 회색 글자만 늘어난다(실사용 지적).
    if (hintRows.length) secs.push(sec('반복', '몇 달째 반복', 0, hintRows, '', true));

    // 5) 어제 일지 (모아보기에서 지난 달을 보고 있어도 이번 달 캐시 currentMonthLogs 를 우선 본다)
    const yesterday = shiftDateStr(getTodayStr(), -1);
    const yMonth = yesterday.slice(0, 7);
    const recentLogs = (Array.isArray(state.currentMonthLogs) && state.currentMonthLogsMonth === yMonth)
        ? state.currentMonthLogs
        : (!state.logsMonth || state.logsMonth === yMonth ? (state.logsData || []) : []);
    const ylog = recentLogs.find(l => l.date === yesterday && (l.content || '').trim());
    // ★어제 일지가 '있다'는 건 오늘 할 일이 아니다 — 채워져 있으면 줄 자체를 내지 않는다.
    //   오른쪽은 참고 패널이라, 처리할 게 없는 줄이 자리를 먹으면 기록이 밀린다(2026-08-22).
    // 데스크톱 그룹웨어식(flat)에선 뺀다 — 할 일이 아닌 안내 줄이다(12-10 사용자 "이거 빼주삼"). 휴대폰은 그대로.
    if (!flat && !ylog && recentLogs.length) {
        // ponytail: logsData는 worklog의 월 범위 구독이 채운다. 아직 비었으면(로그인 직후·매월 1일)
        //   '비어 있어요'가 오탐이라 줄 자체를 생략. 정확히 하려면 어제 날짜 단건 get 추가.
        secs.push(sec('일지', '어제 일지', 0, html`<div class="tdy-r quiet">
            <span class="tdy-r-t">아직 비어 있어요</span>
            <span class="tdy-r-m">"어제 …"라고 적으면 채워져요</span>
        </div>`, '', true));
    }

    if (!secs.length) {
        // ★'없다' 고 말할 권한은 여섯 소스가 전부 성공적으로 도착한 뒤에만 생긴다.
        //   실패가 하나라도 있으면 남은 게 다 와도 '없음' 이 아니다 — 못 본 것이지 없는 게 아니다.
        //   시간(FEED_SLOW_MS)은 문구만 바꾼다. 기다리다 지쳐 '없음' 으로 넘어가면 처음 버그로 되돌아간다.
        const st = state.todayFeedState || {};
        const failed = FEED_SRC.filter(k => st[k] === 'fail').length;
        const arrived = FEED_SRC.filter(k => st[k] === 'ok').length;
        const slow = Date.now() - (state.todayFeedAt || Date.now()) >= FEED_SLOW_MS;
        const [t, m] = failed ? ['일부 정보를 불러오지 못했어요', '새로고침하면 다시 불러와요']
            : arrived === FEED_SRC.length ? ['오늘은 챙길 일이 없어요', '']
            : slow ? ['연결이 느려요 · 계속 불러오는 중', '']
            : ['오늘 업무를 불러오는 중…', ''];
        secs.push(html`<div class="tdy-r quiet"><span class="tdy-r-t">${t}</span>${m ? html`<span class="tdy-r-m">${m}</span>` : ''}</div>`);
    }
    const groupLabels = { overdue: '기한이 지난 일', today: '오늘 확인할 일', upcoming: '예정된 일', reference: '참고할 기록' };
    const grouped = Object.entries(groups).filter(([, rows]) => rows.length);
    // 데스크톱 한 표(flat)도 머리 'N건'에 안 세는 예정·참고 줄은 작은 제목 아래로 뺀다 — 예전엔 '6건' 아래 11줄이 섞여 나왔다(12-10 점검)
    const later = [...groups.upcoming, ...groups.reference];
    const flatRows = () => html`${secs.filter(s => !later.includes(s))}${['upcoming', 'reference'].map(g => groups[g].length ? html`<h3 class="tdy-flat-sub">${groupLabels[g]}</h3>${groups[g]}` : '')}`;
    feed.innerHTML = flat ? flatRows() : grouped.length ? html`${grouped.map(([group, rows]) => group === 'upcoming' || group === 'reference'
        ? html`<details class="wf-feed-group wf-${group}" data-feed-group="${group}" ${openGroups.has(group) ? html.raw('open') : ''}><summary>${groupLabels[group]}</summary>${rows}</details>`
        : html`<section class="wf-feed-group wf-${group}"><h3>${groupLabels[group]}</h3>${rows}</section>`)}` : html`${secs}`;
    if (focusedGroup) feed.querySelector(`details[data-feed-group="${CSS.escape(focusedGroup)}"] > summary`)?.focus({ preventScroll: true });
    const failedSources = FEED_SRC.filter(k => state.todayFeedState?.[k] === 'fail');
    if (grouped.length && failedSources.length) feed.insertAdjacentHTML('beforeend', html`<p class="wf-error">일부 업무를 불러오지 못했어요. 표시된 목록은 확인된 범위입니다.</p>`);

    // 머리 건수 = 펼쳐 보이는 '기한이 지난 일'·'오늘 확인할 일' 칸 숫자의 합(10-19 UX 점검). 예전엔 보이는 줄 수만 세어
    //   '7건' 바로 아래에 '오늘 일정 4건 · 민원 2건 · 문서 2건'이 나왔다 — 합이 안 맞는 숫자는 믿지 않는다.
    //   접혀 있는 '예정된 일'·'참고할 기록'은 세지 않는다(오늘 챙길 일이 아니다).
    const count = pendingInbox().length + unsorted.length + (state.todayEvents || []).length + state.todayComplaints.length
        + overdue.length + todayChecks.length + (state.todayApprovalCount > 0 ? state.todayApprovalCount : 0);
    const evExcluded = isPhone() && document.body.classList.contains('ui-v2') ? (state.todayEvents || []).length : 0;
    const mobileTotal = Math.max(0, count - evExcluded);
    const cnt = document.getElementById('todayFeedCount');
    if (cnt) cnt.textContent = count > 0 ? `${count}건` : '';
    const mobileCount = document.getElementById('tdmFeedCount');
    if (mobileCount) mobileCount.textContent = mobileTotal > 0 ? `${mobileTotal}건` : '';
    const dot = document.getElementById('todayNoticeDot');
    if (dot) dot.style.display = count > 0 ? '' : 'none';
    renderTodayChips(examplesOff()); // 민원·점검·일지 구독이 늦게 도착해도 칩이 상황을 반영하도록
    renderTodayKpis();
    syncMobileHeroHeader();
}

// 데스크톱 그룹웨어식(ui-v2) 숫자 네 칸 — 오늘 일정·진행 중 민원·결재 대기·다음 법정 점검. 보이기는 CSS 가 정한다(.v2-kpis).
//   피드와 같은 state 를 읽는다 — 숫자가 아래 목록과 어긋나면 안 믿는다. 못 읽은 칸은 '—'(0 이라고 단정하지 않는다)
function renderTodayKpis() {
    const box = document.getElementById('todayKpis');
    if (!box) return;
    const ok = k => state.todayFeedState?.[k] === 'ok';
    const ev = state.todayEvents || [], cp = state.todayComplaints || [];
    const next = (state.todaySafety || []).filter(s => s.date).sort((a, b) => a.date.localeCompare(b.date))[0];
    const d = next ? diffFromToday(next.date) : null;
    const kpi = (tab, l, v, unit, f, pri) => html`<button type="button" class="v2-kpi" data-action="changeTab" data-tab="${tab}"><span class="l">${l}</span><span class="v${pri ? ' p' : ''}">${v}${unit ? html`<small>${unit}</small>` : ''}</span><span class="f">${f}</span></button>`;
    box.innerHTML = html`${kpi('tab1', '오늘 일정', ok('events') ? ev.length : '—', ok('events') ? '건' : '', ev[0] ? '다음 · ' + ev[0].text : '오늘 잡힌 일정 없음', ev.length > 0)}
        ${kpi('tab2', '진행 중 민원', ok('complaints') ? cp.length : '—', ok('complaints') ? '건' : '', '오늘 접수 ' + cp.filter(c => c.date === getTodayStr()).length)}
        ${kpi('tab6', '결재 대기', ok('approvals') ? state.todayApprovalCount : '—', ok('approvals') ? '건' : '', '결재함에서 보기')}
        ${kpi('tabSafety', '다음 법정 점검', !ok('safety') ? '—' : !next ? '없음' : d < 0 ? '기한 지남' : d === 0 ? '오늘' : 'D-' + d, '', next ? next.name + ' · ' + dateKo(next.date) : '등록된 점검 없음')}`;
}

// ── 탭/진입 ──────────────────────────────────────
export function setTodayTab(el) {
    const pane = document.getElementById('tabToday');
    if (!pane) return;
    pane.dataset.ttab = el.dataset.ttab === 'notice' ? 'notice' : 'record';
    document.querySelectorAll('#tabToday .today-seg button').forEach(b =>
        b.classList.toggle('on', b.dataset.ttab === pane.dataset.ttab));
}

// 승강기 정기검사 만료일을 legalCheckups에 채워 넣는다(functions/elevator.js).
// 서버가 3일 간격으로 스스로 걸러내므로 클라는 탭 들어올 때 그냥 부르면 된다.
// 실패해도 조용히 넘어간다 — 이건 '있으면 좋은' 자동 채움이지 화면이 죽을 이유가 아니다(§4.11).
// 갱신되면 onSnapshot 구독이 알아서 알림 카드를 다시 그린다.
let elevatorSyncTried = false;
async function syncElevatorCheckups() {
    if (elevatorSyncTried) return;
    elevatorSyncTried = true;
    try {
        const user = auth.currentUser;
        if (!user) return;
        const token = await withTimeout(user.getIdToken(), 10000, '로그인 확인 지연');
        await fetchWithTimeout('https://us-central1-buildingdaily-app.cloudfunctions.net/syncElevatorCheckups', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        }, 63000); // 서버 timeoutSeconds(60)보다 크게 — api/gemini.js와 같은 이유
    } catch (e) {
        console.error('승강기 검사일 동기화 건너뜀:', e);
    }
}

// ★오늘 이미 저장된 기록을 스레드로 되살린다.
//   state.todayMsgs 는 세션 메모리라, 아침에 세 건 적고 점심에 새로고침하면 기록은 남아 있는데
//   화면만 텅 비었다. 소장 눈에는 "적은 게 사라졌다"로 보이고, 하루 대부분을 큰 빈 상자만
//   보게 된다. 채팅이라 아래에서 위로 쌓이는데, 되살릴 게 없으면 영원히 안 쌓인다.
//   ★앵커를 같이 만든다 — 그래야 되살린 줄에서도 '고치기·지우기'가 그대로 동작한다
//     원본 일지 ID를 함께 보관해야 같은 날짜의 다른 일지와 섞이지 않는다.
//   ponytail: 오늘 것만 읽는다(일지 1문서 + 그날 민원). 과거는 '모아보기'가 할 일이다.
let restoreInFlight = false;
async function restoreTodayThread() {
    if (restoreInFlight || state.todayMsgs.length || state.todayDrafts.length) return;   // 이미 대화가 있거나 복원 중이면 건드리지 않는다
    restoreInFlight = true;
    try {
        const date = getTodayStr();
        const [logSnap, compSnap, recs] = await Promise.all([
            aptCol('workLogs').where('date', '==', date).limit(1).get(),
            aptCol('complaints').where('date', '==', date).get(),
            // 원문 말풍선용(12-10). ★덤이다 — 못 읽으면 예전처럼 정리된 줄만 되살린다
            withTimeout(aptCol('records').where('date', '==', date).get(), 8000, '오늘 원문 불러오기 지연')
                .then(snap => snap.docs.map(d => ({ id: d.id, ...d.data() })))
                .catch(e => { console.warn('오늘 원문 말풍선 건너뜀:', e.message); return []; }),
        ]);
        if (state.todayMsgs.length || state.todayDrafts.length) return;   // 기다리는 동안 새 입력이 왔으면 끼어들지 않는다
        const anchors = [];
        if (!logSnap.empty) {
            const meta = logSnap.docs[0].data().meta;
            const byLine = new Map((Array.isArray(meta) ? meta : []).map(m => [m && m.line, m || {}]));
            for (const line of String(logSnap.docs[0].data().content || '').split('\n').map(s => s.trim()).filter(Boolean)) {
                const m = byLine.get(line) || {};
                anchors.push(mkAnchor({ kind: '일지', logId: logSnap.docs[0].id, logDate: date, line, category: lineFacility(m.cat || '', `${line} ${m.loc || ''}`), date, at: m.at || '' }));
            }
        }
        compSnap.forEach(doc => {
            const c = doc.data();
            const ts = c.createdAt && typeof c.createdAt.toDate === 'function' ? c.createdAt.toDate() : null;
            const cLine = c.content || c.title || '';
            anchors.push(mkAnchor({ kind: '민원', id: doc.id, line: cLine,
                                 category: lineFacility(c.category || '', `${cLine} ${c.subjectMain || ''}`), date, status: c.status || '처리중', at: ts ? timeLabel(ts) : '' }));
        });
        if (!anchors.length) return;
        // ★원문 말풍선도 되살린다(12-10 사용자 "카톡 같은 메신저"). 적은 직후엔 '내 말 → 정리 결과'로 보이다가
        //   다시 열면 정리 결과만 남아 대화가 반쪽이었다.
        //   원문 = '원본 즉시 저장' 기록(kind null · inputId 가 자기 ID)의 text — 분류 전이라 친 그대로다(records.js).
        //   정리된 줄은 같은 inputId 를 단 records 로 짝짓는다: 민원은 legacyRef, 일지는 줄 글자.
        //   ★짝이 없는 줄(P0-4 이전 옛 기록·손으로 고친 줄·업무 기록 탭에서 적은 줄)은 예전처럼 맨 위 한 묶음으로 —
        //     원문을 추측해 붙이지 않는다. 그래서 records 가 비면 화면은 예전과 똑같다.
        // ponytail: 같은 글자의 일지 줄이 둘이면 먼저 온 짝부터 쓴다 — 순서가 바뀌어도 둘 다 같은 줄이라 보이는 건 같다.
        const ts = (r) => (r.createdAt && typeof r.createdAt.toDate === 'function' ? r.createdAt.toDate() : null);
        const inputs = new Map(recs.filter(r => r.kind == null && r.inputId === r.id && r.text && !r.deletedAt).map(r => [r.id, r]));
        const kids = recs.filter(r => r.kind && inputs.has(r.inputId) && !r.deletedAt && !r.supersededAt);
        const groups = new Map(), loose = [];
        for (const a of anchors) {
            const i = kids.findIndex(r => r.kind === a.kind
                && (a.kind === '민원' ? r.legacyRef === `complaints/${a.id}` : normLine(r.text) === normLine(a.line)));
            if (i < 0) { loose.push(a.k); continue; }
            const [r] = kids.splice(i, 1);
            if (!groups.has(r.inputId)) groups.set(r.inputId, []);
            groups.get(r.inputId).push(a.k);
        }
        if (loose.length) state.todayMsgs.push({ role: 'saved', head: '오늘 적어 두신 것이에요.', keys: loose, restored: true });
        [...groups.keys()].map(id => inputs.get(id)).sort((x, y) => (ts(x) || 0) - (ts(y) || 0)).forEach(r => {
            const t = ts(r);
            state.todayMsgs.push({ role: 'user', content: r.text, t: t ? timeLabel(t) : '' });
            state.todayMsgs.push({ role: 'saved', head: '', keys: groups.get(r.id), restored: true });
        });
        renderThread();
    } finally {
        restoreInFlight = false;
    }
}

export function onTodayTabEnter() {
    restoreMobileDraft();
    loadHqInbox(renderTodayFeed);
    // AI 함수 예열 — 소장이 글을 다 칠 때쯤엔 컨테이너가 살아 있게. 기다리지 않는다.
    // (Gen2 는 유휴 뒤 첫 호출에서 컨테이너를 새로 띄우느라 수십 초가 든다 — 2026-08-26 신고)
    warmGemini();
    const hd = document.getElementById('todayHdDate');
    if (hd) hd.textContent = dayTitle();
    // 휴대폰: 다녀오면 '저장 완료'·빈 '분류 확인'에 머물지 않고 홈으로(초안이나 진행 중인 일이 있으면 그대로 둔다)
    if (mScreen === 'done' || (mScreen === 'review' && !state.todayDrafts.length && !state.todayInspection && !state.todayBusy)) mScreen = 'home';
    renderTodayFeed();
    renderThread();
    restoreTodayThread().catch(e => console.error('오늘 기록 불러오기 실패:', e));
    syncElevatorCheckups();
    refreshSiteSummary().catch(() => {}); // 본사 관제뷰 캐시 — '오늘' 탭 진입할 때마다 최신화
    kakaoWanted = true;      // 카톡으로 받아 둔 기록 — 들어올 때마다 한 번(classifyKakaoInbox 주석)
    classifyKakaoInbox();
}

// ══════════════════════════════════════════════════════════════════════
// 휴대폰 화면(≤640px) — 홈 → 적기 → 분류 확인 → 저장 완료 (시안 5a~5c · 2026-10-02)
// ══════════════════════════════════════════════════════════════════════
// ★저장·추출·자동 확정은 하나도 새로 만들지 않는다. 위의 state 와 함수(sendTodayMsg · saveTodayDraft ·
//   fixTodayDraft · 저장한 줄 고치기·지우기 …)를 그대로 부르고, 화면만 넷으로 나눈다.
//   데스크톱은 .tdm-* 를 CSS 로 숨기므로 data-mscreen 이 바뀌어도 아무 일이 없다.
// ★화면은 둘이 정한다: 사람이 옮긴 곳(mScreen)과 상태(renderMobile 맨 위) —
//   ①수정 대기(todayPending)면 적기 ②분류 확인 중 저장이 끝나면 완료.
// ★시안에서 뺀 것: 건물 ▾·종(기능 없음) · 하위 분류 칩(실제 분류는 16가지라 칩으로는 화면을 덮는다 —
//   분류는 줄 아래 회색 글자로만 보여 준다) · 질문 답 칸(답을 본문 끝에 붙이는 건 새 규칙이라 내용 칸을
//   고치게 둔다 — 데스크톱과 같다).
const isPhone = () => window.matchMedia('(max-width: 640px)').matches;

export function readMobileTodayDraft() {
    return isPhone() ? mDeviceDraft : null;
}

function rememberMobileInput(input) {
    if (!isPhone() || state.todayPending || input.readOnly || !auth.currentUser?.uid || !APT_ID || state.currentUserRole !== 'manager') return;
    if (!input.value.trim()) {
        if (mDeviceDraft) finishMobileDraft(mDeviceSnapshot);
        return;
    }
    mDeviceDraft = {
        id: mDeviceDraft?.id || aptCol('records').doc().id,
        text: input.value,
        voice: document.getElementById('tabToday')?.dataset.mvoice === 'review',
        attempt: mDeviceDraft?.attempt,
    };
    mDeviceSnapshot = autoSaveToLocalStorage('today') || mDeviceSnapshot;
}

function restoreMobileDraft() {
    const input = document.getElementById('todayInput');
    if (!isPhone() || !input || input.value || mDeviceDraft || state.todayBusy || state.todayPending || state.todayDrafts.length) return;
    const saved = readLocalStorageDraft('today');
    if (typeof saved?.data.text !== 'string' || !saved.data.text.trim()) return;
    const a = saved.data.attempt;
    const id = typeof saved.data.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(saved.data.id) ? saved.data.id : undefined;
    const attempt = id && a?.id === id && /^\d{4}-\d{2}-\d{2}$/.test(a.date) && typeof a.text === 'string' ? a : undefined;
    mDeviceDraft = { id, text: saved.data.text, voice: saved.data.voice === true, attempt };
    mDeviceSnapshot = saved;
    input.value = mDeviceDraft.text;
    renderMobileVoice(mDeviceDraft.voice ? 'review' : '');
    autoGrow();
    rememberDraftForm('today');
    const hint = document.getElementById('tdmDraftStatus');
    if (hint) { hint.textContent = '이 기기에 임시저장됨'; hint.style.display = ''; }
}

function beginMobileDraftAttempt(input, text) {
    const uid = auth.currentUser?.uid;
    if ((!isPhone() && !mDeviceDraft?.attempt) || !uid || !APT_ID || state.currentUserRole !== 'manager') return null;
    const previous = mDeviceDraft?.attempt;
    const attempt = previous || { id: mDeviceDraft?.id || aptCol('records').doc().id, date: getTodayStr(), text };
    mDeviceDraft = { id: attempt.id, text: input.value, voice: document.getElementById('tabToday')?.dataset.mvoice === 'review', attempt };
    const snapshot = autoSaveToLocalStorage('today', true);
    if (!snapshot && !previous) {
        mDeviceDraft = null;
        mDeviceSnapshot = null;
        return null;  // 브라우저 기기 저장소가 막혀도 기존 원문 저장은 가능하다.
    }
    mDeviceSnapshot = snapshot || mDeviceSnapshot;
    return { draft: mDeviceDraft, attempt: { ...attempt, retry: !!previous }, snapshot: mDeviceSnapshot, uid, aptId: APT_ID };
}

function finishMobileDraft(snapshot) {
    mDeviceDraft = null;
    mDeviceSnapshot = null;
    if (snapshot) clearLocalStorageDraft('today', snapshot);
}

function resumeMobileDraftAttempt(input, submission, message, alreadyStored) {
    state.todayBusy = false;
    state.todayMsgs = state.todayMsgs.filter(item => item !== message);
    const { draft, attempt, snapshot } = submission;
    if (alreadyStored && draft.text.trim() === attempt.text) {
        finishMobileDraft(snapshot);
        setMScreen('home');
        renderThread();
        uiToast('이미 서버에 남은 글이에요. 오늘 적기의 기록을 확인해 주세요.', 'info', 5000);
        return;
    }
    input.value = draft.text;
    renderMobileVoice(draft.voice ? 'review' : '');
    autoGrow();
    setMScreen('write');
    renderThread();
    if (!alreadyStored) {
        uiToast('원문 저장을 확인하지 못했어요. 글은 남아 있으니 다시 눌러 주세요.', 'info', 5000);
        return;
    }
    uiConfirm({ ok: '새 기록으로 정리', msg: '앞서 보낸 글이 이미 서버에 남아 있어요. 이어 쓴 글을 새 기록으로 정리할까요?' }, () => {
        if (mDeviceDraft?.attempt !== draft.attempt || input.value !== draft.text) return;
        mDeviceDraft.id = undefined;
        mDeviceDraft.attempt = undefined;
        sendTodayMsg();
    });
}
// 일지·민원 줄 앞 아이콘 상자는 뺐다(2026-10-02) — 구분은 묶음 제목('일지 2')·회색 줄 첫 낱말이 말한다
const tdmChev = html.raw('<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>');

function setMScreen(s) {
    mScreen = s;
    if (s === 'review') mFrom = state.todayMsgs.length;
    if (s !== 'review') clearUndo();
    closeTodaySheet();
    // 홈에서 내려가 있던 스크롤이 전체 화면 단계로 따라오지 않게(데스크톱에선 건드리지 않는다)
    if (isPhone()) { const mc = document.querySelector('.main-content'); if (mc) mc.scrollTop = 0; }
    renderMobile();
}
// _sendTodayMsg 가 처리를 시작하는 자리(사진만 · 수정 대기 · 새 입력)에서 부른다 —
// 결과(초안·안내·저장)는 '분류 확인'에 뜬다. 데스크톱은 대화 줄이 그 일을 하므로 그대로 둔다.
function mobileSent() { if (isPhone()) setMScreen('review'); }
function clearUndo() { if (mUndo) clearTimeout(mUndo.timer); mUndo = null; }

let mHeroSlide = 0;
export function setTodayHeroSlide(el) {
    const idx = Number(el?.dataset?.slide);
    mHeroSlide = idx === 1 ? 1 : 0;
    renderMobile();
}
function bindHeroSwipe(pane) {
    const hero = pane.querySelector('.tdm-c-hero');
    if (!hero || hero.dataset.swipeBound) return;
    hero.dataset.swipeBound = '1';
    let startX = null, startY = null;
    hero.addEventListener('touchstart', (e) => { startX = e.touches?.[0]?.clientX ?? null; startY = e.touches?.[0]?.clientY ?? null; }, { passive: true });
    hero.addEventListener('touchend', (e) => {
        if (startX == null) return;
        const dx = (e.changedTouches?.[0]?.clientX ?? startX) - startX;
        const dy = (e.changedTouches?.[0]?.clientY ?? startY) - startY;
        startX = startY = null;
        // 두 번째 장·점 단추는 ui-v2 현장에만 보인다 — 다른 현장에서 넘기면 적기 카드가 사라지고 돌아올 길이 없다
        if (!document.body.classList.contains('ui-v2')) return;
        // 세로 스크롤 중 옆으로 흘러도 넘기지 않는다 — 가로가 세로보다 확실히 클 때만
        if (Math.abs(dx) < 40 || Math.abs(dx) <= Math.abs(dy)) return;
        mHeroSlide = dx < 0 ? 1 : 0;
        renderMobile();
    }, { passive: true });
}

// 홈 1·2페이지 헤더·요약·시트·배지 동기화 (mScreen 상태머신·초안 상태에 영향 없음)
function syncMobileHeroHeader() {
    const pane = document.getElementById('tabToday');
    if (!pane) return;
    pane.dataset.cslide = String(mHeroSlide);
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('tdmSite', (document.getElementById('sbLogoSub')?.textContent || '').trim());
    const day = dayTitle();
    pane.querySelectorAll('[data-tdm-date]').forEach(el => { el.textContent = day; });
    bindHeroSwipe(pane);
    const hero = pane.querySelector('.tdm-c-hero');
    if (hero) {
        hero.dataset.cslide = String(mHeroSlide);
        hero.querySelectorAll('.tdm-c-slide').forEach((s) => { s.hidden = Number(s.dataset.slide) !== mHeroSlide; });
        hero.querySelectorAll('.tdm-c-dot').forEach((d) => {
            const on = Number(d.dataset.slide) === mHeroSlide;
            d.classList.toggle('on', on);
            d.setAttribute('aria-selected', on ? 'true' : 'false');
        });
    }
    const hasHq = !!state.hqLinked;
    const hqPending = hasHq ? pendingInbox() : [];
    const apprList = state.todayApprovals || [];
    const apprCnt = apprList.length || state.todayApprovalCount || 0;
    const safetyOverList = (state.todaySafety || []).filter((s) => diffFromToday(s.date) < 0);
    const hqUrgent = hqPending.filter((m) => m.urgent || (m.preview && m.kind === 'task' && m.due && m.receipts?.[APT_ID]?.status !== 'done' && m.due < getTodayStr())).length;
    const urgentTotal = hqUrgent + safetyOverList.length;
    const urgentEl = document.getElementById('tdmCUrgent');
    if (urgentEl) {
        urgentEl.textContent = urgentTotal > 0 ? String(urgentTotal) : '';
        urgentEl.hidden = urgentTotal <= 0;
    }

    const kickerEl = pane.querySelector('.tdm-c2-kicker');
    if (kickerEl) kickerEl.textContent = hasHq ? '본사 지시 · 결재·점검' : '결재 · 법정점검';
    const c2Parts = [];
    if (hqPending.length) c2Parts.push(`본사 지시 ${hqPending.length}건`);
    if (apprCnt) c2Parts.push(`결재 대기 ${apprCnt}건`);
    const hasAnyCare = c2Parts.length > 0 || safetyOverList.length > 0;
    set('tdmC2Title', c2Parts.length ? c2Parts.join(' · ') : safetyOverList.length ? `기한 지난 점검 ${safetyOverList.length}건` : '챙길 일이 없어요');
    set('tdmC2Sub', hasAnyCare
        ? (safetyOverList.length ? `기한 지난 점검 ${safetyOverList.length}건을 포함해 바로 확인하세요` : '결재·본사 지시 상세로 바로 이동할 수 있어요')
        : '새 지시나 결재가 올라오면 여기에 모여요');
    const c2Btn = document.getElementById('tdmC2SecondaryBtn');
    if (c2Btn) {
        if (hasHq) {
            c2Btn.textContent = '본사 지시';
            c2Btn.dataset.action = 'workflowAction';
            c2Btn.dataset.op = 'messages';
            delete c2Btn.dataset.tab;
        } else {
            c2Btn.textContent = '문서·결재';
            c2Btn.dataset.action = 'changeTab';
            c2Btn.dataset.tab = 'tab6';
            delete c2Btn.dataset.op;
        }
    }

    const typed = (document.getElementById('todayInput')?.value || '').trim();
    const recs = state.todayRecent.filter(a => !a.deleted);
    const isV2Phone = isPhone() && document.body.classList.contains('ui-v2');
    set('tdmStartTitle', isV2Phone ? '오늘 한 일' : (recs.length || typed ? '오늘 한 일 적기' : '아직 오늘 기록이 없어요'));
    set('tdmCHeadline', typed ? '이어서 남겨보세요' : recs.length ? `오늘 ${recs.length}건 남겼어요` : '말로 편하게 남겨보세요');
    const previewEl = document.getElementById('tdmCPreview');
    if (previewEl) {
        const latest = !typed && recs.length ? recs[0].line : '';
        previewEl.textContent = latest;
        previewEl.hidden = !latest;
    }
    set('tdmPillTextLabel', typed && mDeviceSnapshot ? '이어서 쓰기' : '글로 적기');
    const savedTtl = pane.querySelector('.tdm-saved-ttl');
    if (savedTtl) savedTtl.textContent = isV2Phone ? '오늘 남긴 기록' : '오늘 적은 기록';
    renderV3HomeSheets({ hasHq, hqPending, apprList, apprCnt, safetyOverList });
}

function normCompStatus(s) {
    if (s === '완료') return '완료';
    if (s === '처리중' || s === '진행중') return '처리중';
    return '신규';
}
function compStatusLabel(s) {
    return { '신규': '접수', '처리중': '처리 중', '완료': '완료' }[normCompStatus(s)];
}

function renderV3HomeSheets({ hasHq, hqPending, apprList, apprCnt, safetyOverList }) {
    const p1 = document.getElementById('tdmV3P1');
    const p2 = document.getElementById('tdmV3P2');
    if (!p1 || !p2) return;

    const openIds = new Set(state.todayPendingRecIds);
    const unsorted = (state.todayUnsorted || []).filter(r => !openIds.has(r.id));
    const unsortedBlock = unsorted.length ? html`<div class="tdm-v3-block">
        <div class="tdm-v3-head"><h2>정리 안 된 기록 <span class="tdm-v3-cnt">${unsorted.length}</span></h2></div>
        ${unsorted.slice(0, 3).map(r => {
            const why = r.aiStatus === 'failed' ? '정리 실패' : r.aiStatus !== 'pending' ? '분류 안 됨' : r.source === 'kakao' ? '카톡 · 정리 전' : '정리 중단';
            return html`<div class="tdm-v3-unsorted">
                <div class="tdm-v3-txt">
                    <div class="tdm-v3-t">${r.text}</div>
                    <div class="tdm-v3-m">${[r.date ? dateKo(r.date) : '', why].filter(Boolean).join(' · ')}</div>
                </div>
                <button type="button" class="tdm-v3-qbtn blue" data-action="keepUnsortedRecord" data-id="${r.id}">일지로</button>
                <button type="button" class="tdm-v3-qbtn" data-action="dropUnsortedRecord" data-id="${r.id}">지우기</button>
            </div>`;
        })}
    </div><div class="tdm-v3-slab"></div>` : '';

    const comps = state.todayComplaints || [];
    const compBlock = html`<div class="tdm-v3-block">
        <div class="tdm-v3-head">
            <h2>처리 중인 민원${comps.length ? html` <span class="tdm-v3-cnt">${comps.length}</span>` : ''}</h2>
            <button type="button" class="tdm-v3-more" data-action="changeTab" data-tab="tab2">전체 ›</button>
        </div>
        ${comps.length
            ? comps.slice(0, 5).map(c => {
                const sub = [c.subjectMain, c.date ? `${dateKo(c.date)} 접수` : '접수일 미지정', c.memo ? c.memo.slice(0, 24) : compStatusLabel(c.status)].filter(Boolean).join(' · ');
                return html`<button type="button" class="tdm-v3-row" data-action="openComplaintSheet" data-id="${c.id}">
                    <span class="tdm-v3-txt">
                        <span class="tdm-v3-t">${c.title}</span>
                        <span class="tdm-v3-m">${sub}</span>
                    </span>
                    <span class="tdm-v3-go" aria-hidden="true">›</span>
                </button>`;
            })
            : html`<div class="tdm-v3-empty">처리 중인 민원이 없어요</div>`}
    </div>`;
    p1.innerHTML = html`${unsortedBlock}${compBlock}`;

    const hqAll = hasHq ? (hqPending.length ? hqPending : (state.hqInbox || [])) : [];
    const totalCare = apprCnt + hqPending.length + safetyOverList.length;
    if (totalCare === 0 && !hqAll.length) {
        p2.innerHTML = html`<div class="tdm-v3-block"><div class="tdm-v3-empty tdm-v3-zero">지금 챙길 일이 없어요</div></div>`;
        p2.hidden = false;
        return;
    }

    const apprRows = apprList.slice(0, 3).map(a => {
        const isExpense = !!(a.rawData && a.rawData.expTitle) || a.type === 'expense';
        const isNotice = a.type === 'notice' || !!(a.rawData && a.rawData.type === 'notice');
        const kindLabel = isExpense ? '지출품의' : isNotice ? '공고' : '공문 기안';
        const stText = a._statusText || '결재 대기중';
        const amt = Number(a.rawData?.expAmount);
        const hasAmt = Number.isFinite(amt) && amt > 0;
        return html`<button type="button" class="tdm-v3-row" data-action="changeTab" data-tab="tab6">
            <span class="tdm-v3-txt">
                <span class="tdm-v3-kicker">${kindLabel} · ${stText}</span>
                <span class="tdm-v3-t">${a.title || '(제목 없음)'}</span>
                <span class="tdm-v3-m">${a.date ? `기안 ${dateKo(a.date)}` : ''}</span>
            </span>
            ${hasAmt
                ? html`<span class="tdm-v3-amt">${amt.toLocaleString('ko-KR')}원</span>`
                : html`<span class="tdm-v3-qbtn">열기</span>`}
        </button>`;
    });

    const apprBlock = html`<div class="tdm-v3-block">
        <div class="tdm-v3-head">
            <h2>결재 진행 중${apprCnt ? html` <span class="tdm-v3-cnt">${apprCnt}</span>` : ''}</h2>
            <button type="button" class="tdm-v3-more" data-action="changeTab" data-tab="tab6">결재함 ›</button>
        </div>
        ${apprRows.length
            ? apprRows
            : apprCnt > 0
                ? html`<button type="button" class="tdm-v3-row" data-action="changeTab" data-tab="tab6"><span class="tdm-v3-txt"><span class="tdm-v3-t">결재 대기 문서 ${apprCnt}건</span><span class="tdm-v3-m">결재함에서 확인하세요</span></span><span class="tdm-v3-go" aria-hidden="true">›</span></button>`
                : html`<div class="tdm-v3-empty">진행 중인 결재가 없어요</div>`}
    </div>`;

    const hqStatusLabel = (m) => {
        const r = m.receipts?.[APT_ID];
        const isLate = !!(m.preview && m.kind === 'task' && m.due && r && r.status !== 'done' && m.due < getTodayStr());
        const isUrgent = !!(m.urgent || isLate);
        const isUnread = !r?.readAt || (m.kind === 'task' && r?.status !== 'done');
        const dotCls = isUrgent ? 'urgent' : isUnread ? 'active' : 'done';
        const kindTxt = m.kind === 'task' ? '업무지시' : m.kind === 'standard' ? '회사 기준' : '공지';
        const stTxt = isLate ? '기한 지남' : !r?.readAt ? '미확인' : m.kind !== 'task' ? '확인함' : r.status === 'done' ? '완료' : r.status === 'progress' ? '진행중' : '처리 전';
        const meta = [m.due ? `기한 ${dateKo(m.due)}` : (m.createdAt ? dateKo(String(m.createdAt).slice(0, 10)) : '')].filter(Boolean).join(' · ');
        return { dotCls, headTxt: `${kindTxt} · ${stTxt}`, meta, isDone: !isUnread && !isUrgent };
    };

    const hqBlock = hasHq ? html`<div class="tdm-v3-slab"></div><div class="tdm-v3-block">
        <div class="tdm-v3-head">
            <h2>본사 공지·지시${hqPending.length ? html` <span class="tdm-v3-cnt">${hqPending.length}</span>` : ''}</h2>
            <button type="button" class="tdm-v3-more" data-action="workflowAction" data-op="messages">모두 보기 ›</button>
        </div>
        ${hqAll.length
            ? hqAll.slice(0, 3).map(m => {
                const { dotCls, headTxt, meta, isDone } = hqStatusLabel(m);
                return html`<button type="button" class="tdm-v3-row tdm-v3-hq${isDone ? ' is-done' : ''}" data-action="workflowAction" data-op="detail" data-id="${m.id}">
                    <span class="tdm-v3-dot ${dotCls}" aria-hidden="true"></span>
                    <span class="tdm-v3-txt">
                        <span class="tdm-v3-kicker ${dotCls}">${headTxt}</span>
                        <span class="tdm-v3-t">${m.title}</span>
                        ${meta ? html`<span class="tdm-v3-m">${meta}</span>` : ''}
                    </span>
                </button>`;
            })
            : html`<div class="tdm-v3-empty">새 본사 공지·지시가 없어요</div>`}
    </div>` : '';

    const safetyBlock = safetyOverList.length ? html`<div class="tdm-v3-slab"></div><div class="tdm-v3-block">
        <div class="tdm-v3-head">
            <h2>기한 지난 점검 <span class="tdm-v3-cnt urgent">${safetyOverList.length}</span></h2>
            <button type="button" class="tdm-v3-more" data-action="changeTab" data-tab="tabSafety">법정점검 ›</button>
        </div>
        ${safetyOverList.slice(0, 3).map(s => html`<button type="button" class="tdm-v3-row" data-action="workflowAction" data-op="evidence" data-id="${s.id}">
            <span class="tdm-v3-txt">
                <span class="tdm-v3-kicker urgent">기한 지남</span>
                <span class="tdm-v3-t">${s.name}</span>
                <span class="tdm-v3-m">기한 ${dateKo(s.date)}</span>
            </span>
            <span class="tdm-v3-go" aria-hidden="true">›</span>
        </button>`)}
    </div>` : '';

    p2.innerHTML = html`${apprBlock}${hqBlock}${safetyBlock}`;
    p2.hidden = false;
}

function renderMobile() {
    const pane = document.getElementById('tabToday');
    const body = document.getElementById('tdmReviewBody');
    if (!pane || !body) return;   // 이 화면이 없는 곳(검사 하네스)에선 아무것도 안 한다
    if (state.todayPending) mScreen = 'write';
    else if (mScreen === 'review' && !state.todayBusy && !state.todayDrafts.length && !state.todayInspection) {
        const saved = state.todayMsgs.slice(mFrom).filter(m => m.role === 'saved').pop();
        if (saved) {
            const c = saved.counts || {};
            const n = (c.log || 0) + (c.comp || 0);
            mDone = { title: n ? `${n}건 저장했어요` : c.inspection ? '시설물 점검을 저장했어요' : '저장했어요',
                      sub: [c.log && `일지 ${c.log}건`, c.comp && `민원 ${c.comp}건`, c.photo && `사진 ${c.photo}장`].filter(Boolean).join(' · '),
                      keys: saved.keys };
            mScreen = 'done';
        }
    }
    if (isPhone() && mScreen === 'home' && state.todayInspection && inspectionSaveNotice) {
        mScreen = 'review';
        mFrom = state.todayMsgs.length;
    }
    pane.dataset.mscreen = mScreen;
    // 창이 가리키던 것이 사라졌으면(다른 경로로 저장·삭제) 창도 닫는다
    if (mSheet && (mSheet.type === 'draft' ? !state.todayDrafts[mSheet.idx]
        : mSheet.type === 'complaint' ? !(state.todayComplaints || []).some(c => c.id === mSheet.id)
        : !findAnchor(mSheet.k) || findAnchor(mSheet.k).deleted)) closeTodaySheet();

    // ── 홈 ──
    syncMobileHeroHeader();
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    const typed = (document.getElementById('todayInput')?.value || '').trim();
    const resume = document.getElementById('tdmResume');
    if (resume) { resume.textContent = typed; resume.hidden = !typed; }
    const recs = state.todayRecent.filter(a => !a.deleted);
    set('tdmSavedCount', recs.length ? String(recs.length) : '');
    const list = document.getElementById('tdmSavedList');
    if (list) list.innerHTML = recs.length
        ? mobileSavedRows(recs)
        : html`<div class="tdm-empty">아직 적은 기록이 없어요</div>`;

    // ── 적기 — 수정 대기면 무엇을 고치는지 위에 붙인다 ──
    const hint = document.getElementById('tdmWriteHint');
    if (hint) hint.innerHTML = state.todayPending
        ? html`<div class="tdm-pend"><div class="tdm-pend-t">이 기록을 고치는 중이에요</div>
            <div class="tdm-pend-l">${state.todayPending.line}</div>
            <div class="tdm-pend-h">아래 칸을 고친 뒤 [다 적었어요]를 누르면 바뀌어요.</div>
            <button type="button" class="tdm-link" data-action="cancelTodayPending">고치지 않기</button></div>`
        : html`<span class="tdm-typing-label">한꺼번에 적으면 업무일지와 민원으로 나뉘어요.</span><span class="tdm-transcript-label">받아쓴 내용 중 틀린 곳을 고쳐 주세요.</span>`;

    if (mScreen === 'review') renderMReview(body);
    if (mScreen === 'done') {
        set('tdmDoneTitle', mDone?.title || '');
        set('tdmDoneSub', mDone?.sub || '');
        const records = (mDone?.keys || []).map(findAnchor).filter(a => a && !a.deleted);
        const doneRecords = document.getElementById('tdmDoneRecords');
        const doneList = document.getElementById('tdmDoneList');
        if (doneRecords && doneList) {
            doneRecords.hidden = !records.length;
            doneList.innerHTML = mobileSavedRows(records);
        }
    }
    syncBackKey();
}

// ★휴대폰 '뒤로'(안드로이드 뒤로 단추·뒤로 밀기). 적기·확인·완료·아래 창은 다른 페이지처럼 보여 뒤로를
//   누르기 쉬운데, 그대로 두면 브라우저가 앱을 떠나 입력칸의 글과 저장 전 초안이 같이 사라진다.
//   그래서 홈을 벗어나 있는 동안 기록 한 칸을 넣어 두고, 뒤로가 오면 앱 안에서 한 단계만 돌아간다.
// ponytail: 홈으로 돌아올 때 그 칸을 지우지(history.back) 않는다 — 비동기라 곧이어 넣는 칸을 대신 지우는
//   경합이 생긴다. 남은 칸은 메뉴 이동에 쓰거나, 홈에서 뒤로 한 번 누르면 지나간다.
function syncBackKey() {
    if (!isPhone() || !document.querySelector('#tabToday.active')?.getClientRects().length || (mScreen === 'home' && !mSheet)) return;
    if (!history.state?.tdm) history.pushState({ ...history.state, tdm: 1 }, '');
}
window.addEventListener('popstate', () => {
    if (!isPhone() || !document.querySelector('#tabToday.active')?.getClientRects().length || (mScreen === 'home' && !mSheet)) return;
    if (mSheet) closeTodaySheet();
    else if (mScreen === 'write') closeTodayWrite();
    else if (mScreen === 'review') todayReviewBack();   // 처리 중이면 그냥 돌아간다 — 아래에서 칸을 다시 넣는다
    else todayDoneOk();
    syncBackKey();
});
// 고치기 창을 연 채 앱을 떠나면(카톡으로 넘어가기 등) 쓰던 것부터 초안에 반영한다 — 데스크톱 autoCommitPending 의
// commitTodayDraftItem 과 같은 자리. ★main.js 의 visibilitychange(자동 확정)보다 **먼저** 돈다:
//   today.js 가 main.js 보다 먼저 평가되어 이 리스너가 먼저 걸린다. autoCommitPending 안에 넣지 않은 건
//   그 함수를 잘라 돌리는 검사(check-delete-complaint-sync)가 이 절의 상태를 모르기 때문이다.
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && mSheet && mSheet.type === 'draft') sheetDraftSave();
});

// 저장한 줄 아래 회색 한 줄 — 오늘이 아닌 날짜로 들어간 것은 날짜부터 말한다(오인식을 잡는 신호)
function savedMeta(a) {
    return [a.date && a.date !== getTodayStr() ? dateLabel(a.date) : '', a.kind, a.category,
        a.kind === '민원' ? (a.status === '완료' ? '완료' : '접수') : '', a.at].filter(Boolean).join(' · ');
}

function mobileSavedRows(records) {
    return html`${records.map(a => html`<button type="button" class="tdm-row" data-action="openSavedSheet" data-k="${a.k}">
        <span class="tdm-row-txt"><span class="tdm-row-t">${a.line}</span><span class="tdm-row-m">${savedMeta(a)}</span></span>
        <span class="tdm-chev">${tdmChev}</span></button>`)}`;
}

function renderMReview(body) {
    const drafts = state.todayDrafts;
    const busy = state.todayBusy;
    const mine = state.todayMsgs.slice(mFrom);
    const srcOpen = !!body.querySelector('details.tdm-src[open]');   // 다시 그려도 펼쳐 둔 '내가 적은 말'은 그대로
    const parts = [];
    if (busy && !drafts.length) {
        const progress = state.todayBusyMsg;
        const label = progress === '저장하는 중' ? '저장하는 중이에요'
            : progress === '원문을 저장하는 중' ? '원문을 저장하고 있어요'
            : /사진/.test(progress || '') ? '사진을 올리고 있어요' : '정리하고 있어요';
        parts.push(html`<div class="tdm-card tdm-wait" role="status">
            <div class="tdm-big">${label}</div>
            <div class="tdm-sub">잠시만 기다려 주세요</div>
            <span class="tdm-skel"></span><span class="tdm-skel" style="width:80%"></span><span class="tdm-skel" style="width:60%"></span></div>`);
    }
    // 이번 입력에 대한 안내(고쳤어요 · 찾지 못했어요 · 일부만 저장 …) — 대화 줄의 회색 말풍선 자리
    for (const m of mine) if (m.role === 'ai') parts.push(html`<div class="tdm-card tdm-note">${m.content}</div>`);
    const choose = state.todayChoose && mine.find(m => m.role === 'choose' && !m.done);
    if (choose) {
        parts.push(html`<div class="tdm-card"><div class="tdm-card-hd">어느 것을 말씀하시는 거예요?</div>
            ${choose.keys.map(k => findAnchor(k)).filter(a => a && !a.deleted).map(a => html`<button type="button" class="tdm-row" data-action="chooseTodayTarget" data-k="${a.k}">
                <span class="tdm-row-txt"><span class="tdm-row-t">${a.line}</span><span class="tdm-row-m">${savedMeta(a)}</span></span></button>`)}</div>`);
    }
    if (drafts.length) {
        const n = drafts.length;
        parts.push(html`<div class="tdm-review-intro">
            <div class="tdm-sub">그냥 나가셔도 자동 저장돼요 · 항목을 누르면 고칠 수 있어요</div>
            ${state.todayDraftRaw ? html`<details class="tdm-src" ${srcOpen ? html.raw('open') : ''}><summary>내가 적은 말</summary><div>${state.todayDraftRaw}</div></details>` : ''}</div>`);
        for (const kind of ['일지', '민원']) {
            const rows = drafts.map((d, i) => [d, i]).filter(([d]) => d.kind === kind);
            if (!rows.length) continue;
            parts.push(html`<div class="tdm-card tdm-review-card"><div class="tdm-card-hd">${kind === '일지' ? '업무일지' : kind} <span class="tdm-n${kind === '민원' ? ' c' : ''}">${rows.length}건</span></div>
                ${rows.map(([d, i]) => {
                    // 오늘이 아닌 날짜는 진하게 앞에 — '어제'로 잘못 알아들은 것을 여기서 잡는다(dateLabel 주석)
                    const past = diffFromToday(d.date) !== 0;
                    const rest = [d.category, d.location].filter(Boolean).join(' · ');
                    return html`<button type="button" class="tdm-row" data-action="openDraftSheet" data-idx="${i}">
                        <span class="tdm-row-txt">
                            <span class="tdm-row-t">${d.summary}</span>
                            <span class="tdm-row-m">${past ? html`<b class="tdm-past">${dateLabel(d.date)}</b>${rest ? ' · ' : ''}` : ''}${rest}</span>
                            ${d.ask ? html`<span class="tdm-row-q">${d.ask}</span>` : ''}
                            ${d.dup && kind === '민원' ? html`<span class="tdm-row-w">같은 내용의 민원이 이미 접수돼 있어요</span>` : ''}
                        </span>
                        <span class="tdm-chev">${tdmChev}</span></button>`;
                })}</div>`);
        }
    }
    if (state.todayInspection) {
        const dates = Object.keys(state.todayInspection).sort();
        parts.push(html`<div class="tdm-card"><div class="tdm-card-hd">시설물 점검</div>
            ${dates.map(d => html`${dates.length > 1 || d !== getTodayStr() ? html`<div class="tdm-sub">${dateLabel(d)}</div>` : ''}<div class="tdy6-fchips">${inspChips(state.todayInspection[d])}</div>`)}
            <div class="tdm-sub tdm-insp-foot">말하지 않은 설비는 '미기재'로 남겨요</div>
            ${inspectionSaveNotice ? html`<div class="tdm-sub" role="status">${inspectionSaveNotice}</div>` : ''}</div>`);
    }
    body.innerHTML = html`${parts}`;

    const back = document.getElementById('tdmReviewBack');
    if (back) back.disabled = busy;
    const foot = document.getElementById('tdmReviewFoot');
    if (!foot) return;
    const undo = mUndo ? html`<div class="tdm-undo" role="status"><span>1건을 뺐어요</span><button type="button" data-action="undoDraftRemove">되돌리기</button></div>` : '';
    foot.innerHTML = drafts.length || state.todayInspection
        ? html`${undo}${drafts.length ? html`<button type="button" class="tdm-btn sub" data-action="todayReviewBack" ${busy ? html.raw('disabled') : ''}>글 고치기</button>` : ''}
        <button type="button" class="tdm-btn" data-action="saveTodayDraft" ${busy ? html.raw('disabled') : ''}>${busy ? '저장하는 중…' : drafts.length ? `${drafts.length}건 저장하기` : '점검 다시 저장'}</button>`
        : busy ? '' : html`<button type="button" class="tdm-btn" data-action="todayDoneOk">확인</button>`;
}

// ── 화면 옮기기 ──
export function openTodayWrite() {
    restoreMobileDraft();
    if (!micRec && !micBusy) renderMobileVoice(mDeviceDraft?.voice ? 'review' : '');
    setMScreen('write');
    // 누른 그 손길 안에서 포커스해야 휴대폰 자판이 올라온다(사파리는 비동기 포커스를 무시한다)
    const t = document.getElementById('todayInput');
    if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
}
export function openTodayVoice() {
    restoreMobileDraft();
    if (!micRec && !micBusy) renderMobileVoice(mDeviceDraft?.voice ? 'review' : '');
    setMScreen('write');
    if (!micRec && !micBusy) toggleTodayMic();   // 누른 손길 안에서 — 마이크 허락·소리 재기가 이걸 요구한다
}
export function closeTodayWrite() {
    if (micRec) micRec.stop();   // 마이크를 놓는다. 받아 적은 글은 입력칸에 남는다
    if (state.todayPending) cancelTodayPending();
    setMScreen('home');
}
// ← : 다시 적기. 초안이 있으면 '고치기'와 같다 — 원문을 입력칸에 되돌리고 초안은 다시 나눈다.
export function todayReviewBack() {
    if (state.todayBusy) return;
    if (state.todayDrafts.length) fixTodayDraft();
    setMScreen('write');
}
export function todayDoneOk() { setMScreen('home'); }

// ── 아래에서 올라오는 창 ──
function showSheet(markup) {
    const sh = document.getElementById('tdmSheet');
    if (!sh) return;
    sh.innerHTML = markup;
    sh.hidden = false;
    sh.querySelector('.tdm-sheet-box')?.focus();
    syncBackKey();
}
export function closeTodaySheet() {
    mSheet = null;
    const sh = document.getElementById('tdmSheet');
    if (sh && !sh.hidden) { sh.hidden = true; sh.innerHTML = ''; }
}
const sheetBg = () => html`<div class="tdm-sheet-bg" data-action="closeTodaySheet"></div>`;

export function openDraftSheet(el) {
    const i = Number(el.dataset.idx);
    const d = state.todayDrafts[i];
    if (!d || state.todayBusy) return;
    mSheet = { type: 'draft', idx: i, kind: d.kind };
    showSheet(html`${sheetBg()}<div class="tdm-sheet-box" role="dialog" aria-modal="true" aria-label="기록 고치기" tabindex="-1">
        <div class="tdm-sheet-hd">기록 고치기</div>
        <div class="tdm-seg" role="group" aria-label="구분">${['일지', '민원'].map(k => html`<button type="button" class="${k === d.kind ? 'on' : ''}" aria-pressed="${k === d.kind ? 'true' : 'false'}" data-action="sheetDraftKind" data-kind="${k}">${k}</button>`)}</div>
        <div class="tdm-sub">${dateLabel(d.date)}${d.category ? ' · ' + d.category : ''}</div>
        ${d.ask ? html`<div class="tdm-row-q">${d.ask}</div>` : ''}
        <label class="tdm-field"><span>위치</span><input type="text" class="tdm-in" id="tdmSheetLoc" maxlength="40" placeholder="예) 509호" value="${d.location}"></label>
        <label class="tdm-field"><span>내용</span><textarea class="tdm-in" id="tdmSheetText" rows="3" maxlength="300">${d.summary}</textarea></label>
        <div class="tdm-btns">
            ${state.todayDrafts.length > 1 ? html`<button type="button" class="tdm-btn sub" data-action="sheetDraftRemove">빼기</button>` : ''}
            <button type="button" class="tdm-btn" data-action="sheetDraftSave">확인</button>
        </div></div>`);
}
// 구분 단추는 창을 다시 그리지 않는다 — 다시 그리면 위치·내용 칸에 쓰던 글이 날아간다
export function sheetDraftKind(el) {
    if (!mSheet || mSheet.type !== 'draft') return;
    mSheet.kind = el.dataset.kind === '민원' ? '민원' : '일지';
    document.querySelectorAll('#tdmSheet .tdm-seg button').forEach(b => {
        const on = b.dataset.kind === mSheet.kind;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
    });
}
export function sheetDraftSave() {
    const d = mSheet && mSheet.type === 'draft' ? state.todayDrafts[mSheet.idx] : null;
    if (!d) { closeTodaySheet(); return; }
    const loc = String(document.getElementById('tdmSheetLoc')?.value || '').trim().slice(0, 40);
    const sum = String(document.getElementById('tdmSheetText')?.value || '').trim().slice(0, 300);
    const changed = (sum && sum !== d.summary) || loc !== d.location || mSheet.kind !== d.kind;
    if (sum && sum !== d.summary) d.ask = '';   // 고쳐 썼으면 확인 질문은 답한 것으로 본다(화면 안내일 뿐 저장 안 됨)
    if (sum) d.summary = sum;                   // 비우면 원래 내용 유지 — commitTodayDraftItem 과 같은 규칙
    d.location = loc;
    d.kind = mSheet.kind;
    // 바뀌었으면 '이미 접수된 민원' 표시는 낡은 사실이다 — 저장 직전에 다시 확인한다(saveTodayDraft)
    if (changed) d.dup = false;
    closeTodaySheet();
    renderThread();
}
// 빼기 — 한 건뿐이면 단추가 없다(데스크톱 ✕ 와 같은 규칙: 다 빼려면 ← 로 돌아가 다시 적는다)
export function sheetDraftRemove() {
    const i = mSheet ? mSheet.idx : -1;
    const item = state.todayDrafts[i];
    if (!item || state.todayDrafts.length < 2 || state.todayBusy) return;
    state.todayDrafts.splice(i, 1);
    state.todayDraftEditIdx = null;
    clearUndo();
    mUndo = { idx: i, item, timer: setTimeout(() => { mUndo = null; renderMobile(); }, 4000) };
    closeTodaySheet();
    renderThread();
}
export function undoDraftRemove() {
    if (!mUndo || state.todayBusy) return;
    state.todayDrafts.splice(Math.min(mUndo.idx, state.todayDrafts.length), 0, mUndo.item);
    clearUndo();
    renderThread();
}

// 홈 '오늘 적은 기록' 한 줄 → 할 수 있는 일. 동작은 전부 대화 줄의 단추와 같은 함수다
export function openSavedSheet(el) {
    const a = findAnchor(el.dataset.k);
    if (!a || a.deleted) return;
    mSheet = { type: 'saved', k: a.k };
    const act = (op, label, cls = '') => html`<button type="button" class="${cls}" data-action="todaySavedAct" data-op="${op}" data-k="${a.k}">${label}</button>`;
    showSheet(html`${sheetBg()}<div class="tdm-sheet-box" role="dialog" aria-modal="true" aria-label="적은 기록" tabindex="-1">
        <div class="tdm-sheet-line">${a.line}</div>
        <div class="tdm-sub">${savedMeta(a)}</div>
        <div class="tdm-acts">
            ${act('edit', '고치기')}
            ${act('kind', a.kind === '민원' ? '일지로 바꾸기' : '민원으로 바꾸기')}
            ${a.kind === '민원' ? act('status', a.status === '완료' ? '접수로 되돌리기' : '완료 표시') : ''}
            ${act('delete', '지우기', 'danger')}
        </div>
        <button type="button" class="tdm-btn sub" data-action="closeTodaySheet">닫기</button></div>`);
}
export function todaySavedAct(el) {
    closeTodaySheet();
    const fn = { edit: editSavedItem, kind: switchSavedKind, status: toggleComplaintStatus, delete: deleteSavedItem }[el.dataset.op];
    if (fn) fn(el);
}

// 홈 V3 '처리 중인 민원' 줄 전체 클릭 → 23 민원 바텀시트 (접수·처리 중·완료 + 메모 + 저장하기)
export function openComplaintSheet(el) {
    const id = el?.dataset?.id;
    const c = (state.todayComplaints || []).find(x => x.id === id);
    if (!c) return;
    const curStatus = normCompStatus(c.status);
    mSheet = { type: 'complaint', id: c.id, status: curStatus };
    const sub = [c.subjectMain, c.date ? `${dateKo(c.date)} 접수` : '접수일 미지정'].filter(Boolean).join(' · ');
    const bodyTxt = c.content && c.content !== c.title ? c.content : '';
    showSheet(html`${sheetBg()}<div class="tdm-sheet-box" role="dialog" aria-modal="true" aria-label="민원 처리 상태" tabindex="-1">
        <div class="tdm-sheet-hd-row">
            <div class="tdm-sheet-hd">민원 처리 상태를 바꿀까요?</div>
            <button type="button" class="tdm-sheet-x" data-action="closeTodaySheet" aria-label="닫기">닫기</button>
        </div>
        <div class="tdm-sheet-line">${c.title}</div>
        <div class="tdm-sub">${sub}</div>
        ${bodyTxt ? html`<div class="tdm-comp-body">${bodyTxt}</div>` : ''}
        <div class="tdm-comp-lbl">진행 상태</div>
        <div class="tdm-comp-slots" role="group" aria-label="진행 상태">
            ${[['신규', '접수'], ['처리중', '처리 중'], ['완료', '완료']].map(([val, lbl]) =>
                html`<button type="button" class="tdm-comp-slot${val === curStatus ? ' on' : ''}" aria-pressed="${val === curStatus ? 'true' : 'false'}" data-action="sheetComplaintStatus" data-status="${val}">${lbl}</button>`
            )}
        </div>
        <label class="tdm-field"><span>조치 메모</span><textarea class="tdm-in" id="tdmCompMemo" rows="3" maxlength="300" placeholder="처리 내용이나 방문 일정을 적어 주세요">${c.memo || ''}</textarea></label>
        <div class="tdm-btns">
            <button type="button" class="tdm-btn" data-action="sheetComplaintSave">저장하기</button>
        </div></div>`);
}
export function sheetComplaintStatus(el) {
    if (!mSheet || mSheet.type !== 'complaint') return;
    const st = el?.dataset?.status;
    mSheet.status = st === '완료' ? '완료' : st === '처리중' ? '처리중' : '신규';
    document.querySelectorAll('#tdmSheet .tdm-comp-slot').forEach(b => {
        const on = b.dataset.status === mSheet.status;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
    });
}
export async function sheetComplaintSave() {
    if (!mSheet || mSheet.type !== 'complaint') return;
    const id = mSheet.id;
    const status = mSheet.status;
    const c = (state.todayComplaints || []).find(x => x.id === id);
    const memo = String(document.getElementById('tdmCompMemo')?.value || '').trim().slice(0, 300);
    const saveBtn = document.querySelector('#tdmSheet [data-action="sheetComplaintSave"]');
    if (saveBtn) saveBtn.disabled = true;
    try {
        await commitComplaintStatus(id, {
            status,
            memo,
            ...(c?.date ? { date: c.date } : {}),
            updatedAt: svNow(),
            resolvedAt: status === '완료' ? svNow() : firebase.firestore.FieldValue.delete(),
        });
        if (c) {
            if (status === '완료') state.todayComplaints = state.todayComplaints.filter(x => x.id !== id);
            else { c.status = status; c.memo = memo; }
        }
        const rec = state.todayRecent.find(a => a.kind === '민원' && a.id === id);
        if (rec) rec.status = status;
        closeTodaySheet();
        renderTodayFeed();
        renderMobile();
        refreshSiteSummary().catch(() => {});
        uiToast('저장했습니다.');
    } catch (e) {
        if (saveBtn) saveBtn.disabled = false;
        console.error('민원 시트 저장 실패:', e);
        uiToast('저장하지 못했어요. 다시 눌러 주세요.', 'error');
    }
}

// ── 입력창 ──
// ★Enter 는 **줄바꿈**이다. 전송은 '적기' 버튼으로만 한다 (2026-09-11).
//   예전엔 Enter=전송이라 소장이 줄을 나눌 방법이 없었고, 여러 일을 한 덩어리로 칠 수밖에
//   없었다. 그 한 덩어리가 모델 안에서 서로 간섭해 뜻이 바뀐다(2줄부터 깨짐 — 실측,
//   scripts/measure-batch-interference.mjs). 이제 **줄바꿈은 소장이 직접 나눈 업무 경계**이고,
//   그대로 AI 처리에 넘어간다(extractItems 가 줄을 넘는 조각을 만들지 않는다).
// ★keydown 핸들러를 **지운 것**이 변경의 전부다 — textarea 는 원래 Enter·Shift+Enter 모두
//   줄바꿈을 넣는다. 여기에 Enter 핸들러를 다시 달지 말 것. 달면 경계가 다시 사라진다.
//   (초안 한 줄 고치기 칸 .tdy-item-editta 의 Enter=확인 은 별개다 — 한 줄짜리 편집기라 그대로 둔다)
function autoGrow() {
    const t = document.getElementById('todayInput');
    if (!t) return;
    // 비었으면 CSS 기본 높이로 — 크롬은 빈 칸의 scrollHeight 에 안내 문구(placeholder) 줄 수까지 센다.
    //   좁은 폭에서 문구가 접히면 빈 칸이 5줄로 부풀었다(2026-09-30 실측)
    if (!t.value) { t.style.height = ''; return; }
    t.style.height = 'auto';
    const maxHeight = parseFloat(getComputedStyle(t).maxHeight) || 132;
    t.style.height = Math.min(t.scrollHeight, maxHeight) + 'px';
}
const _todayInput = document.getElementById('todayInput');
if (_todayInput) {
    _todayInput.addEventListener('input', autoGrow);
    _todayInput.addEventListener('input', () => rememberMobileInput(_todayInput));
    // 첫 글자를 친 순간이 '기록 시작'. 저장 완료까지의 실시간을 잰다(AI 대기 포함 — 그게 실제 체감이다)
    _todayInput.addEventListener('input', () => entryStart('today'));
    // 휴대폰 홈 카드는 입력칸의 글을 보여 준다 — 닫은 뒤에 받아쓰기가 끝나 글이 붙는 경우도 여기서 따라온다
    _todayInput.addEventListener('input', () => { if (mScreen === 'home') renderMobile(); });
}

// ── 말로 적기 (마이크 버튼) ─────────────────────────────
// 녹음 → 우리 서버(geminiText · audio)가 글자로 → 입력칸 끝에 이어 붙인다 (2026-10-01).
// ★브라우저 내장 음성 인식(Web Speech API)을 쓰지 않는다 — 삼성 인터넷은 그 기능 이름은 있는데
//   실제 받아쓰기가 안 됐다(09-30 실기기 · 갤럭시 기본 브라우저). 녹음(MediaRecorder)은 삼성 인터넷·
//   크롬·사파리·엣지가 다 되고, 글자로 바꾸는 건 서버라 브라우저마다 결과가 갈리지 않는다.
// ★무음·잡음을 보내면 모델이 업무일지를 지어낸다(실측: 3초 무음 → "102동 형광등 교체…" 세 문장).
//   막는 건 둘이다: ①프롬프트가 [무음] 한 단어를 약속받는다(무음·잡음 4/4) ②말할 수 있는 양보다
//   긴 글은 버린다(1초에 15자 + 20자). ★프롬프트에 맥락('건물 관리소장이…')을 넣지 말 것 —
//   지어낸 글이 그 맥락대로 더 그럴듯해졌다. 바꿀 땐 무음·잡음 녹음으로 다시 재 볼 것.
// ★받아쓴 글은 입력칸에만 넣는다(전송은 '적기'). 단, 듣는 중에 '적기'를 누르면 받아 적은 뒤 보낸다.
// ★녹음은 버리지 않는다 — 서버가 실패하면 같은 녹음으로 다시 할지 묻는다(말한 걸 다시 말하게 하지 않는다).
// ★이어 붙일 때 줄바꿈이 아니라 공백이다. 줄바꿈은 소장이 나눈 업무 경계라(autoGrow 위 주석),
//   두 번에 나눠 말한 것을 두 건으로 쪼개면 안 된다.
// ponytail: 말이 끝난 걸 스스로 알아채지 않는다 — 버튼을 다시 눌러 끝내고, 1분이면 저절로 끝난다.
//   알아채게 하려면 AnalyserNode 로 소리 크기를 재서 1~2초 조용하면 멈추면 된다(시끄러운 현장에선 안 멈추는 게 천장).
const MIC_MAX_MS = 60000;
const MIC_PROMPT = '이 음성에서 사람이 한 말을 들리는 그대로 받아 적어 주세요. 받아 적은 글만 쓰세요. 사람 말소리가 없거나 알아들을 수 없으면 [무음] 이라고만 쓰세요. 들리지 않은 내용은 절대 지어내지 마세요.';
const MIC_PH = '오늘 한 일을 적거나 말해 주세요';   // 마이크가 보일 때의 안내(없으면 index.html 의 '적어 주세요')
let micRec = null;          // 녹음 중인 MediaRecorder
let micBusy = false;        // 받아 적는 중
let micSendAfter = false;   // 듣는 중에 '적기'를 눌렀다 — 받아 적은 뒤 보낸다
const micOk = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);

function renderMobileVoice(mode) {
    const pane = document.getElementById('tabToday');
    if (pane) pane.dataset.mvoice = mode;
    if (mode === 'on') {
        const time = document.getElementById('tdmRecordingTime');
        if (time) time.textContent = '00:00';
    }
}

function micUi(mode) {   // 'off' | 'on' | 'busy' — 버튼 문구는 CSS 가 바꾼다(.on · .busy)
    renderMobileVoice(mode === 'off' ? '' : mode);
    const b = document.getElementById('todayMicBtn');
    const t = document.getElementById('todayInput');
    if (b) { b.classList.toggle('on', mode === 'on'); b.classList.toggle('busy', mode === 'busy'); b.setAttribute('aria-pressed', String(mode === 'on')); }
    // ★듣는 중 안내는 짧게 — 휴대폰 입력칸은 한 줄에 16자 안팎이라 길면 접혀 잘린다. '끝내기'는 버튼이 말한다
    if (t) t.placeholder = mode === 'on' ? '● 0:00 듣고 있어요' : mode === 'busy' ? '받아 적는 중…' : MIC_PH;
}

// 듣는 중 파형 — 버튼 안 막대 다섯 개가 소리 크기를 따라 움직이고, 안내에 녹음 시간이 간다.
// ★덤이다: 무엇이 실패해도(AudioContext 없음·잠김) 녹음은 그대로 간다. 그래서 전부 try 안에 있다.
// ponytail: 막대는 주파수 다섯 칸(약 0.4~1.9kHz, 말소리 대역)의 세기다 — 진짜 파형(시간축)이 아니다. 신호로는 충분.
// 감도(실측 2026-10-01, Edge 가짜 마이크 + TTS): 말소리 칸 값 중앙 179 · 10~90% 107~233 / 무음 90% 74 이하.
//   → 90 아래는 바닥, 230 근처가 꼭대기. 예전 값/180 은 말하는 내내 꽉 차서 신호가 안 됐다.
//   ★실제 폰 마이크는 자동 음량 조절이 있어 다를 수 있다 — 늘 꽉 차거나 안 움직이면 이 두 숫자부터 볼 것.
const METER_BINS = [2, 3, 5, 7, 10];   // fftSize 256 · 48kHz 기준 한 칸 ≈ 190Hz
const METER_FLOOR = 90, METER_SPAN = 140;
let micMeter = null;                   // { ctx, raf }
function meterStart(ctx, stream) {
    if (!ctx) return;
    meterStop();   // 혹시 남은 게 있으면 걷고 시작(겹쳐 돌면 막대가 둘에게 끌려다닌다)
    try {
        const an = ctx.createAnalyser();
        an.fftSize = 256;
        ctx.createMediaStreamSource(stream).connect(an);
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        const bins = new Uint8Array(an.frequencyBinCount);
        const bars = document.querySelectorAll('#todayMicBtn .tdy6-mic-bars i');
        const mobileBars = document.querySelectorAll('.tdm-voice-meter i');
        const time = document.getElementById('tdmRecordingTime');
        const input = document.getElementById('todayInput');
        const t0 = Date.now();
        let shown = -1;
        const frame = () => {
            an.getByteFrequencyData(bins);
            bars.forEach((b, i) => {
                const scale = Math.max(0.15, Math.min(1, (bins[METER_BINS[i]] - METER_FLOOR) / METER_SPAN));
                b.style.transform = `scaleY(${scale})`;
                mobileBars[i]?.style.setProperty('--voice-level', scale);
            });
            const s = Math.floor((Date.now() - t0) / 1000);
            if (s !== shown) {
                shown = s;
                const minutes = String(Math.floor(s / 60));
                const seconds = String(s % 60).padStart(2, '0');
                if (input) input.placeholder = `● ${minutes}:${seconds} 듣고 있어요`;
                if (time) time.textContent = `${minutes.padStart(2, '0')}:${seconds}`;
            }
            micMeter.raf = requestAnimationFrame(frame);
        };
        micMeter = { ctx, raf: requestAnimationFrame(frame) };
    } catch (e) {
        ctx.close().catch(() => {});
    }
}
function meterStop() {
    if (!micMeter) return;
    cancelAnimationFrame(micMeter.raf);
    micMeter.ctx.close().catch(() => {});
    micMeter = null;
    document.querySelectorAll('#todayMicBtn .tdy6-mic-bars i').forEach((b) => { b.style.transform = ''; });
}

// sendTodayMsg 가 먼저 부른다. 녹음·받아쓰기 중이면 '적기'를 맡아 두고 true — 지금은 보내지 않는다.
function micTakeSend() {
    if (!micRec && !micBusy) return false;
    micSendAfter = true;
    if (micRec) micRec.stop();
    return true;
}

let micStarting = false;
export async function toggleTodayMic() {
    if (micBusy || micStarting) return;
    if (micRec) { micRec.stop(); return; }
    micStarting = true;
    // 파형용 AudioContext 는 누른 그 순간(await 전)에 만든다 — 사파리는 사용자 동작 밖에서 만든 걸 잠가 둔다
    let ctx = null;
    try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { /* 파형 없이 간다 */ }
    let stream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
        micStarting = false;
        if (ctx) ctx.close().catch(() => {});
        uiToast(e && e.name === 'NotFoundError' ? '마이크를 찾지 못했어요. 마이크가 연결돼 있는지 확인해 주세요.'
            : '마이크 사용이 막혀 있어요. 브라우저 설정에서 이 사이트의 마이크를 허용해 주세요.', 'error', 5000);
        return;
    }
    micStarting = false;
    const rec = new MediaRecorder(stream, { audioBitsPerSecond: 32000 });   // 말소리엔 충분 — 1분 ≈ 240KB
    const chunks = [];
    const t0 = Date.now();
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const cap = setTimeout(() => { if (rec.state !== 'inactive') rec.stop(); }, MIC_MAX_MS);
    rec.onstop = () => {
        clearTimeout(cap);
        meterStop();
        stream.getTracks().forEach((tr) => tr.stop());   // 마이크를 놓는다(휴대폰 녹음 표시가 꺼진다)
        micRec = null;
        transcribe(new Blob(chunks, { type: rec.mimeType || 'audio/webm' }), Date.now() - t0);
    };
    micRec = rec;
    rec.start();
    micUi('on');
    meterStart(ctx, stream);
}

async function transcribe(blob, ms) {
    if (!blob.size) { micSendAfter = false; micUi('off'); return; }
    micBusy = true;
    micUi('busy');
    let text;
    try {
        const data = await new Promise((ok, no) => {
            const r = new FileReader();
            r.onload = () => ok(String(r.result).split(',')[1] || '');
            r.onerror = no;
            r.readAsDataURL(blob);
        });
        text = (await geminiText({ prompt: MIC_PROMPT, temperature: 0, audio: { data, mimeType: blob.type } })).trim();
    } catch (e) {
        micBusy = false;
        micUi('off');
        const sendAfter = micSendAfter;
        micSendAfter = false;   // 취소하면 그걸로 끝 — 다음 녹음이 엉뚱하게 보내지지 않게
        uiConfirm({ ok: '다시 하기', msg: '받아 적지 못했어요. 같은 녹음으로 다시 해 볼까요?' }, () => { micSendAfter = sendAfter; transcribe(blob, ms); });
        return;
    }
    micBusy = false;
    micUi('off');
    // ★말할 수 있는 양보다 긴 글은 지어낸 것이다(무음 3초에 120자가 나왔다).
    if (!text || text.includes('[무음]') || text.length > ms / 1000 * 15 + 20) {
        micSendAfter = false;
        uiToast('말소리를 알아듣지 못했어요. 버튼을 누르고 다시 말해 주세요.', 'error', 5000);
        return;
    }
    const input = document.getElementById('todayInput');
    if (!input) return;
    const base = input.value.trimEnd();
    input.value = base ? base + ' ' + text : text;
    renderMobileVoice('review');
    input.dispatchEvent(new Event('input'));   // 높이 맞춤(autoGrow) + '기록 시작' 계측
    if (micSendAfter) { micSendAfter = false; sendTodayMsg(); }
}
const _micBtn = document.getElementById('todayMicBtn');
if (_micBtn && micOk()) { _micBtn.hidden = false; micUi('off'); }
const _pillMic = document.getElementById('tdmPillMic');   // 휴대폰 홈 카드의 마이크 — 같은 조건으로만 보인다
if (_pillMic && micOk()) _pillMic.hidden = false;
export { lineFacility };
