import { state } from '../store.js';
import { db, auth, storage } from '../api/firebase.js';
import { escHtml, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab, loadExcelLib } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter } from './tags.js';
import { compressImage, base64ToBlob, uploadPhotosToStorage, uploadFilesToStorage, getTotalPhotoSize, addPhotos, renderPhotos, removePhoto, clearPhotos } from './photos.js';

// ============================================
// 엑셀 다운로드
// ============================================

// 업무 내용 각 줄 앞 글머리 기호를 "- "로 통일.
// 빈 줄은 유지하고, 기존에 강제로 붙은 글머리(- — – • ·)는 떼어낸 뒤 다시 "- "를 붙여
// 줄마다 하이픈 누락/중복(충돌) 없이 일관되게 출력한다.
function normalizeLogHyphen(text) {
    return String(text || '')
        .split('\n')
        .map(line => {
            if (line.trim() === '') return line;
            return '- ' + line.replace(/^\s*[-—–•·]+\s*/, '');
        })
        .join('\n');
}

async function downloadExcel() {
    const month = document.getElementById('searchMonth').value;
    const sortedLogs = state.logsData.filter(l => l.date.startsWith(month)).sort((a, b) => a.date.localeCompare(b.date));
    
    if(sortedLogs.length === 0) { uiAlert('해당 월에 저장된 일지가 없습니다.'); return; }
    
    showLoading('엑셀 파일 생성 중...');

    // ExcelJS·FileSaver 는 이제 여기서 받는다(§부팅 지연 제거). 못 받으면 오버레이를 걷고 알린다 —
    // 안 걷으면 화면이 잠긴 채로 남는다.
    try {
        await loadExcelLib();
    } catch (e) {
        hideLoading();
        uiAlert(e.message);
        return;
    }

    const yearStr = month.split('-')[0];
    const monthStr = month.split('-')[1];

    const wb = new ExcelJS.Workbook();
    
    // ========== 시트1: 업무일지 ==========
    const ws = wb.addWorksheet('업무일지', { views: [{ showGridLines: false }] });

    ws.columns = [
        { key: 'A', width: 15 }, { key: 'B', width: 70 }, { key: 'C', width: 20 }
    ];

    ws.mergeCells('A1:C2');
    const titleCell = ws.getCell('A1');
    titleCell.value = "업   무   일   지";
    titleCell.font = { name: '맑은 고딕', size: 22, bold: true };
    titleCell.alignment = { vertical: 'middle', horizontal: 'center' };

    ws.mergeCells('A4:B4');
    const subTitleCell = ws.getCell('A4');
    subTitleCell.value = `${yearStr}년 ${monthStr}월`; 
    subTitleCell.font = { name: '맑은 고딕', size: 11, bold: true };
    subTitleCell.alignment = { vertical: 'middle', horizontal: 'left' };

    const authorCell = ws.getCell('C4');
    authorCell.value = "작성자 : 관리소장";
    authorCell.font = { name: '맑은 고딕', size: 11, bold: true };
    authorCell.alignment = { vertical: 'middle', horizontal: 'right' };

    const headers = ["날짜", "수행 업무", "첨부자료"];
    const headerRow = ws.getRow(5);
    headerRow.values = headers;
    headerRow.eachCell((cell) => {
        cell.font = { name: '맑은 고딕', size: 11, bold: true };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.border = { top: {style:'thin'}, left: {style:'thin'}, bottom: {style:'thin'}, right: {style:'thin'} };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
    });

    let currentRow = 6;
    sortedLogs.forEach(log => {
        const d = new Date(log.date);
        const dayStr = ["일", "월", "화", "수", "목", "금", "토"][d.getDay()];
        const formattedDate = `${String(d.getMonth()+1).padStart(2,'0')}월 ${String(d.getDate()).padStart(2,'0')}일\n(${dayStr})`;

        let contentText = "";
        if(log.content) contentText += normalizeLogHyphen(log.content);
        if(log.tags && log.tags.length > 0) contentText += "\n\n[태그] " + log.tags.join(', ');

        let attachText = "";
        const hasWorkPhoto = log.workPhotos && log.workPhotos.length > 0;
        if(hasWorkPhoto) attachText = "사진 첨부됨";

        const endRow = currentRow + 4; 

        ws.mergeCells(`A${currentRow}:A${endRow}`);
        ws.mergeCells(`B${currentRow}:B${endRow}`);
        ws.mergeCells(`C${currentRow}:C${endRow}`);

        const dateCell = ws.getCell(`A${currentRow}`);
        dateCell.value = formattedDate;
        dateCell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        dateCell.font = { name: '맑은 고딕', size: 11 };

        const contentCell = ws.getCell(`B${currentRow}`);
        contentCell.value = contentText;
        contentCell.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
        contentCell.font = { name: '맑은 고딕', size: 11 };

        const attachCell = ws.getCell(`C${currentRow}`);
        attachCell.value = attachText;
        attachCell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        attachCell.font = { name: '맑은 고딕', size: 11 };

        for(let r = currentRow; r <= endRow; r++) {
            for(let c = 1; c <= 3; c++) {
                ws.getRow(r).getCell(c).border = { top: {style:'thin'}, left: {style:'thin'}, bottom: {style:'thin'}, right: {style:'thin'} };
            }
        }
        currentRow += 5;
    });

    // ========== 시트2: 첨부사진 ==========
    const ws2 = wb.addWorksheet('첨부사진', { views: [{ showGridLines: false }] });
    
    // 컬럼 너비 설정 (A: 날짜, B~F: 사진용)
    ws2.columns = [
        { key: 'A', width: 15 },
        { key: 'B', width: 45 },
        { key: 'C', width: 45 },
        { key: 'D', width: 45 },
        { key: 'E', width: 45 },
        { key: 'F', width: 45 }
    ];
    
    // 타이틀
    ws2.mergeCells('A1:F2');
    const title2 = ws2.getCell('A1');
    title2.value = "첨 부 사 진";
    title2.font = { name: '맑은 고딕', size: 22, bold: true };
    title2.alignment = { vertical: 'middle', horizontal: 'center' };
    
    ws2.mergeCells('A4:B4');
    const subTitle2 = ws2.getCell('A4');
    subTitle2.value = `${yearStr}년 ${monthStr}월`;
    subTitle2.font = { name: '맑은 고딕', size: 11, bold: true };
    subTitle2.alignment = { vertical: 'middle', horizontal: 'left' };
    
    let photoRow = 6;
    
    for (const log of sortedLogs) {
        const allPhotos = [...(log.workPhotos || [])];
        if (allPhotos.length === 0) continue;
        
        const d = new Date(log.date);
        const dayStr = ["일", "월", "화", "수", "목", "금", "토"][d.getDay()];
        const formattedDate = `${String(d.getMonth()+1).padStart(2,'0')}월 ${String(d.getDate()).padStart(2,'0')}일 (${dayStr})`;
        
        // 날짜 셀
        const dateCell2 = ws2.getCell(`A${photoRow}`);
        dateCell2.value = formattedDate;
        dateCell2.font = { name: '맑은 고딕', size: 11, bold: true };
        dateCell2.alignment = { vertical: 'middle', horizontal: 'center' };
        
        // 행 높이 설정 (사진 크기에 맞게)
        ws2.getRow(photoRow).height = 225; // 약 300px
        
        // 사진 삽입 (가로로 나열, 최대 5장)
        let colIndex = 1; // B열부터 시작
        for (const photoUrl of allPhotos.slice(0, 5)) {
            try {
                // 사진 한 장이 안 오면 엑셀 저장 전체가 멎는다(showLoading 이 덮인 채로) — 장당 상한
                const response = await fetchWithTimeout(photoUrl, {}, 20000);
                const blob = await response.blob();
                const arrayBuffer = await blob.arrayBuffer();
                const base64 = btoa(new Uint8Array(arrayBuffer).reduce((data, byte) => data + String.fromCharCode(byte), ''));
                
                const imageId = wb.addImage({
                    base64: base64,
                    extension: 'jpeg'
                });
                
                ws2.addImage(imageId, {
                    tl: { col: colIndex, row: photoRow - 1 },
                    ext: { width: 300, height: 225 }
                });
                
                colIndex++;
            } catch (e) {
                console.error('이미지 로드 실패:', e);
            }
        }
        
        photoRow += 2; // 다음 날짜로
    }

    const buffer = await wb.xlsx.writeBuffer();
    saveAs(new Blob([buffer]), `업무일지_${month}.xlsx`);
    hideLoading();
}

export { downloadExcel };
