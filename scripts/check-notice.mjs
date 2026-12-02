// 공고문 — 2-30 (2026-10-07, 시안 docs/mockups_20261007/ ①②⑥)
//
//   node scripts/check-notice.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-notice.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//   MUT=1..7 node scripts/check-notice.mjs  그 머테이션 하나를 정상 모드처럼
//
// 실제 앱(lib/fake-app.mjs)을 띄워 공고문 화면을 실제로 누른다. 인쇄 창(window.open)만 대역으로 바꾼다.
// 지키는 것:
//   N1 종류를 고르면 제목·문구·당부가 채워진다 · ★이미 고른 날짜·시각은 그대로
//   N2 미리보기: 기본 = 표준형(10-10 · 현장 공고문 뼈대) · 큰 글씨형(옛 안내문형)은 큰 날짜·한국어 시각 — 둘 다 같은 값에서
//   N3 ★글자는 글자로: 제목·당부의 태그가 실행되지 않는다
//   N4 인쇄 A4 1쪽: 뼈대 3개 × 모양 2가지, 내용을 꽉 채워도 한 장(§4.9 — 인쇄 문서에 flex 없음)
//   N5 소집형: 게시일→집회일 1주일 전 기준 · 짧으면 인쇄 전에 한 번 묻는다
//   N6 인쇄하면 지난 공고로 남고(html 없이 값만) · 불러오면 ★날짜·시각은 비고 게시일은 오늘
//   N7 관리단 회장 명의 → 인쇄 대신 결재 올리기 · 결재함에 type:'notice' + 자체 완결 html(<style> 포함, 스크립트 없음)
//      ★결재함 살균기를 거쳐도 줄이 산다 — 살균기는 ol·ul·li 를 글자로 펼친다(그래서 공고문은 목록 태그를 안 쓴다)
//   N8 AI 응답 정리: 코드펜스·배열 래핑·문자열 당부·글머리·별표를 흡수 · 날짜 칸은 안 건드린다
//   N9 (10-10) 표·사진 칸 — 기안과 같은 편집기로 넣은 표가 공고문 '아래' 항목 다음에 · 기안 블록과 섞이지 않는다
//   N10 (10-10) 관리단 회장 명의도 바로 인쇄된다(소규모 현장은 결재 없이 붙인다) — 결재 문서는 안 생긴다
//   N11 (10-10) 회사 로고 — 현장 설정(settings/notice.logoUrl)을 읽어 제목 칸 왼쪽과 서명 앞에 찍는다
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const SRC = readFileSync(new URL('../public/js/features/notice.js', import.meta.url), 'utf8');
// [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['종류를 고르면 날짜도 비움', 'notice.js', "asks: p.asks, agenda: [], contact: val('noticeContact') }, { keepDates: true });", "asks: p.asks, agenda: [], contact: val('noticeContact') }, { keepDates: false });", ['N1']],
    ['지난 공고를 날짜째 불러옴', 'notice.js', 'fillFields(n, { keepDates: false });   // ★날짜·시각 비움', 'fillFields(n, { keepDates: true }); const _d = (id, v) => { const e = document.getElementById(id); if (e) e.value = v || ""; }; _d("noticeDate", n.date); _d("noticeStart", n.start); _d("noticeEnd", n.end);', ['N6']],
    ['제목을 이스케이프 없이', 'notice.js', "<td class=\"bdn-title\">${or(f.title, '제목을 적으면 여기 나타납니다')}</td>", "<td class=\"bdn-title\">${html.raw(f.title)}</td>", ['N3']],
    ['소집 기한을 안 셈', 'notice.js', 'const ok = n >= MEETING_NOTICE_DAYS;', 'const ok = true;', ['N5']],
    ['회장 명의인데 결재 단추를 숨김', 'notice.js', "if (sb) sb.style.display = president ? '' : 'none';", "if (sb) sb.style.display = 'none';", ['N7']],
    ['회장 명의면 인쇄 단추를 숨김(10-10 전 동작)', 'notice.js', "const president = n.signer === '관리단 회장';", "const president = n.signer === '관리단 회장'; const _pr = $('noticePrintBtn'); if (_pr) _pr.style.display = president ? 'none' : '';", ['N10']],
    ['표·사진 칸을 서식에 안 넣음', 'notice.js', "${html.raw(extras.blocksHtml || '')}", '', ['N9']],
    ['로고를 서식에 안 찍음', 'notice.js', "const logo = extras.logoUrl ? html`<img src=\"${extras.logoUrl}\" alt=\"로고\">` : '';", "const logo = '';", ['N11']],
    ['목록 태그(li) 되살림 — 결재함에서 한 줄로 붙는다', 'notice.js', '<div class="bdn-sub">□ 협조사항</div>${f.asks.map((a, i) => html`<div class="bdn-ask">${i + 1}. ${a}</div>`)}', '<div class="bdn-sub">□ 협조사항</div><ul>${f.asks.map((a) => html`<li class="bdn-ask">${a}</li>`)}</ul>', ['N7']],
    ['인쇄 서식에 flex', 'notice.js', '.bdn-b .bdn-when { margin: 10mm 14mm 0;', '.bdn-b .bdn-when { display: flex; flex-direction: column; min-height: 200mm; margin: 10mm 14mm 0;', ['N4']],
];
const ONLY = process.env.MUT ? MUTS[Number(process.env.MUT) - 1] || null : null;
if (!SRC.includes(MUTS[0][2])) console.warn('경고: 첫 머테이션 글자를 원문에서 못 찾음 — 검사를 고칠 때 같이 볼 것');

const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
async function openNotice(page) {
    await page.evaluate(async () => {
        // 인쇄 창 대역 — 쓴 HTML 만 모은다(실제 창을 띄우지 않는다)
        window.__printed = [];
        window.open = () => { let buf = ''; return { document: { write: (s) => { buf += s; }, close: () => { window.__printed.push(buf); } }, print() {}, set onload(f) { if (f) setTimeout(f, 0); } }; };
        document.querySelector('.sb6-item[data-tab="tab6"]').click();
        await new Promise((r) => setTimeout(r, 100));
        document.querySelector('#tab6 .hub-tab[data-tab="tabNotice"]').click();
        await new Promise((r) => setTimeout(r, 100));
    });
}
const preview = (page) => page.evaluate(async () => { (await import('/js/features/notice.js')).renderNoticePreview(); return document.getElementById('noticePreviewArea').innerHTML; });
const fieldVals = (page) => page.evaluate(() => Object.fromEntries(['noticeTitle', 'noticeDate', 'noticeStart', 'noticeEnd', 'noticeTarget', 'noticePlace', 'noticeWhat', 'noticeAsks', 'noticeAgenda', 'noticePostDate'].map((id) => [id, document.getElementById(id).value])));
const visible = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && e.offsetParent !== null; }, sel);
async function pdfPages(browser, innerHtml) {
    const p = await browser.newPage();
    await p.setContent(`<!DOCTYPE html><html><head><meta charset="UTF-8"><style>@media print { * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; } @page { size: A4; margin: 10mm; } body { margin: 0; padding: 0; } } body { font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; }</style></head><body>${innerHtml}</body></html>`, { waitUntil: 'load' });
    const pdf = await p.pdf({ format: 'A4', margin: { top: '10mm', right: '10mm', bottom: '10mm', left: '10mm' }, printBackground: true });
    await p.close();
    return (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
}

const TESTS = {
    async N1(app) {
        const { page } = app;
        await openNotice(page);
        await page.fill('#noticeDate', '2026-10-15');
        await page.fill('#noticeStart', '09:00');
        await page.click('#tabNotice [data-k="water"]');
        const v = await fieldVals(page);
        return [
            ['N1 종류(단수)를 고르면 제목·문구·당부가 채워진다', v.noticeTitle === '단수 안내' && /물이 나오지 않습니다/.test(v.noticeWhat) && v.noticeAsks.split('\n').length === 3, v],
            ['N1 ★이미 고른 날짜·시각은 그대로', v.noticeDate === '2026-10-15' && v.noticeStart === '09:00', { d: v.noticeDate, s: v.noticeStart }],
        ];
    },
    async N2(app) {
        const { page } = app;
        await openNotice(page);
        await page.click('#tabNotice [data-k="water"]');
        await page.fill('#noticeDate', '2026-10-15'); await page.fill('#noticeStart', '09:00'); await page.fill('#noticeEnd', '13:00');
        await page.fill('#noticeNo', '제2026-07 호'); await page.fill('#noticePostDate', '2026-10-10'); await page.fill('#noticePostEnd', '2026-10-15');
        const a = await preview(page);   // 10-10: 기본 = 표준형
        await page.click('#tabNotice [data-action="setNoticeStyle"][data-style="b"]');
        const b = await preview(page);
        const txt = (h) => h.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        return [
            ['N2 안내문형: 큰 날짜(10월 15일 · 목요일) · 한국어 시각(오전 9시 ~ 오후 1시)', /10월 15일\s*목요일/.test(txt(b)) && txt(b).includes('오전 9시 ~ 오후 1시'), txt(b).slice(0, 160)],
            ['N2 ★기본은 표준형 — 현장 공고문 뼈대(공고번호·게시기간 칸 · 제목 칸 · 아래 · □ 일시)', /class="bdn bdn-a"/.test(a) && /<table class="bdn-meta">/.test(a) && /<td class="bdn-title">단수 안내<\/td>/.test(a) && /- 아/.test(txt(a)) && /□ 일 시\s*:\s*2026년 10월 15일\(목\) 오전 9시 ~ 오후 1시/.test(txt(a)), txt(a).slice(0, 220)],
            ['N2 표준형 머리 칸: 공고번호 · 게시기간(2026.10.10 ~ 2026.10.15)', txt(a).includes('제2026-07 호') && txt(a).includes('2026.10.10 ~ 2026.10.15'), txt(a).slice(0, 120)],
            ['N2 바닥 가운데 날짜 · 명의(직인생략) — 직인 그림은 없다', /2026년 10월 10일/.test(txt(a)) && /관리사무소장\s*\(직인생략\)/.test(txt(a)) && !/seal/.test(a), txt(a).slice(-120)],
        ];
    },
    async N3(app) {
        const { page } = app;
        await openNotice(page);
        await page.fill('#noticeTitle', '<img src=x onerror="window.__xss=1">공지');
        await page.fill('#noticeAsks', '<b onmouseover="window.__xss=2">조심</b>');
        await preview(page);
        await page.click('#tabNotice [data-action="setNoticeStyle"][data-style="a"]');
        await preview(page);
        const r = await page.evaluate(() => ({ xss: window.__xss, img: !!document.querySelector('#noticePreviewArea img'), b: !!document.querySelector('#noticePreviewArea b[onmouseover]'),
            title: (document.querySelector('#noticePreviewArea .bdn-title') || {}).textContent || '' }));
        return [['N3 ★제목·당부의 태그가 실행되지 않고 글자로 보인다', r.xss === undefined && !r.img && !r.b && r.title.includes('<img src=x'), r]];
    },
    async N4(app, browser) {
        const { page } = app;
        await openNotice(page);
        const out = [];
        const LONG = '건물 전체 배관 교체 공사로 아래 시간 동안 물이 나오지 않으며 작업 상황에 따라 끝나는 시간이 조금 달라질 수 있습니다.';
        for (const [sk, preset] of [['event', 'water'], ['ask', 'freeze'], ['meeting', 'assembly']]) {
            await page.click(`#tabNotice [data-k="${preset}"]`);
            if (await visible(page, '#uiModal #modalConfirm')) await page.evaluate(() => window.__confirm());
            // 뼈대마다 숨는 칸이 있다 — 사람 입력(fill)은 보이는 칸만 되므로 값을 직접 넣는다(최악 조건: 전부 꽉 채움)
            await page.evaluate((v) => { for (const [id, x] of Object.entries(v)) document.getElementById(id).value = x; }, {
                noticeDate: '2026-10-29', noticeStart: '19:00', noticeEnd: '21:00',
                noticeTarget: '건물 전체 (상가 · 사무실 · 공용 화장실)', noticePlace: '한빛프라자 3층 회의실', noticeWhat: LONG,
                noticeAsks: ['필요한 물은 미리 받아 두세요', '작업 중에는 수도꼭지를 잠가 주세요', '끝난 뒤 처음 나오는 물은 1~2분 흘려보내 주세요', '급한 일은 관리사무소로 말씀해 주세요', '불편을 드려 죄송합니다'].join('\n'),
                noticeAgenda: ['2027년도 관리비 예산 승인의 건', '외벽 도장 공사 시행의 건', '관리위원 선출의 건', '관리규약 개정의 건', '기타 안건'].join('\n'),
                noticeContact: '관리사무소 내선 100' });
            for (const style of ['a', 'b']) {
                await page.click(`#tabNotice [data-action="setNoticeStyle"][data-style="${style}"]`);
                const h = await preview(page);
                const pages = await pdfPages(browser, h);
                out.push([`N4 ${sk}·${style === 'a' ? '표준형' : '큰 글씨형'} 꽉 채워도 A4 1쪽`, pages === 1, pages]);
            }
        }
        out.push(['N4 인쇄 서식(NOTICE_CSS)에 display:flex 없음(§4.9)', !/display\s*:\s*flex/.test((SRC.match(/const NOTICE_CSS = `([\s\S]*?)`;/) || [])[1] || 'x'), '']);
        return out;
    },
    async N5(app) {
        const { page } = app;
        await openNotice(page);
        await page.click('#tabNotice [data-k="assembly"]');
        await page.fill('#noticePlace', '3층 회의실');
        await page.fill('#noticeAgenda', '예산 승인의 건');
        await page.fill('#noticeDate', '2026-10-29');
        await page.fill('#noticePostDate', '2026-10-13');
        await preview(page);
        const ok = await page.evaluate(() => ({ cls: document.getElementById('noticeDeadline').className, t: document.getElementById('noticeDeadline').textContent }));
        await page.fill('#noticePostDate', '2026-10-25');
        await preview(page);
        const warn = await page.evaluate(() => ({ cls: document.getElementById('noticeDeadline').className, t: document.getElementById('noticeDeadline').textContent }));
        // 회장 명의 기본 → 사무소장으로 바꿔 인쇄 경로에서 '묻는지' 본다
        await page.check('#tabNotice input[name="noticeSigner"][value="관리사무소장"]');
        await page.evaluate(async () => { (await import('/js/features/notice.js')).printNotice(); });
        const asked = await page.evaluate(() => { const m = document.getElementById('uiModal'); return m && m.style.display !== 'none' ? (document.getElementById('uiModalMsg') || {}).textContent || '' : ''; });
        return [
            ['N5 게시 10.13 → 집회 10.29 = 16일 전 · 기준 충족', /ok/.test(ok.cls) && ok.t.includes('16일 전'), ok],
            ['N5 ★게시 10.25 → 4일 전 · 기준보다 짧다고 알린다', /warn/.test(warn.cls) && warn.t.includes('4일 전'), warn],
            ['N5 ★짧으면 인쇄 전에 한 번 묻는다', /1주일 전 기준보다 짧아요/.test(asked), asked.slice(0, 80)],
        ];
    },
    async N6(app) {
        const { page } = app;
        await openNotice(page);
        await page.click('#tabNotice [data-k="power"]');
        await page.fill('#noticeDate', '2026-10-20'); await page.fill('#noticeStart', '10:00'); await page.fill('#noticeEnd', '11:00');
        await page.evaluate(async () => { (await import('/js/features/notice.js')).printNotice(); });
        await until(page, () => window.__rows('notices').length > 0 && window.__printed.length > 0);
        const saved = await page.evaluate(() => { const r = window.__rows('notices')[0]; return r ? { title: r.title, date: r.date, sk: r.sk, hasHtml: 'html' in r } : null; });
        const printed = await page.evaluate(() => window.__printed[0] || '');
        // 다른 걸 쓰다가 지난 공고를 불러온다
        await page.fill('#noticeTitle', '');
        await page.fill('#noticeWhat', '');
        await page.fill('#noticeAsks', '');
        await page.evaluate(async () => {
            window.__rows('notices')[0].createdAt = { toMillis: () => 1 };
            await (await import('/js/features/notice.js')).openNoticeHistory();
        });
        await until(page, () => !!document.querySelector('#noticeHistory [data-action="useNotice"]'));
        await page.click('#noticeHistory [data-action="useNotice"]');
        // 아직 '대상' 칸이 남아 있어 '지우고 불러올까요?'를 묻는다(정상) — 사람처럼 확인을 누른다
        if (await visible(page, '#uiModal #modalConfirm')) await page.evaluate(() => window.__confirm());
        const v = await fieldVals(page);
        const today = await page.evaluate(async () => (await import('/js/utils/date.js')).getTodayStr());
        return [
            ['N6 인쇄하면 인쇄 창에 공고가 나간다', /정전 안내/.test(printed), printed.length],
            ['N6 지난 공고로 남는다(값만 · html 없음)', !!saved && saved.title === '정전 안내' && saved.date === '2026-10-20' && !saved.hasHtml, saved],
            ['N6 ★불러오면 문구는 채우고 날짜·시각은 비운다 · 게시일은 오늘', v.noticeTitle === '정전 안내' && v.noticeDate === '' && v.noticeStart === '' && v.noticeEnd === '' && v.noticePostDate === today, v],
        ];
    },
    async N7(app) {
        const { page } = app;
        await openNotice(page);
        await page.click('#tabNotice [data-k="water"]');
        await page.fill('#noticeDate', '2026-10-15');
        await page.check('#tabNotice input[name="noticeSigner"][value="관리단 회장"]');
        await preview(page);
        const btns = { print: await visible(page, '#noticePrintBtn'), submit: await visible(page, '#noticeSubmitBtn') };
        await page.evaluate(async () => { (await import('/js/features/notice.js')).submitNotice(); await window.__confirm(); });
        await until(page, () => window.__rows('approvals').length > 0);
        // QA 12-01 §3 — 성공 안내를 닫고 그대로 다시 올리면 '하나 더 올라간다'고 알린다(취소)
        const again = await page.evaluate(async () => {
            document.getElementById('modalConfirm').click();   // 성공 안내 닫기
            (await import('/js/features/notice.js')).submitNotice(); await new Promise((r) => setTimeout(r, 150));
            const msg = document.getElementById('uiModalMsg')?.textContent || '', ok = document.getElementById('modalConfirm')?.textContent || '';
            document.getElementById('modalCancel').click();
            return { msg, ok, n: window.__rows('approvals').length };
        });
        const ap = await page.evaluate(() => { const r = window.__rows('approvals')[0]; return r ? { type: r.type, title: r.title, raw: r.rawData && r.rawData.type, signer: r.rawData && r.rawData.signer, html: r.html || '', status: r.status } : null; });
        // 결재함은 저장 html 을 살균기(approvals.js — 손대지 않는 곳)에 거쳐 보여 주고 인쇄한다 — 거친 뒤에도 줄이 살아야 한다
        const san = await page.evaluate(async (h) => {
            const ap = await import('/js/features/approvals.js');
            ap.setSanitizedHtml('approvalDocContent', h);
            const area = document.getElementById('approvalDocContent');
            return { asks: area.querySelectorAll('.bdn-li, .bdn-ask').length, style: !!area.querySelector('style'), text: area.textContent.replace(/\s+/g, ' ').slice(0, 300) };
        }, ap ? ap.html : '');
        return [
            ['N7 회장 명의면 인쇄 단추와 (고를 수 있는) 결재 올리기 단추가 같이 보인다', btns.print && btns.submit, btns],
            ['N7 같은 공고를 다시 올리면 하나 더 올라간다고 알린다(QA 12-01 §3)', /방금 결재에 올린/.test(again.msg) && again.ok === '하나 더 올리기' && again.n === 1, again],
            ["N7 결재함에 type 'notice' · '[공고] 단수 안내' · 대기", !!ap && ap.type === 'notice' && ap.title === '[공고] 단수 안내' && ap.raw === 'notice' && ap.signer === '관리단 회장' && ap.status === '대기', ap && { ...ap, html: ap.html.length }],
            ['N7 ★결재함 살균기를 거쳐도 당부 3줄이 따로 남고 서식(<style>)도 남는다', san.asks === 3 && san.style, san],
            ['N7 저장된 html 은 자체 완결(<style> 포함) · 스크립트 없음', !!ap && /<style>/.test(ap.html) && !/<script/i.test(ap.html) && /bdn/.test(ap.html), ap && ap.html.slice(0, 60)],
        ];
    },
    async N9(app) {
        const { page } = app;
        await openNotice(page);
        await page.click('#tabNotice [data-k="water"]');
        await page.fill('#noticeDate', '2026-10-15');
        // 기안과 같은 표 추가 단추(공고문 칸) → 칸에 적기
        await page.click('#noticeBodyDrop [data-op="table"]');
        await page.click('#noticeBodyEditor td[data-r="0"][data-c="0"]');
        await page.keyboard.type('급수 중단 구역');
        const h = await preview(page);
        const st = await page.evaluate(async () => { const s = (await import('/js/store.js')).state; return { doc: (s.docBodyBlocks || []).length, notice: (s.noticeBodyBlocks || []).length }; });
        const txt = h.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        return [
            ["N9 공고문 표·사진 칸의 표가 서식에 들어간다('아래' 항목 다음)", /급수 중단 구역/.test(txt) && txt.indexOf('- 아') < txt.indexOf('급수 중단 구역') && /table-layout:fixed/.test(h), txt.slice(0, 200)],
            ['N9 ★기안 본문 블록과 섞이지 않는다', st.notice === 1 && st.doc === 0, st],
        ];
    },
    async N10(app) {
        const { page } = app;
        await openNotice(page);
        await page.click('#tabNotice [data-k="water"]');
        await page.fill('#noticeDate', '2026-10-15');
        await page.check('#tabNotice input[name="noticeSigner"][value="관리단 회장"]');
        await preview(page);
        const shown = await visible(page, '#noticePrintBtn');
        await page.evaluate(async () => { (await import('/js/features/notice.js')).printNotice(); });
        await until(page, () => window.__printed.length > 0);
        const printed = await page.evaluate(() => window.__printed[0] || '');
        const ap = await page.evaluate(() => window.__rows('approvals').length);
        return [
            ['N10 ★회장 명의도 인쇄 단추가 보인다', shown, shown],
            ['N10 ★결재 없이 바로 인쇄 — 회장 명의로 찍히고 결재 문서는 안 생긴다', /관리단 회장/.test(printed) && ap === 0, { printed: printed.length, ap }],
        ];
    },
    async N11(app) {
        const { page } = app;
        await page.evaluate(() => { window.__rows('settings').push({ _id: 'notice', logoUrl: 'https://example.invalid/logo.png' }); });
        await openNotice(page);
        await page.click('#tabNotice [data-k="water"]');
        await until(page, () => !!document.querySelector('#noticePreviewArea td.logo img'));
        const r = await page.evaluate(() => ({
            head: !!document.querySelector('#noticePreviewArea td.logo img[src="https://example.invalid/logo.png"]'),
            sign: !!document.querySelector('#noticePreviewArea .bdn-sign img'),
            ui: (document.getElementById('noticeLogoAdd') || {}).textContent || '',
            rm: getComputedStyle(document.getElementById('noticeLogoRemove')).display !== 'none',
        }));
        return [
            ['N11 현장 설정의 로고가 제목 칸 왼쪽과 서명 앞에 찍힌다', r.head && r.sign, r],
            ["N11 로고가 있으면 '로고 바꾸기' · '빼기'", r.ui === '로고 바꾸기' && r.rm, r],
        ];
    },
    async N8(app) {
        const { page } = app;
        await openNotice(page);
        const r = await page.evaluate(async () => {
            const n = await import('/js/features/notice.js');
            const p = n.parseNoticeRefine;
            return {
                fence: p('```json\n{"what":"물이 나오지 않습니다.","asks":["물을 받아 두세요"]}\n```'),
                arr: p('[{"what":"A","asks":["B"]}]'),
                str: p('{"what":"A","asks":"- 하나\\n2. 둘\\n* 셋"}'),
                star: p('{"what":"**중요** 안내","asks":["# 첫째"]}'),
                junk: p('죄송합니다'),
            };
        });
        // 실제 버튼 경로 — 모델 응답을 정해 두고 다듬기, 날짜는 그대로인지
        await page.fill('#noticeDate', '2026-10-15');
        await page.fill('#noticeWhat', '물 안나옴');
        await page.fill('#noticeAsks', '물 받아두기');
        await page.evaluate(async () => {
            window.__model = { what: '배관 작업으로 물이 나오지 않습니다.', asks: ['필요한 물은 미리 받아 두세요', '2026년 10월 20일에 다시 안내드립니다'] };
            await (await import('/js/features/notice.js')).aiRefineNotice();
        });
        const v = await fieldVals(page);
        return [
            ['N8 코드펜스 흡수', !!r.fence && r.fence.what === '물이 나오지 않습니다.' && r.fence.asks[0] === '물을 받아 두세요', r.fence],
            ['N8 배열 래핑 흡수', !!r.arr && r.arr.what === 'A' && r.arr.asks[0] === 'B', r.arr],
            ['N8 문자열 당부 · 글머리(- 2. *) 흡수', !!r.str && r.str.asks.join('|') === '하나|둘|셋', r.str],
            ['N8 별표·우물정 제거(인쇄물에 글자로 찍히지 않게)', !!r.star && r.star.what === '중요 안내' && r.star.asks[0] === '첫째', r.star],
            ['N8 못 읽으면 null(쓴 내용은 그대로)', r.junk === null, r.junk],
            ['N8 ★다듬기는 문구만 — 날짜 칸은 그대로', v.noticeWhat === '배관 작업으로 물이 나오지 않습니다.' && v.noticeDate === '2026-10-15', { what: v.noticeWhat, date: v.noticeDate }],
        ];
    },
};

async function run(browser, mut) {
    const checks = [];
    let hit = true;
    for (const [name, fn] of Object.entries(TESTS)) {
        const app = await openFakeApp(browser, mut ? [mut[1], mut[2], mut[3]] : null);
        try {
            const got = await fn(app, browser);
            const pe = app.errs.filter((e) => !/401/.test(e));
            checks.push(...got, [`${name} 페이지 예외 0`, pe.length === 0, pe]);
        } catch (e) {
            checks.push([`${name} 실행 중 오류`, false, String(e).slice(0, 300)]);
        } finally {
            if (mut && !app.hit()) hit = false;
            await app.close().catch(() => {});
        }
    }
    return { checks, hit };
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!MUTATE) {
            const { checks } = await run(browser, ONLY);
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
        for (const mut of MUTS) {
            const { checks, hit } = await run(browser, mut);
            const red = checks.filter(([name, ok]) => mut[4].some((p) => name.startsWith(p + ' ')) && !ok).map(([name]) => name);
            const ok = hit && red.length > 0;
            if (!ok) missed++;
            console.log(`${ok ? '잡힘' : '★놓침'}  머테이션 ${mut[0]}${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  빨개진 검사: ${red.join(' / ') || '없음'}`);
        }
        console.log(`\n  ${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
