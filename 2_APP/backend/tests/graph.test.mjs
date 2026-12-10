// 관계 그래프 계약 테스트. GPASS_GRAPH_URL이 있으면 실제 Memgraph로, 없으면 SQLite 대체 저장소로 같은 결과를 확인한다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer();
const expectedEngine = process.env.GPASS_GRAPH_URL ? "memgraph" : "sqlite";

async function relate(from, to, kind, subtype, extra = {}) {
  const created = await request("/api/relations", { method: "POST", cookie: from.cookie, body: { toUserId: to.user.id, kind, ...(subtype ? { subtype } : {}), ...extra } });
  assert.equal(created.response.status, 201, JSON.stringify(created.payload));
  const confirmed = await request(`/api/relations/${created.payload.id}/respond`, { method: "PATCH", cookie: to.cookie, body: { action: "confirm" } });
  assert.equal(confirmed.payload.status, "confirmed", JSON.stringify(confirmed.payload));
  return created.payload;
}

test(`graph engine reports ${expectedEngine}`, async () => {
  const user = await register("상태 확인", `graph-status-${uniqueSuffix()}@example.test`);
  const status = await request("/api/graph/status", { cookie: user.cookie });
  assert.equal(status.payload.engine, expectedEngine, JSON.stringify(status.payload));
  assert.equal(status.payload.degraded, false);
});

test("kinship degree follows weighted family paths", async () => {
  const suffix = uniqueSuffix();
  const me = await register("나", `kin-me-${suffix}@example.test`);
  const father = await register("아버지", `kin-father-${suffix}@example.test`);
  const uncle = await register("큰아버지", `kin-uncle-${suffix}@example.test`);
  const spouse = await register("배우자", `kin-spouse-${suffix}@example.test`);
  await relate(me, father, "family", "parents");
  await relate(father, uncle, "family", "siblings");
  await relate(me, spouse, "family", "spouse");

  const uncleDegree = await request(`/api/graph/kinship?to=${uncle.user.id}`, { cookie: me.cookie });
  assert.equal(uncleDegree.payload.degree, 3, "부모(1) + 형제(2) = 3촌");
  assert.deepEqual(uncleDegree.payload.path.map((step) => step.toUser.id), [father.user.id, uncle.user.id]);
  assert.equal((await request(`/api/graph/kinship?to=${spouse.user.id}`, { cookie: me.cookie })).payload.degree, 0, "배우자는 무촌");
  // 배우자 쪽에서 큰아버지까지: 배우자(0) + 부모(1) + 형제(2) = 3
  assert.equal((await request(`/api/graph/kinship?to=${uncle.user.id}`, { cookie: spouse.cookie })).payload.degree, 3);
});

test("traversal goes deeper than the old 5–6 hop caps", async () => {
  const suffix = uniqueSuffix();
  const chain = [];
  for (let index = 0; index < 9; index += 1) chain.push(await register(`사슬 ${index}`, `chain-${index}-${suffix}@example.test`));
  for (let index = 0; index < chain.length - 1; index += 1) await relate(chain[index], chain[index + 1], "friend", "1");

  const layers = await request("/api/graph/expand?depth=10&kinds=friend", { cookie: chain[0].cookie });
  assert.deepEqual(layers.payload.map((layer) => layer.hop), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(layers.payload[7].users[0].id, chain[8].user.id);
  assert.equal(layers.payload[7].users[0].email, undefined, "2단계 이상은 이메일 없이");

  const path = await request(`/api/graph/path?to=${chain[8].user.id}&maxDepth=20`, { cookie: chain[0].cookie });
  assert.equal(path.payload.length, 8, "8단계 경로");
  const short = await request(`/api/graph/path?to=${chain[8].user.id}&maxDepth=4`, { cookie: chain[0].cookie });
  assert.equal(short.payload, null, "요청한 깊이 안에서만 찾는다");

  // 해제하면 그래프에서도 바로 끊긴다(Memgraph 증분 동기화 확인).
  const relations = await request("/api/relations/me?kind=friend", { cookie: chain[4].cookie });
  const toNext = relations.payload.find((relation) => relation.toUserId === chain[5].user.id);
  await request(`/api/relations/${toNext.id}/revoke`, { method: "PATCH", cookie: chain[4].cookie });
  assert.equal((await request(`/api/graph/path?to=${chain[8].user.id}`, { cookie: chain[0].cookie })).payload, null);
});

test("custom relation types carry names to both sides", async () => {
  const suffix = uniqueSuffix();
  const senior = await register("사수", `senior-${suffix}@example.test`);
  const junior = await register("부사수", `junior-${suffix}@example.test`);
  const type = await request("/api/relation-types", { method: "POST", cookie: senior.cookie, body: { category: "work", name: "부사수", reverseName: "사수" } });
  assert.equal(type.response.status, 201, JSON.stringify(type.payload));
  assert.equal((await request("/api/relation-types", { method: "POST", cookie: senior.cookie, body: { category: "work", name: "부사수" } })).response.status, 409);
  assert.equal((await request("/api/relation-types", { method: "POST", cookie: senior.cookie, body: { category: "work", name: "x", degree: 2 } })).response.status, 400,
    "촌수는 가족 분류에서만");

  await relate(senior, junior, "work", type.payload.subtype);
  const seniorView = await request("/api/relations/me?kind=work", { cookie: senior.cookie });
  const juniorView = await request("/api/relations/me?kind=work", { cookie: junior.cookie });
  assert.equal(seniorView.payload[0].meta.rel, "부사수");
  assert.equal(juniorView.payload[0].meta.rel, "사수", "수락한 쪽에는 반대쪽 이름");
  assert.equal((await request(`/api/relation-types/${type.payload.id}`, { method: "DELETE", cookie: senior.cookie })).response.status, 409, "사용 중인 종류는 못 지운다");

  const network = await request("/api/graph/network?depth=1", { cookie: junior.cookie });
  const edge = network.payload.edges.find((item) => item.type === "relation");
  assert.equal(edge.label, "사수");
  assert.equal(network.payload.edges.filter((item) => item.type === "relation").length, 1, "양방향 관계는 한 줄로");
});

test("unlimited groups: invite acceptance, privacy and network traversal", async () => {
  const suffix = uniqueSuffix();
  const owner = await register("그룹장", `g-owner-${suffix}@example.test`);
  const member = await register("구성원", `g-member-${suffix}@example.test`);
  const memberFriend = await register("구성원의 친구", `g-friend-${suffix}@example.test`);
  const outsider = await register("외부인", `g-out-${suffix}@example.test`);
  await relate(member, memberFriend, "friend", "1");

  const groups = [];
  for (const name of ["등산회", "독서모임", "회사 동기"]) {
    const created = await request("/api/groups", { method: "POST", cookie: owner.cookie, body: { name, kind: name === "회사 동기" ? "회사" : "동호회" } });
    assert.equal(created.response.status, 201, JSON.stringify(created.payload));
    groups.push(created.payload);
  }
  const group = groups[0];
  const invited = await request(`/api/groups/${group.id}/members`, { method: "POST", cookie: owner.cookie, body: { userId: member.user.id, role: "총무" } });
  assert.equal(invited.response.status, 201);
  await request(`/api/groups/${group.id}/members`, { method: "POST", cookie: owner.cookie, body: { name: "미가입 회원" } });
  assert.equal((await request(`/api/groups/${group.id}`, { cookie: outsider.cookie })).response.status, 404, "구성원이 아니면 그룹을 못 본다");

  let network = await request("/api/graph/network?depth=3", { cookie: owner.cookie });
  assert.ok(!network.payload.nodes.some((node) => node.id === member.user.id), "수락 전에는 연결되지 않는다");

  const mine = await request("/api/groups", { cookie: member.cookie });
  const invitation = mine.payload.groups.find((item) => item.id === group.id);
  assert.equal(invitation.myStatus, "invited");
  const detail = await request(`/api/groups/${group.id}`, { cookie: member.cookie });
  const myRow = detail.payload.members.find((row) => row.user?.id === member.user.id);
  await request(`/api/groups/${group.id}/members/${myRow.id}/respond`, { method: "PATCH", cookie: member.cookie, body: { action: "accept" } });

  network = await request("/api/graph/network?depth=3", { cookie: owner.cookie });
  const hop = (id) => network.payload.nodes.find((node) => node.id === id)?.hop;
  assert.equal(hop(group.id), 1, "내 그룹은 1단계");
  assert.equal(hop(member.user.id), 2, "그룹을 거친 구성원은 2단계");
  assert.equal(hop(memberFriend.user.id), 3, "구성원의 친구는 3단계");
  assert.equal(network.payload.nodes.find((node) => node.id === memberFriend.user.id).email, undefined);
  assert.ok(network.payload.edges.some((edge) => edge.type === "member" && edge.target === group.id && edge.source === member.user.id));

  // 남의 그룹은 지나가지 않는다: 구성원의 친구 입장에서 owner의 그룹은 보이지 않는다.
  const friendView = await request("/api/graph/network?depth=5", { cookie: memberFriend.cookie });
  assert.ok(!friendView.payload.nodes.some((node) => node.id === group.id));

  const left = await request(`/api/groups/${group.id}/members/${myRow.id}`, { method: "DELETE", cookie: member.cookie });
  assert.equal(left.payload.ok, true);
  network = await request("/api/graph/network?depth=3", { cookie: owner.cookie });
  assert.ok(!network.payload.nodes.some((node) => node.id === member.user.id), "나가면 연결이 끊긴다");
  assert.equal((await request("/api/groups", { cookie: owner.cookie })).payload.groups.length, 3);
});

test("network pending=1: 내 수락 대기 관계만 점선(verified:false)으로, 남에게는 보이지 않음", async () => {
  const suffix = uniqueSuffix();
  const me = await register("대기 확인", `pend-me-${suffix}@example.test`);
  const friend = await register("인증 친구", `pend-friend-${suffix}@example.test`);
  const asked = await register("요청 받은 사람", `pend-asked-${suffix}@example.test`);
  await relate(me, friend, "friend", "1");
  const sent = await request("/api/relations", { method: "POST", cookie: me.cookie, body: { toUserId: asked.user.id, kind: "work" } });
  assert.equal(sent.response.status, 201, JSON.stringify(sent.payload));

  const plain = await request("/api/graph/network?depth=2", { cookie: me.cookie });
  assert.ok(!plain.payload.nodes.some((node) => node.id === asked.user.id), "기본값은 기존 계약 그대로(대기 관계 없음)");
  assert.ok(plain.payload.edges.filter((edge) => edge.type === "relation").every((edge) => edge.verified === true));

  const withPending = await request("/api/graph/network?depth=2&pending=1", { cookie: me.cookie });
  const node = withPending.payload.nodes.find((item) => item.id === asked.user.id);
  assert.equal(node.pendingOnly, true);
  assert.equal(node.hop, null);
  assert.equal(node.email, undefined, "대기 상대는 이름·사진만");
  const edge = withPending.payload.edges.find((item) => item.target === asked.user.id);
  assert.equal(edge.verified, false);
  assert.equal(edge.outgoing, true);
  assert.equal(edge.category, "work");

  const friendView = await request("/api/graph/network?depth=2&pending=1", { cookie: friend.cookie });
  assert.ok(!friendView.payload.nodes.some((item) => item.id === asked.user.id), "남의 대기 관계는 보이지 않는다");
  const askedView = await request("/api/graph/network?depth=2&pending=1", { cookie: asked.cookie });
  assert.equal(askedView.payload.edges.find((item) => item.source === me.user.id)?.outgoing, false, "받은 쪽에서도 대기 관계가 보인다");
});
