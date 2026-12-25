// Contract tests for the Connect-pass API surface served by Gpass.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectSocket, nextEvent, PASSWORD, register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer();

async function befriend(kind, from, to, extra = {}) {
  const created = await request("/api/relations", { method: "POST", cookie: from.cookie, body: { toUserId: to.user.id, kind, ...extra } });
  assert.equal(created.response.status, 201, JSON.stringify(created.payload));
  const confirmed = await request(`/api/relations/${created.payload.id}/respond`, { method: "PATCH", cookie: to.cookie, body: { action: "confirm" } });
  assert.equal(confirmed.payload.status, "confirmed");
  return created.payload;
}

test("auth: OTP, password lockout, PIN login, token rotation and Bearer access", async () => {
  const suffix = uniqueSuffix();
  const account = await register("인증 테스트", `auth-${suffix}@example.test`);
  assert.equal(typeof account.tokens.accessToken, "string");
  assert.equal(account.tokens.expiresIn, 900);
  assert.match(account.user.phone, /^\+8210/u, "Phone is stored in E.164 form");

  const me = await request("/api/auth/me", { token: account.tokens.accessToken });
  assert.equal(me.payload.user.id, account.user.id, "Bearer access tokens authenticate");
  assert.equal((await request("/api/auth/me", { token: "not-a-token" })).response.status, 401);

  const badOtp = await request("/api/auth/otp/verify", { method: "POST", body: { channel: "email", target: "nobody@example.test", code: "123456", purpose: "register" } });
  assert.equal(badOtp.response.status, 400);

  const weak = await request("/api/auth/otp/request", { method: "POST", body: { channel: "sms", target: "010-5555-0101", purpose: "register" } });
  const weakSignup = await request("/api/auth/signup", { method: "POST", body: { email: `weak-${suffix}@example.test`, phone: "010-5555-0101", password: "onlyletters", otp: weak.payload.demoCode } });
  assert.equal(weakSignup.response.status, 400, "Passwords need letters and digits");

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const wrong = await request("/api/auth/login/password", { method: "POST", body: { email: account.user.email, password: "wrong-password-1" } });
    assert.equal(wrong.response.status, 401);
  }
  const locked = await request("/api/auth/login/password", { method: "POST", body: { email: account.user.email, password: PASSWORD } });
  assert.equal(locked.response.status, 403, "Five failures lock the password for 10 minutes");

  const trivial = await request("/api/auth/pin/setup", { method: "POST", cookie: account.cookie, body: { deviceId: account.deviceId, pin: "111111" } });
  assert.equal(trivial.response.status, 400);
  const pin = await request("/api/auth/pin/setup", { method: "POST", cookie: account.cookie, body: { deviceId: account.deviceId, pin: "482913" } });
  assert.equal(pin.payload.ok, true);
  const pinLogin = await request("/api/auth/login/pin", { method: "POST", body: { deviceId: account.deviceId, pin: "482913" } });
  assert.equal(pinLogin.response.status, 200, JSON.stringify(pinLogin.payload));
  assert.match(pinLogin.response.headers.get("set-cookie") ?? "", /gpass_session=/u);

  const rotated = await request("/api/auth/refresh", { method: "POST", body: { refreshToken: pinLogin.payload.refreshToken, deviceId: account.deviceId } });
  assert.equal(rotated.response.status, 200);
  const reused = await request("/api/auth/refresh", { method: "POST", body: { refreshToken: pinLogin.payload.refreshToken } });
  assert.equal(reused.response.status, 401, "Refresh tokens are single use");
  const stolen = await request("/api/auth/refresh", { method: "POST", body: { refreshToken: rotated.payload.refreshToken, deviceId: "other-device" } });
  assert.equal(stolen.response.status, 401, "A token from another device revokes the sessions");

  const resetOtp = await request("/api/auth/otp/request", { method: "POST", body: { channel: "email", target: account.user.email, purpose: "reset_password" } });
  const reset = await request("/api/auth/password/reset", { method: "POST", body: { email: account.user.email, otp: resetOtp.payload.demoCode, password: "new-password-42" } });
  assert.equal(reset.payload.ok, true);
  const relogin = await request("/api/auth/login/password", { method: "POST", body: { email: account.user.email, password: "new-password-42" } });
  assert.equal(relogin.response.status, 200, "Reset clears the lock and sets the new password");

  // 휴대폰 번호로도 비밀번호 로그인
  const byPhone = await request("/api/auth/login/password", { method: "POST", body: { email: account.phone, password: "new-password-42" } });
  assert.equal(byPhone.response.status, 200, JSON.stringify(byPhone.payload));
  assert.equal(byPhone.payload.user.phoneVerified, true);
  assert.equal(byPhone.payload.user.provider, "local");

  // 인증번호 로그인: 확인(verify)은 코드를 소모하지 않는다
  const loginOtp = await request("/api/auth/otp/request", { method: "POST", body: { channel: "sms", target: account.phone, purpose: "login" } });
  const verified = await request("/api/auth/otp/verify", { method: "POST", body: { channel: "sms", target: account.phone, code: loginOtp.payload.demoCode, purpose: "login" } });
  assert.equal(verified.payload.ok, true);
  const otpLogin = await request("/api/auth/login/otp", { method: "POST", body: { email: account.phone, code: loginOtp.payload.demoCode, deviceId: "otp-device" } });
  assert.equal(otpLogin.response.status, 200, JSON.stringify(otpLogin.payload));

  // 미가입자에게는 코드를 만들지 않지만 응답 모양은 같다(계정 유무 비노출)
  const ghost = await request("/api/auth/otp/request", { method: "POST", body: { channel: "email", target: `ghost-${suffix}@example.test`, purpose: "login" } });
  assert.equal(ghost.payload.ok, true);
  assert.equal(ghost.payload.demoCode, undefined);

  // 세션(기기) 목록과 개별 폐기
  const sessions = await request("/api/auth/sessions", { token: otpLogin.payload.accessToken });
  const current = sessions.payload.sessions.find((session) => session.current);
  assert.equal(current?.deviceId, "otp-device");
  const revoke = await request("/api/auth/sessions/revoke", { method: "POST", token: otpLogin.payload.accessToken, body: { id: current.id } });
  assert.equal(revoke.payload.revoked, 1);
  assert.equal((await request("/api/auth/refresh", { method: "POST", body: { refreshToken: otpLogin.payload.refreshToken } })).response.status, 401);

  // 카카오(키 미설정 개발 환경): 데모 계정으로 로그인, 두 번째부터는 같은 계정
  const kakaoUrl = await request("/api/auth/kakao/url");
  assert.equal(kakaoUrl.payload.configured, false);
  const kakao = await request("/api/auth/kakao", { method: "POST", body: { code: "demo" } });
  assert.equal(kakao.response.status, 200, JSON.stringify(kakao.payload));
  assert.equal(kakao.payload.user.provider, "kakao");
  const kakaoAgain = await request("/api/auth/kakao", { method: "POST", body: { code: "demo" } });
  assert.equal(kakaoAgain.payload.isNew, false);
  assert.equal(kakaoAgain.payload.user.id, kakao.payload.user.id);

  // 휴대폰 연결
  const linkOtp = await request("/api/auth/otp/request", { method: "POST", body: { channel: "sms", target: "010-7777-0303", purpose: "link_phone" } });
  const linked = await request("/api/auth/phone/link", { method: "POST", token: kakao.payload.accessToken, body: { phone: "010-7777-0303", otp: linkOtp.payload.demoCode } });
  assert.equal(linked.payload.user.phone, "+821077770303");
  assert.equal(linked.payload.user.phoneVerified, true);
});

test("users and contacts never expose another person's phone number", async () => {
  const suffix = uniqueSuffix();
  const owner = await register("연락처 주인", `owner-${suffix}@example.test`);
  const friend = await register("연락처 친구", `friend-${suffix}@example.test`);

  const profile = await request(`/api/users/${friend.user.id}`, { cookie: owner.cookie });
  assert.equal(profile.payload.phone, undefined);
  assert.equal(profile.payload.name, "연락처 친구");

  const updated = await request("/api/users/me", { method: "PATCH", cookie: owner.cookie, body: { name: "새 이름", avatar: "data:image/png;base64,iVBORw0KGgo=" } });
  assert.equal(updated.payload.name, "새 이름");
  assert.equal((await request("/api/users/me", { method: "PATCH", cookie: owner.cookie, body: { avatar: "https://evil.example/x.png" } })).response.status, 400);

  const synced = await request("/api/contacts/sync", {
    method: "POST", cookie: owner.cookie,
    body: { contacts: [{ phone: friend.phone, displayName: "친구" }, { phone: "010-0000-1111", displayName: "미가입" }] },
  });
  assert.equal(synced.response.status, 201);
  assert.equal(synced.payload.matched, 1);
  const list = await request("/api/contacts", { cookie: owner.cookie });
  assert.equal(list.payload.length, 2);
  assert.ok(list.payload.every((entry) => !JSON.stringify(entry).includes(friend.phone.replace(/-/gu, "").slice(3))), "No plaintext number");
  const unregistered = list.payload.find((entry) => !entry.registered);
  assert.equal((await request(`/api/contacts/${unregistered.hashedPhone}/invite`, { method: "POST", cookie: owner.cookie })).response.status, 201);
});

test("relations mirror on confirm, feed respects audience, comments hide private fields", async () => {
  const suffix = uniqueSuffix();
  const me = await register("나", `me-${suffix}@example.test`);
  const friend = await register("친구", `f-${suffix}@example.test`);
  const far = await register("친구의 친구", `ff-${suffix}@example.test`);
  const stranger = await register("모르는 사람", `s-${suffix}@example.test`);

  const family = await befriend("family", me, friend, { subtype: "parents", meta: { rel: "아버지" } });
  const mirrored = await request("/api/relations/family-tree", { cookie: friend.cookie });
  assert.equal(mirrored.payload.children?.[0]?.person.id, me.user.id, "parents mirrors to children");
  assert.equal(family.meta.rel, "아버지");

  await befriend("friend", me, friend);
  await befriend("friend", friend, far);
  const fof = await request("/api/relations/friends-of-friends", { cookie: me.cookie });
  assert.deepEqual(fof.payload.map((entry) => entry.user.id), [far.user.id]);
  assert.equal(fof.payload[0].user.email, undefined, "Second-hop people are shown without email");

  const path = await request(`/api/graph/path?to=${far.user.id}`, { cookie: me.cookie });
  assert.equal(path.payload.length, 2);
  const layers = await request("/api/graph/expand?depth=2&kinds=friend", { cookie: me.cookie });
  assert.deepEqual(layers.payload.map((layer) => layer.hop), [1, 2]);

  const privatePost = await request("/api/posts", { method: "POST", cookie: far.cookie, body: { content: "친구에게만", audience: "friends" } });
  const extendedPost = await request("/api/posts", { method: "POST", cookie: far.cookie, body: { content: "친구의 친구까지", audience: "extended" } });
  const feed = await request("/api/posts/feed?filter=all", { cookie: me.cookie });
  const ids = feed.payload.posts.map((post) => post.id);
  assert.ok(ids.includes(extendedPost.payload.id));
  assert.ok(!ids.includes(privatePost.payload.id), "Friends-only posts stay within one hop");
  assert.equal(feed.payload.posts.find((post) => post.id === extendedPost.payload.id).hop, 2);

  assert.equal((await request(`/api/posts/${privatePost.payload.id}`, { cookie: me.cookie })).response.status, 404);
  assert.equal((await request(`/api/posts/${extendedPost.payload.id}`, { cookie: stranger.cookie })).response.status, 404,
    "Direct reads check visibility too");

  assert.deepEqual((await request(`/api/posts/${extendedPost.payload.id}/like`, { method: "POST", cookie: me.cookie })).payload, { liked: true });
  const comment = await request(`/api/posts/${extendedPost.payload.id}/comments`, { method: "POST", cookie: me.cookie, body: { content: "좋아요" } });
  assert.equal(comment.response.status, 201);
  const comments = await request(`/api/posts/${extendedPost.payload.id}/comments`, { cookie: far.cookie });
  assert.equal(comments.payload[0].user.name, "나");
  assert.ok(!JSON.stringify(comments.payload).includes("password"), "No password hash in comment authors");
  const post = await request(`/api/posts/${extendedPost.payload.id}`, { cookie: far.cookie });
  assert.equal(post.payload.likeCount, 1);
  assert.equal(post.payload.commentCount, 1);

  const revoked = await request(`/api/relations/${family.id}/revoke`, { method: "PATCH", cookie: friend.cookie });
  assert.equal(revoked.payload.ok, true);
  const afterRevoke = await request("/api/relations/me?kind=family", { cookie: me.cookie });
  assert.equal(afterRevoke.payload[0].status, "revoked");
});

test("chat API shares Gpass conversations and the /chat namespace", async () => {
  const suffix = uniqueSuffix();
  const alice = await register("앨리스", `alice-${suffix}@example.test`);
  const bob = await register("밥", `bob-${suffix}@example.test`);

  const opened = await request("/api/chat/conversations/open", { method: "POST", token: alice.tokens.accessToken, body: { userId: bob.user.id } });
  assert.equal(opened.response.status, 201);
  const again = await request("/api/chat/conversations/open", { method: "POST", cookie: bob.cookie, body: { userId: alice.user.id } });
  assert.equal(again.payload.id, opened.payload.id, "One direct room per pair");

  const bobChat = await connectSocket(undefined, { namespace: "/chat", token: bob.tokens.accessToken });
  const joined = await bobChat.timeout(5000).emitWithAck("conversation:join", { conversationId: opened.payload.id });
  assert.deepEqual(joined, { ok: true, joined: opened.payload.id });
  const bobGpass = await connectSocket(bob.cookie);

  const passEvent = nextEvent(bobChat, "message:new");
  const gpassEvent = nextEvent(bobGpass, "message:new");
  const sent = await request(`/api/chat/conversations/${opened.payload.id}/messages`, { method: "POST", cookie: alice.cookie, body: { text: "안녕 밥" } });
  assert.equal(sent.response.status, 201);
  assert.equal((await passEvent).message.text, "안녕 밥");
  assert.equal((await gpassEvent).body, "안녕 밥", "The Gpass UI receives Connect-pass messages");

  const list = await request("/api/chat/conversations", { cookie: bob.cookie });
  assert.equal(list.payload[0].unread, 1);
  assert.equal(list.payload[0].other.id, alice.user.id);
  const read = await request(`/api/chat/conversations/${opened.payload.id}/read`, { method: "POST", cookie: bob.cookie });
  assert.deepEqual(read.payload, { ok: true, marked: 1 });

  const viaSocket = await bobChat.timeout(5000).emitWithAck("message:send", { conversationId: opened.payload.id, text: "소켓으로 답장" });
  assert.equal(viaSocket.ok, true);
  const messages = await request(`/api/conversations/${opened.payload.id}/messages`, { cookie: alice.cookie });
  assert.deepEqual(messages.payload.messages.map((message) => message.body), ["안녕 밥", "소켓으로 답장"]);

  assert.equal((await request(`/api/chat/messages/${sent.payload.id}`, { method: "DELETE", cookie: bob.cookie })).response.status, 403);
  assert.equal((await request(`/api/chat/messages/${sent.payload.id}`, { method: "DELETE", cookie: alice.cookie })).payload.ok, true);
  const afterDelete = await request(`/api/chat/conversations/${opened.payload.id}/messages`, { cookie: bob.cookie });
  assert.deepEqual(afterDelete.payload.messages.map((message) => message.text), ["소켓으로 답장"]);

  const outsider = await register("외부인", `out-${suffix}@example.test`);
  assert.equal((await request(`/api/chat/conversations/${opened.payload.id}/messages`, { cookie: outsider.cookie })).response.status, 403);
});

test("graphs, certificates, points, self ID and support persist per account", async () => {
  const suffix = uniqueSuffix();
  const me = await register("증명서 주인", `cert-${suffix}@example.test`);
  const a = await register("가족 A", `fa-${suffix}@example.test`);
  const b = await register("가족 B", `fb-${suffix}@example.test`);

  const graph = { people: [{ id: "me", name: "나" }, { id: "p1", name: "비가입 할머니", placeholder: true }] };
  await request("/api/graphs/family", { method: "PUT", cookie: me.cookie, body: { data: graph } });
  assert.deepEqual((await request("/api/graphs/family", { cookie: me.cookie })).payload.data, graph);
  assert.equal((await request("/api/graphs/unknown", { cookie: me.cookie })).response.status, 400);

  const tooEarly = await request("/api/certificates", { method: "POST", cookie: me.cookie, body: { kind: "family" } });
  assert.equal(tooEarly.response.status, 409, "Certificates need accepted members, not self-marked ones");
  await befriend("family", me, a, { subtype: "siblings" });
  await befriend("family", me, b, { subtype: "siblings" });
  const issued = await request("/api/certificates", { method: "POST", cookie: me.cookie, body: { kind: "family", customTitle: "우리 가족" } });
  assert.equal(issued.response.status, 201);
  assert.equal(issued.payload.members.length, 3);
  assert.equal((await request("/api/certificates?kind=family", { cookie: me.cookie })).payload.length, 1);

  assert.equal((await request("/api/safety", { cookie: me.cookie })).response.status, 404, "보이스피싱 방지 API는 삭제됨");

  const selfId = await request("/api/self-id", { method: "PUT", cookie: me.cookie, body: { name: "홍길동", birth: "900101", gender: "male", method: "scan", type: "idcard" } });
  assert.equal(selfId.payload.selfId.source, "self_declared");

  const points = await request("/api/points", { cookie: me.cookie });
  const rules = points.payload.ledger.map((entry) => entry.ruleId).sort();
  for (const rule of ["dailyLogin", "familyCert", "member", "selfId", "signup"]) assert.ok(rules.includes(rule), rule);
  const again = await request("/api/points", { cookie: me.cookie });
  assert.equal(again.payload.earned, points.payload.earned, "Point sync is idempotent");
  assert.deepEqual(again.payload.granted, []);
  assert.equal(points.payload.stage.name, ["씨앗", "새싹", "묘목", "작은나무", "나무", "큰나무", "숲"][points.payload.stage.index]);

  const ticket = await request("/api/support", { method: "POST", cookie: me.cookie, body: { title: "문의", body: "내용" } });
  assert.equal(ticket.payload.status, "received");
  assert.equal((await request("/api/support", { cookie: a.cookie })).payload.length, 0, "Tickets are private to their author");
});

test("family health sharing: opt-in per confirmed family member, cut off when the relation ends", async () => {
  const suffix = uniqueSuffix();
  const owner = await register("공유 엄마", `share-owner-${suffix}@example.test`);
  const child = await register("공유 아들", `share-child-${suffix}@example.test`);
  const friend = await register("공유 친구", `share-friend-${suffix}@example.test`);
  const relation = await befriend("family", owner, child, { subtype: "parent" });
  await befriend("friend", owner, friend);
  await request("/api/health", { method: "PUT", cookie: owner.cookie, body: { blood: "A+", allergy: "페니실린", birth: "700101", emgPhone: "010-0000-0000" } });

  // 공유 전에는 아무것도 안 보인다.
  assert.deepEqual((await request("/api/health/family", { cookie: child.cookie })).payload.members, []);
  // 가족이 아닌 사람에게는 켤 수 없다.
  assert.equal((await request(`/api/health/shares/${friend.user.id}`, { method: "PUT", cookie: owner.cookie, body: { share: true } })).response.status, 403);
  assert.equal((await request(`/api/health/shares/${child.user.id}`, { method: "PUT", cookie: owner.cookie, body: { share: "yes" } })).response.status, 400);

  const on = await request(`/api/health/shares/${child.user.id}`, { method: "PUT", cookie: owner.cookie, body: { share: true } });
  assert.equal(on.payload.share, true);
  assert.deepEqual((await request("/api/health/shares", { cookie: owner.cookie })).payload.shares.map((share) => share.userId), [child.user.id]);
  const seen = (await request("/api/health/family", { cookie: child.cookie })).payload.members;
  assert.equal(seen.length, 1);
  assert.equal(seen[0].user.id, owner.user.id);
  assert.equal(seen[0].health.blood, "A+");
  assert.equal(seen[0].health.allergy, "페니실린");
  assert.equal(seen[0].health.birth, undefined, "birth date is not shared");
  assert.equal(seen[0].health.emgPhone, undefined, "emergency contact is not shared");
  // 공유는 한쪽 방향: 친구는 못 보고, 엄마도 아들 정보를 받지 않는다.
  assert.deepEqual((await request("/api/health/family", { cookie: friend.cookie })).payload.members, []);
  assert.deepEqual((await request("/api/health/family", { cookie: owner.cookie })).payload.members, []);

  // 끄면 바로 사라진다.
  await request(`/api/health/shares/${child.user.id}`, { method: "PUT", cookie: owner.cookie, body: { share: false } });
  assert.deepEqual((await request("/api/health/family", { cookie: child.cookie })).payload.members, []);

  // 다시 켠 뒤 가족 관계를 끊으면 더는 보이지 않는다.
  await request(`/api/health/shares/${child.user.id}`, { method: "PUT", cookie: owner.cookie, body: { share: true } });
  assert.equal((await request("/api/health/family", { cookie: child.cookie })).payload.members.length, 1);
  assert.equal((await request(`/api/relations/${relation.id}/revoke`, { method: "PATCH", cookie: child.cookie })).response.status, 200);
  assert.deepEqual((await request("/api/health/family", { cookie: child.cookie })).payload.members, []);
  assert.deepEqual((await request("/api/health/shares", { cookie: owner.cookie })).payload.shares, []);
});

test("AI consultant: fact-based checks, admin-sent messages, per-user read state", async () => {
  const suffix = uniqueSuffix();
  const user = await register("닥터 사용자", `doctor-${suffix}@example.test`);
  const other = await register("다른 사용자", `doctor-other-${suffix}@example.test`);
  let state = (await request("/api/consultant", { cookie: user.cookie })).payload;
  assert.deepEqual(state.checks.map((check) => check.id), ["health-missing", "emergency-missing", "family-none", "screening-missing", "journal-today"]);
  assert.deepEqual(state.messages, []);
  assert.equal(typeof state.ai.configured, "boolean");

  await request("/api/health", { method: "PUT", cookie: user.cookie, body: { blood: "B+", emgName: "보호자" } });
  state = (await request("/api/consultant", { cookie: user.cookie })).payload;
  assert.deepEqual(state.checks.map((check) => check.id), ["health-ok", "family-none", "screening-missing", "journal-today"]);

  // 메시지 보내기는 관리자 키가 있어야 한다.
  assert.equal((await request("/api/consultant/messages", { method: "POST", body: { userId: user.user.id, body: "안녕하세요" } })).response.status, 401);
  // 받는 사람의 열린 연결로 바로 알린다.
  const socket = await connectSocket(user.cookie);
  const pushed = nextEvent(socket, "consultant:message");
  const sent = await request("/api/consultant/messages", { method: "POST", headers: { "x-admin-key": "1234" }, body: { userId: user.user.id, kind: "reminder", title: "검진 안내", body: "올해 건강검진 일정을 확인해 보세요." } });
  assert.equal(sent.response.status, 201);
  const live = await pushed;
  assert.equal(live.id, sent.payload.message.id);
  assert.equal(live.title, "검진 안내");
  assert.equal(live.readAt, null);
  state = (await request("/api/consultant", { cookie: user.cookie })).payload;
  assert.equal(state.unread, 1);
  assert.equal(state.messages[0].title, "검진 안내");
  // 다른 사람은 보지도 읽음 처리하지도 못한다.
  assert.deepEqual((await request("/api/consultant", { cookie: other.cookie })).payload.messages, []);
  assert.equal((await request(`/api/consultant/messages/${sent.payload.message.id}/read`, { method: "PATCH", cookie: other.cookie })).response.status, 404);
  const readEvent = nextEvent(socket, "consultant:read");
  const read = await request(`/api/consultant/messages/${sent.payload.message.id}/read`, { method: "PATCH", cookie: user.cookie });
  assert.equal(typeof read.payload.message.readAt, "string");
  assert.equal((await readEvent).id, sent.payload.message.id);
  assert.equal((await request("/api/consultant", { cookie: user.cookie })).payload.unread, 0);
});

test("관계를 끊고 다른 종류로 다시 맺으면 상대 쪽 관계 종류도 새로 바뀐다", async () => {
  const suffix = uniqueSuffix();
  const me = await register("다시 맺는 사람", `re-${suffix}@example.test`);
  const other = await register("상대", `ro-${suffix}@example.test`);
  const first = await befriend("family", me, other, { subtype: "parents" });
  await request(`/api/relations/${first.id}/revoke`, { method: "PATCH", cookie: me.cookie });
  await befriend("family", me, other, { subtype: "siblings" });
  const mine = (await request("/api/relations/me?kind=family", { cookie: me.cookie })).payload;
  const theirs = (await request("/api/relations/me?kind=family", { cookie: other.cookie })).payload;
  assert.deepEqual([mine[0].subtype, theirs[0].subtype], ["siblings", "siblings"]);
});

test("가계도 문서는 다른 기기에서 먼저 바뀌었으면 덮어쓰지 않는다", async () => {
  const me = await register("두 기기", `two-${uniqueSuffix()}@example.test`);
  const put = (data, base) => request("/api/graphs/family", { method: "PUT", cookie: me.cookie, body: { data, ...(base === undefined ? {} : { baseUpdatedAt: base }) } });
  const first = await put({ v: 1 }, null);
  assert.equal(first.response.status, 200);
  assert.equal((await put({ v: "늦은 새 문서" }, null)).response.status, 409);
  const second = await put({ v: 2 }, first.payload.updatedAt);
  assert.equal(second.response.status, 200);
  assert.notEqual(second.payload.updatedAt, first.payload.updatedAt);
  assert.equal((await put({ v: "늦은 수정" }, first.payload.updatedAt)).response.status, 409);
  assert.deepEqual((await request("/api/graphs/family", { cookie: me.cookie })).payload.data, { v: 2 });
  assert.equal((await put({ v: 3 })).response.status, 200, "예전 화면은 기준 시각 없이도 저장된다");
});
