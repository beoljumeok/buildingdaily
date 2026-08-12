// 회의록 결산표 — 입력폼 합계와 인쇄 문서 합계가 같은 항목을 더하는지 검사
//   node scripts/check-meeting-acc.mjs
//
// 왜 필요한가: 합계가 두 곳에서 따로 계산된다.
//   ① calcAcc()        — 화면 입력폼의 '합 계' 칸
//   ② generateMeetDoc() — 인쇄/저장되는 문서의 '합 계' 행 (eCurTotal / eAccTotal)
//   2026-08-11 '법인세'(exp6)를 추가할 때 ②에만 안 더해서, 화면엔 21,000인데 문서엔
//   15,000이 찍혔다. 관리단에 나가는 결산 문서의 금액이 틀리는 사고라 자동 검사로 고정한다.
//
// ponytail: meetings.js는 DOM 의존이라 node에서 import가 안 된다 → 소스를 텍스트로 읽어
//   두 목록을 뽑아 대조한다. 정규식 파싱이라 코드 모양이 크게 바뀌면 여기도 손봐야 한다.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(ROOT, 'public/js/features/meetings.js'), 'utf8');
const html = readFileSync(join(ROOT, 'public/index.html'), 'utf8');

let fail = 0;
const bad = (msg) => { console.log('  실패 ' + msg); fail++; };
const ok = (msg) => console.log('  ok   ' + msg);

// ① 입력폼 합계가 더하는 항목 — ['exp1_cur', ...] 배열
function formKeys(suffix) {
    const m = src.match(new RegExp("\\[((?:\\s*'exp\\d+_" + suffix + "',?)+)\\]"));
    if (!m) return null;
    return (m[1].match(/exp\d+/g) || []).sort();
}
// ② 인쇄 문서 합계 — const eCurTotal = ec1+ec2+...;
function docKeysSafe(varName, prefix) {
    const m = src.match(new RegExp('const ' + varName + ' = ([^;]+);'));
    if (!m) return null;
    return (m[1].match(new RegExp(prefix + '\\d+', 'g')) || []).sort();
}

const pairs = [
    ['당월', formKeys('cur'), docKeysSafe('eCurTotal', 'ec')],
    ['누적', formKeys('acc'), docKeysSafe('eAccTotal', 'ea')],
];

for (const [label, form, doc] of pairs) {
    if (!form || !doc) { bad(`${label} 합계 — 목록을 소스에서 못 읽음(코드 구조 변경?)`); continue; }
    // exp1_cur → 1 / ec1 → 1 로 번호만 뽑아 비교
    const fNum = form.map(x => x.replace(/\D/g, '')).sort();
    const dNum = doc.map(x => x.replace(/\D/g, '')).sort();
    if (fNum.join(',') === dNum.join(',')) ok(`${label} 합계 — 입력폼과 인쇄 문서가 같은 ${fNum.length}개 항목을 더한다 (exp${fNum.join(', exp')})`);
    else bad(`${label} 합계 불일치 — 입력폼 exp[${fNum}] vs 인쇄 exp[${dNum}]  ★한쪽만 고치면 문서 금액이 틀린다`);
}

// ③ 화면에 있는 비용 입력칸이 전부 합계에 들어가는지 (칸만 만들고 합산을 빠뜨리는 실수 방지)
const inputIds = [...html.matchAll(/id="(exp\d+)_cur"/g)].map(m => m[1]);
const formCur = formKeys('cur') || [];
const missing = inputIds.filter(id => !formCur.includes(id));
if (missing.length) bad(`입력칸은 있는데 합계에서 빠진 항목: ${missing.join(', ')}`);
else ok(`화면 비용 입력칸 ${inputIds.length}개가 전부 합계에 포함됨`);

// ④ 저장/불러오기 누락 방지 — 입력칸이 있으면 rawData에도 있어야 한다
for (const id of inputIds) {
    const saved = src.includes(`${id}_cur: getAccVal('${id}_cur')`);
    const loaded = src.includes(`getElementById('${id}_cur').value = doc.rawData.${id}_cur`);
    if (!saved) bad(`${id} — 저장(rawData)에 빠졌다. 입력해도 사라진다`);
    else if (!loaded) bad(`${id} — 불러오기에 빠졌다. 수정 시 값이 비어 나온다`);
}
if (inputIds.every(id => src.includes(`${id}_cur: getAccVal('${id}_cur')`) && src.includes(`getElementById('${id}_cur').value = doc.rawData.${id}_cur`)))
    ok(`비용 항목 ${inputIds.length}개 전부 저장·불러오기 배선됨`);

// ⑤ 이월(ACC_KEYS)에도 들어가야 전월 누적이 이어진다
const accKeys = (src.match(/const ACC_KEYS = \[([^\]]+)\]/) || [])[1] || '';
const notCarried = inputIds.filter(id => !accKeys.includes(`'${id}'`));
if (notCarried.length) bad(`ACC_KEYS(전월 이월)에서 빠진 항목: ${notCarried.join(', ')}`);
else ok('비용 항목 전부 전월 이월 대상에 포함됨');

console.log(fail ? `\n${fail}건 실패` : '\n전부 통과');
process.exit(fail ? 1 : 0);
