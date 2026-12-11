import { randomUUID } from "node:crypto";
import { Router } from "express";
import { database } from "../db/database.mjs";
import { attachCallSignaling, iceServers } from "./calls.mjs";
import { graph } from "../graph/index.mjs";
import { auth, hash, invalid, nowIso, originAllowed, peerUser, publicUser, sessionUser, userFromAccessToken } from "../auth/core.mjs";

const statements = {
  userById: database.prepare("SELECT * FROM users WHERE id = ?"),
  userByEmail: database.prepare("SELECT * FROM users WHERE email = ? COLLATE NOCASE"),
  member: database.prepare("SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?"),
  memberships: database.prepare("SELECT conversation_id FROM conversation_members WHERE user_id = ?"),
  deleteExpiredSessions: database.prepare("DELETE FROM sessions WHERE expires_at <= ?"),
};

// Bound retained state: expired sessions are swept periodically.
setInterval(() => statements.deleteExpiredSessions.run(nowIso()), 10 * 60 * 1000).unref();

export function allowSocketRequest(trustProxy) {
  return (request, callback) => {
    const forwarded = trustProxy ? String(request.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() : "";
    const secure = forwarded ? forwarded === "https" : Boolean(request.socket?.encrypted);
    callback(null, originAllowed(request.headers.origin, request.headers.host, secure));
  };
}

// Socket handshakes authenticate like HTTP: a Bearer token (auth.token) or the session cookie.
export function socketUser(handshake) {
  const token = typeof handshake.auth?.token === "string" ? handshake.auth.token : "";
  const user = token ? userFromAccessToken(token) : sessionUser(handshake.headers.cookie);
  if (!user) return null;
  return { id: user.id, email: user.email, tokenHash: user.token_hash ?? (token ? hash(token) : null) };
}

export function createSelfConversation(user) {
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  database.prepare("INSERT INTO conversations(id, kind, title, created_by, created_at) VALUES (?, 'self', '나에게 보내기', ?, ?)")
    .run(id, user.id, createdAt);
  database.prepare("INSERT INTO conversation_members(conversation_id, user_id, joined_at) VALUES (?, ?, ?)")
    .run(id, user.id, createdAt);
}

function listConversations(userId) {
  return database.prepare(`
    SELECT c.id, c.kind, c.title, c.created_at,
      COUNT(DISTINCT all_members.user_id) AS member_count,
      last.body AS last_message, last.created_at AS last_message_at, last.sender_id AS last_sender_id,
      COALESCE((SELECT COUNT(*) FROM messages unread
        WHERE unread.conversation_id = c.id AND unread.deleted_at IS NULL
          AND (
            own.last_read_message_id IS NULL
            OR unread.created_at > COALESCE((
              SELECT read_message.created_at FROM messages read_message
              WHERE read_message.id = own.last_read_message_id
            ), '')
            OR (unread.created_at = (
              SELECT read_message.created_at FROM messages read_message
              WHERE read_message.id = own.last_read_message_id
            ) AND unread.id > own.last_read_message_id)
          )
          AND unread.sender_id <> ?), 0) AS unread_count,
      (SELECT MAX(read_message.created_at) FROM conversation_members peer
        JOIN messages read_message ON read_message.id = peer.last_read_message_id
        WHERE peer.conversation_id = c.id AND peer.user_id <> ?) AS peer_read_at,
      (SELECT GROUP_CONCAT(u.email, char(31)) FROM conversation_members cm
        JOIN users u ON u.id = cm.user_id
        WHERE cm.conversation_id = c.id AND cm.user_id <> ?) AS other_emails,
      (SELECT GROUP_CONCAT(u.display_name, char(31)) FROM conversation_members cm
        JOIN users u ON u.id = cm.user_id
        WHERE cm.conversation_id = c.id AND cm.user_id <> ?) AS other_names
    FROM conversations c
    JOIN conversation_members own ON own.conversation_id = c.id AND own.user_id = ?
    JOIN conversation_members all_members ON all_members.conversation_id = c.id
    LEFT JOIN messages last ON last.id = (
      SELECT newest.id FROM messages newest WHERE newest.conversation_id = c.id AND newest.deleted_at IS NULL
      ORDER BY newest.created_at DESC, newest.id DESC LIMIT 1
    )
    GROUP BY c.id
    ORDER BY COALESCE(last.created_at, c.created_at) DESC
  `).all(userId, userId, userId, userId, userId).map((item) => ({
    id: item.id,
    kind: item.kind,
    title: item.title,
    memberCount: item.member_count,
    lastMessage: item.last_message ?? "대화를 시작해 보세요",
    lastMessageAt: item.last_message_at ?? item.created_at,
    lastSenderId: item.last_sender_id,
    unreadCount: item.unread_count,
    // Latest message timestamp any other member has read; null when unknown or never read.
    peerReadAt: item.peer_read_at ?? null,
    members: item.other_emails?.split(String.fromCharCode(31)).map((email, index) => ({
      email,
      displayName: item.other_names?.split(String.fromCharCode(31))[index] ?? email,
    })) ?? [],
  }));
}

function memberConversation(request, response, next) {
  const conversation = database.prepare("SELECT id, kind, title FROM conversations WHERE id = ?")
    .get(request.params.conversationId);
  if (!conversation || !statements.member.get(conversation.id, request.user.id)) {
    response.status(404).json({ error: { code: "not_found", message: "대화를 찾을 수 없습니다." } });
    return;
  }
  request.conversation = conversation;
  next();
}

export function createApiRouter(io) {
  const router = Router();


  router.patch("/auth/profile", auth, (request, response) => {
    const displayName = String(request.body?.displayName ?? "").trim();
    if (displayName.length < 1 || displayName.length > 32) return invalid(response, "이름은 1~32자로 입력해 주세요.");
    database.prepare("UPDATE users SET display_name = ? WHERE id = ?").run(displayName, request.user.id);
    graph.syncUser(request.user.id);
    const updated = statements.userById.get(request.user.id);
    response.json({ user: publicUser(updated) });
  });
  router.get("/users", auth, (request, response) => {
    const term = String(request.query.q ?? "").trim().slice(0, 80);
    if (term.length < 2) return response.json({ users: [] });
    const escaped = term.replace(/[!%_]/gu, "!$&");
    const users = database.prepare(`
      SELECT id, email, display_name, avatar FROM users
      WHERE id <> ? AND status = 'active' AND (email LIKE ? ESCAPE '!' OR display_name LIKE ? ESCAPE '!')
      ORDER BY display_name COLLATE NOCASE LIMIT 30
    `).all(request.user.id, `%${escaped}%`, `%${escaped}%`);
    response.json({ users: users.map(peerUser) });
  });

  router.get("/rtc-config", auth, (_request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.json({ iceServers });
  });

  router.get("/conversations", auth, (request, response) => response.json({ conversations: listConversations(request.user.id) }));
  router.post("/conversations", auth, (request, response) => {
    const title = String(request.body?.title ?? "").trim().slice(0, 80);
    const emails = Array.isArray(request.body?.memberEmails)
      ? [...new Set(request.body.memberEmails.map((email) => String(email).trim().toLowerCase()))].filter((email) => email && email !== request.user.email)
      : [];
    if (emails.length < 1 || emails.length > 49) return invalid(response, "대화 상대 이메일을 1~49개 선택해 주세요.");
    if (emails.some((email) => email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email))) return invalid(response, "대화 상대 이메일 형식이 올바르지 않습니다.");
    const members = emails.map((email) => statements.userByEmail.get(email));
    if (members.some((member) => !member)) {
      response.status(404).json({ error: { code: "member_not_found", message: "등록된 대화 상대를 찾을 수 없습니다." } });
      return;
    }
    if (members.length === 1) {
      const existing = database.prepare(`
        SELECT c.id FROM conversations c
        JOIN conversation_members mine ON mine.conversation_id = c.id AND mine.user_id = ?
        JOIN conversation_members other ON other.conversation_id = c.id AND other.user_id = ?
        WHERE c.kind = 'direct'
          AND (SELECT COUNT(*) FROM conversation_members count_members WHERE count_members.conversation_id = c.id) = 2 LIMIT 1
      `).get(request.user.id, members[0].id);
      if (existing) return response.json({ conversation: listConversations(request.user.id).find((item) => item.id === existing.id) });
    }
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const kind = members.length === 1 ? "direct" : "group";
    const conversationTitle = kind === "group" ? title || members.map((member) => member.display_name).join(", ") : null;
    const create = database.transaction(() => {
      database.prepare("INSERT INTO conversations(id, kind, title, created_by, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(id, kind, conversationTitle, request.user.id, createdAt);
      const insertMember = database.prepare("INSERT INTO conversation_members(conversation_id, user_id, joined_at) VALUES (?, ?, ?)");
      insertMember.run(id, request.user.id, createdAt);
      members.forEach((member) => insertMember.run(id, member.id, createdAt));
    });
    create();
    const conversation = listConversations(request.user.id).find((item) => item.id === id);
    [request.user.id, ...members.map((member) => member.id)].forEach((userId) => {
      io.in(`user:${userId}`).socketsJoin(`conversation:${id}`);
      io.to(`user:${userId}`).emit("conversation:new", conversation);
    });
    response.status(201).json({ conversation });
  });

  router.get("/conversations/:conversationId/messages", auth, memberConversation, (request, response) => {
    const limitValue = Number.parseInt(String(request.query.limit ?? "50"), 10);
    const limit = Number.isInteger(limitValue) ? Math.min(Math.max(limitValue, 1), 100) : 50;
    const before = String(request.query.before ?? "");
    let rows;
    if (before) {
      const cursor = database.prepare("SELECT id, created_at FROM messages WHERE id = ? AND conversation_id = ?")
        .get(before, request.conversation.id);
      if (!cursor) return invalid(response, "메시지 페이지 커서가 올바르지 않습니다.");
      rows = database.prepare(`
        SELECT m.id, m.conversation_id, m.sender_id, u.display_name AS sender_name, m.body, m.created_at
        FROM messages m JOIN users u ON u.id = m.sender_id
        WHERE m.conversation_id = ? AND m.deleted_at IS NULL
          AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))
        ORDER BY m.created_at DESC, m.id DESC LIMIT ?
      `).all(request.conversation.id, cursor.created_at, cursor.created_at, cursor.id, limit);
    } else {
      rows = database.prepare(`
        SELECT m.id, m.conversation_id, m.sender_id, u.display_name AS sender_name, m.body, m.created_at
        FROM messages m JOIN users u ON u.id = m.sender_id
        WHERE m.conversation_id = ? AND m.deleted_at IS NULL
        ORDER BY m.created_at DESC, m.id DESC LIMIT ?
      `).all(request.conversation.id, limit);
    }
    response.json({ messages: rows.reverse().map((message) => ({
      id: message.id,
      conversationId: message.conversation_id,
      senderId: message.sender_id,
      senderName: message.sender_name,
      body: message.body,
      createdAt: message.created_at,
    })) });
  });

  router.post("/conversations/:conversationId/messages", auth, memberConversation, (request, response) => {
    const body = String(request.body?.body ?? "").trim();
    if (body.length < 1 || body.length > 4000) return invalid(response, "메시지는 1~4000자로 입력해 주세요.");
    response.status(201).json({ message: postMessage(io, request.conversation.id, request.user, body) });
  });

  router.post("/conversations/:conversationId/read", auth, memberConversation, (request, response) => {
    markConversationRead(io, request.conversation.id, request.user.id);
    response.status(204).end();
  });

  return router;
}

// Message writes are shared by the 헬스케어커넥트 API, the Connect-pass /chat API and the
// /chat socket namespace, so every client sees the same realtime events.
export function postMessage(io, conversationId, sender, body) {
  const message = {
    id: randomUUID(),
    conversationId,
    senderId: sender.id,
    senderName: sender.display_name,
    body,
    createdAt: nowIso(),
  };
  database.transaction(() => {
    database.prepare("INSERT INTO messages(id, conversation_id, sender_id, body, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(message.id, message.conversationId, message.senderId, message.body, message.createdAt);
    database.prepare("UPDATE conversation_members SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?")
      .run(message.id, message.conversationId, message.senderId);
  })();
  io.to(`conversation:${conversationId}`).emit("message:new", message);
  const passMessage = { id: message.id, senderId: message.senderId, text: message.body, createdAt: message.createdAt };
  io.of("/chat").to(`conv:${conversationId}`).emit("message:new", { conversationId, message: passMessage });
  for (const { user_id: userId } of database.prepare("SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id <> ?").all(conversationId, sender.id)) {
    io.of("/chat").to(`user:${userId}`).emit("message:notify", {
      conversationId, from: { id: sender.id, email: sender.email }, preview: body.slice(0, 80),
    });
  }
  return message;
}

// Moves the reader's cursor to the newest message; returns how many messages it newly covered.
export function markConversationRead(io, conversationId, userId) {
  const unread = listConversations(userId).find((item) => item.id === conversationId)?.unreadCount ?? 0;
  const latest = database.prepare(`SELECT id, created_at FROM messages WHERE conversation_id = ? AND deleted_at IS NULL
    ORDER BY created_at DESC, id DESC LIMIT 1`).get(conversationId);
  database.prepare("UPDATE conversation_members SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?")
    .run(latest?.id ?? null, conversationId, userId);
  io.to(`conversation:${conversationId}`).emit("conversation:read", { conversationId, userId, readAt: latest?.created_at ?? null });
  io.of("/chat").to(`conv:${conversationId}`).emit("message:read", { conversationId, readerId: userId, count: unread });
  return unread;
}

export function deleteMessage(io, message) {
  // The text is wiped, not just hidden, matching Connect-pass.
  database.prepare("UPDATE messages SET deleted_at = ?, body = '(삭제된 메시지입니다)' WHERE id = ?").run(nowIso(), message.id);
  io.to(`conversation:${message.conversation_id}`).emit("message:deleted", { conversationId: message.conversation_id, messageId: message.id });
}

export { listConversations };

export function attachRealtime(io) {
  io.use((socket, next) => {
    const user = socketUser(socket.handshake);
    if (!user) return next(new Error("unauthorized"));
    socket.data.userId = user.id;
    socket.data.tokenHash = user.tokenHash;
    next();
  });
  io.on("connection", (socket) => {
    socket.join(`user:${socket.data.userId}`);
    const rooms = statements.memberships.all(socket.data.userId).map(({ conversation_id }) => `conversation:${conversation_id}`);
    socket.join(rooms);
    socket.on("conversation:join", (conversationId) => {
      if (typeof conversationId !== "string" || conversationId.length > 64) return;
      if (statements.member.get(conversationId, socket.data.userId)) socket.join(`conversation:${conversationId}`);
    });
    // Typing state is transient: relayed to the other members, never stored.
    socket.on("typing", (data) => {
      const conversationId = data?.conversationId;
      if (typeof conversationId !== "string" || !statements.member.get(conversationId, socket.data.userId)) return;
      const payload = { conversationId, userId: socket.data.userId, isTyping: Boolean(data.isTyping) };
      socket.to(`conversation:${conversationId}`).emit("typing", payload);
      io.of("/chat").to(`conv:${conversationId}`).emit("typing", payload);
    });
    attachCallSignaling(io, socket);
  });
}

