// 주간 취합 계산(functions/weekly.js) 검사 — 본사 청사진 2단계(AI 없이)
//
//   node scripts/check-weekly.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-weekly.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//
// 순수 함수라 원문 모듈을 그대로 불러 돌린다(가짜 의존성 없음). 날짜는 주를 인자로 넘기므로 실행일과 무관(§8-11).
// 픽스처 = 데모 '예시빌딩' 일지·민원을 2026-11-09(월)~15(일) 주에 놓은 것(실제 현장 내용 아님).
// 지키는 것:
//   W1 업무표: 그 주(월~일) 일지 줄 + 민원만 · 글머리 벗김 · 날짜순 · 원문 위치(logId·줄) 를 붙인다
//   W2 분야: 설비 4분야(장치가 설비를 정함 — 기계실 유도등 = 소방) · 순찰·경비 · 민원
//   W3 다음 주 확인: '불렀·잡았·재점검 요청·원인 못 찾음' 은 올리고, 끝맺은 말('완료')이 있으면 안 올린다 · 이 주 전 미완료 민원도(며칠째)
//   W4 반복: 같은 곳+같은 증상이 두 주 이상 → '4층 누수' 3주째(10/27 처음) · 한 주 안의 두 번은 반복이 아니다
//   W5 집계: 평일 빈 날 · 사진 수 · 주 시작이 월요일이 아니면 거절
//   W6 ★낱말 표 한 쌍: 설비 4분야·장치 표가 today.js 와 같다(한쪽만 고치면 본사와 현장이 다르게 가른다)
//   F1~F6 문제 예측(buildForecast · 2026-12-25): 7일 넘게 지나 다시 적힌 것만 센다 · 고친 줄은 닫을 뿐 · '누수 없음'은 난 것이 아니다 ·
//      같은 층 다른 설비 고장은 다른 건 · 90일/45일 창 · 차례
import { readFileSync } from 'node:fs';
import { readTodaySrc } from './lib/today-src.mjs';

const SRC = readFileSync(new URL('../functions/weekly.js', import.meta.url), 'utf8');
const TODAY = readTodaySrc();
const MUTATE = process.argv.includes('--mutate');

const MUTS = [
    ['끝맺은 말을 안 봄', 'OPEN_RE.test(text) && !DONE_RE.test(text)', 'OPEN_RE.test(text)', ['W3']],
    ['한 주 안의 두 번도 반복으로', 'if (distinct.size < 2 ||', 'if (distinct.size < 1 ||', ['W4']],
    ['일요일을 주에서 뺌', 'const inWeek = (d) => d >= start && d <= end;', 'const inWeek = (d) => d >= start && d < end;', ['W1']],
    ['장치보다 놓인 곳을 먼저', 'if (dev.length === 1) return dev[0][0];', '', ['W2']],
    ['이 주 전 미완료 민원을 안 올림', 'else if (open && c.date < start)', 'else if (false)', ['W3']],
    ['글머리를 안 벗김', '.replace(/^[-·•*]\\s*/, "")', '', ['W1']],
    ['낱말 표를 한쪽만 고침', '"냉방", "에어컨"', '"냉방"', ['W6']],
    ['며칠에 걸친 한 건을 여러 번으로', 'ROUND_GAP = 7', 'ROUND_GAP = 1', ['F1']],
    ['고친 줄도 새 번으로', ' && !(o.done && pending)', '', ['F2']],
    ["'누수 없음'도 난 것으로", 'clear: CLEAR_RE.test(text)', 'clear: false', ['F3']],
    ['같은 층 고장을 한데 묶음', 'OBJECT_SYMPTOM.test(key) ? key + "|" + field : key', 'key', ['F4']],
    ['오래 조용한 것도 올림', 'STILL_DAYS = 45', 'STILL_DAYS = 90', ['F5']],
    ['모르는 것을 끝난 일로', 'closed: !open && (!pending || !!seen[seen.length - 1].complaint)', 'closed: !open', ['F2']],
    ['차례를 최근 순으로', 'b.times - a.times || b.open - a.open', 'b.open - a.open', ['F6']],
];

function load(src) {
    const mod = { exports: {} };
    new Function('require', 'exports', 'module', src)(() => { throw new Error('의존성 없음이어야 한다'); }, mod.exports, mod);
    return mod.exports;
}
// today.js 의 배열 상수를 글자 그대로 꺼내 값으로 — 주석·공백과 무관하게 같은 값인지 본다
const constOf = (src, name) => {
    const m = src.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\r?\\n\\]);`));   // 끝 = 줄 첫머리의 '];' (CRLF 저장소 — §8-9)
    return m ? new Function(`return ${m[1]}`)() : null;
};

const LOGS = [
    { id: 'l-1027', date: '2026-10-27', content: '4층 복도 천장에서 누수 흔적을 처음 확인하여 사진으로 기록해 두었습니다.', photoCount: 1 },
    { id: 'l-1109', date: '2026-11-09', content: '승강기 정기점검에 입회하였으며 1호기 도어 센서 감도를 조정하였습니다.\r\n1층 공용화장실 대변기 급수관 누수로 밸브를 잠그고 설비 업체를 불렀습니다.', photoCount: 1 },
    { id: 'l-1111', date: '2026-11-11', content: '402호 학원 천장 누수 건으로 상부 502호 입회하에 배관을 점검하였으나 원인을 찾지 못하였습니다.\n누수 탐지 업체 방문을 11월 17일로 잡았습니다.', photoCount: 0 },
    { id: 'l-1112', date: '2026-11-12', content: '옥상 배수구 낙엽과 토사를 제거하고 우수관이 막히지 않았는지 확인하였습니다.\n5층 사무실 출입카드 2매를 추가 발급하였습니다.\n기계실 출입문 유도등 미점등, 교체 요청하여 교체 완료\n기계실 센서등 1개 교체함', photoCount: 2 },
    { id: 'l-1113', date: '2026-11-13', content: '- 오전 8시 30분 전 층 순찰을 실시하였으며 특이사항은 없었습니다.\n- 4층 복도 천장 누수 흔적이 다시 보여 배관 업체에 재점검을 요청하였습니다.', photoCount: 0 },
    { id: 'l-1115', date: '2026-11-15', content: '주말 순찰 이상 없음', photoCount: 0 },
    { id: 'l-1116', date: '2026-11-16', content: '다음 주 일지 — 이 주에 들어오면 안 된다', photoCount: 3 },
];
const COMPLAINTS = [
    { id: 'c-1020', date: '2026-10-20', title: '주차장 차단기 고장', content: '주차장 차단기 고장', status: '접수' },
    { id: 'c-1101', date: '2026-11-01', title: '4층 복도 천장 누수 흔적 재발', content: '배관 업체 재점검 요청', status: '처리중' },
    { id: 'c-1104', date: '2026-11-04', title: '1층 화장실 물 계속 흐름', content: '급수 밸브 교체 완료', status: '완료' },
    { id: 'c-1111', date: '2026-11-11', title: '402호 학원 천장 누수', content: '상부 502호 배관 점검 요청', status: '처리중' },
    { id: 'c-nodate', title: '날짜 없는 옛 민원', content: 'x', status: '접수' },
];

function run(src) {
    const m = load(src);
    const checks = [];
    const ok = (name, cond, detail) => checks.push([name, !!cond, detail]);
    const w = m.buildWeekly({ start: '2026-11-09' }, LOGS, COMPLAINTS);
    const rows = w.rows, byText = (s) => rows.find((r) => r.text.includes(s)) || {};

    // W1
    ok('W1 주 = 11/09~11/15', w.week.start === '2026-11-09' && w.week.end === '2026-11-15', w.week);
    ok('W1 그 주 일지 줄 11 + 민원 1 · 다음 주·지난주는 빠진다', rows.length === 12 && !rows.some((r) => r.date < '2026-11-09' || r.date > '2026-11-15'), rows.map((r) => r.date));
    ok('W1 일요일(11/15) 줄도 들어온다', rows.some((r) => r.date === '2026-11-15'), rows.map((r) => r.date));
    ok('W1 날짜순', rows.every((r, i) => !i || rows[i - 1].date <= r.date), rows.map((r) => r.date));
    ok('W1 글머리(- ) 벗김 · CRLF 줄도 나뉨', byText('전 층 순찰').text.startsWith('오전') && byText('급수관').text.startsWith('1층'), [byText('전 층 순찰').text, byText('급수관').text]);
    ok('W1 원문 위치 — 일지 id · 줄 번호', JSON.stringify(byText('재점검을 요청').source) === JSON.stringify({ kind: 'logs', id: 'l-1113', line: 1 }), byText('재점검을 요청').source);

    // W2
    ok('W2 승강기 · 급수관=기계설비 · 출입카드=경비 · 순찰', byText('도어 센서').field === '승강기' && byText('급수관').field === '기계설비'
        && byText('출입카드').field === '경비' && byText('전 층 순찰').field === '순찰', rows.map((r) => [r.text.slice(0, 8), r.field]));
    // 유도등은 낱말 순서로도 소방이 먼저 걸린다 — 장치 규칙이 있어야만 갈리는 건 '기계실 센서등'(낱말 순서로는 기계설비)
    ok('W2 ★장치가 설비를 정한다 — 기계실 유도등=소방설비 · 기계실 센서등=전기설비', byText('유도등').field === '소방설비' && byText('센서등').field === '전기설비', [byText('유도등').field, byText('센서등').field]);
    const cRow = rows.find((r) => r.source.kind === 'complaints') || {};
    ok('W2 민원은 분야 민원 · 상태 그대로', cRow.field === '민원' && cRow.status === '처리중' && cRow.text === '402호 학원 천장 누수', cRow);

    // W3
    const fu = w.followUps.map((f) => f.text);
    ok('W3 업체 불렀음 · 원인 못 찾음 · 방문 잡음 · 재점검 요청 · 처리중 민원 → 다음 주 확인', ['급수관', '원인을 찾지', '방문을 11월 17일로', '재점검을 요청', '402호 학원 천장 누수'].every((s) => fu.some((t) => t.includes(s))), fu);
    ok("W3 ★'교체 요청 … 교체 완료' 는 끝난 일이라 안 올린다 · 순찰 이상 없음도", !fu.some((t) => t.includes('유도등')) && !fu.some((t) => t.includes('순찰')), fu);
    const old = w.followUps.filter((f) => f.date < '2026-11-09');
    ok('W3 이 주 전 미완료 민원(11/01 처리중 · 10/20 접수)도 며칠째와 함께 · 완료 민원은 안', old.length === 2 && old.find((f) => f.source.id === 'c-1020')?.ageDays === 26 && !w.followUps.some((f) => f.source.id === 'c-1104'), old);

    // W4
    const rep = w.repeats;
    ok("W4 '4층 누수' 3주째 — 10/27 처음 · 11/01 민원 · 11/13", rep.length === 1 && rep[0].key === '4층 누수' && rep[0].weeks === 3
        && rep[0].dates.join() === '2026-10-27,2026-11-01,2026-11-13', rep);
    ok('W4 한 주 안의 두 번(402호 일지·민원 같은 주)은 반복이 아니다', !rep.some((r) => r.key.startsWith('402호')), rep.map((r) => r.key));

    // W5
    ok('W5 평일 빈 날 1(11/10) · 사진 3장(다음 주 사진은 안 셈)', w.counts.emptyWeekdays === 1 && w.counts.photos === 3 && w.counts.lines === 11 && w.counts.complaints === 1, w.counts);
    let threw = false; try { m.buildWeekly({ start: '2026-11-10' }, [], []); } catch { threw = true; }
    ok('W5 주 시작이 월요일이 아니면 거절(11/10 화요일)', threw, threw);

    // W6
    const tf = constOf(TODAY, 'FACILITY_ALIAS'), td = constOf(TODAY, 'DEVICE_FACILITY');
    ok('W6 ★설비 4분야 낱말 표 = today.js FACILITY_ALIAS', tf && JSON.stringify(tf) === JSON.stringify(m.FACILITY_ALIAS), { today: tf && tf.map(([k, v]) => k + v.length), weekly: m.FACILITY_ALIAS.map(([k, v]) => k + v.length) });
    ok('W6 ★장치 표 = today.js DEVICE_FACILITY', td && JSON.stringify(td) === JSON.stringify(m.DEVICE_FACILITY), td);

    // F — 오늘 = 2026-12-25 로 넘긴다(실행일과 무관)
    const L = (date, content) => ({ id: 'l' + date, date, content }), C = (date, title, status) => ({ id: 'c' + date, date, title, content: '', status });
    const fc = (logs, complaints = []) => m.buildForecast('2026-12-25', logs, complaints);
    ok('F1 사흘에 걸친 한 건(12/01 발견 · 12/02 업체 · 12/04 확인)은 한 번이라 안 올린다', fc([L('2026-12-01', '4층 누수 발견'), L('2026-12-02', '4층 누수 업체 호출'), L('2026-12-04', '4층 누수 부위 확인')]).length === 0,
        fc([L('2026-12-01', '4층 누수 발견'), L('2026-12-02', '4층 누수 업체 호출'), L('2026-12-04', '4층 누수 부위 확인')]));
    const three = fc([L('2026-12-01', '4층 누수 발견'), L('2026-12-24', '- 4층 천장 누수 재점검 요청')], [C('2026-12-13', '4층 복도 천장 누수 재발', '처리중')])[0] || {};
    ok('F1 7일 넘게 지나 다시 적히면 센다 — 3번 · 12일·11일 간격 · 안 끝남 · 근거 3줄(일지 줄 위치까지)', three.times === 3 && three.gaps?.join() === '12,11' && three.open && !three.refixed
        && three.evidence.length === 3 && three.evidence[1].source.kind === 'complaints' && three.evidence[2].source.line === 0 && three.evidence[2].text.startsWith('4층'), three);
    ok('F2 ★고쳤다는 줄은 열린 건을 닫을 뿐 — 발견 11일 뒤 수리 완료는 되풀이가 아니다', fc([L('2026-12-01', '3층 누수 발견'), L('2026-12-12', '3층 누수 수리 완료')]).length === 0, fc([L('2026-12-01', '3층 누수 발견'), L('2026-12-12', '3층 누수 수리 완료')]));
    const re = fc([L('2026-11-20', '3층 누수 발견'), L('2026-11-25', '3층 누수 수리 완료'), L('2026-12-15', '3층 누수 다시 보임')])[0] || {};
    ok('F2 고친 뒤 다시 나면 그렇게 적는다 — 2번 · refixed', re.times === 2 && re.refixed === true, re);
    const quiet = fc([L('2026-11-25', '2층 방음문 고장, 수리 완료'), L('2026-12-11', '2층 방음문 고장났다고 해서 업체 연결해 드림')])[0] || {};
    const ended = fc([L('2026-11-25', '2층 방음문 고장, 수리 완료'), L('2026-12-11', '2층 방음문 고장, 수리 완료')])[0] || {};
    ok('F2 끝냈다는 기록이 없으면 끝났다고 적지 않는다(open·closed 둘 다 아님) · 있으면 closed', quiet.open === false && quiet.closed === false && ended.closed === true && three.closed === false, [quiet, ended]);
    ok("F3 ★'누수 없음 · 이상 없음 · 이상무 · 재발하지 않음' 은 난 것이 아니다", fc([L('2026-11-10', '5층 누수 점검, 이상 없음'), L('2026-11-20', '5층 누수 없음 확인'), L('2026-12-01', '5층 누수 이상무'), L('2026-12-20', '5층 누수 재발하지 않음')]).length === 0, 0);
    ok("F3 '원인을 알 수 없음 · 멈추지 않아' 는 난 것이다(없·않 글자만 보고 빼지 않는다)", fc([L('2026-12-01', '402호 누수 원인을 알 수 없음'), L('2026-12-15', '402호 누수가 멈추지 않아 업체 호출')])[0]?.times === 2, fc([L('2026-12-01', '402호 누수 원인을 알 수 없음')]));
    ok('F4 같은 2층이라도 조명 고장과 에어컨 고장은 다른 건', fc([L('2026-12-01', '2층 복도등 고장'), L('2026-12-15', '2층 에어컨 고장')]).length === 0 && fc([L('2026-12-01', '2층 복도등 고장'), L('2026-12-15', '2층 복도등 고장')])[0]?.field === '전기설비', 0);
    ok('F5 90일보다 오래된 기록 · 45일 넘게 조용한 곳 · 앞날 날짜는 안 본다', fc([L('2026-09-01', '1층 누수 발견'), L('2026-12-20', '1층 누수 발견')]).length === 0
        && fc([L('2026-10-10', '6층 누수 발견'), L('2026-11-05', '6층 누수 발견')]).length === 0 && fc([L('2026-12-20', '7층 누수 발견'), L('2027-01-05', '7층 누수 발견')]).length === 0 && fc([{ id: 'x', content: '1층 누수' }], [{ id: 'y' }]).length === 0, 0);
    const order = fc([L('2026-11-20', '1층 누수 발견'), L('2026-12-01', '1층 누수 발견'), L('2026-12-10', '1층 누수 발견'), L('2026-12-12', '8층 악취 심함\n9층 소음 업체 호출'), L('2026-12-22', '8층 악취 심함\n9층 소음 업체 호출')]).map((x) => x.key);
    ok('F6 차례 = 되풀이 많은 것 → 안 끝난 것 → 최근', order.join() === '1층 누수,9층 소음,8층 악취', order);
    return checks;
}

function main() {
    if (!MUTATE) {
        const checks = run(SRC);
        let bad = 0;
        for (const [name, pass, detail] of checks) {
            if (!pass) bad++;
            console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : '\n      ' + JSON.stringify(detail).slice(0, 500)}`);
        }
        console.log(`\n  ${bad ? '★' + bad + '건 실패' : '전부 통과'} (${checks.length}항목)`);
        process.exitCode = bad ? 1 : 0;
        return;
    }
    let missed = 0;
    for (const [name, from, to, heads] of MUTS) {
        const hit = SRC.includes(from);
        let red = [];
        if (hit) {
            try { red = run(SRC.replace(from, to)).filter(([n, pass]) => heads.some((h) => n.startsWith(h + ' ')) && !pass).map(([n]) => n); }
            catch (e) { red = [`실행 오류: ${e.message}`]; }
        }
        const caught = hit && red.length > 0;
        if (!caught) missed++;
        console.log(`${caught ? '잡힘' : '★놓침'}  머테이션 ${name}${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  ${red.join(' / ') || '없음'}`);
    }
    console.log(`\n  ${missed ? '★' + missed + '개 머테이션을 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
    process.exitCode = missed ? 1 : 0;
}
main();
