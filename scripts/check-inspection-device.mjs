// 설비는 놓인 곳이 아니라 장치로 가른다 — today.js normalizeInspection (2026-11-09 실사용 오분류)
//
//   node scripts/check-inspection-device.mjs            정상 검사 (전부 OK 여야 exit 0)
//   node scripts/check-inspection-device.mjs --mutate   고친 곳을 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
//
// 실사용 입력: "오늘 시설물 점검시 소방 3층, 기계실 출입문 유도등 미점등, 702호 방향 복도미점등 교체했어 …"
//   모델은 '기계실'을 보고 기계설비 이상 "출입문 유도등 미점등"을 냈다. 유도등은 어디 있든 소방설비다.
// 모델 응답은 그날 실제로 나온 꼴을 그대로 쓴다(실모델 호출 없음). 코드는 today.js 원문에서 잘라 온다(사본 없음).
import { readFileSync } from 'node:fs';
import { loadInspection } from './lib/today-app.mjs';

const SRC = readFileSync(new URL('../public/js/features/today.js', import.meta.url), 'utf8');
const ins = (facility, status, note = '') => ({ facility, status, note });
const slot = (out, f) => out.find((s) => s.facility === f);

const CASES = [
    ['A 11-09 실응답 — 기계실 유도등은 소방, 기계설비는 미기재', ({ normalizeInspection: n }) => {
        const out = n([ins('소방설비', '이상', '3층 유도등 미점등'), ins('기계설비', '이상', '출입문 유도등 미점등'), ins('전기설비', '이상', '복도등 미점등')]);
        const fire = slot(out, '소방설비'), mech = slot(out, '기계설비'), elec = slot(out, '전기설비');
        return (fire.status === '이상' && fire.note.includes('3층') && fire.note.includes('출입문') && mech.status === '미기재'
            && elec.status === '이상' && elec.note === '복도등 미점등') || JSON.stringify(out);
    }],
    ['B 같은 설비 이상 둘 — 비고를 잇는다(앞의 것이 안 지워진다)', ({ normalizeInspection: n }) => {
        const fire = slot(n([ins('소방설비', '이상', '3층 유도등 미점등'), ins('소방설비', '이상', '기계실 출입문 유도등 미점등')]), '소방설비');
        return (fire.note === '3층 유도등 미점등, 기계실 출입문 유도등 미점등') || fire.note;
    }],
    ['C 이상 우선은 그대로 — 뒤의 정상이 이상을 못 덮고, 같은 비고는 두 번 안 붙는다', ({ normalizeInspection: n }) => {
        const a = slot(n([ins('기계설비', '이상', '인버터 에러'), ins('기계설비', '정상')]), '기계설비');
        const b = slot(n([ins('기계설비', '이상', '인버터 에러'), ins('기계설비', '이상', '인버터 에러')]), '기계설비');
        return (a.status === '이상' && a.note === '인버터 에러' && b.note === '인버터 에러') || JSON.stringify([a, b]);
    }],
    ['D 장치가 두 설비에 걸치면 모델 판단을 둔다', ({ normalizeInspection: n }) => {
        const out = n([ins('전기설비', '이상', '수신반 전원 차단기 트립')]);
        return slot(out, '전기설비').status === '이상' || JSON.stringify(out);
    }],
    ['E 장치 낱말이 없으면 모델 판단 그대로(펌프는 소방·기계 양쪽이라 뺐다)', ({ normalizeInspection: n }) => {
        const out = n([ins('기계설비', '이상', '급수펌프 인버터 에러'), ins('소방설비', '정상')]);
        return (slot(out, '기계설비').status === '이상' && slot(out, '소방설비').status === '정상') || JSON.stringify(out);
    }],
    ['F 매뉴얼상 다른 설비인 감지기·콘센트는 안 옮긴다(CO감지기=보일러 · 비상콘센트=소방)', ({ normalizeInspection: n }) => {
        const out = n([ins('기계설비', '이상', '보일러실 CO감지기 작동 불량'), ins('승강기', '이상', '기계실 온도감지기 연동 불량'),
            ins('소방설비', '이상', '비상콘센트 전원 미투입')]);
        return (slot(out, '기계설비').status === '이상' && slot(out, '승강기').status === '이상'
            && slot(out, '소방설비').note === '비상콘센트 전원 미투입' && slot(out, '전기설비').status === '미기재') || JSON.stringify(out);
    }],
    ['G 미확인 상태를 다른 정상·조치 완료가 지우지 않음', ({ normalizeInspection: n }) => {
        return ['정상','조치 완료'].every(status => slot(n([ins('소방설비','확인 필요','유도등 상태 미확인'),ins('기계설비',status,'기계실 유도등')]),'소방설비').status === '확인 필요');
    }],
    ['H 소방으로 합친 교체 완료 두 위치를 모두 보존', ({ normalizeInspection: n }) => {
        const fire=slot(n([ins('소방설비','조치 완료','3층 유도등 교체'),ins('기계설비','조치 완료','기계실 출입문 유도등 교체')]),'소방설비');
        return fire.status==='조치 완료'&&fire.note.includes('3층')&&fire.note.includes('기계실 출입문');
    }],
];

// [이름, 고친 뒤 글자, 되돌린 글자, 빨개져야 할 케이스 머리]
const MUTS = [
    ['장치로 가르기', 'const f = deviceFacility(x.note)\n            || ', 'const f = ', ['A', 'H']],
    ['비고 잇기', 'note: prev && note && !prev.includes(note) ? `${prev}, ${note}` : (prev || note)', 'note', ['A', 'B', 'H']],
    ['미확인 보존', "'확인 필요': 2", "'확인 필요': -1", ['G']],
];

function run(src) {
    const app = loadInspection(src);
    return CASES.map(([name, fn]) => {
        let v;
        try { v = fn(app); } catch (e) { v = `예외: ${e.message}`; }
        return [name, v];
    });
}

function main() {
    if (!process.argv.includes('--mutate')) {
        let fail = 0;
        for (const [name, v] of run(SRC)) {
            if (v === true) console.log(`  OK   ${name}`);
            else { console.log(`  FAIL ${name}\n       → ${v}`); fail++; }
        }
        console.log(fail ? `\n${fail}건 실패` : `\n전부 통과 (${CASES.length}건)`);
        process.exitCode = fail ? 1 : 0;
        return;
    }
    let bad = 0;
    for (const [name, from, to, want] of MUTS) {
        const norm = SRC.replace(/\r\n/g, '\n');
        if (!norm.includes(from)) { console.log(`  ??   ${name} — 되돌릴 글자를 못 찾음(검사가 헛돈다)`); bad++; continue; }
        const red = run(norm.replace(from, to)).filter(([, v]) => v !== true).map(([n]) => n[0]);
        const ok = want.every((h) => red.includes(h));
        console.log(`  ${ok ? 'OK  ' : 'MISS'} ${name} 되돌림 → 빨강 ${red.join(',') || '없음'} (기대 ${want.join(',')})`);
        if (!ok) bad++;
    }
    process.exitCode = bad ? 1 : 0;
}
main();
