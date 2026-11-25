const DOCUMENT_ID = /^[a-zA-Z0-9_-]{1,64}$/;

const isDocumentId = value => typeof value === "string" && DOCUMENT_ID.test(value);

async function verifyRequestUser(req, auth) {
  const header = req.headers.authorization;
  const bearer = typeof header === "string" && /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  if (!bearer) return null;
  try {
    return await auth.verifyIdToken(bearer[1], true); // 만료·폐기된 Firebase 세션을 거부한다.
  } catch {
    return null;
  }
}

const isOrgAccount = user => !user.mustChangePw && !user.aptId
  && user.role === "hq" && isDocumentId(user.orgId);
const isSiteStaff = user => !user.mustChangePw && user.role === "staff" && isDocumentId(user.aptId);
const isReadOnlyDeveloper = user => !user.mustChangePw && !user.aptId && user.role === "dev";

function orgSites(db, orgId) {
  return db.collection("orgs").doc(orgId).collection("buildings");
}

// 소속의 원본은 본사 아래 현장 연결 문서다. 수신함과 요약은 조회용이다.
async function readSiteMembership(db, orgId, aptId) {
  if (!isDocumentId(orgId) || !isDocumentId(aptId)) return null;
  const snap = await orgSites(db, orgId).doc(aptId).get();
  return snap.exists ? snap : null;
}

async function authorizedHqSite(db, user, aptId) {
  if (!isDocumentId(aptId)) return null;
  if (!isReadOnlyDeveloper(user) && !(isOrgAccount(user) && await readSiteMembership(db, user.orgId, aptId))) return null;
  return db.collection("apartments").doc(aptId);
}

module.exports = { isDocumentId, verifyRequestUser, isOrgAccount, isSiteStaff, isReadOnlyDeveloper,
  orgSites, readSiteMembership, authorizedHqSite };
