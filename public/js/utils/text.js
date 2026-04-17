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

function handleKeydownCircleNum(e) {
    if (e.key === 'Enter') {
        e.preventDefault();
        const el = e.target;
        const start = el.selectionStart;
        const val = el.value;
        const textBefore = val.substring(0, start);
        const textAfter = val.substring(start);
        
        let maxNum = 0;
        const circleRegex = /[\u2460-\u2473]/g; 
        const matches = textBefore.match(circleRegex);
        if (matches) maxNum = Math.max(...matches.map(m => m.charCodeAt(0) - 0x245F));
        
        const nextChar = String.fromCharCode(0x245F + maxNum + 1);
        el.value = textBefore + '\n' + nextChar + ' ' + textAfter;
        el.selectionStart = el.selectionEnd = start + 3;
    }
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
    const lines = text.split('\n');
    let html = '';
    lines.forEach(line => {
        if(line.trim() === '') return;
        html += `<div style="padding-left: 22px; text-indent: -22px; margin-bottom: 4px;">${escape(line)}</div>`;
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

export { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean };
