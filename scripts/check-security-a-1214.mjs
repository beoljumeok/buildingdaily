// A. 보안·권한 강화 회귀·머테이션 검사 (2026-12-14)
// 실행: node scripts/check-security-a-1214.mjs
// 머테이션: node scripts/check-security-a-1214.mjs --mutate
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';

const ROOT = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');
const MUTATE = process.argv.includes('--mutate');

function runKakaoSkill(kakaoSrc, { getUserImpl, linkData = { aptId: 'apt-1', uid: 'u-staff' } }) {
    const events = [];
    const deleted = [];
    const document = (path, id) => ({
        id,
        get: async () => ({ exists: path === 'kakaoLinks', data: () => linkData }),
        set: async (data) => events.push({ write: path, data }),
        delete: async () => deleted.push(`${path}/${id}`),
        collection: (name) => collection(`${path}/${id}/${name}`),
    });
    const collection = (name) => ({ doc: (id = 'rec-1') => document(name, id) });
    const modules = {
        'firebase-functions/https': { onRequest: (_, handler) => handler },
        'firebase-functions/params': {
            defineSecret: () => ({ value: () => 'sec' }),
            defineString: () => ({ value: () => 'https://cb.example.test' }),
        },
        'firebase-functions/logger': { error() {}, warn() {}, info() {} },
        'firebase-admin/firestore': {
            FieldValue: { serverTimestamp: () => 'TS' },
            getFirestore: () => ({
                collection,
                runTransaction: (fn) => fn({ get: (r) => r.get(), set: (r, d) => events.push({ txSet: r.id, d }) }),
            }),
        },
        'firebase-admin/auth': { getAuth: () => ({ getUser: getUserImpl }) },
        'firebase-admin/storage': {},
        'node:crypto': { timingSafeEqual },
    };
    const handler = new Function('require', 'exports', 'fetch', kakaoSrc + '\nreturn exports.kakaoSkill;')(
        (n) => modules[n], {}, async () => ({ ok: true })
    );
    return async (utterance = '3층 전등 교체') => {
        const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
        await handler({
            method: 'POST',
            headers: { 'x-kakao-skill-secret': 'sec' },
            body: { userRequest: { user: { id: 'bot-u1' }, utterance } },
        }, res);
        return { text: res.body?.template?.outputs?.[0]?.simpleText?.text || '', events, deleted };
    };
}

const checks = [
    {
        name: '1. storage.rules: create/update 와 delete 분리 + mustChangePw 차단',
        run(files) {
            const s = files['storage.rules'];
            assert.ok(/mustChangePw/.test(s), 'storage.rules 에 mustChangePw 차단이 없다');
            const m = /match \/apartments\/\{aptId\}\/\{allPaths=\*\*\}\s*\{([\s\S]*?)\n {4}\}/.exec(s);
            assert.ok(m, 'apartments storage match 블록을 못 찾았다');
            assert.ok(/allow create,\s*update:\s*if isStaff\(aptId\)[\s\S]*request\.resource\.size\s*<\s*20\s*\*\s*1024\s*\*\s*1024/.test(m[1]),
                'create, update 20MB 제한이 없다');
            assert.ok(/allow delete:\s*if isStaff\(aptId\);/.test(m[1]),
                'delete 규칙이 분리되어 있지 않다(request.resource == null 로 모든 삭제가 거부됨)');
            assert.ok(!/allow write:/.test(m[1]),
                'apartments 블록에 allow write 가 남아 있다');
        },
        mutate(files) {
            return {
                ...files,
                'storage.rules': files['storage.rules'].replace(
                    /allow create, update:[\s\S]*?allow delete: if isStaff\(aptId\);/,
                    'allow write: if isStaff(aptId) && request.resource.size < 20 * 1024 * 1024;'
                ),
            };
        },
    },
    {
        name: '2. firestore.rules: mustChangePw + officer 결재 상태 전이 검증',
        run(files) {
            const f = files['firestore.rules'];
            assert.ok(/mustChangePw/.test(f), 'firestore.rules 에 mustChangePw 차단이 없다');
            assert.ok(/function validApprovalTransition\(/.test(f), 'validApprovalTransition 함수가 없다');
            const blk = /match \/apartments\/\{aptId\}\/approvals\/\{docId\}[\s\S]*?\n {4}\}/.exec(f)?.[0] || '';
            assert.ok(blk.includes('validApprovalTransition('), 'approvals update 가 validApprovalTransition 을 부르지 않는다');
            assert.ok(/otherBefore != '반려'/.test(f) && /ownAfter in \['승인', '반려'\]/.test(f),
                '반려 후 재결재 또는 허용 값 검증이 빠졌다');
            assert.ok(/otherBefore == '승인' \? '승인' : '대기'/.test(f),
                '단독 승인 우회 차단이 빠졌다');
        },
        mutate(files) {
            return {
                ...files,
                'firestore.rules': files['firestore.rules'].replace(/&& validApprovalTransition\([\s\S]*?\)\)/g, ')'),
            };
        },
    },
    {
        name: '3. kakao.js: 비활성/삭제/mustChangePw/역할·현장변경 계정 런타임 차단 + 정상 소장 허용',
        async run(files) {
            const src = files['functions/kakao.js'];

            // 정상 소장
            const okRun = runKakaoSkill(src, {
                getUserImpl: async () => ({ disabled: false, customClaims: { role: 'staff', aptId: 'apt-1' } }),
            });
            const ok = await okRun();
            assert.match(ok.text, /^적었습니다/, `정상 소장 거부됨: ${ok.text}`);
            assert.ok(ok.events.some((e) => e.write === 'apartments/apt-1/records'), '정상 소장 기록 미저장');
            assert.strictEqual(ok.deleted.length, 0, '정상 소장 매핑을 지웠다');

            // 비활성화 계정
            const disRun = runKakaoSkill(src, {
                getUserImpl: async () => ({ disabled: true, customClaims: { role: 'staff', aptId: 'apt-1' } }),
            });
            const dis = await disRun();
            assert.match(dis.text, /연결이 만료/, `비활성 계정 허용됨: ${dis.text}`);
            assert.strictEqual(dis.events.length, 0, '비활성 계정인데 DB에 썼다');
            assert.deepStrictEqual(dis.deleted, ['kakaoLinks/bot-u1'], '비활성 계정 매핑 미정리');

            // mustChangePw: true
            const pwRun = runKakaoSkill(src, {
                getUserImpl: async () => ({ disabled: false, customClaims: { role: 'staff', aptId: 'apt-1', mustChangePw: true } }),
            });
            const pw = await pwRun();
            assert.match(pw.text, /비밀번호를 먼저 변경/, `mustChangePw 계정 허용됨: ${pw.text}`);
            assert.strictEqual(pw.events.length, 0, 'mustChangePw 계정인데 DB에 썼다');

            // 역할 변경 (officer)
            const roleRun = runKakaoSkill(src, {
                getUserImpl: async () => ({ disabled: false, customClaims: { role: 'officer', aptId: 'apt-1' } }),
            });
            const rl = await roleRun();
            assert.match(rl.text, /연결이 만료/, `officer 계정 허용됨: ${rl.text}`);
            assert.strictEqual(rl.events.length, 0, 'officer 계정인데 DB에 썼다');
            assert.deepStrictEqual(rl.deleted, ['kakaoLinks/bot-u1']);

            // 현장 변경 (apt-2)
            const aptRun = runKakaoSkill(src, {
                getUserImpl: async () => ({ disabled: false, customClaims: { role: 'staff', aptId: 'apt-2' } }),
            });
            const ap = await aptRun();
            assert.match(ap.text, /연결이 만료/, `타 현장 계정 허용됨: ${ap.text}`);
            assert.strictEqual(ap.events.length, 0, '타 현장 계정인데 DB에 썼다');
            assert.deepStrictEqual(ap.deleted, ['kakaoLinks/bot-u1']);

            // 삭제된 계정 (auth/user-not-found)
            const nfRun = runKakaoSkill(src, {
                getUserImpl: async () => { const e = new Error('not found'); e.code = 'auth/user-not-found'; throw e; },
            });
            const nf = await nfRun();
            assert.match(nf.text, /연결이 만료/, `삭제된 계정 허용됨: ${nf.text}`);
            assert.strictEqual(nf.events.length, 0);
            assert.deepStrictEqual(nf.deleted, ['kakaoLinks/bot-u1']);

            // 일시적 Auth 네트워크 장애 → fail-closed (저장 안 함 + 매핑 삭제 안 함)
            const errRun = runKakaoSkill(src, {
                getUserImpl: async () => { throw new Error('ECONNRESET'); },
            });
            const er = await errRun();
            assert.match(er.text, /저장하지 못했어요/, `Auth 장애 시 fail-closed 아님: ${er.text}`);
            assert.strictEqual(er.events.length, 0);
            assert.strictEqual(er.deleted.length, 0, '일시 장애인데 매핑을 삭제했다');
        },
        mutate(files) {
            return {
                ...files,
                'functions/kakao.js': files['functions/kakao.js'].replace(
                    'const authCheck = await verifyLinkedStaff(uid, aptId);',
                    'const authCheck = { ok: true };'
                ),
            };
        },
    },
    {
        name: '4. kakao.js: issueKakaoLinkCode CORS 화이트리스트 제한 (cors: true 금지)',
        run(files) {
            const src = files['functions/kakao.js'];
            const m = /exports\.issueKakaoLinkCode = onRequest\(\s*\{([^}]*)\}/.exec(src);
            assert.ok(m, 'issueKakaoLinkCode 선언을 못 찾았다');
            assert.ok(!/cors:\s*true/.test(m[1]), 'issueKakaoLinkCode 에 와일드카드 cors: true 가 남아 있다');
            assert.ok(/cors:\s*ALLOWED_ORIGINS/.test(m[1]), 'issueKakaoLinkCode 가 ALLOWED_ORIGINS 를 쓰지 않는다');
            assert.ok(src.includes('"https://buildingdaily.co.kr"') && src.includes('"https://buildingdaily-app.web.app"'),
                'ALLOWED_ORIGINS 에 운영 도메인이 누락되었다');
        },
        mutate(files) {
            return {
                ...files,
                'functions/kakao.js': files['functions/kakao.js'].replace('cors: ALLOWED_ORIGINS', 'cors: true'),
            };
        },
    },
];

const files = {
    'storage.rules': read('storage.rules'),
    'firestore.rules': read('firestore.rules'),
    'functions/kakao.js': read('functions/kakao.js'),
};

let failed = 0;
for (const c of checks) {
    try {
        await c.run(files);
        console.log(`  PASS ${c.name}`);
    } catch (e) {
        failed++;
        console.error(`  FAIL ${c.name}: ${e.message}`);
    }
}

if (MUTATE) {
    console.log('\n── 머테이션 검증 (의도적 훼손 시 실패해야 정상) ──');
    for (const c of checks) {
        const mutated = c.mutate(files);
        let caught = false;
        try {
            await c.run(mutated);
        } catch {
            caught = true;
        }
        if (caught) console.log(`  MUTATION CAUGHT ${c.name}`);
        else {
            failed++;
            console.error(`  MUTATION MISSED ${c.name}`);
        }
    }
}

if (failed) process.exitCode = 1;
else console.log(`\ncheck-security-a-1214 OK (${checks.length}/${checks.length}${MUTATE ? ' + mutation ' + checks.length + '/' + checks.length : ''})`);
