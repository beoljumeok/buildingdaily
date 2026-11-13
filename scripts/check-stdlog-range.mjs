// node scripts/check-stdlog-range.mjs [--mutation read|nostop|skipfail]
// 여러 날 묶어 인쇄의 AI 0회·쪽 보존·조회 실패 중단을 잰다 — 실제 stdlog.js 소스를 메모리 DOM·가짜 Firestore 위에서 돌린다.
//   ① 날짜별 저장값을 읽으며 AI를 한 번도 호출하지 않는다
//   ② 쪽 순서·기록 없는 날 꼬리말·날짜별 내용은 그대로다
//   ③ 하루라도 못 읽으면 불완전한 인쇄를 멈추고 그 날짜를 알린다
//   ④ 인쇄 창을 닫으면 나머지 날짜를 처리하지 않는다
// ★가짜 Firestore 는 where 의 ==·>=·<= 를 실제로 거른다(운영 가이드 §8-4 — 조건을 무시하는 가짜는 결함을 가린다).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadInspection } from './lib/today-app.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const mutation = process.argv.includes('--mutation') ? process.argv[process.argv.indexOf('--mutation') + 1] : null;
const read = p => readFileSync(repo + 'public/' + p, 'utf8');
const DELAY = 120;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// §8-11 — 날짜를 박지 않는다. 정오 기준 상대값.
const _noon = new Date(); _noon.setHours(12, 0, 0, 0);
const day = n => new Date(_noon.getTime() - n * 864e5).toLocaleDateString('sv-SE');
const TODAY = day(0);

function load(logs, hooks) {
    let src = read('js/features/stdlog.js').replace(/^import .*;\r?$/gm, '').replace(/^export /gm, '');
    const normalizerImport = "const { normalizeInspection } = await import('./today.js');";
    assert(src.includes(normalizerImport));
    src = src.replace(normalizerImport, ''); // 모듈 로드만 대체하고 실제 정규화 함수를 아래에 주입한다.
    const swap = (from, to) => { assert(src.includes(from), `머테이션 대상 없음: ${from}`); src = src.replace(from, to); };
    if (mutation === 'read') swap('const meaning = readLogMeaning(logDoc);', "const meaning = await analyzeMeaning(logDoc?.content || '');");
    if (mutation === 'nostop') swap('if (w.closed) break;', 'if (false) break;');
    if (mutation === 'skipfail') swap('if (state.stdlogLoadFailed) { failed = day; break; }', 'if (false) { failed = day; break; }');

    const m = { calls: [], active: 0, maxActive: 0, rangeQueries: 0, loading: 0, alert: null, win: null };
    const els = new Map();
    const get = id => { if (!els.has(id)) els.set(id, { id, value: '', textContent: '', innerHTML: '', style: {}, dataset: {}, placeholder: '' }); return els.get(id); };
    const query = (name, filters = []) => ({
        where: (f, op, v) => query(name, [...filters, [f, op, v]]),
        limit() { return this; },
        async get() {
            if (name !== 'workLogs') return { empty: true, docs: [] };
            if (filters.some(([, op]) => op !== '==')) { m.rangeQueries++; if (hooks.failRange) throw new Error('range fail'); }
            if (filters.some(([f,op,v]) => f === 'date' && op === '==' && v === hooks.failDay)) throw Error('day fail');
            const ok = d => filters.every(([f, op, v]) => op === '==' ? d[f] === v : op === '>=' ? d[f] >= v : op === '<=' ? d[f] <= v : false);
            const docs = logs.filter(ok).map(d => ({ data: () => d, ref: {} }));
            return { empty: !docs.length, docs };
        },
        doc: () => ({ get: async () => ({ exists: false }) }),
    });
    const ctx = {
        console, setTimeout, clearTimeout, Promise, Date, Math, Number, JSON, Map, Set,
        state: { complaintsData: [], todaySafety: [], stdlogDate: TODAY },
        aptCol: name => query(name), auth: { currentUser: null },
        uiAlert: msg => { m.alert = msg; }, uiConfirm() {}, uiToast() {},
        showLoading: () => { m.loading++; hooks.onLoading?.(m); }, hideLoading() {},
        getTodayStr: () => TODAY, fetchWithTimeout() { throw new Error('unused'); },
        autoDirectives: () => [], meaningInspections: () => [], readLogMeaning: () => null,
        normalizeInspection: loadInspection().normalizeInspection,
        analyzeMeaning: async content => {
            const lines = String(content || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
            if (!lines.length) return { lines: [] };
            m.calls.push(content); m.active++; m.maxActive = Math.max(m.maxActive, m.active);
            await sleep(DELAY);
            m.active--;
            if (content.includes('FAIL')) throw new Error('ai fail');
            return { lines: lines.map(() => ({ processing: { failedScopes: [] } })) };
        },
        location: { origin: '' },
        window: { open: () => { const w = { closed: false, written: '', document: { open() { w.written = ''; }, write(s) { w.written += s; }, close() {}, getElementById: () => null }, close() { w.closed = true; }, focus() {}, print() { w.printed = true; } }; m.win = w; return w; } },
        document: {
            getElementById: get,
            querySelector: () => ({
                querySelectorAll: () => [],
                cloneNode: () => {
                    const d = ctx.state.stdlogDate, work = String(get('stdlogWork').innerHTML);
                    return { querySelectorAll: () => [], outerHTML: `<section data-day="${d}">${work}</section>` };
                },
            }),
        },
    };
    runInNewContext(read('js/utils/dom.js').split('const TAB_LABELS')[0], ctx);
    runInNewContext(read('js/utils/date.js').split('function getKstDate')[0].replace(/^export .*$/gm, ''), ctx);
    ctx.getTodayStr = () => TODAY;
    runInNewContext(src, ctx);
    return { ctx, m, get };
}

async function print(logs, from, to, hooks = {}) {
    const app = load(logs, hooks);
    app.get('stdlogFrom').value = from; app.get('stdlogTo').value = to;
    const t0 = Date.now();
    await runInNewContext('printStdLogRange()', app.ctx);
    app.m.elapsed = Date.now() - t0;
    return app.m;
}
const pageDays = w => [...w.written.matchAll(/data-day="([^"]+)"/g)].map(x => x[1]);

const checks = [];
async function check(name, fn) {
    try { await fn(); checks.push(true); console.log('PASS ' + name); }
    catch (e) { checks.push(false); console.error('FAIL ' + name + ': ' + e.message); }
}

async function main() {
    // 9일: 기록 6일(같은 내용 2일 · AI 실패 1일) + 빈 날 3일
    const D = [9, 8, 7, 6, 5, 4, 3, 2, 1].map(day);
    const logs = [
        { date: D[0], content: '- 1층 복도등 교체' }, { date: D[1], content: '- 저수조 점검' },
        { date: D[2], content: '- 소방 수신기 확인' }, { date: D[4], content: '- 순찰 완료' },
        { date: D[5], content: '- 순찰 완료' }, { date: D[7], content: '- FAIL 승강기 소음' },
    ];
    const withLogs = [0, 1, 2, 4, 5, 7].map(i => D[i]);

    let base;
    await check('조회·묶음 인쇄는 AI 0회', async () => {
        base = await print(logs, D[0], D[8]);
        assert.equal(base.calls.length, 0, 'AI 호출 0회');
        assert.equal(base.rangeQueries, 0, 'AI 선조회용 기간 쿼리도 없음');
        console.log(`  9일: ${base.elapsed}ms · AI ${base.calls.length}회`);
    });
    await check('쪽 순서·날짜별 내용·기록 없는 날 꼬리말 유지', async () => {
        assert.deepEqual(pageDays(base.win), withLogs);
        for (const d of withLogs) {
            const want = logs.find(l => l.date === d).content.replace(/^- /, '');
            assert(new RegExp(`data-day="${d}"><div>1\\. ${want}`).test(base.win.written), `${d} 쪽에 그날 내용`);
        }
        assert(/기록이 없어 빼고 인쇄한 날 \(3일\)/.test(base.win.written), '빈 날 3일 꼬리말');
        assert.equal(base.alert, null);
    });
    await check('31일을 두 번 인쇄해도 기록 누락·AI 추가 호출 없음', async () => {
        const month = Array.from({length:31}, (_,i) => ({date:day(31-i), content:`- 과거 업무 ${i}`}));
        const a = await print(month, month[0].date, month.at(-1).date);
        const b = await print(month, month[0].date, month.at(-1).date);
        assert.deepEqual(pageDays(a.win), month.map(row=>row.date));
        assert.equal(a.win.written,b.win.written,'재인쇄 내용 동일');
        assert.equal(a.calls.length+b.calls.length,0,'재인쇄 포함 AI 0회');
    });
    await check('인쇄 창 닫으면 남은 날짜를 처리하지 않음', async () => {
        const many = Array.from({ length: 9 }, (_, i) => ({ date: D[i], content: `- 업무 ${i}` }));
        const r = await print(many, D[0], D[8], { onLoading: mm => { if (mm.loading === 2) mm.win.closed = true; } });
        assert(r.loading < 9, `닫은 뒤에도 9일을 다 처리했다 (${r.loading})`);
        assert(!r.win.printed, '닫힌 창에 인쇄하지 않음');
    });

    await check('한 날짜 조회 실패를 빈 날로 빼지 않고 인쇄를 중단', async () => {
        const r = await print(logs, D[0], D[8], { failDay: D[2] });
        assert(r.alert?.includes(D[2]), '실패한 날짜를 알림');
        assert(!r.win.printed, '불완전한 인쇄 금지');
    });

    const failed = checks.filter(x => !x).length;
    console.log(JSON.stringify({ checks: checks.length, failed, mutation }));
    process.exitCode = failed ? 1 : 0;
}
main();
