function approvalWaitDays(oldestAt) {
  const ms = Date.parse(oldestAt);
  return Number.isFinite(ms) ? Math.max(0, Math.floor((Date.now() - ms) / 86400000)) : 0;
}

// 상태와 작성 시각만 읽는다. 시각이 없는 옛 대기 문서도 건수에 포함한다.
async function readApprovalTotals(apt, transaction) {
  const query = apt.collection("approvals").select("status", "vpStatus", "presStatus", "timestamp");
  const snap = await (transaction ? transaction.get(query) : query.get());
  let approvalPending = 0, approvalOldestAt = null;
  for (const doc of snap.docs) {
    const { status, vpStatus, presStatus, timestamp } = doc.data();
    if (status === "임시저장" || vpStatus === "반려" || presStatus === "반려" || (vpStatus === "승인" && presStatus === "승인")) continue;
    approvalPending++;
    const at = typeof timestamp?.toDate === "function" ? timestamp.toDate().toISOString() : null;
    if (at && (!approvalOldestAt || at < approvalOldestAt)) approvalOldestAt = at;
  }
  return { approvalPending, approvalOldestAt, approvalMaxWaitDays: approvalWaitDays(approvalOldestAt) };
}

module.exports = { approvalWaitDays, readApprovalTotals };
