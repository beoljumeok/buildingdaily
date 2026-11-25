// 앱 진입점과 배선 모듈의 기능 참조 검사 — 실행: node scripts/check-wiring.mjs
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
import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const app = 'public/js/';
const bindingFiles = ['main.js', 'navigation.js', 'formEvents.js', 'features/documentPreviews.js'];

// ── ② 각 모듈이 실제로 내보내는 이름 ──
const exportsOf = (src) => new Set([
    ...[...src.matchAll(/export\s*\{([^}]*)\}/g)]
        .flatMap(([, body]) => body.split(',').map(s => s.trim().split(/\s+as\s+/).pop().trim()))
        .filter(Boolean),
    ...[...src.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+(\w+)/g)]
        .map(m => m[1]),
]);

const missing = [];
let checked = 0;
for (const file of bindingFiles) {
    const code = read(app + file);
    const namespaces = [...code.matchAll(/^import \* as (\w+) from ['"]([^'"]+)['"]/gm)];
    assert.ok(namespaces.length, `${file}: 모듈 배선을 읽지 못했다`);
    const body = code.replace(/^import[^\r\n]*|(?:^|[ \t])\/\/[^\r\n]*/gm, '');
    for (const [, ns, rel] of namespaces) {
        const path = posix.join(app, posix.dirname(file), rel);
        const names = exportsOf(read(path));
        assert.ok(names.size, `${path}: export를 읽지 못했다`);
        for (const [, prop] of body.matchAll(new RegExp(`\\b${ns}\\.(\\w+)`, 'g'))) {
            if (!names.has(prop)) missing.push(`${file}: ${ns}.${prop} → ${path} 에 없다`);
        }
        checked++;
    }
}
assert.deepEqual(missing, []);

// 내부 ES 모듈에 쿼리나 해시를 붙이면 브라우저가 다시 평가해 리스너가 중복된다.
for (const file of readdirSync(new URL('../' + app, import.meta.url), { recursive: true }).filter(file => file.endsWith('.js'))) {
    const imports = read(app + file).matchAll(/\b(?:from\s+|import\s*\(?\s*)['"](\.\.?\/[^'"]+\.js[?#][^'"]*)['"]/g);
    assert.deepEqual([...imports].map(match => match[1]), [], `${file}: 내부 모듈 주소에 쿼리 또는 해시를 붙이지 않는다`);
}
console.log(`OK — ${bindingFiles.length}개 파일의 모듈 참조 ${checked}개와 단일 import 주소 확인`);
