// ============================================
// 오늘 적기 · 고치기·지우기 — 저장한 기록을 말이나 버튼으로 고치고, 지우고, 구분을 바꾼다.
// ★today.js 와 서로 부른다. 맨 바깥(파일이 읽히는 순간)에서는 저쪽 함수를 부르지 말 것 — 아직 준비되지 않았을 수 있다.
// ============================================
import { state } from '../store.js';
import { logChange, writeWorkLogDay } from '../api/firebase.js';
import { escHtml, uiConfirm, uiToast } from '../utils/dom.js';
import { lineOf } from '../utils/text.js';
import { getTodayStr } from '../utils/date.js';
import { updateRecordText, commitComplaintStatus, commitComplaintUpdate } from '../api/records.js';
import { refreshSiteSummary } from './summary.js';
import { renderThread, startCommand, autoGrow } from './today.js';
import { diffFromToday, dateLabel, lastDateWord, extractItems, textDates, toDraft } from './todayParse.js';
import {
    mkAnchor, findAnchor, timeLabel, addComplaint, syncCurrentMonthLog, appendLogLines, svNow, findLogId,
    findLogLine, removeStored,
} from './todayStore.js';
import { renderTodayFeed } from './todayFeed.js';

// 수정 대기 중 입력이 '취소'인가 — 취소 말만 있을 때만이다(2026-10-14 QA L02).
// ★첫머리만 보면 "아니 전화만 한거고 …" 같은 정정이 취소로 버려진다. 반대로 넓히면
//   "됐어 그냥"이 기록 내용으로 들어가므로 '그냥'·말끝까지 취소 말로 친다.
const EDIT_CANCEL_RE = /^(?:(?:아니(?:요|야)?|아냐|취소(?:해|할게|해줘|해요)?|됐어요?|그만(?:해|할게|해요)?|냅둬요?|놔둬요?|말아요?|안\s*할(?:래|게)?요?|하지\s*마(?:세요|요)?|그냥(?:\s*둬요?)?)[\s.,!?~…]*)+$/;
const EDIT_NO_PREFIX_RE = /^(?:아니(?:요|야)?|아냐)[\s,.…]+(?=\S)/;

// ── 말로 수정/삭제 ───────────────────────────────

// 참조해소 후보 = 이번 세션 저장분(todayRecent)만.
// 세션 밖 민원(민원탭에서 작성된 장문·다건 문서)은 의도적으로 제외 — 앵커 line이 80자 제목뿐이라
// 확인창이 제목만 보여준 채 본문 전체가 한 줄로 덮이거나 사진·메모째 삭제된다(리뷰 확정).
// 그 전 것은 알림 카드(탭→완료)나 민원 탭에서 처리 — "오늘 저장한 것만" 안내문과 범위 일치.
function candidateList() {
    return state.todayRecent.filter(a => !a.deleted);
}

// ref("507호", "옥상 누수")의 토큰이 전부 들어간 항목 우선, 없으면 일부 일치로 완화.
// ref가 비거나 지시대명사뿐이면("아까 그거") 최근 것 몇 개를 후보로 — 자동선택은 안 한다.
function matchCandidates(ref) {
    const cands = candidateList();
    // "그거/아까/방금" 류는 본문과 매칭이 안 되므로 토큰에서 제거 (실측: 모델이 ref="그거"를 반환)
    const toks = (ref || '').split(/\s+/).filter(Boolean)
        .filter(t => !/^(그거|그것|저거|이거|이것|아까|방금|마지막|최근|항목|거|것|민원|일지|기록)$/.test(t));
    if (!toks.length) return cands.slice(0, 4);
    const all = cands.filter(a => toks.every(t => a.line.includes(t)));
    return all.length ? all : cands.filter(a => toks.some(t => a.line.includes(t)));
}

const CMD_ERR = {
    NOT_FOUND: '그 기록을 찾지 못했어요. 이미 지워졌거나 다른 화면에서 고쳐진 것 같아요. 업무 기록 탭에서 확인해 주세요.',
    DUP: '같은 날짜의 일지가 여러 개이거나 같은 내용이 두 줄 이상 있어요. 업무 기록에서 직접 확인해 주세요.',
};

// extra — 민원일 때만 쓴다(applySmartEdit): {title, date, subjectMain, category}. 빈 값은 안 넘긴다.
async function applyEdit(a, newText, confirmFirst, extra = {}) {
    const run = async () => {
        state.todayBusy = true;
        renderThread();
        try {
            if (a.kind === '민원') {
                // 민원 문서와 대응 record 를 batch 한 번에 고친다(api/records.js) — 예전엔 record 쪽을
                // 기다리지 않고 넘어가, 그 사이 창이 닫히면 record 에 옛 문장이 남았다(모아보기가 그걸 읽는다).
                const up = await commitComplaintUpdate(a.id, {
                    content: newText, title: newText.split('\n')[0].substring(0, 80), ...extra, updatedAt: svNow(),
                });
                logChange(`complaints/${a.id}`, a.line, newText, { date: extra.date || a.date || '', kind: '민원', op: 'update' });
                if (extra.date) a.date = extra.date;
                if (extra.category) a.category = extra.category;
                if (up.slow) uiToast('연결이 느려 확인이 늦어요. 잠시 뒤 목록에서 확인해 주세요.', 'info', 6000);

            } else {
                const date = a.logDate || a.date;
                const logId = await findLogId(a, date);
                const legacyRef = `workLogs/${logId}`;
                const { before, patch } = await writeWorkLogDay(date, data => {
                    const { lines, idx } = findLogLine(data, a);
                    const wasLine = lines[idx];
                    lines[idx] = newText;
                    const meta = Array.isArray(data.meta)
                        ? { meta: data.meta.map(m => (m && m.line === wasLine.trim() ? { ...m, line: newText.trim() } : m)) } : {};
                    return { content: lines.join('\n'), ...meta, timestamp: svNow() };
                }, logId);
                syncCurrentMonthLog(logId, date, { content: patch.content });
                logChange(legacyRef, a.line, newText, { date, kind: '일지', op: 'update' });
                await updateRecordText({ date, legacyRef, before: before.content, after: patch.content, oldText: a.line, newText, kind: '일지' });
            }
            a.line = newText;
            state.todayMsgs.push({ role: 'ai', content: '고쳤어요.' });
            uiToast('수정되었습니다.');
        } catch (e) {
            console.error('간편기록 수정 오류:', e);
            state.todayMsgs.push({ role: 'ai', content: CMD_ERR[e.message] || '수정에 실패했어요. 잠시 후 다시 시도해주세요.' });
        } finally {
            state.todayBusy = false;
            renderThread();
            renderTodayFeed();
        }
    };
    if (confirmFirst) uiConfirm({ ok: '바꾸기', msg: `"${escHtml(a.line)}"<br>↓<br>"${escHtml(newText)}"<br>이렇게 바꿀까요?` }, run);
    else run();
}

// ══════════════════════════════════════════════════════════════════════
// 고치기 입력도 알아듣기 (2026-12-11 · 한빛 12-09 표준일지 민원 칸 사고)
// ══════════════════════════════════════════════════════════════════════
// ★사고: 연필을 누른 뒤의 입력칸은 겉모습이 평소와 같은데 '받아 적기만' 했다. 소장은 평소처럼
//   "어제 211호, 901호 방문차량 등록 요청 처리했고, 11월 관리단 임시총회 진행했어"라고 고쳐 말했고,
//   그 말투와 '어제'가 법정 서식 ③민원 칸에 그대로 인쇄됐다. 회의는 민원 안에 남아 일지와 겹쳤다.
// ★그래서 새 기록처럼 말한 고치기만 평소 추출(extractItems)을 태운다. 짧은 정정("결로였어",
//   "누수 아니고 결로")은 원래 문장 없이는 뜻을 잃으므로 지금처럼 그대로 바꾼다.
// ★프롬프트는 안 건드린다(§4.14 브리틀함). 원래 문장도 같이 보내지 않는다 — 2단 추출이 두 사건으로 자르고
//   inputOffset·textDates 같은 코드 판정이 오염된다.
// 신호: 날짜 말 · 동작을 말하는 말끝 · 일을 잇는 말. '~였어/이야'(지정사)는 신호가 아니다("결로였어").
//   '아니고/말고'는 잇는 말 목록에 일부러 없다 — "누수 아니고 결로"는 짧은 정정이다.
// ponytail: 규칙 기반 판별이라 놓치는 말투가 있다(그때는 예전처럼 그대로 들어갈 뿐 잃지는 않는다).
//   새 말끝이 실사용에서 나오면 EDIT_ACT_END_RE 에 더할 것.
const EDIT_DATE_RE = /그저께|그제|엊그제|어제|오늘|금일/;
const EDIT_ACT_END_RE = /(?:[했됐왔갔봤줬났쳤었](?:어요?|음|다|네요?|지요?)|(?:했|됐|합|됩)니다|해요|돼요|(?:라고|달라고|보라|하라)\s*(?:함|해|했))(?=[\s.,!?~…)]|$)/;
const EDIT_JOIN_RE = /(?:했고|하고|됐고|왔고|갔고|봤고|줬고|났고|했는데|했으며)(?=[\s,])/;
function editNeedsAi(text) {
    const s = String(text || '').trim();
    if (!s) return false;
    // 날짜 말만 남는 말("어제였어", "어제 한 거야")은 혼자서 뜻이 없다 — AI 로 보내면 빈 결과나 환각이다.
    const rest = s.replace(new RegExp(EDIT_DATE_RE.source, 'g'), '').replace(/[\s.,!?~…]/g, '')
        .replace(/^(?:한)?(?:거|것)?(?:였어요?|이었어요?|였음|이야|이에요|예요|야|임|에|요)?$/, '');
    if (!rest) return false;
    return EDIT_DATE_RE.test(s) || EDIT_ACT_END_RE.test(s) || EDIT_JOIN_RE.test(s);
}

// 원래 문장과 가장 많이 겹치는 항목 — 두 글자 이상 어절의 겹침 수. 동점이면 앞의 것.
function editOverlap(a, b) {
    const ta = new Set(String(a).split(/[\s,.·/()]+/).filter(w => w.length >= 2));
    return String(b).split(/[\s,.·/()]+/).filter(w => w.length >= 2 && ta.has(w)).length;
}
function pickEditMain(a, drafts) {
    const same = drafts.filter(d => d.kind === a.kind);
    const pool = same.length ? same : drafts;
    return pool.reduce((best, d) => (editOverlap(a.line, lineOf(d)) > editOverlap(a.line, lineOf(best)) ? d : best), pool[0]);
}

async function applySmartEdit(a, text) {
    if (!editNeedsAi(text)) { await applyEdit(a, text, false); return; }
    const origDate = a.logDate || a.date || getTodayStr();
    // 기준일: 입력에 날짜 말이 있으면 오늘(말한 시점 기준), 없으면 원래 기록 날짜를 지킨다.
    //   ★무조건 오늘로 두면 "…처리했고 …진행했어"(날짜 말 없음)가 어제 기록을 오늘로 밀어낸다.
    const said = lastDateWord(text) !== null || textDates(text, getTodayStr()).found > 0;
    const base = said ? getTodayStr() : origDate;
    let ex = null;
    state.todayBusy = true;
    state.todayBusyMsg = '고친 내용을 정리하는 중';
    renderThread();
    try { ex = await extractItems(text, base); }
    catch (e) { console.warn('고치기 정리 실패 — 그대로 바꿈:', String(e).slice(0, 120)); }
    finally { state.todayBusy = false; state.todayBusyMsg = ''; }
    // AI 가 '고쳐라'로 읽었으면 대상은 이미 정해져 있다 — 그 새 문장만 쓴다.
    if (ex && ex.op === 'edit' && String(ex.newText || '').trim()) { await applyEdit(a, String(ex.newText).trim(), false); return; }
    // 실패 · 명령(save/delete) · 빈 결과 → 예전처럼 그대로. ★명령은 절대 실행하지 않는다.
    if (!ex || ex.op !== 'add' || !Array.isArray(ex.items) || !ex.items.length) { await applyEdit(a, text, false); return; }
    // 설비 점검(ex.inspection)은 적용하지 않는다 — 고치기에서 ①설비 칸이 바뀌면 안 된다.
    // ★모델은 "211호, 901호 …처리"를 호실마다 한 건씩 나눈다(2026-12-11 실측 3/3). 그대로 두면 원래 한 건이던
    //   민원이 고칠 때마다 한 건씩 늘어난다(연속 고치기면 901호 민원이 두 벌). 원래 구분·같은 날·같은 문장이면
    //   위치만 합쳐 한 건으로 되돌린다.
    const drafts = [];
    for (const d of ex.items.map(x => toDraft(x, text, a.inputId || null, base))) {
        const twin = d.kind === a.kind && drafts.find(m => m.kind === d.kind && m.date === d.date && m.summary === d.summary);
        if (!twin) { drafts.push(d); continue; }
        if (d.location && !twin.location.split(/\s*,\s*/).includes(d.location)) twin.location = twin.location ? `${twin.location}, ${d.location}` : d.location;
    }
    const main = pickEditMain(a, drafts);
    const extras = drafts.filter(d => d !== main);
    // ★구분은 바꾸지 않는다 — 민원이 일지로 사라지면 미해결 민원이 알림에서 조용히 빠진다.
    //   다듬은 문장·날짜·위치만 가져온다(같은 구분 항목이 없어도).
    const mainLine = lineOf(main);
    // 사흘 이상 지난 날짜로 **새로** 가는 것만 묻는다(오인식으로 과거 일지가 조용히 바뀌는 사고 방지 · saveTodayDraft 와 같은 자).
    //   원래 기록 날짜 그대로인 것은 옛 기록을 고치는 정상 경우라 묻지 않는다.
    const moves = [main, ...extras].filter(d => d.date !== origDate && diffFromToday(d.date) < -2);
    const go = () => commitSmartEdit(a, main, mainLine, extras, origDate);
    if (moves.length) {
        renderThread();   // busy 를 내린 화면 — 취소해도 입력칸이 잠기지 않는다
        uiConfirm({ ok: '저장', msg: '사흘 이상 지난 날짜가 있어요. 그대로 저장할까요?' }, go);
        return;
    }
    await go();
}

// ★순서: 나머지를 **먼저 저장**하고 그다음 원래 기록을 고친다('구분 바꾸기'와 같은 불변식).
//   뒤집으면 원래 기록에서 빠진 내용이 저장되기 전에 창이 닫힐 때 사라진다. 이 순서면 최악이 중복이다.
// ★초안(todayDrafts)으로 넘기지 않는다 — 메모리에만 있다가 새로고침에 사라지고, 사흘-과거면 자동 저장도 보류된다.
async function commitSmartEdit(a, main, mainLine, extras, origDate) {
    if (extras.length) {
        state.todayBusy = true;
        state.todayBusyMsg = '나눈 기록을 저장하는 중';
        renderThread();
        const saved = [];
        try {
            for (const d of extras.filter(x => x.kind === '민원')) saved.push(await addComplaint(d));
            const byDate = new Map();
            for (const d of extras.filter(x => x.kind !== '민원')) (byDate.get(d.date) || byDate.set(d.date, []).get(d.date)).push({ line: lineOf(d), category: d.category, src: d });
            for (const [date, items] of byDate) {
                const logId = await appendLogLines(date, items);
                for (const it of items) saved.push(mkAnchor({ kind: '일지', logId, logDate: date, line: it.line, category: it.category, date, inputId: it.src.inputId || null, at: timeLabel() }));
            }
        } catch (e) {
            console.error('고치기 — 나눈 기록 저장 실패:', e);
            // 원래 기록은 건드리지 않는다(유실 0). 먼저 저장된 것은 아래 말풍선에서 지울 수 있다.
            state.todayMsgs.push({ role: 'ai', content: '나눈 기록을 저장하지 못해 원래 기록은 그대로 두었어요. 잠시 후 다시 고쳐 주세요.' });
            if (saved.length) state.todayMsgs.push({ role: 'saved', head: `${saved.length}건은 먼저 저장됐어요.`, keys: saved.map(x => x.k) });
            return;
        } finally {
            state.todayBusy = false;
            state.todayBusyMsg = '';
            renderThread();
        }
        const nC = saved.filter(x => x.kind === '민원').length, nL = saved.length - nC;
        // ★원래 기록(a.k)도 이 말풍선에 같이 넣는다 — 고치기·× 단추는 마지막 저장 말풍선에만 붙어서
        //   (renderThread lastSavedIdx), 빼면 방금 고친 원래 카드를 다시 못 고친다(사고 때 소장은 두 번 연달아 고쳤다).
        state.todayMsgs.push({ role: 'saved', head: `${[nL && `일지 ${nL}건`, nC && `민원 ${nC}건`].filter(Boolean).join(' · ')}을 나눠 저장했어요.`, keys: [a.k, ...saved.map(x => x.k)] });
    }
    if (a.kind === '민원') {
        await applyEdit(a, mainLine, false, {
            title: String(main.summary || mainLine).split('\n')[0].substring(0, 80),
            ...(main.date !== origDate ? { date: main.date } : {}),
            ...(main.location ? { subjectMain: main.location } : {}),
            ...(main.category ? { category: main.category } : {}),
        });
        return;
    }
    if (main.date === origDate) { await applyEdit(a, mainLine, false); return; }
    // 일지는 날짜마다 문서가 하나라 그 자리에서 날짜를 못 바꾼다 — 새 날짜에 넣고, 그다음 원래 줄을 걷어낸다.
    state.todayBusy = true;
    renderThread();
    try {
        const logId = await appendLogLines(main.date, [{ line: mainLine, category: main.category, src: main }]);
        try { await removeStored(a); }
        catch (e2) { console.error('고치기 — 원래 줄 정리 실패:', e2); uiToast('옮기긴 했는데 원래 날짜에 한 줄이 남았어요. 확인해 주세요.', 'error'); }
        Object.assign(a, { line: mainLine, date: main.date, logId, logDate: main.date, category: main.category || a.category });
        state.todayMsgs.push({ role: 'ai', content: `${dateLabel(main.date)} 일지로 옮겨 고쳤어요.` });
        uiToast('수정되었습니다.');
    } catch (e) {
        console.error('고치기 — 날짜 옮기기 실패:', e);
        state.todayMsgs.push({ role: 'ai', content: CMD_ERR[e.message] || '수정에 실패했어요. 잠시 후 다시 시도해주세요.' });
    } finally {
        state.todayBusy = false;
        renderThread();
        renderTodayFeed();
    }
}

// 분류가 틀렸을 때 저장한 뒤에도 되돌린다. AI 분류는 실측 90%대라 열 줄에 한 줄쯤 어긋나는데,
// ★민원이 일지로 들어가면 '오늘 챙길 일'에서 조용히 빠져 소장이 잊는다. 반대 방향은 알림이
//   하나 더 뜰 뿐이라 훨씬 가볍다 — 그래서 되돌리는 길이 반드시 있어야 한다.
// 컬렉션이 달라 update로는 못 옮긴다. ★반드시 '넣고 나서 걷어낸다' — 순서를 뒤집으면 뒤쪽이
//   실패했을 때 기록이 사라진다. 이 순서면 최악이 눈에 보이는 중복이고, 그건 지우면 그만이다.
export function switchSavedKind(el) {
    const a = findAnchor(el.dataset.k);
    if (!a || a.deleted || state.todayBusy) return;
    const to = a.kind === '민원' ? '일지' : '민원';
    uiConfirm({ ok: '옮기기', msg: `"${escHtml(a.line)}"<br>이 기록을 ${to === '민원' ? '민원으로' : '일지로'} 옮길까요?` }, async () => {
        state.todayBusy = true;
        renderThread();
        try {
            const date = a.logDate || a.date || getTodayStr();
            const from = { ...a };   // 걷어낼 원본 좌표 — 아래에서 a를 갈아끼우므로 미리 복사
            let newId = null;
            if (to === '민원') {
                // addComplaint가 앵커를 새로 만들지만 말풍선은 기존 키(a.k)를 들고 있다.
                // 새 앵커는 id만 취하고 스택에서 뺀다 — 안 빼면 같은 줄이 후보 목록에 두 번 뜬다.
                // ★inputId 를 같이 넘긴다 — 같은 입력에서 나왔다는 사슬(P0-4)이 구분을 바꿔도 안 끕긴다
                // 위치 — 일지 줄에는 따로 안 남아 있어 줄에서 호수를 집는다. 빈칸이면 민원 카드에 호수가 안 떴다(QA 12-01 §3)
                // ponytail: 'N호'만 집는다(승강기 '1호기'·지하철 'N호선' 제외). 층·상호 등은 비운다 — 원문에 있으니 내용엔 남는다
                const room = (String(a.line).match(/\d{1,4}\s*호(?![기선])/) || [''])[0].replace(/\s+/g, '');
                const na = await addComplaint({ date, summary: a.line, location: a.location || room, category: a.category, inputId: a.inputId || null });
                state.todayRecent = state.todayRecent.filter(x => x !== na);
                newId = na.id;
            } else {
                newId = await appendLogLines(date, [{ line: a.line, category: a.category, src: { inputId: a.inputId || null } }]);
            }
            // 여기부터는 이미 새 자리에 들어간 뒤다. 걷어내기가 실패해도 기록은 살아 있으므로
            // 되돌리지 않고, 중복이 남았다고 알린다(조용히 두면 같은 건이 두 곳에서 센다).
            try { await removeStored(from); }
            catch (e2) {
                console.error('구분 변경 — 원래 자리 정리 실패:', e2);
                uiToast('옮기긴 했는데 원래 자리에 하나가 남았어요. 확인해 주세요.', 'error');
            }
            Object.assign(a, to === '민원'
                ? { kind: '민원', id: newId, date, logId: null, logDate: null, status: '처리중' }
                : { kind: '일지', id: null, date, logId: newId, logDate: date });
            state.todayMsgs.push({ role: 'ai', content: `${to === '민원' ? '민원으로' : '일지로'} 옮겼어요.` });
            uiToast('옮겼습니다.');
        } catch (e) {
            console.error('구분 변경 오류:', e);
            state.todayMsgs.push({ role: 'ai', content: CMD_ERR[e.message] || '옮기지 못했어요. 잠시 후 다시 시도해주세요.' });
        } finally {
            state.todayBusy = false;
            renderThread();
            renderTodayFeed();
        }
    });
}

// 초안 단계에서 구분을 바꾼다 — 아직 저장 전이라 화면 상태만 건드리면 된다.
export function toggleDraftKind(el) {
    const d = state.todayDrafts[Number(el.dataset.idx)];
    if (!d || state.todayBusy) return;
    d.kind = d.kind === '민원' ? '일지' : '민원';
    renderThread();
}

function applyDelete(a) {
    // 지울 그 문장을 그대로 보여주고 확인 — 파괴 동작의 유일한 관문
    uiConfirm({ ok: '지우기', msg: `"${escHtml(a.line)}"<br>이 ${a.kind === '민원' ? '민원을' : '기록을'} 지울까요? 되돌릴 수 없어요.` }, async () => {
        state.todayBusy = true;
        renderThread();
        try {
            await removeStored(a);
            a.deleted = true;
            // 같은 항목이 수정 대기 중이었다면 해제 (유령 배너 → 다음 입력이 NOT_FOUND로 새는 것 방지)
            if (state.todayPending && state.todayPending.k === a.k) state.todayPending = null;
            state.todayMsgs.push({ role: 'ai', content: '지웠어요.' });
            uiToast('삭제되었습니다.');
        } catch (e) {
            console.error('간편기록 삭제 오류:', e);
            state.todayMsgs.push({ role: 'ai', content: CMD_ERR[e.message] || '삭제에 실패했어요. 잠시 후 다시 시도해주세요.' });
        } finally {
            state.todayBusy = false;
            renderThread();
            renderTodayFeed();
        }
    });
}

// 저장 카드의 [수정]/[삭제] 버튼 — 대상이 명시적이라 참조해소 불필요
export function editSavedItem(el) {
    const a = findAnchor(el.dataset.k);
    if (!a || a.deleted || state.todayBusy) return;
    startCommand('edit', a, '');
}
export function deleteSavedItem(el) {
    const a = findAnchor(el.dataset.k);
    if (!a || a.deleted || state.todayBusy) return;
    applyDelete(a);
}
// 민원 상태를 접수 ↔ 완료로 바꾼다.
// ★저장할 때는 언제나 '처리중'으로 들어간다. 소장이 "조치함"이라고 말해도 그게 정말
//   종결인지는 모델이 정할 일이 아니다 — 오판해서 완료로 넣으면 미해결 민원이 알림에서
//   조용히 사라진다(반대 방향 오류는 한 번 눌러 지우면 그만이라 훨씬 가볍다).
//   그래서 안전한 쪽을 기본값으로 두고, 판단은 초안 카드에서 사람이 한 번 누른다.
export async function toggleComplaintStatus(el) {
    const a = findAnchor(el.dataset.k);
    if (!a || a.kind !== '민원' || a.deleted || state.todayBusy) return;
    const prev = a.status === '완료' ? '완료' : '처리중';
    const next = prev === '완료' ? '처리중' : '완료';
    a.status = next;
    renderThread();                       // 누른 즉시 반영 — 저장은 뒤따라간다
    try {
        await commitComplaintStatus(a.id, {     // records 상태도 같은 batch 로 따라간다(2-20)
            status: next,
            updatedAt: svNow(),
            // 완료 시각은 민원 화면·통계가 쓰는 필드다. 되돌리면 같이 지운다
            resolvedAt: next === '완료' ? svNow() : firebase.firestore.FieldValue.delete(),
        });
        refreshSiteSummary().catch(() => {});   // 본사 관제뷰 캐시 갱신
    } catch (e) {
        a.status = prev;                  // 저장이 안 됐으면 화면도 되돌린다
        renderThread();
        console.error('민원 상태 변경 실패:', e);
        uiToast('상태를 바꾸지 못했어요. 다시 눌러 주세요.');
    }
}

// 후보 2건+에서 하나를 탭으로 선택

export function chooseTodayTarget(el) {
    const sel = state.todayChoose;
    const a = findAnchor(el.dataset.k);
    if (!sel || !a || a.deleted) { uiToast('이미 지난 요청이에요. 다시 말씀해 주세요.'); return; }
    state.todayChoose = null;
    expireChooseCards();
    startCommand(sel.op, a, sel.newText);
}
// 후보 카드는 최신 1장만 유효 — 소비되거나 새 입력이 오면 지난 카드로 강등
function expireChooseCards() {
    state.todayMsgs.forEach(m => { if (m.role === 'choose') m.done = true; });
}
export function cancelTodayPending() {
    state.todayPending = null;
    const input = document.getElementById('todayInput');
    if (input) { input.value = ''; autoGrow(); }
    renderThread();
}

export { EDIT_CANCEL_RE, EDIT_NO_PREFIX_RE, matchCandidates, applyEdit, applySmartEdit, applyDelete, expireChooseCards };
