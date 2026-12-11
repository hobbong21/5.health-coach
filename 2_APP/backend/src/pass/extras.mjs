// Server stores for features that were browser-only (localStorage) in Connect-pass:
// certificates, Self ID, points and support tickets. (보이스피싱 방지는 2026-10-19 소유자 결정으로 삭제)
// These endpoints are new; their shapes mirror the original localStorage records.
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { database } from "../db/database.mjs";
import { auth, fail, invalid, nowIso, rateLimit } from "../auth/core.mjs";
import { listConversations } from "../messenger/messenger.mjs";
import { SUBTYPE_LABELS } from "../graph/model.mjs";
import { issueCertificateVc } from "./services.mjs";

const CERT_KINDS = {
  // Certificates count only relations the other person accepted.
  family: { relationKind: "family", title: "가족증", minimum: 2 },
  club: { relationKind: "friend", title: "동호회증", minimum: 3 },
  class: { relationKind: "class", title: "학급증", minimum: 2 },
};
const ID_TYPES = new Set(["idcard", "driver", "passport", "other"]);
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/u;

export const POINT_RULES = {
  signup: { label: "회원 가입", points: 20 },
  selfId: { label: "본인 카드 만들기", points: 30 },
  deviceTrust: { label: "신뢰 디바이스 등록", points: 15 },
  familyCert: { label: "가족증 발급", points: 50 },
  clubCert: { label: "동호회증 발급", points: 50 },
  classCert: { label: "학급증 발급", points: 50 },
  companyCert: { label: "사원증 발급", points: 50 },
  member: { label: "구성원 인증", points: 10 },
  dailyLogin: { label: "매일 접속", points: 5 },
};
// Trust Garden stages and levels, copied from Connect-pass main/trust.html.
const TRUST_STAGES = [
  { emoji: "🌰", name: "씨앗", max: 20 }, { emoji: "🌱", name: "새싹", max: 50 }, { emoji: "🪴", name: "묘목", max: 100 },
  { emoji: "🌿", name: "작은나무", max: 200 }, { emoji: "🌳", name: "나무", max: 400 }, { emoji: "🌲", name: "큰나무", max: 800 },
  { emoji: "🏞️", name: "숲", max: null },
];
const TRUST_LEVELS = [
  { lv: 1, name: "시작", desc: "포인트 적립을 시작했어요.", threshold: 0 },
  { lv: 2, name: "입문", desc: "활동이 쌓이고 있어요.", threshold: 50 },
  { lv: 3, name: "성장", desc: "신뢰 활동이 활발해지고 있어요.", threshold: 150 },
  { lv: 4, name: "신뢰", desc: "두터운 신뢰를 쌓았어요.", threshold: 300 },
  { lv: 5, name: "마스터", desc: "진정한 신뢰의 달인입니다.", threshold: 600 },
];

const text = (value) => (typeof value === "string" ? value.trim() : "");
const parse = (value) => { try { return JSON.parse(value); } catch { return null; } };

// 발행번호: GP-<종류>-<발급일(한국 시간)>-<id 앞 8자>. 화면·QR 검증이 같은 값을 쓴다.
const KIND_CODE = { family: "F", class: "S", club: "C", company: "W" };
export function certificateSerial(row) {
  const day = new Date(Date.parse(row.issued_at) + 9 * 3_600_000).toISOString().slice(0, 10).replace(/-/gu, "");
  return `GP-${KIND_CODE[row.kind] ?? "X"}-${day}-${row.id.replace(/-/gu, "").slice(0, 8).toUpperCase()}`;
}

function serializeCertificate(row) {
  return {
    id: row.id, kind: row.kind, title: row.title, customTitle: row.custom_title, customImage: row.custom_image,
    issuedAt: row.issued_at, members: parse(row.members) ?? [], did: row.did ?? null, hasVc: Boolean(row.vc_jwt),
    serial: certificateSerial(row), chatConversationId: row.chat_conversation_id ?? null,
  };
}

function confirmedMembers(userId, relationKind) {
  return database.prepare(`SELECT r.to_user_id, r.subtype, r.meta, r.confirmed_at, u.display_name FROM relations r
    JOIN users u ON u.id = r.to_user_id AND u.status = 'active'
    WHERE r.from_user_id = ? AND r.kind = ? AND r.status = 'confirmed' ORDER BY r.birth_order IS NULL, r.birth_order, r.confirmed_at`)
    .all(userId, relationKind);
}

// Points are derived from server facts and recorded once per key, so repeated
// syncs never double-count and clients cannot award themselves points.
function syncPoints(user) {
  const grants = [];
  const add = (ruleId, key) => grants.push({ ruleId, key });
  add("signup", "signup");
  if (database.prepare("SELECT 1 FROM self_ids WHERE user_id = ?").get(user.id)) add("selfId", "selfId");
  if (database.prepare("SELECT 1 FROM device_pins WHERE user_id = ?").get(user.id)) add("deviceTrust", "deviceTrust");
  for (const row of database.prepare("SELECT id, kind FROM certificates WHERE user_id = ?").all(user.id))
    add(`${row.kind}Cert`, `cert:${row.id}`);
  for (const row of database.prepare("SELECT id FROM relations WHERE from_user_id = ? AND status = 'confirmed'").all(user.id))
    add("member", `member:${row.id}`);
  add("dailyLogin", `daily:${new Date().toISOString().slice(0, 10)}`);

  const insert = database.prepare(`INSERT OR IGNORE INTO point_ledger(user_id, key, rule_id, label, points, at) VALUES (?, ?, ?, ?, ?, ?)`);
  const now = nowIso();
  return database.transaction(() => grants
    .filter(({ ruleId, key }) => insert.run(user.id, key, ruleId, POINT_RULES[ruleId].label, POINT_RULES[ruleId].points, now).changes > 0)
    .map(({ ruleId, key }) => ({ key, ruleId, label: POINT_RULES[ruleId].label, points: POINT_RULES[ruleId].points, at: now })))();
}

// Badge rules from Connect-pass trust.html computeBadges(), evaluated on server data.
function badgesFor(userId, earned) {
  const count = (sql) => database.prepare(sql).get(userId).count;
  const certs = count("SELECT COUNT(*) AS count FROM certificates WHERE user_id = ?");
  const members = count("SELECT COUNT(*) AS count FROM relations WHERE from_user_id = ? AND status = 'confirmed'");
  const hasSelfId = count("SELECT COUNT(*) AS count FROM self_ids WHERE user_id = ?") > 0;
  return [
    { id: "first-cert", earned: certs >= 1, emoji: "📜", name: "첫 증명서", desc: "증명서 1개 발급" },
    { id: "five-members", earned: members >= 5, emoji: "🤝", name: "5인 모임", desc: "구성원 5명 인증" },
    { id: "self-id", earned: hasSelfId, emoji: "🪪", name: "본인 인증", desc: "본인 카드 만들기" },
    { id: "master", earned: earned >= 200, emoji: "🏆", name: "포인트 마스터", desc: "누적 200점 달성", gold: true },
  ];
}

function pointSummary(userId, granted) {
  // 지금 있는 규칙의 적립만 센다. 삭제한 기능(보이스피싱 방지: safeCall·vpReport·vpBlocked)의 예전 적립은 DB에 남기되 보이지 않는다.
  const ledger = database.prepare("SELECT key, rule_id, label, points, at FROM point_ledger WHERE user_id = ? ORDER BY at DESC, key").all(userId)
    .filter((entry) => POINT_RULES[entry.rule_id]);
  const spent = database.prepare("SELECT id, amount, reason, at FROM point_spent WHERE user_id = ? ORDER BY at DESC").all(userId);
  const earned = ledger.reduce((sum, entry) => sum + entry.points, 0);
  const used = spent.reduce((sum, entry) => sum + entry.amount, 0);
  let floor = 0;
  let index = TRUST_STAGES.findIndex((stage) => stage.max === null || earned < stage.max);
  if (index < 0) index = TRUST_STAGES.length - 1;
  if (index > 0) floor = TRUST_STAGES[index - 1].max;
  const stage = TRUST_STAGES[index];
  return {
    earned, spent: used, balance: earned - used,
    stage: {
      index, total: TRUST_STAGES.length, emoji: stage.emoji, name: stage.name, min: floor, max: stage.max,
      progress: stage.max === null ? 1 : (earned - floor) / (stage.max - floor),
    },
    level: TRUST_LEVELS.filter((level) => earned >= level.threshold).at(-1),
    nextLevel: TRUST_LEVELS.find((level) => earned < level.threshold) ?? null,
    badges: badgesFor(userId, earned),
    rules: POINT_RULES,
    ledger: ledger.map((entry) => ({ key: entry.key, ruleId: entry.rule_id, label: entry.label, points: entry.points, at: entry.at })),
    spentLog: spent,
    granted,
  };
}

export function createPassExtrasRouter({ io } = {}) {
  const router = Router();

  // ---------- Certificates ----------
  router.get("/certificates", auth, (request, response) => {
    const kind = typeof request.query.kind === "string" ? request.query.kind : null;
    if (kind && !CERT_KINDS[kind]) return invalid(response, "증명서 종류는 가족증(family)·동호회증(club)·학급증(class) 중 하나입니다");
    const rows = database.prepare("SELECT * FROM certificates WHERE user_id = ? AND (? IS NULL OR kind = ?) ORDER BY issued_at DESC")
      .all(request.user.id, kind, kind);
    response.json(rows.map(serializeCertificate));
  });
  router.get("/certificates/eligibility", auth, (request, response) => {
    response.json(Object.fromEntries(Object.entries(CERT_KINDS).map(([kind, rule]) => {
      const confirmed = confirmedMembers(request.user.id, rule.relationKind).length;
      return [kind, { confirmed, minimum: rule.minimum, eligible: confirmed >= rule.minimum }];
    })));
  });
  router.post("/certificates", auth, (request, response) => {
    const { kind, customTitle, customImage } = request.body ?? {};
    const rule = CERT_KINDS[kind];
    if (!rule) return invalid(response, "증명서 종류는 가족증(family)·동호회증(club)·학급증(class) 중 하나입니다");
    if (customTitle !== undefined && (typeof customTitle !== "string" || customTitle.trim().length > 40)) return invalid(response, "제목은 40자 이하입니다");
    if (customImage !== undefined && customImage !== null && (typeof customImage !== "string" || customImage.length > 350_000 || !IMAGE_DATA_URL.test(customImage)))
      return invalid(response, "사진은 256킬로바이트 이하의 이미지 파일만 쓸 수 있습니다");
    if (kind === "family" && database.prepare("SELECT 1 FROM certificates WHERE user_id = ? AND kind = 'family'").get(request.user.id))
      return fail(response, 409, "conflict", "가족증은 계정당 1개만 생성할 수 있습니다");
    const members = confirmedMembers(request.user.id, rule.relationKind);
    if (members.length < rule.minimum)
      return fail(response, 409, "not_enough_members", `상대가 수락한 구성원이 ${rule.minimum}명 이상 필요합니다 (현재 ${members.length}명)`);
    const list = [
      { id: request.user.id, name: request.user.display_name, relation: "본인", confirmed: true },
      ...members.map((member) => ({
        id: member.to_user_id, name: member.display_name,
        relation: parse(member.meta)?.rel ?? SUBTYPE_LABELS[member.subtype] ?? "", confirmed: true, confirmedAt: member.confirmed_at ?? null,
      })),
    ];
    const row = database.prepare(`INSERT INTO certificates(id, user_id, kind, title, custom_title, custom_image, members, issued_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
      .get(randomUUID(), request.user.id, kind, rule.title, text(customTitle) || null, customImage || null, JSON.stringify(list), nowIso());
    // 운영본(/api/certs)과 같이 발급 즉시 DID와 VC-JWT를 붙인다.
    const { did, vcJwt } = issueCertificateVc(row);
    database.prepare("UPDATE certificates SET did = ?, vc_jwt = ? WHERE id = ?").run(did, vcJwt, row.id);
    response.status(201).json({ ...serializeCertificate(row), did, hasVc: true });
  });
  router.delete("/certificates/:id", auth, (request, response) => {
    const result = database.prepare("DELETE FROM certificates WHERE id = ? AND user_id = ?").run(request.params.id, request.user.id);
    if (result.changes === 0) return fail(response, 404, "not_found", "증명서 없음");
    response.json({ ok: true });
  });

  // 증명서 구성원 그룹 대화: 증명서 주인이 열면 구성원(지금도 가입 중인 사람) 모두가 든 그룹 대화를 만들거나 다시 연다.
  // 이미 있는 대화에 빠진 구성원이 있으면 다시 넣는다(나간 사람을 증명서 화면에서 다시 부르는 셈).
  router.post("/certificates/:id/chat", auth, (request, response) => {
    const row = database.prepare("SELECT * FROM certificates WHERE id = ? AND user_id = ?").get(request.params.id, request.user.id);
    if (!row) return fail(response, 404, "not_found", "증명서 없음");
    const memberIds = [...new Set((parse(row.members) ?? []).map((member) => member.id).filter((id) => typeof id === "string" && id !== request.user.id))];
    const active = memberIds.length
      ? database.prepare(`SELECT id FROM users WHERE status = 'active' AND id IN (${memberIds.map(() => "?").join(",")})`).all(...memberIds).map((user) => user.id)
      : [];
    if (!active.length) return fail(response, 409, "no_members", "대화할 수 있는 구성원이 없습니다");
    const title = (row.custom_title?.trim() || row.title).slice(0, 80);
    const now = nowIso();
    const existing = row.chat_conversation_id
      ? database.prepare("SELECT c.id FROM conversations c JOIN conversation_members m ON m.conversation_id = c.id AND m.user_id = ? WHERE c.id = ? AND c.kind = 'group'")
        .get(request.user.id, row.chat_conversation_id)
      : null;
    let conversationId = existing?.id;
    let added = [];
    database.transaction(() => {
      if (!conversationId) {
        conversationId = randomUUID();
        database.prepare("INSERT INTO conversations(id, kind, title, created_by, created_at) VALUES (?, 'group', ?, ?, ?)").run(conversationId, title, request.user.id, now);
        database.prepare("INSERT INTO conversation_members(conversation_id, user_id, joined_at) VALUES (?, ?, ?)").run(conversationId, request.user.id, now);
        database.prepare("UPDATE certificates SET chat_conversation_id = ? WHERE id = ?").run(conversationId, row.id);
      }
      const insert = database.prepare("INSERT OR IGNORE INTO conversation_members(conversation_id, user_id, joined_at) VALUES (?, ?, ?)");
      added = active.filter((userId) => insert.run(conversationId, userId, now).changes > 0);
    })();
    const created = !existing;
    // 새로 들어간 사람(처음 만들면 나 포함)에게 대화를 알린다.
    for (const userId of created ? [request.user.id, ...added] : added) {
      io?.in(`user:${userId}`).socketsJoin(`conversation:${conversationId}`);
      io?.to(`user:${userId}`).emit("conversation:new", listConversations(userId).find((item) => item.id === conversationId));
    }
    response.status(created ? 201 : 200).json({ conversation: listConversations(request.user.id).find((item) => item.id === conversationId), added: added.length });
  });

  // QR 검증(로그인 없이): 증명서가 실제로 있는지만 확인한다. 이름·생년월일 등 개인정보는 돌려주지 않는다.
  router.get("/certificates/:id/verify", rateLimit({ max: 60, windowMs: 60_000, key: (request) => `cert-verify:${request.ip}` }), (request, response) => {
    const row = /^[0-9a-f-]{36}$/u.test(request.params.id) ? database.prepare("SELECT * FROM certificates WHERE id = ?").get(request.params.id) : null;
    if (!row) return response.status(404).json({ valid: false });
    response.json({ valid: true, issuer: "헬스케어커넥트", kind: row.kind, title: row.title, serial: certificateSerial(row), issuedAt: row.issued_at,
      memberCount: (parse(row.members) ?? []).length, hasVc: Boolean(row.vc_jwt) });
  });

  // ---------- Self ID (self-declared; never an ID image) ----------
  router.get("/self-id", auth, (request, response) => {
    const row = database.prepare("SELECT data, created_at, updated_at FROM self_ids WHERE user_id = ?").get(request.user.id);
    response.json({ selfId: row ? { ...parse(row.data), issuedAt: row.created_at, updatedAt: row.updated_at } : null });
  });
  router.put("/self-id", auth, (request, response) => {
    const { name, birth, gender, type, method } = request.body ?? {};
    if (typeof name !== "string" || name.trim().length < 1 || name.trim().length > 32) return invalid(response, "이름은 1~32자입니다");
    if (typeof birth !== "string" || !/^\d{6}$/u.test(birth)) return invalid(response, "생년월일은 6자리 숫자입니다(예: 900315)");
    if (!["male", "female"].includes(gender)) return invalid(response, "성별을 선택해 주세요");
    if (!ID_TYPES.has(type ?? "other")) return invalid(response, "신분증 종류가 올바르지 않습니다");
    if (!["manual", "scan"].includes(method)) return invalid(response, "입력 방법이 올바르지 않습니다");
    const data = JSON.stringify({ name: name.trim(), birth, gender, type: type ?? "other", method, source: "self_declared" });
    const now = nowIso();
    database.prepare(`INSERT INTO self_ids(user_id, data, created_at, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`).run(request.user.id, data, now, now);
    const row = database.prepare("SELECT data, created_at, updated_at FROM self_ids WHERE user_id = ?").get(request.user.id);
    response.json({ selfId: { ...parse(row.data), issuedAt: row.created_at, updatedAt: row.updated_at } });
  });
  router.delete("/self-id", auth, (request, response) => {
    database.prepare("DELETE FROM self_ids WHERE user_id = ?").run(request.user.id);
    response.json({ ok: true });
  });

  // ---------- Points ----------
  router.get("/points", auth, (request, response) => {
    response.json(pointSummary(request.user.id, syncPoints(request.user)));
  });

  // ---------- Support tickets ----------
  router.get("/support", auth, (request, response) => {
    response.json(database.prepare(`SELECT id, category, title, body, status, created_at AS createdAt FROM support_tickets
      WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`).all(request.user.id));
  });
  router.post("/support", auth, (request, response) => {
    const title = text(request.body?.title);
    const body = text(request.body?.body);
    const category = request.body?.category ?? "general";
    if (title.length < 1 || title.length > 100) return invalid(response, "제목은 1~100자입니다");
    if (body.length < 1 || body.length > 4000) return invalid(response, "내용은 1~4000자입니다");
    if (!["general", "bug", "account", "report"].includes(category)) return invalid(response, "문의 유형이 올바르지 않습니다");
    const row = database.prepare(`INSERT INTO support_tickets(id, user_id, category, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)
      RETURNING id, category, title, body, status, created_at AS createdAt`).get(randomUUID(), request.user.id, category, title, body, nowIso());
    response.status(201).json(row);
  });

  return router;
}
