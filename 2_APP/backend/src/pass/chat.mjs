// Connect-pass chat contract (/api/chat/* and the /chat socket namespace),
// served from 헬스케어커넥트 conversations so both UIs share one message history.
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { database } from "../db/database.mjs";
import { auth, fail, invalid, nowIso, peerUser } from "../auth/core.mjs";
import { deleteMessage, listConversations, markConversationRead, postMessage, socketUser } from "../messenger/messenger.mjs";

const statements = {
  conversation: database.prepare("SELECT * FROM conversations WHERE id = ?"),
  member: database.prepare("SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?"),
  others: database.prepare(`SELECT u.* FROM conversation_members cm JOIN users u ON u.id = cm.user_id
    WHERE cm.conversation_id = ? AND cm.user_id <> ?`),
  userById: database.prepare("SELECT * FROM users WHERE id = ?"),
  direct: database.prepare(`SELECT c.id FROM conversations c
    JOIN conversation_members mine ON mine.conversation_id = c.id AND mine.user_id = ?
    JOIN conversation_members other ON other.conversation_id = c.id AND other.user_id = ?
    WHERE c.kind = 'direct' AND (SELECT COUNT(*) FROM conversation_members m WHERE m.conversation_id = c.id) = 2 LIMIT 1`),
};

// Connect-pass returns 404 for a missing room and 403 for a room the viewer is not in.
function accessible(viewerId, conversationId) {
  const conversation = typeof conversationId === "string" ? statements.conversation.get(conversationId) : null;
  if (!conversation) return [404, "not_found", "대화방 없음"];
  if (!statements.member.get(conversation.id, viewerId)) return [403, "forbidden", "접근 권한 없음"];
  return conversation;
}

// item is a listConversations() row; lastSenderId is null when the room has no messages.
function summary(viewerId, item) {
  const hasMessages = Boolean(item.lastSenderId);
  return {
    id: item.id,
    other: peerUser(statements.others.get(item.id, viewerId)),
    lastMessage: hasMessages ? item.lastMessage.slice(0, 140) : null,
    lastAt: hasMessages ? item.lastMessageAt : null,
    unread: item.unreadCount,
  };
}
const itemFor = (viewerId, conversationId) => listConversations(viewerId).find((entry) => entry.id === conversationId);

function openDirect(io, viewerId, otherId) {
  const existing = statements.direct.get(viewerId, otherId);
  if (existing) return statements.conversation.get(existing.id);
  const id = randomUUID();
  const createdAt = nowIso();
  database.transaction(() => {
    database.prepare("INSERT INTO conversations(id, kind, title, created_by, created_at) VALUES (?, 'direct', NULL, ?, ?)").run(id, viewerId, createdAt);
    const insert = database.prepare("INSERT INTO conversation_members(conversation_id, user_id, joined_at) VALUES (?, ?, ?)");
    insert.run(id, viewerId, createdAt);
    insert.run(id, otherId, createdAt);
  })();
  for (const userId of [viewerId, otherId]) {
    io.in(`user:${userId}`).socketsJoin(`conversation:${id}`);
    io.to(`user:${userId}`).emit("conversation:new", listConversations(userId).find((item) => item.id === id));
  }
  return statements.conversation.get(id);
}

function readMessages(viewerId, conversationId, cursorId, limitValue) {
  const limit = Math.min(Number.isInteger(limitValue) && limitValue > 0 ? limitValue : 50, 100);
  const cursor = cursorId ? database.prepare("SELECT id, created_at FROM messages WHERE id = ? AND conversation_id = ?").get(cursorId, conversationId) : null;
  const rows = database.prepare(`SELECT id, sender_id, body, created_at FROM messages
    WHERE conversation_id = ? AND deleted_at IS NULL
    ${cursor ? "AND (created_at < ? OR (created_at = ? AND id < ?))" : ""}
    ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(conversationId, ...(cursor ? [cursor.created_at, cursor.created_at, cursor.id] : []), limit + 1);
  const page = rows.slice(0, limit);
  return {
    messages: page.reverse().map((row) => ({ id: row.id, senderId: row.sender_id, text: row.body, createdAt: row.created_at, isMine: row.sender_id === viewerId })),
    nextCursor: rows.length > limit ? page[0].id : null,
  };
}

const validText = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 2000;

export function createPassChatRouter({ io }) {
  const router = Router();

  router.get("/chat/conversations", auth, (request, response) => {
    const rows = listConversations(request.user.id).filter((item) => item.kind === "direct");
    response.json(rows.map((item) => summary(request.user.id, item)));
  });
  router.post("/chat/conversations/open", auth, (request, response) => {
    const otherId = request.body?.userId;
    if (typeof otherId !== "string") return invalid(response, "대화 상대(userId)가 필요합니다");
    if (otherId === request.user.id) return fail(response, 403, "forbidden", "자기 자신과 대화 불가");
    const other = statements.userById.get(otherId);
    if (!other || other.status !== "active") return fail(response, 404, "not_found", "사용자 없음");
    const conversation = openDirect(io, request.user.id, otherId);
    const [userAId, userBId] = [request.user.id, otherId].sort();
    const item = summary(request.user.id, itemFor(request.user.id, conversation.id));
    response.status(201).json({ id: conversation.id, userAId, userBId, lastMessage: item.lastMessage, lastAt: item.lastAt, createdAt: conversation.created_at });
  });
  router.get("/chat/conversations/:id", auth, (request, response) => {
    const conversation = accessible(request.user.id, request.params.id);
    if (Array.isArray(conversation)) return fail(response, ...conversation);
    const { unread: _unread, ...item } = summary(request.user.id, itemFor(request.user.id, conversation.id));
    response.json(item);
  });
  router.get("/chat/conversations/:id/messages", auth, (request, response) => {
    const conversation = accessible(request.user.id, request.params.id);
    if (Array.isArray(conversation)) return fail(response, ...conversation);
    const cursor = typeof request.query.cursor === "string" ? request.query.cursor : null;
    response.json(readMessages(request.user.id, conversation.id, cursor, Number.parseInt(String(request.query.limit ?? "50"), 10)));
  });
  router.post("/chat/conversations/:id/messages", auth, (request, response) => {
    const conversation = accessible(request.user.id, request.params.id);
    if (Array.isArray(conversation)) return fail(response, ...conversation);
    if (!validText(request.body?.text)) return invalid(response, "메시지는 1~2000자입니다");
    const message = postMessage(io, conversation.id, request.user, request.body.text.trim());
    response.status(201).json({ id: message.id, senderId: message.senderId, text: message.body, createdAt: message.createdAt, isMine: true });
  });
  router.post("/chat/conversations/:id/read", auth, (request, response) => {
    const conversation = accessible(request.user.id, request.params.id);
    if (Array.isArray(conversation)) return fail(response, ...conversation);
    response.status(201).json({ ok: true, marked: markConversationRead(io, conversation.id, request.user.id) });
  });
  router.delete("/chat/messages/:messageId", auth, (request, response) => {
    const message = database.prepare("SELECT * FROM messages WHERE id = ?").get(request.params.messageId);
    if (!message || message.deleted_at) return fail(response, 404, "not_found", "메시지 없음");
    if (message.sender_id !== request.user.id) return fail(response, 403, "forbidden", "삭제 권한 없음");
    deleteMessage(io, message);
    response.json({ ok: true });
  });

  return router;
}

// /chat namespace: Connect-pass realtime events. Authenticates with
// handshake.auth.token, an Authorization header, or the session cookie.
export function attachPassChatNamespace(io) {
  const chat = io.of("/chat");
  chat.use((socket, next) => {
    const header = socket.handshake.headers.authorization;
    const token = socket.handshake.auth?.token ?? (typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : undefined);
    const user = socketUser({ ...socket.handshake, auth: { token } });
    if (!user) return next(new Error("인증 실패"));
    socket.data.userId = user.id;
    socket.data.email = user.email;
    socket.data.tokenHash = user.tokenHash;
    next();
  });
  chat.on("connection", (socket) => {
    const userId = socket.data.userId;
    socket.join(`user:${userId}`);
    socket.emit("connected", { ok: true, userId });
    const reply = (ack, value) => { if (typeof ack === "function") ack(value); };
    const guard = (conversationId) => accessible(userId, conversationId);

    socket.on("conversation:join", (data, ack) => {
      const conversation = guard(data?.conversationId);
      if (Array.isArray(conversation)) return reply(ack, { ok: false, message: conversation[2] });
      socket.join(`conv:${conversation.id}`);
      reply(ack, { ok: true, joined: conversation.id });
    });
    socket.on("conversation:leave", (data, ack) => {
      if (typeof data?.conversationId === "string") socket.leave(`conv:${data.conversationId}`);
      reply(ack, { ok: true, left: data?.conversationId });
    });
    socket.on("message:send", (data, ack) => {
      const conversation = guard(data?.conversationId);
      if (Array.isArray(conversation)) return reply(ack, { ok: false, message: conversation[2] });
      if (!validText(data?.text)) return reply(ack, { ok: false, message: "메시지는 1~2000자입니다" });
      const sender = statements.userById.get(userId);
      const message = postMessage(io, conversation.id, sender, data.text.trim());
      reply(ack, { ok: true, messageId: message.id });
    });
    socket.on("message:read", (data, ack) => {
      const conversation = guard(data?.conversationId);
      if (Array.isArray(conversation)) return reply(ack, { ok: false, message: conversation[2] });
      reply(ack, { ok: true, marked: markConversationRead(io, conversation.id, userId) });
    });
    // Typing is transient: relayed to the room, never stored.
    socket.on("typing", (data) => {
      const conversation = guard(data?.conversationId);
      if (Array.isArray(conversation)) return;
      const payload = { conversationId: conversation.id, userId, isTyping: Boolean(data.isTyping) };
      socket.to(`conv:${conversation.id}`).emit("typing", payload);
      io.to(`conversation:${conversation.id}`).emit("typing", payload);
    });
  });
}
