// 더미 데이터 시드(scripts/seed-demo.mjs): 임시 DB에서 50명·증명서 3장, 다시 실행해도 같은 결과, --reset, 운영 거부.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const directory = await mkdtemp(join(tmpdir(), "gpass-seed-"));
const databasePath = join(directory, "seed.sqlite");
const script = fileURLToPath(new URL("../scripts/seed-demo.mjs", import.meta.url));
const run = (...args) => execFileSync(process.execPath, [script, ...args], {
  env: { ...process.env, GPASS_DB_PATH: databasePath, NODE_ENV: "test" }, encoding: "utf8",
});
const count = (sql) => { const db = new Database(databasePath, { readonly: true }); try { return db.prepare(sql).get().n; } finally { db.close(); } };
after(() => rm(directory, { recursive: true, force: true }));

test("시드: 더미 50명·그룹 4개·증명서 3장, 다시 실행해도 같음, --reset으로 지움", () => {
  run();
  run();
  assert.equal(count("SELECT COUNT(*) AS n FROM users WHERE email LIKE 'dummy-%'"), 50);
  assert.equal(count("SELECT COUNT(*) AS n FROM groups"), 4);
  assert.equal(count("SELECT COUNT(*) AS n FROM certificates"), 3);
  assert.equal(count("SELECT COUNT(*) AS n FROM relations WHERE status = 'pending'"), 4, "수락 대기: 보낸 2 + 받은 2");
  run("--reset");
  assert.equal(count("SELECT COUNT(*) AS n FROM users WHERE email LIKE 'dummy-%'"), 0);
  assert.equal(count("SELECT COUNT(*) AS n FROM relations"), 0);
  assert.equal(count("SELECT COUNT(*) AS n FROM certificates"), 0);
});

test("시드: --email --count --all-confirmed는 그 계정 더미만 만들고 지우며, 모든 관계를 수락 상태로", () => {
  run();
  const db = new Database(databasePath);
  db.prepare("INSERT INTO users(id, email, display_name, password_hash, created_at, phone, phone_verified) VALUES (?, ?, ?, 'x', ?, ?, 1)")
    .run("11111111-2222-3333-4444-555555555555", "me@example.test", "송기영", new Date().toISOString(), "+821012345678");
  db.close();
  run("--email", "me@example.test", "--count", "30", "--all-confirmed");
  run("--email", "me@example.test", "--count", "30", "--all-confirmed");
  const me = "11111111-2222-3333-4444-555555555555";
  assert.equal(count("SELECT COUNT(*) AS n FROM users WHERE email LIKE 'dummy-u11111111-%'"), 30);
  assert.equal(count(`SELECT COUNT(*) AS n FROM relations WHERE (from_user_id = '${me}' OR to_user_id = '${me}') AND status = 'pending'`), 0, "수락 대기 없음");
  assert.equal(count(`SELECT COUNT(DISTINCT to_user_id) AS n FROM relations WHERE from_user_id = '${me}' AND status = 'confirmed'`), 25, "친구의 친구 5명을 뺀 25명이 직접 관계");
  assert.equal(count(`SELECT COUNT(*) AS n FROM certificates WHERE user_id = '${me}'`), 3);
  assert.equal(count("SELECT COUNT(*) AS n FROM users WHERE email GLOB 'dummy-[0-9]*@gpass.test'"), 50, "데모 계정 더미는 그대로");
  run("--email", "me@example.test", "--reset");
  assert.equal(count("SELECT COUNT(*) AS n FROM users WHERE email LIKE 'dummy-u11111111-%'"), 0);
  assert.equal(count("SELECT COUNT(*) AS n FROM users WHERE email GLOB 'dummy-[0-9]*@gpass.test'"), 50, "다른 계정을 지워도 데모 더미는 그대로");
});

test("시드: 운영 환경에서는 실행하지 않음", () => {
  const result = spawnSync(process.execPath, [script], {
    env: { ...process.env, GPASS_DB_PATH: join(directory, "prod.sqlite"), NODE_ENV: "production" }, encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /운영 환경/u);
});
