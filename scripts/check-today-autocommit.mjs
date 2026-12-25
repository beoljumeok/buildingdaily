// 오늘 적기 — 분류가 느린 동안 탭을 옮겨도 초안이 저장되는가
//   실행: node scripts/check-today-autocommit.mjs [--mutate]   (서버 불필요. --mutate 는 고장 낸 사본 — 빨개져야 정상)
//
// 2026-08-26 실사용 장애를 그대로 재현한다.
//   소장이 내용을 치면 AI 분류가 돈다(실사용에서 1분 넘게 걸린 적이 있다). 그 사이에
//   '업무 기록' 탭으로 옮기면 autoCommitPending 이 todayBusy 를 보고 그냥 돌아갔다.
//   → 방금 친 내용이 통째로 유실 → 저장이 안 된 줄 알고 같은 내용을 또 침 → 중복 저장.
//
// 지키는 것: **분류가 아무리 느려도, 탭을 옮기면 그때까지 친 내용이 반드시 저장된다.**
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { openFakeApp } from './lib/fake-app.mjs';   // 저장이 트랜잭션을 쓴다 — 읽기만 되는 bootApp 으로는 저장이 늘 실패한다(12-25)
import { readTodaySrc } from './lib/today-src.mjs';

const browser = await chromium.launch({ channel: 'msedge' });
const app = await openFakeApp(browser, process.argv.includes('--mutate') ? ['today.js', 'if (waitForSend && sendInFlight) {', 'if (false) {'] : null);
assert.ok(app.hit(), '고장 낼 자리를 못 찾았다');
const { page, errs } = app;

const r = await page.evaluate(async () => {
  const dom = await import('/js/utils/dom.js');
  const store = await import('/js/store.js');
  const today = await import('/js/features/today.js');
  const fb = await import('/js/api/firebase.js');

  dom.changeTab('tabToday', null);
  await today.onTodayTabEnter();
  await new Promise((z) => setTimeout(z, 300));

  // AI 를 '아주 느린' 것으로 바꿔치기 — 실사용의 1분 지연을 재현한다.
  // ★ES 모듈 export 는 재정의가 안 되므로 fetch 를 가로챈다(실제 호출 경로를 그대로 탄다).
  // 가짜 앱에는 로그인 토큰이 없어 geminiText 가 fetch 전에 던진다 —
  // 그래서 auth.currentUser 를 심어 실제 호출 경로를 타게 한 뒤 fetch 를 늦춘다.
  const fbAuth = fb.auth;
  let slowResolve;
  const slow = new Promise((z) => { slowResolve = z; });
  const realFetch = window.fetch;
  // currentUser 는 읽기 전용 게터라 대입이 조용히 무시된다 — defineProperty 로 덮는다.
  try {
    Object.defineProperty(fbAuth, 'currentUser', {
      configurable: true, get: () => ({ uid: 'test', getIdToken: async () => 'tok' }),
    });
  } catch (e) { return { 스텁실패: String(e).slice(0, 80) }; }
  window.fetch = async (url, opt) => {
    if (String(url).includes('geminiText')) {
      await slow;
      return new Response(JSON.stringify({ text: JSON.stringify({ op: 'add', items: [
        { kind: '일지', summary: '시설물 점검 실시', location: '', category: '점검·순찰', dateOffset: -1, dateISO: null },
      ] }) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return realFetch(url, opt);
  };

  // ① 내용을 치고 '적기'
  document.getElementById('todayInput').value = '어제 시설물 점검했음';
  const sending = today.sendTodayMsg();
  await new Promise((z) => setTimeout(z, 250));
  const 분류중 = store.state.todayBusy;

  // ② 분류가 끝나기 전에 다른 탭으로 이동 — 여기가 사고 지점
  const committing = today.autoCommitPending();
  await new Promise((z) => setTimeout(z, 200));

  // ③ 이제 AI 가 응답
  slowResolve();
  await sending.catch(() => {});
  await committing.catch(() => {});
  await new Promise((z) => setTimeout(z, 800));
  window.fetch = realFetch;

  return {
    분류중,
    남은초안: store.state.todayDrafts.length,
    일지줄: (window.__rows('workLogs').map((l) => l.content || '').join('\n').match(/시설물 점검 실시/g) || []).length,
    저장메시지: store.state.todayMsgs.filter((m) => m.role === 'saved').length,
  };
});
await app.close();
await browser.close();

assert.ok(r.분류중, '분류 중 상태(todayBusy)를 못 만들었다 — 검사가 시나리오를 재현하지 못했다');
assert.strictEqual(r.남은초안, 0,
    `★분류가 끝난 뒤에도 초안 ${r.남은초안}건이 저장 안 된 채 남았다.\n`
    + '  탭을 옮기는 순간 autoCommitPending 이 진행 중인 분류를 안 기다리고 돌아갔다는 뜻이다 —\n'
    + '  실사용자는 저장이 안 된 줄 알고 같은 내용을 다시 쳐서 중복 저장이 났다(2026-08-26).');
assert.strictEqual(r.일지줄, 1, `일지에 그 줄이 ${r.일지줄}번 들어갔다 — 한 번이어야 한다`);
assert.ok(r.저장메시지 > 0, '저장은 됐는데 화면에 "저장했어요"가 안 남았다 — 소장이 저장 여부를 알 수 없다');
assert.strictEqual(errs.length, 0, '예외 발생: ' + errs.join(' | '));

console.log('check-today-autocommit OK — 분류가 늦게 끝나도 탭 이동 시 초안이 저장된다');

// ── 추가 점검: 느린 AI 가 화면을 영구히 잠그지 않는가 ─────────────────
// "1분 이상 걸린다"는 신고의 절반은 '끝나긴 하는데 오래'가 아니라 '끝났는데 화면이 안 풀림'이다.
// todayBusy 가 true 로 굳으면 '적기' 버튼이 영영 안 눌리고 "정리하는 중…"만 남는다.
{
  const src = readTodaySrc();
  const i = src.indexOf('state.todayBusy = true;');
  const blk = src.slice(i, i + 1600);
  assert.ok(blk.includes('} finally {') && blk.includes('state.todayBusy = false;'),
      '★추출 구간이 finally 로 todayBusy 를 안 내린다 — 중간에 뭐라도 던지면 화면이 영구히 잠긴다');
  assert.ok(/EXTRACT_TIMEOUT_MS\s*=\s*(\d+)/.test(src), '추출 전용 대기 상한(EXTRACT_TIMEOUT_MS)이 없다');
  const ms = Number(src.match(/EXTRACT_TIMEOUT_MS\s*=\s*(\d+)/)[1]);
  assert.ok(ms > 0 && ms <= 10000,
      `추출 대기 상한이 ${ms}ms 다 — 10초를 넘기면 안 된다. `
      + '실사용자는 5060대라 기다림에 민감하다("20초도 길다" — 2026-08-26). '
      + '넘으면 기다리게 두지 말고 원문 그대로 초안으로 강등할 것(기록은 안 잃는다).');

  // 서버가 오래 쉬면 그 예산을 다 먹는다 — 재시도 대기가 클라이언트 상한 안에 들어와야 한다
  const gsrc = readFileSync(new URL('../functions/gemini.js', import.meta.url), 'utf8');
  const wait = Number((gsrc.match(/setTimeout\(r, (\d+)\)/) || [])[1] || 0);
  // 10초 예산 안에 들어가야 하는 것: 1차 호출 + 대기 + 2차 호출 + 교차모델 호출.
  // 모델 한 번이 실측 1.6초라 왕복 셋이면 5초 안팎이고, 대기가 1초를 넘으면 빠듯해진다.
  assert.ok(wait > 0 && wait <= 1000,
      `서버 재시도 대기가 ${wait}ms 다 — 1초를 넘기면 안 된다.\n`
      + `  클라이언트 상한이 ${ms}ms 인데, 1차+대기+2차+교차모델이 그 안에 다 끝나야\n`
      + '  재시도가 의미가 있다. 안 그러면 화면이 먼저 포기하고 원문 그대로 강등된다.');
  assert.ok(/MODEL_HIGH\)\)/.test(gsrc) || gsrc.includes('MODEL_HIGH} 교차 시도'),
      'lite 가 실패했을 때 상위 모델로 갈아타는 길이 없다 — 기본 모델이 죽으면 분류가 통째로 포기된다');
  // ★2026-09-11: 2단 추출(extractItems)이 조각마다 **남은 시간만** 넘기려고 extractDraft 가
  //   timeoutMs 를 받게 됐다. 기본값이 EXTRACT_TIMEOUT_MS 이고 호출이 그 값을 쓰면 상한은 그대로다.
  //   두 모양 다 받는다 — 문자열 하나만 보면 동작이 같은데도 빨개진다(실제로 그랬다).
  assert.ok(src.includes('geminiText({ prompt, temperature: 0, json: true }, EXTRACT_TIMEOUT_MS)')
      // [,)] — 뒤에 기준일(base)이 붙어도 timeoutMs 기본값이 상한이라는 사실은 같다(2026-10-02 카톡 정리)
      || (/async function extractDraft\(text, timeoutMs = EXTRACT_TIMEOUT_MS[,)]/.test(src)
          && src.includes('geminiText({ prompt, temperature: 0, json: true }, timeoutMs)')),
      '추출 호출이 그 상한을 안 쓴다 — 상수만 있고 적용이 안 됐다');
}
console.log('  ↳ 추출 대기 상한 · busy 해제 보장 확인');

// ── 추가 점검: 저장을 보류할 때 조용히 넘어가지 않는가 ────────────────
// 사흘 이상 지난 날짜가 섞이면 자동 저장을 보류한다(오인식으로 옛 일지를 바꾸는 사고 방지).
// 그건 맞는 판단이지만, **아무 말 없이** 보류하면 소장은 "적었는데 없다"로 겪는다.
// 2026-08-26 실사용에서 정확히 그 사고가 났다 — 침묵이 유실과 구별되지 않는다.
{
  const src = readTodaySrc();
  const i = src.indexOf('const oldest = state.todayDrafts.reduce');
  assert.ok(i > 0, 'autoCommitPending 의 과거날짜 판정부를 못 찾았다');
  const blk = src.slice(i, i + 700);
  assert.ok(blk.includes('uiToast'),
      '★사흘 이상 과거라 저장을 보류하면서 아무 말도 안 한다 — 소장은 유실로 겪는다');
}
console.log('  ↳ 보류 시 알림 확인');

// ── 추가 점검: 화면을 떠날 때(창 닫기·앱 전환)도 초안이 저장되는가 ──────
// 탭 전환만 걸어 두면, 창을 닫거나 폰에서 다른 앱으로 넘어갈 때 초안이 통째로 사라진다.
// 모바일에서는 앱 전환이 탭 전환보다 잦아 이쪽이 더 흔한 경로다.
{
  const m = readFileSync(new URL('../public/js/main.js', import.meta.url), 'utf8');
  const i = m.indexOf("visibilitychange");
  assert.ok(i > 0, 'visibilitychange 핸들러가 없다');
  const blk = m.slice(i, i + 900);
  assert.ok(blk.includes('autoCommitPending'),
      '★화면을 떠날 때 초안을 확정하지 않는다 — 창을 닫거나 앱을 전환하면 방금 친 내용이 사라진다');
}
console.log('  ↳ 화면 이탈 시 초안 확정 확인');
