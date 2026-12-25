// 모든 현장이 새 디자인(ui-v2)으로 뜨는가 — 실행: node scripts/check-ui-v2-default.mjs [--shots 폴더]
// 2026-12-25: 현장 문서에 uiV2:true 인 곳만 켜던 것을 '기본 켜짐, uiV2:false 만 옛 화면'으로 뒤집었다.
// 실제 로그인 진입(initAuthWatch → enterApp)을 태운다. 화면만 띄우는 검사는 이 스위치를 안 거쳐 두 판이 겹친 사고(12-14)를 놓쳤다.
// 자료는 전부 옛 모양이다 — meta·점검·사진 칸이 없는 일지, 상태 칸이 없는 결재, agendas 가 없는 회의록(운영 가이드 배포 전 관문 1).
// 내용은 지어낸 예시다. 실제 현장 글을 넣지 말 것.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const at = process.argv.indexOf('--shots');
const shots = at > 0 ? process.argv[at + 1] : '';
if (shots) mkdirSync(shots, { recursive: true });
let fails = 0;
const check = (ok, name) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}`); if (!ok) fails++; };

// site = 현장 문서(null 이면 읽기 실패), user = users 문서
async function login(browser, { site, user, width, mut = null }) {
    const app = await openFakeApp(browser, mut);
    await app.page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    await app.page.evaluate(async ([site, user]) => {
        const day = (n) => new Date(new Date().setHours(12, 0, 0, 0) - n * 864e5).toLocaleDateString('sv-SE');
        const put = (name, rows) => window.__rows(name).splice(0, Infinity, ...rows);
        const long = '지하 주차장 배수로 청소와 옥상 물탱크실 출입문 잠금장치 상태 확인 후 협력업체 담당자에게 교체 견적을 요청하고 회신을 기다리는 중';
        put('workLogs', [
            { _id: 'l1', date: day(1), content: '복도등 교체\n' + long },
            { _id: 'l2', date: day(3), content: '순찰 이상 없음', complaint: '302호 누수 문의', tags: null },
            { _id: 'l3', date: day(35), content: '', workPhotos: null, meta: [] },
            { _id: 'l4', date: day(70), content: '승강기 점검 입회' }]);
        put('complaints', [
            { _id: 'c1', date: day(1), title: '302호 천장 누수', content: long, status: '진행중' },
            { _id: 'c2', title: '접수일 없는 민원', status: '진행중' },
            { _id: 'c3', date: day(40), content: '제목 없는 옛 민원', status: '완료' }]);
        put('approvals', [
            { _id: 'a1', title: long, date: day(2) },
            { _id: 'a2', title: '소방 점검 안내', date: day(9), status: '승인', html: '<p>안내문</p>' },
            { _id: 'a3', status: '반려', html: '<p>제목·날짜 없음</p>' }]);
        put('meetings', [{ _id: 'm1', title: '정기회의', date: day(20), html: '<p>회의록</p>', rawData: { agendaTitle: '정기회의' } }, { _id: 'm2', date: day(50) }]);
        put('maintHistory', [{ _id: 'h1', date: day(8), name: long, company: '예시설비', amount: 340000 }, { _id: 'h2', name: '날짜 없는 이력' }]);
        put('legalCheckups', [{ _id: 'k1', name: '승강기 정기검사', date: day(-9) }, { _id: 'k2', name: '기한 지난 점검', date: day(5) }]);
        put('events', [{ _id: 'e1', date: day(-2), text: '관리단 회의' }]);
        put('records', []);
        put('users', [{ _id: 'test', ...user }]);
        const fb = await import('/js/api/firebase.js');
        const collection = fb.db.collection;
        fb.db.collection = (name) => {
            const col = collection(name);
            return name !== 'apartments' ? col : { ...col, doc: (id) => ({ ...col.doc(id), get: async () => {
                if (!site) throw new Error('현장 문서 읽기 실패(검사)');
                return { exists: true, data: () => site };
            } }) };
        };
        const u = fb.auth.currentUser;
        u.getIdTokenResult = async () => ({ claims: { aptId: 'old-site', role: user.role } });
        document.getElementById('mainDashboard').style.display = 'none';
        document.getElementById('loginScreen').style.display = '';
        document.body.classList.remove('ui-v2');
        let entered;
        fb.auth.onAuthStateChanged = (cb) => { entered = cb(u); };
        (await import('/js/features/auth.js')).initAuthWatch();
        await entered;
    }, [site, user]);
    app.errs.length = 0;   // 진입 전 예시 자료로 그린 것은 대상이 아니다
    await app.page.waitForTimeout(500);
    return app;
}
const look = (page) => page.evaluate(() => ({
    shown: document.getElementById('mainDashboard').style.display === 'flex',
    v2: document.body.classList.contains('ui-v2'),
    old: document.getElementById('mainDashboard').hasAttribute('data-manager-mobile'),
}));

const STAFF = { role: 'staff', title: '관리소장', name: '예시' }, OFFICER = { role: 'officer', title: '회장', name: '예시' };
const SITE = { name: '예시현장' };   // 전환 전 현장의 모양 — uiV2 칸이 없다
const TABS = { staff: ['tabToday', 'tab2', 'tab3', 'tabMaint', 'tabSafety', 'tab1', 'tabStdLog', 'tab6', 'tab4', 'tab8', 'tab7', 'tab5', 'tabMonthly', 'tabNotice', 'tabSettings'],
    officer: ['tabWeek', 'tab6', 'tab7'] };

async function switches(browser) {
    const V2 = "uiV2 = aptDoc.data()?.uiV2 !== false;";
    const cases = [
        ['uiV2 칸이 없는 현장은 새 디자인', { site: SITE }, (r) => r.v2 && !r.old],
        ['uiV2:true 현장은 그대로 새 디자인', { site: { ...SITE, uiV2: true } }, (r) => r.v2 && !r.old],
        ['uiV2:false 로 되돌린 현장은 옛 화면', { site: { ...SITE, uiV2: false } }, (r) => !r.v2 && r.old],
        ['현장 문서를 못 읽어도 새 디자인', { site: null }, (r) => r.v2 && !r.old],
        ['머테이션(옛 스위치)이면 칸 없는 현장이 옛 화면으로 떨어진다', { site: SITE, mut: ['auth.js', V2, "uiV2 = aptDoc.data()?.uiV2 === true;"] }, (r, app) => app.hit() && !r.v2],
    ];
    for (const [name, opt, ok] of cases) {
        const app = await login(browser, { user: STAFF, width: 390, ...opt });
        const r = await look(app.page);
        check(r.shown && ok(r, app), name + (ok(r, app) ? '' : ' ' + JSON.stringify(r)));
        await app.close();
    }
}

// 첫 현장은 본사가 없어 이 경우가 확인되지 않았다 — 본사 있는 파일럿 현장이 새 휴대폰 화면에서 처음 만난다(12-25)
async function hqCards(browser, mut = null) {
    const app = await login(browser, { site: SITE, user: STAFF, width: 390, mut });
    const say = (inbox, error) => app.page.evaluate(async ([inbox, error]) => {
        const { state } = await import('/js/store.js');
        // 할 일이 하나도 없는 날 — '챙길 일이 없어요' 지름길로 빠지는 조건까지 만든다
        Object.assign(state, { hqLinked: true, hqInbox: inbox, hqInboxError: error, todayApprovals: [], todayApprovalCount: 0, todayRejects: [], todaySafety: [] });
        (await import('/js/features/todayPhone.js')).setTodayHeroSlide({ dataset: { slide: '1' } });
        return document.querySelector('#tabToday .tdm-c-hero').innerText + document.getElementById('tdmV3P2').innerText;
    }, [inbox, error]);
    const failed = await say([], '연결 실패'), task = await say([{ id: 'h1', kind: 'task', title: '점검표 제출', receipts: {} }], '');
    await app.close();
    return { failed: /못 함/.test(failed) && /불러오지 못했어요/.test(failed) && !/(챙길 일|공지·지시)[이가] 없어요/.test(failed), task: /본사 지시 1건/.test(task) && /점검표 제출/.test(task), hit: app.hit() };
}

async function screens(browser, user, width) {
    const app = await login(browser, { site: SITE, user, width });
    const who = `${user.role === 'staff' ? '소장' : '관리단'} ${width}`;
    for (const tab of TABS[user.role]) {
        app.errs.length = 0;
        await app.page.evaluate(async (tab) => {
            document.getElementById('toastContainer')?.remove();
            const el = document.createElement('div'); el.dataset.tab = tab;
            (await import('/js/navigation.js')).changeTabAction(el);
        }, tab);
        await app.page.waitForTimeout(700);
        const r = await app.page.evaluate((tab) => {
            const pane = document.getElementById(tab), main = document.querySelector('.main-content');
            const text = pane.innerText;
            return { active: pane.classList.contains('active') && pane.offsetHeight > 100,
                over: Math.max(document.documentElement.scrollWidth - innerWidth, main.scrollWidth - main.clientWidth),
                bad: ['undefined', 'NaN', 'Invalid Date', '[object Object]'].filter((t) => text.includes(t)),
                modal: getComputedStyle(document.getElementById('uiModal')).display !== 'none' ? document.getElementById('uiModal').innerText.slice(0, 60) : '' };
        }, tab);
        if (shots) await app.page.screenshot({ path: `${shots}/${user.role}-${width}-${tab}.png` });
        // 새 디자인이 탭줄을 숨기며 같이 사라졌던 단추(12-25) — 보이고, 다른 단추에 가리지 않아야 한다
        if (width > 900 && ['tab4', 'tab5', 'tab8', 'tabNotice'].includes(tab)) check(await app.page.evaluate((tab) => {
            const all = [...document.querySelectorAll(`#${tab} [data-action="restoreLocalDraft"], #${tab} [data-action^="reset"]`)];
            all.forEach((b) => { b.hidden = false; });
            return all.length > 0 && all.every((b) => { const q = b.getBoundingClientRect(); return document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2) === b; });
        }, tab), `${who} ${tab} 초안 복구·초기화 단추를 누를 수 있다`);
        const ok = r.active && r.over <= 1 && !r.bad.length && !r.modal && !app.errs.length;
        check(ok, `${who} ${tab}${ok ? '' : ' ' + JSON.stringify({ ...r, errs: app.errs })}`);
    }
    if (user.role === 'staff' && width <= 640) {
        await app.page.locator('.m-tabbar [data-action="toggleSidebar"]').click();
        await app.page.locator('#sidebar').getByRole('button', { name: '표준 관리일지' }).click();
        await app.page.waitForTimeout(400);
        check(await app.page.evaluate(() => document.getElementById('tabStdLog').classList.contains('active') && !document.getElementById('sidebar').classList.contains('open')), `${who} 메뉴에서 표준 관리일지로 간다`);
    }
    await app.close();
}

// 회의록 제목줄 — 창이 좁거나 글자가 크면 '정기/임시회의'가 저장 단추에 가렸다(12-25)
async function meetHead(browser) {
    const app = await login(browser, { site: SITE, user: STAFF, width: 1440 });
    await app.page.evaluate(async () => { const e = document.createElement('div'); e.dataset.tab = 'tab5'; (await import('/js/navigation.js')).changeTabAction(e); });
    const bad = [];
    for (const width of [901, 1024, 1199, 1300, 1340, 1440]) for (const font of ['normal', 'large', 'xlarge']) {
        await app.page.setViewportSize({ width, height: 900 });
        const hit = await app.page.evaluate(async (font) => {
            document.documentElement.dataset.fontsize = font;
            document.querySelectorAll('#tab5 > .hub-tabs button').forEach((b) => { b.hidden = false; });   // 쓰다 만 초안이 있을 때 '초안 복구'까지
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const box = [...document.querySelectorAll('#tab5 .v2-dochd h1, #tab5 .meet-type-btn, #tab5 > .hub-tabs button, #tab5 .doc-actions button')].map((e) => [e.textContent.trim().slice(0, 6), e.getBoundingClientRect()]).filter(([, r]) => r.width);
            const out = box.length < 8 ? ['단추 ' + box.length + '개뿐'] : [];
            box.forEach(([n, a], i) => box.slice(i + 1).forEach(([m, b]) => { if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push(n + '×' + m); }));
            return out;
        }, font);
        if (hit.length) bad.push(`${width}/${font} ${hit}`);
    }
    check(!bad.length, '회의록 제목줄 단추가 서로 안 가린다 (6폭 × 3글자)' + (bad.length ? ' — ' + bad.join(' · ') : ''));
    await app.close();
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        const hq = hqCards(browser).then(async (r) => {
            check(r.failed, '본사 알림을 못 읽으면 없다고 말하지 않는다 (휴대폰)');
            check(r.task, '본사 지시가 휴대폰 둘째 장에 뜬다');
            const m = await hqCards(browser, ['todayPhone.js', '!(hasHq && state.hqInboxError)', 'true']);
            check(m.hit && !m.failed, '머테이션(실패를 안 가르면) 잡힌다');
        });
        await Promise.all([hq, meetHead(browser), switches(browser), screens(browser, STAFF, 390), screens(browser, STAFF, 1440), screens(browser, OFFICER, 390).then(() => screens(browser, OFFICER, 1440))]);
    } finally { await browser.close(); }
    console.log(fails ? `실패 ${fails}` : 'check-ui-v2-default OK');
    process.exitCode = fails ? 1 : 0;
}
main();
