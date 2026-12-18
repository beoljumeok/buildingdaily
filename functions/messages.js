// B형 본사 소통. 기존 hq.js의 읽기 전용 관제 API와 분리한다.
// orgs/hqInbox/hqMessages Storage 경로는 기존 규칙의 default-deny, 서버만 접근한다.
// ★발송 때 수신 현장의 apartments/{aptId}.hqInboxAt 을 남긴다 — 소장 화면은 이 값이 있을 때만 이 함수를 부른다
//   (본사 없는 현장에 호출·오류 상자 0). 힌트일 뿐 권한이 아니다: 매 요청 orgs/{orgId}/buildings 로 다시 본다.
//   apartments/{aptId} 문서는 클라이언트 쓰기 규칙이 없어 서버(admin)만 쓴다.
// ★회사 기준(kind 'standard' · 2026-11-18) — 본사 규정·양식을 '판'으로 쌓는다. 한 판 = 메시지 하나(보낸 뒤 안 고친다),
//   같은 key 의 판들이 한 기준이고 가장 최근 판이 지금 기준이다. 현장별 열람 시각이 '기준이 현장까지 갔나'의 증거다.
//   ponytail: 판은 보낼 때 현장에 퍼진다 — 나중에 본사에 붙은 현장은 그 뒤 판부터 받는다(필요하면 새 판으로 다시 보낸다).
const { onRequest } = require('firebase-functions/https');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { createHash } = require('node:crypto');
const logger = require('firebase-functions/logger');
const { isDocumentId, verifyRequestUser, isOrgAccount, isSiteStaff, readSiteMembership } = require('./appAccess');
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// 업무지시 '완료 시 제출'(12-03 골조 확정) — 본사가 보낼 때 고른다. ★public/js/features/workflow.js REQUIRE 와 한 쌍
//   ponytail: '회사 양식으로 제출'은 제출 방식이 안 정해져 뺐다 — 정해지면 여기와 화면 REQUIRE 에 함께 더한다.
const REQUIRE = ['photo', 'log', 'approval'];
const IMAGE = new Set(['image/jpeg', 'image/png']);
// 회신 한 건이 더하는 제출 수 — 사진 = 회신에 올린 사진 + 연결한 일지의 사진(서버가 문서를 읽어 센 값 · 같은 일지의 줄 여럿이어도 일지째 한 번)
//   ★화면 workflow.js evidenceNote 와 같은 셈
const evidenceOf = (files, links) => ({
    photo: files.filter(f => IMAGE.has(f.mime)).length + [...new Map(links.map(l => [l.collection + '/' + l.id, l.photos || 0])).values()].reduce((a, b) => a + b, 0),
    log: links.filter(l => l.collection === 'workLogs').length,
    approval: links.filter(l => l.collection === 'approvals').length,
});
// 일지 본문의 '비어 있지 않은 줄' — 회신이 고른 줄 번호의 기준. 화면(workflow.js logLines)과 같은 셈
const logLines = content => String(content || '').split(/\r?\n/).map(s => s.trim().replace(/^[-·•*]\s*/, '')).filter(Boolean);
// 새 본사 기능(회사 기준 올리기 · 지시 '본사 확인' · 기한 지남 표시)을 먼저 여는 본사 — 데모·QA 먼저(청사진 §9).
// 화면은 이 목록을 들고 있지 않고 서버 응답(canPublish · 메시지의 preview)으로만 안다. 운영 본사로 넓히는 건 따로 승인
const PREVIEW_ORGS = new Set(['demo-hq', 'qa-hq']);
// 교육·자격 기한 — 주기(개월). 0 = 한 번만
const DUTY_CYCLES = [0, 6, 12, 24, 36, 60];
// 기한이 보낸 업무지시의 정해진 id — 같은 회차를 두 번 보내도 하나(create 의 멱등성). ★public/js/features/workflow.js dutyMessageId 와 한 쌍
const dutyMessageId = (dutyId, due) => `duty_${dutyId}_${due}`;
// 'YYYY-MM-DD' 에 k개월 — 월말 보정(1월 31일 + 1개월 = 2월 28/29일). workflow.js addMonths 와 같은 셈
function addMonths(date, k) {
    const [y, m, d] = date.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1 + k, 1));
    t.setUTCDate(Math.min(d, new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate()));
    return t.toISOString().slice(0, 10);
}
const ORIGINS = new Set(['https://buildingdaily-app.web.app', 'https://buildingdaily-app.firebaseapp.com', 'https://buildingdaily.co.kr', 'https://www.buildingdaily.co.kr', 'http://localhost:5000', 'http://localhost:5599']);
const fail = (status, message) => Object.assign(new Error(message), { status });
const iso = value => value?.toDate?.().toISOString() || null;
const hash = value => createHash('sha256').update(value).digest('hex');
const str = (value, max, required = false) => {
    if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw fail(400, '입력 내용과 길이를 확인해 주세요.');
    return value.trim();
};

// 목록/요약 DTO 에 필요한 필드만 선택 조회(body·files·replies 최대 800KB 제외 → 256MiB OOM 방지)
const SUMMARY_MASK = { fieldMask: ['orgId', 'title', 'kind', 'due', 'key', 'require', 'urgent', 'createdAt', 'receipts', 'recipientNames'] };

function dto(snap, aptId, summary = false) {
    const d = snap.data(), receipts = d.receipts || {};
    return { id: snap.id, orgId: d.orgId, title: d.title, ...(summary ? {} : { body: d.body }), kind: d.kind, due: d.due, ...(d.key ? { key: d.key } : {}), ...(PREVIEW_ORGS.has(d.orgId) ? { preview: true } : {}),
        ...(d.require?.length ? { require: d.require } : {}), ...(d.urgent ? { urgent: true } : {}),
        createdAt: iso(d.createdAt), ...(summary ? {} : { files: d.files || [] }),
        receipts: Object.fromEntries(Object.entries(receipts).filter(([id]) => !aptId || id === aptId).map(([id, r]) => [id, { readAt: iso(r.readAt), status: r.status, checkedAt: iso(r.checkedAt), ...(r.evidence ? { evidence: r.evidence } : {}), ...(r.reviseAt ? { reviseAt: iso(r.reviseAt) } : {}) }])),
        ...(summary ? {} : { replies: (d.replies || []).filter(r => !aptId || r.aptId === aptId) }),
        recipientNames: aptId ? { [aptId]: d.recipientNames?.[aptId] || aptId } : d.recipientNames };
}

// 크기·확장자·파일 서명을 함께 검사. 영구 공개 URL은 만들지 않는다.
function decodeFiles(values) {
    if (values === undefined) return [];
    if (!Array.isArray(values) || values.length > 5) throw fail(400, '첨부는 5개까지 가능합니다.');
    let total = 0;
    return values.map(f => {
        // 경로 구분자·제어 문자(줄바꿈 등)는 '_' 로 — 다운로드 헤더에 섞이지 않게.
        //   ★정규식으로 쓰지 않는다: functions 배포 전 lint(no-control-regex)가 배포를 막는다(10-09 실제로 막힘).
        const name = [...str(f?.name, 160, true)].map(ch => ch === '/' || ch === '\\' || ch.charCodeAt(0) < 32 ? '_' : ch).join('');
        if (typeof f.data !== 'string' || f.data.length > 8000000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(f.data)) throw fail(400, '첨부 형식이 올바르지 않습니다.');
        const bytes = Buffer.from(f.data, 'base64'); total += bytes.length;
        if (!bytes.length || total > 6 * 1024 * 1024) throw fail(400, '첨부 전체 크기는 6MB까지 가능합니다.');
        const ext = name.split('.').at(-1).toLowerCase();
        const magic = bytes.subarray(0, 8);
        let mime;
        if (ext === 'pdf' && magic.subarray(0, 5).toString() === '%PDF-') mime = 'application/pdf';
        if (['xlsx', 'docx'].includes(ext) && magic[0] === 0x50 && magic[1] === 0x4b) mime = ext === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        if (['jpg', 'jpeg'].includes(ext) && magic[0] === 0xff && magic[1] === 0xd8 && magic[2] === 0xff) mime = 'image/jpeg';
        if (ext === 'png' && magic.toString('hex') === '89504e470d0a1a0a') mime = 'image/png';
        // 한글 문서 — 회사 규정·양식이 대개 이것이다(회사 기준 11-18). 받기만 하고 브라우저에서 열지 않는다(첨부로 내려받기)
        if (ext === 'hwpx' && magic[0] === 0x50 && magic[1] === 0x4b) mime = 'application/hwp+zip';
        if (ext === 'hwp' && magic.toString('hex') === 'd0cf11e0a1b11ae1') mime = 'application/x-hwp';
        if (!mime) throw fail(400, 'PDF·XLSX·DOCX·HWP·HWPX·JPG·PNG 파일만 첨부할 수 있습니다.');
        return { name, mime, size: bytes.length, digest: hash(bytes), bytes };
    });
}

async function storeFiles(files, orgId, id, requestId) {
    const bucket = getStorage().bucket();
    return Promise.all(files.map(async f => {
        const path = `hqMessages/${orgId}/${id}/${requestId}_${f.digest}`;
        await bucket.file(path).save(f.bytes, { resumable: false, metadata: { contentType: f.mime, cacheControl: 'private,no-store' } });
        return { name: f.name, mime: f.mime, size: f.size, path };
    }));
}

async function loadMessage(db, me, input) {
    if (!isDocumentId(input.id)) throw fail(400, '메시지 정보가 올바르지 않습니다.');
    let orgId = me.orgId;
    if (me.role === 'staff') {
        const entry = await db.doc(`hqInbox/${me.aptId}/messages/${input.id}`).get();
        if (!entry.exists) throw fail(404, '메시지를 찾을 수 없습니다.');
        orgId = entry.data().orgId;
    }
    if (!isDocumentId(orgId)) throw fail(403, '접근 권한이 없습니다.');
    if (me.role === 'staff' && !await readSiteMembership(db, orgId, me.aptId)) throw fail(403, '현장 소속을 확인할 수 없습니다.');
    const ref = db.doc(`orgs/${orgId}/messages/${input.id}`), snap = await ref.get();
    if (!snap.exists) throw fail(404, '메시지를 찾을 수 없습니다.');
    if (me.role === 'staff' && !snap.data().receipts?.[me.aptId]) throw fail(403, '현장 소속을 확인할 수 없습니다.');
    return { ref, snap, orgId };
}

async function* receivedStandards(db, aptId, pageSize = 100) {
    const orgs = new Map();
    // 기준만 문서 ID 순서로 이어 읽는다. createdAt 복합 인덱스 없이 옛 판도 모두 확인한다.
    const query = db.collection(`hqInbox/${aptId}/messages`).where('kind', '==', 'standard').limit(pageSize);
    let page = await query.get();
    while (page.docs.length) {
        const refs = [];
        for (const entry of page.docs) {
            const orgId = entry.data().orgId;
            if (!orgs.has(orgId)) orgs.set(orgId, Boolean(await readSiteMembership(db, orgId, aptId)));
            if (orgs.get(orgId)) refs.push(db.doc(`orgs/${orgId}/messages/${entry.id}`));
        }
        if (refs.length) {
            for (const snap of await db.getAll(...refs, SUMMARY_MASK)) {
                const d = snap.data();
                if (d?.kind === 'standard' && d.key && d.receipts?.[aptId]) yield snap;
            }
        }
        if (page.docs.length < pageSize) return;
        page = await query.startAfter(page.docs.at(-1)).get();
    }
}

exports.hqMessages = onRequest({ region: ['us-central1', 'asia-northeast3'], invoker: 'public', timeoutSeconds: 60, memory: '256MiB' }, async (req, res) => {
    const origin = req.headers.origin;
    res.set('Cache-Control', 'private,no-store');
    if (origin && !ORIGINS.has(origin)) return res.status(403).json({ error: '허용되지 않은 접속 주소입니다.' });
    if (origin) { res.set('Access-Control-Allow-Origin', origin); res.set('Vary', 'Origin'); }
    res.set('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    res.set('Access-Control-Allow-Methods', 'POST');
    if (req.method === 'OPTIONS') return res.status(204).send('');
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST만 허용됩니다.' });
    const me = await verifyRequestUser(req, getAuth());
    if (!me) return res.status(401).json({ error: '로그인이 만료되었습니다. 다시 로그인해 주세요.' });
    if (!isOrgAccount(me) && !isSiteStaff(me)) return res.status(403).json({ error: '공지·업무지시 접근 권한이 없습니다.' });
    const input = req.body || {}, db = getFirestore();
    try {
        if (input.action === 'list') {
            const col = me.role === 'hq' ? db.collection(`orgs/${me.orgId}/messages`) : db.collection(`hqInbox/${me.aptId}/messages`);
            let query = col.orderBy('createdAt', 'desc');
            if (input.cursor) {
                if (!isDocumentId(input.cursor)) throw fail(400, '조회 범위가 올바르지 않습니다.');
                const cursor = await col.doc(input.cursor).get();
                if (!cursor.exists) throw fail(409, '목록이 변경되었습니다. 새로고침해 주세요.');
                query = query.startAfter(cursor);
            }
            const page = await query.limit(31).get(), messages = [];
            const slice = page.docs.slice(0, 30);
            if (me.role === 'hq') {
                for (const entry of slice) messages.push(dto(entry, null, true));
            } else {
                const member = new Map(), refs = [];
                for (const entry of slice) {
                    const orgId = entry.data().orgId;
                    if (!member.has(orgId)) member.set(orgId, Boolean(await readSiteMembership(db, orgId, me.aptId)));
                    if (member.get(orgId)) refs.push(db.doc(`orgs/${orgId}/messages/${entry.id}`));
                }
                for (const snap of refs.length ? await db.getAll(...refs, SUMMARY_MASK) : []) {
                    if (snap.exists && snap.data().receipts?.[me.aptId]) messages.push(dto(snap, me.aptId, true));
                }
            }
            // canPreview — 본사 작성 화면이 '완료 시 제출' 칸을 띄울지(화면이 본사 목록을 따로 들고 있지 않게 · standards 의 canPublish 와 같은 길)
            const result = { messages, cursor: page.docs.length > 30 ? page.docs[29].id : null, ...(me.role === 'hq' ? { canPreview: PREVIEW_ORGS.has(me.orgId) } : {}) };
            // ★최근 30건 밖으로 밀린 '아직 처리할 것'(안 읽은 알림 · 완료 안 된 업무지시)도 첫 화면에 돌려준다(QA 12-01 §6).
            //   미완료 지시 1건 뒤에 공지 32건이 오자 현장 홈은 '새로 확인할 본사 알림이 없습니다', 목록은 '모두 처리함'이었다.
            //   받은 알림(hqInbox)엔 종류·처리 상태가 없어 원본을 읽어 가른다.
            //   ponytail: 그 뒤 300건까지만 훑는다 — 더 오래된 미결은 '이전 알림 더 보기'로. 넘치면 hqInbox 에 open 표시를 두는 쪽으로.
            if (me.role === 'staff' && !input.cursor && page.docs.length > 30) {
                const older = [], member = new Map(), refs = [];
                const rest = (await col.orderBy('createdAt', 'desc').startAfter(page.docs[29]).limit(300).get()).docs;
                for (const entry of rest) {
                    if (entry.data().kind === 'standard') continue;   // 회사 기준은 '회사 기준 보기'가 따로 찾는다
                    const orgId = entry.data().orgId;
                    if (!member.has(orgId)) member.set(orgId, Boolean(await readSiteMembership(db, orgId, me.aptId)));
                    if (member.get(orgId)) refs.push(db.doc(`orgs/${orgId}/messages/${entry.id}`));
                }
                for (const snap of refs.length ? await db.getAll(...refs, SUMMARY_MASK) : []) {
                    const r = snap.exists ? snap.data().receipts?.[me.aptId] : null;
                    if (r && (!r.readAt || (snap.data().kind === 'task' && r.status !== 'done'))) older.push(dto(snap, me.aptId, true));
                }
                result.older = older;
            }
            if (me.role === 'staff' && !input.cursor) {
                // 최근 알림에 없으면 기준 전용 조회에서 현재 소속에 받은 판이 있는지만 확인한다.
                result.hasStandards = messages.some(m => m.kind === 'standard' && m.key) ||
                    !(await receivedStandards(db, me.aptId, 20).next()).done;
            }
            return res.json(result);
        }
        if (input.action === 'standards') {
            // 기준마다 가장 최근 판. 현장은 자기에게 온 판 중 최근 것만, 본사는 판 수와 판 목록까지
            const snaps = me.role === 'hq'
                ? (await db.collection(`orgs/${me.orgId}/messages`).where('kind', '==', 'standard').get()).docs
                : receivedStandards(db, me.aptId);
            const groups = new Map();
            for await (const snap of snaps) {
                const m = dto(snap, me.role === 'staff' ? me.aptId : null, true);
                if (!m.key) continue;
                if (!groups.has(m.key)) groups.set(m.key, []);
                groups.get(m.key).push(m);
            }
            const newest = (a, b) => String(b.createdAt).localeCompare(String(a.createdAt));
            const standards = [...groups.values()].map(v => v.sort(newest))
                .map(v => ({ key: v[0].key, latest: v[0], count: v.length, ...(me.role === 'hq' ? { versions: v.map(x => ({ id: x.id, title: x.title, createdAt: x.createdAt })) } : {}) }))
                .sort((a, b) => newest(a.latest, b.latest));
            // 올리기 버튼은 이 값으로만 뜬다 — 화면이 본사 목록을 따로 들고 있지 않게
            return res.json({ standards, canPublish: me.role === 'hq' && PREVIEW_ORGS.has(me.orgId) });
        }
        if (['duties', 'dutySave', 'dutyNext', 'dutyStop'].includes(input.action)) {
            // 교육·자격 기한(11-18) — 본사가 반복 기한을 적어 두고, 기한 전에 업무지시로 현장에 내려보낸다.
            //   보낸 지시는 정해진 id(duty_{기한id}_{기한일})라 두 번 눌러도 하나이고, 목록은 그 id 로 지시의 처리 상태를 붙인다.
            //   사람 이름·자격번호는 받지 않는다(개인정보 — 청사진 §7-5). 자동 발송(예약 함수)은 아직 — 본사가 '보내기'를 누른다.
            if (me.role !== 'hq' || !PREVIEW_ORGS.has(me.orgId)) throw fail(403, '교육·자격 기한은 아직 열리지 않았습니다.');
            const col = db.collection(`orgs/${me.orgId}/duties`);
            if (input.action === 'duties') {
                const docs = (await col.where('archived', '==', false).limit(200).get()).docs;
                const msgRefs = docs.map(d => db.doc(`orgs/${me.orgId}/messages/${dutyMessageId(d.id, d.data().nextDue)}`));
                const msgSnaps = msgRefs.length ? await db.getAll(...msgRefs, SUMMARY_MASK) : [];
                const duties = docs.map((d, idx) => {
                    const v = d.data(), msg = msgSnaps[idx];
                    return { id: d.id, title: v.title, note: v.note || '', cycleMonths: v.cycleMonths, nextDue: v.nextDue, aptIds: v.aptIds || [], sent: msg?.exists ? dto(msg, null, true) : null };
                });
                duties.sort((a, b) => a.nextDue.localeCompare(b.nextDue));
                return res.json({ duties });
            }
            if (!isDocumentId(input.id)) throw fail(400, '기한 정보가 올바르지 않습니다.');
            const ref = col.doc(input.id);
            if (input.action === 'dutySave') {
                const title = str(input.title, 100, true), note = str(input.note || '', 2000), nextDue = str(input.nextDue || '', 10);
                if (!DATE.test(nextDue) || addMonths(nextDue, 0) !== nextDue) throw fail(400, '다음 기한을 확인해 주세요.');
                if (!DUTY_CYCLES.includes(input.cycleMonths)) throw fail(400, '주기를 골라 주세요.');
                const ids = [...new Set(Array.isArray(input.aptIds) ? input.aptIds : [])];
                if (!ids.length || ids.length > 60 || ids.some(id => !isDocumentId(id))) throw fail(400, '대상 현장을 골라 주세요.');
                for (const id of ids) if (!await readSiteMembership(db, me.orgId, id)) throw fail(403, '소속 현장만 고를 수 있습니다.');
                const old = await ref.get();
                await ref.set({ title, note, nextDue, cycleMonths: input.cycleMonths, aptIds: ids, archived: false, uid: me.uid, updatedAt: FieldValue.serverTimestamp(),
                    ...(old.exists ? {} : { createdAt: FieldValue.serverTimestamp() }) }, { merge: true });
                return res.json({ id: ref.id });
            }
            const snap = await ref.get();
            if (!snap.exists || snap.data().archived) throw fail(404, '기한을 찾을 수 없습니다.');
            // 다음 회차 — 주기만큼 넘긴다(월말 보정). 한 번짜리는 끝낸다. 보낸 지시는 그대로 남는다(기록은 지우지 않는다)
            // ★화면이 본 회차(from)일 때만 넘긴다 (QA 12-01 §6). 두 창이 같은 회차에서 각각 누르면 두 번 넘어가
            //   2027-08-31 → 2028-02-29 → 2028-08-29 로 2월 회차를 건너뛰었다. 트랜잭션 안에서 대조한다.
            //   ponytail: from 이 없는 옛 탭(배포 전에 열어 둔 화면)은 예전처럼 넘긴다 — 새로고침하면 사라진다.
            if (input.action === 'dutyNext') {
                const from = input.from == null ? null : str(input.from, 10);
                if (from !== null && !DATE.test(from)) throw fail(400, '기한 정보가 올바르지 않습니다.');
                await db.runTransaction(async tx => {
                    const cur = await tx.get(ref);
                    if (!cur.exists || cur.data().archived) throw fail(404, '기한을 찾을 수 없습니다.');
                    const v = cur.data();
                    if (from !== null && v.nextDue !== from) throw fail(409, '이미 다음 회차로 넘어갔어요. 목록을 다시 열어 확인해 주세요.');
                    tx.update(ref, v.cycleMonths ? { nextDue: addMonths(v.nextDue, v.cycleMonths), updatedAt: FieldValue.serverTimestamp() } : { archived: true, updatedAt: FieldValue.serverTimestamp() });
                });
                return res.json({ ok: true });
            }
            await ref.update({ archived: true, updatedAt: FieldValue.serverTimestamp() });   // dutyStop — 그만 챙김(지우지 않고 숨김)
            return res.json({ ok: true });
        }
        if (input.action === 'create') {
            if (me.role !== 'hq') throw fail(403, '본사만 발송할 수 있습니다.');
            if (!isDocumentId(input.requestId) || !['notice', 'task', 'standard'].includes(input.kind)) throw fail(400, '발송 정보가 올바르지 않습니다.');
            const standard = input.kind === 'standard';
            if (standard && !PREVIEW_ORGS.has(me.orgId)) throw fail(403, '회사 기준은 아직 열리지 않았습니다.');
            const title = str(input.title, 200, true), body = str(input.body, 6000, true), due = str(input.due || '', 10);
            if (due && (!DATE.test(due) || !Number.isFinite(Date.parse(due)) || new Date(due).toISOString().slice(0, 10) !== due)) throw fail(400, '기한이 올바르지 않습니다.');
            if (standard && due) throw fail(400, '회사 기준에는 기한을 두지 않습니다.');
            // 새 기준이면 key = 이 요청 id, 새 판이면 그 기준의 key — 같은 본사에 실제로 있는 기준이어야 한다
            const key = standard ? String(input.key || input.requestId) : '';
            if (standard && !isDocumentId(key)) throw fail(400, '발송 정보가 올바르지 않습니다.');
            if (standard && key !== input.requestId && (await db.collection(`orgs/${me.orgId}/messages`).where('key', '==', key).limit(1).get()).empty) throw fail(400, '새 판을 올릴 기준을 찾을 수 없습니다.');
            // 완료 시 제출 — 업무지시만, 새 기능을 여는 본사만. 없으면 예전 지시와 같다('확인'만)
            const asked = input.require === undefined ? [] : input.require;   // ★이름을 require 로 두지 말 것 — CJS 의 require 를 가린다
            if (!Array.isArray(asked) || asked.some(v => !REQUIRE.includes(v))) throw fail(400, '완료 시 제출 항목이 올바르지 않습니다.');
            const required = REQUIRE.filter(v => asked.includes(v));
            if (required.length && (input.kind !== 'task' || !PREVIEW_ORGS.has(me.orgId))) throw fail(400, '완료 시 제출은 업무지시에만 둘 수 있습니다.');
            // 긴급(12-06 · 메일 제목의 '(긴급)' 머리표처럼) — 업무지시만, 새 기능을 여는 본사만. 화면 표시뿐 — 알림을 따로 보내지 않는다
            //   ponytail: 카톡·휴대폰 알림 없음(먼저 보내는 장치가 없다). 필요하면 알림톡 계약 뒤 여기서 보낸다
            if (input.urgent !== undefined && typeof input.urgent !== 'boolean') throw fail(400, '긴급 표시가 올바르지 않습니다.');
            const urgent = input.urgent === true;
            if (urgent && (input.kind !== 'task' || !PREVIEW_ORGS.has(me.orgId))) throw fail(400, '긴급은 업무지시에만 둘 수 있습니다.');
            if (!Array.isArray(input.aptIds) || input.aptIds.length > 60) throw fail(400, '발송 대상은 60곳까지 선택할 수 있습니다.');
            const ids = [...new Set(input.aptIds)];
            if (!ids.length || ids.some(id => !isDocumentId(id))) throw fail(400, '발송 대상을 선택해 주세요.');
            const names = {};
            for (const id of ids) {
                const memberDoc = await readSiteMembership(db, me.orgId, id);
                if (!memberDoc) throw fail(403, '소속 현장에만 발송할 수 있습니다.');
                names[id] = String(memberDoc.data()?.name || id).slice(0, 200);
            }
            const decoded = decodeFiles(input.files), ref = db.doc(`orgs/${me.orgId}/messages/${input.requestId}`);
            // 공지·업무지시의 지문은 예전 그대로(key 없음) — 배포를 넘는 재시도가 409 로 바뀌지 않게
            const fingerprint = hash(JSON.stringify({ title, body, due, kind: input.kind, ids: ids.sort(), files: decoded.map(f => [f.name, f.digest]), ...(standard ? { key } : {}), ...(required.length ? { required } : {}), ...(urgent ? { urgent } : {}) }));
            const old = await ref.get();
            if (old.exists) {
                if (old.data().uid !== me.uid || old.data().fingerprint !== fingerprint) throw fail(409, '동일 요청의 내용이 변경되었습니다. 새 요청으로 보내 주세요.');
                return res.json({ id: ref.id });
            }
            const files = await storeFiles(decoded, me.orgId, ref.id, input.requestId);
            await db.runTransaction(async tx => {
                const current = await tx.get(ref);
                if (current.exists) {
                    if (current.data().uid !== me.uid || current.data().fingerprint !== fingerprint) throw fail(409, '발송 요청이 충돌했습니다.');
                    return;
                }
                const data = { orgId: me.orgId, uid: me.uid, fingerprint, title, body, kind: input.kind, due, files, ...(standard ? { key } : {}), ...(required.length ? { require: required } : {}), ...(urgent ? { urgent: true } : {}),
                    createdAt: FieldValue.serverTimestamp(), recipientNames: names,
                    receipts: Object.fromEntries(ids.map(id => [id, { readAt: null, status: 'pending' }])), replies: [] };
                tx.set(ref, data);
                ids.forEach(aptId => {
                    // 회사 기준만 kind 를 남긴다 — 현장이 기준 목록을 수신함 전체를 훑지 않고 찾게(옛 항목은 kind 가 없어 저절로 빠진다)
                    tx.set(db.doc(`hqInbox/${aptId}/messages/${ref.id}`), { orgId: me.orgId, createdAt: FieldValue.serverTimestamp(), ...(standard ? { kind: 'standard' } : {}) });
                    tx.set(db.doc(`apartments/${aptId}`), { hqInboxAt: FieldValue.serverTimestamp() }, { merge: true });
                });
            });
            return res.json({ id: ref.id });
        }
        const { ref, snap, orgId } = await loadMessage(db, me, input);
        if (input.action === 'detail') return res.json({ message: dto(snap, me.role === 'staff' ? me.aptId : null) });
        if (input.action === 'linked') {
            const reply = (snap.data().replies || []).find(r => r.id === input.replyId && (me.role === 'hq' || r.aptId === me.aptId));
            // linkIndex — 한 회신에 연결이 여럿일 때(12-03). 옛 회신은 link 하나뿐이라 0번 = link
            const links = reply?.links || (reply?.link ? [reply.link] : []);
            const pick = input.linkIndex === undefined ? 0 : input.linkIndex;
            if (!Number.isInteger(pick) || !links[pick] || !await readSiteMembership(db, orgId, reply.aptId)) throw fail(403, '연결 기록의 현장 소속을 확인할 수 없습니다.');
            const { collection, id, line } = links[pick];
            if (!['workLogs', 'approvals'].includes(collection) || !isDocumentId(id)) throw fail(400, '연결 기록이 올바르지 않습니다.');
            const linked = await db.doc(`apartments/${reply.aptId}/${collection}/${id}`).get();
            if (!linked.exists || (collection === 'approvals' && linked.data().status === '임시저장')) throw fail(404, '연결 기록을 찾을 수 없습니다.');
            const d = linked.data(), raw = d.rawData || {};
            // 순수 텍스트만 제공. 결재 HTML·원본 다운로드 URL은 반환하지 않는다.
            return res.json({ record: { title: collection === 'workLogs' ? '업무일지' : String(d.title || ''), date: String(d.date || ''), ...(Number.isInteger(line) ? { line } : {}),
                content: String(collection === 'workLogs' ? d.content || '' : raw.docPurpose || raw.expNote || raw.what || ''),
                blocks: plainBlocks(raw.docBodyBlocks?.length ? raw.docBodyBlocks : raw.bodyBlocks) } });
        }
        if (input.action === 'file') {
            const data = snap.data(), files = [...(data.files || []), ...(data.replies || []).filter(r => me.role === 'hq' || r.aptId === me.aptId).flatMap(r => r.files || [])];
            if (!Number.isInteger(input.index) || !files[input.index]) throw fail(400, '첨부 정보가 올바르지 않습니다.');
            const f = files[input.index];
            if (!f.path.startsWith(`hqMessages/${orgId}/${snap.id}/`)) throw fail(403, '첨부 경로가 올바르지 않습니다.');
            const file = getStorage().bucket().file(f.path), [metadata] = await file.getMetadata();
            if (Number(metadata.size) > 6 * 1024 * 1024) throw fail(400, '첨부 크기가 너무 큽니다.');
            const [bytes] = await file.download();
            res.set('Content-Type', f.mime); res.set('X-Content-Type-Options', 'nosniff');
            res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
            return res.send(bytes);
        }
        if (input.action === 'check') {
            // 본사 '확인 완료' — 현장이 '처리 완료'로 회신한 업무지시를 본사가 봤다는 표시. 반려·재제출은 없다(청사진 원칙 2 — 감독이 아니라 지원)
            if (me.role !== 'hq' || !PREVIEW_ORGS.has(orgId)) throw fail(403, '허용되지 않은 작업입니다.');
            if (!isDocumentId(input.aptId)) throw fail(400, '현장 정보가 올바르지 않습니다.');
            await db.runTransaction(async tx => {
                const d = (await tx.get(ref)).data(), r = d?.receipts?.[input.aptId];
                if (d?.kind !== 'task' || !r) throw fail(400, '확인할 업무지시가 아닙니다.');
                if (r.status !== 'done') throw fail(409, '현장이 처리 완료로 회신한 뒤에 확인할 수 있습니다.');
                if (r.checkedAt) return;   // 두 번 눌러도 처음 시각 그대로
                tx.update(ref, { receipts: { ...d.receipts, [input.aptId]: { ...r, checkedAt: FieldValue.serverTimestamp(), checkedBy: me.uid } } });
            });
            return res.json({ ok: true });
        }
        if (input.action === 'revise') {
            // 보완 요청(12-06) — 현장이 '완료'로 보냈는데 모자랄 때 본사가 사유를 적어 되돌린다(메일의 '(수정)' 재안내처럼).
            //   그 현장만 '진행중'으로 · 본사 확인 지움 · 사유는 처리 기록(replies)에 본사 줄로 남긴다(지우지 않는다).
            //   reviseAt = 본사가 되돌린 시각(사실). '보완 중'인지는 화면이 status 와 함께 셈한다 — 현장이 다시 완료하면 저절로 풀린다(관문 4)
            if (me.role !== 'hq' || !PREVIEW_ORGS.has(orgId)) throw fail(403, '허용되지 않은 작업입니다.');
            if (!isDocumentId(input.aptId) || !isDocumentId(input.requestId)) throw fail(400, '현장 정보가 올바르지 않습니다.');
            const text = str(input.text, 500, true);
            await db.runTransaction(async tx => {
                const d = (await tx.get(ref)).data(), r = d?.receipts?.[input.aptId], replies = [...(d?.replies || [])];
                if (d?.kind !== 'task' || !r) throw fail(400, '보완 요청할 업무지시가 아닙니다.');
                const old = replies.find(x => x.id === input.requestId);
                if (old) { if (old.text !== text || old.aptId !== input.aptId) throw fail(409, '동일 요청의 내용이 변경되었습니다.'); return; }   // 두 번 눌러도 하나
                if (r.status !== 'done') throw fail(409, '현장이 처리 완료로 회신한 뒤에 보완 요청할 수 있습니다.');
                if (replies.length >= 100) throw fail(400, '회신은 메시지당 100개까지 가능합니다. 새 업무지시를 요청해 주세요.');
                replies.push({ id: input.requestId, aptId: input.aptId, uid: me.uid, by: 'hq', text, status: 'revise', at: new Date().toISOString(), link: null, files: [] });
                const receipt = { ...r, status: 'progress', reviseAt: FieldValue.serverTimestamp() };
                delete receipt.checkedAt; delete receipt.checkedBy;
                tx.update(ref, { receipts: { ...d.receipts, [input.aptId]: receipt }, replies });
            });
            return res.json({ ok: true });
        }
        if (!['read', 'reply'].includes(input.action) || me.role !== 'staff') throw fail(403, '허용되지 않은 작업입니다.');
        let reply;
        if (input.action === 'reply') {
            if (!isDocumentId(input.requestId) || !['comment', 'progress', 'done'].includes(input.status)) throw fail(400, '회신 상태가 올바르지 않습니다.');
            // 회사 기준은 처리할 일이 아니라 지킬 기준이다 — 질문(댓글)만 받는다. 확인은 '읽음'으로 남는다
            if (snap.data().kind === 'standard' && input.status !== 'comment') throw fail(400, '회사 기준에는 질문만 남길 수 있습니다.');
            const text = str(input.text, 4000, true);
            // 받은 객체를 통째로 저장하지 않는다 — 검사한 칸만 남긴다.
            //   links(12-03) = '내 기록에서 가져오기' — 일지는 줄 번호(line)까지. 옛 화면이 보내는 link 하나도 그대로 받는다
            const asked = Array.isArray(input.links) ? input.links : input.link ? [input.link] : [];
            if (asked.length > 10) throw fail(400, '연결할 기록은 10개까지 고를 수 있습니다.');
            const links = [];
            for (const l of asked) {
                if (!['workLogs', 'approvals'].includes(l?.collection) || !isDocumentId(l.id)) throw fail(400, '연결할 기록이 올바르지 않습니다.');
                const record = await db.doc(`apartments/${me.aptId}/${l.collection}/${l.id}`).get();
                if (!record.exists || (l.collection === 'approvals' && record.data().status === '임시저장')) throw fail(400, '공유 가능한 기록을 확인해 주세요.');
                const out = { collection: l.collection, id: l.id };
                if (l.collection === 'workLogs') {
                    const d = record.data(), lines = logLines(d.content);
                    if (l.line !== undefined) {
                        if (!Number.isInteger(l.line) || !lines[l.line]) throw fail(400, '연결할 일지 줄을 다시 골라 주세요.');
                        Object.assign(out, { line: l.line, text: lines[l.line].slice(0, 300), date: String(d.date || '') });
                    }
                    out.photos = Math.min((d.workPhotos || d.photos || []).length, 100);   // 현장이 보낸 수가 아니라 서버가 센 수
                }
                if (!links.some(x => x.collection === out.collection && x.id === out.id && x.line === out.line)) links.push(out);
            }
            const decoded = decodeFiles(input.files);
            // 지문은 예전 모양 그대로(link 하나) — 배포를 넘는 재시도가 409 로 바뀌지 않게. 여럿이면 links 로
            const fingerprint = hash(JSON.stringify({ text, status: input.status, ...(Array.isArray(input.links) ? { links: links.map(l => [l.collection, l.id, l.line ?? null]) } : { link: links[0] ? { collection: links[0].collection, id: links[0].id } : null }), files: decoded.map(f => [f.name, f.digest]) }));
            const files = await storeFiles(decoded, orgId, ref.id, input.requestId);
            reply = { id: input.requestId, aptId: me.aptId, uid: me.uid, text, status: input.status,
                // 배열 안에는 serverTimestamp를 쓸 수 없다. 서버에서 확인한 시각만 기록한다.
                // link = 첫 연결(옛 화면이 '연결된 업무일지 열기'를 그대로 그리게) · links = 전부
                at: new Date().toISOString(), link: links[0] || null, ...(links.length ? { links } : {}), files, fingerprint };
        }
        await db.runTransaction(async tx => {
            const current = await tx.get(ref), d = current.data();
            if (!d?.receipts?.[me.aptId]) throw fail(403, '수신 대상이 아닙니다.');
            const receipts = { ...d.receipts }, receipt = { ...receipts[me.aptId] };
            if (!receipt.readAt) receipt.readAt = FieldValue.serverTimestamp();
            const replies = [...(d.replies || [])];
            if (reply) {
                const old = replies.find(r => r.id === reply.id);
                if (old && (old.uid !== me.uid || old.fingerprint !== reply.fingerprint)) throw fail(409, '동일 회신 요청의 내용이 변경되었습니다.');
                if (!old) {
                    if (replies.length >= 100) throw fail(400, '회신은 메시지당 100개까지 가능합니다. 새 업무지시를 요청해 주세요.');
                    replies.push(reply);
                    if (input.status !== 'comment') { receipt.status = input.status; delete receipt.checkedAt; delete receipt.checkedBy; }   // 새 상태 보고 = 옛 본사 확인 무효
                    // 제출 수는 회신마다 더한다(사실의 합 — 실패·미확인 상태가 아니다). 본사 목록이 회신 본문 없이 '제출 부족'을 가른다
                    if (d.require?.length) {
                        const add = evidenceOf(reply.files, reply.links || []), had = receipt.evidence || {};
                        receipt.evidence = Object.fromEntries(REQUIRE.map(k => [k, (had[k] || 0) + add[k]]));
                    }
                }
            }
            receipts[me.aptId] = receipt;
            if (Buffer.byteLength(JSON.stringify({ receipts, replies }), 'utf8') > 800000) throw fail(400, '회신 내용이 많습니다. 새 업무지시를 요청해 주세요.');
            tx.update(ref, { receipts, replies });
        });
        return res.json({ ok: true });
    } catch (error) {
        if (!error.status) logger.error('hq_messages_failed', { action: input.action, uid: me.uid, message: error.message });
        return res.status(error.status || 500).json({ error: error.status ? error.message : '처리하지 못했습니다. 입력 내용을 유지한 채 다시 시도해 주세요.' });
    }
});

function plainBlocks(value) {
    return (Array.isArray(value) ? value : []).slice(0, 30).flatMap(b => {
        if (b?.type === 'text') return [{ type: 'text', text: String(b.text || '').slice(0, 20000) }];
        if (b?.type === 'table' && Array.isArray(b.rows)) return [{ type: 'table', rows: b.rows.slice(0, 150).filter(Array.isArray).map(r => r.slice(0, 60).map(c => String(c || '').slice(0, 4000))),
            // 합친 칸·정렬·굵게·열 폭 — 모양만(화면이 같은 검사를 다시 거친다). 60열은 documentBlocks.js LIMIT_COLS 와 한 쌍
            widths: (Array.isArray(b.widths) ? b.widths : []).slice(0, 60).map(Number).filter(Number.isFinite),
            merges: (Array.isArray(b.merges) ? b.merges : []).slice(0, 2000).filter(m => Array.isArray(m) && m.length === 4 && m.every(Number.isInteger)),
            fmt: Object.fromEntries(Object.entries(b.fmt && typeof b.fmt === 'object' ? b.fmt : {}).slice(0, 5000).map(([k, v]) => [String(k).slice(0, 9), { ...(['left', 'center', 'right'].includes(v?.a) ? { a: v.a } : {}), ...(v?.b === true ? { b: true } : {}) }])) }];
        // 본문 사진은 주소를 내보내지 않는다(이 경로는 순수 텍스트만) — 자리와 설명만
        if (b?.type === 'image') return [{ type: 'image', caption: String(b.caption || '').slice(0, 500) }];
        return [];
    });
}
