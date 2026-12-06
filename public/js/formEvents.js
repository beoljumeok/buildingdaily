import { state } from './store.js';
import * as authMod from './features/auth.js';
import * as cal from './features/calendar.js';
import * as dash from './features/dashboard.js';
import * as docs from './features/docs.js';
import * as dom from './utils/dom.js';
import * as exp from './features/expenses.js';
import * as meet from './features/meetings.js';
import * as notice from './features/notice.js';
import * as ph from './features/photos.js';
import * as rec from './features/record.js';
import * as stdlog from './features/stdlog.js';
import * as text from './utils/text.js';
import * as wl from './features/worklog.js';

export function bindStaticEvents() {
    const bind = (id, eventName, handler) => {
        const element = document.getElementById(id);
        if (element) element.addEventListener(eventName, handler);
    };
    const bindPhotoInput = (id, kind) => {
        bind(id, 'change', (event) => ph.addPhotos(event.currentTarget, kind));
    };

    bind('loginPass', 'keydown', (event) => {
        if (event.key === 'Enter') authMod.doLogin();
    });
    // 캘린더 일정 칸 — 적고 Enter(휴대폰 '완료')로 바로 추가. 예전엔 아무 일도 없어 [일정 추가]를 따로 눌러야 했다(10-19)
    //   ★isComposing: 한글 조합 중 Enter 는 글자 확정용이라 그때 추가하면 마지막 글자가 빠진다
    bind('eventInput', 'keydown', (event) => {
        if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); cal.addEvent(); }
    });
    // 보수이력 금액 입력: '원' 접미어를 input마다 재추가하지 않고 focus/blur로 처리
    // → 끝의 '원'을 백스페이스로 지울 수 있도록 함
    bind('maintAmt', 'focus', (event) => {
        const el = event.currentTarget;
        if (el.value.endsWith('원')) el.value = el.value.slice(0, -1);
    });
    bind('maintAmt', 'input', (event) => {
        meet.formatAccInput(event.currentTarget);
    });
    bind('maintAmt', 'blur', (event) => {
        const el = event.currentTarget;
        if (el.value && !el.value.endsWith('원')) el.value += '원';
    });
    // 2-30: 지출품의서 금액 — maintAmt 와 같은 focus/blur 접미어 패턴(§4.6)
    bind('expAmount', 'focus', (event) => {
        const el = event.currentTarget;
        if (el.value.endsWith('원')) el.value = el.value.slice(0, -1);
    });
    bind('expAmount', 'input', (event) => meet.formatAccInput(event.currentTarget));
    bind('noticeLogoInput', 'change', (event) => notice.setNoticeLogo(event.currentTarget));   // 10-10 공고문 회사 로고
    bind('expAmount', 'blur', (event) => {
        const el = event.currentTarget;
        if (el.value && !el.value.endsWith('원')) el.value += '원';
    });
    bind('maintFiles', 'change', (event) => dash.handleMaintFiles(event.currentTarget));
    bind('maintBeforePhotos', 'change', (event) => dash.handleMaintPhotoFiles(event.currentTarget, 'before'));
    bind('maintAfterPhotos', 'change', (event) => dash.handleMaintPhotoFiles(event.currentTarget, 'after'));
    bind('maintCompany', 'input', () => dash.renderMaintVendorHistory());
    bind('recordDatePicker', 'change', (event) => {
        rec.setRecordDate(event.currentTarget.value || state.recordDate);
    });
    // ★④ 여기 있던 bind('logDate','change', checkExistingLog) 를 지웠다 (2026-08-27).
    //   logDate 는 <input type="hidden"> 이라 change 가 **영원히 발화하지 않는다** —
    //   방어선이 아닌데 방어선처럼 보여서 사건 B 를 더 오래 못 찾게 만들었다.
    //   실제 갱신 경로는 record.js setRecordDate() 와 worklog.js editLogFromList() 가
    //   checkExistingLog() 를 직접 부르는 것이다.
    // 표준일지 ④ 지시·전달 — 포커스 뗄 때만 저장(타이핑마다 쓰면 Firestore 쓰기 폭주)
    bind('stdlogDirective', 'blur', (event) => stdlog.saveStdLogDirective(event.currentTarget));
    bind('stdlogJump', 'change', (event) => { if (event.currentTarget.value) stdlog.onStdLogTabEnter(event.currentTarget.value); });
    // 하이픈 오버레이는 record.js 가 직접 textarea 에 input/scroll 리스너 등록
    rec.initHyphenOverlay();
    // 민원 status select 변경 위임 (동적으로 생성되는 select 대응)
    const recList = document.getElementById('recordComplaintList');
    if (recList) {
        recList.addEventListener('change', (ev) => {
            const sel = ev.target.closest('select[data-action="recordChangeStatus"]');
            if (!sel) return;
            ev.stopPropagation();
            rec.recordChangeStatus(sel.dataset.id, sel.value);
        });
        recList.addEventListener('click', (ev) => {
            // select 클릭 시 row 의 editComplaint 가 발동되지 않도록
            if (ev.target.closest('select[data-action="recordChangeStatus"]')) {
                ev.stopPropagation();
            }
        }, true);
    }
    bindPhotoInput('workFiles', 'work');
    bindPhotoInput('complaintFiles2', 'complaint');
    bindPhotoInput('todayFiles', 'today');
    bind('searchMonth', 'change', () => wl.onMonthInputChange());
    bind('logSearchInput', 'input', () => wl.renderLogsFiltered());
    bind('onlyPendingComplaints', 'change', () => wl.renderLogsFiltered());
    bind('recordAllComplaintDates', 'change', () => rec.renderRecordComplaintList());
    bind('docDrafter', 'change', () => docs.rememberDrafter());
    bindPhotoInput('docFiles', 'doc');
    bind('expPhotoInput', 'change', (event) => exp.addExpPhotos(event.currentTarget));
    // 직인을 새로 등록하면 열려 있는 미리보기에 바로 찍는다(올릴 때는 어차피 다시 그린다)
    bind('sealInput', 'change', async (event) => {
        if (!(await ph.registerSeal(event.currentTarget))) return;
        docs.generateHWPDoc();
        if (document.getElementById('expPreviewArea')?.style.display === 'block') exp.previewExpDoc(true);
    });
    bind('lastMonthReport', 'focus', (event) => text.initCircleNum(event.currentTarget));
    bind('lastMonthReport', 'keydown', (event) => text.handleKeydownCircleNum(event));
    bind('thisMonthResolution', 'focus', (event) => text.initCircleNum(event.currentTarget));
    bind('thisMonthResolution', 'keydown', (event) => text.handleKeydownCircleNum(event));
    document.querySelectorAll('.acc-input').forEach((element) => {
        element.addEventListener('input', (event) => {
            const el = event.currentTarget;
            // 13c: 누적 칸을 수기로 고치면 이월 자동합산 해제 — 사용자 값 우선
            if (el.id.endsWith('_acc')) delete el.dataset.carry;
            meet.formatAccInput(el);
            meet.calcAcc();
        });
    });
    // 13b: 첨부 드래그앤드롭 — 드롭한 파일을 기존 파일 입력의 change 경로로 흘려보낸다.
    //      지출·공문·회의록이 같은 코드를 쓴다. data-dropzone-for가 대상 input의 id다.
    //      (예전엔 지출품의서에만 있었고 그 id가 코드에 박혀 있었다)
    document.querySelectorAll('[data-dropzone-for]').forEach((dz) => {
        const input = document.getElementById(dz.dataset.dropzoneFor);
        if (!input) return;
        const dzOn = (on) => dz.classList.toggle('on', on);
        dz.addEventListener('dragover', (e) => { e.preventDefault(); dzOn(true); });
        dz.addEventListener('dragleave', () => dzOn(false));
        dz.addEventListener('drop', (e) => {
            e.preventDefault(); dzOn(false);
            const dt = new DataTransfer();
            Array.from(e.dataTransfer.files)
                .filter(f => f.type.startsWith('image/') || f.type === 'application/pdf')
                .forEach(f => dt.items.add(f));
            if (!dt.files.length) { dom.uiToast('이미지 또는 PDF만 첨부할 수 있습니다'); return; }
            input.files = dt.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });
    });
    bindPhotoInput('meetFiles', 'meet');
}
