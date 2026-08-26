// 천장 없는 네트워크 호출 전수 — 실행: node scripts/audit-network-ceiling.mjs  (서버 불필요)
//
// 왜: 2026-08-26 무한 로딩 3건을 고쳤다. 그런데 그건 **신고된 3건**일 뿐이다.
//     "다 막았다"고 말하려면 남은 경로가 없다는 걸 보여야 한다. 신고를 기다리는 건
//     대표가 말한 "내가 보지 못한 사이에 문제가 터지는 것" 그 자체다.
//
// 무엇을: public/js 의 모든 await 네트워크 호출을 AST 로 찾아 천장 유무로 가른다.
//   ① 맨 fetch(...)            — 천장 0. 응답이 안 오면 영영 안 돌아온다
//   ② getIdToken()             — 토큰 만료 시 네트워크를 탄다. 상한 없으면 멎는다
//   ③ fetchWithTimeout(a, b)   — 3번째 인자가 없으면 기본 30초. 있으면 그 값
//
// ponytail: Firestore SDK 호출(addDoc/getDocs 등)은 여기서 안 센다 — SDK 가 자체 재시도·
//   오프라인 큐를 갖고 있어 성격이 다르다. 대신 그쪽은 화면 오버레이의 탈출구(dom.js)가 받는다.
//   ceiling: 그래서 이 검사는 'fetch 계열'만 본다. Firestore 가 멎는 사고가 실제로 나면
//   그때 SDK 호출까지 범위를 넓힐 것.
import { parse } from 'acorn';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const files = [];
(function walk(d) {
    for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (n.endsWith('.js')) files.push(p);
    }
})('public/js');

const rows = { bare: [], token: [], defaulted: [], explicit: [], signalled: [] };

for (const f of files) {
    const src = readFileSync(f, 'utf8');
    // ★'fetch(' 로만 거르면 fetchWithTimeout( 은 안 걸려서 고쳐 놓은 파일이 목록에서 통째로 사라진다
    //   (과소보고 — 검사가 "괜찮다"고 말하는 가장 나쁜 방식이다). 셋 다 본다.
    if (!/fetch\s*\(|fetchWithTimeout\s*\(|getIdToken\s*\(/.test(src)) continue;
    let ast;
    try { ast = parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true }); }
    catch (e) { console.log(`  [파싱실패] ${f}: ${e.message}`); continue; }

    const rel = relative('.', f).replace(/\\/g, '/');
    (function w(n) {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) { n.forEach(w); return; }
        if (!n.type) return;

        if (n.type === 'CallExpression') {
            const name = n.callee.type === 'Identifier' ? n.callee.name
                : n.callee.type === 'MemberExpression' ? n.callee.property?.name : null;
            const at = { file: rel, line: n.loc.start.line };

            if (name === 'fetch') {
                // 맨 fetch 라도 options 에 signal 을 넘기면 자기 AbortController 로 천장을 갖는다
                // (api/hq.js, 그리고 fetchWithTimeout 자신). 이름만 보면 오탐이 난다.
                const opts = n.arguments[1];
                const hasSignal = opts && opts.type === 'ObjectExpression'
                    && opts.properties.some((p) => (p.key?.name || p.key?.value) === 'signal');
                (hasSignal ? rows.signalled : rows.bare).push(at);
            }
            else if (name === 'getIdToken') rows.token.push(at);
            else if (name === 'fetchWithTimeout') {
                if (n.arguments.length >= 3) {
                    const a = n.arguments[2];
                    const val = a.type === 'Literal' ? a.value
                        : a.type === 'Identifier' ? a.name : '식';
                    rows.explicit.push({ ...at, ms: val });
                } else rows.defaulted.push(at);
            }
        }
        for (const k in n) if (k !== 'type' && k !== 'loc' && k !== 'start' && k !== 'end') w(n[k]);
    })(ast);
}

// getIdToken 이 withTimeout 으로 감싸였는지는 같은 줄 텍스트로 본다(AST 로 부모를 되짚는 것보다 싸고 확실)
const wrapped = [];
const naked = [];
for (const t of rows.token) {
    const line = readFileSync(t.file, 'utf8').split(/\r?\n/)[t.line - 1] || '';
    (/withTimeout\(/.test(line) ? wrapped : naked).push(t);
}

const show = (title, list, extra = () => '') => {
    console.log(`\n[${title}] ${list.length}건`);
    for (const r of list) console.log(`   ${r.file}:${r.line}${extra(r)}`);
};

console.log('\n══════ 네트워크 호출 천장 전수 ══════');
show('✘ 천장 없음 · 맨 fetch — 응답이 안 오면 영영 안 돌아온다', rows.bare);
show('✘ 천장 없음 · getIdToken — 토큰 갱신이 멎으면 fetch 근처도 못 간다', naked);
show('△ 기본값 30초 · fetchWithTimeout(인자 2개)', rows.defaulted);
show('✔ 명시 상한 · fetchWithTimeout(인자 3개)', rows.explicit, (r) => `   ${r.ms}`);
show('✔ withTimeout 으로 감싼 getIdToken', wrapped);
show('✔ 자체 AbortController(signal 전달)', rows.signalled);

const bad = rows.bare.length + naked.length;
console.log(`\n  ▶ 천장 없는 경로: ${bad}건`);
console.log(bad ? '\n  ✗ 남아 있다 — 이 자리들이 다음 무한 로딩 후보다\n'
    : '\n  ✓ fetch 계열에 천장 없는 경로 없음\n');
process.exit(bad ? 1 : 0);
