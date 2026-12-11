// 건강검진 기록(/api/care/checkups*) · 결과지 파일(/api/care/checkup-files*) · 스마트워치 기록(/api/care/wearable*).
// - 검진 항목 판정은 국민건강보험공단 일반건강검진 판정 기준을 참고로 서버가 계산한다(진단 아님).
// - 공단 자동 연동은 간편인증 중계 서비스(또는 마이헬스웨이) 계약 후 어댑터를 붙인다. 지금은 provider가 없으면 '준비 중'.
//   GPASS_NHIS_PROVIDER=mock 은 시험용 견본 1건을 돌려준다(가져오기 경로 시험용, 실제 데이터 아님).
// - 결과지 파일은 디스크(GPASS_FILES_DIR, 기본 backend/data/files/<user>/<id>)에 두고 DB에는 정보만 둔다.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import express, { Router } from "express";
import { database } from "../db/database.mjs";
import { auth, fail, invalid, nowIso, rateLimit } from "../auth/core.mjs";
import { sexOf, todayKst } from "./care.mjs";
import { checkHealthSignals } from "./guardian.mjs";

const scale = process.env.NODE_ENV === "test" ? 100 : 1;
const limit = (name, max, windowMs = 60_000) => rateLimit({ max: max * scale, windowMs, key: (request) => `${name}:${request.user?.id ?? request.ip}` });
const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : null) || null;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const kstDay = (iso) => new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(0, 10);

export const filesDir = () => resolve(process.env.GPASS_FILES_DIR ?? fileURLToPath(new URL("../../data/files", import.meta.url)));

// ---------- 검진 항목과 판정 기준(공단 일반건강검진 판정 기준, 참고) ----------
// band(value, sex) → normalA · normalB · suspect · null
const range = (a, b) => (value) => (value <= a ? "normalA" : value <= b ? "normalB" : "suspect"); // 낮을수록 좋음
const sexRange = (male, female) => (value, sex) => (sex === "female" ? female : sex === "male" ? male : null)?.(value) ?? null;
export const CHECKUP_ITEMS = [
  { code: "height", name: "키", unit: "cm", group: "계측" },
  { code: "weight", name: "몸무게", unit: "kg", group: "계측" },
  { code: "waist", name: "허리둘레", unit: "cm", group: "계측", band: (v, sex) => (sex == null ? null : v < (sex === "female" ? 85 : 90) ? "normalA" : "normalB") },
  { code: "bmi", name: "체질량지수", unit: "kg/m²", group: "계측", band: (v) => (v >= 18.5 && v < 25 ? "normalA" : v < 30 ? "normalB" : "suspect") },
  { code: "bp_sys", name: "수축기 혈압", unit: "mmHg", group: "혈압", band: (v) => (v < 120 ? "normalA" : v < 140 ? "normalB" : "suspect") },
  { code: "bp_dia", name: "이완기 혈압", unit: "mmHg", group: "혈압", band: (v) => (v < 80 ? "normalA" : v < 90 ? "normalB" : "suspect") },
  { code: "fbs", name: "공복혈당", unit: "mg/dL", group: "혈액", band: (v) => (v < 100 ? "normalA" : v < 126 ? "normalB" : "suspect") },
  { code: "tc", name: "총콜레스테롤", unit: "mg/dL", group: "혈액", band: (v) => (v < 200 ? "normalA" : v < 240 ? "normalB" : "suspect") },
  { code: "hdl", name: "HDL 콜레스테롤", unit: "mg/dL", group: "혈액", band: (v) => (v >= 60 ? "normalA" : v >= 40 ? "normalB" : "suspect") },
  { code: "tg", name: "중성지방", unit: "mg/dL", group: "혈액", band: (v) => (v < 150 ? "normalA" : v < 200 ? "normalB" : "suspect") },
  { code: "ldl", name: "LDL 콜레스테롤", unit: "mg/dL", group: "혈액", band: (v) => (v < 130 ? "normalA" : v < 160 ? "normalB" : "suspect") },
  { code: "hb", name: "혈색소", unit: "g/dL", group: "혈액" },
  { code: "creatinine", name: "혈청 크레아티닌", unit: "mg/dL", group: "신장", band: (v) => (v <= 1.5 ? "normalA" : "suspect") },
  { code: "egfr", name: "신사구체여과율(eGFR)", unit: "mL/min/1.73m²", group: "신장", band: (v) => (v >= 60 ? "normalA" : "suspect") },
  { code: "ast", name: "AST(SGOT)", unit: "IU/L", group: "간", band: range(40, 50) },
  { code: "alt", name: "ALT(SGPT)", unit: "IU/L", group: "간", band: range(40, 50) },
  { code: "ggt", name: "감마지티피", unit: "IU/L", group: "간", band: sexRange(range(63, 77), range(35, 45)) },
  { code: "urine_protein", name: "요단백", unit: null, group: "소변", text: true, band: (v) => (/음성/u.test(v) ? "normalA" : /약양성|경계/u.test(v) ? "normalB" : /양성/u.test(v) ? "suspect" : null) },
  { code: "vision_l", name: "시력(좌)", unit: null, group: "기타" },
  { code: "vision_r", name: "시력(우)", unit: null, group: "기타" },
  { code: "hearing", name: "청력", unit: null, group: "기타", text: true },
  { code: "chest_xray", name: "흉부방사선", unit: null, group: "기타", text: true },
];
const ITEM = Object.fromEntries(CHECKUP_ITEMS.map((item) => [item.code, item]));
const JUDGEMENTS = { normalA: "정상A", normalB: "정상B(경계)", suspect: "질환의심", disease: "유질환" };
const KINDS = { general: "일반건강검진", cancer: "암검진", lifetime: "생애전환기 검진", other: "기타 검진" };

function normalizeItems(items, sex) {
  if (items === undefined) return { items: [] };
  if (!Array.isArray(items) || items.length > 80) return { error: "검진 항목은 80개 이하 목록입니다" };
  const out = [];
  for (const raw of items) {
    const code = typeof raw?.code === "string" ? raw.code.trim() : "";
    const custom = code.startsWith("custom:");
    const def = ITEM[code];
    if (!def && !(custom && code.length <= 60)) return { error: `알 수 없는 검진 항목입니다: ${code || "(없음)"}` };
    const name = def?.name ?? text(raw.name, 40);
    if (!name) return { error: "직접 넣은 항목은 이름이 있어야 합니다" };
    let valueNum = null;
    let valueText = null;
    if (typeof raw.value === "number" && Number.isFinite(raw.value) && Math.abs(raw.value) < 1e6) valueNum = raw.value;
    else if (typeof raw.value === "string" && raw.value.trim()) {
      const trimmed = raw.value.trim().slice(0, 100);
      if (!def?.text && /^-?\d+(\.\d+)?$/u.test(trimmed)) valueNum = Number(trimmed);
      else valueText = trimmed;
    } else continue; // 값이 비면 건너뛴다
    const band = def?.band ? (valueNum != null ? def.band(valueNum, sex) : valueText != null && def.text ? def.band(valueText, sex) : null) : null;
    out.push({ code, name, valueNum, valueText, unit: def ? def.unit : text(raw.unit, 20), flag: band ?? null });
  }
  if (new Set(out.map((item) => item.code)).size !== out.length) return { error: "같은 검진 항목이 두 번 있습니다" };
  return { items: out };
}

function validateCheckup(body) {
  if (!DAY.test(body?.examDate ?? "") || body.examDate > todayKst() || body.examDate < "1950-01-01") return "검진일이 올바르지 않습니다";
  if (body.kind !== undefined && !KINDS[body.kind]) return "검진 종류가 올바르지 않습니다";
  if (body.judgement !== undefined && body.judgement !== null && !JUDGEMENTS[body.judgement]) return "종합판정 값이 올바르지 않습니다";
  for (const [key, max] of [["agency", 80], ["opinion", 2000]])
    if (body[key] !== undefined && body[key] !== null && (typeof body[key] !== "string" || body[key].length > max)) return `${key}는 ${max}자 이하입니다`;
  if (body.fileIds !== undefined && (!Array.isArray(body.fileIds) || body.fileIds.length > 10 || body.fileIds.some((id) => typeof id !== "string"))) return "fileIds 형식이 올바르지 않습니다";
  return null;
}

const itemOut = (row) => ({ code: row.code, name: row.name, value: row.value_num ?? row.value_text, unit: row.unit, flag: row.flag });
const fileOut = (row) => ({ id: row.id, checkupId: row.checkup_id, filename: row.filename, mime: row.mime, size: row.size, createdAt: row.created_at });
function checkupOut(row, withItems = true) {
  const items = database.prepare("SELECT * FROM checkup_items WHERE checkup_id = ? ORDER BY id").all(row.id).map(itemOut);
  return {
    id: row.id, examDate: row.exam_date, kind: row.kind, kindLabel: KINDS[row.kind], agency: row.agency,
    judgement: row.judgement, judgementLabel: row.judgement ? JUDGEMENTS[row.judgement] : null, opinion: row.opinion,
    source: row.source, createdAt: row.created_at, updatedAt: row.updated_at,
    counts: { items: items.length, normalB: items.filter((item) => item.flag === "normalB").length, suspect: items.filter((item) => item.flag === "suspect").length },
    files: database.prepare("SELECT * FROM checkup_files WHERE checkup_id = ? ORDER BY created_at").all(row.id).map(fileOut),
    ...(withItems ? { items } : {}),
  };
}

/** 검진 기록 저장(직접 입력 · 공단 · 마이헬스웨이 공용). externalId가 같으면 덮어쓴다. */
export function saveCheckup(userId, body, source, existingId = null) {
  const { items, error } = normalizeItems(body.items, sexOf(userId));
  if (error) return { error };
  const now = nowIso();
  const externalId = text(body.externalId, 120);
  const found = existingId
    ? database.prepare("SELECT id FROM checkups WHERE id = ? AND user_id = ?").get(existingId, userId)
    : externalId ? database.prepare("SELECT id FROM checkups WHERE user_id = ? AND source = ? AND external_id = ?").get(userId, source, externalId) : null;
  if (existingId && !found) return { notFound: true };
  const id = found?.id ?? randomUUID();
  const fileIds = body.fileIds ?? [];
  if (fileIds.length) {
    const owned = database.prepare(`SELECT COUNT(*) AS n FROM checkup_files WHERE user_id = ? AND id IN (${fileIds.map(() => "?").join(",")})`).get(userId, ...fileIds).n;
    if (owned !== fileIds.length) return { error: "결과지 파일을 찾을 수 없습니다" };
  }
  database.transaction(() => {
    const values = [body.examDate, body.kind ?? "general", text(body.agency, 80), body.judgement ?? null, text(body.opinion, 2000)];
    if (found) database.prepare("UPDATE checkups SET exam_date = ?, kind = ?, agency = ?, judgement = ?, opinion = ?, updated_at = ? WHERE id = ?").run(...values, now, id);
    else database.prepare("INSERT INTO checkups(id, user_id, exam_date, kind, agency, judgement, opinion, source, external_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, userId, ...values, source === "manual" && !items.length && fileIds.length ? "file" : source, externalId, now, now);
    database.prepare("DELETE FROM checkup_items WHERE checkup_id = ?").run(id);
    const insert = database.prepare("INSERT INTO checkup_items(checkup_id, code, name, value_num, value_text, unit, flag) VALUES (?, ?, ?, ?, ?, ?, ?)");
    for (const item of items) insert.run(id, item.code, item.name, item.valueNum, item.valueText, item.unit, item.flag);
    for (const fileId of fileIds) database.prepare("UPDATE checkup_files SET checkup_id = ? WHERE id = ? AND user_id = ?").run(id, fileId, userId);
  })();
  return { checkup: checkupOut(database.prepare("SELECT * FROM checkups WHERE id = ?").get(id)), created: !found };
}

/** AI 문맥용: 가장 최근 검진의 판정과 경계·의심 항목. */
export function latestCheckupSummary(userId) {
  const row = database.prepare("SELECT * FROM checkups WHERE user_id = ? ORDER BY exam_date DESC LIMIT 1").get(userId);
  if (!row) return null;
  const checkup = checkupOut(row);
  const flagged = checkup.items.filter((item) => item.flag === "normalB" || item.flag === "suspect")
    .map((item) => `${item.name} ${item.value}${item.unit ?? ""}(${item.flag === "suspect" ? "질환의심" : "경계"})`);
  return `${checkup.examDate} ${checkup.kindLabel}${checkup.judgementLabel ? `, 종합판정 ${checkup.judgementLabel}` : ""}${flagged.length ? `, 살펴볼 항목: ${flagged.join(", ")}` : ", 경계·의심 항목 없음"}`;
}

// ---------- 공단 연동 어댑터 ----------
const NHIS_SAMPLE = {
  externalId: "mock-2026-general", examDate: "2026-05-20", kind: "general", agency: "견본 검진기관", judgement: "normalB",
  opinion: "견본 데이터입니다(시험용).",
  items: [{ code: "bp_sys", value: 132 }, { code: "bp_dia", value: 84 }, { code: "fbs", value: 104 }, { code: "ldl", value: 142 }, { code: "ggt", value: 30 }],
};
const nhisProvider = () => (process.env.GPASS_NHIS_PROVIDER === "mock" ? { name: "mock", fetch: async () => [NHIS_SAMPLE] } : null);

// ---------- 웨어러블 ----------
// type → [단위, 최소, 최대]. 범위를 벗어나면 기기 오류로 보고 버린다.
export const WEARABLE_TYPES = {
  heart_rate: ["bpm", 20, 250], resting_heart_rate: ["bpm", 20, 200], hrv: ["ms", 1, 500], spo2: ["%", 50, 100],
  respiratory_rate: ["회/분", 4, 60], body_temperature: ["℃", 30, 45], blood_pressure: ["mmHg", 40, 260], blood_glucose: ["mg/dL", 20, 600],
  weight: ["kg", 2, 400], body_fat: ["%", 1, 80], distance: ["m", 0, 200_000], active_energy: ["kcal", 0, 10_000],
  sleep_light: ["분", 0, 1440], sleep_deep: ["분", 0, 1440], sleep_rem: ["분", 0, 1440], sleep_awake: ["분", 0, 1440], workout: ["분", 0, 1440],
};
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/u;

export function wearableSummary(userId, days = 14) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const rows = database.prepare("SELECT type, value, value2, start_at, end_at, device FROM wearable_samples WHERE user_id = ? AND end_at >= ? ORDER BY start_at").all(userId, since);
  const byDay = new Map();
  const day = (key) => byDay.get(key) ?? byDay.set(key, { date: key }).get(key);
  const add = (entry, key, value) => { entry[key] = (entry[key] ?? 0) + value; };
  const stats = new Map(); // `${date}|${type}` → values
  for (const row of rows) {
    const sleep = row.type.startsWith("sleep_") || row.type === "workout";
    const date = kstDay(sleep ? row.end_at : row.start_at);
    const entry = day(date);
    if (sleep || ["distance", "active_energy"].includes(row.type)) add(entry, row.type, row.value);
    else if (row.type === "blood_pressure") entry.blood_pressure = `${Math.round(row.value)}/${Math.round(row.value2 ?? 0)}`;
    else (stats.get(`${date}|${row.type}`) ?? stats.set(`${date}|${row.type}`, []).get(`${date}|${row.type}`)).push(row.value);
  }
  for (const [key, values] of stats) {
    const [date, type] = key.split("|");
    const avg = values.reduce((sum, value) => sum + value, 0) / values.length;
    const entry = day(date);
    entry[type] = Math.round(avg * 10) / 10;
    if (type === "heart_rate") { entry.heart_rate_min = Math.min(...values); entry.heart_rate_max = Math.max(...values); }
    if (type === "spo2") entry.spo2_min = Math.min(...values);
  }
  for (const entry of byDay.values()) for (const key of ["distance", "active_energy", "sleep_light", "sleep_deep", "sleep_rem", "sleep_awake", "workout"]) if (entry[key] != null) entry[key] = Math.round(entry[key]);
  const meta = database.prepare("SELECT MAX(created_at) AS last, COUNT(*) AS n FROM wearable_samples WHERE user_id = ?").get(userId);
  return {
    days: [...byDay.values()].sort((a, b) => b.date.localeCompare(a.date)),
    devices: database.prepare("SELECT DISTINCT device FROM wearable_samples WHERE user_id = ? AND device IS NOT NULL ORDER BY device").all(userId).map((row) => row.device),
    lastSyncAt: meta.last, samples: meta.n, units: Object.fromEntries(Object.entries(WEARABLE_TYPES).map(([key, [unit]]) => [key, unit])),
  };
}

/** AI 문맥용: 최근 7일 웨어러블 평균. */
export function wearableContext(userId) {
  const { days } = wearableSummary(userId, 7);
  if (!days.length) return null;
  const avg = (key) => { const values = days.map((entry) => entry[key]).filter((value) => value != null); return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null; };
  return [
    ["안정 시 심박", avg("resting_heart_rate"), "bpm"], ["평균 심박", avg("heart_rate"), "bpm"], ["심박변이도", avg("hrv"), "ms"], ["산소포화도", avg("spo2"), "%"],
    ["깊은 잠", avg("sleep_deep"), "분"], ["렘수면", avg("sleep_rem"), "분"], ["운동", avg("workout"), "분"], ["활동 칼로리", avg("active_energy"), "kcal"],
  ].filter(([, value]) => value != null).map(([label, value, unit]) => `${label} ${value}${unit}`).join(" / ");
}

export function createRecordsRouter() {
  const router = Router();
  router.use("/care", auth);

  // ----- 검진 기록 -----
  router.get("/care/checkup-items", (_request, response) => response.json({
    ok: true, items: CHECKUP_ITEMS.map(({ band, ...item }) => ({ ...item, judged: Boolean(band) })), kinds: KINDS, judgements: JUDGEMENTS,
    basis: "국민건강보험공단 일반건강검진 판정 기준(참고용, 진단 아님)",
  }));
  router.get("/care/checkups", (request, response) => {
    const rows = database.prepare("SELECT * FROM checkups WHERE user_id = ? ORDER BY exam_date DESC, created_at DESC").all(request.user.id);
    response.json({ ok: true, checkups: rows.map((row) => checkupOut(row, false)), provider: { nhis: Boolean(nhisProvider()) } });
  });
  router.get("/care/checkups/:id", (request, response) => {
    const row = database.prepare("SELECT * FROM checkups WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id);
    if (!row) return fail(response, 404, "not_found", "검진 기록을 찾을 수 없습니다");
    // 같은 항목의 이전 값(추이)
    const history = database.prepare(`SELECT c.exam_date, i.code, i.value_num, i.flag FROM checkup_items i JOIN checkups c ON c.id = i.checkup_id
      WHERE c.user_id = ? AND i.value_num IS NOT NULL ORDER BY c.exam_date`).all(request.user.id);
    const trends = {};
    for (const entry of history) (trends[entry.code] ??= []).push({ date: entry.exam_date, value: entry.value_num, flag: entry.flag ?? null });
    response.json({ ok: true, checkup: checkupOut(row), trends });
  });
  router.post("/care/checkups", limit("checkups", 30), (request, response) => {
    const problem = validateCheckup(request.body);
    if (problem) return invalid(response, problem);
    const result = saveCheckup(request.user.id, request.body, "manual");
    if (result.error) return invalid(response, result.error);
    response.status(201).json({ ok: true, checkup: result.checkup });
  });
  router.put("/care/checkups/:id", limit("checkups", 30), (request, response) => {
    const problem = validateCheckup(request.body);
    if (problem) return invalid(response, problem);
    const result = saveCheckup(request.user.id, request.body, "manual", request.params.id);
    if (result.notFound) return fail(response, 404, "not_found", "검진 기록을 찾을 수 없습니다");
    if (result.error) return invalid(response, result.error);
    response.json({ ok: true, checkup: result.checkup });
  });
  router.delete("/care/checkups/:id", (request, response) => {
    const row = database.prepare("SELECT id FROM checkups WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id);
    if (!row) return fail(response, 404, "not_found", "검진 기록을 찾을 수 없습니다");
    for (const file of database.prepare("SELECT id FROM checkup_files WHERE checkup_id = ?").all(row.id)) removeFile(request.user.id, file.id);
    database.prepare("DELETE FROM checkups WHERE id = ?").run(row.id);
    response.json({ ok: true });
  });
  // 공단에서 불러오기(간편인증 중계 · 마이헬스웨이 어댑터). 지금은 어댑터가 없으면 준비 중.
  router.post("/care/checkups/sync/nhis", limit("checkups-nhis", 5, 600_000), async (request, response, next) => {
    try {
      const provider = nhisProvider();
      if (!provider) return fail(response, 503, "service_unavailable", "건강보험공단 연동은 준비 중입니다. 지금은 결과지를 올리거나 직접 입력해 주세요.");
      const records = await provider.fetch(request.user.id);
      let added = 0;
      const saved = [];
      for (const record of records) {
        if (validateCheckup(record)) continue;
        const result = saveCheckup(request.user.id, record, "nhis");
        if (result.checkup) { saved.push(result.checkup); if (result.created) added += 1; }
      }
      response.json({ ok: true, provider: provider.name, received: records.length, added, checkups: saved });
    } catch (error) { next(error); }
  });

  // ----- 결과지 파일 -----
  const MIMES = { "application/pdf": [0x25, 0x50, 0x44, 0x46], "image/jpeg": [0xff, 0xd8, 0xff], "image/png": [0x89, 0x50, 0x4e, 0x47] };
  const MAX_FILE = 10 * 1024 * 1024;
  const MAX_TOTAL = 200 * 1024 * 1024;
  const fileOf = (userId, id) => join(filesDir(), userId, id);
  function removeFile(userId, id) {
    rmSync(fileOf(userId, id), { force: true });
    database.prepare("DELETE FROM checkup_files WHERE id = ? AND user_id = ?").run(id, userId);
  }
  router.get("/care/checkup-files", (request, response) => {
    response.json({ ok: true, files: database.prepare("SELECT * FROM checkup_files WHERE user_id = ? ORDER BY created_at DESC").all(request.user.id).map(fileOut) });
  });
  router.post("/care/checkup-files", limit("checkup-files", 20, 600_000),
    express.raw({ type: Object.keys(MIMES), limit: MAX_FILE }), (request, response) => {
      const mime = `${request.headers["content-type"] ?? ""}`.split(";")[0].trim();
      const body = request.body;
      if (!MIMES[mime] || !Buffer.isBuffer(body) || !body.length) return invalid(response, "PDF, JPG, PNG 파일만 올릴 수 있습니다(10MB 이하)");
      if (!MIMES[mime].every((byte, index) => body[index] === byte)) return invalid(response, "파일 내용이 형식과 다릅니다");
      const used = database.prepare("SELECT COALESCE(SUM(size), 0) AS total FROM checkup_files WHERE user_id = ?").get(request.user.id).total;
      if (used + body.length > MAX_TOTAL) return fail(response, 413, "quota_exceeded", "결과지 저장 공간(200MB)이 가득 찼습니다. 오래된 파일을 지워 주세요.");
      let filename = "결과지";
      try { filename = decodeURIComponent(`${request.headers["x-filename"] ?? ""}`) || filename; } catch { /* 이름이 깨지면 기본 이름 */ }
      filename = filename.replace(/[\\/\r\n\u0000]/gu, "_").slice(0, 120);
      const id = randomUUID();
      const path = fileOf(request.user.id, id);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, body, { mode: 0o600 });
      database.prepare("INSERT INTO checkup_files(id, user_id, checkup_id, filename, mime, size, sha256, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)")
        .run(id, request.user.id, filename, mime, body.length, createHash("sha256").update(body).digest("hex"), nowIso());
      response.status(201).json({ ok: true, file: fileOut(database.prepare("SELECT * FROM checkup_files WHERE id = ?").get(id)) });
    });
  router.get("/care/checkup-files/:id", (request, response) => {
    const row = database.prepare("SELECT * FROM checkup_files WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id);
    if (!row) return fail(response, 404, "not_found", "파일을 찾을 수 없습니다");
    let body;
    try { body = readFileSync(fileOf(request.user.id, row.id)); } catch { return fail(response, 404, "not_found", "파일이 저장소에 없습니다"); }
    response.setHeader("Content-Type", row.mime);
    response.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.send(body);
  });
  router.delete("/care/checkup-files/:id", (request, response) => {
    if (!database.prepare("SELECT 1 FROM checkup_files WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id)) return fail(response, 404, "not_found", "파일을 찾을 수 없습니다");
    removeFile(request.user.id, request.params.id);
    response.json({ ok: true });
  });

  // ----- 웨어러블 -----
  router.post("/care/wearable/sync", limit("wearable", 30), (request, response) => {
    const { source, samples } = request.body ?? {};
    if (!["health_connect", "healthkit"].includes(source)) return invalid(response, "source는 health_connect 또는 healthkit입니다");
    if (!Array.isArray(samples) || samples.length > 2000) return invalid(response, "samples는 2000개 이하 목록입니다");
    const insert = database.prepare(`INSERT OR IGNORE INTO wearable_samples(user_id, source, type, value, value2, unit, start_at, end_at, device, uid, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const now = nowIso();
    const oldest = new Date(Date.now() - 400 * 86_400_000).toISOString();
    let added = 0;
    let skipped = 0;
    database.transaction(() => {
      for (const sample of samples) {
        const spec = WEARABLE_TYPES[sample?.type];
        const ok = spec && typeof sample.value === "number" && sample.value >= spec[1] && sample.value <= spec[2]
          && (sample.value2 == null || (typeof sample.value2 === "number" && sample.value2 >= 20 && sample.value2 <= 200))
          && ISO.test(sample.start ?? "") && ISO.test(sample.end ?? "") && sample.start <= sample.end && sample.end >= oldest && new Date(sample.start).getTime() <= Date.now() + 3_600_000
          && typeof sample.uid === "string" && sample.uid.length > 0 && sample.uid.length <= 200;
        if (!ok) { skipped += 1; continue; }
        const start = new Date(sample.start).toISOString();
        const end = new Date(sample.end).toISOString();
        added += insert.run(request.user.id, source, sample.type, sample.value, sample.value2 ?? null, spec[0], start, end, text(sample.device, 80), sample.uid, now).changes;
      }
    })();
    // 안심 케어: 최근 2시간 안의 기기 수치 중 종류별 최신 값으로 위험 신호를 본다.
    const recent = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const latest = new Map();
    for (const sample of samples) {
      if (typeof sample?.end !== "string" || !ISO.test(sample.end) || new Date(sample.end).toISOString() < recent || typeof sample.value !== "number") continue;
      const previous = latest.get(sample.type);
      if (!previous || previous.end < sample.end) latest.set(sample.type, sample);
    }
    const map = { heart_rate: "pulse", spo2: "spo2", blood_glucose: "glucose", body_temperature: "temp" };
    const readings = [];
    for (const [type, sample] of latest) {
      if (map[type]) readings.push({ type: map[type], value: sample.value });
      else if (type === "blood_pressure" && typeof sample.value2 === "number") readings.push({ type: "bp", systolic: sample.value, diastolic: sample.value2 });
    }
    checkHealthSignals(request.user.id, readings, `device:${source}`);
    response.json({ ok: true, received: samples.length, added, skipped });
  });
  router.get("/care/wearable", (request, response) => {
    const days = Math.min(Math.max(Number.parseInt(request.query.days, 10) || 14, 1), 90);
    response.json({ ok: true, ...wearableSummary(request.user.id, days) });
  });
  router.delete("/care/wearable", (request, response) => {
    const result = database.prepare("DELETE FROM wearable_samples WHERE user_id = ?").run(request.user.id);
    response.json({ ok: true, removed: result.changes });
  });
  return router;
}
