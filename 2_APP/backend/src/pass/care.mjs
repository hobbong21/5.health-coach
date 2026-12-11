// 건강 관리 기록 API(/api/care/*): 바이탈 · 건강 일지 · 복약 · 진료·검사 · 예약 · 가족 병력 · 권장 검진.
// 참고 프로젝트: khub personal-healthdata(개인 건강 플랫폼). 그 프로젝트의 임의 점수식(건강 점수·가족 위험 %)은 옮기지 않고,
// 기록된 사실과 공개된 참고 범위(학회·국가검진 기준)만 보여 준다. 판정은 '참고'이며 진단이 아니다.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import express, { Router } from "express";
import { filesDir } from "./records.mjs";
import { database } from "../db/database.mjs";
import { checkHealthSignals } from "./guardian.mjs";
import { auth, fail, invalid, nowIso, rateLimit } from "../auth/core.mjs";
import { pushConsultantMessage } from "./services.mjs";

const scale = process.env.NODE_ENV === "test" ? 100 : 1;
const limit = (name, max, windowMs = 60_000) => rateLimit({ max: max * scale, windowMs, key: (request) => `${name}:${request.user?.id ?? request.ip}` });
const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : null) || null;
const parse = (value, fallback) => { try { return JSON.parse(value) ?? fallback; } catch { return fallback; } };
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;

// 서비스 기준 시간대: 한국(UTC+9). 날짜·복용 시각 비교에 쓴다.
const kst = (date = new Date()) => new Date(date.getTime() + 9 * 3_600_000).toISOString();
export const todayKst = () => kst().slice(0, 10);
const nowHmKst = () => kst().slice(11, 16);

// ---------- 참고 범위(진단 아님) ----------
export const VITAL_TYPES = {
  bp: { label: "혈압", unit: "mmHg" },
  pulse: { label: "맥박", unit: "회/분" },
  temp: { label: "체온", unit: "℃" },
  glucose: { label: "혈당", unit: "mg/dL" },
  weight: { label: "체중", unit: "kg" },
};
const SOURCES = {
  bp: "대한고혈압학회 진료지침",
  glucose: "대한당뇨병학회 진료지침",
  pulse: "성인 안정 시 맥박 일반 범위",
  temp: "일반 체온 범위",
  weight: "대한비만학회 BMI 기준(아시아인)",
};

/** 한 측정값의 참고 판정: level = normal | caution | high | low. */
export function assessVital(row, heightCm) {
  const result = (level, label) => ({ level, label, source: SOURCES[row.type] });
  switch (row.type) {
    case "bp": {
      const { systolic: s, diastolic: d } = row;
      if (s < 90 || d < 60) return result("low", "저혈압 범위");
      if (s >= 140 || d >= 90) return result("high", "고혈압 범위");
      if (s >= 130 || d >= 80) return result("caution", "고혈압 전단계 범위");
      if (s >= 120) return result("caution", "주의 혈압 범위");
      return result("normal", "정상 범위");
    }
    case "glucose": {
      const v = row.value;
      if (v < 70) return result("low", "저혈당 범위");
      if (row.context === "fasting") {
        if (v >= 126) return result("high", "공복 당뇨병 의심 범위");
        if (v >= 100) return result("caution", "공복혈당장애 범위");
        return result("normal", "공복 정상 범위");
      }
      if (row.context === "after_meal") {
        if (v >= 200) return result("high", "식후 당뇨병 의심 범위");
        if (v >= 140) return result("caution", "식후 혈당 높음");
        return result("normal", "식후 정상 범위");
      }
      if (v >= 200) return result("high", "혈당 높음(무작위 측정)");
      return result("normal", "무작위 측정(공복·식후를 고르면 더 정확히 봅니다)");
    }
    case "pulse": {
      const v = row.value;
      if (v < 50) return result("low", "느린 맥박");
      if (v > 120) return result("high", "매우 빠른 맥박");
      if (v > 100) return result("caution", "빠른 맥박");
      if (v < 60) return result("caution", "느린 편");
      return result("normal", "정상 범위");
    }
    case "temp": {
      const v = row.value;
      if (v < 35) return result("low", "저체온 범위");
      if (v >= 38) return result("high", "발열");
      if (v >= 37.5) return result("caution", "미열");
      return result("normal", "정상 범위");
    }
    case "weight": {
      if (!heightCm) return { level: "normal", label: "키를 입력하면 BMI를 계산합니다", source: SOURCES.weight };
      const bmi = row.value / (heightCm / 100) ** 2;
      const tag = `BMI ${bmi.toFixed(1)}`;
      if (bmi < 18.5) return result("caution", `${tag} · 저체중`);
      if (bmi < 23) return result("normal", `${tag} · 정상`);
      if (bmi < 25) return result("caution", `${tag} · 비만 전단계`);
      return result("high", `${tag} · 비만 범위`);
    }
    default:
      return result("normal", "");
  }
}

const heightOf = (userId) => {
  const height = Number.parseFloat(database.prepare("SELECT height FROM health_info WHERE user_id = ?").get(userId)?.height ?? "");
  return Number.isFinite(height) && height > 50 && height < 260 ? height : null;
};
const vitalOut = (row, height) => ({
  id: row.id, type: row.type, value: row.value, systolic: row.systolic, diastolic: row.diastolic,
  context: row.context, note: row.note, measuredAt: row.measured_at, unit: VITAL_TYPES[row.type].unit,
  assessment: assessVital(row, height),
});

// ---------- 가족 병력 ----------
// degree: 유전 관계의 차수(1차 = 부모·형제자매·자녀 등). chon: 한국 촌수.
export const RELATIONS = {
  father: { label: "아버지", degree: 1, chon: 1 }, mother: { label: "어머니", degree: 1, chon: 1 },
  brother: { label: "형제", degree: 1, chon: 2 }, sister: { label: "자매", degree: 1, chon: 2 },
  son: { label: "아들", degree: 1, chon: 1 }, daughter: { label: "딸", degree: 1, chon: 1 },
  paternal_grandfather: { label: "친할아버지", degree: 2, chon: 2 }, paternal_grandmother: { label: "친할머니", degree: 2, chon: 2 },
  maternal_grandfather: { label: "외할아버지", degree: 2, chon: 2 }, maternal_grandmother: { label: "외할머니", degree: 2, chon: 2 },
  paternal_uncle_aunt: { label: "삼촌·고모", degree: 2, chon: 3 }, maternal_uncle_aunt: { label: "외삼촌·이모", degree: 2, chon: 3 },
  grandchild: { label: "손주", degree: 2, chon: 2 }, cousin: { label: "사촌", degree: 3, chon: 4 },
};
const historyOut = (row) => ({
  id: row.id, relation: row.relation, relationLabel: RELATIONS[row.relation]?.label ?? row.relation,
  degree: RELATIONS[row.relation]?.degree ?? null, chon: RELATIONS[row.relation]?.chon ?? null,
  name: row.name, deceased: Boolean(row.deceased), conditions: parse(row.conditions, []), note: row.note, updatedAt: row.updated_at,
});

/** 질환별 가족 병력 묶음(FDRM 형태의 사실 정리). 비율·점수는 만들지 않는다. */
export function familyRisk(userId) {
  const rows = database.prepare("SELECT * FROM family_history WHERE user_id = ?").all(userId).map(historyOut);
  const byCondition = new Map();
  for (const person of rows) {
    for (const raw of person.conditions) {
      const name = String(raw).trim();
      if (!name) continue;
      if (!byCondition.has(name)) byCondition.set(name, []);
      byCondition.get(name).push({ id: person.id, relation: person.relation, relationLabel: person.relationLabel, degree: person.degree, name: person.name });
    }
  }
  return [...byCondition.entries()].map(([condition, relatives]) => {
    const first = relatives.filter((relative) => relative.degree === 1).length;
    const second = relatives.filter((relative) => relative.degree === 2).length;
    const third = relatives.filter((relative) => relative.degree === 3).length;
    // 안내 단계: 1차 가족 2명 이상 → 상담 권장, 1차 가족 1명 → 관심, 그 밖 → 참고.
    const level = first >= 2 ? "consult" : first === 1 ? "watch" : "note";
    return { condition, relatives, counts: { first, second, third }, level };
  }).sort((a, b) => b.counts.first - a.counts.first || b.relatives.length - a.relatives.length || a.condition.localeCompare(b.condition));
}

// ---------- 권장 검진(국가건강검진 · 국가암검진 기준) ----------
export function ageOf(userId) {
  const raw = `${database.prepare("SELECT birth FROM health_info WHERE user_id = ?").get(userId)?.birth ?? ""}`.replace(/\D/gu, "")
    || `${database.prepare("SELECT birth FROM users WHERE id = ?").get(userId)?.birth ?? ""}`.replace(/\D/gu, "");
  let year; let rest;
  if (raw.length === 8) { year = Number(raw.slice(0, 4)); rest = raw.slice(4); }
  else if (raw.length === 6) {
    const yy = Number(raw.slice(0, 2));
    year = yy + (yy > Number(todayKst().slice(2, 4)) ? 1900 : 2000);
    rest = raw.slice(2);
  } else return null;
  const [month, day] = [Number(rest.slice(0, 2)), Number(rest.slice(2, 4))];
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const today = todayKst();
  const [ty, tm, td] = [Number(today.slice(0, 4)), Number(today.slice(5, 7)), Number(today.slice(8, 10))];
  return ty - year - (tm < month || (tm === month && td < day) ? 1 : 0);
}
export const sexOf = (userId) => {
  const raw = `${database.prepare("SELECT sex FROM health_info WHERE user_id = ?").get(userId)?.sex ?? ""}${database.prepare("SELECT gender FROM users WHERE id = ?").get(userId)?.gender ?? ""}`;
  if (/여|female|^f/iu.test(raw)) return "female";
  if (/남|male|^m/iu.test(raw)) return "male";
  return null;
};
const SCREENINGS = [
  { id: "general", name: "일반건강검진", when: "2년마다(비사무직 1년마다)", who: "만 20세 이상", test: (age) => age >= 20 },
  { id: "stomach", name: "위암 검진", when: "2년마다 위내시경", who: "만 40세 이상", test: (age) => age >= 40 },
  { id: "colon", name: "대장암 검진", when: "1년마다 분변잠혈검사", who: "만 50세 이상", test: (age) => age >= 50, family: "대장암" },
  { id: "liver", name: "간암 검진", when: "6개월마다 간 초음파 + 혈액검사", who: "만 40세 이상 간암 고위험군(간경변, B·C형 간염)", test: (age) => age >= 40, conditional: true },
  { id: "breast", name: "유방암 검진", when: "2년마다 유방촬영", who: "만 40세 이상 여성", test: (age, sex) => age >= 40 && sex === "female", family: "유방암" },
  { id: "cervix", name: "자궁경부암 검진", when: "2년마다 세포검사", who: "만 20세 이상 여성", test: (age, sex) => age >= 20 && sex === "female" },
  { id: "lung", name: "폐암 검진", when: "2년마다 저선량 흉부 CT", who: "만 54~74세 고위험 흡연자(30갑년 이상)", test: (age) => age >= 54 && age <= 74, conditional: true },
];
export function screenings(userId) {
  const age = ageOf(userId);
  const sex = sexOf(userId);
  const family = familyRisk(userId);
  const items = age == null ? [] : SCREENINGS.filter((item) => item.test(age, sex)).map((item) => {
    const history = item.family ? family.find((entry) => entry.condition.includes(item.family)) : null;
    return {
      id: item.id, name: item.name, when: item.when, who: item.who, conditional: Boolean(item.conditional),
      familyNote: history ? `가족 중 ${item.family} 병력이 있습니다(${history.relatives.map((relative) => relative.relationLabel).join(", ")}). 검진 시작 시기와 간격을 의료진과 상의하세요.` : null,
    };
  });
  return { age, sex, items, source: "국민건강보험공단 국가건강검진 · 국가암검진 기준", missing: age == null ? "생년월일" : sex == null ? "성별" : null };
}

// ---------- 오늘 ----------
export function medicationsToday(userId) {
  const today = todayKst();
  const now = nowHmKst();
  const meds = database.prepare(`SELECT * FROM medications WHERE user_id = ? AND active = 1
    AND (start_date IS NULL OR start_date <= ?) AND (end_date IS NULL OR end_date >= ?) ORDER BY name`).all(userId, today, today);
  const logs = database.prepare("SELECT medication_id, slot, taken_at FROM medication_logs WHERE user_id = ? AND date = ?").all(userId, today);
  const doses = meds.flatMap((med) => parse(med.times, []).map((slot) => {
    const log = logs.find((entry) => entry.medication_id === med.id && entry.slot === slot);
    return { medicationId: med.id, name: med.name, dosage: med.dosage, slot, takenAt: log?.taken_at ?? null, due: slot <= now };
  })).sort((a, b) => a.slot.localeCompare(b.slot) || a.name.localeCompare(b.name));
  return { date: today, now, doses, taken: doses.filter((dose) => dose.takenAt).length, total: doses.length, missed: doses.filter((dose) => dose.due && !dose.takenAt).length };
}

const appointmentOut = (row) => ({ id: row.id, at: row.at, hospital: row.hospital, department: row.department, purpose: row.purpose, status: row.status, note: row.note });
export function upcomingAppointments(userId, days = 3650) {
  const from = new Date(Date.now() - 3_600_000).toISOString();
  const to = new Date(Date.now() + days * 86_400_000).toISOString();
  return database.prepare("SELECT * FROM appointments WHERE user_id = ? AND status = 'scheduled' AND at >= ? AND at <= ? ORDER BY at")
    .all(userId, from, to).map(appointmentOut);
}

/** 바이탈 종류별 가장 최근 값. */
export function latestVitals(userId) {
  const height = heightOf(userId);
  return Object.keys(VITAL_TYPES).map((type) => database.prepare("SELECT * FROM vitals WHERE user_id = ? AND type = ? ORDER BY measured_at DESC LIMIT 1").get(userId, type))
    .filter(Boolean).map((row) => vitalOut(row, height));
}

// ---------- 검증 ----------
const number = (value, min, max) => (typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null);
const scaleOf = (value) => (value === undefined || value === null ? null : Number.isInteger(value) && value >= 1 && value <= 5 ? value : undefined);
const isoOrNow = (value) => {
  if (value === undefined || value === null || value === "") return new Date().toISOString();
  const time = Date.parse(value);
  return Number.isFinite(time) && time <= Date.now() + 86_400_000 ? new Date(time).toISOString() : null;
};

export function createCareRouter({ io } = {}) {
  const router = Router();
  router.use("/care", auth);

  // ----- 바이탈 -----
  router.get("/care/vitals", (request, response) => {
    const type = request.query.type;
    if (type !== undefined && !VITAL_TYPES[type]) return invalid(response, "알 수 없는 바이탈 종류입니다");
    const days = Math.min(Math.max(Number.parseInt(request.query.days, 10) || 90, 1), 3650);
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const height = heightOf(request.user.id);
    const rows = database.prepare(`SELECT * FROM vitals WHERE user_id = ? AND measured_at >= ? ${type ? "AND type = ?" : ""} ORDER BY measured_at DESC LIMIT 500`)
      .all(...[request.user.id, since, ...(type ? [type] : [])]);
    response.json({ ok: true, types: VITAL_TYPES, vitals: rows.map((row) => vitalOut(row, height)), latest: latestVitals(request.user.id) });
  });
  router.post("/care/vitals", limit("vitals", 60), (request, response) => {
    const body = request.body ?? {};
    const type = body.type;
    if (!VITAL_TYPES[type]) return invalid(response, "바이탈 종류는 bp·pulse·temp·glucose·weight 중 하나입니다");
    const measuredAt = isoOrNow(body.measuredAt);
    if (!measuredAt) return invalid(response, "측정 시각이 올바르지 않습니다");
    const row = { id: randomUUID(), type, value: null, systolic: null, diastolic: null, context: null };
    if (type === "bp") {
      row.systolic = number(body.systolic, 50, 260);
      row.diastolic = number(body.diastolic, 30, 180);
      if (row.systolic == null || row.diastolic == null || row.diastolic >= row.systolic) return invalid(response, "혈압은 수축기 50~260, 이완기 30~180이며 수축기가 더 커야 합니다");
    } else {
      const ranges = { pulse: [20, 250], temp: [30, 45], glucose: [20, 600], weight: [2, 400] };
      row.value = number(body.value, ...ranges[type]);
      if (row.value == null) return invalid(response, `${VITAL_TYPES[type].label} 값은 ${ranges[type][0]}~${ranges[type][1]} 사이 숫자입니다`);
      if (type === "glucose") {
        row.context = body.context ?? "random";
        if (!["fasting", "after_meal", "random"].includes(row.context)) return invalid(response, "혈당 측정 때는 fasting·after_meal·random 중 하나입니다");
      }
    }
    const note = text(body.note, 200);
    const saved = database.prepare(`INSERT INTO vitals(id, user_id, type, value, systolic, diastolic, context, note, measured_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`).get(row.id, request.user.id, type, row.value, row.systolic, row.diastolic, row.context, note, measuredAt, nowIso());
    const out = vitalOut(saved, heightOf(request.user.id));
    // 안심 케어: 위험 수준이면 나를 모니터링하는 보호자에게 바로 알림.
    checkHealthSignals(request.user.id, [{ type, value: row.value, systolic: row.systolic, diastolic: row.diastolic }], "vitals");
    // 범위를 크게 벗어나면 닥터가 상태 확인 메시지를 보낸다(종류마다 하루 한 번).
    if (["high", "low"].includes(out.assessment.level) && type !== "weight") {
      const title = `${VITAL_TYPES[type].label} 확인이 필요해요`;
      const already = database.prepare("SELECT 1 FROM consultant_messages WHERE user_id = ? AND kind = 'status' AND title = ? AND created_at >= ?")
        .get(request.user.id, title, new Date(Date.now() - 86_400_000).toISOString());
      if (!already) {
        const value = type === "bp" ? `${out.systolic}/${out.diastolic} ${out.unit}` : `${out.value} ${out.unit}`;
        pushConsultantMessage(io, request.user.id, "status", title,
          `방금 기록한 ${VITAL_TYPES[type].label} ${value}는 '${out.assessment.label}'입니다(참고: ${out.assessment.source}). 안정을 취한 뒤 다시 재 보고, 계속 이 범위이거나 불편한 증상이 있으면 의료진과 상담하세요.`);
      }
    }
    response.status(201).json({ ok: true, vital: out });
  });
  router.delete("/care/vitals/:id", (request, response) => {
    const result = database.prepare("DELETE FROM vitals WHERE id = ? AND user_id = ?").run(request.params.id, request.user.id);
    if (!result.changes) return fail(response, 404, "not_found", "기록 없음");
    response.json({ ok: true });
  });

  // ----- 건강 일지 -----
  const journalOut = (row) => ({
    date: row.date, condition: row.condition, pain: row.pain, fatigue: row.fatigue, sleep: row.sleep,
    exercise: parse(row.exercise, []), supplements: parse(row.supplements, []), note: row.note, updatedAt: row.updated_at,
  });
  router.get("/care/journals", (request, response) => {
    const days = Math.min(Math.max(Number.parseInt(request.query.days, 10) || 30, 1), 366);
    const since = new Date(Date.parse(`${todayKst()}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    const rows = database.prepare("SELECT * FROM journals WHERE user_id = ? AND date >= ? ORDER BY date DESC").all(request.user.id, since);
    const journals = rows.map(journalOut);
    const avg = (key) => { const values = journals.map((journal) => journal[key]).filter((value) => value != null); return values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : null; };
    const minutes = journals.flatMap((journal) => journal.exercise).reduce((sum, item) => sum + (item.minutes ?? 0), 0);
    response.json({ ok: true, today: todayKst(), journals, summary: { days, entries: journals.length, condition: avg("condition"), sleep: avg("sleep"), pain: avg("pain"), fatigue: avg("fatigue"), exerciseMinutes: minutes } });
  });
  router.put("/care/journals/:date", limit("journals", 60), (request, response) => {
    const date = request.params.date;
    if (!DAY.test(date) || date > todayKst()) return invalid(response, "날짜는 오늘까지의 YYYY-MM-DD입니다");
    const body = request.body ?? {};
    const scales = Object.fromEntries(["condition", "pain", "fatigue", "sleep"].map((key) => [key, scaleOf(body[key])]));
    if (Object.values(scales).includes(undefined)) return invalid(response, "컨디션·통증·피로·수면은 1~5 정수입니다");
    const exercise = body.exercise ?? [];
    if (!Array.isArray(exercise) || exercise.length > 10
      || exercise.some((item) => typeof item?.type !== "string" || !item.type.trim() || item.type.length > 40 || !number(item.minutes, 1, 1440) || !["low", "moderate", "high"].includes(item.intensity ?? "moderate")))
      return invalid(response, "운동은 종류(40자)·시간(1~1440분)·강도(low·moderate·high) 목록입니다");
    const supplements = body.supplements ?? [];
    if (!Array.isArray(supplements) || supplements.length > 20 || supplements.some((item) => typeof item !== "string" || !item.trim() || item.length > 40)) return invalid(response, "영양제는 40자 이하 이름 목록입니다");
    const now = nowIso();
    const row = database.prepare(`INSERT INTO journals(id, user_id, date, condition, pain, fatigue, sleep, exercise, supplements, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, date) DO UPDATE SET condition = excluded.condition, pain = excluded.pain, fatigue = excluded.fatigue, sleep = excluded.sleep,
        exercise = excluded.exercise, supplements = excluded.supplements, note = excluded.note, updated_at = excluded.updated_at RETURNING *`)
      .get(randomUUID(), request.user.id, date, scales.condition, scales.pain, scales.fatigue, scales.sleep,
        JSON.stringify(exercise.map((item) => ({ type: item.type.trim(), minutes: item.minutes, intensity: item.intensity ?? "moderate" }))),
        JSON.stringify(supplements.map((item) => item.trim())), text(body.note, 500), now, now);
    response.json({ ok: true, journal: journalOut(row) });
  });
  router.delete("/care/journals/:date", (request, response) => {
    const result = database.prepare("DELETE FROM journals WHERE user_id = ? AND date = ?").run(request.user.id, request.params.date);
    if (!result.changes) return fail(response, 404, "not_found", "일지 없음");
    response.json({ ok: true });
  });

  // ----- 복약 -----
  const medicationOut = (row) => ({
    id: row.id, name: row.name, dosage: row.dosage, times: parse(row.times, []), purpose: row.purpose,
    startDate: row.start_date, endDate: row.end_date, active: Boolean(row.active), note: row.note,
  });
  const readMedication = (body, existing) => {
    const name = body.name === undefined ? existing?.name : text(body.name, 60);
    if (!name) return { error: "약 이름은 1~60자입니다" };
    const times = body.times === undefined ? parse(existing?.times, []) : body.times;
    if (!Array.isArray(times) || times.length < 1 || times.length > 8 || times.some((time) => !TIME.test(time))) return { error: "복용 시각은 HH:MM 1~8개입니다" };
    const dates = ["startDate", "endDate"].map((key) => (body[key] === undefined ? existing?.[key === "startDate" ? "start_date" : "end_date"] ?? null : body[key] || null));
    if (dates.some((date) => date !== null && !DAY.test(date))) return { error: "시작일·종료일은 YYYY-MM-DD입니다" };
    if (dates[0] && dates[1] && dates[1] < dates[0]) return { error: "종료일이 시작일보다 빠릅니다" };
    return {
      name, times: [...new Set(times)].sort(), startDate: dates[0], endDate: dates[1],
      dosage: body.dosage === undefined ? existing?.dosage ?? null : text(body.dosage, 60),
      purpose: body.purpose === undefined ? existing?.purpose ?? null : text(body.purpose, 100),
      note: body.note === undefined ? existing?.note ?? null : text(body.note, 300),
      active: body.active === undefined ? existing?.active ?? 1 : body.active ? 1 : 0,
    };
  };
  router.get("/care/medications", (request, response) => {
    const rows = database.prepare("SELECT * FROM medications WHERE user_id = ? ORDER BY active DESC, name").all(request.user.id);
    // 최근 7일 복용률(예정 대비 체크한 횟수): 기록된 사실만으로 계산.
    const week = [...Array(7).keys()].map((index) => new Date(Date.parse(`${todayKst()}T00:00:00Z`) - index * 86_400_000).toISOString().slice(0, 10));
    const logs = database.prepare("SELECT medication_id, date FROM medication_logs WHERE user_id = ? AND date >= ?").all(request.user.id, week.at(-1));
    const medications = rows.map((row) => {
      const out = medicationOut(row);
      const days = week.filter((day) => row.active && (!row.start_date || row.start_date <= day) && (!row.end_date || row.end_date >= day) && day >= row.created_at.slice(0, 10));
      // 오늘은 지금 시각까지의 복용만 센다(아직 오지 않은 시각은 빼기).
      const planned = days.reduce((sum, day) => sum + (day === todayKst() ? out.times.filter((slot) => slot <= nowHmKst()).length : out.times.length), 0);
      const taken = logs.filter((log) => log.medication_id === row.id && days.includes(log.date)).length;
      return { ...out, adherence: planned ? { planned, taken, rate: Math.round((taken / planned) * 100) } : null };
    });
    response.json({ ok: true, medications, today: medicationsToday(request.user.id) });
  });
  router.post("/care/medications", limit("medications", 30), (request, response) => {
    const med = readMedication(request.body ?? {});
    if (med.error) return invalid(response, med.error);
    const duplicate = database.prepare("SELECT 1 FROM medications WHERE user_id = ? AND active = 1 AND name = ?").get(request.user.id, med.name);
    const now = nowIso();
    const row = database.prepare(`INSERT INTO medications(id, user_id, name, dosage, times, purpose, start_date, end_date, active, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
      .get(randomUUID(), request.user.id, med.name, med.dosage, JSON.stringify(med.times), med.purpose, med.startDate, med.endDate, med.active, med.note, now, now);
    response.status(201).json({ ok: true, medication: medicationOut(row), warning: duplicate ? "같은 이름의 복용 중인 약이 이미 있습니다. 중복 복용이 아닌지 확인하세요." : null });
  });
  router.patch("/care/medications/:id", (request, response) => {
    const existing = database.prepare("SELECT * FROM medications WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id);
    if (!existing) return fail(response, 404, "not_found", "약 없음");
    const med = readMedication(request.body ?? {}, existing);
    if (med.error) return invalid(response, med.error);
    const row = database.prepare(`UPDATE medications SET name = ?, dosage = ?, times = ?, purpose = ?, start_date = ?, end_date = ?, active = ?, note = ?, updated_at = ?
      WHERE id = ? RETURNING *`).get(med.name, med.dosage, JSON.stringify(med.times), med.purpose, med.startDate, med.endDate, med.active, med.note, nowIso(), existing.id);
    response.json({ ok: true, medication: medicationOut(row) });
  });
  router.delete("/care/medications/:id", (request, response) => {
    const result = database.prepare("DELETE FROM medications WHERE id = ? AND user_id = ?").run(request.params.id, request.user.id);
    if (!result.changes) return fail(response, 404, "not_found", "약 없음");
    response.json({ ok: true });
  });
  // 복용 체크: 오늘(또는 지난 7일 안의 날짜) 한 시각을 먹음/안 먹음으로.
  router.put("/care/medications/:id/doses", (request, response) => {
    const med = database.prepare("SELECT * FROM medications WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id);
    if (!med) return fail(response, 404, "not_found", "약 없음");
    const { date = todayKst(), slot, taken } = request.body ?? {};
    const oldest = new Date(Date.parse(`${todayKst()}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10);
    if (!DAY.test(date) || date > todayKst() || date < oldest) return invalid(response, "복용 체크는 최근 7일 안의 날짜만 됩니다");
    if (!parse(med.times, []).includes(slot)) return invalid(response, "이 약의 복용 시각이 아닙니다");
    if (typeof taken !== "boolean") return invalid(response, "taken은 true 또는 false입니다");
    if (taken) database.prepare("INSERT OR IGNORE INTO medication_logs(medication_id, user_id, date, slot, taken_at) VALUES (?, ?, ?, ?, ?)").run(med.id, request.user.id, date, slot, nowIso());
    else database.prepare("DELETE FROM medication_logs WHERE medication_id = ? AND date = ? AND slot = ?").run(med.id, date, slot);
    response.json({ ok: true, today: medicationsToday(request.user.id) });
  });

  // ----- 복약 사진: 먹은 약을 찍어 바로 저장(같이 고른 복용 시각은 먹음으로 체크) -----
  const PHOTO_MIMES = { "image/jpeg": [0xff, 0xd8, 0xff], "image/png": [0x89, 0x50, 0x4e, 0x47] };
  const photoPath = (userId, id) => join(filesDir(), userId, `med-${id}`);
  const photoOut = (row) => ({ id: row.id, date: row.date, size: row.size, doses: parse(row.doses, []), note: row.note, createdAt: row.created_at });
  router.get("/care/med-photos", (request, response) => {
    const date = DAY.test(request.query.date ?? "") ? request.query.date : todayKst();
    const rows = database.prepare("SELECT * FROM med_photos WHERE user_id = ? AND date = ? ORDER BY created_at DESC").all(request.user.id, date);
    response.json({ ok: true, date, photos: rows.map(photoOut) });
  });
  router.post("/care/med-photos", limit("med-photos", 30, 600_000), express.raw({ type: Object.keys(PHOTO_MIMES), limit: 5 * 1024 * 1024 }), (request, response) => {
    const mime = `${request.headers["content-type"] ?? ""}`.split(";")[0].trim();
    const body = request.body;
    if (!PHOTO_MIMES[mime] || !Buffer.isBuffer(body) || !body.length) return invalid(response, "JPG 또는 PNG 사진만 저장할 수 있습니다(5MB 이하)");
    if (!PHOTO_MIMES[mime].every((byte, index) => body[index] === byte)) return invalid(response, "사진 내용이 형식과 다릅니다");
    let doses = [];
    let note = null;
    try {
      doses = JSON.parse(decodeURIComponent(`${request.headers["x-doses"] ?? "[]"}`));
      note = text(decodeURIComponent(`${request.headers["x-note"] ?? ""}`), 200);
    } catch { return invalid(response, "복용 시각 정보가 올바르지 않습니다"); }
    if (!Array.isArray(doses) || doses.length > 20) return invalid(response, "복용 시각 정보가 올바르지 않습니다");
    const today = todayKst();
    const checked = [];
    for (const dose of doses) {
      const med = database.prepare("SELECT * FROM medications WHERE id = ? AND user_id = ?").get(dose?.medicationId, request.user.id);
      if (!med || !parse(med.times, []).includes(dose.slot)) return invalid(response, "내 약의 복용 시각만 고를 수 있습니다");
      checked.push({ medicationId: med.id, slot: dose.slot, name: med.name });
    }
    const id = randomUUID();
    const path = photoPath(request.user.id, id);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, body, { mode: 0o600 });
    const now = nowIso();
    database.transaction(() => {
      database.prepare("INSERT INTO med_photos(id, user_id, date, mime, size, doses, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, request.user.id, today, mime, body.length, JSON.stringify(checked), note, now);
      for (const dose of checked) database.prepare("INSERT OR IGNORE INTO medication_logs(medication_id, user_id, date, slot, taken_at) VALUES (?, ?, ?, ?, ?)").run(dose.medicationId, request.user.id, today, dose.slot, now);
    })();
    response.status(201).json({ ok: true, photo: photoOut(database.prepare("SELECT * FROM med_photos WHERE id = ?").get(id)), today: medicationsToday(request.user.id) });
  });
  router.get("/care/med-photos/:id", (request, response) => {
    const row = database.prepare("SELECT * FROM med_photos WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id);
    if (!row) return fail(response, 404, "not_found", "사진 없음");
    let body;
    try { body = readFileSync(photoPath(request.user.id, row.id)); } catch { return fail(response, 404, "not_found", "사진 파일이 없습니다"); }
    response.setHeader("Content-Type", row.mime);
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.send(body);
  });
  router.delete("/care/med-photos/:id", (request, response) => {
    const result = database.prepare("DELETE FROM med_photos WHERE id = ? AND user_id = ?").run(request.params.id, request.user.id);
    if (!result.changes) return fail(response, 404, "not_found", "사진 없음");
    rmSync(photoPath(request.user.id, request.params.id), { force: true });
    response.json({ ok: true });
  });

  // ----- 진료 기록 · 검사 결과 -----
  const testsOf = (tests) => {
    if (tests === undefined || tests === null) return [];
    if (!Array.isArray(tests) || tests.length > 40) return null;
    const out = [];
    for (const item of tests) {
      const name = text(item?.name, 60);
      if (!name) return null;
      const value = typeof item.value === "number" ? item.value : text(`${item.value ?? ""}`, 40);
      const low = item.low === null || item.low === undefined || item.low === "" ? null : Number(item.low);
      const high = item.high === null || item.high === undefined || item.high === "" ? null : Number(item.high);
      if ([low, high].some((bound) => bound !== null && !Number.isFinite(bound))) return null;
      const numeric = typeof value === "number" ? value : Number.parseFloat(value ?? "");
      // 상태: 기준 범위를 적었을 때만 낮음·정상·높음. 범위가 없으면 판정하지 않는다.
      const status = !Number.isFinite(numeric) || (low === null && high === null) ? null
        : low !== null && numeric < low ? "low" : high !== null && numeric > high ? "high" : "normal";
      out.push({ name, value, unit: text(item.unit, 20), low, high, status });
    }
    return out;
  };
  const visitOut = (row) => ({
    id: row.id, visitDate: row.visit_date, hospital: row.hospital, department: row.department, doctor: row.doctor,
    diagnosis: row.diagnosis, note: row.note, tests: parse(row.tests, []), updatedAt: row.updated_at,
  });
  const readVisit = (body, existing) => {
    const visitDate = body.visitDate ?? existing?.visit_date;
    if (!DAY.test(visitDate ?? "") || visitDate > todayKst()) return { error: "진료일은 오늘까지의 YYYY-MM-DD입니다" };
    const hospital = body.hospital === undefined ? existing?.hospital : text(body.hospital, 80);
    if (!hospital) return { error: "병원 이름은 1~80자입니다" };
    const tests = body.tests === undefined ? parse(existing?.tests, []) : testsOf(body.tests);
    if (!tests) return { error: "검사 결과는 이름(60자)·값·단위·기준 하한/상한(숫자) 목록입니다" };
    const field = (key, column, max) => (body[key] === undefined ? existing?.[column] ?? null : text(body[key], max));
    return { visitDate, hospital, tests, department: field("department", "department", 40), doctor: field("doctor", "doctor", 40), diagnosis: field("diagnosis", "diagnosis", 200), note: field("note", "note", 1000) };
  };
  router.get("/care/visits", (request, response) => {
    response.json({ ok: true, visits: database.prepare("SELECT * FROM visits WHERE user_id = ? ORDER BY visit_date DESC, created_at DESC LIMIT 200").all(request.user.id).map(visitOut) });
  });
  router.post("/care/visits", limit("visits", 30), (request, response) => {
    const visit = readVisit(request.body ?? {});
    if (visit.error) return invalid(response, visit.error);
    const now = nowIso();
    const row = database.prepare(`INSERT INTO visits(id, user_id, visit_date, hospital, department, doctor, diagnosis, note, tests, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
      .get(randomUUID(), request.user.id, visit.visitDate, visit.hospital, visit.department, visit.doctor, visit.diagnosis, visit.note, JSON.stringify(visit.tests), now, now);
    response.status(201).json({ ok: true, visit: visitOut(row) });
  });
  router.patch("/care/visits/:id", (request, response) => {
    const existing = database.prepare("SELECT * FROM visits WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id);
    if (!existing) return fail(response, 404, "not_found", "진료 기록 없음");
    const visit = readVisit(request.body ?? {}, existing);
    if (visit.error) return invalid(response, visit.error);
    const row = database.prepare(`UPDATE visits SET visit_date = ?, hospital = ?, department = ?, doctor = ?, diagnosis = ?, note = ?, tests = ?, updated_at = ? WHERE id = ? RETURNING *`)
      .get(visit.visitDate, visit.hospital, visit.department, visit.doctor, visit.diagnosis, visit.note, JSON.stringify(visit.tests), nowIso(), existing.id);
    response.json({ ok: true, visit: visitOut(row) });
  });
  router.delete("/care/visits/:id", (request, response) => {
    const result = database.prepare("DELETE FROM visits WHERE id = ? AND user_id = ?").run(request.params.id, request.user.id);
    if (!result.changes) return fail(response, 404, "not_found", "진료 기록 없음");
    response.json({ ok: true });
  });

  // ----- 진료 예약 -----
  const readAppointment = (body, existing) => {
    const at = body.at === undefined ? existing?.at : Number.isFinite(Date.parse(body.at)) ? new Date(body.at).toISOString() : null;
    if (!at) return { error: "예약 일시가 올바르지 않습니다" };
    const hospital = body.hospital === undefined ? existing?.hospital : text(body.hospital, 80);
    if (!hospital) return { error: "병원 이름은 1~80자입니다" };
    const status = body.status ?? existing?.status ?? "scheduled";
    if (!["scheduled", "completed", "cancelled"].includes(status)) return { error: "상태는 scheduled·completed·cancelled 중 하나입니다" };
    const field = (key, max) => (body[key] === undefined ? existing?.[key] ?? null : text(body[key], max));
    return { at, hospital, status, department: field("department", 40), purpose: field("purpose", 100), note: field("note", 300) };
  };
  router.get("/care/appointments", (request, response) => {
    const rows = database.prepare("SELECT * FROM appointments WHERE user_id = ? ORDER BY at DESC LIMIT 200").all(request.user.id).map(appointmentOut);
    response.json({ ok: true, appointments: rows, upcoming: upcomingAppointments(request.user.id) });
  });
  router.post("/care/appointments", limit("appointments", 30), (request, response) => {
    const item = readAppointment(request.body ?? {});
    if (item.error) return invalid(response, item.error);
    const now = nowIso();
    const row = database.prepare(`INSERT INTO appointments(id, user_id, at, hospital, department, purpose, status, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`).get(randomUUID(), request.user.id, item.at, item.hospital, item.department, item.purpose, item.status, item.note, now, now);
    response.status(201).json({ ok: true, appointment: appointmentOut(row) });
  });
  router.patch("/care/appointments/:id", (request, response) => {
    const existing = database.prepare("SELECT * FROM appointments WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id);
    if (!existing) return fail(response, 404, "not_found", "예약 없음");
    const item = readAppointment(request.body ?? {}, existing);
    if (item.error) return invalid(response, item.error);
    const row = database.prepare("UPDATE appointments SET at = ?, hospital = ?, department = ?, purpose = ?, status = ?, note = ?, updated_at = ? WHERE id = ? RETURNING *")
      .get(item.at, item.hospital, item.department, item.purpose, item.status, item.note, nowIso(), existing.id);
    response.json({ ok: true, appointment: appointmentOut(row) });
  });
  router.delete("/care/appointments/:id", (request, response) => {
    const result = database.prepare("DELETE FROM appointments WHERE id = ? AND user_id = ?").run(request.params.id, request.user.id);
    if (!result.changes) return fail(response, 404, "not_found", "예약 없음");
    response.json({ ok: true });
  });

  // ----- 가족 병력 -----
  const readHistory = (body, existing) => {
    const relation = body.relation ?? existing?.relation;
    if (!RELATIONS[relation]) return { error: "가족 관계 코드가 올바르지 않습니다" };
    const conditions = body.conditions === undefined ? parse(existing?.conditions, []) : body.conditions;
    if (!Array.isArray(conditions) || conditions.length > 20 || conditions.some((item) => typeof item !== "string" || !item.trim() || item.length > 60)) return { error: "질환은 60자 이하 이름 목록(최대 20개)입니다" };
    return {
      relation, conditions: [...new Set(conditions.map((item) => item.trim()))],
      name: body.name === undefined ? existing?.name ?? null : text(body.name, 40),
      deceased: body.deceased === undefined ? existing?.deceased ?? 0 : body.deceased ? 1 : 0,
      note: body.note === undefined ? existing?.note ?? null : text(body.note, 300),
    };
  };
  router.get("/care/family-history", (request, response) => {
    const rows = database.prepare("SELECT * FROM family_history WHERE user_id = ? ORDER BY created_at").all(request.user.id).map(historyOut);
    response.json({ ok: true, relations: RELATIONS, members: rows, risk: familyRisk(request.user.id) });
  });
  router.post("/care/family-history", limit("family-history", 30), (request, response) => {
    const item = readHistory(request.body ?? {});
    if (item.error) return invalid(response, item.error);
    const now = nowIso();
    const row = database.prepare(`INSERT INTO family_history(id, user_id, relation, name, deceased, conditions, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`).get(randomUUID(), request.user.id, item.relation, item.name, item.deceased, JSON.stringify(item.conditions), item.note, now, now);
    response.status(201).json({ ok: true, member: historyOut(row) });
  });
  router.patch("/care/family-history/:id", (request, response) => {
    const existing = database.prepare("SELECT * FROM family_history WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id);
    if (!existing) return fail(response, 404, "not_found", "가족 병력 없음");
    const item = readHistory(request.body ?? {}, existing);
    if (item.error) return invalid(response, item.error);
    const row = database.prepare("UPDATE family_history SET relation = ?, name = ?, deceased = ?, conditions = ?, note = ?, updated_at = ? WHERE id = ? RETURNING *")
      .get(item.relation, item.name, item.deceased, JSON.stringify(item.conditions), item.note, nowIso(), existing.id);
    response.json({ ok: true, member: historyOut(row) });
  });
  router.delete("/care/family-history/:id", (request, response) => {
    const result = database.prepare("DELETE FROM family_history WHERE id = ? AND user_id = ?").run(request.params.id, request.user.id);
    if (!result.changes) return fail(response, 404, "not_found", "가족 병력 없음");
    response.json({ ok: true });
  });

  // ----- 권장 검진 · 오늘 요약 -----
  router.get("/care/screenings", (request, response) => response.json({ ok: true, ...screenings(request.user.id) }));
  router.get("/care/today", (request, response) => {
    const journal = database.prepare("SELECT * FROM journals WHERE user_id = ? AND date = ?").get(request.user.id, todayKst());
    response.json({
      ok: true,
      date: todayKst(),
      medications: medicationsToday(request.user.id),
      vitals: latestVitals(request.user.id),
      nextAppointment: upcomingAppointments(request.user.id)[0] ?? null,
      journal: journal ? journalOut(journal) : null,
    });
  });

  return router;
}
