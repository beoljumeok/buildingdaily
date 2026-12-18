// Text input helpers (hyphen/circle-num auto-prefix, indent HTML, number-to-Korean).

function initHyphen(el) {
    if (el.value.trim() === '') el.value = '- ';
}

function handleKeydownHyphen(e) {
    if (e.key === 'Enter') {
        e.preventDefault();
        const el = e.target;
        const start = el.selectionStart;
        const val = el.value;
        el.value = val.substring(0, start) + '\n- ' + val.substring(start);
        el.selectionStart = el.selectionEnd = start + 3;
    }
    if (e.key === 'Backspace') {
        const el = e.target;
        const start = el.selectionStart;
        const val = el.value;
        const lineStart = val.lastIndexOf('\n', start - 1) + 1;
        const currentLine = val.substring(lineStart, start);
        if (currentLine === '- ') {
            e.preventDefault();
            el.value = val.substring(0, lineStart > 0 ? lineStart - 1 : 0) + val.substring(start);
            el.selectionStart = el.selectionEnd = lineStart > 0 ? lineStart - 1 : 0;
        }
    }
}

function initCircleNum(el) {
    if(el.value.trim() === '') el.value = '① ';
}

// 엔터 = 다음 원숫자(① ② ③). 단 **하이픈 줄은 하이픈으로 잇는다.**
//   원숫자만 강제하면 항목 아래에 세부 내용을 적을 길이 없다 — 회의록에서 실제로 필요하다는
//   지적을 받았다(2026-08-18). 빠져나오는 길도 있어야 해서, 빈 '- ' 줄에서 한 번 더 치면
//   그 줄이 원숫자로 바뀐다(목록 편집기의 관례와 같다).
function handleKeydownCircleNum(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const el = e.target;
    const start = el.selectionStart;
    const val = el.value;
    let before = val.substring(0, start);
    const after = val.substring(start);
    const lineStart = before.lastIndexOf('\n') + 1;
    const hy = before.substring(lineStart).match(/^(\s*)- (.*)$/);

    // 내용이 있는 하이픈 줄 → 같은 들여쓰기로 하이픈 줄을 하나 더
    if (hy && hy[2].trim() !== '') {
        const ins = '\n' + hy[1] + '- ';
        el.value = before + ins + after;
        el.selectionStart = el.selectionEnd = start + ins.length;
        return;
    }
    // 빈 하이픈 줄 → 그 줄을 원숫자로 교체(하이픈 목록에서 빠져나온다)
    const replaceLine = !!hy;
    if (replaceLine) before = before.substring(0, lineStart);

    let maxNum = 0;
    const matches = before.match(/[\u2460-\u2473]/g);
    if (matches) maxNum = Math.max(...matches.map(m => m.charCodeAt(0) - 0x245F));

    const nextChar = String.fromCharCode(0x245F + maxNum + 1);
    const ins = (replaceLine ? '' : '\n') + nextChar + ' ';
    el.value = before + ins + after;
    el.selectionStart = el.selectionEnd = before.length + ins.length;
}

function formatIndent(text) {
    if(!text) return '';
    // HTML 이스케이프: innerHTML로 삽입되므로 XSS 방지용
    const escape = (s) => String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    // ① 줄 아래 '-' 줄은 ① 뒤 글자 밑으로 들이고, 넘어간 줄은 표식 뒤 글자에 맞춘다(2026-10-19).
    //   표식을 고정 폭 칸에 넣는다 — 예전엔 모든 줄을 22px 로 걸어 '-'(폭이 좁다) 줄의 넘어간 줄이 글자보다 더 들어갔다.
    //   ①이 한 번도 없는 글의 '-' 줄과 표식 없는 줄은 예전 그대로.
    const NUM = 1.4, DASH = 0.8;   // em
    let html = '', seenNum = false;
    text.split('\n').forEach(line => {
        const t = line.trim();
        if(t === '') return;
        const m = t.match(/^([①-⑳])\s*(.*)$/) || (seenNum && t.match(/^(-)\s*(.*)$/));
        if(!m) { html += `<div style="padding-left: 22px; text-indent: -22px; margin-bottom: 4px;">${escape(line)}</div>`; return; }
        const dash = m[1] === '-', w = dash ? DASH : NUM;
        if(!dash) seenNum = true;
        html += `<div style="margin-left: ${dash ? NUM : 0}em; padding-left: ${w}em; text-indent: -${w}em; margin-bottom: 4px;"><span style="display: inline-block; width: ${w}em; text-indent: 0;">${m[1]}</span>${escape(m[2])}</div>`;
    });
    return html;
}

function numToKorean(num) {
    if(!num) return '';
    const numStr = String(num); const units = ["", "만", "억", "조"]; const digits = ["", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"]; const pos = ["", "십", "백", "천"];
    let res = ""; let unitIdx = 0;
    for(let i = numStr.length; i > 0; i -= 4) {
        let chunk = numStr.substring(Math.max(0, i - 4), i); let chunkRes = "";
        for(let j = 0; j < chunk.length; j++) {
            let d = parseInt(chunk[j]); if(d > 0) chunkRes += digits[d] + pos[chunk.length - 1 - j];
        }
        if(chunkRes !== "") res = chunkRes + units[unitIdx] + res; unitIdx++;
    }
    return res;
}

// 모델이 "단일 문단(줄바꿈 없이)" 지시를 한 번씩 무시하고 여러 줄로 뱉는다.

// ★프롬프트를 더 세게 쓰지 않는다 — 모델 응답의 변형은 프롬프트가 아니라 후처리가 흡수한다(§4.14).

//   기안용지 본문은 단일 문단을 전제로 짜여 있어 줄이 나뉘면 서식이 흐트러진다.

// 줄을 이을 때 앞 줄이 문장부호 없이 끝나 있으면 마침표를 채운다 — 실제로

// "…판단됩니다"처럼 마침표가 빠진 채 줄만 나뉘어 나온 사례가 있었다(2026-08-18).

export function toSingleParagraph(text) {

    return String(text ?? '')

        .split(/\r?\n+/)

        .map((s) => s.trim())

        .filter(Boolean)

        .reduce((acc, s) => (acc ? acc + (/[.!?]$/.test(acc) ? ' ' : '. ') + s : s), '')

        .replace(/ {2,}/g, ' ')

        .trim();

}

// 공문 본문(기안 사유)의 줄을 문단으로 묶는다. 한글·워드에서 복사하면 원래 문서의 줄 끝마다
// 엔터가 딸려 와서, 한 문장이 문단 여러 개로 쪼개지고 줄마다 들여쓰기가 걸렸다(2026-12-18 한빛26-39).
// 앞 줄이 문장 끝(. ! ? : 다 요 )으로 끝나거나 다음 줄이 항목 기호로 시작하면 문단을 나누고, 아니면 잇는다.
// ponytail: 문장 끝 판정은 끝 글자만 보는 휴리스틱 — "…합니다" 처럼 마침표 없이 끝난 문단은 끊기지만,
//   "…하오니 아래" 처럼 진짜 줄 중간은 잇는다. 오판 사례가 나오면 여기 규칙만 넓힌다.
export function joinSoftBreaks(text) {
    const lines = String(text ?? "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const out = [];
    for (const s of lines) {
        const prev = out[out.length - 1];
        const cont = prev && !/[.!?:：)\]」』다요]$/.test(prev) && !/^(\d+[.)]|[-•·※□○ㅇ#*]|[가-하][.)])/.test(s);
        if (cont) out[out.length - 1] = prev + " " + s; else out.push(s);
    }
    return out;
}
export { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean };

// 위치를 요약 앞에 붙이되, 이미 들어 있으면 붙이지 않는다.
// ★위치가 "207호, 307호"처럼 여러 곳일 때 통짜로 비교하면 안 된다 — 요약에는
//   "207호 누수 발생, 307호 원인 파악 및 조치 완료"처럼 **나뉘어** 들어가 있어서
//   통짜 비교가 실패하고 앞에 또 붙는다. 2026-08-18 시연에서 실제로
//   "207호, 307호 207호 누수 발생, 307호 원인…"으로 나왔다.
//   조각으로 쪼개 전부 들어 있으면 붙이지 않는다.
export const lineOf = (d) => {
    const loc = String(d.location || '').trim();
    const sum = String(d.summary || '');
    if (!loc) return sum;
    const parts = loc.split(/[,·/]|\s+및\s+/).map(s => s.trim()).filter(Boolean);
    const allIn = parts.length > 0 && parts.every(p => sum.includes(p));
    return allIn ? sum : `${loc} ${sum}`;
};
