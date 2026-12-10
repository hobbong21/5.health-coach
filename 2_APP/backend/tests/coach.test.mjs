// AI 건강 컨설턴트(/api/consultant/settings·briefing·rhythm·chat, /api/care/activity).
// AI는 실제 Anthropic API 대신 이 파일이 띄운 가짜 서버(ANTHROPIC_BASE_URL)로 시험한다.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { after, test } from "node:test";
import { connectSocket, nextEvent, register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

const calls = [];
const fake = createServer((incoming, outgoing) => {
  let raw = "";
  incoming.setEncoding("utf8").on("data", (chunk) => { raw += chunk; }).on("end", () => {
    const body = JSON.parse(raw || "{}");
    calls.push({ path: incoming.url, headers: incoming.headers, body });
    const last = JSON.stringify(body.messages?.at(-1)?.content ?? "");
    const refusal = last.includes("REFUSE");
    outgoing.writeHead(200, { "content-type": "application/json" });
    outgoing.end(JSON.stringify({
      id: `msg_${calls.length}`, type: "message", role: "assistant", model: body.model,
      content: refusal ? [] : [{ type: "text", text: last.includes("브리핑의 사실 목록") ? "좋은 아침이에요. AI가 다듬은 브리핑입니다." : "물을 자주 드시고 식후에 걸어 보세요." }],
      stop_reason: refusal ? "refusal" : "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 },
    }));
  });
});
fake.listen(0, "127.0.0.1");
await once(fake, "listening");
after(() => fake.close());

useTestServer({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${fake.address().port}`, ANTHROPIC_API_KEY: "test-key", GPASS_BRIEFING_TICK_MS: "150" } });

const kstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() + 9 * 3_600_000 - n * 86_400_000).toISOString().slice(0, 10);

test("settings: defaults, validation, consent timestamp", async () => {
  const user = await register("설정", `coach-set-${uniqueSuffix()}@example.test`);
  const put = (body) => request("/api/consultant/settings", { method: "PUT", cookie: user.cookie, body });
  const initial = (await request("/api/consultant/settings", { cookie: user.cookie })).payload.settings;
  assert.equal(initial.briefingEnabled, false);
  assert.equal(initial.briefingTime, "07:30");
  assert.equal(initial.aiConsent, false);
  assert.equal(initial.regions.length, 17);
  assert.deepEqual(initial.ai, { configured: true, model: "claude-opus-5-5" });
  assert.equal((await put({ briefingTime: "7:30" })).response.status, 400);
  assert.equal((await put({ region: "mars" })).response.status, 400);
  assert.equal((await put({ aiConsent: "yes" })).response.status, 400);
  const saved = (await put({ region: "busan", briefingTime: "06:45", aiConsent: true })).payload.settings;
  assert.equal(saved.region, "busan");
  assert.equal(saved.briefingTime, "06:45");
  assert.ok(saved.aiConsentAt);
  const again = (await put({ funBiorhythm: true })).payload.settings;
  assert.equal(again.aiConsentAt, saved.aiConsentAt, "consent time kept when not changed");
  assert.equal((await put({ aiConsent: false })).payload.settings.aiConsentAt, null);
});

test("activity: manual entry, device sync wins on the same day, validation", async () => {
  const user = await register("활동", `coach-act-${uniqueSuffix()}@example.test`);
  const put = (date, body) => request(`/api/care/activity/${date}`, { method: "PUT", cookie: user.cookie, body });
  assert.equal((await put(daysAgo(1), {})).response.status, 400, "needs a value");
  assert.equal((await put(daysAgo(1), { steps: -1 })).response.status, 400);
  assert.equal((await put("2099-01-01", { steps: 10 })).response.status, 400, "no future days");
  assert.equal((await put(daysAgo(1), { steps: 3000, sleepMinutes: 300 })).payload.day.steps, 3000);
  const sync = (body) => request("/api/care/activity/sync", { method: "POST", cookie: user.cookie, body });
  assert.equal((await sync({ source: "fitbit", entries: [] })).response.status, 400);
  assert.equal((await sync({ source: "health_connect", entries: [{ date: daysAgo(1), steps: 8000, activeMinutes: 40 }, { date: daysAgo(2), steps: 6000 }] })).payload.saved, 2);
  const days = (await request("/api/care/activity?days=7", { cookie: user.cookie })).payload.days;
  const yesterday = days.find((day) => day.date === daysAgo(1));
  assert.equal(yesterday.steps, 8000, "device value first");
  assert.equal(yesterday.sleepMinutes, 300, "manual fills what the device lacks");
  assert.deepEqual(yesterday.sources.sort(), ["health_connect", "manual"]);
});

test("briefing preview: movement, measured rhythm, family tip, fun biorhythm only when turned on", async () => {
  const user = await register("브리핑", `coach-brief-${uniqueSuffix()}@example.test`);
  await request("/api/health", { method: "PUT", cookie: user.cookie, body: { birth: "1990-05-15", sex: "여" } });
  await request("/api/care/activity/sync", { method: "POST", cookie: user.cookie, body: { source: "healthkit", entries: [
    { date: daysAgo(1), steps: 3200, sleepMinutes: 320 }, { date: daysAgo(2), steps: 7000 }, { date: daysAgo(3), steps: 9000 },
  ] } });
  for (const relation of ["father", "brother"])
    await request("/api/care/family-history", { method: "POST", cookie: user.cookie, body: { relation, conditions: ["고혈압"] } });
  let briefing = (await request("/api/consultant/briefing", { cookie: user.cookie })).payload.briefing;
  const section = (key) => briefing.sections.find((item) => item.key === key);
  assert.equal(briefing.weather, null, "weather is off in tests");
  assert.match(section("weather").lines[0], /지역을 고르지 않았습니다/u);
  assert.match(section("movement").lines.join(" "), /어제 3,200보.*평균 8,000보/u);
  assert.match(section("movement").lines.join(" "), /식사 후/u);
  assert.match(section("rhythm").lines.join(" "), /5시간 20분 — 부족/u);
  assert.match(section("family").lines[0], /가족력 고혈압/u);
  assert.equal(section("fun"), undefined);
  assert.equal(briefing.biorhythm, null);
  await request("/api/consultant/settings", { method: "PUT", cookie: user.cookie, body: { funBiorhythm: true, region: "seoul" } });
  briefing = (await request("/api/consultant/briefing", { cookie: user.cookie })).payload.briefing;
  assert.match(section("fun").lines[0], /의학적 근거/u);
  assert.match(section("weather").lines[0], /날씨 연결이 꺼져/u);
  for (const value of Object.values(briefing.biorhythm.today).filter((item) => typeof item === "number")) assert.ok(value >= -100 && value <= 100);
  const rhythm = (await request("/api/consultant/rhythm", { cookie: user.cookie })).payload;
  assert.equal(rhythm.measured.series.length, 14);
  assert.equal(rhythm.measured.series.at(-2).steps, 3200);
  assert.equal(rhythm.biorhythm.days.length, 15);
});

test("briefing now: AI polishes it only after consent, pushed in real time as kind briefing", async () => {
  const user = await register("지금", `coach-now-${uniqueSuffix()}@example.test`);
  const socket = await connectSocket(user.cookie);
  let pushed = nextEvent(socket, "consultant:message");
  const before = calls.length;
  const plain = (await request("/api/consultant/briefing", { method: "POST", cookie: user.cookie })).payload;
  assert.equal(plain.ai, false, "no consent: rule text only");
  assert.equal(calls.length, before, "nothing sent to AI without consent");
  assert.equal((await pushed).kind, "briefing");
  assert.match(plain.message.body, /\[움직임\]/u);
  await request("/api/consultant/settings", { method: "PUT", cookie: user.cookie, body: { aiConsent: true } });
  pushed = nextEvent(socket, "consultant:message");
  const polished = (await request("/api/consultant/briefing", { method: "POST", cookie: user.cookie })).payload;
  assert.equal(polished.ai, true);
  assert.equal((await pushed).body, "좋은 아침이에요. AI가 다듬은 브리핑입니다.");
  const call = calls.at(-1);
  assert.equal(call.body.model, "claude-opus-5-5");
  assert.equal(call.body.fallbacks, "default");
  assert.match(String(call.headers["anthropic-beta"]), /server-side-fallback-2026-07-01/u);
  assert.equal(call.body.output_config.effort, "low");
});

test("scheduler sends the daily briefing once after the chosen time", async () => {
  const user = await register("예약", `coach-sched-${uniqueSuffix()}@example.test`);
  const put = (body) => request("/api/consultant/settings", { method: "PUT", cookie: user.cookie, body });
  await put({ briefingEnabled: true, briefingTime: "23:59" });
  const socket = await connectSocket(user.cookie);
  const pushed = nextEvent(socket, "consultant:message");
  await put({ briefingTime: "00:00" });
  assert.equal((await pushed).kind, "briefing");
  await delay(700);
  const messages = (await request("/api/consultant", { cookie: user.cookie })).payload.messages;
  assert.equal(messages.filter((message) => message.kind === "briefing").length, 1, "only once a day");
  assert.equal((await request("/api/consultant/settings", { cookie: user.cookie })).payload.settings.lastBriefingDate, kstToday());
});

test("chat: emergency answered by rule, consent required, AI reply with my records, refusal, clear", async () => {
  const user = await register("상담", `coach-chat-${uniqueSuffix()}@example.test`);
  const ask = (message) => request("/api/consultant/chat", { method: "POST", cookie: user.cookie, body: { message } });
  assert.equal((await ask("")).response.status, 400);
  const urgent = await ask("갑자기 가슴이 조여오고 식은땀이 나요");
  assert.equal(urgent.response.status, 201);
  assert.equal(urgent.payload.messages[1].source, "safety");
  assert.match(urgent.payload.messages[1].content, /119/u);
  assert.match((await ask("요즘 죽고 싶다는 생각이 들어요")).payload.messages[1].content, /109/u);
  const blocked = await ask("혈압 관리는 어떻게 하나요?");
  assert.equal(blocked.response.status, 409);
  assert.equal(blocked.payload.error.code, "consent_required");

  await request("/api/consultant/settings", { method: "PUT", cookie: user.cookie, body: { aiConsent: true } });
  await request("/api/health", { method: "PUT", cookie: user.cookie, body: { cond: "고혈압", emgName: "비상인", emgPhone: "010-1111-2222", birth: "1980-01-01" } });
  const answered = await ask("혈압 관리는 어떻게 하나요?");
  assert.equal(answered.response.status, 201);
  assert.equal(answered.payload.messages[1].content, "물을 자주 드시고 식후에 걸어 보세요.");
  const call = calls.at(-1);
  assert.equal(call.body.output_config.effort, "medium");
  const context = call.body.system.map((block) => block.text).join("\n");
  assert.match(context, /기저질환: 고혈압/u);
  assert.match(context, /나이: \d+/u);
  assert.doesNotMatch(context, /010-1111-2222|비상인|1980-01-01/u, "no contact or raw birth date sent");
  assert.equal(call.body.system[0].cache_control.type, "ephemeral");
  assert.equal(call.body.messages[0].role, "user");

  const refused = await ask("REFUSE this");
  assert.match(refused.payload.messages[1].content, /답을 드리기 어렵/u);
  const history = (await request("/api/consultant/chat", { cookie: user.cookie })).payload;
  assert.equal(history.messages.length, 8);
  assert.equal(history.aiConsent, true);
  await request("/api/consultant/chat", { method: "DELETE", cookie: user.cookie });
  assert.equal((await request("/api/consultant/chat", { cookie: user.cookie })).payload.messages.length, 0);
});

test("genetics advice uses the same Anthropic connection and consent", async () => {
  const user = await register("유전", `coach-gen-${uniqueSuffix()}@example.test`);
  assert.deepEqual((await request("/api/genetics/status")).payload, { configured: true, model: "claude-opus-5-5" });
  const advise = () => request("/api/genetics/advise", { method: "POST", cookie: user.cookie, body: { mode: "family", members: [{ relation: "아버지", conditions: "대장암" }], concern: "검진 시기" } });
  assert.equal((await advise()).payload.error.code, "consent_required");
  await request("/api/consultant/settings", { method: "PUT", cookie: user.cookie, body: { aiConsent: true } });
  const answered = await advise();
  assert.equal(answered.response.status, 201);
  assert.equal(answered.payload.source, "anthropic");
  assert.equal(answered.payload.advice, "물을 자주 드시고 식후에 걸어 보세요.");
  assert.match(answered.payload.disclaimer, /진단이 아닙니다/u);
  const call = calls.at(-1);
  assert.equal(call.body.model, "claude-opus-5-5");
  assert.equal(call.body.fallbacks, "default");
  assert.match(call.body.messages[0].content, /아버지: 대장암/u);
});

test("chat about a family member uses only what that member shared with me", async () => {
  const suffix = uniqueSuffix();
  const mom = await register("엄마", `coach-mom-${suffix}@example.test`);
  const son = await register("아들", `coach-son-${suffix}@example.test`);
  const created = await request("/api/relations", { method: "POST", cookie: mom.cookie, body: { toUserId: son.user.id, kind: "family", subtype: "parent" } });
  await request(`/api/relations/${created.payload.id}/respond`, { method: "PATCH", cookie: son.cookie, body: { action: "confirm" } });
  await request("/api/health", { method: "PUT", cookie: mom.cookie, body: { cond: "고혈압", birth: "600101", emgPhone: "010-1111-2222" } });
  await request("/api/consultant/settings", { method: "PUT", cookie: son.cookie, body: { aiConsent: true } });
  const ask = () => request("/api/consultant/chat", { method: "POST", cookie: son.cookie, body: { message: "엄마 혈압 관리 어떻게 도와드릴까요?", aboutUserId: mom.user.id, aboutLabel: "어머니" } });
  assert.equal((await ask()).payload.error.code, "not_shared", "공유 전에는 거절");
  await request(`/api/health/shares/${son.user.id}`, { method: "PUT", cookie: mom.cookie, body: { share: true } });
  assert.equal((await ask()).response.status, 201);
  const context = calls.at(-1).body.system.map((block) => block.text).join("\n");
  assert.match(context, /가족\(어머니\)/u);
  assert.match(context, /기저질환: 고혈압/u);
  assert.doesNotMatch(context, /010-1111-2222|600101|엄마/u, "가족의 연락처·생년월일·이름은 보내지 않는다");
});
