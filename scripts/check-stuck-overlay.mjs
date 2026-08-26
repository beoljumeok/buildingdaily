// 화면이 잠겨도 빠져나올 수 있는지 — 실행: node scripts/check-stuck-overlay.mjs  (로컬 서버 5599 필요)
//
// 미팅 시연 중 앱이 뻑났다. 원인 후보 1위는 showLoading 을 켠 뒤 응답이 안 오는 것이다.
// 여기서는 '응답이 영영 안 오는' 상황을 실제로 만들어 놓고, 사용자가 화면으로
// 돌아올 수 있는지를 본다. 코드를 읽는 검사가 아니라 실제로 멎게 해 보는 검사다.
import { chromium } from 'playwright-core';

const STUCK_MS = 12000;       // dom.js 와 한 쌍
const fail = [];
const ok = (c, m) => { console.log((c ? '  OK   ' : '  FAIL ') + m); if (!c) fail.push(m); };

console.log('\n══════ 잠긴 화면 탈출 검사 ══════\n');

const browser = await chromium.launch({ channel: 'msedge' });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
await page.goto('http://localhost:5599', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);

const overlayShown = () => page.evaluate(() =>
    getComputedStyle(document.getElementById('loadingOverlay')).display !== 'none');
const escapeShown = () => page.evaluate(() => {
    const b = document.getElementById('loadingEscape');
    return !!b && getComputedStyle(b).display !== 'none';
});

// dom.js 의 showLoading 을 직접 부른다(모듈이라 window 에 없을 수 있어 마크업으로 재현하지 않고
// 실제 함수를 쓴다 — 함수가 바뀌면 이 검사도 같이 깨져야 한다)
const callShow = async (msg) => page.evaluate(async (m) => {
    const dom = await import('/js/utils/dom.js');
    dom.showLoading(m);
}, msg);
const callHide = async () => page.evaluate(async () => {
    const dom = await import('/js/utils/dom.js');
    dom.hideLoading();
});

// ── ① 켜면 덮이고, 곧바로는 탈출구가 없다 ─────────────────────────────
await callShow('저장 중...');
ok(await overlayShown(), '오버레이가 화면을 덮는다');
ok(!(await escapeShown()), '켜자마자는 탈출구가 안 보인다(정상 작업을 방해하지 않음)');

// ── ② 응답이 안 오면 탈출구가 나타난다 ────────────────────────────────
await page.waitForTimeout(STUCK_MS + 1200);
ok(await escapeShown(), `응답 없이 ${STUCK_MS / 1000}초가 지나면 탈출구가 나타난다`);
const sub = await page.evaluate(() => document.getElementById('loadingSub').innerText);
ok(/인터넷|연결|늦/.test(sub), `안내 문구가 상황을 말한다 — "${sub}"`);

// ── ③ 눌러서 실제로 화면으로 돌아온다 ─────────────────────────────────
await page.click('#loadingEscape');
ok(!(await overlayShown()), '닫기를 누르면 화면이 돌아온다');

// ── ④ 다시 켜면 탈출구는 다시 숨는다(전 화면 잔상 없음) ───────────────
await callShow('불러오는 중...');
ok(!(await escapeShown()), '다시 켜면 탈출구가 초기화된다');

// ── ⑤ 진행 표시로 다시 부르면 타이머가 재무장된다(장기 작업 오탐 방지) ──
await page.waitForTimeout(STUCK_MS * 0.7);
await callShow('3 / 10 이관 중...');
await page.waitForTimeout(STUCK_MS * 0.5);
ok(!(await escapeShown()), '진행 표시로 갱신 중이면 탈출구가 안 뜬다(작업이 살아 있음)');

// ── ⑥ 정상 종료는 타이머를 끈다 ───────────────────────────────────────
await callHide();
await page.waitForTimeout(STUCK_MS + 800);
ok(!(await overlayShown()), '정상 종료 뒤에는 오버레이가 다시 안 뜬다');
ok(!(await escapeShown()), '정상 종료 뒤에는 탈출구가 늦게라도 안 뜬다(타이머 해제됨)');

// ── ⑧ 미팅장 재현 — Firebase 백엔드가 안 닿는 네트워크에서 부팅 ─────
// 낯선 회의실 와이파이에서 노트북을 여는 상황. 앱 JS 는 받아지는데
// 인증·DB 호출만 멎는다. 이때 화면이 영영 '불러오는 중...'에 멈춰 있으면 진 것이다.
console.log('\n  ── 미팅장 재현(Firebase 백엔드 차단) ──');
const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const p2 = await ctx2.newPage();
for (const pat of ['**/identitytoolkit.googleapis.com/**', '**/securetoken.googleapis.com/**',
                   '**/firestore.googleapis.com/**', '**/*.firebaseio.com/**'])
    await p2.route(pat, (r) => r.abort('failed'));

await p2.goto('http://localhost:5599', { waitUntil: 'domcontentloaded' });
await p2.waitForTimeout(STUCK_MS + 4000);

const st = await p2.evaluate(() => {
    const ov = document.getElementById('loadingOverlay');
    const b = document.getElementById('loadingEscape');
    const covered = ov && getComputedStyle(ov).display !== 'none';
    return {
        covered,
        escape: !!b && getComputedStyle(b).display !== 'none',
        // 로그인 화면이 실제로 보이는가
        loginVisible: !!document.querySelector('#loginPage, .lp-wrap, #loginScreen'),
    };
});
ok(!st.covered || st.escape,
    `백엔드가 안 닿아도 화면에 갇히지 않는다 (덮여있음=${st.covered} · 탈출구=${st.escape})`);
if (st.covered && st.escape) {
    await p2.click('#loadingEscape');
    const back = await p2.evaluate(() =>
        getComputedStyle(document.getElementById('loadingOverlay')).display === 'none');
    ok(back, '닫기로 화면 복귀');
}
await ctx2.close();

await browser.close();
console.log(fail.length ? `\n  ✗ ${fail.length}건 실패\n` : '\n  ✓ 전부 통과\n');
process.exit(fail.length ? 1 : 0);
