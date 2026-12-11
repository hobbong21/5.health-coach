import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { runMigrations } from "./migrations.mjs";

// Default: backend/data/gpass.sqlite, independent of the working directory.
export const databasePath = resolve(process.env.GPASS_DB_PATH ?? fileURLToPath(new URL("../../data/gpass.sqlite", import.meta.url)));
await mkdir(dirname(databasePath), { recursive: true });

export const database = new Database(databasePath);
database.pragma("journal_mode = WAL");
database.pragma("foreign_keys = ON");
database.pragma("busy_timeout = 5000");
// 이미 쓰던 DB인지(마이그레이션 전 사본을 만들지 정할 때 쓴다)
const existingDatabase = Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get());

database.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);

  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('direct', 'group', 'self')),
    title TEXT,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS conversation_members (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at TEXT NOT NULL,
    last_read_message_id TEXT,
    PRIMARY KEY (conversation_id, user_id)
  );

  CREATE INDEX IF NOT EXISTS conversation_members_user_idx
    ON conversation_members(user_id, joined_at);

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id),
    body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS messages_conversation_idx
    ON messages(conversation_id, created_at, id);
`);

// Connect-pass account fields, added in place so existing 헬스케어커넥트 accounts keep working.
// Accounts created before phone sign-up have phone = NULL.
const userColumns = new Set(database.prepare("PRAGMA table_info(users)").all().map(({ name }) => name));
for (const [column, definition] of [
  ["phone", "TEXT"],
  ["phone_verified", "INTEGER NOT NULL DEFAULT 0"],
  ["avatar", "TEXT"],
  ["status", "TEXT NOT NULL DEFAULT 'active'"],
  ["password_failed_tries", "INTEGER NOT NULL DEFAULT 0"],
  ["password_locked_until", "TEXT"],
  ["last_login_at", "TEXT"],
  // g-pass.site(Connect-pass 운영본)와 같은 사용자 필드
  ["gender", "TEXT"],
  ["birth", "TEXT"],
  ["provider", "TEXT NOT NULL DEFAULT 'local'"],
  ["provider_id", "TEXT"],
  ["kakao_access_token", "TEXT"],
  ["kakao_refresh_token", "TEXT"],
  ["kakao_token_expires_at", "TEXT"],
  ["updated_at", "TEXT"],
]) {
  if (!userColumns.has(column)) database.exec(`ALTER TABLE users ADD COLUMN ${column} ${definition}`);
}
const messageColumns = new Set(database.prepare("PRAGMA table_info(messages)").all().map(({ name }) => name));
if (!messageColumns.has("deleted_at")) database.exec("ALTER TABLE messages ADD COLUMN deleted_at TEXT");

database.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS users_phone_idx ON users(phone) WHERE phone IS NOT NULL;

  CREATE TABLE IF NOT EXISTS auth_codes (
    id TEXT PRIMARY KEY,
    channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
    target TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    purpose TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    expires_at TEXT NOT NULL,
    consumed_at TEXT,
    created_at TEXT NOT NULL,
    ip_address TEXT
  );
  CREATE INDEX IF NOT EXISTS auth_codes_target_idx ON auth_codes(target, purpose, created_at);

  CREATE TABLE IF NOT EXISTS refresh_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    device_id TEXT,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    last_used_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS refresh_tokens_user_idx ON refresh_tokens(user_id, revoked_at);

  CREATE TABLE IF NOT EXISTS device_pins (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    pin_hash TEXT NOT NULL,
    failed_tries INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, device_id)
  );
  CREATE INDEX IF NOT EXISTS device_pins_device_idx ON device_pins(device_id);

  CREATE TABLE IF NOT EXISTS contact_links (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    hashed_phone TEXT NOT NULL,
    display_name TEXT,
    invited_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (owner_user_id, hashed_phone)
  );
  CREATE INDEX IF NOT EXISTS contact_links_target_idx ON contact_links(target_user_id);

  CREATE TABLE IF NOT EXISTS relations (
    id TEXT PRIMARY KEY,
    from_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('family', 'friend', 'class', 'work', 'other')),
    subtype TEXT,
    meta TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected', 'revoked')),
    birth_order INTEGER,
    created_at TEXT NOT NULL,
    confirmed_at TEXT,
    UNIQUE (from_user_id, to_user_id, kind)
  );
  CREATE INDEX IF NOT EXISTS relations_to_idx ON relations(to_user_id, kind, status);
  CREATE INDEX IF NOT EXISTS relations_from_idx ON relations(from_user_id, kind, status);

  CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY,
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    image_url TEXT,
    audience TEXT NOT NULL DEFAULT 'friends' CHECK (audience IN ('friends', 'extended', 'public')),
    like_count INTEGER NOT NULL DEFAULT 0,
    comment_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS posts_author_idx ON posts(author_id, created_at);

  CREATE TABLE IF NOT EXISTS post_likes (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (post_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS post_comments (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS post_comments_post_idx ON post_comments(post_id, created_at);

  CREATE TABLE IF NOT EXISTS user_graphs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('family', 'group', 'class', 'company')),
    data TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, kind)
  );

  -- Stores for features that were browser-only in Connect-pass.
  CREATE TABLE IF NOT EXISTS certificates (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('family', 'club', 'class', 'company')),
    title TEXT NOT NULL,
    custom_title TEXT,
    custom_image TEXT,
    members TEXT NOT NULL,
    issued_at TEXT NOT NULL,
    did TEXT,
    vc_jwt TEXT
  );
  CREATE INDEX IF NOT EXISTS certificates_user_idx ON certificates(user_id, kind, issued_at);

  CREATE TABLE IF NOT EXISTS self_ids (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS point_ledger (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    label TEXT NOT NULL,
    points INTEGER NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (user_id, key)
  );

  CREATE TABLE IF NOT EXISTS point_spent (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL CHECK (amount > 0),
    reason TEXT NOT NULL,
    at TEXT NOT NULL
  );

  -- 보이스피싱 방지(safety_settings·safety_reports·blocked_numbers)는 2026-10-19에 기능을 삭제해 새 DB에는 만들지 않는다.
  -- 이미 있는 DB의 표와 데이터는 지우지 않는다(덧붙이기만 하는 이전 원칙).

  CREATE TABLE IF NOT EXISTS support_tickets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'received',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS support_tickets_user_idx ON support_tickets(user_id, created_at);
`);

// 관계 분류 확장(직장 work · 기타 other): SQLite는 CHECK 제약을 바꿀 수 없어 표를 다시 만들되 데이터는 그대로 옮긴다.
const relationsSql = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'relations'").get()?.sql ?? "";
if (!relationsSql.includes("'work'")) {
  database.transaction(() => {
    database.exec(`
      CREATE TABLE relations_next (
        id TEXT PRIMARY KEY,
        from_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        to_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('family', 'friend', 'class', 'work', 'other')),
        subtype TEXT,
        meta TEXT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected', 'revoked')),
        birth_order INTEGER,
        created_at TEXT NOT NULL,
        confirmed_at TEXT,
        UNIQUE (from_user_id, to_user_id, kind)
      );
      INSERT INTO relations_next SELECT id, from_user_id, to_user_id, kind, subtype, meta, status, birth_order, created_at, confirmed_at FROM relations;
      DROP TABLE relations;
      ALTER TABLE relations_next RENAME TO relations;
      CREATE INDEX IF NOT EXISTS relations_to_idx ON relations(to_user_id, kind, status);
      CREATE INDEX IF NOT EXISTS relations_from_idx ON relations(from_user_id, kind, status);
    `);
  })();
}

database.exec(`
  -- 사용자가 직접 정의하는 관계 종류(예: 사수 ↔ 부사수). 가족 분류는 촌수(degree)를 둘 수 있다.
  CREATE TABLE IF NOT EXISTS relation_types (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK (category IN ('family', 'friend', 'class', 'work', 'other')),
    name TEXT NOT NULL,
    reverse_name TEXT,
    degree INTEGER CHECK (degree IS NULL OR degree BETWEEN 0 AND 20),
    created_at TEXT NOT NULL,
    UNIQUE (owner_user_id, category, name)
  );

  -- 개수 제한 없는 그룹(가족·학교·회사·동호회·팬클럽 등). 종류는 자유 입력.
  CREATE TABLE IF NOT EXISTS groups (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    description TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS groups_owner_idx ON groups(owner_user_id);

  -- 가입자는 초대를 수락해야 confirmed. 미가입자는 이름만 있는 placeholder(인증 없음).
  CREATE TABLE IF NOT EXISTS group_members (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    placeholder_name TEXT,
    role TEXT,
    status TEXT NOT NULL CHECK (status IN ('invited', 'confirmed', 'declined', 'placeholder')),
    invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    confirmed_at TEXT,
    CHECK ((user_id IS NULL) <> (placeholder_name IS NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS group_members_user_idx ON group_members(group_id, user_id) WHERE user_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS group_members_member_idx ON group_members(user_id, status);
`);

// 증명서: 운영본은 company 종류, DID/VC를 쓴다. 표를 다시 만들어 종류 제약을 넓히고 열을 더한다(데이터 보존).
const certificatesSql = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'certificates'").get()?.sql ?? "";
if (!certificatesSql.includes("'company'")) {
  database.transaction(() => {
    database.exec(`
      CREATE TABLE certificates_next (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('family', 'club', 'class', 'company')),
        title TEXT NOT NULL,
        custom_title TEXT,
        custom_image TEXT,
        members TEXT NOT NULL,
        issued_at TEXT NOT NULL,
        did TEXT,
        vc_jwt TEXT
      );
      INSERT INTO certificates_next(id, user_id, kind, title, custom_title, custom_image, members, issued_at)
        SELECT id, user_id, kind, title, custom_title, custom_image, members, issued_at FROM certificates;
      DROP TABLE certificates;
      ALTER TABLE certificates_next RENAME TO certificates;
      CREATE INDEX IF NOT EXISTS certificates_user_idx ON certificates(user_id, kind, issued_at);
    `);
  })();
}
const graphsSql = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_graphs'").get()?.sql ?? "";
if (!graphsSql.includes("'company'")) {
  database.transaction(() => {
    database.exec(`
      CREATE TABLE user_graphs_next (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('family', 'group', 'class', 'company')),
        data TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, kind)
      );
      INSERT INTO user_graphs_next SELECT user_id, kind, data, created_at, updated_at FROM user_graphs;
      DROP TABLE user_graphs;
      ALTER TABLE user_graphs_next RENAME TO user_graphs;
    `);
  })();
}

database.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS users_provider_idx ON users(provider, provider_id) WHERE provider_id IS NOT NULL;

  -- 포트원 결제(운영본과 같은 구조). 금액은 서버가 확정한다.
  CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    payment_id TEXT NOT NULL UNIQUE,
    item_type TEXT NOT NULL,
    item_ref TEXT,
    order_name TEXT NOT NULL,
    amount INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    raw_response TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS payments_user_idx ON payments(user_id, created_at);

  -- 건강정보(사용자당 1건)
  CREATE TABLE IF NOT EXISTS health_info (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    blood TEXT, sex TEXT, height TEXT, weight TEXT, birth TEXT,
    allergy TEXT, meds TEXT, cond TEXT,
    emg_name TEXT, emg_rel TEXT, emg_phone TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- 가족 건강정보 공유(본인이 고른 가족에게만, 언제든 끌 수 있음).
  -- 읽을 때마다 '수락된 가족 관계'인지 다시 확인하므로 관계를 끊으면 바로 안 보인다.
  CREATE TABLE IF NOT EXISTS health_shares (
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    viewer_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (owner_user_id, viewer_user_id)
  );
  CREATE INDEX IF NOT EXISTS health_shares_viewer_idx ON health_shares(viewer_user_id);

  -- AI 컨설턴트 닥터가 사용자에게 보내는 추천·상태 확인 메시지(앞으로 AI·운영자가 쌓는다).
  CREATE TABLE IF NOT EXISTS consultant_messages (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'advice' CHECK (kind IN ('advice', 'status', 'reminder')),
    title TEXT,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    read_at TEXT
  );
  CREATE INDEX IF NOT EXISTS consultant_messages_user_idx ON consultant_messages(user_id, created_at);

  -- 건강 관리 기록(참고: khub personal-healthdata의 바이탈 · 건강 일지 · 복약 · 진료 · 예약 · 가족력).
  -- 바이탈: bp(혈압) · pulse(맥박) · temp(체온) · glucose(혈당) · weight(체중)
  CREATE TABLE IF NOT EXISTS vitals (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('bp', 'pulse', 'temp', 'glucose', 'weight')),
    value REAL,
    systolic REAL,
    diastolic REAL,
    context TEXT,
    note TEXT,
    measured_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS vitals_user_idx ON vitals(user_id, type, measured_at);

  -- 건강 일지(하루 1건): 컨디션 · 통증 · 피로 · 수면 1~5, 운동 · 영양제 목록
  CREATE TABLE IF NOT EXISTS journals (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    condition INTEGER,
    pain INTEGER,
    fatigue INTEGER,
    sleep INTEGER,
    exercise TEXT,
    supplements TEXT,
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, date)
  );

  -- 복약: 하루 복용 시각(times, "HH:MM" 목록)과 복용 체크(medication_logs)
  CREATE TABLE IF NOT EXISTS medications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    dosage TEXT,
    times TEXT NOT NULL,
    purpose TEXT,
    start_date TEXT,
    end_date TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS medication_logs (
    medication_id TEXT NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    slot TEXT NOT NULL,
    taken_at TEXT NOT NULL,
    PRIMARY KEY (medication_id, date, slot)
  );

  -- 진료 기록과 검사 결과(tests: [{name, value, unit, low, high}])
  CREATE TABLE IF NOT EXISTS visits (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    visit_date TEXT NOT NULL,
    hospital TEXT NOT NULL,
    department TEXT,
    doctor TEXT,
    diagnosis TEXT,
    note TEXT,
    tests TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS visits_user_idx ON visits(user_id, visit_date);

  -- 진료 예약
  CREATE TABLE IF NOT EXISTS appointments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    hospital TEXT NOT NULL,
    department TEXT,
    purpose TEXT,
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'completed', 'cancelled')),
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS appointments_user_idx ON appointments(user_id, at);

  -- 가족 병력(앱에 없는 가족·돌아가신 분도 기록): relation 코드와 질환 목록
  CREATE TABLE IF NOT EXISTS family_history (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    relation TEXT NOT NULL,
    name TEXT,
    deceased INTEGER NOT NULL DEFAULT 0,
    conditions TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- 공지(관리자 작성, 누구나 읽기)
  CREATE TABLE IF NOT EXISTS notices (
    id TEXT PRIMARY KEY,
    title TEXT,
    body TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
`);

// AI 건강 컨설턴트(2026-12-10): 아침 브리핑 설정 · 움직임 기록 · 상담 대화.
database.exec(`
  -- 브리핑 설정. region은 날씨를 볼 시·도 코드(서버가 가진 대표 좌표만 외부 날씨 서비스에 보낸다).
  -- ai_consent_at: AI 상담·브리핑에 내 건강 기록을 보내는 데 동의한 시각(없으면 AI를 쓰지 않는다).
  CREATE TABLE IF NOT EXISTS consultant_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    briefing_enabled INTEGER NOT NULL DEFAULT 0,
    briefing_time TEXT NOT NULL DEFAULT '07:30',
    region TEXT,
    fun_biorhythm INTEGER NOT NULL DEFAULT 0,
    ai_consent_at TEXT,
    last_briefing_date TEXT,
    updated_at TEXT NOT NULL
  );
  -- AI 인사이트 입력(2026-12-10): Life's Essential 8 설문(흡연 · 식사: nq 열 = 한국 성인 영양지수 NQ-2021 18문항 답, mepa 열은 예전 값) · 당뇨/약 복용 · 약물유전체 검사 결과(사용자가 결과지 보고 입력)
  -- 스마트 디바이스(휴대폰) 사용 시간: 하루 1행. source: device(안드로이드 사용 기록) · manual
  CREATE TABLE IF NOT EXISTS screen_time (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    minutes INTEGER NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('device', 'manual')),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, date)
  );
  -- 복약 사진: 먹은 약을 찍어 남긴 기록(파일은 data/files/<user>/med-<id>). doses: [{medicationId, slot}]
  CREATE TABLE IF NOT EXISTS med_photos (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    doses TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS med_photos_user_idx ON med_photos(user_id, date);

  -- 안심 케어(월 정액): 구독, 모니터링 연결(대상자 동의 필수), 대상자 최근 위치, 위험 알림.
  CREATE TABLE IF NOT EXISTS subscriptions (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    plan TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'cancelled')),
    started_at TEXT NOT NULL,
    current_period_end TEXT NOT NULL,
    cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
    last_payment_id TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS monitor_links (
    id TEXT PRIMARY KEY,
    watcher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'declined', 'revoked')),
    reason TEXT NOT NULL CHECK (reason IN ('parent', 'child', 'condition', 'other')),
    condition TEXT,
    share_location INTEGER NOT NULL DEFAULT 1,
    share_health INTEGER NOT NULL DEFAULT 1,
    share_alerts INTEGER NOT NULL DEFAULT 1,
    inactivity_hours INTEGER NOT NULL DEFAULT 12,
    inactivity_alerted_at TEXT,
    created_at TEXT NOT NULL,
    responded_at TEXT,
    UNIQUE (watcher_id, member_id)
  );
  CREATE INDEX IF NOT EXISTS monitor_links_member_idx ON monitor_links(member_id, status);
  CREATE TABLE IF NOT EXISTS member_locations (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    accuracy REAL,
    battery INTEGER,
    moving INTEGER,
    recorded_at TEXT NOT NULL
  );
  -- 마지막 신호(위치 보고 · 건강 기록 · 기기 동기화). 움직임 없음 알림에 쓴다.
  CREATE TABLE IF NOT EXISTS member_signals (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    last_seen_at TEXT NOT NULL,
    source TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS monitor_alerts (
    id TEXT PRIMARY KEY,
    watcher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('critical', 'warning', 'info')),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    data TEXT,
    created_at TEXT NOT NULL,
    read_at TEXT
  );
  CREATE INDEX IF NOT EXISTS monitor_alerts_watcher_idx ON monitor_alerts(watcher_id, created_at);

  -- 약관 · 정책 동의(종류별 최신 동의 버전과 시각). 철회하면 agreed = 0.
  CREATE TABLE IF NOT EXISTS user_consents (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    version TEXT NOT NULL,
    agreed INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, kind)
  );
  CREATE TABLE IF NOT EXISTS insight_profile (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    smoking TEXT CHECK (smoking IS NULL OR smoking IN ('never', 'former', 'current')),
    quit_year INTEGER,
    nds_current INTEGER,
    home_smoker INTEGER,
    diabetes INTEGER,
    hba1c REAL,
    bp_treated INTEGER,
    lipid_treated INTEGER,
    mepa TEXT,
    pgx TEXT,
    updated_at TEXT NOT NULL
  );
  -- 건강검진 기록(2026-12-10). source: manual(직접 입력) · file(결과지만 올림) · nhis(공단 연동) · myhealthway(나의건강기록)
  -- kind: general(일반) · cancer(암) · lifetime(생애전환기) · other. judgement: 공단 종합판정(정상A · 정상B · 질환의심 · 유질환) 또는 NULL
  CREATE TABLE IF NOT EXISTS checkups (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    exam_date TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'general' CHECK (kind IN ('general', 'cancer', 'lifetime', 'other')),
    agency TEXT,
    judgement TEXT CHECK (judgement IS NULL OR judgement IN ('normalA', 'normalB', 'suspect', 'disease')),
    opinion TEXT,
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'file', 'nhis', 'myhealthway')),
    external_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS checkups_user_idx ON checkups(user_id, exam_date DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS checkups_external_idx ON checkups(user_id, source, external_id) WHERE external_id IS NOT NULL;
  -- 검진 항목(표준 코드 또는 custom). flag: 공단 판정 기준으로 서버가 계산(normalA · normalB · suspect) 또는 NULL
  CREATE TABLE IF NOT EXISTS checkup_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    checkup_id TEXT NOT NULL REFERENCES checkups(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    value_num REAL,
    value_text TEXT,
    unit TEXT,
    flag TEXT CHECK (flag IS NULL OR flag IN ('normalA', 'normalB', 'suspect')),
    UNIQUE (checkup_id, code)
  );
  -- 결과지 파일(PDF · 사진). 내용은 디스크(backend/data/files/<user>/<id>)에, 여기엔 정보만.
  CREATE TABLE IF NOT EXISTS checkup_files (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    checkup_id TEXT REFERENCES checkups(id) ON DELETE SET NULL,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS checkup_files_user_idx ON checkup_files(user_id, created_at DESC);
  -- 스마트워치·휴대폰 건강 기록 원자료(2026-12-10). 같은 기록을 다시 받아도 한 번만(uid로 중복 제거).
  -- type 예: heart_rate · resting_heart_rate · hrv · spo2 · respiratory_rate · body_temperature · blood_pressure(value=수축기, value2=이완기)
  --          blood_glucose · weight · body_fat · distance · active_energy · sleep_light · sleep_deep · sleep_rem · sleep_awake · workout
  CREATE TABLE IF NOT EXISTS wearable_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('health_connect', 'healthkit')),
    type TEXT NOT NULL,
    value REAL NOT NULL,
    value2 REAL,
    unit TEXT NOT NULL,
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    device TEXT,
    uid TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, source, uid)
  );
  CREATE INDEX IF NOT EXISTS wearable_samples_user_idx ON wearable_samples(user_id, type, start_at);
  -- 하루 움직임·수면. source: manual(직접 입력) · health_connect(안드로이드) · healthkit(iOS)
  CREATE TABLE IF NOT EXISTS activity_logs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('manual', 'health_connect', 'healthkit')),
    steps INTEGER,
    active_minutes INTEGER,
    sleep_minutes INTEGER,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, date, source)
  );
  -- 상담 대화. source: ai(AI 답) · safety(응급 신호에 규칙으로 바로 답함) · user
  CREATE TABLE IF NOT EXISTS consultant_chats (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS consultant_chats_user_idx ON consultant_chats(user_id, created_at);
`);
// 닥터 메시지에 '브리핑' 종류를 더한다(CHECK 제약 변경이라 표를 다시 만든다).
const consultantSql = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'consultant_messages'").get()?.sql ?? "";
if (!consultantSql.includes("'briefing'")) {
  database.transaction(() => {
    database.exec(`
      CREATE TABLE consultant_messages_next (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL DEFAULT 'advice' CHECK (kind IN ('advice', 'status', 'reminder', 'briefing')),
        title TEXT,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL,
        read_at TEXT
      );
      INSERT INTO consultant_messages_next SELECT id, user_id, kind, title, body, created_at, read_at FROM consultant_messages;
      DROP TABLE consultant_messages;
      ALTER TABLE consultant_messages_next RENAME TO consultant_messages;
      CREATE INDEX IF NOT EXISTS consultant_messages_user_idx ON consultant_messages(user_id, created_at);
    `);
  })();
}

// 증명서 구성원 그룹 대화(2026-10-19): 증명서마다 대화방 하나. 대화가 지워지면 다시 만든다.
const certificateColumns = new Set(database.prepare("PRAGMA table_info(certificates)").all().map(({ name }) => name));
if (!certificateColumns.has("chat_conversation_id")) database.exec("ALTER TABLE certificates ADD COLUMN chat_conversation_id TEXT");
// 식사 설문을 한국형 영양지수(NQ-2021, 18문항)로 바꿈(2026-12-11). 예전 mepa 열은 쓰지 않는다.
if (!new Set(database.prepare("PRAGMA table_info(insight_profile)").all().map(({ name }) => name)).has("nq")) database.exec("ALTER TABLE insight_profile ADD COLUMN nq TEXT");

// 번호 붙은 마이그레이션(이후 표 변경은 모두 migrations.mjs에 더한다)
export const migrationResult = runMigrations(database, { databasePath, existing: existingDatabase });
if (migrationResult.backup) process.stdout.write(`[DB] 마이그레이션 전 사본: ${migrationResult.backup}\n`);

const deleteExpiredSessions = database.prepare("DELETE FROM sessions WHERE expires_at <= ?");
deleteExpiredSessions.run(new Date().toISOString());