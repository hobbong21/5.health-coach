// 회원 탈퇴 · 내 데이터 내려받기 · DB 백업 · 보존 기한 정리 (2026-12-11)
//
// 탈퇴: 사용자 표를 가리키는 모든 표를 외래 키 규칙대로 지운다(표가 늘어나도 따로 손대지 않아도 된다).
//   - ON DELETE CASCADE 표는 그 사용자 행을 지우고, SET NULL 표는 연결만 끊는다.
//   - 남이 함께 쓰는 대화의 내 메시지는 내용을 지우고 '탈퇴한 사용자'로 남긴다(대화 흐름 보존).
//   - 사용자 행은 식별 정보를 모두 지운 '탈퇴한 사용자'로 남는다(메시지 · 대화의 외래 키 때문).
//   - 결제 기록은 전자상거래법에 따라 5년 동안 retained_records에 따로 보관한 뒤 자동 삭제한다.
//   - 업로드 파일(검진 결과지 · 복약 사진 · 유전체 원본)은 폴더째 지운다.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { Router } from "express";
import bcrypt from "bcryptjs";
import { auth, clearCookie, fail, invalid, nowIso, rateLimit } from "../auth/core.mjs";
import { database, databasePath } from "../db/database.mjs";
import { backupDir, MIGRATIONS, schemaVersion, snapshot } from "../db/migrations.mjs";
import { graph } from "../graph/index.mjs";
import { filesDir } from "./records.mjs";
import { adminAllowed } from "./services.mjs";

export const DELETE_PHRASE = "탈퇴합니다";
const PAYMENT_YEARS = 5;
const keepDays = () => Math.max(1, Number(process.env.GPASS_BACKUP_KEEP_DAYS) || 14);

// 사용자 표를 가리키는 (표, 열, 삭제 규칙) 목록
function userReferences() {
  const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(({ name }) => name);
  const refs = [];
  for (const table of tables) {
    if (table === "users") continue;
    for (const fk of database.prepare(`PRAGMA foreign_key_list(${table})`).all()) {
      if (fk.table === "users") refs.push({ table, column: fk.from, onDelete: fk.on_delete });
    }
  }
  return refs;
}

function countFiles(dir) {
  if (!existsSync(dir)) return 0;
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    count += entry.isDirectory() ? countFiles(join(dir, entry.name)) : 1;
  }
  return count;
}

export function deleteAccount(userId) {
  const now = nowIso();
  const userDir = join(filesDir(), userId);
  const filesRemoved = countFiles(userDir);
  const result = database.transaction(() => {
    let rows = 0;
    // 1) 법정 보존: 결제 기록(대기 중이던 결제는 거래가 아니므로 제외)
    const payments = database.prepare("SELECT * FROM payments WHERE user_id = ? AND status <> 'pending'").all(userId);
    const keep = database.prepare(`INSERT INTO retained_records(id, kind, ref, data, basis, retained_at, retain_until)
      VALUES (?, 'payment', ?, ?, '전자상거래법 제6조(대금결제 · 재화 공급 기록 5년)', ?, ?)`);
    for (const payment of payments) {
      const until = new Date(payment.created_at);
      until.setFullYear(until.getFullYear() + PAYMENT_YEARS);
      keep.run(randomUUID(), payment.payment_id, JSON.stringify({
        paymentId: payment.payment_id, orderName: payment.order_name, amount: payment.amount,
        status: payment.status, itemType: payment.item_type, createdAt: payment.created_at,
      }), now, until.toISOString());
    }
    // 2) 남과 함께 쓰는 대화의 내 메시지: 내용 삭제
    rows += database.prepare("UPDATE messages SET body = '(탈퇴한 사용자의 메시지입니다)', deleted_at = COALESCE(deleted_at, ?) WHERE sender_id = ?")
      .run(now, userId).changes;
    // 3) 외래 키 규칙대로 지우기 · 끊기
    for (const { table, column, onDelete } of userReferences()) {
      if (onDelete === "CASCADE") rows += database.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(userId).changes;
      else if (onDelete === "SET NULL") rows += database.prepare(`UPDATE ${table} SET ${column} = NULL WHERE ${column} = ?`).run(userId).changes;
    }
    // 4) 아무도 남지 않은 대화(나만 있던 대화 · 나와의 채팅)는 통째로 지운다
    rows += database.prepare("DELETE FROM conversations WHERE NOT EXISTS (SELECT 1 FROM conversation_members m WHERE m.conversation_id = conversations.id)").run().changes;
    // 5) 사용자 행 익명화(로그인 불가)
    database.prepare(`UPDATE users SET email = ?, display_name = '탈퇴한 사용자', password_hash = '!', phone = NULL, phone_verified = 0,
      avatar = NULL, gender = NULL, birth = NULL, provider = 'deleted', provider_id = NULL, kakao_access_token = NULL,
      kakao_refresh_token = NULL, kakao_token_expires_at = NULL, last_login_at = NULL, status = 'deleted', deleted_at = ?, updated_at = ?
      WHERE id = ?`).run(`deleted-${userId}@deleted.invalid`, now, now, userId);
    database.prepare("INSERT INTO account_deletions(id, deleted_at, rows_removed, files_removed, retained) VALUES (?, ?, ?, ?, ?)")
      .run(randomUUID(), now, rows, filesRemoved, payments.length);
    return { rowsRemoved: rows, retained: payments.length };
  })();
  rmSync(userDir, { recursive: true, force: true });
  return { ...result, filesRemoved };
}

// 내 데이터 내려받기(개인정보 보호법 제35조 열람 · 제35조의2 전송 요구). 비밀 값은 뺀다.
const SECRET_TABLES = new Set(["sessions", "refresh_tokens", "device_pins"]);
const SECRET_COLUMN = /(hash|token|secret|pin)/iu;
export function exportAccount(userId) {
  const user = database.prepare("SELECT id, email, display_name, phone, gender, birth, provider, created_at FROM users WHERE id = ?").get(userId);
  const tables = {};
  const seen = new Set();
  for (const { table, column } of userReferences()) {
    if (SECRET_TABLES.has(table) || seen.has(`${table}.${column}`)) continue;
    seen.add(`${table}.${column}`);
    const rows = database.prepare(`SELECT * FROM ${table} WHERE ${column} = ?`).all(userId)
      .map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !SECRET_COLUMN.test(key))));
    if (!rows.length) continue;
    tables[Object.hasOwn(tables, table) ? `${table}.${column}` : table] = rows;
  }
  // 하위 표(검진 항목 · 유전체 항목은 user_id로 이미 포함, 검진 항목만 따로)
  const checkupItems = database.prepare("SELECT i.* FROM checkup_items i JOIN checkups c ON c.id = i.checkup_id WHERE c.user_id = ?").all(userId);
  if (checkupItems.length) tables.checkup_items = checkupItems;
  return { ok: true, exportedAt: nowIso(), format: "헬스케어커넥트 내 데이터 v1", user, tables,
    note: "업로드한 파일(결과지 · 사진 · 유전체 원본)은 목록만 들어 있습니다. 파일은 각 화면에서 받을 수 있습니다." };
}

// ---------- 백업 · 보존 기한 정리 ----------
const logJob = (job, ok, detail) => database.prepare("INSERT INTO maintenance_log(job, ran_at, ok, detail) VALUES (?, ?, ?, ?)")
  .run(job, nowIso(), ok ? 1 : 0, detail ?? null);

export function listBackups() {
  const dir = backupDir(databasePath);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => /^gpass-.*\.sqlite$/u.test(name)).map((name) => {
    const stat = statSync(join(dir, name));
    return { name, size: stat.size, createdAt: stat.mtime.toISOString() };
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function backupNow(label = "daily") {
  const file = snapshot(database, databasePath, label);
  logJob("backup", true, file);
  return file;
}

export function runMaintenance(now = new Date()) {
  const done = {};
  // 1) 하루 한 번 백업(오늘 성공한 백업이 없을 때만)
  if (process.env.GPASS_BACKUP_DAILY !== "off") {
    const today = now.toISOString().slice(0, 10);
    const had = database.prepare("SELECT 1 FROM maintenance_log WHERE job = 'backup' AND ok = 1 AND substr(ran_at, 1, 10) = ?").get(today);
    if (!had) {
      try { done.backup = backupNow("daily"); } catch (error) { logJob("backup", false, error.message); }
    }
  }
  // 2) 보관 기간이 지난 백업 삭제(탈퇴한 사람의 기록도 이 기간 뒤에는 백업에서도 사라진다)
  const cutoff = now.getTime() - keepDays() * 86_400_000;
  let pruned = 0;
  for (const backup of listBackups()) {
    if (Date.parse(backup.createdAt) < cutoff) { rmSync(join(backupDir(databasePath), backup.name), { force: true }); pruned += 1; }
  }
  done.backupsPruned = pruned;
  // 3) 법정 보존 기간이 끝난 기록 삭제
  done.retainedPurged = database.prepare("DELETE FROM retained_records WHERE retain_until <= ?").run(now.toISOString()).changes;
  if (pruned || done.retainedPurged) logJob("retention", true, JSON.stringify({ backupsPruned: pruned, retainedPurged: done.retainedPurged }));
  return done;
}

export function startMaintenance() {
  const tick = () => {
    try { runMaintenance(); } catch (error) { process.stderr.write(`[DB 관리] 실패: ${error.message}\n`); }
  };
  const first = setTimeout(tick, 5_000);
  const timer = setInterval(tick, 60 * 60_000);
  first.unref?.();
  timer.unref?.();
  return () => { clearTimeout(first); clearInterval(timer); };
}

// 탈퇴 요청 처리(POST /account/delete, 예전 경로 DELETE /users/me 공용)
export async function deleteAccountRequest(request, response, io) {
  const { confirm, password } = request.body ?? {};
  if (confirm !== DELETE_PHRASE) return invalid(response, `확인 문구 '${DELETE_PHRASE}'를 정확히 입력해 주세요.`);
  const user = database.prepare("SELECT id, provider, password_hash FROM users WHERE id = ?").get(request.user.id);
  if (!user) return fail(response, 404, "not_found", "계정 없음");
  if ((user.provider ?? "local") === "local") {
    if (typeof password !== "string" || !await bcrypt.compare(password, user.password_hash)) {
      return fail(response, 403, "wrong_password", "비밀번호가 맞지 않습니다.");
    }
  }
  const result = deleteAccount(user.id);
  try { await graph.syncUser(user.id); } catch { /* 그래프 저장소가 없어도 탈퇴는 끝난다 */ }
  const sockets = await io?.in(`user:${user.id}`).fetchSockets() ?? [];
  sockets.forEach((socket) => socket.disconnect(true));
  clearCookie(response, request.secure);
  return response.json({ ok: true, ...result, message: "탈퇴가 끝났습니다. 법령에 따라 보관하는 결제 기록은 기간이 끝나면 자동으로 지워집니다." });
}

export function createAccountRouter({ io } = {}) {
  const router = Router();
  const limit = rateLimit({ max: 5, windowMs: 15 * 60_000, key: (request) => `account-delete:${request.user?.id ?? request.ip}` });

  router.get("/account/export", auth, (request, response) => {
    response.set("Cache-Control", "no-store");
    response.set("Content-Disposition", `attachment; filename="healthcare-connect-my-data-${nowIso().slice(0, 10)}.json"`);
    response.json(exportAccount(request.user.id));
  });

  // 탈퇴: 확인 문구 + (일반 가입은) 비밀번호
  router.post("/account/delete", auth, limit, (request, response, next) => deleteAccountRequest(request, response, io).catch(next));

  // ----- 운영: DB 상태 · 즉시 백업(x-admin-key) -----
  const admin = (request, response, next) => adminAllowed(request.get("x-admin-key")) ? next() : fail(response, 401, "unauthorized", "관리자 인증 실패");
  router.get("/admin/db/status", admin, (_request, response) => {
    const applied = database.prepare("SELECT id, name, applied_at AS appliedAt FROM schema_migrations ORDER BY id").all();
    const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
      .map(({ name }) => ({ name, rows: database.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n }));
    response.json({
      ok: true, schemaVersion: schemaVersion(database), latest: MIGRATIONS.at(-1).id, migrations: applied, tables,
      backups: listBackups(), keepDays: keepDays(),
      retained: database.prepare("SELECT kind, COUNT(*) AS n, MIN(retain_until) AS nextPurge FROM retained_records GROUP BY kind").all(),
      deletions: database.prepare("SELECT COUNT(*) AS n FROM account_deletions").get().n,
      lastJobs: database.prepare("SELECT job, ran_at AS ranAt, ok, detail FROM maintenance_log ORDER BY id DESC LIMIT 10").all(),
    });
  });
  router.post("/admin/db/backup", admin, (_request, response) => {
    const file = backupNow("manual");
    response.json({ ok: true, file: file.split(/[\\/]/u).at(-1) });
  });
  return router;
}
