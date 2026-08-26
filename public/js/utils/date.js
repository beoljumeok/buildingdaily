// Date / time helpers + fetchWithTimeout (AI network util co-located here).

// ★2026-08-26 실사용 장애(무한 로딩 3건: 오늘 적기 · 공문 AI 다듬기 · 분쟁 도우미)의 원인.
//   예전엔 응답 '헤더'가 오는 순간 clearTimeout 을 했다. 그런데 fetch 가 풀리는 시점은
//   헤더까지이고, 본문은 그 뒤에 온다 — 즉 res.json() 을 기다리는 동안엔 상한이 없었다.
//   Cloud Function 이 헤더만 보내고 멎으면(콜드스타트·업스트림 지연·프록시가 연결을 붙잡음)
//   호출부의 finally 가 영영 안 와서 '정리하는 중…'·오버레이가 안 걷힌다.
//
//   고침: 성공 경로에서 타이머를 끄지 않는다. 상한은 '헤더까지'가 아니라 '이 요청 전체'다.
//   본문을 이미 다 읽은 뒤에 abort() 가 불려도 아무 일도 안 일어난다(끝난 스트림이라 무해).
//   아직 흐르는 중이면 그때는 끊어 주는 게 맞다 — 그게 이 함수의 존재 이유다.
//   ★호출부는 받은 Response 를 곧바로 읽어야 한다. 상한 뒤로 미뤄 읽으면 끊긴다(현재 4곳 모두 즉시 읽음).
async function fetchWithTimeout(url, options, timeout = 30000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } catch (error) {
        clearTimeout(timeoutId);
        if (error.name === 'AbortError') {
            throw new Error('요청 시간이 초과되었습니다. 잠시 후 다시 시도해주세요.');
        }
        throw error;
    }
}

// 프라미스 하나에 상한을 씌운다. fetch 가 아닌 대기(예: Firebase getIdToken)를 막을 때 쓴다.
// getIdToken 은 토큰이 살아 있으면 즉시 돌아오지만, 만료돼 갱신이 필요하면 네트워크를 탄다 —
// 그 자리엔 상한이 없어서 AI 호출이 fetch 근처도 못 가고 멎을 수 있었다.
function withTimeout(promise, ms, label) {
    let t;
    return Promise.race([
        promise,
        new Promise((_, rej) => { t = setTimeout(() => rej(new Error(label || '요청 시간이 초과되었습니다.')), ms); }),
    ]).finally(() => clearTimeout(t));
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

export { fetchWithTimeout, withTimeout, getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, dateKo };
