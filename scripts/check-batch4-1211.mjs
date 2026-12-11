// 2026-12-11 4차 묶음(stdlog·meetings·complaints·auth·invite·index) 검증 + 머테이션(--mutate) 테스트
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const mutate = process.argv.includes('--mutate');
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        if (mutate) { failed++; console.error(`FAIL [mutate expected red] ${name}`); }
        else console.log(`PASS ${name}`);
    } catch (e) {
        if (mutate) console.log(`PASS [mutate red] ${name} — ${e.message.slice(0, 80)}`);
        else { failed++; console.error(`FAIL ${name}:`, e.message); }
    }
}

// 1. stdlog.js: renderSummary 옛 6분야 일지 mergeFacilities 적용
await test('1. stdlog.js renderSummary 옛 6분야 mergeFacilities 적용', () => {
    let src = read('public/js/features/stdlog.js');
    if (mutate) src = src.replace('const byFac = mergeFacilities(insp || []);', '');
    const fn = src.slice(src.indexOf('function renderSummary('), src.indexOf('export async function saveStdLogDirective'));
    assert.ok(fn.includes('const byFac = mergeFacilities(insp || []);'));
    assert.ok(fn.includes('STD_FACILITIES.filter(f => byFac[f]?.status === \'이상\').length'));
});

// 2. meetings.js: submitMeeting 스냅샷 고정
await test('2. meetings.js submitMeeting editingId·formSnap·photosSnap 스냅샷 고정', () => {
    let src = read('public/js/features/meetings.js');
    if (mutate) src = src.replace('const editingId = state.editingMeetId;', '');
    const fn = src.slice(src.indexOf('function submitMeeting('), src.indexOf('function closeMeetIfChanged('));
    assert.ok(fn.includes('const formSnap = readMeetingForm();'));
    assert.ok(fn.includes('const editingId = state.editingMeetId;'));
    assert.ok(fn.includes('const photosSnap = [...(state.currentMeetPhotos || [])];'));
    assert.ok(fn.includes('aptCol("meetings").doc(editingId).update'));
});

// 3. complaints.js: saveComplaint editingId 스냅샷 + toggleComplaintSubResolved resolvedAt/인덱스정리/refreshSiteSummary
await test('3. complaints.js saveComplaint editingId 스냅샷 및 toggleComplaintSubResolved 보강', () => {
    let src = read('public/js/features/complaints.js');
    if (mutate) src = src.replace('const editingId = state.editingComplaintId;', '');
    const sv = src.slice(src.indexOf('async function saveComplaint('), src.indexOf('function editComplaint('));
    assert.ok(sv.includes('const editingId = state.editingComplaintId;') && sv.indexOf('const editingId') < sv.indexOf('uploadPhotosToStorage'));
    const sub = src.slice(src.indexOf('async function toggleComplaintSubResolved('));
    assert.ok(sub.includes('i >= 0 && i < total'));
    assert.ok(sub.includes('resolvedAt:'));
    assert.ok(sub.includes('refreshSiteSummary()'));
});

// 4. auth.js: enterApp withTimeout + doPwChange res.ok 체크
await test('4. auth.js enterApp withTimeout 및 doPwChange res.ok 로깅', () => {
    let src = read('public/js/features/auth.js');
    if (mutate) src = src.replace('await withTimeout(user.getIdTokenResult(true), 15000', 'await user.getIdTokenResult(true');
    assert.ok(src.includes('await withTimeout(user.getIdTokenResult(true), 15000'));
    assert.ok(src.includes("await withTimeout(db.collection('apartments').doc(aptId).get(), 10000"));
    assert.ok(src.includes("await withTimeout(db.collection('users').doc(user.uid).get(), 10000"));
    assert.ok(src.includes('if (!res.ok) console.error'));
});

// 5. invite.js: resolveSite 트랜잭션 uses 소비 + days 상한(365)
await test('5. invite.js resolveSite uses 트랜잭션 및 issueInviteCode days 상한(365)', () => {
    let src = read('functions/invite.js');
    if (mutate) src = src.replace('Math.min(365, Math.ceil(rawDays))', 'rawDays');
    assert.ok(src.includes('const consumeUse = () => db.runTransaction(async (tx) => {'));
    assert.equal((src.match(/await consumeUse\(\)/g) || []).length, 3);
    assert.ok(src.includes('Math.min(365, Math.ceil(rawDays))'));
});

// 6. index.js: provisionApartment만 SITE_ROLES(dev 차단), assignUserClaims/createUserDoc는 VALID_ROLES 유지
await test('6. index.js provisionApartment dev 차단 & assignUserClaims/createUserDoc dev 유지', () => {
    let src = read('functions/index.js');
    if (mutate) src = src.replace('const SITE_ROLES = ["staff", "officer", "viewer"];', 'const SITE_ROLES = VALID_ROLES;');
    const pa = src.slice(src.indexOf('exports.provisionApartment'), src.indexOf('exports.seedDemoData'));
    const ac = src.slice(src.indexOf('exports.assignUserClaims'), src.indexOf('exports.createUserDoc'));
    assert.ok(pa.includes('const SITE_ROLES = ["staff", "officer", "viewer"];'));
    assert.ok(ac.includes('!VALID_ROLES.includes(role)'));
});

process.exitCode = failed ? 1 : 0;
