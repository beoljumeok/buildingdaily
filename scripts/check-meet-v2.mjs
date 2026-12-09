// 회의록 새 서식(12-09) 검사 — node scripts/check-meet-v2.mjs
//   ① 파일럿(ui-v2 아님)은 옛 칸 그대로 · ② ui-v2 는 안건 칸 · ③ 골라 넣기: 점검·보수 합계·민원 합계만 처음 체크, 일과(3일 이상) 빠짐
//   ④ 임시 저장 → 초기화 → 불러오기: 안건·결과 그대로 · ⑤ 옛 저장본(agendas 없음)은 옛 칸 · ⑥ 저장본 열기에서 한 장 줄이기 안 함
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) fail++; };
const b = await chromium.launch({ channel: 'msedge' });
const app = await openFakeApp(b); const { page } = app;
const errs = []; page.on('pageerror', e => errs.push(e.message));
const enter = v2 => page.evaluate(async v2 => {
  document.body.classList.toggle('ui-v2', v2);
  (await import('/js/utils/dom.js')).changeTab('tab5', document.querySelector('.sb6-item[data-tab="tab5"]'));
  (await import('/js/features/documentPreviews.js')).renderDocumentPreview('tab5');
}, v2);
const shown = sel => page.evaluate(s => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none' && !!e.offsetParent; }, sel);

await enter(false);
ok(await shown('#meetAccSection') && !(await shown('#meetAgendaSection')), '① 파일럿: 회계표 있고 안건 칸 없음');
await enter(true);
ok(!(await shown('#meetAccSection')) && await shown('#meetAgendaSection') && !(await shown('#thisMonthResolution')), '② ui-v2: 안건 칸 · 회계표·당월 의결사항 없음');

await page.evaluate(() => {
  const put = (c, rows) => window.__rows(c).push(...rows.map((r, i) => ({ _id: c + i, ...r })));
  put('legalCheckups', [{ name: '소방시설 작동점검', date: '2026-11-10', completed: true }, { name: '승강기 정기검사', date: '2026-11-28', completed: false }]);
  put('maintHistory', [{ name: '복도등 LED 교체', date: '2026-11-04', amount: 860000 }, { name: '옥상 방수 보수', date: '2026-11-12', amount: 2800000 }]);
  put('complaints', [{ date: '2026-11-03', title: '누수', status: '완료' }, { date: '2026-11-05', title: '502호 배수 지연', status: '처리중' }]);
  put('workLogs', [1, 2, 3, 4].map(d => ({ date: `2026-11-0${d}`, content: d === 2 ? '- 단지 순찰\n- 보온재 점검\n1. 305호 누수 점검' : '- 단지 순찰' })));
  const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
  set('meetDate', '2026-12-12'); set('lastMonthReport', '');
});
await page.click('[data-action="pickPrevRecords"]');
await page.waitForSelector('#uiModal .meet-pick');
const pick = await page.evaluate(() => [...document.querySelectorAll('#uiModal .meet-pick label')].map(l => (l.querySelector('input').checked ? '✓' : '·') + l.textContent.trim()));
ok(JSON.stringify(pick) === JSON.stringify(['✓소방시설 작동점검 완료 (11/10)', '✓복도등 LED 교체 외 보수 1건 · 3,660,000원', '·복도등 LED 교체 · 860,000원', '·옥상 방수 보수 · 2,800,000원',
  '✓민원 2건 접수 · 1건 처리 완료', '·502호 배수 지연 — 처리 중', '·보온재 점검 (11/2)', '·305호 누수 점검 (11/2)']), '③ 골라 넣기 목록·처음 체크 (순찰=일과 빠짐 · 글머리만 지우고 305호는 남김) ' + JSON.stringify(pick));
await page.click('#modalConfirm');
ok(await page.inputValue('#lastMonthReport') === '① 소방시설 작동점검 완료 (11/10)\n② 복도등 LED 교체 외 보수 1건 · 3,660,000원\n③ 민원 2건 접수 · 1건 처리 완료', '③ 고른 줄만 번호 붙여 넣음');

const r = await page.evaluate(async () => {
  const m = await import('/js/features/meetings.js');
  const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
  set('meetAg0_title', '첫 안건의 건'); set('meetAg0_reason', '- 사유'); document.querySelector('[data-action="addMeetAgenda"]').click();
  set('meetAg1_title', '둘째 <b>안건</b>'); document.querySelector('input[name="meetAg1_res"][value="부결"]').checked = true;
  document.querySelector('[data-action="moveMeetAgenda"][data-i="1"][data-d="-1"]').click();   // 둘째를 위로
  const before = JSON.stringify(m.readMeetingDraft().agendas);
  m.submitMeeting('임시저장'); document.getElementById('modalConfirm').click(); await new Promise(r => setTimeout(r, 800));
  document.getElementById('modalConfirm').click();
  const saved = window.__rows('meetings').at(-1);
  m.resetMeetForm(); document.getElementById('modalConfirm').click(); document.getElementById('modalConfirm').click();
  const cleared = document.querySelectorAll('#meetAgendaList .meet-ag').length === 1 && !document.getElementById('meetAg0_title').value;
  m.restoreLocalMeetingDraft(saved.rawData);
  const same = before === JSON.stringify(m.readMeetingDraft().agendas);
  const v2Doc = document.querySelector('#meetPreviewArea #meetDocInner');
  m.restoreLocalMeetingDraft({ meetType: 'regular', agendaTitle: '옛 안건', thisMonthResolution: '① 옛 의결', inc1_cur: 1000 });
  const oldForm = !document.querySelector('#tab5 .doc-form').classList.contains('meet-v2') && document.getElementById('agendaTitle').value === '옛 안건';
  const inner = document.createElement('div'); inner.innerHTML = saved.html; const d = inner.querySelector('#meetDocInner'); document.body.append(inner);
  m.fitMeetOnePage(d); const zoom = d.style.zoom; inner.remove();
  return { saved: { title: saved.title, fmt: saved.rawData.fmt, res: saved.rawData.thisMonthResolution, html: saved.html }, cleared, same, oldForm, zoom, v2cls: v2Doc?.className };
});
ok(r.saved.fmt === 'v2' && r.saved.title === '둘째 <b>안건</b>' && r.saved.res === '① 둘째 <b>안건</b> — 부결\n② 첫 안건의 건', '④ 순서 바꾼 안건 저장 · 목록 제목·휴대폰 요약 ' + JSON.stringify(r.saved.res));
ok(!r.saved.html.includes('<b>안건</b>') && r.saved.html.includes('&lt;b&gt;안건'), '④ 안건 제목은 이스케이프되어 문서에 들어감');
ok(r.saved.html.includes('■ 부결') && r.saved.html.includes('안건 2'), '④ 결과 ■ 표시 · 안건별 표');
ok(r.cleared && r.same && r.v2cls === 'meet-v2', '④ 초기화 후 불러오기: 안건·결과 그대로');
ok(r.oldForm, '⑤ 옛 저장본은 옛 칸으로');
ok(!r.zoom, '⑥ 새 서식 저장본은 한 장 줄이기 안 함');
ok(!errs.length, '페이지 에러 없음 ' + errs.join(' | '));
await app.close(); await b.close();
console.log(fail ? `\n  실패 ${fail}` : '\n  전부 통과'); process.exit(fail ? 1 : 0);
