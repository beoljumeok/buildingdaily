// 분류(일지↔민원) 되돌리기 검사 — 실행: node scripts/check-kind-switch.mjs
//
// 왜 필요한가: AI 분류는 실측 90.2%(민원 재현율 94.5%)다. 열 줄에 한 줄쯤 어긋나는데,
//   민원이 일지로 들어가면 '오늘 챙길 일'에서 조용히 빠져 소장이 그 건을 잊는다.
//   그래서 되돌리는 길이 항상 있어야 하고, 되돌리는 도중에 기록이 사라지면 안 된다.
//
// 검사하는 불변식 셋:
//   ① 저장 전(초안)·저장 후 양쪽에서 구분을 바꿀 수 있고, 두 버튼 다 main.js에 배선돼 있다
//   ② switchSavedKind는 '넣고 나서 걷어낸다' — 순서가 뒤집히면 뒤쪽 실패 시 기록이 사라진다
//   ③ 일지 줄을 걷어내는 로직(사진·태그·점검 보존)은 파일에 한 벌만 있다
//
// ponytail: 정적 검사다. 낱말이 아니라 '함수 안에서 무엇을 어느 순서로 부르나'를 본다
//   (운영 가이드 — 낱말·거리로 재면 주석이나 무관한 함수에 걸린다). 실행은 안 하므로
//   Firestore 동작 자체는 못 본다. 뮤테이션 확인법은 파일 맨 아래 주석 참고.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { readTodaySrc } from './lib/today-src.mjs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const today = readTodaySrc();
const main  = read('public/js/main.js');
// 공백을 지우고 본다 — 들여쓰기·줄바꿈이 바뀌어도 헛경보가 나지 않게.
const flat = (s) => s.replace(/\s+/g, '');
const mainFlat = flat(main);

// 함수 본문만 잘라낸다 — 중괄호 균형으로. 주석·무관한 함수에 걸리지 않게 범위를 좁히는 게 핵심.
function bodyOf(src, decl) {
    const at = src.indexOf(decl);
    assert.notStrictEqual(at, -1, `${decl} 를 찾지 못했다 — 함수 이름이 바뀌었나?`);
    let i = src.indexOf('{', at), depth = 0;
    for (let j = i; j < src.length; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
    }
    throw new Error(`${decl} 의 본문이 닫히지 않았다`);
}

// ── ① 양쪽에서 바꿀 수 있는가 ────────────────────────────────────────────
for (const name of ['toggleDraftKind', 'switchSavedKind']) {
    assert.ok(today.includes(`data-action="${name}"`),
        `초안/저장 말풍선에 data-action="${name}" 버튼이 없다 — 분류가 틀려도 고칠 길이 없다`);
    assert.ok(mainFlat.includes(`${name}:(el)=>today.${name}(el)`),
        `main.js registerActions 에 ${name} 가 없다 — 버튼을 눌러도 아무 일도 안 일어난다`);
}

// 초안 쪽은 저장 전이라 화면 상태만 바꿔야 한다. Firestore를 건드리면 설계가 어긋난 것.
const draftBody = bodyOf(today, 'export function toggleDraftKind');
assert.ok(!draftBody.includes('aptCol('),
    'toggleDraftKind가 aptCol을 부른다 — 초안은 아직 저장 전이라 화면 상태만 바꿔야 한다');
assert.ok(draftBody.includes('todayDrafts[') && /kind\s*=/.test(draftBody),
    'toggleDraftKind가 초안의 kind를 바꾸지 않는다');

// ── ② '넣고 나서 걷어낸다' 순서 ──────────────────────────────────────────
const swBody = bodyOf(today, 'export function switchSavedKind');
const iAdd    = swBody.indexOf('addComplaint(');
const iAppend = swBody.indexOf('appendLogLines(');
const iRemove = swBody.indexOf('removeStored(');
for (const [name, at] of [['addComplaint', iAdd], ['appendLogLines', iAppend], ['removeStored', iRemove]]) {
    assert.notStrictEqual(at, -1, `switchSavedKind가 ${name} 을 부르지 않는다`);
}
assert.ok(iAdd < iRemove && iAppend < iRemove,
    '★switchSavedKind가 걷어낸 뒤에 넣는다 — 뒤쪽이 실패하면 기록이 사라진다.\n' +
    '  반드시 새 자리에 넣고 나서 원래 자리를 지울 것(최악이 눈에 보이는 중복이면 지우면 그만이다).');

// 걷어내기 실패가 옮기기 전체를 실패로 만들면 안 된다 — 이미 새 자리에 들어간 뒤라 되돌릴 게 없다.
assert.ok(flat(swBody).includes('try{awaitremoveStored('),
    'removeStored 호출이 자기 try로 감싸여 있지 않다 — 정리 실패가 옮기기 전체를 실패로 만든다');

// 가드: 이미 지운 항목이나 저장 중에는 안 움직인다
assert.ok(swBody.includes('a.deleted') && swBody.includes('todayBusy'),
    'switchSavedKind에 deleted/busy 가드가 없다');

// ── ③ 일지 줄 걷어내기 로직은 한 벌만 ────────────────────────────────────
// 사진·태그·설비점검을 보존하는 분기가 두 곳에 복제되면 한쪽만 고쳐져 동반 소실이 난다.
const splices = today.split('lines.splice(idx, 1);').length - 1;
assert.strictEqual(splices, 1,
    `일지 줄 스플라이스가 ${splices}곳에 있다 — removeStored 한 곳에만 있어야 한다(복제하면 한쪽만 고쳐진다)`);
const rmBody = bodyOf(today, 'async function removeStored');
assert.ok(rmBody.includes('workPhotos') && rmBody.includes('inspection'),
    'removeStored에 사진·설비점검 보존 분기가 없다 — 마지막 줄을 지울 때 증빙이 같이 사라진다');
assert.ok(bodyOf(today, 'function applyDelete').includes('removeStored(a)'),
    'applyDelete가 removeStored를 쓰지 않는다 — 삭제 경로가 갈라졌다');

console.log('OK — 구분 되돌리기: 초안·저장 후 양쪽 배선 / 넣고-걷어내는 순서 / 스플라이스 1곳');

// 뮤테이션 확인(이 검사가 실제로 무는지):
//   switchSavedKind 안에서 removeStored 호출을 addComplaint 위로 옮기면 ②가 터진다.
//   removeStored 본문을 applyDelete 안에 되붙이면 ③이 터진다.
