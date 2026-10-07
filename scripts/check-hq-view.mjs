// node scripts/check-hq-view.mjs -- renders the real HQ templates without network access.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { classifySummary } from '../public/js/features/hqJudge.js';
import { demoSites, demoSiteData, DEMO_ORG, todayISO } from '../public/js/features/hq-demo.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const root = { innerHTML: '' };
const state = {};
const ctx = { state, classifySummary, demoSites, demoSiteData, DEMO_ORG, demoToday: todayISO,
    dateKo: s => s, console, document: { getElementById: () => root },
    fetchHqSites: async () => { throw new Error('test error'); }, fetchHqSiteData: async () => {} };
// Reuse the actual escaping helpers, not a permissive test substitute.
runInNewContext(read('../public/js/utils/dom.js').split('const TAB_LABELS')[0], ctx);
runInNewContext(read('../public/js/features/hq.js').replace(/^import .*;\r?$/gm, '').replace(/^export /gm, ''), ctx);
const markup = () => String(root.innerHTML);
state.hqToday = '2026-10-07';
state.hqOrg = { name: '<script>test</script>' };
state.hqSites = Array.from({ length: 60 }, (_, i) => ({ aptId: 'site-' + i,
    name: i === 59 ? '<img src=x onerror=alert(1)>' : 'Site ' + i,
    hasSummary: i !== 58, lastLogDate: state.hqToday, todayLogLines: 0,
    staleComplaints: i < 6 ? 1 : 0, openComplaints: i < 6 ? 1 : 0 }));
ctx.renderHq();
let rendered = markup();
const table = rendered.slice(rendered.indexOf('<tbody>'), rendered.indexOf('</tbody>'));
assert.equal((table.match(/class="hq-site-link"/g) || []).length, 60, 'all sites must be reachable, including inactive normal sites');
assert.equal((rendered.match(/class="hq-card"/g) || []).length, 5, 'attention still capped at five');
assert.ok(rendered.includes('<dd>6<span>'), 'danger count includes all six, not just the visible five');
assert.ok(table.indexOf('site-0') < table.indexOf('site-6'), 'danger sites sorted first');
assert.ok(table.includes('site-58') && table.includes('—'), 'missing summaries must not look like a verified zero');
assert.ok(!rendered.includes('<script>test') && !rendered.includes('<img src=x'), 'tenant strings must be escaped');
assert.ok(rendered.includes('&lt;script&gt;test') && rendered.includes('&lt;img src=x'), 'escaped strings remain visible');

state.hqDemo = true;
await ctx.onHqEnter();
const site = state.hqSites[0];
await ctx.openHqSite({ dataset: { aptId: site.aptId } });
assert.ok(markup().includes('aria-pressed="true"') && markup().includes('hq-logtext'), 'log detail loads');
assert.ok(markup().includes('aria-pressed="false" data-action="setHqTab" data-hqtab="complaint"'), 'inactive tabs need an explicit false, not an empty attribute');
ctx.setHqTab({ dataset: { hqtab: 'complaint' } });
assert.equal(state.hqTab, 'complaint');
assert.ok(markup().includes('class="hq-tab on" aria-pressed="true" data-action="setHqTab" data-hqtab="complaint"'));
assert.ok(markup().includes('aria-pressed="false" data-action="setHqTab" data-hqtab="log"'));
ctx.closeHqSite();
assert.equal(state.hqCurrent, null);
assert.ok(markup().includes('hq-site-table'), 'back returns to full list');
state.hqSites = [];
ctx.renderHq();
assert.ok(markup().includes('연결된 현장이 없습니다'));
state.hqDemo = false;
await ctx.onHqEnter();
assert.ok(markup().includes('test error'), 'load errors stay visible');
assert.equal(state.hqBusy, false);
console.log('check-hq-view OK: 60 sites, priority, escaping, demo detail, tabs/back, empty/error');
