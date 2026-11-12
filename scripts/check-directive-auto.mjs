// 의미 관계 → 자동 지시 목록 정책과 실제 표준일지·인쇄·수기 보존 경로 검사.
// 원문 의미 정확도는 check-record-meaning.mjs --live에서 별도로 잰다.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const MOD = join(ROOT, 'public/js/features/stdlogDirective.js');
const MUTATE = process.argv.includes('--mutate');
const MUTS = [
 ['A','stdlogDirective.js','event.authority === true','true'],
 ['A','stdlogDirective.js',"event.state === 'occurred'",'true'],
 ['A','stdlogDirective.js',"['from', 'with'].includes(event.direction)","['from', 'with', 'to'].includes(event.direction)"],
 ['B','stdlog.js','const auto = autoDirectives(logDoc && logDoc.content, meaning);','const auto = [];'],
 ['B','stdlog.js',"autoEl.style.display = auto.length || review.length || (!meaning && lines.length) ? '' : 'none';","autoEl.style.display = 'none';"],
];
const ONLY = process.env.MUT ? MUTS[Number(process.env.MUT)-1] : null;
async function runA(src) {
 const m=await import('data:text/javascript;charset=utf-8,'+encodeURIComponent(src));
 const line='가상 업무 기록';
 const fact=event=>({index:0,quote:line,reviewDirective:false,facilities:[],events:[{kind:'call',actor:'가상',authority:true,direction:'with',state:'occurred',evidence:line,...event}]});
 return [
  ['A 성립한 윗선 통화',m.isDirectiveLine(line,fact({})),null],
  ['A 통화 불발·예정·불확실 제외',['negated','planned','uncertain'].every(state=>!m.isDirectiveLine(line,fact({state}))),null],
  ['A 업체·직원 통화는 윗선으로 바꾸지 않음',!m.isDirectiveLine(line,fact({authority:false})),null],
  ['A 상향 보고·불명확한 방향 제외',['to','unknown'].every(direction=>!m.isDirectiveLine(line,fact({direction}))),null],
  ['A 받은 지시는 시행 예정과 구분',m.isDirectiveLine(line,fact({kind:'instruction',direction:'from'})),null],
  ['A 다른 원문·판정 없음에서 추측 금지',!m.isDirectiveLine('다른 줄',fact({}))&&!m.isDirectiveLine(line,null),null],
  ['A 중복 원문은 한 번만',m.autoDirectives(line+'\n'+line,{lines:[fact({}),{...fact({}),index:1}]}).length===1,null],
 ];
}
async function runB(browser, mut) {
    const app = await openFakeApp(browser, mut);
    const R = await app.page.evaluate(async () => {
        const stdlog = await import('/js/features/stdlog.js');
        const T = window.__T;
        const shift = (n) => { const d = new Date(T + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };
        const PAST = shift(-5), PLAIN = shift(-3);
        const D1 = '관리단 부회장님이 사무실 오셔서 지하주차장 바닥 도색건 견적 받아보라고 하심';
        const D2 = '소방서 예방점검 통보 — 10월 15일';
        const N1 = '관리실 인터폰 화면 먹통-관리단에 알리고 업체 점검요청함';
        const N2 = '3층 복도등 2개 교체';
        const XSS = '회장님 지시로 <img src=x onerror="window.__pwn=1"> 확인';
        const TD = '회장님께 보고하니 견적 3곳 받으라고 하심';
        const MANUAL = '본사 — 10월 보고서 양식 변경';
        const rows = window.__rows('workLogs');
        rows.push({ _id: 'wl-past', date: PAST, content: [N1, '- ' + D1, N2, D2].join('\n'), directive: '' });
        rows.push({ _id: 'wl-plain', date: PLAIN, content: [N1, N2].join('\n') });
        rows.push({ _id: 'wl-xss', date: shift(-7), content: XSS });
        rows.push({ _id: 'wl-today', date: T, content: [N2, TD].join('\n') });
        const event = (quote, actor) => ({ verification: { facilities: [], directive: true }, facilities: [], events: [{ kind: 'instruction', actor, authority: true, direction: 'from', state: 'occurred', evidence: quote }] });
        window.__meaningFixtures = { [D1]: event(D1, '부회장님'), ['- ' + D1]: event('- ' + D1, '부회장님'), [D2]: event(D2, '소방서'), [TD]: event(TD, '회장님'), [XSS]: event(XSS, '회장님') };
        const {persistLogMeaning} = await import('/js/features/recordMeaning.js');
        const fb = await import('/js/api/firebase.js');
        for (const row of rows) await persistLogMeaning(fb.aptCol('workLogs').doc(row._id), row.content, row.date);
        const autoEl = () => document.getElementById('stdlogDirectiveAuto');
        const ta = () => document.getElementById('stdlogDirective');
        const snap = () => ({
            shown: !!autoEl() && autoEl().style.display !== 'none',
            lines: autoEl() ? [...autoEl().querySelectorAll('div:not(.stdlog-dim)')].map((d) => d.textContent) : null,
            dim: autoEl() ? (autoEl().querySelector('.stdlog-dim') || {}).textContent || '' : '',
            work: document.getElementById('stdlogWork').textContent,
            ta: ta().value, ro: ta().readOnly,
        });
        const out = { T, D1, D2, N1, N2, TD, MANUAL };
        await stdlog.onStdLogTabEnter(PAST); out.past = snap();
        // 인쇄 — 출력용 복사본에 ④ 자동 칸이 실리는가
        let printed = '';
        const realOpen = window.open;
        window.open = () => ({ document: { open() { printed = ''; }, write: (s) => { printed += s; }, close() {} }, focus() {}, print() {}, set onload(f) {} });
        stdlog.printStdLog();
        window.open = realOpen;
        const box = document.createElement('div');
        box.innerHTML = printed.slice(printed.indexOf('<body>') + 6, printed.lastIndexOf('</body>'));
        const pa = box.querySelector('#stdlogDirectiveAuto');
        out.print = pa ? { text: pa.textContent, hidden: pa.style.display === 'none' } : null;
        await stdlog.onStdLogTabEnter(PLAIN); out.plain = snap();
        await stdlog.onStdLogTabEnter(shift(-7)); out.xss = { ...snap(), img: autoEl().querySelectorAll('img').length, pwn: !!window.__pwn };
        // 오늘 — 수기 칸에 적고 저장해도 자동 줄은 섞이지 않는다
        await stdlog.onStdLogTabEnter(T); out.today = snap();
        ta().value = MANUAL;
        await stdlog.saveStdLogDirective(ta());
        out.saved = (window.__doc(T) || {}).directive ?? null;
        return out;
    }).finally(() => app.close()); // 실패해도 검사 서버를 닫아 종료코드가 돌아오게 한다
    const errs = app.errs, hit = app.hit();
    return [
        ['B 지난 날짜 — ④ 위 칸에 지시 두 줄만(②의 순서대로)', R.past.shown && JSON.stringify(R.past.lines) === JSON.stringify([`· ${R.D1}`, `· ${R.D2}`]), R.past.lines],
        ['B 출처 문구', R.past.dim === '②의 업무 기록에서 자동 연결', R.past.dim],
        ['B ②는 그대로(네 줄 전부)', [R.N1, R.D1, R.N2, R.D2].every((l) => R.past.work.includes(l)), R.past.work],
        ['B 수기 칸으로 안 샘 · 지난 날짜는 잠김', R.past.ta === '' && R.past.ro === true, { ta: R.past.ta, ro: R.past.ro }],
        ['B 인쇄본에 ④ 자동 칸이 실림', !!R.print && !R.print.hidden && R.print.text.includes(R.D1) && R.print.text.includes(R.D2), R.print],
        ['B 지시 없는 날 — 칸 숨김', !R.plain.shown && R.plain.lines.length === 0, R.plain],
        ['B 줄 글자는 이스케이프(태그 실행 안 됨)', R.xss.shown && R.xss.img === 0 && !R.xss.pwn, R.xss],
        ['B 오늘 — 자동 칸 표시 · 수기 저장에 안 섞임', R.today.shown && JSON.stringify(R.today.lines) === JSON.stringify([`· ${R.TD}`]) && R.saved === R.MANUAL, { lines: R.today.lines, saved: R.saved }],
        ['B 페이지 예외 0', errs.length === 0, errs],
    ].map((c) => [...c, hit]);
}

function report(checks) {
 let bad=0; for(const [name,ok,detail] of checks){if(!ok)bad++;console.log(`${ok?'PASS':'FAIL'} ${name}${ok?'':' '+JSON.stringify(detail)}`);}return bad;
}
async function main(){
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try {
  const one=async mut=>{
   if(!mut)return [...await runA(readFileSync(MOD,'utf8')),...await runB(browser,null)];
   if(mut[0]==='B')return runB(browser,mut.slice(1));
   const src=readFileSync(MOD,'utf8'),hit=src.includes(mut[2]);return (await runA(src.replace(mut[2],mut[3]))).map(c=>[...c,hit]);
  };
  if(!MUTATE){const checks=await one(ONLY);const bad=report(checks);console.log(`${checks.length} checks; ${bad} failures`);process.exitCode=bad?1:0;return;}
  let missed=0;for(const [i,mut]of MUTS.entries()){const checks=await one(mut),hit=checks[0]?.[3],red=checks.some(([name,ok])=>name.startsWith(mut[0])&&!ok);const ok=hit&&red;if(!ok)missed++;console.log(`${ok?'caught':'MISSED'} mutation ${i+1}`);}process.exitCode=missed?1:0;console.log(`${MUTS.length} mutations; ${missed} missed`);
 } finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
