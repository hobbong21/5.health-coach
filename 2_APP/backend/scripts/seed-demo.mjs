// 테스트용 더미 데이터: 가짜 인물과 관계·그룹·증명서·소식을 로컬 DB에 넣는다(실존 인물 아님).
//
//   npm run seed:demo                                   # 데모 계정(아래 DEMO_ACCOUNT) 중심으로 50명
//   npm run seed:demo -- --email me@x.com               # 이미 가입한 내 계정 중심으로
//   npm run seed:demo -- --email me@x.com --count 30 --all-confirmed   # 30명, 모든 관계를 수락된 상태로
//   npm run seed:demo -- --reset                        # 그 계정의 더미만 지우기(--email과 함께 쓰면 그 계정)
//
// - NODE_ENV=production이면 실행하지 않는다(운영 DB 보호).
// - 구성(50명 기준): 가족 6, 학교 10(선생님 1), 직장 10, 등산 동호회 6, 독서 모임 6, 친구의 친구 8, 수락 대기 4.
//   --count N은 이 비율로 나누고(20~200명), 증명서 발급 조건을 채우는 최소 인원은 지킨다.
// - 기본은 각 무리의 일부만 나와 직접 관계(나머지는 그룹으로만 연결)이고 수락 대기 4명이 있다.
//   --all-confirmed는 수락 대기를 만들지 않고, 친구의 친구를 뺀 모두를 나와 수락된 관계로 잇는다.
// - 더미 이메일: 데모 계정은 dummy-NN@gpass.test, 다른 계정은 dummy-u<계정 id 8자>-NNN@gpass.test.
//   다시 실행하면 그 계정의 이전 더미만 지우고 새로 만든다(결과가 늘 같음). 다른 계정의 더미는 건드리지 않는다.
// - 그룹은 더미가 소유하므로 더미를 지우면 함께 지워진다. 중심 계정의 증명서 중 더미가 들어간 것도 지운다.
// - 서버가 켜져 있어도 된다. Memgraph를 쓰면 서버를 다시 시작해야 그래프가 다시 만들어진다(SQLite 대체 저장소는 바로 반영).
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";

if (process.env.NODE_ENV === "production") {
  process.stderr.write("운영 환경(NODE_ENV=production)에서는 더미 데이터를 넣지 않습니다.\n");
  process.exit(1);
}
const { database, databasePath } = await import("../src/db/database.mjs");
const { createSelfConversation } = await import("../src/messenger/messenger.mjs");
const { issueCertificateVc } = await import("../src/pass/services.mjs");
const { SUBTYPE_LABELS } = await import("../src/graph/model.mjs");

// 로컬 테스트 전용 데모 계정(이 값은 로컬 개발 DB에만 쓰인다).
export const DEMO_ACCOUNT = { email: "demo@gpass.test", password: "gpass-demo-1234", name: "김하늘", phone: "+821000000000" };
const DUMMY_DOMAIN = "@gpass.test";
const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const COUNT = Math.max(20, Math.min(200, Number.parseInt(option("--count") ?? "50", 10) || 50));
const ALL_CONFIRMED = args.includes("--all-confirmed");
const now = Date.now();
const at = (daysAgo) => new Date(now - daysAgo * 86_400_000).toISOString();

// ---------- 중심 계정과 더미 이름 공간 ----------
async function centerAccount() {
  const email = option("--email");
  if (email) {
    const user = database.prepare("SELECT id, display_name FROM users WHERE email = ? COLLATE NOCASE AND status = 'active'").get(email);
    if (!user) throw new Error(`가입된 계정이 없습니다: ${email}`);
    const tag = `u${user.id.replace(/-/gu, "").slice(0, 8)}`;
    return { id: user.id, name: user.display_name, demo: false, tag };
  }
  let user = database.prepare("SELECT id, display_name FROM users WHERE email = ?").get(DEMO_ACCOUNT.email);
  if (!user) {
    const id = randomUUID();
    database.prepare(`INSERT INTO users(id, email, phone, phone_verified, display_name, password_hash, created_at, gender, birth)
      VALUES (?, ?, ?, 1, ?, ?, ?, 'female', '950315')`).run(id, DEMO_ACCOUNT.email, DEMO_ACCOUNT.phone, DEMO_ACCOUNT.name, await bcrypt.hash(DEMO_ACCOUNT.password, 10), at(500));
    createSelfConversation({ id });
    user = { id, display_name: DEMO_ACCOUNT.name };
  }
  // 증명서 본인 칸에 쓰이는 본인 카드(직접 입력)
  database.prepare(`INSERT INTO self_ids(user_id, data, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO NOTHING`)
    .run(user.id, JSON.stringify({ name: DEMO_ACCOUNT.name, birth: "950315", gender: "female", type: "other", method: "manual", source: "self_declared" }), at(10), at(10));
  return { id: user.id, name: user.display_name, demo: true, tag: null };
}
// 그 계정의 더미만 고르는 조건(데모: dummy-<숫자>, 다른 계정: dummy-u<id>-)
const dummyWhere = (center) => (center.demo
  ? { sql: "email GLOB ?", value: `dummy-[0-9]*${DUMMY_DOMAIN}` }
  : { sql: "email LIKE ?", value: `dummy-${center.tag}-%` });

// ---------- 지우기 ----------
function reset(center) {
  const where = dummyWhere(center);
  const dummies = database.prepare(`SELECT id FROM users WHERE ${where.sql}`).all(where.value).map((row) => row.id);
  if (!dummies.length) return 0;
  const set = new Set(dummies);
  database.transaction(() => {
    for (const row of database.prepare("SELECT id, members FROM certificates WHERE user_id = ?").all(center.id)) {
      const members = JSON.parse(row.members ?? "[]");
      if (members.some((member) => set.has(member.id))) database.prepare("DELETE FROM certificates WHERE id = ?").run(row.id);
    }
    // 메시지·대화는 보낸 사람 참조가 있어 먼저 지운다(대화 상대가 더미인 대화 포함).
    for (const id of dummies) {
      database.prepare("DELETE FROM messages WHERE sender_id = ?").run(id);
      database.prepare("DELETE FROM conversations WHERE created_by = ?").run(id);
    }
    const remove = database.prepare("DELETE FROM users WHERE id = ?");
    for (const id of dummies) remove.run(id);
  })();
  return dummies.length;
}

// ---------- 이름(시드 고정 → 늘 같은 이름) ----------
const SUR = ["김", "이", "박", "최", "정", "강", "조", "윤", "장", "임", "한", "오", "서", "신", "권", "황", "안", "송", "류", "홍", "전", "고", "문", "양", "배", "백", "노", "하", "구", "진"];
const G1 = ["민", "서", "지", "현", "수", "예", "하", "도", "준", "윤", "채", "유", "시", "은", "태", "다", "소", "재", "건", "나", "주", "승", "희", "우", "연", "세", "가", "영"];
const G2 = ["준", "윤", "우", "서", "연", "민", "진", "호", "아", "은", "원", "린", "율", "희", "훈", "빈", "현", "성", "경", "인", "람", "솔", "결", "혁", "미", "주", "영"];
function namePool() {
  let seed = 20261019;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const used = new Set();
  return (surname) => {
    for (;;) {
      const name = (surname ?? pick(SUR)) + pick(G1) + pick(G2);
      if (!used.has(name)) { used.add(name); return name; }
    }
  };
}

// ---------- 사람 ----------
const passwordHash = await bcrypt.hash(randomUUID(), 4); // 더미는 로그인하지 않는다(임의 비밀번호)
const insertUser = database.prepare(`INSERT INTO users(id, email, phone, phone_verified, display_name, password_hash, created_at, gender, birth, status)
  VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, 'active')`);
const phoneTaken = database.prepare("SELECT 1 FROM users WHERE phone = ?");
let serial = 0;
function makeDummy(center) {
  return (name, gender, birth) => {
    serial += 1;
    const id = randomUUID();
    const email = center.demo ? `dummy-${String(serial).padStart(2, "0")}${DUMMY_DOMAIN}` : `dummy-${center.tag}-${String(serial).padStart(3, "0")}${DUMMY_DOMAIN}`;
    // 데모는 +82107777NNNN, 다른 계정은 +821066xxNNNN(xx는 계정마다 다름). 겹치면 다음 번호.
    const lane = center.demo ? "7777" : `66${String(Number.parseInt(center.tag.slice(1, 5), 16) % 100).padStart(2, "0")}`;
    let n = serial;
    let phone = `+8210${lane}${String(n).padStart(4, "0")}`;
    while (phoneTaken.get(phone)) { n += 1000; phone = `+8210${lane}${String(n % 10000).padStart(4, "0")}`; }
    insertUser.run(id, email, phone, name, passwordHash, at(400 - serial), gender, birth);
    createSelfConversation({ id });
    return { id, name };
  };
}

// ---------- 관계(수락하면 반대 방향도 생김: 서버 /relations/:id/respond와 같은 규칙) ----------
const MIRROR = { parents: "children", children: "parents", grandparents: "grandchildren", grandchildren: "grandparents",
  spouse: "spouse", siblings: "siblings", "siblings-in-law": "siblings-in-law", cousins: "cousins", teacher: "student", student: "student", parent: "student", 1: "1" };
const insertRelation = database.prepare(`INSERT INTO relations(id, from_user_id, to_user_id, kind, subtype, status, created_at, confirmed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(from_user_id, to_user_id, kind) DO NOTHING`);
function relate(a, b, kind, subtype = null, { confirmed = true, daysAgo = 30 } = {}) {
  const created = at(daysAgo + 1);
  const confirmedAt = confirmed ? at(daysAgo) : null;
  insertRelation.run(randomUUID(), a.id, b.id, kind, subtype, confirmed ? "confirmed" : "pending", created, confirmedAt);
  if (confirmed) insertRelation.run(randomUUID(), b.id, a.id, kind, subtype === null ? null : MIRROR[subtype] ?? subtype, "confirmed", created, confirmedAt);
}

// ---------- 그룹(소유자는 더미, 중심 계정은 구성원) ----------
function group(owner, name, kind, members, description) {
  const id = randomUUID();
  database.prepare("INSERT INTO groups(id, owner_user_id, name, kind, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, owner.id, name, kind, description, at(200), at(200));
  const add = database.prepare(`INSERT INTO group_members(id, group_id, user_id, role, status, invited_by, created_at, confirmed_at)
    VALUES (?, ?, ?, ?, 'confirmed', ?, ?, ?)`);
  add.run(randomUUID(), id, owner.id, "모임장", null, at(200), at(200));
  for (const member of members) add.run(randomUUID(), id, member.id, null, owner.id, at(150), at(149));
  return id;
}

// ---------- 증명서(서버 POST /certificates와 같은 구성) ----------
const CERT = { family: ["family", "가족증", 2], class: ["class", "학급증", 2], club: ["friend", "동호회증", 3] };
function issue(center, kind, customTitle) {
  const [relationKind, title, minimum] = CERT[kind];
  const members = database.prepare(`SELECT r.to_user_id, r.subtype, r.meta, r.confirmed_at, u.display_name FROM relations r
    JOIN users u ON u.id = r.to_user_id AND u.status = 'active'
    WHERE r.from_user_id = ? AND r.kind = ? AND r.status = 'confirmed' ORDER BY r.confirmed_at`).all(center.id, relationKind);
  if (members.length < minimum) return null;
  if (kind === "family" && database.prepare("SELECT 1 FROM certificates WHERE user_id = ? AND kind = 'family'").get(center.id)) return null;
  const list = [{ id: center.id, name: center.name, relation: "본인", confirmed: true },
    ...members.map((m) => ({ id: m.to_user_id, name: m.display_name, relation: SUBTYPE_LABELS[m.subtype] ?? "", confirmed: true, confirmedAt: m.confirmed_at }))];
  const row = database.prepare(`INSERT INTO certificates(id, user_id, kind, title, custom_title, custom_image, members, issued_at)
    VALUES (?, ?, ?, ?, ?, NULL, ?, ?) RETURNING *`).get(randomUUID(), center.id, kind, title, customTitle, JSON.stringify(list), at(3));
  const { did, vcJwt } = issueCertificateVc(row);
  database.prepare("UPDATE certificates SET did = ?, vc_jwt = ? WHERE id = ?").run(did, vcJwt, row.id);
  return row.id;
}

// ---------- 인원 나누기 ----------
// [무리, 50명 기준 인원, 최소 인원]. 최소: 가족 3(가족증 2명), 학교 3(학급증 2명), 동호회 합 5(동호회증 3명).
function split(count) {
  const base = [["family", 6, 3], ["school", 10, 3], ["work", 10, 2], ["hike", 6, 3], ["book", 6, 2], ["fof", 8, 2], ["pending", ALL_CONFIRMED ? 0 : 4, ALL_CONFIRMED ? 0 : 2]];
  const totalBase = base.reduce((sum, [, n]) => sum + n, 0);
  const sizes = Object.fromEntries(base.map(([key, n, min]) => [key, Math.max(min, Math.round((n * count) / totalBase))]));
  // 반올림으로 생긴 차이는 큰 무리(학교·직장)에서 맞춘다.
  for (let diff = count - Object.values(sizes).reduce((a, b) => a + b, 0), i = 0; diff !== 0; i += 1) {
    const key = ["work", "school", "fof", "family"][i % 4];
    const min = base.find(([k]) => k === key)[2];
    if (diff > 0) { sizes[key] += 1; diff -= 1; } else if (sizes[key] > min) { sizes[key] -= 1; diff += 1; }
  }
  return sizes;
}

// ---------- 실행 ----------
const center = await centerAccount();
const removed = reset(center);
if (args.includes("--reset")) {
  process.stdout.write(`${center.name} 계정의 더미 ${removed}명과 관련 데이터를 지웠습니다. DB: ${databasePath}\n`);
  process.exit(0);
}

const sizes = split(COUNT);
const P = makeDummy(center);
const nextName = namePool();
const birth = (yy, i) => `${yy}${String((i % 12) + 1).padStart(2, "0")}${String((i * 7) % 28 + 1).padStart(2, "0")}`;
const people = (n, yy, surname) => Array.from({ length: n }, (_, i) => P(nextName(surname), i % 2 ? "male" : "female", birth(yy, i)));
const direct = (list, fallback) => (ALL_CONFIRMED ? list : list.slice(0, fallback));

database.transaction(() => {
  // 가족: 부모 2 → 형제자매 → 조부모 → 형제자매의 배우자 → 사촌 …
  const familySurname = center.name && SUR.includes([...center.name][0]) ? [...center.name][0] : "김";
  const roles = ["parents", "parents", "siblings", "grandparents", "siblings", "siblings-in-law", "cousins", "cousins", "cousins", "cousins"];
  const family = Array.from({ length: sizes.family }, (_, i) => {
    const role = roles[i] ?? "cousins";
    const surname = role === "siblings-in-law" || (role === "parents" && i === 1) ? undefined : familySurname;
    const yy = { parents: "62", grandparents: "39", siblings: "93", "siblings-in-law": "91", cousins: "96" }[role];
    return { person: P(nextName(surname), i % 2 ? "female" : "male", birth(yy, i)), role };
  });
  for (const { person, role } of family) {
    if (role === "siblings-in-law" && !ALL_CONFIRMED) continue; // 기본: 형제자매의 배우자는 형제자매를 거쳐 2단계
    relate(center, person, "family", role, { daysAgo: 60 });
  }
  const parents = family.filter((m) => m.role === "parents").map((m) => m.person);
  const siblings = family.filter((m) => m.role === "siblings").map((m) => m.person);
  if (parents.length === 2) relate(parents[0], parents[1], "family", "spouse");
  const inlaw = family.find((m) => m.role === "siblings-in-law")?.person;
  if (inlaw && siblings[0]) relate(siblings[0], inlaw, "family", "spouse");
  if (siblings.length >= 2) relate(siblings[0], siblings[1], "family", "siblings");

  // 학교 동창(마지막 1명은 선생님) — 그룹 "한빛고 15기"
  const school = people(sizes.school - 1, "95");
  const teacher = P(nextName(), "male", "700519");
  group(school[0], "한빛고 15기", "학교", [center, ...school.slice(1), teacher], "2013년 졸업 3학년 2반");
  for (const s of direct(school, 5)) relate(center, s, "class", "student", { daysAgo: 40 });
  relate(center, teacher, "class", "teacher", { daysAgo: 39 });
  for (let i = 1; i + 1 < school.length; i += 3) relate(school[i], school[i + 1], "class", "student");

  // 직장 — 그룹 "네오링크 개발팀"
  const work = people(sizes.work, "88");
  group(work[0], "네오링크 개발팀", "회사", [center, ...work.slice(1)], "모바일 앱 개발");
  for (const w of direct(work, 6)) relate(center, w, "work", null, { daysAgo: 30 });
  for (let i = 1; i + 1 < work.length; i += 3) relate(work[i], work[i + 1], "work");

  // 동호회 — "주말 등산회", "책 읽는 밤"
  const hike = people(sizes.hike, "90");
  const book = people(sizes.book, "92");
  group(hike[0], "주말 등산회", "동호회", [center, ...hike.slice(1)], "매달 둘째 주 토요일 산행");
  group(book[0], "책 읽는 밤", "동호회", [center, ...book.slice(1), ...(school[2] ? [school[2]] : [])], "격주 목요일 독서 모임");
  for (const f of [...direct(hike, 3), ...direct(book, 2)]) relate(center, f, "friend", "1", { daysAgo: 20 });
  if (hike.length > 2) relate(hike[1], hike[2], "friend", "1");
  if (book.length > 2) relate(book[1], book[2], "friend", "1");
  relate(hike[0], book[0], "friend", "1");

  // 친구의 친구(2단계): 나와 직접 이어지지 않고 동호회·직장·학교 사람을 거쳐 이어진다
  const fof = people(sizes.fof, "00");
  fof.forEach((person, i) => relate([hike[0], book[0], work[0], school[0]][i % 4], person, "friend", "1"));
  if (fof.length > 1) relate(fof[0], fof[1], "friend", "1");

  // 수락 대기(기본만): 내가 보낸 요청 절반, 받은 요청 절반
  const pending = people(sizes.pending, "96");
  pending.forEach((person, i) => (i % 2 === 0
    ? relate(center, person, i % 4 === 0 ? "friend" : "work", i % 4 === 0 ? "1" : null, { confirmed: false, daysAgo: 2 })
    : relate(person, center, i % 4 === 1 ? "friend" : "class", i % 4 === 1 ? "1" : "student", { confirmed: false, daysAgo: 1 })));

  // 소식(1단계 사람들의 글)
  const post = database.prepare("INSERT INTO posts(id, author_id, content, audience, created_at, updated_at) VALUES (?, ?, ?, 'friends', ?, ?)");
  [[hike[0], "이번 주 토요일 북한산 산행 갑니다. 아침 8시 구파발역!", 2], [book[0], "다음 모임 책은 '아몬드'로 정했어요.", 3],
    [siblings[0] ?? family[0].person, "주말에 가족 사진 찍었어요 :)", 1], [work[0], "스프린트 회고 정리했습니다. 다들 수고 많으셨어요.", 4], [school[0], "15기 송년회 날짜 투표 부탁해요!", 5]]
    .forEach(([author, content, days]) => post.run(randomUUID(), author.id, content, at(days), at(days)));
})();

const certificates = [issue(center, "family", "우리 가족"), issue(center, "class", "한빛고 15기 3학년 2반"), issue(center, "club", "주말 등산회")].filter(Boolean);
const where = dummyWhere(center);
const total = database.prepare(`SELECT COUNT(*) AS n FROM users WHERE ${where.sql}`).get(where.value).n;
const directCount = database.prepare(`SELECT COUNT(DISTINCT to_user_id) AS n FROM relations WHERE from_user_id = ? AND status = 'confirmed'`).get(center.id).n;
const pendingCount = database.prepare(`SELECT COUNT(*) AS n FROM relations WHERE (from_user_id = ? OR to_user_id = ?) AND status = 'pending'`).get(center.id, center.id).n;
process.stdout.write([
  `더미 인물 ${total}명, 증명서 ${certificates.length}장을 넣었습니다${removed ? `(이 계정의 이전 더미 ${removed}명은 지움)` : ""}.`,
  `구성: 가족 ${sizes.family} · 학교 ${sizes.school} · 직장 ${sizes.work} · 동호회 ${sizes.hike + sizes.book} · 친구의 친구 ${sizes.fof} · 수락 대기 ${sizes.pending}`,
  `중심 계정: ${center.name}${center.demo ? " (데모 계정 — 로그인 정보는 scripts/seed-demo.mjs의 DEMO_ACCOUNT)" : ""} — 수락된 직접 관계 ${directCount}명, 수락 대기 ${pendingCount}건`,
  `DB: ${databasePath}`,
  "Memgraph를 쓰는 서버라면 다시 시작해야 관계 그래프에 반영됩니다.",
].join("\n") + "\n");
