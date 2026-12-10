// 건강 관리 기록(/api/care/*): 바이탈 참고 판정과 자동 닥터 메시지, 일지, 복약 체크·복용률, 진료·검사, 예약, 가족 병력 묶음, 권장 검진.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectSocket, nextEvent, register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer();

const kstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

test("vitals: validation, reference assessment, BMI, auto doctor message once a day", async () => {
  const user = await register("바이탈", `vital-${uniqueSuffix()}@example.test`);
  const post = (body) => request("/api/care/vitals", { method: "POST", cookie: user.cookie, body });
  assert.equal((await post({ type: "bp", systolic: 80, diastolic: 120 })).response.status, 400, "diastolic must be lower");
  assert.equal((await post({ type: "pulse", value: 999 })).response.status, 400);
  assert.equal((await post({ type: "nope", value: 1 })).response.status, 400);
  assert.equal((await request("/api/care/vitals")).response.status, 401, "login required");

  assert.equal((await post({ type: "bp", systolic: 118, diastolic: 76 })).payload.vital.assessment.level, "normal");
  assert.equal((await post({ type: "glucose", value: 110, context: "fasting" })).payload.vital.assessment.label, "공복혈당장애 범위");
  assert.match((await post({ type: "weight", value: 70 })).payload.vital.assessment.label, /키를 입력/u);
  await request("/api/health", { method: "PUT", cookie: user.cookie, body: { height: "175" } });
  assert.match((await post({ type: "weight", value: 70 })).payload.vital.assessment.label, /BMI 22\.9 · 정상/u);

  const socket = await connectSocket(user.cookie);
  const pushed = nextEvent(socket, "consultant:message");
  const high = await post({ type: "bp", systolic: 152, diastolic: 95 });
  assert.equal(high.payload.vital.assessment.level, "high");
  assert.equal((await pushed).title, "혈압 확인이 필요해요");
  await post({ type: "bp", systolic: 150, diastolic: 96 });
  const state = (await request("/api/consultant", { cookie: user.cookie })).payload;
  assert.equal(state.messages.filter((message) => message.title === "혈압 확인이 필요해요").length, 1, "one auto message per type per day");
  assert.ok(state.checks.some((check) => check.id === "vital-bp"));

  const list = (await request("/api/care/vitals?type=bp", { cookie: user.cookie })).payload;
  assert.equal(list.vitals.length, 3);
  assert.equal(list.latest.find((vital) => vital.type === "bp").systolic, 150);
  assert.equal((await request(`/api/care/vitals/${list.vitals[0].id}`, { method: "DELETE", cookie: user.cookie })).response.status, 200);
});

test("journal, medications with dose checks and adherence, visits with test status, appointments", async () => {
  const user = await register("기록", `care-${uniqueSuffix()}@example.test`);
  const other = await register("남", `care-other-${uniqueSuffix()}@example.test`);
  const today = kstToday();

  assert.equal((await request(`/api/care/journals/${today}`, { method: "PUT", cookie: user.cookie, body: { condition: 9 } })).response.status, 400);
  assert.equal((await request("/api/care/journals/2999-01-01", { method: "PUT", cookie: user.cookie, body: { condition: 3 } })).response.status, 400, "no future journals");
  const journal = await request(`/api/care/journals/${today}`, { method: "PUT", cookie: user.cookie, body: { condition: 4, sleep: 3, exercise: [{ type: "걷기", minutes: 30, intensity: "low" }], supplements: ["비타민D"] } });
  assert.equal(journal.payload.journal.exercise[0].minutes, 30);
  await request(`/api/care/journals/${today}`, { method: "PUT", cookie: user.cookie, body: { condition: 2 } });
  const journals = (await request("/api/care/journals?days=7", { cookie: user.cookie })).payload;
  assert.equal(journals.journals.length, 1, "one journal per day (upsert)");
  assert.equal(journals.summary.condition, 2);

  assert.equal((await request("/api/care/medications", { method: "POST", cookie: user.cookie, body: { name: "혈압약", times: ["25:00"] } })).response.status, 400);
  const med = (await request("/api/care/medications", { method: "POST", cookie: user.cookie, body: { name: "혈압약", dosage: "1정", times: ["00:00", "23:59"] } })).payload;
  assert.equal(med.warning, null);
  assert.match((await request("/api/care/medications", { method: "POST", cookie: user.cookie, body: { name: "혈압약", times: ["12:00"] } })).payload.warning, /같은 이름/u);
  let state = (await request("/api/consultant", { cookie: user.cookie })).payload;
  assert.ok(state.checks.some((check) => check.id === "meds-missed"), "00:00 dose is due and unchecked");
  const dose = await request(`/api/care/medications/${med.medication.id}/doses`, { method: "PUT", cookie: user.cookie, body: { slot: "00:00", taken: true } });
  assert.equal(dose.payload.today.doses.find((item) => item.slot === "00:00" && item.medicationId === med.medication.id).takenAt !== null, true);
  assert.equal((await request(`/api/care/medications/${med.medication.id}/doses`, { method: "PUT", cookie: user.cookie, body: { slot: "09:30", taken: true } })).response.status, 400, "slot must belong to the medication");
  assert.equal((await request(`/api/care/medications/${med.medication.id}/doses`, { method: "PUT", cookie: other.cookie, body: { slot: "00:00", taken: true } })).response.status, 404, "other users cannot touch it");
  const meds = (await request("/api/care/medications", { cookie: user.cookie })).payload.medications;
  // 오늘은 지금 시각까지의 복용만 예정으로 센다(23:59 전이면 00:00 한 번).
  const adherence = meds.find((item) => item.id === med.medication.id).adherence;
  assert.equal(adherence.taken, 1);
  assert.equal(adherence.rate, Math.round(100 / adherence.planned));

  assert.equal((await request("/api/care/visits", { method: "POST", cookie: user.cookie, body: { visitDate: today } })).response.status, 400, "hospital required");
  const visit = (await request("/api/care/visits", { method: "POST", cookie: user.cookie, body: {
    visitDate: today, hospital: "한빛내과", diagnosis: "고지혈증",
    tests: [{ name: "LDL", value: 165, unit: "mg/dL", high: 130 }, { name: "혈색소", value: 13.5, low: 12, high: 16 }, { name: "소견", value: "특이 없음" }],
  } })).payload.visit;
  assert.deepEqual(visit.tests.map((item) => item.status), ["high", "normal", null]);
  assert.equal((await request(`/api/care/visits/${visit.id}`, { method: "PATCH", cookie: user.cookie, body: { doctor: "김의사" } })).payload.visit.doctor, "김의사");

  const soon = new Date(Date.now() + 86_400_000).toISOString();
  const appointment = (await request("/api/care/appointments", { method: "POST", cookie: user.cookie, body: { at: soon, hospital: "한빛내과", purpose: "결과 상담" } })).payload.appointment;
  state = (await request("/api/consultant", { cookie: user.cookie })).payload;
  assert.ok(state.checks.some((check) => check.id === "appointment-soon"));
  assert.ok(!state.checks.some((check) => check.id === "journal-today"), "journal written today");
  await request(`/api/care/appointments/${appointment.id}`, { method: "PATCH", cookie: user.cookie, body: { status: "completed" } });
  assert.deepEqual((await request("/api/care/appointments", { cookie: user.cookie })).payload.upcoming, []);
  const todaySummary = (await request("/api/care/today", { cookie: user.cookie })).payload;
  assert.equal(todaySummary.journal.condition, 2);
  assert.equal(todaySummary.nextAppointment, null);
});

test("family history groups conditions by relative degree; screenings follow age and sex", async () => {
  const user = await register("가족력", `fh-${uniqueSuffix()}@example.test`);
  const add = (body) => request("/api/care/family-history", { method: "POST", cookie: user.cookie, body });
  assert.equal((await add({ relation: "alien", conditions: [] })).response.status, 400);
  await add({ relation: "father", conditions: ["대장암", "고혈압"], deceased: true });
  await add({ relation: "brother", conditions: ["대장암"] });
  await add({ relation: "maternal_grandmother", conditions: ["당뇨병"] });
  const history = (await request("/api/care/family-history", { cookie: user.cookie })).payload;
  assert.equal(history.members.length, 3);
  const colon = history.risk.find((entry) => entry.condition === "대장암");
  assert.deepEqual(colon.counts, { first: 2, second: 0, third: 0 });
  assert.equal(colon.level, "consult");
  assert.equal(history.risk.find((entry) => entry.condition === "당뇨병").level, "note");

  assert.equal((await request("/api/care/screenings", { cookie: user.cookie })).payload.missing, "생년월일");
  await request("/api/health", { method: "PUT", cookie: user.cookie, body: { birth: "19700101", sex: "여성" } });
  const screening = (await request("/api/care/screenings", { cookie: user.cookie })).payload;
  assert.ok(screening.age >= 55);
  assert.deepEqual(screening.items.map((item) => item.id), ["general", "stomach", "colon", "liver", "breast", "cervix", "lung"]);
  assert.match(screening.items.find((item) => item.id === "colon").familyNote, /아버지, 형제/u);
  const state = (await request("/api/consultant", { cookie: user.cookie })).payload;
  assert.ok(state.checks.some((check) => check.id === "family-대장암"));
  assert.ok(!state.checks.some((check) => check.id === "screening-missing"));
});
