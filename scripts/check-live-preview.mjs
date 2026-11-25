// 13a~c 라이브 문서 미리보기 계약 체크 — '문서 미리보기' 버튼 제거 후 배선이 온전한지
// 실행: node scripts/check-live-preview.mjs
// ponytail: DOM 없이 소스 계약만 검증 — 실렌더 동작은 브라우저에서 확인(배포 직전 실로그인 체크에 포함)
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const idx = read('public/index.html');
const main = read('public/js/main.js');
const preview = read('public/js/features/documentPreviews.js');
const navigation = read('public/js/navigation.js');
const exp = read('public/js/features/expenses.js');
const docs = read('public/js/features/docs.js');
const meet = read('public/js/features/meetings.js');

// ① 미리보기 버튼 3개가 HTML에서 사라졌다 (되살아나면 이중 렌더 경로)
for (const action of ['generateHWPDoc', 'previewExpDoc', 'generateMeetDoc']) {
    assert.ok(!idx.includes(`data-action="${action}"`), `index.html에 ${action} 버튼 부활`);
}

// ② 라이브 배선: 세 탭 모두 등록 + 탭 진입 렌더 훅
// 빈 폼 = 스켈레톤, 내용 있으면 실서식 — 가드 안에 실서식 호출이 반드시 남아 있어야 함
assert.ok(/^initDocumentPreviews\(\);/m.test(main), '앱 부팅 시 미리보기 초기화 누락');
assert.ok(/tab4:[\s\S]{0,500}docs\.generateHWPDoc\(\)/.test(preview), 'LIVE_PREVIEW tab4 누락');
assert.ok(/tab5:[\s\S]{0,500}meet\.generateMeetDoc\(\)/.test(preview), 'LIVE_PREVIEW tab5 누락');
assert.ok(preview.includes('skeletonHtml'), '빈 폼 스켈레톤 누락');
assert.ok(/tab8:\s*\(\)\s*=>\s*exp\.previewExpDoc\(true\)/.test(preview), 'LIVE_PREVIEW tab8(silent) 누락');
const enterTab = navigation.slice(navigation.indexOf('function enterAppTab('));
assert.ok(/^\s+renderDocumentPreview\(tabId\);/m.test(enterTab), '탭 진입 렌더 훅 누락');

// ③ 지출: silent 모드가 검증 알림을 우회하고, 저장 경로는 여전히 비-silent 검증
assert.ok(/function previewExpDoc\(silent\)/.test(exp), 'previewExpDoc silent 파라미터 누락');
assert.ok(/if \(!silent\) \{/.test(exp), 'silent 검증 우회 블록 누락');
assert.ok(/if \(!previewExpDoc\(\)\) return;/.test(exp), 'submitExpDoc 비-silent 검증 호출 소실');
// 자리표시 문구는 silent(빈 값)에서만 나올 수 있다 — 저장 HTML에 섞이면 안 되므로 검증과 한 쌍
assert.ok(exp.includes('제목을 적으면 여기 나타납니다'), '지출 제목 자리표시 누락');

// ④ 편집 로드 3경로는 dom.changeTab 직접 호출이라 진입 훅을 안 거침 — 로드 직후 자체 렌더 필수
assert.ok(/changeTab\('tab4'[\s\S]{0,200}generateHWPDoc\(\)/.test(docs), 'restoreDocFromRawData 렌더 누락');
assert.ok(/changeTab\('tab8'[\s\S]{0,200}previewExpDoc\(true\)/.test(exp), 'restoreExpenseFromRawData 렌더 누락');
assert.ok(/changeTab\('tab5'[\s\S]{0,200}generateMeetDoc\(\)/.test(meet), 'editMeeting 렌더 누락');

// ⑤ 2단 배치: 네 탭(기안·지출품의·회의록·공고문) 모두 doc-2pane 랩과 스케일러 쌍 존재
assert.equal((idx.match(/class="doc-2pane"/g) || []).length, 4, 'doc-2pane 랩 4개 아님');
for (const id of ['docPreviewScaler', 'expPreviewScaler', 'meetPreviewScaler', 'noticePreviewScaler']) {
    assert.ok(idx.includes(`id="${id}"`), `index.html ${id} 누락`);
}
for (const pair of [["'docPreviewArea', 'docPreviewScaler'"], ["'expPreviewArea', 'expPreviewScaler'"], ["'meetPreviewArea', 'meetPreviewScaler'"], ["'noticePreviewArea', 'noticePreviewScaler'"]]) {
    assert.ok(preview.includes(`initPreviewScaler(${pair})`) || preview.includes(`initPreviewScaler(${pair}, `), `initPreviewScaler(${pair}) 누락`);
}

// ⑥ 죽은 버튼을 가리키는 안내문이 남아 있지 않다
for (const [name, src] of [['index.html', idx], ['docs.js', docs], ['meetings.js', meet],
    ['approvals.js', read('public/js/features/approvals.js')]]) {
    assert.ok(!src.includes("문서 미리보기' 버튼"), `${name}: 삭제된 버튼 안내문 잔존`);
    assert.ok(!src.includes('[문서 미리보기]'), `${name}: 삭제된 버튼 안내문 잔존`);
}

console.log('check-live-preview OK');
