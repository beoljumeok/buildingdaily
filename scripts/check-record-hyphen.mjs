/**
 * 업무 기록 입력칸의 개조식 '-' 가 화면에서 접힌 줄을 따라가는지 — 2026-10-13 실사용 신고
 *
 * 왜: 하이픈 칸이 줄바꿈(\n) 개수만큼만 '-' 를 찍어서, 긴 줄이 화면에서 두 줄로 접히면
 *   하이픈이 접힌 자리에 붙고 그 아래 줄이 하나씩 밀렸다(마지막 줄은 하이픈 없음).
 *   ★글자 확대(zoom 1.25)에서는 textarea 가 같은 폭의 div 보다 일찍 꺾인다 — 그래서 재는 칸은 textarea 다.
 * 무엇을 재나(실제 렌더 · §8-4): 칸이 넘칠 만큼 긴 글에서
 *   ① 하이픈 칸의 줄 수 = textarea 가 실제로 그린 줄 수  ② '-' 개수 = 논리 줄 수
 *   ③ 맨 아래까지 내렸을 때 두 칸의 scrollTop 이 같다(하이픈이 처지지 않는다)
 *
 *   node scripts/check-record-hyphen.mjs            정상 검사
 *   node scripts/check-record-hyphen.mjs --mutate   고친 두 곳을 각각 되돌린 사본으로 — 둘 다 빨개져야 정상
 *
 * 로그인·Firestore 없음(scripts/lib/boot-fake-app.mjs). 아무것도 저장하지 않는다. 표시 문장은 예시.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const PUB = join(ROOT, 'public');
const require = createRequire(pathToFileURL(join(ROOT, 'package.json')).href);
const { chromium } = require('playwright-core');
const { bootApp } = await import(pathToFileURL(join(ROOT, 'scripts/lib/boot-fake-app.mjs')).href);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

// 머테이션 — record.js 의 고친 자리를 하나씩 옛 동작으로
const MUTATIONS = [
    { name: '접힌 줄 무시(옛 동작: 논리 줄마다 한 줄)', re: /const rows = Math\.max\(1, Math\.round\(\(m\.scrollHeight - pad\) \/ lh\)\);/, to: 'const rows = 1;' },
    { name: '끝 빈 줄 제거(스크롤 끝에서 하이픈 처짐)', re: /\}\)\.join\('\\n'\) \+ '\\n ';/, to: "}).join('\\n');" },
];

function serve(mut) {
    const server = createServer(async (req, res) => {
        try {
            const rel = normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^([/\\])+/, '');
            const file = join(PUB, rel || 'index.html');
            if (!file.startsWith(PUB)) { res.writeHead(403).end(); return; }
            let body = await readFile(file);
            if (mut && file.endsWith(join('features', 'record.js'))) {
                const src = body.toString('utf8');
                if (!mut.re.test(src)) throw new Error(`머테이션 대상을 못 찾음: ${mut.name} — re 를 고칠 것`);
                body = Buffer.from(src.replace(mut.re, mut.to), 'utf8');
            }
            res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
        } catch (e) { res.writeHead(e.code === 'ENOENT' ? 404 : 500).end(String(e.message)); }
    });
    return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port })));
}

// 글자 크기(normal = 보통 · null = 기본 '크게' · xlarge = 아주 크게) × PC·휴대폰 폭
const CASES = [
    { font: 'normal', w: 1366, h: 900 }, { font: null, w: 1366, h: 900 }, { font: 'xlarge', w: 1366, h: 900 },
    { font: 'normal', w: 375, h: 812 }, { font: 'xlarge', w: 375, h: 812 },
];
const LINES = [
    '시설물 전체 점검 결과 이상 없음',
    '전기차충전기 설치 작업 참관',
    '협력업체 방문해 충전기 설치 현장 확인, 통신트레이에 전기선 설치 시 노이즈 발생으로 장애가 생길 수 있다고 공사업체에 재작업 요청',
    '',
    '관리단회장 지시사항- 관리단 회의 일정 문의 및 전기충전기 설치 사진 전달',
    ...Array.from({ length: 8 }, (_, i) => `지하주차장 순찰 ${i + 1}회차 결과 특이사항 없음 확인 후 관리단에 보고, 다음 주 재점검 예정이며 관리업체와 일정 협의 진행`),
];

async function measure(browser, base, { font, w, h }) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    if (font) await ctx.addInitScript((f) => { try { localStorage.setItem('danjion_font_size', f); } catch (e) { /* 무시 */ } }, font);
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    try {
        await page.goto(base + '/index.html', { waitUntil: 'load' });
        await bootApp(page);
        return await page.evaluate(async (lines) => {
            (await import('/js/utils/dom.js')).changeTab('tab2', null);
            const ta = document.getElementById('logContent'), ov = document.getElementById('hyphenOverlay');
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            ta.value = lines.join('\n');
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            await wait(300);
            const cs = getComputedStyle(ta);
            const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom), lh = parseFloat(cs.lineHeight);
            ta.scrollTop = 1e6; ta.dispatchEvent(new Event('scroll')); await wait(100);
            const rows = ov.textContent.replace(/\n $/, '').split('\n');   // 끝의 스크롤용 빈 줄은 뺀다
            return {
                fs: document.documentElement.dataset.fontsize || 'normal',
                overflow: ta.scrollHeight > ta.clientHeight,
                taRows: Math.round((ta.scrollHeight - pad) / lh), ovRows: rows.length,
                hyphens: rows.filter((r) => r === '-').length,
                scroll: [Math.round(ta.scrollTop), Math.round(ov.scrollTop)],
            };
        }, LINES);
    } finally {
        if (errs.length) console.log('    페이지 오류:', errs[0]);
        await ctx.close();
    }
}

async function run(browser, mut) {
    const { server, port } = await serve(mut);
    let bad = 0;
    try {
        for (const c of CASES) {
            const r = await measure(browser, `http://127.0.0.1:${port}`, c);
            const why = [
                !r.overflow && '글이 칸을 안 넘침(검사 전제 깨짐)',
                r.ovRows !== r.taRows && `줄 수 ${r.ovRows} ≠ 칸 ${r.taRows}`,
                r.hyphens !== LINES.length && `하이픈 ${r.hyphens} ≠ 논리 줄 ${LINES.length}`,
                Math.abs(r.scroll[0] - r.scroll[1]) > 1 && `스크롤 끝 ${r.scroll[1]} ≠ ${r.scroll[0]}`,
            ].filter(Boolean);
            if (why.length) bad++;
            console.log(`  ${why.length ? 'FAIL' : 'PASS'}  글자 ${r.fs.padEnd(6)} ${String(c.w).padStart(4)}px  칸 ${r.taRows}줄${why.length ? '  — ' + why.join(' · ') : ''}`);
        }
    } finally { server.close(); }
    return bad;
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!process.argv.includes('--mutate')) {
            console.log('\n■ 업무 기록 하이픈 — 접힌 줄 · 글자 크기 · 스크롤 끝');
            const bad = await run(browser, null);
            console.log('\n' + (bad ? `FAIL ${bad}건` : '전부 통과'));
            process.exitCode = bad ? 1 : 0;
            return;
        }
        let missed = 0;
        for (const m of MUTATIONS) {
            console.log(`\n■ 머테이션 — ${m.name} (빨개져야 정상)`);
            const bad = await run(browser, m);
            if (!bad) missed++;
            console.log(bad ? `  잡음 (${bad}/${CASES.length})` : '  ★못 잡음 — 검사가 이 자리를 안 본다');
        }
        console.log('\n' + (missed ? `★머테이션 실패 ${missed}건` : '머테이션 OK — 고친 두 곳 모두 되돌리면 빨개진다'));
        process.exitCode = missed ? 1 : 0;
    } finally { await browser.close(); }
}

await main();
