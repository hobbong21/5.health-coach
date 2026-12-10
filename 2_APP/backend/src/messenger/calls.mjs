// 1:1 voice-call signaling for the messenger. Media flows browser-to-browser
// over WebRTC; this module only relays offers/answers/ICE candidates and owns
// the in-memory call state.
import { randomUUID } from "node:crypto";
import { database } from "../db/database.mjs";

const statements = {
  member: database.prepare("SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?"),
  userById: database.prepare("SELECT * FROM users WHERE id = ?"),
};

// ICE servers are operator configuration, parsed once at startup. Without them,
// calls only connect where browsers can reach each other directly (same host/LAN).
function parseIceServers(raw) {
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("GPASS_ICE_SERVERS must be a JSON array.");
  return parsed.map((server) => {
    const urls = Array.isArray(server?.urls) ? server.urls : [server?.urls];
    if (urls.length < 1 || urls.some((url) => typeof url !== "string" || !/^(stun|turns?):/u.test(url)))
      throw new Error("GPASS_ICE_SERVERS entries need stun:/turn:/turns: urls.");
    return {
      urls,
      ...(typeof server.username === "string" ? { username: server.username } : {}),
      ...(typeof server.credential === "string" ? { credential: server.credential } : {}),
    };
  });
}
export const iceServers = parseIceServers(process.env.GPASS_ICE_SERVERS);

// Call signaling. The server relays offers, answers and ICE candidates between
// exactly two sockets; media never passes through it. Each call is owned by this
// map and removed on hang-up, ring timeout or either party's disconnect.
const CALL_RING_MS = 45_000;
const MAX_CALLS = 500;
const calls = new Map();
const callByUser = new Map();

function readCallId(payload) {
  const callId = payload?.callId;
  return typeof callId === "string" && callId.length <= 64 ? callId : null;
}

// Parse a relayed signal once at the boundary and rebuild it from known fields only.
function readSignal(payload) {
  const description = payload?.description;
  if (description !== undefined) {
    if (!["offer", "answer"].includes(description?.type) || typeof description.sdp !== "string" || description.sdp.length > 16_000) return null;
    return { description: { type: description.type, sdp: description.sdp } };
  }
  const candidate = payload?.candidate;
  if (typeof candidate?.candidate !== "string" || candidate.candidate.length > 1_000) return null;
  const sdpMid = typeof candidate.sdpMid === "string" && candidate.sdpMid.length <= 64 ? candidate.sdpMid : null;
  const sdpMLineIndex = Number.isInteger(candidate.sdpMLineIndex) && candidate.sdpMLineIndex >= 0 && candidate.sdpMLineIndex < 16
    ? candidate.sdpMLineIndex : null;
  return { candidate: { candidate: candidate.candidate, sdpMid, sdpMLineIndex } };
}

function endCall(io, call, reason) {
  if (calls.get(call.id) !== call) return;
  clearTimeout(call.timer);
  calls.delete(call.id);
  callByUser.delete(call.callerId);
  callByUser.delete(call.calleeId);
  const durationMs = call.startedAt ? Date.now() - call.startedAt : 0;
  io.to([`user:${call.callerId}`, `user:${call.calleeId}`]).emit("call:ended", { callId: call.id, reason, durationMs });
}

export function attachCallSignaling(io, socket) {
  const userId = socket.data.userId;
  const reply = (ack, value) => { if (typeof ack === "function") ack(value); };

  socket.on("call:start", async (payload, ack) => {
    const conversationId = payload?.conversationId;
    if (typeof conversationId !== "string" || conversationId.length > 64) return reply(ack, { error: "invalid" });
    const conversation = database.prepare("SELECT kind FROM conversations WHERE id = ?").get(conversationId);
    if (!conversation || !statements.member.get(conversationId, userId)) return reply(ack, { error: "not_found" });
    if (conversation.kind !== "direct") return reply(ack, { error: "unsupported" });
    const peer = database.prepare("SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id <> ?")
      .get(conversationId, userId);
    if (!peer) return reply(ack, { error: "not_found" });
    if (callByUser.has(userId)) return reply(ack, { error: "already_in_call" });
    if (callByUser.has(peer.user_id)) return reply(ack, { error: "busy" });
    if (calls.size >= MAX_CALLS) return reply(ack, { error: "capacity" });
    const peerSockets = await io.in(`user:${peer.user_id}`).fetchSockets();
    if (peerSockets.length === 0) return reply(ack, { error: "offline" });
    // State may have changed while awaiting the socket lookup.
    if (!socket.connected || callByUser.has(userId) || callByUser.has(peer.user_id)) return reply(ack, { error: "busy" });

    const caller = statements.userById.get(userId);
    const call = {
      id: randomUUID(),
      conversationId,
      callerId: userId,
      calleeId: peer.user_id,
      callerSocketId: socket.id,
      calleeSocketId: null,
      startedAt: null,
      timer: null,
    };
    call.timer = setTimeout(() => endCall(io, call, "missed"), CALL_RING_MS);
    calls.set(call.id, call);
    callByUser.set(call.callerId, call.id);
    callByUser.set(call.calleeId, call.id);
    io.to(`user:${call.calleeId}`).emit("call:incoming", {
      callId: call.id,
      conversationId,
      caller: { id: caller.id, displayName: caller.display_name },
    });
    reply(ack, { callId: call.id });
  });

  socket.on("call:accept", (payload, ack) => {
    const call = calls.get(readCallId(payload));
    if (!call || call.calleeId !== userId || call.calleeSocketId) return reply(ack, { error: "not_found" });
    clearTimeout(call.timer);
    call.calleeSocketId = socket.id;
    call.startedAt = Date.now();
    io.to(call.callerSocketId).emit("call:accepted", { callId: call.id });
    // Other tabs of the callee stop ringing.
    io.to(`user:${userId}`).except(socket.id).emit("call:ended", { callId: call.id, reason: "answered_elsewhere", durationMs: 0 });
    reply(ack, { ok: true });
  });

  socket.on("call:signal", (payload) => {
    const call = calls.get(readCallId(payload));
    if (!call?.calleeSocketId) return;
    const target = socket.id === call.callerSocketId ? call.calleeSocketId
      : socket.id === call.calleeSocketId ? call.callerSocketId : null;
    const signal = readSignal(payload);
    if (target && signal) io.to(target).emit("call:signal", { callId: call.id, ...signal });
  });

  socket.on("call:end", (payload) => {
    const call = calls.get(readCallId(payload));
    if (!call) return;
    if (socket.id === call.callerSocketId) endCall(io, call, call.calleeSocketId ? "ended" : "canceled");
    else if (socket.id === call.calleeSocketId) endCall(io, call, "ended");
    else if (!call.calleeSocketId && userId === call.calleeId) endCall(io, call, "declined");
  });

  socket.on("disconnect", () => {
    const call = calls.get(callByUser.get(userId));
    if (call && (socket.id === call.callerSocketId || socket.id === call.calleeSocketId)) endCall(io, call, "disconnected");
  });
}
