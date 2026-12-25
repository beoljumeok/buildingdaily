// 사업장 분석(functions/market.js) 검사 — 포털은 가짜 응답, 코드는 원문 그대로.
//   node scripts/check-market.mjs            정상 검사 (전부 PASS 여야 exit 0)
//   node scripts/check-market.mjs --mutate   지킴 장치를 하나씩 되돌린 사본으로 — 겨냥한 검사가 빨개져야 exit 0
// 가짜 포털이 흉내 내는 실제 동작(2026-12-25 실호출): 한도 초과·키 오류가 정상 JSON 봉투로 옴 · 상가는 한 번에 1,000곳까지 나눠 옴 ·
//   자료 없음은 코드 03 · 매매는 시·군·구 전체가 옴 · 취소 거래도 섞여 옴. 실제 포털은 check-market-live.mjs 가 본다.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const FILE = new URL('../functions/market.js', import.meta.url);
const SRC = readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
const requireModule = createRequire(FILE);
const KEY = 'TEST%2FKEY%3D%3D', TODAY = '2026-12-25';   // 날짜를 인자로 넘기므로 실행일과 무관(§8-11)

const MUTS = [
    ['산 번지를 대지로', 'land = lot[1] ? 1 : 0', 'land = 0', ['M1']],
    ['긴 동 이름을 먼저 안 봄', 'String(b.x[field]).length - String(a.x[field]).length', '0', ['M1']],
    ['읍·면을 안 거름', '/[읍면]$/.test(dong.x.ldongNm)', 'false', ['M2']],
    ['대표 동을 첫 줄로', 'num(y.totArea) - num(x.totArea)', '0', ['M3']],
    ['상가 첫 쪽만', 'page <= SHOP_PAGES', 'page <= 1', ['M4']],
    ['덜 받은 상가로 비율', 'if (near.length < total) throw', 'if (false) throw', ['M4']],
    ['취소 거래를 셈', ' && word(t.cdealType) !== "O"', '', ['M5']],
    ['다른 동까지 셈', 'word(t.umdNm) === dong && ', '', ['M5']],
    ['지분·통건물도 ㎡당에', 'r.kind === "집합" && !r.share && ', '', ['M5']],
    ['빈 달이 있어도 비교', '...(unknown ? {} : ', '...(false ? {} : ', ['M6']],
    ['오류 봉투를 빈 결과로', 'if (r.ok && !env) return body;', 'if (r.ok) return body;', ['M7']],
    ['다시 안 부름', 'WAITS = [1, 1]', 'WAITS = []', ['M7']],
    ['한 칸 실패가 전체를 막음', 'run().catch(e => { onFail(name, e.message); return { error: message }; })', 'run()', ['M7']],
    ['건수만 온 응답을 통과', 'if (total && !items.length) throw new Error("항목 빠짐");', '', ['M7']],
    ['오류에 주소를 실음', 'why = why || e.name;', 'why = url;', ['M8']],
    ['계정을 안 봄', 'if (!me) return;', '', ['M9']],
];

const AREAS = {
    cty: { 11: [['11140', '중구'], ['11680', '강남구']], 41: [['41135', '성남시 분당구'], ['41570', '김포시'], ['41360', '남양주시']], 36: [['36110', '세종특별자치시']] },
    zone: { 11140: [['1114010300', '태평로1가'], ['1114011400', '태평로2가'], ['1114012500', '명동'], ['1114012600', '명동1가']], 11680: [['1168010100', '역삼동']], 41135: [['4113510300', '정자동']],
        41570: [['4157010100', '예시동']], 41360: [['4136025600', '화도읍'], ['4136010300', '금곡동']], 36110: [['3611011100', '나성동']] },
};
const NAME = { 11: '서울특별시', 41: '경기도', 36: '세종특별자치시' };
const cityName = (cd) => Object.values(AREAS.cty).flat().find(([c]) => c === cd)?.[1];
const shop = (i, kind, own) => ({ bizesId: 'B' + i, indsLclsCd: kind, indsLclsNm: kind, lon: own ? 126.97 : 126.98, lat: 37.56 });
const NEAR = Array.from({ length: 1300 }, (_, i) => shop(i, i < 700 ? 'I2' : i < 1200 ? 'G2' : 'P1'));
const deal = (o) => ({ umdNm: '태평로1가', buildingType: '집합', buildingUse: '판매', buildingAr: 50, dealAmount: '10,000', dealYear: 2026, dealMonth: 11, dealDay: 3, jibun: '10-1', floor: '2', cdealType: ' ', shareDealingType: ' ', ...o });
const DEALS = {
    202612: [deal({ dealMonth: 12, dealDay: 9, jibun: '31', dealAmount: '20,000' }), deal({ dealMonth: 12, dealDay: 2, dealAmount: '12,000' })],
    202611: [deal({}), deal({ dealDay: 5, dealAmount: '15,000' }), deal({ dealDay: 7, cdealType: 'O', dealAmount: '99,000' }), deal({ dealDay: 8, umdNm: '명동1가' })],
    202605: [deal({ dealMonth: 5, dealAmount: '11,000' }), deal({ dealMonth: 5, dealDay: 4, shareDealingType: '지분', dealAmount: '90,000' }), deal({ dealMonth: 5, dealDay: 6, buildingType: '일반', dealAmount: '900,000', jibun: '2*' })],
};
const BUILD = [{ bldNm: ' ', totArea: 9453.87, grndFlrCnt: 7, ugrndFlrCnt: 0, mainPurpsCdNm: '업무시설', etcPurps: '사무실', strctCdNm: '철근콘크리트구조', useAprDay: '19260905' },
    { bldNm: '신관', totArea: 71000, grndFlrCnt: 13, ugrndFlrCnt: 5, mainPurpsCdNm: '업무시설', etcPurps: '업무시설, 근린생활시설', strctCdNm: '철골구조', useAprDay: 20120831, rideUseElvtCnt: 15, emgenUseElvtCnt: 2, indrAutoUtcnt: 90, oudrAutoUtcnt: 5, newPlatPlc: '서울특별시 중구 세종대로 110' }];

function world(src, rig = {}) {
    const urls = [], logs = [], seen = {};
    const shopReply = (items, total = items.length) => ({ header: { resultCode: total ? '00' : '03', stdrYm: '202609' }, body: { items, totalCount: total } });
    const molitReply = (items, total = items.length) => ({ response: { header: { resultCode: '000' }, body: { totalCount: total, items: items.length ? { item: items.length === 1 ? items[0] : items } : '' } } });
    const LIMIT = { OpenAPI_ServiceResponse: { cmmMsgHeader: { errMsg: 'LIMITED_NUMBER_OF_SERVICE_REQUESTS_PER_SECOND_EXCEEDS_ERROR' } } };
    const fetch = async (url) => {
        const u = new URL(url), q = Object.fromEntries(u.searchParams), op = u.pathname.split('/').at(-1);
        urls.push(op); seen[op] = (seen[op] || 0) + 1;
        const send = (o, status = 200) => ({ ok: status === 200, status, text: async () => JSON.stringify(o) });
        const rigged = rig[op]?.(q, seen[op]);
        if (rigged === 'limit') return send(LIMIT);
        if (rigged === 'down') throw new TypeError('fetch failed ' + url);
        if (rigged) return send(rigged);
        if (op === 'baroApi') {
            const list = AREAS[q.catId][q.catId === 'cty' ? q.ctprvnCd : q.signguCd] || [];
            return send(shopReply(list.map(([cd, nm]) => q.catId === 'cty' ? { signguCd: cd, signguNm: nm } : { ldongCd: cd, ldongNm: nm, signguNm: cityName(q.signguCd), ctprvnNm: NAME[cd.slice(0, 2)] })));
        }
        if (op === 'storeListInPnu') return send(shopReply(q.key === '1114010300100310000' ? [shop(1, 'I2', true), shop(2, 'I2', true), shop(3, 'G2', true)] : []));
        if (op === 'storeListInRadius') { const n = Math.min(1000, Number(q.numOfRows)), p = Number(q.pageNo); return send(shopReply(NEAR.slice((p - 1) * n, p * n), NEAR.length)); }
        if (op === 'getBrTitleInfo') return send(molitReply(q.bun === '0031' && q.platGbCd === '0' ? BUILD : []));
        if (op === 'getRTMSDataSvcNrgTrade') return send(molitReply(DEALS[q.DEAL_YMD] || [deal({ umdNm: '역삼동' })]));
        throw new Error('모르는 주소');
    };
    const log = (...a) => logs.push(JSON.stringify(a));
    const mod = { exports: {} };
    new Function('require', 'exports', 'module', 'fetch', src.replace('WAITS = [2000, 4000]', 'WAITS = [1, 1]'))((name) => {
        if (name === 'firebase-functions/https') return { onRequest: (opts, h) => { mod.opts = opts; return h; } };
        if (name === 'firebase-functions/params') return { defineSecret: () => ({ value: () => KEY }) };
        if (name === 'firebase-functions/logger') return { info: log, warn: log, error: log };
        if (name === './hq') return { hqGuard: { cors() {}, kstToday: () => TODAY, verifyHq: async (req, res) => { if (req.headers.authorization === 'hq') return { uid: 'u', orgId: 'org-a' }; res.status(403).json({ error: '권한' }); return null; } } };
        return requireModule(name);
    }, mod.exports, mod, fetch);
    const ask = async (address, who = 'hq') => {
        const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(d) { this.body ??= d; return this; }, send() { return this; } };
        await mod.exports.hqMarket({ method: 'POST', headers: { authorization: who }, body: { address } }, res);
        return res;
    };
    return { ask, urls, logs, opts: mod.opts };
}

async function run(src) {
    const checks = [], ok = (name, cond, detail) => checks.push([name, !!cond, detail]);
    const CITY = '서울특별시 중구 태평로1가 31';
    const w = world(src), r = (await w.ask(CITY)).body;

    const label = async (a) => { const x = await world(src).ask(a); return x.body.address || x.body.error; };
    ok('M1 전체 이름 · 줄임 이름 · 붙여 쓴 주소 · 건물 이름이 뒤에 붙은 주소가 같은 지번으로', (await Promise.all([CITY, '서울 중구 태평로1가 31번지', '서울시 중구태평로1가31', '서울특별시 중구 태평로1가 31 시청 본관'].map(label))).every((x) => x === CITY), r.address);
    const mountain = await world(src, { getBrTitleInfo: (q) => { mountain0 = q; } }).ask('서울 강남구 역삼동 산 7-2');
    ok('M1 산 번지 · 부번 · 시와 구가 두 낱말인 곳 · 세종(시·군·구 없음)', mountain.body.address === '서울특별시 강남구 역삼동 산7-2' && mountain0.platGbCd === '1' && mountain0.bun === '0007' && mountain0.ji === '0002'
        && await label('경기 성남시 분당구 정자동 178-1') === '경기도 성남시 분당구 정자동 178-1' && await label('세종특별자치시 나성동 745') === '세종특별자치시 나성동 745', [mountain.body.address, mountain0]);
    ok("M1 ★'명동1가 5' 를 '명동' 으로 읽지 않는다", await label('서울 중구 명동1가 5') === '서울특별시 중구 명동1가 5', await label('서울 중구 명동1가 5'));

    const no = async (a) => { const x = await world(src).ask(a); return x.code === 400 ? x.body.error : `${x.code} ${x.body.address}`; };
    const says = await Promise.all(['', '중구 태평로1가 31', '서울 중구 세종대로 110', '경기 남양주시 화도읍 마석우리 1', '서울 중구 태평로1가', '서울 없는구 역삼동 1'].map(no));
    ok('M2 못 찾는 주소는 까닭을 말한다(빈칸·시도 없음·도로명·읍면·번지 없음·없는 구)', ['지번 주소를', '시·도부터', '도로명', '읍·면', '번지까지', '시·군·구'].every((s, i) => says[i].includes(s)), says);

    ok('M3 여러 동이면 연면적이 큰 동이 대표 · 숫자로 온 날짜도 읽는다', r.building.name === '신관' && r.building.up === 13 && r.building.approved === '2012-08-31' && r.building.lifts === 17 && r.building.parking === 95 && r.building.dongs === 2 && r.building.use === '업무시설, 근린생활시설', r.building);
    const empty = (await world(src).ask('서울 중구 태평로1가 99')).body;
    ok('M3 대장이 없는 지번 · 상가가 없는 지번은 빈칸의 까닭을 말한다(0 으로 안 채운다)', empty.building.error?.includes('표제부') && empty.market.error?.includes('등록된 상가가 없어') && empty.trades.count === 7, empty);

    ok('M4 상가 1,300곳을 두 번에 나눠 받아 업종을 센다 · 이 건물 3곳은 따로', r.market.total === 1300 && JSON.stringify(r.market.kinds) === JSON.stringify([{ name: '음식', count: 700 }, { name: '소매', count: 500 }, { name: '교육', count: 100 }])
        && r.market.own.total === 3 && r.market.own.kinds[0].count === 2 && r.market.month === '202609', r.market);
    const short = (await world(src, { storeListInRadius: (q) => Number(q.pageNo) > 1 && { header: { resultCode: '00' }, body: { items: [], totalCount: 1300 } } }).ask(CITY)).body;
    ok('M4 ★다 못 받았으면 업종 비율을 내지 않는다', !!short.market.error && !short.market.kinds, short.market);

    const t = r.trades;
    ok('M5 같은 동 · 취소 아닌 거래만 7건 · 최근 것부터', t.count === 7 && t.rows[0].date === '2026-12-09' && !t.rows.some((x) => x.price === 99000), t);
    ok('M5 ㎡당은 집합·온전한 거래만 — 200·220·240·300·400 의 가운데 240', t.median === 240 && t.medianOf === 5, [t.median, t.medianOf]);
    ok('M5 이 건물(같은 지번) 1건 · 최근 6개월 4건, 그 전 3건 · 기간 12개월', t.here === 1 && t.recent === 4 && t.before === 3 && t.from === '202601' && t.to === '202612', t);
    const gap = (await world(src, { getRTMSDataSvcNrgTrade: (q) => q.DEAL_YMD === '202603' && { response: { header: { resultCode: '000' }, body: { totalCount: 0, items: '' } } } }).ask(CITY)).body.trades;
    ok('M6 ★시·군·구 전체가 0건인 달이 있으면 앞뒤 6개월을 견주지 않는다(행정구역 개편)', gap.unknownMonths === 1 && gap.recent === undefined && gap.count === 7, gap);

    const once = world(src, { storeListInRadius: (q, n) => n === 1 && 'limit' }), o = (await once.ask(CITY)).body;
    ok('M7 한도 초과 봉투는 쉬었다 다시 부른다', o.market.total === 1300, o.market);
    const down = await world(src, { storeListInRadius: () => 'limit', getBrTitleInfo: () => 'down' }).ask(CITY);
    ok('M7 ★두 칸이 계속 죽어도 나머지는 나간다', down.code === 200 && !!down.body.market?.error && !!down.body.building?.error && down.body.trades.count === 7, down.body);
    const hollow = (await world(src, { getBrTitleInfo: () => ({ response: { header: { resultCode: '00' }, body: { totalCount: 2, items: '' } } }) }).ask(CITY)).body;
    ok("M7 건수만 오고 항목이 없으면 '대장 없음'이 아니라 '받지 못했습니다'", hollow.building.error?.includes('받지 못했습니다'), hollow.building);

    const leak = world(src, { baroApi: () => 'down' }), lr = await leak.ask(CITY);
    const leak2 = world(src, { getRTMSDataSvcNrgTrade: () => 'down' }), lr2 = await leak2.ask(CITY);
    const text = JSON.stringify([lr.body, lr2.body, leak.logs, leak2.logs]);
    ok('M8 ★응답·기록에 키도 포털 주소도 없다 · 지역 목록이 죽으면 502 한국어', lr.code === 502 && !/TEST|serviceKey|apis\.data/.test(text) && leak2.logs.length > 0, text.slice(0, 300));

    const denied = world(src), dr = await denied.ask(CITY, 'staff');
    ok('M9 본사 계정이 아니면 포털을 한 번도 안 부른다 · 공개 호출 옵션 · 비밀값 연결', dr.code === 403 && denied.urls.length === 0 && denied.opts.invoker === 'public' && denied.opts.secrets.length === 1, [dr.code, denied.urls]);
    return checks;
}
let mountain0 = {};

async function main() {
    if (!SRC.includes('WAITS = [2000, 4000]')) { console.log('★기다림 상수를 못 찾음 — 검사가 헛돈다'); process.exitCode = 1; return; }
    if (!process.argv.includes('--mutate')) {
        const checks = await run(SRC), bad = checks.filter(([, pass]) => !pass);
        for (const [name, pass, detail] of checks) console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : '\n      ' + JSON.stringify(detail)?.slice(0, 600)}`);
        console.log(`\n  ${bad.length ? '★' + bad.length + '건 실패' : '전부 통과'} (${checks.length}항목)`);
        process.exitCode = bad.length ? 1 : 0;
        return;
    }
    let missed = 0;
    for (const [name, from, to, heads] of MUTS) {
        const base = SRC.replace('WAITS = [2000, 4000]', 'WAITS = [1, 1]'), hit = base.includes(from);
        let red = [];
        if (hit) try { red = (await run(base.replace(from, () => to))).filter(([n, pass]) => heads.some((h) => n.startsWith(h + ' ')) && !pass).map(([n]) => n.slice(0, 40)); } catch (e) { red = ['실행 오류: ' + e.message.slice(0, 80)]; }
        if (!hit || !red.length) missed++;
        console.log(`${hit && red.length ? '잡힘' : '★놓침'}  머테이션 ${name}${hit ? '' : ' — 되돌릴 글자를 못 찾음'}  →  ${red.join(' / ') || '없음'}`);
    }
    console.log(`\n  ${missed ? '★' + missed + '개 놓침' : '머테이션 전부 잡힘'} (${MUTS.length}개)`);
    process.exitCode = missed ? 1 : 0;
}
main();
