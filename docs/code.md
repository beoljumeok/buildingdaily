# 코드가 바뀐 과정

처음 화면은 876줄짜리 HTML 파일 하나였습니다. 기능이 늘어나면서 나누고, 지우고, 검사를 붙였습니다. 코드는 대부분 AI에게 시켜 만들었고, 어디를 어떻게 바꿀지와 배포할지는 제가 정했습니다.

[달마다 잰 크기](#달마다-잰-크기) · [입력한 글을 화면에 넣는 법](#입력한-글을-화면에-넣는-법) · [제한 시간](#제한-시간이-중간에-꺼지던-문제) · [원문 먼저](#ai보다-원문을-먼저-저장하기) · [큰 파일 나누기](#큰-파일-나누기) · [검사](#검사) · [배포](#배포할-때) · [남은 것](#아직-지저분한-곳)

## 달마다 잰 크기

이 저장소의 커밋에서 잰 값입니다.

| 그달 마지막 커밋 | 화면 JS 파일 | 가장 큰 JS 파일 | HTML 속 `onclick` | 검사 파일 |
| --- | --- | --- | --- | --- |
| 4월 18일(첫 커밋) | 22개 | complaints.js 636줄 | 92곳 | 0개 |
| 4월 | 23개 | dashboard.js 812줄 | 4곳 | 0개 |
| 7월 | 33개 | dashboard.js 904줄 | 4곳 | 8개 |
| 8월 | 41개 | today.js 1,439줄 | 4곳 | 53개 |
| 10월 | 47개 | today.js 2,440줄 | 4곳 | 108개 |
| 11월 | 55개 | today.js 2,704줄 | 4곳 | 136개 |
| 12월 | 63개 | worklog.js 1,407줄 | 4곳 | 171개 |

검사 파일은 `scripts`에서 이름이 check, audit, verify로 시작하는 파일을 센 것입니다. 12월의 171개는 check 166개와 audit 5개이고, README에는 check 166개만 적었습니다.

## 입력한 글을 화면에 넣는 법

민원 제목에 `<script>`를 적으면 그대로 실행될 수 있는 구조였습니다. 화면마다 글자를 바꾸는 함수를 불러야 했는데, 한 번만 빠뜨려도 구멍이 생깁니다. 특히 달력은 일정 제목을 버튼 코드 안에 넣고 있었습니다.

```js
// 바꾸기 전
evHtml += `<span onclick="openEventModal('${escHtml(ev.id)}', '${escHtml(ev.text)}')">…</span>`;

// 바꾼 뒤: html`` 안에 넣은 값은 자동으로 바뀌고, 버튼에는 번호만 넘긴다
evParts.push(html`<span onclick="openEventModal('${ev.id}')" title="${ev.text}">${ev.text}</span>`);
```

4월 18일에 화면 여덟 곳을 `html` 함수로 옮겼습니다([`b15e881`](https://github.com/beoljumeok/buildingdaily/commit/b15e881), [`6e603dd`](https://github.com/beoljumeok/buildingdaily/commit/6e603dd), [`903f22e`](https://github.com/beoljumeok/buildingdaily/commit/903f22e) 등). 함수는 [dom.js](../public/js/utils/dom.js)에 있습니다. 확인 창처럼 이 함수를 거치지 않는 곳도 있어서, 7월에 새로 만든 '오늘' 화면에서 민원 제목을 그대로 넣은 곳을 하나 더 찾아 고쳤습니다([`6053f50`](https://github.com/beoljumeok/buildingdaily/commit/6053f50)).

## 제한 시간이 중간에 꺼지던 문제

AI 답이 10초를 넘으면 끊게 해 두었는데 화면이 계속 멈췄습니다. 응답이 시작되는 순간 타이머를 끄고 있어서, 본문을 받는 동안에는 제한이 없었습니다.

```js
// 바꾸기 전
const response = await fetch(url, { ...options, signal: controller.signal });
clearTimeout(timeoutId);
return response;

// 바꾼 뒤: 본문을 다 받을 때까지 타이머를 끄지 않는다
return await fetch(url, { ...options, signal: controller.signal });
```

코드에 10초라고 적혀 있는지만 보던 검사는 계속 통과했습니다. 응답을 시작만 하고 끝내지 않는 서버를 띄워 실제로 끊기는 시간을 재도록 검사를 바꿨습니다([`fa8fe43`](https://github.com/beoljumeok/buildingdaily/commit/fa8fe43), [check-ai-timeout.mjs](../scripts/check-ai-timeout.mjs)). 이 일을 겪은 과정은 [사례 2](cases.md#2-고쳤다는데-또-멈춰서-직접-시간을-쟀습니다)에 있습니다.

## AI보다 원문을 먼저 저장하기

처음에는 AI가 정리한 문장만 남았습니다. AI가 잘못 나누면 소장이 뭐라고 적었는지 알 길이 없었습니다. 8월 27일부터는 적은 글을 `recordRaw`에 먼저 저장하고 그다음에 AI를 부릅니다([`a2abd73`](https://github.com/beoljumeok/buildingdaily/commit/a2abd73), [`e72ef63`](https://github.com/beoljumeok/buildingdaily/commit/e72ef63)). 원문은 데이터베이스 규칙에서 고치거나 지울 수 없게 막았습니다.

같은 날 일지 하루치가 다른 날짜에 덮이는 일이 있었습니다. 날짜를 넘긴 직후에 저장하면 생기는 버그였습니다. 덮인 글은 따로 남겨 둔 기록에서 되살렸고, 저장하기 직전에 날짜를 다시 맞춰 보게 고쳤습니다([`e7374e4`](https://github.com/beoljumeok/buildingdaily/commit/e7374e4), [check-log-edit-date.mjs](../scripts/check-log-edit-date.mjs)).

## 큰 파일 나누기

| 언제 | 파일 | 줄 수 | 어떻게 |
| --- | --- | --- | --- |
| 11월 25일 | main.js | 770 → 515 | 메뉴 이동, 입력 연결, 문서 미리보기를 떼어 냄([`228e915`](https://github.com/beoljumeok/buildingdaily/commit/228e915)) |
| 12월 23일 | styles.css | 10,652 → 9,711 | 어디에도 걸리지 않거나 항상 덮이는 규칙을 지움([`64eaf6b`](https://github.com/beoljumeok/buildingdaily/commit/64eaf6b)) |
| 12월 23일 | today.js | 3,365 → 923 | 읽기, 고치기, 목록, 음성, 휴대폰 등 파일 7개로 옮김([`8ef9927`](https://github.com/beoljumeok/buildingdaily/commit/8ef9927)) |

`today.js`를 나눌 때는 기능을 고치지 않고 자리만 옮겼습니다. 이 파일을 읽던 검사들도 새 위치를 보게 같이 고쳤습니다.

## 검사

브라우저를 실제로 띄워 버튼을 누르는 검사가 많습니다. 로그인과 데이터베이스만 가짜로 바꾸고 화면 코드는 그대로 씁니다.

검사가 맞는지도 확인합니다. 고친 코드를 일부러 되돌려 놓고 검사가 실패하는지 봅니다. 9월에는 날짜 형식이 잘못된 자료를 가짜 데이터베이스가 그냥 넘겨서 버그를 놓칠 뻔했습니다. 그 뒤로는 가짜 데이터베이스도 날짜 조건을 실제처럼 거르게 했습니다.

12월 25일에는 화면이 바뀌면서 낡아 버린 검사 21개를 고쳤습니다([`2f4fa75`](https://github.com/beoljumeok/buildingdaily/commit/2f4fa75), [`632a0cd`](https://github.com/beoljumeok/buildingdaily/commit/632a0cd)).

이 저장소에는 운영 자료를 읽는 스크립트를 뺐습니다. 그 파일을 함께 쓰는 검사 8개와 AI 키가 있어야 하는 검사는 여기서 돌아가지 않습니다.

## 배포할 때

`node scripts/build-hosting.mjs`를 돌리면 주석을 걷고 압축한 파일을 만듭니다([`46e483d`](https://github.com/beoljumeok/buildingdaily/commit/46e483d)). 첫 화면이 내려받는 양이 702KB에서 376KB로 줄었습니다. 압축한 파일에 내부 메모나 이메일이 남아 있으면 배포가 멈춥니다.

배포는 커밋된 것만 따로 꺼내서 합니다. 작업 폴더에서 바로 올리면 다른 AI가 고치던 파일까지 같이 나갈 수 있어서입니다.

## 아직 지저분한 곳

- `styles.css`가 9,700줄이 넘습니다. 12월 화면을 옛 화면 위에 얹어서 겹치는 규칙이 남아 있습니다.
- `worklog.js`가 1,400줄입니다. 업무일지와 모아보기가 한 파일에 있습니다.
- 타입 검사가 없습니다. 저장하는 자료의 모양은 검사 스크립트로만 확인합니다.
- 프레임워크를 쓰지 않아 화면을 다시 그리는 코드를 직접 씁니다. 화면이 더 늘어나면 바꿔야 할 부분입니다.
