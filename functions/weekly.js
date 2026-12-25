// 주간 취합 계산 — 순수 함수(파이어베이스 의존 없음). 본사 청사진 §5-2-1 의 ①②④⑥(AI 없이 도는 부분).
//   입력 = 한 현장의 일지·민원(본사 DTO 모양) + 주(월~일). 출력 = 업무표 · 다음 주 확인 후보 · 반복 · 집계.
//   ★AI 를 쓰지 않는다. 분야·이어질 일·반복은 낱말 규칙이다 — AI 보충은 청사진 §9-5 단계.
//   ★원문에 없는 결과·날짜를 만들지 않는다: 업무표는 일지 줄을 그대로 옮기고, 판정은 '이어질 일인가'만 표시한다.
//   검사: node scripts/check-weekly.mjs
"use strict";

const DAY = 864e5;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const time = (d) => Date.parse(d + "T00:00:00Z");
// 일지 줄 정규화 — public/js/api/records.js normLine 과 같은 자(글머리 벗기기 · 공백 접기). 한 쌍.
const normLine = (s) => String(s || "").trim().replace(/^[-·•*]\s*/, "").replace(/\s+/g, " ");

// ── 분야 ──
// 설비 4분야 낱말 = public/js/features/today.js FACILITY_ALIAS 와 같은 표(순서 = 우선순위). ★한 쌍 — check-weekly 가 대조한다.
const FACILITY_ALIAS = [
  ["승강기", ["승강기", "엘리베이터", "엘베", "E/V", "EV"]],
  ["소방설비", ["소방", "방화", "화재", "스프링클러", "감지기", "수신반", "소화", "피난", "유도등", "비상벨", "제연"]],
  ["기계설비", ["기계", "급배수", "급수", "배수", "펌프", "저수조", "물탱크", "집수정", "정화조",
    "냉난방", "보일러", "공조", "환기", "인버터", "배관", "난방", "냉방", "에어컨", "열교환기", "냉동기", "칠러", "팬코일"]],
  ["전기설비", ["전기", "EPS", "등기구", "복도등", "콘센트", "배전", "수전", "분전", "누전", "차단기", "센서등",
    "변압기", "한전", "발전기", "형광등", "LED", "전등", "안정기"]],
];
// 장치가 설비를 정한다(놓인 곳이 아니다) — today.js DEVICE_FACILITY 와 같은 표. 한 쌍.
const DEVICE_FACILITY = [
  ["소방설비", ["유도등", "화재감지기", "연기감지기", "열감지기", "수신반", "스프링클러", "소화기", "소화전"]],
  ["전기설비", ["복도등", "등기구", "센서등", "차단기"]],
];
// 설비가 아닌 분야 — 표준일지 4설비 밖의 본사 보고 칸. ponytail: 낱말 목록. 놓친 말은 더하고, 근본 해법은 AI 보충(§9-5).
const OTHER_FIELDS = [
  ["순찰", ["순찰"]],
  ["미화", ["청소", "미화", "쓰레기", "분리수거", "재활용", "낙엽", "소독", "방역", "세척"]],
  ["경비", ["경비", "주차", "정기권", "차량", "출입", "CCTV", "cctv", "보안", "카드"]],
  ["행정", ["관리비", "고지서", "공지", "게시", "회의", "서류", "자료", "보고", "계약", "발급", "안내문"]],
];
function fieldOf(text) {
  const t = String(text || "");
  const dev = DEVICE_FACILITY.filter(([, w]) => w.some((x) => t.includes(x)));
  if (dev.length === 1) return dev[0][0];
  for (const [field, words] of [...FACILITY_ALIAS, ...OTHER_FIELDS]) if (words.some((w) => t.includes(w))) return field;
  return "시설";
}

// ── 이어질 일(다음 주 확인 후보) ── 청사진 4번 화면 스킬 '이어질 일로 볼 말'.
//   끝맺은 말이 같이 있으면 이어질 일이 아니다("업체 불러 교체 완료").
const OPEN_RE = /예정|견적|호출|불렀|부름|재점검|요청|잡았|잡음|원인[^.]{0,8}(못|미확인|모름)|확인 필요|지원/;
const DONE_RE = /완료|해소|정상화|정상 확인|교체함|교체했|처리함|처리했|마침|끝냄/;
const isOpen = (text) => OPEN_RE.test(text) && !DONE_RE.test(text);

// ── 반복 ── 같은 곳 + 같은 증상이 몇 주에 걸쳐 나오나. 곳·증상 둘 다 있어야 센다(증상만으로는 너무 넓다).
const PLACE_RE = /(지하\s*\d*\s*층|\d+\s*층|\d+\s*호|옥상|주차장|로비|기계실|전기실|물탱크실|펌프실|화장실|계단)/;
const SYMPTOM_RE = /(누수|누출|악취|고장|멈춤|정지|막힘|역류|균열|크랙|파손|소음|결빙|동파|침수|정전|누전|물샘)/;
function repeatKey(text) {
  const p = String(text || "").match(PLACE_RE), s = String(text || "").match(SYMPTOM_RE);
  return p && s ? p[1].replace(/\s+/g, "") + " " + s[1] : null;
}
const mondayOf = (d) => { const t = time(d); return iso(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY); };

/**
 * @param {{start:string}} week  start = 월요일 'YYYY-MM-DD'
 * @param {Array<{id,date,content,photoCount}>} logs        이 주 + 앞 3주(반복을 보려고)
 * @param {Array<{id,date,title,content,status}>} complaints 같은 범위
 */
function buildWeekly(week, logs, complaints) {
  const start = week.start;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || new Date(time(start)).getUTCDay() !== 1) throw new Error("주 시작은 월요일 날짜여야 합니다");
  const end = iso(time(start) + 6 * DAY);
  const inWeek = (d) => d >= start && d <= end;
  const occ = [];   // 반복 셈용 — 이 주와 앞 3주의 모든 줄·민원
  const rows = [];
  for (const log of logs || []) {
    const lines = String(log.content || "").split(/\r?\n/).map(normLine).filter(Boolean);
    lines.forEach((text, line) => {
      const src = { kind: "logs", id: log.id, line };
      occ.push({ date: log.date, text, src });
      if (inWeek(log.date)) rows.push({ date: log.date, field: fieldOf(text), text, open: isOpen(text), source: src });
    });
  }
  const followUps = [];
  for (const c of complaints || []) {
    if (!c.date) continue;
    const text = normLine(c.title || String(c.content || "").split(/\r?\n/)[0]);
    const src = { kind: "complaints", id: c.id };
    occ.push({ date: c.date, text: text + " " + normLine(c.content), src });
    const open = c.status !== "완료";
    if (inWeek(c.date)) rows.push({ date: c.date, field: "민원", text, status: c.status || "", open, source: src });
    // 이 주 전에 들어와 아직 안 끝난 민원도 다음 주 확인에 올린다(며칠째인지와 함께)
    else if (open && c.date < start) followUps.push({ date: c.date, text, status: c.status || "", ageDays: Math.round((time(end) - time(c.date)) / DAY), source: src });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || (a.source.kind === b.source.kind ? (a.source.line || 0) - (b.source.line || 0) : a.source.kind === "logs" ? -1 : 1));
  for (const r of rows) if (r.open) followUps.push({ date: r.date, text: r.text, status: r.status || "", source: r.source });

  const byKey = new Map();
  for (const o of occ) {
    const k = repeatKey(o.text);
    if (!k || o.date > end || o.date < iso(time(start) - 21 * DAY)) continue;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(o);
  }
  const repeats = [];
  for (const [key, list] of byKey) {
    // 두 주 이상에 걸쳐 나와야 반복이다. '몇 주째' 는 처음 나온 주부터 이 주까지 — 사이에 기록이 빈 주도 센다(안 풀린 채 이어진 기간)
    const distinct = new Set(list.map((o) => mondayOf(o.date)));
    if (distinct.size < 2 || !list.some((o) => inWeek(o.date))) continue;
    list.sort((a, b) => a.date.localeCompare(b.date));
    const weeks = Math.round((time(start) - time(mondayOf(list[0].date))) / (7 * DAY)) + 1;
    repeats.push({ key, weeks, dates: [...new Set(list.map((o) => o.date))], sources: list.map((o) => o.src) });
  }
  repeats.sort((a, b) => b.weeks - a.weeks || a.key.localeCompare(b.key));

  const logDays = new Set((logs || []).filter((l) => inWeek(l.date) && normLine(l.content)).map((l) => l.date));
  const weekdays = [0, 1, 2, 3, 4].map((i) => iso(time(start) + i * DAY));
  return {
    week: { start, end },
    rows, followUps, repeats,
    counts: {
      lines: rows.filter((r) => r.source.kind === "logs").length,
      complaints: rows.filter((r) => r.source.kind === "complaints").length,
      photos: (logs || []).filter((l) => inWeek(l.date)).reduce((n, l) => n + (Number(l.photoCount) || 0), 0),
      emptyWeekdays: weekdays.filter((d) => !logDays.has(d)).length,
    },
  };
}

// ── 다시 날 곳(문제 예측 · 2026-12-25) ── 최근 90일 일지·민원에서 같은 곳·같은 증상이 되풀이된 것을 뽑는다.
//   ★확률을 만들지 않는다 — 몇 번·며칠 간격·고친 뒤인지, 기록에서 셀 수 있는 것만 낸다.
//   한 '번' = 앞 번에서 7일 넘게 지나 다시 적힌 것(며칠에 걸친 한 건의 처리 과정을 여러 번으로 세지 않는다).
//   고쳤다는 줄은 열려 있던 건을 닫을 뿐 새 번으로 세지 않고, '누수 없음' 같은 줄은 난 것으로 치지 않는다.
// ponytail: 낱말 규칙이라 곳·증상 낱말 표에 없는 말은 못 잡는다. 놓친 말은 PLACE_RE·SYMPTOM_RE 에 더할 것.
const FORECAST_DAYS = 90, ROUND_GAP = 7, STILL_DAYS = 45;
const CLEAR_RE = new RegExp("(이상|특이\\s*사항|재발|흔적|" + SYMPTOM_RE.source.slice(1, -1) + ")(은|는|이|가)?\\s*(없|무(?![가-힣])|(발생하지|보이지|나타나지|하지) 않)");
const OBJECT_SYMPTOM = /(고장|멈춤|정지|파손)$/;   // 물건이 고장 나는 증상 — 같은 층이라도 설비가 다르면 다른 건(2층 조명 고장 ≠ 2층 에어컨 고장)
function buildForecast(today, logs, complaints) {
  const from = iso(time(today) - FORECAST_DAYS * DAY);
  const groups = new Map();
  const add = (date, text, rest) => {
    const key = repeatKey(text);
    if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(date || "") || date < from || date > today) return;
    const field = fieldOf(text), id = OBJECT_SYMPTOM.test(key) ? key + "|" + field : key;
    if (!groups.has(id)) groups.set(id, { key, list: [] });
    groups.get(id).list.push({ date, text: text.slice(0, 160), field, ...rest });
  };
  for (const c of complaints || []) {
    const title = normLine(c.title || String(c.content || "").split(/\r?\n/)[0]);
    add(c.date, repeatKey(title) ? title : title + " " + normLine(c.content), { open: c.status !== "완료", complaint: true, source: { kind: "complaints", id: c.id } });
  }
  for (const log of logs || []) String(log.content || "").split(/\r?\n/).map(normLine).filter(Boolean).forEach((text, line) =>
    add(log.date, text, { open: isOpen(text), done: DONE_RE.test(text), clear: CLEAR_RE.test(text), source: { kind: "logs", id: log.id, line } }));

  const out = [];
  for (const { key, list } of groups.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date));   // 같은 날이면 넣은 차례 — 민원이 먼저, 처리 줄이 뒤
    const rounds = [];
    let pending = false, fixedAt = "", refixed = false;
    for (const o of list) {
      const far = !rounds.length || time(o.date) - time(rounds[rounds.length - 1]) >= ROUND_GAP * DAY;
      if (!o.clear && far && !(o.done && pending)) {
        if (fixedAt && o.date > fixedAt) refixed = true;
        rounds.push(o.date);
      }
      if (o.done || o.clear) { if (o.done) fixedAt = o.date; pending = false; } else pending = true;
    }
    const seen = list.filter((o) => !o.clear), last = seen.length ? seen[seen.length - 1].date : "";
    if (rounds.length < 2 || last < iso(time(today) - STILL_DAYS * DAY)) continue;
    const fields = seen.map((o) => o.field);
    const open = seen.some((o) => o.complaint && o.open) || (pending && seen.some((o) => o.date === last && o.open));
    out.push({
      key, field: fields.find((x) => x !== "시설") || "시설", times: rounds.length, rounds, last,
      gaps: rounds.slice(1).map((d, i) => Math.round((time(d) - time(rounds[i])) / DAY)),
      // closed = 끝냈다는 기록이 있을 때만. 둘 다 아니면 '끝났다는 기록 없음' — 모르는 것을 끝난 일로 적지 않는다
      open, closed: !open && (!pending || !!seen[seen.length - 1].complaint), refixed,
      evidence: list.slice(-8).map(({ date, text, source }) => ({ date, text, source })),
    });
  }
  return out.sort(forecastOrder);
}
// 순서 = 많이 되풀이된 것 → 안 끝난 것 → 고친 뒤 다시 난 것 → 최근 것. 화면에 이 차례를 그대로 적는다(점수를 숨기지 않는다)
const forecastOrder = (a, b) => b.times - a.times || b.open - a.open || b.refixed - a.refixed || b.last.localeCompare(a.last) || a.key.localeCompare(b.key);

module.exports = { buildWeekly, buildForecast, forecastOrder, FORECAST_DAYS, fieldOf, isOpen, repeatKey, FACILITY_ALIAS, DEVICE_FACILITY };
