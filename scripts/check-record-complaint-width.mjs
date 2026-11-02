// 업무 기록(#tab2) — 긴 민원 한 줄이 PC 화면을 옆으로 밀어내지 않는가
// 실행: node scripts/check-record-complaint-width.mjs   (로컬 서버 5599 필요)
// 종료코드: 0 통과 · 1 넘침 · 2 못 쟀다(서버·앱이 안 뜸)
//
// 2026-11-02 실측: .record-layout(1fr 1fr) 의 칸에 min-width:0 이 1024px 이하 미디어쿼리에만 있어,
//   PC 폭에서는 민원 목록 줄 제목(white-space:nowrap)의 전체 길이가 칸 최소폭이 됐다.
//   말줄임(ellipsis)이 걸려 있는데도 안 먹고, 카드가 화면 밖으로 밀려 '민원 등록'·상태 선택이 사라졌다.
//   긴 민원 하나에 1440px·글자 '크게'(기본값)에서 470px 넘침. audit-ui 는 칸 채우기가 날짜를 옮겨
//   목록을 비운 뒤에 재서 이걸 못 봤다.
import { chromium } from 'playwright-core';
import { bootApp, mainJsReady } from './lib/boot-fake-app.mjs';

const LONG = '지하 주차장 B2 출입구 쪽 천장에서 물이 계속 떨어진다는 신고가 들어와서 올라가 보니 상층 배관 이음부가 원인으로 보여 업체에 점검 의뢰함';
const WIDTHS = [1440, 1280];                 // 1024 초과 = 두 칸 배치
const SIZES = ['normal', 'large', 'xlarge']; // 사이드바 '가 가 가'

async function main() {
    const browser = await chromium.launch({ channel: 'msedge' });
    try {
        const page = await browser.newPage({ viewport: { width: WIDTHS[0], height: 900 } });
        try { await page.goto('http://localhost:5599', { waitUntil: 'networkidle' }); }
        catch (e) { console.log('못 쟀다: 5599 서버가 안 떠 있다 —', e.message.split('\n')[0]); process.exitCode = 2; return; }
        if (!(await mainJsReady(page))) { await page.reload({ waitUntil: 'networkidle' }); }
        if (!(await mainJsReady(page))) { console.log('못 쟀다: main.js 가 끝나지 않았다'); process.exitCode = 2; return; }
        await bootApp(page);
        // 실제 렌더 경로로 그린다 — DOM 글자만 바꾸면 줄 마크업이 바뀌어도 모른다
        await page.evaluate(async (long) => {
            (await import('/js/utils/dom.js')).changeTab('tab2', null);
            const { state } = await import('/js/store.js');
            state.recordComplaintTab = '진행중';
            state.complaintsData = [...(state.complaintsData || []),
                { id: 'long', date: state.recordDate, status: '처리중', subjectMain: '301호', content: long }];
            (await import('/js/features/record.js')).renderRecordComplaintList();
        }, LONG);

        let bad = 0;
        for (const w of WIDTHS) {
            await page.setViewportSize({ width: w, height: 900 });
            for (const fs of SIZES) {
                const r = await page.evaluate(({ fs, long }) => {
                    if (fs === 'normal') delete document.documentElement.dataset.fontsize;
                    else document.documentElement.dataset.fontsize = fs;
                    const mc = document.querySelector('.main-content');
                    const title = [...document.querySelectorAll('#tab2 .record-row-title')].find((e) => e.textContent === long);
                    return {
                        over: mc.scrollWidth - mc.clientWidth,
                        drawn: !!title,
                        clipped: title ? title.scrollWidth > title.clientWidth : false, // 말줄임이 실제로 일했나
                    };
                }, { fs, long: LONG });
                const ok = r.drawn && r.clipped && r.over <= 1;
                if (!ok) bad++;
                console.log(`${ok ? 'ok  ' : 'FAIL'} ${w}px · 글자 ${fs.padEnd(6)} 넘침 ${r.over}px · 긴 줄 ${r.drawn ? (r.clipped ? '말줄임' : '안 잘림') : '안 그려짐'}`);
            }
        }
        if (bad) { console.log(`\n${bad}건 실패 — 민원 카드가 화면 밖으로 밀린다(styles.css .record-layout > * min-width)`); process.exitCode = 1; }
        else console.log('\n통과');
    } finally {
        await browser.close();
    }
}
main().catch((e) => { console.log('못 쟀다:', e.message); process.exitCode = 2; });
