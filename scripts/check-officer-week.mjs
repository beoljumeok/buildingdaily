// 관리단 '이번 주' 계산 검사 — 실행: node scripts/check-officer-week.mjs [모델 경로]
//
// 왜 필요한가(운영 가이드 관문 #1): 새 필드가 있는 가짜 데이터로만 재면 옛 문서에서 화면이 망가진다.
//   그래서 운영에 실제로 있을 수 있는 '빈 칸' 모양을 일부러 넣는다 — 상태 없는 민원, 제목 없는 민원,
//   날짜가 비거나 깨진 민원, 내용이 빈 일지 문서(설비·사진만), 지운 자동 보수 이력(deleted 툼스톤),
//   완료 표시가 없는 법정점검, 결재 상태 칸이 없는 옛 결재.
//   ★화면이 실제로 쓰는 그 함수를 import 한다(사본 검사 금지). 인자로 다른 경로를 주면 그걸 잰다(머테이션용).
//   ★today 를 인자로 받는 순수 함수라 실행일과 무관하다 — 시계를 읽지 않으므로 날짜가 썩지 않는다(§8-11).
import assert from 'node:assert';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

async function main() {
    const modelPath = resolve(process.argv[2] || 'public/js/features/officerWeekModel.js');
    const { buildWeek, weekRange } = await import(pathToFileURL(modelPath).href);
    const { approvalStatus } = await import(pathToFileURL(resolve('public/js/features/approvalStatus.js')).href);

    // ① 한 주 = 월~일
    assert.deepStrictEqual(weekRange('2026-11-19'), { start: '2026-11-16', end: '2026-11-22' }, '목요일');
    assert.deepStrictEqual(weekRange('2026-11-16'), { start: '2026-11-16', end: '2026-11-22' }, '월요일');
    assert.deepStrictEqual(weekRange('2026-11-22'), { start: '2026-11-16', end: '2026-11-22' }, '일요일은 그 주의 끝');
    assert.deepStrictEqual(weekRange('2027-01-01'), { start: '2026-12-28', end: '2027-01-03' }, '해 넘김');

    const TODAY = '2026-11-19';   // 목요일
    const approvals = [
        { id: 'a1', title: '옥상 방수 지출품의', date: '2026-11-18', vpStatus: '승인', presStatus: '대기', rawData: { expTitle: '옥상 방수' } },
        { id: 'a2', title: '임시', status: '임시저장', vpStatus: '대기', presStatus: '대기' },
        { id: 'a3', title: '끝난 결재', vpStatus: '승인', presStatus: '승인' },
        { id: 'a4', title: '반려된 결재', vpStatus: '반려', presStatus: '대기' },
        { id: 'a5' },                                            // 옛 결재 — 상태 칸이 없다
    ];
    const complaints = [
        { id: 'c1', date: '2026-11-18', title: '503호 천장 누수', status: '처리중' },
        { id: 'c2', date: '2026-11-17', content: '첫 줄 제목\n둘째 줄은 안 나온다', status: '완료' },   // 제목 없음 → 본문 첫 줄
        { id: 'c3', date: '2026-11-16' },                                                              // 제목·본문·상태 다 없음
        { id: 'c4', date: '2026-10-02', title: '상태 칸 없는 옛 민원' },                              // ★status 없음 → 끝나지 않은 일
        { id: 'c5', date: '2026-10-01', title: '끝난 옛 민원', status: '완료' },
        { id: 'c6', date: '', title: '날짜 빈 민원', status: '처리중' },
        { id: 'c7', date: '2026-9-5', title: '날짜 깨진 민원', status: '신규' },
        { id: 'c8', date: '2026-11-30', title: '다음 주 날짜(잘못 적힘)', status: '신규' },
        { id: 'c9', date: '2026-11-10', title: 'x'.repeat(60), status: '처리중' },                    // 40자 자르기
        null,
    ];
    const maint = [
        { id: 'm1', date: '2026-11-19', name: '승강기 도어 롤러 교체', amount: 380000 },
        { id: 'm2', date: '2026-11-17', name: '', company: '', amount: 0, autoFromApproval: true },   // 결재 자동 생성분(빈 칸)
        { id: 'm3', date: '2026-11-18', name: '지운 자동 항목', deleted: true },                     // 툼스톤 — 안 보여야 한다
    ];
    const logs = [
        { date: '2026-11-15', content: '지난주 일요일' },          // 지난주 — 세지 않는다
        { date: '2026-11-16', content: '순찰 이상 없음' },
        { date: '2026-11-17', content: '', inspection: [{ facility: '승강기', status: '정상' }] },   // 내용 빈 문서 — 쓴 날 아님
        { date: '2026-11-19', content: '오늘 적은 일지' },
    ];
    const legal = [
        { name: '소방 종합정밀점검', date: '2026-12-01' },                     // D-12
        { name: '끝난 점검', date: '2026-11-25', completed: true },
        { name: '놓친 점검', date: '2026-08-11' },                             // 100일 지남 — 남긴다
        { name: '한참 뒤 점검', date: '2026-12-20' },                          // 31일 — 빠진다
        { name: '딱 30일', date: '2026-12-19' },
        { name: '날짜 없는 점검' },
        { date: '2026-11-19' },                                                // 이름 없음 → '법정 점검', 오늘
    ];
    const events = [
        { date: '2026-11-18', text: '어제 일정' },
        { date: '2026-11-21', text: '관리단 정기회의' },
        { date: '2026-12-03', text: '딱 14일' },
        { date: '2026-12-04', text: '15일 — 빠진다' },
    ];

    for (const role of ['president', 'vp']) {
        const w = buildWeek({ today: TODAY, role, approvals, complaints, maint, logs, legal, events });

        // ② 확인 부탁 = 결재함의 '내 차례'와 정확히 같다(같은 approvalStatus) — 임시저장은 빠진다
        const expectAsk = approvals.filter((a) => a.status !== '임시저장' && approvalStatus(a, role).myTurn).map((a) => a.id);
        assert.deepStrictEqual(w.ask.map((a) => a.id), expectAsk, `${role}: 확인 부탁이 결재함 '내 차례'와 다르다`);
        assert.ok(!w.ask.some((a) => ['a2', 'a3', 'a4'].includes(a.id)), `${role}: 임시저장·끝난·반려 결재가 확인 부탁에 섞였다`);

        // ③ 이번 주 특이사항 — 이번 주 민원 + 보이는 보수 이력, 최신순
        assert.deepStrictEqual(w.issues.map((i) => i.title),
            ['승강기 도어 롤러 교체', '503호 천장 누수', '첫 줄 제목', '보수 작업', '(제목 없음)'], `${role}: 특이사항 목록`);
        assert.ok(!w.issues.some((i) => i.title === '지운 자동 항목'), '지운 보수 이력(툼스톤)이 보인다');
        assert.strictEqual(w.issues.find((i) => i.title === '(제목 없음)').status, '신규', '상태 없는 민원은 신규로');

        // ④ 이어지는 일 — 상태 없는 옛 민원은 남고, 끝난 것·이번 주·미래 날짜는 빠진다. 날짜 없는 것은 맨 뒤
        assert.deepStrictEqual(w.carry.map((c) => c.title),
            ['상태 칸 없는 옛 민원', 'x'.repeat(40) + '…', '날짜 빈 민원', '날짜 깨진 민원'], `${role}: 이어지는 일`);
        assert.strictEqual(w.carry[0].days, 48, '접수 후 일수');
        assert.strictEqual(w.carry[2].days, null, '날짜 없으면 일수도 없다');

        // ⑤ 다가오는 일정 — 끝난·날짜 없는·31일 넘는 점검과 지난·15일 넘는 일정은 빠진다. 지난 점검은 남는다
        assert.deepStrictEqual(w.upcoming.map((u) => [u.title, u.dday]),
            [['놓친 점검', -100], ['법정 점검', 0], ['관리단 정기회의', 2], ['소방 종합정밀점검', 12], ['딱 14일', 14], ['딱 30일', 30]],
            `${role}: 다가오는 일정`);

        // ⑥ 평소 업무 — 내용 빈 일지는 쓴 날이 아니다. 오늘·지난주는 '기록 없는 날'에서 빠진다
        assert.deepStrictEqual(w.routine, { writtenDays: 2, missingDays: ['2026-11-17', '2026-11-18'], received: 3, resolved: 1 },
            `${role}: 평소 업무`);

        // ⑦ 주간 스트립 — 내용 빈 일지(17일)는 '미작성', 오늘 쓴 날은 '작성', 앞날은 future
        assert.deepStrictEqual(w.days.map((d) => d.state), ['done', 'miss', 'miss', 'done', 'future', 'future', 'future'], `${role}: 주간 스트립`);
        // ⑧ 타일 — 진행 중 민원은 상태 없는·날짜 빈·깨진 것을 다 세고 미래 날짜는 뺀다. 법정 점검은 지난 것이 먼저
        assert.strictEqual(w.kpi.open, 6, `${role}: 진행 중 민원 수`);
        assert.strictEqual(w.kpi.pending, w.ask.length, '결재 대기 타일 = 목록 수');
        assert.deepStrictEqual(w.kpi.legalNext, { title: '놓친 점검', dday: -100 }, '법정 점검 타일');
    }
    // ⑨ 결재 종류·경과일 — 종류 판정은 결재함과 같은 기준(rawData.expTitle → 지출)
    const pres = buildWeek({ today: TODAY, role: 'president', approvals });
    assert.deepStrictEqual(pres.ask.map((a) => [a.id, a.kind, a.days]), [['a1', '지출', 1], ['a5', '기안', null]], '결재 종류·경과일');
    assert.strictEqual(pres.kpi.oldest, 1, '최장 경과일(날짜 없는 건 제외)');

    // ⑦ 토·일은 '기록 없는 날'로 세지 않는다(일요일에 보면 월~금만)
    const sun = buildWeek({ today: '2026-11-22', role: 'vp' });
    assert.deepStrictEqual(sun.routine.missingDays, ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20'], '주말 제외');
    assert.deepStrictEqual(sun.days.map((d) => d.state), ['miss', 'miss', 'miss', 'miss', 'miss', 'off', 'today'], '일요일 스트립');
    // ⑧ 월요일 아침엔 아직 지난 날이 없다
    assert.deepStrictEqual(buildWeek({ today: '2026-11-16', role: 'vp' }).routine.missingDays, [], '월요일');
    // ⑨ 아무 데이터도 없을 때 깨지지 않는다
    const empty = buildWeek({ today: TODAY, role: 'president' });
    assert.deepStrictEqual([empty.ask, empty.issues, empty.carry, empty.upcoming].map((a) => a.length), [0, 0, 0, 0], '빈 데이터');

    // ⑬ 지난주(weekOf) — 그 주에 있었던 일만. today 는 진짜 오늘이라 요일 칸에 '오늘·앞날'이 없다
    const past = buildWeek({ today: TODAY, weekOf: '2026-11-12', role: 'president', complaints, legal, events,
        approvals: [
            { id: 'p1', title: '지난주 지출', date: '2026-11-10', vpStatus: '승인', presStatus: '승인', rawData: { expTitle: 'x' } },
            { id: 'p2', title: '지난주 기안', date: '2026-11-14', vpStatus: '승인', presStatus: '대기' },
            { id: 'p3', title: '지난주 임시', date: '2026-11-11', status: '임시저장' },
            { id: 'p4', title: '이번 주 결재', date: '2026-11-17' },
            { id: 'p5', title: '날짜 없는 옛 결재' },
        ],
        maint: [...maint, { id: 'm4', date: '2026-11-13', name: '지난주 배수펌프' }],
        logs: [...logs, { date: '2026-11-10', content: '화요일' }] });
    assert.deepStrictEqual([past.start, past.end], ['2026-11-09', '2026-11-15'], '지난주 범위');
    assert.deepStrictEqual(past.submitted.map((a) => [a.id, a.kind, a.statusText, a.done]),
        [['p2', '기안', '결재 요청', false], ['p1', '지출', '최종 승인', true]], '올라온 결재 — 그 주·임시저장 제외·최신순');
    assert.deepStrictEqual(past.issues.map((i) => i.title), ['지난주 배수펌프', 'x'.repeat(40) + '…'], '지난주 민원·보수');
    assert.deepStrictEqual(past.days.map((d) => d.state), ['miss', 'done', 'miss', 'miss', 'miss', 'off', 'done'], '지난주 스트립');
    assert.deepStrictEqual(past.routine, { writtenDays: 2, missingDays: ['2026-11-09', '2026-11-11', '2026-11-12', '2026-11-13'], received: 1, resolved: 0 },
        '지난주 평소 업무');
    assert.strictEqual(buildWeek({ today: TODAY, role: 'vp' }).start, '2026-11-16', 'weekOf 생략 = 이번 주');

    // ⑭ 한 건 보기 — 줄마다 원본 문서 id 가 실려야 펼쳤을 때 그 문서를 찾는다(종류+id 로 찾는다)
    const w14 = buildWeek({ today: TODAY, role: 'vp', complaints, maint });
    assert.deepStrictEqual(w14.issues.map((i) => `${i.kind}:${i.id}`), ['보수:m1', '민원:c1', '민원:c2', '보수:m2', '민원:c3'], '특이사항 줄의 종류·id');
    assert.deepStrictEqual(w14.carry.map((c) => c.id), ['c4', 'c9', 'c6', 'c7'], '진행 중 줄의 id');

    console.log('PASS check-officer-week — 14묶음 (주 경계 · 결재 대기=결재함 · 민원·보수 · 진행 중 · 일정 · 평소 업무 · 주간 스트립 · 타일 · 결재 종류 · 주말 · 월요일 · 빈 데이터 · 지난주 · 한 건 보기 id)');
}

main().catch((e) => { console.error('FAIL', e.message); process.exitCode = 1; });
