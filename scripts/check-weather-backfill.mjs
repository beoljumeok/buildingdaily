// 매일 자동 날씨 기록 점검 — 실행: node scripts/check-weather-backfill.mjs
//
// 왜 이 검사가 있나: 관리일지의 날씨는 "그날 비가 왔다"를 뒤늦게 세우는 증빙이다.
//   예전엔 소장이 일지를 '열어야' 붙었고, 그래서 주말·공휴일·부재일이 통째로 비었다.
//   지금은 매일 07시(KST) backfillWeather 가 대신 채운다. 이 검사가 지키는 것은 두 가지:
//     ① 날짜가 밀리지 않는가 (UTC로 세면 07시 실행은 하루가 통째로 밀린다)
//     ② 날씨 문서가 workLogs 를 오염시키지 않는가
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const ROOT = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');
const { _lookbackDates, _parseAsosItem, _parseHourRow } = createRequire(import.meta.url)('../functions/weather.js');

// ── ⓪ 기상청 응답 해석 (2026-12-10 실측 모양) ────────────────────────
// 다음 날 07시의 미확정 행: 기온·강수 전부 빈 문자열. 저장하면 "맑음/흐림·기온 없음"으로 굳는다.
assert.strictEqual(_parseAsosItem({ tm: '2026-12-07', avgTa: '', minTa: '', maxTa: '', sumRn: '' }, '108'), null,
    '★미확정 빈 행을 날씨로 받았다 — 비 온 날이 "맑음/흐림"으로 영구 저장된다');
const rainy = _parseAsosItem({ avgTa: '9.5', minTa: '6.0', maxTa: '12.8', sumRn: '27.0' }, '108');
assert.strictEqual(rainy.summary, '비 27mm'); assert.strictEqual(rainy.ta, 9.5);
// "0.0" = 0.1mm 미만 강수(빈 값이 '안 옴') — 12-09 종일 비가 왔는데 sumRn 은 "0.0" 이었다
assert.strictEqual(_parseAsosItem({ avgTa: '6.8', minTa: '6.1', maxTa: '7.3', sumRn: '0.0' }, '108').summary, '비(0.1mm 미만)');
assert.strictEqual(_parseAsosItem({ avgTa: '9.1', minTa: '5.8', maxTa: '13.0', sumRn: '' }, '108').summary, '맑음/흐림');

// 당일 시간 관측(kma_sfctm2) — 실제 응답 행(46칸). 결측 = -9.0, RN_DAY 0.0 = 미량
const row = (tm, ta, rnDay, ca) => `#7777\n${tm}  112  32  2.1  -9  -9.0  -9  1015.2 1016.1  -9  -9.0  ${ta}  1.0  90  6.0  -9.0  ${rnDay}  -9.0  -9.0  -9.0  -9.0  -9.0 61 -9 01  ${ca}  10  5 St  -9 -9 -9  100  0.0  0.0  -9  5.0  5.0  5.0  5.0  5.0  -9  -9.0 -9 1 4\n#7777END`;
const live = _parseHourRow(row('202612101000', '4.0', '6.9', '10'));
assert.deepStrictEqual([live.summary, live.ta, live.live], ['비 6.9mm(10시 관측)', 4, true]);
assert.strictEqual(_parseHourRow(row('202612091500', '7.2', '0.0', '10')).summary, '비(0.1mm 미만)(15시 관측)');
assert.strictEqual(_parseHourRow(row('202612021500', '15.3', '-9.0', '8')).summary, '구름많음(15시 관측)', '비 안 온 날(-9.0)을 비로 읽었다');
assert.strictEqual(_parseHourRow(row('202612040600', '3.5', '-9.0', '2')).summary, '맑음(6시 관측)');
const miss = _parseHourRow(row('202612021500', '-9.0', '-9.0', '8'));
assert.deepStrictEqual([miss.ta, miss.rn], [null, 0], '결측(-9.0)을 -9℃ / -9mm 로 읽었다');
assert.strictEqual(_parseHourRow('#7777\n#7777END'), null, '빈 응답(정시 직후)을 관측으로 읽었다');
// ★잠정값은 저장하지 않는다(관문 4) — 화면의 fetchWeather 가 live 를 걸러야 한다
const fw = read('public/js/features/stdlog.js');
const fwBody = fw.slice(fw.indexOf('async function fetchWeather'), fw.indexOf('function renderSummary'));
assert.ok(fwBody.indexOf('data.weather.live) return') > -1 && fwBody.indexOf('data.weather.live) return') < fwBody.indexOf(".set("),
    '★당일 잠정 날씨를 weatherLog 에 저장한다 — 비가 더 와도 낮 시각 값으로 굳는다');

// ── ① KST 날짜 계산 ──────────────────────────────────────────────────
// 2026-08-22 07:00 KST = 2026-08-21 22:00 UTC. 이 시각에 UTC로 세면 '어제'가 8/20이 되어
// 8/21이 영영 안 채워진다. 실행 시각이 바로 이 구간(07시)이라 이론적 함정이 아니다.
const at0700 = Date.parse('2026-08-21T22:00:00Z');
const d = _lookbackDates(at0700);
assert.strictEqual(d[0], '2026-08-21', `07시 실행의 '어제'가 밀렸다 — 받은 값 ${d[0]}`);
assert.strictEqual(d.length, 7, '되짚는 날짜 수가 7일이 아니다');
assert.strictEqual(d.at(-1), '2026-08-15', `가장 오래된 날짜가 어긋났다 — ${d.at(-1)}`);
assert.ok(!d.includes('2026-08-22'), '오늘이 포함됐다 — ASOS 일자료는 익일 확정이라 항상 빈 응답이다');

// 자정 직후에도 밀리지 않는가 (00:30 KST = 전날 15:30 UTC)
const at0030 = _lookbackDates(Date.parse('2026-08-21T15:30:00Z'));
assert.strictEqual(at0030[0], '2026-08-21', `자정 직후 '어제'가 어긋났다 — ${at0030[0]}`);

// 월·연 경계에서 날짜가 깨지지 않는가
const newYear = _lookbackDates(Date.parse('2025-12-31T22:00:00Z'));   // 2026-01-01 07:00 KST
assert.strictEqual(newYear[0], '2025-12-31', `연 경계에서 밀렸다 — ${newYear[0]}`);
assert.strictEqual(newYear.at(-1), '2025-12-25', `연 경계 끝이 밀렸다 — ${newYear.at(-1)}`);

// ── ② 쓰기 경로 ──────────────────────────────────────────────────────
const w = read('functions/weather.js');
// 주석을 걷고 본다 — 이 파일의 주석에는 "workLogs 에 넣지 않는다"가 일부러 적혀 있다.
const wCode = w.replace(/^\s*\/\/.*$/gm, '');
assert.ok(/weatherLog\/\$\{date\}/.test(wCode), '백필이 weatherLog 경로에 쓰지 않는다');
assert.ok(!/workLogs/.test(wCode),
    '★날씨를 workLogs 에 쓰고 있다 — 내용 없는 일지 문서가 매일 생기면\n'
    + '  본사 관제뷰의 "N일째 기록 없음" 판정이 영구히 무력해진다');
assert.ok(/snap\.exists && snap\.get\("v"\) === WEATHER_V/.test(wCode),
    '이미 있는 날짜를 건너뛰지 않는다 — 매일 전량 재조회하면 API 쿼터가 샌다');
// 저장본 판이 찍혀야 '한 번 고치고 그만'이 된다 — 안 찍으면 낡은 판 재조회가 영원히 반복된다
assert.ok(/v: WEATHER_V/.test(wCode), '저장할 때 형식 판(v)을 안 찍는다 — 자가치유가 무한 반복이 된다');
// 빈 값을 0으로 읽으면 8월에 "0℃" 가 찍힌다(2026-08-26 실사용 신고)
assert.ok(/if \(t === ""\) return null;/.test(wCode),
    '★빈 값을 0으로 읽는다 — Number("") 는 NaN 이 아니라 0 이라 기온이 0℃ 로 찍힌다');
assert.ok(/timeZone: "Asia\/Seoul"/.test(wCode), '스케줄 시간대가 KST가 아니다');

// ── ③ 화면 읽기 사슬 ─────────────────────────────────────────────────
// 일지 문서에 박힌 옛 값 → weatherLog → (과거 날짜면) 서버 조회. 하나라도 끊기면
// "예전 일지는 나오는데 지난주가 빈다" 같은 증상이 된다.
const s = read('public/js/features/stdlog.js');
assert.ok(/logDoc\?\.weather/.test(s), '일지 문서에 박힌 옛 날씨를 안 읽는다');
assert.ok(/aptCol\('weatherLog'\)\.doc\(date\)\.get\(\)/.test(s), 'weatherLog 를 안 읽는다');
assert.ok(/aptCol\('weatherLog'\)\.doc\(date\)\.set\(/.test(s), '조회 결과를 weatherLog 에 저장하지 않는다');
assert.ok(!/logRef/.test(s.slice(s.indexOf('async function fetchWeather'), s.indexOf('function renderSummary'))),
    'fetchWeather 가 아직 일지 문서에 의존한다 — 일지 없는 날은 저장이 안 된다');

// ── ④ 보안규칙이 weatherLog 를 덮는가 ────────────────────────────────
// 새 컬렉션이라 규칙에 이름이 없다. 포괄 규칙이 덮으므로 규칙 변경은 불필요하지만,
// 누가 포괄 규칙을 좁히면 화면에서 날씨가 조용히 사라진다.
const r = read('firestore.rules');
assert.ok(/match \/apartments\/\{aptId\}\/\{document=\*\*\}\s*\{\s*\n\s*allow read: if isAptMember\(aptId\)/.test(r),
    'apartments 포괄 읽기 규칙이 사라졌다 — weatherLog 읽기가 막혀 날씨가 빈칸이 된다');
assert.ok(/match \/apartments\/\{aptId\}\/\{col\}\/\{docId\}/.test(r),
    'apartments 포괄 쓰기 규칙이 사라졌다 — 화면에서 조회한 날씨를 저장하지 못한다');

console.log('check-weather-backfill OK — KST 날짜(07시·자정·연말) · weatherLog 격리 · 읽기 사슬 · 규칙 포괄');
