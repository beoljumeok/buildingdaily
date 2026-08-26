// records dual-write (P0-3, 2026-08-26)
//
// 기존 저장(workLogs/complaints)은 **그대로 두고**, 같은 내용을 records 에도 쓴다.
// 읽는 쪽은 아직 아무도 records 를 안 본다 — P0-7 에서 화면을 하나씩 옮긴다.
//
// ──────────────────────────────────────────────────────────────────────
// 승인 조건 (P0-3)
// ──────────────────────────────────────────────────────────────────────
//   · 기존 저장 성공 여부와 records 실패를 **독립적으로** 처리한다
//   · records 실패가 기존 업무기록/민원 저장을 **막으면 안 된다**
//   · ★단, console.error 만으로 끝나면 안 된다 —
//     실패 사실을 **사후에 조회·집계할 수 있어야** 한다.
//     안 그러면 "workLogs 엔 있는데 records 엔 없는 기록"이 조용히 쌓인다.
//   · 기존 컬렉션의 데이터 형태를 바꾸지 않는다
//     → 그래서 원본 문서에 recordSynced 같은 플래그를 달지 않고
//       별도 recordFailures 컬렉션에 남긴다.
//
// 관측은 두 겹이다:
//   ① recordFailures 컬렉션 — 실패 즉시. 서버에서 조회·집계 가능
//   ② P0-9 건수 대조 — ①마저 실패해도 잡히는 최종 안전망
//
// ──────────────────────────────────────────────────────────────────────
// 범위 (P0-3에서 하는 것 / 안 하는 것)
// ──────────────────────────────────────────────────────────────────────
//   O 생성 경로 4곳: 오늘적기 일지 · 설비점검 · 사진 · 민원 · 업무기록 직접입력
//   X **수정·삭제 동기화는 범위 밖**이다.
//     worklog.js 의 수정(:104)·삭제(:139)는 그 날짜 content 를 통째로 갈아끼우므로
//     records 와 맞추려면 diff·소프트삭제가 필요하다 — 그건 P0-4~6 의 일이다.
//     그때까지 생기는 어긋남은 P0-9 건수 대조가 잡는다(조용히 지나가지 않는다).
//
// ponytail: 재시도 큐를 두지 않았다. 재처리는 P0-5 가 aiStatus 로 하는 일이라
//   여기서 또 만들면 두 벌이 된다.
//   ceiling: 그래서 지금은 실패분이 자동 복구되지 않는다. 기록만 남는다.
import { aptCol } from './firebase.js';

const SCHEMA = 'v0.3';

// v0.3 필드 그대로. 없는 값은 넣지 않는다(빈 필드로 문서를 늘리지 않음).
export function buildRecord({
    date, rawText, text, kind = null, aiStatus = 'none',
    source, inputId = null, facility = null, loc = '', at = '',
    photos = [], status = null, legacyRef = null, legacyCategory = '',
}) {
    const r = {
        date,
        rawText: String(rawText ?? text ?? ''),
        text: String(text ?? ''),
        kind,                      // ★AI 실패/대기 중엔 null. '일지'로 채우지 않는다(v0.3 ②)
        aiStatus,                  // 'none' | 'pending' | 'ok' | 'failed'
        source,                    // 'today' | 'worklog'
        schema: SCHEMA,
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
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
async function noteFailure(items, err) {
    try {
        await aptCol('recordFailures').add({
            at: firebase.firestore.FieldValue.serverTimestamp(),
            count: items.length,
            dates: [...new Set(items.map((x) => x.date).filter(Boolean))],
            sample: String(items[0]?.text || '').slice(0, 200),
            reason: String(err && err.message ? err.message : err).slice(0, 300),
            schema: SCHEMA,
        });
    } catch (e2) {
        console.error('recordFailures 기록도 실패(건수 대조로만 잡힌다):', e2);
    }
}

/**
 * records 에 dual-write. **절대 throw 하지 않는다.**
 * 기존 저장은 이미 끝난 뒤에 부르는 것이 원칙이다 — 이 함수가 늦거나 실패해도
 * 사용자의 기록은 이미 남아 있어야 한다.
 * @returns {Promise<{ok:boolean, written:number}>}
 */
export async function dualWriteRecords(items) {
    const list = (items || []).filter((x) => x && x.date && (x.text || x.rawText));
    if (!list.length) return { ok: true, written: 0 };
    try {
        // 건별 add. 배치를 안 쓰는 이유: 한 건이 실패해도 나머지는 남는 편이 낫다.
        // 규모가 작다(하루 평균 4.3줄 — 2026-08-26 실측).
        await Promise.all(list.map((r) => aptCol('records').add(r)));
        return { ok: true, written: list.length };
    } catch (e) {
        console.error('records dual-write 실패(기존 저장은 정상):', e);
        await noteFailure(list, e);
        return { ok: false, written: 0 };
    }
}
