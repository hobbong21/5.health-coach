// 운영 DB 이전 시험: 운영본 마이그레이션 SQL로 만든 원본 DB에 표본 데이터를 넣고,
// 이전 스크립트로 옮긴 DB 위에 Gpass 서버를 띄워 기존 계정·토큰·데이터가 그대로 쓰이는지 본다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import Database from "better-sqlite3";
import jwt from "jsonwebtoken";
import { request, useTestServer } from "./harness.mjs";

const backendRoot = fileURLToPath(new URL("..", import.meta.url));
const ACCESS = "a".repeat(40);
const REFRESH = "r".repeat(40);
const sha = (value) => createHash("sha256").update(value).digest("hex");
// Prisma가 쓴 값(밀리초 정수)과 SQL 기본값(문자열)이 섞여 있는 상황을 그대로 만든다.
const t = (iso) => Date.parse(iso);
let sourcePath;
let sourceStat;
let refreshToken;
let migrateOutput;

function buildSource(path) {
  const db = new Database(path);
  db.exec(readFileSync(new URL("./fixtures/connect-pass-schema.sql", import.meta.url), "utf8"));
  const hash = bcrypt.hashSync("legacy-pass-1", 4);
  const user = db.prepare(`INSERT INTO users(id, email, phone, phone_verified, password_hash, status, name, gender, birth, provider, created_at, updated_at, last_login_at)
    VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`);
  user.run("cuser1", "legacy@example.test", "+821011112222", 1, hash, "기존 회원", "male", "900101", "local", t("2026-06-01T00:00:00Z"), t("2026-06-02T00:00:00Z"), null);
  user.run("cuser2", "kakao_99@kakao.local", null, 0, null, "카카오 회원", null, null, "kakao", "2026-06-03 10:00:00", t("2026-06-03T10:00:00Z"), null);
  db.prepare("UPDATE users SET provider_id = '99' WHERE id = 'cuser2'").run();
  user.run("cuser3", "third@example.test", "+821033334444", 1, hash, "셋째", null, null, "local", t("2026-06-04T00:00:00Z"), t("2026-06-04T00:00:00Z"), null);

  refreshToken = jwt.sign({ sub: "cuser1", email: "legacy@example.test", deviceId: "phone-1", jti: "legacy-jti" }, REFRESH, { algorithm: "HS256", expiresIn: "14d" });
  db.prepare("INSERT INTO refresh_tokens(id, user_id, token_hash, device_id, expires_at, created_at) VALUES ('rt1', 'cuser1', ?, 'phone-1', ?, ?)")
    .run(sha(refreshToken), Date.now() + 10 * 86_400_000, Date.now());
  db.prepare("INSERT INTO device_pins(id, user_id, device_id, pin_hash, created_at, updated_at) VALUES ('pin1', 'cuser1', 'phone-1', ?, ?, ?)")
    .run(bcrypt.hashSync("482913", 4), Date.now(), Date.now());
  db.prepare("INSERT INTO relations(id, from_user_id, to_user_id, kind, subtype, status, created_at, confirmed_at) VALUES (?, ?, ?, 'family', 'siblings', 'confirmed', ?, ?)")
    .run("rel1", "cuser1", "cuser3", t("2026-06-05T00:00:00Z"), t("2026-06-05T01:00:00Z"));
  db.prepare("INSERT INTO relations(id, from_user_id, to_user_id, kind, subtype, status, created_at, confirmed_at) VALUES (?, ?, ?, 'family', 'siblings', 'confirmed', ?, ?)")
    .run("rel2", "cuser3", "cuser1", t("2026-06-05T00:00:00Z"), t("2026-06-05T01:00:00Z"));
  db.prepare("INSERT INTO contact_links(id, owner_user_id, target_user_id, hashed_phone, display_name, created_at) VALUES ('cl1', 'cuser1', 'cuser3', ?, '셋째', ?)")
    .run(sha("+821033334444"), Date.now());
  db.prepare("INSERT INTO posts(id, author_id, content, audience, like_count, comment_count, created_at, updated_at) VALUES ('p1', 'cuser1', '이전 전 게시글', 'friends', 1, 1, ?, ?)")
    .run(t("2026-06-06T00:00:00Z"), t("2026-06-06T00:00:00Z"));
  db.prepare("INSERT INTO post_likes(id, post_id, user_id, created_at) VALUES ('pl1', 'p1', 'cuser3', ?)").run(Date.now());
  db.prepare("INSERT INTO post_comments(id, post_id, user_id, content, created_at) VALUES ('pc1', 'p1', 'cuser3', '댓글', ?)").run(Date.now());
  db.prepare("INSERT INTO conversations(id, user_a_id, user_b_id, last_message, last_at, created_at) VALUES ('cv1', 'cuser1', 'cuser3', '두 번째', ?, ?)")
    .run(t("2026-06-07T00:02:00Z"), t("2026-06-07T00:00:00Z"));
  db.prepare("INSERT INTO messages(id, conversation_id, sender_id, text, created_at) VALUES ('m1', 'cv1', 'cuser3', '첫 번째', ?)").run(t("2026-06-07T00:01:00Z"));
  db.prepare("INSERT INTO messages(id, conversation_id, sender_id, text, created_at) VALUES ('m2', 'cv1', 'cuser3', '두 번째', ?)").run(t("2026-06-07T00:02:00Z"));
  db.prepare("INSERT INTO message_reads(id, message_id, user_id, read_at) VALUES ('mr1', 'm1', 'cuser1', ?)").run(Date.now());
  db.prepare("INSERT INTO user_graphs(id, user_id, kind, data, created_at, updated_at) VALUES ('g1', 'cuser1', 'company', '{\"nodes\":[]}', ?, ?)").run(Date.now(), Date.now());
  db.prepare("INSERT INTO certificates(id, owner_id, kind, title, issued_at, did, vc_jwt) VALUES ('cert1', 'cuser1', 'family', '가족증', ?, 'did:key:zLegacy', 'legacy.jwt.value')").run(Date.now());
  db.prepare("INSERT INTO certificate_members(id, cert_id, name, relation, confirmed, target_user_id) VALUES ('cm1', 'cert1', '셋째', '형제', 1, 'cuser3')").run();
  db.prepare("INSERT INTO certificate_members(id, cert_id, name, relation, confirmed, target_user_id) VALUES ('cm2', 'cert1', '할머니', '할머니', 0, NULL)").run();
  db.prepare("INSERT INTO payments(id, user_id, payment_id, item_type, order_name, amount, status, created_at, updated_at) VALUES ('pay1', 'cuser1', 'payment_x', 'test_charge', '결제 테스트 (1,000원)', 1000, 'paid', ?, ?)").run(Date.now(), Date.now());
  db.prepare("INSERT INTO health_info(id, user_id, blood, allergy, created_at, updated_at) VALUES ('h1', 'cuser1', 'A+', '없음', ?, ?)").run(Date.now(), Date.now());
  db.prepare("INSERT INTO notices(id, title, body, active, created_at) VALUES ('n1', '안내', '이전 전 공지', 1, ?)").run(Date.now());
  db.close();
}

const runMigration = (targetPath, extra = []) => spawnSync(process.execPath, ["scripts/migrate-connect-pass.mjs", "--source", sourcePath, ...extra], {
  cwd: backendRoot, encoding: "utf8", env: { ...process.env, GPASS_DB_PATH: targetPath, NODE_ENV: "test", JWT_ACCESS_SECRET: ACCESS, JWT_REFRESH_SECRET: REFRESH },
});

useTestServer({
  env: { JWT_ACCESS_SECRET: ACCESS, JWT_REFRESH_SECRET: REFRESH },
  beforeStart: (targetPath, directory) => {
    sourcePath = join(directory, "connect-pass.db");
    buildSource(sourcePath);
    sourceStat = statSync(sourcePath);
    const dry = runMigration(targetPath, ["--dry-run"]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /시험 실행/u);
    const result = runMigration(targetPath);
    assert.equal(result.status, 0, result.stderr);
    migrateOutput = result.stdout;
    // 두 번 실행해도 다시 쓰지 않는다.
    const again = runMigration(targetPath);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /이미 이전된/u);
  },
});

test("이전: 원본은 그대로, 건수 보고", () => {
  assert.equal(statSync(sourcePath).mtimeMs, sourceStat.mtimeMs, "원본 파일은 바뀌지 않는다");
  assert.match(migrateOutput, /"users": 3/u);
  assert.match(migrateOutput, /"messages": 2/u);
  assert.match(migrateOutput, /"certificate_members": 2/u);
});

test("이전: 기존 비밀번호·간편번호·refresh 토큰으로 로그인이 이어진다", async () => {
  const login = await request("/api/auth/login/password", { method: "POST", body: { email: "legacy@example.test", password: "legacy-pass-1" } });
  assert.equal(login.response.status, 200, JSON.stringify(login.payload));
  assert.equal(login.payload.user.name, "기존 회원");
  assert.equal(login.payload.user.gender, "male");
  assert.equal(login.payload.user.createdAt, "2026-06-01T00:00:00.000Z");
  const byPhone = await request("/api/auth/login/password", { method: "POST", body: { email: "010-1111-2222", password: "legacy-pass-1" } });
  assert.equal(byPhone.response.status, 200);
  const pin = await request("/api/auth/login/pin", { method: "POST", body: { deviceId: "phone-1", pin: "482913" } });
  assert.equal(pin.response.status, 200);
  const refreshed = await request("/api/auth/refresh", { method: "POST", body: { refreshToken, deviceId: "phone-1" } });
  assert.equal(refreshed.response.status, 200, JSON.stringify(refreshed.payload));
  // 소셜 계정은 비밀번호로 로그인할 수 없다.
  const social = await request("/api/auth/login/password", { method: "POST", body: { email: "kakao_99@kakao.local", password: "anything-1" } });
  assert.equal(social.response.status, 401);
});

test("이전: 관계·게시글·대화·증명서·결제·건강·공지가 옮겨진다", async () => {
  const { payload: tokens } = await request("/api/auth/login/password", { method: "POST", body: { email: "legacy@example.test", password: "legacy-pass-1" } });
  const token = tokens.accessToken;
  const relations = await request("/api/relations/me", { token });
  assert.ok(JSON.stringify(relations.payload).includes("cuser3"));
  const feed = await request("/api/posts/feed", { token });
  assert.ok(JSON.stringify(feed.payload).includes("이전 전 게시글"));
  const conversations = await request("/api/chat/conversations", { token });
  assert.ok(JSON.stringify(conversations.payload).includes("cv1"), JSON.stringify(conversations.payload));
  const messages = await request("/api/chat/conversations/cv1/messages", { token });
  assert.ok(JSON.stringify(messages.payload).includes("두 번째"));
  const certs = await request("/api/certs", { token });
  assert.equal(certs.payload[0].did, "did:key:zLegacy");
  assert.equal(certs.payload[0].members.find((member) => member.name === "셋째").targetUserId, "cuser3");
  assert.equal(certs.payload[0].members.find((member) => member.name === "할머니").registered, false);
  assert.equal((await request("/api/payments", { token })).payload[0].status, "paid");
  assert.equal((await request("/api/health", { token })).payload.health.blood, "A+");
  assert.equal((await request("/api/graphs/company", { token })).payload.data.nodes.length, 0);
  assert.ok((await request("/api/notices")).payload.notices.some((notice) => notice.body === "이전 전 공지"));
  const contacts = await request("/api/contacts", { token });
  assert.equal(contacts.payload[0].relationConfirmed, true);
  const kin = await request("/api/graph/kinship?to=cuser3", { token });
  assert.equal(kin.payload.degree, 2, "형제는 2촌");
});
