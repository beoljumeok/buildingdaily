// 표준 관리일지 왼쪽 달 목록(데스크톱 그룹웨어식 ui-v2) — 옛 일지 모양에서도 서식 ①과 같은 말을 하는가.
// 운영 가이드 배포 관문 1: 새 필드가 있는 가짜 데이터만으로 검사하지 말 것 → inspection·content 없는 문서,
//   옛 분야명(급배수·냉난방·소방), null 항목, 글머리만 있는 줄을 일부러 섞는다.
// 실행: 로컬 서버(5599)가 떠 있을 때  node scripts/check-stdlog-month-list.mjs
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { bootApp, mainJsReady } from './lib/boot-fake-app.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(pathToFileURL(join(ROOT, 'package.json')).href)('playwright-core');

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    await page.goto('http://localhost:5599/?ui=v2', { waitUntil: 'networkidle' });
    await mainJsReady(page);
    await bootApp(page);
    const got = await page.evaluate(async () => {
        document.body.classList.add('ui-v2');
        const fb = await import('/js/api/firebase.js');
        const sl = await import('/js/features/stdlog.js');
        const { state } = await import('/js/store.js');
        // 이번 달 1~5일(오늘이 1~5일이면 지난달) — 날짜를 박지 않는다(§8-11)
        const t = new Date(); t.setHours(12, 0, 0, 0);
        if (t.getDate() <= 5) t.setDate(0);
        const M = t.toLocaleDateString('sv-SE').slice(0, 7), D = (n) => `${M}-0${n}`;
        const LOGS = [
            { date: D(1), content: '순찰\n- 소방 수신반 확인' },                                   // 옛 모양: inspection 없음
            { date: D(2), inspection: [{ facility: '급배수', status: '이상' }, { facility: '냉난방', status: '이상', note: 'x' }] },   // 옛 분야명 둘 다 이상 → 기계설비 하나
            { date: D(3), content: '', inspection: [null, { facility: '소방', status: '정상' }] },   // null 항목 · 옛 분야명
            { date: D(4) },                                                                         // 날짜만
            { date: D(5), content: '- \n— ' },                                                       // 글머리만
            { content: '날짜 없는 문서' },
        ];
        const orig = fb.db.collection;
        const chain = (docs) => { const c = { where: () => c, orderBy: () => c, limit: () => c,
            get: async () => ({ empty: !docs.length, docs: docs.map((d) => ({ data: () => d })), forEach: (cb) => docs.forEach((d) => cb({ data: () => d })) }) }; return c; };
        fb.db.collection = (top) => { const a = orig(top); return { ...a, doc: (id) => { const d = a.doc(id); return { ...d, collection: (n) => n === 'workLogs' ? chain(LOGS) : d.collection(n) }; } }; };
        state.complaintsData = [{ date: D(1), status: '진행중' }, { date: D(5), status: '완료' }];   // resolvedAt 없는 옛 민원
        document.querySelector('[data-tab="tabStdLog"]')?.click();
        document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === 'tabStdLog'));
        state.stdlogDate = D(5);
        await sl.renderStdLogMonth(true);
        const rows = [...document.querySelectorAll('#stdlogMonthList button.sl-ml-row')]
            .map((r) => [...r.children].map((c) => c.textContent.trim()));
        const visible = getComputedStyle(document.getElementById('stdlogMonthList')).display !== 'none';
        return { rows, visible, foot: document.querySelector('.sl-ml-foot')?.textContent || '' };
    });
    await browser.close();
    const byDay = Object.fromEntries(got.rows.map((r) => [r[0].replace(/ \(.\)$/, '').replace(/^\d+월 /, ''), r.slice(1)]));
    const want = {
        '1일': ['2건', '신규 1', '이상 무'],
        '2일': ['—', '—', '이상 1'],
        '3일': ['—', '—', '이상 무'],
        '4일': ['—', '—', '—'],
        '5일': ['—', '신규 1', '—'],
    };
    let bad = 0;
    if (!got.visible) { console.log('FAIL 목록 칸이 안 보인다'); bad++; }
    for (const [d, w] of Object.entries(want)) {
        const ok = JSON.stringify(byDay[d]) === JSON.stringify(w);
        if (!ok) bad++;
        console.log(`${ok ? 'PASS' : 'FAIL'} ${d} ${JSON.stringify(byDay[d])}${ok ? '' : ' ≠ ' + JSON.stringify(w)}`);
    }
    console.log(`INFO 꼬리말: ${got.foot}`);
    if (bad) { console.log(`${bad}건 실패`); process.exitCode = 1; } else console.log('check-stdlog-month-list OK');
}
main();
