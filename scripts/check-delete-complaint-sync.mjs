// 업무일지 삭제 ↔ 민원 중첩 회귀 검사 — 2026-09-10 실사용 신고(1순위)
// 실행: node scripts/check-delete-complaint-sync.mjs
//
// 신고: 업무일지를 통째로 지우고 '오늘 적기'에서 다시 적으면 처음 내용이 다시 나오고,
//       반복할수록 계속 늘어난다.
// 원인: 한 입력이 두 컬렉션으로 갈라진다 — 일지는 workLogs 그날 문서, **민원은 complaints
//       건별 문서**. 일지를 지워도 민원은 안 지워진다. 신고된 6건 중 3건이 민원이었다.
//
// 여기서 재는 것은 둘이고, 둘은 **한 쌍**이다(어느 하나만으로는 중첩이 안 끝난다):
//   ① 지울 때  — 같이 지울 대상을 정확히 찾는가 (묻기 위해서다. 자동 삭제가 아니다)
//   ② 다시 적을 때 — '민원은 두기'를 골랐어도 같은 민원이 조용히 두 벌이 되지 않는가
//
// ★사본을 두지 않는다. 원문에서 함수를 잘라 돌린다(운영 가이드 §8-4).
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const src = (p) => readFileSync(new URL(`../public/js/features/${p}`, import.meta.url), 'utf8');
const WORKLOG = src('worklog.js');   // CRLF — 정규식에 \r? 필수
const TODAY = src('today.js');

function sliceFn(text, name, where) {
    const m = text.match(new RegExp(`\\n(?:async )?function ${name}\\([^)]*\\) \\{\\r?\\n[\\s\\S]*?\\r?\\n\\}`));
    if (!m) throw new Error(`${where} 에서 ${name} 을 못 찾음 — 코드 구조가 바뀌었는지 확인`);
    return m[0];
}

// 가짜 Firestore. 실제 쿼리 모양(where('date','==',d).limit(n).get())을 그대로 흉내낸다.
function fakeAptCol(data) {
    return (name) => ({
        where: (field, op, val) => ({
            limit: () => ({
                get: async () => ({
                    docs: (data[name] || []).filter((r) => r[field] === val)
                        .map((r) => ({ id: r.id, data: () => r })),
                }),
            }),
        }),
    });
}
const withTimeout = (p) => p;
const run = (fnSrc, name, args) => {
    // eslint-disable-next-line no-new-func
    const f = new Function('aptCol', 'withTimeout', 'LOG_LOAD_CAP_MS', 'lineOf', 'state', 'logLines',
        `${fnSrc}\nreturn ${name};`);
    return f(args.aptCol, withTimeout, 8000, args.lineOf, args.state || {}, args.logLines);
};

const lineOf = (d) => {
    const loc = String(d.location || '').trim();
    const sum = String(d.summary || '');
    return !loc || sum.includes(loc) ? sum : `${loc} ${sum}`;
};

// ── ① 같이 지울 민원을 정확히 찾는가 ────────────────────────────────────────
const rec = (o) => ({ date: '2026-09-09', kind: '일지', source: 'today', ...o });
// 09-10 실사례의 모양 그대로: 한 입력(inA)이 09-09 일지 3줄 + 09-09 민원 2건 + **09-10 민원 1건**으로 갈렸다.
// 같은 날 다른 입력(inB)으로 적은 민원은 이 일지와 무관하다 — 날짜로 묶으면 그것까지 딸려 온다.
const records = [
    rec({ id: 'l1', text: '오전 시설물 점검 이상 없음', inputId: 'inA' }),
    rec({ id: 'l2', text: '- 학원 문의 응대', inputId: 'inA' }),          // 글머리가 붙어도 같은 줄이다
    rec({ id: 'l3', text: '무인택배함 점검', inputId: 'inB' }),             // 같은 날, 다른 입력
    rec({ id: 'l4', text: '지난주 순찰', inputId: 'inA', deletedAt: 1 }),   // 이미 닫힌 줄
    rec({ id: 'c1', kind: '민원', inputId: 'inA', legacyRef: 'complaints/K1', text: '학원 주차 요금 문의' }),
    rec({ id: 'c2', kind: '민원', inputId: 'inA', legacyRef: 'complaints/K2', text: '주차장 차단기 고장 문의' }),
    rec({ id: 'c2b', kind: '민원', inputId: 'inA', legacyRef: 'complaints/K2', text: '주차장 차단기 고장 문의' }), // 같은 민원의 두 번째 record
    rec({ id: 'c3', kind: '민원', inputId: 'inA', legacyRef: 'complaints/K3', text: '901호 월주차 취소', date: '2026-09-10' }), // ★다른 날
    rec({ id: 'c4', kind: '민원', inputId: 'inB', legacyRef: 'complaints/K4', text: '무인택배함 설치 요청' }),   // 다른 입력
    rec({ id: 'c5', kind: '민원', inputId: 'inA', legacyRef: 'complaints/K5', text: '이미 지운 민원', deletedAt: 1 }),
    rec({ id: 'c6', kind: '민원', inputId: 'inA', legacyRef: 'complaints/K6', text: '분류돼 닫힌 것', supersededAt: 1 }),
    rec({ id: 'c7', kind: '민원', source: 'worklog', legacyRef: 'complaints/K7', text: '민원 탭에서 직접 접수' }), // inputId 없음
];
const logDoc = { date: '2026-09-09', content: '오전 시설물 점검 이상 없음\n- 학원 문의 응대' };

const findLinked = run(sliceFn(WORKLOG, 'todayComplaintsLinkedTo', 'worklog.js'), 'todayComplaintsLinkedTo',
    { aptCol: fakeAptCol({ records }), lineOf, logLines: (c) => String(c || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean) });

const got = (await findLinked(logDoc)).map((x) => x.id).sort();
assert.deepEqual(got, ['K1', 'K2', 'K3'], `① 대상이 틀렸다: ${JSON.stringify(got)}`);
// ★K3 은 **다른 날(09-10)** 민원이다. 날짜로 묶던 옛 규칙은 이것을 놓쳤다 — 그게 2-20 의 중복이 커진 경로다.
assert.ok(got.includes('K3'), '① 같은 입력에서 갈라진 다른 날 민원을 놓쳤다');
// ★K4 는 같은 날이지만 **다른 입력**이다. 날짜로 묶으면 관계없는 민원까지 "지울까요"로 물어보게 된다.
assert.ok(!got.includes('K4'), '① 다른 입력의 민원까지 대상에 들어갔다');
assert.ok(!got.includes('K7'), '① 민원 탭에서 접수한 민원까지 대상에 들어갔다');
assert.ok(!got.includes('K5') && !got.includes('K6'), '① 이미 닫힌 record 를 되살렸다');
assert.equal((await findLinked({ date: '2026-09-09', content: '' })).length, 0, '① 내용 없는 문서는 아무것도 건드리지 않아야 한다');
assert.equal((await findLinked({ date: '', content: 'x' })).length, 0, '① 날짜가 없으면 아무것도 건드리지 않아야 한다');
// 문서에 없는 줄로는 입력을 집지 않는다(다른 문서의 같은 날 줄)
assert.deepEqual((await findLinked({ date: '2026-09-09', content: '무인택배함 점검' })).map((x) => x.id), ['K4'],
    '① 문서의 줄이 아니라 날짜로 입력을 집었다');

// 조회가 실패하면 **아무 말도 하지 않는다** — 틀린 수를 말하는 것보다 낫다.
const boom = run(sliceFn(WORKLOG, 'todayComplaintsLinkedTo', 'worklog.js'), 'todayComplaintsLinkedTo',
    { aptCol: () => ({ where: () => ({ limit: () => ({ get: async () => { throw new Error('offline'); } }) }) }), lineOf,
      logLines: (c) => String(c || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean) });
assert.deepEqual(await boom(logDoc), [], '① 조회 실패가 예외로 새어 나왔다');

// ── ② 다시 적을 때 조용히 두 벌이 되지 않는가 ───────────────────────────────
const markDup = run(sliceFn(TODAY, 'markDuplicateComplaints', 'today.js'), 'markDuplicateComplaints', {
    aptCol: fakeAptCol({
        complaints: [
            { id: 'c1', date: '2026-09-09', content: '학원 주차 요금 정산 문의에 대한 안내' },
            { id: 'c2', date: '2026-09-09', title: '주차장 차단기 고장 문의' },
        ],
    }),
    lineOf,
});

const draft = (o) => ({ kind: '민원', date: '2026-09-09', location: '', ...o });
const ds = [
    draft({ summary: '학원 주차 요금 정산 문의에 대한 안내' }),        // 같은 내용
    draft({ summary: '학원  주차 요금 정산   문의에 대한 안내' }),      // 띄어쓰기만 다름
    draft({ summary: '옥상 방수 상태 확인 요청' }),                        // 새 민원
    draft({ kind: '일지', summary: '학원 주차 요금 정산 문의에 대한 안내' }), // 일지는 안 본다
    draft({ summary: '학원 주차 요금 정산 문의에 대한 안내', date: '2026-09-08' }), // 다른 날
];
await markDup(ds);
assert.equal(ds[0].dup, true, '② 같은 민원을 못 알아봤다 — 다시 적으면 두 벌이 된다');
assert.equal(ds[1].dup, true, '② 띄어쓰기 차이로 같은 민원을 놓쳤다(소장은 매번 똑같이 못 친다)');
assert.ok(!ds[2].dup, '② 새 민원을 중복으로 몰았다 — 틀린 경고는 없는 경고보다 나쁘다');
assert.ok(!ds[3].dup, '② 일지 초안까지 건드렸다');
assert.ok(!ds[4].dup, '② 다른 날 민원을 같은 건으로 봤다');

// ★위치가 앞에 붙는 줄도 저장되는 문자열(lineOf) 기준으로 재야 한다.
//   화면 요약(summary)만 보고 재면 "901호 …" 로 저장된 민원을 영영 못 알아본다.
const locDs = [draft({ location: '901호', summary: '월주차 취소 요청' })];
const markDup2 = run(sliceFn(TODAY, 'markDuplicateComplaints', 'today.js'), 'markDuplicateComplaints', {
    aptCol: fakeAptCol({ complaints: [{ id: 'c9', date: '2026-09-09', content: '901호 월주차 취소 요청' }] }),
    lineOf,
});
await markDup2(locDs);
assert.equal(locDs[0].dup, true, '② 위치가 앞에 붙는 줄을 못 맞췄다');

// 못 보면 조용히 넘어간다 — 저장을 막지 않는다.
const markDupBoom = run(sliceFn(TODAY, 'markDuplicateComplaints', 'today.js'), 'markDuplicateComplaints', {
    aptCol: () => ({ where: () => ({ limit: () => ({ get: async () => { throw new Error('offline'); } }) }) }),
    lineOf,
});
const safe = [draft({ summary: 'x' })];
await markDupBoom(safe);
assert.ok(!safe[0].dup, '② 조회 실패를 중복으로 오인했다');

// ── 설계가 무너지지 않았는지 (소스 수준) ────────────────────────────────────
// ★자동 삭제로 바뀌지 않았는가. 민원은 접수 뒤 상태·메모가 따로 자라는 문서라
//   묻지 않고 지우면 그쪽이 더 큰 유실이다(§4.20). 반드시 uiConfirm 을 거친다.
assert.ok(/function askDeleteLinkedComplaints[\s\S]{0,400}?uiConfirm\(/.test(WORKLOG),
    '민원 삭제가 확인창 없이 도는 모양이 됐다 — 묻지 않고 지우면 안 된다');
// ★uiConfirm 은 호출 때마다 라벨을 리셋한다(§4.3). 커스텀 라벨은 **호출 뒤**여야 한다.
const fn = sliceFn(WORKLOG, 'askDeleteLinkedComplaints', 'worklog.js');
assert.ok(fn.indexOf('uiConfirm(') < fn.indexOf("textContent = '민원도 지우기'"),
    '라벨을 uiConfirm 앞에서 덮었다 — 리셋돼 "확인/취소"로 뜬다(§4.3)');
// ★저장을 막는 쪽으로 바뀌지 않았는가(§4.20 유실 우선). dup 은 표시일 뿐이어야 한다.
assert.ok(!/dup[\s\S]{0,80}?(return|throw)[^\n]*저장/.test(TODAY), 'dup 이 저장을 막는 모양이 됐다');

// ★민원 삭제가 정합성 헬퍼를 거치는가 — 직접 지우면 대응 record 가 안 닫혀 고아가 남는다(2-20).
assert.ok(/commitComplaintDelete\(/.test(sliceFn(WORKLOG, 'askDeleteLinkedComplaints', 'worklog.js')),
    '민원을 직접 지우고 있다 — commitComplaintDelete(민원+record 한 batch)를 쓸 것');
// ★대상 찾기는 일지를 **지우기 전에** 끝나야 한다 — 지운 뒤엔 그 줄의 record 가 닫혀,
//   예전에 지운 같은 문장의 record 와 구별이 안 된다.
const delFn = sliceFn(WORKLOG, 'deleteLogEntry', 'worklog.js');
assert.ok(delFn.indexOf('todayComplaintsLinkedTo(') > 0
    && delFn.indexOf('todayComplaintsLinkedTo(') < delFn.indexOf('.doc(id).delete()'),
    '일지를 지운 **뒤에** 같은 입력의 민원을 찾는다 — 그 시점엔 줄의 record 가 이미 닫혀 못 찾는다');

// ── 머테이션: 고친 것을 되돌리면 이 검사가 실제로 빨개지는가 ──────────────────
// 초록이 '막고 있다'는 뜻인지 '아무것도 안 재고 있다'는 뜻인지 구별하려면 이게 있어야 한다.
const mut = (text, from, to, label) => {
    const out = text.replace(from, to);
    assert.notEqual(out, text, `머테이션(${label})이 아무것도 못 바꿨다 — 대상을 못 찾은 것이다`);
    return out;
};

// M1: 문서 줄 대조를 빼면 '같은 날 다른 입력'의 민원까지 삭제 대상으로 딸려 온다(옛 날짜 묶음과 같은 병).
const m1 = run(sliceFn(mut(WORKLOG, '&& want.has(strip(r.text))', '', 'M1'), 'todayComplaintsLinkedTo', 'worklog.js'),
    'todayComplaintsLinkedTo', { aptCol: fakeAptCol({ records }), lineOf,
        logLines: (c) => String(c || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean) });
assert.ok((await m1(logDoc)).map((x) => x.id).includes('K4'),
    'M1 이 재현되지 않았다 — ①은 문서의 줄로 입력을 집고 있지 않다');

// M2: 민원 쪽 '닫힌 것 빼기'를 빼면 이미 지운 민원을 다시 지울지 묻게 된다.
const m2 = run(sliceFn(mut(WORKLOG, "!r.deletedAt && !r.supersededAt\r\n                && String(r.legacyRef", 'String(r.legacyRef', 'M2'),
    'todayComplaintsLinkedTo', 'worklog.js'), 'todayComplaintsLinkedTo',
    { aptCol: fakeAptCol({ records }), lineOf,
        logLines: (c) => String(c || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean) });
const m2ids = (await m2(logDoc)).map((x) => x.id);
assert.ok(m2ids.includes('K5') && m2ids.includes('K6'), 'M2 가 재현되지 않았다 — ①은 닫힌 record 를 거르고 있지 않다');

console.log('check-delete-complaint-sync OK (① 대상찾기 9 · ② 중복표시 8 · 설계 5 · 머테이션 2)');
