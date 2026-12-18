import { initDashboardListeners } from './dashboard.js';
import { initTodayListeners } from './today.js';
import { initComplaintTab } from './complaints.js';
import { renderCalendar, loadEvents } from './calendar.js';
import { clearAllSubscriptions } from '../subscriptions.js';
import { loadLogs, checkExistingLog } from './worklog.js';
import { loadApprovals } from './approvals.js';
import { loadMeetings } from './meetings.js';
import { state } from '../store.js';
import { db, auth, setAptId, setAptName } from '../api/firebase.js';
import { html, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, changeTab, uiToast } from '../utils/dom.js';
import { fetchWithTimeout, withTimeout } from '../utils/date.js';
import { renderTagSelector, renderLogTagFilter } from './tags.js';
import { activateDrafts, clearAllDrafts } from './drafts.js';
import { onHqEnter } from './hq.js';
import { refreshSiteTab } from '../navigation.js';
import { loadSeal } from './photos.js';
import * as usage from '../usage.js';

// 로그인 화면 — 프로필 카드 선택 (한빛 카드 + 데모 카드 공용)
function loginPickCard(el) {
    // 카드 선택은 화면 전체에서 단일선택. 한빛 카드와 데모 카드 모두에서 해제 후 선택
    document.querySelectorAll('.lp-card, .lp-list-item').forEach(c => c.classList.remove('selected'));
    el.classList.add('selected');
    window._selectedLoginEmail = el.dataset.email || '';
    // 카드 선택 직후 비번 입력으로 포커스 — "비번만 치면 끝" 흐름
    setTimeout(() => {
        const passInput = document.getElementById('loginPass');
        if (passInput) {
            passInput.focus();
            passInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }, 80);
}

// "다른 방법으로 로그인" — 데모 시연 영역 펼치기
function loginUseCustomEmail() {
    const section = document.getElementById('loginDemoSection');
    if (!section) return;
    const isHidden = section.style.display === 'none' || !section.style.display;
    section.style.display = isHidden ? 'block' : 'none';
}

// 본사(HQ) 모드 진입 — 소장 UI(사이드바·탭)를 통째로 감추고 본사 화면만 띄운다.
// 소장 화면을 재사용하지 않는 이유: 전부 aptCol()/단일 APT_ID에 묶여 있어 본사 계정에선 throw.
async function enterHqMode() {
    document.getElementById('loginScreen').style.display = 'none';
    const hq = document.getElementById('hqScreen');
    if (hq) hq.style.display = 'flex';
    // 분쟁 도우미는 소장 전용 — 본사 계정은 aptId claim이 없어 호출 자체가 403이다.
    const fab = document.getElementById('dspFab');
    if (fab) fab.style.display = 'none';
    await onHqEnter();
}

// 로그인 화면 — 비밀번호 눈 토글
function loginToggleEye(btn) {
    const input = btn.closest('.lp-pw-wrap').querySelector('.lp-pw-input');
    // ★2026-08-27 복원 — f6e23ec 이전 동작(input.type 전환)으로 되돌렸다.
    //   CSS 의 -webkit-text-security 를 걷었으므로 클래스 토글로는 더 이상 가려지지 않는다.
    //   이 둘은 한 쌍이다: 한쪽만 되돌리면 눈 버튼이 조용히 죽거나 비번이 노출된다.
    const isShowing = input.type === 'text';
    input.type = isShowing ? 'password' : 'text';
    btn.style.color = isShowing ? '#CBD5E1' : '#3B82F6';
}

// ── 비밀번호 변경 ────────────────────────────────────────────
// 앱 안에 있어야 하는 이유: 계정 이메일이 실제로 메일을 받는 주소가 아니다(staff@example.com 등).
//   Firebase 재설정 메일이 갈 곳이 없어, 지금까지는 콘솔 없이 비번을 바꿀 방법이 아예 없었다.
//   시연·인수인계로 비번이 외부에 나가는 일은 실제로 생긴다(2026-08-13 위탁사 시연).
// updatePassword는 다른 기기의 refresh 토큰을 무효화한다 → 남이 열어둔 세션도 최대 1시간 안에 끊긴다.
const PW_EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';

// 로그인 화면과 같은 구조(type=text + CSS 마스킹 + 눈 토글) — type=password의 Chrome 유출 경고 회피
// ★2026-08-27: type="text" 였다. styles.css 의 `-webkit-text-security` 로 가리고 있었는데
//   그 마스킹을 걷으면서(§4.17 복원) **이 칸들이 평문으로 보이게 됐다.** 로그인 칸만 고치고
//   같은 클래스를 쓰는 여기를 놓친 것이다 — §9 '한 쌍' 목록에 적힌 그 함정에 실제로 걸렸다.
//   이제 native type=password 로 가린다. 눈 버튼은 loginToggleEye 가 type 을 바꾼다.
function pwField(id, label, ac = 'new-password') {
    return html`
        <div class="pw-label">${label}</div>
        <div class="lp-pw-wrap" style="margin-bottom:18px;">   <!-- 칸 사이를 벌린다: 라벨↔자기 칸 7px 대비 2.6배라 어느 라벨이 어느 칸의 것인지 한눈에 갈린다 -->
            <input class="lp-pw-input" type="password" id="${id}" autocomplete="${ac}">
            <button class="lp-pw-toggle" type="button" data-action="loginToggleEye" aria-label="비밀번호 보기" title="비밀번호 보기">${html.raw(PW_EYE)}</button>
        </div>`;
}

// ── 카톡 연결 ────────────────────────────────────────────────
// 앱에서 6자리를 받아 카톡 채널에 그 숫자만 보내면 이어진다. 이후 카톡에 적는 것은
// '분류 전 기록'으로 받아 두고, '오늘'을 열 때 일지·민원으로 정리된다(스킬 서버 = functions/kakao.js ·
// 정리 = today.js classifyKakaoInbox · 2026-10-02).
// ★코드는 10분·1회용이다 — "지금 내 폰에서 한 번 잇는" 용도라 살아 있을 이유가 없다.
const KAKAO_LINK_FN = 'https://us-central1-buildingdaily-app.cloudfunctions.net/issueKakaoLinkCode';

async function openKakaoLink() {
    showLoading('연결 번호를 받는 중...');
    let data;
    try {
        const token = await withTimeout(auth.currentUser.getIdToken(), 10000, '로그인 확인 지연');
        const res = await fetchWithTimeout(KAKAO_LINK_FN,
            { method: 'POST', headers: { Authorization: 'Bearer ' + token } }, 20000);
        data = await res.json();
        if (!res.ok || !data.code) throw new Error(data.error || '발급 실패');
    } catch (e) {
        hideLoading();
        console.error('카톡 연결코드 발급 실패:', e);
        uiAlert('연결 번호를 받지 못했어요. 잠시 뒤 다시 눌러 주세요.');
        return;
    }
    hideLoading();
    document.getElementById('uiModalMsg').innerHTML = html`
        <div class="modal-title">카톡으로 적기</div>
        <div class="modal-desc">
            카카오톡에서 <b>건물데일리</b> 채널을 친구 추가한 뒤,<br>
            아래 숫자를 그대로 보내 주세요.
        </div>
        <div style="font-size:32px; font-weight:900; letter-spacing:.18em; color:var(--primary);
                    background:var(--primary-bg); border-radius: var(--ds-radius-card); padding:14px 0; margin-bottom:12px;">${data.code}</div>
        <div style="font-size:13px; color:var(--text-sub); line-height:1.7; text-align:left;">
            ${data.expiresInMin}분 안에 보내 주세요. 연결되면 카톡에 적은 것이 '오늘'에 모여요.
        </div>`;
    const cancelBtn = document.getElementById('modalCancel');
    const confirmBtn = document.getElementById('modalConfirm');
    cancelBtn.style.display = 'none';
    confirmBtn.textContent = '닫기';
    confirmBtn.onclick = closeModal;
    document.getElementById('uiModal').style.display = 'flex';
}

function openPwChange() {
    document.getElementById('uiModalMsg').innerHTML = html`
        <div class="modal-title">비밀번호 변경</div>
        <div style="font-weight:500; text-align:left;">
            ${pwField('pwCur', '지금 비밀번호', 'current-password')}
            ${pwField('pwNew', '새 비밀번호 (8자 이상)')}
            ${pwField('pwNew2', '새 비밀번호 다시 입력')}
            <p id="pwErr" class="form-err" style="display:none; margin:2px 0 0;"></p>
        </div>`;

    // §4.3: uiAlert/uiConfirm이 라벨을 확인/취소로 리셋하므로 여기서 매번 다시 세팅
    const cancelBtn = document.getElementById('modalCancel');
    const confirmBtn = document.getElementById('modalConfirm');
    cancelBtn.style.display = 'block';
    cancelBtn.textContent = '취소';
    cancelBtn.onclick = closeModal;
    confirmBtn.textContent = '변경하기';
    confirmBtn.onclick = () => doPwChange(false);
    document.getElementById('uiModal').style.display = 'flex';

    // Enter로 제출. 입력칸은 열 때마다 새로 그려지므로 리스너가 쌓이지 않는다(#uiModalMsg에 걸면 쌓임)
    ['pwCur', 'pwNew', 'pwNew2'].forEach(id => {
        document.getElementById(id).addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); doPwChange(); }
        });
    });
    setTimeout(() => document.getElementById('pwCur').focus(), 80);
}

// ── 최초 로그인 비밀번호 변경(강제) ────────────────────────────
// 일반 변경(openPwChange)과 다른 점: 취소 버튼이 없고, 바꾸기 전에는 앱으로 못 들어간다.
const CLEAR_PW_FN = 'https://us-central1-buildingdaily-app.cloudfunctions.net/clearMustChangePw';

// 강제 변경에서 '지금 비밀번호'를 물을지 — 기본은 안 묻는다.
// updatePassword 가 requires-recent-login 을 낼 때만 켜서 칸을 하나 더 붙인다.
let forcedNeedCur = false;

// ★문구는 '첫 사용'과 '보안 변경'을 구분하지 않는다 (2026-08-27).
//   mustChangePw 는 두 경우에 같은 플래그라, 구분하려면 이유를 claims 로 실어 보내고
//   여기서 읽어야 한다. 그 배선을 더하는 대신 **양쪽 모두에 참인 문구**로 바꿨다 —
//   옛 문구 '처음 쓰시는 계정입니다'는 5개월 쓰신 관리단에게 사실이 아니었다.
//   'pwCur' 라벨의 '(문자로 받으신 것)'도 같은 이유로 '(방금 로그인에 쓰신 것)'으로 바꿨다.
//   계정별로 다른 말을 해야 할 이유가 생기면 그때 claims 에 reason 을 싣는다.
function openForcedPwChange() {
    // ★기본 화면에는 '지금 비밀번호' 칸이 없다 (2026-08-19 실사용자 실패로 제거).
    //   제목도 안내문도 "새로 정해 주세요"인데 첫 칸만 옛 비밀번호를 요구하면 거기에
    //   새 비밀번호를 치게 된다. 재인증이 실패하고, 몇 번 더 하면 계정이 잠긴다.
    //   방금 그 비밀번호로 로그인해 온 경우가 대부분이라 물을 이유도 없다.
    // ★단 세션이 오래됐으면(자동 로그인으로 들어왔거나 모달 앞에서 지체했으면)
    //   Firebase 가 updatePassword 를 requires-recent-login 으로 거절한다. 그때만
    //   칸을 붙이고 **왜 묻는지 함께 말한다**. 처음부터 묻는 것과 다르다.
    const who = (auth.currentUser && auth.currentUser.email) || '';
    document.getElementById('uiModalMsg').innerHTML = html`
        <div class="modal-title">비밀번호를 변경해 주세요.</div>
        <div class="modal-desc">
            새 비밀번호를 설정해 주세요.
        </div>
        ${who ? html`<div class="acct-note">${who}</div>` : ''}
        <div style="font-weight:500; text-align:left;">
            ${forcedNeedCur ? html`
                <div class="acct-warn">
                    시간이 조금 지나서, 지금 쓰고 계신 비밀번호를 한 번만 더 확인할게요.
                </div>
                ${pwField('pwCur', '지금 쓰고 계신 비밀번호 (방금 로그인에 쓰신 것)', 'current-password')}` : ''}
            ${pwField('pwNew', '새 비밀번호 (8자 이상)')}
            ${pwField('pwNew2', '새 비밀번호 다시 입력')}
            <!-- 이름 — 공문 기안자란에 들어간다. 여기서 한 번 받아 두면 소장이 공문마다 안 쳐도 된다.
                 선택값이다: 비워도 진행된다(안 받는다고 계정을 못 쓰게 만들 이유가 없다). -->
            <input type="text" id="pwName" placeholder="이름 (기안자란에 들어갑니다 · 선택)"
                   autocomplete="name" maxlength="40"
                   style="width:100%; box-sizing:border-box; height:46px; padding:0 14px; margin-top:2px;
                          border:1.5px solid var(--line-input); border-radius: var(--ds-radius-input);
                          font-size:16px; font-family:inherit;">
            <p id="pwErr" class="form-err" style="display:none; margin:2px 0 0;"></p>
        </div>`;

    const cancelBtn = document.getElementById('modalCancel');
    const confirmBtn = document.getElementById('modalConfirm');
    // 건너뛰기는 여전히 없다 — 비밀번호를 안 바꾸고 앱에 들어갈 길은 그대로 막혀 있다.
    // 이 버튼은 '건너뛰기'가 아니라 '나가기'다.
    // ★없으면 진짜로 갇힌다: 자동 로그인(§4.15)이라 탭을 닫고 다시 열어도 같은 자리로
    //   돌아오고, 앱에 못 들어갔으니 로그아웃 버튼에도 닿지 못한다. 남는 길이 브라우저
    //   저장소를 지우는 것뿐이었다. 실제로 남의 계정(파일럿 현장)으로 잘못 들어와
    //   여기 갇혔고, 그대로 바꿨으면 소장에게 줄 임시 비밀번호가 죽을 뻔했다.
    cancelBtn.style.display = 'block';
    cancelBtn.textContent = '다른 계정으로 로그인';
    cancelBtn.onclick = requestLogout;
    confirmBtn.textContent = '변경하고 시작하기';
    confirmBtn.onclick = () => doPwChange(true);
    document.getElementById('uiModal').style.display = 'flex';
    const first = forcedNeedCur ? 'pwCur' : 'pwNew';
    setTimeout(() => document.getElementById(first).focus(), 80);
}

// 입력 검증 — 통과하면 '', 아니면 사용자에게 보여줄 문구
// needCur — 강제 변경이라도 세션이 오래돼 '지금 비밀번호' 칸이 붙었으면(forcedNeedCur) 일반 변경처럼 필수다.
//   예전엔 그 칸이 비어도 통과해 빈 비밀번호로 재인증을 시도하고 Firebase 오류로 끝났다(QA 12-01 §7 '두 경로 검사 불일치').
function validatePwChange(cur, np, np2, forced, needCur = false) {
    if ((!forced || needCur) && !cur) return '지금 쓰는 비밀번호를 입력해 주세요.';
    if (np.length < 8) return '새 비밀번호는 8자 이상으로 정해 주세요.';
    if (np !== np2) return '새 비밀번호가 서로 다릅니다. 다시 입력해 주세요.';
    if (cur && np === cur) return '지금 쓰는 비밀번호와 다르게 정해 주세요.';
    return '';
}

// 이름을 계정(users/{uid}.name)에 저장한다 — 기기를 바꿔도 따라오고, 공문 기안자란이 자동으로 찬다.
// 보안규칙상 자기 문서만 쓸 수 있다(§3.4). merge:true 라 다른 필드는 그대로.
async function saveUserName(user, raw) {
    const name = String(raw || '').trim().slice(0, 40);
    if (!name || !user) return;
    try {
        await db.collection('users').doc(user.uid).set({ name }, { merge: true });
        state.currentUserName = name;
    } catch (e) {
        console.error('이름 저장 실패(진행에는 영향 없음):', e);
    }
}

async function doPwChange(forced) {
    const user = auth.currentUser;
    // 강제 변경 화면에는 '지금 비밀번호' 칸이 없다(방금 그 비밀번호로 로그인해 왔으므로)
    const curEl = document.getElementById('pwCur');
    const cur = curEl ? curEl.value : '';
    const np = document.getElementById('pwNew').value;
    const errEl = document.getElementById('pwErr');
    const fail = (msg) => { errEl.textContent = msg; errEl.style.display = 'block'; };

    if (!user) { closeModal(); uiAlert('로그인이 풀렸습니다. 다시 로그인한 뒤 변경해 주세요.'); return; }

    const invalid = validatePwChange(cur, np, document.getElementById('pwNew2').value, forced, forcedNeedCur);
    if (invalid) { fail(invalid); return; }

    showLoading('비밀번호 변경 중...');
    try {
        // 재인증 먼저 — 로그인한 지 오래된 세션은 updatePassword가 requires-recent-login으로 거절한다.
        // 남이 훔쳐본 화면으로 비번을 바꿔버리는 것도 이 단계가 막는다(지금 비번을 알아야 통과).
        // 강제 변경은 기본적으로 재인증을 건너뛴다(방금 그 비밀번호로 로그인해 왔으므로).
        // 다만 세션이 오래돼 한 번 거절당했으면 칸이 붙어 있고, 그때는 재인증한다.
        // 일반 변경은 언제나 확인한다(남이 열어둔 화면으로 바꾸는 것을 막는 관문).
        if (!forced || forcedNeedCur) {
            await user.reauthenticateWithCredential(
                firebase.auth.EmailAuthProvider.credential(user.email, cur));
        }
        await user.updatePassword(np);
        // 강제 변경이면 서버 플래그를 지우고 곧바로 앱으로 들어간다.
        // 여기서 실패하면 다음 로그인 때 또 물어볼 뿐이라 치명적이지 않다(사용자에겐 알리지 않는다).
        if (forced) {
            // 이름은 있으면 계정에 붙인다. merge 로 써서 role·title·aptId 를 덮지 않는다.
            // ★실패해도 비밀번호 변경은 이미 끝났다 — 여기서 throw 하면 소장이 갇힌다.
            await saveUserName(user, (document.getElementById('pwName') || {}).value);
            try {
                const token = await withTimeout(user.getIdToken(true), 10000, '로그인 확인 지연');
                const res = await fetchWithTimeout(CLEAR_PW_FN,
                    { method: 'POST', headers: { Authorization: 'Bearer ' + token } }, 20000);
                if (!res.ok) console.error('비밀번호 변경 플래그 해제 응답 오류:', res.status);
            } catch (e) { console.error('비밀번호 변경 플래그 해제 실패:', e); }
            hideLoading();
            closeModal();
            forcedNeedCur = false;   // 다음 계정에 이 상태가 새지 않게
            uiToast('비밀번호가 바뀌었습니다. 이제 시작하실 수 있어요.');
            // ★수동 진입으로 표시한다 — 방금 사용자가 비밀번호를 직접 쳤다.
            //   안 세우면 '자동 로그인 · ○○님' 배너가 뜬다(2026-08-27 실측). enterApp 은
            //   mustChangePw 에서 throw 하고 나오므로 doLogin 이 세운 값이 남아 있지 않다.
            manualLogin = true;
            try { await enterApp(user); } catch (e) { console.error('진입 실패:', e); }
            return;
        }
        hideLoading();
        closeModal();
        // ★2026-08-27 실측으로 문구를 고쳤다. 여기엔 '세션이 계속 갱신될 수 있어 1시간 안에
        //   끊긴다고 단정하면 거짓'이라고 적혀 있었는데, 사실이 아니다 — updatePassword 는
        //   validSince 를 올리고 그 전에 발급된 refresh token 은 TOKEN_EXPIRED 로 거부된다
        //   (일회용 계정으로 직접 확인). 바로 위 71행 주석이 처음부터 맞게 적고 있었다.
        //   그러니 '그 기기에서 로그아웃하라'고 시킬 필요가 없다. 다만 즉시는 아니다 —
        //   이미 발급된 ID 토큰이 만료될 때까지 최대 1시간은 그 화면이 살아 있다.
        uiAlert('비밀번호가 바뀌었습니다.<br><span class="modal-note">다른 기기에 열어둔 화면이 있으면 한 시간 안에 로그아웃됩니다.</span>');
    } catch (error) {
        hideLoading();
        // ★세션이 오래돼 거절당한 경우 — 로그아웃시키지 않는다. 칸을 하나 붙여 이어서 하게 한다.
        //   여기서 "나갔다가 다시 로그인하세요"로 끝내면, 첫 로그인인 사용자는 방금 받은
        //   임시 비밀번호로 다시 들어와 같은 자리에 서게 된다(실제로 그렇게 막혔다).
        if (forced && error.code === 'auth/requires-recent-login' && !forcedNeedCur) {
            forcedNeedCur = true;
            openForcedPwChange();
            document.getElementById('pwNew').value = np;                  // 친 것을 지우지 않는다
            document.getElementById('pwNew2').value = np;
            const e2 = document.getElementById('pwErr');
            e2.textContent = '한 번만 더 확인할게요. 지금 쓰고 계신 비밀번호를 넣어 주세요.';
            e2.style.display = 'block';
            return;
        }
        const messages = {
            'auth/wrong-password': '지금 비밀번호가 맞지 않습니다.',
            'auth/invalid-credential': '지금 비밀번호가 맞지 않습니다.',
            'auth/weak-password': '너무 간단한 비밀번호입니다. 8자 이상으로 정해 주세요.',
            'auth/too-many-requests': '시도가 많아 잠시 막혔습니다. 몇 분 뒤 다시 해 주세요.',
            'auth/network-request-failed': '인터넷 연결을 확인해 주세요.',
            'auth/requires-recent-login': '로그인한 지 오래됐습니다. 나갔다가 다시 로그인해 주세요.',
        };
        fail(messages[error.code] || '변경하지 못했습니다. 잠시 후 다시 시도해 주세요.');
        console.error('비밀번호 변경 실패:', error);
    }
}

async function doLogin() {
    const email = window._selectedLoginEmail || '';
    const pass = document.getElementById('loginPass').value;
    const errorEl = document.getElementById('loginError');

    if (!email) {
        errorEl.textContent = '사용자를 선택해주세요.';
        errorEl.style.display = 'block';
        return;
    }
    if (!pass) {
        errorEl.textContent = '비밀번호를 입력해주세요.';
        errorEl.style.display = 'block';
        return;
    }
    
    showLoading('로그인 중...');

    try {
        // 비밀번호 확인만 여기서 한다. 화면 진입은 onAuthStateChanged(initAuthWatch)가 맡는다 —
        // 자동 로그인과 같은 경로를 타야 두 흐름이 어긋나지 않는다.
        manualLogin = true;
        await auth.signInWithEmailAndPassword(email, pass);
        errorEl.style.display = 'none';
    } catch (error) {
        hideLoading();
        let message = '로그인에 실패했습니다.';
        if (error.code === 'auth/user-not-found') message = '등록되지 않은 이메일입니다.';
        else if (error.code === 'auth/wrong-password') message = '비밀번호가 올바르지 않습니다.';
        else if (error.code === 'auth/invalid-email') message = '올바른 이메일 형식이 아닙니다.';
        else if (error.code === 'auth/invalid-credential') message = '이메일 또는 비밀번호가 올바르지 않습니다.';
        else if (error.message) message = error.message;

        errorEl.textContent = message;
        errorEl.style.display = 'block';
    }
}

// ── 자동 로그인 ────────────────────────────────────────────
// 예전엔 새로고침할 때마다 로그인 화면으로 돌아가 비밀번호를 다시 쳐야 했다. Firebase 세션은
// 살아 있는데 앱이 그걸 안 보고 있었기 때문이다(화면과 실제 인증 상태가 어긋난 상태).
// 소장은 매일 아침 비번을 손으로 쳤다 — 비밀번호 칸이 type=text+CSS 마스킹이라
// 브라우저 자동완성도 못 쓴다(styles.css .lp-pw-input 주석 참고).
let sessionUid = null;
let resettingSession = false;
// doLogin(수동)과 자동 로그인은 enterApp 한 경로를 공유한다(§4.15). 방금 카드를 고르고
// 비번을 친 사람에게 '당신은 누구입니다'는 방해일 뿐이라, 자동 진입일 때만 배너를 띄운다.
let manualLogin = false;

// ── 자동 로그인 알림 배너 ──────────────────────────────────
// ★2026-08-27 사고에서 나왔다: 소장 PC에 남아 있던 관리단 세션이 자동 진입했는데
//   '누구로 들어왔는지'를 들어간 뒤에야 알았다. 탑바에 역할명이 이미 떠 있었지만
//   아무도 안 봤다 — 그래서 상시 표시가 아니라 **진입 순간의 알림**이어야 한다.
// 진입을 막지 않는다: 자동 로그인의 목적이 매일 비번을 안 치는 것이라, 확인 단계를 두면
//   그 목적을 매번 조금씩 깎는다. 대신 눈에 띄게 띄우고 그 자리에서 계정을 바꿀 길을 준다.
// '자동 로그인 ·' 을 앞에 붙이는 이유: 현재 사용자를 보여주는 게 아니라 **저장된 세션으로
//   들어왔다는 사실**을 알리는 것이 요점이다.
function showAutoLoginBanner(who, where) {
    const old = document.getElementById('autoLoginBanner');
    if (old) old.remove();
    const el = document.createElement('div');
    el.id = 'autoLoginBanner';
    el.className = 'auto-login-banner';
    el.innerHTML = html`<div class="alb-main">자동 로그인 · ${who}</div>
        <div class="alb-sub">${where}</div>
        <button type="button" class="alb-switch">다른 계정으로 로그인</button>`;
    if (!where) el.querySelector('.alb-sub').remove();
    el.querySelector('.alb-switch').addEventListener('click', requestLogout);
    document.body.appendChild(el);
    setTimeout(() => {
        el.classList.add('hide');
        // ★animationend 만 믿으면 안 된다 — 배경 탭에서는 브라우저가 애니메이션을 진행시키지
        //   않아 이벤트가 영영 오지 않는다. 그러면 배너가 화면 상단에 남아 **클릭을 가로챈다**
        //   (2026-08-27 실측: playState 'running' 인 채 opacity 1, elementFromPoint 가 배너를 집었다).
        //   앱을 배경 탭으로 열어두는 건 흔한 일이라 가정으로 둘 수 없다. 시간으로 못을 박는다.
        const kill = () => el.remove();                 // 두 번 불려도 무해
        el.addEventListener('animationend', kill, { once: true });
        setTimeout(kill, 400);                          // albOut 0.24s + 여유
    }, 4000);
}

function isCurrentSession(user) {
    return !resettingSession && sessionUid === user.uid && auth.currentUser?.uid === user.uid;
}

function resetSession() {
    resettingSession = true;
    clearAllSubscriptions();
    clearAllDrafts(sessionUid);
    setAptId(null);
    setAptName('');
    document.getElementById('autoLoginBanner')?.remove();
    for (const id of ['mainDashboard', 'hqScreen', 'uiModal', 'imageViewerModal', 'compareModal', 'maintPickModal']) {
        const layer = document.getElementById(id);
        if (layer) layer.style.display = 'none';
    }
    showLoading('로그아웃 중...');
    // ponytail: 새 문서로 폼·역할별 화면·모듈 캐시를 한 번에 초기화한다.
    location.reload();
}

async function requestLogout() {
    showLoading('로그아웃 중...');
    try {
        await auth.signOut();
    } catch (error) {
        hideLoading();
        uiToast('로그아웃하지 못했어요. 다시 시도해 주세요.', 'error');
        console.error('로그아웃 실패:', error);
    }
}

function initAuthWatch() {
    // 세션 확인 전까지 로그인 화면이 번쩍이지 않게 먼저 덮어둔다.
    showLoading('불러오는 중...');
    auth.onAuthStateChanged(async (user) => {
        if (resettingSession) return;
        if (!user) {
            if (sessionUid) resetSession();
            else hideLoading();
            return;
        }
        if (sessionUid) {
            if (sessionUid !== user.uid) resetSession();
            return;
        }
        sessionUid = user.uid;
        showLoading('불러오는 중...');
        const errorEl = document.getElementById('loginError');
        try {
            await enterApp(user);
            if (isCurrentSession(user) && errorEl) errorEl.style.display = 'none';
        } catch (error) {
            // ★비밀번호 강제 변경은 '실패'가 아니라 '대기'다 — 여기서 signOut 하면
            //   변경에 필요한 세션(재인증·updatePassword)이 끊겨 영영 못 바꾸는 상태가 된다.
            if (!isCurrentSession(user) || error?.message === '__PW_CHANGE_REQUIRED__') return;
            // ★권한 없는 계정(aptId claim 없음 등)은 반드시 세션을 끊는다.
            //   안 끊으면 새로고침할 때마다 같은 실패를 반복하면서 Firebase 상으로는 로그인
            //   상태로 남는다(운영 가이드 §6-8에 적혀 있던 부채 — 자동 로그인을 켜면 실제 증상이 된다).
            sessionUid = null;
            console.error('앱 진입 실패:', error);
            try { await auth.signOut(); } catch (e) { /* 이미 끊겼으면 무시 */ }
            if (errorEl) {
                errorEl.textContent = error.message || '로그인에 실패했습니다.';
                errorEl.style.display = 'block';
            }
        } finally {
            if (!resettingSession) hideLoading();
        }
    });
}

// 로그인 이후 화면 진입 — doLogin(수동)과 자동 로그인이 공유하는 단 하나의 경로.
async function enterApp(user) {
    {
        // 토큰 갱신 + Custom Claims 읽기
        const tokenResult = await withTimeout(user.getIdTokenResult(true), 15000, '로그인 확인이 지연되고 있습니다. 네트워크를 확인해 주세요.');
        if (!isCurrentSession(user)) return;
        const aptId = tokenResult.claims.aptId;

        // ★비밀번호 강제 변경은 계정 종류와 무관하게 가장 먼저 본다 — 본사·개발자도 예외가 아니다.
        //   claims에서 읽는 이유: 본사·개발자는 aptId가 없어 보안규칙상 자기 users 문서를
        //   읽지 못한다. users 문서에만 두면 그 계정들엔 강제가 조용히 안 걸린다(실제로 안 걸렸다).
        if (tokenResult.claims.mustChangePw === true) {
            hideLoading();
            openForcedPwChange();
            throw new Error('__PW_CHANGE_REQUIRED__');   // 진입 중단(로그인 화면 유지)
        }

        // ── 본사(HQ) 계정 분기 ──
        // 본사 계정은 aptId claim이 없다(의도적 — 있으면 보안규칙이 그 건물을 실제로 열어준다).
        // 데이터는 전부 hq 함수 경유라 Firestore/aptCol을 안 쓴다. 기존 소장·officer 흐름은
        // aptId가 있으므로 이 블록에 애초에 진입하지 않는다(회귀 격리).
        // dev(개발자 전체 관제)도 같은 화면을 쓴다 — aptId가 없고 데이터는 전부 hq 함수 경유다.
        if (!aptId && (tokenResult.claims.role === 'dev'
                       || (tokenResult.claims.role === 'hq' && tokenResult.claims.orgId))) {
            hideLoading();
            // 데모 조직이면 프론트 내장 8곳 데이터 사용(백엔드 미호출) — 시연 안정성·규모감
            state.hqDemo = tokenResult.claims.orgId === 'demo-hq';
            state.currentUserRole = tokenResult.claims.role;
            await enterHqMode();
            return;
        }

        if (!aptId) {
            throw new Error('아파트 권한이 설정되지 않았습니다. 관리자에게 문의하세요.');
        }
        // 아파트 메타 (이름) 읽기 — 사이드바/양식 동적 표시용
        let aptName = '';
        try {
            const aptDoc = await withTimeout(db.collection('apartments').doc(aptId).get(), 10000, '단지 정보 조회 지연');
            if (aptDoc.exists) aptName = aptDoc.data().name || '';
            // 소장 휴대폰 그룹웨어식(12-08) — 현장 문서에 uiV2:true 인 현장만(또는 주소 ?ui=v2 미리보기). 없으면 옛 화면 그대로 = 파일럿 무변경
            document.body.classList.toggle('ui-v2', aptDoc.data()?.uiV2 === true || new URLSearchParams(location.search).get('ui') === 'v2');
        } catch (err) {
            // 아파트 문서 못 읽어도 로그인은 진행 (단지명만 비어보임)
            console.warn('apartments doc 읽기 실패:', err);
        }
        if (!isCurrentSession(user)) return;

        const userDoc = await withTimeout(db.collection('users').doc(user.uid).get(), 10000, '사용자 정보 조회가 지연되고 있습니다. 다시 로그인해 주세요.');
        if (!isCurrentSession(user)) return;
        
        if (!userDoc.exists) {
            throw new Error('등록되지 않은 사용자입니다. 관리자에게 문의하세요.');
        }

        setAptId(aptId);
        setAptName(aptName);
        
        const userData = userDoc.data();
        // 실명 — 공문 기안자란에 자동으로 들어간다. title(직책)은 이름을 대신할 수 없다.
        // 아직 users 문서에 name 이 없는 계정이 있어(2026-08-22 신설) 없으면 빈 문자열이고,
        // 그때는 소장이 공문에서 직접 적는다(docs.restoreDrafter).
        state.currentUserName = String(userData.name || '').trim();

        // [Phase 1a 호환 매핑]
        // 새 모델(role + title) → 기존 코드가 쓰던 옛날 role 키로 번역.
        // 이렇게 두면 approvals.js 등 17곳의 'manager'/'vp'/'president' 비교가 그대로 동작.
        // 추후 Phase 1c에서 코드 전면 리네임 시 이 블록 제거.
        if (userData.role === 'staff') {
            state.currentUserRole = 'manager';
        } else if (userData.role === 'officer') {
            state.currentUserRole = (userData.title === '회장') ? 'president' : 'vp';
        } else {
            state.currentUserRole = userData.role; // viewer 등 fallback
        }
        
        // 로딩 숨기고 화면 먼저 보여주기
        hideLoading();
        
        const roleNames    = { manager: '관리소장님', vp: '부회장님', president: '회장님', viewer: '열람자' };
        const avatarLabels = { manager: '소장', vp: '부회장', president: '회장', viewer: '열람' };
        const avatarColors = { manager: 'lp-av-teal', vp: 'lp-av-blue', president: 'lp-av-blue', viewer: 'lp-av-blue' };

        const roleName = roleNames[state.currentUserRole] || state.currentUserRole;
        document.getElementById('userRoleTitle').innerText = roleName;

        // 사이드바 아바타 업데이트
        const avatarEl = document.getElementById('sbUserAvatar');
        if (avatarEl) {
            avatarEl.textContent = avatarLabels[state.currentUserRole] || '관리';
            avatarEl.className = 'sb-user-av ' + (avatarColors[state.currentUserRole] || 'lp-av-blue');
        }

        // 탑바 사용자 영역 동기화
        const tbAvatar = document.getElementById('topbarUserAvatar');
        if (tbAvatar) tbAvatar.textContent = avatarLabels[state.currentUserRole] || '관리';
        const tbName = document.getElementById('topbarUserName');
        if (tbName) tbName.textContent = roleName;

        // 사이드바 단지명 동적 갱신
        const sbLogoSub = document.getElementById('sbLogoSub');
        if (sbLogoSub) sbLogoSub.textContent = aptName;
        document.getElementById('topbarOfcSite').textContent = aptName || '';
    document.getElementById('v2LogAuthor').textContent = document.getElementById('v2SetMe').textContent = '관리소장' + (aptName ? ' · ' + aptName : '');   // 업무일지 '작성자' 칸(ui-v2 데스크톱)   // 데스크톱 그룹웨어식 위 막대(ui-v2) 현장명 — 관리단은 아래에서 '관리단'을 붙여 덮어쓴다
        // ui-v2 소장 타임라인 제목·허브 탭 동기화 (비-v2 파일럿 현장은 기존 '기록 모아보기' 유지)
        if (document.body.classList.contains('ui-v2')) {
            const tlTitle = document.getElementById('moaV2Title');
            if (tlTitle) tlTitle.textContent = aptName ? `${aptName} 타임라인` : '타임라인';
            document.querySelectorAll('#tab2 .hub-tab[data-tab="tab3"], #tabMaint .hub-tab[data-tab="tab3"], #tab3 > .hub-tabs .hub-tab.on')
                .forEach(t => { t.textContent = '타임라인'; });
        }

        // 현황판 날짜 및 인사말
        const now = new Date();
        const days = ['일','월','화','수','목','금','토'];
        const dateLabel = `${now.getFullYear()}년 ${now.getMonth()+1}월 ${now.getDate()}일`;
        const dateLabelLong = `${dateLabel} ${days[now.getDay()]}요일`;
        const dashDate = document.getElementById('dashDate');
        if (dashDate) dashDate.textContent = dateLabelLong;
        const tbDate = document.getElementById('topbarDate');
        if (tbDate) tbDate.textContent = dateLabel;
        const dashGreeting = document.getElementById('dashGreeting');
        if (dashGreeting) dashGreeting.textContent = `${roleName}, 오늘도 수고 많으십니다`;

        document.getElementById('loginScreen').style.display = 'none';
        const dashboard = document.getElementById('mainDashboard');
        // ★ui-v2 현장은 11월 소장 모바일판(manager-mobile.css)을 끈다 — 둘이 같이 켜지면 머리·메뉴·즐겨찾기가 겹쳐 깨진다
        //   (2026-12-14 한빛 실기기. 12-08 ui-v2 는 이 표시 없이 검증됐다). 검사: scripts/check-v2-no-mgr-mobile.mjs
        dashboard.toggleAttribute('data-manager-mobile', state.currentUserRole === 'manager' && !document.body.classList.contains('ui-v2'));
        // 12-06 관리단 B안(본사 틀과 같은 남보라 레일 + 표 목록) — 데스크톱 스타일만 이 표시에 건다(styles.css 끝)
        dashboard.toggleAttribute('data-officer', ['president', 'vp'].includes(state.currentUserRole));
        dashboard.style.display = 'flex';

        // 자동 진입일 때만 알린다. name 이 없는 계정이 있어(users 문서 신설 전) 그때는 역할명으로 떨어진다.
        if (!manualLogin) {
            const who = state.currentUserName
                ? `${avatarLabels[state.currentUserRole] || '관리'} ${state.currentUserName}님`
                : (roleName || '');
            showAutoLoginBanner(who, aptName);
        }
        manualLogin = false;

        // 역할별 탭 명칭 변경
        // navMeetingText는 드로어 정기회의록 항목의 span이었고 9d에서 문서 탭바로 이동하며 제거됨 → 옵셔널
        const meetLabel = document.getElementById('navMeetingText');
        if (state.currentUserRole === 'manager') {
            document.getElementById('navApprovalText').textContent = '문서·결재'; // 4목적지 라벨
            if (meetLabel) meetLabel.textContent = '회의록 관리';
        } else {
            document.getElementById('navApprovalText').textContent = '결재함';   // 12-06 B안 레일(84px)에 맞춰 짧게
            if (meetLabel) meetLabel.textContent = '정기회의록';
            // 관리단은 허브(작성 카드) 없이 결재 수신함으로 직행
            document.getElementById('navApproval').dataset.tab = 'tab6';
        }

        if (state.currentUserRole === 'manager') {
            document.getElementById('draftSection').style.display = 'block';
            document.querySelectorAll('.admin-only').forEach(t => t.style.display = '');
            activateDrafts();
            loadSeal();   // 12-06 소장 직인 — 백그라운드. 실패해도 문서는 직인 없이 쓸 수 있다
            changeTab('tabToday', document.querySelector('.sb6-item[data-tab="tabToday"], .nav-item[data-tab="tabToday"]'));
        } else {
            document.getElementById('draftSection').style.display = 'none';
            document.querySelectorAll('.admin-only').forEach(t => t.style.display = 'none');
            // 관리단은 서랍 안이 전부 admin-only(=숨김)라 서랍 자체를 감춘다.
            // 접근 경로: 결재함(사이드바) + 그 안 탭바의 '회의록'(2-30 전엔 '회의록 조회')
            const fold = document.getElementById('navFold');
            if (fold) fold.style.display = 'none';
            // 관리단 첫 화면 = '이번 주'(2026-11-18 · 1단계). 결재함은 사이드바·하단 탭에 그대로 있다.
            // 되돌리기 = 아래 세 줄을 예전 한 줄 changeTab('tab6', document.getElementById('navApproval')) 로.
            document.querySelectorAll('.officer-only').forEach(t => t.style.display = '');
            // B안 위 막대(데스크톱): '현장 관리단' · 오른쪽 직함 (viewer 가 '부회장'으로 잘못 표시되지 않게 분리)
            const ofcTitle = state.currentUserRole === 'president' ? '회장' : state.currentUserRole === 'vp' ? '부회장' : (userData.title || '열람');
            document.getElementById('topbarOfcSite').textContent = aptName ? `${aptName} 관리단` : '관리단';
            document.getElementById('topbarOfcAv').textContent = ofcTitle;
            document.getElementById('topbarOfcName').textContent = `${ofcTitle}님`;
            changeTab('tabWeek');
            refreshSiteTab('tabWeek');
        }
        
        // 데이터 병렬 로드 (백그라운드)
        renderCalendar();
        loadEvents();
        Promise.all([loadLogs(), loadApprovals(), loadMeetings(), checkExistingLog()])
            .catch(err => console.error('초기 데이터 로드 실패:', err));

        // 태그 UI 및 민원 탭 초기화
        renderTagSelector(document.getElementById('logTagContainer'), 'log');
        renderLogTagFilter();
        if (state.currentUserRole === 'manager') {
            initComplaintTab();
            initDashboardListeners();
            initTodayListeners();
            refreshSiteTab('tabToday');
            usage.tabEnter('tabToday');
        }

    }
}

function doLogout() {
    uiConfirm({ ok: '로그아웃', msg: '로그아웃할까요?' }, requestLogout);
}

export { doLogin, doLogout, loginPickCard, loginToggleEye, loginUseCustomEmail, openPwChange, validatePwChange, initAuthWatch, openKakaoLink};
