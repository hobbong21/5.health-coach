// 약관 · 정책 동의(/api/consents, 가입 시 consents)
import assert from "node:assert/strict";
import { test } from "node:test";
import { register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer();
const ALL = { terms: true, privacy: true, sensitive: true, age14: true };

test("consents: missing until agreed, required ones cannot be refused at signup, per-user", async () => {
  const me = await register("동의", `legal-${uniqueSuffix()}@example.test`);
  let state = (await request("/api/consents", { cookie: me.cookie })).payload;
  assert.deepEqual(state.missing.sort(), ["age14", "privacy", "sensitive", "terms"]);

  assert.equal((await request("/api/consents", { method: "PUT", cookie: me.cookie, body: { consents: { hacked: true } } })).response.status, 400);
  assert.equal((await request("/api/consents", { method: "PUT", cookie: me.cookie, body: { consents: { terms: "yes" } } })).response.status, 400);
  state = (await request("/api/consents", { method: "PUT", cookie: me.cookie, body: { consents: ALL } })).payload;
  assert.deepEqual(state.missing, []);
  assert.equal(state.items.sensitive.agreed, true);
  assert.equal(state.items.sensitive.version, state.versions.sensitive);
  assert.ok(state.items.terms.at);

  // 다른 사람에게는 보이지 않음
  const other = await register("다른", `legal-o-${uniqueSuffix()}@example.test`);
  assert.equal((await request("/api/consents", { cookie: other.cookie })).payload.missing.length, 4);
  assert.equal((await request("/api/consents")).response.status, 401);

  // 가입 때 필수 하나라도 빠지면 거부, 모두 동의하면 바로 기록
  const phone = `010-${String(Date.now() % 10000).padStart(4, "0")}-9${String(Math.floor(Math.random() * 1000)).padStart(3, "0")}`;
  const otp = async () => (await request("/api/auth/otp/request", { method: "POST", body: { channel: "sms", target: phone, purpose: "register" } })).payload.demoCode;
  const base = { phone, password: "gpass-test-1234", name: "가입" };
  const refused = await request("/api/auth/signup", { method: "POST", body: { ...base, otp: await otp(), consents: { ...ALL, sensitive: false } } });
  assert.equal(refused.response.status, 400);
  const ok = await request("/api/auth/signup", { method: "POST", body: { ...base, otp: await otp(), consents: ALL } });
  assert.equal(ok.response.status, 201, JSON.stringify(ok.payload));
  const login = await request("/api/auth/login/password", { method: "POST", body: { email: phone, password: base.password, deviceId: "legal-device" } });
  const cookie = login.response.headers.get("set-cookie").split(";")[0];
  assert.deepEqual((await request("/api/consents", { cookie })).payload.missing, []);
});
