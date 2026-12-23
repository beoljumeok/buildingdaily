import { state } from '../store.js';
import { html } from '../utils/dom.js';
import * as docs from './docs.js';
import * as meet from './meetings.js';
import * as exp from './expenses.js';
import * as notice from './notice.js';
import { markPageBreaks } from './print.js';

// ============================================
// 13a~c: 라이브 문서 미리보기 — '문서 미리보기' 버튼 제거 대체
//   폼 조작(입력·변경·클릭)이 멎으면 우측 문서를 자동 렌더.
//   세 렌더 함수 모두 알림·스크롤 없는 순수 렌더 (지출은 silent 모드).
//   저장 경로는 원래부터 상신 직전 재생성이라 이 배선과 무관.
// ============================================
// 빈 폼일 때는 실서식(기안용지·회의록 표) 대신 시안(13a)식 가벼운 스켈레톤 —
// 검은 표가 빈 채로 뜨는 첫인상이 지저분하다는 피드백. 한 글자라도 적으면 실서식으로 전환.
// ※ 실서식 생성 함수는 무변경 — 상신·인쇄 정본에 스켈레톤이 섞일 일 없음(저장 직전 재생성)
const skeletonHtml = (title, hint) => html`
    <div style="padding:8px 4px; display:flex; flex-direction:column; gap:10px; min-height:280px;">
        <div style="text-align:center; font-size:16px; font-weight:800; color:var(--text-main); letter-spacing:.4em; padding-bottom:8px; border-bottom:1.5px solid var(--text-main);">${title}</div>
        <div style="font-size:12px; color:var(--text-sub);">${hint}</div>
        <div style="font-size:12px; font-weight:700; color:var(--text-sub);">제목: (제목을 적으면 여기 나타납니다)</div>
        <div style="height:7px; background:var(--line-row); border-radius: var(--ds-radius-pill); width:90%;"></div>
        <div style="height:7px; background:var(--line-row); border-radius: var(--ds-radius-pill); width:76%;"></div>
        <div style="font-size:12px; color:var(--text-sub); text-align:center; padding:4px 0;">- 아&nbsp;&nbsp;&nbsp;래 -</div>
        <div style="height:7px; background:var(--line-row); border-radius: var(--ds-radius-pill); width:66%;"></div>
    </div>`;
const formEmpty = (ids, listSel) => ids.every(id => !(document.getElementById(id)?.value || '').trim())
    && (!listSel || ![...document.querySelectorAll(listSel)].some(i => i.value.trim()));
const LIVE_PREVIEW = {
    tab4: () => {
        if (!(state.docBodyBlocks || []).length && formEmpty(['docTitle', 'docPurpose', 'docAttach'], '#docItemList input[type="text"]')) {
            document.getElementById('docPreviewArea').innerHTML = skeletonHtml('공  문', '문서번호·기안일·기안자는 적는 대로 채워집니다');
        } else { docs.generateHWPDoc(); docs.fitDocPhotos().catch(e => console.error('사진 1쪽 맞추기', e)); }
    },
    tab5: () => {
        meet.syncMeetMode();   // 새 서식(ui-v2 현장)이면 안건 칸으로 — 탭에 들어올 때마다 맞춘다
        if (formEmpty(['agendaTitle', 'lastMonthReport', 'thisMonthResolution'], '#tab5 .meet-v2 #meetAgendaList :is(input[type="text"], textarea)')) {
            document.getElementById('meetPreviewArea').innerHTML = skeletonHtml('회 의 록', '안건·보고 내용을 적으면 회의록 서식으로 나타납니다');
        } else meet.generateMeetDoc();
    },
    tab8: () => exp.previewExpDoc(true),
    tabNotice: () => notice.onNoticeTabEnter(),   // 2-30 — 게시일 기본값(오늘) + 미리보기
};

// 13a~c 2단 배치: 우측 A4 서식 문서를 칸 폭에 맞춰 축소.
// meetings.js fitMeetDocPreview(조회용)와 동일 패턴 — transform만 적용하므로
// innerHTML은 원본 그대로 → 상신·printDoc(인쇄/PDF)에 영향 없음.
// ponytail: 페이지 폭 794px(A4 96dpi 근사) 가정. 서식이 크게 바뀌면 이 값만 조정.
const PREVIEW_PAGE_W = 794;
function initPreviewScaler(contentId, scalerId, afterFit) {
    const doc = document.getElementById(contentId);
    const scaler = document.getElementById(scalerId);
    if (!doc || !scaler) return;
    const fit = () => {
        if (!doc.innerHTML.trim()) return;
        const avail = scaler.clientWidth;
        if (!avail) return; // 탭이 숨겨진 상태면 패스 — 표시 후 렌더 시 다시 호출됨
        doc.style.width = PREVIEW_PAGE_W + 'px';
        doc.style.transformOrigin = 'top left';
        const scale = Math.min(1, avail / PREVIEW_PAGE_W);
        doc.style.transform = 'scale(' + scale + ')';
        scaler.style.height = (doc.offsetHeight * scale) + 'px';
        // 쪽 경계(기안)는 종이를 늘릴 수 있다 — 다 그은 뒤 높이를 다시 맞춘다(비동기: 인쇄 문서를 따로 그려서 잰다)
        afterFit?.(doc, scaler, scale)?.then(() => { scaler.style.height = (doc.offsetHeight * scale) + 'px'; }, e => console.error('쪽 경계', e));
    };
    new MutationObserver(() => {
        fit();
        // 사진 등 늦게 로드되는 요소가 있으면 로드 후 한 번 더 맞춤
        doc.querySelectorAll('img').forEach(img => { if (!img.complete) img.addEventListener('load', fit, { once: true }); });
    }).observe(doc, { childList: true });
    // 탭이 숨겨진 동안 화면 크기가 바뀌면 fit() 은 건너뛰지만(clientWidth 0), 탭에 들어올 때
    // 탭 진입 시 renderDocumentPreview(tabId) 가 미리보기를 다시 그려 MutationObserver 가 fit() 을
    // 태운다 — 그래서 이 resize 리스너만으로 충분하다. (2026-08-20 확인)
    window.addEventListener('resize', fit);
    doc.addEventListener('refit', fit);   // 지출품의서 그림 맞춤 뒤(expensePaper.js)
}

export function renderDocumentPreview(tabId) {
    LIVE_PREVIEW[tabId]?.();
}

export function initDocumentPreviews() {
    Object.entries(LIVE_PREVIEW).forEach(([tabId, render]) => {
        const pane = document.getElementById(tabId);
        if (!pane) return;
        let timer;
        // ponytail: click도 트리거에 포함 — 항목 추가/삭제·사진 제거가 input 이벤트를 안 내기 때문.
        // 사진 첨부(FileReader)는 비동기라 600ms 안에 못 끝나면 프리뷰에 늦게 반영될 수 있으나,
        // 저장 시 재생성되므로 누락은 없음 (한계 명시)
        const kick = () => { clearTimeout(timer); timer = setTimeout(render, 600); };
        ['input', 'change', 'click'].forEach(ev => pane.addEventListener(ev, kick));
    });

    initPreviewScaler('docPreviewArea', 'docPreviewScaler', markPageBreaks);   // 기안·회의록만 쪽 경계(A4)를 긋는다
    initPreviewScaler('expPreviewArea', 'expPreviewScaler');
    initPreviewScaler('noticePreviewArea', 'noticePreviewScaler');   // 2-30 공고문
    initPreviewScaler('meetPreviewArea', 'meetPreviewScaler', markPageBreaks);   // 회의록도 쪽 경계(10-19)
}
