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

function formatNumber(n) {
    return Number(n).toLocaleString('ko-KR');
}

export { fetchWithTimeout, getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber };
