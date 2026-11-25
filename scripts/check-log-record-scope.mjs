// 실제 삭제·수정 API에 가짜 원본 일지와 개별 기록을 넣어 변경된 ID를 대조한다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/js/api/records.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const grab = name => {
    const from = src.indexOf(`async function ${name}(`);
    assert.ok(from >= 0, name);
    return src.slice(from, src.indexOf('\n}', from) + 2);
};
const scoped = src.includes('async function findWorkLogRecords(');
const date = '2026-11-19', text = '시설 확인', legacyRef = 'workLogs/log-a';
const row = (id, options = {}) => ({ id, date, text, kind: '일지', ...options });
const log = (id, content = text) => ({ id, date, content });

function run(records, logs) {
    const writes = [];
    const aptCol = name => ({ where(key, op, value) {
        assert.equal(op, '==');
        return { limit: n => ({ async get() {
            const rows = name === 'records' ? records : logs;
            const docs = rows.filter(r => r[key] === value).slice(0, n).map(r => ({
                id: r.id, data: () => r, ref: { async update(patch) { writes.push([r.id, patch]); } },
            }));
            return { docs, empty: !docs.length };
        } }) };
    } });
    const functions = scoped ? ['isOnlyWorkLog', 'findWorkLogRecords', 'softDeleteRecords', 'updateRecordText']
        : ['findRecords', 'softDeleteRecords', 'updateRecordText'];
    let program = functions.map(grab).join('\n');
    if (process.argv.includes('--mutate') && scoped) program = program.replace('    if (found.docs.length > 200) return [];',
        '    return found.docs.filter(d => !d.data().deletedAt && !d.data().supersededAt && lineCounts.has(normLine(d.data().text)));');
    const make = new Function('aptCol', 'cap', 'logChange', 'sv',
        `${src.match(/const normLine = .*;/)[0]}\n${program}\nreturn { softDeleteRecords, updateRecordText };`);
    return { ...make(aptCol, x => x, () => {}, () => 'time'), writes };
}

const coords = (before = text, after = '', options = {}) => ({
    date, text, kind: '일지', ...(scoped ? { legacyRef, before, after, ...options } : {}),
});
let failures = 0;
async function check(name, fn) {
    try { await fn(); console.log(`PASS ${name}`); }
    catch (err) { failures++; console.error(`FAIL ${name}\n${err.message}`); }
}

const tagged = [row('a', { workLogId: 'log-a' }), row('b', { workLogId: 'log-b' }),
    row('complaint', { kind: '민원', legacyRef: 'complaints/c' }), row('a-other-line', { text: '다른 줄', workLogId: 'log-a' }),
    row('already-closed', { workLogId: 'log-a', supersededAt: 'old' })];
const sources = [log('log-a', `${text}\n다른 줄`), log('log-b')];
await check('같은 문장의 다른 일지·민원과 같은 원본의 다른 줄은 남는다', async () => {
    const f = run(tagged, sources);
    await f.softDeleteRecords(coords(`${text}\n다른 줄`, '다른 줄'));
    assert.deepEqual(f.writes.map(([id]) => id), ['a']);
    assert.equal(f.writes[0][1].deletedSource, legacyRef);
});
await check('한 줄을 고쳐도 선택한 원본의 기록만 수정된다', async () => {
    const f = run(tagged, sources);
    await f.updateRecordText({ ...coords(`${text}\n다른 줄`, '시설 점검 완료\n다른 줄'), oldText: text, newText: '시설 점검 완료' });
    assert.deepEqual(f.writes.map(([id, patch]) => [id, patch.text]), [['a', '시설 점검 완료']]);
});
await check('옛 일지의 유일한 기록은 동기화하고 민원은 남긴다', async () => {
    const f = run([row('old'), row('complaint', { kind: '민원' })], [log('log-a')]);
    await f.softDeleteRecords(coords());
    assert.deepEqual(f.writes.map(([id]) => id), ['old']);
});
await check('같은 날짜 일지가 둘이면 원본 연결 없는 옛 기록은 보존한다', async () => {
    const f = run([row('old')], sources);
    await f.softDeleteRecords(coords());
    assert.equal(f.writes.length, 0);
});
await check('같은 원본에 같은 문장이 남아 있으면 어느 기록인지 추측하지 않는다', async () => {
    const f = run([row('a1', { workLogId: 'log-a' }), row('a2', { workLogId: 'log-a' })], [log('log-a', `${text}\n${text}`)]);
    await f.softDeleteRecords(coords(`${text}\n${text}`, text));
    assert.equal(f.writes.length, 0);
});
await check('원본 전체를 지운 경우 연결된 같은 문장 두 건만 함께 닫는다', async () => {
    const f = run([row('a1', { workLogId: 'log-a' }), row('a2', { workLogId: 'log-a' }), ...tagged.slice(1, 3)], []);
    await f.softDeleteRecords(coords(`${text}\n${text}`));
    assert.deepEqual(f.writes.map(([id]) => id), ['a1', 'a2']);
});
await check('줄 번호가 있는 옛 백필도 원본 ID로 구분한다', async () => {
    const f = run([row('old-a', { legacyRef: 'workLogs/log-a#7' }), row('old-b', { legacyRef: 'workLogs/log-b#7' })], sources);
    await f.softDeleteRecords(coords());
    assert.deepEqual(f.writes.map(([id]) => id), ['old-a']);
});
await check('마지막 줄과 원본을 함께 지워도 확인해 둔 옛 기록만 닫는다', async () => {
    const f = run([row('old'), row('complaint', { kind: '민원' })], []);
    await f.softDeleteRecords(coords(text, '', { soleSource: true }));
    assert.deepEqual(f.writes.map(([id]) => id), ['old']);
});
process.exitCode = failures ? 1 : 0;
