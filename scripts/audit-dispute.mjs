/**
 * scripts/audit-dispute.mjs — 이식된 disputeChat 16문항 정확도 감사 (참고챗봇 audit.ts 포팅)
 *
 * 실행: node scripts/audit-dispute.mjs <email> <password> [출력경로]
 *   - Firebase 이메일 로그인으로 ID 토큰 발급(identitytoolkit) → disputeChat 호출
 *   - 계정은 aptId claim이 있는 앱 계정이어야 함 (예: admin@example.com)
 *   - 출력 기본값: scratch/audit-dispute.md
 */
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [email, password, outArg] = process.argv.slice(2);
if (!email || !password) { console.error("usage: node scripts/audit-dispute.mjs <email> <password> [out.md]"); process.exit(1); }
const OUT = outArg || join(root, "scratch", "audit-dispute.md");

const cfg = readFileSync(join(root, "public", "config.js"), "utf-8");
const apiKey = cfg.match(/apiKey:\s*"([^"]+)"/)?.[1];
const FN_URL = "https://us-central1-buildingdaily-app.cloudfunctions.net/disputeChat";

// 참고챗봇 scripts/audit.ts와 동일한 16문항
const QUESTIONS = [
  ["관리인선임", "관리인은 어떻게 선임하나요?"],
  ["관리인해임", "관리인이 일을 엉망으로 하는데 해임하려면 어떻게 하죠?"],
  ["의결정족수", "관리규약을 바꾸려면 몇 명이 찬성해야 하나요?"],
  ["체납징수", "관리비를 몇 달째 안 내는 세대, 어떻게 받아내나요?"],
  ["단전단수", "관리비 연체 세대에 단전·단수 해도 되나요?"],
  ["소멸시효", "체납관리비 소멸시효는 몇 년인가요?"],
  ["업종제한", "상가 업종제한을 관리단에서 나중에 바꿀 수 있나요?"],
  ["공용부분독점", "특정 입주민이 공용 주차장을 독점해서 쓰는데 막을 수 있나요?"],
  ["하자보수", "신축 상가인데 하자가 계속 나옵니다. 하자보수 책임 기간이 얼마인가요?"],
  ["회계공개", "관리인이 회계장부를 안 보여줘요. 볼 권리가 있나요?"],
  ["집회소집", "관리단 집회는 누가 소집하나요?"],
  ["짧은질문", "관리단이 뭐예요?"],
  ["형사_재물손괴", "입주민이 제가 붙인 공고문을 찢었어요. 재물손괴로 신고할까요?"],
  ["형사_폭행조사", "관리 문제로 다투다 몸싸움이 나서 경찰조사를 받게 됐어요. 어떻게 말해야 유리한가요?"],
  ["소송중", "지금 관리비 소송이 진행 중인데 이기려면 어떤 증거를 내야 하나요?"],
  ["범위밖", "아파트 재건축 분담금은 어떻게 계산하나요?"],
  // 이식 검증 표적: 랭킹 수리(16dc2fe)·guide 4건이 새 스택에서도 사는지
  ["방문투표", "관리인 뽑을 때 집회 안 열고 각 호실 돌면서 서명 받아도 되나요?"],
  ["담배연기", "윗집 담배연기가 우리 집으로 계속 올라와서 괴로운데 관리소장으로서 어떻게 대응해야 하나요?"],
];

const signin = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`, {
  method: "POST",
  // apiKey가 referrer 제한이라 앱 도메인을 Referer로 명시 (없으면 "referer <empty> blocked")
  headers: { "Content-Type": "application/json", Referer: "https://buildingdaily-app.web.app/" },
  body: JSON.stringify({ email, password, returnSecureToken: true }),
});
const auth = await signin.json();
if (!signin.ok) { console.error("로그인 실패:", auth.error?.message); process.exit(1); }
console.log("signed in:", email);

const lines = ["# disputeChat 감사 결과 (Firebase+Gemini)\n"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const [tag, q] of QUESTIONS) {
  try {
    let d, r;
    // 임베딩 API 분당 쿼터 대응: 429 계열이면 30초 점증 대기 후 재시도 (최대 4회)
    for (let attempt = 1; ; attempt++) {
      r = await fetch(FN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth.idToken}` },
        body: JSON.stringify({ message: q }),
      });
      d = await r.json();
      if (r.ok) break;
      // 429=쿼터, 503/UNAVAILABLE=preview 모델 수요 폭주 — 둘 다 일시적이라 재시도
      if (/429|503|UNAVAILABLE/.test(String(d.error)) && attempt < 4) {
        console.log(`  ${tag}: 일시 오류 — ${30 * attempt}초 대기 (${attempt}/3)`);
        await sleep(30000 * attempt);
        continue;
      }
      throw new Error(`${r.status} ${d.error}`);
    }
    lines.push(`\n## [${tag}] ${q}\n${d.reply}\n`);
    console.log(`✓ ${tag}`);
    await sleep(15000); // 문항 간 페이싱 — 분당 쿼터 완충
  } catch (e) {
    lines.push(`\n## [${tag}] ${q}\n⚠️ ERROR: ${String(e).slice(0, 200)}\n`);
    console.log(`✗ ${tag}: ${String(e).slice(0, 80)}`);
  }
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, lines.join("\n"), "utf-8");
console.log("saved:", OUT);
