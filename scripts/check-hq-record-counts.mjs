// 소장 집계 코드 → 본사 API → 본사 브라우저의 실제 메뉴와 새로고침을 잰다.
// --before 는 HEAD 파일을 가짜 서버에서만 사용해 점검 전 누락을 재현한다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';
import weekly from '../functions/weekly.js';
import access from '../functions/appAccess.js';
import totals from '../functions/approvalTotals.js';

const before = process.argv.includes('--before');
const source = path => before ? execFileSync('git', ['show', 'HEAD:' + path], { encoding: 'utf8' })
    : readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const day = offset => new Date(Date.parse(today) + offset * 86400000).toISOString().slice(0, 10);
const time = offset => new Date(Date.now() + offset * 86400000 - 3600000).toISOString();
const ended = { status: '승인', vpStatus: '승인', presStatus: '승인' };
const fixture = {
    complaints: [{ date: today, title: '진행 중 민원', status: '처리중' }, { date: today, title: '당일 완료 민원', status: '완료' },
        { date: day(-1), title: '어제 접수', status: '완료' },
        { date: day(-2), title: '상태 칸 없는 옛 민원' },   // QA 12-01 §5 — 앱은 미해결로 본다
        ...Array.from({ length: 220 }, () => ({ date: day(-1), status: '처리중' }))],
    legalCheckups: [...Array.from({ length: 50 }, (_, i) => ({ date: day(-60 + i), completed: true })),
        { date: today, name: '오늘 점검' }, { date: day(8), completed: false }],
    workLogs: [{ date: today, content: '예시 일지' }],
    approvals: [...Array.from({ length: 100 }, () => ({ ...ended, timestamp: time(-1) })),
        { status: '대기', vpStatus: '승인', presStatus: '대기', timestamp: time(-3) },
        { status: '대기', vpStatus: '승인', presStatus: '대기', timestamp: time(0) },
        { status: '임시저장' }, { vpStatus: '반려' }],
};
const ts = iso => ({ toDate: () => new Date(iso), toMillis: () => Date.parse(iso) });
const records = new Map([
    ['orgs/audit', { name: '점검 본사' }],
    ['orgs/audit/buildings/audit-site', { name: '예시 현장' }],
    ...fixture.approvals.map((row, i) => ['apartments/audit-site/approvals/' + i,
        { ...row, timestamp: row.timestamp ? ts(row.timestamp) : undefined }]),
]);
const paths = [];
const summaryPath = 'apartments/audit-site/summary/main';
function snapshot(path, fields) {
    const row = records.get(path);
    const data = row && fields ? Object.fromEntries(fields.filter(k => k in row).map(k => [k, row[k]])) : row;
    return { id: path.split('/').at(-1), exists: !!row, data: () => data, get: key => data?.[key] };
}
function col(path, fields) {
    return {
        select: (...keys) => col(path, keys),
        doc: id => ({
            path: path + '/' + id, collection: name => col(path + '/' + id + '/' + name),
            get: async () => snapshot(path + '/' + id),
        }),
        async get() {
            paths.push(path);
            const prefix = path + '/';
            const docs = [...records.keys()].filter(key => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
                .map(key => snapshot(key, fields));
            return { docs };
        },
    };
}
const db = {
    collection: name => col(name),
    runTransaction: callback => callback({
        get: ref => ref.get(),
        set: (ref, patch, opt) => records.set(ref.path, { ...(opt.merge ? records.get(ref.path) : {}), ...patch }),
    }),
};
function load(path) {
    const exports = {};
    runInNewContext(source(path), { exports, require: name => ({
        'firebase-functions/https': { onRequest: (_opts, handler) => handler },
        'firebase-functions/firestore': { onDocumentWritten: (opts, handler) => {
            assert.equal(opts.document, 'apartments/{aptId}/approvals/{docId}');
            assert.equal(opts.region, 'asia-northeast3');
            return handler;
        } },
        'firebase-functions/logger': { info() {}, error: console.error, warn() {} },
        'firebase-admin/firestore': { getFirestore: () => db, FieldValue: { serverTimestamp: () => ts(new Date().toISOString()) }, FieldPath: { documentId: () => '__name__' } },
        'firebase-admin/auth': { getAuth: () => ({ verifyIdToken: async () => ({ uid: 'hq', role: 'hq', orgId: 'audit' }) }) },
        'firebase-admin/storage': {},
        './weekly': weekly,
        './appAccess': access,
        './approvalTotals': totals,
    })[name] });
    return exports;
}
const hq = load('functions/hq.js');
const trigger = before ? null : load('functions/approvalSummary.js').refreshApprovalSummary;
async function sites() {
    const res = { set() {}, status(code) { this.code = code; return this; }, json(data) { this.body = data; return this; } };
    await hq.hqSites({ method: 'POST', headers: { authorization: 'Bearer mock-hq' } }, res);
    assert.equal(res.code, undefined);
    return res.body;
}
let fails = 0;
function check(name, actual, expected) {
    const ok = actual === expected;
    if (!ok) fails++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${actual}${ok ? '' : ' (기대 ' + expected + ')'}`);
}

const browser = await chromium.launch({ channel: 'msedge' });
let app;
try {
    const mutation = before && ['summary.js', readFileSync(new URL('../public/js/features/summary.js', import.meta.url), 'utf8'), source('public/js/features/summary.js')];
    app = await openFakeApp(browser, mutation || null);
    assert.ok(app.hit());
    const { page } = app;
    const summary = await page.evaluate(async fixture => {
        const { db, setAptId } = await import('/js/api/firebase.js');
        const { refreshSiteSummary } = await import('/js/features/summary.js');
        const original = db.collection;
        setAptId('audit-site');
        const rows = Object.fromEntries(Object.entries(fixture).map(([key, list]) => [key, list.map(r => r.timestamp
            ? { ...r, timestamp: { toDate: () => new Date(r.timestamp) } } : r)]));
        const value = (r, field) => r[field]?.toDate?.().getTime() ?? r[field];
        const snapshot = (source, filters = [], order = null, limit = Infinity) => ({
            where: (key, op, expected) => snapshot(source, [...filters, [key, op, expected]], order, limit),
            orderBy: (key, direction) => snapshot(source, filters, [key, direction], limit),
            limit: n => snapshot(source, filters, order, n),
            get: async () => {
                let selected = source.filter(r => filters.every(([key, op, expected]) =>
                    key in r && (op === '!=' ? r[key] !== expected : op === '<=' ? r[key] <= expected : r[key] === expected)));
                if (order) {
                    const [key, dir] = order;
                    selected = selected.filter(r => key in r).sort((a, b) =>
                        (dir === 'desc' ? -1 : 1) * (value(a, key) < value(b, key) ? -1 : value(a, key) > value(b, key) ? 1 : 0));
                }
                const docs = selected.slice(0, limit).map(r => ({ get: key => r[key], data: () => r }));
                return { docs, size: docs.length, forEach: callback => docs.forEach(callback) };
            },
        });
        let data;
        db.collection = name => name !== 'apartments' ? original(name) : {
            doc: () => ({ collection: key => key === 'summary' ? { doc: () => ({ set: async next => { data = next; } }) }
                : key in rows ? snapshot(rows[key]) : original(name).doc('audit-site').collection(key) }),
        };
        await refreshSiteSummary();
        return data;
    }, fixture);
    assert.ok(summary);
    records.set(summaryPath, { ...summary, updatedAt: ts(new Date().toISOString()) });
    await page.exposeFunction('__loadHqSites', sites);
    await page.evaluate(async () => {
        const { state } = await import('/js/store.js');
        const original = window.fetch;
        window.fetch = async (url, opt) => String(url).endsWith('/hqSites')
            ? new Response(JSON.stringify(await window.__loadHqSites()), { headers: { 'content-type': 'application/json' } }) : original(url, opt);
        Object.assign(state, { hqDemo: false, currentUserRole: 'hq' });
        document.getElementById('mainDashboard').style.display = 'none';
        document.getElementById('hqScreen').style.display = 'flex';
        await (await import('/js/features/hq.js')).onHqEnter();
    });
    const cell = label => page.locator(`#hqView .hqm-site-table tbody [data-label="${label}"]`);
    const nav = tab => page.locator(`#hqView nav [data-hqtab="${tab}"]`).click();
    await page.locator('#hqView .hqm-site-table tbody tr').waitFor();
    check('지난 완료 점검 50건 뒤 오늘 미완료 점검이 종합 현황에 표시', (await cell('확인 사항').innerText()).includes('법정점검 임박 1건'), true);
    check('최근 100건 밖 대기까지 종합 현황에 포함', (await cell('대기 결재').innerText()).trim(), '2건');
    await nav('complaint');
    check('오늘 완료 민원 포함 오늘 접수 2건', (await cell('오늘 접수').innerText()).trim(), '2건');
    check('미해결은 220건을 넘겨도 모두 포함 · 상태 칸 없는 옛 민원 포함 · 완료는 제외', (await cell('미해결 민원').innerText()).trim(), '222건');
    await nav('approval');
    check('결재 현황에 오래된 대기까지 2건', (await cell('대기 결재').innerText()).trim(), '2건');
    check('누락되던 결재의 최장 대기 일수', (await cell('최장 대기').innerText()).trim(), '3일');

    // 원자료에 관리단 최종 승인 반영 → 실제 서버 갱신 함수 실행 → 본사 새로고침 버튼.
    const baseSummary = records.get(summaryPath);
    baseSummary.updatedAt = ts(time(-1)); // 결재 반영 때 현장 일지·민원 집계를 오늘자로 바꾸지 않는다.
    for (const id of [100, 101]) {
        const path = 'apartments/audit-site/approvals/' + id;
        const old = records.get(path);
        const approved = { ...old, ...ended };
        records.set(path, approved);
        if (trigger) await trigger({ params: { aptId: 'audit-site' }, data: { before: { data: () => old }, after: { data: () => approved } } });
    }
    if (trigger) {
        check('결재 집계 갱신이 민원 집계를 보존', records.get(summaryPath).todayComplaints, 2);
        check('결재 갱신으로 현장 다른 집계 날짜가 바뀌지 않음',
            records.get(summaryPath).updatedAt.toMillis(), baseSummary.updatedAt.toMillis());
    }
    paths.length = 0;
    await page.getByRole('button', { name: '새로고침', exact: true }).click();
    // 12-02(QA 12-01 §5): 새로고침은 보던 메뉴를 지킨다 — 예전엔 종합 현황으로 돌아갔다. 결재 현황에 머문 뒤 종합 현황으로 직접 간다
    await page.locator('#hqView nav [data-hqtab="approval"][aria-current="page"]').waitFor();
    check('새로고침 후에도 보던 메뉴(결재 현황) 유지', await page.locator('#hqView nav [aria-current="page"]').getAttribute('data-hqtab'), 'approval');
    await nav('overview');
    await page.locator('#hqView .hqm-comparison .hqm-site-table tbody tr').waitFor();
    check('소장 재접속 없이 본사 새로고침 후 대기 0건', (await cell('대기 결재').innerText()).trim(), '0건');
    await nav('approval');
    check('현장 요약이 전날이어도 결재 현황에 갱신된 0건 표시', (await cell('대기 결재').innerText()).trim(), '0건');
    if (trigger) check('결재 집계 갱신 후 본사 목록은 원자료 재조회 없이 요약 사용', paths.some(path => path.endsWith('/approvals')), false);
    assert.deepEqual(app.errs, []);
} finally {
    await app?.close();
    await browser.close();
}
process.exitCode = fails ? 1 : 0;
