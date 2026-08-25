// 상신취소 → 임시저장함 → 다시 열기 : 문서번호가 안 바뀌는가
//   실행: node scripts/check-docno-recall.mjs   (로컬 서버 5599 필요)
//
// 2026-08-24 실사용 장애의 그 경로다. 소장이 결재 올린 공문을 상신취소하면 같은 문서가
// status:'임시저장' 으로 되돌아온다(approvals.js updateApprovalStatus). 그걸 다시 열었을 때
// 문서번호가 달라지면 이미 나간 공문과 대장이 어긋난다 — 되돌릴 방법이 없다.
//
// 특히 '미리보기가 다시 그려질 때'를 본다. 미리보기는 키를 칠 때마다 도는데, 예전엔 그때마다
// 채번 함수가 돌아 번호를 갈아엎었다.
import assert from 'node:assert';
import { chromium } from 'playwright-core';
import { bootApp } from './lib/boot-fake-app.mjs';

const browser = await chromium.launch({ channel: 'msedge' });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 980 } })).newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
await page.goto('http://localhost:5599', { waitUntil: 'networkidle' });
await bootApp(page);
await page.waitForTimeout(400);

const r = await page.evaluate(async () => {
  const dom = await import('/js/utils/dom.js');
  const store = await import('/js/store.js');
  const docs = await import('/js/features/docs.js');
  dom.changeTab('tab4', null);
  await new Promise((z) => setTimeout(z, 400));

  const ISSUED = '한빛 26-25';   // 이미 나간 번호

  // 결재함에 다른 문서들이 실려 있는 상태를 만든다 — 예전엔 이 목록이 갱신될 때 번호가 바뀌었다
  store.state.approvalsData = [
    { id: 'a1', rawData: { docNo: '한빛 26-30', type: 'doc' } },
    { id: 'a2', rawData: { docNo: '한빛 26-31', type: 'doc' } },
  ];

  // 상신취소된 문서를 임시저장함에서 불러오는 것과 같은 경로
  docs.restoreDocFromRawData({
    type: 'doc', docNo: ISSUED, docDraftDate: '2026-07-24', docDrafter: '관리소장',
    docTitle: '화단 경계석 설치 자재 구매의 건', docPurpose: '경계석을 설치하고자 합니다.',
    docRetention: '5년', docAttach: '1.거래명세서 2부',
  });
  await new Promise((z) => setTimeout(z, 300));
  const 불러온직후 = document.getElementById('docNo').value;

  // ① 미리보기 재렌더(키 입력) — 예전에 번호가 바뀌던 지점
  const ta = document.getElementById('docPurpose');
  ta.value = ta.value + ' 검토 후 승인하여 주시기 바랍니다.';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((z) => setTimeout(z, 600));
  const 타이핑후 = document.getElementById('docNo').value;

  // ② 결재함 구독이 갱신되고 다시 렌더 — 예전에 번호가 또 바뀌던 지점
  store.state.approvalsData = [
    ...store.state.approvalsData,
    { id: 'a3', rawData: { docNo: '한빛 26-32', type: 'doc' } },
  ];
  document.getElementById('docTitle').dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((z) => setTimeout(z, 600));
  const 구독갱신후 = document.getElementById('docNo').value;

  // ③ 기안일자를 바꿔도(연도 접두어가 달라지는 조건) 안 바뀌어야 한다
  const dt = document.getElementById('docDraftDate');
  dt.value = '2026-08-24';
  dt.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise((z) => setTimeout(z, 400));
  const 날짜변경후 = document.getElementById('docNo').value;

  // ④ 미리보기에 실제로 그 번호가 찍히는가
  const 미리보기 = (document.getElementById('docPreviewArea').textContent || '').includes(ISSUED);

  return { ISSUED, 불러온직후, 타이핑후, 구독갱신후, 날짜변경후, 미리보기 };
});
await browser.close();

assert.strictEqual(r.불러온직후, r.ISSUED, `임시저장 문서를 불러왔는데 번호가 다르다 → "${r.불러온직후}"`);
assert.strictEqual(r.타이핑후, r.ISSUED,
    `★본문을 치는 것만으로 문서번호가 바뀌었다 → "${r.타이핑후}"\n`
    + '  (미리보기가 다시 그려질 때 채번이 도는 경로가 되살아났다)');
assert.strictEqual(r.구독갱신후, r.ISSUED,
    `★결재함 목록이 갱신되자 문서번호가 바뀌었다 → "${r.구독갱신후}"\n`
    + '  (다른 사람이 문서를 올리기만 해도 내 화면의 번호가 갈아엎힌다는 뜻)');
assert.strictEqual(r.날짜변경후, r.ISSUED, `기안일자를 바꾸자 번호가 바뀌었다 → "${r.날짜변경후}"`);
assert.ok(r.미리보기, '미리보기에 그 문서번호가 안 찍힌다');
assert.strictEqual(errs.length, 0, '예외 발생: ' + errs.join(' | '));

console.log('check-docno-recall OK — 상신취소본을 열고 타이핑·구독갱신·날짜변경 모두에서 번호 불변');
