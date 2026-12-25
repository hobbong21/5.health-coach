// Connect-pass social contracts: /api/users, /api/contacts, /api/relations,
// /api/graphs, /api/graph, /api/posts. Paths, bodies and response shapes follow
// Connect-pass; deviations are privacy fixes noted inline.
import { randomUUID } from "node:crypto";
import { deleteAccountRequest } from "./account.mjs";
import { Router } from "express";
import { database } from "../db/database.mjs";
import { auth, fail, hashPhone, invalid, normalizePhone, nowIso, peerUser, publicUser } from "../auth/core.mjs";
import { graph } from "../graph/index.mjs";
import { CATEGORY_LABELS, clampDepth, RELATION_CATEGORIES, SUBTYPE_LABELS } from "../graph/model.mjs";

const RELATION_KINDS = new Set(RELATION_CATEGORIES);
const GRAPH_KINDS = new Set(["family", "group", "class", "company"]);
const AUDIENCES = new Set(["friends", "extended", "public"]);
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/u;
const MAX_IMAGE_CHARS = 350_000; // ~256 KB decoded
const MAX_GRAPH_CHARS = 400_000;

const FAMILY_TIER_MIRROR = {
  grandparents: "grandchildren", grandchildren: "grandparents",
  parents: "children", children: "parents",
  "parents-in-law": "children-in-law", "children-in-law": "parents-in-law",
  "aunts-uncles": "nieces-nephews", "nieces-nephews": "aunts-uncles",
  siblings: "siblings", "siblings-in-law": "siblings-in-law", spouse: "spouse", cousins: "cousins",
};
const CLASS_ROLE_MIRROR = { teacher: "student", student: "teacher", parent: "parent" };

const statements = {
  userById: database.prepare("SELECT * FROM users WHERE id = ?"),
  usersByIds: (ids) => ids.length
    ? database.prepare(`SELECT * FROM users WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids)
    : [],
  // 연락처 매칭은 휴대폰 인증을 마친 계정만(운영본과 같음)
  userByPhone: database.prepare("SELECT id FROM users WHERE phone = ? AND status = 'active' AND phone_verified = 1"),
  relation: database.prepare("SELECT * FROM relations WHERE id = ?"),
  relationByPair: database.prepare("SELECT * FROM relations WHERE from_user_id = ? AND to_user_id = ? AND kind = ?"),
  confirmedPeers: database.prepare("SELECT to_user_id FROM relations WHERE from_user_id = ? AND kind = 'friend' AND status = 'confirmed'"),
  post: database.prepare("SELECT * FROM posts WHERE id = ?"),
};

const text = (value) => (typeof value === "string" ? value : "");
const parseMeta = (value) => { try { return value ? JSON.parse(value) : null; } catch { return null; } };
const optionalImage = (value) => value === undefined || value === null || value === ""
  || (typeof value === "string" && value.length <= MAX_IMAGE_CHARS && IMAGE_DATA_URL.test(value));
// Second-hop people are identified without their email address.
const distantUser = (user) => (user ? { id: user.id, name: user.display_name, avatar: user.avatar ?? null } : null);

function serializeRelation(row) {
  return {
    id: row.id, fromUserId: row.from_user_id, toUserId: row.to_user_id, kind: row.kind, subtype: row.subtype,
    status: row.status, birthOrder: row.birth_order, meta: parseMeta(row.meta), createdAt: row.created_at, confirmedAt: row.confirmed_at,
  };
}

function mirrorSubtype(kind, subtype) {
  if (!subtype) return null;
  if (kind === "family") return FAMILY_TIER_MIRROR[subtype] ?? subtype;
  if (kind === "class") return CLASS_ROLE_MIRROR[subtype] ?? subtype;
  return subtype;
}

function friendCircle(userId) {
  const friendIds = statements.confirmedPeers.all(userId).map((row) => row.to_user_id);
  const extended = friendIds.length
    ? database.prepare(`SELECT DISTINCT to_user_id FROM relations WHERE kind = 'friend' AND status = 'confirmed'
        AND from_user_id IN (${friendIds.map(() => "?").join(",")})`).all(...friendIds).map((row) => row.to_user_id)
    : [];
  const friends = new Set(friendIds);
  return { friends, extended: new Set(extended.filter((id) => id !== userId && !friends.has(id))) };
}

// A post is visible to its author, the author's confirmed friends, and friends of
// friends when the author chose extended/public. Connect-pass checked this only in the feed.
function canView(viewerId, post, circle = friendCircle(viewerId)) {
  if (post.author_id === viewerId || circle.friends.has(post.author_id)) return true;
  return circle.extended.has(post.author_id) && post.audience !== "friends";
}

function serializePost(row, viewerId) {
  return {
    id: row.id, authorId: row.author_id, content: row.content, imageUrl: row.image_url, audience: row.audience,
    likeCount: row.like_count, commentCount: row.comment_count, createdAt: row.created_at, updatedAt: row.updated_at,
    isMine: row.author_id === viewerId,
  };
}

export function createPassSocialRouter({ io }) {
  const router = Router();
  const notifyRelation = (row) => [row.from_user_id, row.to_user_id]
    .forEach((userId) => io.to(`user:${userId}`).emit("relation:updated", serializeRelation(row)));

  // ---------- Users ----------
  router.get("/users/me", auth, (request, response) => {
    response.json({ ...publicUser(request.user), status: request.user.status });
  });
  router.patch("/users/me", auth, (request, response) => {
    const { name, avatar, gender, birth } = request.body ?? {};
    if (name !== undefined && (typeof name !== "string" || name.trim().length < 1 || name.trim().length > 32))
      return invalid(response, "이름은 1~32자로 입력해 주세요");
    if (!optionalImage(avatar)) return invalid(response, "사진은 256킬로바이트 이하의 이미지 파일만 쓸 수 있습니다");
    if (gender !== undefined && !["male", "female"].includes(gender)) return invalid(response, "성별은 male/female 입니다");
    if (birth !== undefined && !/^\d{6}$/u.test(text(birth))) return invalid(response, "생일은 YYMMDD 6자리입니다");
    database.prepare(`UPDATE users SET display_name = COALESCE(?, display_name), avatar = CASE WHEN ? THEN ? ELSE avatar END,
      gender = COALESCE(?, gender), birth = COALESCE(?, birth), updated_at = ? WHERE id = ?`)
      .run(name === undefined ? null : name.trim(), avatar === undefined ? 0 : 1, avatar || null, gender ?? null, birth ?? null, nowIso(), request.user.id);
    const user = statements.userById.get(request.user.id);
    if (name !== undefined) graph.syncUser(user.id);
    response.json({ ...publicUser(user), status: user.status });
  });
  // 탈퇴(예전 경로): 새 탈퇴 처리와 같다. 확인 문구 · 비밀번호가 필요하고, 기록을 실제로 지운다.
  router.delete("/users/me", auth, (request, response, next) => deleteAccountRequest(request, response, io).catch(next));
  // 타인 조회: 운영본과 같이 이메일·휴대폰 없이 이름·사진만
  router.get("/users/:id", auth, (request, response) => {
    const user = statements.userById.get(request.params.id);
    if (!user || user.status !== "active") return fail(response, 404, "not_found", "사용자 없음");
    response.json({ id: user.id, name: user.display_name, displayName: user.display_name, avatar: user.avatar ?? null });
  });

  // ---------- Contacts ----------
  router.post("/contacts/sync", auth, (request, response) => {
    const contacts = request.body?.contacts;
    if (!Array.isArray(contacts)) return invalid(response, "연락처 목록이 필요합니다");
    if (contacts.length > 1000) return invalid(response, "한 번에 1000개까지 동기화할 수 있습니다");
    if (contacts.some((entry) => typeof entry?.phone !== "string" || !/^[0-9+\-\s]{7,20}$/u.test(entry.phone)
      || (entry.displayName !== undefined && (typeof entry.displayName !== "string" || entry.displayName.length > 64))))
      return invalid(response, "연락처 형식이 올바르지 않습니다");
    const upsert = database.prepare(`INSERT INTO contact_links(id, owner_user_id, target_user_id, hashed_phone, display_name, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_user_id, hashed_phone) DO UPDATE SET display_name = excluded.display_name, target_user_id = excluded.target_user_id
      RETURNING *`);
    // The plaintext number is used only for this lookup; only its hash is stored.
    const links = database.transaction(() => contacts.map((entry) => {
      const target = statements.userByPhone.get(normalizePhone(entry.phone));
      return upsert.get(randomUUID(), request.user.id, target && target.id !== request.user.id ? target.id : null,
        hashPhone(entry.phone), entry.displayName?.trim() || null, nowIso());
    }))();
    response.status(201).json({
      ok: true,
      total: links.length,
      matched: links.filter((link) => link.target_user_id).length,
      links: links.map((link) => ({
        id: link.id, hashedPhone: link.hashed_phone, displayName: link.display_name,
        targetId: link.target_user_id, registered: Boolean(link.target_user_id),
      })),
    });
  });
  router.get("/contacts", auth, (request, response) => {
    const rows = database.prepare(`SELECT c.*, u.id AS t_id, u.email AS t_email, u.display_name AS t_name, u.avatar AS t_avatar
      FROM contact_links c LEFT JOIN users u ON u.id = c.target_user_id AND u.status = 'active'
      WHERE c.owner_user_id = ? ORDER BY c.created_at DESC`).all(request.user.id);
    // 가입 여부(registered)와 상호 확정 관계 여부(relationConfirmed)는 다른 값이다.
    const confirmed = new Set(database.prepare("SELECT to_user_id FROM relations WHERE from_user_id = ? AND status = 'confirmed'")
      .all(request.user.id).map((row) => row.to_user_id));
    response.json(rows.map((row) => ({
      id: row.id,
      hashedPhone: row.hashed_phone,
      displayName: row.display_name,
      registered: Boolean(row.t_id),
      target: row.t_id ? { id: row.t_id, email: row.t_email, name: row.t_name, avatar: row.t_avatar } : null,
      relationConfirmed: row.t_id ? confirmed.has(row.t_id) : false,
      invitedAt: row.invited_at,
      createdAt: row.created_at,
    })));
  });
  router.post("/contacts/:hashedPhone/invite", auth, (request, response) => {
    // 초대 시각만 기록한다(문자·카카오 메시지는 보내지 않음, 운영본과 같음).
    const channel = request.body?.channel;
    if (channel !== undefined && !["sms", "kakao"].includes(channel)) return invalid(response, "channel은 sms 또는 kakao입니다");
    const result = database.prepare("UPDATE contact_links SET invited_at = ? WHERE owner_user_id = ? AND hashed_phone = ?")
      .run(nowIso(), request.user.id, request.params.hashedPhone);
    if (result.changes === 0) return fail(response, 404, "not_found", "연락처 없음");
    response.status(201).json({ ok: true });
  });
  router.delete("/contacts/:id", auth, (request, response) => {
    database.prepare("DELETE FROM contact_links WHERE id = ? AND owner_user_id = ?").run(request.params.id, request.user.id);
    response.json({ ok: true });
  });

  // ---------- 관계 ----------
  // 사용자 정의 관계 종류는 subtype "type:<id>"로 가리키고, 이름·반대쪽 이름·촌수는 meta에 담는다.
  const customType = (subtype) => (typeof subtype === "string" && subtype.startsWith("type:")
    ? database.prepare("SELECT * FROM relation_types WHERE id = ?").get(subtype.slice(5)) ?? null : null);

  router.post("/relations", auth, async (request, response) => {
    const { toUserId, kind, subtype, meta, birthOrder } = request.body ?? {};
    if (typeof toUserId !== "string" || !RELATION_KINDS.has(kind)) return invalid(response, "대상과 관계 분류(가족·친구·학급·직장·기타)가 필요합니다");
    if (subtype !== undefined && (typeof subtype !== "string" || subtype.length > 48)) return invalid(response, "관계 세부 종류 형식이 올바르지 않습니다");
    if (meta !== undefined && (meta === null || typeof meta !== "object" || Array.isArray(meta) || JSON.stringify(meta).length > 2000))
      return invalid(response, "부가 정보는 2킬로바이트 이하여야 합니다");
    if (birthOrder !== undefined && !Number.isInteger(birthOrder)) return invalid(response, "출생 순서는 정수여야 합니다");
    if (toUserId === request.user.id) return invalid(response, "자기 자신과는 관계를 만들 수 없습니다");
    const target = statements.userById.get(toUserId);
    if (!target || target.status !== "active") return fail(response, 404, "not_found", "대상 사용자 없음");
    let storedMeta = meta ?? null;
    if (subtype?.startsWith("type:")) {
      const type = customType(subtype);
      if (!type || type.owner_user_id !== request.user.id || type.category !== kind) return invalid(response, "내가 만든 관계 종류만 쓸 수 있고, 분류가 같아야 합니다");
      storedMeta = { ...(meta ?? {}), rel: type.name, typeId: type.id, ...(type.degree === null ? {} : { degree: type.degree }) };
    }
    const existing = statements.relationByPair.get(request.user.id, toUserId, kind);
    if (existing?.status === "confirmed") return invalid(response, "이미 인증된 관계입니다");
    const values = [subtype ?? null, storedMeta ? JSON.stringify(storedMeta) : null, birthOrder ?? null, nowIso()];
    const row = existing
      ? database.prepare(`UPDATE relations SET subtype = ?, meta = ?, birth_order = ?, created_at = ?, status = 'pending', confirmed_at = NULL
          WHERE id = ? RETURNING *`).get(...values, existing.id)
      : database.prepare(`INSERT INTO relations(subtype, meta, birth_order, created_at, id, from_user_id, to_user_id, kind, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending') RETURNING *`).get(...values, randomUUID(), request.user.id, toUserId, kind);
    notifyRelation(row);
    response.status(201).json(serializeRelation(row));
  });
  router.patch("/relations/:id/respond", auth, async (request, response) => {
    const action = request.body?.action;
    if (!["confirm", "reject"].includes(action)) return invalid(response, "수락 또는 거절만 고를 수 있습니다");
    const relation = statements.relation.get(request.params.id);
    if (!relation) return fail(response, 404, "not_found", "관계 없음");
    if (relation.to_user_id !== request.user.id) return fail(response, 403, "forbidden", "응답 권한 없음");
    if (relation.status !== "pending") return invalid(response, "이미 처리된 요청입니다");
    const now = nowIso();
    const updated = database.transaction(() => {
      const row = database.prepare("UPDATE relations SET status = ?, confirmed_at = ? WHERE id = ? RETURNING *")
        .get(action === "confirm" ? "confirmed" : "rejected", action === "confirm" ? now : null, relation.id);
      if (action === "confirm") {
        // 수락하면 반대 방향 관계를 만들어 양쪽 모두 같은 관계를 본다.
        // 사용자 정의 종류는 반대쪽 이름(예: 사수 → 부사수)과 촌수를 그대로 옮긴다.
        const type = customType(relation.subtype);
        const mirrorMeta = type
          ? JSON.stringify({ rel: type.reverse_name || type.name, typeId: type.id, ...(type.degree === null ? {} : { degree: type.degree }) })
          : null;
        database.prepare(`INSERT INTO relations(id, from_user_id, to_user_id, kind, subtype, meta, status, created_at, confirmed_at)
          VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?, ?)
          ON CONFLICT(from_user_id, to_user_id, kind) DO UPDATE SET status = 'confirmed', confirmed_at = excluded.confirmed_at,
            subtype = excluded.subtype, meta = excluded.meta`)
          .run(randomUUID(), relation.to_user_id, relation.from_user_id, relation.kind,
            type ? relation.subtype : mirrorSubtype(relation.kind, relation.subtype), mirrorMeta, now, now);
      }
      return row;
    })();
    await graph.syncPair(relation.from_user_id, relation.to_user_id);
    notifyRelation(updated);
    response.json(serializeRelation(updated));
  });
  router.patch("/relations/:id/revoke", auth, async (request, response) => {
    const relation = statements.relation.get(request.params.id);
    if (!relation) return fail(response, 404, "not_found", "관계 없음");
    if (relation.from_user_id !== request.user.id && relation.to_user_id !== request.user.id) return fail(response, 403, "forbidden", "권한 없음");
    database.prepare(`UPDATE relations SET status = 'revoked'
      WHERE (from_user_id = ? AND to_user_id = ? OR from_user_id = ? AND to_user_id = ?) AND kind = ?`)
      .run(relation.from_user_id, relation.to_user_id, relation.to_user_id, relation.from_user_id, relation.kind);
    await graph.syncPair(relation.from_user_id, relation.to_user_id);
    notifyRelation({ ...relation, status: "revoked" });
    response.json({ ok: true });
  });
  router.get("/relations/me", auth, (request, response) => {
    const kind = typeof request.query.kind === "string" ? request.query.kind : null;
    const status = typeof request.query.status === "string" ? request.query.status : null;
    const rows = database.prepare(`SELECT r.*, u.id AS u_id, u.email, u.display_name, u.avatar FROM relations r
      JOIN users u ON u.id = r.to_user_id
      WHERE r.from_user_id = ? AND (? IS NULL OR r.kind = ?) AND (? IS NULL OR r.status = ?)
      ORDER BY r.created_at DESC`).all(request.user.id, kind ?? null, kind ?? null, status ?? null, status ?? null);
    response.json(rows.map((row) => ({ ...serializeRelation(row), to: peerUser({ ...row, id: row.u_id }) })));
  });
  router.get("/relations/incoming", auth, (request, response) => {
    const rows = database.prepare(`SELECT r.*, u.id AS u_id, u.email, u.display_name, u.avatar FROM relations r
      JOIN users u ON u.id = r.from_user_id
      WHERE r.to_user_id = ? AND r.status = 'pending' ORDER BY r.created_at DESC`).all(request.user.id);
    response.json(rows.map((row) => ({ ...serializeRelation(row), from: peerUser({ ...row, id: row.u_id }) })));
  });
  router.get("/relations/friends-of-friends", auth, (request, response) => {
    const { friends, extended } = friendCircle(request.user.id);
    const vias = [...extended].map((userId) => {
      const viaUserIds = database.prepare(`SELECT from_user_id FROM relations WHERE to_user_id = ? AND kind = 'friend' AND status = 'confirmed'`)
        .all(userId).map((row) => row.from_user_id).filter((id) => friends.has(id));
      return { userId, viaUserIds };
    });
    const users = new Map(statements.usersByIds(vias.map((entry) => entry.userId)).map((user) => [user.id, user]));
    response.json(vias.filter((entry) => users.get(entry.userId)?.status === "active")
      .map((entry) => ({ user: distantUser(users.get(entry.userId)), viaUserIds: entry.viaUserIds })));
  });
  const grouped = (kind, groupKey, fallback, initial) => (request, response) => {
    const rows = database.prepare(`SELECT r.*, u.id AS u_id, u.email, u.display_name, u.avatar FROM relations r
      JOIN users u ON u.id = r.to_user_id WHERE r.from_user_id = ? AND r.kind = ?
      ORDER BY r.birth_order IS NULL, r.birth_order`).all(request.user.id, kind);
    const groups = structuredClone(initial);
    for (const row of rows) {
      const meta = parseMeta(row.meta);
      const entry = { relationId: row.id, status: row.status, person: peerUser({ ...row, id: row.u_id }) };
      if (kind === "family") Object.assign(entry, { birthOrder: row.birth_order, rel: meta?.rel ?? null, meta });
      else entry.attendanceNo = meta?.attendanceNo ?? null;
      (groups[row[groupKey] || fallback] ??= []).push(entry);
    }
    response.json(groups);
  };
  router.get("/relations/family-tree", auth, grouped("family", "subtype", "other", {}));
  router.get("/relations/class-roster", auth, grouped("class", "subtype", "student", { teacher: [], student: [], parent: [] }));

  // ---------- Graph documents ----------
  router.get("/graphs/:kind", auth, (request, response) => {
    const { kind } = request.params;
    if (!GRAPH_KINDS.has(kind)) return invalid(response, "알 수 없는 그래프 종류입니다(가족·모임·학급)");
    const row = database.prepare("SELECT data, updated_at FROM user_graphs WHERE user_id = ? AND kind = ?").get(request.user.id, kind);
    response.json({ kind, data: row ? parseMeta(row.data) : null, updatedAt: row?.updated_at ?? null });
  });
  router.put("/graphs/:kind", auth, (request, response) => {
    const { kind } = request.params;
    if (!GRAPH_KINDS.has(kind)) return invalid(response, "알 수 없는 그래프 종류입니다(가족·모임·학급)");
    if (!request.body || !("data" in request.body)) return invalid(response, "저장할 그래프 데이터가 필요합니다");
    const json = JSON.stringify(request.body.data ?? null);
    if (json.length > MAX_GRAPH_CHARS) return fail(response, 413, "payload_too_large", "그래프 데이터가 너무 큽니다");
    // baseUpdatedAt(선택): 읽어 온 때의 updatedAt. 그 사이 다른 기기에서 바뀌었으면 덮어쓰지 않는다.
    const base = request.body.baseUpdatedAt;
    const current = database.prepare("SELECT updated_at FROM user_graphs WHERE user_id = ? AND kind = ?").get(request.user.id, kind)?.updated_at ?? null;
    if (base !== undefined && base !== current) return fail(response, 409, "conflict", "다른 기기에서 먼저 바뀌었습니다");
    let now = nowIso();
    if (current && now <= current) now = new Date(Date.parse(current) + 1).toISOString();
    database.prepare(`INSERT INTO user_graphs(user_id, kind, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, kind) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`)
      .run(request.user.id, kind, json, now, now);
    response.json({ ok: true, kind, updatedAt: now });
  });

  // ---------- 관계 종류(사용자 정의) ----------
  const serializeType = (row) => ({
    id: row.id, category: row.category, name: row.name, reverseName: row.reverse_name, degree: row.degree, subtype: `type:${row.id}`, createdAt: row.created_at,
  });
  router.get("/relation-types", auth, (request, response) => {
    response.json(database.prepare("SELECT * FROM relation_types WHERE owner_user_id = ? ORDER BY category, name").all(request.user.id).map(serializeType));
  });
  router.post("/relation-types", auth, (request, response) => {
    const { category, name, reverseName, degree } = request.body ?? {};
    if (!RELATION_KINDS.has(category)) return invalid(response, "분류는 가족·친구·학급·직장·기타 중 하나입니다");
    if (typeof name !== "string" || name.trim().length < 1 || name.trim().length > 20) return invalid(response, "관계 이름은 1~20자입니다");
    if (reverseName !== undefined && reverseName !== null && (typeof reverseName !== "string" || reverseName.trim().length > 20))
      return invalid(response, "반대쪽 이름은 20자 이하입니다");
    if (degree !== undefined && degree !== null && (category !== "family" || !Number.isInteger(degree) || degree < 0 || degree > 20))
      return invalid(response, "촌수는 가족 분류에서 0~20 사이 정수로만 정할 수 있습니다");
    const count = database.prepare("SELECT COUNT(*) AS count FROM relation_types WHERE owner_user_id = ?").get(request.user.id).count;
    if (count >= 200) return invalid(response, "관계 종류는 200개까지 만들 수 있습니다");
    try {
      const row = database.prepare(`INSERT INTO relation_types(id, owner_user_id, category, name, reverse_name, degree, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`).get(randomUUID(), request.user.id, category, name.trim(), reverseName?.trim() || null, degree ?? null, nowIso());
      response.status(201).json(serializeType(row));
    } catch (error) {
      if (error?.code === "SQLITE_CONSTRAINT_UNIQUE") return fail(response, 409, "type_exists", "같은 분류에 같은 이름의 관계 종류가 있습니다");
      throw error;
    }
  });
  router.delete("/relation-types/:id", auth, (request, response) => {
    const type = database.prepare("SELECT * FROM relation_types WHERE id = ? AND owner_user_id = ?").get(request.params.id, request.user.id);
    if (!type) return fail(response, 404, "not_found", "관계 종류 없음");
    const used = database.prepare("SELECT 1 FROM relations WHERE subtype = ? AND status IN ('pending', 'confirmed') LIMIT 1").get(`type:${type.id}`);
    if (used) return fail(response, 409, "type_in_use", "이 종류로 맺은 관계가 있어 지울 수 없습니다. 관계를 먼저 해제하세요");
    database.prepare("DELETE FROM relation_types WHERE id = ?").run(type.id);
    response.json({ ok: true });
  });

  // ---------- 그래프 탐색 (Memgraph, 없으면 SQLite 대체 저장소) ----------
  const parseKinds = (raw, response) => {
    if (!raw) return [];
    const list = String(raw).split(",").map((item) => item.trim()).filter(Boolean);
    const bad = list.find((item) => !RELATION_KINDS.has(item));
    if (bad) { invalid(response, `알 수 없는 분류: ${bad}`); return null; }
    return list;
  };
  const myGroupIds = (userId) => database.prepare("SELECT group_id FROM group_members WHERE user_id = ? AND status = 'confirmed'")
    .all(userId).map((row) => row.group_id);
  const labelFor = (edge) => edge.rel ?? SUBTYPE_LABELS[edge.subtype] ?? CATEGORY_LABELS[edge.category] ?? "";

  router.get("/graph/neighbors", auth, (request, response) => {
    const kinds = parseKinds(request.query.kinds, response);
    if (!kinds) return;
    const rows = database.prepare(`SELECT r.*, u.id AS u_id, u.email, u.display_name, u.avatar FROM relations r
      JOIN users u ON u.id = r.to_user_id AND u.status = 'active' WHERE r.from_user_id = ? AND r.status = 'confirmed'
      ${kinds.length ? `AND r.kind IN (${kinds.map(() => "?").join(",")})` : ""} ORDER BY r.created_at DESC`).all(request.user.id, ...kinds);
    response.json(rows.map((row) => ({ relationId: row.id, kind: row.kind, subtype: row.subtype, birthOrder: row.birth_order, user: peerUser({ ...row, id: row.u_id }) })));
  });
  router.get("/graph/expand", auth, async (request, response, next) => {
    try {
      const kinds = parseKinds(request.query.kinds, response);
      if (!kinds) return;
      if (request.query.depth !== undefined && Number.isNaN(Number.parseInt(String(request.query.depth), 10))) return invalid(response, "깊이는 정수여야 합니다");
      const layers = await graph.layers(request.user.id, { depth: clampDepth(request.query.depth, 2), categories: kinds });
      const users = new Map(statements.usersByIds(layers.flatMap((layer) => layer.ids)).map((user) => [user.id, user]));
      response.json(layers.map((layer) => ({
        hop: layer.hop,
        users: layer.ids.map((id) => users.get(id)).filter(Boolean).map((user) => (layer.hop === 1 ? peerUser(user) : distantUser(user))),
      })));
    } catch (error) { next(error); }
  });
  const hydratePath = (edges) => {
    const users = new Map(statements.usersByIds([...new Set(edges.flatMap((edge) => [edge.from, edge.to]))]).map((user) => [user.id, user]));
    return edges.map((edge) => ({
      from: edge.from, to: edge.to, kind: edge.category, subtype: edge.subtype, label: labelFor(edge),
      ...(edge.weight === undefined ? {} : { degree: edge.weight }),
      fromUser: distantUser(users.get(edge.from)), toUser: distantUser(users.get(edge.to)),
    }));
  };
  router.get("/graph/path", auth, async (request, response, next) => {
    try {
      const to = text(request.query.to);
      if (!to) return invalid(response, "대상(to)이 필요합니다");
      if (request.query.maxDepth !== undefined && Number.isNaN(Number.parseInt(String(request.query.maxDepth), 10))) return invalid(response, "최대 깊이는 정수여야 합니다");
      if (to === request.user.id) return response.json([]);
      const kinds = parseKinds(request.query.kinds, response);
      if (!kinds) return;
      const path = await graph.shortestPath(request.user.id, to, { depth: clampDepth(request.query.maxDepth, graph.limits.maxDepth), categories: kinds });
      response.json(path ? hydratePath(path.edges) : null);
    } catch (error) { next(error); }
  });
  // 촌수: 가족 관계만 따라간 가중 최단 경로의 합(배우자 0촌, 부모·자녀 1촌, 형제 2촌 …).
  router.get("/graph/kinship", auth, async (request, response, next) => {
    try {
      const to = text(request.query.to);
      if (!to) return invalid(response, "대상(to)이 필요합니다");
      const result = await graph.kinship(request.user.id, to, { depth: graph.limits.maxDepth });
      response.json(result ? { degree: result.degree, path: hydratePath(result.edges) } : { degree: null, path: [] });
    } catch (error) { next(error); }
  });
  // 네트워크 뷰: 나를(또는 내 관계망 안의 root를) 중심으로 확인된 관계와 내가 속한 그룹을 서버 상한까지 펼친다.
  // 응답은 헬스케어커넥트 형식(type·source·target·name)과 운영본 vis-network 형식(label·group·title, from·to·via)을 함께 담는다.
  const VIS_RANK = { me: 5, family: 4, teacher: 3, parent: 3, student: 2, friend: 1 };
  const CERT_GROUP = { family: "family", club: "friend", class: "student", company: "friend" };
  router.get("/graph/network", auth, async (request, response, next) => {
    try {
      const kinds = parseKinds(request.query.kinds, response);
      if (!kinds) return;
      const depth = clampDepth(request.query.depth, 2);
      const viaGroups = request.query.groups !== "0";
      const allowedGroups = viaGroups ? myGroupIds(request.user.id) : [];
      const options = { categories: kinds, viaGroups: allowedGroups.length > 0, allowedGroups };
      // root: 내 관계망에서 닿는 사람만 중심이 될 수 있다(임의 사용자 탐색 차단, 운영본과 같음).
      let center = request.user.id;
      const root = text(request.query.root);
      if (root && root !== request.user.id) {
        const reach = await graph.network(request.user.id, { ...options, depth: graph.limits.maxDepth });
        if (reach.nodes.some((node) => node.type === "person" && node.id === root)) center = root;
      }
      const result = await graph.network(center, { ...options, depth });
      if (!result.nodes.some((node) => node.id === request.user.id)) result.nodes.push({ id: request.user.id, type: "person", hop: 0 });
      const personIds = result.nodes.filter((node) => node.type === "person").map((node) => node.id);
      const groupIds = result.nodes.filter((node) => node.type === "group").map((node) => node.id);
      const users = new Map(statements.usersByIds(personIds).map((user) => [user.id, user]));
      const groups = new Map(groupIds.length ? database.prepare(`SELECT g.id, g.name, g.kind,
          (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id AND m.status IN ('confirmed', 'placeholder')) AS members
          FROM groups g WHERE g.id IN (${groupIds.map(() => "?").join(",")})`).all(...groupIds).map((row) => [row.id, row]) : []);
      const hops = new Map(result.nodes.map((node) => [node.id, node.hop]));
      // vis group: 나=me, 그 밖은 이어진 관계 종류의 우선순위로 정한다.
      const visGroup = new Map([[request.user.id, "me"]]);
      const consider = (id, group) => {
        if (id === request.user.id) return;
        const current = visGroup.get(id);
        if (!current || (VIS_RANK[group] ?? 0) > (VIS_RANK[current] ?? 0)) visGroup.set(id, group);
      };
      for (const edge of result.edges) {
        if (edge.type === "member") continue;
        if (edge.category === "family") { consider(edge.source, "family"); consider(edge.target, "family"); }
        else if (edge.category === "class") {
          consider(edge.target, edge.subtype === "teacher" ? "teacher" : edge.subtype === "parent" ? "parent" : "student");
          consider(edge.source, edge.subtype === "teacher" ? "teacher" : "student");
        } else { consider(edge.source, "friend"); consider(edge.target, "friend"); }
      }
      const nodes = result.nodes.map((node) => {
        if (node.type === "group") {
          const group = groups.get(node.id);
          return group ? { id: node.id, type: "group", hop: node.hop, name: group.name, kind: group.kind, members: group.members,
            label: group.name, group: "group", title: `${group.name} · 그룹` } : null;
        }
        const user = users.get(node.id);
        if (!user || user.status !== "active") return null;
        // 1단계까지만 이메일을 보이고, 그 너머는 이름·사진만(기존 개인정보 규칙).
        const card = node.hop <= 1 ? peerUser(user) : distantUser(user);
        const label = user.display_name || "사용자";
        return { ...card, type: "person", hop: node.hop, isMe: node.id === request.user.id,
          label, group: visGroup.get(node.id) ?? "friend", title: label };
      }).filter(Boolean);
      const present = new Set(nodes.map((node) => node.id));
      // 관계선은 양방향 두 줄이므로, 나에게 더 가까운 쪽에서 본 한 줄만 남긴다.
      const seen = new Set();
      const edges = [];
      for (const edge of [...result.edges].sort((a, b) => (hops.get(a.source) ?? 99) - (hops.get(b.source) ?? 99))) {
        if (!present.has(edge.source) || !present.has(edge.target)) continue;
        const key = edge.type === "member" ? edge.id : `${[edge.source, edge.target].sort().join(":")}:${edge.category}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const label = edge.type === "member" ? edge.role ?? "" : labelFor(edge);
        edges.push(edge.type === "member"
          ? { id: edge.id, type: "member", source: edge.source, target: edge.target, label, from: edge.source, to: edge.target, via: "member" }
          : { id: edge.id, type: "relation", source: edge.source, target: edge.target, category: edge.category, label, verified: true,
            from: edge.source, to: edge.target, via: edge.category, ...(edge.category === "class" && edge.subtype === "parent" ? { dashes: true } : {}) });
      }
      // pending=1: 내가 보냈거나 받은 수락 대기 관계(verified: false). 남의 대기 관계는 보이지 않는다.
      // 대기 관계로만 이어진 사람은 hop 없이(pendingOnly) 이름·사진만 담는다.
      if (request.query.pending === "1" && center === request.user.id) {
        const pending = database.prepare(`SELECT * FROM relations WHERE status = 'pending' AND (from_user_id = ? OR to_user_id = ?)`)
          .all(request.user.id, request.user.id).filter((row) => !kinds.length || kinds.includes(row.kind));
        const others = pending.map((row) => (row.from_user_id === request.user.id ? row.to_user_id : row.from_user_id)).filter((id) => !present.has(id));
        for (const user of others.length ? statements.usersByIds([...new Set(others)]) : []) {
          if (user.status !== "active") continue;
          const label = user.display_name || "사용자";
          nodes.push({ ...distantUser(user), type: "person", hop: null, isMe: false, pendingOnly: true, label, group: "friend", title: label });
          present.add(user.id);
        }
        for (const row of pending) {
          if (!present.has(row.from_user_id) || !present.has(row.to_user_id)) continue;
          const key = `${[row.from_user_id, row.to_user_id].sort().join(":")}:${row.kind}`;
          if (seen.has(key)) continue;
          seen.add(key);
          edges.push({ id: row.id, type: "relation", source: row.from_user_id, target: row.to_user_id, category: row.kind,
            label: labelFor({ rel: parseMeta(row.meta)?.rel ?? null, subtype: row.subtype, category: row.kind }), verified: false,
            outgoing: row.from_user_id === request.user.id, from: row.from_user_id, to: row.to_user_id, via: row.kind, dashes: true });
        }
      }
      // 증명서 구성원(운영본과 같음): 가입자는 기존 사람 노드와 합치고, 미가입 구성원은 cert:<id> 노드로 둔다.
      if (request.query.certs !== "0") {
        for (const certificate of database.prepare("SELECT * FROM certificates WHERE user_id = ?").all(request.user.id)) {
          const title = certificate.custom_title?.trim() || certificate.title;
          let members;
          try { members = JSON.parse(certificate.members) ?? []; } catch { members = []; }
          for (const member of members) {
            const targetUserId = member.targetUserId !== undefined ? member.targetUserId : (member.confirmed ? member.id : null);
            if (member.relation === "본인" || targetUserId === request.user.id) continue;
            const id = targetUserId || `cert:${member.memberId ?? member.id}`;
            if (!present.has(id)) {
              present.add(id);
              nodes.push({ id, type: "cert", hop: 1, name: member.name, label: member.name, group: CERT_GROUP[certificate.kind] ?? "friend",
                title: `${member.name} · ${title}`, certificateId: certificate.id });
            }
            const key = `${[request.user.id, id].sort().join(":")}:cert_${certificate.kind}`;
            if (seen.has(key)) continue;
            seen.add(key);
            edges.push({ id: `cert:${certificate.id}:${id}`, type: "cert", source: request.user.id, target: id, label: title,
              from: request.user.id, to: id, via: certificate.kind });
          }
        }
      }
      const status = await graph.status();
      response.json({ engine: status.engine, depth, maxDepth: graph.limits.maxDepth, truncated: result.truncated, center, nodes, edges });
    } catch (error) { next(error); }
  });
  router.get("/graph/status", auth, async (_request, response, next) => {
    try { response.json(await graph.status()); } catch (error) { next(error); }
  });

  // ---------- Posts ----------
  const visiblePost = (request, response) => {
    const post = statements.post.get(request.params.id);
    if (!post || post.deleted_at || !canView(request.user.id, post)) { fail(response, 404, "not_found", "포스트 없음"); return null; }
    return post;
  };
  router.post("/posts", auth, (request, response) => {
    const { content, imageUrl, audience = "friends" } = request.body ?? {};
    if (typeof content !== "string" || content.trim().length < 1 || content.length > 2000) return invalid(response, "내용은 1~2000자입니다");
    if (!AUDIENCES.has(audience)) return invalid(response, "공개 범위가 올바르지 않습니다");
    if (!optionalImage(imageUrl)) return invalid(response, "사진은 256킬로바이트 이하의 이미지 파일만 쓸 수 있습니다");
    const now = nowIso();
    const row = database.prepare(`INSERT INTO posts(id, author_id, content, image_url, audience, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`).get(randomUUID(), request.user.id, content.trim(), imageUrl || null, audience, now, now);
    response.status(201).json(serializePost(row, request.user.id));
  });
  router.get("/posts/feed", auth, (request, response) => {
    const filter = ["all", "friends", "extended", "self"].includes(request.query.filter) ? request.query.filter : "all";
    const limitValue = Number.parseInt(String(request.query.limit ?? "20"), 10);
    const limit = Math.min(Number.isInteger(limitValue) && limitValue > 0 ? limitValue : 20, 50);
    const circle = friendCircle(request.user.id);
    const authors = filter === "self" ? [request.user.id]
      : filter === "friends" ? [request.user.id, ...circle.friends]
        : filter === "extended" ? [...circle.extended]
          : [request.user.id, ...circle.friends, ...circle.extended];
    if (authors.length === 0) return response.json({ posts: [], nextCursor: null });
    const cursor = typeof request.query.cursor === "string" ? statements.post.get(request.query.cursor) : null;
    const near = authors.filter((id) => !circle.extended.has(id));
    const far = authors.filter((id) => circle.extended.has(id));
    const placeholders = (ids) => (ids.length ? ids.map(() => "?").join(",") : "NULL");
    // Same rule as canView(): second-hop authors only when they chose extended/public.
    const rows = database.prepare(`SELECT p.*, u.display_name, u.avatar, EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = ?) AS liked
      FROM posts p JOIN users u ON u.id = p.author_id
      WHERE p.deleted_at IS NULL
        AND (p.author_id IN (${placeholders(near)}) OR (p.author_id IN (${placeholders(far)}) AND p.audience <> 'friends'))
        ${cursor ? "AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?))" : ""}
      ORDER BY p.created_at DESC, p.id DESC LIMIT ?`)
      .all(request.user.id, ...near, ...far, ...(cursor ? [cursor.created_at, cursor.created_at, cursor.id] : []), limit + 1);
    const page = rows.slice(0, limit);
    response.json({
      posts: page.map((row) => ({
        ...serializePost(row, request.user.id),
        author: { id: row.author_id, name: row.display_name, avatar: row.avatar },
        liked: Boolean(row.liked),
        hop: row.author_id === request.user.id ? 0 : circle.friends.has(row.author_id) ? 1 : 2,
      })),
      nextCursor: rows.length > limit ? page.at(-1).id : null,
    });
  });
  router.get("/posts/:id", auth, (request, response) => {
    const post = visiblePost(request, response);
    if (!post) return;
    const author = statements.userById.get(post.author_id);
    const liked = database.prepare("SELECT 1 FROM post_likes WHERE post_id = ? AND user_id = ?").get(post.id, request.user.id);
    response.json({ ...serializePost(post, request.user.id), author: distantUser(author), liked: Boolean(liked) });
  });
  router.patch("/posts/:id", auth, (request, response) => {
    const post = statements.post.get(request.params.id);
    if (!post || post.deleted_at) return fail(response, 404, "not_found", "포스트 없음");
    if (post.author_id !== request.user.id) return fail(response, 403, "forbidden", "수정 권한 없음");
    const { content, imageUrl } = request.body ?? {};
    if (content !== undefined && (typeof content !== "string" || content.trim().length < 1 || content.length > 2000)) return invalid(response, "내용은 1~2000자입니다");
    if (!optionalImage(imageUrl)) return invalid(response, "이미지 형식이 올바르지 않습니다");
    const row = database.prepare(`UPDATE posts SET content = COALESCE(?, content),
      image_url = CASE WHEN ? THEN ? ELSE image_url END, updated_at = ? WHERE id = ? RETURNING *`)
      .get(content?.trim() ?? null, imageUrl === undefined ? 0 : 1, imageUrl || null, nowIso(), post.id);
    response.json(serializePost(row, request.user.id));
  });
  router.delete("/posts/:id", auth, (request, response) => {
    const post = statements.post.get(request.params.id);
    if (!post || post.deleted_at) return fail(response, 404, "not_found", "포스트 없음");
    if (post.author_id !== request.user.id) return fail(response, 403, "forbidden", "삭제 권한 없음");
    database.prepare("UPDATE posts SET deleted_at = ? WHERE id = ?").run(nowIso(), post.id);
    response.json({ ok: true });
  });
  router.post("/posts/:id/like", auth, (request, response) => {
    const post = visiblePost(request, response);
    if (!post) return;
    const liked = database.transaction(() => {
      const removed = database.prepare("DELETE FROM post_likes WHERE post_id = ? AND user_id = ?").run(post.id, request.user.id).changes > 0;
      if (!removed) database.prepare("INSERT INTO post_likes(post_id, user_id, created_at) VALUES (?, ?, ?)").run(post.id, request.user.id, nowIso());
      database.prepare("UPDATE posts SET like_count = (SELECT COUNT(*) FROM post_likes WHERE post_id = ?) WHERE id = ?").run(post.id, post.id);
      return !removed;
    })();
    response.status(201).json({ liked });
  });
  router.get("/posts/:id/comments", auth, (request, response) => {
    const post = visiblePost(request, response);
    if (!post) return;
    // Connect-pass returned the full user row (incl. password hash); only the public card is sent.
    const rows = database.prepare(`SELECT c.*, u.display_name, u.avatar FROM post_comments c JOIN users u ON u.id = c.user_id
      WHERE c.post_id = ? AND c.deleted_at IS NULL ORDER BY c.created_at`).all(post.id);
    response.json(rows.map((row) => ({
      id: row.id, postId: row.post_id, userId: row.user_id, content: row.content, createdAt: row.created_at,
      isMine: row.user_id === request.user.id, user: { id: row.user_id, name: row.display_name, avatar: row.avatar },
    })));
  });
  router.post("/posts/:id/comments", auth, (request, response) => {
    const content = request.body?.content;
    if (typeof content !== "string" || content.trim().length < 1 || content.length > 500) return invalid(response, "댓글은 1~500자입니다");
    const post = visiblePost(request, response);
    if (!post) return;
    const row = database.transaction(() => {
      const comment = database.prepare(`INSERT INTO post_comments(id, post_id, user_id, content, created_at) VALUES (?, ?, ?, ?, ?) RETURNING *`)
        .get(randomUUID(), post.id, request.user.id, content.trim(), nowIso());
      database.prepare("UPDATE posts SET comment_count = comment_count + 1 WHERE id = ?").run(post.id);
      return comment;
    })();
    response.status(201).json({ id: row.id, postId: row.post_id, userId: row.user_id, content: row.content, createdAt: row.created_at });
  });
  router.delete("/posts/comments/:commentId", auth, (request, response) => {
    const comment = database.prepare("SELECT * FROM post_comments WHERE id = ?").get(request.params.commentId);
    if (!comment || comment.deleted_at) return fail(response, 404, "not_found", "댓글 없음");
    if (comment.user_id !== request.user.id) return fail(response, 403, "forbidden", "삭제 권한 없음");
    database.transaction(() => {
      database.prepare("UPDATE post_comments SET deleted_at = ? WHERE id = ?").run(nowIso(), comment.id);
      database.prepare("UPDATE posts SET comment_count = MAX(comment_count - 1, 0) WHERE id = ?").run(comment.post_id);
    })();
    response.json({ ok: true });
  });

  return router;
}

export { friendCircle };
