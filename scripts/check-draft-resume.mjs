// 2026-10-14 데모 QA U04 회귀 검사 — 임시기안·반려 문서를 '이어서 작성'해도 원본은 새로 저장된 뒤에만 지운다
//   실행: node scripts/check-draft-resume.mjs            (운영 데이터 접근 없음 · 가짜 Firestore 위 실제 앱 코드)
//        node scripts/check-draft-resume.mjs --mutate   (고친 것을 하나씩 되돌려 빨개지는지)
//
// ★fake-app 의 doc(id).delete() 는 아무것도 안 한다. 이 검사는 '지워졌나'가 핵심이라 여기서 실제로 지우게 덧씌운다
//   (운영 가이드 §8-4 — 가짜는 검사 대상이 기대는 서버 동작까지 흉내 내야 한다).
// ★결재함(approvals.js)은 docs.js 를, main.js 는 docs.js?v=2 를 불러 공문 모듈이 두 벌이다. 이어쓰기 상태가
//   모듈 변수면 한쪽만 보고 다른 쪽은 모른다 — 그래서 화면이 실제로 쓰는 두 경로(결재함 → main 의 저장 버튼)로 잰다.
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
// [이름, 파일, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 검사 머리들]
const MUTS = [
    ['불러올 때 지우기', 'approvals.js', 'state.replaceDraft = kind ? { id, kind, rejected: doc.status === \'반려\' } : null;',
        'aptCol("approvals").doc(id).delete(); state.replaceDraft = null;', ['S1', 'S3']],
    ['초기화가 안 놓음', 'docs.js', "state.replaceDraft = null;   // 이어 쓰던 임시저장 원본도 놓는다", "// (머테이션)", ['S2']],
    ['저장 뒤 정리 안 함', 'docs.js', "await finishDraftReplace('doc');", '', ['S3', 'S4']],
    ['승인본 편집 상태 남김', 'approvals.js', 'window.editingApprovedDocId = null;\r\n                const kind', 'const kind', ['S6']],
];

async function run(browser, mut) {
    const app = await openFakeApp(browser, mut && mut.slice(1, 4));
    const R = await app.page.evaluate(async () => {
        const store = await import('/js/store.js');
        const fb = await import('/js/api/firebase.js');
        const appr = await import('/js/features/approvals.js?v=7');
        const docs = await import('/js/features/docs.js?v=2');
        const rev = await import('/js/api/approvalRevisions.js');
        const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
        const S = store.state;
        // doc(id).delete() 가 실제로 지우게 덧씌운다 (apartments/{apt}/{컬렉션}/{id})
        const orig = fb.db.collection;
        fb.db.collection = (top) => {
            const c = orig(top);
            if (top !== 'apartments') return c;
            return { ...c, doc: (a) => { const d = c.doc(a); return { ...d, collection: (n) => { const col = d.collection(n);
                return { ...col, doc: (id0) => { const dd = col.doc(id0); return { ...dd, delete: async () => {
                    const rows = window.__rows(n); const i = rows.findIndex((r) => r._id === dd.id); if (i >= 0) rows.splice(i, 1); } }; } }; } }; } };
        };
        const rows = () => window.__rows('approvals');
        const has = (id) => rows().some((r) => r._id === id);
        const raw = (title) => ({ type: 'doc', docDraftDate: window.__T, docDrafter: '관리소장', docExecuteDate: '', docNo: '', docTitle: title,
            docPurpose: '지하 배관 누수 보수 견적 검토', docRetention: '', docItems: [], docTableRows: [], docAttach: '', docPhotos: [], docBodyBlocks: [] });
        const seed = (id, status, title) => {
            const r = { _id: id, title, date: window.__T, status, vpStatus: status === '반려' ? '반려' : '대기', presStatus: '대기', html: '<p>x</p>', rawData: raw(title) };
            rows().push(r);
            S.approvalsData = rows().map((x) => ({ id: x._id, ...x }));
        };
        const resume = async (id) => { appr.editRejectedApproval(id); await sleep(100); await window.__confirm(); await sleep(200); };
        const out = {};

        // S1 — 이어서 작성을 눌러도 원본은 그대로 · 폼에는 불러온다
        seed('ap-draft', '임시저장', 'QA 임시기안');
        await resume('ap-draft');
        out.s1 = { kept: has('ap-draft'), title: document.getElementById('docTitle').value, replace: S.replaceDraft };

        // S2 — 고치다 그만두고 폼을 초기화하면 원본을 놓는다(그 뒤 새로 쓴 기안을 올려도 원본이 안 지워진다)
        docs.resetDocForm(); await sleep(100); await window.__confirm(); await sleep(100);
        out.s2 = { replace: S.replaceDraft, kept: has('ap-draft') };

        // S3 — 다시 불러와 고쳐 임시저장하면, 새 문서가 생긴 뒤에 원본이 지워진다
        await resume('ap-draft');
        document.getElementById('docTitle').value = 'QA 임시기안 고침';
        docs.submitDoc('임시저장', 'docPreviewArea', 'docTitle'); await sleep(100); await window.__confirm(); await sleep(400);
        out.s3 = { kept: has('ap-draft'), newOne: rows().some((r) => r.status === '임시저장' && r.rawData?.docTitle === 'QA 임시기안 고침'), replace: S.replaceDraft, n: rows().length };

        // S4 — 반려 문서를 고쳐 다시 올리면 원본은 지우되 '이전 판'을 먼저 남긴다
        seed('ap-rej', '반려', 'QA 반려기안');
        await resume('ap-rej');
        docs.submitDoc('대기', 'docPreviewArea', 'docTitle'); await sleep(100); await window.__confirm(); await sleep(400);
        out.s4 = { kept: has('ap-rej'), rev: window.__rows('approvalRevisions').filter((r) => r.approvalId === 'ap-rej').map((r) => r.reason) };

        // S5 — 공문을 이어 쓰던 중 다른 종류(지출) 저장이 끝나도 공문 원본은 안 지운다
        seed('ap-c', '임시저장', 'QA 다른 종류');
        await resume('ap-c');
        await rev.finishDraftReplace('expense');
        out.s5 = { kept: has('ap-c'), replace: S.replaceDraft };

        // S6 — 승인본을 고치다 그만둔 편집 상태가 이어서 작성으로 따라오지 않는다(올릴 때 그 승인본을 덮어쓴다)
        window.editingApprovedDocId = 'ap-approved-stale';
        await resume('ap-c');
        out.s6 = { editing: window.editingApprovedDocId };
        return out;
    });
    const errs = app.errs; const hit = app.hit();
    await app.close();
    const checks = [
        ['S1 이어서 작성 — 원본은 결재함에 그대로 · 폼에는 불러온다', R.s1.kept && R.s1.title === 'QA 임시기안' && R.s1.replace?.id === 'ap-draft' && R.s1.replace?.kind === 'doc', R.s1],
        ['S2 고치다 초기화하면 원본을 놓는다 (원본 그대로)', R.s2.replace === null && R.s2.kept, R.s2],
        ['S3 고쳐서 임시저장 — 새 문서가 생기고 원본은 그 뒤에 지워진다', !R.s3.kept && R.s3.newOne && R.s3.replace === null, R.s3],
        ['S4 반려 문서 재기안 — 원본을 지우기 전 이전 판을 남긴다', !R.s4.kept && R.s4.rev.includes('redraft-rejected'), R.s4],
        ['S5 다른 종류 문서 저장으로는 원본을 안 지운다', R.s5.kept && R.s5.replace?.id === 'ap-c', R.s5],
        ['S6 이어서 작성은 남아 있던 승인본 편집 상태를 끊는다', R.s6.editing === null, R.s6],
        ['페이지 예외 0', errs.length === 0, errs],
    ];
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
            process.exitCode = bad ? 1 : 0;       // ★process.exit() 금지 (§8-4)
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
