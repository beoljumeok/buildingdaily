// syncElevatorCheckups 판정 로직 검증 — node scripts/check-elevator-sync.mjs
// 실패하면 소장 화면에 엉뚱한 검사일이 뜨거나, 눌러둔 완료가 매번 되살아난다.
import { createRequire } from 'node:module';
const { ymd, readEnvelope, pickExpiry, shouldWrite } = createRequire(import.meta.url)('../functions/elevator-parse.js');

const eq = (a, b, m) => { if (a !== b) throw new Error(`${m}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };

// 날짜 변환
eq(ymd('20261231'), '2026-12-31', 'YYYYMMDD 변환');
eq(ymd(''), '', '빈 값');
eq(ymd('2026-12-31'), '', '이미 변환된 값은 거부(이중 변환 방지)');
eq(ymd('2026123'), '', '자릿수 부족');
eq(ymd(null), '', 'null');

// ★핵심: 429·키오류가 정상 JSON으로 온다. 이걸 "데이터 없음"으로 읽으면 조용히 유실된다.
const limit = { OpenAPI_ServiceResponse: { cmmMsgHeader: { errMsg: 'LIMITED_NUMBER_OF_SERVICE_REQUESTS_PER_SECOND_EXCEEDS_ERROR' } } };
eq(readEnvelope(limit).retry !== undefined, true, '초당제한은 재시도 대상');
eq(readEnvelope(limit).items, undefined, '에러 봉투를 빈 items로 읽으면 안 됨');
const notReg = { OpenAPI_ServiceResponse: { cmmMsgHeader: { errMsg: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR' } } };
eq(readEnvelope(notReg).fatal !== undefined, true, '키 미등록은 즉시 포기');

// 정상 응답 — item이 단건 객체로 오는 꼴도 배열로 정규화
const one = { response: { body: { items: { item: { applcEnDt: '20270115', companyNm: '오티스엘리베이터(유)' } } } } };
eq(readEnvelope(one).items.length, 1, '단건 객체 → 배열');
eq(readEnvelope({ response: { body: { items: {} } } }).items.length, 0, '진짜 빈 결과');

// 여러 건이면 가장 이른 만료일
const many = readEnvelope({ response: { body: { items: { item: [
  { applcEnDt: '20280101', companyNm: 'B' }, { applcEnDt: '20270115', companyNm: 'A' }, { applcEnDt: '', companyNm: 'C' },
] } } } });
eq(pickExpiry(many.items).date, '2027-01-15', '가장 이른 기한 채택');
eq(pickExpiry(many.items).vendor, 'A', '해당 건의 업체');
eq(pickExpiry([]), null, '만료일 없음');
eq(pickExpiry([{ applcEnDt: '' }]), null, '전부 무효면 null');

// 덮어쓰기 판정 — 완료 처리한 알림이 되살아나면 안 된다
eq(shouldWrite(null, '2027-01-15'), true, '신규는 씀');
eq(shouldWrite({ date: '2027-01-15', completed: true }, '2027-01-15'), false, '날짜 같으면 완료 상태 보존');
eq(shouldWrite({ date: '2026-01-15', completed: true }, '2027-01-15'), true, '검사 후 새 주기면 다시 챙김');

console.log('check-elevator-sync ok');
