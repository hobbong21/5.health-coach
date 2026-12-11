// 헬스케어 카드 요약(/api/care/overview): 기록이 없으면 empty, 기록이 생기면 서버 계산값으로 채움
import assert from "node:assert/strict";
import { test } from "node:test";
import { register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer();
const KEYS = ["health", "insights", "vitals", "journal", "activity", "meds", "visits", "appointments", "family", "screening", "genetics", "genome"];

test("overview: one card per healthcare item, empty until recorded, values from saved records", async () => {
  const me = await register("요약", `ov-${uniqueSuffix()}@example.test`);
  const get = async () => Object.fromEntries((await request("/api/care/overview", { cookie: me.cookie })).payload.cards.map((c) => [c.key, c]));
  let cards = await get();
  assert.deepEqual(Object.keys(cards), KEYS);
  for (const key of KEYS.filter((k) => k !== "genetics")) assert.equal(cards[key].empty, true, key);

  await request("/api/care/vitals", { method: "POST", cookie: me.cookie, body: { type: "bp", systolic: 152, diastolic: 95 } });
  await request("/api/health", { method: "PUT", cookie: me.cookie, body: { blood: "A", height: "170", weight: "65" } });
  await request("/api/care/family-history", { method: "POST", cookie: me.cookie, body: { relation: "father", conditions: ["대장암"] } });
  await request("/api/care/family-history", { method: "POST", cookie: me.cookie, body: { relation: "brother", conditions: ["대장암"] } });
  cards = await get();
  assert.equal(cards.vitals.empty, false);
  assert.match(cards.vitals.value, /152\/95/u);
  assert.equal(cards.vitals.status.level, "high");
  assert.match(cards.health.value, /A형/u);
  assert.equal(cards.family.status.label, "상담 권장");
  assert.equal((await request("/api/care/overview")).response.status, 401);
});
