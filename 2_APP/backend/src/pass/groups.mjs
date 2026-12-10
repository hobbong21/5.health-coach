// 그룹(개수 제한 없음): 가족·학교·학급·회사·동호회·팬클럽 등 종류를 자유롭게 정한다.
// 가입자는 초대를 수락해야 구성원(confirmed)이 되고, 미가입자는 이름만 올리는 placeholder다(인증 아님).
// 그룹 정보는 소유자와 확인된 구성원, 초대받은 사람만 볼 수 있다.
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { database } from "../db/database.mjs";
import { auth, fail, invalid, nowIso, peerUser } from "../auth/core.mjs";
import { graph } from "../graph/index.mjs";

export const GROUP_KIND_SUGGESTIONS = ["가족", "학교", "학급", "회사", "동호회", "팬클럽", "기타"];
const MAX_MEMBERS = 5000;

const text = (value) => (typeof value === "string" ? value.trim() : "");
const groupById = database.prepare("SELECT * FROM groups WHERE id = ?");
const membership = database.prepare("SELECT * FROM group_members WHERE group_id = ? AND user_id = ?");

function access(groupId, userId) {
  const group = groupById.get(groupId);
  if (!group) return { error: [404, "not_found", "그룹 없음"] };
  const mine = membership.get(group.id, userId);
  const isOwner = group.owner_user_id === userId;
  if (!isOwner && !["confirmed", "invited"].includes(mine?.status)) return { error: [404, "not_found", "그룹 없음"] };
  return { group, mine, isOwner };
}

function serializeGroup(group, userId) {
  const mine = membership.get(group.id, userId);
  const counts = database.prepare(`SELECT
      SUM(status = 'confirmed') AS confirmed, SUM(status = 'invited') AS invited, SUM(status = 'placeholder') AS placeholders
      FROM group_members WHERE group_id = ?`).get(group.id);
  return {
    id: group.id, name: group.name, kind: group.kind, description: group.description,
    ownerId: group.owner_user_id, isOwner: group.owner_user_id === userId,
    myStatus: mine?.status ?? null, myRole: mine?.role ?? null,
    counts: { confirmed: counts.confirmed ?? 0, invited: counts.invited ?? 0, placeholders: counts.placeholders ?? 0 },
    createdAt: group.created_at, updatedAt: group.updated_at,
  };
}

function members(groupId) {
  return database.prepare(`SELECT m.*, u.email, u.display_name, u.avatar, u.status AS user_status FROM group_members m
    LEFT JOIN users u ON u.id = m.user_id
    WHERE m.group_id = ? AND m.status <> 'declined' ORDER BY m.status = 'confirmed' DESC, m.created_at`).all(groupId)
    .filter((row) => !row.user_id || row.user_status === "active")
    .map((row) => ({
      id: row.id, status: row.status, role: row.role, createdAt: row.created_at, confirmedAt: row.confirmed_at,
      user: row.user_id ? peerUser({ id: row.user_id, email: row.email, display_name: row.display_name, avatar: row.avatar }) : null,
      name: row.user_id ? row.display_name : row.placeholder_name,
    }));
}

export function createGroupsRouter({ io }) {
  const router = Router();
  const notify = (userIds, payload) => userIds.forEach((userId) => io.to(`user:${userId}`).emit("group:updated", payload));
  const memberIds = (groupId) => database.prepare("SELECT user_id FROM group_members WHERE group_id = ? AND user_id IS NOT NULL").all(groupId).map((row) => row.user_id);

  router.get("/groups", auth, (request, response) => {
    const rows = database.prepare(`SELECT g.* FROM groups g WHERE g.owner_user_id = ?
      UNION SELECT g.* FROM groups g JOIN group_members m ON m.group_id = g.id
        WHERE m.user_id = ? AND m.status IN ('confirmed', 'invited')
      ORDER BY created_at DESC`).all(request.user.id, request.user.id);
    response.json({ groups: rows.map((group) => serializeGroup(group, request.user.id)), kindSuggestions: GROUP_KIND_SUGGESTIONS });
  });

  router.post("/groups", auth, async (request, response) => {
    const name = text(request.body?.name);
    const kind = text(request.body?.kind) || "기타";
    const description = text(request.body?.description);
    if (name.length < 1 || name.length > 40) return invalid(response, "그룹 이름은 1~40자입니다");
    if (kind.length > 20) return invalid(response, "그룹 종류는 20자 이하입니다");
    if (description.length > 200) return invalid(response, "설명은 200자 이하입니다");
    const now = nowIso();
    const group = database.transaction(() => {
      const row = database.prepare(`INSERT INTO groups(id, owner_user_id, name, kind, description, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`).get(randomUUID(), request.user.id, name, kind, description || null, now, now);
      // 만든 사람은 바로 확인된 구성원이다.
      database.prepare(`INSERT INTO group_members(id, group_id, user_id, role, status, invited_by, created_at, confirmed_at)
        VALUES (?, ?, ?, '만든 사람', 'confirmed', ?, ?, ?)`).run(randomUUID(), row.id, request.user.id, request.user.id, now, now);
      return row;
    })();
    await graph.syncGroup(group.id);
    response.status(201).json(serializeGroup(group, request.user.id));
  });

  router.get("/groups/:id", auth, (request, response) => {
    const { group, error } = access(request.params.id, request.user.id);
    if (error) return fail(response, ...error);
    response.json({ ...serializeGroup(group, request.user.id), members: members(group.id) });
  });

  router.patch("/groups/:id", auth, async (request, response) => {
    const { group, isOwner, error } = access(request.params.id, request.user.id);
    if (error) return fail(response, ...error);
    if (!isOwner) return fail(response, 403, "forbidden", "그룹을 만든 사람만 바꿀 수 있습니다");
    const name = request.body?.name === undefined ? group.name : text(request.body.name);
    const kind = request.body?.kind === undefined ? group.kind : text(request.body.kind) || "기타";
    const description = request.body?.description === undefined ? group.description : text(request.body.description) || null;
    if (name.length < 1 || name.length > 40 || kind.length > 20 || (description ?? "").length > 200) return invalid(response, "그룹 이름 1~40자, 종류 20자, 설명 200자 이하입니다");
    const row = database.prepare("UPDATE groups SET name = ?, kind = ?, description = ?, updated_at = ? WHERE id = ? RETURNING *")
      .get(name, kind, description, nowIso(), group.id);
    await graph.syncGroup(group.id);
    notify(memberIds(group.id), { groupId: group.id });
    response.json(serializeGroup(row, request.user.id));
  });

  router.delete("/groups/:id", auth, async (request, response) => {
    const { group, isOwner, error } = access(request.params.id, request.user.id);
    if (error) return fail(response, ...error);
    if (!isOwner) return fail(response, 403, "forbidden", "그룹을 만든 사람만 지울 수 있습니다");
    const affected = memberIds(group.id);
    database.prepare("DELETE FROM groups WHERE id = ?").run(group.id);
    await graph.syncGroup(group.id);
    notify(affected, { groupId: group.id, deleted: true });
    response.json({ ok: true });
  });

  // 구성원 추가: userId면 초대(수락 필요), name이면 미가입자 이름 올리기.
  router.post("/groups/:id/members", auth, async (request, response) => {
    const { group, mine, isOwner, error } = access(request.params.id, request.user.id);
    if (error) return fail(response, ...error);
    if (!isOwner && mine?.status !== "confirmed") return fail(response, 403, "forbidden", "확인된 구성원만 초대할 수 있습니다");
    const role = text(request.body?.role) || null;
    if (role && role.length > 20) return invalid(response, "역할은 20자 이하입니다");
    const total = database.prepare("SELECT COUNT(*) AS count FROM group_members WHERE group_id = ? AND status <> 'declined'").get(group.id).count;
    if (total >= MAX_MEMBERS) return invalid(response, `한 그룹에는 ${MAX_MEMBERS}명까지 올릴 수 있습니다`);
    const now = nowIso();
    if (typeof request.body?.userId === "string") {
      const target = database.prepare("SELECT * FROM users WHERE id = ? AND status = 'active'").get(request.body.userId);
      if (!target) return fail(response, 404, "not_found", "대상 사용자 없음");
      const existing = membership.get(group.id, target.id);
      if (existing && existing.status !== "declined") return invalid(response, "이미 초대했거나 구성원인 사람입니다");
      if (existing) database.prepare("UPDATE group_members SET status = 'invited', role = ?, invited_by = ?, created_at = ?, confirmed_at = NULL WHERE id = ?").run(role, request.user.id, now, existing.id);
      else database.prepare(`INSERT INTO group_members(id, group_id, user_id, role, status, invited_by, created_at) VALUES (?, ?, ?, ?, 'invited', ?, ?)`)
        .run(randomUUID(), group.id, target.id, role, request.user.id, now);
      notify([target.id], { groupId: group.id, invited: true });
    } else {
      const name = text(request.body?.name);
      if (name.length < 1 || name.length > 32) return invalid(response, "초대할 가입자 또는 이름(1~32자)이 필요합니다");
      database.prepare(`INSERT INTO group_members(id, group_id, placeholder_name, role, status, invited_by, created_at) VALUES (?, ?, ?, ?, 'placeholder', ?, ?)`)
        .run(randomUUID(), group.id, name, role, request.user.id, now);
    }
    response.status(201).json({ ...serializeGroup(group, request.user.id), members: members(group.id) });
  });

  router.patch("/groups/:id/members/:memberId/respond", auth, async (request, response) => {
    const action = request.body?.action;
    if (!["accept", "decline"].includes(action)) return invalid(response, "참여 또는 거절만 고를 수 있습니다");
    const row = database.prepare("SELECT * FROM group_members WHERE id = ? AND group_id = ?").get(request.params.memberId, request.params.id);
    if (!row || row.user_id !== request.user.id) return fail(response, 404, "not_found", "초대 없음");
    if (row.status !== "invited") return invalid(response, "이미 처리된 초대입니다");
    database.prepare("UPDATE group_members SET status = ?, confirmed_at = ? WHERE id = ?")
      .run(action === "accept" ? "confirmed" : "declined", action === "accept" ? nowIso() : null, row.id);
    await graph.syncGroup(row.group_id);
    notify(memberIds(row.group_id), { groupId: row.group_id });
    response.json({ ok: true, status: action === "accept" ? "confirmed" : "declined" });
  });

  // 구성원 빼기: 만든 사람은 누구든, 본인은 자기 자신(그룹 나가기)만.
  router.delete("/groups/:id/members/:memberId", auth, async (request, response) => {
    const { group, isOwner, error } = access(request.params.id, request.user.id);
    if (error) return fail(response, ...error);
    const row = database.prepare("SELECT * FROM group_members WHERE id = ? AND group_id = ?").get(request.params.memberId, group.id);
    if (!row) return fail(response, 404, "not_found", "구성원 없음");
    if (!isOwner && row.user_id !== request.user.id) return fail(response, 403, "forbidden", "권한 없음");
    if (row.user_id === group.owner_user_id) return invalid(response, "만든 사람은 나갈 수 없습니다. 그룹을 지우세요");
    database.prepare("DELETE FROM group_members WHERE id = ?").run(row.id);
    await graph.syncGroup(group.id);
    notify([...memberIds(group.id), ...(row.user_id ? [row.user_id] : [])], { groupId: group.id });
    response.json({ ok: true });
  });

  return router;
}
