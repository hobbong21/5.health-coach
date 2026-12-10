// g-pass.site 운영 DB(Connect-pass Prisma SQLite) → Gpass DB 이전.
//
//   node scripts/migrate-connect-pass.mjs --source /path/to/dev.db [--dry-run]
//   (대상은 GPASS_DB_PATH, 기본 backend/data/gpass.sqlite)
//
// 원칙
// - 원본은 읽기 전용으로만 연다. 원본 파일은 바뀌지 않는다(롤백하면 원래 서비스가 그대로 쓴다).
// - 전부 한 트랜잭션: 중간에 실패하면 대상에는 아무것도 남지 않는다.
// - 한 번만: 이미 이전한 대상, 또는 사용자가 있는 대상에는 쓰지 않는다.
// - 비밀번호(bcrypt)·간편번호·refresh 토큰(sha256)은 해시 그대로 옮긴다. 같은 JWT 비밀을 쓰면 기존 로그인이 이어진다.
// - 인증번호(auth_codes)는 수명이 몇 분이라 옮기지 않는다.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import bcrypt from "bcryptjs";
import Database from "better-sqlite3";

const { values: args } = parseArgs({ options: { source: { type: "string" }, "dry-run": { type: "boolean", default: false } } });
if (!args.source || !existsSync(args.source)) {
  process.stderr.write("사용법: node scripts/migrate-connect-pass.mjs --source <Connect-pass SQLite 파일> [--dry-run]\n");
  process.exit(2);
}

const source = new Database(args.source, { readonly: true, fileMustExist: true });
// 대상 스키마는 Gpass 서버와 같은 코드로 만든다.
const { database: target, databasePath } = await import("../src/db/database.mjs");
const { createSelfConversation } = await import("../src/messenger/messenger.mjs");

target.exec(`CREATE TABLE IF NOT EXISTS data_migrations (
  name TEXT PRIMARY KEY, source TEXT NOT NULL, counts TEXT NOT NULL, migrated_at TEXT NOT NULL)`);
if (target.prepare("SELECT 1 FROM data_migrations WHERE name = 'connect-pass'").get()) {
  process.stdout.write(`[이전] 이미 이전된 DB입니다 — 건너뜁니다 (${databasePath})\n`);
  process.exit(0);
}
if (target.prepare("SELECT COUNT(*) AS count FROM users").get().count > 0) {
  process.stderr.write(`[이전] 대상 DB에 이미 사용자가 있어 중단합니다 (${databasePath})\n`);
  process.exit(1);
}

// Prisma SQLite의 DateTime은 밀리초 정수(Prisma가 쓴 값) 또는 'YYYY-MM-DD HH:MM:SS'(SQL 기본값) 문자열이다.
function iso(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" || typeof value === "bigint" || /^\d+$/u.test(String(value))) return new Date(Number(value)).toISOString();
  const text = String(value);
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/u.test(text) ? text.replace(" ", "T") : `${text.replace(" ", "T")}Z`);
  if (Number.isNaN(date.getTime())) throw new Error(`날짜 형식을 읽을 수 없습니다: ${text}`);
  return date.toISOString();
}
const bool = (value) => (value === true || value === 1 || value === "1" || value === "true" ? 1 : 0);
const has = (table) => Boolean(source.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
const rows = (table) => (has(table) ? source.prepare(`SELECT * FROM "${table}"`).all() : []);
const columns = (table) => new Set(has(table) ? source.prepare(`PRAGMA table_info("${table}")`).all().map(({ name }) => name) : []);

// 비밀번호 없이 가입한 소셜 계정: 누구도 모르는 값의 해시를 넣어 비밀번호 로그인이 되지 않게 한다.
const unusableHash = bcrypt.hashSync(randomBytes(32).toString("hex"), 10);
const counts = {};
const count = (name, n = 1) => { counts[name] = (counts[name] ?? 0) + n; };

const migrate = target.transaction(() => {
  const now = new Date().toISOString();
  const userColumns = columns("users");
  const users = rows("users");
  const userIds = new Set(users.map((user) => user.id));
  const insertUser = target.prepare(`INSERT INTO users(id, email, display_name, password_hash, created_at, phone, phone_verified, avatar, status,
    password_failed_tries, password_locked_until, last_login_at, gender, birth, provider, provider_id,
    kakao_access_token, kakao_refresh_token, kakao_token_expires_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const user of users) {
    const email = String(user.email).trim().toLowerCase();
    const name = (user.name?.trim() || email.split("@")[0] || "사용자").slice(0, 32);
    insertUser.run(user.id, email, name, user.password_hash || unusableHash, iso(user.created_at) ?? now,
      user.phone || null, bool(user.phone_verified), user.avatar ?? null, user.status || "active",
      userColumns.has("password_failed_tries") ? user.password_failed_tries ?? 0 : 0, iso(user.password_locked_until), iso(user.last_login_at),
      user.gender ?? null, user.birth ?? null, user.provider || "local", user.provider_id ?? null,
      user.kakao_access_token ?? null, user.kakao_refresh_token ?? null, iso(user.kakao_token_expires_at), iso(user.updated_at));
    createSelfConversation({ id: user.id });
    count("users");
  }

  const insertRefresh = target.prepare(`INSERT INTO refresh_tokens(id, user_id, token_hash, device_id, expires_at, revoked_at, last_used_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const token of rows("refresh_tokens")) {
    if (!userIds.has(token.user_id)) continue;
    insertRefresh.run(token.id, token.user_id, token.token_hash, token.device_id ?? null, iso(token.expires_at), iso(token.revoked_at), iso(token.last_used_at), iso(token.created_at) ?? now);
    count("refresh_tokens");
  }

  const insertPin = target.prepare(`INSERT INTO device_pins(id, user_id, device_id, pin_hash, failed_tries, locked_until, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const pin of rows("device_pins")) {
    if (!userIds.has(pin.user_id)) continue;
    insertPin.run(pin.id, pin.user_id, pin.device_id, pin.pin_hash, pin.failed_tries ?? 0, iso(pin.locked_until), iso(pin.created_at) ?? now, iso(pin.updated_at) ?? now);
    count("device_pins");
  }

  const insertContact = target.prepare(`INSERT INTO contact_links(id, owner_user_id, target_user_id, hashed_phone, display_name, invited_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const link of rows("contact_links")) {
    if (!userIds.has(link.owner_user_id)) continue;
    insertContact.run(link.id, link.owner_user_id, userIds.has(link.target_user_id) ? link.target_user_id : null, link.hashed_phone,
      link.display_name ?? null, iso(link.invited_at), iso(link.created_at) ?? now);
    count("contact_links");
  }

  const insertRelation = target.prepare(`INSERT INTO relations(id, from_user_id, to_user_id, kind, subtype, meta, status, birth_order, created_at, confirmed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const relation of rows("relations")) {
    if (!userIds.has(relation.from_user_id) || !userIds.has(relation.to_user_id)) continue;
    insertRelation.run(relation.id, relation.from_user_id, relation.to_user_id, relation.kind, relation.subtype ?? null, relation.meta ?? null,
      relation.status || "pending", relation.birth_order ?? null, iso(relation.created_at) ?? now, iso(relation.confirmed_at));
    count("relations");
  }

  const insertPost = target.prepare(`INSERT INTO posts(id, author_id, content, image_url, audience, like_count, comment_count, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const postIds = new Set();
  for (const post of rows("posts")) {
    if (!userIds.has(post.author_id)) continue;
    const createdAt = iso(post.created_at) ?? now;
    insertPost.run(post.id, post.author_id, post.content, post.image_url ?? null, post.audience || "friends", post.like_count ?? 0,
      post.comment_count ?? 0, createdAt, iso(post.updated_at) ?? createdAt, iso(post.deleted_at));
    postIds.add(post.id);
    count("posts");
  }
  const insertLike = target.prepare("INSERT OR IGNORE INTO post_likes(post_id, user_id, created_at) VALUES (?, ?, ?)");
  for (const like of rows("post_likes")) {
    if (!postIds.has(like.post_id) || !userIds.has(like.user_id)) continue;
    insertLike.run(like.post_id, like.user_id, iso(like.created_at) ?? now);
    count("post_likes");
  }
  const insertComment = target.prepare("INSERT INTO post_comments(id, post_id, user_id, content, created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)");
  for (const comment of rows("post_comments")) {
    if (!postIds.has(comment.post_id) || !userIds.has(comment.user_id)) continue;
    insertComment.run(comment.id, comment.post_id, comment.user_id, comment.content, iso(comment.created_at) ?? now, iso(comment.deleted_at));
    count("post_comments");
  }

  // 1:1 대화(user_a, user_b) → Gpass 대화(direct) + 구성원 2명. 읽음 기록은 사람마다 "마지막으로 읽은 메시지"로 줄인다.
  const insertConversation = target.prepare("INSERT INTO conversations(id, kind, title, created_by, created_at) VALUES (?, 'direct', NULL, ?, ?)");
  const insertMember = target.prepare("INSERT INTO conversation_members(conversation_id, user_id, joined_at, last_read_message_id) VALUES (?, ?, ?, ?)");
  const insertMessage = target.prepare("INSERT INTO messages(id, conversation_id, sender_id, body, created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)");
  const messages = rows("messages").sort((a, b) => (iso(a.created_at) ?? "").localeCompare(iso(b.created_at) ?? ""));
  const reads = rows("message_reads");
  for (const conversation of rows("conversations")) {
    if (!userIds.has(conversation.user_a_id) || !userIds.has(conversation.user_b_id) || conversation.user_a_id === conversation.user_b_id) continue;
    const createdAt = iso(conversation.created_at) ?? now;
    insertConversation.run(conversation.id, conversation.user_a_id, createdAt);
    const own = messages.filter((message) => message.conversation_id === conversation.id && userIds.has(message.sender_id));
    const migrated = [];
    for (const message of own) {
      const body = String(message.text ?? "").slice(0, 4000);
      if (!body) continue;
      insertMessage.run(message.id, conversation.id, message.sender_id, body, iso(message.created_at) ?? createdAt, iso(message.deleted_at));
      migrated.push(message);
      count("messages");
    }
    for (const userId of [conversation.user_a_id, conversation.user_b_id]) {
      const readIds = new Set(reads.filter((read) => read.user_id === userId).map((read) => read.message_id));
      // 내가 보낸 메시지도 읽은 것으로 본다.
      const lastRead = migrated.filter((message) => message.sender_id === userId || readIds.has(message.id)).at(-1);
      insertMember.run(conversation.id, userId, createdAt, lastRead?.id ?? null);
    }
    count("conversations");
  }

  const insertGraph = target.prepare("INSERT INTO user_graphs(user_id, kind, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
  for (const graph of rows("user_graphs")) {
    if (!userIds.has(graph.user_id) || !["family", "group", "class", "company"].includes(graph.kind)) continue;
    const createdAt = iso(graph.created_at) ?? now;
    insertGraph.run(graph.user_id, graph.kind, graph.data, createdAt, iso(graph.updated_at) ?? createdAt);
    count("user_graphs");
  }

  // 증명서 구성원 표 → 증명서의 members(JSON). confirmed·연결 대상은 원본 값을 그대로 보존한다.
  const certificateMembers = rows("certificate_members");
  const insertCertificate = target.prepare(`INSERT INTO certificates(id, user_id, kind, title, custom_title, custom_image, members, issued_at, did, vc_jwt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const certificate of rows("certificates")) {
    if (!userIds.has(certificate.owner_id) || !["family", "club", "class", "company"].includes(certificate.kind)) continue;
    const members = certificateMembers.filter((member) => member.cert_id === certificate.id).map((member) => ({
      memberId: member.id, name: member.name, gender: member.gender ?? null, relation: member.relation ?? null,
      confirmed: Boolean(bool(member.confirmed)), targetUserId: userIds.has(member.target_user_id) ? member.target_user_id : null,
    }));
    insertCertificate.run(certificate.id, certificate.owner_id, certificate.kind, certificate.title, certificate.custom_title ?? null,
      certificate.custom_image ?? null, JSON.stringify(members), iso(certificate.issued_at) ?? now, certificate.did ?? null, certificate.vc_jwt ?? null);
    count("certificates");
    count("certificate_members", members.length);
  }

  const insertPayment = target.prepare(`INSERT INTO payments(id, user_id, payment_id, item_type, item_ref, order_name, amount, status, raw_response, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const payment of rows("payments")) {
    if (!userIds.has(payment.user_id)) continue;
    const createdAt = iso(payment.created_at) ?? now;
    insertPayment.run(payment.id, payment.user_id, payment.payment_id, payment.item_type, payment.item_ref ?? null, payment.order_name,
      payment.amount, payment.status || "pending", payment.raw_response ?? null, createdAt, iso(payment.updated_at) ?? createdAt);
    count("payments");
  }

  const insertHealth = target.prepare(`INSERT INTO health_info(id, user_id, blood, sex, height, weight, birth, allergy, meds, cond, emg_name, emg_rel, emg_phone, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const health of rows("health_info")) {
    if (!userIds.has(health.user_id)) continue;
    const createdAt = iso(health.created_at) ?? now;
    insertHealth.run(health.id, health.user_id, health.blood, health.sex, health.height, health.weight, health.birth, health.allergy, health.meds,
      health.cond, health.emg_name, health.emg_rel, health.emg_phone, createdAt, iso(health.updated_at) ?? createdAt);
    count("health_info");
  }

  const insertNotice = target.prepare("INSERT INTO notices(id, title, body, active, created_at) VALUES (?, ?, ?, ?, ?)");
  for (const notice of rows("notices")) {
    insertNotice.run(notice.id, notice.title ?? null, notice.body, bool(notice.active), iso(notice.created_at) ?? now);
    count("notices");
  }

  target.prepare("INSERT INTO data_migrations(name, source, counts, migrated_at) VALUES ('connect-pass', ?, ?, ?)")
    .run(args.source, JSON.stringify(counts), now);
  if (args["dry-run"]) throw Object.assign(new Error("dry-run"), { dryRun: true });
});

try {
  migrate();
  process.stdout.write(`[이전] 완료 → ${databasePath}\n${JSON.stringify(counts, null, 2)}\n`);
} catch (error) {
  if (error.dryRun) {
    process.stdout.write(`[이전] 시험 실행(dry-run) — 대상에는 쓰지 않았습니다\n${JSON.stringify(counts, null, 2)}\n`);
  } else {
    process.stderr.write(`[이전] 실패 — 대상은 바뀌지 않았습니다: ${error.message}\n`);
    process.exitCode = 1;
  }
} finally {
  source.close();
  target.close();
}
