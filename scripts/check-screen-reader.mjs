// 화면 낭독기·키보드 기본 + 다섯 화면(지출품의·공고문·월별 보고서·캘린더·분쟁 도우미) 눌러 보기에서 고친 것 (2026-10-19)
//
//   node scripts/check-screen-reader.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-screen-reader.mjs --mutate   고친 곳을 하나씩 되돌려서 — 겨냥한 검사가 빨개져야 exit 0
//
// ★진짜 낭독기(NVDA·TalkBack)로 들은 것이 아니다. 낭독기가 읽는 재료(브라우저 접근성 트리: 역할·이름·초점)를 잰다.
//   소리로 어떻게 들리는지는 기기에서 한 번 들어 봐야 안다.
// ★--mutate 는 파일을 잠깐 고쳤다가 되돌린다(fake-app 의 mut 는 features/*.js 만 바꿀 수 있어서). 원본은 끝나면 반드시 복구한다.
//
// A 휴대폰 토스트가 하단 탭을 안 막는다      B 확인창: 초점이 창으로 · Tab 이 안 샌다 · Esc 로 닫힌다 · 닫으면 원래 자리로
// C 허브 탭(div)을 키보드로 누른다 · 지금 화면 표시  D 입력칸 이름 = 칸 위 글자(자리표시 '예: …' 가 아니라)
// E 지출품의 품의 일자 = 오늘(빈칸이라 '품의 일자를 입력해주세요'에 막히던 것)
// F 캘린더: 칸 이름이 날짜·일정을 읽는다 · 일정 칸 Enter 로 추가(두 번 눌러도 하나)
// G 월별 보고서 민원 카드가 읽힌다('4 (2)' → '4건 · 완료 2 · 진행 2')   H 분쟁 도우미 답을 낭독기에 한 번 알린다
import { chromium } from 'playwright-core';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const ROOT = fileURLToPath(new URL('../public/', import.meta.url));
const MUTS = [
    ['A', 'styles.css', '    pointer-events: none;\r\n    animation: toastIn', '    pointer-events: auto;\r\n    animation: toastIn'],
    ['A', 'styles.css', '#toastContainer { left: 16px; right: 16px; bottom: calc(var(--mtab-space) + 12px); align-items: center; }', ''],
    ['B', 'js/utils/dom.js', "m.querySelector('.modal-inner')?.focus();", ''],
    ['B', 'js/utils/dom.js', 'if (r.isConnected && (!a || a === document.body || m.contains(a))) r.focus?.();', ''],
    ['B', 'js/utils/dom.js', "const target = m.querySelector('.circle-close-btn')", "const target = (shown(cancel) ? cancel : null)"],
    ['B', 'js/features/calendar.js', 'onclick = (e) => { e.stopPropagation(); closeModal();', 'onclick = (e) => { closeModal();'],
    ['C', 'js/dispatch.js', '        ev.preventDefault();\n        el.click();', '        ev.preventDefault();'],
    ['C', 'js/utils/dom.js', ".forEach(t => t.setAttribute('aria-current', 'page'));", ';'],
    ['D', 'js/main.js', "ctl.setAttribute('aria-labelledby', lab.id);", ''],
    ['E', 'js/main.js', "if (tabId === 'tab8') exp.defaultExpDate();", ''],
    ['F', 'js/features/calendar.js', 'aria-label="${cellLabel(dateKey, isToday, isHoliday, checks)}"', 'aria-label="${dateKey} 일정 선택"'],
    ['F', 'js/main.js', "if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); cal.addEvent(); }", ''],
    ['F', 'js/features/calendar.js', 'if(!val || addingEvent) return;', 'if(!val) return;'],
    ['G', 'js/features/monthlyReport.js', "{ label: '민원', value: complaints.length + '건', sub: `완료 ${resolved} · 진행 ${complaints.length - resolved}` },", "{ label: '민원 (완결)', value: `${complaints.length} (${resolved})`, sub: '접수 (완결)' },"],
    ['H', 'js/features/dispute.js', "        say(state.disputeMsgs[state.disputeMsgs.length - 1]?.content || '');", ''],
];
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true };

async function phone(browser) {
    const app = await openFakeApp(browser, null, PHONE);
    const p = app.page;
    const r = {};
    try {
        await p.evaluate(async () => { document.getElementById('toastContainer').innerHTML = ''; (await import('/js/utils/dom.js')).uiToast('결재가 끝난 지출품의서 1건을 보수 이력에 미리 만들어 뒀어요. 시간 될 때 금액과 업체만 채워 주세요.', 'info', 6000); });
        await p.waitForTimeout(400);
        const g = await p.evaluate(() => {
            const t = document.querySelector('#toastContainer .toast').getBoundingClientRect(), bar = document.querySelector('.m-tabbar').getBoundingClientRect();
            const hit = document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2);
            return { overlap: t.bottom > bar.top, catches: !!hit?.closest('.toast') };
        });
        r.A1 = !g.overlap;
        r.A2 = !g.catches;
        await p.locator('.m-tabbar button[data-tab="tab6"]').click({ timeout: 2500 }).catch(() => {});
        r.A3 = await p.evaluate(() => document.getElementById('tab6').classList.contains('active'));
    } finally { await app.close(); }
    return r;
}

async function desk(browser) {
    const app = await openFakeApp(browser);
    const p = app.page;
    const r = {};
    const modalOpen = () => p.evaluate(() => document.getElementById('uiModal').style.display === 'flex');
    // 구간마다 따로 잰다 — 한 구간이 멎어도(화면을 못 넘어감) 나머지는 재고, 못 잰 항목은 FAIL 로 남는다
    const part = async (fn) => { try { await fn(); } catch (e) { console.log('  (구간 중단) ' + String(e).split(String.fromCharCode(10))[0].slice(0, 120)); await p.evaluate(() => { document.getElementById('uiModal').style.display = 'none'; }).catch(() => {}); } };
    try {
        await part(async () => {
        // ── B 확인창
        await p.evaluate(async () => {
            const b = document.createElement('button'); b.id = 'srProbe'; b.textContent = '지우기'; document.querySelector('.main-content').prepend(b); b.focus();
            window.__cb = 0;
            (await import('/js/utils/dom.js')).uiConfirm('이 일정을 지울까요?', () => { window.__cb++; });
        });
        await p.waitForTimeout(100);
        r.B1 = await p.evaluate(() => { const a = document.activeElement; return !!a?.closest('#uiModal') && a.getAttribute('role') === 'alertdialog' && document.getElementById(a.getAttribute('aria-labelledby'))?.textContent.includes('지울까요'); });
        const inside = [];
        for (let i = 0; i < 3; i++) { await p.keyboard.press('Tab'); inside.push(await p.evaluate(() => !!document.activeElement?.closest('#uiModal'))); }
        r.B2 = inside.every(Boolean);
        await p.keyboard.press('Escape'); await p.waitForTimeout(100);
        r.B3 = !(await modalOpen()) && await p.evaluate(() => window.__cb === 0);
        r.B4 = await p.evaluate(() => document.activeElement?.id === 'srProbe');
        // 일정 창은 취소 자리가 '삭제'다 — Esc 가 지우기로 가면 안 된다
        await p.evaluate(async () => {
            const { state } = await import('/js/store.js'); state.eventsData = { '2026-01-01': [{ id: 'e1', text: '관리단 정기회의' }] };
            (await import('/js/features/calendar.js')).openEventModal('e1');
        });
        await p.waitForTimeout(150);
        await p.keyboard.press('Escape'); await p.waitForTimeout(150);
        r.B5 = !(await modalOpen());
        // 일정 창 [삭제] — 마크업의 data-action=closeModal 이 '지울까요?' 창을 곧바로 닫아 아무 일도 없던 것(10-19)
        await p.evaluate(async () => (await import('/js/features/calendar.js')).openEventModal('e1'));
        await p.waitForTimeout(150);
        await p.locator('#modalCancel').click(); await p.waitForTimeout(150);
        r.B6 = await modalOpen() && await p.evaluate(() => document.getElementById('uiModalMsg').textContent.includes('삭제하시겠습니까'));
        await p.evaluate(() => { document.getElementById('uiModal').style.display = 'none'; });
        });

        await part(async () => {

        // ── C 허브 탭을 키보드로 · 지금 화면 표시
        await p.locator('.sb6-item[data-tab="tab6"]').click(); await p.waitForTimeout(300);
        const hub = p.locator('#tab6 .hub-tab[data-tab="tab8"]');
        r.C1 = await hub.evaluate((el) => el.getAttribute('role') === 'button' && el.tabIndex === 0);
        await hub.focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(400);
        r.C2 = await p.evaluate(() => document.getElementById('tab8').classList.contains('active'));
        r.C3 = await p.evaluate(() => document.querySelector('.sb6-item[aria-current="page"]')?.dataset.tab === 'tab6');
        });

        await part(async () => {
        await p.locator('.sb6-item[data-tab="tab6"]').click(); await p.waitForTimeout(300);
        await p.locator('#tab6 .hub-tab[data-tab="tab8"]').click(); await p.waitForTimeout(400);

        // ── D 칸 이름  ── E 품의 일자
        r.D1 = (await p.getByLabel('품의 일자', { exact: true }).evaluate((el) => el.id).catch(() => '')) === 'expDate';
        r.D2 = (await p.getByLabel('게시일', { exact: true }).evaluate((el) => el.id).catch(() => '')) === 'noticePostDate';
        r.E1 = await p.evaluate(() => document.getElementById('expDate').value === window.__T);
        await p.fill('#expTitle', '옥상 방수 보수 공사');
        await p.locator('#tab8 button:has-text("관리단 결재 올리기")').click(); await p.waitForTimeout(300);
        r.E2 = await p.evaluate(() => !document.getElementById('uiModalMsg').textContent.includes('품의 일자'));
        if (await modalOpen()) await p.locator('#modalConfirm').click();
        });

        await part(async () => {
        // ── F 캘린더
        const day = await p.evaluate(async () => {
            const key = window.__T;   // 오늘 — 이 달 칸에 반드시 있다(+n 일은 월말이면 다음 달로 넘어간다)
            window.__rows('events').push({ _id: 'ev-1', date: key, text: '관리단 정기회의' });
            (await import('/js/features/calendar.js')).loadEvents();
            return key;
        });
        await p.locator('.sb6-item[data-tab="tabSafety"]').click(); await p.waitForTimeout(300);
        await p.locator('#tabSafety .hub-tab[data-tab="tab1"]').click(); await p.waitForTimeout(400);
        const label = await p.locator(`#tab1 .cal-cell[data-date="${day}"]`).getAttribute('aria-label');
        r.F1 = /\d+월 \d+일/.test(label || '') && label.includes('관리단 정기회의') && !label.includes(day);
        const before = await p.evaluate(() => window.__rows('events').length);
        await p.locator('#eventInput').fill('엘리베이터 소독');
        // Enter 두 번을 한 틈에 — 첫 저장이 끝나기 전에 둘째가 들어와야 '두 번 저장'을 잴 수 있다
        await p.evaluate(() => { const i = document.getElementById('eventInput'); for (let k = 0; k < 2; k++) i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
        await p.waitForTimeout(500);
        const after = await p.evaluate(() => ({ n: window.__rows('events').length, v: document.getElementById('eventInput').value }));
        r.F2 = after.n === before + 1 && after.v === '';
        });

        await part(async () => {

        // ── G 월별 보고서 민원 카드
        await p.evaluate(() => {
            const T = window.__T;
            window.__rows('complaints').push({ _id: 'c1', date: T, title: '누수', status: '완료' }, { _id: 'c2', date: T, title: '소음', status: '진행중' }, { _id: 'c3', date: T, title: '주차', status: '완료' });
        });
        await p.locator('.sb6-item[data-tab="tab6"]').click(); await p.waitForTimeout(300);
        await p.locator('#tab6 .hub-tab[data-tab="tabMonthly"]').click(); await p.waitForTimeout(900);
        const card = await p.evaluate(() => document.getElementById('monthlyReportSummary').innerText.replace(/\s+/g, ' '));
        r.G1 = /민원 3건 완료 2 · 진행 1/.test(card);
        });

        await part(async () => {

        // ── H 분쟁 도우미
        await p.evaluate(() => {
            const f = window.fetch;
            window.fetch = async (u, o) => (String(u).includes('disputeChat')
                ? new Response(JSON.stringify({ reply: '**관리인 해임**은 법원에 청구할 수 있습니다.', refs: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
                : f(u, o));
        });
        await p.locator('.sb6-item[data-tab="tabLegal"]').click(); await p.waitForTimeout(300);
        await p.fill('#dspInput', '관리인을 해임할 수 있나요?'); await p.keyboard.press('Enter');
        await p.waitForTimeout(800);
        r.H1 = await p.evaluate(() => document.getElementById('dspLive')?.textContent === '관리인 해임은 법원에 청구할 수 있습니다.');
        });
    } finally { await app.close(); }
    return r;
}

const NAMES = {
    A1: '휴대폰 토스트가 하단 탭바와 안 겹친다', A2: '토스트가 눌림을 가로채지 않는다', A3: '토스트가 떠 있어도 [문서·결재] 탭이 눌린다',
    B1: '확인창이 뜨면 초점이 창으로 가고 창 이름 = 문구', B2: 'Tab 을 세 번 눌러도 초점이 창 안에', B3: 'Esc 로 닫히고 확인 동작은 안 한다',
    B4: '닫으면 누르던 자리로 초점이 돌아온다', B5: '일정 창 Esc 는 닫기(삭제 아님)', B6: "일정 창 [삭제] → '지울까요?' 창이 남는다",
    C1: '허브 탭 div 가 버튼 역할·Tab 으로 닿음', C2: '허브 탭에서 Enter 로 화면 이동', C3: '사이드바 지금 화면 = aria-current',
    D1: "'품의 일자' 이름으로 칸을 찾는다", D2: "'게시일' 이름으로 칸을 찾는다",
    E1: '지출품의 품의 일자 기본값 = 오늘', E2: "제목만 넣고 올려도 '품의 일자' 경고가 안 뜬다",
    F1: '달력 칸 이름 = 한국어 날짜 + 그날 일정', F2: '일정 칸 Enter 로 추가 · 두 번 눌러도 하나 · 칸 비움',
    G1: "민원 카드 '3건 · 완료 2 · 진행 1'", H1: '분쟁 도우미 답을 낭독기 칸에 한 번(별표 없이)',
};
async function runAll(browser) {
    const r = { ...(await phone(browser)), ...(await desk(browser)) };
    return Object.keys(NAMES).map((k) => [k, r[k] === true]);
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!MUTATE) {
            const rows = await runAll(browser);
            for (const [k, ok] of rows) console.log(`${ok ? 'PASS' : 'FAIL'} ${k} ${NAMES[k]}`);
            const bad = rows.filter(([, ok]) => !ok).length;
            console.log(bad ? `\n${bad}개 실패` : `\n${rows.length}/${rows.length} 통과`);
            process.exitCode = bad ? 1 : 0;
            return;
        }
        let missed = 0;
        for (const [target, file, from0, to0] of MUTS) {
            const path = ROOT + file;
            const orig = readFileSync(path, 'utf8');
            // 줄끝은 체크아웃마다 다르다(autocrlf) — 되돌릴 글자를 그 파일의 줄끝에 맞춘다
            const nl = orig.includes('\r\n') ? '\r\n' : '\n', from = from0.replace(/\r?\n/g, nl), to = to0.replace(/\r?\n/g, nl);
            if (!orig.includes(from)) { console.log(`?? ${target} ${file}: 되돌릴 글자를 못 찾음 — 검사가 헛돈다`); missed++; continue; }
            writeFileSync(path, orig.replace(from, () => to));
            try {
                const red = (await runAll(browser)).filter(([k, ok]) => !ok && k.startsWith(target)).map(([k]) => k);
                console.log(`${red.length ? '빨개짐' : '★안 잡힘'} ${target} ← ${file}: ${from.trim().slice(0, 50)}${red.length ? '  (' + red.join(' ') + ')' : ''}`);
                if (!red.length) missed++;
            } finally { writeFileSync(path, orig); }
        }
        console.log(missed ? `\n${missed}개 머테이션이 안 잡힘` : `\n머테이션 ${MUTS.length}/${MUTS.length} 전부 잡힘`);
        process.exitCode = missed ? 1 : 0;
    } finally { await browser.close(); }
}
main();
