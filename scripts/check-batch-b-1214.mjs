// B. 남은 중급 버그·백엔드 보강 회귀·머테이션 검사 (2026-12-14)
// 실행: node scripts/check-batch-b-1214.mjs
// 머테이션: node scripts/check-batch-b-1214.mjs --mutate
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { readTodaySrc } from './lib/today-src.mjs';

const ROOT = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');
const MUTATE = process.argv.includes('--mutate');

const checks = [
    {
        name: '1. notice.js: savedKey·saveNotice·useNotice 에 noticeBodyBlocks 반영 (Base64 미저장)',
        run(f) {
            const src = f['public/js/features/notice.js'];
            assert.ok(/const savedKey = \(f, blocks = state\.noticeBodyBlocks\)/.test(src),
                'savedKey 가 noticeBodyBlocks 를 반영하지 않는다');
            assert.ok(/bodyBlocks:\s*blocks/.test(src), 'saveNotice 가 bodyBlocks 를 저장하지 않는다');
            assert.ok(/restoreDocumentBlocks\(n\.bodyBlocks \|\| \[\], 'noticeBodyEditor'\)/.test(src),
                'useNotice 가 저장된 bodyBlocks 를 복원하지 않고 비운다');
            assert.ok(/b\.type !== 'image' \|\| \/\^https:\\\/\\\//.test(src),
                'printNotice 이력 저장 시 Base64 이미지 차단이 빠졌다');
        },
        mutate(f) {
            return {
                ...f,
                'public/js/features/notice.js': f['public/js/features/notice.js']
                    .replace("restoreDocumentBlocks(n.bodyBlocks || [], 'noticeBodyEditor')", "restoreDocumentBlocks([], 'noticeBodyEditor')"),
            };
        },
    },
    {
        name: '2. complaints·today·worklog: logChange 가 DB commit 성공 뒤에 실행됨',
        run(f) {
            const cp = f['public/js/features/complaints.js'];
            const cpBlock = cp.slice(cp.indexOf('if (editingId) {'), cp.indexOf('} else {', cp.indexOf('if (editingId) {')));
            assert.ok(cpBlock.indexOf('await commitComplaintUpdate') < cpBlock.indexOf('logChange('),
                'complaints.js 가 commitComplaintUpdate 전에 logChange 를 호출한다');

            const td = f['public/js/features/today.js'];
            const tdBlock = td.slice(td.indexOf("if (a.kind === '민원') {"), td.indexOf('} else {', td.indexOf("if (a.kind === '민원') {")));
            assert.ok(tdBlock.indexOf('await commitComplaintUpdate') < tdBlock.indexOf('logChange('),
                'today.js 가 commitComplaintUpdate 전에 logChange 를 호출한다');

            const wl = f['public/js/features/worklog.js'];
            const wlBlock = wl.slice(wl.indexOf('for (const it of items) {'), wl.indexOf('uiToast(', wl.indexOf('for (const it of items) {')));
            assert.ok(wlBlock.indexOf('await commitComplaintDelete') < wlBlock.indexOf('logChange('),
                'worklog.js 가 commitComplaintDelete 전에 logChange 를 호출한다');
        },
        mutate(f) {
            return {
                ...f,
                'public/js/features/today.js': f['public/js/features/today.js'].replace(
                    "logChange(`complaints/${a.id}`, a.line, newText, { date: extra.date || a.date || '', kind: '민원', op: 'update' });",
                    ''
                ).replace(
                    "if (a.kind === '민원') {",
                    "if (a.kind === '민원') {\n                logChange(`complaints/${a.id}`, a.line, newText, {});"
                ),
            };
        },
    },
    {
        name: '3. gemini.js: role=staff/hq 제한 및 x-goog-api-key 헤더 사용(?key= 제거)',
        run(f) {
            const g = f['functions/gemini.js'];
            assert.ok(/const siteStaff = Boolean\(decoded\.aptId\) && decoded\.role === "staff";/.test(g),
                'geminiText 가 현장 officer/viewer 를 차단하지 않는다');
            assert.ok(!/\?key=\$\{key\}/.test(g), 'gemini.js 에 ?key= 쿼리스트링 전달이 남아 있다');
            assert.ok(/"x-goog-api-key":\s*key/.test(g), 'gemini.js 에 x-goog-api-key 헤더가 없다');
        },
        mutate(f) {
            return {
                ...f,
                'functions/gemini.js': f['functions/gemini.js'].replace('&& decoded.role === "staff"', ''),
            };
        },
    },
    {
        name: '4. dispute.js: embedContent·generateContent 모두 x-goog-api-key 헤더 사용(?key= 제거)',
        run(f) {
            const d = f['functions/dispute.js'];
            assert.ok(!/\?key=\$\{key\}/.test(d), 'dispute.js 에 ?key= 쿼리스트링 전달이 남아 있다');
            assert.strictEqual((d.match(/"x-goog-api-key":\s*key/g) || []).length, 2,
                'dispute.js 의 embed·generate 2곳 모두 x-goog-api-key 헤더여야 한다');
        },
        mutate(f) {
            return {
                ...f,
                'functions/dispute.js': f['functions/dispute.js'].replace(':generateContent`', ':generateContent?key=${key}`'),
            };
        },
    },
    {
        name: '5. invite.js: revoked/만료/소진도 bumpGlobalMiss 적립 + listDemoSites 60초 캐시·invoker:public',
        run(f) {
            const inv = f['functions/invite.js'];
            const rs = inv.slice(inv.indexOf('exports.resolveSite'), inv.indexOf('exports.issueInviteCode'));
            assert.ok((rs.match(/bumpGlobalMiss\(db, bucket\)/g) || []).length >= 4,
                'revoked/만료/소진 코드에서 bumpGlobalMiss 호출이 누락되었다');
            const demo = inv.slice(inv.indexOf('DEMO_CACHE_TTL_MS'));
            assert.ok(/invoker:\s*"public"/.test(demo), 'listDemoSites 에 invoker: "public" 이 없다');
            assert.ok(/if \(demoSitesCache\.demos &&/.test(demo) && /Cache-Control/.test(demo),
                'listDemoSites 에 인메모리 캐시·Cache-Control 이 없다');
        },
        mutate(f) {
            return {
                ...f,
                'functions/invite.js': f['functions/invite.js'].replace('demoSitesCache.demos &&', 'false &&'),
            };
        },
    },
    {
        name: '6. messages.js: list·duties N+1 순차 읽기 제거(db.getAll 일괄 조회)',
        run(f) {
            const m = f['functions/messages.js'];
            assert.ok((m.match(/await db\.getAll\(\.\.\./g) || []).length >= 3,
                'messages.js list·older·duties 경로에 db.getAll 일괄 조회가 부족하다');
            const dIdx = m.indexOf("if (input.action === 'duties')");
            const dutiesBlk = m.slice(dIdx, m.indexOf('if (!isDocumentId(input.id))', dIdx));
            assert.ok(dutiesBlk.includes('db.getAll(...msgRefs'), 'duties 경로가 db.getAll 을 쓰지 않는다');
        },
        mutate(f) {
            return {
                ...f,
                'functions/messages.js': f['functions/messages.js'].replace('db.getAll(...msgRefs, SUMMARY_MASK)', 'Promise.all([])'),
            };
        },
    },
    {
        name: '7. firebase.json 보안 응답 헤더 + bulk.js 회장 예시 + auth.js viewer 분기',
        run(f) {
            const cfg = JSON.parse(f['firebase.json']);
            const allRule = (cfg.hosting?.headers || []).find((h) => h.source === '**');
            assert.ok(allRule, 'firebase.json 에 source:"**" 보안 헤더 규칙이 없다');
            const map = Object.fromEntries((allRule.headers || []).map((h) => [h.key, h.value]));
            assert.strictEqual(map['X-Content-Type-Options'], 'nosniff');
            assert.strictEqual(map['X-Frame-Options'], 'SAMEORIGIN');
            assert.strictEqual(map['Referrer-Policy'], 'strict-origin-when-cross-origin');

            assert.ok(!f['functions/bulk.js'].includes('"title":"관리단 회장"'),
                'bulk.js 예시에 "관리단 회장"이 남아 있다("회장"과 불일치)');
            assert.ok(f['public/js/features/auth.js'].includes("viewer: '열람자'")
                && f['public/js/features/auth.js'].includes("state.currentUserRole === 'vp' ? '부회장'"),
                'auth.js 에 viewer 역할 표기 분기가 없다');
        },
        mutate(f) {
            return {
                ...f,
                'firebase.json': f['firebase.json'].replace('nosniff', 'none'),
            };
        },
    },
];

const files = {
    'public/js/features/notice.js': read('public/js/features/notice.js'),
    'public/js/features/complaints.js': read('public/js/features/complaints.js'),
    'public/js/features/today.js': readTodaySrc(),
    'public/js/features/worklog.js': read('public/js/features/worklog.js'),
    'public/js/features/auth.js': read('public/js/features/auth.js'),
    'functions/gemini.js': read('functions/gemini.js'),
    'functions/dispute.js': read('functions/dispute.js'),
    'functions/invite.js': read('functions/invite.js'),
    'functions/messages.js': read('functions/messages.js'),
    'functions/bulk.js': read('functions/bulk.js'),
    'firebase.json': read('firebase.json'),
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
        const mutated = c.mutate(files);
        let caught = false;
        try {
            await c.run(mutated);
        } catch {
            caught = true;
        }
        if (caught) console.log(`  MUTATION CAUGHT ${c.name}`);
        else {
            failed++;
            console.error(`  MUTATION MISSED ${c.name}`);
        }
    }
}

if (failed) process.exitCode = 1;
else console.log(`\ncheck-batch-b-1214 OK (${checks.length}/${checks.length}${MUTATE ? ' + mutation ' + checks.length + '/' + checks.length : ''})`);
