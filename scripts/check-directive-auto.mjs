// 표준일지 ④ 지시·전달 자동 연결 — ②의 줄에서 '위에서 내려온 것'만 가리키는가 (2026-10-06)
//
//   node scripts/check-directive-auto.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-directive-auto.mjs --mutate   고친 곳을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//   MUT=1..8 node scripts/check-directive-auto.mjs   그 머테이션 하나를 정상 모드처럼(실패 경로·종료코드 확인용)
//   PW_CHROMIUM=<chrome 경로>                        Edge 대신 그 Chromium 으로(클라우드 세션 · HTTPS_PROXY 를 따른다)
//   FIREBASE_SDK_DIR=<npm firebase@10.8.1 폴더>       gstatic 이 막힌 곳에서 같은 판 SDK 를 로컬 파일로 대신 준다(검사 전용)
//
// A — 판별(stdlogDirective.js, Node 에서 바로): 양성·음성 문장 + 실사용 기준선(docs/timeline_baseline.json, 실제 기록이라 공개 저장소에는 없음) 0건.
//     ★정밀도가 먼저다. 실사용 문장은 "관리단에 보고 / 회장님께 유선 보고"처럼 위로 올린 것이 대부분이라
//     그게 ④ 에 '내려온 지시'로 찍히면 증빙 서식이 거꾸로 말한다.
// B — 화면(가짜 Firestore + 실제 앱 코드): 지난 날짜 일지를 열면 ④ 위 칸에 그 줄들만 · ②는 그대로 ·
//     수기 칸(textarea)으로 새지 않음 · 인쇄본에 실림 · 수기 저장에 섞이지 않음 · 줄 글자는 이스케이프.
// 문장은 실사용 꼴을 본떠 지어낸 예시다(상호·이름은 바꿨다). 가짜 Firestore 는 lib/fake-app.mjs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const MOD = join(ROOT, 'public', 'js', 'features', 'stdlogDirective.js');
const MUTATE = process.argv.includes('--mutate');
// 머테이션 — [머리, 파일, 고친 뒤 글자, 되돌린 글자]. 머리가 같은 검사가 빨개져야 한다.
const MUTS = [
    ['A', 'stdlogDirective.js', 'return phrases.some((m) => !RECIPIENT.test(s.slice(m.index + m[0].length)));', 'return true;'],   // 받는 쪽 판별 없음
    ['A', 'stdlogDirective.js', "const STEM = '(?:하|보|오|두|", "const STEM = '(?:[가-힣]|"],                                     // 서술 인용까지 명령꼴로
    ['A', 'stdlogDirective.js', '(?:요청|요구)\\s*(?:으로|', '(?:요청|요구)(?:|'],                                                 // '요청함'(소장이 한 것)까지 받은 것으로
    ['A', 'stdlogDirective.js', '    if (INCOMING.test(s) && ASKED.test(s)) return true;', ''],                                  // 윗선이 먼저 연락한 줄을 못 살림(2026-10-08)
    ['A', 'stdlogDirective.js', '(?:(?:께서|에서|', '(?:(?:께서|께|에서|'],                                                      // '회장님께 전화해서'(소장이 건 것)까지
    ['A', 'stdlogDirective.js', '(?!\\s*(?:함|했|하였|드림|드렸|해\\s?줌))/;', '/;'],                                         // '요청함'(소장이 한 것)까지
    ['B', 'stdlog.js', 'const auto = autoDirectives(logDoc && logDoc.content);', 'const auto = [];'],                            // 화면에 안 붙임
    ['B', 'stdlog.js', "autoEl.style.display = auto.length ? '' : 'none';", "autoEl.style.display = 'none';"],                     // 붙였는데 숨김
];
const ONLY = process.env.MUT ? MUTS[Number(process.env.MUT) - 1] : null;

// ── A. 판별 ─────────────────────────────────────────────────────────
const POS = [
    '관리단 회장님과 견적서건 보고하고 옥상 안테나교체건 알아보라함',
    '회장님이 전화로 다음달 1일부로 관리비 인상분 공고 붙이라고 하셔서 공고문 작성해서 1층 게시판에 붙임',
    '관리단 부회장님이 사무실 오셔서 지하주차장 바닥 도색건 견적 받아보라고 하심',
    '회장님께 보고하니 견적 3곳 받으라고 하심',            // 윗선이 받는 쪽으로만 나와도 높임이 말한 사람을 정한다
    '회장님 지시로 옥상 배수구 정비',
    '관리단 요청으로 주차장 차단기 점검',
    '소방서 예방점검 통보 — 10월 15일',
    '구청 시정명령 공문 접수(외벽 균열)',
    '본사에서 월간 보고서 양식 바꾸라고 연락옴',
    '부회장님 견적 받아보래서 대성도장에 연락',
    '회장님께 지시받은 옥상 방수 견적 3곳 비교',           // '께'여도 받은 것
    '건물주 요청사항: 1층 화단 정비',
    '경찰서에서 CCTV 영상 제출 요청 받음',
    '회장님께서 다음주까지 견적 받아오라 하심',
    '관리단 회장 지시사항 - 옥상 방수 견적',
    '회장님 옥상 안테나 알아보라 함',
    '회장님이 공고문 붙이래',
    // 2026-10-08 실사용 — 원문과, AI 가 다듬어 명령꼴이 사라진 줄(윗선이 먼저 연락 + 요청)
    '그리고 회장님이 전화해서 이번 주 안에 안테나 알아보라고 해서 그거 알아봐야함',
    '회장 전화 수신, 안테나 설치 관련 업체 및 내용 검토 요청 전달',
    '관리단에서 연락 와서 주차장 차단기 점검 요청',
];
const NEG = [
    // 실사용 꼴 — 위로 올린 보고·전달 (예문은 꼴만 본떠 새로 썼다)
    '관리실 인터폰 화면 먹통-관리단에 알리고 업체 점검요청함(수요일 방문약속)',
    '하늘방수 지난주 작업건 대금 회장님께 전화로 보고 후 입금',
    '관리단 회장에게 2층 상가 간판 교체 건 설명',
    '급수펌프 고장(멈춤)-> 관리단 전달/12일 교체예정',
    '시청 주차장 조사표 제출준비',
    // 방향이 위로 · 소장이 한 일
    '회장님 결재를 요청드렸음',
    '회장님께 보고하고 미화원에게 계단 청소하라고 함',      // 명령꼴이 있어도 소장이 미화원에게 한 것
    '관리단 회장에게 보고하고 직원에게 청소하라고 함',      // 붙어 나온 윗선 — 마지막 말의 조사로 판단
    '관리단 회장님과 통화 후 업체에 점검 요청함',           // '요청함' = 소장이 업체에
    '관리단에 통보함', '구청에 민원 접수', '소방서에 화재 신고', '본사에 월간 보고서 제출',
    '회장님께 공문 초안 보내드림', '관리단 회장님께 보고드림', '관리단 회장님께 지시 내용 보고함',
    // 윗선은 나오지만 지시가 아님 (2-22 오탐 ② — 방문)
    '본사 팀장 방문', '관리단이 관리실 방문함', '관리단 회장님 사무실 다녀가심', '관리단 회장님과 통화',
    '관리단 회의 참석, 옥상 방수 안건 논의', '관리단 정기회의 참석함 회의록은 오늘 작성함',
    // 서술 인용 · 비슷한 글자
    '회장님이 누수 원인은 배관이라고 하심', '회장님 감사하다고 하심', '회장님 방문, 보라색 페인트 견본 확인',
    // 윗선 없음
    '미화원에게 계단 청소하라고 함', '대성도장에 견적 요청함, 평당 3만5천원이라고 함',
    '소방시설 작동점검 업체 와서 점검함 지적사항 2건 나옴',
    // 윗선과 전화는 나오지만 내려온 게 아니다(2026-10-08 규칙 추가분의 반대편)
    '회장님께 전화해서 견적 요청 전달',                  // 소장이 건 전화
    '회장님 전화 수신, 누수 상황 보고',                  // 요청 없음
    '회장님 전화 받음, 업체에 견적 요청함',              // 요청은 소장이 업체에
];

// 모듈은 소스 글자로 받아 data: URL 로 불러온다 — 머테이션 사본도 같은 길(원본 파일은 안 건드린다).
//   public/ 의 .js 를 경로로 import 하면 Node 가 package.json 에 type 이 없다고 경고를 찍는다.
async function runA(src) {
    const m = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(src));
    const base = JSON.parse(readFileSync(join(ROOT, 'docs', 'timeline_baseline.json'), 'utf8'));
    const real = new Set();
    const walk = (x) => { if (typeof x === 'string') { if (x.includes('|')) real.add(x.split('|').slice(2).join('|')); }
        else if (x && typeof x === 'object') Object.values(x).forEach(walk); };
    walk(base);
    const realHits = [...real].filter(m.isDirectiveLine);
    const miss = POS.filter((s) => !m.isDirectiveLine(s));
    const fals = NEG.filter((s) => m.isDirectiveLine(s));
    const content = ['- 지하 주차장 순찰', '- 회장님 지시로 옥상 배수구 정비', '• 회장님 지시로 옥상 배수구 정비', '', '관리단에 보고함'].join('\n');
    const auto = m.autoDirectives(content);
    return [
        [`A 양성 ${POS.length}문장 전부 ④`, miss.length === 0, miss],
        [`A 음성 ${NEG.length}문장 전부 ④ 아님`, fals.length === 0, fals],
        [`A 실사용 기준선 ${real.size}줄 — ④ 0건(윗선이 나오는 줄은 전부 위로 올린 보고)`, real.size > 200 && realHits.length === 0, realHits],
        ['A 줄머리 기호를 떼고 같은 줄은 한 번만', JSON.stringify(auto) === JSON.stringify(['회장님 지시로 옥상 배수구 정비']), auto],
        ['A 빈 값·없는 값', m.autoDirectives('').length === 0 && m.autoDirectives(undefined).length === 0 && !m.isDirectiveLine(null), null],
    ];
}

// ── B. 화면 ─────────────────────────────────────────────────────────
async function runB(browser, mut) {
    const app = await openFakeApp(browser, mut);
    const R = await app.page.evaluate(async () => {
        const stdlog = await import('/js/features/stdlog.js');
        const T = window.__T;
        const shift = (n) => { const d = new Date(T + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };
        const PAST = shift(-5), PLAIN = shift(-3);
        const D1 = '관리단 부회장님이 사무실 오셔서 지하주차장 바닥 도색건 견적 받아보라고 하심';
        const D2 = '소방서 예방점검 통보 — 10월 15일';
        const N1 = '관리실 인터폰 화면 먹통-관리단에 알리고 업체 점검요청함';
        const N2 = '3층 복도등 2개 교체';
        const XSS = '회장님 지시로 <img src=x onerror="window.__pwn=1"> 확인';
        const TD = '회장님께 보고하니 견적 3곳 받으라고 하심';
        const MANUAL = '본사 — 10월 보고서 양식 변경';
        const rows = window.__rows('workLogs');
        rows.push({ _id: 'wl-past', date: PAST, content: [N1, '- ' + D1, N2, D2].join('\n'), directive: '' });
        rows.push({ _id: 'wl-plain', date: PLAIN, content: [N1, N2].join('\n') });
        rows.push({ _id: 'wl-xss', date: shift(-7), content: XSS });
        rows.push({ _id: 'wl-today', date: T, content: [N2, TD].join('\n') });
        const autoEl = () => document.getElementById('stdlogDirectiveAuto');
        const ta = () => document.getElementById('stdlogDirective');
        const snap = () => ({
            shown: !!autoEl() && autoEl().style.display !== 'none',
            lines: autoEl() ? [...autoEl().querySelectorAll('div:not(.stdlog-dim)')].map((d) => d.textContent) : null,
            dim: autoEl() ? (autoEl().querySelector('.stdlog-dim') || {}).textContent || '' : '',
            work: document.getElementById('stdlogWork').textContent,
            ta: ta().value, ro: ta().readOnly,
        });
        const out = { T, D1, D2, N1, N2, TD, MANUAL };
        await stdlog.onStdLogTabEnter(PAST); out.past = snap();
        // 인쇄 — 출력용 복사본에 ④ 자동 칸이 실리는가
        let printed = '';
        const realOpen = window.open;
        window.open = () => ({ document: { open() {}, write: (s) => { printed += s; }, close() {} }, focus() {}, print() {}, set onload(f) {} });
        stdlog.printStdLog();
        window.open = realOpen;
        const box = document.createElement('div');
        box.innerHTML = printed.slice(printed.indexOf('<body>') + 6, printed.lastIndexOf('</body>'));
        const pa = box.querySelector('#stdlogDirectiveAuto');
        out.print = pa ? { text: pa.textContent, hidden: pa.style.display === 'none' } : null;
        await stdlog.onStdLogTabEnter(PLAIN); out.plain = snap();
        await stdlog.onStdLogTabEnter(shift(-7)); out.xss = { ...snap(), img: autoEl().querySelectorAll('img').length, pwn: !!window.__pwn };
        // 오늘 — 수기 칸에 적고 저장해도 자동 줄은 섞이지 않는다
        await stdlog.onStdLogTabEnter(T); out.today = snap();
        ta().value = MANUAL;
        await stdlog.saveStdLogDirective(ta());
        out.saved = (window.__doc(T) || {}).directive ?? null;
        return out;
    });
    const errs = app.errs, hit = app.hit();
    await app.close();
    return [
        ['B 지난 날짜 — ④ 위 칸에 지시 두 줄만(②의 순서대로)', R.past.shown && JSON.stringify(R.past.lines) === JSON.stringify([`· ${R.D1}`, `· ${R.D2}`]), R.past.lines],
        ['B 출처 문구', R.past.dim === '②의 업무 기록에서 자동 연결', R.past.dim],
        ['B ②는 그대로(네 줄 전부)', [R.N1, R.D1, R.N2, R.D2].every((l) => R.past.work.includes(l)), R.past.work],
        ['B 수기 칸으로 안 샘 · 지난 날짜는 잠김', R.past.ta === '' && R.past.ro === true, { ta: R.past.ta, ro: R.past.ro }],
        ['B 인쇄본에 ④ 자동 칸이 실림', !!R.print && !R.print.hidden && R.print.text.includes(R.D1) && R.print.text.includes(R.D2), R.print],
        ['B 지시 없는 날 — 칸 숨김', !R.plain.shown && R.plain.lines.length === 0, R.plain],
        ['B 줄 글자는 이스케이프(태그 실행 안 됨)', R.xss.shown && R.xss.img === 0 && !R.xss.pwn, R.xss],
        ['B 오늘 — 자동 칸 표시 · 수기 저장에 안 섞임', R.today.shown && JSON.stringify(R.today.lines) === JSON.stringify([`· ${R.TD}`]) && R.saved === R.MANUAL, { lines: R.today.lines, saved: R.saved }],
        ['B 페이지 예외 0', errs.length === 0, errs],
    ].map((c) => [...c, hit]);
}

function report(checks) {
    let bad = 0;
    for (const [name, ok, detail] of checks) {
        if (!ok) bad++;
        console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '\n      ' + JSON.stringify(detail).slice(0, 400)}`);
    }
    return bad;
}

async function runAMut(mut) {
    const src = readFileSync(MOD, 'utf8');
    const hit = src.includes(mut[2]);
    return (await runA(src.replace(mut[2], mut[3]))).map((c) => [...c, hit]);
}

async function main() {
    const opts = process.env.PW_CHROMIUM
        ? { executablePath: process.env.PW_CHROMIUM,
            ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } } : {}) }
        : { channel: 'msedge' };
    const real = await chromium.launch(opts);
    // gstatic 대체 — 앱의 <script src="https://www.gstatic.com/firebasejs/10.8.1/…"> 를 같은 판 npm 파일로 응답한다.
    //   openFakeApp 이 컨텍스트를 직접 만들어서, 컨텍스트를 만드는 자리만 감싼다. 설정이 없으면 원래 브라우저 그대로.
    const sdk = process.env.FIREBASE_SDK_DIR;
    const browser = !sdk ? real : {
        newContext: async (o) => {
            const c = await real.newContext(o);
            await c.route('https://www.gstatic.com/firebasejs/**', (r) => r.fulfill({
                path: join(sdk, new URL(r.request().url()).pathname.split('/').pop()), contentType: 'text/javascript' }));
            return c;
        },
        close: () => real.close(),
    };
    try {
        const one = async (mut) => (mut
            ? (mut[0] === 'A' ? runAMut(mut) : runB(browser, mut.slice(1)))
            : [...await runA(readFileSync(MOD, 'utf8')), ...await runB(browser, null)]);
        if (!MUTATE) {
            if (ONLY) console.log(`(머테이션 ${process.env.MUT} 적용: ${ONLY[1]})`);
            const checks = ONLY ? await one(ONLY) : await one(null);
            const bad = report(checks);
            console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${checks.length}항목)`);
            process.exitCode = bad ? 1 : 0;
            return;
        }
        let missed = 0;
        for (const [i, mut] of MUTS.entries()) {
            const checks = await one(mut);
            const hit = checks.length > 0 && checks[0][3];
            const red = checks.filter(([name, ok]) => name.startsWith(mut[0]) && !ok).map(([name]) => name);
            const ok = hit && red.length > 0;
            if (!ok) missed++;
            console.log(`${ok ? '잡힘' : '★놓침'}  머테이션 ${i + 1} (${mut[0]} · ${mut[1]})${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  빨개진 검사: ${red.join(' / ') || '없음'}`);
        }
        console.log(`\n  ${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
