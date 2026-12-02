// 본사 메뉴별 현장 표 검사 (2026-10-08) — node scripts/check-hq-menus.mjs
//   --mutation-stale : 오래된 집계의 0 을 '확인 필요' 대신 '0건'으로 단정하는 사본 → 빨개져야 한다(exit 1)
//   --mutation-menu  : 메뉴에서 예전처럼 같은 비교표를 그리는 사본 → 빨개져야 한다(exit 1)
// 실제 features/hq.js 를 Firebase 없이 돌린다(check-hq-view 와 같은 방식). 지키는 것:
//   ① 민원·업무일지·결재 현황은 각자 칸·기본 정렬·거르기가 다르다 — 종합 현황 비교표와 같지 않다
//   ② ★오늘 갱신되지 않은 집계의 0 은 '확인 필요'(0건 단정 금지) · 집계 없는 현장은 '집계 없음' · 정렬은 '있음 → 모름 → 확실한 0'
//   ③ 표에서 누르면 그 현장의 같은 메뉴로 · 민원/결재는 미해결/대기만 거른 채로 연다
//   ④ 메뉴에서 바꾼 정렬은 종합 현황 정렬을 덮지 않는다
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { classifySummary, isLogDay } from '../public/js/features/hqJudge.js';
import { approvalStatus } from '../public/js/features/approvalStatus.js';
import { demoSites, demoSiteData, DEMO_ORG, todayISO } from '../public/js/features/hq-demo.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const events = {};
const root = { innerHTML: '', dataset: {}, addEventListener: (type, fn) => { events[type] = fn; } };
const drawer = { innerHTML: '', addEventListener() {}, showModal() {}, close() {} };
const state = {};
const ctx = { state, classifySummary, isLogDay, approvalStatus, demoSites, demoSiteData, DEMO_ORG, demoToday: todayISO, console,
    document: { getElementById: (id) => (id === 'hqView' ? root : drawer) },
    fetchHqSites: async () => ({}), fetchHqSiteData: async () => ({ logs: [], complaints: [], approvals: [], paging: {} }), fetchHqFile: async () => { throw new Error('no'); } };
runInNewContext(read('../public/js/utils/dom.js').split('const TAB_LABELS')[0].replace(/^import .*$/gm, ''), ctx);
let source = read('../public/js/features/hq.js').replace(/^import .*;\r?$/gm, '').replace(/^export /gm, '');
if (process.argv.includes('--mutation-stale')) source = source.replace("    if (n === 0 && !fresh(s)) return { text: '확인 필요', rank: 1, n: 0 };", '');
if (process.argv.includes('--mutation-menu')) source = source.replace("view === 'overview' ? overview() : menuTable()}", "view === 'overview' ? overview() : siteTable()}");
if (process.argv.includes('--mutation-weekend')) {
    const changed = source.replace('!isLogDay(state.hqToday)', 'false');
    assert.notEqual(changed, source, 'weekend mutation must hit the log-label guard'); source = changed;
}
runInNewContext(source, ctx);

const T = '2026-10-08', FRESH = '2026-10-08T01:00:00Z', OLD = '2026-10-05T01:00:00Z';
state.hqToday = T; state.hqOrg = { name: '본사' }; state.hqBusy = false; state.hqError = '';
state.hqSites = [
    { aptId: 'a', name: '가동', hasSummary: true, summaryUpdatedAt: FRESH, openComplaints: 3, staleComplaints: 2, todayComplaints: 1, lastLogDate: T, todayLogLines: 2, approvalPending: 1, approvalMaxWaitDays: 5 },
    { aptId: 'b', name: '나동', hasSummary: true, summaryUpdatedAt: FRESH, openComplaints: 1, staleComplaints: 0, todayComplaints: 0, lastLogDate: '2026-10-07', todayLogLines: 0, approvalPending: 3, approvalMaxWaitDays: 2 },
    { aptId: 'c', name: '다동', hasSummary: true, summaryUpdatedAt: OLD, openComplaints: 0, staleComplaints: 0, todayComplaints: 0, lastLogDate: '2026-10-05', todayLogLines: 0, approvalPending: 0, approvalMaxWaitDays: 0 },
    { aptId: 'd', name: '라동', hasSummary: false },
    { aptId: 'e', name: '마동', hasSummary: true, summaryUpdatedAt: FRESH, openComplaints: 0, staleComplaints: 0, todayComplaints: 0, lastLogDate: T, todayLogLines: 1, approvalPending: 0, approvalMaxWaitDays: 0 },
];
const markup = () => String(root.innerHTML);
const nav = (tab) => ctx.hqNavigate({ dataset: { hqtab: tab } });
const filter = (value) => ctx.hqControl({ dataset: { field: 'siteFilter', value } });
// 메뉴 표의 행 = [aptId, 칸 글자들...]
const rows = () => [...markup().matchAll(/<tr><td><button[^>]*data-apt-id="([^"]+)"[^>]*>[^<]*<\/button>[\s\S]*?<\/tr>/g)]
    .map((m) => [m[1], ...[...m[0].matchAll(/<td class="hqm-number"[^>]*><button[^>]*>([^<]*)<\/button>/g)].map((x) => x[1])]);
const ids = () => rows().map((r) => r[0]).join('');

// ① 민원
ctx.renderHq(); nav('complaint');
assert.ok(markup().includes('현장별 민원') && markup().includes('hqm-menu-table') && markup().includes('장기 미해결'), '민원 메뉴는 자기 표');
assert.equal(ids(), 'acdbe', "민원 기본 정렬 = 장기 미해결 있음 → 모름(다·라) → 확실한 0(미해결 순: 나 → 마)");
const byId = Object.fromEntries(rows().map((r) => [r[0], r.slice(1)]));
assert.deepEqual(byId.a, ['3건', '2건', '1건']);
assert.deepEqual(byId.c, ['확인 필요', '확인 필요', '확인 필요'], '★오래된 집계의 0 은 확인 필요');
assert.deepEqual(byId.d, ['집계 없음', '집계 없음', '집계 없음']);
assert.deepEqual(byId.e, ['0건', '0건', '0건'], '오늘 집계의 0 은 0건');
assert.ok(markup().includes('10.05 집계') || markup().includes('2026.10.05 집계'), '오래된 집계는 기준일을 단다');
filter('unknown'); assert.equal(ids(), 'cd', "거르기 '확인 필요'");
filter('stale'); assert.equal(ids(), 'a', "거르기 '장기 미해결 있음'");
filter('all');
assert.match(markup(), /data-apt-id="a" data-hqtab="complaint" data-status="pending"/, '③ 민원 표 → 그 현장 민원, 미해결만');

// ① 업무일지
nav('log');
assert.ok(markup().includes('현장별 업무일지') && markup().includes('최근 기록') && !markup().includes('장기 미해결'), '업무일지 메뉴는 자기 표');
assert.equal(ids(), 'bcdae', '업무일지 기본 정렬 = 미작성 → 확인 필요 → 집계 없음 → 작성됨');
const logRows = Object.fromEntries(rows().map((r) => [r[0], r.slice(1)]));
assert.equal(logRows.b[0], '미작성'); assert.equal(logRows.c[0], '확인 필요', "★오늘 집계가 아니면 '미작성'으로 단정하지 않는다"); assert.equal(logRows.a[0], '작성됨');
filter('missing'); assert.equal(ids(), 'b'); filter('all');
assert.match(markup(), /data-apt-id="b" data-hqtab="log" data-status=""/, '③ 업무일지 표 → 그 현장 업무일지');

// ① 결재 현황
nav('approval');
assert.ok(markup().includes('현장별 결재 현황') && markup().includes('최장 대기'), '결재 메뉴는 자기 표');
assert.equal(ids(), 'abcde', '결재 기본 정렬 = 오래 기다린 순 → 모름 → 확실한 0');
const apRows = Object.fromEntries(rows().map((r) => [r[0], r.slice(1)]));
assert.deepEqual(apRows.a, ['1건', '5일']); assert.deepEqual(apRows.c, ['확인 필요', '확인 필요']); assert.deepEqual(apRows.e, ['0건', '-']);
filter('pending'); assert.equal(ids(), 'ab'); filter('all');

// ④ 메뉴 정렬은 종합 현황 정렬을 덮지 않는다
events.change({ target: { dataset: { hqField: 'sort' }, value: 'name' } });
assert.equal(ids(), 'abcde'.split('').sort((x, y) => ({ a: '가동', b: '나동', c: '다동', d: '라동', e: '마동' }[x]).localeCompare({ a: '가동', b: '나동', c: '다동', d: '라동', e: '마동' }[y], 'ko')).join(''), '현장명순');
nav('overview');
assert.ok(markup().includes('<option value="priority" selected>') && markup().includes('hqm-site-table') && !markup().includes('hqm-menu-table'), '④ 종합 현황은 그대로(확인 사항순 · 비교표)');

// ③ 누르면 그 탭 + 거르기
await ctx.openHqSite({ dataset: { aptId: 'b', hqtab: 'approval', status: 'pending' } });
assert.equal(state.hqTab, 'approval');
assert.match(markup(), /data-field="status" data-value="pending" aria-pressed="true"/, '③ 결재 대기만 걸러진 채로 연다');
ctx.closeHqSite();
assert.ok(markup().includes('현장별 결재 현황'), '현장 목록으로 돌아오면 그 메뉴의 표');

// Explicit API dates isolate weekday policy from the real clock.
for (const day of ['2026-10-10', '2026-10-11']) {
    state.hqToday = day;
    state.hqSites = [
        { aptId: 'a', name: '가동', hasSummary: true, summaryUpdatedAt: day + 'T01:00:00Z', lastLogDate: '2026-10-09', todayLogLines: 0 },
        { aptId: 'b', name: '나동', hasSummary: true, summaryUpdatedAt: OLD, lastLogDate: '2026-10-09' },
        { aptId: 'c', name: '다동', hasSummary: false },
        { aptId: 'd', name: '라동', hasSummary: true, summaryUpdatedAt: day + 'T01:00:00Z', lastLogDate: day, todayLogLines: 1 },
    ];
    nav('log');
    const weekendRows = Object.fromEntries(rows().map(r => [r[0], r.slice(1)]));
    // 나동(오래된 집계)도 주말엔 '작성 대상 아님' — 실서버 summary 는 소장이 앱을 쓸 때만 갱신돼 주말엔 대부분 오래됐다
    assert.equal(weekendRows.a[0], '작성 대상 아님'); assert.equal(weekendRows.b[0], '작성 대상 아님', 'stale summary on a weekend is still exempt');
    assert.equal(weekendRows.c[0], '집계 없음'); assert.equal(weekendRows.d[0], '작성됨');
    assert.equal(ids(), 'cabd', 'weekend sorting preserves unknown summaries before exempt/written');
    filter('missing'); assert.equal(ids(), '', 'weekend missing filter is empty'); filter('all');
    nav('overview');
    assert.match(markup(), /오늘 일지 미작성<\/span><strong>0<small>곳/);
    assert.match(markup(), /토·일은 작성 대상 아님/);
    assert(!markup().includes('미작성 1곳'), 'progress must share weekend policy');
    // 0곳은 아예 안 쓴다(2026-10-13) — 그래서 '확인 필요 N곳' 꼴이 하나도 없어야 한다
    assert(!/확인 필요 \d+곳|\d+곳 확인 필요/.test(markup()), 'weekend stale summaries must not be counted as 확인 필요');
    assert.equal(runInNewContext('judge(state.hqSites[0]).level', ctx), '정상', 'Friday record must not create a weekend priority alert');
}
state.hqToday = '2026-10-12';
state.hqSites[0].summaryUpdatedAt = '2026-10-12T01:00:00Z';
nav('log');
assert.equal(Object.fromEntries(rows().map(r => [r[0], r[1]])).b, '확인 필요', 'Monday stale summary is 확인 필요 again (weekday rule unchanged)');
filter('missing'); assert.equal(ids(), 'a', 'Monday missing filter resumes'); filter('all');
assert.equal(runInNewContext('judge(state.hqSites[0]).level', ctx), '정상', 'Friday to Monday is below log warning threshold');

console.log('check-hq-menus OK — menu semantics, stale summaries, weekend exemption/filter/sort/metrics/progress, Monday resumption');
