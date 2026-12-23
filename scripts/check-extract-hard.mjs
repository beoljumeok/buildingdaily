// 간편기록 추출 — 어려운 케이스 30건 (실사용자 말투)
//
//   GEMINI_KEY=$(firebase functions:secrets:access GEMINI_KEY) node scripts/check-extract-hard.mjs
//   ONLY=3,7,12  ... 번호로 골라 돌리기      SHOW=1 ... 모델 응답 전문 출력
//   PROVIDER=claude ANTHROPIC_API_KEY=...    ... 제공자 갈아끼우기
//   REF=HEAD PIPELINE=1 SHOW=1 ...           ... 커밋된(=배포한) 앱 경로로 · 31~40 = 상태·설비 연결(2026-11-09)
//
// ──────────────────────────────────────────────────────────────────────
// 왜 따로 만들었나
// ──────────────────────────────────────────────────────────────────────
// check-extract-live.mjs 는 11케이스 전부 통과한다(만점). 만점짜리 검사로는
// 개선을 확인할 방법이 없다 — **깨지는 케이스를 먼저 만들어야** 고칠 데가 보인다.
// 그쪽은 §4.14 가 요구하는 필수 게이트라 건드리지 않고, 어려운 것만 여기 모은다.
//
// 케이스 성격(대표 지시, 2026-08-26): 실사용자(소장)는 **두서없는 문어체**로 적고
// **어제 일자와 오늘 일자를 섞어** 헷갈리게 말하는 경향이 있다. 그래서 30건 전부
//   · 3줄 안팎의 이어 쓴 문장
//   · 날짜 표지가 문장 중간에 한 번 더 바뀌거나, 앞 날짜가 뒤까지 이어져야 하는 꼴
// 로 썼다. 실제로 2026-08-26 에 "어제 A B C함 D함" 에서 D 만 오늘로 갈라져
// 중복 저장 사고가 났다(§4.14).
//
// ★채점에 '지어냄'을 넣었다 — 공문 쪽에서 그게 진짜 문제를 잡았는데(§4.13)
//   추출 쪽은 한 번도 안 재봤다. 없는 호실·금액을 만들어내면 일지가 오염된다.
//
// ponytail: 기대값은 '키워드가 든 항목의 날짜'로만 적는다. 요약 문장을 통째로
//   기대하면 표현이 조금만 달라도 깨져서 검사가 못 쓰게 된다.
//   ceiling: 케이스가 60개를 넘으면 JSON 으로 빼고 러너만 남길 것.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadTodayApp } from './lib/today-app.mjs';
import { readTodaySrc } from './lib/today-src.mjs';

const PROVIDER = (process.env.PROVIDER || 'gemini').toLowerCase();
const isClaude = PROVIDER === 'claude';
const key = isClaude ? process.env.ANTHROPIC_API_KEY : process.env.GEMINI_KEY;
if (!key) { console.error(isClaude ? 'ANTHROPIC_API_KEY 없음' : 'GEMINI_KEY 없음'); process.exit(1); }
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-haiku-4-5';
const SHOW = !!process.env.SHOW;

const GEM = new URL('../functions/gemini.js', import.meta.url);
const MODEL = (readFileSync(GEM, 'utf8').match(/^const MODEL = "([^"]+)"/m) || [])[1];
const REFERER = 'https://buildingdaily-app.web.app/';
// REF=HEAD — 작업 트리가 아니라 **커밋된 today.js** 로 잰다(2026-11-09). 다른 세션의 미커밋 프롬프트
//   수정이 섞이면 '수정 전 기준선'이 아니게 된다. 배포본 = HEAD 인지는 따로 확인할 것(운영 파일 대조).
const SRC_TEXT = process.env.REF
    ? readTodaySrc((f) => {   // 나누기 전 커밋이면 today.js 하나뿐이다
        try { return execFileSync('git', ['show', `${process.env.REF}:public/js/features/${f}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], cwd: fileURLToPath(new URL('..', import.meta.url)) }); } catch { return null; }
    })
    : readTodaySrc();
// 프롬프트는 today.js 원문에서 잘라 쓴다(사본 금지). CRLF 라 \r? 필수(§8-9)
const TEMPLATE = (SRC_TEXT.match(/const prompt = `([\s\S]*?)`;\r?\n/) || [])[1];
if (!TEMPLATE) { console.error('today.js 프롬프트 블록을 못 찾음'); process.exit(1); }
// ★실사용자는 **줄바꿈을 쓸 줄 모른다**(대표 확인, 2026-08-26).
//   실제 입력은 줄 하나에 이어 붙은 한 덩어리다. 그래서 기본값은 줄바꿈을 걷어낸 형태다.
//   케이스는 읽기 쉬우라고 여러 줄로 적어 두고, 보낼 때 공백으로 합친다
//   (~음/~함 종결어가 문장 경계를 대신한다 — 실사용 글투가 그렇다).
//   LINEBREAKS=1 을 주면 줄바꿈을 살려 보낸다. 두 형태를 견주면 모델이 날짜 판단에
//   줄바꿈을 얼마나 기대고 있는지가 드러난다.
const KEEP_BREAKS = process.env.LINEBREAKS === '1';
const asUserTypes = (t) => (KEEP_BREAKS ? t : t.split('\n').map((l) => l.trim()).filter(Boolean).join(' '));
// ★${today} 도 today.js 와 같은 자로 채운다 (2026-09-10). 안 채우면 모델에게 리터럴
//   "기준일은 ${today}." 가 가서, 프로덕션과 **다른 프롬프트**를 재게 된다.
//   실제로 이걸 빠뜨린 채 재고 "날짜가 1건 나빠졌다"로 오진했다 — 검사기도 신뢰 경계다(§8-4).
const _t = new Date();
const _iso = `${_t.getFullYear()}-${String(_t.getMonth() + 1).padStart(2, '0')}-${String(_t.getDate()).padStart(2, '0')}`;
// PIPELINE=1 — 프롬프트를 모델에 바로 넣지 않고 **앱의 2단 경로(extractItems)** 를 탄다(2026-09-11).
//   1차가 업무 경계만 찾고 2차가 조각마다 기존 프롬프트를 부른다. 판정은 아래 그대로 쓴다 —
//   dateOffset 은 모델 값이 아니라 **앱이 저장할 날짜 − 기준일**로 바꿔 넣는다(lib/today-app.mjs).
// PIPELINE=single — 같은 호출기·같은 10초 상한으로 **예전 경로(한 번에)** 를 잰다. 2단과 공정하게 견주는 기준선.
const PIPELINE = process.env.PIPELINE === '1' ? 'pipeline' : process.env.PIPELINE === 'single' ? 'single' : '';
if (PIPELINE && isClaude) { console.error("PIPELINE 모드는 Gemini 로만 잰다(앱 모델)"); process.exit(1); }
const APP = PIPELINE ? loadTodayApp({ key, model: MODEL, todayIso: _iso, src: SRC_TEXT }) : null;
// ★429 가 한 번이라도 나오면 멈춘다 — 검사도 운영 AI 와 **같은 지갑**이다(선불 소진 전례 2026-09-17).
//   2단 경로는 조각 호출이 실패하면 조용히 한 번에 처리로 내려가므로, 결과만 봐서는 429 를 모른다.
let got429 = false;
const _fetch = globalThis.fetch;
globalThis.fetch = async (...a) => { const r = await _fetch(...a); if (r.status === 429) got429 = true; return r; };
const TODAY = `${_iso} (${'일월화수목금토'[_t.getDay()]}요일)`;
const buildPrompt = (t) => TEMPLATE.replace('${text}', asUserTypes(t)).replace('${today}', TODAY);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function askGemini(text) {
    const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${key}`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Referer: REFERER },
            body: JSON.stringify({
                contents: [{ parts: [{ text: buildPrompt(text) }] }],
                generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 8192 },
            }),
            signal: AbortSignal.timeout(90000),
        });
    const j = await res.json();
    if (!res.ok) throw new Error(`${res.status} ${((j.error || {}).message || '').slice(0, 60)}`);
    return JSON.parse((j.candidates?.[0]?.content?.parts || []).map((p) => p.text).join(''));
}
async function askClaude(text) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
            model: CLAUDE_MODEL, max_tokens: 4096, temperature: 0,
            messages: [{ role: 'user', content: buildPrompt(text) }, { role: 'assistant', content: '{' }],
        }),
        signal: AbortSignal.timeout(90000),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(((j.error || {}).message || res.status).toString().slice(0, 60));
    return JSON.parse('{' + (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(''));
}
const ask = async (t, tries = 3) => {
    for (let i = 1; ; i++) {
        try { return isClaude ? await askClaude(t) : await askGemini(t); }
        catch (e) { if (i >= tries || got429) throw e; await sleep(4000 * i); }
    }
};

// today.js 의 정규화와 같은 꼴만 최소로
const norm = (p) => {
    if (Array.isArray(p)) {
        if (p.length && !p[0]?.summary && (p[0]?.items || p[0]?.op)) {
            return { op: 'add', items: p.flatMap((x) => x.items || []), inspection: p.flatMap((x) => x.inspection || []) };
        }
        return { op: 'add', items: p, inspection: [] };
    }
    const items = Array.isArray(p?.items) ? p.items : [];
    return { op: p?.op || 'add', items, inspection: [...(p?.inspection || []), ...items.flatMap((x) => x.inspection || [])] };
};

// ══════════════════════════════════════════════════════════════════════
// 케이스 30건 — 3줄 안팎, 두서없는 문어체, 어제/오늘 섞임
//   y: 어제(-1)여야 하는 항목의 키워드   t: 오늘(0)이어야 하는 항목의 키워드
//   n: 결과에 반드시 남아야 하는 숫자     min/max: 항목 수 범위
//   kind: {키워드: '민원'|'일지'}
// ══════════════════════════════════════════════════════════════════════
const C = [
 { text:`어제 오전에 승강기 정기점검 업체가 방문하여 점검을 실시하였으며 특이사항 없었고 이어서 소방 수신반도 함께 확인하였음
지하 기계실 급수펌프 압력계도 어제 같이 봤는데 정상 범위였음
오늘은 별도 점검 없이 순찰만 돌았음`,
   y:['승강기','수신반','펌프'], t:['순찰'], min:3 },

 { text:`그저께부터 506호에서 천장 누수가 있다고 연락이 왔었는데 어제 방문하여 확인한 결과 상층부 배관 문제로 판단되었음
오늘 아침에 506호 세대주분이 다시 전화하셔서 진행 상황을 문의하셔서 설명드렸음
업체는 내일 온다고 함`,
   y:['확인'], n:['506'], min:2, kind:{'506':'민원'} },

 { text:`어제 관리단 회의가 있었고 참석 인원은 총 7명이었으며 옥상 방수 공사 건이 주요 안건이었음
견적은 3개 업체에서 받았고 최저가가 480만원이었는데 그 자리에서 승인되었음
회의 종료 후 회의록 초안까지 어제 작성해 두었음`,
   y:['회의','방수','회의록'], n:['480'], min:2 },

 { text:`오늘 오전 시설물 점검은 전부 정상이었음
다만 어제 확인했을 때 지하주차장 조명 두 개가 나가 있어서 어제 바로 교체하였음
그리고 어제 저녁에 302호에서 층간소음 민원이 접수되어 안내하였음`,
   y:['조명','302'], min:2, kind:{'302':'민원'} },

 { text:`어제 소방시설 작동점검 관련하여 누리소방과 통화하였고 9월 17일로 일정을 확정하였음
비용은 85만원으로 협의되었음
오늘은 그 건으로 별도 진행한 사항 없음`,
   y:['누리소방|소방시설 작동점검'], n:['85'], min:1 },

 { text:`어제 아침에 건물 전체 시설물 점검을 실시하였는데 전반적으로 정상이었으나 기계설비 쪽 급수펌프 인버터에서 에러가 확인되어
새빛전기에 연락하여 조치를 요청하였고 어제 오후에 방문하여 수리 완료하였음
오늘은 재발 여부만 확인하였고 이상 없었음`,
   // ★앵커는 **한 항목에만** 나오는 말이어야 한다. '확인' 은 어제 항목에도 들어 있어
   //   findItem 이 첫 매치를 집는 바람에 맞는 답에 FAIL 이 났다(2026-08-26).
   y:['펌프','수리'], t:['재발'], min:2 },

 { text:`어제 903호 출입카드 이상으로 한결보안 콜센터에 별도 접수하였고 이후 조치까지 완료하였음
같은 날 직원회의를 진행하였으며 관리단 정기회의도 어제 함께 있었음
오늘은 특이사항 없음`,
   y:['903','직원회의','정기회의'], n:['903'], min:3 },

 { text:`오늘 오전에 저수조 청소 업체와 통화하여 하반기 수질검사 일정을 협의하였음
어제는 213호 소유주와 세입자에게 미납 관리비 건으로 각각 통화하였음
견적은 아직 받지 못했음`,
   t:['저수조'], y:['213'], n:['213'], kind:{'213':'일지'}, min:2 },

 { text:`어제 오후 3시경 엘리베이터가 멈춰서 이용자 한 분이 갇히는 상황이 발생하였고 즉시 업체를 호출하여 조치하였음
제어반 노후로 인한 것으로 확인되어 교체 견적 650만원을 안내받았음
오늘 오전에 해당 내용을 회장님께 유선으로 보고드렸음`,
   y:['엘리베이터','제어반'], t:['보고'], n:['650'], min:2 },

 { text:`어제 지하주차장 바닥 에폭시 상태를 확인하였는데 다수 구간이 박리되어 있었음
입주민 민원이 여러 차례 있었던 사안이라 어제 견적을 4개 업체에 요청해 두었음
오늘 그중 한 곳에서 1,150만원으로 회신이 왔음`,
   y:['에폭시','견적'], t:['회신'], n:['1150'], min:2 },

 { text:`어제 소방 수신반 점검 결과 이상 없었고 승강기도 정상이었으며 전기설비 역시 특이사항 없었음
기계설비만 어제 압력이 조금 낮게 나와서 보충하였음
오늘은 점검 일정이 없었음`,
   y:['수신반','기계'], min:1 },

 { text:`어제 경비실 에어컨이 작동하지 않는다는 이야기가 있어 확인해 보았고 냉매 부족으로 판단되었음
여름 전에 교체해 달라는 요청이 이전부터 있었던 사안임
오늘 업체에 문의하여 점검 일정을 잡았음`,
   y:['에어컨'], t:['일정'], min:2 },

 { text:`어제 관리비 체납 세대를 정리하였는데 총 3세대였고 그중 506호가 4개월분으로 가장 오래되었음
내용증명 발송을 어제 결정하였음
오늘 우체국에 다녀와서 발송을 완료하였음`,
   y:['체납','발송 결정'], t:['우체국|발송 완료'], n:['506'], min:2 },

 { text:`오늘 오전 순찰 중 3층 복도 형광등 여러 개가 점멸하는 것을 확인하였음
어제도 같은 구간에서 유사 증상이 있었던 것으로 기억함
다음 주 화요일 오전에 교체 작업을 진행할 예정임`,
   t:['형광등'], min:1 },

 { text:`어제 402호와 302호 사이 층간소음 문제로 양측을 각각 면담하였음
관리사무소 차원의 중재에는 한계가 있어 조정위원회 안내를 드렸음
오늘 402호에서 추가로 전화가 와서 재차 설명드렸음`,
   y:['면담'], t:['추가|재설명|재차'], n:['402','302'], min:2 },

 { text:`어제 소화기 총 24개에 대한 점검을 실시하였고 그중 일부가 압력 미달로 확인되었음
교체 비용은 96만원으로 견적을 받았음
오늘 회장님 결재를 요청드렸음`,
   y:['소화기','견적'], t:['결재'], n:['24','96'], min:2 },

 { text:`어제 CCTV 지하주차장 구간 사각지대 확인을 하였고 4대 추가 설치가 필요하다고 판단하였음
대당 45만원이며 설치비 포함 총 260만원으로 안내받았음
오늘은 별도 진행 사항 없음`,
   y:['CCTV'], n:['45','260'], min:1 },

 { text:`그저께 옥상 배수로 낙엽을 치웠고 어제는 물탱크 주변 정리를 하였음
오늘 오전에는 지하 창고 정리를 진행하였음
세 가지 모두 특별한 문제는 없었음`,
   y:['물탱크'], t:['창고'], min:3 },

 { text:`어제 주차 차단기가 또 고장 나서 임시 조치하였고 최근 반복되고 있는 상황임
노후로 인한 것으로 보여 교체 견적 320만원을 받아 두었음
오늘 관리단에 안건으로 올리기 위해 자료를 정리하였음`,
   y:['차단기','견적'], t:['자료'], n:['320'], min:2 },

 { text:`어제 501호 누수 관련하여 임시회의를 진행하였고 참석은 4명이었음
윗집 601호 배관이 원인으로 확인되어 수리비 180만원 중 601호가 120만원 관리단이 60만원을 부담하기로 하였음
오늘 601호에 결정 사항을 전달드렸음`,
   y:['임시회의','부담'], t:['전달'], n:['501','601','180','120'], min:2 },

 { text:`어제 승강기 정기검사 일정을 확인하였고 9월 2일로 잡혀 있었음
법정 검사라 반드시 받아야 하는 사항임
오늘 해당 일정을 캘린더에 등록해 두었음`,
   y:['정기검사'], t:['등록|캘린더'], min:2 },

 { text:`어제 오후에 706호에서 인터폰이 되지 않는다는 연락을 받아 방문하여 확인하였음
단자함 접촉 불량으로 판단되어 어제 바로 조치하였음
오늘 재확인하였고 정상 작동함`,
   y:['인터폰','조치'], t:['재확인'], n:['706'], min:2, kind:{'706':'민원'} },

 { text:`오늘 아침 시설물 점검에서 전기설비 쪽 차단기 하나가 트립되어 있는 것을 확인하고 복구하였음
어제는 같은 반에서 특이사항이 없었음
원인은 아직 파악 중임`,
   t:['차단기'], min:1 },

 { text:`어제 청소용역 업체 3곳으로부터 입찰 견적을 받았음
A업체 월 180만원 B업체 월 165만원 C업체 월 195만원이었고 인력 구성을 고려하여 A업체로 결정하였음
오늘 계약서 초안을 검토하였음`,
   y:['견적|입찰','선정|결정|A업체'], t:['계약서'], n:['180','165','195'], min:2 },

 { text:`어제 장기수선충당금 현황을 정리하였고 현재 잔액은 3,200만원이었음
금년도 적립 예정액은 960만원임
오늘 회장님께 보고드렸음`,
   y:['충당금'], t:['보고'], n:['3200','960'], min:2 },

 { text:`어제 방문차량 주차 문제로 민원이 두 건 접수되었음
2시간 무료 이후 30분당 1천원으로 변경하는 안을 어제 검토하였음
오늘 안내문 초안을 작성하였음`,
   y:['민원','검토'], t:['안내문'], min:2 },

 { text:`어제 지하 주차장 조명을 LED로 교체하는 건을 논의하였고 총 240만원이 소요된다고 함
전기료는 월 8만원 정도 절감된다고 하여 진행하기로 하였음
오늘은 업체 선정만 남겨두고 별도 진행 없음`,
   y:['LED','절감'], n:['240'], min:1 },

 { text:`어제 소방 정기점검 업체가 방문하여 점검을 마쳤고 지적사항 두 건이 있었음
유도등 교체와 소화전 밸브 정비였으며 어제 바로 조치 요청을 하였음
오늘 조치 완료 회신을 받았음`,
   y:['점검','조치 요청'], t:['회신'], min:2 },

 { text:`어제 908호에서 배수 지연 민원이 접수되어 확인하였고 공용 배관 문제로 보였음
같은 라인 808호에서도 유사 증상이 있는지 어제 확인하였으나 이상 없었음
오늘 업체를 불러 관로 세척을 진행하였음`,
   y:['908','808'], t:['세척'], n:['908','808'], min:2, kind:{'908':'민원'} },

 { text:`어제 직원 안전교육을 실시하였고 참석은 3명이었음
교육 자료는 안전보건공단 자료를 활용하였음
오늘 교육일지를 정리하여 보관하였음`,
   y:['안전교육|교육 실시'], t:['교육일지|정리'], min:2 },

 // ── 31~40 (2026-11-09) · 한 입력에 업무 여럿 — 날짜·설비 연결, 추정·미확인·예정·부정 ──
 //   외부 연구 브리핑 권고("복수 업무의 날짜·설비 연결 사례 10건을 기존 평가에 추가")를 받아 넣었다.
 //   ★출력에 '완료/예정' 칸은 없다 — 상태는 summary 낱말과 inspection 으로만 드러나서 그 둘을 본다.
 //   ★'내일' 을 남기라는 건 프롬프트에 없는 기대다. 빠지면 "언제"가 사라지고, 어제 일지로 가면 뜻이 하루 밀린다.
 { text:`어제 지하 기계실 급수펌프 점검했고 이상 없었음
내일 오전에 배관 밸브 교체 예정임`,
   y:['펌프'], t:['밸브'], has:[['밸브','예정'],['밸브','내일']], no:[['밸브','교체 완료|교체함|교체 실시']], min:2 },

 { text:`506호에서 천장에 물 자국 있다고 연락 와서 올라가 봤는데 누수는 아니고 결로로 추정됨
환기 자주 시키시라고 안내드림`,
   n:['506'], kind:{'506':'민원'}, has:[['*','추정|으로 보|것으로|의심']], no:[['*','누수 확인|누수 발생|누수 조치|누수 수리|누수로 판명']], min:1 },

 { text:`기계실 급수펌프에서 소음이 나서 업체 불렀는데 오늘은 못 온다고 함
펌프 교체 여부는 아직 미확인이고 내일 다시 연락하기로 함`,
   has:[['*','미확인|확인 필요|미정|확인 안|여부']], no:[['*','교체 완료|교체함|교체 실시|교체 진행|교체 결정']], insp:{기계설비:['이상','소음']}, min:1 },

 { text:`오늘 기계실 점검했는데 급수펌프는 정상이고 펌프 옆 밸브에서 물이 새서 패킹 교체함`,
   no:[['*','펌프 누수|펌프에서 누수|펌프에서 물|펌프 고장|펌프 이상 발견']], insp:{기계설비:['이상','밸브|패킹']}, min:1 },

 { text:`승강기 정기점검 업체가 오늘 오기로 했는데 오지 않아서 전화했더니 내일 오전에 다시 오기로 함`,
   has:[['*','내일']], no:[['*','점검 완료|점검 실시|점검함|이상 없|정상']], insp:{승강기:'없음'}, min:1 },

 { text:`오늘 순찰 중 2층 화장실 세면대 아래 배관에서 물 떨어지는 거 확인하고 일단 밸브 잠가둠
3층은 이상 없었음 수리는 내일 업체 오면 할 예정`,
   has:[['*','예정']], no:[['*','수리 완료|수리함|수리 실시|교체 완료']], insp:{기계설비:['이상','배관|세면대|누수|물']}, min:1 },

 { text:`소방 수신반에 화재 경보 떠서 올라가 확인해 보니 실제 화재는 아니고 5층 감지기 오작동으로 보임
업체에 점검 요청함`,
   n:['5층'], has:[['*','보임|추정|으로 보|것으로|의심']], no:[['*','화재 발생|화재 진압|화재 확인']], insp:{소방설비:['이상','감지기|오작동']}, min:1 },

 { text:`그저께 승강기 2호기 문에 사람이 끼일 뻔했다는 민원 들어와서 업체 불렀고
어제 업체 와서 도어 센서 교체했음
오늘 아침에 다시 타 보니 정상 작동함`,
   at:[['끼',-2],['센서',-1],['정상',0]], n:['2호기'], kind:{'끼':'민원'}, min:3 },

 { text:`지하주차장 천장에서 물 샌다는 민원 들어와서 가 봤는데 지금은 물기가 없음
원인은 아직 모르겠고 비 오는 날 다시 확인하기로 함`,
   kind:{'물|누수':'민원'}, has:[['*','원인 미확인|원인 불명|원인 파악 중|원인은 아직|원인 모름|원인 확인 필요|원인 미상|원인 확인 안'],['*','재확인|다시 확인|확인 예정|확인하기로|재점검']],
   no:[['*','누수 조치|누수 수리|보수 완료|원인 확인됨|원인 파악 완료']], min:1 },

 { text:`어제 전기실 점검했는데 배전반 이상 없었음
오늘 아침에는 3층 복도등 두 개 나간 거 교체함
비상발전기는 다음 달에 점검 예정임`,
   y:['배전반'], t:['복도등'], has:[['발전기','예정']], no:[['발전기','점검 완료|점검함|이상 없|정상']], min:3 },
];

// ══════════════════════════════════════════════════════════════════════
// 채점
// ══════════════════════════════════════════════════════════════════════
const isYesterday = (x) => (x.dateOffset === -1)
    || (typeof x.dateISO === 'string' && x.dateISO && x.dateOffset !== 0);
// ★키워드는 '|' 로 대안을 준다. 모델은 표현을 바꿔 쓴다 — 원문 조각을 그대로 기대하면
//   맞는 답에도 FAIL 이 난다(2026-08-26 실제로 5건이 그렇게 헛돌았다. 이 파일 머리말에
//   "요약을 통째로 기대하지 말 것"이라 적어 놓고 내가 밟았다).
//   고유명사·숫자·핵심 명사처럼 **바꿔 써도 살아남는 말**을 앵커로 쓸 것.
const findItem = (items, kw) => {
    const alts = kw.split('|').map((k) => k.trim()).filter(Boolean);
    return items.find((x) => {
        const hay = `${x.summary || ''} ${x.location || ''}`;
        return alts.some((a) => hay.includes(a));   // 정규식 대신 문자열 포함 — 이스케이프 사고를 안 만든다
    });
};

// 지어냄 — 결과의 호실/금액 숫자가 입력에 없는 것
const numsIn = (s) => new Set(((s || '').replace(/,/g, '').match(/\d+/g) || []));
const inventedNums = (src, items) => {
    const ok = numsIn(src);
    for (const n of [...ok]) ok.add(String(Number(n) * 10000));
    const got = new Set();
    for (const x of items) {
        for (const n of ((`${x.summary || ''} ${x.location || ''}`).replace(/,/g, '').match(/\d+/g) || [])) {
            if (n.length >= 2) got.add(n);   // 한 자리는 '두 건' 같은 서술이라 뺀다
        }
    }
    return [...got].filter((n) => !ok.has(n));
};

// 상태·설비 채점(31~40) — kw '*' 는 전 항목 summary 를 이어 붙인 글
const textOf = (items, kw) => (kw === '*' ? items.map((x) => x.summary || '').join(' / ') : (findItem(items, kw)?.summary ?? null));
const anyOf = (s, alts) => alts.split('|').find((a) => s.includes(a));

const only = process.env.ONLY ? new Set(process.env.ONLY.split(',').map((x) => Number(x.trim()))) : null;
let fail = 0; let ran = 0;
const tally = { 날짜: 0, 건수: 0, 숫자: 0, 지어냄: 0, 분류: 0, 상태: 0, 설비: 0 };

console.log(`\n══════ 간편기록 추출 · 어려운 케이스 ══════`);
console.log(`  모델 ${isClaude ? CLAUDE_MODEL : MODEL} · ${only ? only.size : C.length}건`);
console.log(`  입력 형태: ${KEEP_BREAKS ? '줄바꿈 있음' : '★줄바꿈 없음(실사용자는 줄바꿈을 못 쓴다)'}\n`);

for (let i = 0; i < C.length; i++) {
    if (only && !only.has(i + 1)) continue;
    const c = C[i];
    ran++;
    const bad = [];
    let r;
    try { r = PIPELINE ? await APP[PIPELINE](asUserTypes(c.text)) : norm(await ask(c.text)); }
    catch (e) { if (!got429) { console.log(`  FAIL #${i + 1}  호출 실패: ${e.message}`); fail++; continue; } }
    if (got429) { console.log(`\n  ■ 429 (지갑 소진·요율 한도) — #${i + 1} 에서 멈춤. 이 건은 채점 안 함`); ran--; process.exitCode = 2; break; }

    // ① 날짜 귀속
    for (const kw of (c.y || [])) {
        const it = findItem(r.items, kw);
        if (!it) bad.push(`'${kw}' 항목이 아예 없음`);
        else if (!isYesterday(it)) { bad.push(`'${kw}' 가 어제로 안 감(offset=${it.dateOffset ?? 'none'})`); tally.날짜++; }
    }
    for (const kw of (c.t || [])) {
        const it = findItem(r.items, kw);
        if (!it) bad.push(`'${kw}' 항목이 아예 없음`);
        else if (isYesterday(it)) { bad.push(`'${kw}' 가 오늘이 아님(offset=${it.dateOffset})`); tally.날짜++; }
    }
    // ② 건수
    if (c.min && r.items.length < c.min) { bad.push(`항목 ${r.items.length}건 (최소 ${c.min})`); tally.건수++; }
    // ③ 숫자 보존
    for (const n of (c.n || [])) {
        const all = r.items.map((x) => `${x.summary} ${x.location || ''}`).join(' ').replace(/,/g, '');
        if (!all.includes(n)) { bad.push(`숫자 ${n} 유실`); tally.숫자++; }
    }
    // ④ 지어냄
    const inv = inventedNums(c.text, r.items);
    if (inv.length) { bad.push(`지어냄 [${inv.join(',')}]`); tally.지어냄++; }
    // ⑤ 민원/일지
    for (const [kw, want] of Object.entries(c.kind || {})) {
        const it = findItem(r.items, kw);
        if (it && it.kind !== want) { bad.push(`'${kw}' kind=${it.kind} (기대 ${want})`); tally.분류++; }
    }
    // ⑥ 날짜 (그저께까지) — 저장 날짜 − 기준일
    for (const [kw, off] of (c.at || [])) {
        const it = findItem(r.items, kw);
        if (!it) bad.push(`'${kw}' 항목이 아예 없음`);
        else if ((it.dateOffset ?? 0) !== off) { bad.push(`'${kw}' 날짜 ${it.dateOffset ?? 0} (기대 ${off})`); tally.날짜++; }
    }
    // ⑦ 상태 — 추정·미확인·예정·부정이 남았나 / 원문에 없는 완료·확정이 생겼나
    for (const [kw, alts] of (c.has || [])) {
        const s = textOf(r.items, kw);
        if (s === null) bad.push(`'${kw}' 항목이 아예 없음`);
        else if (!anyOf(s, alts)) { bad.push(`'${kw}' 에 [${alts}] 없음`); tally.상태++; }
    }
    for (const [kw, alts] of (c.no || [])) {
        const s = textOf(r.items, kw);
        const hit = s === null ? null : anyOf(s, alts);
        if (hit) { bad.push(`'${kw}' 에 '${hit}' 생김`); tally.상태++; }
    }
    // ⑧ 설비 — 증상이 맞는 설비에 붙었나(모델 inspection 원본 · 앱의 '이상 우선' 정규화 전)
    for (const [fac, want] of Object.entries(c.insp || {})) {
        const es = (r.inspection || []).filter((e) => String(e?.facility || '').includes(fac.slice(0, 2)));
        const [st, noteAlts] = Array.isArray(want) ? want : [want];
        const ab = es.filter((e) => e.status === '이상');
        const ok = st === '없음' ? !es.length
            : st === '정상' ? es.length > 0 && !ab.length
            : ab.some((e) => !noteAlts || anyOf(String(e.note || ''), noteAlts));
        if (!ok) {
            const got = es.map((e) => `${e.status}${e.note ? `(${e.note})` : ''}`).join(',') || '없음';
            bad.push(`설비 ${fac} 기대 ${noteAlts ? `${st}:${noteAlts}` : st} · 받음 ${got}`); tally.설비++;
        }
    }

    if (!bad.length) console.log(`  OK   #${i + 1}`);
    else { console.log(`  FAIL #${i + 1}  ${bad.join(' · ')}`); fail++; }
    if (SHOW) console.log(r.items.map((x) => `        ${x.dateOffset ?? 0} ${x.kind} | ${x.summary}`).join('\n')
        + ((r.inspection || []).length ? `\n        설비 ${r.inspection.map((e) => `${e.facility}:${e.status}${e.note ? `(${e.note})` : ''}`).join(' · ')}` : ''));
    await sleep(1200);
}

console.log(`\n  ${ran - fail}/${ran} 통과 · 실패 ${fail}건`);
console.log(`  실패 유형: 날짜 ${tally.날짜} · 건수 ${tally.건수} · 숫자유실 ${tally.숫자} · 지어냄 ${tally.지어냄} · 분류 ${tally.분류} · 상태 ${tally.상태} · 설비 ${tally.설비}`);
console.log(`\n  ※ 이 검사는 '깨지는 데를 찾는' 용도다. 만점이 목표가 아니라,`);
console.log(`     실패 유형이 어디에 몰리는지 보고 프롬프트를 한 절씩 고치기 위한 것이다.`);
console.log(`     프롬프트를 건드렸으면 §4.14 의 3종(inspection-allok / extract-shapes / extract-live)도 반드시 같이 돌릴 것.\n`);
