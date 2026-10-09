// B형 본사 소통. 기존 hq.js의 읽기 전용 관제 API와 분리한다.
// orgs/hqInbox/hqMessages Storage 경로는 기존 규칙의 default-deny, 서버만 접근한다.
// ★발송 때 수신 현장의 apartments/{aptId}.hqInboxAt 을 남긴다 — 소장 화면은 이 값이 있을 때만 이 함수를 부른다
//   (본사 없는 현장에 호출·오류 상자 0). 힌트일 뿐 권한이 아니다: 매 요청 orgs/{orgId}/buildings 로 다시 본다.
//   apartments/{aptId} 문서는 클라이언트 쓰기 규칙이 없어 서버(admin)만 쓴다.
const { onRequest } = require('firebase-functions/https');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { createHash } = require('node:crypto');
const logger = require('firebase-functions/logger');
const ID = /^[a-zA-Z0-9_-]{1,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ORIGINS = new Set(['https://buildingdaily-app.web.app', 'https://buildingdaily-app.firebaseapp.com', 'https://buildingdaily.co.kr', 'https://www.buildingdaily.co.kr', 'http://localhost:5000', 'http://localhost:5599']);
const fail = (status, message) => Object.assign(new Error(message), { status });
const iso = value => value?.toDate?.().toISOString() || null;
const hash = value => createHash('sha256').update(value).digest('hex');
const str = (value, max, required = false) => {
    if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw fail(400, '입력 내용과 길이를 확인해 주세요.');
    return value.trim();
};

async function member(db, orgId, aptId) {
    if (!ID.test(orgId) || !ID.test(aptId)) return false;
    return (await db.doc(`orgs/${orgId}/buildings/${aptId}`).get()).exists;
}

function dto(snap, aptId, summary = false) {
    const d = snap.data(), receipts = d.receipts || {};
    return { id: snap.id, orgId: d.orgId, title: d.title, ...(summary ? {} : { body: d.body }), kind: d.kind, due: d.due,
        createdAt: iso(d.createdAt), ...(summary ? {} : { files: d.files || [] }),
        receipts: Object.fromEntries(Object.entries(receipts).filter(([id]) => !aptId || id === aptId).map(([id, r]) => [id, { readAt: iso(r.readAt), status: r.status }])),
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
        if (!mime) throw fail(400, 'PDF·XLSX·DOCX·JPG·PNG 파일만 첨부할 수 있습니다.');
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
    if (!ID.test(input.id || '')) throw fail(400, '메시지 정보가 올바르지 않습니다.');
    let orgId = me.orgId;
    if (me.role === 'staff') {
        const entry = await db.doc(`hqInbox/${me.aptId}/messages/${input.id}`).get();
        if (!entry.exists) throw fail(404, '메시지를 찾을 수 없습니다.');
        orgId = entry.data().orgId;
    }
    if (!ID.test(orgId || '')) throw fail(403, '접근 권한이 없습니다.');
    const ref = db.doc(`orgs/${orgId}/messages/${input.id}`), snap = await ref.get();
    if (!snap.exists) throw fail(404, '메시지를 찾을 수 없습니다.');
    if (me.role === 'staff' && (!snap.data().receipts?.[me.aptId] || !await member(db, orgId, me.aptId))) throw fail(403, '현장 소속을 확인할 수 없습니다.');
    return { ref, snap, orgId };
}

exports.hqMessages = onRequest({ invoker: 'public', timeoutSeconds: 60, memory: '256MiB' }, async (req, res) => {
    const origin = req.headers.origin;
    res.set('Cache-Control', 'private,no-store');
    if (origin && !ORIGINS.has(origin)) return res.status(403).json({ error: '허용되지 않은 접속 주소입니다.' });
    if (origin) { res.set('Access-Control-Allow-Origin', origin); res.set('Vary', 'Origin'); }
    res.set('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    res.set('Access-Control-Allow-Methods', 'POST');
    if (req.method === 'OPTIONS') return res.status(204).send('');
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST만 허용됩니다.' });
    let me;
    try { me = await getAuth().verifyIdToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''), true); }
    catch { return res.status(401).json({ error: '로그인이 만료되었습니다. 다시 로그인해 주세요.' }); }
    if (me.mustChangePw || !((me.role === 'hq' && ID.test(me.orgId || '')) || (me.role === 'staff' && ID.test(me.aptId || '')))) return res.status(403).json({ error: '공지·업무지시 접근 권한이 없습니다.' });
    const input = req.body || {}, db = getFirestore();
    try {
        if (input.action === 'list') {
            const col = me.role === 'hq' ? db.collection(`orgs/${me.orgId}/messages`) : db.collection(`hqInbox/${me.aptId}/messages`);
            let query = col.orderBy('createdAt', 'desc');
            if (input.cursor) {
                if (!ID.test(input.cursor)) throw fail(400, '조회 범위가 올바르지 않습니다.');
                const cursor = await col.doc(input.cursor).get();
                if (!cursor.exists) throw fail(409, '목록이 변경되었습니다. 새로고침해 주세요.');
                query = query.startAfter(cursor);
            }
            const page = await query.limit(31).get(), messages = [];
            for (const entry of page.docs.slice(0, 30)) {
                if (me.role === 'hq') messages.push(dto(entry, null, true));
                else {
                    const orgId = entry.data().orgId;
                    if (!await member(db, orgId, me.aptId)) continue;
                    const snap = await db.doc(`orgs/${orgId}/messages/${entry.id}`).get();
                    if (snap.exists && snap.data().receipts?.[me.aptId]) messages.push(dto(snap, me.aptId, true));
                }
            }
            return res.json({ messages, cursor: page.docs.length > 30 ? page.docs[29].id : null });
        }
        if (input.action === 'create') {
            if (me.role !== 'hq') throw fail(403, '본사만 발송할 수 있습니다.');
            if (!ID.test(input.requestId || '') || !['notice', 'task'].includes(input.kind)) throw fail(400, '발송 정보가 올바르지 않습니다.');
            const title = str(input.title, 200, true), body = str(input.body, 6000, true), due = str(input.due || '', 10);
            if (due && (!DATE.test(due) || !Number.isFinite(Date.parse(due)) || new Date(due).toISOString().slice(0, 10) !== due)) throw fail(400, '기한이 올바르지 않습니다.');
            if (!Array.isArray(input.aptIds) || input.aptIds.length > 60) throw fail(400, '발송 대상은 60곳까지 선택할 수 있습니다.');
            const ids = [...new Set(input.aptIds)];
            if (!ids.length || ids.some(id => !ID.test(id))) throw fail(400, '발송 대상을 선택해 주세요.');
            const names = {};
            for (const id of ids) {
                const memberDoc = await db.doc(`orgs/${me.orgId}/buildings/${id}`).get();
                if (!memberDoc.exists) throw fail(403, '소속 현장에만 발송할 수 있습니다.');
                names[id] = String(memberDoc.data()?.name || id).slice(0, 200);
            }
            const decoded = decodeFiles(input.files), ref = db.doc(`orgs/${me.orgId}/messages/${input.requestId}`);
            const fingerprint = hash(JSON.stringify({ title, body, due, kind: input.kind, ids: ids.sort(), files: decoded.map(f => [f.name, f.digest]) }));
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
                const data = { orgId: me.orgId, uid: me.uid, fingerprint, title, body, kind: input.kind, due, files,
                    createdAt: FieldValue.serverTimestamp(), recipientNames: names,
                    receipts: Object.fromEntries(ids.map(id => [id, { readAt: null, status: 'pending' }])), replies: [] };
                tx.set(ref, data);
                ids.forEach(aptId => {
                    tx.set(db.doc(`hqInbox/${aptId}/messages/${ref.id}`), { orgId: me.orgId, createdAt: FieldValue.serverTimestamp() });
                    tx.set(db.doc(`apartments/${aptId}`), { hqInboxAt: FieldValue.serverTimestamp() }, { merge: true });
                });
            });
            return res.json({ id: ref.id });
        }
        const { ref, snap, orgId } = await loadMessage(db, me, input);
        if (input.action === 'detail') return res.json({ message: dto(snap, me.role === 'staff' ? me.aptId : null) });
        if (input.action === 'linked') {
            const reply = (snap.data().replies || []).find(r => r.id === input.replyId && (me.role === 'hq' || r.aptId === me.aptId));
            if (!reply?.link || !await member(db, orgId, reply.aptId)) throw fail(403, '연결 기록의 현장 소속을 확인할 수 없습니다.');
            const { collection, id } = reply.link;
            if (!['workLogs', 'approvals'].includes(collection) || !ID.test(id)) throw fail(400, '연결 기록이 올바르지 않습니다.');
            const linked = await db.doc(`apartments/${reply.aptId}/${collection}/${id}`).get();
            if (!linked.exists || (collection === 'approvals' && linked.data().status === '임시저장')) throw fail(404, '연결 기록을 찾을 수 없습니다.');
            const d = linked.data(), raw = d.rawData || {};
            // 순수 텍스트만 제공. 결재 HTML·원본 다운로드 URL은 반환하지 않는다.
            return res.json({ record: { title: collection === 'workLogs' ? '업무일지' : String(d.title || ''), date: String(d.date || ''),
                content: String(collection === 'workLogs' ? d.content || '' : raw.docPurpose || raw.expNote || raw.what || ''),
                blocks: plainBlocks(raw.docBodyBlocks) } });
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
        if (!['read', 'reply'].includes(input.action) || me.role !== 'staff') throw fail(403, '허용되지 않은 작업입니다.');
        let reply;
        if (input.action === 'reply') {
            if (!ID.test(input.requestId || '') || !['comment', 'progress', 'done'].includes(input.status)) throw fail(400, '회신 상태가 올바르지 않습니다.');
            const text = str(input.text, 4000, true);
            // 받은 객체를 통째로 저장하지 않는다 — 검사한 두 칸만 남긴다
            const link = input.link ? { collection: input.link.collection, id: input.link.id } : null;
            if (link) {
                if (!['workLogs', 'approvals'].includes(link.collection) || !ID.test(link.id || '')) throw fail(400, '연결할 기록이 올바르지 않습니다.');
                const record = await db.doc(`apartments/${me.aptId}/${link.collection}/${link.id}`).get();
                if (!record.exists || (link.collection === 'approvals' && record.data().status === '임시저장')) throw fail(400, '공유 가능한 기록을 확인해 주세요.');
            }
            const decoded = decodeFiles(input.files);
            const fingerprint = hash(JSON.stringify({ text, status: input.status, link, files: decoded.map(f => [f.name, f.digest]) }));
            const files = await storeFiles(decoded, orgId, ref.id, input.requestId);
            reply = { id: input.requestId, aptId: me.aptId, uid: me.uid, text, status: input.status,
                // 배열 안에는 serverTimestamp를 쓸 수 없다. 서버에서 확인한 시각만 기록한다.
                at: new Date().toISOString(), link, files, fingerprint };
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
                    if (input.status !== 'comment') receipt.status = input.status;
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
