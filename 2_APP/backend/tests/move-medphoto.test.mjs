// 오늘의 움직임(걸음 · 화면 사용 시간 단계 문구)과 복약 사진 저장(/api/care/today-move · screen-time · med-photos)
import assert from "node:assert/strict";
import { test } from "node:test";
import { baseUrl, register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer();

const kstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

test("today-move: step tiers change at 2,000 · 5,000 · 10,000 and screen-time warnings escalate", async () => {
  const me = await register("걸음", `move-${uniqueSuffix()}@example.test`);
  const empty = await request("/api/care/today-move", { cookie: me.cookie });
  assert.equal(empty.payload.steps.value, null);
  assert.equal(empty.payload.steps.tier.level, "start");
  assert.equal(empty.payload.screen.tier, null);

  const today = kstToday();
  const levels = [];
  for (const steps of [1999, 2000, 5000, 9999, 10000]) {
    await request(`/api/care/activity/${today}`, { method: "PUT", cookie: me.cookie, body: { steps } });
    const move = await request("/api/care/today-move", { cookie: me.cookie });
    levels.push([steps, move.payload.steps.tier.level, move.payload.steps.tier.toNext]);
  }
  assert.deepEqual(levels, [[1999, "start", 1], [2000, "good", 3000], [5000, "great", 5000], [9999, "great", 1], [10000, "best", 0]]);

  assert.equal((await request(`/api/care/screen-time/${today}`, { method: "PUT", cookie: me.cookie, body: { minutes: 2000 } })).response.status, 400);
  const tiers = [];
  for (const minutes of [30, 90, 150, 300, 400]) {
    const saved = await request(`/api/care/screen-time/${today}`, { method: "PUT", cookie: me.cookie, body: { minutes, source: "device" } });
    tiers.push(saved.payload.screen.tier.level);
  }
  assert.deepEqual(tiers, ["normal", "normal", "caution", "high", "high"]);
  const last = await request("/api/care/today-move", { cookie: me.cookie });
  assert.match(last.payload.screen.tier.title, /뇌가 줄어들고/u);
  assert.equal(last.payload.screen.source, "device");
});

test("med-photos: a photo saves and checks the chosen doses; only the owner can see it", async () => {
  const me = await register("복약사진", `medphoto-${uniqueSuffix()}@example.test`);
  const other = await register("남", `medphoto-o-${uniqueSuffix()}@example.test`);
  const med = await request("/api/care/medications", { method: "POST", cookie: me.cookie, body: { name: "혈압약", times: ["08:00", "20:00"] } });
  const medId = med.payload.medication.id;
  const upload = (cookie, body, type, doses) => fetch(`${baseUrl}/api/care/med-photos`, {
    method: "POST", headers: { Cookie: cookie, "Content-Type": type, "x-doses": encodeURIComponent(JSON.stringify(doses)), "x-note": encodeURIComponent("아침 약") }, body,
  }).then(async (response) => ({ response, payload: await response.json() }));
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);

  assert.equal((await upload(me.cookie, Buffer.from("nope"), "image/jpeg", [])).response.status, 400, "JPEG가 아니면 거절");
  assert.equal((await upload(me.cookie, jpg, "image/jpeg", [{ medicationId: medId, slot: "12:00" }])).response.status, 400, "복용 시각이 아니면 거절");
  assert.equal((await upload(other.cookie, jpg, "image/jpeg", [{ medicationId: medId, slot: "08:00" }])).response.status, 400, "남의 약은 거절");

  const saved = await upload(me.cookie, jpg, "image/jpeg", [{ medicationId: medId, slot: "08:00" }]);
  assert.equal(saved.response.status, 201, JSON.stringify(saved.payload));
  assert.equal(saved.payload.today.taken, 1);
  assert.equal(saved.payload.photo.note, "아침 약");
  assert.equal(saved.payload.photo.doses[0].name, "혈압약");

  const list = await request("/api/care/med-photos", { cookie: me.cookie });
  assert.equal(list.payload.photos.length, 1);
  const id = list.payload.photos[0].id;
  const image = await fetch(`${baseUrl}/api/care/med-photos/${id}`, { headers: { Cookie: me.cookie } });
  assert.equal(image.headers.get("content-type"), "image/jpeg");
  assert.deepEqual([...Buffer.from(await image.arrayBuffer())], [...jpg]);
  assert.equal((await fetch(`${baseUrl}/api/care/med-photos/${id}`, { headers: { Cookie: other.cookie } })).status, 404);
  assert.equal((await request(`/api/care/med-photos/${id}`, { method: "DELETE", cookie: me.cookie })).response.status, 200);
  assert.equal((await request("/api/care/med-photos", { cookie: me.cookie })).payload.photos.length, 0);
  // 사진을 지워도 복용 체크는 남는다(체크는 따로 풀 수 있음).
  assert.equal((await request("/api/care/medications", { cookie: me.cookie })).payload.today.taken, 1);
});
