// 화면 전수 실측 — 실행: node scripts/audit-ui.mjs   (로컬 서버 5599 필요)
//
// 무엇을 재는가:
//   ① 모든 입력칸을 채우고 화면이 깨지는지 (콘솔 오류 · 잘림 · 가로 넘침)
//   ② 모든 data-action 버튼에 실제 핸들러가 있는지 (없으면 눌러도 무반응)
//   ③ 안전한 버튼을 실제로 눌러 보고 오류가 나는지 (저장·삭제·로그아웃은 제외)
//   ④ 탭·범례·본문의 왼쪽 기준선이 한 줄로 맞는지
//   ⑤ 팝업 문구에 이모지가 남아 있는지
//   ⑥ 초기 로드·탭 전환·문서 미리보기 대기 시간
//
// ponytail: 가짜 Firestore로 띄우므로 서버 왕복 시간은 못 잰다(렌더 시간만).
//   AI 호출도 못 탄다 — geminiText 는 로그인 토큰이 필요하다. 그쪽 대기 시간은
//   functions/gemini.js 의 timeoutSeconds 와 클라이언트 63초 상한을 그대로 읽어 보고한다.
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { bootApp, mainJsReady, domQuiet } from './lib/boot-fake-app.mjs';
import { TODAY_FILES } from './lib/today-src.mjs';

const URL_BASE = 'http://localhost:5599';
const ROOT = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');

// 눌러도 되는 것만 누른다 — 저장·삭제·전송·로그아웃은 부작용이 있어 제외한다.
// ★'화면을 떠나는' 액션도 제외한다 — 누른 뒤 재면 이미 숨은 탭을 재게 된다(첫 실행에서 실제로 났다).
const UNSAFE = /save|submit|delete|remove|logout|reset|clear|print|download|send|resolve|complete|reopen|approv|switchSavedKind|toggleComplaintStatus|purge|issue|assign|provision|openRepeatTimeline|viewLogInMoa|searchTimeline|openHqSite|viewApproval|editLogFromList|editComplaint|editMaint|editSafety/i;

const TABS = ['tabToday', 'tab2', 'tab3', 'tabMaint', 'tabSafety', 'tab1',
              'tab6', 'tab4', 'tab8', 'tab5', 'tab7', 'tabMonthly', 'tabDash', 'tabStdLog', 'tabLegal'];
const TAB_NAME = {
    tabToday: '오늘 적기', tab2: '업무 기록', tab3: '기록 모아보기', tabMaint: '보수 이력',
    tabSafety: '법정 점검', tab1: '캘린더', tab6: '결재함', tab4: '기안', tab8: '지출품의',
    tab5: '회의록 작성', tab7: '회의록', tabMonthly: '월별 보고서', tabDash: '현황판',
    tabStdLog: '표준 관리일지', tabLegal: '분쟁 도우미',
};

// 화살표(U+2190~21FF)는 뺀다 — '업무일지 → 민원', '전체보기 →' 처럼 앱이 일부러 쓰는 활자다.
// 이걸 이모지로 세면 정상 문구가 매번 걸린다(2026-08-22 첫 실행에서 오탐).
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{2700}-\u{27BF}]/u;

const out = { 오류: [], 무반응버튼: [], 잘림: [], 기준선: [], 이모지: [], 시간: {}, 채운칸: {}, 누른버튼: {} };

const browser = await chromium.launch({ channel: 'msedge' });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') out.오류.push(`[콘솔] ${m.text().slice(0, 160)}`); });
page.on('pageerror', (e) => out.오류.push(`[예외] ${String(e).slice(0, 160)}`));

// ── ⑥-1 초기 로드 ────────────────────────────────────────────────────
let t = Date.now();
await page.goto(URL_BASE, { waitUntil: 'networkidle' });
// ★main.js 가 안 끝난 채 bootApp 을 태우면 처리기가 안 걸려 '칸 채우기'가 화면을 안 바꾼다 — 그러면
//   같은 코드에서 결과가 갈린다(11-02: 업무 기록 넘침 30/0). 10초 안에 안 오면 다시 연다(최대 3번).
for (let n = 1; !(await mainJsReady(page)); n++) {
    if (n >= 3) { await browser.close(); throw new Error('main.js 가 3번 다 끝나지 않았다'); }
    console.log(`  앱이 덜 떴다 — 다시 연다(${n})`);
    out.오류.push(`[다시 열기] main.js 가 안 끝나 다시 열었다(${n}) — 그 앞의 오류는 버린 시도의 것`);
    await page.reload({ waitUntil: 'networkidle' });
}
out.시간['페이지 로드'] = Date.now() - t;
t = Date.now();
await bootApp(page);
out.시간['앱 진입(가짜 DB)'] = Date.now() - t;
await page.waitForTimeout(500);

// ── ② data-action ↔ registerActions 대조 ─────────────────────────────
const mainSrc = read('public/js/main.js');
// registerActions 맵 + registerAction('name', …) 개별 등록 둘 다 센다
const registered = new Set([
    ...[...mainSrc.matchAll(/^\s{4}(\w+)\s*:\s*\(?/gm)].map((m) => m[1]),
    ...[...mainSrc.matchAll(/registerAction\(\s*'([^']+)'/g)].map((m) => m[1]),
]);
const usedActions = await page.evaluate(() =>
    [...new Set([...document.querySelectorAll('[data-action]')].map((e) => e.dataset.action))]);
for (const a of usedActions) if (!registered.has(a)) out.무반응버튼.push(a);

// ── 탭별 실측 ────────────────────────────────────────────────────────
const goTab = (id) => page.evaluate(async (tid) => {
    const dom = await import('/js/utils/dom.js');
    dom.changeTab(tid, null);
    const HOOK = {
        tabStdLog: ['/js/features/stdlog.js', 'onStdLogTabEnter'],
        tabMonthly: ['/js/features/monthlyReport.js', 'onMonthlyReportTabEnter'],
        tabToday: ['/js/features/today.js', 'onTodayTabEnter'],
    };
    const h = HOOK[tid];
    if (h) { const m = await import(h[0]); if (m[h[1]]) await m[h[1]](); }
}, id);

for (const id of TABS) {
    const name = TAB_NAME[id] || id;
    const t0 = Date.now();
    await goTab(id);
    out.시간[`탭 전환 · ${name}`] = Date.now() - t0;
    await domQuiet(page);
    // ★채우기 전에도 잰다 — 칸 채우기는 날짜칸을 2026-08-22 로 옮겨 그날 데이터를 비운다.
    //   채운 뒤만 재면 '오늘 데이터로 열린 화면'의 넘침을 못 본다(업무 기록 민원 카드, 11-02).
    const overBefore = await page.evaluate(() => {
        const m = document.querySelector('.main-content'); return m.scrollWidth - m.clientWidth; });

    // ① 모든 칸 채우기
    const filled = await page.evaluate((tid) => {
        const pane = document.getElementById(tid);
        if (!pane) return 0;
        let n = 0;
        const V = { text: '점검 테스트 입력', number: '12345', tel: '01000000000',
                    date: '2026-08-22', month: '2026-08', time: '14:30', email: 'a@b.co' };
        for (const el of pane.querySelectorAll('input, textarea, select')) {
            if (el.type === 'hidden' || el.type === 'file' || el.disabled || el.readOnly) continue;
            if (el.offsetParent === null) continue;              // 접혀 있는 칸은 건너뛴다
            if (el.tagName === 'SELECT') { if (el.options.length > 1) el.selectedIndex = 1; }
            else if (el.type === 'checkbox' || el.type === 'radio') el.checked = true;
            else el.value = V[el.type] || '점검 테스트 입력';
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            n++;
        }
        return n;
    }, id);
    out.채운칸[name] = filled;
    await domQuiet(page);   // 라이브 미리보기가 다시 그릴 시간

    // ④ 기준선 + ① 잘림·넘침
    const geo = await page.evaluate((tid) => {
        const pane = document.getElementById(tid);
        if (!pane) return null;
        const first = pane.querySelector(':scope > *:not(.hub-tabs)');
        const tab = pane.querySelector('.hub-tab');
        const mc = document.querySelector('.main-content');
        const clipped = [];
        for (const e of pane.querySelectorAll('*')) {
            const cs = getComputedStyle(e);
            if (cs.display === 'none' || cs.visibility === 'hidden') continue;
            if (cs.overflow === 'hidden' && e.clientHeight > 0 && e.scrollHeight > e.clientHeight + 6)
                clipped.push(`${(e.id || e.className || e.tagName).toString().slice(0, 34)} ${e.clientHeight}<${e.scrollHeight}`);
        }
        return {
            탭글자: tab ? Math.round(tab.getBoundingClientRect().left + parseFloat(getComputedStyle(tab).paddingLeft)) : null,
            본문: first ? Math.round(first.getBoundingClientRect().left) : null,
            가로넘침: mc.scrollWidth - mc.clientWidth,
            잘림: [...new Set(clipped)].slice(0, 4),
        };
    }, id);
    if (geo) {
        out.기준선.push({ 화면: name, ...geo, 채우기전넘침: overBefore, 잘림수: geo.잘림.length });
        if (geo.잘림.length) out.잘림.push(`${name}: ${geo.잘림.join(' / ')}`);
    }
    // ③ 안전한 버튼 누르기
    const clicked = await page.evaluate(({ tid, unsafeSrc }) => {
        const UN = new RegExp(unsafeSrc, 'i');
        const pane = document.getElementById(tid);
        if (!pane) return 0;
        let n = 0;
        for (const b of pane.querySelectorAll('[data-action]')) {
            const a = b.dataset.action || '';
            if (UN.test(a) || a === 'changeTab' || a === 'doLogout') continue;
            if (b.offsetParent === null) continue;
            try { b.click(); n++; } catch (e) { /* 개별 실패는 콘솔 오류로 잡힌다 */ }
        }
        return n;
    }, { tid: id, unsafeSrc: UNSAFE.source });
    out.누른버튼[name] = clicked;
    await page.waitForTimeout(300);


}

// ── ⑤ 팝업 문구 이모지 ───────────────────────────────────────────────
for (const f of [...TODAY_FILES.map((t) => 'public/js/features/' + t), 'public/js/features/docs.js', 'public/js/features/approvals.js',
                 'public/js/features/expenses.js', 'public/js/features/meetings.js', 'public/js/features/worklog.js',
                 'public/js/features/complaints.js', 'public/js/features/dashboard.js', 'public/js/features/auth.js',
                 'public/js/features/photos.js', 'public/js/utils/dom.js']) {
    const src = read(f);
    for (const m of src.matchAll(/ui(?:Alert|Confirm|Toast)\(\s*[`'"]([^`'"]{2,120})/g)) {
        if (EMOJI.test(m[1])) out.이모지.push(`${f.split('/').pop()} — ${m[1].slice(0, 60)}`);
    }
}

// ── ⑥-2 AI 대기 상한(코드에서 읽음) ──────────────────────────────────
const gem = read('functions/gemini.js');
out.시간['AI 서버 상한(초)'] = Number((gem.match(/timeoutSeconds:\s*(\d+)/) || [])[1] || 0);
out.시간['AI 클라이언트 상한(초)'] = Math.round(Number((read('public/js/api/gemini.js').match(/timeoutMs\s*=\s*(\d+)/) || [])[1] || 0) / 1000);

await browser.close();

// ── 보고 ─────────────────────────────────────────────────────────────
const line = (s) => console.log(s);
line('\n══════ 화면 전수 실측 ══════\n');
line('[대기 시간 · ms]');
for (const [k, v] of Object.entries(out.시간)) line(`  ${k.padEnd(24)} ${v}`);
line('\n[입력칸 / 누른 버튼]');
for (const k of Object.keys(out.채운칸)) line(`  ${k.padEnd(16)} 칸 ${String(out.채운칸[k]).padStart(3)} · 버튼 ${String(out.누른버튼[k] || 0).padStart(3)}`);
line('\n[왼쪽 기준선 · 가로넘침(칸 채우기 전 / 후)]');
for (const g of out.기준선) line(`  ${g.화면.padEnd(16)} 탭 ${String(g.탭글자).padStart(4)} · 본문 ${String(g.본문).padStart(4)} · 넘침 ${String(g.채우기전넘침).padStart(4)} / ${String(g.가로넘침).padStart(4)} · 잘림 ${g.잘림수}`);
line(`\n[핸들러 없는 버튼] ${out.무반응버튼.length}건`);
out.무반응버튼.forEach((a) => line(`  ${a}`));
line(`\n[잘린 요소] ${out.잘림.length}건`);
out.잘림.slice(0, 12).forEach((s) => line(`  ${s}`));
line(`\n[팝업 이모지] ${out.이모지.length}건`);
out.이모지.forEach((s) => line(`  ${s}`));
line(`\n[콘솔 오류·예외] ${out.오류.length}건`);
[...new Set(out.오류)].slice(0, 20).forEach((s) => line(`  ${s}`));
line('');
