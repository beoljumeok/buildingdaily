import { state } from '../store.js';
import { db, auth, storage } from '../api/firebase.js';
import { escHtml, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, movePhoto, renderPhotos, removePhoto, clearPhotos } from './photos.js';

// ============================================
// 인쇄
// ============================================
function printDoc(areaId) {
    const content = document.getElementById(areaId).innerHTML;
    const printWindow = window.open('', '_blank');
    printWindow.document.write(`
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="UTF-8">
            <title>인쇄</title>
            <style>
                @media print {
                    * { -webkit-print-color-adjust: exact !important; color-adjust: exact !important; print-color-adjust: exact !important; }
                    @page { size: A4; margin: 10mm; }
                    body { margin: 0; padding: 0; }
                }
                body { font-family: 'Malgun Gothic', '맑은 고딕', sans-serif; }
            </style>
        </head>
        <body>${content}</body>
        </html>
    `);
    printWindow.document.close();
    printWindow.onload = function() {
        printWindow.print();
    };
}

export { printDoc };
