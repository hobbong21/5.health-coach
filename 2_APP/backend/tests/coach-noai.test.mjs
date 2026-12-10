// AI 키가 없는 서버: 상담은 503, 응급 안내는 그대로 동작.
import assert from "node:assert/strict";
import { test } from "node:test";
import { register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer({ env: { ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "", GPASS_AI: "" } });

test("without an AI key: chat says not connected, emergency rule still answers", async () => {
  const user = await register("키없음", `coach-noai-${uniqueSuffix()}@example.test`);
  assert.equal((await request("/api/consultant/settings", { cookie: user.cookie })).payload.settings.ai.configured, false);
  assert.equal((await request("/api/consultant", { cookie: user.cookie })).payload.ai.configured, false);
  const ask = (message) => request("/api/consultant/chat", { method: "POST", cookie: user.cookie, body: { message } });
  assert.equal((await ask("감기 예방법 알려 주세요")).response.status, 503);
  assert.match((await ask("숨을 못 쉬겠어요")).payload.messages[1].content, /119/u);
});
