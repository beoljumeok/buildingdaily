import { initDashboardListeners } from './dashboard.js';
import { initTodayListeners, onTodayTabEnter } from './today.js';
import { initComplaintTab } from './complaints.js';
import { renderCalendar, loadEvents } from './calendar.js';
import { clearAllSubscriptions } from '../subscriptions.js';
import { loadLogs, checkExistingLog } from './worklog.js';
import { loadApprovals } from './approvals.js';
import { loadMeetings } from './meetings.js';
import { state } from '../store.js';
import { db, auth, storage, setAptId, setAptName } from '../api/firebase.js';
import { escHtml, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab, uiToast } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, movePhoto, renderPhotos, removePhoto, clearPhotos } from './photos.js';
import { clearAllDrafts } from './drafts.js';
import { onHqEnter } from './hq.js';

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
    if (isHidden) {
        // 펼친 직후 비번 입력 필드까지 스크롤 — 화면 밖으로 밀리지 않게
        // (login-panel이 overflow-y:auto 라 패널 내부에서만 스크롤)
        setTimeout(() => {
            const passInput = document.getElementById('loginPass');
            if (passInput) passInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 50);
    }
}

// 로그인 화면 — 비밀번호 눈 토글
// type=password 로 바꾸면 Chrome 유출 경고가 다시 뜨므로 CSS 클래스로만 마스킹 토글.
function loginToggleEye(btn) {
    const input = btn.closest('.lp-pw-wrap').querySelector('.lp-pw-input');
    const isShowing = input.classList.toggle('show-text');
    btn.style.color = isShowing ? '#3B82F6' : '#CBD5E1';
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
        const userCredential = await auth.signInWithEmailAndPassword(email, pass);
        const user = userCredential.user;
        
        // 토큰 갱신 + Custom Claims 읽기
        const tokenResult = await user.getIdTokenResult(true);
        const aptId = tokenResult.claims.aptId;

        // ── 본사(HQ) 계정 분기 ──
        // 본사 계정은 aptId claim이 없다(의도적 — 있으면 보안규칙이 그 건물을 실제로 열어준다).
        // 데이터는 전부 hq 함수 경유라 Firestore/aptCol을 안 쓴다. 기존 소장·officer 흐름은
        // aptId가 있으므로 이 블록에 애초에 진입하지 않는다(회귀 격리).
        if (!aptId && tokenResult.claims.role === 'hq' && tokenResult.claims.orgId) {
            hideLoading();
            await enterHqMode();
            return;
        }

        if (!aptId) {
            throw new Error('아파트 권한이 설정되지 않았습니다. 관리자에게 문의하세요.');
        }
        setAptId(aptId);

        // 아파트 메타 (이름) 읽기 — 사이드바/양식 동적 표시용
        let aptName = '';
        try {
            const aptDoc = await db.collection('apartments').doc(aptId).get();
            if (aptDoc.exists) aptName = aptDoc.data().name || '';
        } catch (err) {
            // 아파트 문서 못 읽어도 로그인은 진행 (단지명만 비어보임)
            console.warn('apartments doc 읽기 실패:', err);
        }
        setAptName(aptName);

        const userDoc = await db.collection('users').doc(user.uid).get();
        
        if (!userDoc.exists) {
            throw new Error('등록되지 않은 사용자입니다. 관리자에게 문의하세요.');
        }
        
        const userData = userDoc.data();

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
        
        const roleNames    = { manager: '관리소장님', vp: '부회장님', president: '회장님' };
        const avatarLabels = { manager: '소장', vp: '부회장', president: '회장' };
        const avatarColors = { manager: 'lp-av-teal', vp: 'lp-av-blue', president: 'lp-av-blue' };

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
        document.getElementById('mainDashboard').style.display = 'flex';

        // 역할별 탭 명칭 변경
        if (state.currentUserRole === 'manager') {
            document.getElementById('navApprovalText').textContent = '전자결재함';
            document.getElementById('navMeetingText').textContent = '회의록 관리';
            document.getElementById('approvalTabTitle').textContent = '전자결재함';
        } else {
            document.getElementById('navApprovalText').textContent = '전자결재 수신함';
            document.getElementById('navMeetingText').textContent = '정기회의록';
            document.getElementById('approvalTabTitle').textContent = '전자결재 수신함';
        }

        if (state.currentUserRole === 'manager') {
            document.getElementById('draftSection').style.display = 'block';
            document.querySelectorAll('.admin-only').forEach(t => t.style.display = '');
            changeTab('tabToday', document.querySelector('.nav-item[data-tab="tabToday"]'));
        } else {
            document.getElementById('draftSection').style.display = 'none';
            document.querySelectorAll('.admin-only').forEach(t => t.style.display = 'none');
            // 관리단은 admin-only가 다 숨겨져 서랍이 거의 비므로 펼쳐 둔다(빈 사이드바 인상 방지)
            document.getElementById('navFold')?.setAttribute('open', '');
            changeTab('tab6', document.getElementById('navApproval'));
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
            // auth는 dom.changeTab을 직접 불러 main.js의 탭 진입 훅을 안 거친다 → 첫 화면 렌더 직접 호출
            onTodayTabEnter();
        }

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

function doLogout() {
    uiConfirm('로그아웃 하시겠습니까?', () => {
        // signOut 전에 모든 Firestore 리스너 해제
        // → 리스너가 살아있는 상태에서 auth가 만료되면 permission-denied 에러 uiAlert가 잠깐 뜨는 버그 방지
        clearAllSubscriptions();

        // localStorage 초안 정리 (회의록/공문/업무일지 평문 잔존 방지)
        clearAllDrafts();

        showLoading('로그아웃 중...');
        auth.signOut().then(() => location.reload());
    });
}

export { doLogin, doLogout, loginPickCard, loginToggleEye, loginUseCustomEmail };
