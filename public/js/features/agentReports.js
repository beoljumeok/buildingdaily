// 본사 에이전트의 두 보고 — 문제 예측(재발 우려) · 사업장 분석(주변 시장) · 2026-12-25
//   숫자와 차례는 서버가 센다(functions/weekly.js buildForecast · functions/market.js). 여기는 그리기와 AI 한 줄의 재료만.
//   ★확률·예상 날짜·이 건물의 임대료·공실률은 만들지 않는다 — 기록과 공공자료에 없다.
//   ★AI 줄은 groundSummary 가 다시 센다 — 근거 번호가 없거나 근거에 없는 숫자가 든 줄은 싣지 않는다.
//   검사: node scripts/check-hq-reports.mjs
import { html } from '../utils/dom.js';

const md = iso => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
const n = v => Number(v || 0).toLocaleString('ko-KR');
const JSON_RULE = (example) => `- 별표(*)나 우물정(#) 같은 기호는 쓰지 않는다.\n- JSON 으로만 답한다: ${example}`;

// ── 문제 예측 ──
export const MAX_HINTS = 12;   // AI 에게 한 번에 묻는 건수 — 프롬프트 상한(2만 자) 안쪽
const stateOf = f => [f.open ? '미해결' : f.closed ? '최근 건 완료' : '완료 기록 없음', f.refixed ? '조치 후 재발' : ''].filter(Boolean).join(' · ');
const timesOf = f => `${f.times}회 발생 · ${f.gaps.join('일, ')}일 간격`;
export const forecastItems = (r, siteName) => r.items.slice(0, MAX_HINTS).map((f, i) => ({ n: i + 1, key: i,
    text: `${siteName(f.aptId)} ${f.key} · ${timesOf(f)} · ${stateOf(f)} · 기록: ${f.evidence.map(e => `${md(e.date)} ${e.text}`).join(' / ')}` }));
export const forecastPrompt = items => `다음은 건물 관리 현장에서 되풀이된 문제와 그 기록이다. 번호마다 본사 담당자가 다시 나기 전에 먼저 확인할 일을 한 줄로 쓴다.
- 개조식 한 문장(~ 확인, ~ 요청으로 끝냄), 35자 안팎. 번호마다 한 줄, refs 에는 그 번호 하나만.
- 기록에 적힌 흐름(무엇을 했고 무엇이 남았나)에서만 고른다. 기록에 없는 원인을 단정하지 않는다.
- 원본에 있는 날짜·층·호수는 그대로 쓰고, 원본에 없는 날짜·금액·확률·업체명을 새로 지어내지 않는다.
${JSON_RULE('{"lines":[{"text":"...","refs":[1]}]}')}
기록:
${items.map(it => `[${it.n}] ${it.text}`).join('\n')}`;

export function forecastView(f, siteName, srcButton) {
    const r = f.result;
    if (!r.items.length) return html`<p class="hqm-empty">최근 ${r.days}일 기록에서 재발 우려 건을 찾지 못했습니다.</p>`;
    const hints = new Map((f.summary?.lines || []).map(l => [l.refs[0].key, l.text]));
    return html`<header class="hqa-res-head"><h2>재발 우려 ${r.total}건</h2><p class="hqm-muted">현장 ${r.sites}곳 · 최근 ${r.days}일 일지·민원 · ${f.at} 기준 · 발생 많은 순</p></header>
        ${r.truncated ? html`<p class="hqm-notice" role="alert">기록이 많은 현장은 일부만 반영했습니다.</p>` : ''}
        ${r.total > r.items.length ? html`<p class="hqm-muted">상위 ${r.items.length}건만 표시합니다.</p>` : ''}
        ${f.summary?.error ? html`<p class="hqm-muted">AI 우선 확인 사항은 작성하지 못했습니다.</p>` : ''}
        <ol class="hqa-forecast">${r.items.map((x, i) => html`<li><div class="hqa-forecast-head"><h3>${siteName(x.aptId)} · ${x.key}</h3><span>${timesOf(x)}</span></div>
            <p>${stateOf(x)}</p>
            ${hints.has(i) ? html`<p class="hqa-hint"><b>우선 확인</b>${hints.get(i)}<small>AI</small></p>` : f.summary?.busy && i < MAX_HINTS ? html`<p class="hqm-muted">우선 확인 사항 작성 중…</p>` : ''}
            <ul>${x.evidence.map(e => html`<li><time datetime="${e.date}">${md(e.date)}</time><span>${e.text}</span>${srcButton(x.aptId, e.source)}</li>`)}</ul></li>`)}</ol>`;
}

// ── 사업장 분석 ──
const won = man => { const e = Math.floor(man / 10000), m = man % 10000; return [e ? n(e) + '억' : '', m || !e ? n(m) + '만' : ''].filter(Boolean).join(' ') + '원'; };
const pct = (part, whole) => whole ? Math.round(part / whole * 100) : 0;
const ym = v => `${v.slice(0, 4)}년 ${Number(v.slice(4, 6))}월`;
const floors = b => [b.up ? `지상 ${b.up}층` : '', b.down ? `지하 ${b.down}층` : ''].filter(Boolean).join(' · ');
const kinds = (list, total, max) => list.slice(0, max).map(k => `${k.name} ${n(k.count)}곳(${pct(k.count, total)}%)`).join(', ');

export function marketItems(r) {
    const { building: b, market: m, trades: t } = r, out = [], add = (label, text) => out.push({ n: out.length + 1, label, text });
    if (!b.error) add('건물', [b.name, b.use, floors(b), b.area ? `연면적 ${n(Math.round(b.area))}㎡` : '', b.approved ? `사용승인 ${b.approved.slice(0, 4)}년(${Number(r.today.slice(0, 4)) - Number(b.approved.slice(0, 4))}년 됨)` : ''].filter(Boolean).join(' · '));
    if (!m.error) {
        add('주변 상권', `반경 ${m.radius}m 상가 ${n(m.total)}곳 · ${kinds(m.kinds, m.total, 5)}`);
        // ★많은 업종 5개만 주면 이 건물에 적은 업종(음식 2% 대 27%)이 빠져 AI 가 '주변과 유사'라고 쓴다(12-25 실측 6번 중 4번) — 화면 결론이 뽑는 것과 같은 업종을 준다
        const far = picks(shopRows(m)).map(x => `${x.name}(이 건물 ${pct(x.here, m.own.total)}%, 주변 ${pct(x.near, m.total)}%)`).join(', ');
        add('이 건물 상가', `등록된 상가 ${n(m.own.total)}곳 · ${kinds(m.own.kinds, m.own.total, 5)}${far ? ` · 주변과 차이가 큰 업종은 ${far}` : ''}`);
    }
    if (!t.error) {
        add('주변 거래', `${t.dong} 상업용 매매 12개월 ${n(t.count)}건${t.recent === undefined ? '' : ` · 최근 6개월 ${n(t.recent)}건 · 직전 6개월 ${n(t.before)}건`} · 이 건물 거래 ${n(t.here)}건`);
        if (t.median) add('거래 가격', `${t.dong} 호실 단위 거래 ㎡당 중위가격 ${n(t.median)}만원(${n(t.medianOf)}건)`);
    }
    return out;
}
export const marketPrompt = (r, items) => `다음은 '${r.address}' 건물과 주변의 공공자료다. 건물 관리 회사가 관리단 회의에서 먼저 말할 내용을 2~3줄로 쓴다.
- 각 줄은 개조식 한 문장(~함, ~임으로 끝냄), 50자 안팎. 이 건물과 주변이 어떻게 다른지, 거래가 늘었는지 줄었는지를 먼저 고른다.
- 각 줄의 근거 번호를 refs 에 단다(아래 [번호]). 근거가 없는 줄은 쓰지 않는다.
- 원본에 있는 숫자는 그대로 쓰고, 원본에 없는 숫자·까닭·전망을 새로 지어내지 않는다. 값이 오를지 내릴지, 사고팔라는 말은 쓰지 않는다.
- 이 건물의 임대료와 공실률은 자료에 없으니 쓰지 않는다.
${JSON_RULE('{"lines":[{"text":"...","refs":[1,2]}]}')}
자료:
${items.map(it => `[${it.n}] ${it.label} — ${it.text}`).join('\n')}`;

// 자료 하나에 문서 둘이다(2026-12-25 대표 — 시안 A안을 고른 뒤 "웹버전은 톤이 안 맞네")
//   · 화면 = .mkt-web — AI 리포트 틀(요약 · 결론 문장 · 근거 자료). 값은 본사_디자인_기준.md. 그림(3D)은 없다
//   · 인쇄 = .mkt-in — 관리단에게 나가는 카드형 A안(docs/design/market-report-20261225)
//   인쇄 창(print.js)은 앱 CSS 를 안 싣기 때문에 모양을 문서 안에 같이 넣는다(글꼴도 — 그래서 맨 위 @import).
//   ★${DOC} — 화면에선 본사 공통 규칙(#hqScreen …)이 여백·글자를 덮어서 그보다 세게, 인쇄 창에선 #hqScreen 이 없어 body 로 맞는다
//   ★막대는 배경색이 아니라 굵은 테두리로 그린다 — '배경 그래픽'을 끈 흑백 인쇄에서도 남는다
//   ★인쇄 A4 한 장은 높이를 못 박지 않고 내용으로 맞춘다(운영 가이드 §4.9) — 줄을 더하면 check-hq-reports R7 로 잴 것
const HQ = '#hqScreen#hqScreen#hqScreen', DOC = `:is(${HQ},body) .mkt-doc`, D = `${DOC} .mkt-`;
const DOC_CSS = `<style>
@import url("fonts/pretendard/pretendardvariable-dynamic-subset.min.css");
${DOC}{color:#1C1C1C;font:400 16px/1.5 'Pretendard Variable',Pretendard,'Malgun Gothic',sans-serif;word-break:keep-all;overflow-wrap:anywhere}
${DOC} *{box-sizing:border-box;margin:0;padding:0;border:0;background:none;font:inherit;color:inherit;letter-spacing:inherit;list-style:none}
${D}sm{font-size:14px;color:#4A4B4C}
${D}own{font-weight:600;color:#5B47E0}
${D}nb{white-space:nowrap}
${D}head p{color:#4A4B4C}
${D}key{display:flex;gap:16px;margin-left:auto;font-size:14px;color:#4A4B4C}
${D}key span{display:flex;align-items:center;gap:6px}
${D}key span::before{content:"";width:0;height:12px;border-left:12px solid #BFC3CA;border-radius:3px}
${D}key .mkt-own::before{border-color:#5B47E0}
${D}bars li{display:grid;grid-template-columns:104px minmax(0,1fr);align-items:center}
${D}bars li > span{font-weight:600}
${D}bars li:nth-child(n+5) > span{font-weight:400}
${D}bar{display:flex;align-items:center;gap:8px;white-space:nowrap}
${D}bar i{flex:none;width:calc((100% - 96px)*var(--v));border-top:8px solid #BFC3CA;border-radius:0 2px 2px 0}
${D}bar b{font-weight:600}
${D}bar span{margin-left:-2px;font-weight:400;color:#4A4B4C}
${D}bar.mkt-own i{border-color:#5B47E0}
${D}lot,${D}facts dd,${D}src dt{font-weight:600}
${D}won{white-space:nowrap}
${D}num small{display:inline}
${D}miss p,${D}facts dt{color:#4A4B4C}
${D}web{display:none}
@media screen{
${HQ} .mkt-wrap{position:relative;max-width:1200px}
${HQ} .mkt-wrap .hqa-doc-tools{position:absolute;top:0;right:0;z-index:1}
${DOC}{container:mkt/inline-size}
${D}in{display:none}
${D}web{display:block}
${D}web h2{margin-right:80px;font-size:20px;line-height:1.4;font-weight:700}
${D}web h3{font-size:14px;font-weight:600;color:#4A4B4C}
${D}web h4{font-size:18px;line-height:1.5;font-weight:700}
${D}web h5,${D}web b{font-weight:600}
${D}web p{line-height:1.7}
${D}web .mkt-when{margin-top:4px;font-size:14px;line-height:1.5;color:#4A4B4C}
${D}cols{margin-top:24px}
${D}say2 p{margin-top:8px}
${D}say2 p + p{margin-top:4px}
${D}say2 b{font-weight:700}
${D}cite{display:inline-block;margin-left:8px;padding:0 8px;border-radius:4px;background:#F5F6F8;font-size:14px;line-height:1.5;font-weight:400;color:#4A4B4C;white-space:nowrap;vertical-align:1px}
${D}cite + .mkt-cite{margin-left:4px}
${D}find{margin-top:24px;padding-top:24px;border-top:1px solid #EAECEF}
${D}find + .mkt-find{margin-top:32px}
${D}find > * + *{margin-top:16px}
${D}find > .mkt-all,${D}find > :is(h3,p) + p{margin-top:8px}
${D}web p{text-wrap:wrap}
${D}ttl{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 16px}
${D}ttl .mkt-key{margin:0}
${D}chart li{display:grid;grid-template-columns:104px minmax(0,1fr);align-items:center}
${D}chart li + li{margin-top:16px}
${D}chart i{border-top-width:16px;width:calc((100% - 144px)*var(--v))}
${D}chart b,${D}half b{font-size:28px;line-height:1.4;font-weight:700;color:#4A4B4C}
${D}chart .mkt-own b{color:#5B47E0}
${D}chart .mkt-bar span{margin:0;font-size:14px}
${D}half{display:grid;grid-template-columns:104px 152px 80px auto;align-items:baseline;justify-content:start;font-size:14px;color:#4A4B4C}
${D}half i{margin-left:16px;font-size:18px}
${D}half b:last-child{color:#1C1C1C}
${D}deals{font-size:14px}
${D}deals li{display:grid;grid-template-columns:104px 152px minmax(0,1fr) auto;padding:12px 0;border-top:1px solid #EAECEF;color:#4A4B4C}
${D}deals li > :nth-child(2),${D}deals li > b{color:#1C1C1C}
${D}deals li > b{padding-left:16px;text-align:right}
${D}deals h3{margin-bottom:8px}
${D}all{font-size:14px}
${D}all summary{display:inline-block;cursor:pointer;color:#4A4B4C;text-decoration:underline;text-underline-offset:4px}
${D}all table{width:100%;margin-top:12px;border-collapse:collapse;table-layout:fixed}
${D}all :is(th,td){padding:8px 0;border-top:1px solid #EAECEF;text-align:left}
${D}all :is(th,td):first-child{width:104px}
${D}all :is(th,td):nth-child(2){width:152px}
${D}all th{font-weight:600}
${D}all td span,${D}all dt{color:#4A4B4C}
${D}all dl{margin-top:8px}
${D}all dl div{display:grid;grid-template-columns:80px minmax(0,1fr);padding:4px 0}
${D}from{margin-top:32px;font-size:14px;color:#4A4B4C}
${D}from p{line-height:1.5}
${D}from h5{color:#1C1C1C}
${D}from li{padding:16px 0;border-top:1px solid #EAECEF}
${D}from li > * + *{margin-top:4px}
${D}from ul{margin:12px 0 8px}
${D}from > p{margin-top:8px}
}
@container mkt (min-width:880px){
${D}cols{display:grid;grid-template-columns:minmax(0,1fr) 288px;gap:32px;align-items:start}
${D}from{margin-top:0;padding-left:32px}
}
@container mkt (max-width:600px){
${D}chart li{grid-template-columns:minmax(0,1fr)}
${D}half{grid-template-columns:104px auto}
${D}half i{display:none}
${D}deals li{grid-template:"d w" auto "l w" auto "k k" auto/minmax(0,1fr) auto}
${D}deals li > b{grid-area:w}
${D}deals li > :nth-child(3){grid-area:k}
${D}all summary{padding:12px 0}
}
@media print{
${DOC}{font-size:13.33px;line-height:1.45}
${D}in{padding:0 2px}
${D}sm,${D}key,${D}here,${D}bar span,${D}facts dt{font-size:12px}
${D}emo{display:block;width:26px;height:26px}
${D}head{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px;padding:0 4px}
${D}head h2,${D}h h3,${D}miss h3{font-size:16px;line-height:1.4;font-weight:700}
${D}card{margin-top:8px;padding:12px 18px;border:1px solid #B4B8BF;border-radius:14px;background:#FFFFFF;break-inside:avoid}
${D}line{display:grid;grid-template-columns:calc(var(--say)*1.44) minmax(0,1fr);gap:10px;align-items:center}
${D}line + .mkt-line{margin-top:3px}
${D}line .mkt-emo{width:calc(var(--say)*1.44);height:calc(var(--say)*1.44)}
${D}say{font-size:var(--say);line-height:1.4;font-weight:700;letter-spacing:-.02em;text-wrap:balance}
${D}ai{margin-top:4px;padding-left:calc(var(--say)*1.44 + 10px)}
${D}kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-top:8px}
${D}kpi{position:relative;margin:0;padding:9px 16px}
${D}kpi .mkt-emo{position:absolute;top:8px;right:14px;width:34px;height:34px}
${D}num{font-size:28px;line-height:36px;font-weight:700;letter-spacing:-.02em}
${D}kpi p + p{margin-top:1px;text-wrap:balance}
${D}two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 10px}
${D}two.mkt-solo{display:block}
${D}h{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin-bottom:6px}
${D}h > .mkt-sm,${D}list h4,${D}scr{display:none}
${D}bars{display:flex;flex-direction:column;justify-content:space-between;height:calc(100% - 32px)}
${D}solo .mkt-bars{height:auto}
${D}bars li{grid-template-columns:88px minmax(0,1fr)}
${D}bars li + li{margin-top:4px}
${D}bars li:nth-child(-n+4) > span,${D}bar.mkt-own b{font-weight:700}
${D}bar{line-height:15.5px}
${D}bars li:nth-child(-n+4) .mkt-bar + .mkt-bar{margin-top:2px}
${D}bars li:nth-child(n+5) .mkt-bar{font-size:12px}
${D}bar i{width:calc((100% - 78px)*var(--v));border-top-width:11px;border-color:#B4B8BF;border-radius:0 3px 3px 0}
${D}bars li:nth-child(n+5) i{border-top-width:7px;border-radius:0 2px 2px 0}
${D}key span::before{border-color:#B4B8BF}
${D}deal{display:grid;grid-template:"h" auto "c" auto "p" auto "l" 1fr/minmax(0,1fr)}
${D}deal .mkt-h{grid-area:h;margin:0}
${D}vs{grid-area:c;margin-top:7px}
${D}pair{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;padding:5px 10px;border:1px solid #C4C8CE;border-radius:10px;text-align:center}
${D}pair b{display:block;font-size:24px;line-height:31px;font-weight:600;letter-spacing:-.02em;color:#4A4B4C}
${D}pair i{font-size:18px;color:#4A4B4C}
${D}pair :last-child b{font-size:28px;font-weight:700;color:#1C1C1C}
${D}pair :last-child .mkt-sm{font-weight:600;color:#1C1C1C}
${D}here{grid-area:p;align-self:start;margin-top:6px;font-size:13.33px}
${D}list{grid-area:l;margin-top:1px}
${D}list li{display:grid;grid-template:"a p" auto "s s" auto/minmax(0,1fr) auto;column-gap:8px;align-items:baseline;padding:3.5px 0}
${D}list li + li{border-top:1px solid #C4C8CE}
${D}list li:last-child{padding-bottom:0}
${D}lot{grid-area:a}
${D}list li .mkt-sm{grid-area:s}
${D}won{grid-area:p;font-size:14px;font-weight:700}
${D}more{margin-top:4px}
${D}solo .mkt-deal{grid-template:"h h" auto "c l" auto "p l" 1fr/250px minmax(0,1fr);column-gap:28px}
${D}facts{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:3px 12px}
${D}facts div{order:2;grid-column:span 4;display:grid;grid-template-columns:62px minmax(0,1fr);align-items:baseline}
${D}facts div:nth-child(1){order:0;grid-column:1/-1}
${D}facts div:nth-child(2){order:0;grid-column:span 8}
${D}facts div:nth-child(9){order:1}
${D}facts div:last-child{grid-column:1/-1}
${D}miss{display:grid;grid-template:"i h" auto "i t" auto/26px minmax(0,1fr);gap:3px 8px}
${D}miss .mkt-emo{grid-area:i}
${D}miss h3{grid-area:h;padding-top:1px}
${D}miss p{grid-area:t}
${D}foot > div + div{margin-top:4px}
${D}foot .mkt-emo,${D}foot > div + div h3{display:none}
${D}foot > div:first-child :is(h3,p){display:inline;margin-right:6px}
${D}foot h3{font-weight:700}
${D}src{display:grid;grid-template-columns:96px minmax(0,1fr);gap:1px 0}
${D}src dt::after{content:" 출처"}
}
</style>`;
const emo = k => html`<img class="mkt-emo" src="img/market/${k}.webp" alt="">`;
const title = (k, name, more = '') => html`<div class="mkt-h">${emo(k)}<h3>${name}</h3>${more}</div>`;
// 못 받은 구역 — 까닭 한 문장. '잠시 후 다시 분석해 주세요' 같은 조작 안내(둘째 문장)는 종이에 싣지 않는다
const missing = (k, name, why) => { const [first, ...rest] = why.replace(' 주변 상권은 생략합니다.', '').split(/(?<=\.) /); return html`<section class="mkt-card mkt-miss">${emo(k)}<h3>${name}</h3><p>${first}${rest.length ? html`<span class="mkt-scr"> ${rest.join(' ')}</span>` : ''}</p></section>`; };
const dots = iso => iso.replaceAll('-', '. ');
const floorOf = f => !f ? '' : f.startsWith('-') ? `지하 ${f.slice(1)}층` : `${f}층`;

// 업종마다 이 건물 비율(a)과 주변 비율(b) — 차이가 큰 업종부터
const shopRows = m => { const own = new Map(m.own.kinds.map(k => [k.name, k.count])), rate = (c, all) => all ? c / all : 0;
    return m.kinds.map(k => ({ name: k.name, near: k.count, here: own.get(k.name) || 0 })).map(x => ({ ...x, a: rate(x.here, m.own.total), b: rate(x.near, m.total) })).sort((x, y) => Math.abs(y.a - y.b) - Math.abs(x.a - x.b)); };
const span = t => t.from.slice(0, 4) === t.to.slice(0, 4) ? `${ym(t.from)}~${Number(t.to.slice(4, 6))}월` : `${ym(t.from)}~${ym(t.to)}`;

function summaryPart(s) {
    if (s?.lines?.length) {
        // 인쇄 글자(--say) — 가장 긴 줄이 한 줄에 들게 줄여 A4 한 장을 지킨다(25px 에서 시작 · 세 줄이면 19px · 본문 10pt=13.33px 아래로는 안 내린다). 860 = 한 줄 폭 640px ÷ 글자 평균 폭, 여유 4%
        const long = Math.max(...s.lines.map(l => l.text.length)), size = Math.max(13.33, Math.min(s.lines.length > 2 ? 19 : 25, 860 / long)).toFixed(1);
        // 그림은 근거를 따라 붙는다(거래 근거면 악수, 아니면 지도) — 아래 구역의 그림과 짝이다. U+2060: '29%|로' 처럼 % 뒤에서 줄이 갈리지 않게
        return html`<section class="mkt-card" style="--say:${size}px">${s.lines.map(l => html`<div class="mkt-line">${emo(l.refs.some(x => /^거래|거래$/.test(x.label)) ? 'deal' : l.refs.every(x => x.label === '건물') ? 'building' : 'map')}<p class="mkt-say">${l.text.replace(/%(?=[가-힣])/g, '%\u2060')}</p></div>`)}<p class="mkt-sm mkt-ai">AI 작성 · 수치는 아래 자료 기준</p></section>`;
    }
    return html`<section class="mkt-card"><p>${s?.busy ? '요약 작성 중…' : s?.error ? 'AI 요약은 작성하지 못했습니다.' : '자료로 확인되는 AI 요약이 없어 생략했습니다.'}</p></section>`;
}
function kpiPart(m, t) {
    const kpi = (k, num, label, sub) => html`<div class="mkt-card mkt-kpi">${emo(k)}<div><p class="mkt-num">${num}</p><p>${label}</p>${sub}</div></div>`;
    const all = [m.error ? '' : kpi('shop', html`${n(m.total)}<small>곳</small>`, `반경 ${m.radius}m 등록 상가`, html`<p class="mkt-sm mkt-own">이 건물 ${n(m.own.total)}곳</p>`),
        t.error ? '' : kpi('calendar', html`${n(t.count)}<small>건</small>`, html`최근 12개월 ${t.dong} <span class="mkt-nb">상업·업무용</span> 매매`, ''),
        t.median ? kpi('coin', html`${n(t.median)}<small>만원</small>`, '호실 단위 거래 ㎡당 중위가격', html`<p class="mkt-sm">${n(t.medianOf)}건 기준</p>`) : ''].filter(Boolean);
    return all.length ? html`<div class="mkt-kpis">${all}</div>` : '';
}
function shopPart(m) {
    if (m.error) return missing('map', '주변 상권', m.error);
    const rows = shopRows(m);   // 막대 길이는 가장 큰 비율을 1 로
    const top = Math.max(...rows.flatMap(x => [x.a, x.b]), 0.01);
    const bar = (v, c, all, cls) => html`<div class="mkt-bar${cls}"><i style="--v:${(v / top).toFixed(3)}"></i><b>${pct(c, all)}%</b><span>${n(c)}곳</span></div>`;
    return html`<section class="mkt-card">${title('map', '주변 상권', html`<p class="mkt-sm">차이가 큰 업종 순</p><div class="mkt-key"><span class="mkt-own">이 건물</span><span>주변</span></div>`)}
        <ul class="mkt-bars">${rows.map(x => html`<li><span>${x.name}</span><div>${bar(x.a, x.here, m.own.total, ' mkt-own')}${bar(x.b, x.near, m.total, '')}</div></li>`)}</ul></section>`;
}
function tradePart(t) {
    if (t.error) return missing('deal', '주변 실거래', t.error);
    const part = t.unknownMonths || t.cut;   // 못 본 달이 있으면 '없다'고 잘라 말하지 않는다
    return html`<section class="mkt-card mkt-deal">${title('deal', '주변 실거래')}
        ${t.count ? html`<p class="mkt-here mkt-own">${t.here ? `이 건물 지번의 거래는 ${n(t.here)}건입니다.` : `${part ? '조회된 자료에 ' : ''}이 건물 지번의 거래는 없습니다.`}</p>` : ''}
        ${t.recent === undefined ? html`<p class="mkt-vs">자료가 없거나 조회되지 않은 달이 ${t.unknownMonths}개월 있어 기간별 비교는 생략했습니다.</p>`
            : html`<div class="mkt-vs mkt-pair"><div><b>${n(t.before)}건</b><p class="mkt-sm">직전 6개월</p></div><i aria-hidden="true">→</i><div><b>${n(t.recent)}건</b><p class="mkt-sm">최근 6개월</p></div></div>`}
        <div class="mkt-list">${t.rows.length ? html`<h4>최근 거래 ${t.rows.length}건</h4><ul>${t.rows.map(x => html`<li><p class="mkt-lot">지번 ${x.jibun}${x.here ? html` <b class="mkt-own">(이 건물)</b>` : ''}${x.floor ? ` · ${floorOf(x.floor)}` : ''}</p><p class="mkt-won">${won(x.price)}</p>
            <p class="mkt-sm">${[dots(x.date), x.use, x.kind === '일반' ? '건물 전체' : '', x.share ? '지분' : '', `${n(Math.round(x.area))}㎡`].filter(Boolean).join(' · ')}</p></li>`)}</ul>` : html`<p>${part ? `조회된 자료에 ${t.dong}의 상업·업무용 매매가 없습니다.` : `최근 12개월간 ${t.dong}의 상업·업무용 매매가 없습니다.`}</p>`}
        ${t.cut ? html`<p class="mkt-sm mkt-more">거래가 많은 달은 일부만 집계했습니다.</p>` : ''}</div></section>`;
}
// ★차례를 바꾸면 인쇄 CSS 의 .mkt-facts nth-child 도 같이 — 칸 폭과 인쇄 자리가 차례로 정해진다
const factsOf = b => [['건물명', b.name], ['도로명 주소', b.road], ['층수', floors(b).replace(' · ', '·')], ['연면적', b.area ? `${n(Math.round(b.area))}㎡` : ''], ['구조', b.structure], ['사용승인', dots(b.approved)],
    ['승강기', b.lifts ? `${b.lifts}대` : ''], ['주차', b.parking ? `${n(b.parking)}대` : ''], ['호실', b.units || b.households ? `${n(b.units || b.households)}${b.units ? '호' : '세대'}` : ''], ['용도', b.use]];
function buildingPart(b) {
    if (b.error) return missing('building', '건물 개요', b.error);
    // 대장의 0 은 '없음'인지 '안 적음'인지 모른다 → 빈 줄로 두고 '기재 없음'
    return html`<section class="mkt-card">${title('building', '건물 개요')}<dl class="mkt-facts">${factsOf(b).map(([k, v]) => html`<div><dt>${k}</dt><dd>${v || '기재 없음'}</dd></div>`)}</dl>
        ${b.dongs > 1 ? html`<p class="mkt-sm mkt-more">해당 지번의 ${b.dongs}개 동 중 연면적이 가장 큰 동 기준입니다.</p>` : ''}</section>`;
}
function footPart({ building: b, market: m, trades: t, today }) {
    const src = [m.error ? '' : ['주변 상권', `소상공인시장진흥공단 상가(상권)정보, ${m.month ? ym(m.month) + ' 기준' : '기준월 미표시'}`],
        t.error ? '' : ['주변 실거래', html`국토교통부 상업업무용 매매 실거래가, <span class="mkt-nb">${span(t)}.</span> 해제 거래는 제외했고, 신고 기한(30일)에 따라 최근 월 건수는 늘어날 수 있습니다.`],
        b.error ? '' : ['건물 개요', `국토교통부 건축물대장(표제부), ${dots(today)} 조회`]].filter(Boolean);
    return html`<section class="mkt-card mkt-foot"><div>${emo('key')}<div><h3>임대료·공실률</h3><p>이 건물의 임대료와 공실률은 공공자료로 제공되지 않아 포함하지 않았습니다.</p></div></div>
        ${src.length ? html`<div>${emo('source')}<div><h3>자료 출처</h3><dl class="mkt-src mkt-sm">${src.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl></div></div>` : ''}</section>`;
}
// ── 화면 문서(.mkt-web) — AI 리포트 틀(2026-12-25 대표 3안): AI 요약 → 결론 문장 제목 + 근거 이름표 → 그림·해설 · 오른쪽에 근거 자료 ──
//   종이(.mkt-in)와 따로 그린다: 화면을 고쳐도 인쇄본이 안 바뀐다. ★결론 문장은 AI 가 아니라 자료에서 바로 만든다 — AI 요약은 실패하거나 빌 수 있다
const FAR = 0.05;   // 이 건물과 주변의 비율이 5%p 도 차이 안 나면 '다르다'고 하지 않는다
// 이 건물에 유독 많은 업종과 적은 업종 하나씩(차이가 큰 쪽 먼저) — 화면의 결론과 AI 재료가 같이 쓴다
const picks = rows => { const more = rows.find(x => x.a - x.b >= FAR), less = rows.find(x => x.b - x.a >= FAR); return rows.filter(x => x === more || x === less); };
const TAG = { m: '상가정보', t: '실거래가', b: '건축물대장' }, FROM = { '건물': 'b', '주변 상권': 'm', '이 건물 상가': 'm', '주변 거래': 't', '거래 가격': 't' };
const cite = keys => [...new Set(keys)].map(k => html`<span class="mkt-cite">${TAG[k]}</span>`);
const strong = s => s.split(/(\d[\d,.]*(?:%p?|건|곳|만원|억원))/).map((x, i) => i % 2 ? html`<b>${x}</b>` : x);
const fold = (name, body) => html`<details class="mkt-all"><summary>${name}</summary>${body}</details>`;
const refused = (name, why) => html`<section class="mkt-find"><h3>${name}</h3><p>${why}</p></section>`;

function shopFind(m) {
    if (m.error) return refused('주변 상권', m.error);
    const rows = shopRows(m), top = picks(rows);
    const far = rows.filter(x => !top.includes(x) && Math.abs(x.a - x.b) >= FAR), max = Math.max(...top.flatMap(x => [x.a, x.b]), 0.01);
    const own = x => pct(x.here, m.own.total) + '%', near = x => pct(x.near, m.total) + '%';
    const say = top.length ? `주변보다 ${top.map((x, i) => `${x.name} 비중이 ${x.a > x.b ? '높' : '낮'}${i < top.length - 1 ? '고' : '습니다'}`).join(', ')}.` : '주변과 업종 구성이 비슷합니다.';
    const rest = !top.length ? '모든 업종의 차이가 5%p 미만입니다.' : far.length ? `그 밖에 ${far.slice(0, 3).map((x, i) => i ? `${x.name}\u2060(${own(x)}, ${near(x)})` : `${x.name}\u2060(이 건물 ${own(x)}, 주변 ${near(x)})`).join(', ')}${far.length > 3 ? ` 등 ${far.length}개 업종` : ''}도 5%p 이상 다릅니다.` : '나머지 업종의 차이는 5%p 미만입니다.';
    const bar = (v, rate, c, cls) => html`<div class="mkt-bar${cls}">${v ? html`<i style="--v:${(v / max).toFixed(3)}"></i>` : ''}<b>${rate}</b><span>${n(c)}곳</span></div>`;
    return html`<section class="mkt-find"><div class="mkt-ttl"><h4>${say}${cite(['m'])}</h4><div class="mkt-key"><span class="mkt-own">이 건물 ${n(m.own.total)}곳</span><span>반경 ${m.radius}m ${n(m.total)}곳</span></div></div>
        ${top.length ? html`<ul class="mkt-chart">${top.map(x => html`<li><h5>${x.name}</h5><div>${bar(x.a, own(x), x.here, ' mkt-own')}${bar(x.b, near(x), x.near, '')}</div></li>`)}</ul>` : ''}<p>${rest}</p>
        ${fold(`업종 ${rows.length}개 모두 보기`, html`<table><thead><tr><th>업종</th><th class="mkt-own">이 건물</th><th>주변</th></tr></thead><tbody>${rows.map(x => html`<tr><td>${x.name}</td><td>${own(x)} <span>${n(x.here)}곳</span></td><td>${near(x)} <span>${n(x.near)}곳</span></td></tr>`)}</tbody></table>`)}</section>`;
}
function tradeFind(t) {
    if (t.error) return refused('주변 실거래', t.error);
    // 못 본 달이 있거나(recent 없음) 일부만 센 달이 있으면(cut) 늘고 줄었다고 말하지 않는다
    const gap = t.recent === undefined, sure = !gap && !t.cut, d = t.recent - t.before, what = `${t.dong}의 상업·업무용 매매`;
    const say = !t.count ? `${sure ? '최근 12개월간' : '조회된 자료에'} ${what}가 없습니다.` : !sure ? `조회된 ${what}는 ${n(t.count)}건입니다.` : d ? `최근 6개월 거래가 ${n(Math.abs(d))}건 ${d > 0 ? '늘었습니다' : '줄었습니다'}.` : '최근 6개월 거래가 직전 6개월과 같습니다.';
    const why = [gap ? `자료가 없거나 조회되지 않은 달이 ${t.unknownMonths}개월 있어 증감은 비교하지 않았습니다.` : t.cut ? '거래가 많은 달은 일부만 집계해 증감은 비교하지 않았습니다.' : t.count ? `${what}는 12개월간 ${n(t.count)}건입니다.` : '', t.median ? `호실 단위 거래 ${n(t.medianOf)}건의 ㎡당 중위가격은 ${n(t.median)}만원입니다.` : ''].filter(Boolean).join(' ');
    return html`<section class="mkt-find"><div class="mkt-ttl"><h4>${say}${cite(['t'])}</h4></div>
        ${sure && t.count ? html`<div class="mkt-half"><span>직전 6개월</span><div><b>${n(t.before)}건</b><i aria-hidden="true">→</i></div><span>최근 6개월</span><b>${n(t.recent)}건</b></div>` : ''}
        ${why ? html`<p>${why}</p>` : ''}${t.count ? html`<p class="mkt-own">${t.here ? `이 건물 지번의 거래는 ${n(t.here)}건입니다.` : `${sure ? '' : '조회된 자료에 '}이 건물 지번의 거래는 없습니다.`}</p>` : ''}
        ${t.rows.length ? html`<div class="mkt-deals"><h3>최근 거래 ${t.rows.length}건</h3><ul>${t.rows.map(x => html`<li><span>${dots(x.date)}</span><span>지번 ${x.jibun}${x.here ? html` <b class="mkt-own">(이 건물)</b>` : ''} ${floorOf(x.floor)}</span><span>${[x.use, x.kind === '일반' ? '건물 전체' : '', x.share ? '지분' : '', `${n(Math.round(x.area))}㎡`].filter(Boolean).join(' · ')}</span><b>${won(x.price)}</b></li>`)}</ul></div>` : ''}</section>`;
}
function webPart({ result: r, summary: s }) {
    const { building: b, market: m, trades: t, today } = r;
    const src = (k, org, when, more = '') => html`<li><h5>${TAG[k]}</h5><p>${org}</p>${when ? html`<p>${when}</p>` : ''}${more}</li>`;
    return html`<div class="mkt-web"><h2>${r.address} 주변 시장 리포트</h2><p class="mkt-when">${dots(today)} 분석 · 공공자료 ${[b, m, t].filter(x => !x.error).length}건 확인</p>
        <div class="mkt-cols"><div><section class="mkt-say2"><h3>AI 요약</h3>${s?.lines?.length ? s.lines.map(l => html`<p>${strong(l.text)}${cite(l.refs.map(x => FROM[x.label]))}</p>`) : html`<p>${s?.busy ? '요약 작성 중…' : s?.error ? 'AI 요약은 작성하지 못했습니다.' : '자료로 확인되는 AI 요약이 없어 생략했습니다.'}</p>`}</section>${shopFind(m)}${tradeFind(t)}</div>
        <aside class="mkt-from"><h3>근거 자료</h3><ul>${m.error ? '' : src('m', '소상공인시장진흥공단 상가(상권)정보', m.month ? `${ym(m.month)} 기준` : '기준월 미표시')}
            ${t.error ? '' : src('t', '국토교통부 상업업무용 매매 실거래가', `${span(t)}, 해제 거래 제외`, html`<p>신고 기한(30일)에 따라 최근 월 건수는 늘어날 수 있습니다.</p>`)}
            ${b.error ? src('b', b.error) : src('b', '국토교통부 건축물대장(표제부)', `${dots(today)} 조회`, html`<p>${[b.name, floors(b), b.area ? `연면적\u00a0${n(Math.round(b.area))}㎡` : ''].filter(Boolean).join(' · ')}</p>${fold('건물 개요 모두 보기', html`<dl>${factsOf(b).map(([k, v]) => html`<div><dt>${k}</dt><dd>${v || '기재 없음'}</dd></div>`)}</dl>${b.dongs > 1 ? html`<p>해당 지번의 ${b.dongs}개 동 중 연면적이 가장 큰 동 기준입니다.</p>` : ''}`)}`)}</ul>
            <h3>확인하지 못한 자료</h3><p>임대료와 공실률은 공공자료로 제공되지 않아 포함하지 않았습니다.</p></aside></div></div>`;
}
export function marketView(k) {
    const r = k.result, m = r.market, t = r.trades;
    return html`<div class="mkt-wrap"><div class="hqa-doc-tools"><button type="button" class="hqm-quiet" data-action="printDoc" data-area="hqMarketDoc">인쇄</button></div>
        <div id="hqMarketDoc">${html.raw(DOC_CSS)}<article class="mkt-doc">${webPart(k)}<div class="mkt-in"><header class="mkt-head"><h2>주변 시장 리포트</h2><p>${r.address}</p></header>
        ${summaryPart(k.summary)}${kpiPart(m, t)}<div class="mkt-two${m.error || t.error ? ' mkt-solo' : ''}">${shopPart(m)}${tradePart(t)}</div>${buildingPart(r.building)}${footPart(r)}</div></article></div></div>`;
}
