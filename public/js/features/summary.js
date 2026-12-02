// ============================================
// 본사 관제뷰가 읽는 현장 요약 캐시(apartments/{aptId}/summary/main)
//   소장 세션의 저장 시점마다 다시 계산해 문서 하나에 적어 둔다.
//   functions/hq.js의 hqSites가 현장마다 쿼리 3개를 던지던 것(현장 수 × 3 쿼리)을
//   요약 문서 1개 읽기로 줄이기 위한 캐시 — 이 파일이 쓰기, hqSites가 읽기 전담.
//
//   소장 세션은 일지·민원·점검을 갱신한다. 결재 집계는 서버의 refreshApprovalSummary가 맡는다.
// ============================================
import { aptCol } from '../api/firebase.js';
import { getTodayStr } from '../utils/date.js';
import { STALE_COMPLAINT_DAYS, LEGAL_DUE_SOON_DAYS, computeFacilityBadDays } from './hqJudge.js';

const WORKLOG_LOOKBACK = 45;    // 설비 이상 연속일수 계산에 필요한 최근 일지 문서 수

export async function refreshSiteSummary() {
    try {
        const today = getTodayStr();
        const todayMs = Date.parse(today);
        const dueThrough = new Date(todayMs + LEGAL_DUE_SOON_DAYS * 86400000).toISOString().slice(0, 10);
        const [allCompSnap, receivedSnap, logSnap, legalSnap] = await Promise.all([
            // ★`where('status','!=','완료')` 는 status 칸이 없는 옛 민원을 빼 버린다(Firestore 규칙). 앱은 그걸 미해결로 본다(QA 12-01 §5).
            //   ponytail: 민원 전체를 읽어 여기서 거른다 — 현장 민원이 수천 건이 되면 저장마다 읽기가 무거워진다. 그때는 옛 문서에 status 를 채워 넣고 쿼리로 되돌린다.
            aptCol('complaints').get(),
            aptCol('complaints').where('date', '==', today).get(),
            aptCol('workLogs').orderBy('date', 'desc').limit(WORKLOG_LOOKBACK).get(),
            // 완료 여부가 없는 옛 점검도 미완료다. 기한 범위를 읽고 완료만 제외한다.
            aptCol('legalCheckups').where('date', '<=', dueThrough).get(),
        ]);

        // ★본사에 내려보내는 건 '제목'뿐이다. 본문(content)·주체·연락처는 절대 넣지 않는다 —
        //   본사는 건수만 보고, 내용이 필요하면 현장을 열어야 한다는 게 지금 구조다(2026-08-22).
        //   제목도 40자로 자른다. 제목이 없으면 본문 첫 줄이 title 에 들어와 있을 수 있어(complaints.add)
        //   그 경우도 같은 상한이 걸린다.
        const TITLE_MAX = 40;
        let staleComplaints = 0;
        const todayComplaintTitles = [];
        receivedSnap.forEach(d => {
            const t = String(d.get('title') || '').trim().split('\n')[0].slice(0, TITLE_MAX);
            if (t && todayComplaintTitles.length < 3) todayComplaintTitles.push(t);
        });
        const compSnap = allCompSnap.docs.filter(d => d.get('status') !== '완료');
        compSnap.forEach(d => {
            const days = Math.round((todayMs - Date.parse(d.get('date'))) / 86400000);
            if (days >= STALE_COMPLAINT_DAYS) staleComplaints++;
        });

        const logs = logSnap.docs.map(d => ({ date: d.get('date') || '', content: d.get('content') || '', inspection: d.get('inspection') || [] }));
        // ★내용이 있는 문서만 '일지를 썼다'로 센다. workLogs 에는 설비 점검만 있거나
        //   사진만 붙은 빈 문서가 생길 수 있고(today.js), 그걸 최신 일지로 세면
        //   본사 관제뷰의 'N일째 기록 없음'이 그 날짜로 초기화돼 판정이 무력해진다.
        const written = logs.filter(l => (l.content || '').trim());
        const lastLogDate = written.length ? written[0].date : null;
        const todayLog = logs.find(l => l.date === today);
        const todayLogLines = todayLog ? todayLog.content.split('\n').filter(s => s.trim()).length : 0;
        const facilityBadDays = computeFacilityBadDays(logs, today);

        let legalDueSoon = 0, legalOverdue = 0;
        legalSnap.forEach(d => {
            const s = d.data();
            if (s.completed === true || !s.date) return;
            const diff = Math.round((Date.parse(s.date) - todayMs) / 86400000); // D-day, 미래가 양수
            if (diff < 0) legalOverdue++;
            else if (diff <= LEGAL_DUE_SOON_DAYS) legalDueSoon++;
        });

        await aptCol('summary').doc('main').set({
            openComplaints: compSnap.length,
            staleComplaints,
            todayComplaints: receivedSnap.size,
            todayComplaintTitles,
            lastLogDate,
            todayLogLines,
            facilityBadDays,
            legalDueSoon,
            legalOverdue,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
    } catch (e) {
        // 본사 관제뷰용 캐시일 뿐 — 갱신 실패가 소장의 저장 작업을 막으면 안 된다(§4.11 무중단 원칙).
        console.error('현장 요약 갱신 실패(화면 동작에는 영향 없음):', e);
    }
}
