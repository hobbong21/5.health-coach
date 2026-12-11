// 번호 붙은 DB 마이그레이션(2026-12-11 도입).
//
// - database.mjs의 CREATE TABLE IF NOT EXISTS 묶음은 '기준 스키마(1번)'로 그대로 둔다.
//   그 뒤의 표 · 열 변경은 반드시 아래 MIGRATIONS 끝에 새 번호로 더한다(이미 나간 번호는 고치지 않는다).
// - 적용 기록은 schema_migrations 표에 남는다. 한 번호는 한 트랜잭션으로 적용되고, 실패하면 그 번호만 되돌려진다.
// - 이미 쓰던 DB에 적용할 마이그레이션이 있으면 먼저 backups/ 에 사본을 만든다(VACUUM INTO).
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const hasColumn = (db, table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some(({ name }) => name === column);

export const MIGRATIONS = [
  {
    id: 1,
    name: "기준 스키마(2026-12-11 시점, database.mjs의 CREATE 묶음)",
    up: () => {},
  },
  {
    id: 2,
    name: "회원 탈퇴 · 법정 보존 기록 · 운영 작업 기록",
    up: (db) => {
      if (!hasColumn(db, "users", "deleted_at")) db.exec("ALTER TABLE users ADD COLUMN deleted_at TEXT");
      db.exec(`
        -- 탈퇴 후에도 법령에 따라 보존하는 기록(결제 5년 등). 사용자 표와 연결하지 않는다.
        CREATE TABLE IF NOT EXISTS retained_records (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK (kind IN ('payment')),
          ref TEXT NOT NULL,
          data TEXT NOT NULL,
          basis TEXT NOT NULL,
          retained_at TEXT NOT NULL,
          retain_until TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS retained_records_until_idx ON retained_records(retain_until);

        -- 탈퇴 처리 기록(개인 식별 정보 없이 건수만)
        CREATE TABLE IF NOT EXISTS account_deletions (
          id TEXT PRIMARY KEY,
          deleted_at TEXT NOT NULL,
          rows_removed INTEGER NOT NULL,
          files_removed INTEGER NOT NULL,
          retained INTEGER NOT NULL
        );

        -- 백업 · 보존 기한 정리 같은 운영 작업 기록
        CREATE TABLE IF NOT EXISTS maintenance_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job TEXT NOT NULL,
          ran_at TEXT NOT NULL,
          ok INTEGER NOT NULL,
          detail TEXT
        );
        CREATE INDEX IF NOT EXISTS maintenance_log_job_idx ON maintenance_log(job, ran_at);
      `);
    },
  },
  {
    id: 3,
    name: "유전체 결과 저장(보고서 · 변이 · 원본 파일 · 가족 공유)",
    up: (db) => db.exec(`
      -- 검사 보고서 1건(검사 기관이 준 결과를 사용자가 옮겨 적거나 파일로 올린다). 해석 · 위험 수치는 만들지 않는다.
      CREATE TABLE IF NOT EXISTS genome_reports (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        test_name TEXT,
        tested_at TEXT,
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS genome_reports_user_idx ON genome_reports(user_id, tested_at);

      -- 보고서에 적힌 항목(유전자 · rsID · 유전형 · 보고서 문구 그대로)
      CREATE TABLE IF NOT EXISTS genome_variants (
        id TEXT PRIMARY KEY,
        report_id TEXT NOT NULL REFERENCES genome_reports(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        category TEXT NOT NULL CHECK (category IN ('pgx', 'carrier', 'disease', 'trait', 'ancestry', 'other')),
        gene TEXT,
        rsid TEXT,
        genotype TEXT,
        finding TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS genome_variants_report_idx ON genome_variants(report_id);
      CREATE INDEX IF NOT EXISTS genome_variants_user_idx ON genome_variants(user_id, category);

      -- 원본 파일(23andMe · Ancestry 원시 데이터 txt/zip, 결과지 PDF). 내용은 해석하지 않고 보관만 한다.
      CREATE TABLE IF NOT EXISTS genome_files (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        report_id TEXT REFERENCES genome_reports(id) ON DELETE SET NULL,
        provider TEXT NOT NULL,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        snp_rows INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS genome_files_user_idx ON genome_files(user_id, created_at);

      -- 가족 공유(건강정보 공유와 따로 받는다). scope: summary = 보고서 목록 · 항목, files = 원본 파일까지
      CREATE TABLE IF NOT EXISTS genome_shares (
        owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        viewer_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        scope TEXT NOT NULL DEFAULT 'summary' CHECK (scope IN ('summary', 'files')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (owner_user_id, viewer_user_id)
      );
      CREATE INDEX IF NOT EXISTS genome_shares_viewer_idx ON genome_shares(viewer_user_id);
    `),
  },
];

export function backupDir(databasePath) {
  return process.env.GPASS_BACKUP_DIR ?? join(dirname(databasePath), "backups");
}

// 지금 DB의 일관된 사본을 만든다(쓰기 중에도 안전). 만든 파일 경로를 돌려준다.
export function snapshot(db, databasePath, label) {
  const dir = backupDir(databasePath);
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = join(dir, `gpass-${label}-${stamp}.sqlite`);
  db.prepare("VACUUM INTO ?").run(file);
  return file;
}

export function runMigrations(db, { databasePath, existing }) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  const applied = new Set(db.prepare("SELECT id FROM schema_migrations").all().map(({ id }) => id));
  const pending = MIGRATIONS.filter(({ id }) => !applied.has(id));
  if (!pending.length) return { applied: [], backup: null };
  // 기준 스키마(1번)만 남은 경우는 표 변경이 없으므로 사본을 만들지 않는다.
  const changesSchema = pending.some(({ id }) => id !== 1);
  const backup = existing && changesSchema && process.env.GPASS_BACKUP !== "off"
    ? snapshot(db, databasePath, `before-migration-${pending[0].id}`) : null;
  const record = db.prepare("INSERT INTO schema_migrations(id, name, applied_at) VALUES (?, ?, ?)");
  for (const migration of pending) {
    db.transaction(() => {
      migration.up(db);
      record.run(migration.id, migration.name, new Date().toISOString());
    })();
  }
  return { applied: pending.map(({ id }) => id), backup };
}

export const schemaVersion = (db) => db.prepare("SELECT COALESCE(MAX(id), 0) AS v FROM schema_migrations").get().v;
