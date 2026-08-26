// 화면이 잠길 수 있는 경로 전수 — 실행: node scripts/audit-freeze.mjs   (서버 불필요)
//
// 왜: showLoading() 은 화면 전체를 오버레이로 덮는다. hideLoading() 이 안 불리면
//     앱은 '뻑난' 상태가 된다. 미팅 시연 중 실제로 일어났다.
//
// 두 종류를 가른다:
//   A) finally 로 안 감싼 showLoading  — 중간에 throw 나면 영원히 덮인 채로 남는다
//   B) finally 는 있는데 await 에 상한이 없는 것 — 프라미스가 안 끝나면 finally 도 안 온다
//      (네트워크가 나쁜 낯선 장소 = 미팅장에서 이게 터진다)
//
// ponytail: acorn 으로 AST 를 보되 '같은 함수 안'까지만 본다. 콜백으로 넘겨 푸는
//   패턴은 UNKNOWN 으로 따로 세고 사람이 판단한다 — 호출 그래프 추적은 과하다.
import { parse } from 'acorn';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = 'public/js';
const files = [];
(function walkDir(d) {
    for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walkDir(p);
        else if (n.endsWith('.js')) files.push(p);
    }
})(ROOT);

const FN = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const isCall = (n, name) => n.type === 'CallExpression'
    && ((n.callee.type === 'Identifier' && n.callee.name === name)
        || (n.callee.type === 'MemberExpression' && n.callee.property?.name === name));

// 서브트리에서 조건에 맞는 노드가 있나 (중첩 함수는 건너뛴다 — 다른 실행 시점이다)
function has(node, pred, crossFn = false) {
    let found = false;
    (function w(n, top) {
        if (found || !n || typeof n !== 'object') return;
        if (Array.isArray(n)) { n.forEach((c) => w(c, top)); return; }
        if (!n.type) return;
        if (pred(n)) { found = true; return; }
        if (!crossFn && !top && FN.has(n.type)) return;
        for (const k in n) if (k !== 'type' && k !== 'start' && k !== 'end') w(n[k], false);
    })(node, true);
    return found;
}

const rows = { A: [], B: [], UNKNOWN: [], SAFE: [] };
let totalShow = 0;

for (const f of files) {
    const src = readFileSync(f, 'utf8');
    if (!src.includes('showLoading')) continue;
    let ast;
    try { ast = parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true }); }
    catch (e) { console.log(`  [파싱실패] ${f}: ${e.message}`); continue; }

    const stack = [];
    (function w(n) {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) { n.forEach(w); return; }
        if (!n.type) return;
        const isFn = FN.has(n.type);
        if (isFn) stack.push(n);

        if (isCall(n, 'showLoading')) {
            totalShow++;
            const fn = stack[stack.length - 1];
            const line = n.loc.start.line;
            const rec = { file: relative('.', f).replace(/\\/g, '/'), line };
            if (!fn) { rows.UNKNOWN.push({ ...rec, why: '최상위(함수 밖)' }); }
            else {
                // finally 안에서 hideLoading 을 부르는 try 가 이 함수 안에 있나
                const finallyHides = has(fn.body, (x) => x.type === 'TryStatement'
                    && x.finalizer && has(x.finalizer, (y) => isCall(y, 'hideLoading'), true));
                const anyHide = has(fn.body, (x) => isCall(x, 'hideLoading'), true);
                if (finallyHides) {
                    // finally 는 있다. 그럼 await 에 상한이 있나?
                    const guarded = has(fn.body, (x) => isCall(x, 'withTimeout') || isCall(x, 'race'), true);
                    (guarded ? rows.SAFE : rows.B).push(rec);
                } else if (anyHide) rows.A.push({ ...rec, why: 'hideLoading 은 있으나 finally 가 아님' });
                else rows.UNKNOWN.push({ ...rec, why: '같은 함수에 hideLoading 없음' });
            }
        }
        for (const k in n) if (k !== 'type' && k !== 'start' && k !== 'end' && k !== 'loc') w(n[k]);
        if (isFn) stack.pop();
    })(ast);
}

const show = (t, list, desc) => {
    console.log(`\n[${t}] ${list.length}건 — ${desc}`);
    for (const r of list) console.log(`   ${r.file}:${r.line}${r.why ? '  · ' + r.why : ''}`);
};
console.log(`\n══════ 화면 잠김 위험 전수 ══════\n\n  showLoading 호출 총 ${totalShow}건`);
show('A · throw 시 영구 잠김', rows.A, 'finally 로 안 감쌌다. 중간에 오류 나면 안 걷힌다');
show('B · 응답 안 오면 영구 잠김', rows.B, 'finally 는 있으나 await 에 상한이 없다 ← 미팅장 네트워크');
show('UNKNOWN · 사람이 볼 것', rows.UNKNOWN, '같은 함수 밖에서 푸는 패턴일 수 있다');
console.log(`\n[SAFE] ${rows.SAFE.length}건 — finally + 상한 둘 다 있음`);
console.log(`\n  ▶ 호출부만 보면 잠길 수 있는 경로: ${rows.A.length + rows.B.length + rows.UNKNOWN.length} / ${totalShow}`);

// ── 전역 안전망 검사 ──────────────────────────────────────────────────
// 위 52곳을 하나씩 고치는 대신 오버레이 자체에 탈출구를 달았다(dom.js armStuckExit).
// 그래서 진짜로 지켜야 하는 건 '안전망이 살아 있는가' 둘뿐이다. 여기서 못을 박는다.
console.log('\n══════ 전역 안전망 ══════\n');
const guard = [];
const gok = (c, m) => { console.log((c ? '  OK   ' : '  FAIL ') + m); if (!c) guard.push(m); };

// ★문자열로 'armStuckExit 가 파일에 있나'만 보면 안 된다 — 호출을 지워도 함수 정의가 남아
//   통과한다(머테이션에서 실제로 안 물렸다). 함수 '안'에서 실제로 부르는지를 AST 로 본다.
const domSrc = readFileSync('public/js/utils/dom.js', 'utf8');
const domAst = parse(domSrc, { ecmaVersion: 'latest', sourceType: 'module' });
const fnNamed = (name) => {
    let found = null;
    (function w(n) {
        if (found || !n || typeof n !== 'object') return;
        if (Array.isArray(n)) { n.forEach(w); return; }
        if (n.type === 'FunctionDeclaration' && n.id?.name === name) { found = n; return; }
        for (const k in n) if (k !== 'type') w(n[k]);
    })(domAst);
    return found;
};
const showFn = fnNamed('showLoading');
const hideFn = fnNamed('hideLoading');
gok(!!showFn && has(showFn.body, (x) => isCall(x, 'armStuckExit'), true),
    'showLoading 이 실제로 armStuckExit() 를 부른다');
const armFn = fnNamed('armStuckExit');
gok(!!armFn && has(armFn.body, (x) => isCall(x, 'setTimeout'), true),
    'armStuckExit 이 실제로 타이머를 건다');
// ★재무장 전에 반드시 끈다 — 안 끄면 진행 표시로 갱신할 때마다 옛 타이머가 살아남아
//   멀쩡히 돌아가는 작업 중에 '응답이 늦어요'가 뜬다(사진 업로드·이관 루프).
gok(!!armFn && has(armFn.body, (x) => isCall(x, 'clearTimeout'), true),
    'armStuckExit 이 재무장 전에 옛 타이머를 끈다');
gok(!!hideFn && has(hideFn.body, (x) => isCall(x, 'clearTimeout'), true),
    'hideLoading 이 감시 타이머를 해제한다(정상 종료 뒤 늦게 뜨지 않게)');
gok(/loadingEscape/.test(readFileSync('public/index.html', 'utf8')),
    'index.html 에 탈출구 버튼(#loadingEscape)이 있다 — dom.js 와 한 쌍');

// ★오버레이를 dom.js 밖에서 직접 여닫으면 안전망을 우회한다. 그 순간 그 경로만 다시 뻑난다.
const offenders = [];
for (const f of files) {
    if (f.replace(/\\/g, '/').endsWith('js/utils/dom.js')) continue;
    const src = readFileSync(f, 'utf8');
    if (/loadingOverlay/.test(src)) offenders.push(relative('.', f).replace(/\\/g, '/'));
}
gok(offenders.length === 0,
    `#loadingOverlay 를 직접 만지는 파일이 dom.js 밖에 없다${offenders.length ? ' — ' + offenders.join(', ') : ''}`);

console.log(guard.length ? `\n  ✗ 안전망 ${guard.length}건 실패 — 이 상태로 배포하면 다시 뻑난다\n` : '\n  ✓ 안전망 정상\n');
process.exit(guard.length ? 1 : 0);
