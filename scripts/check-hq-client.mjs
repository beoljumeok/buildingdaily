// Actual client helper against a loopback HTTP server; no Firebase or external calls.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { runInNewContext } from 'node:vm';

let mode = 'good', calls = 0;
const server = createServer((req, res) => {
    calls++;
    res.writeHead(mode === 'denied' || mode === 'html-error' ? 403 : 200, { 'Content-Type': 'application/json' });
    if (mode === 'stall') { res.write('{"sites":'); return; }
    if (mode === 'invalid' || mode === 'html-error') { res.end('<html>upstream error</html>'); return; }
    res.end(JSON.stringify(mode === 'denied' ? { error: '열람 권한이 없습니다.' } : { sites: [], today: '2026-10-08' }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const shortTimer = (fn, ms) => setTimeout(fn, ms >= 10000 ? 150 : ms);
const auth = { currentUser: { getIdToken: async () => 'local-test-only' } };
const ctx = { auth, Error, AbortController, setTimeout: shortTimer, clearTimeout,
    fetch: (_url, opts) => fetch(origin, opts) };
runInNewContext(readFileSync(new URL('../public/js/utils/date.js', import.meta.url), 'utf8').replace(/^export /gm, ''), ctx);
let source = readFileSync(new URL('../public/js/api/hq.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?$/gm, '').replace(/^export /gm, '');
if (process.argv.includes('--mutation-body')) source = source.replace('const data = await res.json();', 'const data = await res.json().catch(() => ({}));');
runInNewContext(source, ctx);
const failures = [];
async function check(name, fn) {
    try { await fn(); console.log('OK ' + name); }
    catch (e) { failures.push(name); console.error('FAIL ' + name + ': ' + e.message); }
}
try {
    await check('normal JSON response', async () => assert.equal((await ctx.callHq('hqSites')).today, '2026-10-08'));
    mode = 'denied';
    await check('server denial stays an error', () => assert.rejects(ctx.callHq('hqSites'), /열람 권한이 없습니다/));
    mode = 'invalid';
    await check('invalid successful response is not empty data', () => assert.rejects(ctx.callHq('hqSites')));
    mode = 'html-error';
    await check('HTML error uses a fixed Korean message', () => assert.rejects(ctx.callHq('hqSites'), /불러오지 못했습니다/));
    mode = 'stall';
    await check('stalled body reports timeout, not success', () => assert.rejects(ctx.callHq('hqSites'), /응답이 너무 늦습니다/));
    auth.currentUser.getIdToken = () => new Promise(() => {});
    const before = calls;
    await check('stalled token is bounded before fetch', () => assert.rejects(ctx.callHq('hqSites'), /로그인 확인이 늦습니다/));
    assert.equal(calls, before);
    auth.currentUser = null;
    await check('signed-out requests do not fetch', () => assert.rejects(ctx.callHq('hqSites'), /로그인이 필요합니다/));
    assert.equal(calls, before);
} finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
}
assert.equal(failures.length, 0, failures.join(', '));
console.log('check-hq-client OK: 7 local HTTP/auth/error cases');
