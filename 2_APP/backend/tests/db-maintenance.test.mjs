// 번호 붙은 마이그레이션, 탈퇴 시 결제 기록 법정 보존, 백업 · 보존 기한 정리(DB 직접 검사)
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "gpass-db-"));
process.env.GPASS_DB_PATH = join(dir, "db.sqlite");
process.env.GPASS_FILES_DIR = join(dir, "files");
process.env.GPASS_BACKUP_DIR = join(dir, "backups");
process.env.GPASS_BACKUP_KEEP_DAYS = "14";
const { database } = await import("../src/db/database.mjs");
const { MIGRATIONS, runMigrations, schemaVersion } = await import("../src/db/migrations.mjs");
const { deleteAccount, runMaintenance, listBackups } = await import("../src/pass/account.mjs");
after(() => { database.close(); rmSync(dir, { recursive: true, force: true }); });

const now = () => new Date().toISOString();
function addUser(name) {
  const id = randomUUID();
  database.prepare("INSERT INTO users(id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, 'x', ?)").run(id, `${id}@t.test`, name, now());
  return id;
}

test("migrations: a fresh DB gets every numbered migration once; running again changes nothing", () => {
  assert.equal(schemaVersion(database), MIGRATIONS.at(-1).id);
  const again = runMigrations(database, { databasePath: process.env.GPASS_DB_PATH, existing: true });
  assert.deepEqual(again.applied, []);
  assert.equal(again.backup, null);
  for (const table of ["genome_reports", "genome_variants", "genome_files", "genome_shares", "retained_records", "account_deletions", "maintenance_log"]) {
    assert.ok(database.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(table), table);
  }
});

test("delete: paid payments are kept 5 years apart from the user; pending ones and personal rows go; files are removed", () => {
  const me = addUser("탈퇴자");
  const other = addUser("상대");
  const paidAt = "2026-01-05T00:00:00.000Z";
  database.prepare(`INSERT INTO payments(id, user_id, payment_id, item_type, order_name, amount, status, created_at, updated_at)
    VALUES (?, ?, 'pay-paid', 'guardian', '안심 케어 1개월', 5500, 'paid', ?, ?)`).run(randomUUID(), me, paidAt, paidAt);
  database.prepare(`INSERT INTO payments(id, user_id, payment_id, item_type, order_name, amount, status, created_at, updated_at)
    VALUES (?, ?, 'pay-pending', 'guardian', '안심 케어', 5500, 'pending', ?, ?)`).run(randomUUID(), me, now(), now());
  database.prepare("INSERT INTO health_info(id, user_id, blood, created_at, updated_at) VALUES (?, ?, 'O+', ?, ?)").run(randomUUID(), me, now(), now());
  const conv = randomUUID();
  database.prepare("INSERT INTO conversations(id, kind, created_by, created_at) VALUES (?, 'direct', ?, ?)").run(conv, me, now());
  for (const user of [me, other]) database.prepare("INSERT INTO conversation_members(conversation_id, user_id, joined_at) VALUES (?, ?, ?)").run(conv, user, now());
  database.prepare("INSERT INTO messages(id, conversation_id, sender_id, body, created_at) VALUES (?, ?, ?, '내 비밀 이야기', ?)").run(randomUUID(), conv, me, now());
  mkdirSync(join(process.env.GPASS_FILES_DIR, me), { recursive: true });
  writeFileSync(join(process.env.GPASS_FILES_DIR, me, "a"), "x");

  const result = deleteAccount(me);
  assert.equal(result.retained, 1);
  assert.equal(result.filesRemoved, 1);
  assert.equal(existsSync(join(process.env.GPASS_FILES_DIR, me)), false);
  const kept = database.prepare("SELECT * FROM retained_records WHERE ref = 'pay-paid'").get();
  assert.equal(kept.retain_until.slice(0, 10), "2031-01-05");
  assert.equal(JSON.parse(kept.data).amount, 5500);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM payments WHERE user_id = ?").get(me).n, 0);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM health_info WHERE user_id = ?").get(me).n, 0);
  const user = database.prepare("SELECT * FROM users WHERE id = ?").get(me);
  assert.equal(user.status, "deleted");
  assert.equal(user.display_name, "탈퇴한 사용자");
  assert.equal(user.phone, null);
  assert.match(user.email, /@deleted\.invalid$/u);
  // 상대와의 대화는 남고, 내 메시지는 내용이 지워진다
  const message = database.prepare("SELECT body, deleted_at FROM messages WHERE conversation_id = ?").get(conv);
  assert.equal(message.body, "(탈퇴한 사용자의 메시지입니다)");
  assert.ok(message.deleted_at);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM account_deletions").get().n, 1);
});

test("maintenance: one backup per day, old backups pruned after the keep period, expired retained records purged", () => {
  const first = runMaintenance(new Date());
  assert.ok(first.backup && existsSync(first.backup));
  assert.equal(runMaintenance(new Date()).backup, undefined, "같은 날 두 번 만들지 않는다");
  const old = join(process.env.GPASS_BACKUP_DIR, "gpass-daily-old.sqlite");
  writeFileSync(old, "x");
  const longAgo = new Date(Date.now() - 20 * 86_400_000);
  utimesSync(old, longAgo, longAgo);
  database.prepare(`INSERT INTO retained_records(id, kind, ref, data, basis, retained_at, retain_until) VALUES (?, 'payment', 'old', '{}', 'x', ?, ?)`)
    .run(randomUUID(), now(), "2020-01-01T00:00:00.000Z");
  const done = runMaintenance(new Date());
  assert.equal(done.backupsPruned, 1);
  assert.equal(done.retainedPurged, 1);
  assert.equal(readdirSync(process.env.GPASS_BACKUP_DIR).includes("gpass-daily-old.sqlite"), false);
  assert.ok(listBackups().length >= 1);
});
