import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { io as createSocket } from "socket.io-client";
import { test } from "node:test";
import { baseUrl, connectSocket, nextEvent, PASSWORD, register, request, sockets, useTestServer } from "./harness.mjs";

useTestServer();

test("registers accounts, protects sessions, persists messages and broadcasts realtime events", async () => {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const first = await register("첫 번째 계정", `first-${suffix}@example.test`);
  const second = await register("두 번째 계정", `second-${suffix}@example.test`);

  const me = await request("/api/auth/me", { cookie: first.cookie });
  assert.equal(me.response.status, 200);
  assert.equal(me.payload.user.id, first.user.id);

  const duplicate = await request("/api/auth/signup", {
    method: "POST",
    body: { email: first.user.email, phone: "010-9999-0000", password: PASSWORD, otp: "000000" },
  });
  assert.equal(duplicate.response.status, 409);

  const created = await request("/api/conversations", {
    method: "POST",
    cookie: first.cookie,
    body: { memberEmails: [second.user.email], title: "" },
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.payload));
  const conversationId = created.payload.conversation.id;
  const repeated = await request("/api/conversations", {
    method: "POST",
    cookie: first.cookie,
    body: { memberEmails: [second.user.email] },
  });
  assert.equal(repeated.payload.conversation.id, conversationId, "Direct conversation creation should be idempotent");

  const secondSocket = await connectSocket(second.cookie);
  const messageEvent = once(secondSocket, "message:new");
  const sent = await request(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    cookie: first.cookie,
    body: { body: "실시간 백엔드 테스트 메시지" },
  });
  assert.equal(sent.response.status, 201, JSON.stringify(sent.payload));
  const [broadcast] = await Promise.race([
    messageEvent,
    delay(5000).then(() => Promise.reject(new Error("Socket.IO message broadcast timed out"))),
  ]);
  assert.equal(broadcast.id, sent.payload.message.id);

  const received = await request(`/api/conversations/${conversationId}/messages`, { cookie: second.cookie });
  assert.equal(received.payload.messages.at(-1).body, "실시간 백엔드 테스트 메시지");
  const inbox = await request("/api/conversations", { cookie: second.cookie });
  assert.equal(inbox.payload.conversations.find(({ id }) => id === conversationId).unreadCount, 1);

  const before = await request("/api/conversations", { cookie: first.cookie });
  assert.equal(before.payload.conversations.find(({ id }) => id === conversationId).peerReadAt, null,
    "A message nobody else has read must not report a peer read time");
  const firstSocket = await connectSocket(first.cookie);
  const readEvent = once(firstSocket, "conversation:read");
  const read = await request(`/api/conversations/${conversationId}/read`, { method: "POST", cookie: second.cookie, body: {} });
  assert.equal(read.response.status, 204);
  const [readBroadcast] = await Promise.race([
    readEvent,
    delay(5000).then(() => Promise.reject(new Error("Socket.IO read broadcast timed out"))),
  ]);
  assert.equal(readBroadcast.userId, second.user.id);
  assert.equal(readBroadcast.readAt, sent.payload.message.createdAt);
  const afterRead = await request("/api/conversations", { cookie: first.cookie });
  assert.equal(afterRead.payload.conversations.find(({ id }) => id === conversationId).peerReadAt, sent.payload.message.createdAt);
  const secondInbox = await request("/api/conversations", { cookie: second.cookie });
  assert.equal(secondInbox.payload.conversations.find(({ id }) => id === conversationId).unreadCount, 0);

  const stranger = await register("제삼자", `third-${suffix}@example.test`);
  const forbidden = await request(`/api/conversations/${conversationId}/messages`, { cookie: stranger.cookie });
  assert.equal(forbidden.response.status, 404, "Non-members must not read a conversation");

  const profile = await request("/api/auth/profile", {
    method: "PATCH",
    cookie: first.cookie,
    body: { displayName: "변경된 이름" },
  });
  assert.equal(profile.payload.user.displayName, "변경된 이름");

  const disconnected = once(firstSocket, "disconnect");
  const logout = await request("/api/auth/logout", { method: "POST", cookie: first.cookie, body: {} });
  assert.equal(logout.response.status, 200);
  const [reason] = await Promise.race([
    disconnected,
    delay(5000).then(() => Promise.reject(new Error("Logout did not close the session's socket"))),
  ]);
  assert.equal(reason, "io server disconnect");
  assert.equal(secondSocket.connected, true, "Other accounts' sockets must stay connected");
  const expired = await request("/api/auth/me", { cookie: first.cookie });
  assert.equal(expired.response.status, 401, "A logged-out session must not authenticate");
});

test("rejects cross-origin API requests and realtime handshakes", async () => {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const account = await register("출처 검사", `origin-${suffix}@example.test`);
  const api = await fetch(`${baseUrl}/api/conversations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: account.cookie, Origin: "https://attacker.example" },
    body: JSON.stringify({ memberEmails: ["nobody@example.test"] }),
  });
  assert.equal(api.status, 403);

  const socket = createSocket(baseUrl, {
    extraHeaders: { Cookie: account.cookie, Origin: "https://attacker.example" },
    reconnection: false,
    transports: ["websocket"],
  });
  sockets.push(socket);
  const outcome = await Promise.race([
    once(socket, "connect").then(() => "connected"),
    once(socket, "connect_error").then(() => "rejected"),
    delay(5000).then(() => "timeout"),
  ]);
  assert.equal(outcome, "rejected");

  const sameOrigin = await connectSocket(account.cookie);
  assert.equal(sameOrigin.connected, true, "Clients without a foreign Origin must still connect");
});

test("relays one-to-one call signaling and ends calls on hang-up or disconnect", async () => {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const caller = await register("발신자", `caller-${suffix}@example.test`);
  const callee = await register("수신자", `callee-${suffix}@example.test`);
  const outsider = await register("외부인", `outsider-${suffix}@example.test`);
  const direct = await request("/api/conversations", {
    method: "POST",
    cookie: caller.cookie,
    body: { memberEmails: [callee.user.email] },
  });
  const conversationId = direct.payload.conversation.id;

  const rtc = await request("/api/rtc-config", { cookie: caller.cookie });
  assert.deepEqual(rtc.payload, { iceServers: [] });
  assert.equal((await request("/api/rtc-config")).response.status, 401);

  const callerSocket = await connectSocket(caller.cookie);
  const offline = await callerSocket.timeout(5000).emitWithAck("call:start", { conversationId });
  assert.deepEqual(offline, { error: "offline" }, "Calling a peer with no connected socket must fail honestly");

  const calleeSocket = await connectSocket(callee.cookie);
  const calleeOtherTab = await connectSocket(callee.cookie);
  const outsiderSocket = await connectSocket(outsider.cookie);
  const notMember = await outsiderSocket.timeout(5000).emitWithAck("call:start", { conversationId });
  assert.deepEqual(notMember, { error: "not_found" });

  const selfConversation = (await request("/api/conversations", { cookie: caller.cookie })).payload.conversations
    .find(({ kind }) => kind === "self");
  const selfCall = await callerSocket.timeout(5000).emitWithAck("call:start", { conversationId: selfConversation.id });
  assert.deepEqual(selfCall, { error: "unsupported" });

  // Ring, then decline.
  let incoming = nextEvent(calleeSocket, "call:incoming");
  const declinedCall = await callerSocket.timeout(5000).emitWithAck("call:start", { conversationId });
  assert.equal(typeof declinedCall.callId, "string");
  assert.equal((await incoming).caller.displayName, "발신자");
  const busy = await callerSocket.timeout(5000).emitWithAck("call:start", { conversationId });
  assert.deepEqual(busy, { error: "already_in_call" });
  let ended = nextEvent(callerSocket, "call:ended");
  calleeSocket.emit("call:end", { callId: declinedCall.callId });
  assert.equal((await ended).reason, "declined");

  // Ring, accept on one tab, relay signals both ways, then hang up.
  incoming = nextEvent(calleeSocket, "call:incoming");
  const { callId } = await callerSocket.timeout(5000).emitWithAck("call:start", { conversationId });
  await incoming;
  const accepted = nextEvent(callerSocket, "call:accepted");
  const otherTabStops = nextEvent(calleeOtherTab, "call:ended", "answered_elsewhere");
  assert.deepEqual(await calleeSocket.timeout(5000).emitWithAck("call:accept", { callId }), { ok: true });
  assert.equal((await accepted).callId, callId);
  assert.equal((await otherTabStops).reason, "answered_elsewhere");
  assert.deepEqual(await calleeOtherTab.timeout(5000).emitWithAck("call:accept", { callId }), { error: "not_found" });

  const offer = nextEvent(calleeSocket, "call:signal", "offer relay");
  callerSocket.emit("call:signal", { callId, description: { type: "offer", sdp: "v=0 test", extra: "dropped" } });
  assert.deepEqual(await offer, { callId, description: { type: "offer", sdp: "v=0 test" } });
  const candidate = nextEvent(callerSocket, "call:signal", "candidate relay");
  calleeSocket.emit("call:signal", { callId, candidate: { candidate: "candidate:1 1 udp 1 127.0.0.1 5000 typ host", sdpMid: "0", sdpMLineIndex: 0 } });
  assert.equal((await candidate).candidate.sdpMid, "0");

  ended = nextEvent(calleeSocket, "call:ended");
  callerSocket.emit("call:end", { callId });
  assert.equal((await ended).reason, "ended");

  // A dropped socket ends its active call for the other party.
  incoming = nextEvent(calleeSocket, "call:incoming");
  const dropped = await callerSocket.timeout(5000).emitWithAck("call:start", { conversationId });
  await incoming;
  await calleeSocket.timeout(5000).emitWithAck("call:accept", { callId: dropped.callId });
  ended = nextEvent(callerSocket, "call:ended");
  calleeSocket.disconnect();
  const droppedEnd = await ended;
  assert.equal(droppedEnd.callId, dropped.callId);
  assert.equal(droppedEnd.reason, "disconnected");
});

test("relays typing state only to other members of the conversation", async () => {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const writer = await register("입력하는 사람", `typer-${suffix}@example.test`);
  const reader = await register("보는 사람", `watcher-${suffix}@example.test`);
  const outsider = await register("밖의 사람", `outside-${suffix}@example.test`);
  const created = await request("/api/conversations", { method: "POST", cookie: writer.cookie, body: { memberEmails: [reader.user.email] } });
  const conversationId = created.payload.conversation.id;

  const writerSocket = await connectSocket(writer.cookie);
  const readerSocket = await connectSocket(reader.cookie);
  const passReader = await connectSocket(undefined, { namespace: "/chat", token: reader.tokens.accessToken });
  await passReader.timeout(5000).emitWithAck("conversation:join", { conversationId });

  const seen = nextEvent(readerSocket, "typing");
  const seenOnPass = nextEvent(passReader, "typing", "typing on /chat");
  writerSocket.emit("typing", { conversationId, isTyping: true });
  assert.deepEqual(await seen, { conversationId, userId: writer.user.id, isTyping: true });
  assert.equal((await seenOnPass).isTyping, true, "Connect-pass clients see Gpass typing too");

  // A non-member's typing event is dropped, so nothing reaches the reader.
  const outsiderSocket = await connectSocket(outsider.cookie);
  let leaked = false;
  readerSocket.once("typing", () => { leaked = true; });
  outsiderSocket.emit("typing", { conversationId, isTyping: true });
  await delay(500);
  assert.equal(leaked, false);
});
