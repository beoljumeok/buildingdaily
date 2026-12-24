// 같은 날짜를 함께 읽는 두 저장 경로와 Firestore의 문서 충돌 재시도를 로컬에서 검사한다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readTodaySrc } from './lib/today-src.mjs';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const grab = (source, name, head = 'async function') => {
    const start = source.indexOf(`${head} ${name}(`);
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf('\n}', start) + 2);
};
const date = '2026-11-19';
const fieldValue = { serverTimestamp: () => 'server-time' };
const firebase = { firestore: { FieldValue: fieldValue } };
const today = readTodaySrc().replace(/\r\n/g, '\n');
const api = read('public/js/api/firebase.js');
const kakao = read('functions/kakao.js');
const atomicSource = api.includes('async function writeWorkLogDay(') ? grab(api, 'writeWorkLogDay') : '';

function store(initial, conflictCheck = true) {
    const rows = new Map(initial.map(([id, data]) => [id, { data, version: 1 }]));
    let nextId = 0, retries = 0;
    const apply = (id, patch, update) => {
        const row = rows.get(id);
        assert.ok(!update || row, `missing ${id}`);
        rows.set(id, { data: { ...(update ? row.data : {}), ...structuredClone(patch) }, version: (row?.version ?? 0) + 1 });
    };
    const ref = id => ({ id, get: async () => snapshot(id), update: async patch => apply(id, patch, true) });
    const snapshot = id => {
        const row = rows.get(id);
        const data = structuredClone(row?.data);
        return { exists: !!row, data: () => data, ref: ref(id), version: row?.version ?? 0 };
    };
    const col = {
        doc: ref,
        async add(data) { const id = `legacy-new-${++nextId}`; apply(id, data, false); return ref(id); },
        where: (key, op, value) => ({ limit: max => ({ async get() {
            assert.equal(op, '==');
            const docs = [...rows].filter(([, row]) => row.data[key] === value).slice(0, max).map(([id]) => snapshot(id));
            return { docs, empty: !docs.length };
        } }) }),
    };
    const db = {
        collection: () => ({ doc: () => ({ collection: () => col }) }),
        async runTransaction(operation) {
            for (let attempt = 0; attempt < 5; attempt++) {
                const reads = new Map(), writes = [];
                const result = await operation({
                    async get(ref) { const snap = snapshot(ref.id); reads.set(ref.id, snap.version); return snap; },
                    set: (ref, patch) => writes.push([ref.id, patch, false]),
                    update: (ref, patch) => writes.push([ref.id, patch, true]),
                });
                if (conflictCheck && [...reads].some(([id, version]) => (rows.get(id)?.version ?? 0) !== version)) {
                    retries++;
                    continue;
                }
                for (const write of writes) apply(...write);
                return result;
            }
            throw new Error('mock transaction retries exhausted');
        },
    };
    return { col, db, rows, get retries() { return retries; } };
}

function web(db, photo = '') {
    const records = [];
    const make = new Function('aptCol', 'db', 'firebase', 'state', 'timeLabel', 'uploadPhotosToStorage', 'renderPhotos', 'buildRecord', 'dualWriteRecords',
        `${atomicSource}\n${grab(today, 'syncCurrentMonthLog', 'function')}\n${grab(today, 'appendLogLines')}\n${grab(today, 'flushTodayPhotos')}\nreturn { appendLogLines, flushTodayPhotos };`);
    return { ...make(() => db.col, db.db, firebase, { currentTodayPhotos: photo ? [photo] : [] }, () => '12:00', async urls => urls, () => {}, x => x, async r => records.push(...r)), records };
}

const appendKakao = new Function('FieldValue', `${grab(kakao, 'appendWorkPhotos')}\nreturn appendWorkPhotos;`)(fieldValue);
const mutation = process.argv.includes('--mutate');
let bad = 0;
async function check(label, fn) {
    try { await fn(); console.log(`PASS ${label}`); }
    catch (e) { bad++; console.error(`FAIL ${label}`, e.message); }
}

for (const initial of [[], [['old-id', { date, content: '기존 줄', photos: ['old-photo'] }]]]) {
    const label = initial.length ? '옛 임의 ID · meta 없는 일지' : '빈 날짜 첫 저장';
    await check(`${label} — 두 세션의 본문·메타·records`, async () => {
        const db = store(initial, !mutation), a = web(db), b = web(db);
        await Promise.all([a.appendLogLines(date, [{ line: '전기 점검' }]), b.appendLogLines(date, [{ line: '배관 점검' }])]);
        assert.equal(db.rows.size, 1);
        const saved = db.rows.get(initial.length ? 'old-id' : date).data;
        assert.deepEqual(saved.content.split('\n').sort(), [...(initial.length ? ['기존 줄'] : []), '배관 점검', '전기 점검'].sort());
        assert.deepEqual(saved.meta.map(m => m.line).sort(), ['배관 점검', '전기 점검']);
        assert.deepEqual([...a.records, ...b.records].map(r => r.text).sort(), ['배관 점검', '전기 점검']);
        assert.ok(db.retries > 0, '두 저장이 같은 버전을 실제로 읽어야 한다');
    });
    await check(`${label} — 웹·카톡 동시 사진`, async () => {
        const db = store(initial, !mutation);
        await Promise.all([web(db, 'web-photo').flushTodayPhotos(date), appendKakao(db.db, 'fixture', date, ['kakao-photo'])]);
        assert.equal(db.rows.size, 1);
        const saved = db.rows.get(initial.length ? 'old-id' : date).data;
        assert.deepEqual(saved.workPhotos.slice().sort(), [...(initial.length ? ['old-photo'] : []), 'kakao-photo', 'web-photo'].sort());
        assert.ok(db.retries > 0, '웹과 카톡이 같은 문서 버전에서 경합해야 한다');
    });
}
await check('빈 날짜에 웹 일지와 카톡 사진이 동시에 도착', async () => {
    const db = store([], !mutation);
    await Promise.all([web(db).appendLogLines(date, [{ line: '웹 기록' }]), appendKakao(db.db, 'fixture', date, ['kakao-photo'])]);
    assert.equal(db.rows.size, 1);
    const saved = db.rows.get(date).data;
    assert.equal(saved.content, '웹 기록');
    assert.deepEqual(saved.workPhotos, ['kakao-photo']);
    assert.ok(db.retries > 0);
});
process.exitCode = bad ? 1 : 0;
