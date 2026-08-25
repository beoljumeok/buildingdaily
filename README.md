# 단지ON

꼬마빌딩 · 집합건물 관리사무소 소장 업무 전용 웹앱.

## 기능

- 업무일지 / 민원 접수·처리
- 공문 기안 · 결재 (관리단 연동)
- 회의록 · 지출품의서
- 월간 달력 · 일정 관리
- AI 초안 생성 (Gemini API)

## 스택

- 순수 HTML / CSS / ES Modules (빌드 도구 없음)
- Firebase — Auth, Firestore, Storage, Cloud Functions
- Gemini API

## 멀티테넌시

1 Firebase 프로젝트 안에서 `apartments/{aptId}/` 경로로 건물 격리.  
Custom Claims(`aptId`, `role`)로 접근 제어.

## 배포

```bash
# 프로덕션
firebase deploy --only hosting,firestore,storage

# Functions (변경 시에만)
firebase deploy --only functions

# 미리보기 채널
firebase hosting:channel:deploy preview --expires 2d
```

배포 URL: https://buildingdaily-app.web.app
