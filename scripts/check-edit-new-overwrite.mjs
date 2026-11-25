// 고치던 문서가 폼에 남은 채 '새로 쓰기'를 하면 옛 문서를 덮어쓰던 것 (2026-10-19 UX 점검에서 재현)
//
//   node scripts/check-edit-new-overwrite.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-edit-new-overwrite.mjs --mutate   고친 곳을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//
// ① 회의록: 7월 회의록 '문서 수정' → 목록 → [새 회의록 쓰기] → 10월 내용 저장.
//    예전엔 폼에 7월 내용과 수정 상태가 그대로 남아, 저장하면 7월 회의록이 10월 내용으로 바뀌었다(원본 없음).
//    → 고치던 중이면 그만둘지 묻고, '확인'이면 폼을 비운다. 실제 버튼을 누른다(index.html·main.js 배선까지 탄다).
// ② 회의록: 고치던 게 없으면 묻지 않고 쓰던 새 초안을 그대로 둔다. '취소'면 고치던 상태 그대로 목록에 남는다.
// ③ 회의록 저장 확인창: 고치는 중이면 어느 회의록을 바꾸는지 날짜·제목으로 밝힌다. 제목은 이스케이프된다.
// ④ 지출품의: 승인본을 '수정'으로 불러온 채 [결재 올리기]하면 그 승인본이 바뀐다 — 확인창이 그 사실과 이름을 밝힌다.
// ⑥ 승인 공문 편집 중 지출품의 탭에서 상신하면 승인 공문은 보존되고 새 지출품의만 만들어진다.
// 문장은 전부 지어낸 예시다(실사용 현장 데이터 아님).
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
// [이름, 파일, 고친 뒤 글자, 되돌린 글자]
const MUTS = [
    ['①', 'meetings.js', 'if (!state.editingMeetId) return open();', 'return open();'],                    // 묻지 않고 그대로 연다(옛 동작)
    ['①', 'meetings.js', '() => { clearMeetForm(); open(); }', '() => open()'],                             // 묻기만 하고 안 비운다
    ['③', 'meetings.js', 'const msg = state.editingMeetId', 'const msg = false'],                           // 확인창이 대상을 안 밝힌다
    ['④', 'expenses.js', 'const msg = replacing', 'const msg = false'],
    ['⑤승인본', 'approvals.js', "// 10-19 '짧게 2': 안내창을 띄우지 않는다", "uiAlert('데이터를 불러왔습니다.'); //"],   // 옛 두 번째 안내창
    ['⑥', 'approvals.js', 'state[editKey] = id;', 'state.editingApprovedExpId = id; state[editKey] = id;'],
    ['⑦', 'expenses.js', "snapshotApproval(id, 'resubmit', 'expense')", "snapshotApproval(id, 'resubmit')"],
];

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1));
    const R = await app.page.evaluate(async () => {
        const dom = await import('/js/utils/dom.js');
        const { state } = await import('/js/store.js');
        const meet = await import('/js/features/meetings.js');
        const appr = await import('/js/features/approvals.js');
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const modal = () => { const m = document.getElementById('uiModal'); return m && m.style.display !== 'none' ? document.getElementById('uiModalMsg') : null; };
        const press = async (which) => { if (modal()) { document.getElementById(which === 'cancel' ? 'modalCancel' : 'modalConfirm').click(); await sleep(300); } };
        const set = (id, v) => { document.getElementById(id).value = v; };
        const newBtn = () => document.querySelector('#tab7 [data-tab="tab5"]');
        const form = () => ({ editing: state.editingMeetId, agenda: document.getElementById('agendaTitle').value, btn: document.getElementById('meetFinalSaveBtn').textContent.trim(),
            tab5: getComputedStyle(document.getElementById('tab5')).display !== 'none' });
        state.currentUserRole = 'manager';

        const rows = window.__rows('meetings');
        const JUL = { _id: 'jul', title: '급수펌프 점검의 건', date: '2026-07-15', status: '최종저장', html: '<div id="meetDocInner">7월</div>',
            rawData: { type: 'meet', meetType: 'regular', meetDate: '2026-07-15', meetTime: '18:00', meetPlace: '관리실', agendaTitle: '급수펌프 점검의 건', lastMonthReport: '7월 보고', thisMonthResolution: '① 7월 의결', meetPhotos: [] } };
        rows.push({ ...JUL });
        const sync = () => { state.meetingsData = rows.map((x) => ({ ...x, id: x._id })); };
        const openList = async () => { dom.changeTab('tab7', null); await sleep(150); };
        const editJul = async () => { sync(); meet.editMeeting('jul'); await press(); await press(); };   // 불러올까요? → 불러왔습니다

        // ① 고치던 중 [새 회의록 쓰기] → 묻는다 → 확인 → 비운다 → 10월 저장은 새 문서
        await editJul(); await openList();
        newBtn().click(); await sleep(200);
        const askNew = modal()?.textContent || null;
        await press(); await sleep(300);
        const afterNew = form();
        set('meetDate', '2026-10-15'); set('agendaTitle', '옥상 방수공사의 건'); set('lastMonthReport', '10월 보고'); set('thisMonthResolution', '① 10월 의결');
        const expenseInputs = [...document.querySelectorAll('#tab5 input.acc-input')].filter(input => /^exp\d+_(cur|acc)$/.test(input.id));
        const amounts = expenseInputs.map((input, index) => {
            const value = (index + 1) * 1001;
            set(input.id, String(value));
            return { id: input.id, value };
        });
        document.getElementById('meetFinalSaveBtn').click(); await sleep(200);
        const plainSaveMsg = modal()?.textContent || null;
        await press(); await sleep(500);
        const julAfter = rows.find((x) => x._id === 'jul');
        const one = { askNew, afterNew, plainSaveMsg, julTitle: julAfter?.title, julDate: julAfter?.date, count: rows.length, newTitles: rows.map((x) => x.title) };

        // ② 고치던 게 없으면 묻지 않고 쓰던 초안 유지 · 고치던 중 '취소'면 상태 그대로
        await press();   // 저장 완료 알림 닫기
        const savedOct = rows.find(row => row._id !== 'jul');
        amounts.forEach(({id}) => set(id, ''));
        sync(); meet.editMeeting(savedOct._id); await press();
        const restoredCosts = amounts.filter(({id, value}) => savedOct.rawData[id] === value && Number(document.getElementById(id).value.replaceAll(',', '')) === value).length;
        await editJul();
        const oldTaxEmpty = !document.getElementById('exp6_cur').value && !document.getElementById('exp6_acc').value;
        state.editingMeetId = null;
        dom.changeTab('tab5', null); set('agendaTitle', '쓰던 새 안건'); await openList();
        newBtn().click(); await sleep(250);
        const keepDraft = { asked: !!modal(), ...form() };
        await press('cancel');
        await editJul(); await openList();
        newBtn().click(); await sleep(200);
        await press('cancel'); await sleep(200);
        const cancelKeep = form();

        // ③ 고치는 중 저장 확인창 — 대상 밝힘 + 제목 이스케이프
        rows.find((x) => x._id === 'jul').title = '<img src=x onerror="window.__xss=1">펌프';
        await editJul();
        document.getElementById('meetFinalSaveBtn').click(); await sleep(200);
        const m3 = modal();
        const editSave = { text: m3?.textContent || null, img: !!m3?.querySelector('img'), xss: !!window.__xss };
        await press('cancel');
        state.editingMeetId = null;

        // ④ 지출품의 — 승인본 불러온 채 결재 올리기 / 그냥 새로 올리기
        const ap = window.__rows('approvals');
        ap.push({ _id: 'expA', title: '[지출품의] 복도등 LED 교체', date: '2026-10-08', status: '승인', vpStatus: '승인', presStatus: '승인', type: 'expense', html: '<p>옛</p>',
            rawData: { expDate: '2026-10-08', expTitle: '복도등 LED 교체', expNote: '3층 동측', expAmount: 340000, expPhotos: ['https://example.invalid/r.jpg'] } });
        state.approvalsData = ap.map((x) => ({ ...x, id: x._id }));
        appr.editRejectedApproval('expA'); await press(); await press();
        document.getElementById('expTitle').value = '지하 배수펌프 교체';
        state.currentExpPhotos = ['https://example.invalid/r2.jpg'];
        document.querySelector('#tab8 [data-action="submitExpDoc"]:not([data-status="임시저장"])').click(); await sleep(200);
        const expReplace = modal()?.textContent || null;
        await press('cancel');
        state.editingApprovedExpId = null;
        document.querySelector('#tab8 [data-action="submitExpDoc"]:not([data-status="임시저장"])').click(); await sleep(200);
        const expNew = modal()?.textContent || null;
        await press('cancel');
        // ⑤ '짧게 2'(10-19) — 승인본 '수정': 확인창 한 번뿐 · 버튼 위 안내 한 줄 · 파란/초록 버튼 이름이 차이를 말한다
        const shown = (el) => !!el && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0;
        const ui = (tab) => {
            const box = document.querySelector(`#${tab} .doc-actions`);
            const blue = box.querySelector('[data-status="대기"]'), green = box.querySelector('[data-action^="updateApproved"]');
            return { note: shown(box.querySelector('.approved-edit-note')), blue: blue.innerText.trim(), green: shown(green) ? green.innerText.trim() : null };
        };
        state.editingApprovedExpId = null;
        appr.editRejectedApproval('expA'); const c5 = modal()?.textContent || null; await press(); await sleep(300);
        dom.changeTab('tab8', null); await sleep(100);
        const exp5 = { confirm: c5, second: modal()?.textContent || null, ...ui('tab8') };
        await press();
        ap.push({ _id: 'docA', title: '소방시설 작동점검 실시 안내', date: '2026-10-08', status: '승인', vpStatus: '승인', presStatus: '승인', html: '<p>옛</p>',
            rawData: { type: 'doc', docTitle: '소방시설 작동점검 실시 안내', docPurpose: '점검을 실시하고자 합니다' } });
        state.approvalsData = ap.map((x) => ({ ...x, id: x._id }));
        appr.editRejectedApproval('docA'); await press(); await sleep(300);
        const doc5 = { second: modal()?.textContent || null, ...ui('tab4') };
        await press();
        const docs = await import('/js/features/docs.js'), exp = await import('/js/features/expenses.js');
        // ★탭을 열고 읽는다 — 안 보이는 탭의 innerText 는 숨긴 글자까지 다 돌려준다(검사가 헛 빨개졌다)
        state.editingApprovedDocId = null;
        state.editingApprovedExpId = null;
        dom.changeTab('tab4', null); docs.generateHWPDoc(); await sleep(150); const plainDoc = ui('tab4');
        dom.changeTab('tab8', null); exp.previewExpDoc(true); await sleep(150); const plainExp = ui('tab8');
        const plain5 = { doc: plainDoc, exp: plainExp };

        // ⑥ 결재함의 문서 수정 → 기안 화면의 지출품의 탭 → 실제 상신·확인 버튼.
        const openApproved = async (id) => {
            state.approvalsData = ap.map(x => ({ ...x, id: x._id }));
            dom.changeTab('tab6', null);
            appr.viewApproval(id);
            document.querySelector(`#approvalActionArea [data-action="editRejectedApproval"][data-id="${id}"]`).click();
            await press();
        };
        const expenseSubmitBtn = () => document.querySelector('#tab8 [data-action="submitExpDoc"][data-status="대기"]');
        const original = JSON.stringify(ap.find(x => x._id === 'docA'));
        const approvalCount = ap.length;
        await openApproved('docA');
        document.querySelector('#tab4 [data-tab="tab8"]').click();
        set('expTitle', '새 배수펌프 지출품의');
        state.currentExpPhotos = ['https://example.invalid/new-expense.jpg'];
        expenseSubmitBtn().click();
        const crossFormPrompt = modal()?.textContent || null;
        await press();
        const created = ap.filter(x => x._id !== 'docA' && x.title === '[지출품의] 새 배수펌프 지출품의');
        const crossForm = {
            prompt: crossFormPrompt,
            originalKept: JSON.stringify(ap.find(x => x._id === 'docA')) === original,
            newCount: ap.length - approvalCount,
            newExpense: created.length === 1 && created[0].type === 'expense' && created[0].status === '대기' && created[0].vpStatus === '대기' && created[0].presStatus === '대기',
        };
        await press(); // 저장 완료 또는 오류 알림 닫기

        // ⑦ 화면을 연 뒤 저장소에 있는 문서 종류가 달라지면 상신 전에 막는다.
        const expense = ap.find(x => x._id === 'expA');
        const approvedExpense = structuredClone(expense);
        await openApproved('expA');
        set('expTitle', '바뀐 대상을 덮으면 안 되는 지출');
        expense.rawData = { type: 'doc', docTitle: '저장소의 공문' };
        const changedTarget = JSON.stringify(expense);
        const revisionCount = window.__rows('approvalRevisions').length;
        expenseSubmitBtn().click();
        await press();
        const kindGuard = {
            message: modal()?.textContent || '',
            originalKept: JSON.stringify(expense) === changedTarget,
            revisions: window.__rows('approvalRevisions').length - revisionCount,
            formTitle: document.getElementById('expTitle').value,
        };
        await press();

        // ⑧ 예전 지출품의서 형식(rawData.expTitle)도 같은 문서를 정상 재상신한다.
        Object.assign(expense, approvedExpense);
        delete expense.type;
        await openApproved('expA');
        set('expTitle', '다시 상신한 지출품의');
        const countBeforeResubmit = ap.length;
        const revisionsBeforeResubmit = window.__rows('approvalRevisions').length;
        expenseSubmitBtn().click();
        await press();
        const resubmit = {
            sameId: expense._id,
            status: [expense.status, expense.vpStatus, expense.presStatus],
            title: expense.title,
            newCount: ap.length - countBeforeResubmit,
            revisions: window.__rows('approvalRevisions').slice(revisionsBeforeResubmit).map(r => [r.approvalId, r.reason]),
        };
        return { one, restoredCosts, oldTaxEmpty, keepDraft, cancelKeep, editSave, expReplace, expNew, exp5, doc5, plain5, crossForm, kindGuard, resubmit };
    });
    const o = R.one;
    const checks = [
        ['회의록 비용 12칸 저장·재편집과 법인세 항목이 없던 옛 회의록 복원', R.restoredCosts === 12 && R.oldTaxEmpty, { restored: R.restoredCosts, oldTaxEmpty: R.oldTaxEmpty }],
        ['①고치던 중 [새 회의록 쓰기]는 묻는다', /7월 15일 회의록/.test(o.askNew || '') && /그만 고치고 새로 쓸까요/.test(o.askNew || ''), o.askNew],
        ['①확인하면 폼을 비운다', !o.afterNew.editing && o.afterNew.agenda === '' && o.afterNew.btn.startsWith('최종 저장') && o.afterNew.tab5, o.afterNew],
        ['①10월 저장은 새 문서 — 7월 회의록 그대로', o.julTitle === '급수펌프 점검의 건' && o.julDate === '2026-07-15' && o.count === 2, { julTitle: o.julTitle, julDate: o.julDate, titles: o.newTitles }],
        ['②고치던 게 없으면 묻지 않고 쓰던 초안 유지', !R.keepDraft.asked && R.keepDraft.agenda === '쓰던 새 안건' && R.keepDraft.tab5, R.keepDraft],
        ['②취소하면 고치던 상태 그대로', R.cancelKeep.editing === 'jul' && !R.cancelKeep.tab5, R.cancelKeep],
        ['③고치는 중 저장 확인창이 대상을 밝힌다', /7월 15일 회의록/.test(R.editSave.text || '') && /지금 내용으로 바꿀까요/.test(R.editSave.text || ''), R.editSave.text],
        ['③제목은 글자로만(이스케이프)', !R.editSave.img && !R.editSave.xss && /<img/.test(R.editSave.text || ''), R.editSave],
        ['③새 문서 저장 확인창은 그대로', /회의록을 관리단과 공유할까요/.test(o.plainSaveMsg || ''), o.plainSaveMsg],
        ['④지출 승인본 바꾸기는 대상을 밝힌다', /승인된 '복도등 LED 교체' 지출품의서를 지금 내용으로 바꿀까요/.test(R.expReplace || ''), R.expReplace],
        ['④새 지출 올리기 확인창은 그대로', R.expNew === '결재를 올릴까요?', R.expNew],
        ['⑤승인본 수정 — 확인창은 짧게 한 번, 두 번째 창 없음', /승인된 문서를 고칠까요/.test(R.exp5.confirm || '') && !R.exp5.second && !R.doc5.second, { exp: R.exp5, doc: R.doc5.second }],
        ['⑤지출 — 안내 한 줄 · 파랑 "결재 다시 받기" · 초록 "결재 그대로 두고 저장"', R.exp5.note && R.exp5.blue === '결재 다시 받기' && R.exp5.green === '결재 그대로 두고 저장', R.exp5],
        ['⑤기안 — 파랑은 "새 문서로 결재 올리기"(승인본 그대로)', R.doc5.note && R.doc5.blue === '새 문서로 결재 올리기' && R.doc5.green === '결재 그대로 두고 저장', R.doc5],
        ['⑤새로 쓸 때는 원래대로(안내 없음 · "관리단 결재 올리기")', !R.plain5.doc.note && !R.plain5.exp.note && R.plain5.doc.blue === '관리단 결재 올리기' && R.plain5.exp.blue === '관리단 결재 올리기' && !R.plain5.exp.green, R.plain5],
        ['⑥공문 편집 뒤 지출품의 상신 — 승인 공문 보존 · 새 대기 문서 1건', R.crossForm.prompt === '결재를 올릴까요?' && R.crossForm.originalKept && R.crossForm.newCount === 1 && R.crossForm.newExpense, R.crossForm],
        ['⑦저장소 문서 종류가 달라진 경우 — 안내 · 문서와 이전 판 무변경 · 입력 보존', /문서 종류나 결재 상태가 바뀌었습니다/.test(R.kindGuard.message) && R.kindGuard.originalKept && R.kindGuard.revisions === 0 && R.kindGuard.formTitle === '바뀐 대상을 덮으면 안 되는 지출', R.kindGuard],
        ['⑧옛 지출품의 정상 재상신 — 같은 ID · 두 결재 대기 · 이전 판 1건', R.resubmit.sameId === 'expA' && R.resubmit.status.join(',') === '대기,대기,대기' && R.resubmit.title === '[지출품의] 다시 상신한 지출품의' && R.resubmit.newCount === 0 && JSON.stringify(R.resubmit.revisions) === JSON.stringify([['expA', 'resubmit']]), R.resubmit],
        ['페이지 에러 없음', app.errs.length === 0, app.errs],
    ];
    const hit = app.hit();
    await app.close();
    return { checks, hit };
}

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        if (!MUTATE) {
            const { checks } = await run(browser, null);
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
            const red = checks.filter(([name, ok]) => name.startsWith(mut[0]) && !ok).map(([name]) => name);
            const ok = hit && red.length > 0;
            if (!ok) missed++;
            console.log(`${ok ? '잡힘' : '★놓침'}  머테이션 ${mut[0]} (${mut[1]})${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  빨개진 검사: ${red.join(' / ') || '없음'}`);
        }
        console.log(`\n  ${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
        process.exitCode = missed ? 1 : 0;
    } finally {
        await browser.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
