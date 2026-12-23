// 지출품의서 전용: 엑셀의 셀 서식으로 그림을 만들고, 실제 A4 남은 자리에 맞춘다.
// ponytail: 새 라이브러리 없이 브라우저의 HTML/SVG/Canvas를 쓴다. 부동 도형은 원본 그림 경로로 둔다.
const MM = 96 / 25.4, PAGE_H = 277 * MM - 4;
const TAGS = new Set('TABLE THEAD TBODY TFOOT TR TD TH COLGROUP COL SPAN DIV P BR B STRONG I EM U S FONT A SUP SUB'.split(' '));
const PROPS = /^(font(-family|-size|-weight|-style)?|color|background-color|text-align|vertical-align|text-decoration|white-space(-collapse)?|text-wrap-mode|word-break|overflow-wrap|line-height|width|height|min-width|padding(-top|-right|-bottom|-left)?|border(-collapse|-spacing|-(top|right|bottom|left)(-(width|style|color))?|-width|-style|-color)?|table-layout|display|visibility)$/;

function bounded(promise, message) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), 8000); })])
        .finally(() => clearTimeout(timer));
}

export async function excelClipboardImage(raw) {
    if (!raw || !/<table[\s>]/i.test(raw)) return null;
    if (raw.length > 1000000) throw new Error('복사한 범위가 너무 큽니다.');
    // template 안은 완전히 비활성이다. 외부 이미지가 든 복사본도 여기서는 요청하지 않는다.
    const template = document.createElement('template'); template.innerHTML = raw;
    const parsed = template.content, source = parsed.querySelector('table');
    if (!source) return null;
    // 사진·도형을 조용히 버리지 않는다. 셀 표만 재생성한다(페이지 번호는 셀 데이터에 없다).
    if (parsed.querySelector('img, svg, object') || /<(?:v|o):(?:shape|imagedata|OLEObject)\b/i.test(raw)) return null;
    if (source.rows.length > 150 || source.querySelectorAll('td,th').length > 9000) throw new Error('복사한 범위가 너무 큽니다.');
    const rules = [];
    for (const style of parsed.querySelectorAll('style')) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(style.textContent.replace(/<!--|-->/g, ''));
        for (const rule of sheet.cssRules) if (rule.selectorText && rule.style) rules.push(rule);
    }
    const copy = node => {
        if (node.nodeType === 3) return document.createTextNode(node.data);
        if (node.nodeType !== 1 || !TAGS.has(node.tagName)) return document.createTextNode('');
        const el = document.createElement(node.tagName);
        if (node.tagName === 'TD' || node.tagName === 'TH') el.style.padding = '0';
        for (const name of ['rowspan', 'colspan', 'span', 'width', 'height', 'align', 'valign', 'bgcolor', 'color', 'face', 'size']) {
            const value = node.getAttribute(name);
            if (value !== null && value.length < 200) el.setAttribute(name, value);
        }
        const put = style => {
            for (const property of style) {
                const value = style.getPropertyValue(property);
                if (PROPS.test(property) && !/url\s*\(|expression\s*\(|var\s*\(|[<>\\]/i.test(value)) el.style.setProperty(property, value);
            }
        };
        for (const rule of rules) {
            try { if (node.matches(rule.selectorText)) put(rule.style); } catch { /* 지원하지 않는 엑셀 선택자는 건너뛴다. */ }
        }
        put(node.style);
        for (const child of node.childNodes) el.appendChild(copy(child));
        // Excel의 간격용 NBSP는 일부 한글 글꼴에서 네모로 그려진다. 간격은 CSS로 보존한다.
        if (/mso-spacerun\s*:\s*yes/i.test(node.getAttribute('style') || '')) {
            el.textContent = node.textContent.replace(/[ \t\r\n]+/g, ' ').replaceAll('\u00a0', ' ');
            el.style.whiteSpace = 'pre-wrap';
        }
        return el;
    };
    const table = copy(source);
    table.style.margin = '0';
    table.style.borderCollapse ||= 'collapse';
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-same-origin'); frame.setAttribute('aria-hidden', 'true'); frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:1200px;height:1px;border:0;visibility:hidden';
    document.body.appendChild(frame);
    try {
        const d = frame.contentDocument;
        d.open(); d.write('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><style>body{margin:0;font:11pt Arial,sans-serif}table{border-collapse:collapse}td,th{padding:0}</style>'); d.close();
        d.body.appendChild(d.importNode(table, true));
        const r = d.querySelector('table').getBoundingClientRect(), w = Math.ceil(r.width) + 2, h = Math.ceil(r.height) + 2;
        if (w < 3 || h < 3 || w * h > 40000000) throw new Error('복사한 표의 크기를 확인할 수 없습니다.');
        const wrapper = d.createElement('div');
        wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
        wrapper.style.cssText = 'background:white;font:11pt Arial,sans-serif;width:' + w + 'px;height:' + h + 'px';
        wrapper.appendChild(d.querySelector('table').cloneNode(true));
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(wrapper)}</foreignObject></svg>`;
        const img = new Image();
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        await bounded(img.decode(), '표를 그림으로 바꾸지 못했습니다.');
        const scale = Math.min(2, 2400 / w), canvas = document.createElement('canvas');
        canvas.width = Math.ceil(w * scale); canvas.height = Math.ceil(h * scale);
        if (canvas.width * canvas.height > 40000000) throw new Error('복사한 범위가 너무 큽니다.');
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const blob = await bounded(new Promise(resolve => canvas.toBlob(resolve, 'image/png')), '표를 그림으로 바꾸지 못했습니다.');
        if (!blob) throw new Error('표를 그림으로 바꾸지 못했습니다.');
        return new File([blob], '엑셀 품의서.png', { type: 'image/png' });
    } finally { frame.remove(); }
}

let probe;
export async function fitExpensePaper(root) {
    const inner = root?.querySelector('.exp-doc');
    if (!inner) return;
    const images = [...inner.querySelectorAll('.exp-doc-attach img')];
    await bounded(Promise.all(images.map(img => img.decode())), '첨부 그림을 읽지 못해 인쇄를 멈췄습니다.');
    if (!root.contains(inner)) return; // 입력 중 새 미리보기로 바뀌었으면 옛 결과를 쓰지 않는다.
    if (!probe) {
        probe = document.createElement('iframe');
        probe.setAttribute('sandbox', 'allow-same-origin'); probe.setAttribute('aria-hidden', 'true'); probe.tabIndex = -1;
        probe.style.cssText = 'position:fixed;left:-20000px;top:0;width:190mm;height:277mm;border:0;visibility:hidden';
        document.body.appendChild(probe);
    }
    const d = probe.contentDocument;
    d.open();
    d.write('<!doctype html><meta charset="utf-8"><style>body{margin:0;width:190mm;font-family:"Malgun Gothic","맑은 고딕",sans-serif}</style>' + root.innerHTML.replaceAll('@media print', '@media all'));
    d.close();
    const paper = d.querySelector('.exp-doc'), copies = [...paper.querySelectorAll('.exp-doc-attach img')];
    paper.style.zoom = '';
    copies.forEach(img => {
        img.style.setProperty('width', '100%', 'important');
        img.style.setProperty('max-height', 'none', 'important');
        img.style.setProperty('height', '0px', 'important');
    });
    // 폭을 다 썼을 때 그림마다 높이
    const fullHeights = () => copies.map((img, i) => img.getBoundingClientRect().width * images[i].naturalHeight / images[i].naturalWidth);
    const sum = list => list.reduce((a, b) => a + b, 0);
    // ponytail: 매우 긴 제목·비고도 잘라내지 않는다. 그림 자리 40mm 가 안 남을 때만 문서 전체를 줄인다.
    const least = Math.min(40 * MM, sum(fullHeights()));
    let zoom = 1;
    while (paper.getBoundingClientRect().height + least > PAGE_H && zoom > 0.01) {
        zoom = Math.max(0.01, zoom - 0.02); paper.style.zoom = zoom.toFixed(2);
    }
    inner.style.zoom = zoom < 1 ? zoom.toFixed(2) : '';
    // 한 장이거나, 줄이지 않고도 한 쪽에 다 들어가면 한 쪽. 여러 장이 넘치면 첫 장은 표 아래에 두고
    //   둘째 장부터 새 쪽에 한 장씩 크게 — 한 쪽에 몰면 A4 두 장이 70×99mm 가 되어 금액이 안 읽혔다(12-23).
    const heights = fullHeights(), total = sum(heights), box = paper.getBoundingClientRect();
    const available = PAGE_H - box.height, split = copies.length > 1 && total > available;
    const attach = copies[0]?.closest('.exp-doc-attach').getBoundingClientRect();
    copies.forEach((img, i) => {
        // 첫 쪽은 표가, 마지막 쪽은 명의·직인이 자리를 먹는다. 2 = 그림 테두리
        const taken = i === 0 ? attach.top - box.top : i === copies.length - 1 ? box.bottom - attach.bottom : 0;
        const width = Math.min(100, (split ? (PAGE_H - 2 - taken) / heights[i] : available / total) * 100).toFixed(3) + '%';
        const target = images[i];
        target.style.setProperty('width', width, 'important');
        target.style.setProperty('height', 'auto', 'important');
        target.style.setProperty('max-height', 'none', 'important');
        target.style.aspectRatio = `${target.naturalWidth} / ${target.naturalHeight}`;
        target.style.breakBefore = split && i ? 'page' : '';
    });
    root.dispatchEvent(new Event('refit'));   // 그림 크기가 바뀌었다 — 미리보기 틀이 높이를 다시 잡는다(안 잡으면 아래가 잘린다)
}
