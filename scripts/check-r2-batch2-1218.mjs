// 2차 감사 2차 묶음(데이터 유실·정합성·백엔드 안정성) 회귀·머테이션 검사 (2026-12-18)
// 실행: node scripts/check-r2-batch2-1218.mjs --mutate
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { readTodaySrc } from './lib/today-src.mjs';

const ROOT = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');
const MUTATE = process.argv.includes('--mutate');

const checks = [
    {
        name: '1. records.js: unsortedQueries() 에 limit(50) 없음 (카톡·미분류 50건 초과 누락 방지)',
        run(f) {
            const r = f['public/js/api/records.js'];
            const idx = r.indexOf('export function unsortedQueries()');
            const blk = r.slice(idx);
            assert.ok(blk.includes("where('aiStatus', 'in', ['pending', 'failed'])"), 'byStatus 쿼리 누락');
            assert.ok(blk.includes("where('kind', '==', null)"), 'byKind 쿼리 누락');
            assert.ok(!/\.limit\(/.test(blk), 'unsortedQueries 에 limit() 이 남아 있어 50건 초과 시 카톡 기록이 누락된다');
        },
        mutate(f) {
            return {
                ...f,
                'public/js/api/records.js': f['public/js/api/records.js'].replace(
                    "where('kind', '==', null),",
                    "where('kind', '==', null).limit(50),"
                ),
            };
        },
    },
    {
        name: '2. records·complaints·today: 잔여 5곳 logChange 가 DB commit/update 성공 뒤 실행됨',
        run(f) {
            const r = f['public/js/api/records.js'];
            const sd = r.slice(r.indexOf('export async function softDeleteRecords'), r.indexOf('export async function updateRecordText'));
            assert.ok(sd.indexOf('await cap(') < sd.indexOf('logChange('), 'softDeleteRecords 가 update 전 logChange 호출');

            const ut = r.slice(r.indexOf('export async function updateRecordText'), r.indexOf('const STATUS_LOOKUP_MS'));
            assert.ok(ut.indexOf('await cap(') < ut.indexOf('logChange('), 'updateRecordText 가 update 전 logChange 호출');

            const dc = r.slice(r.indexOf('export async function discardRecord'), r.indexOf('export function unsortedQueries'));
            assert.ok(dc.indexOf('ref.update(') < dc.indexOf('logChange('), 'discardRecord 가 update 전 logChange 호출');

            const cp = f['public/js/features/complaints.js'];
            const del = cp.slice(cp.indexOf('function deleteComplaint('), cp.indexOf('async function updateComplaintStatus('));
            assert.ok(del.indexOf('await commitComplaintDelete(') < del.indexOf('logChange('), 'deleteComplaint 가 삭제 전 logChange 호출');

            const td = f['public/js/features/today.js'];
            const rem = td.slice(td.indexOf('async function removeStored('), td.indexOf('async function switchSavedKind('));
            assert.ok(rem.indexOf('await commitComplaintDelete(') < rem.indexOf('logChange(`complaints/'), 'removeStored 민원 삭제 전 logChange 호출');
        },
        mutate(f) {
            return {
                ...f,
                'public/js/api/records.js': f['public/js/api/records.js'].replace(
                    "await cap(ref.update({ deletedAt: sv(), deletedReason: String(reason) }), 'discard');\n        if (snap.exists) logChange(`records/${id}`, prevText, '', { date: prevDate, kind: '미분류', op: 'delete' });",
                    "if (snap.exists) logChange(`records/${id}`, prevText, '', { date: prevDate, kind: '미분류', op: 'delete' });\n        await cap(ref.update({ deletedAt: sv(), deletedReason: String(reason) }), 'discard');"
                ).replace(
                    "await cap(ref.update({ deletedAt: sv(), deletedReason: String(reason) }), 'discard');\r\n        if (snap.exists) logChange(`records/${id}`, prevText, '', { date: prevDate, kind: '미분류', op: 'delete' });",
                    "if (snap.exists) logChange(`records/${id}`, prevText, '', { date: prevDate, kind: '미분류', op: 'delete' });\r\n        await cap(ref.update({ deletedAt: sv(), deletedReason: String(reason) }), 'discard');"
                ),
            };
        },
    },
    {
        name: '3. today.js·worklog.js: currentMonthLogs 수정/삭제/사진 동기화 및 날짜 내림차순 유지',
        run(f) {
            const td = f['public/js/features/today.js'];
            assert.ok(td.includes('function syncCurrentMonthLog('), 'today.js 에 syncCurrentMonthLog 헬퍼가 없다');
            assert.ok((td.match(/syncCurrentMonthLog\(/g) || []).length >= 5,
                'today.js flushTodayPhotos·appendLogLines·applyEdit·removeStored 4곳 모두 syncCurrentMonthLog 를 호출해야 한다');
            assert.ok(td.includes("state.currentMonthLogs.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))"),
                'today.js currentMonthLogs 날짜 내림차순 정렬 누락');

            const wl = f['public/js/features/worklog.js'];
            assert.ok(wl.includes("state.currentMonthLogs.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))"),
                'worklog.js saveWorkLog 날짜 내림차순 정렬 누락');
            const del = wl.slice(wl.indexOf('function deleteLogEntry('), wl.indexOf('function loadLogs('));
            assert.ok(del.includes('state.currentMonthLogs.splice('), 'worklog.js deleteLogEntry 에서 currentMonthLogs 제거 누락');
        },
        mutate(f) {
            return {
                ...f,
                'public/js/features/worklog.js': f['public/js/features/worklog.js'].replace('state.currentMonthLogs.splice(ci, 1);', ''),
            };
        },
    },
    {
        name: '4. gemini.js·dispute.js: AbortSignal.timeout 적용 및 secrets 함수 전체 invoker: "public" 명시',
        run(f) {
            assert.ok(f['functions/gemini.js'].includes('signal: AbortSignal.timeout(25000)'), 'gemini.js fetch 타임아웃 누락');
            assert.ok(f['functions/dispute.js'].includes('signal: AbortSignal.timeout(15000)')
                && f['functions/dispute.js'].includes('signal: AbortSignal.timeout(45000)'),
                'dispute.js embed/generate 타임아웃 누락');

            for (const p of ['functions/gemini.js', 'functions/dispute.js', 'functions/elevator.js']) {
                assert.ok(/invoker:\s*"public"/.test(f[p]), `${p} 에 invoker: "public" 누락`);
            }
            const idx = f['functions/index.js'];
            assert.ok(!/\{\s*secrets:\s*\[adminSecret\]\s*\}/.test(idx),
                'functions/index.js 에 invoker: "public" 없는 secrets 함수가 남아 있다');
            const inv = f['functions/invite.js'].replace(/\/\/.*$/gm, '');
            assert.strictEqual((inv.match(/invoker:\s*"public"/g) || []).length, 4,
                'functions/invite.js 의 4개 onRequest 함수 모두 invoker: "public" 이어야 한다');
        },
        mutate(f) {
            return {
                ...f,
                'functions/gemini.js': f['functions/gemini.js'].replace('signal: AbortSignal.timeout(25000),', ''),
            };
        },
    },
    {
        name: '5. hq.js·messages.js·public/js/features/hq.js: 공고문 bodyBlocks 지원 · 커서 ".." · 날짜 오버플로 · fieldMask',
        run(f) {
            const hq = f['functions/hq.js'];
            assert.ok(hq.includes('const rawBodyBlocks ='), 'functions/hq.js 에 공고문 bodyBlocks 공용 헬퍼 누락');
            assert.ok(hq.includes('cursor === "." || cursor === ".."'), 'functions/hq.js 커서 ".." 차단 누락');
            assert.ok(hq.includes('new Date(t).toISOString().slice(0, 10) !== start'), 'functions/hq.js 2026-02-30 달력 오버플로 차단 누락');

            const msg = f['functions/messages.js'];
            assert.ok(msg.includes('const SUMMARY_MASK = { fieldMask:'), 'functions/messages.js SUMMARY_MASK 누락');
            assert.ok((msg.match(/SUMMARY_MASK/g) || []).length >= 5, 'messages.js db.getAll 4곳에 SUMMARY_MASK 적용 누락');
            assert.ok(msg.includes('raw.docBodyBlocks?.length ? raw.docBodyBlocks : raw.bodyBlocks'),
                'messages.js linked 에 공고문 bodyBlocks 누락');

            const feHq = f['public/js/features/hq.js'];
            assert.ok(feHq.includes('const renderBlocks =') && (feHq.match(/renderBlocks\(b\.blocks\)/g) || []).length === 2,
                'public/js/features/hq.js 공고문/기안 공용 renderBlocks 누락');
            assert.ok(feHq.includes('(r.fileCount || 0) + (r.body?.blocks'), 'public/js/features/hq.js fileCount NaN 방어 누락');
        },
        mutate(f) {
            return {
                ...f,
                'functions/hq.js': f['functions/hq.js'].replace('cursor === "." || cursor === ".." || ', ''),
            };
        },
    },
];

const files = {
    'public/js/api/records.js': read('public/js/api/records.js'),
    'public/js/features/today.js': readTodaySrc(),
    'public/js/features/worklog.js': read('public/js/features/worklog.js'),
    'public/js/features/complaints.js': read('public/js/features/complaints.js'),
    'public/js/features/hq.js': read('public/js/features/hq.js'),
    'functions/gemini.js': read('functions/gemini.js'),
    'functions/dispute.js': read('functions/dispute.js'),
    'functions/elevator.js': read('functions/elevator.js'),
    'functions/index.js': read('functions/index.js'),
    'functions/invite.js': read('functions/invite.js'),
    'functions/hq.js': read('functions/hq.js'),
    'functions/messages.js': read('functions/messages.js'),
};

let failed = 0;
for (const c of checks) {
    try {
        await c.run(files);
        console.log(`  PASS ${c.name}`);
    } catch (e) {
        failed++;
        console.error(`  FAIL ${c.name}: ${e.message}`);
    }
}
if (MUTATE) {
    console.log('\n── 머테이션 검증 ──');
    for (const c of checks) {
        let caught = false;
        try { await c.run(c.mutate(files)); } catch { caught = true; }
        if (caught) console.log(`  MUTATION CAUGHT ${c.name}`);
        else { failed++; console.error(`  MUTATION MISSED ${c.name}`); }
    }
}
if (failed) process.exitCode = 1;
else console.log(`\ncheck-r2-batch2-1218 OK (${checks.length}/${checks.length}${MUTATE ? ' + mutation ' + checks.length + '/' + checks.length : ''})`);
