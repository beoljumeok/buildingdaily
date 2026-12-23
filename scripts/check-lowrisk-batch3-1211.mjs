// 2026-12-11 3차 묶음(프론트 경합·인쇄·보안 + 백엔드 mustChangePw·카톡 보안) 검증 + 머테이션(--mutate) 테스트
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readTodaySrc } from './lib/today-src.mjs';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const mutate = process.argv.includes('--mutate');
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        if (mutate) {
            failed++;
            console.error(`FAIL [mutate expected red] ${name}`);
        } else {
            console.log(`PASS ${name}`);
        }
    } catch (e) {
        if (mutate) {
            console.log(`PASS [mutate red] ${name} — ${e.message.slice(0, 80)}`);
        } else {
            failed++;
            console.error(`FAIL ${name}:`, e.message);
        }
    }
}

// 1. today.js: restoreTodayThread 진입 락 + await 후 재검사 + toggleTodayMic 더블탭 방지 + saveInspectionDraft 에러 캐시 제거 + diffFromToday NaN 방어 + escHtml(dateKo)
await test('1a. today.js restoreTodayThread 중복 진입 락 및 await 뒤 재검사', () => {
    let src = readTodaySrc().replace(/\r\n/g, '\n');
    if (mutate) src = src.replace('if (restoreInFlight || state.todayMsgs.length || state.todayDrafts.length) return;', 'if (state.todayMsgs.length || state.todayDrafts.length) return;');
    const body = src.slice(src.indexOf('let restoreInFlight'), src.indexOf('export function onTodayTabEnter'));
    assert.ok(body.includes('if (restoreInFlight || state.todayMsgs.length || state.todayDrafts.length) return;'));
    assert.ok(body.includes('if (state.todayMsgs.length || state.todayDrafts.length) return;'));
    assert.ok(body.includes('finally {\n        restoreInFlight = false;'));
});

await test('1b. today.js toggleTodayMic 더블탭 경합 방지 (micStarting)', () => {
    let src = readTodaySrc().replace(/\r\n/g, '\n');
    if (mutate) src = src.replace('if (micBusy || micStarting) return;', 'if (micBusy) return;');
    const body = src.slice(src.indexOf('let micStarting'), src.indexOf('async function transcribe'));
    assert.ok(body.includes('if (micBusy || micStarting) return;'));
    assert.ok(body.includes('micStarting = true;') && body.includes('micStarting = false;'));
});

await test('1c. today.js saveInspectionDraft 실패 시 캐시 자동 삭제', async () => {
    let src = readTodaySrc().replace(/\r\n/g, '\n');
    if (mutate) {
        src = src.replace(
            /const entry = \{ slots, result: null \};[\s\S]*?write = entry;/,
            'write = { slots, result: persistInspection(date, slots).then(() => ({ ok: true }), error => ({ error })) };'
        );
    }
    const start = src.indexOf('async function saveInspectionDraft(');
    const end = src.indexOf('\n}\n', start) + 2;
    let calls = 0;
    const inspectionWrites = new Map();
    const state = { todayInspection: { '2026-12-11': ['s'] } };
    const persistInspection = async () => {
        calls++;
        if (calls === 1) {
            await new Promise(r => setTimeout(r, 30));
            throw new Error('server fail');
        }
    };
    const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
    const saveInspectionDraft = new Function('inspectionWrites', 'persistInspection', 'withTimeout', 'INSPECTION_CAP_MS', 'INSPECTION_SLOW', 'state',
        `${src.slice(start, end)} return saveInspectionDraft;`)(inspectionWrites, persistInspection, withTimeout, 10, 'SLOW', state);

    const slots = state.todayInspection['2026-12-11'];
    // 1회차: 10ms 천장에 걸려 SLOW 에러
    await assert.rejects(() => saveInspectionDraft('2026-12-11', slots), /SLOW/);
    // 30ms 후 백그라운드 실패 완료 대기
    await new Promise(r => setTimeout(r, 40));
    // 2회차 재시도: 캐시가 비워져 새 persistInspection 호출이 성공해야 함!
    await saveInspectionDraft('2026-12-11', slots);
    assert.equal(calls, 2);
});

await test('1d. today.js diffFromToday NaN 방어 + keepUnsortedRecord escHtml(dateKo) + mobile todayBusy 해제', () => {
    let src = readTodaySrc().replace(/\r\n/g, '\n');
    if (mutate) {
        src = src.replace('Number.isFinite(d) ? Math.min(a, d) : a', 'Math.min(a, d)');
    }
    assert.ok(src.includes('const minDiff = (a, date) => { const d = diffFromToday(date); return Number.isFinite(d) ? Math.min(a, d) : a; };'));
    assert.ok(src.includes('${escHtml(dateKo(r.date))}'));
    assert.ok(src.includes('if (auth.currentUser?.uid !== mobile.uid || APT_ID !== mobile.aptId) {\n            state.todayBusy = false;'));
});

// 2. docs.js: 첨부 사진 인쇄 flex·page-break-inside:avoid 제거 (§4.9)
await test('2. docs.js 첨부 사진 인쇄 블록 흐름(flex 미사용)', () => {
    let src = read('public/js/features/docs.js');
    if (mutate) src = src.replace('<div style="text-align:center;">', '<div style="display:flex; flex-direction:column; gap:15px; align-items:center;">');
    const block = src.slice(src.indexOf('let attachedImagesHtml'), src.indexOf('attachedImagesHtml += `</div></div>`') + 40);
    assert.ok(!block.includes('display:flex'), '인쇄 사진 영역에 display:flex 남아 있음');
    assert.ok(block.includes('text-align:center'));
});

// 3. workflow.js: saveEvidence 타임아웃 + dutyAction viewSeq 가드
await test('3. workflow.js saveEvidence 업로드 타임아웃 · dutyAction viewSeq 가드', () => {
    let src = read('public/js/features/workflow.js');
    if (mutate) {
        src = src.replace("withTimeout(ref.put(f), 45000, '증빙 파일 업로드가 지연되고 있습니다. 다시 시도해 주세요.')", 'ref.put(f)');
    }
    const ev = src.slice(src.indexOf('async function saveEvidence('), src.indexOf('export function initWorkflow('));
    assert.ok(ev.includes('withTimeout(ref.put(f), 45000'));
    assert.ok(ev.includes('withTimeout(ref.getDownloadURL(), 15000'));
    assert.ok(ev.includes('if (btn) btn.disabled = true;') && ev.includes('if (btn?.isConnected) btn.disabled = false;'));
    const da = src.slice(src.indexOf('async function dutyAction('), src.indexOf('const EQUIPMENT ='));
    assert.ok(da.includes('const ticket = viewSeq;') && da.includes('ticket === viewSeq'));
});

// 4. dashboard.js & notice.js: URL 프로토콜 검증 & rel="noopener noreferrer"
await test('4. dashboard.js 보수 파일 링크 https·noopener 및 notice.js logoUrl https 검증', () => {
    let dash = read('public/js/features/dashboard.js');
    let notice = read('public/js/features/notice.js');
    if (mutate) {
        dash = dash.replace('/^https:\\/\\//.test(url || \'\')', 'true');
        notice = notice.replace('/^https:\\/\\//.test(extras.logoUrl || \'\')', 'extras.logoUrl');
    }
    assert.ok(dash.includes('/^https:\\/\\//.test(url || \'\')') && dash.includes('rel="noopener noreferrer"'));
    assert.ok(notice.includes('/^https:\\/\\//.test(extras.logoUrl || \'\')'));
});

// 5. 백엔드 보안: gemini/dispute/weather/kakao mustChangePw + kakao https + bulk reset kakaoLinks 삭제 + seedDemoData KST
await test('5a. gemini·dispute·weather·kakao mustChangePw 차단 및 kakao isPhotoUrl https 검사', () => {
    let gem = read('functions/gemini.js');
    let dis = read('functions/dispute.js');
    let wea = read('functions/weather.js');
    let kak = read('functions/kakao.js');
    if (mutate) {
        kak = kak.replace('if (x.protocol !== "https:") return false;', '');
    }
    assert.ok(gem.includes('if (decoded.mustChangePw === true) return res.status(403)'));
    assert.ok(dis.includes('if (decoded.mustChangePw === true) return res.status(403)'));
    assert.ok(wea.includes('if (decoded.mustChangePw === true || !decoded.aptId) return res.status(403)'));
    assert.ok(kak.includes('if (decoded.mustChangePw === true)'));
    assert.ok(kak.includes('if (x.protocol !== "https:") return false;'));
});

await test('5b. bulk.js resetUserPassword 시 kakaoLinks 삭제 + index.js seedDemoData KST 날짜', () => {
    let bulk = read('functions/bulk.js');
    let idx = read('functions/index.js');
    if (mutate) {
        bulk = bulk.replace('db.collection("kakaoLinks").where("uid", "==", user.uid).get()', '({ empty: true })');
    }
    assert.ok(bulk.includes('db.collection("kakaoLinks").where("uid", "==", user.uid).get()'));
    assert.ok(idx.includes('Date.now() + 9 * 3600 * 1000 + offset * 86400 * 1000'));
});

process.exitCode = failed ? 1 : 0;
