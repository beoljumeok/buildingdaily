// ============================================
// 오늘 적기 · 글 분류 — 설비·날짜 낱말표, AI 추출(프롬프트), 추출 결과 → 초안.
// ★한 방향이다: 화면도 저장도 모른다. today.js 를 import 하지 말 것.
// ★설비 낱말표(FACILITY_ALIAS · DEVICE_FACILITY)는 functions/weekly.js 와 한 쌍이다 — scripts/check-weekly.mjs W6
// ============================================
import { aptCol } from '../api/firebase.js';
import { lineOf } from '../utils/text.js';
import { getTodayStr, withTimeout, dateKo } from '../utils/date.js';
import { geminiText } from '../api/gemini.js';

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

export {
    STD_FACILITIES, lineFacility, allOkFromText, symptomInspection, inspectionByDate, mergeInspection,
    shiftDateStr, diffFromToday, dateLabel, lastDateWord, extractItems, markDuplicateComplaints, textDates,
    toDraft,
};
