// 법정점검 증빙 창 — 창을 연 뒤 다른 곳에서 고친 날짜·완료·메모를 되돌리지 않는가 (QA 12-01 §3)
//   A 창에서 11-27·완료를 연 채, B 가 11-30·재개·새 메모로 정정했다. A 에서 파일만 더하고 저장하자
//   날짜·상태·메모가 전부 A 가 열 때 값으로 돌아갔다.
// 실행: node scripts/check-evidence-concurrent.mjs           (머테이션: --mutate → 실패해야 정상)
// 실제 화면(workflow.js)을 로컬 가짜 DB 위에 띄운다(lib/fake-app.mjs). 예시 자료만 쓴다.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';

const MUTATE = process.argv.includes('--mutate');
const BASE = { _id: 'lc-1', name: '소방시설 작동점검', date: '2026-11-27', checkedDate: '2026-11-27', completed: true, evidenceNote: '수신반 이상 없음' };

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    let fails = 0;
    const check = async (name, run) => {
        try { await run(); console.log('PASS ' + name); } catch (e) { fails++; console.error('FAIL ' + name + '\n  ' + e.message.split('\n')[0]); }
    };
    try {
        const app = await openFakeApp(browser, MUTATE ? ['workflow.js', 'if (base && mine[k] === base[k]) continue;', ''] : null);
        assert.ok(app.hit(), '머테이션 위치를 못 찾았다 — 검사가 헛돈다');
        const { page } = app;
        // A 창: 증빙 창을 연다(달력·점검 목록이 쓰는 것과 같은 data-action)
        const openA = async (row) => {
            await page.evaluate((row) => {
                const rows = window.__rows('legalCheckups');
                rows.splice(0, rows.length, structuredClone(row));
                document.querySelector('dialog[open]')?.close();
                const b = document.createElement('button');
                b.dataset.action = 'workflowAction'; b.dataset.op = 'evidence'; b.dataset.id = row._id;
                document.body.append(b); b.click(); b.remove();
            }, row);
            await page.locator('#wfEvidenceDate').waitFor();
        };
        // B: 다른 기기에서 고친 것 — 가짜 DB 의 문서를 직접 바꾼다
        const editB = (patch) => page.evaluate((patch) => Object.assign(window.__rows('legalCheckups')[0], patch), patch);
        const save = async () => {
            await page.locator('[data-op=saveEvidence]').click();
            await page.waitForFunction(() => !document.querySelector('[data-op=saveEvidence]')?.disabled);
            await page.waitForTimeout(200);
            return page.evaluate(() => ({ row: structuredClone(window.__rows('legalCheckups')[0]), err: document.querySelector('dialog[open] .wf-error')?.textContent || '' }));
        };

        await check('A 가 아무 칸도 안 바꾸고 저장 → B 의 날짜·재개·메모가 그대로', async () => {
            await openA(BASE);
            await editB({ checkedDate: '2026-11-30', completed: false, evidenceNote: '재점검 예정' });
            const { row } = await save();
            assert.deepEqual([row.checkedDate, row.completed, row.evidenceNote], ['2026-11-30', false, '재점검 예정'], JSON.stringify(row));
        });
        await check('A 는 메모만, B 는 날짜만 고침 → 둘 다 남는다', async () => {
            await openA(BASE);
            await editB({ checkedDate: '2026-11-30' });
            await page.locator('#wfEvidenceNote').fill('수신반 이상 없음 · 감지기 2개 교체');
            const { row } = await save();
            assert.deepEqual([row.checkedDate, row.evidenceNote], ['2026-11-30', '수신반 이상 없음 · 감지기 2개 교체'], JSON.stringify(row));
        });
        await check('둘이 같은 칸(날짜)을 다르게 고침 → 덮지 않고 멈춘다', async () => {
            await openA(BASE);
            await editB({ checkedDate: '2026-11-30' });
            await page.locator('#wfEvidenceDate').fill('2026-11-28');
            const { row, err } = await save();
            assert.equal(row.checkedDate, '2026-11-30', 'B 의 날짜를 덮었다');
            assert.match(err, /다시 열어/, `안내가 없다: "${err}"`);
        });
        await check('혼자 고칠 때는 예전처럼 저장된다', async () => {
            await openA(BASE);
            await page.locator('#wfEvidenceDate').fill('2026-11-28');
            await page.locator('#wfEvidenceComplete').uncheck();
            const { row } = await save();
            assert.deepEqual([row.checkedDate, row.completed], ['2026-11-28', false], JSON.stringify(row));
        });
        await check('점검 목록의 완료 — 증빙 창으로 가서 실제 점검일 없이는 완료되지 않는다(QA 12-01 §3)', async () => {
            await page.evaluate((row) => {
                const rows = window.__rows('legalCheckups'); rows.splice(0, rows.length, { ...row, completed: false, checkedDate: '' });
                document.querySelector('dialog[open]')?.close();
                const b = document.createElement('button'); b.dataset.action = 'workflowAction'; b.dataset.op = 'evidence'; b.dataset.complete = '1'; b.dataset.id = row._id;
                document.body.append(b); b.click(); b.remove();
            }, BASE);
            await page.locator('#wfEvidenceDate').waitFor();
            assert.equal(await page.locator('#wfEvidenceComplete').isChecked(), true, '완료 표시가 미리 켜져 있지 않다');
            const first = await save();
            assert.equal(first.row.completed, false, '실제 점검일 없이 완료됐다');
            assert.match(first.err, /실제 점검일/);
            await page.locator('#wfEvidenceDate').fill('2026-11-27');
            const { row } = await save();
            assert.deepEqual([row.completed, row.checkedDate], [true, '2026-11-27'], JSON.stringify(row));
        });
        await check('파일 두 개 중 두 번째만 실패 → 먼저 올린 것은 지우고, 다시 저장하면 두 개만 남는다(QA 12-01 §3)', async () => {
            await page.evaluate(async () => {
                const fb = await import('/js/api/firebase.js');
                window.__put = []; window.__del = []; window.__failSecond = true; let n = 0;
                fb.storage.ref = () => ({ child: (path) => ({
                    put: async () => { n++; if (window.__failSecond && n % 2 === 0) throw new Error('업로드 실패(시험)'); window.__put.push(path); },
                    getDownloadURL: async () => 'https://storage.example/' + encodeURIComponent(path),
                    delete: async () => { window.__del.push(path); },
                }) });
            });
            await openA(BASE);
            const two = [{ name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1') }, { name: 'b.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-2') }];
            await page.setInputFiles('#wfEvidenceFiles', two);
            const first = await save();
            assert.match(first.err, /실패/, '실패 안내가 없다');
            const left = await page.evaluate(() => window.__put.filter((p) => !window.__del.includes(p)).length);
            assert.equal(left, 0, '실패한 저장의 파일이 저장소에 남았다(고아)');
            await page.evaluate(() => { window.__failSecond = false; });
            await page.setInputFiles('#wfEvidenceFiles', two);
            const { row } = await save();
            const live = await page.evaluate(() => window.__put.filter((p) => !window.__del.includes(p)).length);
            assert.equal(live, 2, '저장소에 남은 파일 수가 문서의 증빙 수와 다르다');
            assert.ok(row.evidence?.length >= 2 || JSON.stringify(row).includes('b.pdf'), '다시 저장한 증빙이 문서에 없다: ' + JSON.stringify(row.evidence));
        });
        assert.deepEqual(app.errs, [], '페이지 오류');
        await app.close();
    } finally { await browser.close(); }
    console.log(fails ? `★${fails}건 실패` : '전부 통과 (6항목)');
    process.exitCode = fails ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
