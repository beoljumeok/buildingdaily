// main.js ↔ 기능 모듈 배선 검사 — 실행: node scripts/check-wiring.mjs
//
// 왜 필요한가: main.js는 `comp.renderComplaints()` 처럼 이름으로만 모듈을 부른다.
//   그 함수를 모듈에서 지워도 node --check는 통과하고, 배포도 통과하고,
//   그 버튼을 누른 사용자 화면에서만 ReferenceError로 죽는다. 즉 실패가 배포 뒤로 밀린다.
//   2026-08-19 죽은 코드(renderComplaints) 정리 중 실제로 두 곳이 이렇게 남았다.
//
// ponytail: 소스만 읽는 정적 검사다 — 실행하지 않으므로 동적 접근(ns[name])은 못 본다.
//   그런 코드가 생기면 여기서 조용히 통과한다는 것을 알고 쓸 것. 필요해지면 그때
//   main.js의 registerActions 맵까지 대조하는 쪽으로 넓히면 된다.
//   ★이 저장소는 CRLF다(운영 가이드 §8-9). 이 파일은 줄바꿈에 기대지 않게 짰다.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const main = read('public/js/main.js');

// ── ① main.js가 통째로 들여온 모듈들 — `import * as NS from './x.js?v=1'` ──
const namespaces = [...main.matchAll(/import \* as (\w+) from '\.\/([^'?]+)(?:\?[^']*)?'/g)]
    .map(([, ns, rel]) => ({ ns, path: 'public/js/' + rel }));
assert.ok(namespaces.length > 10,
    `main.js의 import * as 를 ${namespaces.length}개밖에 못 읽었다 — 정규식이 낡았다`);

// ── ② 각 모듈이 실제로 내보내는 이름 ──
const exportsOf = (src) => new Set([
    ...[...src.matchAll(/export\s*\{([^}]*)\}/g)]
        .flatMap(([, body]) => body.split(',').map(s => s.trim().split(/\s+as\s+/).pop().trim()))
        .filter(Boolean),
    ...[...src.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+(\w+)/g)]
        .map(m => m[1]),
]);

// ── ③ main.js가 부르는 이름이 전부 거기 있는가 ──
// import 줄 자체는 뺀다 — `from './features/hq.js'` 가 hq.js 호출로 잡힌다.
const body = main.replace(/^import[^\n]*$/gm, '');
const missing = [];
for (const { ns, path } of namespaces) {
    const names = exportsOf(read(path));
    assert.ok(names.size > 0, `${path} 에서 export를 하나도 못 읽었다 — 정규식이 낡았다`);
    for (const [, prop] of body.matchAll(new RegExp(`\\b${ns}\\.(\\w+)`, 'g'))) {
        if (!names.has(prop)) missing.push(`${ns}.${prop}  →  ${path} 에 없다`);
    }
}
assert.strictEqual(missing.length, 0,
    '\nmain.js가 없는 함수를 부른다(그 버튼을 누르면 화면이 죽는다):\n  ' + missing.join('\n  ') + '\n');

console.log(`OK — 모듈 ${namespaces.length}개 배선 이상 없음`);
