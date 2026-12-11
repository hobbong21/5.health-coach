// 안심 케어(월 5,500원 정액): 구독 · 대상자 동의 · 위치 · 위험 신호 알림 · 움직임 없음 점검.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectSocket, nextEvent, register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer();

async function pair(label) {
  const suffix = uniqueSuffix();
  const child = await register("자녀", `g-child-${label}-${suffix}@example.test`);
  const parent = await register("어머니", `g-parent-${label}-${suffix}@example.test`);
  const created = await request("/api/relations", { method: "POST", cookie: child.cookie, body: { toUserId: parent.user.id, kind: "family", subtype: "children" } });
  await request(`/api/relations/${created.payload.id}/respond`, { method: "PATCH", cookie: parent.cookie, body: { action: "confirm" } });
  return { child, parent };
}
async function subscribe(cookie) {
  const prepared = await request("/api/payments/prepare", { method: "POST", cookie, body: { itemType: "monitor_monthly" } });
  assert.equal(prepared.payload.amount, 5500);
  const verified = await request("/api/payments/verify", { method: "POST", cookie, body: { paymentId: prepared.payload.paymentId } });
  assert.equal(verified.payload.status, "paid");
}
async function link({ child, parent }, share = { location: true, health: true, alerts: true }) {
  const invited = await request("/api/monitor/invites", { method: "POST", cookie: child.cookie, body: { memberId: parent.user.id, reason: "parent" } });
  assert.equal(invited.response.status, 201, JSON.stringify(invited.payload));
  const accepted = await request(`/api/monitor/links/${invited.payload.link.id}`, { method: "PUT", cookie: parent.cookie, body: { accept: true, locationConsent: true, share } });
  assert.equal(accepted.payload.link.status, "active");
  return invited.payload.link.id;
}

test("subscription is required, and only related people can be invited", async () => {
  const { child, parent } = await pair("sub");
  const stranger = await register("남", `g-stranger-${uniqueSuffix()}@example.test`);
  const noSub = await request("/api/monitor/invites", { method: "POST", cookie: child.cookie, body: { memberId: parent.user.id, reason: "parent" } });
  assert.equal(noSub.response.status, 402);
  await subscribe(child.cookie);
  const plan = await request("/api/monitor/plan", { cookie: child.cookie });
  assert.equal(plan.payload.subscription.active, true);
  assert.equal(plan.payload.plan.price, 5500);
  const notRelated = await request("/api/monitor/invites", { method: "POST", cookie: child.cookie, body: { memberId: stranger.user.id, reason: "other" } });
  assert.equal(notRelated.response.status, 403);
  // 대상자가 수락하기 전에는 위치 · 건강을 볼 수 없다.
  const invited = await request("/api/monitor/invites", { method: "POST", cookie: child.cookie, body: { memberId: parent.user.id, reason: "parent" } });
  await request("/api/monitor/location", { method: "POST", cookie: parent.cookie, body: { lat: 37.5, lng: 127.0 } });
  const pending = (await request("/api/monitor/members", { cookie: child.cookie })).payload.members[0];
  assert.equal(pending.status, "pending");
  assert.equal(pending.location, undefined);
  // 위치 공유 수락에는 위치정보 제공 동의가 필요하다.
  const noConsent = await request(`/api/monitor/links/${invited.payload.link.id}`, { method: "PUT", cookie: parent.cookie, body: { accept: true } });
  assert.equal(noConsent.response.status, 400);
  const watchers = await request("/api/monitor/watchers", { cookie: parent.cookie });
  assert.equal(watchers.payload.watchers[0].watcherSubscribed, true);
});

test("location, dangerous vitals and SOS reach the subscriber in real time", async () => {
  const people = await pair("live");
  await subscribe(people.child.cookie);
  await link(people);
  const socket = await connectSocket(people.child.cookie);
  try {
    const locationEvent = nextEvent(socket, "monitor:location");
    await request("/api/monitor/location", { method: "POST", cookie: people.parent.cookie, body: { lat: 37.51, lng: 127.06, accuracy: 20, battery: 80, moving: true } });
    assert.equal((await locationEvent).lat, 37.51);
    const members = (await request("/api/monitor/members", { cookie: people.child.cookie })).payload.members;
    assert.equal(members[0].location.lng, 127.06);

    const bpAlert = nextEvent(socket, "monitor:alert");
    await request("/api/care/vitals", { method: "POST", cookie: people.parent.cookie, body: { type: "bp", systolic: 185, diastolic: 110 } });
    const alert = await bpAlert;
    assert.equal(alert.level, "critical");
    assert.match(alert.body, /185\/110/u);
    // 같은 종류는 6시간 안에 다시 보내지 않는다.
    await request("/api/care/vitals", { method: "POST", cookie: people.parent.cookie, body: { type: "bp", systolic: 190, diastolic: 112 } });
    // 정상 수치는 알림 없음.
    await request("/api/care/vitals", { method: "POST", cookie: people.parent.cookie, body: { type: "bp", systolic: 120, diastolic: 78 } });

    const spo2Alert = nextEvent(socket, "monitor:alert");
    const now = new Date().toISOString();
    await request("/api/care/wearable/sync", { method: "POST", cookie: people.parent.cookie, body: { source: "health_connect", samples: [{ type: "spo2", value: 86, start: now, end: now, uid: `s-${uniqueSuffix()}` }] } });
    assert.equal((await spo2Alert).kind, "health_spo2");

    const sosAlert = nextEvent(socket, "monitor:alert");
    const sos = await request("/api/monitor/sos", { method: "POST", cookie: people.parent.cookie, body: { lat: 37.5, lng: 127 } });
    assert.equal(sos.payload.notified, 1);
    assert.equal((await sosAlert).kind, "sos");

    const alerts = (await request("/api/monitor/alerts", { cookie: people.child.cookie })).payload;
    assert.deepEqual(alerts.alerts.map((item) => item.kind).sort(), ["health_bp", "health_spo2", "sos"]);
    assert.equal(alerts.unread, 3);
    await request("/api/monitor/alerts/read", { method: "PUT", cookie: people.child.cookie, body: {} });
    assert.equal((await request("/api/monitor/alerts", { cookie: people.child.cookie })).payload.unread, 0);
  } finally {
    socket.disconnect();
  }
});

test("the member controls sharing and can disconnect at any time", async () => {
  const people = await pair("share");
  await subscribe(people.child.cookie);
  const linkId = await link(people, { location: false, health: true, alerts: false });
  // 위치 공유를 끈 대상자의 위치는 저장하지 않는다.
  const stored = await request("/api/monitor/location", { method: "POST", cookie: people.parent.cookie, body: { lat: 37.5, lng: 127.0 } });
  assert.equal(stored.payload.stored, false);
  // 알림 공유를 끄면 SOS도 보내지 않는다.
  assert.equal((await request("/api/monitor/sos", { method: "POST", cookie: people.parent.cookie, body: {} })).payload.notified, 0);
  await request("/api/care/vitals", { method: "POST", cookie: people.parent.cookie, body: { type: "glucose", value: 55, context: "random" } });
  const member = (await request("/api/monitor/members", { cookie: people.child.cookie })).payload.members[0];
  assert.equal(member.location, null);
  assert.equal(member.health.find((item) => item.type === "glucose").value, "55");
  assert.equal((await request("/api/monitor/alerts", { cookie: people.child.cookie })).payload.alerts.length, 0);
  // 끊으면 목록에서 사라진다.
  await request(`/api/monitor/links/${linkId}`, { method: "PUT", cookie: people.parent.cookie, body: { revoke: true } });
  assert.equal((await request("/api/monitor/members", { cookie: people.child.cookie })).payload.members.length, 0);
  // 보호자의 움직임 없음 기준 시간 검증.
  const again = await link(people);
  assert.equal((await request(`/api/monitor/links/${again}`, { method: "PUT", cookie: people.child.cookie, body: { inactivityHours: 1 } })).response.status, 400);
  assert.equal((await request(`/api/monitor/links/${again}`, { method: "PUT", cookie: people.child.cookie, body: { inactivityHours: 6 } })).payload.link.inactivityHours, 6);
});
