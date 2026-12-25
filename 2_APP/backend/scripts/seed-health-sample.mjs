// QA · 화면 확인용 샘플 건강 데이터(데모 계정 demo@gpass.test).
// 실제 사람의 기록이 아니다: 바이탈 note '[샘플]', 스마트워치 기기 'Galaxy Watch (샘플)', 검진 기관 '샘플 검진센터'로 표시한다.
//   node scripts/seed-health-sample.mjs          # 넣기(이미 넣은 샘플은 지우고 다시 넣음)
//   node scripts/seed-health-sample.mjs --clear  # 샘플만 지우기
// 값은 고정 시드 난수라 매번 같다. 날짜는 실행한 날(한국 시각) 기준 최근 90일.
import { randomUUID } from "node:crypto";
import { database } from "../src/db/database.mjs";
import { saveCheckup } from "../src/pass/records.mjs";

const EMAIL = process.env.SAMPLE_EMAIL ?? "demo@gpass.test";
const SAMPLE = "[샘플]";
const DEVICE = "Galaxy Watch (샘플)";
const AGENCY = "샘플 검진센터";

const user = database.prepare("SELECT id FROM users WHERE email = ?").get(EMAIL);
if (!user) throw new Error(`${EMAIL} 계정이 없습니다. 먼저 npm run seed:demo 를 실행하세요.`);
const userId = user.id;

let seed = 20261211;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const normal = (mean, sd) => mean + sd * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
const round = (value, digits = 0) => Math.round(value * 10 ** digits) / 10 ** digits;
const kstNow = new Date(Date.now() + 9 * 3600_000);
const day = (offset) => new Date(kstNow.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
// 오늘 기록이 지금보다 뒤 시각으로 들어가지 않게 한다.
const at = (offset, hm) => new Date(Math.min(Date.now(), Date.parse(`${day(offset)}T${hm}:00+09:00`))).toISOString();
const now = new Date().toISOString();

function clear() {
  const run = (sql) => database.prepare(sql).run(userId).changes;
  const removed = {
    vitals: run(`DELETE FROM vitals WHERE user_id = ? AND note = '${SAMPLE}'`),
    journals: run(`DELETE FROM journals WHERE user_id = ? AND note = '${SAMPLE}'`),
    medications: run(`DELETE FROM medications WHERE user_id = ? AND note = '${SAMPLE}'`),
    activity: run("DELETE FROM activity_logs WHERE user_id = ? AND source = 'health_connect'"),
    wearable: run(`DELETE FROM wearable_samples WHERE user_id = ? AND device = '${DEVICE}'`),
    checkups: run(`DELETE FROM checkups WHERE user_id = ? AND agency = '${AGENCY}'`),
  };
  return removed;
}

const removed = clear();
if (process.argv.includes("--clear")) {
  console.log("샘플 데이터를 지웠습니다:", removed);
  process.exit(0);
}

const insertVital = database.prepare(`INSERT INTO vitals(id, user_id, type, value, systolic, diastolic, context, note, measured_at, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, '${SAMPLE}', ?, ?)`);
const insertActivity = database.prepare(`INSERT INTO activity_logs(user_id, date, source, steps, active_minutes, sleep_minutes, updated_at)
  VALUES (?, ?, 'health_connect', ?, ?, ?, ?)`);
const insertJournal = database.prepare(`INSERT INTO journals(id, user_id, date, condition, pain, fatigue, sleep, exercise, supplements, note, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', '${SAMPLE}', ?, ?) ON CONFLICT(user_id, date) DO NOTHING`);
const insertWear = database.prepare(`INSERT OR IGNORE INTO wearable_samples(user_id, source, type, value, value2, unit, start_at, end_at, device, uid, created_at)
  VALUES (?, 'health_connect', ?, ?, ?, ?, ?, ?, '${DEVICE}', ?, ?)`);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

const counts = { vitals: 0, activity: 0, journals: 0, wearable: 0, medicationLogs: 0, checkups: 0 };
database.transaction(() => {
  // 1) 바이탈 90일: 혈압은 아침마다(살짝 높다가 생활 관리로 내려가는 흐름), 맥박 함께, 체중 주 3회(68 → 66kg),
  //    혈당 공복 주 3회 + 식후 주 2회, 체온 가끔(감기 3일).
  for (let offset = 89; offset >= 0; offset -= 1) {
    const progress = (89 - offset) / 89;
    if (random() < 0.85) {
      const systolic = round(clamp(normal(133 - 9 * progress, 5), 105, 165));
      const diastolic = round(clamp(normal(86 - 6 * progress, 4), 62, 105));
      insertVital.run(randomUUID(), userId, "bp", null, systolic, Math.min(diastolic, systolic - 25), null, at(offset, "07:30"), now);
      insertVital.run(randomUUID(), userId, "pulse", round(clamp(normal(74 - 4 * progress, 4), 52, 110)), null, null, null, at(offset, "07:31"), now);
      counts.vitals += 2;
    }
    if (offset % 7 === 1 || offset % 7 === 3 || offset % 7 === 5) {
      insertVital.run(randomUUID(), userId, "weight", round(normal(68.2 - 2.1 * progress, 0.3), 1), null, null, null, at(offset, "07:35"), now);
      insertVital.run(randomUUID(), userId, "glucose", round(clamp(normal(104 - 6 * progress, 5), 82, 135)), null, null, "fasting", at(offset, "07:40"), now);
      counts.vitals += 2;
    }
    if (offset % 7 === 2 || offset % 7 === 6) {
      insertVital.run(randomUUID(), userId, "glucose", round(clamp(normal(142 - 10 * progress, 14), 95, 210)), null, null, "after_meal", at(offset, "13:30"), now);
      counts.vitals += 1;
    }
    if (offset >= 40 && offset <= 42) {
      insertVital.run(randomUUID(), userId, "temp", round(normal(37.6, 0.25), 1), null, null, null, at(offset, "21:00"), now);
      counts.vitals += 1;
    } else if (offset % 15 === 0) {
      insertVital.run(randomUUID(), userId, "temp", round(normal(36.6, 0.15), 1), null, null, null, at(offset, "21:00"), now);
      counts.vitals += 1;
    }
  }

  // 2) 걸음 · 활동 · 수면 60일(휴대폰 Health Connect에서 온 것처럼). 주말은 더 걷고 늦게 잔다. 감기(40~42일 전)는 적게.
  for (let offset = 60; offset >= 1; offset -= 1) {
    const date = day(offset);
    const weekday = new Date(`${date}T12:00:00+09:00`).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const sick = offset >= 40 && offset <= 42;
    const progress = (60 - offset) / 60;
    const steps = Math.round(clamp(normal(sick ? 2500 : weekend ? 9500 : 6200 + 2200 * progress, 1600), 800, 18000));
    const active = Math.round(clamp(normal(sick ? 5 : weekend ? 45 : 18 + 14 * progress, 8), 0, 150));
    const sleep = Math.round(clamp(normal(weekend ? 470 : 395, 35), 250, 600));
    insertActivity.run(userId, date, steps, active, sleep, now);
    counts.activity += 1;

    // 3) 건강 일지 최근 30일(1~5): 수면 시간 · 감기와 맞춘 값
    if (offset <= 30) {
      const sleepScore = clamp(Math.round((sleep - 270) / 60), 1, 5);
      const condition = clamp(Math.round(normal(sleepScore >= 3 ? 4 : 3, 0.6)), 1, 5);
      insertJournal.run(randomUUID(), userId, date, condition, clamp(Math.round(normal(1.6, 0.6)), 1, 5), clamp(6 - condition, 1, 5), sleepScore,
        JSON.stringify(active >= 30 ? [{ type: "걷기", minutes: active, intensity: "moderate" }] : []), now, now);
      counts.journals += 1;
    }

    // 4) 스마트워치 원자료: 심박(하루 12회), 안정 시 심박, 산소포화도, 수면 단계, 운동
    for (let hour = 8; hour <= 22; hour += 1.25) {
      const time = `${String(Math.floor(hour)).padStart(2, "0")}:${String(Math.round((hour % 1) * 60)).padStart(2, "0")}`;
      const bpm = round(clamp(normal(hour >= 18 && active >= 30 ? 96 : 76, 9), 52, 150));
      insertWear.run(userId, "heart_rate", bpm, null, "bpm", at(offset, time), at(offset, time), `sample-hr-${date}-${time}`, now);
      counts.wearable += 1;
    }
    insertWear.run(userId, "resting_heart_rate", round(clamp(normal(sick ? 72 : 63 - 3 * progress, 2), 48, 90)), null, "bpm", at(offset, "06:00"), at(offset, "06:00"), `sample-rhr-${date}`, now);
    insertWear.run(userId, "spo2", round(clamp(normal(97.2, 0.8), 92, 100), 1), null, "%", at(offset, "04:00"), at(offset, "04:00"), `sample-spo2-${date}`, now);
    const stages = [["sleep_light", 0.52], ["sleep_deep", 0.17], ["sleep_rem", 0.23], ["sleep_awake", 0.08]];
    for (const [type, share] of stages) {
      insertWear.run(userId, type, Math.round(sleep * clamp(normal(share, 0.03), 0.02, 0.7)), null, "min", at(offset + 1, "23:30"), at(offset, "07:00"), `sample-${type}-${date}`, now);
    }
    counts.wearable += 6;
    if (active >= 30) {
      insertWear.run(userId, "workout", active, null, "min", at(offset, "19:00"), at(offset, "19:45"), `sample-workout-${date}`, now);
      counts.wearable += 1;
    }
  }

  // 5) 복약 2개(35일 전 시작), 복용 체크 약 85%
  const meds = [["[샘플] 오메가3", "1캡슐", ["08:00"], "영양 보충"], ["[샘플] 비타민D", "1000IU", ["08:00", "20:00"], "비타민D 부족"]];
  for (const [name, dosage, times, purpose] of meds) {
    const id = randomUUID();
    const created = new Date(Date.parse(`${day(35)}T09:00:00+09:00`)).toISOString();
    database.prepare(`INSERT INTO medications(id, user_id, name, dosage, times, purpose, start_date, end_date, active, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, '${SAMPLE}', ?, ?)`).run(id, userId, name, dosage, JSON.stringify(times), purpose, day(35), created, now);
    for (let offset = 35; offset >= 1; offset -= 1) for (const slot of times) {
      if (random() < (slot === "20:00" ? 0.75 : 0.92)) {
        database.prepare("INSERT OR IGNORE INTO medication_logs(medication_id, user_id, date, slot, taken_at) VALUES (?, ?, ?, ?, ?)").run(id, userId, day(offset), slot, at(offset, slot));
        counts.medicationLogs += 1;
      }
    }
  }

  // 6) 건강검진 3회(2년마다): 콜레스테롤 · 혈당이 조금씩 오르는 흐름
  const year = Number(day(0).slice(0, 4));
  const exams = [
    [year - 4, { height: 162.4, weight: 64.8, waist: 76, bp_sys: 122, bp_dia: 78, fbs: 92, tc: 188, hdl: 58, tg: 96, ldl: 111, hb: 13.1, creatinine: 0.7, egfr: 104, ast: 19, alt: 15, ggt: 14, urine_protein: "음성" }],
    [year - 2, { height: 162.5, weight: 67.1, waist: 79, bp_sys: 128, bp_dia: 82, fbs: 99, tc: 203, hdl: 54, tg: 128, ldl: 124, hb: 12.9, creatinine: 0.72, egfr: 101, ast: 22, alt: 21, ggt: 18, urine_protein: "음성" }],
    [year, { height: 162.4, weight: 68.3, waist: 81, bp_sys: 134, bp_dia: 86, fbs: 106, tc: 214, hdl: 51, tg: 152, ldl: 133, hb: 12.6, creatinine: 0.74, egfr: 99, ast: 24, alt: 27, ggt: 22, urine_protein: "음성" }],
  ];
  for (const [examYear, values] of exams) {
    const items = Object.entries(values).map(([code, value]) => ({ code, value }));
    items.push({ code: "bmi", value: round(values.weight / (values.height / 100) ** 2, 1) });
    saveCheckup(userId, { examDate: `${examYear}-04-15`, kind: "general", agency: AGENCY, items }, "manual");
    counts.checkups += 1;
  }

  // 7) 건강정보 · 건강 점수 설문(비어 있을 때만 채움)
  const health = database.prepare("SELECT * FROM health_info WHERE user_id = ?").get(userId);
  if (!health) {
    database.prepare("INSERT INTO health_info(id, user_id, sex, height, weight, birth, created_at, updated_at) VALUES (?, ?, '여', '162.4', '66.2', '19950315', ?, ?)").run(randomUUID(), userId, now, now);
  } else {
    database.prepare("UPDATE health_info SET sex = COALESCE(NULLIF(sex, ''), '여'), height = COALESCE(NULLIF(height, ''), '162.4'), weight = COALESCE(NULLIF(weight, ''), '66.2'), updated_at = ? WHERE user_id = ?").run(now, userId);
  }
  // 영양지수 18문항(보기 번호): 채소 · 과일 보통, 가공육 · 국물 잦음, 노력은 하는 편
  const nq = [2, 1, 1, 2, 2, 1, 1, 2, 2, 3, 2, 2, 3, 2, 3, 1, 3, 2];
  database.prepare(`INSERT INTO insight_profile(user_id, smoking, quit_year, nds_current, home_smoker, diabetes, hba1c, bp_treated, lipid_treated, nq, pgx, updated_at)
    VALUES (?, 'never', NULL, 0, 0, 0, NULL, 0, 0, ?, '{}', ?)
    ON CONFLICT(user_id) DO UPDATE SET nq = COALESCE(insight_profile.nq, excluded.nq), smoking = COALESCE(insight_profile.smoking, excluded.smoking),
      diabetes = COALESCE(insight_profile.diabetes, 0), bp_treated = COALESCE(insight_profile.bp_treated, 0), lipid_treated = COALESCE(insight_profile.lipid_treated, 0),
      updated_at = excluded.updated_at`).run(userId, JSON.stringify(nq), now);
})();

console.log(`${EMAIL}에 샘플 건강 데이터를 넣었습니다:`, counts);
