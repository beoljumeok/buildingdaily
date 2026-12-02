// 민원 필드 보존 — QA 12-01 §3
//   ① 501호 일지를 민원으로 옮기면 위치(subjectMain)가 빈칸이 됐다
//   ② 접수 주체가 비어 있던 옛 민원을 본문만 고쳐도 주체가 '임차인'으로 저장됐다
// 실행: node scripts/check-complaint-fields-keep.mjs
// 실제 화면(today.js · complaints.js)을 로컬 가짜 앱 위에 띄우고, 민원 쓰기(batch)를 가로채 저장 값을 본다. 예시 자료만 쓴다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    let fails = 0;
    const check = async (name, run) => {
        try { await run(); console.log('PASS ' + name); } catch (e) { fails++; console.error('FAIL ' + name + '\n  ' + e.message.split('\n')[0]); }
    };
    try {
        const app = await openFakeApp(browser);
        const { page } = app;
        await page.evaluate(async () => {
            const fb = await import('/js/api/firebase.js');
            window.__writes = [];
            fb.db.batch = () => ({
                set: (ref, d) => window.__writes.push({ op: 'set', path: ref.path || ref.id, d }),
                update: (ref, d) => window.__writes.push({ op: 'update', path: ref.path || ref.id, d }),
                delete() {}, commit: async () => {},
            });
        });
        const complaintWrites = () => page.evaluate(() => window.__writes.filter((w) => 'subjectType' in w.d || 'subjectMain' in w.d).map((w) => ({ op: w.op, subjectType: w.d.subjectType, subjectMain: w.d.subjectMain })));

        await check('① 일지 → 민원으로 옮기면 줄의 호수가 위치로 간다', async () => {
            await page.evaluate(async () => {
                const { state } = await import('/js/store.js');
                const t = await import('/js/features/today.js');
                window.__writes.length = 0;
                state.todayRecent = [{ k: 'k1', kind: '일지', logId: 'log-x', logDate: window.__T, date: window.__T, line: '501호 화분 받침 없이 물을 줘 타일 스며듬', category: '임차인·상가' }];
                state.todayMsgs = [];
                t.switchSavedKind({ dataset: { k: 'k1' } });
            });
            await page.locator('#modalConfirm').click();
            await page.waitForTimeout(800);
            const w = (await complaintWrites()).find((x) => x.op === 'set');
            assert.ok(w, '민원 쓰기가 없다');
            assert.equal(w.subjectMain, '501호', JSON.stringify(w));
        });
        await check('② 주체가 비어 있던 옛 민원 — 본문만 고쳐 저장해도 주체는 빈 그대로', async () => {
            await page.evaluate(async () => {
                const { state } = await import('/js/store.js');
                const c = await import('/js/features/complaints.js');
                window.__writes.length = 0;
                state.complaintsData = [{ id: 'old-1', date: '2026-11-20', title: '복도 누수', content: '복도 누수', status: '처리중', subjectType: '', subjectMain: '', subjectSub: '', photos: [], tags: [] }];
                c.editComplaint('old-1');
                document.getElementById('complaintContent').value = '복도 누수 — 천장 점검 요청';
                await c.saveComplaint();
            });
            await page.waitForTimeout(400);
            const w = (await complaintWrites()).find((x) => x.op === 'update');
            assert.ok(w, '민원 수정 쓰기가 없다');
            assert.equal(w.subjectType, '', `주체가 '${w.subjectType}' 로 바뀌었다`);
        });
        await check('③ 새 민원은 예전처럼 임차인이 기본', async () => {
            await page.evaluate(async () => {
                const { state } = await import('/js/store.js');
                const c = await import('/js/features/complaints.js');
                window.__writes.length = 0;
                c.cancelComplaintEdit();
                state.editingComplaintId = null;
                document.getElementById('complaintDate').value = '2026-12-01';
                document.getElementById('complaintContent').value = '주차 문의';
                await c.saveComplaint();
            });
            await page.waitForTimeout(400);
            const w = (await complaintWrites()).find((x) => x.op === 'set');
            assert.ok(w, '새 민원 쓰기가 없다');
            assert.equal(w.subjectType, 'tenant');
        });
        await app.close();
    } finally { await browser.close(); }
    console.log(fails ? `★${fails}건 실패` : '전부 통과 (3항목)');
    process.exitCode = fails ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
