// AI 인사이트(/api/insights): Life's Essential 8 점수 · 10년 심혈관 위험 참고(PCE) · 약물유전체 참고(CPIC)
import assert from "node:assert/strict";
import { test } from "node:test";
import { register, request, uniqueSuffix, useTestServer } from "./harness.mjs";

useTestServer();
const year = Number(new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 4));
const kstDay = (offset) => new Date(Date.now() + 9 * 3600_000 - offset * 86_400_000).toISOString().slice(0, 10);

async function person(label, sex) {
  const me = await register(label, `ins-${label}-${uniqueSuffix()}@example.test`);
  await request("/api/health", { method: "PUT", cookie: me.cookie, body: { sex, birth: `${year - 55}0101`, height: "170", weight: "65" } });
  await request("/api/care/checkups", { method: "POST", cookie: me.cookie, body: { examDate: "2026-04-01", items: [{ code: "tc", value: 213 }, { code: "hdl", value: 50 }, { code: "fbs", value: 92 }] } });
  await request("/api/care/vitals", { method: "POST", cookie: me.cookie, body: { type: "bp", systolic: 120, diastolic: 78 } });
  return me;
}
const insights = async (me) => (await request("/api/insights", { cookie: me.cookie })).payload;
// 많이 할수록 나쁜 문항: 절제 6개 + 폭음
const BAD_WHEN_HIGH = new Set([8, 9, 10, 11, 12, 14, 18]);
const parts = (result) => Object.fromEntries(result.le8.components.map((c) => [c.key, c.score]));

test("Life's Essential 8: total only when all 8 parts exist, bands follow the public table", async () => {
  const me = await person("점수", "남");
  let result = await insights(me);
  assert.equal(result.le8.total, null, "설문 · 활동이 없으면 종합 점수를 내지 않는다");
  assert.equal(result.nqItems.length, 18);
  assert.equal(result.nq.result, null);
  assert.deepEqual(parts(result), { diet: null, activity: null, nicotine: null, sleep: null, bmi: 100, lipids: 40, glucose: 100, bp: 75 });
  assert.ok(result.le8.components.find((c) => c.key === "diet").missing);

  for (let offset = 1; offset <= 3; offset += 1)
    await request(`/api/care/activity/${kstDay(offset)}`, { method: "PUT", cookie: me.cookie, body: { activeMinutes: 40, sleepMinutes: 450 } });
  const bad = await request("/api/insights/profile", { method: "PUT", cookie: me.cookie, body: { nq: [0, 1] } });
  assert.equal(bad.response.status, 400);
  const outOfRange = await request("/api/insights/profile", { method: "PUT", cookie: me.cookie, body: { nq: Array(18).fill(5) } });
  assert.equal(outOfRange.response.status, 400, "보기 5개짜리 문항에 6번째 보기는 없다");
  const best = result.nqItems.map((item) => (BAD_WHEN_HIGH.has(item.no) ? 0 : item.options.length - 1));
  const nq = [...best];
  nq[14] = 0; // 15번 '건강한 식생활 노력' 최하 → 총점 100.1 − 16.4
  const saved = await request("/api/insights/profile", { method: "PUT", cookie: me.cookie, body: { smoking: "former", quitYear: year - 3, homeSmoker: true, nq, bpTreated: false } });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.payload));

  result = await insights(me);
  assert.equal(result.nq.result.total, 83.7);
  assert.equal(result.nq.result.grade, "상");
  assert.equal(result.nq.result.domains.practice.score, 58.9);
  assert.equal(result.nq.result.domains.practice.grade, "중");
  // 식사: 영양지수 83.7 ≥ 95퍼센타일 근사 79.6 → 100, 활동 120분 → 90, 금연 3년 → 50 − 간접흡연 20 = 30, 수면 7.5시간 → 100
  assert.deepEqual(parts(result), { diet: 100, activity: 90, nicotine: 30, sleep: 100, bmi: 100, lipids: 40, glucose: 100, bp: 75 });
  assert.equal(result.le8.total, Math.round((100 + 90 + 30 + 100 + 100 + 40 + 100 + 75) / 8));
  assert.equal(result.le8.total, 79);
  assert.equal(result.le8.level, "moderate", "50~79는 보통");

  await request("/api/insights/profile", { method: "PUT", cookie: me.cookie, body: { nq: best.map((choice, index) => (choice === 0 ? result.nqItems[index].options.length - 1 : 0)) } });
  const worst = await insights(me);
  assert.equal(worst.nq.result.total, 0);
  assert.equal(worst.nq.result.grade, "하");
  assert.equal(parts(worst).diet, 0);

  await request("/api/insights/profile", { method: "PUT", cookie: me.cookie, body: { lipidTreated: true, bpTreated: true } });
  const treated = parts(await insights(me));
  assert.equal(treated.lipids, 20, "지질 약 복용 −20");
  assert.equal(treated.bp, 55, "혈압 약 복용 −20");
});

test("Pooled Cohort Equations reproduce the 2013 guideline worked example", async () => {
  // 2013 ACC/AHA 지침 예시: 55세, 총콜레스테롤 213, HDL 50, 수축기 120(치료 안 함), 비흡연, 당뇨 없음
  // → 백인 여성 2.1%, 백인 남성 5.3%(지침은 중간값을 반올림해 5.3%로 적었고, 개인 합 60.69는 같다 → 정확히 계산하면 5.38%)
  for (const [sex, expected] of [["여", 2.1], ["남", 5.4]]) {
    const me = await person(`pce${sex}`, sex);
    let risk = (await insights(me)).cvdRisk;
    assert.equal(risk.risk, null);
    assert.ok(risk.missing.includes("흡연 설문"));
    await request("/api/insights/profile", { method: "PUT", cookie: me.cookie, body: { smoking: "never", bpTreated: false, diabetes: false } });
    risk = (await insights(me)).cvdRisk;
    assert.equal(risk.risk, expected, `${sex}: ${JSON.stringify(risk)}`);
    assert.ok(risk.caveats.some((line) => line.includes("동아시아")));
  }
});

test("pharmacogenomics matches entered phenotypes against the user's medicines", async () => {
  const me = await register("약물", `ins-pgx-${uniqueSuffix()}@example.test`);
  await request("/api/care/medications", { method: "POST", cookie: me.cookie, body: { name: "플라빅스정 75mg", times: ["08:00"] } });
  const wrong = await request("/api/insights/profile", { method: "PUT", cookie: me.cookie, body: { pgx: { CYP2C19: "super" } } });
  assert.equal(wrong.response.status, 400);
  await request("/api/insights/profile", { method: "PUT", cookie: me.cookie, body: { pgx: { CYP2C19: "poor", "HLA-B*58:01": "negative" } } });
  const pgx = (await insights(me)).pgx;
  const clopidogrel = pgx.results.find((item) => item.drug === "클로피도그렐");
  assert.deepEqual(clopidogrel.taking, ["플라빅스정 75mg"]);
  assert.equal(pgx.results[0].drug, "클로피도그렐", "복용 중인 약이 먼저");
  assert.ok(!pgx.results.some((item) => item.gene === "HLA-B*58:01"), "음성이면 알림 없음");
  const other = await register("남", `ins-other-${uniqueSuffix()}@example.test`);
  assert.deepEqual((await insights(other)).pgx.entered, {}, "남의 값은 보이지 않는다");
});
