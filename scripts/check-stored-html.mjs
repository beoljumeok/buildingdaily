// 저장된 문서 HTML 정화 점검 — 실행: node scripts/check-stored-html.mjs   (로컬 서버 5599 필요)
//
// 지키는 것: **저장해 둔 문서를 다시 열었을 때, 화면에 없던 글자가 생기지 않는다.**
//   2026-08-24 실사용 장애: 지출품의서를 임시저장함에서 열면 문서 맨 위에
//   "@media print { .exp-doc h2 { font-size: 20pt !important; } ... }" 가 통째로 글자로 찍혔다.
//   sanitizeStoredHtml 이 허용 안 된 태그를 '텍스트 노드로 치환'하는데, <style> 도 거기 걸려
//   CSS 원문이 본문이 되어 버렸다.
//
// 동시에 지켜야 하는 것: <style> 을 그냥 지우면 안 된다 — printDoc 이 이 DOM 을 그대로
//   인쇄해서, 첨부 사진 크기 같은 인쇄 전용 규칙(§4.9)이 통째로 빠진다.
import assert from 'node:assert';
import { chromium } from 'playwright-core';
import { bootApp } from './lib/boot-fake-app.mjs';

const browser = await chromium.launch({ channel: 'msedge' });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
await page.goto('http://localhost:5599', { waitUntil: 'networkidle' });
await bootApp(page);
await page.waitForTimeout(400);

const r = await page.evaluate(async () => {
  const box = document.createElement('div');
  box.id = '__sanTest';
  document.body.appendChild(box);
  const ap = await import('/js/features/approvals.js');

  const put = (h) => { ap.setSanitizedHtml('__sanTest', h); return box; };
  const out = {};

  // ① 우리 서식이 쓰는 <style> — 글자로 새면 안 되고, 요소는 남아야 한다
  const withStyle = '<style>@media print { .exp-doc h2 { font-size: 20pt !important; } }</style>'
                  + '<div class="exp-doc"><h2>지출품의서</h2></div>';
  put(withStyle);
  out.본문에_CSS_글자 = /@media|font-size|!important/.test(box.innerText || '');
  out.style요소_남음 = !!box.querySelector('style');

  // ② 외부 요청이 섞인 CSS 는 통째로 지운다
  put('<style>body{background:url(https://evil.example/x)}</style><div>본문</div>');
  out.위험CSS_제거됨 = !box.querySelector('style');
  out.위험CSS_글자로안샘 = !/evil\.example|background/.test(box.innerText || '');

  // ③ script 는 글자로도 남지 않는다
  put('<script>alert(1)<\/script><div>본문</div>');
  out.script_글자로안샘 = !/alert/.test(box.innerText || '');

  // ④ 알 수 없는 태그는 예전처럼 글자만 남긴다(내용 유실 금지)
  put('<section>지켜야 할 본문</section>');
  out.모르는태그_내용보존 = /지켜야 할 본문/.test(box.innerText || '');

  box.remove();
  return out;
});
await browser.close();

assert.ok(!r.본문에_CSS_글자,
    '★<style> 안의 CSS 가 본문 글자로 새어 나온다 — 문서 맨 위에 @media print 규칙이 찍힌다');
assert.ok(r.style요소_남음,
    '★<style> 요소가 통째로 사라졌다 — printDoc 이 이 DOM 을 인쇄하므로 인쇄 전용 규칙(§4.9)이 빠진다');
assert.ok(r.위험CSS_제거됨, '외부 요청(url()·@import)이 있는 CSS 가 살아남았다');
assert.ok(r.위험CSS_글자로안샘, '지운 CSS 가 글자로 남았다 — 지우는 의미가 없다');
assert.ok(r.script_글자로안샘, 'script 원문이 본문 글자로 남는다');
assert.ok(r.모르는태그_내용보존, '알 수 없는 태그를 지우면서 안쪽 본문까지 날렸다');

console.log('check-stored-html OK — CSS 안 새고 · style 요소는 인쇄용으로 보존 · 위험 CSS 제거 · 본문 유실 없음');
