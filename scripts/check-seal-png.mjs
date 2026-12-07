// 직인 사진 → 투명 PNG(photos.js sealPngFromPhoto) 검사 — 실행: node scripts/check-seal-png.mjs
// 왜: 12-07 한빛 직인 사진 옆의 주황 천까지 '빨강'으로 잡혀 직인이 구석에 작게 잘렸다.
//   붉은 고리(도장) + 주황 띠 + 어두운 갈색 점을 그린 합성 그림을 넣어, 결과가 고리만 감싸는지 본다.
//   ★실제 직인 사진은 위조 위험이 있어 저장소에 두지 않는다(photos.js 주석) — 그래서 합성 그림.
//   ★함수는 photos.js 소스에서 그대로 떼어 쓴다(사본 검사 금지). 머테이션: 주황 깎기 줄을 빼면 빨개진다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const src = readFileSync(new URL('../public/js/features/photos.js', import.meta.url), 'utf8');
const fn = src.slice(src.indexOf('async function sealPngFromPhoto'), src.indexOf('async function registerSeal'));
assert.ok(fn.includes('createImageBitmap'), 'sealPngFromPhoto 본문을 못 찾았다');

const browser = await chromium.launch({ channel: 'msedge' });
try {
    const page = await browser.newPage();
    const r = await page.evaluate(async (fn) => {
        const sealPngFromPhoto = eval('(' + fn.trim() + ')');
        const c = new OffscreenCanvas(1000, 1000), x = c.getContext('2d');
        x.fillStyle = '#F2F2F0'; x.fillRect(0, 0, 1000, 1000);                                   // 종이
        x.strokeStyle = 'rgb(170,90,110)'; x.lineWidth = 14; x.beginPath(); x.arc(300, 500, 120, 0, Math.PI * 2); x.stroke();   // 도장 고리(한빛 잉크 실측색)
        x.fillStyle = 'rgb(224,141,76)'; x.fillRect(850, 0, 120, 1000);                           // 주황 천
        x.fillStyle = 'rgb(84,38,24)'; for (let y = 20; y < 1000; y += 40) x.fillRect(838, y, 8, 8);   // 천 가장자리 갈색 그늘
        const png = await sealPngFromPhoto(await c.convertToBlob({ type: 'image/png' }));
        const bm = await createImageBitmap(png);
        return { w: bm.width, h: bm.height };
    }, fn);
    // 고리 지름 = 240 + 선 14 ≈ 254 · 여백 8 → 약 262. 주황 띠가 섞이면 600 넘게 커지고 400 으로 줄여 담긴다
    assert.ok(r.w === r.h, `정사각이 아니다 ${r.w}×${r.h}`);
    assert.ok(r.w > 230 && r.w < 300, `결과 폭 ${r.w} — 고리(약 262)만 담겨야 한다. 주황 띠·갈색 점이 섞였다`);
    console.log(`✓ check-seal-png — 주황 띠·갈색 점 옆의 붉은 고리만 잘라 냄 (${r.w}×${r.h})`);
} finally { await browser.close(); }
