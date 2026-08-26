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
import { db, aptCol, APT_ID } from './firebase.js';

const SCHEMA = 'v0.3';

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
    photos = [], status = null, legacyRef = null, legacyCategory = '',
}) {
    const r = {
        date,
        rawText: String(rawText ?? text ?? ''),   // ← 저장 직전에 떼어진다
        text: String(text ?? ''),
        kind,                      // ★AI 실패/대기 중엔 null. '일지'로 채우지 않는다(v0.3 ②)
        aiStatus,                  // 'none' | 'pending' | 'ok' | 'failed'
        source,                    // 'today' | 'worklog'
        schema: SCHEMA,
    };
    if (inputId) r.inputId = inputId;
    if (facility) r.facility = facility;
    if (loc) r.loc = String(loc);
    if (at) r.at = String(at);
    if (photos && photos.length) r.photos = photos;
    if (status) r.status = status;
    if (legacyRef) r.legacyRef = legacyRef;
    if (legacyCategory) r.legacyCategory = String(legacyCategory);
    return r;
}

// 실패를 남긴다. ★이것마저 실패하면 조용히 넘어간다 — 여기서 throw 하면
// 기존 저장까지 말아먹는다. 그 경우는 P0-9 건수 대조가 잡는다.
async function noteFailure(items, err, stage) {
    try {
        await aptCol('recordFailures').add({
            at: firebase.firestore.FieldValue.serverTimestamp(),
            stage,                                   // 'raw' | 'record' — 어디서 끊겼는지
            count: items.length,
            dates: [...new Set(items.map((x) => x.date).filter(Boolean))],
            sample: String(items[0]?.text || '').slice(0, 200),   // ★원문(rawText)은 안 남긴다
            reason: String(err && err.message ? err.message : err).slice(0, 300),
            schema: SCHEMA,
        });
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

    const sv = () => firebase.firestore.FieldValue.serverTimestamp();
    try {
        await Promise.all(list.map(async (item) => {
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
        }));
        return { ok: true, written: list.length };
    } catch (e) {
        console.error('records dual-write 실패(기존 저장은 정상):', e);
        await noteFailure(list, e, 'record');
        return { ok: false, written: 0 };
    }
}
