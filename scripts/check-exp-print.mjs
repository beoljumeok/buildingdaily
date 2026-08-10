// 지출품의서 인쇄 회귀 체크 — 첨부 사진이 뒷장으로 밀리지 않는지 실제 A4 PDF로 확인
// 실행: node scripts/check-exp-print.mjs
//
// 왜 필요한가: 2026-08-07 실사용자 지적 "첨부한 엑셀 사진이 뒤페이지로 넘어감".
//   원인은 첨부 컨테이너의 display:flex(§4.9 — flex는 인쇄 시 페이지 분할이 안 된다) +
//   화면용 여백을 그대로 인쇄에 써서 머리표가 70mm를 먹은 것. 결과 3쪽(1쪽이 텅 빔).
//   max-height는 195mm가 경계값 — 200mm면 서명이 2쪽으로 밀린다.
//
// ponytail: expenses.js의 <style> 블록을 파일에서 그대로 뽑아 쓴다(사본을 두면 드리프트).
//   머리표 HTML은 사본이라 expenses.js 서식을 바꾸면 여기 상수도 같이 손봐야 한다.
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(pathToFileURL(join(ROOT, 'package.json')).href);

const src = readFileSync(join(ROOT, 'public/js/features/expenses.js'), 'utf8');
const m = src.match(/<style>([\s\S]*?)<\/style>/);
if (!m) { console.error('FAIL: expenses.js에서 인쇄용 <style> 블록을 찾지 못했습니다'); process.exit(1); }
const STYLE = m[1];

// 주석에 '§4.9 display:flex 금지'라고 적혀 있으므로 주석을 걷어내고 검사한다(오탐 방지)
const docBody = src.slice(src.indexOf('const docHtml'), src.indexOf('expPreviewArea'))
    .replace(/\/\*[\s\S]*?\*\//g, '');
if (/display\s*:\s*flex/.test(docBody)) {
    console.error('FAIL: 인쇄 문서 본문에 display:flex가 있습니다 (§4.9 — 페이지 분할 불가)');
    process.exit(1);
}

let chromium;
try { ({ chromium } = require('playwright-core')); }
catch { console.log('SKIP: playwright-core 없음 — 정적 검사만 통과'); process.exit(0); }

// 세로로 긴 첨부(엑셀 내역서 스크린샷과 같은 비율)를 만들어 최악 조건으로 검사
const b = await chromium.launch({ channel: 'msedge' });
const gen = await b.newPage({ viewport: { width: 900, height: 1300 } });
const rows = Array.from({ length: 28 }, (_, i) => `<tr><td>${i + 1}</td><td>지출 항목 ${i + 1}</td><td>${((i + 1) * 13700).toLocaleString()}원</td></tr>`).join('');
await gen.setContent(`<style>body{margin:0;padding:24px;font-family:sans-serif}table{width:100%;border-collapse:collapse}td,th{border:1px solid #999;padding:6px}</style><table>${rows}</table>`);
const img = 'data:image/png;base64,' + (await gen.screenshot({ fullPage: true })).toString('base64');
await gen.close();

const body = `<style>${STYLE}</style>
<div class="exp-doc" style="font-family:'Malgun Gothic',sans-serif; padding:20px;">
  <h2 style="text-align:center; margin-bottom:30px; font-size:24px;">지출품의서</h2>
  <table style="width:100%; border-collapse:collapse; margin-bottom:20px;">
    <tr><td style="border:1px solid #ddd;padding:12px;background:#f5f5f5;width:100px;font-weight:bold;">품의일자</td><td style="border:1px solid #ddd;padding:12px;">2026.08.07</td></tr>
    <tr><td style="border:1px solid #ddd;padding:12px;background:#f5f5f5;font-weight:bold;">제목</td><td style="border:1px solid #ddd;padding:12px;">8월 자재 구매의 건</td></tr>
  </table>
  <p class="exp-doc-attach-label" style="font-weight:bold; margin-bottom:15px;">첨부 파일</p>
  <div class="exp-doc-attach" style="text-align:center;">
    <img src="${img}" style="display:block; max-width:100%; margin:0 auto 15px; border:1px solid #ddd; border-radius:8px;">
  </div>
  <p class="exp-doc-sign" style="text-align:right; margin-top:30px; font-weight:bold;">한빛프라자 관리사무소</p>
</div>`;

const p = await b.newPage();
await p.setContent(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>@media print{@page{size:A4;margin:10mm}body{margin:0;padding:0}}body{font-family:'Malgun Gothic',sans-serif}</style></head><body>${body}</body></html>`, { waitUntil: 'networkidle' });
const pdf = await p.pdf({ format: 'A4', margin: { top: '10mm', right: '10mm', bottom: '10mm', left: '10mm' }, printBackground: true });
await b.close();

// 쪽 수만 세면 되므로 PDF의 /Type /Page 개수를 직접 센다(pymupdf 의존 제거)
const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
if (pages !== 1) {
    console.error(`FAIL: 세로로 긴 첨부 1장짜리 지출품의서가 ${pages}쪽으로 인쇄됩니다 (1쪽이어야 함)`);
    console.error('      → expenses.js 인쇄 <style>의 max-height/여백 압축을 확인하세요');
    process.exit(1);
}
console.log('check-exp-print: 통과 — 첨부가 뒷장으로 밀리지 않고 1쪽에 들어갑니다');
