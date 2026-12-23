// ============================================
// 오늘 적기 · 저장 부품 — 민원·일지 줄·설비 점검·사진을 쓰고, 저장한 줄을 찾고 걷어낸다.
// ★한 방향이다: 화면을 그리지 않는다(renderThread 등은 부르는 쪽이 한다). today.js 를 import 하지 말 것.
// ============================================
import { state } from '../store.js';
import { aptCol, logChange, writeWorkLogDay } from '../api/firebase.js';
import { uiToast } from '../utils/dom.js';
import { lineOf } from '../utils/text.js';
import { getTodayStr, withTimeout } from '../utils/date.js';
import {
    buildRecord, dualWriteRecords, softDeleteRecords, isOnlyWorkLog, commitComplaintCreate,
    commitComplaintDelete,
} from '../api/records.js';
import { uploadPhotosToStorage, renderPhotos } from './photos.js';
import { mergeInspection } from './todayParse.js';

const INSPECTION_SLOW = '시설물 점검 저장 확인 지연';
const INSPECTION_CAP_MS = 12000;
const inspectionWrites = new Map(); // 날짜별 서버 확인 대기 — 같은 요청을 중복 전송하지 않는다.

let anchorSeq = 0;
const mkAnchor = (o) => { const a = { ...o, k: 'a' + (++anchorSeq) }; state.todayRecent.unshift(a); return a; };
const findAnchor = (k) => state.todayRecent.find(a => a.k === k);
const timeLabel = (d = new Date()) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');

// ── 기록: 저장 ───────────────────────────────────
// 위치를 앞에 붙이되, summary 어디에든 위치가 이미 들어있으면 안 붙인다("옥상 … 옥상 …" 중복 방지).
// startsWith가 아니라 includes — AI가 문장 중간에 위치를 넣는 경우까지 잡는다.

async function addComplaint(d) {
    const sv = () => firebase.firestore.FieldValue.serverTimestamp();
    const content = lineOf(d);
    // 추출된 위치(호수·장소)는 민원 접수 폼과 같은 구조화 필드로 — 카드 메타줄("… · 506호")에 뜬다.
    // 제목은 위치 없이(메타줄과 중복 방지), content·앵커에는 위치 유지(말로 "506호 거 지워" 매칭용).
    // 주체(임차인/건물이용자)·상호는 추측하지 않고 비움 — 원문에 없는 확정 금지.
    const title = (d.summary || content).split('\n')[0].substring(0, 80);
    const data = {
        date: d.date, title, content,
        status: '처리중', memo: '', subjectType: '', subjectMain: String(d.location || '').trim(), subjectSub: '',
        // AI가 뽑은 분류를 같이 남긴다 — 타임라인 검색의 의미 축("주차" 계열이 표기 5갈래로 흩어짐).
        // 새 필드라 기존 민원 화면·엑셀은 모르는 채로 그대로 동작한다.
        category: String(d.category || '').trim().slice(0, 12),
        tags: [], photos: [], createdAt: sv(), updatedAt: sv(),
    };
    // ★민원 문서와 record 를 **batch 한 번**에 쓴다(api/records.js). 예전엔 민원을 먼저 쓰고
    //   dual-write 를 따로 기다려, 그 사이 창이 닫히면 record 없는 민원이 남았다 —
    //   모아보기·습관 달력은 records 를 읽으므로 그 민원이 두 화면에서 통째로 빠진다.
    //   d.rawInput = 소장이 친 원문. 없으면(옛 경로) 정리된 문장으로 대체한다.
    const made = await commitComplaintCreate(data, {
        source: 'today',
        aiStatus: 'ok',
        rawText: d.rawInput || content,
        inputId: d.inputId || null,     // ★P0-4: '원본 즉시 저장' 문서와 같은 사슬
        legacyCategory: String(d.category || '').trim(),
    });
    // ★천장에 걸린 것은 실패가 아니다 — 쓰기는 큐에 남아 민원·record 가 함께 반영된다.
    //   실패로 치면 초안이 그대로 남아, 다시 저장할 때 같은 민원이 두 벌이 된다(§4.13).
    if (made.slow) uiToast('연결이 느려 저장 확인이 늦어요. 창을 닫지 말고 잠시 기다려 주세요.', 'info', 6000);
    // 문서 ID를 앵커로 남긴다 — "아까 507호 거 지워" 참조해소용
    // ★inputId 도 같이 들고 다닌다 — '구분 바꾸기'로 옮겨도 같은 입력에서 나왔다는 사슬이 안 끊긴다.
    //   업무일지를 지울 때 "같은 입력의 민원도 지울까요"를 묻는 근거가 이 값이다(worklog.js).
    return mkAnchor({ kind: '민원', id: made.id, line: content, category: d.category, date: d.date, status: '처리중', inputId: d.inputId || null, at: timeLabel(),
        origin: d.origin || '', fallback: !!d.fallback });

}

// 같은 날짜의 일지 여러 줄은 그 날짜 문서 하나에 모아서 한 번에 append (날짜당 1문서 유지 → 모아보기 통합)
// S5: 설비 점검을 그 날짜 workLogs 문서의 inspection 필드로 저장 (표준서식 6b가 읽음)
// ★P0-3 dual-write 를 여기 붙이지 않는다 — 빠뜨린 게 아니라 뺀 것이다.
//   근거(2026-08-26 라이브 실측): inspection 이 있는 workLogs 문서 10건이 **전부 content 를 갖고 있다**
//   (content 가 빈 inspection 문서 0건). 설비 점검은 항상 일지 줄과 함께 들어오므로
//   그 줄이 appendLogLines 에서 이미 records 로 간다. 여기서 또 만들면 같은 사건이 두 번 기록된다.
//   inspection 은 '그 기록의 부가 정보'이지 별도 기록이 아니다 — P0-7 에서 records.facility 로 흡수한다.
//   ※ 이 판단을 뒤집으려면 먼저 위 실측을 다시 할 것(scripts/probe-live-schema.mjs).
//     scripts/check-dualwrite.mjs 가 "여기 dual-write 가 없음"을 검사로 지키고 있다.
async function persistInspection(date, insp) {
    const isToday = date === getTodayStr();
    const { id, before, patch } = await writeWorkLogDay(date, current => ({
        inspection: current ? mergeInspection(current.inspection, insp, isToday) : insp,
    }));
    if (date === getTodayStr()) state.todayInspectionSaved = patch.inspection;
    // 재시도 중 역사를 중복 기록하지 않도록 커밋이 끝나고 이전 값을 남긴다.
    if (before) logChange(`workLogs/${id}`, JSON.stringify(before.inspection || ''), JSON.stringify(patch.inspection), { date, kind: '점검', op: 'update' });
}

async function saveInspectionDraft(date, slots) {
    let write = inspectionWrites.get(date);
    if (write && write.slots !== slots) {
        // 앞선 쓰기가 끝난 뒤 새 내용을 보낸다. 느린 옛 요청이 뒤늦게 덮지 않게 한다.
        await withTimeout(write.result, INSPECTION_CAP_MS, INSPECTION_SLOW);
        inspectionWrites.delete(date);
        write = null;
    }
    if (!write) {
        // 대기 상한 이후에도 서버 쓰기는 끝날 수 있다. 다시 눌러도 먼저 같은 응답을 확인한다.
        // 실패로 끝나면 캐시를 바로 비워, 다음 재시도가 옛 에러를 되돌려 주지 않게 한다.
        const entry = { slots, result: null };
        entry.result = persistInspection(date, slots).then(
            () => ({ ok: true }),
            error => { if (inspectionWrites.get(date) === entry) inspectionWrites.delete(date); return { error }; }
        );
        write = entry;
        inspectionWrites.set(date, write);
    }
    const result = await withTimeout(write.result, INSPECTION_CAP_MS, INSPECTION_SLOW);
    inspectionWrites.delete(date);
    if (!result.ok) throw result.error;
    if (state.todayInspection?.[date] === slots) delete state.todayInspection[date];
}

// meta = AI가 뽑은 위치·분류를 줄 단위로 같이 남긴 것(타임라인 검색·칩용).
// content는 손대지 않으므로 모아보기·인쇄·표준일지·엑셀 전부 무영향.
// 사용자가 일지를 손으로 고쳐 줄이 어긋나면 meta는 그 줄에서 못 찾을 뿐이고,
// 검색은 content 문자열 경로로 그대로 동작한다(조용한 열화 — 깨지지 않음).
// 붙인 사진을 그 날짜 일지 문서의 workPhotos 로 올린다.
// ★줄이 아니라 '하루' 단위다 — workPhotos 는 문서 필드고, 업무 기록 화면·표준일지가 읽는
//   자리도 같다. 어느 줄의 사진인지까지 나누려면 스키마를 바꿔야 하는데, 소장이 하루에
//   찍는 사진은 그날 일의 증빙이지 특정 문장의 증빙이 아니라 그럴 값어치가 없다.
// 실패해도 글은 이미 저장된 뒤다 — 사진만 초안에 남겨 다시 시도할 수 있게 둔다.
// 모아보기가 과거 월을 보고 있어도 당월 캐시(currentMonthLogs)가 어긋나지 않게 갱신·내림차순 유지한다(2026-12-18).
function syncCurrentMonthLog(id, date, patch) {
    if (!Array.isArray(state.currentMonthLogs) || state.currentMonthLogsMonth !== String(date || '').slice(0, 7)) return;
    const idx = state.currentMonthLogs.findIndex(d => (id && d.id === id) || d.date === date);
    if (patch === null) {
        if (idx >= 0) state.currentMonthLogs.splice(idx, 1);
        return;
    }
    const entry = { ...(idx >= 0 ? state.currentMonthLogs[idx] : {}), ...(id ? { id } : {}), date, ...patch };
    if (idx >= 0) state.currentMonthLogs[idx] = entry;
    else {
        state.currentMonthLogs.push(entry);
        state.currentMonthLogs.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    }
}

async function flushTodayPhotos(date) {
    const arr = state.currentTodayPhotos || [];
    if (!arr.length) return 0;
    const urls = await uploadPhotosToStorage(arr, 'worklogs');
    const { id: logId, patch } = await writeWorkLogDay(date, before => {
        const photos = before?.workPhotos || before?.photos;
        return { workPhotos: [...(Array.isArray(photos) ? photos : []), ...urls] };
    });
    syncCurrentMonthLog(logId, date, { workPhotos: patch.workPhotos });
    state.currentTodayPhotos = [];
    renderPhotos('today');
    return urls.length;
}

async function appendLogLines(date, items) {
    const sv = () => firebase.firestore.FieldValue.serverTimestamp();
    const joined = items.map(x => x.line).join('\n');
    // 폴백 저장 등으로 한 항목이 여러 줄일 수 있어 실제 저장 줄 단위로 펼친다 (앵커 로직과 같은 기준)
    // at = 적은 시각('HH:MM'). 일지는 하루에 문서 하나라 문서의 timestamp 로는 "이 줄을 언제
    //   적었나"를 알 수 없다 — 줄마다 남겨야 모아보기에서 '15:10 · 시설·수리'로 보여줄 수 있다.
    //   ★옛 기록에는 없다(뒤늦게 붙인 필드). 읽는 쪽은 없을 때를 반드시 견뎌야 한다.
    const at = timeLabel();
    const meta = items.flatMap(x => String(x.line).split('\n').map(s => s.trim()).filter(Boolean)
        .map(line => ({ line, cat: x.category || '', loc: (x.src && x.src.location) || '', at })));
    const { id: logId, patch } = await writeWorkLogDay(date, before => {
        const prev = (before?.content || '').trim();
        return {
            content: prev ? prev + '\n' + joined : joined,
            meta: [...(Array.isArray(before?.meta) ? before.meta : []), ...meta],
            timestamp: sv(),
        };
    });
    syncCurrentMonthLog(logId, date, { content: patch.content });

    // ── P0-3 dual-write ──────────────────────────────────────────────
    // ★기존 저장이 끝난 뒤에 부른다. 이 호출은 절대 throw 하지 않으며,
    //   실패해도 위 workLogs 저장은 이미 끝나 있다. 실패는 recordFailures 에 남는다.
    //   읽는 쪽은 아직 records 를 안 본다(P0-7 에서 화면을 옮긴다).
    //
    // ★meta 가 아니라 items 에서 만든다. meta 는 workLogs 에 저장되는 필드라
    //   거기에 원문을 넣으면 **기존 컬렉션의 형태가 바뀐다**(P0-3 승인 조건 위반).
    //   items[].src 가 draft 이고 draft.rawInput 이 소장이 친 원문이다.
    //   한 draft 가 여러 줄이면 그 줄들이 같은 원문을 공유한다(같은 입력에서 나왔으므로).
    await dualWriteRecords(items.flatMap((it) => {
        const src = it.src || {};
        return String(it.line).split('\n').map((s) => s.trim()).filter(Boolean)
            .map((line) => buildRecord({
                date,
                rawText: src.rawInput || line,   // 원문이 없으면(옛 경로) 줄로 대체
                text: line,
                kind: '일지',
                aiStatus: 'ok',            // 오늘 적기는 AI 추출을 거친 결과다
                source: 'today',
                inputId: src.inputId || null,   // ★P0-4: '원본 즉시 저장' 문서와 같은 사슬
                loc: src.location || '', at,
                legacyCategory: it.category || '',
                workLogId: logId,
            }));
    }));
    return logId;
}

const svNow = () => firebase.firestore.FieldValue.serverTimestamp();

// 일지 줄 찾기 — 정확히 같은 줄이 1개일 때만 성공.
// 0개(NOT_FOUND)·2개 이상(DUP)이면 던진다: 텍스트 역매칭 오삭제가 최대 위험이라 탭으로 위임
async function findLogId(a, date) {
    if (a.logId) return a.logId;
    const snap = await withTimeout(aptCol('workLogs').where('date', '==', date).limit(2).get(), 8000, '일지 조회 지연');
    if (snap.empty) throw new Error('NOT_FOUND');
    if (snap.docs.length !== 1) throw new Error('DUP');
    return snap.docs[0].id;
}

function findLogLine(data, a) {
    const lines = (data.content || '').split('\n');
    const hits = lines.reduce((acc, s, i) => (s.trim() === a.line.trim() ? [...acc, i] : acc), []);
    if (!hits.length) throw new Error('NOT_FOUND');
    if (hits.length > 1) throw new Error('DUP');
    return { lines, idx: hits[0] };
}

// 저장된 항목을 원래 자리에서 걷어낸다 — 삭제와 '구분 바꾸기'가 공유한다.
// 일지 줄 스플라이스는 사진·태그·설비점검을 보존해야 해서, 복제하면 한쪽만 고쳐지기 쉽다.
async function removeStored(a) {
    if (a.kind === '민원') {
        // ★민원 삭제와 대응 record 닫기를 batch 한 번에(api/records.js). 예전엔 record 쪽을
        //   기다리지 않아, 그 사이 창이 닫히면 원본 없는 record(고아)가 남았다.
        //   record 는 지우지 않고 닫는다 — 증거 시스템에서는 '지웠다'는 사실도 기록이어야 한다.
        const del = await commitComplaintDelete(a.id, { reason: '원본 민원 삭제' });
        logChange(`complaints/${a.id}`, a.line, '', { date: a.date || '', kind: '민원', op: 'delete' });
        if (del.slow) uiToast('연결이 느려 확인이 늦어요. 목록에서 사라졌으면 지워진 거예요.', 'info', 6000);

        return;
    }
    const date = a.logDate || a.date;
    const logId = await findLogId(a, date);
    const soleSource = await isOnlyWorkLog(date, logId);
    const legacyRef = `workLogs/${logId}`;
    const { before, patch } = await writeWorkLogDay(date, data => {
        const { lines, idx } = findLogLine(data, a);
        lines.splice(idx, 1);
        const rest = lines.some(line => line.trim()) ? lines.join('\n') : '';
        // 마지막 줄을 지워도 옛 사진·태그·점검·수기 지시가 있으면 문서를 남긴다.
        if (rest || data.workPhotos?.length || data.photos?.length || data.tags?.length || data.inspection || data.directive) {
            return { content: rest, timestamp: svNow() };
        }
        return null;
    }, logId);
    syncCurrentMonthLog(logId, date, patch === null ? null : { content: patch.content });
    logChange(legacyRef, a.line, '', { date, kind: '일지', op: 'delete' });
    await softDeleteRecords({ date, text: a.line, legacyRef, before: before.content, after: patch?.content, soleSource,
        reason: '원본 일지 줄 삭제', kind: '일지' });
}

export {
    INSPECTION_SLOW, mkAnchor, findAnchor, timeLabel, addComplaint, saveInspectionDraft, syncCurrentMonthLog,
    flushTodayPhotos, appendLogLines, svNow, findLogId, findLogLine, removeStored,
};
