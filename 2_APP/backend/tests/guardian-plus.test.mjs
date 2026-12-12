// 안심 케어 확장(2026-12-12): 체험 · 연간 · 형제자매 함께 지키기 · 알림 뒤 조치(확인 · 넘기기) · 안부 체크 · 오늘의 가족 · 연장 안내.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectSocket, nextEvent, register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer();

const ADMIN = { "x-admin-key": "1234" };
const tick = (now) => request("/api/admin/monitor/tick", { method: "POST", headers: ADMIN, body: now ? { now: new Date(now).toISOString() } : {} });
const kstHm = (time) => new Date(time + 9 * 3_600_000).toISOString().slice(11, 16);

async function relate(a, b) {
  const created = await request("/api/relations", { method: "POST", cookie: a.cookie, body: { toUserId: b.user.id, kind: "family", subtype: "siblings" } });
  await request(`/api/relations/${created.payload.id}/respond`, { method: "PATCH", cookie: b.cookie, body: { action: "confirm" } });
}
async function pay(cookie, itemType = "monitor_monthly") {
  const prepared = await request("/api/payments/prepare", { method: "POST", cookie, body: { itemType } });
  const verified = await request("/api/payments/verify", { method: "POST", cookie, body: { paymentId: prepared.payload.paymentId } });
  assert.equal(verified.payload.status, "paid");
  return prepared.payload.amount;
}
async function watch(watcher, member, share = { location: false, health: true, alerts: true, checkin: true }) {
  const invited = await request("/api/monitor/invites", { method: "POST", cookie: watcher.cookie, body: { memberId: member.user.id, reason: "parent" } });
  assert.equal(invited.response.status, 201, JSON.stringify(invited.payload));
  await request(`/api/monitor/links/${invited.payload.link.id}`, { method: "PUT", cookie: member.cookie, body: { accept: true, share } });
  return invited.payload.link.id;
}
async function family(label) {
  const suffix = uniqueSuffix();
  const mom = await register("어머니", `gp-mom-${label}-${suffix}@example.test`);
  const sister = await register("누나", `gp-sis-${label}-${suffix}@example.test`);
  const brother = await register("동생", `gp-bro-${label}-${suffix}@example.test`);
  await relate(sister, mom);
  await relate(brother, mom);
  await relate(sister, brother);
  return { mom, sister, brother };
}

test("14-day trial once, yearly plan, and siblings share one subscription and take turns paying", async () => {
  const { mom, sister, brother } = await family("plan");
  const trial = await request("/api/monitor/trial", { method: "POST", cookie: sister.cookie });
  assert.equal(trial.response.status, 201);
  assert.equal(trial.payload.subscription.trial, true);
  assert.equal(trial.payload.plan.tagline.includes("워치가 없어도"), true);
  const days = (Date.parse(trial.payload.subscription.currentPeriodEnd) - Date.now()) / 86_400_000;
  assert.ok(days > 13.9 && days <= 14);
  // 체험은 한 번만
  assert.equal((await request("/api/monitor/trial", { method: "POST", cookie: sister.cookie })).response.status, 400);

  // 공동 보호자 초대 → 수락하면 동생도 구독 혜택(자기 결제 없이)
  assert.equal((await request("/api/monitor/family/invites", { method: "POST", cookie: brother.cookie, body: { userId: sister.user.id } })).response.status, 402);
  const invited = await request("/api/monitor/family/invites", { method: "POST", cookie: sister.cookie, body: { userId: brother.user.id } });
  assert.equal(invited.response.status, 201, JSON.stringify(invited.payload));
  const pending = (await request("/api/monitor/plan", { cookie: brother.cookie })).payload;
  assert.equal(pending.subscription.active, false);
  assert.equal(pending.familyInvites[0].ownerId, sister.user.id);
  const accepted = (await request(`/api/monitor/family/${sister.user.id}`, { method: "PUT", cookie: brother.cookie, body: { accept: true } })).payload;
  assert.equal(accepted.subscription.active, true);
  assert.equal(accepted.subscription.role, "co_guardian");
  assert.equal(accepted.family.split.people, 2);
  assert.equal(accepted.family.split.monthlyEach, 2750);
  // 동생도 어머니에게 모니터링 요청을 보낼 수 있다(대상자는 보호자마다 따로 수락)
  await watch(brother, mom);
  // 공동 보호자는 해지할 수 없다
  assert.equal((await request("/api/monitor/cancel", { method: "POST", cookie: brother.cookie })).response.status, 403);

  // 동생이 1개월 결제 → 누나 구독 기간이 30일 늘고, 결제 내역에 동생 이름
  const before = Date.parse((await request("/api/monitor/plan", { cookie: sister.cookie })).payload.subscription.currentPeriodEnd);
  assert.equal(await pay(brother.cookie), 5500);
  const after = (await request("/api/monitor/plan", { cookie: sister.cookie })).payload;
  assert.equal(Math.round((Date.parse(after.subscription.currentPeriodEnd) - before) / 86_400_000), 30);
  assert.equal(after.family.contributions[0].userId, brother.user.id);
  // 누나가 연간 결제 → 365일 더
  assert.equal(await pay(sister.cookie, "monitor_yearly"), 55000);
  const yearly = (await request("/api/monitor/plan", { cookie: sister.cookie })).payload.subscription;
  assert.equal(Math.round((Date.parse(yearly.currentPeriodEnd) - Date.parse(after.subscription.currentPeriodEnd)) / 86_400_000), 365);
  assert.equal(yearly.plan, "monitor_yearly");

  // 구독자가 빼면 동생 혜택이 끝난다
  await request(`/api/monitor/family/members/${brother.user.id}`, { method: "DELETE", cookie: sister.cookie });
  assert.equal((await request("/api/monitor/plan", { cookie: brother.cookie })).payload.subscription.active, false);
});

test("one guardian acknowledges for everyone, and can hand an alert to a sibling", async () => {
  const { mom, sister, brother } = await family("ack");
  await pay(sister.cookie);
  await request("/api/monitor/family/invites", { method: "POST", cookie: sister.cookie, body: { userId: brother.user.id } });
  await request(`/api/monitor/family/${sister.user.id}`, { method: "PUT", cookie: brother.cookie, body: { accept: true } });
  await watch(sister, mom);
  await watch(brother, mom);

  const members = (await request("/api/monitor/members", { cookie: sister.cookie })).payload.members;
  assert.deepEqual(members[0].coWatchers.map((person) => person.id), [brother.user.id]);
  assert.match(members[0].phone ?? "", /^\+82|^010/u);

  const brotherSocket = await connectSocket(brother.cookie);
  try {
    const brotherAlert = nextEvent(brotherSocket, "monitor:alert");
    await request("/api/care/vitals", { method: "POST", cookie: mom.cookie, body: { type: "bp", systolic: 186, diastolic: 112 } });
    const received = await brotherAlert;
    const sisterAlert = (await request("/api/monitor/alerts", { cookie: sister.cookie })).payload.alerts[0];
    assert.equal(sisterAlert.eventId, received.eventId);

    // 누나가 '확인했어요' → 동생 화면에도 확인자 표시
    const ackEvent = nextEvent(brotherSocket, "monitor:ack");
    const acked = await request(`/api/monitor/alerts/${sisterAlert.id}/ack`, { method: "POST", cookie: sister.cookie });
    assert.equal(acked.payload.alert.ackByName, "누나");
    assert.equal((await ackEvent).ackBy, sister.user.id);
    const brotherView = (await request("/api/monitor/alerts", { cookie: brother.cookie })).payload.alerts[0];
    assert.equal(brotherView.ackByName, "누나");

    // 넘기기: 같은 어머니를 지키는 보호자에게만
    const outsider = await register("남", `gp-out-${uniqueSuffix()}@example.test`);
    assert.equal((await request(`/api/monitor/alerts/${sisterAlert.id}/handoff`, { method: "POST", cookie: sister.cookie, body: { toUserId: outsider.user.id } })).response.status, 400);
    const handed = nextEvent(brotherSocket, "monitor:alert");
    const handoff = await request(`/api/monitor/alerts/${sisterAlert.id}/handoff`, { method: "POST", cookie: sister.cookie, body: { toUserId: brother.user.id } });
    assert.equal(handoff.response.status, 201);
    const forwarded = await handed;
    assert.equal(forwarded.handoffFromName, "누나");
    assert.match(forwarded.title, /누나님이 넘김/u);
  } finally {
    brotherSocket.disconnect();
  }
});

test("check-ins: ok is a signal, help alerts at once, silence alerts after the timeout, and the member can turn it off", async () => {
  const { mom, sister } = await family("checkin");
  await pay(sister.cookie);
  const linkId = await watch(sister, mom);
  const now = Date.now();
  const slot = kstHm(now);
  assert.equal((await request(`/api/monitor/links/${linkId}`, { method: "PUT", cookie: sister.cookie, body: { checkin: { times: ["25:00"] } } })).response.status, 400);
  const set = await request(`/api/monitor/links/${linkId}`, { method: "PUT", cookie: sister.cookie, body: { checkin: { times: [slot], timeoutMinutes: 30 } } });
  assert.deepEqual(set.payload.link.checkin, { times: [slot], timeoutMinutes: 30 });

  const momSocket = await connectSocket(mom.cookie);
  const sisterSocket = await connectSocket(sister.cookie);
  try {
    const arrived = nextEvent(momSocket, "monitor:checkin");
    assert.equal((await tick(now)).payload.checkins.created, 1);
    const checkin = await arrived;
    assert.equal(checkin.status, "waiting");
    assert.equal((await tick(now)).payload.checkins.created, 0); // 같은 회차는 한 번만

    // 도움이 필요해요 → 긴급 알림
    const helpAlert = nextEvent(sisterSocket, "monitor:alert");
    const help = await request(`/api/monitor/checkins/${checkin.id}`, { method: "POST", cookie: mom.cookie, body: { answer: "help" } });
    assert.equal(help.payload.notified, 1);
    const alert = await helpAlert;
    assert.equal(alert.kind, "checkin_help");
    assert.equal(alert.level, "critical");
    assert.equal((await request(`/api/monitor/checkins/${checkin.id}`, { method: "POST", cookie: mom.cookie, body: { answer: "ok" } })).response.status, 400);

    // 다른 날 같은 시각: 답이 없으면 기한 뒤 주의 알림, 늦게 답하면 안내
    const tomorrow = now + 86_400_000;
    const created = nextEvent(momSocket, "monitor:checkin");
    await tick(tomorrow);
    const second = await created;
    assert.equal((await tick(tomorrow + 29 * 60_000)).payload.checkins.missed, 0);
    const missedAlert = nextEvent(sisterSocket, "monitor:alert");
    assert.equal((await tick(tomorrow + 31 * 60_000)).payload.checkins.missed, 1);
    assert.equal((await missedAlert).kind, "checkin_missed");
    const lateAlert = nextEvent(sisterSocket, "monitor:alert");
    await request(`/api/monitor/checkins/${second.id}`, { method: "POST", cookie: mom.cookie, body: { answer: "ok" } });
    assert.equal((await lateAlert).kind, "checkin_late");

    // 대상자가 안부 체크를 끄면 더 만들지 않는다
    await request(`/api/monitor/links/${linkId}`, { method: "PUT", cookie: mom.cookie, body: { accept: true, share: { checkin: false } } });
    assert.equal((await tick(now + 2 * 86_400_000)).payload.checkins.created, 0);
  } finally {
    momSocket.disconnect();
    sisterSocket.disconnect();
  }
});

test("the daily family digest uses only what the member shares and is sent once a day", async () => {
  const { mom, sister } = await family("digest");
  await pay(sister.cookie);
  await watch(sister, mom);
  await request("/api/care/vitals", { method: "POST", cookie: mom.cookie, body: { type: "bp", systolic: 128, diastolic: 82 } });
  await request("/api/care/activity/" + new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10), { method: "PUT", cookie: mom.cookie, body: { steps: 4321 } });
  const live = (await request("/api/monitor/digest", { cookie: sister.cookie })).payload;
  assert.equal(live.settings.digestTime, "20:00");
  assert.match(live.digest.text, /어머니: .*혈압 128\/82/u);
  assert.match(live.digest.text, /4,321보/u);

  assert.equal((await request("/api/monitor/settings", { method: "PUT", cookie: sister.cookie, body: { digestTime: "7:00" } })).response.status, 400);
  await request("/api/monitor/settings", { method: "PUT", cookie: sister.cookie, body: { digestTime: "00:00" } });
  const socket = await connectSocket(sister.cookie);
  try {
    const event = nextEvent(socket, "monitor:digest");
    const first = (await tick()).payload;
    assert.ok(first.digests >= 1);
    assert.match((await event).title, /오늘의 가족/u);
    const again = (await tick()).payload;
    assert.equal(again.digests, 0);
  } finally {
    socket.disconnect();
  }
  assert.equal((await request("/api/monitor/digest", { cookie: sister.cookie })).payload.sent.length, 1);

  // 건강 공유를 끄면 건강 항목이 빠진다
  const link = (await request("/api/monitor/watchers", { cookie: mom.cookie })).payload.watchers[0];
  await request(`/api/monitor/links/${link.id}`, { method: "PUT", cookie: mom.cookie, body: { accept: true, share: { health: false } } });
  const hidden = (await request("/api/monitor/digest", { cookie: sister.cookie })).payload.digest;
  assert.equal(hidden.members[0].health, null);
  assert.doesNotMatch(hidden.text, /혈압/u);
});

test("renewal notice goes once to the owner and co-guardians three days before the end", async () => {
  const { sister, brother } = await family("renew");
  await request("/api/monitor/trial", { method: "POST", cookie: sister.cookie });
  await request("/api/monitor/family/invites", { method: "POST", cookie: sister.cookie, body: { userId: brother.user.id } });
  await request(`/api/monitor/family/${sister.user.id}`, { method: "PUT", cookie: brother.cookie, body: { accept: true } });
  const inTwelveDays = Date.now() + 12 * 86_400_000;
  assert.ok((await tick(inTwelveDays)).payload.renewals >= 1);
  assert.equal((await tick(inTwelveDays)).payload.renewals, 0);
  for (const person of [sister, brother]) {
    const kinds = (await request("/api/monitor/alerts", { cookie: person.cookie })).payload.alerts.map((alert) => alert.kind);
    assert.deepEqual(kinds, ["renewal"]);
  }
  // 연장 안내를 끄면 보내지 않는다(구독자만 바꿀 수 있음)
  assert.equal((await request("/api/monitor/plan", { method: "PUT", cookie: sister.cookie, body: { autoRenew: false } })).payload.subscription.autoRenew, false);
});
