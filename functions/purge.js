/**
 * functions/purge.js — 개인정보 파기 (계약 종료 시 현장 하나를 통째로)
 *
 * 왜 있나: 판매 전 점검 C4. 지금까지 파기 수단 자체가 없었다. 민원 본문에는 호실·상호·
 *   민원인의 사정이 그대로 남고, history는 규칙상 append-only(update/delete: if false)라
 *   소장 본인도 못 지운다. "계약 끝나면 지워 드립니다"를 말로만 하고 있었다는 뜻이다.
 *   개인정보보호법 제21조는 목적 달성 시 지체 없는 파기를 요구한다.
 *
 * ★현장 하나의 데이터는 다섯 군데에 흩어져 있다. 하나라도 빠지면 파기가 아니다.
 *   ① apartments/{aptId} + 하위 컬렉션 전부 (기록 본체)
 *   ② Storage apartments/{aptId}/** (사진 원본)
 *   ③ users where aptId == (계정 문서) + Auth 계정 그 자체
 *   ④ inviteCodes where aptId == (남겨두면 죽은 현장을 가리키는 코드가 떠돈다)
 *   ⑤ orgs/{orgId}/buildings/{aptId} (본사 소속 문서 — 안 지우면 본사 화면에 유령이 남는다)
 *
 * 안전장치 — 되돌릴 수 없는 작업이라 실수 한 번이 사고다:
 *   · ADMIN_SECRET Bearer (상수시간 비교)
 *   · confirm 이 aptId 와 **정확히 같아야** 실제로 지운다. 없거나 틀리면 목록만 세어 돌려준다
 *     (별도 dryRun 플래그를 두지 않는 이유: 플래그는 빼먹을 수 있지만, 이름을 옮겨 적는 건
 *      빼먹을 수 없다. 기본 동작이 항상 "안 지움"이다)
 *   · 계정을 **가장 먼저** 없앤다 — 지우는 중에 누가 새 기록을 쓰면 그 기록만 살아남는다
 *   · 파기 증빙을 apartments 바깥(purgeLogs)에 남긴다. 안 그러면 증빙이 같이 지워진다
 *
 * 증빙에 개인정보를 다시 담지 않는다 — 건수와 uid, 가려 쓴 이메일만 남긴다.
 *   "지웠다"는 기록이 지운 내용을 품고 있으면 파기가 아니다.
 *   purgeLogs는 firestore.rules에 match 블록이 없어 클라이언트에서 영원히 안 열린다
 *   (inviteCodes와 같은 방식) — 보안규칙 무변경.
 *
 * 백업은 별개다: PITR 7일 + 예약 백업 98일 보관은 자동 만료 방식이라 이 함수로 못 지운다.
 *   위탁계약서 제8조 3항에 그대로 고지돼 있다.
 *
 * 사용법 — 반드시 두 번 부른다. 첫 번째는 세어 보는 것이고, 두 번째가 실행이다.
 *
 *   # ① 무엇이 지워지는지 먼저 본다 (아무것도 안 지운다)
 *   curl -X POST -H "Authorization: Bearer <ADMIN_SECRET>" -H "Content-Type: application/json" \
 *        -d '{"aptId":"demo-apt"}' \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/purgeApartment
 *
 *   # ② 현장명을 confirm에 옮겨 적어야만 실제로 지워진다 (되돌릴 수 없음)
 *   #    ★reason에 한글을 쓸 거면 -d 에 직접 넣지 말고 파일로 넘길 것.
 *   #      Windows Git Bash는 명령줄의 한글을 CP949로 보내 확인서에 깨진 채로 박힌다
 *   #      (2026-08-15 검증 때 실제로 당했다. 파일은 UTF-8이라 안전하다).
 *   cat > /tmp/purge.json <<'EOF'
 *   {"aptId":"demo-apt","confirm":"demo-apt","reason":"계약 종료 2026-09-30"}
 *   EOF
 *   curl -X POST -H "Authorization: Bearer <ADMIN_SECRET>" -H "Content-Type: application/json" \
 *        -d @/tmp/purge.json \
 *        https://us-central1-buildingdaily-app.cloudfunctions.net/purgeApartment
 *
 *   응답의 evidenceId 가 purgeLogs 문서 id — 위탁사에 낼 파기 확인서의 근거다.
 *   중간에 실패하면 같은 요청을 그대로 다시 보내면 된다(남은 것만 지운다).
 *
 * ★배포 직후 1~2분은 Google의 HTML 401 페이지가 돌아온다 — 우리 JSON이 아니다.
 *   invoker 바인딩(allUsers → roles/run.invoker)은 맞게 붙었는데 IAM 발효가 늦는 것뿐이다.
 *   여기서 코드를 고치기 시작하면 멀쩡한 걸 망친다. 잠깐 두고 다시 부를 것.
 *
 * ponytail: 순회를 직접 짜지 않고 admin SDK의 recursiveDelete / deleteFiles / deleteUsers에 맡긴다.
 *   ★천장 둘 —
 *   (1) 한 번의 HTTP 호출로 끝낸다(540초). 사진이 수만 장인 현장이면 시간이 모자랄 수 있다.
 *       그때는 같은 호출을 다시 때리면 된다(남은 것만 지운다 — 멱등). 그래도 모자라면
 *       Storage 수명주기 규칙이나 Cloud Tasks 분할이 다음 단계다.
 *   (2) Auth 계정 일괄 삭제는 1회 1,000개 상한. 현장당 계정은 서너 개라 한참 멀었다.
 */
const { onRequest } = require("firebase-functions/https");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const crypto = require("crypto");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getStorage } = require("firebase-admin/storage");

const adminSecret = defineSecret("ADMIN_SECRET");

const APT_ID_RE = /^[a-z0-9-]+$/;

// 증빙에 이메일 원문을 남기지 않는다 — 누가 지워졌는지 알아볼 정도만.
const maskEmail = (e) => String(e ?? "").replace(/^(.)[^@]*(@.*)$/, "$1***$2");

function timingSafeCompare(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** 지우기 전에 무엇이 있는지 전부 센다. confirm 없이 부르면 여기까지만 하고 끝난다. */
async function takeInventory(db, aptId) {
  const aptRef = db.collection("apartments").doc(aptId);
  const rawRef = db.collection("recordRaw").doc(aptId);
  const inboxRef = db.collection("hqInbox").doc(aptId);
  const [aptSnap, subCols, userSnap, codeSnap, kakaoSnap, orgSnap, rawCountSnap, inboxCountSnap] = await Promise.all([
    aptRef.get(),
    aptRef.listCollections(),
    db.collection("users").where("aptId", "==", aptId).get(),
    db.collection("inviteCodes").where("aptId", "==", aptId).get(),
    db.collection("kakaoLinks").where("aptId", "==", aptId).get(),
    db.collection("orgs").get(),
    rawRef.collection("items").count().get(),
    inboxRef.collection("messages").count().get(),
  ]);

  // count() 집계는 서버에서 세므로 문서를 읽어 내리지 않는다 — 기록이 많아도 싸고 빠르다
  const counts = {};
  for (const col of subCols) {
    counts[col.id] = (await col.count().get()).data().count;
  }

  // 소속의 진실원본은 orgs/{orgId}/buildings/{aptId} 문서 존재 하나뿐이다(hq.js 참고).
  // 조직 수가 한 자릿수라 그냥 훑는다.
  const orgLinks = [];
  for (const org of orgSnap.docs) {
    if ((await org.ref.collection("buildings").doc(aptId).get()).exists) orgLinks.push(org.id);
  }

  const prefix = `apartments/${aptId}/`;
  const [files] = await getStorage().bucket().getFiles({ prefix });

  return {
    exists: aptSnap.exists,
    name: aptSnap.exists ? (aptSnap.get("name") ?? aptId) : null,
    plan: aptSnap.exists ? (aptSnap.get("plan") ?? null) : null,
    firestore: { collections: counts, total: Object.values(counts).reduce((a, b) => a + b, 0) },
    storage: {
      prefix,
      files: files.length,
      bytes: files.reduce((sum, f) => sum + Number(f.metadata?.size ?? 0), 0),
    },
    accounts: userSnap.docs.map((d) => ({
      uid: d.id,
      email: maskEmail(d.get("email")),
      role: d.get("role") ?? null,
    })),
    inviteCodes: codeSnap.size,
    kakaoLinks: kakaoSnap.size,
    recordRaw: rawCountSnap.data().count,
    hqInbox: inboxCountSnap.data().count,
    orgLinks,
    _refs: { aptRef, rawRef, inboxRef, userSnap, codeSnap, kakaoSnap },
  };
}

exports.purgeApartment = onRequest(
  { secrets: [adminSecret], invoker: "public", timeoutSeconds: 540, memory: "512MiB" },
  async (req, res) => {
    const provided = (req.headers["authorization"] ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!adminSecret.value() || !timingSafeCompare(provided, adminSecret.value())) {
      logger.warn("purge_auth_fail", { ip: req.ip });
      return res.status(401).json({ ok: false, error: "인증 실패" });
    }
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST만 허용" });

    const { aptId, confirm, reason } = req.body ?? {};
    if (!aptId || !APT_ID_RE.test(String(aptId))) {
      return res.status(400).json({ ok: false, error: "aptId 필수(소문자 영숫자·하이픈)" });
    }

    const db = getFirestore();

    try {
      const inv = await takeInventory(db, aptId);
      const { aptRef, rawRef, inboxRef, userSnap, codeSnap, kakaoSnap } = inv._refs;
      delete inv._refs;

      // ── 확인 문자열이 안 맞으면 여기서 끝. 기본 동작은 언제나 "안 지움" ──
      if (confirm !== aptId) {
        logger.info("purge_dryrun", { aptId, total: inv.firestore.total, files: inv.storage.files });
        return res.json({
          ok: true,
          dryRun: true,
          aptId,
          inventory: inv,
          warning: "아무것도 지우지 않았습니다. 실제 파기는 되돌릴 수 없습니다.",
          howTo: `실행하려면 같은 요청에 "confirm":"${aptId}" 를 넣으세요.`,
        });
      }

      if (!inv.exists && inv.firestore.total === 0 && inv.storage.files === 0 &&
          inv.accounts.length === 0 && inv.inviteCodes === 0 && inv.kakaoLinks === 0 &&
          inv.recordRaw === 0 && inv.hqInbox === 0 && inv.orgLinks.length === 0) {
        return res.status(404).json({ ok: false, error: `지울 것이 없습니다: ${aptId}` });
      }

      const startedAt = Date.now();

      // ① 계정 먼저 — 파기 도중에 로그인해 새 기록을 남기면 그것만 살아남는다
      const uids = userSnap.docs.map((d) => d.id);
      let authResult = { successCount: 0, failureCount: 0 };
      if (uids.length) {
        const r = await getAuth().deleteUsers(uids);
        authResult = { successCount: r.successCount, failureCount: r.failureCount };
        if (r.failureCount) logger.error("purge_auth_partial", { aptId, errors: r.errors });
      }

      // ② 흩어진 문서들 — users / inviteCodes / kakaoLinks / 본사 소속
      const batch = db.batch();
      userSnap.docs.forEach((d) => batch.delete(d.ref));
      codeSnap.docs.forEach((d) => batch.delete(d.ref));
      kakaoSnap.docs.forEach((d) => batch.delete(d.ref));
      inv.orgLinks.forEach((orgId) =>
        batch.delete(db.collection("orgs").doc(orgId).collection("buildings").doc(aptId)));
      await batch.commit();

      // ③ 기록 본체 — 하위 컬렉션까지 통째로. recordRaw(원문 PII)·hqInbox 도 함께 파기.
      //    history의 append-only 규칙은 admin SDK에 적용되지 않으므로 보안규칙을 건드릴 필요가 없다
      await db.recursiveDelete(aptRef);
      await db.recursiveDelete(rawRef);
      await db.recursiveDelete(inboxRef);

      // ④ 사진 원본
      await getStorage().bucket().deleteFiles({ prefix: inv.storage.prefix, force: true });

      // ⑤ 파기 증빙 — 지워진 곳 바깥에 남긴다. 건수만 남고 내용은 남지 않는다
      const evidence = {
        aptId,
        aptName: inv.name,
        plan: inv.plan,
        at: FieldValue.serverTimestamp(),
        reason: String(reason ?? "").slice(0, 500),
        firestore: inv.firestore,
        storage: { files: inv.storage.files, bytes: inv.storage.bytes },
        accounts: inv.accounts,        // uid + 가린 이메일만
        authDeleted: authResult,
        inviteCodes: inv.inviteCodes,
        kakaoLinks: inv.kakaoLinks,
        recordRaw: inv.recordRaw,
        hqInbox: inv.hqInbox,
        orgLinks: inv.orgLinks,
        elapsedMs: Date.now() - startedAt,
        backupNote:
          "백업본(PITR 7일 · 예약 백업 98일)은 자동 만료 방식이라 이 파기에 포함되지 않는다. " +
          "해당 기간 중 복원 외의 목적으로 접근하지 않는다.",
      };
      const logRef = await db.collection("purgeLogs").add(evidence);

      logger.info("purge_done", { aptId, logId: logRef.id, ...inv.firestore });
      res.json({ ok: true, aptId, purged: evidence, evidenceId: logRef.id });
    } catch (e) {
      logger.error("purge_error", { aptId, err: String(e) });
      res.status(500).json({ ok: false, error: "파기 중 오류. 로그를 확인하고 같은 요청을 다시 보내세요(남은 것만 지웁니다)." });
    }
  }
);
