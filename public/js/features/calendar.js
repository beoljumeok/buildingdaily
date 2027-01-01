import { state } from '../store.js';
import { aptCol } from '../api/firebase.js';
import { escHtml, html, uiAlert, uiConfirm, closeModal, showLoading, hideLoading } from '../utils/dom.js';
import { getKstDate, formatDt, getTodayStr, dateKo } from '../utils/date.js';
import { setSubscription } from '../subscriptions.js';

const holidaysByYear = {
    2025: {
        '2025-01-01': '신정',
        '2025-01-28': '설날 연휴', '2025-01-29': '설날', '2025-01-30': '설날 연휴',
        '2025-03-01': '삼일절',
        '2025-05-05': '어린이날/부처님오신날', '2025-05-06': '대체공휴일(어린이날)',
        '2025-06-06': '현충일',
        '2025-08-15': '광복절',
        '2025-10-05': '추석 연휴', '2025-10-06': '추석', '2025-10-07': '추석 연휴', '2025-10-08': '대체공휴일(추석)',
        '2025-10-03': '개천절', '2025-10-09': '한글날',
        '2025-12-25': '성탄절'
    },
    2026: {
        '2026-01-01': '신정',
        '2026-01-28': '설날 연휴', '2026-01-29': '설날', '2026-01-30': '설날 연휴',
        '2026-03-01': '삼일절', '2026-03-02': '대체공휴일(삼일절)',
        '2026-05-05': '어린이날',
        '2026-05-24': '부처님오신날',
        '2026-06-06': '현충일',
        '2026-08-15': '광복절',
        '2026-09-24': '추석 연휴', '2026-09-25': '추석', '2026-09-26': '추석 연휴',
        '2026-10-03': '개천절', '2026-10-09': '한글날',
        '2026-12-25': '성탄절'
    },
    2027: {
        '2027-01-01': '신정',
        '2027-02-15': '설날 연휴', '2027-02-16': '설날', '2027-02-17': '설날 연휴',
        '2027-03-01': '삼일절',
        '2027-05-05': '어린이날',
        '2027-05-13': '부처님오신날',
        '2027-06-06': '현충일', '2027-06-07': '대체공휴일(현충일)',
        '2027-08-15': '광복절', '2027-08-16': '대체공휴일(광복절)',
        '2027-10-03': '개천절', '2027-10-04': '대체공휴일(개천절)',
        '2027-10-09': '한글날',
        '2027-10-13': '추석 연휴', '2027-10-14': '추석', '2027-10-15': '추석 연휴',
        '2027-12-25': '성탄절'
    }
};

// 고정 공휴일 (음력 제외) - 등록 안 된 연도 대비 폴백
const fixedHolidays = {
    '01-01': '신정', '03-01': '삼일절', '05-05': '어린이날',
    '06-06': '현충일', '08-15': '광복절', '10-03': '개천절',
    '10-09': '한글날', '12-25': '성탄절'
};

function getHolidays(year) {
    if (holidaysByYear[year]) return holidaysByYear[year];
    // 등록 안 된 연도는 고정 공휴일만 반환
    const result = {};
    Object.entries(fixedHolidays).forEach(([md, name]) => {
        result[`${year}-${md}`] = name;
    });
    return result;
}

function renderCalendar() {
    const year = state.currentViewMonth.getFullYear();
    const month = state.currentViewMonth.getMonth();
    const holidays = getHolidays(year);
    document.getElementById('calTitle').innerText = `${year}년 ${month + 1}월`;

    const firstDay = new Date(year, month, 1).getDay();
    const lastDay = new Date(year, month + 1, 0).getDate();
    const grid = document.getElementById('calGrid');
    const cells = [];

    ['일', '월', '화', '수', '목', '금', '토'].forEach((d, i) => {
        cells.push(html`<div class="cal-day-name" style="color:${i===0?'var(--danger)':i===6?'var(--primary)':''}">${d}</div>`);
    });

    // 앞뒤 빈 칸 — 개편 데스크톱 레이아웃(ui-v2)만 지난달·다음 달 날짜를 흐리게(.v2d). 평소엔 빈 칸 그대로
    const prevLast = new Date(year, month, 0).getDate();
    for(let i=0; i<firstDay; i++) cells.push(html`<div class="cal-cell" style="background:var(--bg);"><span class="v2d cal-out">${prevLast - firstDay + 1 + i}</span></div>`);

    for(let i=1; i<=lastDay; i++) {
        const dateKey = `${year}-${String(month+1).padStart(2,'0')}-${String(i).padStart(2,'0')}`;
        const isToday = dateKey === getTodayStr();
        const isSelected = dateKey === state.selectedDate ? 'selected' : '';
        const isHoliday = holidays[dateKey];
        const dayOfWeek = (firstDay + i - 1) % 7;

        // 일요일(0) 또는 공휴일이면 빨간색
        let dateColor = '';
        if (dayOfWeek === 0 || isHoliday) {
            dateColor = 'var(--danger)';
        } else if (dayOfWeek === 6) {
            dateColor = 'var(--primary)';
        }

        const evParts = [];

        // 공휴일 표시
        if (isHoliday) {
            evParts.push(html`<span class="cal-event is-holiday">${isHoliday}</span>`);
        }

        // 사용자 일정 표시 (ev.text 는 onclick 문자열 인자로 넘기면 JS-string-in-HTML-attr
        // 이스케이프가 복잡해지므로, id 만 넘기고 본문은 openEventModal 내부에서 state 조회)
        if(state.eventsData[dateKey]) {
            state.eventsData[dateKey].forEach((ev) => {
                evParts.push(html`<span class="cal-event" data-action="openEventModal" data-id="${ev.id}" title="${ev.text}">${ev.text}</span>`);
            });
        }
        const checks = (state.calendarSafety || []).filter(s => s.date === dateKey);
        for (const s of checks) evParts.push(html`<span class="cal-event" data-action="workflowAction" data-op="evidence" data-id="${s.id}" title="${s.name}">점검 · ${s.name}</span>`);
        cells.push(html`<div role="button" tabindex="0" aria-label="${cellLabel(dateKey, isToday, isHoliday, checks)}" data-has-events="${(state.eventsData[dateKey]?.length || checks.length) ? 1 : 0}" class="cal-cell ${isToday?'today':''} ${isSelected}" data-action="selectDate" data-date="${dateKey}">
            <span style="font-weight:800; font-size:16px; color:${dateColor}">${i}</span>${evParts}
        </div>`);
    }
    for (let i = 1; (firstDay + lastDay + i - 1) % 7; i++) cells.push(html`<div class="cal-cell v2d"><span class="cal-out">${i}</span></div>`);
    grid.innerHTML = html`${cells}`;
    renderSelectedDay();
    renderWeeklySchedule();
    renderSafetyMiniCal();
}

// 개편 데스크톱 레이아웃(ui-v2) '다가오는 점검' 아래 두 주 달력 — 이번 주 일요일부터 14일. 평소엔 .v2d 로 숨는다
function renderSafetyMiniCal() {
    const box = document.getElementById('safetyMiniCal');
    if (!box) return;
    const today = getTodayStr();
    const start = new Date(today + 'T12:00:00');
    start.setDate(start.getDate() - start.getDay());
    const days = Array.from({ length: 14 }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return d; });
    const t = document.getElementById('safetyMiniCalTitle');
    if (t) t.textContent = `${new Date(today + 'T12:00:00').getMonth() + 1}월`;
    box.innerHTML = html`${['일', '월', '화', '수', '목', '금', '토'].map(d => html`<div class="v2-mcal-dn">${d}</div>`)}${days.map(d => {
        const key = d.toLocaleDateString('sv-SE');
        const own = state.eventsData[key] || [];   // 같은 이름 일정이 이미 있으면 점검은 한 번만
        const evs = [...own.map(e => html`<span class="v2-mcal-ev">${e.text}</span>`),
            ...(state.calendarSafety || []).filter(s => s.date === key && !s.completed && !own.some(e => e.text === s.name)).map(s => html`<span class="v2-mcal-ev is-chk">${s.name}</span>`)];
        return html`<div class="v2-mcal-c ${key < today ? 'past' : ''}" data-action="changeTab" data-tab="tab1"><span class="v2-mcal-n ${key === today ? 'today' : ''}">${d.getDate()}</span>${evs}</div>`;
    })}`;
}

// 화면 낭독기가 읽는 날짜 칸 이름 — 예전엔 '2026-10-21 일정 선택' 이라 숫자를 하나씩 읽고 그날 일정은 안 읽었다(10-19)
function cellLabel(dateKey, isToday, holiday, checks) {
    const names = [...(state.eventsData[dateKey] || []).map(e => e.text), ...checks.map(s => '법정 점검 ' + s.name)];
    return dateKo(dateKey, { weekday: true }) + (isToday ? ' 오늘' : '') + (holiday ? ' ' + holiday : '') + (names.length ? ', 일정 ' + names.join(', ') : ', 일정 없음');
}

function renderSelectedDay() {
    let area = document.getElementById('calendarAgenda');
    if (!area) { area = document.createElement('div'); area.id = 'calendarAgenda'; area.className = 'wf-cal-agenda'; document.getElementById('calGrid').after(area); }
    // 개편 데스크톱 레이아웃(ui-v2)은 고른 날 일정이 오른쪽 칸 맨 위 — 자리(.v2d)가 보일 때만 옮기고, 아니면 달력 아래로 되돌린다
    const slot = document.getElementById('calAgendaSlot');
    const host = slot && getComputedStyle(slot).display !== 'none' ? slot : null;
    if (host && area.parentElement !== host) host.append(area);
    else if (!host && area.parentElement === slot) document.getElementById('calGrid').after(area);
    const date = state.selectedDate || getTodayStr();
    const events = state.eventsData[date] || [], checks = (state.calendarSafety || []).filter(s => s.date === date);
    area.innerHTML = html`<h3>${dateKo(date)} 일정</h3>${events.map(e => html`<button type="button" data-action="openEventModal" data-id="${e.id}">${e.text}</button>`)}${checks.map(s => html`<button type="button" data-action="workflowAction" data-op="evidence" data-id="${s.id}">법정 점검 · ${s.name}${s.completed ? ' · 완료' : ''}</button>`)}${!events.length && !checks.length ? html`<p class="wf-meta">등록된 일정이 없습니다.</p>` : ''}`;
}

// 일정 수정/삭제 모달
state.editingEventId = null;

function openEventModal(id, text) {
    state.editingEventId = id;
    // text 생략 시 state.eventsData 에서 조회 (XSS 안전한 호출 경로)
    if (text == null) {
        outer: for (const arr of Object.values(state.eventsData || {})) {
            for (const e of arr) { if (e.id === id) { text = e.text; break outer; } }
        }
        text = text || '';
    }
    document.getElementById('uiModalMsg').innerHTML = html`
        <div style="position:relative; text-align:left; padding-top:8px;">
            <button type="button" class="circle-close-btn" data-action="closeModal" aria-label="닫기" style="position:absolute; top:-20px; right:-20px; background:var(--bg); border:1px solid var(--border); width:34px; height:34px; border-radius:50%; cursor:pointer; font-size:15px; color:var(--text-sub); line-height:1; padding:0;">✕</button>
            <label style="font-size:14px; color:var(--text-sub); margin-bottom:8px; display:block; font-weight:600;">일정 수정</label>
            <input type="text" id="editEventInput" value="${text}" style="width:100%; padding:14px; border:1.5px solid var(--border); border-radius: var(--ds-radius-card); font-size:16px; box-sizing:border-box;">
        </div>
    `;
    document.getElementById('modalCancel').style.display = 'block';
    document.getElementById('modalCancel').textContent = '삭제';
    // stopPropagation: 이 버튼은 마크업에 data-action="closeModal" 도 달고 있어서, 여기서 띄운 '지울까요?' 확인창을
    // 문서로 올라간 클릭이 곧바로 닫아 버렸다 — [삭제]를 눌러도 아무 일이 없었다(10-19 실측)
    document.getElementById('modalCancel').onclick = (e) => { e.stopPropagation(); closeModal(); deleteEvent(state.editingEventId); };
    document.getElementById('modalConfirm').textContent = '수정';
    document.getElementById('modalConfirm').onclick = () => { updateEvent(); };
    document.getElementById('uiModal').style.display = 'flex';
    setTimeout(() => document.getElementById('editEventInput')?.focus(), 100);
}

async function updateEvent() {
    const newText = document.getElementById('editEventInput').value.trim();
    if(!newText) { uiAlert('일정 내용을 입력해주세요.'); return; }
    
    showLoading('수정 중...');
    try {
        await aptCol("events").doc(state.editingEventId).update({ text: newText });
        closeModal();
    } catch(e) { 
        uiAlert('오류 발생: ' + escHtml(e.message)); 
    } finally { 
        hideLoading(); 
    }
}

function renderWeeklySchedule() {
    const weekDiv = document.getElementById('weeklySchedule');
    const weekTitle = document.getElementById('weeklyScheduleTitle');
    weekDiv.innerHTML = '';

    const kstNow = getKstDate();
    let dayOfWeek = kstNow.getDay();
    if (dayOfWeek === 0) dayOfWeek = 7; 

    let isNextWeek = false;
    if (dayOfWeek === 5 && kstNow.getHours() >= 18) isNextWeek = true;
    if (dayOfWeek === 6 || dayOfWeek === 7) isNextWeek = true;

    const targetMonday = new Date(kstNow);
    targetMonday.setDate(kstNow.getDate() - (dayOfWeek - 1));
    if (isNextWeek) targetMonday.setDate(targetMonday.getDate() + 7);
    
    const targetSunday = new Date(targetMonday);
    targetSunday.setDate(targetMonday.getDate() + 6);

    const strStart = formatDt(targetMonday);
    const strEnd = formatDt(targetSunday);

    if(weekTitle) {
        // 날짜 표기는 앱 공용 dateKo 하나 — 여기만 "08-24" 였다(2026-08-22 통일에서 누락)
        const span = dateKo(strStart) + " ~ " + dateKo(strEnd);
        // 개편 데스크톱 레이아웃(ui-v2)은 '이번 주'까지만 — 뒤쪽은 .cal-wk-rest 로 숨긴다(읽는 글자는 그대로)
        weekTitle.innerHTML = html`${isNextWeek ? '차주' : '이번 주'}<span class="cal-wk-rest"> 업무 일정 (${span})</span>`;
    }

    const rows = [];
    Object.keys(state.eventsData).sort().forEach(date => {
        if(date >= strStart && date <= strEnd) {
            state.eventsData[date].forEach(ev => {
                rows.push(html`
                    <div style="padding:12px 0; border-bottom:1px solid var(--border); display:flex; justify-content:space-between; align-items:center; gap:16px;">
                        <span style="overflow-wrap:anywhere; color:var(--text-main);"><b>${dateKo(date)}</b> · ${ev.text}</span>
                        <button type="button" class="event-delete-hover" data-action="deleteEvent" data-id="${ev.id}" aria-label="${dateKo(date)} ${ev.text} 일정 지우기"
                            style="background:transparent; border:none; color:var(--text-muted); cursor:pointer; font-weight:700; font-size:16px; width:32px; height:32px; border-radius:50%; flex-shrink:0; display:inline-flex; align-items:center; justify-content:center;">✕</button>
                    </div>`);
            });
        }
    });

    weekDiv.innerHTML = rows.length
        ? html`${rows}`
        : html`<p style="color:var(--text-sub); text-align:center; padding:10px 0;">예정된 일정이 없습니다.</p>`;
}

function moveMonth(v) {
    // 월말(31일)에 다음 달로 이동하면 월이 건너뛰므로 먼저 1일로 고정한다.
    state.currentViewMonth.setDate(1);
    state.currentViewMonth.setMonth(state.currentViewMonth.getMonth() + v);
    // 선택일은 selectDate 로만 바꾼다 — 입력칸 안내문('○월 ○일 일정 추가')과 addEvent 저장 날짜가
    // 같은 값(state.selectedDate)을 보게 하려는 것. 여기서 state 만 바꾸면 안내문은 옛 날짜인데
    // 저장은 1일로 간다(10-09 검토 실측). 이번 달이면 오늘, 아니면 1일.
    const today = getTodayStr(), first = formatDt(state.currentViewMonth);
    selectDate(today.slice(0, 7) === first.slice(0, 7) ? today : first);
}
function selectDate(d) { state.selectedDate = d; document.getElementById('eventInput').placeholder = `${dateKo(d)} 일정 추가`; renderCalendar(); }

// Enter 로도 추가되므로(main.js) 저장 중에 한 번 더 눌러도 두 개가 생기지 않게 막는다 — 로딩 막은 마우스만 막고 키보드는 못 막는다
let addingEvent = false;
async function addEvent() {
    const val = document.getElementById('eventInput').value.trim();
    if(!val || addingEvent) return;
    addingEvent = true;
    showLoading('일정 등록 중...');
    try {
        await aptCol("events").add({ date: state.selectedDate, text: val });
        document.getElementById('eventInput').value = '';
    } catch(e) { uiAlert('오류 발생: ' + escHtml(e.message)); } finally { addingEvent = false; hideLoading(); }
}

function deleteEvent(id) {
    uiConfirm({ ok: '삭제', msg: '일정을 삭제할까요?' }, async () => {
        showLoading('삭제 중...');
        try {
            await aptCol("events").doc(id).delete();
        } catch(e) { uiAlert('오류 발생: ' + escHtml(e.message)); } finally { hideLoading(); }
    });
}

function importEvents() {
    const date = document.getElementById('logDate').value;
    if(state.eventsData[date]) {
        const eventText = state.eventsData[date].map(e => e.text).join('\n');
        const logField = document.getElementById('logContent');
        logField.value = logField.value ? logField.value + "\n" + eventText : eventText;
    } else {
        uiAlert('선택한 날짜에 등록된 일정이 없습니다.');
    }
}

function loadEvents() {
    setSubscription('events', aptCol("events").onSnapshot(snapshot => {
        state.eventsData = {};
        snapshot.forEach(doc => {
            const data = doc.data();
            if (!state.eventsData[data.date]) state.eventsData[data.date] = [];
            state.eventsData[data.date].push({ id: doc.id, text: data.text });
        });
        if (document.getElementById('mainDashboard').style.display === 'flex') {
            renderCalendar();
        }
    }, err => console.error('events 로드 오류:', err)));
}

function goCalToday() { state.currentViewMonth = new Date(); moveMonth(0); }   // 개편 데스크톱 레이아웃 '오늘'
export { goCalToday, getHolidays, renderCalendar, openEventModal, updateEvent, renderWeeklySchedule, moveMonth, selectDate, addEvent, deleteEvent, importEvents, loadEvents };
