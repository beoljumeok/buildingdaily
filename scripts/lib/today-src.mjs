// '오늘' 화면 코드를 한 덩어리 글자로 — today.js 를 나눈 뒤(2026-12-23)에도 원문을 읽는 검사가 그대로 돌게 한다.
//   나뉜 파일끼리의 가져오기·내보내기 목록은 걷는다. 그래서 나누기 전 today.js 와 같은 본문이고, 통째로 구문 분석도 된다.
// ★새로 떼어 낸 파일이 생기면 TODAY_FILES 에 더할 것 — 빠뜨리면 그 파일을 보는 검사가 '못 찾음'으로 빨개진다.
//   순서는 today.js 먼저, 고치기가 저장 부품보다 앞 — indexOf 로 첫 자리를 찾는 검사들이 나누기 전과 같은 곳을 집는다.
import { readFileSync } from 'node:fs';

export const TODAY_FILES = ['today.js', 'todayParse.js', 'todayEdit.js', 'todayStore.js', 'todayFeed.js', 'todayPhone.js', 'todayMic.js'];
const URL_OF = (f) => new URL('../../public/js/features/' + f, import.meta.url);

// read 를 넘기면 그걸로 읽는다(옛 커밋 등). null 을 돌려주면 그 파일은 없는 것으로 친다.
export function readTodaySrc(read = (f) => readFileSync(URL_OF(f), 'utf8')) {
    return TODAY_FILES.map((f, i) => {
        const s = read(f);
        if (s == null) return '';
        const own = s.replace(/^(?:import|export) \{[^}]*\} from '\.\/today(?:Parse|Edit|Store|Feed|Phone|Mic)?\.js';\r?\n/gm, '');
        return i === 0 ? own.replace(/^export \{(?! lineFacility \})[^}]*\};\r?\n/gm, '')
            : own.replace(/^import \{[^}]*\} from '[^']+';\r?\n/gm, '').replace(/^export \{[^}]*\};\r?\n/gm, '');
    }).join('');
}
