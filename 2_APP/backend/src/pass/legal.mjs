// 약관 · 정책 동의 기록(/api/consents). 앱의 lib/screens/legal/legal_texts.dart와 버전을 맞춘다.
// 필수 동의가 빠졌거나 버전이 바뀌면 앱이 로그인 뒤 동의 화면을 띄운다.
import { Router } from "express";
import { database } from "../db/database.mjs";
import { auth, invalid, nowIso } from "../auth/core.mjs";

// 2026-12-11.2: 개인정보처리방침 · 민감정보 동의에 유전체 결과 보관, 백업 14일, 내 데이터 내려받기 · 탈퇴 절차를 더함(다시 동의 받음)
// 2026-12-12: 약관에 안심 케어 연간 결제 · 14일 체험 · 함께 지키기(공동 보호자) · 안부 체크를, 개인정보처리방침에 보호자에게 가는
//   전화번호 · 안부 체크 답 · 오늘의 가족 요약을 더함(약관 · 개인정보처리방침 다시 동의 받음)
export const LEGAL_VERSIONS = { terms: "2026-12-12", privacy: "2026-12-12", sensitive: "2026-12-11.2", age14: "2026-12-11" };
export const REQUIRED_CONSENTS = ["terms", "privacy", "sensitive", "age14"];

const upsert = database.prepare(`INSERT INTO user_consents(user_id, kind, version, agreed, updated_at) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(user_id, kind) DO UPDATE SET version = excluded.version, agreed = excluded.agreed, updated_at = excluded.updated_at`);

/** 동의 상태: 종류별 {agreed, version, at, current}, 다시 받아야 할 필수 목록. */
export function consentState(userId) {
  const rows = database.prepare("SELECT kind, version, agreed, updated_at FROM user_consents WHERE user_id = ?").all(userId);
  const byKind = Object.fromEntries(rows.map((row) => [row.kind, row]));
  const items = Object.fromEntries(Object.entries(LEGAL_VERSIONS).map(([kind, version]) => {
    const row = byKind[kind];
    return [kind, { agreed: row?.agreed === 1, version: row?.version ?? null, at: row?.updated_at ?? null, current: version }];
  }));
  const missing = REQUIRED_CONSENTS.filter((kind) => !(items[kind].agreed && items[kind].version === LEGAL_VERSIONS[kind]));
  return { items, missing, versions: LEGAL_VERSIONS };
}

/** 입력 {kind: true|false}를 검사해 저장. 알 수 없는 종류나 필수 철회는 거부. */
export function saveConsents(userId, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "동의 항목이 필요합니다";
  const entries = Object.entries(input);
  for (const [kind, agreed] of entries) {
    if (!(kind in LEGAL_VERSIONS)) return `알 수 없는 동의 항목: ${kind}`;
    if (typeof agreed !== "boolean") return "동의 값은 true/false 입니다";
  }
  const at = nowIso();
  database.transaction(() => {
    for (const [kind, agreed] of entries) upsert.run(userId, kind, LEGAL_VERSIONS[kind], agreed ? 1 : 0, at);
  })();
  return null;
}

export function createLegalRouter() {
  const router = Router();
  router.use("/consents", auth);
  router.get("/consents", (request, response) => response.json({ ok: true, ...consentState(request.user.id) }));
  router.put("/consents", (request, response) => {
    const problem = saveConsents(request.user.id, request.body?.consents);
    if (problem) return invalid(response, problem);
    response.json({ ok: true, ...consentState(request.user.id) });
  });
  return router;
}
