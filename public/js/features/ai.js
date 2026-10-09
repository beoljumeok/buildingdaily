import { state } from '../store.js';
import { db, auth, storage } from '../api/firebase.js';
import { escHtml, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, renderPhotos, removePhoto, clearPhotos } from './photos.js';
import { geminiText } from '../api/gemini.js';
import { toSingleParagraph } from '../utils/text.js';

// ============================================
// AI 기능
// ============================================
async function aiRefineDoc(targetId) {
    const el = document.getElementById(targetId);
    const original = el.value.trim();
    if(!original) return uiAlert('기안 사유를 입력해주세요.');

    showLoading('AI가 기안 문장을 다듬고 있습니다', '약 5~10초 걸립니다');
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
- 원본에 있는 금액·수량은 결과에도 반드시 남길 것
- 원본에 없는 날짜·금액·수치를 새로 지어내지 말 것. 원본이 "다음 주 화요일"처럼 막연하면 그대로 둘 것

[예시]
입력: 옥상 계단실 누수 배수판 설치, 균열 보수, 방수액 도포
출력: 당 건물의 옥상 계단실 누수에 대한 배수판을 설치하여 누수 확산을 방지하고 균열 보수 및 방수액 도포 작업을 병행하고자 하오니 아래 사항을 검토 후 승인하여 주시기 바랍니다.

원본 내용:
${original}`;

        // ★2026-08-26 quality:'high'(gemini-3.5-flash) 를 뗐다. 실측(scripts/compare-ai-quality.mjs,
        //   12케이스×3회)에서 상위 모델이 더 나은 게 '형식' 하나뿐이었다:
        //     형식 34/34 vs 33/36  ·  사실오류 4건 vs 2건  ·  중앙 11.4초 vs 1.2초
        //   게다가 상위 모델은 같은 날 503("high demand")을 세 번 냈다. 시연 중 멎는 위험이 실재한다.
        //   위 프롬프트의 두 절이 한 쌍으로 움직인다 — '금액·수량 보존'만 넣고 '지어내지 말 것'을
        //   빼면 모델이 막연한 표현을 구체 숫자로 메운다('다음주 화요일' → '2024년 5월 21일', 12회 중 2회).
        el.value = toSingleParagraph(await geminiText({ prompt }));
        // 13a: .value 직접 대입은 input 이벤트가 없어 라이브 프리뷰가 못 봄 — 수동 발화
        el.dispatchEvent(new Event('input', { bubbles: true }));
    } catch(e) {
        uiAlert('AI 처리 중 오류가 발생했습니다: ' + escHtml(e.message));
    } finally {
        hideLoading();
    }
}

export { aiRefineDoc };
