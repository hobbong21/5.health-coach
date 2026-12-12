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
  {
    id: 4,
    name: "안심 케어 확장(알림 뒤 조치 · 형제자매 함께 지키기 · 안부 체크 · 오늘의 가족 요약 · 연장 안내 · 체험)",
    up: (db) => {
      // 알림 뒤 조치: 같은 사건(event_id)을 받은 보호자 중 한 명이 '확인했어요'를 누르면 모두에게 표시. 다른 보호자에게 넘기기.
      if (!hasColumn(db, "monitor_alerts", "event_id")) db.exec("ALTER TABLE monitor_alerts ADD COLUMN event_id TEXT");
      if (!hasColumn(db, "monitor_alerts", "ack_by")) db.exec("ALTER TABLE monitor_alerts ADD COLUMN ack_by TEXT");
      if (!hasColumn(db, "monitor_alerts", "ack_at")) db.exec("ALTER TABLE monitor_alerts ADD COLUMN ack_at TEXT");
      if (!hasColumn(db, "monitor_alerts", "handoff_from")) db.exec("ALTER TABLE monitor_alerts ADD COLUMN handoff_from TEXT");
      db.exec("CREATE INDEX IF NOT EXISTS monitor_alerts_event_idx ON monitor_alerts(event_id)");
      // 안부 체크: 보호자가 시각을 정하고, 대상자가 켜고 끈다(share_checkin).
      if (!hasColumn(db, "monitor_links", "share_checkin")) db.exec("ALTER TABLE monitor_links ADD COLUMN share_checkin INTEGER NOT NULL DEFAULT 1");
      if (!hasColumn(db, "monitor_links", "checkin_times")) db.exec("ALTER TABLE monitor_links ADD COLUMN checkin_times TEXT");
      if (!hasColumn(db, "monitor_links", "checkin_timeout_min")) db.exec("ALTER TABLE monitor_links ADD COLUMN checkin_timeout_min INTEGER NOT NULL DEFAULT 60");
      // 구독: 연장 안내(정기결제 빌링키 연동 전까지는 안내만) · 무료 체험 사용 기록
      if (!hasColumn(db, "subscriptions", "auto_renew")) db.exec("ALTER TABLE subscriptions ADD COLUMN auto_renew INTEGER NOT NULL DEFAULT 1");
      if (!hasColumn(db, "subscriptions", "renew_notice_for")) db.exec("ALTER TABLE subscriptions ADD COLUMN renew_notice_for TEXT");
      if (!hasColumn(db, "subscriptions", "trial_used_at")) db.exec("ALTER TABLE subscriptions ADD COLUMN trial_used_at TEXT");
      db.exec(`
        -- 형제자매 함께 지키기: 구독자(owner)가 가족을 공동 보호자로 초대. 공동 보호자는 구독 혜택을 함께 쓰고, 돌아가며 연장 결제할 수 있다.
        CREATE TABLE IF NOT EXISTS subscription_members (
          owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK (status IN ('pending', 'active')),
          created_at TEXT NOT NULL,
          responded_at TEXT,
          PRIMARY KEY (owner_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS subscription_members_user_idx ON subscription_members(user_id, status);

        -- 안부 체크 1회(대상자 · 날짜 · 시각마다 1건). answer: ok = 괜찮아요, help = 도움이 필요해요. 답이 없으면 missed_at.
        CREATE TABLE IF NOT EXISTS monitor_checkins (
          id TEXT PRIMARY KEY,
          member_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          date TEXT NOT NULL,
          slot TEXT NOT NULL,
          channel TEXT NOT NULL DEFAULT 'app',
          created_at TEXT NOT NULL,
          answered_at TEXT,
          answer TEXT CHECK (answer IN ('ok', 'help')),
          missed_at TEXT,
          UNIQUE (member_id, date, slot)
        );
        CREATE INDEX IF NOT EXISTS monitor_checkins_open_idx ON monitor_checkins(answered_at, missed_at);

        -- 보호자 설정: 매일 '오늘의 가족' 요약 시각
        CREATE TABLE IF NOT EXISTS guardian_settings (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          digest_enabled INTEGER NOT NULL DEFAULT 1,
          digest_time TEXT NOT NULL DEFAULT '20:00',
          last_digest_date TEXT
        );
        -- 보낸 요약(하루 1건)
        CREATE TABLE IF NOT EXISTS guardian_digests (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          date TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE (user_id, date)
        );
      `);
    },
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
