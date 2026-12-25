// 가짜 Firestore + 로그인 우회로 앱을 띄운다 — shot-proposal.mjs 와 audit-ui.mjs 가 공유한다.
// 원본은 shot-proposal.mjs 안에 있었다(2026-08-22 분리). 표시 데이터는 전부 예시이고
// ★실사용 현장(한빛프라자)의 민원·호실은 절대 넣지 않는다 — 제안서로 나간다.
export async function bootApp(page) {
    return page.evaluate(async () => {
        const store = await import('/js/store.js');
        const fb = await import('/js/api/firebase.js');
        // ★이 컴퓨터의 날짜로 센다. toISOString 은 UTC 라 새벽 0~9시엔 '오늘'이 어제가 돼 검사가 저절로 깨졌다(12-25)
        const noon = new Date().setHours(12, 0, 0, 0), iso = (n) => new Date(noon + n * 86400000).toLocaleDateString('sv-SE');
        const today = iso(0);
        const month = today.slice(0, 7);

        // ── 예시 데이터 (실사용 현장 데이터 아님) ──
        const WORKLOG_TODAY = {
            _id: 'wl-today', date: today,
            content: [
                '지하 저수조 수위·펌프 작동 확인, 이상 없음',
                '301호 누수 현장 확인 — 상층 배관 원인, 업체 의뢰',
                '지하 주차장 순찰 (오전·오후 2회)',
                '옥상 물탱크 청소 입회 — 하늘환경 2인',
                '복도등 2개 교체 (3층 동측)',
            ].join('\n'),
            inspection: [
                { facility: '승강기', status: '정상', note: '' },
                { facility: '기계설비', status: '이상', note: '지하 배수펌프 2호기 압력 저하 — 업체 점검 의뢰' },
            ],
            workPhotos: [], timestamp: Date.now(),
        };
        const COLS = {
            workLogs: [
                WORKLOG_TODAY,
                // meta = 줄별 { line, cat, loc, at } — today.js 가 저장할 때 남긴다.
                //   모아보기가 이걸로 줄 아래에 '시각 · 분류'를 붙인다.
                //   ★wl-2 는 일부러 meta 를 안 넣었다 — 옛 기록(뒤늦게 붙인 필드가 없는 문서)에서
                //     메타 줄이 조용히 생략되는지 화면으로 확인하려면 둘 다 필요하다.
                { _id: 'wl-1', date: iso(-1), content: '옥상 물탱크 청소 입회\n복도등 2개 교체 (3층 동측)', workPhotos: [],
                  meta: [{ line: '옥상 물탱크 청소 입회', cat: '점검', at: '10:20' },
                         { line: '복도등 2개 교체 (3층 동측)', cat: '시설·수리', at: '15:10' }] },
                { _id: 'wl-2', date: iso(-2), content: '502호 배수 지연 재점검 — 배관 세척 의뢰\n소방 수신반 표시등 확인', workPhotos: [] },
                { _id: 'wl-3', date: iso(-9), content: '502호 화장실 배수 지연 신고 접수\n지하 주차장 배수로 청소', workPhotos: [] },
                { _id: 'wl-4', date: iso(-38), content: '502호 배수 지연 재발 — 업체 점검\n승강기 정기점검 입회', workPhotos: [] },
            ],
            complaints: [
                { _id: 'c1', date: today, subjectMain: '301호', title: '천장 누수 신고 — 상층 배관 원인', content: '천장에서 물이 떨어진다는 신고. 상층 배관 원인으로 확인, 업체 의뢰.', status: '진행중' },
                { _id: 'c2', date: iso(-2), subjectMain: '502호', title: '화장실 배수 지연', content: '배수가 느리다는 반복 신고.', status: '진행중' },
                { _id: 'c3', date: iso(-5), subjectMain: '1층', title: '출입문 도어클로저 소음', content: '문 닫힐 때 소음. 조정 완료.', status: '완료' },
                { _id: 'c4', date: iso(-12), subjectMain: '지하1층', title: '주차 구획선 재도색 요청', content: '구획선이 지워져 주차가 어렵다는 의견.', status: '완료' },
                { _id: 'c5', date: iso(-40), subjectMain: '502호', title: '화장실 배수 지연', content: '같은 증상 재발.', status: '완료' },
            ],
            approvals: [
                { _id: 'a1', title: '옥상 방수 보수 공사 지출품의', date: today, status: '결재중', vpStatus: '승인', presStatus: '대기', timestamp: Date.now(), type: 'expense', rawData: { expTitle: '옥상 방수 보수 공사' } },
                { _id: 'a2', title: '소방시설 작동점검 실시 안내 공문', date: iso(-1), status: '결재중', vpStatus: '대기', presStatus: '대기', timestamp: Date.now() - 1e6 },
                { _id: 'a3', title: '승강기 정기검사 수검 협조 요청', date: iso(-4), status: '완료', vpStatus: '승인', presStatus: '승인', timestamp: Date.now() - 4e6 },
                { _id: 'a4', title: '복도등 LED 교체 지출품의', date: iso(-8), status: '완료', vpStatus: '승인', presStatus: '승인', timestamp: Date.now() - 8e6, type: 'expense', rawData: { expTitle: '복도등 LED 교체' } },
            ],
            events: [
                { _id: 'e1', date: iso(2), text: '관리단 정기회의' },
                { _id: 'e2', date: iso(9), text: '승강기 정기검사' },
                { _id: 'e3', date: iso(16), text: '저수조 청소' },
                { _id: 'e4', date: iso(24), text: '소방시설 작동점검' },
            ],
            legalCheckups: [
                { _id: 'k1', name: '승강기 정기검사', date: iso(9), done: false },
                { _id: 'k2', name: '소방시설 작동점검', date: iso(24), done: false },
                { _id: 'k3', name: '저수조 청소 및 수질검사', date: iso(16), done: false },
                { _id: 'k4', name: '전기설비 정기점검', date: iso(51), done: false },
            ],
            // ★작업명 필드는 name — dashboard.js가 `item.name || '보수 작업'`으로 읽는다.
            //   다른 이름으로 넣으면 전부 '보수 작업'으로만 나온다
            maintHistory: [
                { _id: 'm1', date: iso(-8), name: '복도등 LED 교체 (3층 동측)', company: '한빛전기', amount: 340000 },
                { _id: 'm2', date: iso(-22), name: '지하 배수펌프 2호기 임펠러 교체', company: '하늘설비', amount: 1250000 },
                { _id: 'm3', date: iso(-45), name: '옥상 우레탄 방수 부분 보수', company: '성일방수', amount: 2800000 },
                { _id: 'm4', date: iso(-70), name: '승강기 도어 롤러 교체', company: '한빛승강기', amount: 620000 },
            ],
            meetings: [
                { _id: 'g1', agendaTitle: '2026년 8월 정기 관리단 회의', title: '2026년 8월 정기 관리단 회의', date: iso(-6), meetDate: iso(-6), timestamp: Date.now() - 6e6, status: '공유됨', type: 'regular' },
                { _id: 'g2', agendaTitle: '2026년 7월 정기 관리단 회의', title: '2026년 7월 정기 관리단 회의', date: iso(-36), meetDate: iso(-36), timestamp: Date.now() - 36e6, status: '공유됨', type: 'regular' },
            ],
        };
        const DOCS = { stdlog: { excludedFacilities: [] } };

        const snapOf = (docs) => {
            const arr = docs.map((d, i) => ({
                id: d._id || ('d' + i), data: () => d, get: (k) => d[k], ref: { update: async () => {} },
            }));
            return { empty: !arr.length, size: arr.length, docs: arr, forEach: (cb) => arr.forEach(cb) };
        };
        const chain = (docs) => {
            const c = {
                where: () => c, orderBy: () => c, limit: () => c, startAt: () => c, endAt: () => c,
                get: async () => snapOf(docs),
                onSnapshot: (cb) => { try { cb(snapOf(docs)); } catch (e) { console.error('snap', e); } return () => {}; },
                doc: (id = 'new') => ({
                    id,   // 새 문서 번호 — 없으면 앱이 '저장 확인 못 함'으로 되돌린다
                    get: async () => { const d = DOCS[id] || docs.find((x) => x._id === id); return { exists: !!d, data: () => d || {} }; },   // 컬렉션 안 _id 도 찾는다(점검 증빙 창)
                    update: async () => {}, set: async () => {}, collection: () => chain([]),
                }),
                add: async () => ({ id: 'new' }),
            };
            return c;
        };
        fb.db.collection = (top) => (top === 'apartments'
            ? { doc: () => ({ collection: (name) => chain(COLS[name] || []),
                              get: async () => ({ exists: true, data: () => ({ name: '한빛프라자' }) }) }) }
            : chain([]));
        fb.setAptId('sample-site');

        // 화면 전환
        document.getElementById('loginScreen').style.display = 'none';
        document.getElementById('hqScreen').style.display = 'none';
        document.getElementById('mainDashboard').style.display = 'flex';
        store.state.currentUserRole = 'manager';
        document.querySelectorAll('.admin-only').forEach((t) => { t.style.display = ''; });
        const sub = document.getElementById('sbLogoSub'); if (sub) sub.textContent = '한빛프라자';
        const rt = document.getElementById('userRoleTitle'); if (rt) rt.textContent = '관리소장님';

        // auth.js 로그인 직후와 같은 초기화 (사본이 아니라 같은 함수들)
        const [cal, wl, ap, mt, cp, dash, td] = await Promise.all([
            import('/js/features/calendar.js'), import('/js/features/worklog.js'),
            import('/js/features/approvals.js'), import('/js/features/meetings.js'),
            import('/js/features/complaints.js'), import('/js/features/dashboard.js'),
            import('/js/features/today.js'),
        ]);
        const errs = [];
        const run = async (label, fn) => { try { await fn(); } catch (e) { errs.push(label + ': ' + e.message); } };
        await run('renderCalendar', () => cal.renderCalendar());
        await run('loadEvents', () => cal.loadEvents());
        await run('loadLogs', () => wl.loadLogs());
        await run('loadApprovals', () => ap.loadApprovals());
        await run('loadMeetings', () => mt.loadMeetings());
        await run('checkExistingLog', () => wl.checkExistingLog());
        await run('initComplaintTab', () => cp.initComplaintTab());
        await run('initDashboardListeners', () => dash.initDashboardListeners());
        await run('initTodayListeners', () => td.initTodayListeners());
        await run('refreshRepeatHints', () => wl.refreshRepeatHints());
        return errs;
    });
}

// ★bootApp 은 main.js 가 끝난 뒤에 태워야 한다. 11-02 실측: 차가운 첫 로드에서 main.js 가 늦거나
//   안 끝나 날짜칸이 비고 처리기가 안 걸린 채 화면을 쟀다. 표시는 main.js 가 맨 처음 하는 일
//   (글자 크기 버튼 활성)이고, 같은 모듈 평가 안에서 bindStaticEvents 까지 이어서 돈다.
export const mainJsReady = (page, timeout = 10000) =>
    page.waitForFunction(() => document.querySelector('.sb-fs-btn.active'), null, { timeout })
        .then(() => true, () => false);

// 탭 진입 훅이 비동기로 그리는 것까지 — 화면 변화가 400ms 멎을 때까지(최대 5초) 기다린다.
export const domQuiet = (page) => page.evaluate(() => new Promise((done) => {
    let t;
    const end = () => { ob.disconnect(); done(); };
    const ob = new MutationObserver(() => { clearTimeout(t); t = setTimeout(end, 400); });
    ob.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    t = setTimeout(end, 400);
    setTimeout(end, 5000);
}));

// '오늘 적기'는 대화 흐름이 있어야 화면이 산다 — 저장된 말풍선을 따로 심는다
