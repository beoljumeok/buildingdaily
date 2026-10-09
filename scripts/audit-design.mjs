// 디자인 시스템 실측 — 실행: node scripts/audit-design.mjs   (로컬 서버 5599 필요)
//
// audit-ui.mjs 가 '깨졌는가'를 본다면, 이쪽은 '일관적인가'를 센다.
//   버튼·입력창이 몇 가지 모양으로 갈렸는지, 라운드·테두리가 몇 종인지,
//   파랑이 몇 가지 역할을 겸하는지, 회색 글씨가 실제로 읽히는지(WCAG 대비).
// ponytail: 화면에 실제로 그려진 것만 센다(계산된 스타일). CSS 원문의 죽은 규칙은 안 본다.
//   상한: 탭을 열어 본 것만 잡으므로 모달·드로어 안쪽은 빠진다. 필요해지면 모달을 열고 한 번 더 재는 식으로.
import { chromium } from 'playwright-core';
import { bootApp } from './lib/boot-fake-app.mjs';

const TABS = ['tabToday', 'tab2', 'tab3', 'tabMaint', 'tabSafety', 'tab1', 'tab6', 'tab4',
              'tab8', 'tab5', 'tab7', 'tabMonthly', 'tabDash', 'tabStdLog', 'tabLegal'];
const NAME = { tabToday: '오늘 적기', tab2: '업무 기록', tab3: '모아보기', tabMaint: '보수 이력',
    tabSafety: '법정 점검', tab1: '캘린더', tab6: '결재함', tab4: '기안 작성', tab8: '지출 결재',
    tab5: '회의록 작성', tab7: '회의록 조회', tabMonthly: '월별 보고서', tabDash: '현황판',
    tabStdLog: '표준 관리일지', tabLegal: '분쟁 도우미' };

const browser = await chromium.launch({ channel: 'msedge' });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await page.goto('http://localhost:5599', { waitUntil: 'networkidle' });
await bootApp(page);
await page.waitForTimeout(400);

// 훅을 태워야 실제로 그려진다 — goTab 만으로는 빈 화면을 재게 된다(audit-ui.mjs 에서 실제로 났다)
const goTab = (id) => page.evaluate(async (tid) => {
    const dom = await import('/js/utils/dom.js');
    dom.changeTab(tid, null);
    const HOOK = { tabStdLog: ['/js/features/stdlog.js', 'onStdLogTabEnter'],
        tabMonthly: ['/js/features/monthlyReport.js', 'onMonthlyReportTabEnter'],
        tabToday: ['/js/features/today.js', 'onTodayTabEnter'] };
    const h = HOOK[tid];
    if (h) { const m = await import(h[0]); if (m[h[1]]) await m[h[1]](); }
}, id);

const MEASURE = () => {
  const rgb = (s) => { const m = (s || '').match(/[\d.]+/g); return m ? m.slice(0, 3).map(Number) : null; };
  const alpha = (s) => { const m = (s || '').match(/[\d.]+/g); return m && m.length > 3 ? Number(m[3]) : 1; };
  const hex = (c) => (c ? '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase() : null);
  const lum = (c) => { const f = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
      return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  // 투명 배경은 부모로 거슬러 올라가 실제 바탕을 찾는다 — 안 그러면 대비가 전부 거짓으로 통과한다
  const bgOf = (el) => { let e = el;
      while (e) { const c = getComputedStyle(e).backgroundColor; if (alpha(c) > 0.5 && rgb(c)) return rgb(c); e = e.parentElement; }
      return [255, 255, 255]; };
  // 파랑 판정: 채도가 있고, 파랑이 최대 채널이며, 색상각이 파랑 구간
  const isBlue = (c) => { if (!c) return false;
      const [r, g, b] = c, mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
      if (d < 26) return false;
      if (b !== mx) return false;
      let h = (4 + (r - g) / d) * 60; if (h < 0) h += 360;
      return h >= 190 && h <= 265; };

  const vis = [...document.querySelectorAll('.tab-content')].find((p) => p.offsetParent !== null) || document.body;

  const btns = [], inputs = [], radii = {}, borders = {}, fonts = {},
        blueRoles = { 글자: 0, 배경: 0, 테두리: 0 }, lowContrast = [], cards = [];

  for (const el of vis.querySelectorAll('*')) {
    if (el.offsetParent === null) continue;
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;

    const rad = parseFloat(cs.borderRadius) || 0;
    const bw = parseFloat(cs.borderTopWidth) || 0;
    const bc = rgb(cs.borderTopColor);
    const fg = rgb(cs.color), bg = rgb(cs.backgroundColor), bgEff = bgOf(el);
    const fs = Math.round(parseFloat(cs.fontSize));

    if (rad > 0) radii[rad] = (radii[rad] || 0) + 1;
    if (bw > 0 && bc && alpha(cs.borderTopColor) > 0.1) {
      const k = bw + 'px ' + hex(bc); borders[k] = (borders[k] || 0) + 1;
    }
    if (isBlue(fg)) blueRoles.글자++;
    if (alpha(cs.backgroundColor) > 0.5 && isBlue(bg)) blueRoles.배경++;
    if (bw > 0 && isBlue(bc)) blueRoles.테두리++;

    // 글자는 '직접 텍스트를 가진' 요소만 — 안 그러면 부모가 자식 글자를 중복해서 센다
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
    if (own && fg) {
      fonts[fs] = (fonts[fs] || 0) + 1;
      const cr = ratio(fg, bgEff);
      const big = fs >= 24 || (fs >= 19 && Number(cs.fontWeight) >= 600);
      if (cr < (big ? 3 : 4.5)) lowContrast.push({
        글자: el.textContent.trim().slice(0, 26), 크기: fs, 굵기: cs.fontWeight,
        색: hex(fg), 바탕: hex(bgEff), 대비: Math.round(cr * 100) / 100 });
    }

    const tag = el.tagName;
    if (tag === 'BUTTON' || (tag === 'A' && cs.display !== 'inline' && rad > 0)) {
      btns.push({ h: Math.round(r.height), rad, fs, w: cs.fontWeight,
        bg: alpha(cs.backgroundColor) > 0.5 ? hex(bg) : 'none', bd: bw ? hex(bc) : 'none',
        t: el.textContent.trim().slice(0, 14) });
    }
    if ((tag === 'INPUT' && !['checkbox', 'radio', 'hidden'].includes(el.type)) || tag === 'SELECT' || tag === 'TEXTAREA')
      inputs.push({ h: Math.round(r.height), rad, fs, bd: bw ? bw + 'px ' + hex(bc) : 'none', tag });
    // 카드 = 테두리(또는 그림자) + 라운드 + 안쪽 여백 + 블록 자식
    if (rad >= 6 && (bw > 0 || cs.boxShadow !== 'none') && parseFloat(cs.paddingTop) >= 8
        && el.querySelector('*') && r.height > 40 && r.width > 120)
      cards.push((el.className || el.tagName).toString().split(' ')[0].slice(0, 26));
  }
  return { btns, inputs, radii, borders, fonts, blueRoles, lowContrast, cards };
};

const all = { radii: {}, borders: {}, fonts: {}, blueRoles: { 글자: 0, 배경: 0, 테두리: 0 } };
const perTab = {};
for (const id of TABS) {
  await goTab(id); await page.waitForTimeout(260);
  const m = await page.evaluate(MEASURE);
  perTab[NAME[id]] = m;
  for (const k of ['radii', 'borders', 'fonts'])
    for (const [a, b] of Object.entries(m[k])) all[k][a] = (all[k][a] || 0) + b;
  for (const k of Object.keys(all.blueRoles)) all.blueRoles[k] += m.blueRoles[k];
}
await browser.close();

const P = console.log;
const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n);
P('\n══════ 디자인 시스템 실측 ══════\n');

P('[모서리 라운드 · 종류와 사용 횟수]');
top(all.radii, 14).forEach(([k, v]) => P('  ' + (k + 'px').padStart(7) + '  ' + String(v).padStart(4) + '회'));
P('  → 총 ' + Object.keys(all.radii).length + '종');

P('\n[테두리 · 굵기+색 종류]');
top(all.borders, 14).forEach(([k, v]) => P('  ' + k.padEnd(18) + ' ' + String(v).padStart(4) + '회'));
P('  → 총 ' + Object.keys(all.borders).length + '종');

P('\n[글자 크기 분포]');
Object.entries(all.fonts).sort((a, b) => Number(b[0]) - Number(a[0]))
  .forEach(([k, v]) => P('  ' + (k + 'px').padStart(6) + ' ' + String(v).padStart(5) + '개'));

P('\n[파랑이 맡은 역할] 글자 ' + all.blueRoles.글자 + ' · 배경 ' + all.blueRoles.배경 + ' · 테두리 ' + all.blueRoles.테두리);

P('\n[버튼 모양 종류 — 높이/라운드/글자/굵기/배경/테두리]');
const bshape = {};
for (const t of Object.values(perTab)) for (const b of t.btns) {
  const k = b.h + 'px r' + b.rad + ' ' + b.fs + 'px w' + b.w + ' bg:' + b.bg + ' bd:' + b.bd;
  (bshape[k] ||= []).push(b.t);
}
Object.entries(bshape).sort((a, b) => b[1].length - a[1].length).slice(0, 18)
  .forEach(([k, v]) => P('  ' + k.padEnd(56) + ' ' + String(v.length).padStart(3) + '개  ' + [...new Set(v)].slice(0, 3).join(', ')));
P('  → 총 ' + Object.keys(bshape).length + '종');

P('\n[입력창 모양 종류 — 높이/라운드/글자/테두리]');
const ishape = {};
for (const t of Object.values(perTab)) for (const i of t.inputs) {
  const k = i.tag + ' ' + i.h + 'px r' + i.rad + ' ' + i.fs + 'px ' + i.bd;
  ishape[k] = (ishape[k] || 0) + 1;
}
top(ishape, 16).forEach(([k, v]) => P('  ' + k.padEnd(46) + ' ' + String(v).padStart(3) + '개'));
P('  → 총 ' + Object.keys(ishape).length + '종');

P('\n[대비 미달 글자 · WCAG AA 기준]');
const seen = new Set(); let lc = 0;
for (const [n, t] of Object.entries(perTab)) for (const x of t.lowContrast) {
  const k = x.색 + '|' + x.바탕 + '|' + x.크기; if (seen.has(k)) continue; seen.add(k); lc++;
  P('  ' + n.padEnd(12) + ' ' + x.대비 + ':1  ' + x.크기 + 'px ' + x.색 + ' on ' + x.바탕 + '  "' + x.글자 + '"');
}
if (!lc) P('  없음');

P('\n[카드 개수 · 화면별]');
for (const [n, t] of Object.entries(perTab))
  P('  ' + n.padEnd(14) + ' ' + String(t.cards.length).padStart(3) + '개  ' + [...new Set(t.cards)].slice(0, 4).join(' · '));
P('');

// 대비만은 '보고'가 아니라 '검사'다 — 실사용자가 5060대라 안 읽히는 글자는 기능 고장에 가깝다.
// ★한 번 무너진 전력이 있다: 토큰은 고쳐 놓고 하드코딩을 안 걷어서 화면은 그대로였다(2026-08-23).
//   그래서 사람이 눈으로 확인하는 대신 종료 코드로 막는다.
if (lc) { console.error('대비 미달 ' + lc + '종 — WCAG AA 미달 글자가 있다'); process.exit(1); }
