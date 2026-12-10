// 증명서 그룹 대화와 QR 검증 계약 테스트.
import assert from "node:assert/strict";
import { test } from "node:test";
import { register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer();

async function befriend(kind, from, to, extra = {}) {
  const created = await request("/api/relations", { method: "POST", cookie: from.cookie, body: { toUserId: to.user.id, kind, ...extra } });
  assert.equal(created.response.status, 201, JSON.stringify(created.payload));
  const confirmed = await request(`/api/relations/${created.payload.id}/respond`, { method: "PATCH", cookie: to.cookie, body: { action: "confirm" } });
  assert.equal(confirmed.payload.status, "confirmed");
}

test("증명서 그룹 대화: 구성원 전원, 다시 열면 같은 대화, 구성원 메시지, 주인만", async () => {
  const suffix = uniqueSuffix();
  const me = await register("증명서 주인", `cert-me-${suffix}@example.test`);
  const mom = await register("엄마", `cert-mom-${suffix}@example.test`);
  const sister = await register("누나", `cert-sis-${suffix}@example.test`);
  await befriend("family", me, mom, { subtype: "parents" });
  await befriend("family", me, sister, { subtype: "siblings" });
  const cert = await request("/api/certificates", { method: "POST", cookie: me.cookie, body: { kind: "family", customTitle: "우리 가족" } });
  assert.equal(cert.response.status, 201, JSON.stringify(cert.payload));
  assert.match(cert.payload.serial, /^GP-F-\d{8}-[0-9A-F]{8}$/u);

  const opened = await request(`/api/certificates/${cert.payload.id}/chat`, { method: "POST", cookie: me.cookie });
  assert.equal(opened.response.status, 201, JSON.stringify(opened.payload));
  const conversation = opened.payload.conversation;
  assert.equal(conversation.kind, "group");
  assert.equal(conversation.title, "우리 가족");
  for (const member of [mom, sister]) {
    const list = await request("/api/conversations", { cookie: member.cookie });
    assert.ok(list.payload.conversations.some((item) => item.id === conversation.id), `${member.user.displayName ?? "구성원"}에게 대화가 보인다`);
  }

  const again = await request(`/api/certificates/${cert.payload.id}/chat`, { method: "POST", cookie: me.cookie });
  assert.equal(again.response.status, 200);
  assert.equal(again.payload.conversation.id, conversation.id, "같은 대화를 다시 연다");
  assert.equal(again.payload.added, 0);

  const sent = await request(`/api/conversations/${conversation.id}/messages`, { method: "POST", cookie: sister.cookie, body: { body: "안녕 가족들" } });
  assert.equal(sent.response.status, 201, JSON.stringify(sent.payload));

  assert.equal((await request(`/api/certificates/${cert.payload.id}/chat`, { method: "POST", cookie: mom.cookie })).response.status, 404, "주인이 아니면 열 수 없다");
  const listed = await request("/api/certificates", { cookie: me.cookie });
  assert.equal(listed.payload[0].chatConversationId, conversation.id);
});

test("증명서 QR 검증: 로그인 없이 진위만, 개인정보 없음", async () => {
  const suffix = uniqueSuffix();
  const me = await register("검증 주인", `verify-me-${suffix}@example.test`);
  const a = await register("검증 동창 가", `verify-a-${suffix}@example.test`);
  const b = await register("검증 동창 나", `verify-b-${suffix}@example.test`);
  await befriend("class", me, a, { subtype: "student" });
  await befriend("class", me, b, { subtype: "student" });
  const cert = await request("/api/certificates", { method: "POST", cookie: me.cookie, body: { kind: "class" } });
  const verify = await request(`/api/certificates/${cert.payload.id}/verify`);
  assert.equal(verify.response.status, 200);
  assert.equal(verify.payload.valid, true);
  assert.equal(verify.payload.serial, cert.payload.serial);
  assert.equal(verify.payload.memberCount, 3);
  const text = JSON.stringify(verify.payload);
  for (const name of ["검증 주인", "검증 동창 가", "검증 동창 나", "@example.test"]) assert.ok(!text.includes(name), `검증 결과에 ${name} 없음`);
  assert.equal((await request("/api/certificates/00000000-0000-0000-0000-000000000000/verify")).payload.valid, false);
  assert.equal((await request("/api/certificates/not-an-id/verify")).response.status, 404);
});
