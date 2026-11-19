// 본사 주간 취합 요약(public/js/features/weeklySummary.js) — 근거·숫자 검사가 실제로 거르는지
//   node scripts/check-weekly-summary.mjs     (모델을 부르지 않는다 — 모델 답 모양을 직접 만들어 넣는다)
import assert from 'node:assert';
import { weeklyEvidence, weeklyPrompt, groundSummary } from '../public/js/features/weeklySummary.js';

async function main() {
    const r = {
        week: { start: '2026-11-09', end: '2026-11-15' },
        rows: [
            { date: '2026-11-12', field: '시설', text: '4층 복도 누수 현장 확인', open: true, source: { kind: 'logs', id: 'l1', line: 0 } },
            { date: '2026-11-14', field: '민원', text: '주차장 소음', status: '처리중', open: true, source: { kind: 'complaints', id: 'c1' } },
            { date: '2026-11-14', field: '정기', text: '승강기 일상 점검', open: false, source: { kind: 'logs', id: 'l2', line: 1 } },
        ],
        followUps: [
            { date: '2026-11-12', text: '4층 복도 누수 현장 확인', status: '', source: { kind: 'logs', id: 'l1', line: 0 } },   // 업무표와 같은 줄 — 두 번 안 싣는다
            { date: '2026-10-20', text: '지하 배수 냄새', status: '처리중', ageDays: 26, source: { kind: 'complaints', id: 'c0' } },
        ],
        repeats: [{ key: '4층 누수', weeks: 3, dates: ['2026-10-28', '2026-11-04', '2026-11-12'], sources: [{ kind: 'logs', id: 'l0' }] }],
    };
    const items = weeklyEvidence(r);
    assert.equal(items.length, 5, '업무표 3 + 남은 민원 1(같은 줄 1은 뺌) + 반복 1');
    assert.deepEqual(items.map(i => i.n), [1, 2, 3, 4, 5]);
    assert.match(items[0].text, /^11월 12일\(목\) · 시설 · 4층 복도 누수 현장 확인 · 이어질 일$/);
    assert.match(items[4].text, /반복 · 4층 누수 · 3주째 · 10\/28, 11\/4, 11\/12/);
    const prompt = weeklyPrompt('예시빌딩', r, items);
    for (const must of ['원본에 있는 날짜·수량', '새로 지어내지 않는다', '근거가 없는 줄은 쓰지 않는다', '[5] 반복', '"refs"']) assert(prompt.includes(must), `프롬프트에 '${must}' 없음`);

    const raw = JSON.stringify({ lines: [
        { text: '4층 복도 누수 3주째 반복 · 업체 재점검 필요', refs: [1, 5] },           // 통과(3 은 [5] 반복 근거에 있음)
        { text: '주차장 소음 민원 처리 중', refs: [2] },                                  // 통과
        { text: '지하 배수 냄새 민원 30일째 미해결', refs: [4] },                          // ★지어낸 숫자(30 — 원문은 26) → 버림
        { text: '승강기 일상 점검 완료', refs: [] },                                       // ★근거 없음 → 버림
        { text: '**12월 2일** 업체 방문 예정', refs: [1] },                                // ★없는 날짜(12·2) → 버림
        { text: '민원 2건 처리 중', refs: [2, 4] },                                        // 통과(2 = 근거 개수)
    ] });
    const out = groundSummary(raw, items);
    assert.deepEqual(out.map(o => o.text), ['4층 복도 누수 3주째 반복 · 업체 재점검 필요', '주차장 소음 민원 처리 중', '민원 2건 처리 중']);
    assert.deepEqual(out[0].refs.map(x => x.source.id), ['l1', 'l0'], '근거 → 원문 열쇠');
    assert.equal(groundSummary('{"lines":[{"text":"범위 밖","refs":[9]}]}', items).length, 0, '없는 번호');
    assert.equal(groundSummary('모델이 JSON 을 깨뜨림', items).length, 0, '깨진 답은 빈 요약(화면이 멎지 않는다)');
    assert.equal(groundSummary('```json\n{"lines":[{"text":"주차장 소음 민원 처리 중","refs":[2]}]}\n```', items).length, 1, '코드 울타리 벗김');
    assert.equal(groundSummary(JSON.stringify({ lines: Array(5).fill({ text: '주차장 소음 처리 중', refs: [2] }) }), items).length, 3, '최대 3줄');
    console.log('check-weekly-summary: 전부 통과');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
