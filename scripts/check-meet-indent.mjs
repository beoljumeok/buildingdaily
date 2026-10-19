// 회의록 보고·의결 칸 들여쓰기 — utils/text.js formatIndent (2026-10-19 사용자 "-뒷부분도 원숫자처럼 들여쓰기가 되어야")
//
//   node scripts/check-meet-indent.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-meet-indent.mjs --mutate   고친 곳을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//
// 값이 아니라 실제 렌더 위치를 잰다(13pt · 줄 간격 1.6 · 회의록 칸과 같은 글꼴).
//   ① '-' 줄은 ① 뒤 글자 밑에서 시작한다
//   ② '-' 줄이 넘어가면 '-' 뒤 글자에 맞춘다 — 예전엔 22px 고정이라 글자보다 더 들어갔다
//   ③ ① 줄이 넘어가면 ① 뒤 글자에 맞춘다
//   ④ ①이 없는 글은 예전 그대로(7월처럼 표식 없이 쓴 회의록이 바뀌지 않게)
//   ⑤ 표식 뒤 글도 이스케이프된다
// 문장은 전부 지어낸 예시다(실사용 현장 데이터 아님).
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';

const MUTATE = process.argv.includes('--mutate');
const SRC = readFileSync(new URL('../public/js/utils/text.js', import.meta.url), 'utf8');
const MUTS = [
    ['①', 'margin-left: ${dash ? NUM : 0}em; ', ''],                                   // '-' 줄을 안 들임
    ['①', 'text-indent: 0;', ''],                                                       // 표식 칸이 음수 들여쓰기를 물려받음
    ['②', " || (seenNum && t.match(/^(-)\\s*(.*)$/))", ''],                             // '-' 줄이 예전 22px 로
    ['⑤', '${escape(m[2])}', '${m[2]}'],
];

const RES = [
    '① 지하 배수펌프 교체의 건으로 전문업체 두 곳의 견적을 받아 비교한 뒤 관리단 승인을 거쳐 교체공사를 시행하기로 함',
    '-배수펌프 2호기 압력 저하 및 이상 소음 발생에 따라 전문업체 견적을 받아 교체공사를 시행하기로 의결함',
    '② 외벽 균열 보수의 건',
    '  - 북측 외벽 3층 부근 균열이 확대되어 빗물 유입이 우려되므로 전문업체에 의뢰하여 보수하기로 의결함(장기수선충당금 사용)',
].join('\n');
const PLAIN = '지하 저수조 청소 및 수질검사 완료\n-승강기 정기검사 수검';

async function run(browser, src) {
    const page = await browser.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(String(e)));
    await page.setContent(`<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body style="margin:0">
        <div id="cell" style="width: 150mm; padding: 15px; font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; font-size: 13pt; line-height: 1.6; word-break: keep-all; overflow-wrap: anywhere;"></div></body></html>`);
    await page.addScriptTag({ type: 'module', content: `${src}\nwindow.__fi = formatIndent;` });
    await page.waitForFunction(() => window.__fi);
    const R = await page.evaluate(({ RES, PLAIN }) => {
        const cell = document.getElementById('cell');
        const rects = (node) => { const r = document.createRange(); r.selectNodeContents(node); return [...r.getClientRects()].filter((x) => x.width > 0); };
        cell.innerHTML = window.__fi(RES);
        const rows = [...cell.children];
        const marked = rows.filter((d) => d.firstChild?.nodeName === 'SPAN');
        const num = marked.filter((d) => d.firstChild.textContent !== '-'), dash = marked.filter((d) => d.firstChild.textContent === '-');
        const textOf = (d) => rects(d.lastChild);
        const out = { rows: rows.length, num: num.length, dash: dash.length };
        if (num.length === 2 && dash.length === 2) {
            const numText = textOf(num[0])[0].left;
            out.under = dash.map((d) => +(rects(d.firstChild.firstChild)[0].left - numText).toFixed(2));
            out.dashWrap = dash.map((d) => { const t = textOf(d); return t.length > 1 ? +(t[1].left - t[0].left).toFixed(2) : null; });
            const nt = textOf(num[0]);
            out.numWrap = nt.length > 1 ? +(nt[1].left - nt[0].left).toFixed(2) : null;
        }
        const plainHtml = window.__fi(PLAIN);
        out.plainSame = plainHtml === '<div style="padding-left: 22px; text-indent: -22px; margin-bottom: 4px;">지하 저수조 청소 및 수질검사 완료</div>'
            + '<div style="padding-left: 22px; text-indent: -22px; margin-bottom: 4px;">-승강기 정기검사 수검</div>';
        const x = window.__fi('① <img src=x onerror=alert(1)>\n- <b>굵게</b>');
        out.escaped = !x.includes('<img') && !x.includes('<b>');
        return out;
    }, { RES, PLAIN });
    await page.close();
    const near = (v) => v !== null && Math.abs(v) <= 1;
    return [
        ["① '-' 줄은 ① 뒤 글자 밑에서 시작", R.under?.length === 2 && R.under.every(near), R],
        ["② '-' 줄 넘어간 줄 = '-' 뒤 글자", R.dashWrap?.length === 2 && R.dashWrap.every(near), R],
        ['③ ① 줄 넘어간 줄 = ① 뒤 글자', near(R.numWrap ?? null), R],
        ['④ ①이 없는 글은 예전 그대로', R.plainSame, R],
        ['⑤ 표식 뒤 글도 이스케이프', R.escaped, R],
        ['페이지 에러 없음', errs.length === 0, errs],
    ];
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!MUTATE) {
            const checks = await run(browser, SRC);
            let bad = 0;
            for (const [name, ok, detail] of checks) {
                if (!ok) bad++;
                console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '\n      ' + JSON.stringify(detail).slice(0, 400)}`);
            }
            console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${checks.length}항목)`);
            process.exitCode = bad ? 1 : 0;
            return;
        }
        let missed = 0;
        for (const [tag, from, to] of MUTS) {
            const hit = SRC.includes(from);
            const red = hit ? (await run(browser, SRC.replace(from, to))).filter(([name, ok]) => name.startsWith(tag) && !ok).map(([name]) => name) : [];
            const ok = hit && red.length > 0;
            if (!ok) missed++;
            console.log(`${ok ? '잡힘' : '★놓침'}  머테이션 ${tag}${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  빨개진 검사: ${red.join(' / ') || '없음'}`);
        }
        console.log(`\n  ${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
