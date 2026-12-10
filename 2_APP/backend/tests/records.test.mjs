// 건강검진 기록 · 결과지 파일 · 스마트워치 기록(/api/care/checkups* · /api/care/checkup-files* · /api/care/wearable*)
import assert from "node:assert/strict";
import { test } from "node:test";
import { baseUrl, register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer({ env: { GPASS_NHIS_PROVIDER: "mock" } });

test("checkups: standard items are judged by the public NHIS bands, with trends", async () => {
  const me = await register("검진", `rec-checkup-${uniqueSuffix()}@example.test`);
  await request("/api/health", { method: "PUT", cookie: me.cookie, body: { sex: "남" } });
  const items = await request("/api/care/checkup-items", { cookie: me.cookie });
  assert.ok(items.payload.items.some((item) => item.code === "fbs" && item.judged));

  const bad = await request("/api/care/checkups", { method: "POST", cookie: me.cookie, body: { examDate: "2025-04-01", items: [{ code: "nope", value: 1 }] } });
  assert.equal(bad.response.status, 400);
  const first = await request("/api/care/checkups", { method: "POST", cookie: me.cookie, body: {
    examDate: "2024-04-01", kind: "general", judgement: "normalB", agency: "가나병원",
    items: [{ code: "fbs", value: 98 }, { code: "ldl", value: "135" }, { code: "ggt", value: 70 }, { code: "urine_protein", value: "음성" }, { code: "custom:비타민D", name: "비타민D", value: 18, unit: "ng/mL" }],
  } });
  assert.equal(first.response.status, 201, JSON.stringify(first.payload));
  const flags = Object.fromEntries(first.payload.checkup.items.map((item) => [item.code, item.flag]));
  assert.deepEqual(flags, { fbs: "normalA", ldl: "normalB", ggt: "normalB", urine_protein: "normalA", "custom:비타민D": null });
  const second = await request("/api/care/checkups", { method: "POST", cookie: me.cookie, body: { examDate: "2026-04-01", items: [{ code: "fbs", value: 130 }] } });
  assert.equal(second.payload.checkup.items[0].flag, "suspect");
  assert.equal(second.payload.checkup.counts.suspect, 1);

  const detail = await request(`/api/care/checkups/${second.payload.checkup.id}`, { cookie: me.cookie });
  assert.deepEqual(detail.payload.trends.fbs.map((point) => point.value), [98, 130]);
  const list = await request("/api/care/checkups", { cookie: me.cookie });
  assert.deepEqual(list.payload.checkups.map((item) => item.examDate), ["2026-04-01", "2024-04-01"]);

  const other = await register("남", `rec-other-${uniqueSuffix()}@example.test`);
  assert.equal((await request(`/api/care/checkups/${second.payload.checkup.id}`, { cookie: other.cookie })).response.status, 404, "남의 검진은 못 본다");
  assert.equal((await request(`/api/care/checkups/${second.payload.checkup.id}`, { method: "DELETE", cookie: me.cookie })).response.status, 200);
});

test("NHIS import goes through the provider adapter and does not duplicate", async () => {
  const me = await register("공단", `rec-nhis-${uniqueSuffix()}@example.test`);
  const sync = () => request("/api/care/checkups/sync/nhis", { method: "POST", cookie: me.cookie });
  const once = await sync();
  assert.equal(once.response.status, 200, JSON.stringify(once.payload));
  assert.equal(once.payload.added, 1);
  assert.equal((await sync()).payload.added, 0, "같은 기록은 덮어쓴다");
  const list = await request("/api/care/checkups", { cookie: me.cookie });
  assert.equal(list.payload.checkups.length, 1);
  assert.equal(list.payload.checkups[0].source, "nhis");
});

test("result files: PDF/JPG/PNG only, owner only, linked to a checkup", async () => {
  const me = await register("파일", `rec-file-${uniqueSuffix()}@example.test`);
  const upload = (body, type, name = "결과지.pdf") => fetch(`${baseUrl}/api/care/checkup-files`, {
    method: "POST", headers: { Cookie: me.cookie, "Content-Type": type, "x-filename": encodeURIComponent(name) }, body,
  }).then(async (response) => ({ response, payload: await response.json() }));
  const pdf = Buffer.from("%PDF-1.4\n견본\n%%EOF");
  assert.equal((await upload(Buffer.from("not a pdf"), "application/pdf")).response.status, 400, "내용이 PDF가 아니면 거절");
  assert.equal((await upload(pdf, "text/plain")).response.status, 400);
  const saved = await upload(pdf, "application/pdf");
  assert.equal(saved.response.status, 201, JSON.stringify(saved.payload));
  assert.equal(saved.payload.file.filename, "결과지.pdf");

  const checkup = await request("/api/care/checkups", { method: "POST", cookie: me.cookie, body: { examDate: "2026-03-02", fileIds: [saved.payload.file.id] } });
  assert.equal(checkup.payload.checkup.source, "file");
  assert.equal(checkup.payload.checkup.files[0].id, saved.payload.file.id);

  const download = await fetch(`${baseUrl}/api/care/checkup-files/${saved.payload.file.id}`, { headers: { Cookie: me.cookie } });
  assert.equal(download.headers.get("content-type"), "application/pdf");
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), pdf);
  const other = await register("남2", `rec-file2-${uniqueSuffix()}@example.test`);
  assert.equal((await fetch(`${baseUrl}/api/care/checkup-files/${saved.payload.file.id}`, { headers: { Cookie: other.cookie } })).status, 404);

  await request(`/api/care/checkups/${checkup.payload.checkup.id}`, { method: "DELETE", cookie: me.cookie });
  assert.equal((await request("/api/care/checkup-files", { cookie: me.cookie })).payload.files.length, 0, "검진을 지우면 결과지도 지운다");
});

test("wearable sync: validated, de-duplicated, summarized per day", async () => {
  const me = await register("워치", `rec-wear-${uniqueSuffix()}@example.test`);
  const at = (hoursAgo) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const samples = [
    { type: "heart_rate", value: 60, start: at(30), end: at(30), uid: "hr1", device: "Galaxy Watch" },
    { type: "heart_rate", value: 80, start: at(29), end: at(29), uid: "hr2", device: "Galaxy Watch" },
    { type: "resting_heart_rate", value: 58, start: at(29), end: at(29), uid: "rhr1" },
    { type: "spo2", value: 97, start: at(29), end: at(29), uid: "o2" },
    { type: "sleep_deep", value: 70, start: at(8), end: at(7), uid: "deep1" },
    { type: "blood_pressure", value: 128, value2: 82, start: at(2), end: at(2), uid: "bp1" },
    { type: "heart_rate", value: 900, start: at(2), end: at(2), uid: "bad" },
    { type: "unknown", value: 1, start: at(2), end: at(2), uid: "bad2" },
  ];
  const sync = () => request("/api/care/wearable/sync", { method: "POST", cookie: me.cookie, body: { source: "health_connect", samples } });
  const first = await sync();
  assert.deepEqual([first.payload.added, first.payload.skipped], [6, 2]);
  assert.equal((await sync()).payload.added, 0, "같은 기록은 한 번만");
  const summary = await request("/api/care/wearable?days=7", { cookie: me.cookie });
  const merged = Object.assign({}, ...summary.payload.days);
  assert.equal(merged.heart_rate, 70);
  assert.equal(merged.heart_rate_max, 80);
  assert.equal(merged.resting_heart_rate, 58);
  assert.equal(merged.sleep_deep, 70);
  assert.equal(merged.blood_pressure, "128/82");
  assert.deepEqual(summary.payload.devices, ["Galaxy Watch"]);
  assert.equal((await request("/api/care/wearable", { method: "DELETE", cookie: me.cookie })).payload.removed, 6);
});
