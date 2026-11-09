// 간편기록 추출 — 실모델 검증 (운영 가이드 §4.14가 요구하는 케이스)
//
//   GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/check-extract-live.mjs
//
// 왜 필요한가: check-extract-shapes / check-inspection-allok은 **파서·정규식**만 본다.
//   프롬프트를 한 절만 건드려도 설비 추출이 무너지는 브리틀함이 실측됐으므로(§4.14, 7라운드),
//   프롬프트 수정 시엔 실제 모델 응답까지 확인해야 한다.
//
// 프롬프트는 today.js 원문에서 **직접 잘라 쓴다** — 사본을 두면 조용히 어긋난다.
// 모델은 functions/gemini.js의 기본 핀과 같은 것을 쓴다(클라이언트 기본 = quality 미지정).

import { readFileSync } from 'node:fs';
import { loadTodayApp, loadInspection } from './lib/today-app.mjs';

// 제공자 전환 — 같은 프롬프트·같은 케이스·같은 판정으로 모델만 갈아끼운다.
//   PROVIDER=claude 를 주면 Anthropic 으로 간다. 이사 비용을 숫자로 재기 위한 것이다
//   (2026-08-26: "제미나이 구독 끊을 건데 클로드로 옮기면 안 되나?").
//   ★케이스를 별도 파일로 복사하지 않는다 — 사본은 조용히 어긋난다. 여기 한 곳만 분기.
const PROVIDER = (process.env.PROVIDER || 'gemini').toLowerCase();
const isClaude = PROVIDER === 'claude';

const key = isClaude ? process.env.ANTHROPIC_API_KEY : process.env.GEMINI_KEY;
if (!key) {
    console.error(isClaude
        ? 'ANTHROPIC_API_KEY 없음 — 아래처럼 실행하세요\n'
          + '  PROVIDER=claude ANTHROPIC_API_KEY=... node scripts/check-extract-live.mjs'
        : 'GEMINI_KEY 없음 — 아래처럼 실행하세요\n'
          + '  GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/check-extract-live.mjs');
    process.exit(1);
}
// 값싼 추출용 등급끼리 견준다 — gemini-3.1-flash-lite 의 대응이 haiku 다.
// ★모델 ID 에 날짜 접미사를 붙이지 말 것 — 위 문자열이 그대로 완전한 ID 다.
//   'claude-haiku-4-5-20251001' 처럼 날짜를 붙이는 건 옛 관습이고 지금은 틀린 값이다.
// 추출은 값싼 등급끼리 견줘야 의미가 있다(gemini-3.1-flash-lite 와 같은 자리).
// 문체 작업(공문 다듬기)을 견주려면 CLAUDE_MODEL=claude-sonnet-5 로 덮어쓸 것.
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-haiku-4-5';

const SRC = new URL('../public/js/features/today.js', import.meta.url);
const GEM = new URL('../functions/gemini.js', import.meta.url);
const MODEL = (readFileSync(GEM, 'utf8').match(/^const MODEL = "([^"]+)"/m) || [])[1];
if (!MODEL) { console.error('functions/gemini.js에서 MODEL 핀을 못 읽음'); process.exit(1); }
const REFERER = 'https://buildingdaily-app.web.app/';   // 키 referrer 제한 대비(§4.11)

// today.js의 `const prompt = \`…\`;` 백틱 블록을 통째로 가져와 ${text}만 채운다
const src = readFileSync(SRC, 'utf8');
// 이 저장소는 CRLF다 — 종결자를 `;\n으로 잡으면 못 찾는다(실측)
const m = src.match(/const prompt = `([\s\S]*?)`;\r?\n/);
if (!m) { console.error('today.js에서 프롬프트 블록을 못 찾음 — 코드 구조가 바뀌었는지 확인'); process.exit(1); }
const TEMPLATE = m[1];
// ★${today} 도 today.js 와 같은 자로 채운다 (2026-09-10). 안 채우면 모델에게
//   리터럴 "${today}" 가 가고, 실제 프로덕션이 보내는 것과 다른 프롬프트를 재게 된다.
const _t = new Date();
const _iso = `${_t.getFullYear()}-${String(_t.getMonth() + 1).padStart(2, '0')}-${String(_t.getDate()).padStart(2, '0')}`;
// PIPELINE=1 — 프롬프트를 모델에 바로 넣지 않고 **앱의 2단 경로(extractItems)** 를 탄다(2026-09-11).
//   1차가 업무 경계만 찾고 2차가 조각마다 기존 프롬프트를 부른다. 판정은 아래 그대로 쓴다 —
//   dateOffset 은 모델 값이 아니라 **앱이 저장할 날짜 − 기준일**로 바꿔 넣는다(lib/today-app.mjs).
// PIPELINE=single — 같은 호출기·같은 10초 상한으로 **예전 경로(한 번에)** 를 잰다. 2단과 공정하게 견주는 기준선.
const PIPELINE = process.env.PIPELINE === '1' ? 'pipeline' : process.env.PIPELINE === 'single' ? 'single' : '';
if (PIPELINE && isClaude) { console.error("PIPELINE 모드는 Gemini 로만 잰다(앱 모델)"); process.exit(1); }
const APP = PIPELINE ? loadTodayApp({ key, model: MODEL, todayIso: _iso }) : null;
const TODAY = `${_iso} (${'일월화수목금토'[_t.getDay()]}요일)`;
const buildPrompt = (text) => TEMPLATE.replace('${text}', text).replace('${today}', TODAY);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Gemini 는 responseMimeType 으로 JSON 을 강제할 수 있다. Claude 는 그 옵션이 없어
//   assistant 턴을 '{' 로 미리 채워(prefill) 첫 글자를 못 벗어나게 하고, 받은 뒤 다시 붙인다.
//   today.js 프롬프트가 {"op":...} 객체를 요구하므로 이 강제가 맞다(배열 응답도 norm 이 흡수).
async function askClaude(text) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
            model: CLAUDE_MODEL,
            max_tokens: 8192,
            temperature: 0,
            messages: [
                { role: 'user', content: buildPrompt(text) },
                { role: 'assistant', content: '{' },
            ],
        }),
    });
    const j = await res.json();
    const body = j?.content?.map((p) => p.text || '').join('') || '';
    if (!body) throw new Error(JSON.stringify(j).slice(0, 200));
    return JSON.parse('{' + body);
}

async function askGemini(text) {
    const body = {
        contents: [{ role: 'user', parts: [{ text: buildPrompt(text) }] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 8192 },
    };
    const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${key}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json', Referer: REFERER }, body: JSON.stringify(body) },
    );
    const j = await res.json();
    const out = j?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
    if (!out) throw new Error(JSON.stringify(j).slice(0, 200));
    return JSON.parse(out);
}

async function ask(text, tries = 3) {
    for (let i = 1; ; i++) {
        try {
            return isClaude ? await askClaude(text) : await askGemini(text);
        } catch (e) {
            if (i >= tries) throw e;
            await sleep(4000 * i);   // 503 수요폭주 대비(§4.11 무중단 원칙과 같은 결)
        }
    }
}

// 응답 변형 흡수 — today.js의 정규화와 같은 꼴만 최소로(파서 자체는 check-extract-shapes가 검증)
const norm = (p) => {
    if (Array.isArray(p)) {
        if (p.length && !p[0]?.summary && (p[0]?.items || p[0]?.op)) {
            return { op: 'add', items: p.flatMap((x) => x.items || []), inspection: p.flatMap((x) => x.inspection || []) };
        }
        return { op: 'add', items: p, inspection: [] };
    }
    const items = Array.isArray(p?.items) ? p.items : [];
    const insp = [...(Array.isArray(p?.inspection) ? p.inspection : []), ...items.flatMap((x) => x.inspection || [])];
    return { op: p?.op || 'add', items, inspection: insp };
};

// 2026-08-11 소장 인터뷰로 6→4분야 통합(급배수+냉난방→기계설비, 건축·방수 제거)
const FAC = ['승강기', '소방설비', '기계설비', '전기설비'];

const CASES = [
    { name: '① 전체 정상 — 4설비 전부',
      text: '오늘 시설물 점검 다 정상이야',
      check: (r) => r.inspection.length === FAC.length && r.inspection.every((f) => f.status === '정상') || `설비 ${r.inspection.length}건 / ${JSON.stringify(r.inspection)}` },
    { name: '② 특정 설비만',
      text: '소방 수신반 이상 없음',
      check: (r) => (r.inspection.length === 1 && r.inspection[0].facility === '소방설비' && r.inspection[0].status === '정상') || JSON.stringify(r.inspection) },
    { name: '③ 행위만 — inspection 키 없어야',
      text: '오늘 순찰 돌았어',
      check: (r) => r.inspection.length === 0 || `추측으로 채움: ${JSON.stringify(r.inspection)}` },
    { name: '전체 정상 + 한 설비만 이상',
      text: '점검 다 정상인데 급배수만 펌프 인버터 에러 떴어',
      check: (r) => {
          const bad = r.inspection.filter((f) => f.status === '이상');
          // '급배수'는 이제 기계설비로 접힌다 — 입력은 소장이 쓰던 말 그대로 두고 기대만 바꾼다
          return (r.inspection.length === FAC.length && bad.length === 1 && bad[0].facility === '기계설비') || JSON.stringify(r.inspection);
      } },
    { name: '종결어 다양성 — ~완료 반복 금지',
      text: '2층 복도등 갈았고 옥상 배수로 낙엽 치웠고 하늘방수에 견적 요청했어',
      check: (r) => {
          const ends = r.items.map((x) => (x.summary || '').slice(-4));
          const done = ends.filter((e) => e.includes('완료')).length;
          return (r.items.length === 3 && done <= 1) || `${r.items.length}건 / ${JSON.stringify(r.items.map((x) => x.summary))}`;
      } },
    { name: '명사 사슬 금지',
      text: '변압기 점검으로 전원 차단됐다고 민원 들어와서 세대 방문해서 설명했어',
      check: (r) => {
          const s = (r.items[0]?.summary || '');
          return (!/관련|로 인한/.test(s)) || `명사 사슬: ${s}`;
      } },
    { name: '긴 멀티 문장 — 건수 분리',
      text: '아침에 건물 시설물 점검하고 지하 펌프실에서 급수펌프 인버터 에러 떠서 새빛전기에 전화해서 내일 온다고 했고 2층 복도등 두 개 갈았고 707호에서 천장 누수 났다고 민원 들어와서 아랫집 가서 확인했어',
      check: (r) => (r.items.length >= 3 && r.items.some((x) => x.kind === '민원')) || `${r.items.length}건 / ${JSON.stringify(r.items.map((x) => [x.kind, x.summary]))}` },
    { name: '★신규: 감정 표현 중화 — 사실은 남기고 감정만 제거',
      text: '새빛전기 자꾸 안 와서 오늘 전화로 한소리 했어',
      check: (r) => {
          const s = (r.items[0]?.summary || '');
          const emo = /한소리|화|짜증|따졌|싸웠|열받/.test(s);
          const fact = /미이행|안 옴|지연|미방문|재요청|요청|독촉|방문/.test(s);
          return (!emo && fact) || `감정=${emo} 사실=${fact} / ${s}`;
      } },
    { name: '★신규: 중화하되 사실 삭제 금지',
      text: '누리소방이 지난달에 오기로 해놓고 안 왔어. 오늘 또 전화했더니 다음달에 온대',
      check: (r) => {
          const all = r.items.map((x) => x.summary).join(' ');
          return /안 왔|미방문|미이행|불이행|지연/.test(all) || `미이행 사실이 사라짐: ${all}`;
      } },
    { name: '★신규: 앞에 말한 날짜가 뒤 항목까지 이어지는가',
      // 2026-08-26 실사용 실패. "어제 A B C함 D함" 에서 D 만 오늘로 갈라져 저장됐다.
      // 소장이 903호를 인식 못 한 줄 알고 "903호도 어제건임" 을 덧붙여 다시 쳤고, 중복이 났다.
      text: '어제 시설물 점검하고 직원회의했고 관리단 정기회의함 903호 출입카드 이상으로 한결보안 콜센타 별도 접수 이후 조치함',
      check: (r) => {
          const bad = r.items.filter((x) => (x.dateOffset ?? 0) !== -1 && !x.dateISO);
          return bad.length === 0
              || `어제로 안 간 항목 ${bad.length}건: ${JSON.stringify(bad.map((x) => [x.summary, x.dateOffset]))}`;
      } },
    { name: '민원 vs 일지 — 소장이 건 통화는 일지',
      text: '213호 소유주랑 세입자한테 미납 관리비 건으로 통화함',
      check: (r) => (r.items.every((x) => x.kind === '일지')) || JSON.stringify(r.items.map((x) => [x.kind, x.summary])) },
    { name: '★신규: 놓인 곳이 아니라 장치로 — 기계실 유도등은 소방설비',
      // 2026-11-09 실사용 실패(줄바꿈 없이 이어 친 꼴). '기계실'을 보고 기계설비 이상 "출입문 유도등 미점등"이 찍혔고,
      // 비고에서 "702호 방향"이 빠졌다. 판정은 앱이 저장할 4칸으로 한다(today.js normalizeInspection 을 거친 뒤).
      text: '오늘 시설물 점검시 소방 3층, 기계실 출입문 유도등 미점등, 702호 방향 복도미점등 교체했어 공용 전기 사용량 정리하고 게시판 정리, 소방업체, 전기업체 점검 왔다 갔고 직원들 오전에 안전교육했어',
      // 비고에 '교체'(조치)가 남는지는 판정에 넣지 않고 보여만 준다 — "교체했어"가 셋 다인지 복도등만인지 원문이 애매하다
      detail: (r) => (INSP.normalizeInspection(r.inspection) || []).map((s) => `${s.facility}:${s.status}${s.note ? ` "${s.note}"` : ''}`).join(' / ') || '설비 없음',
      check: (r) => {
          const out = INSP.normalizeInspection(r.inspection) || [];
          const at = (f) => out.find((s) => s.facility === f) || { status: '미기재', note: '' };
          const fire = at('소방설비'), mech = at('기계설비'), elec = at('전기설비');
          const miss = [
              fire.status === '이상' && /3층/.test(fire.note) || '소방설비 이상에 3층',
              /기계실/.test(fire.note) || '소방설비 비고에 기계실',
              mech.status !== '이상' || '기계설비가 이상으로 찍힘',
              elec.status === '이상' && /702/.test(elec.note) || '전기설비 이상 비고에 702호',
          ].filter((v) => v !== true);
          return miss.length === 0 || `빠짐: ${miss.join(' · ')}`;
      } },
];
const INSP = loadInspection();

let fail = 0;
for (const c of CASES) {
    let verdict, r = null;
    try {
        r = PIPELINE ? await APP[PIPELINE](c.text) : norm(await ask(c.text));
        verdict = c.check(r);
    } catch (e) { verdict = `호출 실패: ${e.message}`; }
    if (verdict === true) console.log(`  OK   ${c.name}`);
    else { console.log(`  FAIL ${c.name}\n       → ${verdict}`); fail++; }
    if (c.detail && r) console.log(`       · ${c.detail(r)}`);
    await sleep(1200);   // 분당 요청 제한 회피
}
console.log(`\n모델 ${isClaude ? CLAUDE_MODEL : MODEL} · ${CASES.length}케이스 중 ${fail}건 실패`);
process.exit(fail ? 1 : 0);
