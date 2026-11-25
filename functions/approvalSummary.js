const { onDocumentWritten } = require("firebase-functions/firestore");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { readApprovalTotals } = require("./approvalTotals");

// 승인권자에게 현장 요약 쓰기 권한을 줄 필요 없이 결재 집계만 갱신한다.
exports.refreshApprovalSummary = onDocumentWritten(
  { document: "apartments/{aptId}/approvals/{docId}", region: "asia-northeast3", retry: true },
  async (event) => {
    if (!event.data) return;
    const before = event.data.before.data();
    const after = event.data.after.data();
    if (before && after && ["status", "vpStatus", "presStatus"].every(key => before[key] === after[key]) &&
        before.timestamp?.toMillis?.() === after.timestamp?.toMillis?.()) return;

    const db = getFirestore();
    const apt = db.collection("apartments").doc(event.params.aptId);
    const summary = apt.collection("summary").doc("main");
    // 이벤트 순서가 바뀌거나 같은 이벤트가 다시 와도 트랜잭션에서 최신 원본을 읽는다.
    await db.runTransaction(async tx => {
      if (!(await tx.get(summary)).exists) return;  // 소장 출근 전 현장은 기존처럼 '집계 없음'
      const totals = await readApprovalTotals(apt, tx);
      tx.set(summary, { ...totals, approvalUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    });
  },
);
