// 오늘 적기 → (저장 없이) 표준일지 — 방금 쓴 줄이 첫 화면·하루 인쇄에 나오는가.
//   node scripts/check-stdlog-after-autosave.mjs [--mutation redraw|print]
// 2026-11-21 Codex 실측: 적기만 누르고 탭을 옮기면 자동 저장이 배경에서 끝나기 전에 표준일지가 DB 를 읽어
//   첫 화면·하루 인쇄 0/7. 실제 앱 코드 + 가짜 Firestore 에서 분류 응답을 붙잡아 그 순서를 그대로 만든다.
//   ①저장 중 인쇄 차단 ②저장 뒤 다시 그리기 ③지시 칸 작성 중엔 안 지우고 인쇄 차단 ④옛 모양 일지(필드 없음) 그대로 표시
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const kind = process.argv[process.argv.indexOf('--mutation') + 1];
const mutations = {
    redraw: ['stdlog.js', "onStdLogTabEnter(state.stdlogDate).catch(e => console.error('표준일지 다시 읽기 실패:', e));", ';'],
    print: ['stdlog.js', 'if (todaySaveBlocksPrint()) return;', ';'],
};

async function main() {
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    let app;
    try {
        app = await openFakeApp(browser, mutations[kind] || null);
        const noon = new Date(); noon.setHours(12, 0, 0, 0);
        const YDAY = new Date(noon.getTime() - 864e5).toLocaleDateString('sv-SE');   // §8-11 — 실행일 기준
        const out = await app.page.evaluate(async ({ YDAY }) => {
            const today = await import('/js/features/today.js');
            const stdlog = await import('/js/features/stdlog.js');
            const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
            const item = (o) => ({ kind: '일지', location: '', dateOffset: 0, dateISO: null, ask: '', category: '기타', ...o });
            const work = () => document.getElementById('stdlogWork').textContent;
            const modalOpen = () => document.getElementById('uiModal')?.style.display !== 'none';
            const closeModal = () => document.getElementById('modalConfirm')?.click();
            const opened = [];
            window.open = () => { const w = { closed: false, html: '', document: { open() { w.html = ''; }, write(s) { w.html += s; }, close() {}, getElementById() { return null; } }, focus() {}, print() {}, close() { w.closed = true; } }; opened.push(w); return w; };
            // 분류 응답을 붙잡는다 — '적기'를 누르고 응답이 오기 전에 탭을 옮기는 실사용 순서
            let release; const gate = new Promise((r) => { release = r; });
            const fetch0 = window.fetch;
            window.fetch = async (url, opt) => {
                if (String(url).includes('geminiText') && !String(opt?.body).includes('warmup')) await gate;
                return fetch0(url, opt);
            };
            const goStdLog = () => document.querySelector('[data-action="changeTab"][data-tab="tabStdLog"]').click();
            const r = {};

            // ④ 옛 모양 일지 — inspection·meta·directive 필드가 없는 문서
            window.__rows('workLogs').push({ _id: 'old', date: YDAY, content: '- 지하 주차장 순찰' });
            await stdlog.onStdLogTabEnter(YDAY);
            r.oldShape = work().includes('지하 주차장 순찰');

            // 1. 오늘 적기 → 응답 전에 표준일지로
            const LINE = '옥상 배수구 낙엽 제거';
            window.__model = { op: 'add', items: [item({ summary: LINE, category: '청소·조경', location: '옥상' })] };
            document.getElementById('todayInput').value = '옥상 배수구 낙엽 치웠어';
            const sending = today.sendTodayMsg();
            await sleep(50);
            goStdLog();
            for (let i = 0; i < 60 && document.getElementById('stdlogWork').textContent.includes('확인하는 중'); i++) await sleep(50);
            r.missingBeforeSave = !work().includes(LINE);   // 재현 확인 — 저장 전이라 없는 게 맞다
            const n0 = opened.length; stdlog.printStdLog();
            r.printBlockedWhileSaving = opened.length === n0 && modalOpen();
            closeModal();

            // 2. 응답을 풀면 저장 → 다시 그리기
            release(); await sending;
            for (let i = 0; i < 80 && !work().includes(LINE); i++) await sleep(50);
            r.saved = (window.__doc(window.__T)?.content || '').includes(LINE);
            r.redrawnAfterSave = work().includes(LINE);
            const n1 = opened.length; stdlog.printStdLog();
            r.printHasLine = opened.length === n1 + 1 && opened.at(-1).html.includes(LINE);

            // 3. 지시 칸을 쓰는 중에 저장이 끝나면 칸을 지우지 않고 인쇄를 막는다
            document.querySelector('[data-action="changeTab"][data-tab="tabToday"]')?.click();
            await sleep(200);
            const LINE2 = '3층 복도등 2개 교체';
            window.__model = { op: 'add', items: [item({ summary: LINE2, category: '전기설비', location: '3층 복도' })] };
            let release2; const gate2 = new Promise((z) => { release2 = z; });
            window.fetch = async (url, opt) => {
                if (String(url).includes('geminiText') && !String(opt?.body).includes('warmup')) await gate2;
                return fetch0(url, opt);
            };
            document.getElementById('todayInput').value = '3층 복도등 2개 갈았어';
            const sending2 = today.sendTodayMsg();
            await sleep(50);
            goStdLog();
            for (let i = 0; i < 60 && document.getElementById('stdlogWork').textContent.includes('확인하는 중'); i++) await sleep(50);
            const dv = document.getElementById('stdlogDirective');
            dv.focus(); dv.value = '관리단 회장 — 쓰는 중';
            release2(); await sending2;
            for (let i = 0; i < 40 && !(window.__doc(window.__T)?.content || '').includes(LINE2); i++) await sleep(50);
            await sleep(300);
            r.directiveKept = dv.value === '관리단 회장 — 쓰는 중';
            const n2 = opened.length; stdlog.printStdLog();
            r.printBlockedWhileTyping = opened.length === n2 && modalOpen();
            closeModal();
            dv.blur();
            return r;
        }, { YDAY });
        const want = ['oldShape', 'missingBeforeSave', 'printBlockedWhileSaving', 'saved', 'redrawnAfterSave', 'printHasLine', 'directiveKept', 'printBlockedWhileTyping'];
        for (const k of want) console.log(`${out[k] ? 'PASS' : 'FAIL'}  ${k}`);
        assert.deepEqual(app.errs, [], app.errs.join('\n'));
        if (mutations[kind]) assert(app.hit(), 'mutation must apply');
        assert(want.every((k) => out[k]), JSON.stringify(out));
        console.log('전부 통과');
    } finally { await app?.close(); await browser.close(); }
}
main().catch((e) => { console.error(e.message || e); process.exitCode = 1; });
