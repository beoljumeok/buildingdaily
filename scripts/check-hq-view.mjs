// node scripts/check-hq-view.mjs -- execute real HQ rendering and async paths without Firebase.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { classifySummary, isLogDay } from '../public/js/features/hqJudge.js';
import { approvalStatus } from '../public/js/features/approvalStatus.js';
import { demoSites, demoSiteData, DEMO_ORG, todayISO } from '../public/js/features/hq-demo.js';
import { numToKorean, joinSoftBreaks } from '../public/js/utils/text.js';
import { formatNumber } from '../public/js/utils/date.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const events = {};
const root = { innerHTML: '', dataset: {}, addEventListener: (type, fn) => { events[type] = fn; } };
const drawer = { innerHTML: '', addEventListener() {}, querySelector() { return null; }, showModal() { this.open = true; }, close() { this.open = false; } };
const state = {};
let fetchSite = async () => demoSiteData('demo-0');
const ctx = { state, classifySummary, isLogDay, approvalStatus, demoSites, demoSiteData, DEMO_ORG, demoToday: todayISO, console, numToKorean, joinSoftBreaks, formatNumber,
    document: { getElementById: id => id === 'hqView' ? root : drawer },
    fetchHqSites: async () => { throw new Error('test error'); }, fetchHqSiteData: (...args) => fetchSite(...args) };
runInNewContext(read('../public/js/utils/dom.js').split('const TAB_LABELS')[0].replace(/^import .*$/gm, ''), ctx);
// 실제 공유 생성기를 실행한다. 프레임 내부 DOM·키보드·맞춤은 check-hq-demo-documents의 브라우저 검사가 맡는다.
for (const [file, begin, end] of [['docs.js', 'export function buildOfficialDocHtml', 'async function uploadDocImages'], ['expenses.js', 'export function buildExpenseDocHtml', 'async function updateApprovedExp']]) {
    const s = read('../public/js/features/' + file);
    assert.ok(s.indexOf(begin) >= 0 && s.indexOf(end) > s.indexOf(begin), '양식 함수 범위');
    runInNewContext(s.slice(s.indexOf(begin), s.indexOf(end)).replace(/^export /gm, ''), ctx);
}
let source = read('../public/js/features/hq.js').replace(/^import .*;\r?$/gm, '').replace(/^export /gm, '');
if (process.argv.includes('--mutation-race')) source = source.replaceAll('if (ticket !== request) return;', '');
if (process.argv.includes('--mutation-priority')) {
    const mutated = source.replace(/const flagged = sites\.filter[\s\S]*?\.slice\(0, 5\);/, "const flagged = filteredSites().filter(s => judge(s).level !== '정상'), attention = flagged.slice(0, 5);");
    assert.notEqual(mutated, source, '머테이션 문장이 낡았다');
    source = mutated;
}
runInNewContext(source, ctx);
const markup = () => String(root.innerHTML);
const action = (field, value) => ctx.hqControl({ dataset: { field, value } });
const nav = tab => ctx.hqNavigate({ dataset: { hqtab: tab } });
const makeSites = n => Array.from({ length: n }, (_, i) => ({ aptId: 'site-' + i, name: 'Site ' + String(i).padStart(2, '0'),
    hasSummary: i !== 2, lastLogDate: '2026-10-06', summaryUpdatedAt: i === 1 ? null : '2026-10-07T01:00:00Z',
    openComplaints: 0, todayLogLines: 0, approvalPending: 0 }));
state.hqToday = '2026-10-07'; state.hqOrg = { name: '<script>test</script>' };
state.hqSites = makeSites(50); ctx.renderHq();
assert.equal((markup().match(/<tr>/g) || []).length, 11, 'only ten sites per page');
assert.ok(markup().includes('1–10 / 50곳'));
action('page', '1'); assert.ok(markup().includes('11–20 / 50곳'));
action('page', '3'); assert.ok(markup().includes('41–50 / 50곳'));
assert.ok(!markup().includes('<script>test') && markup().includes('&lt;script&gt;test'));
state.hqSites = makeSites(3); action('page', '-99');
assert.ok(markup().includes('hqm-site-table'), 'three sites also default to a table');
assert.ok(markup().includes('집계 없음') && markup().includes('확인 필요') && markup().includes('미작성'));
assert.equal(runInNewContext('logLabel({hasSummary:true,lastLogDate:"2026-10-08",todayLogLines:2,summaryUpdatedAt:"2026-10-07T01:00:00Z"})', ctx), '작성됨', 'future-dated latest log must not hide a written today log');
events.input({ target: { dataset: { hqField: 'query' }, value: 'Site 00' }, isComposing: true });
assert.ok(markup().includes('1–3 / 3곳'), 'IME composition must not rebuild the input');
events.compositionend({ target: { dataset: { hqField: 'query' }, value: 'Site 00' } });
assert.ok(markup().includes('1–1 / 1곳') && markup().includes('hqm-site-table'), 'filter does not change layout');
action('layout', 'list'); assert.ok(markup().includes('hqm-site-block'));
action('layout', 'table');
state.hqSites = makeSites(6).map((s, i) => ({ ...s, hasSummary: true, lastLogDate: state.hqToday,
    openComplaints: 1, staleComplaints: i === 5 ? 1 : 0 }));
events.input({ target: { dataset: { hqField: 'query' }, value: '' } });
events.change({ target: { dataset: { hqField: 'sort' }, value: 'name' } });
assert.ok(markup().split('<section class="hqm-priority">')[1].split('</section>')[0].includes('Site 05'), 'urgent site must stay in the top five even when comparison table sorts by name');

state.hqDemo = true; await ctx.onHqEnter();
await ctx.openHqSite({ dataset: { aptId: 'demo-0' } });
assert.ok(markup().includes('hqm-record-table') && markup().includes('불러온 업무일지'));
ctx.openHqRecord({ dataset: { id: state.hqCurrent.logs[0].id } });
assert.ok(String(drawer.innerHTML).includes(state.hqCurrent.logs[0].content));
ctx.closeHqRecord(); assert.equal(drawer.open, false);
nav('complaint'); assert.ok(markup().includes('불러온 민원'));
action('status', 'done'); assert.ok(!ctx.filteredRecords().some(r => r.status !== '완료'));
nav('approval'); ctx.openHqRecord({ dataset: { id: state.hqCurrent.approvals[0].id } });
assert.ok(String(drawer.innerHTML).includes('hqm-document-frame') && String(drawer.innerHTML).includes('￦1,320,000') && String(drawer.innerHTML).includes('현재 결재 상태'));
assert.ok(!String(drawer.innerHTML).includes('data-action="updateApprovalStatus"'));
state.hqCurrent.approvals[0].body.purpose = '<img src=x onerror=alert(1)>';
ctx.openHqRecord({ dataset: { id: state.hqCurrent.approvals[0].id } });
assert.ok(!String(drawer.innerHTML).includes('<img src=x'));
events.change({ target: { dataset: { hqField: 'period' }, value: '1' } });
assert.ok(markup().includes('불러온 범위에서 조건에 맞는 기록이 없습니다.'));

state.hqDemo = false; state.hqSites = makeSites(3);
let resolveA, resolveB;
fetchSite = aptId => new Promise(resolve => { if (aptId === 'site-0') resolveA = resolve; else resolveB = resolve; });
const a = ctx.openHqSite({ dataset: { aptId: 'site-0' } });
const b = ctx.openHqSite({ dataset: { aptId: 'site-1' } });
resolveB({ logs: [{ id: 'b', date: '2026-10-07', content: 'B' }], complaints: [], approvals: [], paging: {} }); await b;
resolveA({ logs: [{ id: 'a', date: '2026-10-07', content: 'A' }] }); await a;
assert.equal(state.hqCurrent.aptId, 'site-1'); assert.equal(state.hqCurrent.logs[0].content, 'B', 'late site response cannot overwrite new site');
nav('log'); state.hqCurrent.paging.logs = { hasMore: true, cursor: 'b' };
fetchSite = async (_id, opts) => { assert.equal(opts.cursor, 'b'); return { logs: [{ id: 'b', content: 'B' }, { id: 'c', content: 'C' }], paging: { logs: { hasMore: false } } }; };
await ctx.hqMore(); assert.equal(state.hqCurrent.logs.length, 2, 'page overlap is deduplicated');
state.hqCurrent.loadedAt = '09:00';
ctx.closeHqSite();
await ctx.openHqSite({ dataset: { aptId: 'site-1' } });
assert.equal(state.hqCurrent.loadedAt, '09:00', 'cached records keep their actual query time');
ctx.closeHqSite();
events.change({ target: { dataset: { hqField: 'sort' }, value: 'name' } });
await ctx.openHqSite({ dataset: { aptId: 'site-1' } });
events.change({ target: { dataset: { hqField: 'sort' }, value: 'oldest' } });
ctx.closeHqSite();
assert.ok(markup().includes('<option value="name" selected>'), 'record sorting must not overwrite the site sort setting');
await ctx.openHqSite({ dataset: { aptId: 'site-1' } });
nav('log');
state.hqCurrent.paging.logs = { hasMore: true, cursor: 'c' };
let resolveMore;
fetchSite = () => new Promise(resolve => { resolveMore = resolve; });
const more = ctx.hqMore();
ctx.closeHqSite();
await ctx.openHqSite({ dataset: { aptId: 'site-1' } });
assert.equal(state.hqCurrent.loadingMore, false, 'returning to a cached site must not remain disabled by an abandoned load');
resolveMore({ logs: [{ id: 'late', content: 'Late' }], paging: { logs: { hasMore: false } } });
await more;
assert.ok(!state.hqCurrent.logs.some(r => r.id === 'late'), 'abandoned extra-page response cannot mutate reopened site');
// QA 12-01 §5 — 일지 '추가 기록'이 늦게 실패하는 사이 결재로 옮기면, 그 실패 안내가 결재 화면에 떴다
nav('log'); state.hqCurrent.paging.logs = { hasMore: true, cursor: 'd' };
let rejectMore; fetchSite = () => new Promise((_, reject) => { rejectMore = reject; });
const failing = ctx.hqMore(); nav('approval');
rejectMore(new Error('일지 추가 조회 실패')); await failing;
assert.ok(!markup().includes('일지 추가 조회 실패'), 'log paging error leaked into the approval screen');
nav('log'); assert.ok(markup().includes('일지 추가 조회 실패'), 'the log screen still tells the user its paging failed');
ctx.closeHqSite(); assert.equal(state.hqCurrent, null);
await ctx.onHqEnter(); assert.ok(markup().includes('test error')); assert.equal(state.hqBusy, false);
assert.equal(state.hqSites.length, 0, 'new session clears previous tenant inventory even when loading fails');
let resolveSites;
ctx.fetchHqSites = () => new Promise(resolve => { resolveSites = resolve; });
const entering = ctx.onHqEnter(); nav('overview');
resolveSites({ org: { name: 'New org' }, sites: makeSites(3), today: '2026-10-07' }); await entering;
assert.equal(state.hqBusy, false, 'navigation during initial load must not strand the loading screen');
assert.equal(state.hqSites.length, 3);
// QA 12-01 §5 — 새로고침은 자료만 다시 받는다: 전체 메뉴에선 보던 메뉴·검색어, 현장 화면에선 상태·기간·검색어가 남는다
ctx.fetchHqSites = async () => ({ org: { name: 'Org' }, sites: makeSites(3), today: '2026-10-07' });
await ctx.onHqEnter(); nav('complaint');
events.input({ target: { dataset: { hqField: 'query' }, value: 'Site 01' } });
await ctx.onHqEnter({ dataset: { reload: '1' } });
assert.equal(ctx.currentHqMenu(), 'complaint', 'refresh must keep the menu');
assert.ok(markup().includes('value="Site 01"'), 'refresh must keep the search term');
fetchSite = async () => ({ logs: [], complaints: [{ id: 'c1', date: '2026-10-07', status: '완료', content: 'done' }, { id: 'c2', date: '2026-10-07', status: '처리중', content: 'open' }], approvals: [], paging: {} });
await ctx.openHqSite({ dataset: { aptId: 'site-1', hqtab: 'complaint', status: 'pending' } });
assert.ok(markup().includes('open') && !markup().includes('>done<'), 'pending scope shows only open complaints');
await ctx.openHqSite({ dataset: { aptId: 'site-1', reload: '1' } });
assert.ok(!markup().includes('>done<'), 'site refresh must keep the status filter');
ctx.closeHqSite();
const main = read('../public/js/main.js');
for (const name of ['hqNavigate', 'hqControl', 'hqMore', 'openHqRecord', 'closeHqRecord', 'onHqEnter']) assert.ok(main.includes(name + ':'), name + ' action registered');
console.log('check-hq-view OK: 3/50 sites, pages, IME/search, raw text, approval, scope, race, more, error');
