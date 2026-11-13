// 일지 문서의 곁가지(수기 ④ 지시 · 줄별 meta)가 인쇄·줄 수정·줄 삭제에서 살아남는가 — 2-22 ④⑤⑥ (2026-09-22)
//
//   node scripts/check-directive-meta.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-directive-meta.mjs --mutate   고친 곳을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//   MUT=4|5|6 node scripts/check-directive-meta.mjs  그 머테이션 하나를 정상 모드처럼(실패 경로·종료코드 확인용)
//
// ④ 표준일지 인쇄 — textarea 의 현재 값은 outerHTML 에 안 실린다. 인쇄본 ④칸에 적은 지시 대신
//    입력 예시 문구(placeholder)가 찍혔다. 값만 옮기면 칸이 3줄 높이로 고정이라 4줄째부터 잘렸다 —
//    ★잘림은 HTML 에 글자가 있는지로는 안 보인다(잘린 판도 글자는 다 있었다). 인쇄 매체로 렌더해서 넘침을 잰다.
// ⑤ 오늘 적기에서 그날 마지막 줄을 지우면 수기 ④ 까지 문서째 지워졌다.
// ⑥ 오늘 적기에서 줄을 고치면 그 줄의 meta(분류·위치·적은 시각)가 옛 글자에 남아 끊겼다.
// 가짜 Firestore · 함수 가로채기는 lib/fake-app.mjs. 문장은 전부 지어낸 예시다(실사용 현장 데이터 아님).
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
// 머테이션 — [이름, 파일, 고친 뒤 글자, 되돌린 글자]. 이름이 같은 머리의 검사가 빨개져야 한다.
const MUTS = [
    ['④', 'stdlog.js', '<body>${printEl.outerHTML}</body>', '<body>${docEl.outerHTML}</body>'],
    ['④', 'stdlog.js', 'min-height:calc(5.4em + 22px)', 'height:calc(5.4em + 22px);overflow:hidden'],   // 칸 높이를 다시 고정
    ['⑤', 'today.js', '|| data.inspection || data.directive)', '|| data.inspection)'],
    ['⑥', 'today.js', "lines.join('\\n'), ...meta, timestamp", "lines.join('\\n'), timestamp"],
];
// 한글 인자는 콘솔에서 깨져서 숫자로 받는다
const ONLY = process.env.MUT ? MUTS.find((m) => m[0] === '①②③④⑤⑥'[Number(process.env.MUT) - 1]) : null;

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1));
    const R = await app.page.evaluate(async () => {
        const dom = await import('/js/utils/dom.js');
        const today = await import('/js/features/today.js');
        const stdlog = await import('/js/features/stdlog.js');
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const T = window.__T, doc = () => window.__doc(T);
        const item = (o) => ({ kind: '일지', location: '', dateOffset: 0, dateISO: null, ask: '', category: '기타', ...o });
        const printOnce = (val) => {
            let printed = '';
            const realOpen = window.open;
            window.open = () => ({ document: { open() {}, write: (s) => { printed += s; }, close() {} }, focus() {}, print() {}, set onload(f) {} });
            document.getElementById('stdlogDirective').value = val;
            stdlog.printStdLog();
            window.open = realOpen;
            const box = document.createElement('div');
            box.innerHTML = printed.slice(printed.indexOf('<body>') + 6, printed.lastIndexOf('</body>'));
            const t = box.querySelector('#stdlogDirective');
            const live = document.getElementById('stdlogDirective');
            return { text: t ? t.textContent : null, ph: t ? t.getAttribute('placeholder') : '④칸 없음',
                     liveText: live.textContent, livePh: live.getAttribute('placeholder'), html: printed };
        };
        const L1 = '옥상 배수구 낙엽 제거', L2 = '3층 복도등 2개 교체', L2e = '3층 복도등 3개 교체', L3 = '지하 주차장 순찰';
        const MANUAL = '관리단 회장 — 옥상 방수 견적 3곳 받아 다음 회의에 보고';
        const LONG = ['1. 관리단 회장 — 옥상 방수 견적', '2. 구청 — 외벽 균열 회신', '3. 소방서 — 지적 2건 조치',
            '4. 본사 — 보고서 양식 변경', '5. 부회장 — 차단기 견적 비교', '6. 관리단 — 충당금 인상안 검토'];
        const out = { L1, L2, L2e, MANUAL, LONG };

        // 1) 저장 — 두 줄, 줄마다 분류·위치가 meta 로 남는다
        await window.__say('옥상 배수구 낙엽 치웠고 3층 복도등 2개 갈았어',
            { op: 'add', items: [item({ summary: L1, category: '청소·조경', location: '옥상' }), item({ summary: L2, category: '전기설비', location: '3층 복도' })] });
        await today.autoCommitPending(); await sleep(300);
        out.저장 = { content: doc()?.content ?? null, meta: doc()?.meta ?? null };
        // 2) 수기 ④ 저장
        await stdlog.onStdLogTabEnter(T);
        const ta = document.getElementById('stdlogDirective');
        ta.value = MANUAL;
        await stdlog.saveStdLogDirective(ta);
        out.수기 = doc()?.directive ?? null;
        // 3) 인쇄 — 지시 있는 날 / 지시가 빈 날 / 긴 지시
        out.인쇄 = printOnce(MANUAL);
        out.인쇄빈날 = printOnce('');
        out.인쇄긴 = printOnce(LONG.join('\n'));
        // 4) 말로 줄 수정 — 그 줄의 meta 가 따라가야 한다
        dom.changeTab('tabToday', null);
        await window.__say('아까 복도등 3개로 고쳐줘', { op: 'edit', ref: '복도등', newText: L2e });
        out.수정확인 = await window.__confirm();
        out.수정 = { content: doc()?.content ?? null, meta: doc()?.meta ?? null };
        // 5) 첫 줄 삭제(마지막 줄 아님)
        await window.__say('낙엽 거 지워', { op: 'delete', ref: '낙엽' });
        out.삭제1확인 = await window.__confirm();
        out.삭제1 = doc() ? { content: doc().content } : null;
        // 6) 마지막 줄 삭제 — 수기 ④ 가 있으니 문서가 남아야 한다
        await window.__say('복도등 거 지워', { op: 'delete', ref: '복도등' });
        out.삭제2확인 = await window.__confirm();
        out.삭제2 = doc() ? { content: doc().content, directive: doc().directive ?? null } : null;
        // 7) 대조군 — 수기 ④ 를 비운 날은 예전처럼 마지막 줄과 함께 문서가 지워진다
        await stdlog.onStdLogTabEnter(T);
        const ta2 = document.getElementById('stdlogDirective');
        ta2.value = '';
        await stdlog.saveStdLogDirective(ta2);
        dom.changeTab('tabToday', null);
        await window.__say('지하 주차장 순찰했어', { op: 'add', items: [item({ summary: L3, category: '점검·순찰', location: '지하 주차장' })] });
        await today.autoCommitPending(); await sleep(300);
        out.대조저장 = doc()?.content ?? null;
        await window.__say('순찰 거 지워', { op: 'delete', ref: '순찰' });
        out.대조확인 = await window.__confirm();
        out.대조 = doc() ? { content: doc().content, directive: doc().directive ?? null } : null;
        return out;
    });
    // 인쇄 창 HTML 을 인쇄 매체 · A4 본문 폭(190mm ≈ 718px)으로 렌더해 ④칸이 넘치는지(=잘리는지) 잰다
    const pp = await app.page.context().newPage();
    await pp.setViewportSize({ width: 718, height: 1000 });
    await pp.setContent(R.인쇄긴.html, { waitUntil: 'load' });
    await pp.emulateMedia({ media: 'print' });
    const clip = await pp.evaluate(() => {
        const e = document.getElementById('stdlogDirective');
        return e ? { overflow: e.scrollHeight - e.clientHeight, text: e.textContent } : null;
    });
    await pp.close();
    const errs = app.errs, hit = app.hit();
    await app.close();

    const metaOf = (m, line) => (Array.isArray(m) ? m.find((x) => x && x.line === line) : undefined);
    const lines = (s) => String(s ?? '').split('\n').filter(Boolean);
    const before = metaOf(R.저장.meta, R.L2);
    const after = metaOf(R.수정.meta, R.L2e);
    const checks = [
        ['준비 · 두 줄 저장 + meta', lines(R.저장.content).join('|') === `${R.L1}|${R.L2}` && !!before && before.cat === '전기설비', R.저장],
        ['준비 · 수기 ④ 저장', R.수기 === R.MANUAL, R.수기],
        ['④ 인쇄본 ④칸 = 적은 지시', R.인쇄.text === R.MANUAL, R.인쇄.text],
        ['④ 인쇄본에 예시 문구 없음(지시 있는 날)', R.인쇄.ph === null, R.인쇄.ph],
        ['④ 인쇄본에 예시 문구 없음(지시 빈 날)', R.인쇄빈날.ph === null && R.인쇄빈날.text === '', { text: R.인쇄빈날.text, ph: R.인쇄빈날.ph }],
        ['④ 화면 textarea 는 그대로(내용 비움 · 예시 문구 유지)', R.인쇄.liveText === '' && !!R.인쇄.livePh, { liveText: R.인쇄.liveText, livePh: R.인쇄.livePh }],
        ['④ 긴 지시(6줄) — 인쇄 렌더에서 칸이 넘치지 않고 6줄 전부', !!clip && clip.overflow <= 1 && R.LONG.every((l) => clip.text.includes(l)), clip],
        ['⑥ 고친 줄이 본문에(옛 줄 없음)', R.수정확인 && lines(R.수정.content).includes(R.L2e) && !lines(R.수정.content).includes(R.L2), R.수정.content],
        ['⑥ meta 가 고친 줄로 — 분류·위치·시각 유지', !!after && after.cat === '전기설비' && after.loc === '3층 복도' && after.at === before?.at, after],
        ['⑥ 옛 줄 meta 없음 · 다른 줄 meta 그대로', !metaOf(R.수정.meta, R.L2) && JSON.stringify(metaOf(R.수정.meta, R.L1)) === JSON.stringify(metaOf(R.저장.meta, R.L1)), R.수정.meta],
        ['⑤ 첫 줄 삭제 — 문서 유지 · 남은 줄', R.삭제1확인 && R.삭제1 && lines(R.삭제1.content).join('|') === R.L2e, R.삭제1],
        ['⑤ 마지막 줄 삭제 — 수기 ④ 있는 날은 문서가 남는다', R.삭제2확인 && !!R.삭제2 && R.삭제2.directive === R.MANUAL && !String(R.삭제2.content ?? '').trim(), R.삭제2],
        ['⑤ 대조 — 수기 ④ 없는 날은 예전처럼 문서가 지워진다', R.대조저장 !== null && R.대조확인 && R.대조 === null, { 저장: R.대조저장, 삭제후: R.대조 }],
        ['페이지 예외 0', errs.length === 0, errs],
    ];
    return { checks, hit };
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!MUTATE) {
            const { checks } = await run(browser, ONLY);
            let bad = 0;
            for (const [name, ok, detail] of checks) {
                if (!ok) bad++;
                console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '\n      ' + JSON.stringify(detail).slice(0, 400)}`);
            }
            console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${checks.length}항목)`);
            process.exitCode = bad ? 1 : 0;
            return;
        }
        let missed = 0;
        for (const mut of MUTS) {
            const { checks, hit } = await run(browser, mut);
            const red = checks.filter(([name, ok]) => name.startsWith(mut[0]) && !ok).map(([name]) => name);
            const ok = hit && red.length > 0;
            if (!ok) missed++;
            console.log(`${ok ? '잡힘' : '★놓침'}  머테이션 ${mut[0]} (${mut[1]})${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  빨개진 검사: ${red.join(' / ') || '없음'}`);
        }
        console.log(`\n  ${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
