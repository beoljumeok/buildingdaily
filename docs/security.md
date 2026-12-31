# 보안 점검 기록

관리사무소 기록에는 호수, 민원 내용, 결재 문서가 들어갑니다. 건물이 하나일 때는 로그인만 있었고, 다른 건물도 쓸 수 있게 바꾸면서 점검을 시작했습니다.

고쳐서 배포한 것만 적었습니다. 운영 중인 서비스라 아직 보고 있는 항목은 여기에 쓰지 않았습니다.

| 언제 | 막은 것 | 어떻게 |
| --- | --- | --- |
| 4월 18일 | 적은 글이 화면에서 코드로 실행되는 문제 | 목록을 그리는 코드를 자동으로 글자를 바꾸는 함수로 옮김([`903f22e`](https://github.com/beoljumeok/buildingdaily/commit/903f22e)) |
| 5월 1~2일 | 다른 건물의 자료를 읽는 길 | 계정에 건물과 역할을 붙이고 데이터베이스 규칙에서 대조([`5f35fcd`](https://github.com/beoljumeok/buildingdaily/commit/5f35fcd), [`e9c8275`](https://github.com/beoljumeok/buildingdaily/commit/e9c8275)) |
| 6월 22일 | 관리단 계정이 결재 말고 다른 자료를 고치는 길 | 관리단은 결재 칸만 쓰게 제한([`28bf7eb`](https://github.com/beoljumeok/buildingdaily/commit/28bf7eb)) |
| 7월 21일 | 화면 코드에 들어 있던 AI 키 | 키를 서버로 옮기고 화면은 서버에 요청만 함([`3f97525`](https://github.com/beoljumeok/buildingdaily/commit/3f97525)) |
| 7월 30일 | AI를 계속 불러 요금이 쌓이는 문제 | 계정마다 횟수 제한([`9cbd5e1`](https://github.com/beoljumeok/buildingdaily/commit/9cbd5e1)) |
| 8월 5일 | 남긴 변경 이력을 나중에 고치는 길 | 이력은 추가만 되게 함([`01b8ced`](https://github.com/beoljumeok/buildingdaily/commit/01b8ced), [`7960f30`](https://github.com/beoljumeok/buildingdaily/commit/7960f30)) |
| 8월 14일 | 로그인 화면에 보이던 건물 이름과 계정 | 코드를 넣어야 건물이 나오게 바꿈([`11119aa`](https://github.com/beoljumeok/buildingdaily/commit/11119aa)) |
| 8월 27일 | 공용 PC에서 남의 계정으로 이어 쓰는 일 | 들어올 때 누구 계정인지 보여 줌([`650b012`](https://github.com/beoljumeok/buildingdaily/commit/650b012)) |
| 10월 | 첫 비밀번호 변경을 건너뛰는 길, 코드를 계속 넣어 보는 일 | 서버에서 다시 확인하고 시도 횟수를 제한([`320a0bb`](https://github.com/beoljumeok/buildingdaily/commit/320a0bb)) |
| 10월 8일 | 알려진 취약점이 있는 부품 두 개 | 새 버전으로 바꿈([`2decf74`](https://github.com/beoljumeok/buildingdaily/commit/2decf74)) |
| 12월 2일 | 카카오톡이 아닌 곳에서 보낸 요청 | 카카오만 아는 값과 답을 보낼 주소를 확인 |
| 12월 14일 | 관리단 한 명이 최종 승인까지 만드는 길, 삭제된 계정의 카카오톡 연결 | 결재 순서를 규칙에서 검사하고 계정을 매번 다시 확인([`91512f4`](https://github.com/beoljumeok/buildingdaily/commit/91512f4)) |
| 12월 14일 | 비밀번호를 바꿀 때 지금 비밀번호를 안 물어보던 버그 | 버튼이 잘못된 값을 넘기던 것을 고침([`c0c3512`](https://github.com/beoljumeok/buildingdaily/commit/c0c3512)) |
| 12월 22일 | PDF에 숨긴 코드가 실행되는 문제 | PDF를 읽는 부품의 설정을 바꿈([`46e483d`](https://github.com/beoljumeok/buildingdaily/commit/46e483d)) |

## 점검한 방법

**규칙에 직접 물어봤습니다.** 화면에서 버튼을 숨기는 것만으로는 막은 것이 아닙니다. 소장, 관리단, 다른 건물 계정, 로그인하지 않은 사람이 읽고 쓰는 경우 43가지를 만들어 구글의 규칙 테스트로 돌렸습니다([test-rules.mjs](../scripts/test-rules.mjs)). 막혀야 하는 25가지는 막혔고, 되어야 하는 18가지는 됐습니다(12월 25일).

8월에는 이 테스트가 쓰기 규칙을 한 번도 시험하지 않고 있던 것을 찾았습니다([`45e76ee`](https://github.com/beoljumeok/buildingdaily/commit/45e76ee)). 통과했다는 표시만 보고 넘어갈 뻔했습니다.

**공격을 만들어 봤습니다.** 업체가 보낸 견적서 PDF를 첨부하는 기능이 있습니다. 숨긴 코드가 든 시험용 PDF(CVE-2024-4367)를 만들어 넣으니 고치기 전에는 실행됐고, 고친 뒤에는 실행되지 않았습니다. 설정 한 줄이라 나중에 누가 지울 수 있어서 검사로 남겼습니다([check-pdf-eval.mjs](../scripts/check-pdf-eval.mjs)).

```js
pdfjsLib.getDocument({ data: arrayBuffer, isEvalSupported: false })
```

**운영 화면을 밖에서 뜯어봤습니다.** 12월 22일에 휴대폰으로 받은 화면 코드를 역분석 도구로 열어 보니 개발하면서 적은 메모가 그대로 보였습니다. 비밀번호나 서버 키는 없었습니다. 배포할 때 주석을 걷어 내고, 이메일이나 내부 메모가 남으면 배포가 멈추게 했습니다([build-hosting.mjs](../scripts/build-hosting.mjs)).

**다른 AI에게 다시 보게 했습니다.** 코드는 주로 Claude Code와 Codex로 만들어서, 12월 11일부터 14일까지는 Antigravity에 전체 점검을 맡겼습니다. 비밀번호 변경 버그는 이때 나왔습니다. 결재 규칙을 바꾸기 전에는 이미 저장된 결재 문서가 새 규칙에 걸려 안 열리지 않는지 먼저 맞춰 봤습니다.

규칙 전문은 [firestore.rules](../firestore.rules)와 [storage.rules](../storage.rules)에 있습니다.
