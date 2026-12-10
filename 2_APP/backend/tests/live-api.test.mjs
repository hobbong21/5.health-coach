// g-pass.site 운영본에만 있던 API(증명서 DID/VC, 카카오, 결제, 신뢰 점수, 건강, 공지, 유전 상담)와
// 운영본 응답 모양(네트워크 vis 형식, 사용자 필드)을 확인한다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer();

async function befriend(kind, from, to) {
  const created = await request("/api/relations", { method: "POST", cookie: from.cookie, body: { toUserId: to.user.id, kind } });
  assert.equal(created.response.status, 201, JSON.stringify(created.payload));
  await request(`/api/relations/${created.payload.id}/respond`, { method: "PATCH", cookie: to.cookie, body: { action: "confirm" } });
  return created.payload;
}

test("사용자 필드와 타인 조회가 운영본 계약을 따른다", async () => {
  const suffix = uniqueSuffix();
  const me = await register("필드 주인", `fields-${suffix}@example.test`);
  const other = await register("필드 상대", `fields-other-${suffix}@example.test`);
  const updated = await request("/api/users/me", { method: "PATCH", cookie: me.cookie, body: { gender: "female", birth: "900101" } });
  assert.equal(updated.payload.gender, "female");
  assert.equal(updated.payload.birth, "900101");
  assert.equal(updated.payload.phoneVerified, true);
  assert.equal((await request("/api/users/me", { method: "PATCH", cookie: me.cookie, body: { birth: "1990" } })).response.status, 400);
  const card = await request(`/api/users/${other.user.id}`, { cookie: me.cookie });
  assert.deepEqual(Object.keys(card.payload).sort(), ["avatar", "displayName", "id", "name"]);
});

test("증명서(/api/certs): 수락된 관계만 인증, 가족증 1개, DID와 VC-JWT", async () => {
  const suffix = uniqueSuffix();
  const owner = await register("증명 주인", `cert-${suffix}@example.test`);
  const sister = await register(`증명 언니 ${suffix.slice(-6)}`, `cert-sister-${suffix}@example.test`);
  const stranger = await register(`증명 남 ${suffix.slice(-6)}`, `cert-stranger-${suffix}@example.test`);
  await befriend("family", owner, sister);

  const created = await request("/api/certs", {
    method: "POST", cookie: owner.cookie,
    body: { kind: "family", title: "우리 가족", members: [
      { name: "증명 주인", relation: "본인" },
      { name: sister.user.name, relation: "언니", gender: "female", confirmed: true },
      // 클라이언트가 confirmed=true라고 해도 관계가 없으면 인증되지 않는다.
      { name: stranger.user.name, relation: "사촌", confirmed: true },
      { name: "미가입 할머니", relation: "할머니" },
    ] },
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.payload));
  assert.match(created.payload.did, /^did:key:z/u);
  assert.equal(created.payload.hasVc, true);
  const byName = Object.fromEntries(created.payload.members.map((member) => [member.name, member]));
  assert.equal(byName[sister.user.name].confirmed, true);
  assert.equal(byName[sister.user.name].targetUserId, sister.user.id);
  assert.equal(byName[stranger.user.name].confirmed, false);
  assert.equal(byName[stranger.user.name].registered, false);
  assert.equal(byName["미가입 할머니"].registered, false);

  const again = await request("/api/certs", { method: "POST", cookie: owner.cookie, body: { kind: "family", title: "또", members: [] } });
  assert.equal(again.response.status, 409, "가족증은 계정당 1개");

  const vc = await request(`/api/certs/${created.payload.id}/vc`, { cookie: owner.cookie });
  assert.equal(vc.payload.vc.jti, `urn:gpass:cert:${created.payload.id}`);
  assert.deepEqual(vc.payload.vc.vc.type, ["VerifiableCredential", "GroupMembershipCredential"]);
  assert.equal(vc.payload.vc.vc.credentialSubject.groupType, "Family");
  assert.equal(vc.payload.demo, true);
  assert.equal((await request(`/api/certs/${created.payload.id}/vc`, { cookie: sister.cookie })).response.status, 403);

  const patched = await request(`/api/certs/${created.payload.id}`, { method: "PATCH", cookie: owner.cookie, body: { title: "우리 가족", members: [{ name: sister.user.name, relation: "언니" }, { name: "미가입 할머니", relation: "할머니" }] } });
  assert.equal(patched.payload.members.length, 2);
  const company = await request("/api/certs", { method: "POST", cookie: owner.cookie, body: { kind: "company", title: "사원증", members: [] } });
  assert.equal(company.response.status, 201);
  const list = await request("/api/certs?kind=family", { cookie: owner.cookie });
  assert.equal(list.payload.length, 1);

  // 신뢰 점수: 휴대폰 인증(20) + 증명서 2개(20) + 기본 40 = 80, 가족 인증 1명
  const trust = await request("/api/trust/me", { cookie: owner.cookie });
  assert.equal(trust.payload.baseline, 80);
  assert.equal(trust.payload.endorserCount, 1);
  assert.equal(trust.payload.alpha, 0.6);
  assert.ok(trust.payload.trustScore > 0);

  // 네트워크: vis 형식 필드와 증명서 구성원 노드
  const network = await request("/api/graph/network?depth=2", { cookie: owner.cookie });
  const meNode = network.payload.nodes.find((node) => node.id === owner.user.id);
  assert.equal(meNode.group, "me");
  assert.equal(network.payload.nodes.find((node) => node.id === sister.user.id).group, "family");
  assert.ok(network.payload.edges.every((edge) => edge.from && edge.to && edge.via));
  assert.equal(network.payload.nodes.filter((node) => node.id === sister.user.id).length, 1, "가입 구성원은 기존 사람 노드와 합친다");
  assert.ok(network.payload.edges.some((edge) => edge.type === "cert" && edge.to === sister.user.id), "증명서 관계선은 따로 긋는다(운영본과 같음)");
  assert.ok(network.payload.nodes.some((node) => node.type === "cert" && node.label === "미가입 할머니"));
  const plain = await request("/api/graph/network?depth=2&certs=0", { cookie: owner.cookie });
  assert.ok(plain.payload.nodes.every((node) => node.type !== "cert"));
  // root: 관계망 밖 사람은 중심이 될 수 없다
  const outside = await request(`/api/graph/network?root=${stranger.user.id}`, { cookie: owner.cookie });
  assert.equal(outside.payload.center, owner.user.id);
  const inside = await request(`/api/graph/network?root=${sister.user.id}`, { cookie: owner.cookie });
  assert.equal(inside.payload.center, sister.user.id);

  assert.equal((await request(`/api/certs/${created.payload.id}`, { method: "DELETE", cookie: sister.cookie })).response.status, 403);
  assert.equal((await request(`/api/certs/${created.payload.id}`, { method: "DELETE", cookie: owner.cookie })).payload.ok, true);
});

test("카카오 친구(개발 환경 데모)·메시지, 연락처 관계 확정 표시", async () => {
  const suffix = uniqueSuffix();
  const me = await register("카카오 주인", `kakao-${suffix}@example.test`);
  const friends = await request("/api/contacts/kakao-friends", { cookie: me.cookie });
  assert.equal(friends.payload.source, "kakao-demo");
  assert.equal(friends.payload.diagnostic.reason, "no_kakao_token");
  assert.equal(friends.payload.count, 8);
  const invite = await request(`/api/contacts/${encodeURIComponent(friends.payload.friends[0].hashedPhone)}/invite`, { method: "POST", cookie: me.cookie, body: { channel: "kakao" } });
  assert.equal(invite.payload.ok, true);
  const memo = await request("/api/contacts/kakao/memo", { method: "POST", cookie: me.cookie, body: { text: "안녕" } });
  assert.equal(memo.payload.reason, "no_kakao_token");
  const contacts = await request("/api/contacts", { cookie: me.cookie });
  assert.ok(contacts.payload.every((contact) => typeof contact.relationConfirmed === "boolean"));
});

test("결제(키 미설정 개발 환경), 건강정보, 공지, 유전 상담", async () => {
  const suffix = uniqueSuffix();
  const me = await register("서비스 주인", `svc-${suffix}@example.test`);
  const other = await register("서비스 상대", `svc-other-${suffix}@example.test`);

  const config = await request("/api/payments/config", { cookie: me.cookie });
  assert.equal(config.payload.configured, false);
  assert.equal((await request("/api/payments/prepare", { method: "POST", cookie: me.cookie, body: { itemType: "free_money" } })).response.status, 400);
  const prepared = await request("/api/payments/prepare", { method: "POST", cookie: me.cookie, body: { itemType: "test_charge", amount: 1 } });
  assert.equal(prepared.response.status, 200);
  assert.equal(prepared.payload.amount, 1000, "금액은 서버가 정한다");
  assert.equal((await request("/api/payments/verify", { method: "POST", cookie: other.cookie, body: { paymentId: prepared.payload.paymentId } })).response.status, 403);
  const verified = await request("/api/payments/verify", { method: "POST", cookie: me.cookie, body: { paymentId: prepared.payload.paymentId } });
  assert.equal(verified.payload.status, "paid");
  assert.equal((await request("/api/payments", { cookie: me.cookie })).payload.length, 1);

  assert.equal((await request("/api/health", { cookie: me.cookie })).payload.health, null);
  const saved = await request("/api/health", { method: "PUT", cookie: me.cookie, body: { blood: "O+", allergy: "땅콩", emgPhone: "010-1111-2222" } });
  assert.equal(saved.payload.health.blood, "O+");
  const partial = await request("/api/health", { method: "PUT", cookie: me.cookie, body: { meds: "없음" } });
  assert.equal(partial.payload.health.blood, "O+", "보내지 않은 항목은 유지");
  assert.equal(partial.payload.health.meds, "없음");
  assert.equal((await request("/api/health", { cookie: other.cookie })).payload.health, null);

  assert.equal((await request("/api/notices", { method: "POST", body: { body: "공지" } })).response.status, 401);
  assert.equal((await request("/api/notices", { method: "POST", headers: { "x-admin-key": "wrong" }, body: { body: "공지" } })).response.status, 401);
  const notice = await request("/api/notices", { method: "POST", headers: { "x-admin-key": "1234" }, body: { title: "점검", body: `서버 점검 ${suffix}` } });
  assert.equal(notice.response.status, 201);
  const notices = await request("/api/notices");
  assert.ok(notices.payload.notices.some((item) => item.id === notice.payload.notice.id), "공지는 로그인 없이 읽는다");
  await request(`/api/notices/${notice.payload.notice.id}`, { method: "DELETE", headers: { "x-admin-key": "1234" } });
  assert.ok(!(await request("/api/notices")).payload.notices.some((item) => item.id === notice.payload.notice.id));

  assert.equal((await request("/api/genetics/status")).payload.configured, false);
  assert.equal((await request("/api/genetics/advise", { method: "POST", body: {} })).response.status, 401);
  const advise = await request("/api/genetics/advise", { method: "POST", cookie: me.cookie, body: { mode: "self", self: "혈액형 O+" } });
  assert.equal(advise.response.status, 503);
});
