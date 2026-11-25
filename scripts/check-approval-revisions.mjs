// 결재 문서 '이전 판' — 2-30 (2026-10-07, 사용자 결정: 승인 뒤 고치면 이력만 남기고 승인 유지)
//
//   node scripts/check-approval-revisions.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-approval-revisions.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//   MUT=1..6 node scripts/check-approval-revisions.mjs  그 머테이션 하나를 정상 모드처럼
//
// 가짜 Firestore 위에 실제 앱 코드를 띄우고(lib/fake-app.mjs) 실제 버튼 함수를 부른다.
// 지키는 것:
//   R1 지출품의 승인본 업데이트 → 고치기 '전' 판이 남고(html·rawData 가 옛것), 결재는 승인 그대로, 문서에 '승인 후 수정됨' 표시, history 한 줄
//   R2 공문 승인본 업데이트 → 같은 것(docs.js 경로)
//   R3 ★판을 못 남기면 덮어쓰지 않는다 — 유실 방지가 편의보다 먼저다
//   R4 올린 문서를 지우면 판이 남는다 · 임시저장은 판을 안 남긴다
//   R5 반려 문서를 다시 쓰려고 지울 때 판이 남는다 — 10-14 U04 부터 지우는 때는 '불러올 때'가 아니라 '다시 올린 뒤'다
//   R6 결재함 — 안내 줄은 문서 영역 '밖'(인쇄에 안 찍힘) · 이전 판 보기 → 옛 내용 + 승인 버튼 감춤 · 지금 판으로 → 되돌아옴
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
// 이 저장소는 CRLF 다(운영 가이드 §8-9) — 여러 줄 머테이션은 파일의 줄바꿈을 따라야 헛돌지 않는다
const EOL = readFileSync(new URL('../public/js/features/expenses.js', import.meta.url), 'utf8').includes('\r\n') ? '\r\n' : '\n';
// [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['지출 승인본 업데이트에서 판 안 남김', 'expenses.js', "const snap = await snapshotApproval(id, 'edit-approved', 'expense');", "const snap = { revId: 'x', before: {} };", ['R1']],
    ['공문 승인본 업데이트에서 판 안 남김', 'docs.js', "const snap = await snapshotApproval(id, 'edit-approved', 'doc');", "const snap = { revId: 'x', before: {} };", ['R2']],
    // 10-10 master 재적용: 크기 검사(checkedDocument)와 합치며 한 줄로 바뀌었다
    ['승인 후 수정 표시 빠짐', 'expenses.js', '{ ...next, ...editedMark(snap.revId) }', '{ ...next }', ['R1']],
    // 10-10: 크기 검사를 판 남기기 '뒤'로 되돌리면 — 너무 큰 문서가 판만 남기고 실패한다
    ['크기 검사를 판 남기기 뒤로', 'expenses.js',
        "const next = checkedDocument({ title: `[지출품의] ${expTitle}`, date: expDate, html: finalHtml, rawData });" + EOL + "            const snap = await snapshotApproval(id, 'edit-approved', 'expense');",
        "const snap = await snapshotApproval(id, 'edit-approved', 'expense');" + EOL + "            const next = checkedDocument({ title: `[지출품의] ${expTitle}`, date: expDate, html: finalHtml, rawData });", ['R7']],
    ['삭제 때 판 안 남김', 'approvals.js', "const snap = keep ? await snapshotApproval(id, 'delete') : null;", 'const snap = null;', ['R4']],
    // 10-14 U04: 판 남기기가 api/approvalRevisions.js finishDraftReplace 로 옮겨 갔다(fake-app 머테이션은 features/ 만) — '반려' 표시를 떼서 잰다
    ['반려 다시 쓰기 때 판 안 남김', 'approvals.js', "rejected: doc.status === '반려' }", 'rejected: false }', ['R5']],
    ['옛 판 볼 때 승인 버튼 안 감춤', 'approvals.js', "    if (act) act.innerHTML = '';", '', ['R6']],
];
const ONLY = process.env.MUT ? MUTS[Number(process.env.MUT) - 1] || null : null;

// 승인 끝난 지출품의 · 공문 · 반려 문서 · 임시저장 — 가짜 DB 와 결재함 상태에 같이 심는다
const seed = (page) => page.evaluate(async () => {
    const store = await import('/js/store.js');
    const docs = [
        { _id: 'ap-exp', type: 'expense', title: '[지출품의] 배수펌프 교체', date: '2026-10-06', status: '승인', vpStatus: '승인', presStatus: '승인',
          html: '<div class="exp-doc"><h2>지출품의서</h2><p>OLD-EXP-본문</p></div>',
          rawData: { expDate: '2026-10-06', expTitle: '배수펌프 교체', expNote: '옛 비고', expAmount: 1980000, expPhotos: ['https://example.invalid/old.jpg'] } },
        { _id: 'ap-doc', title: '소방시설 작동점검 실시 안내', date: '2026-10-02', status: '승인', vpStatus: '승인', presStatus: '승인',
          html: '<div><h2>기안용지</h2><p>OLD-DOC-본문</p></div>',
          rawData: { type: 'doc', docDraftDate: '2026-10-02', docDrafter: '관리소장', docExecuteDate: '', docNo: '한빛 26-010', docTitle: '소방시설 작동점검 실시 안내',
                     docPurpose: '옛 목적 문장', docRetention: '5년', docItems: [], docTableRows: [], docAttach: '', docPhotos: [] } },
        { _id: 'ap-rej', type: 'expense', title: '[지출품의] 외벽 도장', date: '2026-09-25', status: '반려', vpStatus: '승인', presStatus: '반려',
          html: '<p>OLD-REJ-본문</p>', rawData: { expDate: '2026-09-25', expTitle: '외벽 도장', expNote: '', expPhotos: [] } },
        { _id: 'ap-draft', type: 'expense', title: '[지출품의] 쓰던 것', date: '2026-10-07', status: '임시저장', vpStatus: '대기', presStatus: '대기',
          html: '<p>DRAFT</p>', rawData: { expDate: '2026-10-07', expTitle: '쓰던 것', expNote: '', expPhotos: [] } },
    ];
    const rows = window.__rows('approvals');
    rows.length = 0;
    for (const d of docs) rows.push(JSON.parse(JSON.stringify(d)));
    store.state.currentUserRole = 'manager';
    store.state.approvalsData = docs.map((d) => ({ ...JSON.parse(JSON.stringify(d)), id: d._id }));
});
const revs = (page, id) => page.evaluate((x) => window.__rows('approvalRevisions').filter((r) => r.approvalId === x).map((r) => ({ reason: r.reason, html: r.html, raw: r.rawData, pres: r.presStatus })), id);
const doc = (page, id) => page.evaluate((x) => { const r = window.__rows('approvals').find((a) => a._id === x); return r ? { html: r.html, raw: r.rawData, edited: r.editedAfterApproval, lastRev: r.lastRevisionId, vp: r.vpStatus, pres: r.presStatus } : null; }, id);
const hist = (page, op) => page.evaluate((o) => window.__rows('history').filter((h) => h.op === o).map((h) => ({ target: h.target, before: h.before, after: h.after })), op);
const closeAlert = (page) => page.evaluate(async () => { await new Promise((z) => setTimeout(z, 150)); await window.__confirm(); });

const TESTS = {
    async R1(app) {
        const { page } = app;
        await seed(page);
        await page.evaluate(async () => {
            const exp = await import('/js/features/expenses.js');
            const store = await import('/js/store.js');
            store.state.editingApprovedExpId = 'ap-exp';
            exp.restoreExpenseFromRawData(store.state.approvalsData.find((a) => a.id === 'ap-exp').rawData);
            document.getElementById('expNote').value = '고친 비고';
            exp.updateApprovedExp();
            await window.__confirm();
            for (let i = 0; i < 40 && !window.__rows('approvalRevisions').length; i++) await new Promise((z) => setTimeout(z, 50));
        });
        await closeAlert(page);
        const r = await revs(page, 'ap-exp');
        const d = await doc(page, 'ap-exp');
        const h = await hist(page, 'edit-approved');
        return [
            ['R1 판이 1개 남는다(이유 edit-approved)', r.length === 1 && r[0].reason === 'edit-approved', r.map((x) => x.reason)],
            ["R1 ★판은 고치기 '전' 모습이다(옛 html · 옛 비고)", r.length === 1 && r[0].html.includes('OLD-EXP-본문') && r[0].raw && r[0].raw.expNote === '옛 비고', r[0] && { html: r[0].html.slice(0, 60), note: r[0].raw && r[0].raw.expNote }],
            ['R1 문서는 새 내용 · 결재는 승인 그대로', !!d && d.raw.expNote === '고친 비고' && d.vp === '승인' && d.pres === '승인', d && { note: d.raw.expNote, vp: d.vp, pres: d.pres }],
            ["R1 문서에 '승인 후 수정됨' 표시와 판 번호", !!d && d.edited === true && !!d.lastRev, d && { edited: d.edited, lastRev: d.lastRev }],
            ['R1 history 에 옛→새 요약 한 줄', h.length === 1 && h[0].target === 'approvals/ap-exp' && h[0].before.includes('옛 비고') && h[0].after.includes('고친 비고'), h],
        ];
    },
    async R2(app) {
        const { page } = app;
        await seed(page);
        await page.evaluate(async () => {
            const docs = await import('/js/features/docs.js');
            const store = await import('/js/store.js');
            store.state.editingApprovedDocId = 'ap-doc';
            docs.restoreDocFromRawData(store.state.approvalsData.find((a) => a.id === 'ap-doc').rawData);
            document.getElementById('docPurpose').value = '고친 목적 문장';
            await docs.updateApprovedDoc();
            await window.__confirm();
            for (let i = 0; i < 40 && !window.__rows('approvalRevisions').length; i++) await new Promise((z) => setTimeout(z, 50));
        });
        await closeAlert(page);
        const r = await revs(page, 'ap-doc');
        const d = await doc(page, 'ap-doc');
        return [
            ["R2 공문도 고치기 '전' 판이 남는다", r.length === 1 && r[0].html.includes('OLD-DOC-본문') && r[0].raw.docPurpose === '옛 목적 문장', r.map((x) => ({ reason: x.reason, purpose: x.raw && x.raw.docPurpose }))],
            ['R2 문서는 새 내용 · 승인 그대로 · 수정 표시', !!d && d.raw.docPurpose === '고친 목적 문장' && d.pres === '승인' && d.edited === true, d && { purpose: d.raw.docPurpose, pres: d.pres, edited: d.edited }],
        ];
    },
    async R3(app) {
        const { page } = app;
        await seed(page);
        // 판 저장을 실패시킨다 — approvalRevisions 의 add 만 던지게 가짜 DB 를 한 겹 감싼다
        await page.evaluate(async () => {
            const fb = await import('/js/api/firebase.js');
            const orig = fb.db.collection;
            fb.db.collection = (top) => {
                const t = orig(top);
                if (top !== 'apartments') return t;
                return { ...t, doc: (...a) => { const d = t.doc(...a); return { ...d, collection: (name) => {
                    const c = d.collection(name);
                    return name === 'approvalRevisions' ? { ...c, add: async () => { throw new Error('offline'); } } : c;
                } }; } };
            };
            const exp = await import('/js/features/expenses.js');
            const store = await import('/js/store.js');
            store.state.editingApprovedExpId = 'ap-exp';
            exp.restoreExpenseFromRawData(store.state.approvalsData.find((a) => a.id === 'ap-exp').rawData);
            document.getElementById('expNote').value = '덮으면 안 되는 비고';
            exp.updateApprovedExp();
            await window.__confirm();
            await new Promise((z) => setTimeout(z, 600));
        });
        const msg = await page.evaluate(() => (document.getElementById('modalMessage') || document.getElementById('uiModal') || {}).textContent || '');
        const d = await doc(page, 'ap-exp');
        return [
            ['R3 ★판을 못 남기면 원본을 덮어쓰지 않는다', !!d && d.raw.expNote === '옛 비고' && d.html.includes('OLD-EXP-본문') && !d.edited, d && { note: d.raw.expNote, edited: d.edited }],
            ['R3 사용자에게 오류를 알린다', /오류/.test(msg), msg.slice(0, 80)],
        ];
    },
    async R4(app) {
        const { page } = app;
        await seed(page);
        await page.evaluate(async () => {
            const ap = await import('/js/features/approvals.js');
            ap.deleteApproval('ap-exp');
            await window.__confirm();
            for (let i = 0; i < 40 && !window.__rows('approvalRevisions').length; i++) await new Promise((z) => setTimeout(z, 50));
            ap.deleteApproval('ap-draft');
            await window.__confirm();
            await new Promise((z) => setTimeout(z, 300));
        });
        const a = await revs(page, 'ap-exp');
        const b = await revs(page, 'ap-draft');
        const h = await hist(page, 'delete');
        return [
            ['R4 올린 문서를 지우면 지우기 전 판이 남는다', a.length === 1 && a[0].reason === 'delete' && a[0].pres === '승인' && a[0].html.includes('OLD-EXP-본문'), a.map((x) => x.reason)],
            ['R4 history 에 지운 사실 한 줄(after 비어 있음)', h.length === 1 && h[0].after === '' && h[0].before.includes('배수펌프'), h],
            ['R4 임시저장은 판을 남기지 않는다', b.length === 0, b.length],
        ];
    },
    async R5(app) {
        const { page } = app;
        await seed(page);
        await page.evaluate(async () => {
            const ap = await import('/js/features/approvals.js');
            ap.editRejectedApproval('ap-rej');
            await window.__confirm();
        });
        await closeAlert(page);
        const atLoad = await revs(page, 'ap-rej');
        // 고쳐서 다시 올린다 — 반려본에 첨부가 없어 하나 붙인다(지출품의는 첨부 필수)
        await page.evaluate(async () => {
            const store = await import('/js/store.js');
            const exp = await import('/js/features/expenses.js');
            store.state.currentExpPhotos = ['https://example.com/qa-quote.jpg'];
            exp.submitExpDoc('대기');
            await window.__confirm();
            for (let i = 0; i < 40 && !window.__rows('approvalRevisions').length; i++) await new Promise((z) => setTimeout(z, 50));
        });
        await closeAlert(page);
        const r = await revs(page, 'ap-rej');
        return [
            ['R5 불러올 때는 아직 판을 남기지도 지우지도 않는다(U04)', atLoad.length === 0, atLoad],
            ['R5 반려 문서를 다시 쓰려고 지울 때 판이 남는다(반려 결정 포함)', r.length === 1 && r[0].reason === 'redraft-rejected' && r[0].pres === '반려', r],
        ];
    },
    async R6(app) {
        const { page } = app;
        await seed(page);
        const out = await page.evaluate(async () => {
            const ap = await import('/js/features/approvals.js');
            const store = await import('/js/store.js');
            const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
            // 승인 뒤 고친 상태를 만든다 — 판 하나 + 문서 표시
            window.__rows('approvalRevisions').push({ _id: 'rev-1', approvalId: 'ap-exp', reason: 'edit-approved', html: '<p>OLD-EXP-본문</p>',
                rawData: {}, status: '승인', vpStatus: '승인', presStatus: '승인', savedAt: null });
            const cur = store.state.approvalsData.find((a) => a.id === 'ap-exp');
            Object.assign(cur, { html: '<p>NEW-EXP-본문</p>', editedAfterApproval: true, lastRevisionId: 'rev-1', editCount: 1 });
            ap.viewApproval('ap-exp');
            const note = document.getElementById('approvalRevNote');
            const area = document.getElementById('approvalDocContent');
            const s1 = { note: note ? note.textContent.replace(/\s+/g, ' ').trim() : '', inside: !!area.querySelector('.appr-rev-note'),
                body: area.textContent, acts: document.getElementById('approvalActionArea').textContent.replace(/\s+/g, ' ').trim() };
            document.querySelector('#approvalRevNote [data-action="viewApprovalRevisions"]').click();
            for (let i = 0; i < 40 && !/이전 판/.test(note.textContent.replace('이전 판 보기', '')); i++) await sleep(50);
            const s2 = { note: note.textContent.replace(/\s+/g, ' ').trim(), body: area.textContent, acts: document.getElementById('approvalActionArea').textContent.trim() };
            document.querySelector('#approvalRevNote [data-action="viewApproval"]').click();
            await sleep(100);
            const s3 = { body: area.textContent, acts: document.getElementById('approvalActionArea').textContent.replace(/\s+/g, ' ').trim() };
            return { s1, s2, s3 };
        });
        const { s1, s2, s3 } = out;
        return [
            ["R6 열면 '승인 후 수정됨' 안내 줄과 '이전 판 보기'", /승인 후 수정됨/.test(s1.note) && /이전 판 보기/.test(s1.note), s1.note],
            ['R6 ★안내 줄은 문서 영역 밖 — 인쇄에 안 찍힌다', !s1.inside, s1.inside],
            ['R6 이전 판 보기 → 옛 내용 · 판 번호 안내', s2.body.includes('OLD-EXP-본문') && /이전 판 1\/1/.test(s2.note), s2],
            ['R6 ★옛 판을 보는 동안 승인·수정·삭제 버튼이 없다', s2.acts === '', s2.acts],
            ['R6 지금 판으로 → 새 내용 · 버튼 다시', s3.body.includes('NEW-EXP-본문') && /문서 수정/.test(s3.acts), s3],
        ];
    },
    // 10-10 master 재적용: master 의 문서 크기 상한(checkedDocument · 900KB)과 합쳤다.
    //   ★크기 검사가 판 남기기보다 먼저여야 한다 — 거꾸로면 너무 큰 문서가 '이전 판'만 쌓고 수정은 실패한다.
    async R7(app) {
        const { page } = app;
        await seed(page);
        await page.evaluate(async () => {
            const exp = await import('/js/features/expenses.js');
            const store = await import('/js/store.js');
            store.state.editingApprovedExpId = 'ap-exp';
            exp.restoreExpenseFromRawData(store.state.approvalsData.find((a) => a.id === 'ap-exp').rawData);
            document.getElementById('expNote').value = '큰'.repeat(400000);   // UTF-8 3바이트 × 40만 = 1.2MB
            exp.updateApprovedExp();
            await window.__confirm();
            await new Promise((z) => setTimeout(z, 600));
        });
        const msg = await page.evaluate(() => (document.getElementById('modalMessage') || document.getElementById('uiModal') || {}).textContent || '');
        const r = await revs(page, 'ap-exp');
        const d = await doc(page, 'ap-exp');
        return [
            ['R7 ★너무 큰 수정은 이전 판을 남기지 않는다(판만 쌓이지 않게)', r.length === 0, r.map((x) => x.reason)],
            ['R7 원본은 그대로 · 크기 안내', !!d && d.raw.expNote === '옛 비고' && /너무 큽/.test(msg), { note: d && d.raw.expNote.slice(0, 10), msg: msg.slice(0, 80) }],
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
