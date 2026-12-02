// 보수 이력 첨부 이름 — 다시 열어도 '견적서'·'검수서'가 갈리는가 (QA 12-01 §3)
//   등록 전엔 구분되던 두 파일이 수정으로 다시 열면 둘 다 저장 경로 앞부분으로 보였다.
//   원인: 저장 경로에 원래 이름이 없었다('시각_순번.pdf'). 올릴 때 이름을 남기고(photos.js), 꺼낼 때 끝 칸만 본다(dashboard.js).
// 실행: node scripts/check-maint-file-names.mjs        ★두 함수를 원문에서 잘라 그대로 돌린다(사본 없음)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (f) => readFileSync(new URL(`../public/js/features/${f}`, import.meta.url), 'utf8');
const slice = (text, head) => {
    const m = text.match(new RegExp(`\\n(?:async )?function ${head}\\([^)]*\\) \\{\\r?\\n[\\s\\S]*?\\r?\\n\\}`));
    if (!m) throw new Error(`${head} 을 못 찾음 — 코드 구조가 바뀌었는지 확인`);
    return m[0];
};

async function main() {
    // ① 올릴 때 — 경로 끝에 원래 이름
    const paths = [];
    const upload = new Function('aptStorageRef', `${slice(src('photos.js'), 'uploadFilesToStorage')}\nreturn uploadFilesToStorage;`)(
        (p) => ({ put: async () => { paths.push(p); }, getDownloadURL: async () => 'https://firebasestorage.googleapis.com/v0/b/x/o/'
            + encodeURIComponent('apartments/s/' + p) + '?alt=media&token=t' }));
    const urls = await upload([{ name: '견적서.pdf' }, { name: '검수서.pdf' }, { name: 'a/b#?.pdf' }, 'https://keep.example/old'], 'maintHistory');
    assert.match(paths[0], /^maintHistory\/\d+_0_견적서\.pdf$/, paths[0]);
    assert.match(paths[2], /^maintHistory\/\d+_2_a_b__\.pdf$/, '경로를 깨는 글자는 바꾼다: ' + paths[2]);
    assert.equal(urls[3], 'https://keep.example/old', '이미 올린 주소는 그대로 둔다');

    // ② 꺼낼 때 — 끝 칸의 원래 이름, 옛 파일은 '첨부 N'
    const nameOf = new Function(`${slice(src('dashboard.js'), 'maintFileName')}\nreturn maintFileName;`)();
    assert.equal(nameOf(urls[0], 0), '견적서.pdf');
    assert.equal(nameOf(urls[1], 1), '검수서.pdf');
    assert.notEqual(nameOf(urls[0], 0), nameOf(urls[1], 1), '두 파일 이름이 같게 보인다');
    const old = 'https://firebasestorage.googleapis.com/v0/b/x/o/' + encodeURIComponent('apartments/s/maintHistory/1733000000000_0.pdf') + '?alt=media';
    assert.equal(nameOf(old, 0), '첨부 1.pdf', '옛 파일(이름 없음)은 경로 대신 첨부 N');

    // ③ 머테이션 — 이름을 경로에 안 남기던 옛 방식이면 ②가 실제로 갈리지 않는가
    const before = src('photos.js').replace(/const fileName = folder \+ '\/' \+ timestamp \+ '_' \+ i \+ '_' \+ safe;/, "const fileName = folder + '/' + timestamp + '_' + i + '.pdf';");
    assert.notEqual(before, src('photos.js'), '머테이션이 아무것도 못 바꿨다');
    const oldUpload = new Function('aptStorageRef', `${slice(before, 'uploadFilesToStorage')}\nreturn uploadFilesToStorage;`)(
        (p) => ({ put: async () => {}, getDownloadURL: async () => 'https://x/o/' + encodeURIComponent('apartments/s/' + p) }));
    const [a, b] = await oldUpload([{ name: '견적서.pdf' }, { name: '검수서.pdf' }], 'maintHistory');
    assert.ok(!nameOf(a, 0).includes('견적서') && !nameOf(b, 1).includes('검수서'), '머테이션에서도 이름이 보인다 — 검사가 원인을 재지 않는다');

    console.log('check-maint-file-names OK (올릴 때 이름 · 꺼낼 때 끝 칸 · 옛 파일 · 머테이션 1)');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
