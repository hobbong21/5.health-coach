// g-pass.site 운영본(Connect-pass)에만 있던 API를 같은 계약으로 제공한다.
//   /api/certs(증명서 + DID/VC), /api/contacts/kakao-friends·kakao/memo(카카오),
//   /api/payments(포트원), /api/trust/me(신뢰 점수), /api/health(건강정보),
//   /api/notices(공지), /api/genetics(유전 상담, Anthropic API)
// 운영본과 다르게 한 부분(보안)은 해당 위치에 적었다. 요약은 docs/ops/REPLACEMENT_PLAN.md.
import { AI_MODEL, aiConfigured, askClaude } from "./coach.mjs";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";
import { Router } from "express";
import { activateSubscription } from "./guardian.mjs";
import { database } from "../db/database.mjs";
import { auth, fail, invalid, nowIso, rateLimit } from "../auth/core.mjs";
import { familyRisk, latestVitals, medicationsToday, screenings, todayKst, upcomingAppointments, VITAL_TYPES } from "./care.mjs";

const production = process.env.NODE_ENV === "production";
const text = (value) => (typeof value === "string" ? value.trim() : "");
const parse = (value) => { try { return JSON.parse(value); } catch { return null; } };
const scale = process.env.NODE_ENV === "test" ? 100 : 1;
const limit = (name, max, windowMs = 60_000) => rateLimit({ max: max * scale, windowMs, key: (request) => `${name}:${request.user?.id ?? request.ip}` });

// ---------- did:key (Ed25519 공개키로 만드는 자기증명 DID, 운영본 did-key.util과 같은 형식) ----------
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes) {
  const digits = [0];
  for (const byte of bytes) {
    let carry = byte;
    for (let index = 0; index < digits.length; index += 1) {
      carry += digits[index] * 256;
      digits[index] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) { digits.push(carry % 58); carry = Math.floor(carry / 58); }
  }
  let zeros = 0;
  for (const byte of bytes) { if (byte === 0) zeros += 1; else break; }
  return "1".repeat(zeros) + digits.reverse().map((digit) => BASE58[digit]).join("");
}
const didFromPublicKey = (publicKey) => `did:key:z${base58(Buffer.concat([Buffer.from([0xed, 0x01]), Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url")]))}`;
const generateDidKey = () => didFromPublicKey(generateKeyPairSync("ed25519").publicKey);

// VC 서명 비밀: VC_SIGNING_SECRET. 없으면 운영본처럼 개발용 값으로 서명하고 demo=true로 알린다.
// 운영본과 다른 점: 운영에서 미설정이면 공개된 기본 문자열 대신 JWT 비밀에서 파생한 값을 쓴다(위조 방지).
const VC_SECRET = process.env.VC_SIGNING_SECRET
  || (process.env.JWT_ACCESS_SECRET ? createHash("sha256").update(`gpass-vc:${process.env.JWT_ACCESS_SECRET}`).digest("hex") : "dev-only-vc-signing-secret-change-me");
const VC_DEMO = !process.env.VC_SIGNING_SECRET;
// 발급자 DID: 운영본은 재시작마다 바뀐다. 여기서는 서명 비밀에서 키를 파생해 재시작해도 같게 둔다.
const ISSUER_DID = didFromPublicKey(createPublicKey(createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), createHash("sha256").update(`gpass-vc-issuer:${VC_SECRET}`).digest()]),
  format: "der", type: "pkcs8",
})));
const GROUP_TYPE_LABEL = { family: "Family", club: "Club", class: "Class", company: "Company" };

export function issueCertificateVc(certificate) {
  const subjectDid = generateDidKey();
  const vcJwt = jwt.sign({
    sub: subjectDid,
    iss: ISSUER_DID,
    jti: `urn:gpass:cert:${certificate.id}`,
    vc: {
      "@context": ["https://www.w3.org/ns/credentials/v2"],
      type: ["VerifiableCredential", "GroupMembershipCredential"],
      issuer: ISSUER_DID,
      credentialSubject: {
        id: subjectDid,
        groupType: GROUP_TYPE_LABEL[certificate.kind] || certificate.kind,
        role: "Owner",
        verifiedSince: certificate.issued_at.slice(0, 10),
      },
    },
  }, VC_SECRET, { algorithm: "HS256" });
  return { did: subjectDid, vcJwt };
}

// ---------- 증명서 ----------
const CERT_KINDS = new Set(["family", "club", "class", "company"]);
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/u;

function serializeCert(row) {
  const members = parse(row.members) ?? [];
  return {
    id: row.id, kind: row.kind, title: row.title, customTitle: row.custom_title, customImage: row.custom_image,
    issuedAt: row.issued_at, did: row.did ?? null, hasVc: Boolean(row.vc_jwt),
    members: members.map((member) => {
      // 헬스케어커넥트 화면(/api/certificates)으로 만든 증명서는 id가 사용자 id다.
      const targetUserId = member.targetUserId !== undefined ? member.targetUserId : (member.confirmed ? member.id : null);
      return {
        id: member.memberId ?? member.id, name: member.name, gender: member.gender ?? null, relation: member.relation ?? null,
        confirmed: Boolean(member.confirmed), registered: Boolean(targetUserId), targetUserId: targetUserId ?? null,
      };
    }),
  };
}

function validateCert(body) {
  const { kind, title, customTitle, customImage, members } = body ?? {};
  if (!CERT_KINDS.has(kind)) return "증명서 종류는 family·club·class·company 중 하나입니다";
  if (typeof title !== "string" || title.length > 120) return "제목은 120자 이하입니다";
  if (customTitle !== undefined && customTitle !== null && (typeof customTitle !== "string" || customTitle.length > 120)) return "사용자 제목은 120자 이하입니다";
  if (customImage !== undefined && customImage !== null && customImage !== ""
    && (typeof customImage !== "string" || customImage.length > 350_000 || !IMAGE_DATA_URL.test(customImage)))
    return "사진은 256킬로바이트 이하의 이미지 파일만 쓸 수 있습니다";
  if (!Array.isArray(members) || members.length > 200) return "구성원 목록이 필요합니다";
  for (const member of members) {
    if (typeof member?.name !== "string" || member.name.length > 60) return "구성원 이름은 60자 이하입니다";
    if (member.gender !== undefined && (typeof member.gender !== "string" || member.gender.length > 20)) return "성별 형식이 올바르지 않습니다";
    if (member.relation !== undefined && (typeof member.relation !== "string" || member.relation.length > 20)) return "관계 형식이 올바르지 않습니다";
    if (member.confirmed !== undefined && typeof member.confirmed !== "boolean") return "confirmed는 true/false입니다";
  }
  return null;
}

// 운영본과 다른 점: 운영본은 구성원 이름을 "전체 가입자" 이름과 맞춰 연결하고 confirmed를 요청값 그대로 저장했다.
// 여기서는 내가 맺고 상대가 수락한 관계 안에서만 이름을 맞추고, 그렇게 맞춰진 사람만 confirmed=true다.
function buildMembers(ownerId, members) {
  const peers = database.prepare(`SELECT DISTINCT u.id, u.display_name FROM relations r
    JOIN users u ON u.id = r.to_user_id AND u.status = 'active'
    WHERE r.from_user_id = ? AND r.status = 'confirmed'`).all(ownerId);
  const byName = new Map();
  for (const peer of peers) if (!byName.has(peer.display_name)) byName.set(peer.display_name, peer.id);
  return members.map((member) => {
    const name = member.name.trim();
    const self = member.relation === "본인";
    const targetUserId = self ? ownerId : byName.get(name) ?? null;
    return {
      memberId: randomUUID(), name, gender: member.gender || null, relation: member.relation || null,
      confirmed: self || Boolean(targetUserId), targetUserId,
    };
  });
}

// ---------- 카카오 ----------
async function fetchKakaoFriends(token) {
  const response = await fetch("https://kapi.kakao.com/v1/api/talk/friends", { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok && Array.isArray(data.elements), status: response.status, data };
}

async function refreshKakaoToken(userId, refreshToken) {
  const key = process.env.KAKAO_REST_API_KEY;
  if (!key || !refreshToken) return null;
  try {
    const form = new URLSearchParams({ grant_type: "refresh_token", client_id: key, refresh_token: refreshToken });
    if (process.env.KAKAO_CLIENT_SECRET) form.set("client_secret", process.env.KAKAO_CLIENT_SECRET);
    const response = await fetch("https://kauth.kakao.com/oauth/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" }, body: form, signal: AbortSignal.timeout(10_000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      process.stderr.write(`[카카오] 토큰 갱신 실패(${response.status}): ${data?.error ?? ""}\n`);
      return null;
    }
    database.prepare("UPDATE users SET kakao_access_token = ?, kakao_refresh_token = COALESCE(?, kakao_refresh_token), kakao_token_expires_at = ? WHERE id = ?")
      .run(data.access_token, data.refresh_token ?? null, data.expires_in ? new Date(Date.now() + data.expires_in * 1000).toISOString() : null, userId);
    return data.access_token;
  } catch (error) {
    process.stderr.write(`[카카오] 토큰 갱신 오류: ${error.message}\n`);
    return null;
  }
}

function confirmedTargets(ownerId, ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Set();
  return new Set(database.prepare(`SELECT to_user_id FROM relations WHERE from_user_id = ? AND status = 'confirmed'
    AND to_user_id IN (${unique.map(() => "?").join(",")})`).all(ownerId, ...unique).map((row) => row.to_user_id));
}

const upsertLink = database.prepare(`INSERT INTO contact_links(id, owner_user_id, target_user_id, hashed_phone, display_name, created_at)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(owner_user_id, hashed_phone) DO UPDATE SET display_name = excluded.display_name, target_user_id = excluded.target_user_id`);

// 운영본 진단 문구 그대로
function kakaoDiagnostic(result) {
  const code = result.data?.code;
  let reason = "kakao_error";
  let hint = "카카오 친구목록 API 호출이 거부되었습니다.";
  if (result.status === 401 || code === -401) {
    reason = "token_expired";
    hint = "카카오 토큰이 만료됐고 갱신에도 실패했습니다. 카카오로 다시 로그인해 주세요.";
  } else if (code === -402 || /insufficient scope/iu.test(result.data?.msg || "")) {
    reason = "insufficient_scope";
    hint = "로그인 시 \"카카오톡 친구 목록(friends)\" 동의를 받지 못했습니다. 카카오로 다시 로그인하며 친구목록에 동의해 주세요.";
  } else if (code === -603 || result.status === 403) {
    reason = "app_not_authorized";
    hint = "앱에 친구목록 권한이 없습니다(비즈니스 앱 전환 + 친구목록 검수 승인 필요).";
  }
  return { reason, hint, status: result.status, kakao: { code: result.data?.code, msg: result.data?.msg } };
}

const DEMO_FRIENDS = [
  { id: "k_kim", name: "김민수" }, { id: "k_park", name: "박지영" }, { id: "k_lee", name: "이상호" }, { id: "k_choi", name: "최서연" },
  { id: "k_jung", name: "정수빈" }, { id: "k_han", name: "한지민" }, { id: "k_oh", name: "오세훈" }, { id: "k_yoon", name: "윤다은" },
];

async function kakaoFriends(userId) {
  const me = database.prepare("SELECT kakao_access_token, kakao_refresh_token FROM users WHERE id = ?").get(userId);
  let diagnostic = me?.kakao_access_token ? null : { reason: "no_kakao_token", hint: "카카오로 로그인(연결)한 계정만 친구 목록을 불러올 수 있습니다." };
  if (me?.kakao_access_token) {
    try {
      let result = await fetchKakaoFriends(me.kakao_access_token);
      // 만료(401)면 refresh 토큰으로 한 번 재발급 후 다시 시도
      if (!result.ok && (result.status === 401 || result.data?.code === -401)) {
        const fresh = await refreshKakaoToken(userId, me.kakao_refresh_token);
        if (fresh) result = await fetchKakaoFriends(fresh);
      }
      if (!result.ok) diagnostic = kakaoDiagnostic(result);
      else {
        const elements = result.data.elements;
        const friendIds = elements.map((element) => String(element.id)).filter(Boolean);
        const matched = friendIds.length ? database.prepare(`SELECT id, provider_id, display_name, avatar FROM users
          WHERE provider = 'kakao' AND status = 'active' AND provider_id IN (${friendIds.map(() => "?").join(",")})`).all(...friendIds) : [];
        const byProviderId = new Map(matched.map((user) => [user.provider_id, user]));
        database.transaction(() => elements.forEach((element) => {
          const user = byProviderId.get(String(element.id));
          upsertLink.run(randomUUID(), userId, user?.id ?? null, `kakao:${element.id}`, element.profile_nickname || null, nowIso());
        }))();
        const confirmed = confirmedTargets(userId, matched.map((user) => user.id));
        const friends = elements.map((element) => {
          const user = byProviderId.get(String(element.id));
          return {
            id: String(element.id), name: element.profile_nickname || user?.display_name || "친구",
            avatar: element.profile_thumbnail_image || user?.avatar || null, registered: Boolean(user), userId: user?.id ?? null,
            hashedPhone: `kakao:${element.id}`, relationConfirmed: user ? confirmed.has(user.id) : false,
          };
        });
        return { source: "kakao", count: friends.length, matched: friends.filter((friend) => friend.registered).length, friends };
      }
    } catch (error) {
      diagnostic = { reason: "exception", hint: "카카오 API 호출 중 오류가 발생했습니다.", kakao: { msg: error.message } };
    }
  }
  // 운영본과 다른 점: 운영에서는 가짜 친구 8명을 보여 주지 않고 빈 목록과 실패 사유만 준다.
  if (production) return { source: "kakao", count: 0, matched: 0, friends: [], ...(diagnostic ? { diagnostic } : {}) };
  const users = database.prepare(`SELECT id, display_name, avatar FROM users WHERE status = 'active'
    AND display_name IN (${DEMO_FRIENDS.map(() => "?").join(",")})`).all(...DEMO_FRIENDS.map((friend) => friend.name));
  const byName = new Map(users.map((user) => [user.display_name, user]));
  const confirmed = confirmedTargets(userId, users.map((user) => user.id));
  const friends = DEMO_FRIENDS.map((friend) => {
    const user = byName.get(friend.name);
    return { id: friend.id, name: friend.name, avatar: user?.avatar ?? null, registered: Boolean(user), userId: user?.id ?? null,
      hashedPhone: `kakaodemo:${friend.id}`, relationConfirmed: user ? confirmed.has(user.id) : false };
  });
  database.transaction(() => friends.forEach((friend) => upsertLink.run(randomUUID(), userId, friend.userId, friend.hashedPhone, friend.name, nowIso())))();
  return { source: "kakao-demo", count: friends.length, matched: friends.filter((friend) => friend.registered).length, friends, ...(diagnostic ? { diagnostic } : {}) };
}

async function kakaoMemo(userId, message) {
  const me = database.prepare("SELECT kakao_access_token FROM users WHERE id = ?").get(userId);
  if (!me?.kakao_access_token) return { ok: false, reason: "no_kakao_token", message: "카카오 로그인(연결) 후 이용해 주세요" };
  const template = {
    object_type: "text",
    text: message || "G-PASS 카카오톡 메시지 API 연동 테스트 메시지입니다.",
    link: { web_url: "https://g-pass.site", mobile_web_url: "https://g-pass.site" },
    button_title: "앱에서 열기",
  };
  try {
    const response = await fetch("https://kapi.kakao.com/v2/api/talk/memo/default/send", {
      method: "POST",
      headers: { Authorization: `Bearer ${me.kakao_access_token}`, "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
      body: new URLSearchParams({ template_object: JSON.stringify(template) }),
      signal: AbortSignal.timeout(10_000),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && (data.result_code === 0 || data.result_code === undefined)) return { ok: true, source: "kakao", result: data };
    return { ok: false, reason: "kakao_error", status: response.status, result: data };
  } catch (error) {
    return { ok: false, reason: "exception", message: error.message };
  }
}

// ---------- 결제(포트원) ----------
// 금액은 서버가 정한다. 지금은 결제 인프라 확인용 시험 품목만 있다(운영본과 같음).
const PRICE_TABLE = {
  test_charge: { amount: 1000, orderName: "결제 테스트 (1,000원)" },
  monitor_monthly: { amount: 5500, orderName: "헬스케어커넥트 안심 케어 1개월 (5,500원)" },
  monitor_yearly: { amount: 55000, orderName: "헬스케어커넥트 안심 케어 1년 (55,000원, 2개월 할인)" },
};
const MONITOR_ITEMS = new Set(["monitor_monthly", "monitor_yearly"]);
const portoneConfigured = () => Boolean(process.env.PORTONE_STORE_ID && process.env.PORTONE_API_SECRET);
const paymentConfig = () => ({
  configured: portoneConfigured(),
  storeId: process.env.PORTONE_STORE_ID || null,
  channelKey: process.env.PORTONE_CHANNEL_KEY || null,
});
const serializePayment = (row) => ({
  id: row.id, paymentId: row.payment_id, itemType: row.item_type, orderName: row.order_name, amount: row.amount,
  status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
});

// ---------- 신뢰 점수 T = (1-α)·baseline + α·networkReputation (운영본 trust.service와 같은 식) ----------
const KIND_WEIGHT = { family: 1.0, class: 0.8, friend: 0.6 };
const DEFAULT_WEIGHT = 0.8;
const ALPHA = 0.6;
const LAMBDA = Math.LN2 / (365 * 24 * 60 * 60 * 1000);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const baseline = (phoneVerified, certCount) => clamp(40 + (phoneVerified ? 20 : 0) + Math.min(certCount, 3) * 10, 0, 100);
const round2 = (value) => Math.round(value * 100) / 100;

function trustScore(user) {
  const certCount = database.prepare("SELECT COUNT(*) AS count FROM certificates WHERE user_id = ?").get(user.id).count;
  const base = baseline(Boolean(user.phone_verified), certCount);
  const endorsements = database.prepare(`SELECT r.kind, r.confirmed_at, u.phone_verified FROM relations r
    JOIN users u ON u.id = r.from_user_id WHERE r.to_user_id = ? AND r.status = 'confirmed'`).all(user.id);
  const now = Date.now();
  let network = 0;
  for (const endorsement of endorsements) {
    const age = endorsement.confirmed_at ? now - Date.parse(endorsement.confirmed_at) : 0;
    network += baseline(Boolean(endorsement.phone_verified), 0) * (KIND_WEIGHT[endorsement.kind] ?? DEFAULT_WEIGHT) * Math.exp(-LAMBDA * age);
  }
  return {
    baseline: base, networkReputation: round2(network), alpha: ALPHA,
    trustScore: round2(clamp((1 - ALPHA) * base + ALPHA * network, 0, 100)), endorserCount: endorsements.length,
  };
}

// ---------- 건강정보 ----------
const HEALTH_FIELDS = [
  ["blood", "blood", 20], ["sex", "sex", 10], ["height", "height", 10], ["weight", "weight", 10], ["birth", "birth", 10],
  ["allergy", "allergy", 500], ["meds", "meds", 500], ["cond", "cond", 500],
  ["emgName", "emg_name", 60], ["emgRel", "emg_rel", 30], ["emgPhone", "emg_phone", 30],
];
const serializeHealth = (row) => (row ? { ...Object.fromEntries(HEALTH_FIELDS.map(([key, column]) => [key, row[column]])), updatedAt: row.updated_at } : null);

// ---------- 공지 관리자 키 ----------
// 운영본과 다른 점: 기본값 '1234'를 쓰지 않는다. 운영에서는 ADMIN_KEY가 없으면 관리자 기능을 막는다.
export function adminAllowed(key) {
  const expected = process.env.ADMIN_KEY || (production ? "" : "1234");
  if (!expected || typeof key !== "string" || !key) return false;
  const a = createHash("sha256").update(key).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

// ---------- 유전 상담(Anthropic API, AI 컨설턴트와 같은 연결 · 같은 동의) ----------
const GENETICS_DISCLAIMER = "이 정보는 참고용이며 의학적 진단이 아닙니다. 정확한 평가는 의료기관·유전 상담 전문가와 상의하세요.";

function geneticsPrompt(input) {
  const self = text(input.self);
  const members = Array.isArray(input.members) ? input.members : [];
  const concern = text(input.concern);
  if (input.mode === "self" || (self && !members.length)) {
    return {
      system: "당신은 개인의 기본 건강정보(혈액형·성별·신장·체중·알레르기·복용약·기저질환 등)를 바탕으로 "
        + "건강 관리 방향을 알기 쉽게 안내하는 건강 정보 도우미입니다. 진단이 아니라, 주의해서 볼 지표와 "
        + "생활습관·검진 권장 사항을 한국어로 간결히 정리하세요. 마지막에 의료진 상담이 필요하다고 안내하고 단정적 표현을 피하세요.",
      user: `아래는 한 사용자의 건강정보입니다.\n\n${self || "(입력된 건강정보 없음)"}\n\n`
        + (concern ? `사용자 관심사: ${concern}\n\n` : "")
        + "이 건강정보를 바탕으로 살펴볼 만한 건강 지표와 생활습관·검진 권장 사항을 4~6개 항목으로 정리해 주세요.",
    };
  }
  const family = members.filter((member) => member && (member.relation || member.conditions))
    .map((member) => `- ${member.relation || "가족"}${member.gender ? `(${member.gender})` : ""}: ${member.conditions || "특이사항 미입력"}`)
    .join("\n");
  return {
    system: "당신은 가족력(혈연 관계) 정보를 바탕으로 유전 질환의 일반적 위험 요인을 알기 쉽게 설명하는 건강 정보 도우미입니다. "
      + "진단을 내리지 말고, 가능성 있는 유전·가족력 관련 질환 카테고리, 주의해서 볼 지표, 권장되는 검진/상담 방향을 한국어로 간결히 정리하세요. "
      + "반드시 마지막에 의료진 상담이 필요하다는 점을 안내하고, 단정적 표현을 피하세요.",
    user: `아래는 한 사용자의 가족 구성원 병력 정보입니다.\n\n${family || "(입력된 가족력 정보 없음)"}\n\n`
      + (concern ? `사용자 관심사: ${concern}\n\n` : "")
      + "이 가족력에서 살펴볼 만한 유전·가족력 관련 질환과 권장 검진 방향을 4~6개 항목으로 정리해 주세요.",
  };
}

function validateGenetics(body) {
  const { members, self, mode, concern } = body ?? {};
  if (members !== undefined && (!Array.isArray(members) || members.length > 50)) return "가족 구성원 목록 형식이 올바르지 않습니다";
  for (const member of members ?? []) {
    for (const [key, max] of [["relation", 40], ["gender", 20], ["conditions", 300]])
      if (member?.[key] !== undefined && (typeof member[key] !== "string" || member[key].length > max)) return "가족 구성원 정보가 너무 깁니다";
  }
  if (self !== undefined && (typeof self !== "string" || self.length > 500)) return "건강정보 요약은 500자 이하입니다";
  if (mode !== undefined && !["family", "self"].includes(mode)) return "mode는 family 또는 self입니다";
  if (concern !== undefined && (typeof concern !== "string" || concern.length > 300)) return "관심사는 300자 이하입니다";
  return null;
}

/** 닥터 메시지 한 건을 저장하고 받는 사람에게 바로 알린다(관리자 보내기 · 바이탈 이상 자동 메시지 공용). */
export function pushConsultantMessage(io, userId, kind, title, body) {
  const row = database.prepare("INSERT INTO consultant_messages(id, user_id, kind, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *")
    .get(randomUUID(), userId, kind, title || null, body, nowIso());
  const message = { id: row.id, kind: row.kind, title: row.title, body: row.body, createdAt: row.created_at, readAt: row.read_at };
  io?.to(`user:${userId}`).emit("consultant:message", message);
  return message;
}

// io: 닥터 메시지를 받는 사람에게 바로 알린다(user:<id> 방).
export function createPassServicesRouter({ io } = {}) {
  const router = Router();

  // ---------- 증명서 /api/certs ----------
  router.post("/certs", auth, (request, response) => {
    const problem = validateCert(request.body);
    if (problem) return invalid(response, problem);
    const { kind, title, customTitle, customImage, members } = request.body;
    if (kind === "family" && database.prepare("SELECT 1 FROM certificates WHERE user_id = ? AND kind = 'family'").get(request.user.id))
      return fail(response, 409, "conflict", "가족증은 계정당 1개만 생성할 수 있습니다");
    const row = database.transaction(() => {
      const created = database.prepare(`INSERT INTO certificates(id, user_id, kind, title, custom_title, custom_image, members, issued_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
        .get(randomUUID(), request.user.id, kind, title, customTitle || null, customImage || null, JSON.stringify(buildMembers(request.user.id, members)), nowIso());
      const { did, vcJwt } = issueCertificateVc(created);
      return database.prepare("UPDATE certificates SET did = ?, vc_jwt = ? WHERE id = ? RETURNING *").get(did, vcJwt, created.id);
    })();
    response.status(201).json(serializeCert(row));
  });
  router.get("/certs", auth, (request, response) => {
    const kind = typeof request.query.kind === "string" && request.query.kind ? request.query.kind : null;
    const rows = database.prepare("SELECT * FROM certificates WHERE user_id = ? AND (? IS NULL OR kind = ?) ORDER BY issued_at DESC")
      .all(request.user.id, kind, kind);
    response.json(rows.map(serializeCert));
  });
  router.get("/certs/:id/vc", auth, (request, response) => {
    const row = database.prepare("SELECT * FROM certificates WHERE id = ?").get(request.params.id);
    if (!row) return fail(response, 404, "not_found", "증명서 없음");
    if (row.user_id !== request.user.id) return fail(response, 403, "forbidden", "권한 없음");
    if (!row.vc_jwt) return fail(response, 404, "not_found", "발급된 VC가 없습니다");
    response.json({ did: row.did, vcJwt: row.vc_jwt, vc: jwt.decode(row.vc_jwt), demo: VC_DEMO });
  });
  router.patch("/certs/:id", auth, (request, response) => {
    const row = database.prepare("SELECT * FROM certificates WHERE id = ?").get(request.params.id);
    if (!row) return fail(response, 404, "not_found", "증명서 없음");
    if (row.user_id !== request.user.id) return fail(response, 403, "forbidden", "권한 없음");
    const problem = validateCert({ ...request.body, kind: request.body?.kind ?? row.kind });
    if (problem) return invalid(response, problem);
    const { title, customTitle, customImage, members } = request.body;
    const updated = database.prepare("UPDATE certificates SET title = ?, custom_title = ?, custom_image = ?, members = ? WHERE id = ? RETURNING *")
      .get(title, customTitle || null, customImage || null, JSON.stringify(buildMembers(request.user.id, members)), row.id);
    response.json(serializeCert(updated));
  });
  router.delete("/certs/:id", auth, (request, response) => {
    const row = database.prepare("SELECT user_id FROM certificates WHERE id = ?").get(request.params.id);
    if (!row) return fail(response, 404, "not_found", "증명서 없음");
    if (row.user_id !== request.user.id) return fail(response, 403, "forbidden", "권한 없음");
    database.prepare("DELETE FROM certificates WHERE id = ?").run(request.params.id);
    response.json({ ok: true });
  });

  // ---------- 카카오 친구·메시지 ----------
  router.get("/contacts/kakao-friends", auth, async (request, response, next) => {
    try { response.json(await kakaoFriends(request.user.id)); } catch (error) { next(error); }
  });
  router.post("/contacts/kakao/memo", auth, limit("kakao-memo", 10), async (request, response, next) => {
    try {
      const message = typeof request.body?.text === "string" ? request.body.text.slice(0, 200) : undefined;
      response.status(201).json(await kakaoMemo(request.user.id, message));
    } catch (error) { next(error); }
  });

  // ---------- 결제 ----------
  router.get("/payments/config", auth, (_request, response) => response.json(paymentConfig()));
  router.get("/payments", auth, (request, response) => {
    response.json(database.prepare("SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 50").all(request.user.id).map(serializePayment));
  });
  router.post("/payments/prepare", auth, limit("pay-prepare", 10), (request, response) => {
    const itemType = request.body?.itemType;
    if (typeof itemType !== "string" || itemType.length > 60) return invalid(response, "itemType이 필요합니다");
    const item = PRICE_TABLE[itemType];
    if (!item) return invalid(response, "알 수 없는 상품입니다");
    if (!process.env.PORTONE_STORE_ID && production) return invalid(response, "결제가 설정되지 않았습니다");
    const paymentId = `payment_${randomUUID()}`;
    const now = nowIso();
    database.prepare(`INSERT INTO payments(id, user_id, payment_id, item_type, order_name, amount, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).run(randomUUID(), request.user.id, paymentId, itemType, item.orderName, item.amount, now, now);
    response.json({ paymentId, amount: item.amount, orderName: item.orderName, ...paymentConfig() });
  });
  router.post("/payments/verify", auth, limit("pay-verify", 10), async (request, response, next) => {
    try {
      const paymentId = request.body?.paymentId;
      if (typeof paymentId !== "string" || paymentId.length > 120) return invalid(response, "paymentId가 필요합니다");
      const row = database.prepare("SELECT * FROM payments WHERE payment_id = ?").get(paymentId);
      if (!row) return fail(response, 404, "not_found", "결제 정보를 찾을 수 없습니다");
      if (row.user_id !== request.user.id) return fail(response, 403, "forbidden", "권한 없음");
      if (row.status !== "pending") return response.json(serializePayment(row));
      const update = database.prepare("UPDATE payments SET status = ?, raw_response = ?, updated_at = ? WHERE payment_id = ? RETURNING *");
      if (!portoneConfigured()) {
        // 운영본과 다른 점: 운영본은 키가 없으면 운영에서도 결제를 승인 처리했다. 여기서는 개발 환경에서만 승인한다.
        if (production) return invalid(response, "결제가 설정되지 않았습니다");
        const demoPaid = update.get("paid", JSON.stringify({ demo: true }), nowIso(), paymentId);
        if (MONITOR_ITEMS.has(demoPaid.item_type)) activateSubscription(demoPaid.user_id, paymentId, demoPaid.item_type);
        return response.json(serializePayment(demoPaid));
      }
      const portone = await fetch(`https://api.portone.io/payments/${encodeURIComponent(paymentId)}`, {
        headers: { Authorization: `PortOne ${process.env.PORTONE_API_SECRET}` }, signal: AbortSignal.timeout(10_000),
      });
      const payment = await portone.json().catch(() => ({}));
      const paid = portone.ok && payment?.status === "PAID" && payment?.amount?.total === row.amount;
      if (!paid) process.stderr.write(`[결제] 검증 실패 paymentId=${paymentId} status=${payment?.status} amount=${payment?.amount?.total}\n`);
      const updated = update.get(paid ? "paid" : "failed", JSON.stringify(payment).slice(0, 8000), nowIso(), paymentId);
      if (paid && MONITOR_ITEMS.has(updated.item_type)) activateSubscription(updated.user_id, paymentId, updated.item_type);
      response.json(serializePayment(updated));
    } catch (error) { next(error); }
  });

  // ---------- 신뢰 점수 ----------
  router.get("/trust/me", auth, (request, response) => response.json(trustScore(request.user)));

  // ---------- 건강정보 ----------
  router.get("/health", auth, (request, response) => {
    response.json({ ok: true, health: serializeHealth(database.prepare("SELECT * FROM health_info WHERE user_id = ?").get(request.user.id)) });
  });
  router.put("/health", auth, (request, response) => {
    const body = request.body ?? {};
    for (const [key, , max] of HEALTH_FIELDS)
      if (body[key] !== undefined && body[key] !== null && (typeof body[key] !== "string" || body[key].length > max)) return invalid(response, `${key}는 ${max}자 이하 문자열입니다`);
    const values = HEALTH_FIELDS.map(([key]) => (typeof body[key] === "string" ? body[key].trim() : undefined));
    const now = nowIso();
    const existing = database.prepare("SELECT * FROM health_info WHERE user_id = ?").get(request.user.id);
    let row;
    if (existing) {
      // 보내지 않은 항목은 그대로 둔다(운영본 upsert와 같음).
      const sets = HEALTH_FIELDS.map(([, column], index) => (values[index] === undefined ? null : `${column} = ?`)).filter(Boolean);
      row = database.prepare(`UPDATE health_info SET ${[...sets, "updated_at = ?"].join(", ")} WHERE user_id = ? RETURNING *`)
        .get(...values.filter((value) => value !== undefined), now, request.user.id);
    } else {
      row = database.prepare(`INSERT INTO health_info(id, user_id, ${HEALTH_FIELDS.map(([, column]) => column).join(", ")}, created_at, updated_at)
        VALUES (?, ?, ${HEALTH_FIELDS.map(() => "?").join(", ")}, ?, ?) RETURNING *`)
        .get(randomUUID(), request.user.id, ...values.map((value) => value ?? null), now, now);
    }
    response.json({ ok: true, health: serializeHealth(row) });
  });

  // ---------- 가족 건강정보 공유 ----------
  // 공유하는 항목: 혈액형·성별·키·몸무게·알레르기·복용약·기저질환. 생년월일과 비상 연락처(다른 사람의 번호)는 공유하지 않는다.
  const SHARED_HEALTH = [["blood", "blood"], ["sex", "sex"], ["height", "height"], ["weight", "weight"], ["allergy", "allergy"], ["meds", "meds"], ["cond", "cond"]];
  const isFamily = database.prepare(`SELECT 1 FROM relations WHERE kind = 'family' AND status = 'confirmed'
    AND ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?)) LIMIT 1`);
  const family = (a, b) => Boolean(isFamily.get(a, b, b, a));
  // 내가 공유를 켠 가족(지금도 수락된 가족인 사람만).
  router.get("/health/shares", auth, (request, response) => {
    const rows = database.prepare("SELECT viewer_user_id, created_at FROM health_shares WHERE owner_user_id = ?").all(request.user.id);
    response.json({ ok: true, shares: rows.filter((row) => family(request.user.id, row.viewer_user_id)).map((row) => ({ userId: row.viewer_user_id, since: row.created_at })) });
  });
  router.put("/health/shares/:userId", auth, limit("health-share", 60), (request, response) => {
    const viewer = request.params.userId;
    const share = request.body?.share;
    if (typeof share !== "boolean") return invalid(response, "share는 true 또는 false입니다");
    if (!share) {
      database.prepare("DELETE FROM health_shares WHERE owner_user_id = ? AND viewer_user_id = ?").run(request.user.id, viewer);
      return response.json({ ok: true, share: false });
    }
    if (viewer === request.user.id) return invalid(response, "나에게는 공유할 수 없습니다");
    if (!family(request.user.id, viewer)) return fail(response, 403, "forbidden", "수락된 가족에게만 공유할 수 있습니다");
    database.prepare("INSERT OR IGNORE INTO health_shares(owner_user_id, viewer_user_id, created_at) VALUES (?, ?, ?)").run(request.user.id, viewer, nowIso());
    response.json({ ok: true, share: true });
  });
  // 나에게 공유한 가족의 건강정보(관계가 끊긴 사람은 빼고).
  router.get("/health/family", auth, (request, response) => {
    const rows = database.prepare(`SELECT s.owner_user_id, s.created_at AS shared_at, u.display_name, u.avatar, h.*
      FROM health_shares s JOIN users u ON u.id = s.owner_user_id LEFT JOIN health_info h ON h.user_id = s.owner_user_id
      WHERE s.viewer_user_id = ? ORDER BY u.display_name`).all(request.user.id);
    response.json({
      ok: true,
      members: rows.filter((row) => family(request.user.id, row.owner_user_id)).map((row) => ({
        user: { id: row.owner_user_id, name: row.display_name, avatar: row.avatar ?? null },
        sharedAt: row.shared_at,
        health: row.updated_at ? { ...Object.fromEntries(SHARED_HEALTH.map(([key, column]) => [key, row[column] ?? null])), updatedAt: row.updated_at } : null,
      })),
    });
  });

  // ---------- AI 컨설턴트 닥터 ----------
  // checks: 지금 서버에 있는 사실로만 만든 상태 확인(규칙 기반, 저장하지 않음).
  // messages: 닥터가 보낸 추천·상태 메시지(consultant_messages). 지금은 운영자가 x-admin-key로 보낸다.
  const consultantMessage = (row) => ({ id: row.id, kind: row.kind, title: row.title, body: row.body, createdAt: row.created_at, readAt: row.read_at });
  router.get("/consultant", auth, (request, response) => {
    const me = request.user.id;
    const health = database.prepare("SELECT * FROM health_info WHERE user_id = ?").get(me);
    const familyCount = database.prepare(`SELECT COUNT(DISTINCT CASE WHEN from_user_id = ? THEN to_user_id ELSE from_user_id END) AS n FROM relations
      WHERE kind = 'family' AND status = 'confirmed' AND (from_user_id = ? OR to_user_id = ?)`).get(me, me, me).n;
    const sharingCount = database.prepare("SELECT viewer_user_id FROM health_shares WHERE owner_user_id = ?").all(me).filter((row) => family(me, row.viewer_user_id)).length;
    const sharedToMe = database.prepare("SELECT owner_user_id FROM health_shares WHERE viewer_user_id = ?").all(me).filter((row) => family(me, row.owner_user_id)).length;
    const filled = (key) => Boolean(health?.[key]?.trim?.());
    const checks = [];
    if (!health || !["blood", "allergy", "meds", "cond"].some(filled)) {
      checks.push({ id: "health-missing", level: "action", title: "건강정보를 입력해 주세요", body: "혈액형·알레르기·복용약·기저질환을 적어 두면 응급 상황과 상담에 쓸 수 있습니다.", action: "health" });
    } else {
      const days = Math.floor((Date.now() - Date.parse(health.updated_at)) / 86_400_000);
      if (days >= 180) checks.push({ id: "health-old", level: "action", title: "건강정보를 확인해 주세요", body: `마지막으로 저장한 지 ${days}일이 지났습니다. 복용약이나 질환이 바뀌었는지 확인해 주세요.`, action: "health" });
      else checks.push({ id: "health-ok", level: "ok", title: "건강정보가 최신입니다", body: `${days === 0 ? "오늘" : `${days}일 전`} 저장했습니다.` });
    }
    if (!filled("emg_name") && !filled("emg_phone")) checks.push({ id: "emergency-missing", level: "action", title: "비상 연락처가 없습니다", body: "응급 상황에 연락할 사람을 등록해 주세요.", action: "health" });
    if (familyCount === 0) checks.push({ id: "family-none", level: "action", title: "가족을 연결해 주세요", body: "가족 관계가 있어야 가족력 기반 유전 위험 상담과 건강정보 공유를 쓸 수 있습니다.", action: "family" });
    else {
      checks.push({ id: "family", level: "ok", title: `수락된 가족 ${familyCount}명`, body: sharedToMe ? `그중 ${sharedToMe}명이 나에게 건강정보를 공유하고 있습니다.` : "아직 나에게 건강정보를 공유한 가족은 없습니다." });
      if (sharingCount === 0) checks.push({ id: "share-none", level: "info", title: "내 건강정보를 가족과 공유해 보세요", body: "공유를 켠 가족에게만 혈액형·알레르기·복용약 같은 정보가 보입니다.", action: "share" });
    }
    // 건강 관리 기록(바이탈 · 복약 · 예약 · 가족 병력 · 일지 · 검진)에서 나온 확인.
    for (const vital of latestVitals(me)) {
      if (["high", "low"].includes(vital.assessment.level) && vital.type !== "weight")
        checks.push({ id: `vital-${vital.type}`, level: "action", title: `최근 ${VITAL_TYPES[vital.type].label}: ${vital.assessment.label}`, body: `${vital.type === "bp" ? `${vital.systolic}/${vital.diastolic}` : vital.value} ${vital.unit} · 다시 재 보고 계속 이 범위면 의료진과 상담하세요.`, action: "vitals" });
    }
    const meds = medicationsToday(me);
    if (meds.missed > 0) checks.push({ id: "meds-missed", level: "action", title: `오늘 아직 체크하지 않은 복약 ${meds.missed}회`, body: meds.doses.filter((dose) => dose.due && !dose.takenAt).map((dose) => `${dose.slot} ${dose.name}`).join(", "), action: "meds" });
    else if (meds.total > 0) checks.push({ id: "meds-ok", level: "ok", title: `오늘 복약 ${meds.taken}/${meds.total}`, body: "지금 시각까지 먹어야 할 약은 모두 체크했습니다." });
    const soon = upcomingAppointments(me, 3)[0];
    if (soon) checks.push({ id: "appointment-soon", level: "info", title: "다가오는 진료 예약", body: `${soon.at.slice(0, 10)} ${soon.hospital}${soon.department ? ` ${soon.department}` : ""}${soon.purpose ? ` · ${soon.purpose}` : ""}`, action: "appointments" });
    for (const entry of familyRisk(me).filter((item) => item.level === "consult"))
      checks.push({ id: `family-${entry.condition}`, level: "action", title: `가족력: ${entry.condition}`, body: `1차 가족 ${entry.counts.first}명에게 같은 병력이 있습니다. 유전 상담이나 검진 시기를 의료진과 상의해 보세요.`, action: "genetics" });
    const screening = screenings(me);
    if (screening.missing) checks.push({ id: "screening-missing", level: "info", title: "권장 검진을 알려 드릴게요", body: `${screening.missing}을(를) 건강정보에 입력하면 나이·성별에 맞는 국가검진 항목을 보여 드립니다.`, action: "health" });
    if (!database.prepare("SELECT 1 FROM journals WHERE user_id = ? AND date = ?").get(me, todayKst()))
      checks.push({ id: "journal-today", level: "info", title: "오늘 건강 일지를 써 보세요", body: "컨디션·수면·운동을 적어 두면 변화를 함께 볼 수 있습니다.", action: "journal" });
    const messages = database.prepare("SELECT * FROM consultant_messages WHERE user_id = ? ORDER BY created_at DESC LIMIT 50").all(me).map(consultantMessage);
    response.json({ ok: true, checks, messages, unread: messages.filter((message) => !message.readAt).length, ai: { configured: aiConfigured(), model: AI_MODEL } });
  });
  router.patch("/consultant/messages/:id/read", auth, (request, response) => {
    const row = database.prepare("UPDATE consultant_messages SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ? RETURNING *").get(nowIso(), request.params.id, request.user.id);
    if (!row) return fail(response, 404, "not_found", "메시지 없음");
    // 같은 사람의 다른 기기에서도 안 읽음 표시를 맞춘다.
    io?.to(`user:${request.user.id}`).emit("consultant:read", { id: row.id, readAt: row.read_at });
    response.json({ ok: true, message: consultantMessage(row) });
  });
  // 운영자(또는 앞으로 붙일 AI 작업)가 한 사용자에게 메시지를 보낸다.
  router.post("/consultant/messages", limit("consultant", 30), (request, response) => {
    if (!adminAllowed(request.get("x-admin-key"))) return fail(response, 401, "unauthorized", "관리자 인증 실패");
    const { userId, kind = "advice", title, body } = request.body ?? {};
    if (typeof userId !== "string" || !database.prepare("SELECT 1 FROM users WHERE id = ?").get(userId)) return invalid(response, "userId가 올바르지 않습니다");
    if (!["advice", "status", "reminder"].includes(kind)) return invalid(response, "kind는 advice·status·reminder 중 하나입니다");
    if (title !== undefined && title !== null && (typeof title !== "string" || title.length > 80)) return invalid(response, "제목은 80자 이하입니다");
    if (typeof body !== "string" || !body.trim() || body.length > 2000) return invalid(response, "내용은 1~2000자입니다");
    response.status(201).json({ ok: true, message: pushConsultantMessage(io, userId, kind, title?.trim(), body.trim()) });
  });

  // ---------- 공지(읽기는 공개, 쓰기·삭제는 x-admin-key) ----------
  const notice = (row) => ({ id: row.id, title: row.title, body: row.body, createdAt: row.created_at });
  router.get("/notices", (_request, response) => {
    response.json({ ok: true, notices: database.prepare("SELECT * FROM notices WHERE active = 1 ORDER BY created_at DESC LIMIT 30").all().map(notice) });
  });
  router.post("/notices", limit("notice", 20), (request, response) => {
    if (!adminAllowed(request.get("x-admin-key"))) return fail(response, 401, "unauthorized", "관리자 인증 실패");
    const title = request.body?.title;
    const body = request.body?.body;
    if (title !== undefined && title !== null && (typeof title !== "string" || title.length > 60)) return invalid(response, "제목은 60자 이하입니다");
    if (typeof body !== "string" || !body.trim() || body.length > 1000) return invalid(response, "본문은 1~1000자입니다");
    const row = database.prepare("INSERT INTO notices(id, title, body, created_at) VALUES (?, ?, ?, ?) RETURNING *")
      .get(randomUUID(), text(title) || null, body.trim(), nowIso());
    response.status(201).json({ ok: true, notice: notice(row) });
  });
  router.delete("/notices/:id", limit("notice", 20), (request, response) => {
    if (!adminAllowed(request.get("x-admin-key"))) return fail(response, 401, "unauthorized", "관리자 인증 실패");
    database.prepare("DELETE FROM notices WHERE id = ?").run(request.params.id);
    response.json({ ok: true });
  });

  // ---------- 유전 상담(클로즈 베타) ----------
  router.get("/genetics/status", (_request, response) => response.json({ configured: aiConfigured(), model: AI_MODEL }));
  router.post("/genetics/advise", auth, limit("genetics", 10), async (request, response, next) => {
    try {
      const problem = validateGenetics(request.body);
      if (problem) return invalid(response, problem);
      if (!aiConfigured()) return fail(response, 503, "service_unavailable", "혈연기반 유전병 검색이 아직 설정되지 않았습니다 (클로즈 베타).");
      // 사용자가 적은 가족력·건강정보를 AI로 보내므로 AI 컨설턴트와 같은 동의를 받는다.
      if (!database.prepare("SELECT ai_consent_at FROM consultant_settings WHERE user_id = ?").get(request.user.id)?.ai_consent_at)
        return fail(response, 409, "consent_required", "AI 상담에 내 건강 기록을 쓰는 데 먼저 동의해 주세요.");
      const prompt = geneticsPrompt(request.body ?? {});
      const { text: advice, reason } = await askClaude({
        effort: "medium",
        system: [{ type: "text", text: prompt.system }],
        messages: [{ role: "user", content: prompt.user }],
      });
      if (!advice && reason !== "refusal") return fail(response, reason === "rate_limit" ? 429 : 503, "service_unavailable", "유전병 검색 서비스에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
      response.status(201).json({
        advice: advice ?? "이 내용으로는 안내를 드리기 어렵습니다. 가족력과 궁금한 점을 조금 바꿔서 다시 물어봐 주세요.",
        source: "anthropic", model: AI_MODEL, disclaimer: GENETICS_DISCLAIMER,
      });
    } catch (error) { next(error); }
  });

  return router;
}
