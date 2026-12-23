// 오늘 적기 — 단일 처리 vs 2단 처리, 실제로 나온 문장을 나란히 (2026-09-11)
// 실행: GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/compare-extract-sets.mjs
//       → scratch/compare-extract-sets.md 에 전체를 쓴다(화면에도 같은 것을 찍는다)
//       TODAY=2026-09-11 로 기준일 고정 가능(기본은 오늘)
//
// ★채점하지 않는다. 원문과 두 결과를 나란히 놓고 **사람이 직접** 본다 —
//   원문에 없는 사실 추가 · 의미 변경 · 업무 누락 · 지나친 공문투. 점수는 check-extract-live/hard 몫.
// ★앱 코드를 원문에서 잘라 돌린다(scripts/lib/today-app.mjs). 설비 칩도 today.js 의 그 코드를
//   그대로 잘라 쓴다 — 초안 카드에 뜨는 것과 같아야 비교가 된다(사본 금지, §8-4).
// ★실제 앱과 다른 점 한 가지: 프록시(functions/gemini.js)를 거치지 않고 **같은 모델을 직접** 부른다
//   (프록시는 로그인 토큰이 있어야 해서). 프롬프트·모델·temperature·JSON 모드는 같다.
//   프록시의 교차 모델 강등과 하루 한도는 여기 없다.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { loadTodayApp } from './lib/today-app.mjs';
import { readTodaySrc } from './lib/today-src.mjs';

const key = process.env.GEMINI_KEY;
const R = (p) => new URL(`../${p}`, import.meta.url);
const MODEL = (readFileSync(R('functions/gemini.js'), 'utf8').match(/^const MODEL = "([^"]+)"/m) || [])[1];
const SRC = readTodaySrc();
const pad2 = (n) => String(n).padStart(2, '0');
const now = new Date();
const TODAY = process.env.TODAY || `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;

// ── 입력 10세트 ─────────────────────────────────────────────────────────
// 실사용자(5060 소장, 상가·오피스 집합건물)가 칠 법한 글투: 문장부호 없음, ~함/~옴/~줌,
// 띄어쓰기 불규칙, 어제·오늘 섞임. 한 덩어리(예전 Enter=전송 시절 모양)와 줄바꿈(이제 가능)을 섞었다.
// ★호실·업체·사람 이름은 전부 지어낸 것이다. 실제 현장 데이터가 아니다.
const SETS = [
    '어제 오후 관리단 부회장님이 사무실 오셔서 지하주차장 바닥 도색건 견적 받아보라고 하심 대성도장에 전화해서 견적 요청했더니 평당 3만5천원이라고 함 3층 화장실 세면대 배수 막혀서 뚫어뻥으로 뚫음',
    '그저께 704호에서 천장에 물 샌다고 연락옴\n어제 올라가서 보니 804호 욕실 배관 문제로 보임\n804호 사장님한테 연락했는데 오늘 오후에 설비업체 부른다고 함\n704호에는 진행상황 문자로 안내해줌',
    '오전에 212호 미납관리비 3개월치 건으로 소유주랑 세입자 통화함 이번달 말까지 낸다고 함 205호 방문차량 주차 등록 요청해서 1주일 등록해줌 정문 차단기 오작동해서 업체 불렀는데 내일 온다고 함',
    '오늘 아침 전기실 기계실 순찰 이상없음\n승강기 1호기 문 닫힐때 소리난다고 해서 한국엘리베이터에 점검 요청함 17일 방문예정\n소방 수신반 화재경보 한번 울렸는데 감지기 오작동으로 확인하고 복구함',
    '청소업체 이번주도 계단 청소 안하고 가서 전화해서 한소리 함 다음주부터 제대로 하겠다고 함 옥상 배수구 낙엽 치움 1층 편의점 앞 보도블럭 깨진거 사진 찍어둠',
    '어제 오전에 소방시설 작동점검 업체 와서 점검함 지적사항 2건 나옴\n같은 날 오후에 관리단 정기회의 참석함 회의록은 오늘 작성함\n오늘 오전 지적사항 중 유도등 1개 교체함',
    '회장님이 전화로 다음달 1일부로 관리비 인상분 공고 붙이라고 하셔서 공고문 작성해서 1층 게시판에 붙임 3층 입주사 대표님이 공고 내용 문의하셔서 설명드림',
    '경비 김주임 오늘 병원 때문에 오후 반차 씀 박반장이 대신 근무함\n지하2층 주차장에서 차량끼리 접촉사고 났다고 해서 cctv 확인해줌 경찰 연락은 차주들끼리 한다고 함',
    '2층 복도 형광등 2개 갈고 1층 화장실 휴지 채움 택배 3개 경비실에 맡겨둠 주차장 입구 쓰레기 치움',
    '502호 누수 민원 들어와서 확인하고 관리단 회장님께 보고드리고 방수업체 하늘방수에 견적 요청함\n어제 들어온 305호 소음 민원은 오늘 다시 가보니 해결됐다고 함',
];

// ── 설비 칩 — 초안 카드에 뜨는 것과 똑같이 ────────────────────────────────
// today.js 에서 두 덩어리를 그대로 잘라 온다: ① STD_FACILITIES…normalizeInspection
// ② _sendTodayMsg 안의 '모델 값 → "이상 없음" 규칙 보완 → 4분야 채우기' 세 줄.
function sliceBetween(from, to, includeTo = false) {
    const a = SRC.indexOf(from), b = SRC.indexOf(to, a + 1);
    if (a < 0 || b < 0) throw new Error(`today.js 에서 "${from.slice(0, 30)}" 구간을 못 찾음 — 코드가 바뀌었는지 확인`);
    return SRC.slice(a, includeTo ? b + to.length : b);
}
const CHIPS = new Function('ex', 'text',   // eslint-disable-line no-new-func
    `${sliceBetween('const STD_FACILITIES', '// ── 날짜 유틸')}\n`
    + `${sliceBetween('let insp = ex.inspection;', 'const newInsp = normalizeInspection(insp);', true)}\n`
    + 'return newInsp;');

const app = loadTodayApp({ key, model: MODEL, todayIso: TODAY });
const DAY = '일월화수목금토';
function dateLabel(iso) {
    const d = app.diffFromToday(iso);
    const rel = d === 0 ? '오늘' : d === -1 ? '어제' : d === -2 ? '그저께' : '';
    const [, m, dd] = iso.split('-').map(Number);
    const w = DAY[new Date(`${iso}T00:00:00`).getDay()];
    return `${rel ? rel + ' · ' : ''}${m}월 ${dd}일 (${w})`;
}

// 한 경로를 돌린다. AI 가 죽으면 앱처럼 '원문 그대로 초안 1건'으로 강등한 모양을 보여 준다(§4.14).
async function run(kind, text) {
    app.resetCalls();
    const t0 = Date.now();
    try {
        const r = await app[kind](text);
        return { ...r, ms: Date.now() - t0, calls: app.calls(), failed: null };
    } catch (e) {
        return {
            op: 'add', items: [{ kind: '일지', summary: text, location: '', category: '', finalDate: TODAY }],
            inspection: [], spans: null, ms: Date.now() - t0, calls: app.calls(), failed: String(e.message || e).slice(0, 80),
        };
    }
}

function renderPath(title, r, text) {
    const L = [];
    const route = r.failed ? `AI 실패(${r.failed}) → 원문 그대로 초안으로 강등`
        : title.startsWith('③') && !r.spans ? '1차가 한 조각으로 봤음 → 단일 결과를 그대로 씀'
        : '';
    L.push(`**${title}** — ${r.items.length}건 · 호출 ${r.calls}회 · ${(r.ms / 1000).toFixed(1)}초${route ? ` · ${route}` : ''}`);
    L.push('');
    if (r.op && r.op !== 'add') L.push(`> ⚠ 명령(${r.op})으로 분류됨 — 기록으로 저장되지 않음`);
    if (title.startsWith('③') && r.spans) {
        L.push('1차가 나눈 조각:');
        r.spans.forEach((s, i) => L.push(`${i + 1}) \`${s.replace(/\r?\n/g, ' ⏎ ')}\``));
        L.push('');
    }
    r.items.forEach((x, i) => {
        const meta = [x.kind === '민원' ? '민원' : '일지', x.category, dateLabel(x.finalDate), x.location ? `위치 ${x.location}` : '']
            .filter(Boolean).join(' · ');
        L.push(`${i + 1}. **${String(x.summary).trim()}**`);
        L.push(`   ${meta}`);
        if (String(x.ask || '').trim()) L.push(`   ↳ 확인 질문: ${String(x.ask).trim()}`);
    });
    const chips = CHIPS({ items: r.items, inspection: r.inspection }, text);
    L.push('');
    L.push(`설비 칩: ${chips ? chips.map((f) => `${f.facility} ${f.status}${f.note ? `(${f.note})` : ''}`).join(' · ') : '없음'}`);
    return L.join('\n');
}

async function main() {
    if (!key) { console.error('GEMINI_KEY 없음 — firebase functions:secrets:access GEMINI_KEY'); process.exitCode = 1; return; }
    const out = [];
    out.push('# 오늘 적기 — 단일 처리 vs 2단 처리 실제 결과');
    out.push('');
    out.push(`기준일 ${dateLabel(TODAY)} · 모델 \`${MODEL}\` · temperature 0 · 세트마다 각 1회 실행.`);
    out.push('판정·점수 없음. 원문과 두 결과를 나란히 두었습니다. "날짜"는 모델 값이 아니라 **앱이 실제로 저장할 날짜**입니다.');
    out.push('');
    const tally = { single: { calls: 0, ms: 0, items: 0 }, pipeline: { calls: 0, ms: 0, items: 0 } };
    for (const [i, text] of SETS.entries()) {
        const single = await run('single', text);
        const pipe = await run('pipeline', text);
        for (const [k, r] of [['single', single], ['pipeline', pipe]]) {
            tally[k].calls += r.calls; tally[k].ms += r.ms; tally[k].items += r.items.length;
        }
        out.push('---');
        out.push('');
        out.push(`## 세트 ${i + 1} · ${text.includes('\n') ? '줄바꿈 입력' : '한 덩어리 입력'}`);
        out.push('');
        out.push('**① 원문** (입력 그대로)');
        out.push('```');
        out.push(text);
        out.push('```');
        out.push('');
        out.push(renderPath('② 기존 단일 처리', single, text));
        out.push('');
        out.push(renderPath('③ 현재 2단 처리', pipe, text));
        out.push('');
        process.stdout.write(`세트 ${i + 1} 끝 (단일 ${single.items.length}건 ${single.calls}회 / 2단 ${pipe.items.length}건 ${pipe.calls}회)\n`);
    }
    out.push('---');
    out.push('');
    out.push('## 합계');
    out.push('');
    out.push('| | 기존 단일 | 현재 2단 |');
    out.push('|---|---|---|');
    out.push(`| AI 호출 | ${tally.single.calls}회 | ${tally.pipeline.calls}회 |`);
    out.push(`| 걸린 시간 합 | ${(tally.single.ms / 1000).toFixed(1)}초 | ${(tally.pipeline.ms / 1000).toFixed(1)}초 |`);
    out.push(`| 세트당 평균 | ${(tally.single.ms / SETS.length / 1000).toFixed(1)}초 | ${(tally.pipeline.ms / SETS.length / 1000).toFixed(1)}초 |`);
    out.push(`| 나온 항목 | ${tally.single.items}건 | ${tally.pipeline.items}건 |`);
    const md = out.join('\n') + '\n';
    mkdirSync(R('scratch'), { recursive: true });
    writeFileSync(R('scratch/compare-extract-sets.md'), md, 'utf8');
    console.log('\n' + md);
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
