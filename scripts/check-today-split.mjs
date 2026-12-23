// '오늘' 화면을 나눈 파일들이 다시 엉키지 않았는가 (2026-12-23) — 네트워크·브라우저 없음
//   ① 떼어 낸 파일이 TODAY_FILES 에 다 있다 — 빠지면 원문을 읽는 검사들이 그 파일을 못 본다
//   ② 글 분류·저장 부품은 한 방향이다 — 화면 쪽 파일을 import 하지 않는다
//   ③ 서로 부르는 파일은 '읽히는 순간' 상대 이름을 쓰지 않는다 — 쓰면 앱이 통째로 안 뜬다(TDZ)
// 실행: node scripts/check-today-split.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { parse } from 'acorn';
import { TODAY_FILES } from './lib/today-src.mjs';

const DIR = new URL('../public/js/features/', import.meta.url);
const ONE_WAY = { 'todayParse.js': [], 'todayStore.js': ['todayParse.js'] };   // 여기 적힌 것만 import 할 수 있다
const FN = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;

function problems(read) {
    const bad = [];
    const split = readdirSync(DIR).filter((f) => /^today.*\.js$/.test(f) && f !== 'todayChips.js');   // todayChips 는 원래부터 따로였다
    for (const f of split) if (!TODAY_FILES.includes(f)) bad.push(`① ${f} 가 scripts/lib/today-src.mjs 의 TODAY_FILES 에 없다`);
    for (const f of TODAY_FILES) {
        const src = read(f);
        const body = parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true }).body;
        const from = new Map();   // 들여온 이름 → 떼어 낸 파일
        for (const n of body) {
            if (n.type !== 'ImportDeclaration') continue;
            const t = n.source.value.replace(/^\.\//, '');
            if (!TODAY_FILES.includes(t)) continue;
            if (ONE_WAY[f] && !ONE_WAY[f].includes(t)) bad.push(`② ${f} 가 ${t} 를 import 한다 — 이 파일은 한 방향이어야 한다`);
            if (!ONE_WAY[t]) n.specifiers.forEach((s) => from.set(s.local.name, t));
        }
        // 함수 안은 나중에 도니 보지 않는다. 속성 이름(a.b 의 b · { b: … })도 뺀다.
        const walk = (n, parent, key) => {
            if (!n || typeof n.type !== 'string' || FN.test(n.type) || /^(Import|Export(Named|All))/.test(n.type) && !n.declaration) return;
            if (n.type === 'Identifier') {
                const prop = parent && !parent.computed && ((parent.type === 'MemberExpression' && key === 'property') || (parent.type === 'Property' && key === 'key'));
                if (from.has(n.name) && !prop) bad.push(`③ ${f}:${n.loc.start.line} 읽히는 순간 ${from.get(n.name)} 의 ${n.name} 을 쓴다`);
                return;
            }
            for (const k of Object.keys(n)) {
                const v = n[k];
                if (Array.isArray(v)) v.forEach((x) => walk(x, n, k)); else if (v && typeof v === 'object') walk(v, n, k);
            }
        };
        body.forEach((n) => walk(n));
    }
    return bad;
}

const real = (f) => readFileSync(new URL(f, DIR), 'utf8');
const bad = problems(real);
bad.forEach((b) => console.log('FAIL ' + b));
// 이 검사가 정말 무는가 — 일부러 망가뜨린 사본에서 걸려야 한다(파일은 안 건드린다)
const MUTS = [
    ['②', 'todayStore.js', "import { state } from '../store.js';", "import { state } from '../store.js';\nimport { renderThread } from './today.js';"],
    ['③', 'todayMic.js', 'let micRec = null;', 'let micRec = null; sendTodayMsg();'],
];
for (const [id, file, a, b] of MUTS) {
    const src = real(file);
    const hit = src.includes(a) && problems((f) => (f === file ? src.replace(a, b) : real(f))).some((x) => x.startsWith(id));
    if (!hit) bad.push(id);
    console.log(`${hit ? 'PASS' : 'FAIL'} 일부러 망가뜨리면 ${id} 이 잡는다`);
}
console.log(bad.length ? `실패 ${bad.length}건` : `PASS 파일 ${TODAY_FILES.length}개 — 목록·방향·읽히는 순서`);
process.exitCode = bad.length ? 1 : 0;
