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
const { _lookbackDates } = createRequire(import.meta.url)('../functions/weather.js');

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
