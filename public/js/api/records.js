// records dual-write (P0-3, 2026-08-26)
//
// 기존 저장(workLogs/complaints)은 **그대로 두고**, 같은 내용을 records 에도 쓴다.
// 읽는 쪽은 아직 아무도 records 를 안 본다 — P0-7 에서 화면을 하나씩 옮긴다.
//
// ──────────────────────────────────────────────────────────────────────
// 원문(rawText) 분리 — 2026-08-26 결정
// ──────────────────────────────────────────────────────────────────────
// rawText 는 **감정 중화 전 원문**이다. today.js 프롬프트가
//   "자꾸 안 와서 한소리 했어" → "요청분 미이행 확인, 방문 재요청"
// 으로 바꾸는 이유가 "일지는 분쟁에 제출될 수 있는 증빙이라 감정이 남으면 불리해서" 인데,
// 원문을 records 에 그대로 두면 officer(회장·부회장)가 읽는다 — 그 방어가 무력해진다.
// §2 의 동기가 나중에 근거로 쓸 기록을 남기는 것이라 더욱 그렇다.
//
//   records/{id}                 ← 중화된 text. 단지 멤버 전원이 읽는다
//     └ rawRef: 'recordRaw/{id}'
//   recordRaw/{aptId}/items/{id} ← 원문. **staff 만** 읽는다. update·delete 불가(원본성)
//
// ★1:1 이다. 같은 문서 ID 를 공유한다 — 한 입력이 여러 record 로 쪼개지면
//   원문도 그 수만큼 복제된다. 증거 시스템에서는 **기록 하나가 스스로 원문을 증명**하는 편이
//   낫다(형제를 따라가야 원문을 아는 구조는 한 건만 떼어 내면 증명이 끊긴다).
//   비용은 무시할 만하다 — 실측 줄 길이 중앙 16자, 하루 4.3줄.
//
// ★경로가 apartments/ 밖인 이유: Firestore 규칙은 OR 평가라
//   `match /apartments/{aptId}/{document=**} { allow read: if isAptMember }` 가
//   이미 허용한 읽기를 하위 규칙으로 되돌릴 수 없다. 밖으로 빼면 기존 규칙을
//   한 글자도 안 건드리고 staff 전용을 만들 수 있다(top-level 선례: users).
//
// ──────────────────────────────────────────────────────────────────────
// 승인 조건 (P0-3)
// ──────────────────────────────────────────────────────────────────────
//   · 기존 저장 성공 여부와 records 실패를 **독립적으로** 처리한다
//   · records 실패가 기존 업무기록/민원 저장을 **막으면 안 된다**
//   · ★단, console.error 만으로 끝나면 안 된다 — 실패를 **사후 조회·집계**할 수 있어야 한다
//   · 기존 컬렉션의 데이터 형태를 바꾸지 않는다 → 별도 recordFailures 컬렉션
//
// 관측은 두 겹이다:
//   ① recordFailures 컬렉션 — 실패 즉시. 서버에서 조회·집계 가능
//   ② P0-9 건수 대조 — ①마저 실패해도 잡히는 최종 안전망
//
// 범위 밖: 수정·삭제 동기화(P0-4~6). 그때까지의 어긋남은 ②가 잡는다.
//
// ponytail: 재시도 큐를 두지 않았다. 재처리는 P0-5 가 aiStatus 로 하는 일이다.
//   ceiling: 그래서 실패분이 자동 복구되지 않는다. 기록만 남는다.
import { db, aptCol, APT_ID, logChange } from './firebase.js';
import { withTimeout } from '../utils/date.js';

const SCHEMA = 'v0.3';

// ★Firestore 쓰기에 천장을 씌운다 (운영 가이드 §4.13 · 2026-08-27).
//   compat SDK 의 set()/update() 는 오프라인이면 **거부하지 않고 영원히 매달린다** —
//   쓰기를 로컬 큐에 넣고 서버 확인을 기다리기 때문이다. 미팅 중 무한 로딩 3건과
//   같은 종류의 함정이고, 이쪽이 더 조용하다(fetch 가 아니라 SDK 안이라 눈에 안 띈다).
//   천장에 걸려도 **쓰기는 취소되지 않는다** — 연결이 돌아오면 그대로 반영된다.
//   그래서 기다리기를 그만두는 것이 안전하다. 잃는 건 '확인'뿐이고, 못 쓴 건 P0-9 가 잡는다.
const CAP_MS = 8000;
// ★천장에 걸린 것과 진짜로 실패한 것을 **구별할 수 있게** 표시를 남긴다.
//   둘을 같이 다루면 "느렸을 뿐인데 실패로 처리"해서 같은 기록이 두 번 생긴다(아래 참고).
const cap = (promise, what, ms = CAP_MS) => withTimeout(promise, ms, `records: ${what} 응답이 늦어요`)
    .catch((e) => { if (String(e && e.message).startsWith('records: ')) e.capped = true; throw e; });
const sv = () => firebase.firestore.FieldValue.serverTimestamp();
// 줄 대조용 정규화. 백필·검증 스크립트와 **같은 자**여야 한다 —
// 한쪽만 글머리를 벗기면 같은 줄이 서로 다른 줄로 보인다.
export const normLine = (s) => String(s || '').trim().replace(/^[-·•*]\s*/, '').replace(/\s+/g, ' ');

// 원문 저장소. apartments/ 밖 — 위 주석 참고.
function rawCol() {
    if (!APT_ID) throw new Error('rawCol: 로그인 전 호출 불가');
    return db.collection('recordRaw').doc(APT_ID).collection('items');
}

/**
 * v0.3 필드. ★rawText 는 여기 담기지만 **records 문서에는 안 들어간다** —
 * dualWriteRecords 가 떼어 내 recordRaw 로 보내고 rawRef 만 남긴다.
 * 없는 값은 넣지 않는다(빈 필드로 문서를 늘리지 않음).
 */
export function buildRecord({
    date, rawText, text, kind = null, aiStatus = 'none',
    source, inputId = null, facility = null, loc = '', at = '',
    photos = [], status = null, legacyRef = null, legacyCategory = '', workLogId = null,
}) {
    const r = {
        date,
        rawText: String(rawText ?? text ?? ''),   // ← 저장 직전에 떼어진다
        text: String(text ?? ''),
        kind,                      // ★AI 실패/대기 중엔 null. '일지'로 채우지 않는다(v0.3 ②)
        aiStatus,                  // 'none' | 'pending' | 'ok' | 'failed'
        source,                    // 'today' | 'worklog' ('kakao' 분류 전 기록은 서버가 functions/kakao.js 에서 직접 쓴다)
        schema: SCHEMA,
    };
    if (inputId) r.inputId = inputId;
    if (facility) r.facility = facility;
    if (loc) r.loc = String(loc);
    if (at) r.at = String(at);
    if (photos && photos.length) r.photos = photos;
    if (status) r.status = status;
    if (legacyRef) r.legacyRef = legacyRef;
    if (workLogId) r.workLogId = workLogId;
    if (legacyCategory) r.legacyCategory = String(legacyCategory);
    return r;
}

// 실패를 남긴다. ★이것마저 실패하면 조용히 넘어간다 — 여기서 throw 하면
// 기존 저장까지 말아먹는다. 그 경우는 P0-9 건수 대조가 잡는다.
async function noteFailure(items, err, stage) {
    try {
        await cap(aptCol('recordFailures').add({
            at: firebase.firestore.FieldValue.serverTimestamp(),
            stage,                                   // 'raw' | 'record' — 어디서 끊겼는지
            count: items.length,
            dates: [...new Set(items.map((x) => x.date).filter(Boolean))],
            sample: String(items[0]?.text || '').slice(0, 200),   // ★원문(rawText)은 안 남긴다
            reason: String(err && err.message ? err.message : err).slice(0, 300),
            schema: SCHEMA,
        }), 'noteFailure');
    } catch (e2) {
        console.error('recordFailures 기록도 실패(건수 대조로만 잡힌다):', e2);
    }
}

/**
 * records + recordRaw 에 dual-write. **절대 throw 하지 않는다.**
 * 기존 저장이 끝난 뒤에 부르는 것이 원칙 — 이 함수가 늦거나 실패해도
 * 사용자의 기록은 이미 남아 있어야 한다.
 *
 * 쓰는 순서: 원문 먼저 → 기록. 원문이 더 중요하고, 순서를 뒤집으면
 * 원문 없는 기록이 남는다(증거로서 반쪽).
 * @returns {Promise<{ok:boolean, written:number}>}
 */
export async function dualWriteRecords(items) {
    const list = (items || []).filter((x) => x && x.date && (x.text || x.rawText));
    if (!list.length) return { ok: true, written: 0 };

    try {
        await cap(Promise.all(list.map(async (item) => {
            // ★1:1 — 같은 ID 를 공유한다. rawRef 가 있어도 ID 로 대조가 되므로 검증이 쉽다.
            const id = aptCol('records').doc().id;
            const { rawText, ...rec } = item;        // ← 원문을 records 문서에서 떼어 낸다

            // ① 원문 먼저. update·delete 가 규칙으로 막혀 있어 한 번 쓰면 끝이다.
            await rawCol().doc(id).set({
                rawText: String(rawText ?? ''),
                date: rec.date,
                source: rec.source,
                schema: SCHEMA,
                createdAt: sv(),
            });

            // ② 기록. 원문 대신 참조만 담는다.
            await aptCol('records').doc(id).set({
                ...rec,
                rawRef: `recordRaw/${id}`,
                createdAt: sv(),
            });
        })), 'dualWrite');
        return { ok: true, written: list.length };
    } catch (e) {
        console.error('records dual-write 실패(기존 저장은 정상):', e);
        await noteFailure(list, e, 'record');
        return { ok: false, written: 0 };
    }
}

// ══════════════════════════════════════════════════════════════════════
// P0-4 · 원본 즉시 저장 + 소프트 삭제 (2026-08-27)
// ══════════════════════════════════════════════════════════════════════
// 여기 함수들은 **절대 throw 하지 않는다.** 기존 저장 흐름 옆에 붙어 도는 것이라,
// 이쪽이 실패했다고 소장의 기록이 실패하면 주객이 뒤바뀐다.

/**
 * AI 를 부르기 **전에** 소장이 친 문장을 그대로 남긴다.
 * 브라우저가 닫히든 AI 가 죽든, 여기까지 왔으면 원문은 남는다.
 *
 * 이 문서는 아직 '분류되지 않은 기록'이다 — `kind: null` · `aiStatus: 'pending'`.
 * 분류가 끝나 개별 기록으로 갈라지면 `supersededAt` 을 찍어 **닫는다(지우지 않는다)**.
 * ★닫히지 않은 채 남은 것들이 곧 P0-6 의 '정리 안 된 기록' 목록이다.
 *   그 목록이 없으면 `kind: null` 은 개선이 아니라 새로운 유실 경로다.
 * @returns {Promise<string|false|null>} 기록 ID. 모바일 재시도에서 이미 접수된 ID는 false, 확인할 수 없으면 null.
 */
export async function openPendingRecord({ date, rawText, source = 'today', attempt }) {
    const text = String(rawText || '').trim();
    if (!text || !date) return null;
    // ★ID 를 try 밖에서 만든다 — 천장에 걸려도 이 ID 를 돌려주기 위해서다(아래 catch 참고).
    let id;
    try {
        id = attempt?.id || aptCol('records').doc().id;
        const origin = rawCol().doc(id);
        const record = aptCol('records').doc(id);
        const original = { rawText: text, date, source, schema: SCHEMA, createdAt: sv() };
        const pending = {
            date,
            text,                    // ★분류 전이라 text = 원문 그대로. 이게 '원본 보존'의 실체다
            kind: null,              // 아직 일지인지 민원인지 모른다. '일지'로 채우지 않는다
            aiStatus: 'pending',
            source,
            inputId: id,             // 이 입력에서 갈라져 나온 기록들이 같은 값을 갖는다
            rawRef: `recordRaw/${id}`,
            schema: SCHEMA,
            createdAt: sv(),
        };
        if (!attempt) {
            // ① 원문 먼저 — batch 로 묶어 첫 쓰기가 천장에 걸려도 두 문서가 함께 큐에 들어간다.
            if (typeof db !== 'undefined' && typeof db.batch === 'function') {
                const batch = db.batch();
                batch.set(origin, original);
                batch.set(record, pending);
                await cap(batch.commit(), 'openPending');
            } else {
                await cap(origin.set(original), 'openPending raw');
                await cap(record.set(pending), 'openPending rec');
            }
        } else if (!attempt.retry) {
            // 모바일은 두 문서를 한 번에 확정한다. 이전 창의 쓰기가 늦게 도착해도 원문은 생성만 가능하다.
            const batch = db.batch();
            batch.set(origin, original);
            batch.set(record, pending);
            await cap(batch.commit(), 'openPending mobile');
        } else {
            return await cap(db.runTransaction(async tx => {
                const current = await tx.get(record);
                if (current.exists) {
                    const saved = current.data();
                    if (saved.inputId !== id || saved.source !== source) throw new Error('저장된 기록의 식별자가 달라요.');
                    return false;
                }
                const raw = await tx.get(origin);
                if (raw.exists && raw.data().rawText !== text) throw new Error('저장된 원문과 기기의 글이 달라요.');
                if (!raw.exists) tx.set(origin, original);
                tx.set(record, pending);
                return id;
            }), 'openPending retry');
        }
        return id;
    } catch (e) {
        // 모바일은 서버 저장이 불확실하면 기기 초안과 ID를 유지하고, 분류는 다시 누를 때까지 기다린다.
        if (attempt) {
            console.warn('오늘 적기 원문 저장 확인 실패:', e.message);
            return null;
        }
        // ★천장에 걸린 것은 '실패'가 아니다 — 기다리기를 그만뒀을 뿐, 쓰기는 로컬 큐에 남아
        //   연결이 돌아오면 그대로 반영된다. 그래서 **ID 를 돌려준다.**
        //   여기서 null 을 돌려주면 나중에 그 문서를 닫을 길이 없어져, 저장은 정상적으로 됐는데
        //   '정리 안 된 기록' 목록에 같은 내용이 하나 더 남는다(= 소장이 보기엔 중복이다).
        //   뒤이어 오는 markRecordAi·closePendingRecords 의 update 는 같은 문서에 대한
        //   후속 쓰기라 SDK 가 순서를 지켜 큐에 이어 붙인다 — 늦게 반영돼도 순서는 안 어긋난다.
        if (e && e.capped) { console.warn('원본 즉시 저장이 느리다(쓰기는 진행 중):', e.message); return id || null; }
        console.error('원본 즉시 저장 실패(기존 흐름은 계속):', e);
        await noteFailure([{ date, text }], e, 'pending');
        return null;
    }
}

/**
 * AI 결과가 나왔을 때 상태 전이를 기록한다. pending → ok | failed.
 * ★`aiAt` 을 같이 찍는다 — 상태만 남기면 "언제 끝났나/얼마나 걸렸나"를 나중에 못 잰다.
 */
export async function markRecordAi(id, aiStatus, reason = '') {
    if (!id) return;
    try {
        const patch = { aiStatus, aiAt: sv() };
        if (reason) patch.aiError = String(reason).slice(0, 200);
        await cap(aptCol('records').doc(id).update(patch), 'markRecordAi');
    } catch (e) { console.error('aiStatus 갱신 실패(기록은 그대로 있다):', e); }
}

/**
 * 입력 기록을 닫는다. 지우는 게 아니라 "더는 살아 있는 기록이 아니다"를 표시한다.
 *   '분류됨' — 개별 기록으로 갈라져 저장이 끝났다(같은 inputId 로 따라갈 수 있다)
 *   '명령'   — "저장해줘"·"아까 그거 지워" 처럼 기록이 아니라 지시였다
 * 원문(recordRaw)은 어느 쪽이든 그대로 남는다.
 */
export async function closePendingRecords(ids, reason) {
    const list = (ids || []).filter(Boolean);
    if (!list.length) return;
    try {
        await cap(Promise.all(list.map((id) => aptCol('records').doc(id).update({
            supersededAt: sv(), supersededReason: String(reason || ''),
        }))), 'closePending');
    } catch (e) { console.error('입력 기록 닫기 실패(P0-9 미분류로 잡힌다):', e); }
}

// 민원은 원본 한 건의 경로로 조회한다. 일지는 같은 문서에 여러 줄이 있어 아래에서 별도로 좁힌다.
async function findRecords({ legacyRef }) {
    const s = await cap(aptCol('records').where('legacyRef', '==', legacyRef).limit(10).get(), 'find by ref');
    return s.docs.filter((d) => !d.data().deletedAt);
}

export async function isOnlyWorkLog(date, id) {
    if (!date || !id) return false;
    try {
        const s = await cap(aptCol('workLogs').where('date', '==', date).limit(2).get(), 'find work log owner');
        return s.docs.length === 1 && s.docs[0].id === id;
    } catch (e) { console.error('일지 원본 범위 확인 실패:', e); return false; }
}

export async function findWorkLogRecords({ date, legacyRef, before, after = '', text, soleSource }) {
    const logId = legacyRef?.match(/^workLogs\/([^/]+)$/)?.[1];
    if (!date || !logId) return [];
    const remaining = new Set(String(after).split('\n').map(normLine));
    const lineCounts = new Map();
    for (const line of String(before || '').split('\n').map(normLine)) {
        // 같은 문장이 원본에 남으면 어느 복사본이 빠졌는지 단정하지 않는다.
        if (line && !remaining.has(line) && (text === undefined || line === normLine(text))) {
            lineCounts.set(line, (lineCounts.get(line) || 0) + 1);
        }
    }
    if (!lineCounts.size) return [];
    const found = await cap(aptCol('records').where('date', '==', date).limit(201).get(), 'find work log records');
    // 조회가 잘린 상태에서 유일한 옛 기록이라고 판단하지 않는다.
    if (found.docs.length > 200) return [];
    const matches = new Map();
    for (const doc of found.docs) {
        const r = doc.data();
        const line = normLine(r.text);
        if (r.kind === '일지' && r.date === date && !r.deletedAt && !r.supersededAt && lineCounts.has(line)) {
            if (!matches.has(line)) matches.set(line, []);
            matches.get(line).push({ doc, legacyRef: r.legacyRef, workLogId: r.workLogId });
        }
    }
    const targets = [];
    for (const [line, group] of matches) {
        const count = lineCounts.get(line);
        // 이전 백필은 원본 ID 뒤에 줄 번호를 붙였다. 저장 이후 줄 위치는 바뀔 수 있다.
        const owned = group.filter(r => r.workLogId ? r.workLogId === logId
            : r.legacyRef?.startsWith(legacyRef + '#') && /^\d+$/.test(r.legacyRef.slice(legacyRef.length + 1)));
        if (owned.length) {
            if (owned.length <= count) targets.push(...owned.map(r => r.doc));
        } else if (count === 1 && group.length === 1 && !group[0].legacyRef && !group[0].workLogId) {
            // 링크 없는 옛 기록은 원본도 같은 날짜에 하나일 때만 연결한다.
            if (soleSource === undefined) soleSource = await isOnlyWorkLog(date, logId);
            if (soleSource) targets.push(group[0].doc);
        }
    }
    return targets;
}

/**
 * 기존 컬렉션에서 줄이 지워졌을 때 대응 record 를 **소프트 삭제**한다.
 * ★실제 delete 는 하지 않는다 — 보안규칙이 막고 있고(원본성), 증거 시스템에서
 *   "지웠다"는 사실 자체가 기록이어야 한다. `deletedAt` 있는 문서는 어느 목록에도 안 뜬다.
 * ★legacy(workLogs·complaints) 쪽 삭제는 그대로 둔다 — 화면 동작을 바꾸지 않기 위해서다.
 *   여기서 하는 일은 records 를 legacy 와 **어긋나지 않게 맞추는 것**뿐이다.
 */
export async function softDeleteRecords({ date, text, legacyRef, before, after, soleSource, reason = '', kind = '' }) {
    try {
        const docs = legacyRef?.startsWith('complaints/')
            ? await findRecords({ legacyRef })
            : await findWorkLogRecords({ date, text, legacyRef, before, after, soleSource });
        if (!docs.length) return 0;
        const updates = docs.map((d) => ({ id: d.id, before: d.data().text || '', ref: d.ref }));
        await cap(Promise.all(updates.map((u) => u.ref.update({
            deletedAt: sv(),
            deletedReason: String(reason || '원본 삭제'),
            deletedSource: legacyRef || '',
        }))), 'softDelete');
        updates.forEach((u) => logChange(`records/${u.id}`, u.before, '', { date: date || '', kind, op: 'delete' }));
        return docs.length;
    } catch (e) { console.error('record 소프트 삭제 실패(P0-9 고아로 잡힌다):', e); return 0; }
}

/** 기존 컬렉션의 줄이 고쳐졌을 때 대응 record 의 text 를 따라 고친다. */
export async function updateRecordText({ date, oldText, newText, legacyRef, before, after, kind = '' }) {
    const to = normLine(newText);
    if (!to) return 0;
    try {
        const docs = legacyRef?.startsWith('complaints/')
            ? await findRecords({ legacyRef })
            : await findWorkLogRecords({ date, text: oldText, legacyRef, before, after });
        if (!docs.length) return 0;
        const updates = docs.map((d) => ({ id: d.id, before: d.data().text || '', ref: d.ref }));
        await cap(Promise.all(updates.map((u) => u.ref.update({ text: to, updatedAt: sv() }))), 'updateText');
        updates.forEach((u) => logChange(`records/${u.id}`, u.before, to, { date: date || '', kind, op: 'update' }));
        return docs.length;
    } catch (e) { console.error('record 수정 반영 실패(P0-9 어긋남으로 잡힌다):', e); return 0; }
}

// ══════════════════════════════════════════════════════════════════════
// 2-20 A · 민원 상태 → records 상태 (2026-09-14)
// ══════════════════════════════════════════════════════════════════════
// ★민원 status 를 바꾸는 곳은 전부 이 함수를 거친다(6곳 — scripts/check-complaint-status-sync.mjs 가 지킨다).
//   예전엔 records 를 아무도 안 고쳐서, '오늘 적기' 민원을 완료해도 records 는 '처리중'으로 남았다(2-20).
// ★민원 쓰기와 records 쓰기를 **batch 한 번**에 커밋한다. 둘을 따로 기다리면 그 사이에
//   페이지가 닫힐 때 조용히 어긋난다(2-19 와 같은 창). batch 는 둘 다 되거나 둘 다 안 된다.
// ★대응 record 조회가 실패·지연되면 민원만 커밋하고 **같은 batch 에** recordFailures 를 싣는다 —
//   records 때문에 소장의 상태 변경을 막지 않는다(P0-3). 실패 기록도 변경과 함께 커밋돼 따로 새지 않는다.
// ★커밋 오류는 **던진다.** 호출부가 지금처럼 알리고 화면을 되돌린다 — 여기서 삼키면 저장 안 된
//   변경이 성공으로 보인다. 천장에 걸린 것도 던진다: 성공 알림은 서버가 확인한 뒤에만 뜬다.
//   (천장에 걸려도 batch 는 SDK 큐에 남아 연결이 돌아오면 민원·records 가 **함께** 반영된다)
// ★record 는 status 필드만 update 한다. set 으로 문서를 통째 쓰면 updateRecordText 가 방금 고친
//   text 를 조회 시점의 옛 값으로 되돌린다.
// ponytail: 조회 천장 3초 + 커밋 천장 8초 = 11초 — 로딩 '닫기'(armStuckExit 12초) 안에 끝나게 맞췄다.
//   ceiling: 느린 회선에서 조회가 3초를 넘으면 그 변경은 records 가 못 따라간다(recordFailures stage 'status').
//   그 기록이 쌓이면 천장을 늘리거나 따라잡기 스크립트를 둘 것.
const STATUS_LOOKUP_MS = 3000;
export async function commitComplaintStatus(complaintId, patch) {
    const legacyRef = `complaints/${complaintId}`;
    const status = patch.status;
    let recs = [];
    let lookupErr = null;
    try {
        recs = (await cap(findRecords({ legacyRef }), '상태 동기화 조회', STATUS_LOOKUP_MS))
            .filter((d) => !d.data().supersededAt && d.data().status !== status);   // 이미 같은 값이면 안 쓴다
    } catch (e) { lookupErr = e; }

    const batch = db.batch();
    batch.update(aptCol('complaints').doc(complaintId), patch);
    recs.forEach((d) => batch.update(d.ref, { status, updatedAt: sv() }));
    // ★noteFailure 와 같은 모양이다(한 쌍 — 한쪽만 고치면 집계가 어긋난다. 검사 U6b 가 필드를 맞대 본다)
    if (lookupErr) batch.set(aptCol('recordFailures').doc(), {
        at: sv(), stage: 'status', count: 1, dates: patch.date ? [patch.date] : [],
        sample: legacyRef, reason: String(lookupErr.message || lookupErr).slice(0, 300), schema: SCHEMA,
    });
    try {
        await cap(batch.commit(), '민원 상태 저장');
    } catch (e) {
        if (!e.capped) throw e;
        const slow = new Error('저장 응답이 늦어요. 잠시 뒤 목록에서 반영됐는지 확인해 주세요.');
        slow.capped = true;
        throw slow;
    }
    recs.forEach((d) => logChange(`records/${d.id}`, d.data().status || '', status,
        { date: d.data().date || '', kind: '민원', op: 'update' }));
    return { synced: recs.length, lookupFailed: !!lookupErr };
}

// ══════════════════════════════════════════════════════════════════════
// 민원 문서 ↔ records · 만들기 · 고치기 · 지우기 (2026-09-14)
// ══════════════════════════════════════════════════════════════════════
// ★민원 문서를 쓰는 곳은 전부 여기를 거친다 — 만들기·고치기·지우기는 아래 셋, 상태는 위 commitComplaintStatus.
//   (scripts/check-complaint-records-sync.mjs 가 앱 전체를 훑어 직접 쓰기가 없는지 지킨다)
//   예전에는 **민원 탭이 records 를 아예 몰랐고**('오늘 적기'로 적은 민원에만 record 가 있었다),
//   '오늘 적기'는 민원을 먼저 쓰고 record 를 **따로** 기다렸다. 그 사이 창이 닫히면
//   record 없는 민원 · 원본 없는 record · 옛 문장 record 가 조용히 남는다(2-19 와 같은 창).
//   모아보기·습관 달력은 records 를 읽으므로, record 가 없는 민원은 그 화면에서 통째로 빠진다.
//
// 약속 — commitComplaintStatus 와 같다:
//   · 민원 쓰기와 record 쓰기를 **batch 한 번**에 커밋한다. 둘 다 되거나 둘 다 안 된다
//   · record 조회가 실패·지연되면 민원만 커밋하고 같은 batch 에 recordFailures 를 싣는다
//     (P0-3 — records 사정으로 소장의 저장을 막지 않는다)
//   · 진짜 커밋 실패는 **던진다** — 저장 안 된 변경이 성공으로 보이면 안 된다
//
// ★다른 점 하나 — 천장(8초)에 걸린 커밋은 던지지 않고 `slow: true` 로 돌려준다.
//   batch 는 SDK 큐에 남아 연결이 돌아오면 민원·record 가 **함께** 반영된다(취소되지 않는다).
//   여기서 '느림'을 '실패'로 처리하면 폼·초안이 그대로 남아, 다시 저장할 때 **같은 민원이 두 벌**이 된다
//   (§4.13 · openPendingRecord 가 천장에 걸려도 ID 를 돌려주는 것과 같은 이유).
//   상태 바꾸기는 다시 눌러도 중복이 안 생기므로 commitComplaintStatus 는 지금처럼 던진다.

// 민원 record 의 text. 백필(scripts/backfill-records.mjs 의 norm)과 **같은 자** — 앞뒤 공백과 첫 글머리만 벗긴다.
// ★normLine 과 달리 줄바꿈을 접지 않는다: 민원 한 건이 여러 줄인 경우가 실제로 많고,
//   모아보기가 그 줄로 다시 나눠 보여 준다(splitComplaintContent). 접으면 그 경계가 사라진다.
const complaintText = (c) => String((c && (c.content || c.title)) || '').trim().replace(/^[-·•*]\s*/, '');

// recordFailures 한 건. ★noteFailure 와 필드가 같아야 한다 — 모양이 갈리면 실패 집계가 조용히 어긋난다.
const failureDoc = (stage, sample, date, err) => ({
    at: sv(), stage, count: 1, dates: date ? [date] : [], sample,
    reason: String((err && err.message) || err).slice(0, 300),
    schema: SCHEMA,
});

// 민원 한 건에 매인 살아 있는 record. ★던지지 않는다 — 조회가 실패·지연돼도 민원 쓰기는 진행하고 실패만 남긴다.
async function lookupComplaintRecords(legacyRef) {
    try {
        const docs = await cap(findRecords({ legacyRef }), '민원 record 조회', STATUS_LOOKUP_MS);
        return { recs: docs.filter((d) => !d.data().supersededAt), lookupErr: null };
    } catch (e) { return { recs: [], lookupErr: e }; }
}

// 커밋 천장. ★천장에 걸린 것은 실패가 아니다 — '느림'(true)을 돌려주고, 진짜 실패만 던진다.
async function commitCapped(wb, what) {
    try { await cap(wb.commit(), what); return false; }
    catch (e) { if (e && e.capped) return true; throw e; }
}

/**
 * 민원 접수 — 민원 문서 · 원문 · record 를 batch 한 번에 만든다.
 * @param {object} data 민원 문서에 쓸 필드(호출부가 만든 그대로 쓴다 — 여기서 더하지 않는다)
 * @param {object} opt  record 쪽 부가 정보. `source` 는 입력 경로('today' | 'worklog')
 * @returns {Promise<{id:string, synced:number, lookupFailed:boolean, slow:boolean}>} id = 새 민원 문서 ID
 */
export async function commitComplaintCreate(data, { source, aiStatus = 'none', rawText = '', inputId = null, legacyCategory = '' }) {
    // ★ID 를 먼저 받는다(네트워크 없이 만들어진다) — record 의 legacyRef 가 이 문서를 가리켜야 하고,
    //   add() 가 돌려주는 ID 를 기다렸다 record 를 쓰면 그 사이가 곧 '민원만 저장된 창'이다.
    const ref = aptCol('complaints').doc();
    const rid = aptCol('records').doc().id;
    const { rawText: raw, ...rec } = buildRecord({
        date: data.date,
        rawText: rawText || complaintText(data),
        text: complaintText(data),
        kind: '민원',
        aiStatus,
        source,
        inputId,
        loc: data.subjectMain,
        status: data.status,
        legacyRef: `complaints/${ref.id}`,
        legacyCategory,
    });
    const wb = db.batch();
    wb.set(ref, data);
    // 원문 먼저, 기록 나중 — dualWriteRecords 와 같은 순서(batch 라 함께 반영되지만 읽는 순서를 맞춘다)
    wb.set(rawCol().doc(rid), { rawText: String(raw ?? ''), date: rec.date, source: rec.source, schema: SCHEMA, createdAt: sv() });
    wb.set(aptCol('records').doc(rid), { ...rec, rawRef: `recordRaw/${rid}`, createdAt: sv() });
    const slow = await commitCapped(wb, '민원 등록');
    return { id: ref.id, synced: 1, lookupFailed: false, slow };
}

/**
 * 민원 내용 수정 — 민원 문서와 대응 record(문장·날짜·위치)를 batch 한 번에 고친다.
 * ★status 는 받지 않는다. 수정 폼의 status 는 숨은 입력(#complaintStatus) = **폼을 연 때의 값**이라,
 *   그 사이 다른 화면·기기에서 완료된 민원을 '처리중'으로 되돌렸다(2-20 후속). 상태는 commitComplaintStatus 만 바꾼다.
 */
export async function commitComplaintUpdate(complaintId, patch) {
    if ('status' in patch) throw new Error('민원 상태는 commitComplaintStatus 로 바꾼다');
    const legacyRef = `complaints/${complaintId}`;
    const { recs, lookupErr } = await lookupComplaintRecords(legacyRef);
    const want = {};
    if ('content' in patch || 'title' in patch) want.text = complaintText(patch);
    if ('date' in patch) want.date = String(patch.date || '');
    if ('subjectMain' in patch) want.loc = String(patch.subjectMain || '').trim();

    const wb = db.batch();
    wb.update(aptCol('complaints').doc(complaintId), patch);
    const changed = [];
    for (const d of recs) {
        const cur = d.data();
        const diff = {};
        // ★문장은 **정규화한 모양끼리** 견준다 — 글머리·앞뒤 공백만 다른 것을 '바뀐 것'으로 세면
        //   고치지도 않은 줄의 이력이 수정할 때마다 쌓인다.
        if ('text' in want && complaintText({ content: cur.text }) !== want.text) diff.text = want.text;
        if ('date' in want && String(cur.date || '') !== want.date) diff.date = want.date;
        if ('loc' in want && String(cur.loc || '') !== want.loc) diff.loc = want.loc;
        if (!Object.keys(diff).length) continue;   // 이미 같으면 안 쓴다(updatedAt 도 안 건드린다)
        wb.update(d.ref, { ...diff, updatedAt: sv() });
        changed.push([d, diff]);
    }
    if (lookupErr) wb.set(aptCol('recordFailures').doc(), failureDoc('update', legacyRef, patch.date, lookupErr));
    const slow = await commitCapped(wb, '민원 수정');
    // 이력은 문장이 바뀐 것만 남긴다 — updateRecordText 와 같은 기준
    changed.forEach(([d, diff]) => {
        if (!('text' in diff)) return;
        logChange(`records/${d.id}`, d.data().text || '', diff.text,
            { date: diff.date || d.data().date || '', kind: '민원', op: 'update' });
    });
    return { id: complaintId, synced: changed.length, lookupFailed: !!lookupErr, slow };
}

/**
 * 민원 삭제 — 민원 문서를 지우는 것과 대응 record 를 **소프트 삭제**하는 것을 batch 한 번에.
 * ★record 는 실제로 지우지 않는다(보안규칙이 막는다 · 증거 시스템에서 '지웠다'는 사실도 기록이다).
 *   legacy(민원 문서) 쪽 삭제는 예전 그대로다 — 화면 동작을 바꾸지 않는다.
 */
export async function commitComplaintDelete(complaintId, { reason = '원본 민원 삭제' } = {}) {
    const legacyRef = `complaints/${complaintId}`;
    const { recs, lookupErr } = await lookupComplaintRecords(legacyRef);
    const wb = db.batch();
    wb.delete(aptCol('complaints').doc(complaintId));
    recs.forEach((d) => wb.update(d.ref, {
        deletedAt: sv(),
        deletedReason: String(reason || '원본 삭제'),
        deletedSource: legacyRef,
    }));
    if (lookupErr) wb.set(aptCol('recordFailures').doc(), failureDoc('delete', legacyRef, '', lookupErr));
    const slow = await commitCapped(wb, '민원 삭제');
    recs.forEach((d) => logChange(`records/${d.id}`, d.data().text || '', '',
        { date: d.data().date || '', kind: '민원', op: 'delete' }));
    return { id: complaintId, synced: recs.length, lookupFailed: !!lookupErr, slow };
}

/**
 * 정리 안 된 기록(P0-6 목록)에서 소장이 "이건 아니다"라고 버린 것.
 * ★지우는 게 아니라 표시만 한다 — 원문(recordRaw)은 그대로 남는다.
 */
export async function discardRecord(id, reason = '소장이 버림') {
    if (!id) return false;
    try {
        const ref = aptCol('records').doc(id);
        const snap = await cap(ref.get(), 'discard get');
        const prevText = snap.exists ? (snap.data().text || '') : '';
        const prevDate = snap.exists ? (snap.data().date || '') : '';
        await cap(ref.update({ deletedAt: sv(), deletedReason: String(reason) }), 'discard');
        if (snap.exists) logChange(`records/${id}`, prevText, '', { date: prevDate, kind: '미분류', op: 'delete' });
        return true;
    } catch (e) { console.error('기록 버리기 실패:', e); return false; }
}

/** 정리 안 된 기록 질의 — aiStatus 가 pending/failed 이거나 kind 가 null.
 *  ★limit(50) 을 두지 않는다 (2026-12-18): 닫힌/버린 문서도 kind:null·aiStatus 를 유지하므로
 *    orderBy 없는 limit(50) 은 누적 50건 초과 시 신규 카톡·미분류 기록을 영구 누락한다. */
export function unsortedQueries() {
    return {
        byStatus: aptCol('records').where('aiStatus', 'in', ['pending', 'failed']),
        // ★kind == null 을 따로 본다. 이걸 빼면 '분류가 안 된 기록'이 어느 목록에도 안 걸려
        //   null 이 개선이 아니라 새로운 유실 경로가 된다(v0.3 ②의 전제).
        byKind: aptCol('records').where('kind', '==', null),
    };
}
