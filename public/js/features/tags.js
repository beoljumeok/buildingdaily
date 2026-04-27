import { state } from '../store.js';
import { db, auth, storage } from '../api/firebase.js';
import { escHtml, uiAlert, uiConfirm, closeModal, showLoading, hideLoading, openImageViewer, closeImageViewer, changeTab } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, getMonthStr, formatNumber, fetchWithTimeout } from '../utils/date.js';
import { initHyphen, handleKeydownHyphen, initCircleNum, handleKeydownCircleNum, formatIndent, numToKorean } from '../utils/text.js';
import { renderLogsFiltered } from './worklog.js';

const TAG_CATEGORIES = {
    유형: ['주차', '누수', '엘리베이터', '청소', '관리비', '전기', '소음', '화재', '보안', '시설점검', '공사', '자가보수'],
    대상: ['세입자', '소유주', '방문객', '협력업체'],
};

function renderTagSelector(container, targetType) {
    if (!container) return;
    const selected = targetType === 'log' ? state.selectedLogTags : state.selectedComplaintTags;
    let html = '';
    for (const [category, tags] of Object.entries(TAG_CATEGORIES)) {
        html += `<div class="tag-category"><span class="tag-category-label">${category}</span>`;
        tags.forEach(tag => {
            const isActive = selected.includes(tag);
            html += `<button type="button" class="tag-chip${isActive ? ' active' : ''}" data-action="toggleTag" data-target="${targetType}" data-tag="${escHtml(tag)}">${escHtml(tag)}</button>`;
        });
        html += `</div>`;
    }
    container.innerHTML = html;
}

function toggleTag(targetType, tag, btn) {
    const arr = targetType === 'log' ? state.selectedLogTags : state.selectedComplaintTags;
    const idx = arr.indexOf(tag);
    if (idx >= 0) {
        arr.splice(idx, 1);
        btn.classList.remove('active');
    } else {
        arr.push(tag);
        btn.classList.add('active');
    }
}

function setTags(targetType, tagsArr) {
    if (targetType === 'log') state.selectedLogTags = [...(tagsArr || [])];
    else state.selectedComplaintTags = [...(tagsArr || [])];
    const container = document.getElementById(targetType === 'log' ? 'logTagContainer' : 'complaintTagContainer');
    renderTagSelector(container, targetType);
}

function renderTagChipsReadonly(tags) {
    if (!tags || tags.length === 0) return '';
    return `<div class="tag-chip-list">` + tags.map(t => `<span class="tag-chip-ro">${escHtml(t)}</span>`).join('') + `</div>`;
}

// 모아보기 태그 필터 UI
function renderLogTagFilter() {
    const container = document.getElementById('logTagFilterContainer');
    if (!container) return;
    const allTags = [];
    for (const tags of Object.values(TAG_CATEGORIES)) allTags.push(...tags);
    container.innerHTML = allTags.map(t => {
        const active = state.logTagFilter.includes(t);
        return `<button type="button" class="tag-chip-sm${active ? ' active' : ''}" data-action="toggleLogTagFilter" data-tag="${escHtml(t)}">${escHtml(t)}</button>`;
    }).join('');
}

function toggleLogTagFilter(tag, btn) {
    const i = state.logTagFilter.indexOf(tag);
    if (i >= 0) { state.logTagFilter.splice(i, 1); btn.classList.remove('active'); }
    else { state.logTagFilter.push(tag); btn.classList.add('active'); }
    renderLogsFiltered();
}

export { TAG_CATEGORIES, renderTagSelector, toggleTag, setTags, renderTagChipsReadonly, renderLogTagFilter, toggleLogTagFilter };
