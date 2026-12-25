// ui-v2 현장에서 11월 소장 모바일판(data-manager-mobile)이 같이 켜지지 않는가 — 2026-12-14 실기기에서 두 화면이 겹쳐 깨졌다.
// fake-app 은 enterApp 을 안 거쳐서 이 표시를 영영 안 단다(12-08 검증이 놓친 이유) → enterApp 본문을 잘라 순서·조건을 본다(§8-12).
// ponytail: 문자열 검사다 — enterApp 이 export 되면 실제로 불러 body/attribute 를 재는 검사로 바꿀 것.
import { readFileSync } from 'node:fs';

function verdict(src) {
    const start = src.indexOf('async function enterApp(');
    const body = src.slice(start, src.indexOf('\nasync function ', start + 10) >>> 0 || undefined);
    const v2 = body.search(/classList\.toggle\('ui-v2'/);
    const line = body.split(/\r?\n/).find((l) => l.includes("toggleAttribute('data-manager-mobile'")) || '';
    const mm = body.indexOf(line);
    if (start < 0 || v2 < 0 || !line) return 'enterApp 또는 두 토글을 못 찾음';
    if (!/!document\.body\.classList\.contains\('ui-v2'\)/.test(line)) return 'data-manager-mobile 조건에 ui-v2 제외가 없음';
    if (v2 > mm) return 'ui-v2 를 정하기 전에 data-manager-mobile 을 정함';
    return '';
}

function main() {
    const src = readFileSync(new URL('../public/js/features/auth.js', import.meta.url), 'utf8');
    const now = verdict(src);
    // 머테이션: 고친 조건을 옛 줄로 되돌리면 빨개져야 한다
    const mut = verdict(src.replace(" && !document.body.classList.contains('ui-v2')", ''));
    console.log(now ? `✗ ${now}` : '✓ ui-v2 현장은 data-manager-mobile 을 안 단다');
    console.log(mut ? `✓ 머테이션(옛 줄) 잡힘: ${mut}` : '✗ 머테이션이 통과 — 검사가 헛돈다');
    process.exitCode = now || !mut ? 1 : 0;
}
main();
