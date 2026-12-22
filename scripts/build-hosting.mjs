// 배포용 화면 파일 만들기 — public/ → dist/ (2026-12-22 역분석 방어)
// 왜: public/ 을 그대로 올리면 내부 메모(주석 26%)·거래처 이름·계정 이메일·함수 이름이 누구에게나 보인다.
//     여기서 주석을 걷고 지역 이름을 줄인다. 소스맵은 만들지 않는다.
// ★파일을 하나로 묶지 않는다 — 모듈 구조·주소가 public/ 과 같아야 기존 화면 검사를 dist 로도 돌릴 수 있다.
// ★문법은 바꾸지 않는다(minifySyntax 끔 · target esnext) — 줄이는 건 공백·주석·지역 이름뿐이다.
// ponytail: 브라우저가 실행하는 코드는 끝까지 숨길 수 없다. 이건 '읽기 어렵게'까지다.
//     진짜로 감출 것(AI 지시문 등)은 함수(functions/)로 옮겨야 한다.
// 실행: firebase.json 의 hosting predeploy 가 부른다. 손으로는 `node scripts/build-hosting.mjs`
import { readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'public'), OUT = join(ROOT, 'dist');
const SKIP = /(^|\/)\.|\.(bat|bak|map)$/;
// 배포본에 남으면 배포를 멈출 말 — 거래처·계정·내부 메모
const PRIVATE = /샘플위탁사|파일럿|실사용자|사용자 지적|대표 지시|admin@|sourceMappingURL/;

// JS 안의 HTML·CSS 조각(백틱 문자열)에 적힌 한글 주석. esbuild 는 문자열 속이라 안 건드린다.
// ★앞이 공백·괄호인 /* 만 주석으로 본다 — accept="image/*" 같은 진짜 값을 먹지 않게. 백틱·$ 가 끼면 손대지 않는다
const noNote = code => code.replace(/<!--(?:(?!-->)[^`$])*-->|(?<=[\s;{}])\/\*(?:(?!\*\/)[^`$])*\*\//g, m => /[가-힣]/.test(m) ? '' : m);

async function main() {
    let esbuild;
    try { esbuild = await import('esbuild'); } catch {
        throw new Error('esbuild 가 없습니다. 이 폴더에서 먼저 `npm ci` 를 실행하세요. (원본이 그대로 올라가지 않게 배포를 멈췄습니다)');
    }
    const js = async (code, opt) => noNote((await esbuild.transform(code, { loader: 'js', target: 'esnext', charset: 'utf8', legalComments: 'none', minifyWhitespace: true, ...opt })).code);
    const css = async code => (await esbuild.transform(code, { loader: 'css', target: 'esnext', charset: 'utf8', legalComments: 'none', minifyWhitespace: true })).code;
    // HTML 주석은 버리고 <script>·<style> 안은 각각 줄인다. ★셋을 한 정규식으로 본다 — 주석 안에 '<script>' 글자가 실제로 있다
    const html = async code => (await Promise.all(code.split(/(<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>)/i).map(async part => {
        if (part.startsWith('<!--')) return '';
        const m = /^(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2>)$/i.exec(part);
        return m?.[3].trim() ? m[1] + (await (m[2].toLowerCase() === 'style' ? css : js)(m[3])).trim() + m[4] : part;
    }))).join('').replace(/\n\s*\n+/g, '\n');

    rmSync(OUT, { recursive: true, force: true });
    const files = readdirSync(SRC, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
        .map(e => join(e.parentPath, e.name).slice(SRC.length + 1).replaceAll('\\', '/')).filter(f => !SKIP.test(f));
    const leaks = [];
    await Promise.all(files.map(async f => {
        const from = join(SRC, f), to = join(OUT, f);
        mkdirSync(dirname(to), { recursive: true });
        const kind = f.startsWith('fonts/') ? '' : /\.(js|css|html)$/.exec(f)?.[1];
        if (!kind) return copyFileSync(from, to);
        const code = readFileSync(from, 'utf8');
        const out = kind === 'css' ? await css(code) : kind === 'html' ? await html(code)
            : f.startsWith('js/') ? await js(code, { format: 'esm', minifyIdentifiers: true })
            : await js(code);   // config.js·sw.js 는 모듈이 아니다 — CONFIG 같은 전역 이름을 지킨다
        const hit = PRIVATE.exec(out);
        if (hit) leaks.push(`${f}: ${hit[0]}`);
        writeFileSync(to, out);
    }));
    if (leaks.length) throw new Error('배포본에 내부 정보가 남았습니다 — ' + leaks.join(', '));
    console.log(`dist/ 준비 완료 — ${files.length}개 파일`);
}

main().catch(e => { console.error('★배포용 파일 만들기 실패:', e.message); process.exitCode = 1; });
