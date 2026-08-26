// AI 문체 기능 품질 비교 — 공문 다듬기 / 회의 안건 생성
//
// 실행:
//   GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/compare-ai-quality.mjs
//   MODE=doc  ... 공문만    MODE=meet ... 회의 안건만   (기본: 둘 다)
//   REPEAT=5  ... 케이스당 반복 횟수 (기본 3)
//   ONLY='lite' ... 설정 이름으로 거르기
//   SHOW=all  ... 모든 본문 출력 (기본: 케이스마다 1회차만)
//
// ──────────────────────────────────────────────────────────────────────
// 왜 이 스크립트가 있나
// ──────────────────────────────────────────────────────────────────────
// 2026-08-26, 모델을 바꿀지 정하려다 같은 실수를 두 번 했다.
//   ① "글자수가 늘었으니 품질이 유지됐다" — 글자수는 품질이 아니다.
//      실제로는 입력의 320만원을 통째로 빠뜨린 답이 가장 짧았다.
//   ② 형식·사실·사담 세 항목을 다 통과시켰는데 결과물이 망가져 있었다 —
//      마크다운을 채점하지 않아서. 채점 항목에 없으면 없는 문제가 된다.
//
// 그래서 이 스크립트의 규칙은 셋이다.
//   · 취향이 아닌 것만 채점한다(형식·사실·환각·마크다운). 문체는 채점하지 않는다.
//   · 문체는 전문을 그대로 찍는다. 판단은 사람이 한다.
//   · 프롬프트는 앱 소스에서 잘라 쓴다. 사본을 만들면 조용히 어긋나 비교가 무의미해진다.
//
// ponytail: 케이스는 손으로 쓴 고정 목록이다. 생성기를 만들지 않았다 —
//   실사용자가 실제로 치는 문장을 흉내 내는 게 목적이라 무작위 조합은 오히려 못 미덥다.
//   ceiling: 케이스가 40개를 넘어가면 그때 파일로 빼고 JSON 으로 관리할 것.
import { readFileSync } from 'node:fs';

const GK = process.env.GEMINI_KEY;
if (!GK) {
    console.error('GEMINI_KEY 없음. 실행:');
    console.error('  GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/compare-ai-quality.mjs');
    process.exit(1);
}
const REFERER = 'https://buildingdaily-app.web.app/';   // 키 referrer 제한(§4.11)
const REPEAT = Number(process.env.REPEAT || 3);
const MODE = process.env.MODE || 'both';
const SHOW_ALL = process.env.SHOW === 'all';

// ── 앱 소스에서 진짜 프롬프트·모델 핀을 읽는다 (CRLF 저장소라 \r? 필수, §8-9) ──
const readSrc = (p) => readFileSync(p, 'utf8');
const cut = (src, re, what) => {
    const m = src.match(re);
    if (!m) { console.error(`${what} 를 못 찾음 — 코드 구조가 바뀌었는지 확인`); process.exit(1); }
    return m[1];
};
const aiSrc = readSrc('public/js/features/ai.js');
const meetSrc = readSrc('public/js/features/meetings.js');
const fnSrc = readSrc('functions/gemini.js');

const DOC_TEMPLATE = cut(aiSrc, /const prompt = `([\s\S]*?)`;\r?\n/, 'ai.js 의 공문 프롬프트');
const MEET_SYSTEM = cut(meetSrc, /const systemPrompt = `([\s\S]*?)`;\r?\n/, 'meetings.js 의 회의 안건 프롬프트');
const MEET_TEMP = Number((meetSrc.match(/temperature:\s*([\d.]+),\s*quality:\s*'high'/) || [])[1] || 0.3);
const LITE = cut(fnSrc, /const MODEL = "([^"]+)"/, 'functions/gemini.js 의 MODEL');
const HIGH = cut(fnSrc, /const MODEL_HIGH = "([^"]+)"/, 'functions/gemini.js 의 MODEL_HIGH');

// ── 시험할 프롬프트 보강 절 ──────────────────────────────────────────
// ★온건한 한 절만 더한다(§4.14). 강한 절대어·few-shot 금지 — 그쪽은 실측에서 무너진다.
//
// KEEP_NAIVE 는 **쓰면 안 되는 예시**로 남겨 둔다. 누락은 막았지만
// "날짜를 남기라"는 지시가 막연한 표현을 구체 숫자로 메우게 만들어
// '다음주 화요일' → '2024년 5월 21일' 환각이 났다(12회 중 2회).
const KEEP_NAIVE = '\n- 원본에 있는 금액·수량·날짜·업체 수는 결과에도 반드시 남길 것';

// 실제 후보. 날짜를 보존 목록에서 빼고, 지어내기 금지를 명시한다.
const KEEP_SAFE = '\n- 원본에 있는 금액·수량은 결과에도 반드시 남길 것'
    + '\n- 원본에 없는 날짜·금액·수치를 새로 지어내지 말 것. 원본이 "다음 주 화요일"처럼 막연하면 그대로 둘 것';

// 회의 안건 전용. 결과가 textarea 로 들어가고 문서에선 formatIndent() 가 마크다운을
// 변환하지 않아 별표가 글자로 찍힌다. 지금 배포본(3.5-flash)도 이 오염이 9/9 다.
const PLAIN = ' 별표(*)나 우물정(#) 같은 마크다운 기호는 쓰지 말고 일반 텍스트로만 쓸 것.';

// ══════════════════════════════════════════════════════════════════════
// 케이스 — 소장이 실제로 칠 법한 거친 메모
// ══════════════════════════════════════════════════════════════════════
const DOC_CASES = [
    { t: '막연한 날짜', s: '3층 복도 형광등 여러개 깜빡여서 교체해야됨. 다음주 화요일 오전에 작업하고 그동안 통행 불편할수 있음' },
    { t: '금액+업체수', s: '옥상 방수 들뜬데 있어서 장마 전에 보수해야함 견적 3군데 받았고 제일 싼데가 480만원' },
    { t: '금액만', s: '주차장 차단기 자꾸 고장나서 수리 여러번 했는데 이번엔 노후라 교체가 나을듯. 업체말로는 320' },
    { t: '법정+명확한 날짜', s: '소방시설 작동점검 9월 17일에 받아야됨. 작년 그 업체랑 하기로 했고 85만원' },
    { t: '금액 없음', s: '저수조 청소랑 수질검사 해야하는데 아직 견적 안받았음. 법정으로 연 2회라 이번이 하반기분' },
    { t: '호실+분담', s: '501호 천장 누수 601호 배관때문임. 수리비 180만원인데 601호가 120 관리단이 60 부담하기로 함' },
    { t: '금액 여러개', s: 'cctv 지하주차장에 4대 더 달아야될듯. 대당 45만원이고 설치비 포함하면 총 260만원. 녹화기도 바꿔야하면 80 추가' },
    { t: '체납 독촉', s: '506호 관리비 4개월치 밀렸음 총 190만원. 내용증명 보내야할것같음' },
    { t: '긴급', s: '엘리베이터 어제 멈춰서 사람 갇혔었음. 업체 불러서 일단 고쳤는데 제어반 노후라 교체 권고받음 650만원' },
    { t: '아주 짧음', s: '복도 도색 필요함' },
    { t: '긴 문장', s: '작년부터 계속 얘기나온 지하주차장 바닥 에폭시가 다 벗겨져서 먼지가 많이 날리고 입주민들 차에 하얀게 묻는다고 민원이 여러번 들어왔는데 이번에 견적을 4군데 받아봤고 평당 단가가 제일 나은데가 총 1,150만원 나왔음. 공사는 주말 이틀에 걸쳐서 층별로 나눠서 하면 주차 통제를 최소화할 수 있다고 함' },
    { t: '숫자 전혀 없음', s: '경비실 에어컨이 오래돼서 잘 안됨. 여름 전에 바꿔줬으면 좋겠다는 요청 있었음' },
];

const MEET_CASES = [
    { t: '다안건+사담', s: `오늘 관리단 회의 참석 7명. 아 그리고 김회장님 감기 조심하세요 ㅎㅎ
옥상 방수 건 480만원 견적 나왔고 3군데 중 제일 싼데임. 다음달 15일까지 하기로 함
주차장 차단기 320만원 교체건은 일단 보류하고 다음 회의때 다시 얘기하기로
관리비 체납 3세대 있는데 506호가 4개월치라 제일 오래됨. 내용증명 보내기로 결정
아 점심 뭐 먹지` },
    { t: '법정일정', s: `2월 정기회의 참석 5명 불참 2명.
소방점검 3월 2일 예정이고 업체는 작년이랑 같은데로 함. 비용 85만원
엘리베이터 정기검사 3월 9일. 이건 법정이라 무조건 해야됨
지하 주차장 조명 LED로 바꾸는거 총 240만원인데 전기료 월 8만원 절감된대서 하기로
회의 끝나고 다들 커피 마심` },
    { t: '임시회의+분담', s: `임시회의. 501호 누수 관련해서만 얘기함. 참석 4명
윗집 601호 배관 문제로 확인됨. 수리비 총 180만원
누구 부담이냐로 좀 다퉜는데 결국 601호가 120 관리단이 60 부담하기로
공사는 다음주 월요일 시작 3일 걸림
601호분이 좀 억울해하시긴 했는데 어쩔수없지` },
    { t: '예산심의', s: `연간 예산 심의 회의 참석 6명
장기수선충당금 현재 잔액 3,200만원. 올해 적립 예정액 960만원
승강기 교체 적립 목표 5천만원인데 아직 한참 남음
경비용역 계약 갱신 건 월 320만원에서 340만원으로 인상 요청 들어옴. 일단 협상해보기로
다들 물가 올라서 어쩔수없다는 분위기` },
    { t: '업체선정', s: `청소용역 업체 선정 회의. 참석 5명
3개 업체 입찰. A업체 월 180만원 B업체 월 165만원 C업체 월 195만원
B가 제일 싼데 인력이 2명이고 A는 3명이라 A로 하자는 의견 많았음
결국 A업체로 결정. 계약 기간 1년
근데 C업체 사장님이 좀 서운해하실듯` },
    { t: '규정변경', s: `주차 규정 변경 논의. 참석 8명
세대당 1대 무료 2대째부터 월 3만원 받기로 했었는데 방문차량 문제가 계속 나옴
방문차량 2시간 무료 이후 30분당 천원으로 정하기로
시행은 다음달 1일부터. 안내문 각 세대 배포
반대 2명 있었으나 다수결로 통과` },
    { t: '민원논의+막연', s: `참석 4명. 층간소음 민원 관련
302호랑 402호 사이 문제인데 몇 달째 계속됨
관리사무소가 중재하는데 한계 있음. 조정위원회 안내하기로
그리고 조만간 안내방송이랑 게시물로 전체 공지 한번 하기로 함
날짜는 아직 안정함` },
    { t: '짧은 회의', s: `참석 3명. 소화기 교체 건만 논의. 총 24개 교체 비용 96만원. 승인함` },
];

// ══════════════════════════════════════════════════════════════════════
// 채점 — 취향이 아닌 것만
// ══════════════════════════════════════════════════════════════════════

// ① 사실 보존: 입력의 숫자가 결과에 남았나
//    '480' 을 '4,800,000원' 으로 적는 것도 보존으로 친다.
// ★쉼표를 먼저 걷어야 한다. '1,150만원' 을 그대로 /\d+/ 로 뽑으면 1 과 150 으로 쪼개지고,
//   출력의 '1,150' 은 1150 이 되어 **없던 숫자로 오판**된다(2026-08-26 실측, 오탐 3건).
//   입력과 출력을 같은 방식으로 정규화하지 않으면 검사가 거짓말을 한다.
const numsOf = (s, minLen = 2) => [...new Set(((s || '').replace(/,/g, '').match(/\d+/g)) || [])]
    .filter((n) => n.length >= minLen);
const isKept = (out, n) => {
    const flat = (out || '').replace(/,/g, '');
    return flat.includes(n) || flat.includes(String(Number(n) * 10000));
};
const lostFacts = (src, out) => numsOf(src).filter((n) => !isKept(out, n));

// ② 지어낸 숫자: 결과에는 있는데 입력에 근거가 없는 숫자
//    ★사실 보존 검사만으로는 반쪽이다. 누락을 막으려고 넣은 지시가
//    막연한 표현을 구체 숫자로 '메우게' 만드는 것을 잡으려면 이 방향이 필요하다.
//    (실측: 입력 '다음주 화요일' → 출력 '2024년 5월 21일')
//    ★개조식 번호(`1.` `2.` `(3)` `가.`)를 지어낸 숫자로 세면 안 된다 — 회의 안건은
//      프롬프트가 번호 매기기를 **요구**한다. 줄머리 번호를 걷어낸 뒤에 센다.
//      (2026-08-26: 안 걷었더니 전 설정이 24/24 '지어냄'으로 나왔다 — 검사가 무의미해진다.)
//      ★마크다운을 먼저 걷어야 한다 — '**1. 회의 개요**' 는 줄머리가 '*' 라 번호 정규식이 빗나간다.
//        (안 걷었더니 마크다운을 뱉는 설정만 '지어냄'이 21/23 으로 부풀었다.)
const stripListMarkers = (out) => (out || '')
    .split('\n')
    .map((l) => l
        .replace(/[*#]+/g, '')                                    // 마크다운 기호 제거
        .replace(/^\s*(?:\(?\d+\)?[.)]|\d+\s*[.)]|[①-⑳])\s*/, '')) // 그 뒤 줄머리 번호
    .join('\n');

//      ★한글 단위(천·만·억)를 편 값도 근거 있는 숫자다 — 입력 '5천만원' 을 출력이
//        '5,000만원'/'50,000,000원' 으로 적는 건 표기 변환이지 지어낸 게 아니다.
//        ceiling: '삼천만원' 같은 순한글 수사는 안 편다. 실사용 메모에 거의 안 나와서 뒀다 —
//        나오면 그때 확장할 것.
const expandKoreanUnits = (s) => {
    const out = new Set();
    for (const m of (s || '').replace(/,/g, '').matchAll(/(\d+)\s*(천|만|억)/g)) {
        const n = Number(m[1]);
        const mul = m[2] === '천' ? 1e3 : m[2] === '만' ? 1e4 : 1e8;
        out.add(String(n * mul));
        out.add(String(n * mul / 1e4));   // '5천만' → 만원 단위로 5000
    }
    return [...out];
};

const invented = (src, out) => {
    const ok = new Set(numsOf(src, 1));
    for (const n of [...ok]) ok.add(String(Number(n) * 10000));   // 만원 표기
    for (const n of expandKoreanUnits(src)) ok.add(n);
    const got = [...new Set((stripListMarkers(out).replace(/,/g, '').match(/\d+/g) || []))];
    return got.filter((n) => !ok.has(n));
};

// ③ 마크다운 오염: 결과는 textarea 로 들어가고 문서에선 변환되지 않는다.
//    formatIndent() 는 HTML 이스케이프만 한다 — 별표가 글자 그대로 인쇄된다.
const markdown = (out) => {
    const x = out || ''; const h = [];
    if (/\*\*/.test(x)) h.push('**굵게**');
    if (/^\s*\*\s+/m.test(x)) h.push('* 불릿');
    if (/^\s*#{1,6}\s/m.test(x)) h.push('# 제목');
    if (/^\s*```/m.test(x)) h.push('```코드');
    return h;
};

// ④-doc 공문 형식: 프롬프트가 '반드시'라고 못박은 것만
const DOC_ENDING = '하고자 하오니 아래 사항을 검토 후 승인하여 주시기 바랍니다.';
const docForm = (t) => {
    const s = (t || '').trim();
    return {
        단일문단: !/\n/.test(s),
        지정종결: s.endsWith(DOC_ENDING),
        상투시작없음: !/^위와\s*같이/.test(s),
        설명서두없음: !/^(다음은|아래는|결과|출력)/.test(s),
    };
};

// ④-meet 회의 안건 형식: 개조식인가 / 설명 서두를 붙였나
const meetForm = (t) => {
    const lines = (t || '').split('\n').filter((l) => l.trim());
    const listy = lines.filter((l) => /^\s*(\d+[.)]|[-*·•]|[가-힣][.)]|\(\d+\)|[①-⑳])/.test(l)).length;
    return {
        개조식: listy >= 2,
        설명서두없음: !/^(다음은|아래는|입력하신|요청하신|회의 안건은 다음)/.test((t || '').trim()),
        빈결과아님: (t || '').trim().length > 20,
    };
};

// ⑤-meet 사담 배제: 프롬프트가 시킨 일. 케이스에 일부러 심어 둔 잡담이 남았나
const CHATTER = [/감기 조심/, /점심 뭐/, /커피 마심/, /어쩔수없/, /억울/, /ㅎㅎ/, /서운/, /분위기/];
const chatter = (out) => CHATTER.filter((re) => re.test(out || '')).map((re) => String(re).slice(1, -1));

// ══════════════════════════════════════════════════════════════════════
// 호출
// ══════════════════════════════════════════════════════════════════════
async function call({ model, text, system, temperature, thinkingBudget }) {
    const gc = { temperature, maxOutputTokens: 8192 };
    if (thinkingBudget !== undefined && thinkingBudget !== null) gc.thinkingConfig = { thinkingBudget };
    const body = { contents: [{ parts: [{ text }] }], generationConfig: gc };
    if (system) body.systemInstruction = { parts: [{ text: system }] };

    const t0 = Date.now();
    // ECONNRESET 이 드물게 난다(§4.11 함정) — 한 번은 조용히 다시 던진다
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            const res = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GK}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Referer: REFERER },
                    body: JSON.stringify(body),
                    signal: AbortSignal.timeout(120000),
                });
            const j = await res.json();
            if (!res.ok) {
                const why = ((j.error || {}).message || String(res.status)).slice(0, 70);
                return { ms: Date.now() - t0, err: why };
            }
            const u = j.usageMetadata || {};
            return {
                ms: Date.now() - t0,
                out: (j.candidates?.[0]?.content?.parts || []).map((p) => p.text).filter(Boolean).join('').trim(),
                think: u.thoughtsTokenCount || 0,
                outTok: u.candidatesTokenCount || 0,
            };
        } catch (e) {
            if (attempt === 2) return { ms: Date.now() - t0, err: String(e.message).slice(0, 70) };
        }
    }
}

// ══════════════════════════════════════════════════════════════════════
// 설정 — 무엇과 무엇을 견주나
// ══════════════════════════════════════════════════════════════════════
const withClause = (tpl, clause) => tpl.replace('- 결과물만 출력 (설명 없이)', '- 결과물만 출력 (설명 없이)' + clause);

const DOC_RUNS = [
    { name: `${HIGH} · 지금 배포본`, model: HIGH, tpl: DOC_TEMPLATE },
    { name: `${LITE} · 그대로`, model: LITE, tpl: DOC_TEMPLATE },
    { name: `${LITE} · 순진한 절(환각 유발 · 반례)`, model: LITE, tpl: withClause(DOC_TEMPLATE, KEEP_NAIVE) },
    { name: `${LITE} · 후보(날짜 뺌+지어내기 금지)`, model: LITE, tpl: withClause(DOC_TEMPLATE, KEEP_SAFE) },
];

const MEET_RUNS = [
    { name: `${HIGH} · 지금 배포본`, model: HIGH, sys: MEET_SYSTEM },
    { name: `${LITE} · 그대로`, model: LITE, sys: MEET_SYSTEM },
    { name: `${LITE} · 후보(사실보존+평문)`, model: LITE, sys: MEET_SYSTEM + KEEP_SAFE.replace(/\n- /g, ' ') + PLAIN },
];

// ══════════════════════════════════════════════════════════════════════
// 실행
// ══════════════════════════════════════════════════════════════════════
const pad = (s, n) => String(s).padEnd(n);
const num = (s, n) => String(s).padStart(n);

async function runMode(label, cases, runs, opts) {
    const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
    const active = only ? runs.filter((r) => only.test(r.name)) : runs;
    const T = {};
    for (const r of active) T[r.name] = { ms: [], n: 0, formOk: 0, lost: 0, numTot: 0, inv: 0, md: 0, chat: 0, think: [], notes: [] };

    console.log('\n' + '█'.repeat(78));
    console.log(`█  ${label}   케이스 ${cases.length}개 × ${REPEAT}회 × 설정 ${active.length}개 = ${cases.length * REPEAT * active.length}호출`);
    console.log('█'.repeat(78));

    for (let i = 0; i < cases.length; i++) {
        const c = cases[i];
        console.log('\n' + '═'.repeat(78));
        console.log(`[${i + 1}/${cases.length}] ${c.t}`);
        console.log(`입력: ${c.s.replace(/\n/g, ' ⏎ ').slice(0, 150)}${c.s.length > 150 ? '…' : ''}`);
        console.log('═'.repeat(78));

        for (const r of active) {
            for (let rep = 0; rep < REPEAT; rep++) {
                const req = opts.mode === 'doc'
                    ? { model: r.model, text: r.tpl.replace('${original}', c.s), temperature: 0.7 }
                    : { model: r.model, text: c.s, system: r.sys, temperature: MEET_TEMP };
                const o = await call(req);
                const t = T[r.name];
                t.ms.push(o.ms);
                if (o.err) { console.log(`\n── ${r.name} #${rep + 1}   ✘ ${o.err}`); t.notes.push(`${c.t}#${rep + 1} 실패:${o.err}`); continue; }

                const form = opts.mode === 'doc' ? docForm(o.out) : meetForm(o.out);
                const formBad = Object.entries(form).filter(([, v]) => !v).map(([k]) => k);
                const lost = lostFacts(c.s, o.out);
                const inv = invented(c.s, o.out);
                const md = markdown(o.out);
                const ch = opts.mode === 'meet' ? chatter(o.out) : [];

                t.n++; if (!formBad.length) t.formOk++;
                t.numTot += numsOf(c.s).length; t.lost += lost.length;
                if (inv.length) { t.inv++; t.notes.push(`${c.t}#${rep + 1} 지어냄:${inv.join(',')}`); }
                if (md.length) t.md++;
                if (ch.length) { t.chat++; t.notes.push(`${c.t}#${rep + 1} 사담:${ch.join(',')}`); }
                if (lost.length) t.notes.push(`${c.t}#${rep + 1} 누락:${lost.join(',')}`);
                t.think.push(o.think);

                console.log(`\n── ${r.name} #${rep + 1}   (${o.ms}ms · ${o.out.length}자${o.think ? ' · thinking ' + o.think : ''})`);
                console.log(`   형식 ${formBad.length ? '✘ ' + formBad.join(',') : '✔'}`
                    + `   사실 ${lost.length ? '✘ 누락[' + lost.join(',') + ']' : '✔'}`
                    + `   지어냄 ${inv.length ? '✘ [' + inv.join(',') + ']' : '✔'}`
                    + `   마크다운 ${md.length ? '✘ ' + md.join(',') : '✔'}`
                    + (opts.mode === 'meet' ? `   사담 ${ch.length ? '✘ ' + ch.join(',') : '✔'}` : ''));
                if (SHOW_ALL || rep === 0) console.log(o.out.split('\n').map((l) => '   │ ' + l).join('\n'));
            }
        }
    }

    console.log('\n' + '═'.repeat(78));
    console.log(`요약 · ${label}`);
    console.log('  (형식·사실·지어냄·마크다운·사담은 객관 채점 — 문체는 위 본문을 직접 읽고 판단할 것)');
    console.log('═'.repeat(78));
    for (const r of active) {
        const t = T[r.name];
        if (!t.n) { console.log(`  ${r.name} — 전부 실패`); continue; }
        const ms = [...t.ms].sort((a, b) => a - b);
        const th = Math.round(t.think.reduce((a, b) => a + b, 0) / t.think.length);
        console.log(`\n  ${r.name}`);
        console.log(`    형식 ${num(t.formOk + '/' + t.n, 7)}   사실누락 ${num(t.lost + '/' + t.numTot, 7)}`
            + `   지어냄 ${num(t.inv + '/' + t.n, 7)}   마크다운 ${num(t.md + '/' + t.n, 7)}`
            + (opts.mode === 'meet' ? `   사담 ${num(t.chat + '/' + t.n, 7)}` : ''));
        console.log(`    지연 중앙 ${ms[Math.floor(ms.length / 2)]}ms · 최대 ${ms[ms.length - 1]}ms${th ? ` · thinking 평균 ${th}토큰` : ''}`);
        if (t.notes.length) console.log(`    └ ${t.notes.slice(0, 8).join('  ')}${t.notes.length > 8 ? ` …외 ${t.notes.length - 8}건` : ''}`);
    }
    return T;
}

if (MODE === 'doc' || MODE === 'both') await runMode('공문 다듬기 (ai.js)', DOC_CASES, DOC_RUNS, { mode: 'doc' });
if (MODE === 'meet' || MODE === 'both') await runMode('회의 안건 생성 (meetings.js)', MEET_CASES, MEET_RUNS, { mode: 'meet' });
console.log();
