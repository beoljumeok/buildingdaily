// Date / time helpers + fetchWithTimeout (AI network util co-located here).

async function fetchWithTimeout(url, options, timeout = 30000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);
    
    try {
        const response = await fetch(url, {
            ...options,
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        return response;
    } catch (error) {
        clearTimeout(timeoutId);
        if (error.name === 'AbortError') {
            throw new Error('요청 시간이 초과되었습니다. 잠시 후 다시 시도해주세요.');
        }
        throw error;
    }
}

function getKstDate() {
    const now = new Date();
    const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
    return new Date(utc + (9 * 3600000));
}

function formatDt(d) {
    const yy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
}

function getTodayStr() { return formatDt(getKstDate()); }
function getMonthStr() { return getTodayStr().substring(0, 7); }

// 화면용 날짜 — 앱 UI는 한 가지 표기만 쓴다(2026-08-22 합의).
//   올해면 '8월 22일', 지난해면 '2025년 12월 3일'. weekday:true 면 요일을 붙인다.
// ★인쇄·PDF 문서(공문·기안용지·지출품의서·표준 관리일지)에는 쓰지 말 것 —
//   그쪽은 서식이 정한 표기('2026. 08. 22.' 등)가 따로 있고 앱 UI 규칙과 별개다.
function dateKo(v, opts) {
    const a = String(v || '').split('-');
    if (a.length !== 3) return String(v || '');
    const y = Number(a[0]), m = Number(a[1]), d = Number(a[2]);
    if (!y || !m || !d) return String(v || '');
    const head = String(y) === getTodayStr().slice(0, 4) ? '' : y + '년 ';
    const wd = (opts && opts.weekday) ? ' (' + '일월화수목금토'[new Date(y, m - 1, d).getDay()] + ')' : '';
    return head + m + '월 ' + d + '일' + wd;
}

function formatNumber(n) {
    return Number(n).toLocaleString('ko-KR');
}

export { fetchWithTimeout, getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, dateKo };
