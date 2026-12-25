// 2026-12-11 프론트엔드 초저위험 버그 8건 검증 + 머테이션(--mutate) 테스트
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readTodaySrc } from './lib/today-src.mjs';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const mutate = process.argv.includes('--mutate');
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        if (mutate) {
            failed++;
            console.error(`FAIL [mutate expected red] ${name}`);
        } else {
            console.log(`PASS ${name}`);
        }
    } catch (e) {
        if (mutate) {
            console.log(`PASS [mutate red] ${name} — ${e.message.slice(0, 80)}`);
        } else {
            failed++;
            console.error(`FAIL ${name}:`, e.message);
        }
    }
}

const escHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const formatNumber = n => Number(n).toLocaleString('ko-KR');

// 1. docs.js: 비교견적 금액 쉼표/원/텍스트 입력 시 NaN 방지
await test('1. docs.js 비교견적 금액 쉼표·원·텍스트 NaN 방지', () => {
    let src = read('public/js/features/docs.js');
    if (mutate) {
        src = src.replace(
            /const isPureAmt = [\s\S]*?const fmtAmt = [\s\S]*?\n\s*tableHtml \+= `<tr style="\$\{bg\}">.*?<\/tr>`;/,
            `tableHtml += \`<tr style="\${bg}"><td style="border:1px solid #000; border-left:none; padding:5px;">\${ri+1}</td><td style="border:1px solid #000; padding:5px;">\${escHtml(name)}</td><td style="border:1px solid #000; padding:5px;">\${amt ? formatNumber(amt) : '-'}</td><td style="border:1px solid #000; border-right:none; padding:5px;">\${escHtml(note)}</td></tr>\`;`
        );
    }
    const start = src.indexOf('validRows.forEach((row, ri) => {');
    const end = src.indexOf('tableHtml += `</table>`;', start);
    assert.ok(start > 0 && end > start, '비교견적 루프를 못 찾음');
    const loop = src.slice(start, end);
    const run = new Function('validRows', 'escHtml', 'formatNumber', `let tableHtml = ''; ${loop} return tableHtml;`);
    const out = run([
        { name: '가업체', amt: '1,500,000', note: '' },
        { name: '나업체', amt: '2,300,000원', note: '' },
        { name: '다업체', amt: '협의', note: '' },
        { name: '라업체', amt: '약 100만원', note: '' },
        { name: '마업체', amt: '1,500,000원 (VAT별도)', note: '' },
        { name: '바업체', amt: '', note: '' },
    ], escHtml, formatNumber);
    assert.ok(!out.includes('NaN'), `NaN이 출력됨: ${out}`);
    assert.ok(out.includes('>1,500,000<') && out.includes('>2,300,000<') && out.includes('>협의<')
        && out.includes('>약 100만원<') && out.includes('>1,500,000원 (VAT별도)<') && out.includes('>-<'));
});

// 2. meetings.js: 첨부 사진 escHtml + radio CSS.escape
await test('2a. meetings.js 첨부 사진 src XSS 이스케이프', () => {
    let src = read('public/js/features/meetings.js');
    if (mutate) src = src.replace('src="${escHtml(src)}"', 'src="${src}"');
    const m = src.match(/const cell = src => `[^`]+`;/);
    assert.ok(m, 'cell 빌더 못 찾음');
    const fn = new Function('cols', 'maxH', 'escHtml', `${m[0]} return cell;`)(2, 126, escHtml);
    const html = fn('https://x.test/a.jpg" onerror="alert(1)');
    assert.ok(!html.includes('onerror="alert(1)"'), `XSS 속성 주입 허용됨: ${html}`);
    assert.ok(html.includes('&quot;'));
});

await test('2b. meetings.js 안건 결과 radio 선택자 특수문자 방어', () => {
    let src = read('public/js/features/meetings.js');
    if (mutate) {
        src = src.replace(
            /const resVal = [^\n]+\n\s*const r = [^\n]+/,
            'const r = card.querySelector(`input[type="radio"][value="${a.result}"]`);'
        );
    }
    const start = src.indexOf("list.forEach((a, i) => {");
    const end = src.indexOf('\n    });', start) + 7;
    const block = src.slice(start, end);
    const seen = [];
    const fakeCard = {
        querySelector(sel) {
            seen.push(sel);
            const inner = sel.match(/value="(.*)"\]$/)?.[1] || '';
            if (/(?<!\\)"/.test(inner)) throw new SyntaxError('invalid selector');
            return { value: '', checked: false };
        },
    };
    const runner = new Function('list', 'box', 'AG_FIELDS', 'CSS', block);
    runner([{ result: '수정"가결' }], { children: [fakeCard] }, [], { escape: s => s.replace(/"/g, '\\"') });
    assert.ok(seen.some(s => s.includes('수정\\"가결')));
});

// 3. monthlyReport.js: 회의록 사진 rawData.meetPhotos 호환 + 팝업 차단 방어
await test('3a. monthlyReport.js 회의록 사진 rawData.meetPhotos 및 옛 photos 둘 다 수집', () => {
    let src = read('public/js/features/monthlyReport.js');
    if (mutate) src = src.replaceAll('mt.photos?.length ? mt.photos : mt.rawData?.meetPhotos', 'mt.photos');
    const fnStart = src.indexOf('function collectMonthPhotos(');
    const fnEnd = src.indexOf('\n}', fnStart) + 2;
    const collect = new Function(`${src.slice(fnStart, fnEnd)} return collectMonthPhotos;`)();
    const res = collect({
        complaints: [], worklogs: [], maint: [], approvedExpenses: [],
        meetings: [
            { rawData: { meetPhotos: ['https://a/1.jpg'] } },
            { photos: [], rawData: { meetPhotos: ['https://a/3.jpg'] } },
            { photos: ['https://a/2.jpg'] },
        ],
    });
    assert.deepEqual(res.map(x => x.url), ['https://a/1.jpg', 'https://a/3.jpg', 'https://a/2.jpg']);
    assert.ok(src.indexOf('mt.photos?.length ? mt.photos : mt.rawData?.meetPhotos', fnEnd) > fnEnd, 'printMonthlyReport도 meetPhotos를 읽어야 함');
});

await test('3b. print.js / approvals.js / monthlyReport.js 팝업 차단 방어 + approvals.js escHtml', () => {
    let prt = read('public/js/features/print.js');
    let appr = read('public/js/features/approvals.js');
    let mr = read('public/js/features/monthlyReport.js');
    if (mutate) {
        prt = prt.replace(/if \(!printWindow\)[^\n]+\n/, '');
        appr = appr.replace(/if \(!printWindow\)[^\n]+\n/, '').replace('uiAlert(escHtml(error.message))', 'uiAlert(error.message)');
        mr = mr.replace(/if \(!win\)[^\n]+\n/, '');
    }
    const alerts = [];
    const printDoc = new Function('document', 'window', 'uiAlert', 'fitExpensePaper', 'printHtml',
        `${prt.slice(prt.indexOf('function printDoc('), prt.indexOf('\n}', prt.indexOf('function printDoc(')) + 2)} return printDoc;`
    )({ getElementById: () => ({ innerHTML: '<p>ok</p>' }) }, { open: () => null }, m => alerts.push(m), async () => {}, x => x);
    printDoc('area');
    assert.equal(alerts.length, 1);

    const printApproval = new Function('document', 'window', 'uiAlert', 'escHtml', 'fitExpensePaper',
        `${appr.slice(appr.indexOf('function printApproval('), appr.indexOf('\n}', appr.indexOf('function printApproval(')) + 2)} return printApproval;`
    )({ getElementById: () => ({ innerHTML: '<p>ok</p>' }) }, { open: () => null }, m => alerts.push(m), escHtml, async () => {});
    printApproval();
    assert.equal(alerts.length, 2);
    assert.ok(appr.includes('uiAlert(escHtml(error.message))'));
    assert.ok(/const win = window\.open\('', '_blank'\);\n\s*if \(!win\)/.test(mr));
});

// 4. main.js: localStorage.getItem try/catch 방어
await test('4. main.js localStorage 제한 환경 부팅 크래시 방지', () => {
    let src = read('public/js/main.js');
    if (mutate) src = src.replace(/let _savedFontSize =[\s\S]*?applyFontSize\(_savedFontSize\);/, "applyFontSize(localStorage.getItem('danjion_font_size') || 'large');");
    const m = src.match(/(?:let _savedFontSize =[\s\S]*?applyFontSize\(_savedFontSize\);|applyFontSize\(localStorage\.getItem\('danjion_font_size'\) \|\| 'large'\);)/);
    assert.ok(m, 'applyFontSize 초기화 구문 못 찾음');
    let got = null;
    new Function('localStorage', 'applyFontSize', m[0])(
        { getItem() { throw new DOMException('blocked', 'SecurityError'); } },
        v => { got = v; }
    );
    assert.equal(got, 'large');
});

// 5. hq.js & calendar.js null/open 방어
await test('5. hq.js #hqmSearch·dialog.open 및 calendar.js editEventInput 방어', () => {
    let hq = read('public/js/features/hq.js');
    let cal = read('public/js/features/calendar.js');
    if (mutate) {
        hq = hq.replace('if (input) { input.focus(); input.setSelectionRange(...selection); }', 'input.focus(); input.setSelectionRange(...selection);');
        hq = hq.replace('if (!dialog.open) dialog.showModal();', 'dialog.showModal();');
        cal = cal.replace("document.getElementById('editEventInput')?.focus()", "document.getElementById('editEventInput').focus()");
    }
    const selLine = hq.match(/if \(selection\) \{[^\n]+\}/);
    assert.ok(selLine);
    new Function('selection', 'document', selLine[0])([0, 1], { getElementById: () => null });
    assert.ok(hq.includes('if (!dialog.open) dialog.showModal();'));
    const calLine = cal.match(/setTimeout\(\(\) => ([^\n]+), 100\)/);
    assert.ok(calLine);
    new Function('document', calLine[1])({ getElementById: () => null });
});

// 6. worklog.js: saveWorkLog 동시 병합 줄 훼손·줄바꿈 누락 방지
await test('6. worklog.js saveWorkLog 동시 병합 — 끝줄 수정 충돌 감지 & 빈 loaded 줄바꿈 유지', () => {
    let src = read('public/js/features/worklog.js');
    if (mutate) {
        src = src.replace(
            /\} else if \(serverContent !== loaded && serverContent !== content\) \{[\s\S]*?\n            \}/,
            `} else if (serverContent !== loaded && serverContent !== content) {\n                if (!content.startsWith(loaded)) {\n                    throw Object.assign(new Error('업무일지 내용이 바뀌었습니다.'), { code: 'worklog-content-changed' });\n                }\n                nextContent = serverContent + content.slice(loaded.length);\n            }`
        );
    }
    const s = src.indexOf('const serverContent = current?.content ||');
    const e = src.indexOf('const remotePhotos =', s);
    const merge = new Function('editingId', 'loaded', 'content', 'current', `${src.slice(s, e)} return nextContent;`);

    // 6a: 정상 append (loaded + '\n' + 새줄) → 병합 허용
    assert.equal(merge('id1', 'A', 'A\n새줄', { content: 'A\nB' }), 'A\nB\n새줄');
    // 6b: 기존 끝줄 수정(A → A 수정) + 서버에 B 추가 → 남의 줄에 붙지 말고 충돌 throw!
    assert.throws(() => merge('id1', 'A', 'A 수정', { content: 'A\nB' }), /업무일지 내용이 바뀌었습니다/);
    // 6c: 사진만 있던 빈 일지(loaded='')에 동시 텍스트 → 줄바꿈('\n')으로 합쳐야 함
    assert.equal(merge('id1', '', '새줄', { content: '서버줄' }), '서버줄\n새줄');
    // 6d: 글은 그대로 두고 사진만 더했다(content === loaded) + 서버에 B 추가 → 막지 말고 서버 글을 그대로 둔다(12-25)
    assert.equal(merge('id1', 'A', 'A', { content: 'A\nB' }), 'A\nB');
    // 6e: 그사이 서버 글이 비었으면 조용히 빈 일지로 저장하지 않고 알린다
    assert.throws(() => merge('id1', 'A', 'A', { content: '' }), /업무일지 내용이 바뀌었습니다/);
});

// 7. records.js: openPendingRecord 데스크톱 batch 원자 큐잉
await test('7. records.js openPendingRecord 데스크톱 db.batch() 원자 큐잉', async () => {
    let src = read('public/js/api/records.js');
    if (mutate) {
        src = src.replace(
            /if \(!attempt\) \{[\s\S]*?\} else if \(!attempt\.retry\) \{/,
            `if (!attempt) {\n            await cap(origin.set(original), 'openPending raw');\n            await cap(record.set(pending), 'openPending rec');\n        } else if (!attempt.retry) {`
        );
    }
    const start = src.indexOf('export async function openPendingRecord(');
    const end = src.indexOf('\n}\n', start) + 2;
    const fnSrc = src.slice(start, end).replace(/^export\s+/, '');
    const queued = [];
    const cap = async p => {
        try { return await p; }
        catch (e) { e.capped = true; throw e; }
    };
    const db = {
        batch() {
            const ops = [];
            return {
                set(ref, data) { ops.push([ref.path, data]); },
                commit() {
                    queued.push(...ops);
                    return Promise.reject(Object.assign(new Error('records: slow'), { capped: true }));
                },
            };
        },
    };
    const openPendingRecord = new Function('db', 'aptCol', 'rawCol', 'cap', 'sv', 'SCHEMA', 'noteFailure', `${fnSrc} return openPendingRecord;`)(
        db,
        () => ({ doc: id => ({ id: id || 'rec1', path: `records/${id || 'rec1'}`, set: () => { queued.push(['records/rec1']); return Promise.reject(Object.assign(new Error('records: slow'), { capped: true })); } }) }),
        () => ({ doc: id => ({ id, path: `recordRaw/${id}`, set: () => { queued.push([`recordRaw/${id}`]); return Promise.reject(Object.assign(new Error('records: slow'), { capped: true })); } }) }),
        cap, () => 'SV', 'v0.3', async () => {}
    );
    const quiet = console.warn; console.warn = () => {};
    const id = await openPendingRecord({ date: '2026-12-11', rawText: '테스트', source: 'today' });
    console.warn = quiet;
    assert.equal(id, 'rec1');
    assert.deepEqual(queued.map(x => x[0]), ['recordRaw/rec1', 'records/rec1'], '타임아웃 시에도 원문·기록 둘 다 큐에 들어가야 함');
});

// 8. today.js: doSaveCore 사진 업로드 withTimeout 천장
await test('8. today.js doSaveCore flushTodayPhotos 타임아웃 천장', () => {
    let src = readTodaySrc().replace(/\r\n/g, '\n');
    if (mutate) src = src.replace('withTimeout(flushTodayPhotos(photoDate), PHOTO_CAP_MS, \'__CAPPED__\')', 'flushTodayPhotos(photoDate)');
    const start = src.indexOf('async function doSaveCore(');
    const end = src.indexOf('export async function saveTodayDraft(', start);
    const body = src.slice(start, end);
    assert.ok(body.includes("withTimeout(flushTodayPhotos(photoDate), PHOTO_CAP_MS, '__CAPPED__')"), 'doSaveCore 사진 업로드에 PHOTO_CAP_MS 천장이 없음');
});

process.exitCode = failed ? 1 : 0;
