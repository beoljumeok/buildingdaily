// 2차 감사 긴급 1차 묶음(10건) 회귀·머테이션 검사 (2026-12-14)
// 실행: node scripts/check-r2-batch1-1214.mjs --mutate
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');
const MUTATE = process.argv.includes('--mutate');

const checks = [
    {
        name: '1. auth.js: 일반 비번변경 버튼이 MouseEvent 를 forced 로 넘기지 않음',
        run(f) {
            const s = f['public/js/features/auth.js'];
            const idx = s.indexOf('function openPwChange()');
            const blk = s.slice(idx, s.indexOf('function openForcedPwChange', idx));
            assert.ok(/confirmBtn\.onclick = \(\) => doPwChange\(false\);/.test(blk),
                'openPwChange 의 confirmBtn.onclick 이 doPwChange(false) 래퍼가 아니다');
            assert.ok(!/confirmBtn\.onclick = doPwChange;/.test(blk),
                'MouseEvent 가 forced=true 로 들어가는 직접 바인딩이 남아 있다');
        },
        mutate(f) {
            return { ...f, 'public/js/features/auth.js': f['public/js/features/auth.js'].replace('confirmBtn.onclick = () => doPwChange(false);', 'confirmBtn.onclick = doPwChange;') };
        },
    },
    {
        name: '2. weather.js: apis.data.go.kr HTTPS 사용(http:// 평문 금지)',
        run(f) {
            const w = f['functions/weather.js'];
            assert.ok(w.includes('const BASE = "https://apis.data.go.kr/1360000/AsosDalyInfoService/getWthrDataList";'),
                'weather.js BASE 가 https:// 가 아니다');
            assert.ok(!w.includes('http://apis.data.go.kr'), 'weather.js 에 평문 http:// 가 남아 있다');
        },
        mutate(f) {
            return { ...f, 'functions/weather.js': f['functions/weather.js'].replace('https://apis.data.go.kr', 'http://apis.data.go.kr') };
        },
    },
    {
        name: '3. dispute.js: 소장(role==="staff") 전용 제한',
        run(f) {
            const d = f['functions/dispute.js'];
            assert.ok(/if \(decoded\.role !== "staff"\) return res\.status\(403\)/.test(d),
                'disputeChat 에 role==="staff" 검증이 없다');
        },
        mutate(f) {
            return { ...f, 'functions/dispute.js': f['functions/dispute.js'].replace('if (decoded.role !== "staff") return res.status(403).json({ error: "staff only" });', '') };
        },
    },
    {
        name: '4. invite.js: cors() 에 Vary: Origin 및 GET 허용',
        run(f) {
            const inv = f['functions/invite.js'];
            const c = inv.slice(inv.indexOf('function cors(req, res)'), inv.indexOf('async function bumpGlobalMiss'));
            assert.ok(c.includes('res.set("Vary", "Origin")'), 'invite.js cors() 에 Vary: Origin 이 없다');
            assert.ok(c.includes('GET, POST'), 'Access-Control-Allow-Methods 에 GET 이 없다');
        },
        mutate(f) {
            return { ...f, 'functions/invite.js': f['functions/invite.js'].replace('res.set("Vary", "Origin");', '') };
        },
    },
    {
        name: '5. index.js: seedDemoData 대기 결재가 "상신"이 아닌 "대기" 사용',
        run(f) {
            const ix = f['functions/index.js'];
            const sd = ix.slice(ix.indexOf('exports.seedDemoData'), ix.indexOf('const meetings = [', ix.indexOf('exports.seedDemoData')));
            assert.ok(!/status:\s*"상신"/.test(sd), 'seedDemoData 에 규칙과 어긋나는 status:"상신" 이 남아 있다');
            assert.ok((sd.match(/status:\s*"대기"/g) || []).length >= 3, 'seedDemoData 대기 결재 3건이 "대기"가 아니다');
        },
        mutate(f) {
            return { ...f, 'functions/index.js': f['functions/index.js'].replace('date: dayStr(-3), status: "대기",', 'date: dayStr(-3), status: "상신",') };
        },
    },
    {
        name: '6. excel.js: 실명 하드코딩 제거 · try/finally hideLoading · response.ok · date 가드',
        run(f) {
            const ex = f['public/js/features/excel.js'];
            assert.ok(ex.includes("state.currentUserName || '관리소장'"), 'excel.js 작성자 칸이 로그인한 사람 이름을 쓰지 않는다');
            assert.ok(ex.includes("state.currentUserName || '관리소장'"), 'excel.js 가 현재 사용자명/관리소장 폴백을 쓰지 않는다');
            assert.ok(/finally\s*\{\s*hideLoading\(\);/.test(ex), 'excel.js 에 try/finally hideLoading 이 없다');
            assert.ok(/if \(!response\.ok\) (continue|throw )/.test(ex), 'excel.js 사진 fetch response.ok 검사가 없다');
            assert.ok(ex.includes("typeof l.date === 'string'"), 'excel.js date 누락 가드가 없다');
        },
        mutate(f) {
            return { ...f, 'public/js/features/excel.js': f['public/js/features/excel.js'].replace("state.currentUserName || '관리소장'", '"관리소장"') };
        },
    },
    {
        name: '7. notice.js: 큰 글씨형(style="b")에도 extras.blocksHtml 출력',
        run(f) {
            const nt = f['public/js/features/notice.js'];
            const bIdx = nt.indexOf('class="bdn bdn-b');
            const bBlk = nt.slice(bIdx, nt.indexOf('return `<style>${NOTICE_CSS}</style>`', bIdx));
            assert.ok(bBlk.includes("${html.raw(extras.blocksHtml || '')}"),
                '공고문 큰 글씨형(bdn-b)에 extras.blocksHtml 이 빠졌다');
        },
        mutate(f) {
            const nt = f['public/js/features/notice.js'];
            const bIdx = nt.indexOf('class="bdn bdn-b');
            return { ...f, 'public/js/features/notice.js': nt.slice(0, bIdx) + nt.slice(bIdx).replace("${html.raw(extras.blocksHtml || '')}", '') };
        },
    },
    {
        name: '8. docs·expenses·meetings: 복원 시 사진 배열 얕은 복사',
        run(f) {
            assert.ok(f['public/js/features/docs.js'].includes('state.currentDocPhotos = [...(rawData.docPhotos || [])];'), 'docs.js 사진 복사 누락');
            assert.ok(f['public/js/features/expenses.js'].includes('state.currentExpPhotos = [...(rawData.expPhotos || [])];'), 'expenses.js 사진 복사 누락');
            assert.ok(f['public/js/features/meetings.js'].includes('state.currentMeetPhotos = [...(rawData.meetPhotos || [])];'), 'meetings.js 사진 복사 누락');
        },
        mutate(f) {
            return { ...f, 'public/js/features/docs.js': f['public/js/features/docs.js'].replace('[...(rawData.docPhotos || [])]', 'rawData.docPhotos || []') };
        },
    },
    {
        name: '9. dashboard.js: 기한 지난 법정점검 KPI(D+N) 표시 및 NaN 가드',
        run(f) {
            const db = f['public/js/features/dashboard.js'];
            assert.ok(!db.includes('!isCompleted && diff >= 0 && diff < closest'), '기한 지난 점검을 KPI 에서 제외하는 조건이 남아 있다');
            assert.ok(db.includes('!isCompleted && Number.isFinite(diff) && diff < closest'), 'closest 에 음수/NaN 가드가 없다');
            assert.ok(db.includes('closest < 0 ? `D+${-closest}` : `D-${closest}`'), '기한 초과 D+N 표기가 없다');
        },
        mutate(f) {
            return { ...f, 'public/js/features/dashboard.js': f['public/js/features/dashboard.js'].replace('!isCompleted && Number.isFinite(diff) && diff < closest', '!isCompleted && diff >= 0 && diff < closest') };
        },
    },
    {
        name: '10. monthlyReport.js: 로컬 변수 html 쉐도잉 제거 (§3.2)',
        run(f) {
            const mr = f['public/js/features/monthlyReport.js'];
            assert.ok(!/\bconst html\s*=/.test(mr), 'monthlyReport.js 에 import { html } 쉐도잉 변수가 남아 있다');
            assert.ok(mr.includes('const reportHtml =') && mr.includes('win.document.write(reportHtml);'),
                'reportHtml 변수 치환이 불완전하다');
        },
        mutate(f) {
            return { ...f, 'public/js/features/monthlyReport.js': f['public/js/features/monthlyReport.js'].replace('const reportHtml =', 'const html =') };
        },
    },
];

const files = {
    'public/js/features/auth.js': read('public/js/features/auth.js'),
    'functions/weather.js': read('functions/weather.js'),
    'functions/dispute.js': read('functions/dispute.js'),
    'functions/invite.js': read('functions/invite.js'),
    'functions/index.js': read('functions/index.js'),
    'public/js/features/excel.js': read('public/js/features/excel.js'),
    'public/js/features/notice.js': read('public/js/features/notice.js'),
    'public/js/features/docs.js': read('public/js/features/docs.js'),
    'public/js/features/expenses.js': read('public/js/features/expenses.js'),
    'public/js/features/meetings.js': read('public/js/features/meetings.js'),
    'public/js/features/dashboard.js': read('public/js/features/dashboard.js'),
    'public/js/features/monthlyReport.js': read('public/js/features/monthlyReport.js'),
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
else console.log(`\ncheck-r2-batch1-1214 OK (${checks.length}/${checks.length}${MUTATE ? ' + mutation ' + checks.length + '/' + checks.length : ''})`);
