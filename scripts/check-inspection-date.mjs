// 설비 상태가 그 상태를 말한 날짜의 일지로 가는가 — 2-22 ③ 날짜 귀속 + ① 이상 우선 + B10 (2026-09-22)
//
//   node scripts/check-inspection-date.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-inspection-date.mjs --mutate   고친 곳을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//   MUT=1..6 node scripts/check-inspection-date.mjs  그 머테이션 하나를 정상 모드처럼(실패 경로·종료코드 확인용)
//
// ③ 예전엔 설비 상태를 무조건 오늘 일지에 썼다 — "어제 승강기 점검 이상 없음"이 오늘 표준일지 ①에 찍혔다.
// ① 같은 날짜에 한 설비의 이상·정상이 같이 오면 이상을 남긴다(예전엔 뒤의 값이 덮었다).
// ★B10 날짜가 다른 같은 설비는 서로 덮지 않는다 — 한 입력 안에서도, 저장 전 연속 입력 사이에서도.
// 오늘은 예전처럼 덮어쓰고(기존 동작), 지난 날짜는 말한 설비만 바꾼다.
// 모델 응답은 검사가 정해 준다(실모델 호출 없음) · 가짜 Firestore 는 lib/fake-app.mjs · 날짜는 실행일 기준(§8-11).
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
// 머테이션 — [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['B11 의미 판정 연결', 'today.js', 'insp = [...(insp || []), ...symptomInspection(newDrafts, insp, ex.meaning)];', 'insp = insp || [];', ['B11']],
    ['B11 미확인 보존', 'today.js', 'status: x.status,', "status: x.status === '확인 필요' ? '정상' : x.status,", ['B11']],
    ['③ 날짜 귀속', 'today.js', '(groups[entryDate(slot, drafts) || getTodayStr()] ||= []).push(x);', '(groups[getTodayStr()] ||= []).push(x);', ['B1', 'B3', 'B10']],
    ['① 이상 우선', 'today.js', "if (f && !(byFac[f] && byFac[f].status === '이상' && x.status !== '이상')) {", 'if (f) {', ['B9']],
    ['B10 연속 입력 합치기', 'today.js', 'const next = { ...(state.todayInspection || {}) };', 'const next = {};', ['B10']],
    ['지난 날짜 합치기', 'today.js', 'const next = mergeInspection(cur, insp, date === getTodayStr());', 'const next = insp;', ['B5']],
];
const ONLY = process.env.MUT ? MUTS[Number(process.env.MUT) - 1] || null : null;

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1, 4));
    const fixtures = JSON.parse(readFileSync(new URL('./fixtures/record-meaning.json', import.meta.url), 'utf8'));
    await app.page.evaluate(rows => { window.__meaningFixtures = Object.fromEntries(rows.map(x => [x.text, x.fact])); }, fixtures);
    const R = await app.page.evaluate(async () => {
        const store = await import('/js/store.js');
        const today = await import('/js/features/today.js');
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const T = window.__T;
        const day = (n) => { const d = new Date(`${T}T12:00:00`); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };
        const Y1 = day(-1), Y2 = day(-2), Y4 = day(-4);
        const said = (date) => (window.__doc(date)?.inspection || []).filter((s) => s.status !== '미기재').map((s) => `${s.facility}:${s.status}`).sort().join(',');
        const reset = () => {
            for (const n of ['workLogs', 'records', 'recordRaw', 'history', 'complaints']) window.__rows(n).length = 0;
            Object.assign(store.state, { todayDrafts: [], todayInspection: null, todayInspectionSaved: null, todayMsgs: [], todayPendingRecIds: [], todayRecent: [] });
        };
        const item = (o) => ({ kind: '일지', location: '', dateOffset: 0, dateISO: null, ask: '', category: '기타', ...o });
        const ins = (facility, status, note = '') => ({ facility, status, note });
        const save = async () => { await today.autoCommitPending(); await sleep(300); };
        const out = { T, Y1, Y2, Y4 };

        // B1 과거 날짜 하나 — 줄과 설비가 같은 과거 문서로, 오늘 문서는 안 생긴다
        reset();
        await window.__say('어제 승강기 정기점검 업체 와서 점검했는데 이상 없었음',
            { op: 'add', items: [item({ summary: '승강기 정기점검 업체 방문 및 점검, 이상 없음', category: '승강기', dateOffset: -1 })], inspection: [ins('승강기', '정상')] });
        await save();
        out.B1 = { y1: said(Y1), y1Line: window.__doc(Y1)?.content || '', todayDoc: !!window.__doc(T) };

        // B2 과거+오늘 겹침(hard-6 꼴) — 어제 전체 점검 정상·기계 이상 / 오늘 기계 정상
        reset();
        await window.__say('어제 아침 건물 전체 시설물 점검했는데 전반적으로 정상이었고 기계설비 급수펌프 인버터 에러 떠서 수리 요청했음 오늘은 재발 여부 확인했고 이상 없었음',
            { op: 'add', items: [item({ summary: '건물 전체 시설물 점검 실시, 전반적으로 정상', category: '점검·순찰', dateOffset: -1 }),
                item({ summary: '급수펌프 인버터 에러 확인 및 수리 요청', category: '기계설비', dateOffset: -1 }),
                item({ summary: '재발 여부 확인, 이상 없음', category: '기계설비', dateOffset: 0 })],
              inspection: [ins('승강기', '정상'), ins('소방설비', '정상'), ins('전기설비', '정상'), ins('기계설비', '이상', '인버터 에러'), ins('기계설비', '정상')] });
        await save();
        out.B2 = { y1: said(Y1), t: said(T) };
        out.B8 = (store.state.todayInspectionSaved || []).filter((s) => s.status !== '미기재').map((s) => `${s.facility}:${s.status}`).join(',');

        // B3 과거 날짜 둘 — 서로 안 섞인다
        reset();
        await window.__say('그저께 소방 수신반 점검했는데 이상 없었고 어제는 엘리베이터가 멈춰서 업체 불러 조치했음',
            { op: 'add', items: [item({ summary: '소방 수신반 점검, 이상 없음', category: '소방설비', dateOffset: -2 }),
                item({ summary: '엘리베이터 멈춤, 업체 불러 조치', category: '승강기', dateOffset: -1 })],
              inspection: [ins('소방설비', '정상'), ins('승강기', '이상', '멈춤')] });
        await save();
        out.B3 = { y2: said(Y2), y1: said(Y1), todayDoc: !!window.__doc(T) };

        // B4 오늘만 — 예전 그대로(4칸 정상), 오늘 두 번째 저장은 예전처럼 덮어쓴다
        reset();
        await window.__say('오늘 시설물 점검 다 정상이야',
            { op: 'add', items: [item({ summary: '시설물 점검 전부 정상 확인', category: '점검·순찰' })], inspection: ['승강기', '소방설비', '기계설비', '전기설비'].map((f) => ins(f, '정상')) });
        await save();
        const first = said(T);
        await window.__say('오늘 기계실 펌프 압력이 낮아서 보충했음',
            { op: 'add', items: [item({ summary: '기계실 펌프 압력 낮아 보충', category: '기계설비' })], inspection: [ins('기계설비', '이상', '압력 낮음')] });
        await save();
        out.B4 = { first, second: said(T) };

        // B5 지난 날짜에 이미 설비가 있으면 말한 설비만 바꾼다
        reset();
        window.__rows('workLogs').push({ _id: 'wl-y1', date: Y1, content: '어제 적어 둔 줄', inspection: [ins('전기설비', '정상'), ins('소방설비', '정상')] });
        await window.__say('어제 기계설비 압력이 낮아서 보충했음',
            { op: 'add', items: [item({ summary: '기계설비 압력 낮아 보충', category: '기계설비', dateOffset: -1 })], inspection: [ins('기계설비', '이상', '압력 낮음')] });
        await save();
        out.B5 = said(Y1);

        // B6 그날 일지 문서가 없으면(그날 초안이 민원뿐) 빈 일지 문서를 만들어 설비를 넣는다
        reset();
        await window.__say('어제 908호 배수 지연 민원 들어왔는데 공용 배관이 막혀 있었음',
            { op: 'add', items: [item({ kind: '민원', summary: '908호 배수 지연 민원, 공용 배관 막힘', category: '기계설비', location: '908호', dateOffset: -1 })],
              inspection: [ins('기계설비', '이상', '공용 배관 막힘')] });
        await save();
        out.B6 = { y1: said(Y1), content: window.__doc(Y1)?.content ?? null };

        // B7 사흘 이상 지난 날짜 — 자동 저장은 멈추고, 확인한 뒤에만 그 날짜로 쓴다
        reset();
        const md = `${Number(Y4.slice(5, 7))}월 ${Number(Y4.slice(8, 10))}일`;
        await window.__say(`${md} 소방 점검했는데 이상 없었음`,
            { op: 'add', items: [item({ summary: '소방 점검, 이상 없음', category: '소방설비', dateISO: Y4 })], inspection: [ins('소방설비', '정상')] });
        await save();
        const beforeConfirm = said(Y4);
        await today.saveTodayDraft();
        const asked = await window.__confirm();
        await sleep(300);
        out.B7 = { beforeConfirm, asked, after: said(Y4) };

        // B9 ① 같은 날짜에 이상·정상이 같이 오면 이상(예전엔 뒤의 정상이 덮었다)
        reset();
        await window.__say('오늘 펌프 에러 떠서 리셋했더니 이상 없음',
            { op: 'add', items: [item({ summary: '펌프 에러 확인 후 리셋, 이상 없음', category: '기계설비' })], inspection: [ins('기계설비', '이상', '에러'), ins('기계설비', '정상')] });
        await save();
        out.B9 = said(T);

        // B10-a 한 입력 안 — 같은 설비라도 날짜가 다르면 따로
        reset();
        await window.__say('어제 승강기 정기점검 이상 없었고 오늘은 승강기가 멈춰서 업체 불렀음',
            { op: 'add', items: [item({ summary: '승강기 정기점검, 이상 없음', category: '승강기', dateOffset: -1 }),
                item({ summary: '승강기 멈춤, 업체 호출', category: '승강기', dateOffset: 0 })],
              inspection: [ins('승강기', '정상'), ins('승강기', '이상', '멈춤')] });
        await save();
        out.B10a = { y1: said(Y1), t: said(T) };

        // B10-b 저장 전 연속 입력(사흘 이상 과거가 섞여 자동 저장이 멈춘 경우) — 뒤 입력이 앞 날짜를 덮지 않는다
        reset();
        await window.__say(`${md} 승강기 점검했는데 이상 없었음`,
            { op: 'add', items: [item({ summary: '승강기 점검, 이상 없음', category: '승강기', dateISO: Y4 })], inspection: [ins('승강기', '정상')] });
        await window.__say('오늘 승강기가 멈춰서 업체 불렀음',
            { op: 'add', items: [item({ summary: '승강기 멈춤, 업체 호출', category: '승강기' })], inspection: [ins('승강기', '이상', '멈춤')] });
        const pending = Object.keys(store.state.todayInspection || {}).sort().join(',');
        await today.saveTodayDraft();
        const asked2 = await window.__confirm();
        await sleep(300);
        out.B10b = { pending, asked: asked2, y4: said(Y4), t: said(T) };

        // 의미 판정의 사실 관계를 저장에 연결하는 검사. 의미 자체의 정확도는 별도 실모델 검사로 잰다.
        const inputs = [
            ['배관 누수 확인됐지만 펌프 소음 없음', '기계설비:이상'],
            ['배관 누수 발생했으나 펌프 소음 없음', '기계설비:이상'],
            ['배관 누수 확인했고 펌프 소음은 없음', '기계설비:이상'],
            ['배관 누수는 있지만 펌프 소음 없음', '기계설비:이상'],
            ['펌프 소음은 없지만 배관 누수 있음', '기계설비:이상'],
            ['기계실 펌프 누수와 소음 모두 없음', '기계설비:정상'],
            ['기계실 펌프 누수나 소음 없음', '기계설비:정상'],
            ['배관 누수는 있었지만 수리 후 현재 정상', '기계설비:정상'],
            ['배관 누수인지 결로인지 미확인', '기계설비:확인 필요'],
        ];
        out.B11 = [];
        for (const [text, expected] of inputs) {
            reset();
            await window.__say(text, { op: 'add', items: [item({ summary: text, category: '기계설비' })] });
            await save();
            out.B11.push({ text, expected, actual: said(T), note: window.__doc(T)?.inspection?.find(x => x.facility === '기계설비')?.note });
        }
        // 통신 실패를 정상으로 바꾸지 않고 본문은 저장하며 표준일지에도 확인을 요청한다.
        reset(); window.__meaningFailure = true;
        await window.__say('기계 점검 판정 실패 시험', { op: 'add', items: [item({ summary: '기계실 펌프 상태 확인', category: '기계설비' })] });
        await save();
        const stdlog = await import('/js/features/stdlog.js');
        await stdlog.onStdLogTabEnter(T);
        out.B11failure = { status: said(T), content: window.__doc(T)?.content, display: document.getElementById('stdlogInsp').textContent, summary: document.getElementById('stdlogSummary').textContent, auto: document.getElementById('stdlogDirectiveAuto').textContent };
        window.__meaningFailure = false;
        return out;
    });
    const errs = app.errs, hit = app.hit();
    await app.close();
    const { T, Y4 } = R;
    const checks = [
        ['B1 과거 1날짜 — 줄·설비가 같은 과거 문서, 오늘 문서는 안 생김', R.B1.y1 === '승강기:정상' && R.B1.y1Line.includes('승강기') && !R.B1.todayDoc, R.B1],
        ['B2 겹침 — 어제 기계 이상·나머지 정상 / 오늘 기계 정상', R.B2.y1 === '기계설비:이상,소방설비:정상,승강기:정상,전기설비:정상' && R.B2.t === '기계설비:정상', R.B2],
        ['B3 과거 2날짜 — 그저께 소방 정상 · 어제 승강기 이상 · 오늘 문서 없음', R.B3.y2 === '소방설비:정상' && R.B3.y1 === '승강기:이상' && !R.B3.todayDoc, R.B3],
        ['B4 오늘만 — 4칸 정상(예전 그대로)', R.B4.first === '기계설비:정상,소방설비:정상,승강기:정상,전기설비:정상', R.B4],
        ['B4 오늘 두 번째 저장은 예전처럼 덮어쓴다(기존 동작)', R.B4.second === '기계설비:이상', R.B4],
        ['B5 지난 날짜 — 기존 전기·소방 유지 + 기계 이상 추가', R.B5 === '기계설비:이상,소방설비:정상,전기설비:정상', R.B5],
        ['B6 그날 일지 문서가 없으면 빈 문서에 설비', R.B6.y1 === '기계설비:이상' && R.B6.content === '', R.B6],
        ['B7 사흘 이상 과거 — 확인 전엔 안 쓰고 확인 뒤 그 날짜로', R.B7.beforeConfirm === '' && R.B7.asked && R.B7.after === '소방설비:정상', R.B7],
        ['B8 오늘 표준일지 화면값은 오늘 칸만', R.B8 === '기계설비:정상', R.B8],
        ['B9 ① 같은 날짜 이상·정상 → 이상', R.B9 === '기계설비:이상', R.B9],
        ['B10 한 입력 안 — 어제 승강기 정상 · 오늘 승강기 이상 따로', R.B10a.y1 === '승강기:정상' && R.B10a.t === '승강기:이상', R.B10a],
        ['B10 연속 입력 — 저장 전 두 날짜가 나란히 · 저장 후 각자 날짜에', R.B10b.pending === [Y4, T].sort().join(',') && R.B10b.asked && R.B10b.y4 === '승강기:정상' && R.B10b.t === '승강기:이상', R.B10b],
        ['B11 대상별 상태·부정·복구·미확인 저장', R.B11.every(x => x.expected === x.actual), R.B11],
        ['B11 실패해도 원문 저장 · 미확인은 정상으로 바꾸지 않음', R.B11failure.status === '기계설비:확인 필요' && !!R.B11failure.content && R.B11failure.display.includes('확인 필요') && R.B11failure.summary.includes('확인 필요') && R.B11failure.auto.includes('확인하지 못했습니다'), R.B11failure],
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
            const red = checks.filter(([name, ok]) => mut[4].some((p) => name.startsWith(p + ' ')) && !ok).map(([name]) => name);
            const ok = hit && red.length > 0;
            if (!ok) missed++;
            console.log(`${ok ? '잡힘' : '★놓침'}  머테이션 ${mut[0]}${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  빨개진 검사: ${red.join(' / ') || '없음'}`);
        }
        console.log(`\n  ${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
