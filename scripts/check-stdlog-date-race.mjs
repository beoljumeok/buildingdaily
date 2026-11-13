// 표준일지 날짜 전환 경합 — 실제 앱 코드 + 가짜 Firestore 에서 조회 응답 순서를 붙잡아 재현한다.
//   node scripts/check-stdlog-date-race.mjs [--mutation clear|seq|print]
// 2026-11-13 검토: B일을 연 뒤 A일을 누르고 A일 응답을 붙잡으면 제목은 A, 본문은 B — 이때 인쇄하면 두 날짜가 섞인다.
//   그 상태로 B일을 다시 열고 A일 응답을 풀면 제목은 B, 본문은 A 로 덮였다.
// 셋을 따로 잰다(stdlog.js 의 '날짜 전환 보호 셋' 주석): ①동기 비우기 ②순번 검증 ③인쇄 가드.
//   ★①을 빼도 ②는 초록이다(결국 새 응답이 덮는다). 그 사이의 섞인 화면은 ①만 잰다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const kind = process.argv[process.argv.indexOf('--mutation') + 1];
const mutations = {
    clear: ['stdlog.js', "for (const id of ['stdlogInsp',", "if (0) for (const id of ['stdlogInsp',"],
    seq: ['stdlog.js', 'const stale = () => seq !== stdlogLoadSeq;', 'const stale = () => false;'],
    print: ['stdlog.js', "if (state.stdlogLoading) return uiAlert(", 'if (false) return uiAlert('],
};

async function main() {
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    let app;
    try {
        app = await openFakeApp(browser, mutations[kind] || null);
        // 실행일 기준 상대 날짜(정오 고정 — 운영 가이드 §8-11)
        const noon = new Date(); noon.setHours(12, 0, 0, 0);
        const day = (n) => new Date(noon.getTime() - n * 864e5).toLocaleDateString('sv-SE');
        const out = await app.page.evaluate(async ({ A, B }) => {
            const fb = await import('/js/api/firebase.js');
            const stdlog = await import('/js/features/stdlog.js');
            const { state } = await import('/js/store.js');
            const rows = window.__rows('workLogs'); rows.length = 0;
            rows.push({ _id: 'a', date: A, content: 'A날 예시 기록' }, { _id: 'b', date: B, content: 'B날 예시 기록' });
            // 날짜별로 workLogs 조회를 붙잡아 둔다 — 실제 쿼리(where==date)는 그대로 돈다
            const held = new Map();
            const hold = (date) => { let release; held.set(date, new Promise((r) => { release = r; })); return () => { held.delete(date); release(); }; };
            const col0 = fb.db.collection;
            fb.db.collection = (top) => {
                const c = col0(top);
                if (top !== 'apartments') return c;
                return { ...c, doc: (id) => { const d = c.doc(id); return { ...d, collection: (n) => {
                    const col = d.collection(n);
                    if (n !== 'workLogs') return col;
                    return { ...col, where: (f, op, v) => { const q = col.where(f, op, v); return { ...q, limit: (k) => { const q2 = q.limit(k); return { ...q2,
                        get: async () => { const g = held.get(v); if (g) await g; return q2.get(); } }; } }; } };
                } }; } };
            };
            const opened = [];
            window.open = () => { const w = { closed: false, html: '', document: { open() { w.html = ''; }, write(s) { w.html += s; }, close() {}, getElementById() { return null; } }, focus() {}, print() {}, close() { w.closed = true; } }; opened.push(w); return w; };
            const work = () => document.getElementById('stdlogWork').textContent;
            const head = () => document.getElementById('stdlogDate').textContent;
            const label = (d) => { const x = new Date(d + 'T00:00:00'); return `${x.getMonth() + 1}. ${x.getDate()} (`; };
            const r = {};

            await stdlog.onStdLogTabEnter(B);                                   // 1. B일 열기
            r.bShown = work().includes('B날');
            const releaseA = hold(A);
            const pA = stdlog.onStdLogTabEnter(A);                              // 2. A일 — 응답 보류
            r.clearedAtSwitch = head().includes(label(A)) && !work().includes('B날');   // ① 제목 A 아래 B 본문이 없다
            const n0 = opened.length; stdlog.printStdLog();
            r.printBlockedWhileLoading = opened.length === n0;                  // ③ 조회 중 인쇄 차단
            document.getElementById('modalConfirm')?.click();                   // 안내창 닫기
            await stdlog.onStdLogTabEnter(B);                                   // 4. B일 다시
            releaseA(); await pA;                                               // 5. 붙잡은 A 응답을 푼다
            r.lateIgnored = state.stdlogDate === B && head().includes(label(B)) && work().includes('B날') && !work().includes('A날');   // ②
            const n1 = opened.length; stdlog.printStdLog();
            r.printAfterLoad = opened.length === n1 + 1 && opened.at(-1).html.includes('B날') && !opened.at(-1).html.includes('A날');
            // 묶음 인쇄도 날짜마다 제 본문을 베낀다
            document.getElementById('stdlogFrom').value = A; document.getElementById('stdlogTo').value = B;
            await stdlog.printStdLogRange();
            const rangeHtml = opened.at(-1).html;
            r.range = rangeHtml.includes('A날') && rangeHtml.includes('B날');
            // 읽기 실패한 날은 인쇄하지 않는다
            const col1 = fb.db.collection;
            fb.db.collection = () => { throw new Error('offline'); };
            await stdlog.onStdLogTabEnter(A).catch(() => {});
            fb.db.collection = col1;
            const n2 = opened.length; stdlog.printStdLog();
            r.printBlockedOnFailure = state.stdlogLoadFailed === true && opened.length === n2;
            document.getElementById('modalConfirm')?.click();
            return r;
        }, { A: day(2), B: day(1) });
        const want = ['bShown', 'clearedAtSwitch', 'printBlockedWhileLoading', 'lateIgnored', 'printAfterLoad', 'range', 'printBlockedOnFailure'];
        for (const k of want) console.log(`${out[k] ? 'PASS' : 'FAIL'}  ${k}`);
        assert.deepEqual(app.errs, [], app.errs.join('\n'));
        if (mutations[kind]) assert(app.hit(), 'mutation must apply');
        assert(want.every((k) => out[k]), JSON.stringify(out));
        console.log('전부 통과');
    } finally { await app?.close(); await browser.close(); }
}
main().catch((e) => { console.error(e.message || e); process.exitCode = 1; });
