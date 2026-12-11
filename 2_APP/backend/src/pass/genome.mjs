// 유전체 결과 저장 · 열람 · 가족 공유 (/api/care/genome, 2026-12-11)
//
// 원칙: 저장과 열람만 한다. 위험도 계산 · 해석 · 질병 예측은 하지 않는다(생명윤리법 DTC 제한, 기획서 11장 결정).
// - 보고서: 검사 기관 · 검사명 · 검사일 + 보고서에 적힌 항목(유전자 · rsID · 유전형 · 문구 그대로)
// - 원본 파일: 23andMe · Ancestry 원시 데이터(txt · zip), 결과지(PDF · 사진). 내용은 읽지 않고 보관만 한다(txt는 줄 수만 센다).
// - 가족 공유: 건강정보 공유와 따로 켠다. 수락된 가족에게만, 범위는 summary(보고서 · 항목) 또는 files(원본 파일까지).
// - AI 상담 문맥에는 넣지 않는다.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import express, { Router } from "express";
import { auth, fail, invalid, nowIso, rateLimit } from "../auth/core.mjs";
import { database } from "../db/database.mjs";
import { filesDir } from "./records.mjs";

export const GENOME_CATEGORIES = {
  pgx: "약물 반응(약물유전체)", carrier: "보인자", disease: "질병 관련", trait: "체질 · 특성", ancestry: "조상 · 혈통", other: "기타",
};
export const GENOME_PROVIDERS = ["23andMe", "AncestryDNA", "국내 소비자 직접 검사(DTC)", "의료기관 검사", "연구 참여 결과", "기타"];

const MIMES = {
  "text/plain": null,
  "application/zip": [0x50, 0x4b, 0x03, 0x04],
  "application/pdf": [0x25, 0x50, 0x44, 0x46],
  "image/jpeg": [0xff, 0xd8, 0xff],
  "image/png": [0x89, 0x50, 0x4e, 0x47],
};
const MAX_FILE = 50 * 1024 * 1024;
const MAX_TOTAL = 300 * 1024 * 1024;
const MAX_VARIANTS = 200;
const fileOf = (userId, id) => join(filesDir(), userId, `genome-${id}`);
const clean = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

const isFamily = database.prepare(`SELECT 1 FROM relations WHERE kind = 'family' AND status = 'confirmed'
  AND ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?)) LIMIT 1`);
const family = (a, b) => Boolean(isFamily.get(a, b, b, a));
const sensitiveAgreed = (userId) => Boolean(database.prepare("SELECT 1 FROM user_consents WHERE user_id = ? AND kind = 'sensitive' AND agreed = 1").get(userId));

function validateReport(body) {
  const provider = clean(body?.provider, 60);
  if (!provider) return { error: "검사 기관(제공처)을 적어 주세요" };
  const testedAt = body?.testedAt ? clean(body.testedAt, 10) : null;
  if (testedAt && (!DATE.test(testedAt) || testedAt > new Date().toISOString().slice(0, 10))) return { error: "검사일은 오늘까지의 YYYY-MM-DD입니다" };
  const variants = body?.variants ?? [];
  if (!Array.isArray(variants) || variants.length > MAX_VARIANTS) return { error: `항목은 ${MAX_VARIANTS}개까지입니다` };
  const out = [];
  for (const item of variants) {
    const category = item?.category;
    if (!(category in GENOME_CATEGORIES)) return { error: "항목 분류가 올바르지 않습니다" };
    const finding = clean(item?.finding, 500);
    if (!finding) return { error: "각 항목에 보고서 문구(결과)를 적어 주세요" };
    const rsid = clean(item?.rsid, 20) || null;
    if (rsid && !/^(rs|i)\d{1,12}$/u.test(rsid)) return { error: `rsID 형식이 아닙니다: ${rsid}` };
    const genotype = clean(item?.genotype, 20) || null;
    if (genotype && !/^[ACGTDI\-/*0-9a-z.]+$/iu.test(genotype)) return { error: `유전형 형식이 아닙니다: ${genotype}` };
    out.push({ category, gene: clean(item?.gene, 30) || null, rsid, genotype, finding });
  }
  return { report: { provider, testName: clean(body?.testName, 120) || null, testedAt, note: clean(body?.note, 1000) || null }, variants: out };
}

const variantOut = (row) => ({ id: row.id, category: row.category, categoryLabel: GENOME_CATEGORIES[row.category], gene: row.gene, rsid: row.rsid, genotype: row.genotype, finding: row.finding });
const fileOut = (row) => ({ id: row.id, reportId: row.report_id, provider: row.provider, filename: row.filename, mime: row.mime, size: row.size, snpRows: row.snp_rows, createdAt: row.created_at });
function reportsOf(userId) {
  const reports = database.prepare("SELECT * FROM genome_reports WHERE user_id = ? ORDER BY COALESCE(tested_at, created_at) DESC").all(userId);
  const variants = database.prepare("SELECT * FROM genome_variants WHERE user_id = ? ORDER BY category, gene, created_at").all(userId);
  return reports.map((row) => ({
    id: row.id, provider: row.provider, testName: row.test_name, testedAt: row.tested_at, note: row.note, createdAt: row.created_at, updatedAt: row.updated_at,
    variants: variants.filter((variant) => variant.report_id === row.id).map(variantOut),
  }));
}
const filesOf = (userId) => database.prepare("SELECT * FROM genome_files WHERE user_id = ? ORDER BY created_at DESC").all(userId).map(fileOut);

// 23andMe · Ancestry 원시 데이터 txt: 주석(#)과 머리글을 뺀 SNP 줄 수만 센다. 형식이 아니면 null.
function countSnpRows(buffer) {
  const text = buffer.toString("utf8");
  let rows = 0;
  for (const line of text.split(/\r?\n/u)) {
    if (!line || line.startsWith("#") || /^rsid\b/iu.test(line)) continue;
    if (/^(rs|i)\d+\s/u.test(line)) rows += 1;
    else return null;
  }
  return rows || null;
}

export function genomeSummary(userId) {
  const reports = database.prepare("SELECT COUNT(*) AS n FROM genome_reports WHERE user_id = ?").get(userId).n;
  const variants = database.prepare("SELECT COUNT(*) AS n FROM genome_variants WHERE user_id = ?").get(userId).n;
  const files = database.prepare("SELECT COUNT(*) AS n FROM genome_files WHERE user_id = ?").get(userId).n;
  return { reports, variants, files };
}

export function createGenomeRouter() {
  const router = Router();
  const limit = (name, max, windowMs = 60_000) => rateLimit({ max, windowMs, key: (request) => `${name}:${request.user?.id ?? request.ip}` });
  router.use("/care/genome", auth);

  router.get("/care/genome", (request, response) => {
    const userId = request.user.id;
    const shares = database.prepare(`SELECT s.viewer_user_id, s.scope, s.created_at, u.display_name FROM genome_shares s JOIN users u ON u.id = s.viewer_user_id
      WHERE s.owner_user_id = ? ORDER BY u.display_name`).all(userId).filter((row) => family(userId, row.viewer_user_id));
    response.json({
      ok: true, categories: GENOME_CATEGORIES, providers: GENOME_PROVIDERS,
      reports: reportsOf(userId), files: filesOf(userId),
      shares: shares.map((row) => ({ userId: row.viewer_user_id, name: row.display_name, scope: row.scope, since: row.created_at })),
      quota: { used: database.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM genome_files WHERE user_id = ?").get(userId).n, max: MAX_TOTAL },
      notice: "검사 기관이 준 결과를 그대로 보관합니다. 앱은 해석하거나 위험도를 계산하지 않습니다. 결과의 의미는 의료진 · 유전 상담 전문가와 확인하세요.",
    });
  });

  // ----- 보고서 -----
  const writeGuard = (request, response, next) => (sensitiveAgreed(request.user.id) ? next()
    : fail(response, 403, "consent_required", "민감정보(건강 · 유전정보) 처리 동의가 필요합니다"));
  const insertVariant = database.prepare(`INSERT INTO genome_variants(id, report_id, user_id, category, gene, rsid, genotype, finding, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  router.post("/care/genome/reports", limit("genome-report", 30), writeGuard, (request, response) => {
    const { error, report, variants } = validateReport(request.body);
    if (error) return invalid(response, error);
    const id = randomUUID();
    const now = nowIso();
    database.transaction(() => {
      database.prepare("INSERT INTO genome_reports(id, user_id, provider, test_name, tested_at, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, request.user.id, report.provider, report.testName, report.testedAt, report.note, now, now);
      for (const variant of variants) insertVariant.run(randomUUID(), id, request.user.id, variant.category, variant.gene, variant.rsid, variant.genotype, variant.finding, now);
    })();
    response.status(201).json({ ok: true, report: reportsOf(request.user.id).find((item) => item.id === id) });
  });
  router.put("/care/genome/reports/:id", limit("genome-report", 30), writeGuard, (request, response) => {
    const existing = database.prepare("SELECT id FROM genome_reports WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id);
    if (!existing) return fail(response, 404, "not_found", "보고서가 없습니다");
    const { error, report, variants } = validateReport(request.body);
    if (error) return invalid(response, error);
    const now = nowIso();
    database.transaction(() => {
      database.prepare("UPDATE genome_reports SET provider = ?, test_name = ?, tested_at = ?, note = ?, updated_at = ? WHERE id = ?")
        .run(report.provider, report.testName, report.testedAt, report.note, now, existing.id);
      database.prepare("DELETE FROM genome_variants WHERE report_id = ?").run(existing.id);
      for (const variant of variants) insertVariant.run(randomUUID(), existing.id, request.user.id, variant.category, variant.gene, variant.rsid, variant.genotype, variant.finding, now);
    })();
    response.json({ ok: true, report: reportsOf(request.user.id).find((item) => item.id === existing.id) });
  });
  router.delete("/care/genome/reports/:id", (request, response) => {
    const removed = database.prepare("DELETE FROM genome_reports WHERE id = ? AND user_id = ?").run(request.params.id, request.user.id).changes;
    if (!removed) return fail(response, 404, "not_found", "보고서가 없습니다");
    response.json({ ok: true });
  });

  // ----- 원본 파일 -----
  router.post("/care/genome/files", limit("genome-file", 10, 600_000), writeGuard,
    express.raw({ type: Object.keys(MIMES), limit: MAX_FILE }), (request, response) => {
      const mime = `${request.headers["content-type"] ?? ""}`.split(";")[0].trim();
      const body = request.body;
      if (!(mime in MIMES) || !Buffer.isBuffer(body) || !body.length) return invalid(response, "txt · zip · PDF · JPG · PNG 파일만 올릴 수 있습니다(50MB 이하)");
      if (MIMES[mime] && !MIMES[mime].every((byte, index) => body[index] === byte)) return invalid(response, "파일 내용이 형식과 다릅니다");
      const snpRows = mime === "text/plain" ? countSnpRows(body) : null;
      if (mime === "text/plain" && snpRows === null) return invalid(response, "23andMe · Ancestry 원시 데이터 형식(rsID 줄)이 아닌 텍스트 파일입니다");
      const used = database.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM genome_files WHERE user_id = ?").get(request.user.id).n;
      if (used + body.length > MAX_TOTAL) return fail(response, 413, "quota_exceeded", "유전체 저장 공간(300MB)이 가득 찼습니다");
      let filename = "유전체 파일";
      let provider = "기타";
      try {
        filename = decodeURIComponent(`${request.headers["x-filename"] ?? ""}`) || filename;
        provider = decodeURIComponent(`${request.headers["x-provider"] ?? ""}`) || provider;
      } catch { /* 깨진 이름은 기본값 */ }
      filename = filename.replace(/[\\/\r\n\u0000]/gu, "_").slice(0, 120);
      provider = provider.replace(/[\r\n\u0000]/gu, " ").trim().slice(0, 60) || "기타";
      let reportId = `${request.headers["x-report-id"] ?? ""}` || null;
      if (reportId && !database.prepare("SELECT 1 FROM genome_reports WHERE id = ? AND user_id = ?").get(reportId, request.user.id)) reportId = null;
      const id = randomUUID();
      const path = fileOf(request.user.id, id);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, body, { mode: 0o600 });
      database.prepare(`INSERT INTO genome_files(id, user_id, report_id, provider, filename, mime, size, sha256, snp_rows, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, request.user.id, reportId, provider, filename, mime, body.length, createHash("sha256").update(body).digest("hex"), snpRows, nowIso());
      response.status(201).json({ ok: true, file: fileOut(database.prepare("SELECT * FROM genome_files WHERE id = ?").get(id)) });
    });
  // 내 파일, 또는 files 범위로 공유받은 가족의 파일
  router.get("/care/genome/files/:id", (request, response) => {
    const row = database.prepare("SELECT * FROM genome_files WHERE id = ?").get(request.params.id);
    const mine = row?.user_id === request.user.id;
    const shared = row && !mine && family(request.user.id, row.user_id) && database.prepare(
      "SELECT 1 FROM genome_shares WHERE owner_user_id = ? AND viewer_user_id = ? AND scope = 'files'").get(row.user_id, request.user.id);
    if (!row || !(mine || shared)) return fail(response, 404, "not_found", "파일이 없습니다");
    let data;
    try { data = readFileSync(fileOf(row.user_id, row.id)); } catch { return fail(response, 404, "not_found", "파일이 없습니다"); }
    response.set({ "Content-Type": row.mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(row.filename)}` });
    response.send(data);
  });
  router.delete("/care/genome/files/:id", (request, response) => {
    const row = database.prepare("SELECT id FROM genome_files WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id);
    if (!row) return fail(response, 404, "not_found", "파일이 없습니다");
    rmSync(fileOf(request.user.id, row.id), { force: true });
    database.prepare("DELETE FROM genome_files WHERE id = ?").run(row.id);
    response.json({ ok: true });
  });

  // ----- 가족 공유 -----
  router.put("/care/genome/shares/:userId", limit("genome-share", 60), writeGuard, (request, response) => {
    const viewer = request.params.userId;
    const scope = request.body?.scope;
    if (scope === null || scope === "none") {
      database.prepare("DELETE FROM genome_shares WHERE owner_user_id = ? AND viewer_user_id = ?").run(request.user.id, viewer);
      return response.json({ ok: true, scope: null });
    }
    if (!["summary", "files"].includes(scope)) return invalid(response, "scope는 summary · files · none 중 하나입니다");
    if (viewer === request.user.id) return invalid(response, "나에게는 공유할 수 없습니다");
    if (!family(request.user.id, viewer)) return fail(response, 403, "forbidden", "수락된 가족에게만 공유할 수 있습니다");
    database.prepare(`INSERT INTO genome_shares(owner_user_id, viewer_user_id, scope, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(owner_user_id, viewer_user_id) DO UPDATE SET scope = excluded.scope`).run(request.user.id, viewer, scope, nowIso());
    response.json({ ok: true, scope });
  });
  // 나에게 공유한 가족의 유전체 기록(관계가 끊긴 사람은 빼고)
  router.get("/care/genome/family", (request, response) => {
    const rows = database.prepare(`SELECT s.owner_user_id, s.scope, s.created_at, u.display_name FROM genome_shares s JOIN users u ON u.id = s.owner_user_id
      WHERE s.viewer_user_id = ? AND u.status = 'active' ORDER BY u.display_name`).all(request.user.id).filter((row) => family(request.user.id, row.owner_user_id));
    response.json({
      ok: true,
      members: rows.map((row) => ({
        user: { id: row.owner_user_id, name: row.display_name }, scope: row.scope, sharedAt: row.created_at,
        reports: reportsOf(row.owner_user_id).map(({ note, ...report }) => report),
        files: row.scope === "files" ? filesOf(row.owner_user_id) : [],
      })),
    });
  });
  return router;
}
