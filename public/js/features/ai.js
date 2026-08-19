import { state } from '../store.js';
import { db, auth, storage } from '../api/firebase.js';
import { escHtml, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, movePhoto, renderPhotos, removePhoto, clearPhotos } from './photos.js';
import { geminiText } from '../api/gemini.js';
import { toSingleParagraph } from '../utils/text.js';

// ============================================
// AI 기능
// ============================================
async function aiRefineDoc(targetId) {
    const el = document.getElementById(targetId);
    const original = el.value.trim();
    if(!original) return uiAlert('기안 사유를 입력해주세요.');

    showLoading('✨ AI가 공문서를 다듬고 있습니다 (약 5~10초 소요)');
    try {
        const prompt = `당신은 아파트/상가 관리사무소의 공문서 작성 보조 AI입니다.
아래 내용을 공문서 기안 사유에 적합한 형식으로 다듬어 주세요.

[필수 형식]
- 반드시 단일 문단으로 구성 (줄바꿈 없이)
- 문장 끝은 반드시 "~하고자 하오니 아래 사항을 검토 후 승인하여 주시기 바랍니다."로 끝나야 함
- 앞에 "위와 같이" 같은 상투적 시작 문구 사용 금지
- 존경어와 공식적인 문체 사용
- 핵심 내용은 유지하되 불필요한 부분은 간결하게 정리
- 결과물만 출력 (설명 없이)

[예시]
입력: 옥상 계단실 누수 배수판 설치, 균열 보수, 방수액 도포
출력: 당 건물의 옥상 계단실 누수에 대한 배수판을 설치하여 누수 확산을 방지하고 균열 보수 및 방수액 도포 작업을 병행하고자 하오니 아래 사항을 검토 후 승인하여 주시기 바랍니다.

원본 내용:
${original}`;

        // quality:'high' — 공문체 문장이 결과물의 전부라 기존 등급(3.5-flash) 유지. 월 몇 건이라 비용 영향 미미
        el.value = toSingleParagraph(await geminiText({ prompt, quality: 'high' }));
        // 13a: .value 직접 대입은 input 이벤트가 없어 라이브 프리뷰가 못 봄 — 수동 발화
        el.dispatchEvent(new Event('input', { bubbles: true }));
    } catch(e) {
        uiAlert('AI 처리 중 오류가 발생했습니다: ' + e.message);
    } finally {
        hideLoading();
    }
}

export { aiRefineDoc };
