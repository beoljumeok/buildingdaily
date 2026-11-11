/**
 * functions/elevator.js — 승강기 정기검사 만료일 → 법정점검 D-day 자동 등록 `syncElevatorCheckups`
 *
 * 왜 있나: 승강기 정기검사는 유효기간 1년이고, 놓치면 과태료에 더해 운행 정지까지 간다.
 *   지금 '오늘' 화면의 법정점검 D-day는 소장이 직접 등록한 것만 뜬다 = 아는 의무만 알려준다.
 *   국가(승강기안전공단)는 만료일을 정확히 알고 있으므로 그걸 끌어와 legalCheckups에 넣는다.
 *   → 알림 카드·점검 화면은 기존 컬렉션을 그대로 읽으므로 화면 코드 변경이 0이다.
 *
 * 계약: POST (본문 없음) → { ok, updated, skipped?, reason? }
 * 인증: Firebase ID 토큰 + aptId claim (geminiText와 동일)
 * 전제: apartments/{aptId}.elevators = [{no:"9000001", label:"1호기"}, ...]
 *       이 배열은 신규 단지 온보딩 때 `node scripts/find-elevators.mjs <건물명>`으로 한 번 채운다
 *       (승강기 API는 주소 검색이 안 되고 elevator_no가 필수라 색인이 따로 필요하다).
 *
 * 데이터: data.go.kr 15151247 검사유효만료승강기정보 (라이선스 제한없음, 자동승인, 일 10,000)
 *   ★ 이 데이터셋은 15151216(설치정보)과 별개로 활용신청해야 한다. 미신청 시
 *     SERVICE_KEY_IS_NOT_REGISTERED_ERROR가 뜬다(실측).
 *   ★ 키를 두 번 인코딩해도 같은 메시지가 뜬다 — URL 조립은 elevator-parse.js expiryUrl 에서만.
 */
const { onRequest } = require("firebase-functions/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const { readEnvelope, pickExpiry, shouldWrite, expiryUrl } = require("./elevator-parse");

const dataGoKey = defineSecret("DATA_GO_KEY");

const ALLOWED_ORIGINS = new Set([
  "https://buildingdaily-app.web.app",
  "https://buildingdaily-app.firebaseapp.com",
  "https://buildingdaily.co.kr",
  "https://www.buildingdaily.co.kr",
  "http://localhost:5000",
  "http://localhost:5599",
]);

const MAX_ELEVATORS = 20;      // 한 건물에 20대를 넘을 일이 없다. 폭주·오설정 방어
const SYNC_INTERVAL_MS = 3 * 24 * 3600 * 1000; // 만료일은 연 1회 바뀐다 — 3일이면 과할 만큼 잦다

// ★요청 하나의 상한 + 함수 전체의 마감 (2026-11-10 리뷰). 함수 제한이 60초인데 최대 20대 × 3회를
//   순차로 부른다 — 공단이 응답을 멈추면 한 대에서 시간을 다 쓰고 뒤는 손도 못 댄 채 함수째 죽는다.
//   마감을 넘기면 남은 승강기를 '실패'로 세고 정상 응답한다 → 동기화 시각을 안 찍으니 다음 호출이 다시 한다.
//   상한은 요청 전체에 걸린다 — signal 은 본문(res.text())까지 끊는다(§4.13).
const FETCH_TIMEOUT_MS = 8000;
const BUDGET_MS = 45000;       // timeoutSeconds(60) 안쪽. 마지막 쓰기·응답 몫을 남긴다

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 판정은 elevator-parse.js(순수, 검증됨)에 맡기고 여기선 네트워크와 재시도만 다룬다. */
async function fetchExpiry(key, no, deadline, tries = 3) {
  const url = expiryUrl(key, no);
  for (let i = 1; ; i++) {
    let why;
    const left = deadline - Date.now();
    if (left < 1000) return { error: "시간 부족(다음 동기화에서 다시)" };
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(Math.min(FETCH_TIMEOUT_MS, left)) });
      const parsed = readEnvelope(JSON.parse(await res.text()));
      if (parsed.items) return parsed;
      if (parsed.fatal) return { fatal: parsed.fatal };
      why = parsed.retry;
    } catch (e) {
      why = e.message;
    }
    if (i >= tries) return { error: why };
    await sleep(700 * i);
  }
}

exports.syncElevatorCheckups = onRequest(
  { secrets: [dataGoKey], timeoutSeconds: 60, memory: "256MiB" },
  async (req, res) => {
    const origin = req.headers.origin;
    if (origin && ALLOWED_ORIGINS.has(origin)) {
      res.set("Access-Control-Allow-Origin", origin);
      res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.set("Access-Control-Allow-Methods", "POST");
    }
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

    const AUTH_MSG = "로그인이 만료되었습니다. 새로고침 후 다시 로그인해 주세요.";
    let aptId;
    try {
      const idToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      const decoded = await admin.auth().verifyIdToken(idToken, true);
      if (!decoded.aptId) return res.status(403).json({ error: AUTH_MSG });
      aptId = decoded.aptId;
    } catch (e) {
      return res.status(401).json({ error: AUTH_MSG });
    }

    const db = admin.firestore();
    const aptRef = db.collection("apartments").doc(aptId);
    const aptSnap = await aptRef.get();
    const apt = aptSnap.exists ? aptSnap.data() : {};
    const list = Array.isArray(apt.elevators) ? apt.elevators.slice(0, MAX_ELEVATORS) : [];
    if (!list.length) return res.json({ ok: true, updated: 0, skipped: "등록된 승강기 번호 없음" });

    const last = apt.elevatorSyncedAt?.toMillis?.() ?? 0;
    if (Date.now() - last < SYNC_INTERVAL_MS) return res.json({ ok: true, updated: 0, skipped: "최근 동기화됨" });

    let updated = 0;
    const problems = [];
    const deadline = Date.now() + BUDGET_MS;
    for (const e of list) {
      const no = String(e?.no || "").trim();
      // ★조용히 건너뛰지 않는다 — 등록된 번호가 틀렸으면 그 승강기는 영영 확인이 안 되는데,
      //   예전엔 이걸 안 세서 '전부 성공'으로 동기화 시각까지 찍었다(2026-11-10 리뷰).
      if (!/^\d{1,12}$/.test(no)) { problems.push(`${no.slice(0, 20) || "(빈 번호)"}: 번호 형식 오류`); continue; }
      const label = String(e?.label || "").slice(0, 20) || `${no}호기`;

      const r = await fetchExpiry(dataGoKey.value(), no, deadline);
      // 무중단 원칙(§4.11): 한 대가 실패해도 나머지는 계속. 기존 문서는 절대 건드리지 않는다.
      if (r.fatal) { problems.push(r.fatal); break; }
      if (r.error) { problems.push(`${no}: ${r.error}`); continue; }

      const hit = pickExpiry(r.items);
      if (!hit) { problems.push(`${no}: 만료일 없음`); continue; }
      const { date, vendor } = hit;

      // 문서 id를 elevator_no로 고정 → 재실행해도 중복 생성이 없다.
      // ponytail: 소장이 이 카드를 삭제해도 다음 동기화에서 되살아난다. 법정 의무는 삭제로
      //   사라지지 않으니 의도한 동작이다. '무시하기'가 필요해지면 무덤(ignored:true) 필드를 추가할 것.
      const ref = aptRef.collection("legalCheckups").doc(`elv-${no}`);
      const prev = await ref.get();
      const before = prev.exists ? prev.data() : null;
      if (!shouldWrite(before, date)) continue; // 변동 없음 — 소장이 눌러둔 완료 상태를 보존

      await ref.set({
        name: `승강기 정기검사 · ${label}`,
        date,
        completed: false, // 만료일이 바뀌었다 = 새 검사 주기 시작 → 다시 챙길 일
        vendor,
        elevatorNo: no,
        source: "auto-elevator", // 소장이 직접 등록한 것과 구분 (나중에 화면에서 표시하려면 이 필드)
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        ...(before ? {} : { createdAt: admin.firestore.FieldValue.serverTimestamp() }),
      }, { merge: true });
      updated++;
      await sleep(300); // 초당 요청 제한 회피
    }

    // 부분 실패는 다음 호출에서 다시 시도해야 하므로 성공했을 때만 타임스탬프를 찍는다
    if (!problems.length) await aptRef.set({ elevatorSyncedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
    if (problems.length) console.error(`[syncElevatorCheckups] ${aptId}`, problems);

    return res.json({ ok: true, updated, ...(problems.length ? { partial: problems.length } : {}) });
  }
);
