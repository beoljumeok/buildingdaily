// 공문(기안용지) 인쇄 회귀 체크 — 본문이 길어도 잘리지 않고 다음 장으로 넘어가는지 실제 A4 PDF로 확인
// 실행: python -m http.server 5599 --directory public   (별도 터미널)
//       node scripts/check-doc-print.mjs
//
// 왜 필요한가 (2026-08-13 실측): 기안용지 최상위 컨테이너가 `height: calc(297mm - 20mm)` 고정 +
//   `overflow:hidden` + `display:flex` 였다. 항목 14개짜리 공문에서 clientHeight 1043 < scrollHeight 1284
//   — 본문 241px이 화면에서도 인쇄에서도 잘려 나갔고, DOM에는 글자가 남아 있어 잘린 줄 알 수가 없었다.
//   운영 가이드 §4.9가 금지하는 두 가지(인쇄 문서에 flex / 고정 height+overflow:hidden)를 동시에 하고 있었다.
//
// ponytail: 서식 HTML을 사본으로 두지 않는다. 로컬 서버에 띄운 실제 앱에서 폼을 채우고
//   앱의 generateHWPDoc()이 만든 결과를 그대로 인쇄한다(드리프트 없음).
//   ★천장: 로컬 서버(5599)가 떠 있어야 한다. 없으면 SKIP.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(pathToFileURL(join(ROOT, 'package.json')).href);
const URL_BASE = 'http://localhost:5599';

let chromium;
try { ({ chromium } = require('playwright-core')); }
catch { console.log('SKIP: playwright-core 없음'); process.exit(0); }

const SHORT = '화재예방법 제24조에 따른 소방시설 작동점검을 아래와 같이 실시하고자 하오니 협조하여 주시기 바랍니다.';
// 한 장을 확실히 넘기는 분량. 각 줄이 길어 자동 줄바꿈도 함께 검사한다.
const LONG = Array.from({ length: 16 }, (_, i) =>
    `${i + 1}. 화재예방법 제24조에 따른 소방시설 작동점검 관련하여 각 호실 점유자께서는 점검 당일 출입이 가능하도록 협조하여 주시기 바라며, 부재 시에는 관리사무소로 사전에 연락 주시기 바랍니다.`).join('\n');

const browser = await chromium.launch({ channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
try {
    await page.goto(URL_BASE, { waitUntil: 'networkidle', timeout: 8000 });
} catch {
    console.log('SKIP: localhost:5599 미기동 — python -m http.server 5599 --directory public');
    await browser.close(); process.exit(0);
}

await page.evaluate(async () => {
    const store = await import('/js/store.js');
    const fb = await import('/js/api/firebase.js');
    const dom = await import('/js/utils/dom.js');
    fb.setAptId('sample'); fb.setAptName('한빛프라자');
    document.getElementById('loginScreen').style.display = 'none';
    document.getElementById('mainDashboard').style.display = 'flex';
    store.state.currentUserRole = 'manager';
    document.querySelectorAll('.admin-only').forEach((t) => { t.style.display = ''; });
    dom.changeTab('tab4', null);
});

async function render(purpose) {
    await page.evaluate(async (txt) => {
        for (const [id, v] of Object.entries({
            docTitle: '소방시설 작동점검 실시 안내', docPurpose: txt,
            docNo: '한빛 26-', docDrafter: '관리소장',
        })) {
            const el = document.getElementById(id);
            if (el) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
        }
        const d = await import('/js/features/docs.js');
        // 개조식 항목 — 값이 길어 두 줄이 되는 것을 하나 넣어 행 이어쓰기를 검사한다
        document.getElementById('docItemList').innerHTML = '';
        d.addDocItem('점검일시', '2026. 8. 25.(월) ~ 8. 27.(수) 09:00 ~ 17:00');
        d.addDocItem('점검대상', '지하 2층 ~ 지상 6층 전 호실 및 공용부(소화기·감지기·유도등·자동화재탐지설비 수신반 일체)');
        d.generateHWPDoc();
    }, purpose);
    await page.waitForTimeout(300);
    return page.evaluate(() => {
        const box = document.getElementById('docPreviewArea').firstElementChild;
        const cs = getComputedStyle(box);
        return {
            display: cs.display, overflow: cs.overflow,
            clientH: box.clientHeight, scrollH: box.scrollHeight,
            html: document.getElementById('docPreviewArea').innerHTML,
            text: document.getElementById('docPreviewArea').innerText,
        };
    });
}

const fails = [];
const check = (cond, msg) => { if (!cond) fails.push(msg); };

// ① 짧은 공문 — 한 장을 채우되 잘리지 않는다
const s = await render(SHORT);
check(s.display !== 'flex', `짧은 공문: 컨테이너가 flex다(§4.9 — 인쇄 시 페이지 분할 불가)`);
check(s.overflow !== 'hidden', `짧은 공문: overflow:hidden이다(넘치면 조용히 잘린다)`);
check(s.scrollH <= s.clientH + 1, `짧은 공문이 이미 넘친다 (${s.scrollH} > ${s.clientH})`);

// ② 긴 공문 — 잘리지 않는다(컨테이너가 내용만큼 늘어난다)
const L = await render(LONG);
check(L.scrollH <= L.clientH + 1, `긴 공문이 잘린다 (scrollH ${L.scrollH} > clientH ${L.clientH})`);
check(L.text.includes('16. 화재예방법'), '긴 공문의 마지막 항목이 사라졌다');
check(L.text.includes('관리사무소'), '긴 공문에서 발신명의가 사라졌다');

// ③ 서식 — 본문은 문단마다 첫 줄 들여쓰기, 개조식 항목은 행 이어쓰기
check(/text-indent:15px/.test(L.html), '본문 문단 들여쓰기가 없다 — <br> 나열로 되돌아갔다(둘째 문단부터 들여쓰기가 사라진다)');
// 행 이어쓰기는 이제 음수 들여쓰기가 아니라 '번호 상자 + 본문 상자'로 만든다.
// (음수 들여쓰기는 alignLabel 의 inline-block 과 겹쳐 번호가 라벨에 파묻혔다 — 2026-08-24)
check(/width:calc\(100% - 24px\)/.test(L.html),
    '개조식 항목에 행 이어쓰기가 없다 — 값이 두 줄이면 둘째 줄이 번호 아래로 파고든다');
// (본문에 <br>이 남았는지는 따로 안 본다 — 결재란 헤더의 정적 <br>까지 걸려 오탐이 난다.
//  위 text-indent:15px 검사가 문단 렌더를 이미 보장한다)

// ④ 실제 A4 인쇄로 페이지 분할 확인
const printPage = await browser.newPage();
await printPage.setContent(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><style>@page{size:A4;margin:10mm}body{margin:0;font-family:'Malgun Gothic',sans-serif}</style></head><body>${L.html}</body></html>`,
    { waitUntil: 'networkidle' });
const pdf = await printPage.pdf({ format: 'A4', margin: { top: '10mm', right: '10mm', bottom: '10mm', left: '10mm' }, printBackground: true });
await printPage.close();
// 페이지 수는 PDF 안의 /Type /Page 개수로 센다(외부 라이브러리 없이)
const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
check(pages >= 2, `긴 공문이 A4 ${pages}장으로 나왔다 — 2장 이상으로 넘어가야 한다(잘림 의심)`);

// ⑤-0 '- 아래 -' 항목 행 — 번호와 라벨 첫 글자가 겹치면 안 된다.
//    2026-08-24 실인쇄 사고: 행에 `text-indent:-22px`(행 이어쓰기)가 걸려 있었는데,
//    alignLabel 이 만드는 inline-block 스팬에 그 음수 들여쓰기가 한 번 더 먹었다.
//    PDF 실측에서 라벨 첫 글자가 번호보다 22px 왼쪽에 찍혀 "2."+"금" 이 "굶" 으로 겹쳤다.
//    ★DOM 의 getBoundingClientRect 로는 안 잡힌다 — 박스는 제자리인데 글자만 밀려 그려졌다.
//      그래서 '그 CSS 조합을 다시 쓰지 않는다'를 원본에서 지킨다.
{
    const src = readFileSync(new URL('../public/js/features/docs.js', import.meta.url), 'utf8');
    const i = src.indexOf('bodyInfoHtml +=');
    check(i > 0, "항목 행 생성부(bodyInfoHtml)를 못 찾았다 — 검사가 낡았다");
    const row = src.slice(i, i + 400).split(String.fromCharCode(10))[0];
    check(!row.includes('text-indent:-'),
        '★항목 행에 음수 text-indent 가 돌아왔다 — alignLabel 의 inline-block 과 겹쳐 번호가 라벨에 파묻힌다');
    check(row.includes('display:inline-block'),
        '항목 번호가 고정폭 상자에 들어 있지 않다 — 라벨 길이에 따라 번호 자리가 흔들린다');
}

// ⑤ 문서번호 — 화면은 더 이상 자동으로 채우지 않는다(2026-08-24 실사용 장애 후 제거).
//    미리보기가 키 입력마다 다시 그리면서 번호를 재계산해, 상신취소한 공문의 번호가
//    임시저장함에서 둔갑했다. 이제 소장이 직접 적는다.
//    채번 함수(nextDocSeq/updateDocNoPrefix)는 되살릴 때를 위해 남겨 뒀지만 아무도 안 부른다 —
//    그 '안 부름'을 여기서 지킨다. 정규식을 안 쓴다(이 저장소는 CRLF라 줄 단위 매칭이 미끄럽다).
{
    const rd = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
    const docsSrc = rd('../public/js/features/docs.js');
    const mainSrc = rd('../public/js/main.js');

    const gs = docsSrc.indexOf('function generateHWPDoc()');
    const ge = docsSrc.indexOf('\nfunction ', gs + 10);
    const gen = docsSrc.slice(gs, ge > 0 ? ge : gs + 4000);
    check(!gen.includes('updateDocNoPrefix()'),
        '★미리보기(generateHWPDoc)가 다시 채번한다 — 키를 칠 때마다 번호가 바뀐다');
    check(!mainSrc.includes('docs.updateDocNoPrefix()'),
        '★main.js 가 자동 채번을 다시 부른다 — 기안일자만 바꿔도 번호가 갈아엎힌다');

    // 화면에서 실제로 안 채워지는지 — 날짜만 바꾸고 번호칸이 비어 있어야 한다
    const auto = await page.evaluate(async () => {
        const fb = await import('/js/api/firebase.js');
        fb.setAptName('한빛건물');
        const el = document.getElementById('docNo');
        el.value = '';
        const dt = document.getElementById('docDraftDate');
        dt.value = '2026-08-13';
        dt.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 150));
        return el.value;
    });
    check(auto === '', '기안일자를 바꿨더니 문서번호가 저절로 채워졌다 -> "' + auto + '"');
}

await browser.close();

if (fails.length) {
    console.error('FAIL');
    fails.forEach((f) => console.error('  · ' + f));
    process.exit(1);
}
console.log(`check-doc-print OK — 짧은 공문 ${s.scrollH}/${s.clientH}px · 긴 공문 ${L.scrollH}/${L.clientH}px · A4 ${pages}장`);
