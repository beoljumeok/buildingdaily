// ============================================
// 본사(HQ) 데모 데이터 — 프론트 전용. Firestore 안 건드림.
//   본사 데모 계정(orgId === 'demo-hq')으로 로그인하면 이 8곳이 뜬다.
//   ★날짜는 '오프셋'(오늘=0, 음수=며칠 전)으로 저장 → 언제 데모해도 "N일 전"이 안 늙는다.
//   콘텐츠는 2026-10-05 다시 쓴 8곳 일지·민원(아래 DEMO_BUILDINGS 주석). 지우려면 이 파일 삭제 + hq.js 데모분기 제거.
// ============================================
import { STALE_COMPLAINT_DAYS } from './hqJudge.js';

// DEMO_BUILDINGS 는 아래에서 워크플로 결과로 채운다. 구조:
//   { name, type:'상가', logGroups:[{dayOffset, items:[...]}], complaints:[{dayOffset, status, content}] }
// ★2026-10-05 다시 씀 — 현장마다 소장이 다른 사람이라 문체를 다르게 했다(시연에서 '한 사람이 쓴 샘플'로 보이지 않게).
//   윤정=베테랑 개조식 '~함' · 서일=보고체 '~하였습니다' · 대영=시각+이상무 · 성희=화살표 개조식 ·
//   백송=옛 공문체 '금일 ~하였음' · 신원=말하듯 구어체 · 아인=[분류] 태그 · 에스제이=약어·짧게.
//   이력은 영업일 오프셋 -37(8월 중순)까지. 배지 배치(10-06 기준): 위험 2(서일 미종결 12일 · 신원 5일째 무기록) · 주의 2 · 정상 4.
const L = (dayOffset, ...items) => ({ dayOffset, items });
const C = (dayOffset, status, content) => ({ dayOffset, status, content });
export const DEMO_BUILDINGS = [
    { name: '예시빌딩', type: '근린상가',
      logGroups: [
        L(0, '오전 순찰, 1층 고깃집 앞 우수관 배수 정상 확인함', '지하 그리스트랩 수위 점검, 청소 주기 도래로 업체 일정 잡음', '2층 분식집 배기덕트 필터 오염 확인, 세척 안내함'),
        L(-2, '옥상 환기팬 2호기 벨트 장력 조정함', '3층 공용화장실 소변기 센서 1개 교체함'),
        L(-3, '정화조 만수위 경보 확인, 분뇨수거 차량 오후 입차함', '주차장 진입로 배수구 덮개 들뜸 부위 고정함', 'CCTV 4번 채널 화면 끊김, 녹화기 재부팅 후 정상화함'),
        L(-6, '연휴 전 상가 전체 순찰, 가스밸브·소등 상태 확인함', '음식점 4곳 연휴 휴무 일정 취합, 게시판 게시함'),
        L(-9, '1층 고깃집 후드 덕트 점검 입회, 덕트 청소 견적 받음', '상가 앞 하수구 악취, 배수트랩 봉수 보충함', '승강기 정기점검 입회, 도어 개폐속도 조정함'),
        L(-12, '지하 그리스트랩 청소 입회, 슬러지 3통 반출함', '옥상 방수층 크랙 2곳 우레탄 보수함'),
        L(-15, '소화기 압력게이지 전수 점검함, 교체 대상 2대', '지하 저수조 수위센서 오동작 조정함', '주차장 LED 등기구 3개 교체함'),
        L(-19, '태풍 대비 옥상 적치물 결박, 외부 간판 고정 상태 점검함', '지하 출입구 차수판 설치함'),
        L(-20, '태풍 통과 후 순찰, 침수 피해 없음 확인함', '1층 카페 화장실 배관 누수 확인, 배관공 호출함'),
        L(-24, '9월 관리비 고지서 배부함', '2층 분식집 배기덕트 그리스필터 청소 안내함'),
        L(-29, '소방 작동점검 입회, 지적사항 감지기 2개', '공용화장실 소변기 센서 2개 교체함'),
        L(-33, '연휴 전 순찰, 소등·잠금 확인함', '음식점 휴무 일정 게시함'),
        L(-36, '폭염으로 옥상 냉각탑 수위 점검, 보충수 밸브 조정함', '1층 고깃집 앞 우수관 기름때 고압세척 발주함'),
      ],
      complaints: [
        C(-2, '처리중', '302호 사무실 1층 고깃집 환기구 유증기 유입 민원-후드 배기방향 조정 및 필터 교체 요청함'),
        C(-10, '완료', '지하주차장 외부차량 장기주차로 카페 고객 주차 불가 항의-정기권 등록차량 정비 완료'),
        C(-21, '완료', '2층 분식집 배기 냄새 3층 학원 유입-덕트 필터 교체 후 해소'),
        C(-38, '완료', '1층 카페 화장실 누수로 매장 바닥 젖음-배관 교체 완료'),
        C(-52, '완료', '상가 앞 하수구 악취-배수트랩 봉수 보충 후 해소'),
      ] },
    { name: '예시빌딩', type: '오피스',
      logGroups: [
        L(0, '오전 8시 30분 전 층 순찰을 실시하였으며 특이사항은 없었습니다.', '4층 복도 천장 누수 흔적이 다시 보여 배관 업체에 재점검을 요청하였습니다.'),
        L(-1, '옥상 배수구 낙엽과 토사를 제거하고 우수관이 막히지 않았는지 확인하였습니다.', '5층 사무실 출입카드 2매를 추가 발급하였습니다.'),
        L(-2, '402호 학원 천장 누수 건으로 상부 502호 입회하에 배관을 점검하였으나 원인을 찾지 못하였습니다.', '누수 탐지 업체 방문을 10월 7일로 잡았습니다.'),
        L(-4, '승강기 정기점검에 입회하였으며 1호기 도어 센서 감도를 조정하였습니다.', '1층 공용화장실 대변기 급수관 누수로 밸브를 잠그고 설비 업체를 불렀습니다.'),
        L(-7, '옥상 방수층 들뜬 부분 3곳을 실리콘으로 임시 보수하였습니다.'),
        L(-10, '9월 관리비 부과 자료를 마감하였습니다.', '지하 주차장 형광등 4개를 LED로 교체하였습니다.'),
        L(-14, '소방 수신반 점검 결과 이상이 없었습니다.', '관리단 회의 자료로 8월 지출 내역을 정리하였습니다.'),
        L(-17, '4층 복도 천장에서 누수 흔적을 처음 확인하여 사진으로 기록해 두었습니다.'),
        L(-20, '태풍 통과 후 외벽과 간판을 점검하였으며 피해는 없었습니다.'),
        L(-25, '저수조 청소에 입회하였고 급수를 재개한 뒤 수질을 육안으로 확인하였습니다.'),
        L(-30, '소방시설 작동점검에 입회하였습니다. 지적사항은 유도등 배터리 1건입니다.'),
        L(-35, '폭염으로 냉방 민원이 늘어 각 층 실내기 필터 청소 일정을 공지하였습니다.'),
      ],
      complaints: [
        C(-2, '처리중', '402호 학원 천장 누수-상부 502호 배관 점검 요청함, 누수 탐지 업체 10/7 방문 예정'),
        C(-12, '처리중', '4층 복도 천장 누수 흔적 재발-배관 업체 재점검 요청, 원인 미확인'),
        C(-5, '완료', '5층 사무실입니다. 승강기가 하루에 두 번이나 멈춰서 손님이 갇힐 뻔했어요. 점검 좀 해주세요.-정기점검 때 도어 센서 조정, 이후 정지 없음'),
        C(-26, '완료', '1층 공용화장실 대변기 물이 계속 흐름-급수 밸브 교체 완료'),
        C(-44, '완료', '지하 주차장 조명이 어두워 주차 불편-LED 교체 완료'),
      ] },
    { name: '예시빌딩', type: '메디컬빌딩',
      logGroups: [
        L(0, '08:40 전 층 순찰 이상무', '09:20 3층 치과 급수 수압 확인, 부스터펌프 압력 정상', '10:30 지하 주차장 환자 우선구획 표지 재부착'),
        L(-1, '08:45 순찰 이상무', '13:10 5층 이비인후과 실외기 방진고무 상태 확인', '16:00 의료폐기물 보관함 주변 청소'),
        L(-2, '08:40 순찰 이상무', '11:00 승강기 1호기 정기점검 입회, 특이사항 없음'),
        L(-3, '08:50 순찰 이상무', '14:30 4층 한의원 침구실 환기팬 소음, 베어링 급유'),
        L(-5, '08:40 순찰 이상무', '10:00 정화조 정기청소 입회, 악취 저감 확인'),
        L(-8, '08:45 순찰 이상무', '15:20 2층 약국 앞 바닥 미끄럼 방지 테이프 교체'),
        L(-11, '08:40 순찰 이상무', '09:30 3층 치과 오후 수압 저하 접수, 부스터펌프 압력 세팅 점검 의뢰'),
        L(-12, '14:00 부스터펌프 압력 세팅 조정 완료, 3층 치과 수압 정상 확인'),
        L(-16, '08:40 순찰 이상무', '11:30 5층 이비인후과 실외기 소음 진료실 유입 확인, 방진가대 견적 요청'),
        L(-21, '09:00 태풍 대비 옥상 실외기 고정 상태 점검', '16:30 지하 출입구 차수판 설치'),
        L(-27, '10:00 방진가대 설치 공사 입회, 소음 감소 확인'),
        L(-31, '08:40 순찰 이상무', '13:00 소방 작동점검 입회, 지적사항 없음'),
        L(-36, '08:40 순찰 이상무', '10:20 폭염 대비 옥상 냉각탑 수위 점검'),
      ],
      complaints: [
        C(-11, '완료', '303호 치과 오후 수압 저하-부스터펌프 압력 세팅 조정 후 정상'),
        C(-16, '완료', '505호 이비인후과 실외기 소음 진료실 유입-방진가대 설치 완료'),
        C(-33, '완료', '2층 약국 앞 바닥 미끄러움-미끄럼 방지 테이프 부착'),
        C(-47, '완료', '지하주차장 환자 우선구획에 일반차량 주차-안내 표지 추가 설치'),
      ] },
    { name: '예시빌딩', type: '학원상가',
      logGroups: [
        L(0, '하교 시간대 승강기 혼잡 → 2호기 도어 타임 재조정 완료', '3층 영어학원 앞 복도 형광등 3개 교체 완료'),
        L(-1, '승강기 정기점검 입회 → 1호기 도어 센서 감도 조정', '1층 로비 학생 대기벤치 볼트 재체결'),
        L(-2, '학원 전단지 무단 부착 제거 → 게시판 사용 안내문 부착'),
        L(-3, '4층 수학학원 냉방 약함 → 실내기 필터 청소 완료'),
        L(-6, '연휴 전 순찰 → 학원 휴원 일정 취합 게시'),
        L(-9, '5층 태권도장 층간소음 민원 → 수업시간 조정 협의 예정'),
        L(-12, '저수조 청소 입회 → 급수 재개, 수질 이상 없음'),
        L(-15, '소화기 점검 완료 → 3층 소화기 1대 교체 요청'),
        L(-20, '태풍 대비 옥상 적치물 결박 완료', '1층 출입문 도어클로저 속도 조정'),
        L(-26, '2학기 개강 대비 학원 출입 동선 안내 표지 부착'),
        L(-31, '소방 작동점검 입회 → 유도등 1개 교체 예정'),
        L(-35, '폭염 대비 학원 냉방 사용시간 안내문 게시'),
      ],
      complaints: [
        C(-3, '처리중', '저희 영어학원인데요, 4시 넘어가면 엘리베이터가 학생들로 꽉 차서 학부모 상담 오신 분들이 몇 대씩 그냥 보내요. 시간대별로 정리 좀 부탁드려요.'),
        C(-9, '완료', '501호 피아노학원 인접 태권도장 층간소음-수업시간 조정 협의 완료'),
        C(-24, '완료', '엘리베이터 안 학원 전단지 무단 부착-제거 및 게시판 사용 안내'),
        C(-40, '완료', '4층 수학학원 냉방 약함-실내기 필터 청소 후 정상'),
      ] },
    { name: '예시빌딩', type: '오피스텔',
      logGroups: [
        L(0, '금일 지하주차장 B2 순환팬 소음 점검, 베어링 급유하였음', '4층 공용복도 냉방 24도 재설정, 401·403호 요청 반영하였음'),
        L(-1, '2호기 승강기 정기점검 입회, 도어 개폐속도 조정하였음', '청소용역 작업시간 오전으로 조정, 7층 야간정숙 민원 반영하였음'),
        L(-2, '옥상 출입문 잠금장치 교체하였음', '익일 저수조 수위센서 점검 예정'),
        L(-3, '저수조 수위센서 점검 완료, 이상 없음 확인하였음'),
        L(-5, '연휴 이후 우편함 적체 정리, 반송 대상 분류하였음'),
        L(-6, '연휴 대비 공용부 순찰, 소등·잠금 이상 없음'),
        L(-9, '806호 오후 냉방 저하 민원 접수, 냉수밸브 개도 조정 요망'),
        L(-10, '806호 냉수밸브 개도 조정 후 정상 확인하였음'),
        L(-14, '606호 세무사무소 야간 계단실 기계소음 민원, 배기팬 베어링 점검하였음'),
        L(-15, '배기팬 베어링 교체 완료, 소음 해소 확인하였음'),
        L(-22, '태풍 대비 외부 간판·옥상 시설물 고정 상태 점검하였음'),
        L(-28, '관리단 회의 참석, 하반기 수선계획 보고하였음'),
        L(-34, '소방 작동점검 입회, 지적사항 없음'),
      ],
      complaints: [
        C(-10, '완료', '806호 오후 냉방 저하-냉수밸브 개도 조정 후 정상 확인'),
        C(-16, '완료', '606호 세무사무소 야간 계단실 기계소음-배기팬 베어링 교체 완료'),
        C(-30, '완료', '7층 야간 청소 소음-청소 시간 오전으로 변경'),
      ] },
    { name: '신원스타상가', type: '근린상가',
      logGroups: [
        L(-2, '편의점 냉장고 차단기 또 내려갔어요.. 전기업체 불러서 전용 회로 분리하기로 했어요', '휴대폰매장 새 간판 다는 거 입회했고 위치랑 크기 확인했어요'),
        L(-3, '편의점 앞 입간판이 통행을 막아서 치워 달라고 말씀드렸어요', '3층 사무실 화장실 세면대 막힌 거 뚫었어요'),
        L(-4, '미용실 앞 복도에 담배꽁초가 많아서 청소 주기 늘렸어요'),
        L(-6, '연휴 전에 상가 한 바퀴 돌았는데 별일 없었어요', '가게들 연휴 영업시간 받아서 게시판에 붙였어요'),
        L(-9, '2층 노래방 방음문 고장났다고 해서 업체 연결해 드렸어요'),
        L(-12, '저수조 청소하는 날이라 오전에 단수 안내했어요, 오후 2시에 물 다시 나왔어요'),
        L(-16, '주차장 정산기 카드 인식이 잘 안 돼서 업체에 수리 요청했어요'),
        L(-17, '정산기 리더기 교체됐어요, 지금은 잘 돼요'),
        L(-20, '태풍 온다고 해서 간판들 고정 상태 다 봤어요', '지하 출입구 차수판 세워 놨어요'),
        L(-27, '관리비 고지서 각 매장에 돌렸어요'),
        L(-31, '소방 점검 왔다 갔어요, 지적은 유도등 하나'),
        L(-36, '너무 더워서 옥상 냉각탑 물 보충했어요'),
      ],
      complaints: [
        C(-5, '처리중', '냉장고 많이 돌리는 시간만 되면 매장 차단기가 자꾸 내려가서 아이스크림이랑 음료 다 녹을까 봐 불안해요. 전기 좀 봐주세요.'),
        C(-11, '완료', '미용실 앞 복도 담배꽁초·쓰레기 적치-청소 주기 주 3회로 조정 완료'),
        C(-19, '완료', '주차장 정산기 카드 인식 불량-리더기 교체 완료'),
        C(-30, '완료', '2층 노래방 방음문 고장으로 소음 새어 나옴-수리 업체 연결, 수리 완료'),
      ] },
    { name: '아인스퀘어', type: '지식산업센터',
      logGroups: [
        L(0, '[승강기] 정기점검 입회 – 1호기 도어 개폐 시운전 이상 없음', '[소방] 지하주차장 스프링클러 헤드 육안점검 – 누수 없음'),
        L(-1, '[전기] 수배전반 정기점검 입회 – 계측값 정상', '[기계] 지하 물탱크 청소 후 급수 재개 – 수질 육안 확인'),
        L(-2, '[하자] 302호 냉방 풍량 부족 – 시운전 미조정분 확인, 시공사 하자 접수'),
        L(-3, '[하자] 시공사 방문, 302호 풍량 재설정 – 정상'),
        L(-5, '[주차] 입주사 정기권 차량 12대 등록', '[청소] 1층 로비 바닥 코팅 작업'),
        L(-6, '[순찰] 연휴 전 전 층 소등·잠금 확인'),
        L(-9, '[하자] 5층 화장실 타일 들뜸 – 시공사 하자보수 요청'),
        L(-12, '[하자] 5층 타일 보수 완료 확인'),
        L(-15, '[입주] 7층 신규 입주사 출입카드 15매 발급', '[입주] 엘리베이터 이사 보양재 설치·철거'),
        L(-20, '[방재] 태풍 대비 옥상·외벽 점검 – 이상 없음'),
        L(-25, '[소방] 소방시설 작동점검 입회 – 지적사항 없음'),
        L(-30, '[하자] 하자보수 대장 정리 – 미결 3건 시공사 통보'),
        L(-36, '[기계] 냉동기 냉수 온도 설정 조정 – 폭염 대응'),
      ],
      complaints: [
        C(-13, '완료', '302호 냉방 풍량 부족-신축 시운전 미조정분 확인하여 풍량 재설정 완료'),
        C(-24, '완료', '5층 화장실 바닥 타일 들뜸-시공사 하자보수 완료'),
        C(-41, '완료', '7층 입주사 이사 중 엘리베이터 대기 길어짐-이사 시간대 분산 안내'),
      ] },
    { name: '예시빌딩', type: '오피스',
      logGroups: [
        L(0, 'B1 형광등 3개 교체', '2호기 E/V 정기점검 입회, 도어 조정'),
        L(-1, '공용 화장실 세면대 하부 배관 누수 조치', '4층 복도 감지기 오작동, 리셋 후 정상'),
        L(-2, '옥상 배수구 청소'),
        L(-3, '1층 국밥집 앞 흡연 민원, 금연 안내문 부착'),
        L(-5, '저수조 점검 이상무', 'FCU 필터 청소 3개 층'),
        L(-6, '연휴 전 순찰, 소등·잠금 OK'),
        L(-9, 'ACB 점검 입회, 이상무'),
        L(-12, '2층 사무실 출입카드 2매 발급'),
        L(-16, 'B1 집수정 펌프 자동운전 확인'),
        L(-20, '태풍 대비 옥상·간판 점검, 이상무'),
        L(-26, '소방 작동점검 입회, 지적 1건(유도등)'),
        L(-27, '유도등 배터리 교체'),
        L(-35, '냉각탑 보충수 밸브 조정'),
      ],
      complaints: [
        C(-9, '완료', '101호 국밥집 앞 흡연 및 꽁초 투기-금연 안내문 부착 및 재떨이 설치 완료'),
        C(-17, '완료', '4층 복도 화장실 악취-배수트랩 봉수 보충 및 환기팬 가동시간 연장 완료'),
        C(-35, '완료', '2층 사무실 출입카드 인식 불량-리더기 리셋 후 정상'),
      ] },
];

// ── 오프셋 → 실제 날짜(브라우저 오늘 기준) 변환 유틸 ──
// ★KST 날짜로 센다 — toISOString() 은 UTC 라 한국 오전 9시 전엔 '어제'가 오늘이 됐다(아침 리허설에서 배지가 틀어짐).
export function todayISO() { return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); }
function isoFromOffset(offset) { return addDays(todayISO(), offset); } // offset은 음수(과거)

// ── 업무일지는 평일에만 쓴다 ─────────────────────────────────
// 관리사무소 일지는 거의 평일에만 쌓인다.
// 그런데 dayOffset은 '오늘로부터 N일 전'이라 언제 시연하느냐에 따라 주말에 걸린다 —
// 오프셋을 손으로 골라 두는 방식으로는 다음 주에 또 어긋난다. 그래서 렌더할 때 옮긴다.
// ★휴일에 걸리면 **직전 평일로 당긴다**(더 과거로). 휴일에 쓴 기록일 수는 없으니
//   실제로 쓸 수 있었던 마지막 날로 보내는 것이 자연스럽다.
// ★날짜가 겹치지 않게 최근 묶음부터 자리를 잡는다 — 안 그러면 같은 날짜 일지가 두 개 뜬다.
// 민원은 옮기지 않는다 — 접수는 주말에도 일어난다(전화·문자). 옮기는 건 '작성'하는 기록뿐이다.
const KR_HOLIDAYS = new Set([
    // 양력 고정 공휴일. ★음력(설·추석·부처님오신날)은 해마다 바뀌어 여기 없다 —
    //   시연 기간이 그 연휴에 걸리면 그 날짜를 직접 넣을 것.
    '2026-01-01', '2026-03-01', '2026-03-02', '2026-05-05', '2026-06-06',
    '2026-08-15', '2026-10-03', '2026-10-09', '2026-12-25',
    '2026-08-17', '2026-10-05',                 // 대체공휴일(광복절·개천절이 토요일)
    '2026-09-24', '2026-09-25', '2026-09-26',   // 추석 연휴
    '2027-01-01', '2027-03-01', '2027-05-05', '2027-06-06',
    '2027-08-15', '2027-10-03', '2027-10-09', '2027-12-25',
]);
// ★날짜 계산은 전부 UTC로 한다. 'T00:00:00'(로컬 자정)으로 만든 뒤 toISOString()으로
//   자르면 KST에서는 UTC 기준 전날이 되어 **한 칸 갈 때마다 하루씩 더 밀린다**.
//   실제로 그 버그로 5영업일 전이 14일 전으로 찍혔다(2026-08-18). 반드시 Z와 UTC 메서드로.
function isWorkday(iso) {
    const w = new Date(iso + 'T00:00:00Z').getUTCDay();
    return w !== 0 && w !== 6 && !KR_HOLIDAYS.has(iso);
}
function addDays(iso, n) {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}
// 오프셋 목록 → {오프셋: 평일 ISO}
// ★오프셋은 '달력 며칠 전'이 아니라 **영업일로 몇 번째 전**이다(0=가장 최근 영업일).
//   달력으로 잡고 휴일이면 뒤로 미는 방식은 주말을 넘을 때마다 공백이 부풀었다 —
//   9일 전으로 설계한 현장이 화면에 11일째로 뜬다. 영업일로 세면 그 일이 없다.
//   화면의 "N일째 기록 없음"은 그 영업일부터 오늘까지 달력 일수라, 주말이 끼면
//   자연스럽게 2~3일이 된다(금요일에 쓰고 월요일에 보면 3일째). 그게 실제 모습이다.
function workdayDates(offsets) {
    const need = Math.max(...offsets.map((o) => -o)) + 1;
    const days = [];
    for (let iso = todayISO(); days.length < need; iso = addDays(iso, -1)) {
        if (isWorkday(iso)) days.push(iso);          // days[0] = 가장 최근 영업일
    }
    return new Map(offsets.map((o) => [o, days[-o]]));
}
// 데모 건물에 사진 라벨을 결정적으로 흩뿌린다(진짜처럼) — 인덱스 기반이라 새로고침해도 동일
const photoFor = (seed) => (seed % 3 === 0) ? `사진 ${1 + (seed % 3)}장` : '';

// 목록(hqSites 형태)으로 변환 — daysSince/summary 계산에 필요한 필드를 만든다
export function demoSites() {
    const today = todayISO();
    return DEMO_BUILDINGS.map((b, bi) => {
        const offsets = b.logGroups.map(g => g.dayOffset);
        const lastOffset = Math.max(...offsets); // 0에 가까울수록 최근
        // 일지 날짜는 평일로 옮겨진다 — 'N일째 기록 없음'도 그 옮겨진 날 기준이어야 맞다
        const lastLogDate = workdayDates(offsets).get(lastOffset);
        const todayGroup = b.logGroups.find(g => g.dayOffset === 0 && lastLogDate === today);
        return {
            aptId: `demo-${bi}`,
            name: b.name,
            type: b.type || '상가',
            hasSummary: true,
            summaryUpdatedAt: new Date(Date.now()).toISOString(),
            approvalPending: bi === 0 || bi === 3 ? 1 : 0,
            approvalMaxWaitDays: bi === 0 || bi === 3 ? 4 : 0,
            openComplaints: b.complaints.filter(c => c.status !== '완료').length,
            // 실서버 summary 와 같은 기준(hqJudge STALE_COMPLAINT_DAYS) — 없으면 데모에선 '위험'이 무기록으로만 났다
            staleComplaints: b.complaints.filter(c => c.status !== '완료' && -c.dayOffset >= STALE_COMPLAINT_DAYS).length,
            lastLogDate,
            todayLogLines: todayGroup ? todayGroup.items.length : 0,
            todayComplaints: b.complaints.filter(c => c.dayOffset === 0).length,
        };
    });
}

// 상세(hqSiteData 형태) — aptId로 찾아 날짜 붙여 반환
export function demoSiteData(aptId) {
    const bi = Number(String(aptId).replace('demo-', ''));
    const b = DEMO_BUILDINGS[bi];
    if (!b) return { logGroups: [], complaints: [] };
    const fmt = (iso) => { const [, m, d] = iso.split('-').map(Number); return `${m}월 ${d}일`; };
    const dates = workdayDates(b.logGroups.map(g => g.dayOffset));
    const logGroups = b.logGroups
        .slice().sort((a, z) => z.dayOffset - a.dayOffset) // 최근 날짜부터
        .map((g, gi) => ({
            date: fmt(dates.get(g.dayOffset)),
            items: g.items,
            photoLabel: photoFor(bi + gi + 1),
        }));
    // Keep logGroups for the original demo date checks; HQ consumes the API-shaped records.
    const logs = b.logGroups.slice().sort((a, z) => z.dayOffset - a.dayOffset).map((g, i) => ({
        id: `log-${bi}-${i}`, date: dates.get(g.dayOffset), content: g.items.join('\n'),
        photoCount: photoFor(bi + i + 1) ? 1 : 0, inspection: [],
    }));
    const complaintRecords = b.complaints.slice().sort((a, z) => z.dayOffset - a.dayOffset).map((c, i) => ({
        id: `complaint-${bi}-${i}`, date: isoFromOffset(c.dayOffset), title: c.content.split('\n')[0],
        content: c.content, status: c.status, memo: '', photoCount: photoFor(bi + i) ? 1 : 0,
    }));
    const pending = bi === 0 || bi === 3;
    const approvals = [{ id: `approval-${bi}`, date: isoFromOffset(-4), title: '공용부 조명 교체 업체 선정',
        kind: 'official', status: pending ? '대기' : '승인', vpStatus: '승인', presStatus: pending ? '대기' : '승인',
        hasBody: true, body: { title: '공용부 조명 교체 업체 선정', purpose: '노후 등기구를 교체하고자 아래와 같이 업체 선정을 품의합니다.',
            drafter: '관리소장', number: '시연-2026-10', draftDate: isoFromOffset(-4), executeDate: isoFromOffset(2), retention: '5년', attachment: '견적 비교 자료 2건 (데모 · 실제 파일 미포함)', photoCount: 2,
            items: [{ label: '대상', value: '지하 주차장 LED 등기구 12개' }, { label: '금액', value: '1320000', vatSeparate: false }],
            table: [{ name: '시연 전기업체', amount: '1,320,000원', note: 'VAT 포함', highlight: true }] } }];
    // 2-30 — 지출품의 금액·승인 후 수정·첨부 / 공고문(관리단 회장 명의). 첫 현장에만 둔다(대기 결재 수는 요약과 같게 — 둘 다 승인).
    if (bi === 0) approvals.push(
        { id: 'approval-0-exp', date: isoFromOffset(-6), title: '[지출품의] 옥상 배수구 정비', kind: 'expense', status: '승인', vpStatus: '승인', presStatus: '승인',
            editedAfterApproval: true, lastEditedAt: new Date(Date.now() - 2 * 86400000).toISOString(), editCount: 1, fileCount: 2,
            hasBody: true, body: { title: '옥상 배수구 정비', note: '견적 2곳을 비교해 낮은 쪽으로 진행합니다.', expDate: isoFromOffset(-6), amount: 1980000, photoCount: 2 } },
        { id: 'approval-0-notice', date: isoFromOffset(-1), title: '[공고] 관리단 정기집회 소집 공고', kind: 'notice', status: '승인', vpStatus: '승인', presStatus: '승인',
            fileCount: 0, hasBody: true, body: { title: '관리단 정기집회 소집 공고', skeleton: 'meeting', date: isoFromOffset(21), start: '19:00', end: '', place: '3층 회의실',
                what: '관리규약에 따라 정기집회를 소집합니다.', agenda: ['2027년도 관리비 예산 승인의 건', '관리위원 선출의 건'], asks: ['참석이 어려우면 위임장을 관리사무소에 내 주세요'],
                signer: '관리단 회장', postDate: isoFromOffset(-1), target: '', contact: '' } });
    return { logGroups, logs, complaints: complaintRecords, approvals, paging: {} };
}

export const DEMO_ORG = { id: 'demo-hq', name: '위탁관리 본사' };

// ── 공지·업무지시 · 회사 기준 · 교육·자격 기한 (2026-11-19) ──────────────
// 데모 본사는 백엔드를 부르지 않는다(auth.js · 시연 안정성). 서버 hqMessages 의 '본사 쪽' 응답을 메모리로 흉내 낸다 —
//   모양은 functions/messages.js dto 와 같다(summary 면 body·files·replies 를 뺀다). 현장 이름은 위 예시 8현장 그대로.
// ponytail: 새로고침하면 처음 예시로 돌아간다(저장 안 함). 현장 쪽(read·reply)·첨부 열기·연결 기록은 없다.
let demoBox = null;
const demoAt = (days, hour = 9) => { const t = new Date(Date.now() + days * 864e5); t.setHours(hour, 0, 0, 0); return t.toISOString(); };
function seedDemoBox(dutyMessageId) {
    const sites = demoSites(), names = Object.fromEntries(sites.map(s => [s.aptId, s.name])), ids = sites.map(s => s.aptId);
    const reply = (aptId, status, text, days) => ({ id: `r-${aptId}-${days}`, aptId, status, text, at: demoAt(days, 15), link: null, files: [] });
    const msg = (id, kind, title, body, days, rs = {}, replies = [], extra = {}) => ({
        id, orgId: DEMO_ORG.id, title, body, kind, due: '', preview: true, createdAt: demoAt(days), files: [], recipientNames: names, replies, ...extra,
        receipts: Object.fromEntries(ids.map(a => [a, { readAt: null, status: 'pending', checkedAt: null, ...rs[a] }])) });
    const read = (days) => ({ readAt: demoAt(days, 11) });
    const fireDue = isoFromOffset(20);
    const msgs = [
        msg('demo-task-fire', 'task', '12월 소방시설 자체점검 결과 제출', '- 대상: 전 현장\n- 내용: 12월 소방시설 자체점검 실시 후 결과 회신\n- 지적 사항은 조치 계획 함께 기재', -4,
            { 'demo-0': { ...read(-4), status: 'done', checkedAt: demoAt(-1, 10) }, 'demo-1': { ...read(-3), status: 'done' }, 'demo-2': { ...read(-3), status: 'progress' }, 'demo-3': read(-2), 'demo-4': read(-2) },
            [reply('demo-0', 'done', '자체점검 완료. 지적 사항 없음', -2), reply('demo-1', 'done', '점검 완료. 3층 감지기 1개 교체함', -1), reply('demo-2', 'progress', '점검 업체 목요일 방문 예정', -1)],
            { due: isoFromOffset(5), urgent: true }),   // 긴급(12-06) 예시
        // 완료 시 제출(12-03) — 사진·업무일지. demo-0 은 둘 다 냈고, demo-4 는 사진만 내서 '제출 부족'
        msg('demo-task-pipe', 'task', '동절기 배관 동파 예방 점검', '- 옥상·지하 노출 배관 보온재 상태 확인\n- 결과 회신(사진 있으면 첨부)', -9,
            { 'demo-4': { ...read(-8), status: 'done', evidence: { photo: 2, log: 0, approval: 0 } }, 'demo-5': { ...read(-7), status: 'progress' }, 'demo-0': { ...read(-8), status: 'done', evidence: { photo: 3, log: 1, approval: 0 } }, 'demo-1': read(-8), 'demo-6': read(-6) },
            [{ ...reply('demo-4', 'done', '보온재 교체 2곳 완료', -5), files: [{ name: '보온재-1.jpg', mime: 'image/jpeg', size: 210000 }, { name: '보온재-2.jpg', mime: 'image/jpeg', size: 190000 }] },
                reply('demo-5', 'progress', '지하 배관 보온재 견적 받는 중', -4),
                { ...reply('demo-0', 'done', '옥상 배관 보온재 이상 없음', -3), links: [{ collection: 'workLogs', id: 'demo-log', line: 0, text: '옥상 노출 배관 보온재 확인, 찢어진 곳 테이프 보수', date: isoFromOffset(-3), photos: 3 }] }],
            { due: isoFromOffset(-2), require: ['photo', 'log'] }),
        msg('demo-notice-edu', 'notice', '12월 본사 정기 교육 안내', '- 일시: 12월 둘째 주 화요일 14시\n- 장소: 본사 3층 교육장\n- 대상: 현장 소장 전원', -3,
            Object.fromEntries(ids.slice(0, 6).map((a, i) => [a, read(-3 + (i % 2))]))),
        msg('demo-std-log-1', 'standard', '현장 업무일지 작성 기준', '- 하루 한 번 이상 작성\n- 설비 점검은 승강기·소방·기계·전기로 나눠 적기', -40,
            Object.fromEntries(ids.map(a => [a, read(-39)])), [], { key: 'demo-std-log' }),
        msg('demo-std-log-2', 'standard', '현장 업무일지 작성 기준', '- 하루 한 번 이상 작성\n- 설비 점검은 승강기·소방·기계·전기로 나눠 적기\n- 보수 작업은 사진 1장 이상 첨부', -6,
            Object.fromEntries(ids.slice(0, 5).map(a => [a, read(-5)])), [reply('demo-2', 'comment', '사진은 작업 전·후 두 장이면 될까요?', -4)], { key: 'demo-std-log' }),
        msg('demo-std-cmp', 'standard', '민원 처리 절차', '- 접수 당일 기록\n- 3일 안에 1차 회신\n- 처리 완료 후 결과 기록', -20,
            Object.fromEntries(ids.slice(0, 6).map(a => [a, read(-19)])), [], { key: 'demo-std-cmp' }),
        msg(dutyMessageId('demo-duty-fire', fireDue), 'task', '소방안전관리자 실무교육', '- 2년마다 받는 실무교육\n- 수료증 사진 회신', -2,
            { 'demo-0': { ...read(-2), status: 'done' }, 'demo-1': { ...read(-2), status: 'done' }, 'demo-3': { ...read(-1), status: 'done' }, 'demo-2': read(-1) },
            [reply('demo-0', 'done', '수료 완료', -1), reply('demo-1', 'done', '수료 완료', -1), reply('demo-3', 'done', '11월 교육 수료', -1)], { due: fireDue }),
    ];
    const duties = [
        { id: 'demo-duty-fire', title: '소방안전관리자 실무교육', note: '수료증 사진 회신', cycleMonths: 24, nextDue: fireDue, aptIds: ids, archived: false },
        { id: 'demo-duty-mech', title: '기계설비 유지관리자 보수교육', note: '', cycleMonths: 36, nextDue: isoFromOffset(45), aptIds: ids.slice(0, 4), archived: false },
    ];
    return { msgs, duties };
}
// helpers = workflow.js 의 addMonths·dutyMessageId 를 받아 쓴다(같은 셈을 한 곳에서만 — 서버 messages.js 와 한 쌍)
export function demoMessages(input, { addMonths, dutyMessageId }) {
    if (!demoBox) demoBox = seedDemoBox(dutyMessageId);
    const { msgs, duties } = demoBox;
    const summary = ({ body, files, replies, ...m }) => structuredClone(m);
    const find = (id) => { const m = msgs.find(x => x.id === id); if (!m) throw new Error('메시지를 찾을 수 없습니다.'); return m; };
    const newest = (a, b) => String(b.createdAt).localeCompare(String(a.createdAt));
    const filled = (v) => typeof v === 'string' && v.trim();
    const targets = (v) => [...new Set(Array.isArray(v) ? v : [])];
    switch (input.action) {
    case 'list': return { messages: msgs.slice().sort(newest).map(summary), cursor: null, canPreview: true };
    case 'detail': return { message: structuredClone(find(input.id)) };
    case 'standards': {
        const groups = new Map();
        for (const m of msgs.filter(x => x.kind === 'standard').sort(newest)) groups.set(m.key, [...(groups.get(m.key) || []), summary(m)]);
        const standards = [...groups.values()].map(v => ({ key: v[0].key, latest: v[0], count: v.length, versions: v.map(x => ({ id: x.id, title: x.title, createdAt: x.createdAt })) }));
        return { standards: standards.sort((a, b) => newest(a.latest, b.latest)), canPublish: true };
    }
    case 'create': {
        if (msgs.some(m => m.id === input.requestId)) return { id: input.requestId };   // 같은 요청 두 번 = 하나(서버와 같다)
        const aptIds = targets(input.aptIds), standard = input.kind === 'standard';
        if (!filled(input.title) || !filled(input.body)) throw new Error('입력 내용과 길이를 확인해 주세요.');
        if (!aptIds.length) throw new Error('발송 대상을 선택해 주세요.');
        if (standard && input.key && !msgs.some(m => m.key === input.key)) throw new Error('새 판을 올릴 기준을 찾을 수 없습니다.');
        msgs.push({ id: input.requestId, orgId: DEMO_ORG.id, title: input.title.trim(), body: input.body.trim(), kind: input.kind, due: standard ? '' : input.due || '', preview: true,
            createdAt: new Date().toISOString(), files: (input.files || []).map(f => ({ name: f.name, mime: '', size: 0 })), replies: [],
            recipientNames: Object.fromEntries(demoSites().map(s => [s.aptId, s.name])), ...(standard ? { key: input.key || input.requestId } : {}),
            ...(input.kind === 'task' && input.require?.length ? { require: [...input.require] } : {}), ...(input.kind === 'task' && input.urgent === true ? { urgent: true } : {}),
            receipts: Object.fromEntries(aptIds.map(a => [a, { readAt: null, status: 'pending', checkedAt: null }])) });
        return { id: input.requestId };
    }
    case 'check': {
        const r = find(input.id).receipts[input.aptId];
        if (!r || r.status !== 'done') throw new Error('현장이 처리 완료로 회신한 뒤에 확인할 수 있습니다.');
        r.checkedAt = r.checkedAt || new Date().toISOString();
        return { ok: true };
    }
    case 'revise': {   // 보완 요청(12-06) — messages.js 와 같은 규칙: 완료한 현장만 · 진행중으로 · 본사 확인 지움 · 사유는 처리 기록에
        const m = find(input.id), r = m.receipts[input.aptId];
        if (m.replies.some(x => x.id === input.requestId)) return { ok: true };
        if (!r || r.status !== 'done') throw new Error('현장이 처리 완료로 회신한 뒤에 보완 요청할 수 있습니다.');
        if (!filled(input.text)) throw new Error('입력 내용과 길이를 확인해 주세요.');
        m.replies.push({ id: input.requestId, aptId: input.aptId, by: 'hq', text: input.text.trim(), status: 'revise', at: new Date().toISOString(), link: null, files: [] });
        Object.assign(r, { status: 'progress', checkedAt: null, reviseAt: new Date().toISOString() });
        return { ok: true };
    }
    case 'duties': return { duties: duties.filter(d => !d.archived).map(({ archived, ...d }) => {
        const sent = msgs.find(m => m.id === dutyMessageId(d.id, d.nextDue));
        return { ...structuredClone(d), sent: sent ? summary(sent) : null };
    }).sort((a, b) => a.nextDue.localeCompare(b.nextDue)) };
    case 'dutySave': {
        const aptIds = targets(input.aptIds);
        if (!filled(input.title)) throw new Error('입력 내용과 길이를 확인해 주세요.');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(input.nextDue || '') || addMonths(input.nextDue, 0) !== input.nextDue) throw new Error('다음 기한을 확인해 주세요.');
        if (!aptIds.length) throw new Error('대상 현장을 골라 주세요.');
        const v = { id: input.id, title: input.title.trim(), note: String(input.note || '').trim(), cycleMonths: input.cycleMonths, nextDue: input.nextDue, aptIds, archived: false };
        const old = duties.find(d => d.id === input.id);
        if (old) Object.assign(old, v); else duties.push(v);
        return { id: input.id };
    }
    case 'dutyNext': case 'dutyStop': {
        const d = duties.find(x => x.id === input.id && !x.archived);
        if (!d) throw new Error('기한을 찾을 수 없습니다.');
        if (input.action === 'dutyNext' && input.from && d.nextDue !== input.from) throw new Error('이미 다음 회차로 넘어갔어요. 목록을 다시 열어 확인해 주세요.');   // messages.js 와 같은 규칙
        if (input.action === 'dutyNext' && d.cycleMonths) d.nextDue = addMonths(d.nextDue, d.cycleMonths); else d.archived = true;
        return { ok: true };
    }
    default: throw new Error('예시 화면이라 열지 않습니다.');
    }
}
