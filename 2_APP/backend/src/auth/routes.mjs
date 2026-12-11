// /api/auth/* — g-pass.site 운영본(Connect-pass auth.controller/service)과 같은 계약.
// 문자 인증 가입(이메일 선택), 비밀번호·인증번호·간편번호 로그인, 카카오·구글 로그인과 계정 연결,
// 휴대폰 연결, 토큰 회전, 세션(기기) 관리, 비밀번호 재설정.
// 브라우저 로그인에는 헬스케어커넥트 화면이 쓰는 HttpOnly 세션 쿠키도 함께 준다.
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { Router } from "express";
import { database } from "../db/database.mjs";
import { sendMailOtp, sendSmsOtp } from "../delivery/index.mjs";
import { graph } from "../graph/index.mjs";
import { REQUIRED_CONSENTS, saveConsents } from "../pass/legal.mjs";
import {
  auth, clearCookie, createSession, fail, hash, invalid, issueTokens, normalizePhone, nowIso,
  publicUser, rateLimit, verifyRefreshToken,
} from "./core.mjs";

const production = process.env.NODE_ENV === "production";
const BCRYPT_ROUNDS = Number.parseInt(process.env.PIN_BCRYPT_ROUNDS ?? process.env.GPASS_BCRYPT_ROUNDS ?? "12", 10);
const OTP_TTL_SECONDS = Number.parseInt(process.env.OTP_TTL_SECONDS ?? "180", 10);
const OTP_MAX_ATTEMPTS = Number.parseInt(process.env.OTP_MAX_ATTEMPTS ?? "5", 10);
const OTP_DEMO_CODE = process.env.OTP_DEMO_CODE;
const LOCK_MS = 10 * 60 * 1000;
const PURPOSES = new Set(["login", "register", "reset_pin", "reset_password", "link_phone"]);
// 가입자에게만 실제 코드를 만든다. 미가입이어도 같은 응답을 돌려 계정 유무가 드러나지 않게 한다.
const MEMBER_ONLY_PURPOSES = new Set(["login", "reset_pin", "reset_password"]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const PHONE = /^[0-9+\-\s]{9,20}$/u;
const DEVICE = /^[\w.:-]{1,128}$/u;
const SIX_DIGITS = /^\d{6}$/u;
const dummyHash = bcrypt.hashSync(randomBytes(32).toString("hex"), 10);

const statements = {
  userByEmail: database.prepare("SELECT * FROM users WHERE email = ? COLLATE NOCASE"),
  userByPhone: database.prepare("SELECT * FROM users WHERE phone = ?"),
  userById: database.prepare("SELECT * FROM users WHERE id = ?"),
  userByProvider: database.prepare("SELECT * FROM users WHERE provider = ? AND provider_id = ?"),
  recentCode: database.prepare(`SELECT 1 FROM auth_codes
    WHERE target = ? AND purpose = ? AND consumed_at IS NULL AND created_at > ?`),
  addCode: database.prepare(`INSERT INTO auth_codes(id, channel, target, code_hash, purpose, max_attempts, expires_at, created_at, ip_address)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  latestCode: database.prepare(`SELECT * FROM auth_codes
    WHERE target = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ?
    ORDER BY created_at DESC LIMIT 1`),
  failCode: database.prepare("UPDATE auth_codes SET attempts = attempts + 1 WHERE id = ?"),
  consumeCode: database.prepare("UPDATE auth_codes SET consumed_at = ? WHERE id = ?"),
  pinForDevice: database.prepare(`SELECT device_pins.*, users.status AS user_status FROM device_pins
    JOIN users ON users.id = device_pins.user_id WHERE device_pins.device_id = ?
    ORDER BY device_pins.updated_at DESC LIMIT 1`),
  refresh: database.prepare("SELECT * FROM refresh_tokens WHERE token_hash = ?"),
  revokeRefresh: database.prepare("UPDATE refresh_tokens SET revoked_at = ?, last_used_at = ? WHERE id = ?"),
  revokeAll: database.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL"),
  revokeDevice: database.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL"),
  deleteSession: database.prepare("DELETE FROM sessions WHERE token_hash = ?"),
  deleteUserSessions: database.prepare("DELETE FROM sessions WHERE user_id = ?"),
  sweepCodes: database.prepare("DELETE FROM auth_codes WHERE expires_at <= ?"),
  sweepRefresh: database.prepare("DELETE FROM refresh_tokens WHERE expires_at <= ?"),
};

// 만료된 인증번호와 refresh 토큰은 보관하지 않는다.
setInterval(() => {
  const now = nowIso();
  statements.sweepCodes.run(now);
  statements.sweepRefresh.run(now);
}, 10 * 60 * 1000).unref();

const text = (value) => (typeof value === "string" ? value : "");
const normalizeTarget = (channel, target) => (channel === "sms" ? normalizePhone(target) : target.trim().toLowerCase());
const isTrivialPin = (pin) => /^(.)\1{5}$/u.test(pin) || ["123456", "654321"].includes(pin);
const isWeakPassword = (password) => password.length < 8 || !/[A-Za-z]/u.test(password) || !/[0-9]/u.test(password);
const userByIdentifier = (identifier) => (identifier.includes("@")
  ? statements.userByEmail.get(identifier.toLowerCase())
  : statements.userByPhone.get(normalizePhone(identifier)));

function generateCode() {
  if (OTP_DEMO_CODE && !production) return OTP_DEMO_CODE;
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

// 인증번호 확인. consume=false면 맞는지만 보고 남겨 둔다(입력 즉시 확인용).
// 실패면 [상태, 코드, 메시지], 성공이면 null.
function checkOtp(channel, target, code, purpose, { consume = true } = {}) {
  const record = statements.latestCode.get(normalizeTarget(channel, target), purpose, nowIso());
  if (!record) return [400, "otp_expired", "인증 코드가 만료되었거나 없습니다"];
  if (record.attempts >= record.max_attempts) return [403, "otp_locked", "인증 시도 횟수를 초과했습니다"];
  if (hash(code) !== record.code_hash) {
    statements.failCode.run(record.id);
    return [400, "otp_mismatch", "인증 코드가 일치하지 않습니다"];
  }
  if (consume) statements.consumeCode.run(nowIso(), record.id);
  return null;
}

// 비밀번호·간편번호 실패 기록(5회 실패 → 10분 잠금)
function recordFailure(table, id, tries, triesColumn, lockColumn) {
  const next = tries + 1;
  const locked = next >= 5;
  database.prepare(`UPDATE ${table} SET ${triesColumn} = ?, ${lockColumn} = ? WHERE id = ?`)
    .run(locked ? 0 : next, locked ? new Date(Date.now() + LOCK_MS).toISOString() : null, id);
  return locked;
}

function loginResult(request, response, user, deviceId, extra = {}) {
  database.prepare("UPDATE users SET last_login_at = ?, password_failed_tries = 0, password_locked_until = NULL WHERE id = ?")
    .run(nowIso(), user.id);
  createSession(response, user, request.secure);
  const fresh = statements.userById.get(user.id);
  response.json({ ok: true, ...extra, user: publicUser(fresh), ...issueTokens(fresh, deviceId) });
}

// 카카오·구글 redirect_uri: localhost가 아니면 https로 맞춘다(운영본과 같은 규칙).
function normalizeRedirectUri(redirectUri, fallback) {
  const raw = (redirectUri || fallback || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    const local = host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost");
    if (parsed.protocol === "http:" && !local) parsed.protocol = "https:";
    return parsed.toString();
  } catch {
    return raw;
  }
}

class ProviderError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function fetchKakaoProfile(code, redirectUri) {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: process.env.KAKAO_REST_API_KEY,
    redirect_uri: normalizeRedirectUri(redirectUri, process.env.KAKAO_REDIRECT_URI),
    code,
  });
  if (process.env.KAKAO_CLIENT_SECRET) form.set("client_secret", process.env.KAKAO_CLIENT_SECRET);
  const tokenResponse = await fetch("https://kauth.kakao.com/oauth/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" }, body: form, signal: AbortSignal.timeout(10_000),
  });
  const token = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !token.access_token) throw new ProviderError(401, `카카오 인증 실패: ${token.error_description || token.error || "token"}`);
  const meResponse = await fetch("https://kapi.kakao.com/v2/user/me", { headers: { Authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(10_000) });
  const me = await meResponse.json().catch(() => ({}));
  if (!meResponse.ok || !me.id) throw new ProviderError(401, "카카오 사용자 조회 실패");
  const account = me.kakao_account || {};
  const profile = account.profile || {};
  const gender = account.gender === "male" || account.gender === "female" ? account.gender : null;
  let birth = null;
  if (account.birthday && /^\d{4}$/u.test(account.birthday) && /^\d{4}$/u.test(account.birthyear ?? "")) birth = account.birthyear.slice(2) + account.birthday;
  return {
    id: String(me.id), email: account.email || null,
    nickname: profile.nickname || me.properties?.nickname || null,
    avatar: profile.profile_image_url || me.properties?.profile_image || null,
    gender, birth,
    accessToken: token.access_token || null, refreshToken: token.refresh_token || null, expiresIn: token.expires_in || null,
  };
}

async function fetchGoogleProfile(code, redirectUri) {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: normalizeRedirectUri(redirectUri, process.env.GOOGLE_REDIRECT_URI),
    code,
  });
  if (process.env.GOOGLE_CLIENT_SECRET) form.set("client_secret", process.env.GOOGLE_CLIENT_SECRET);
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form, signal: AbortSignal.timeout(10_000),
  });
  const token = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !token.access_token) throw new ProviderError(401, `구글 인증 실패: ${token.error_description || token.error || "token"}`);
  const meResponse = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { Authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(10_000) });
  const me = await meResponse.json().catch(() => ({}));
  if (!meResponse.ok || !me.sub) throw new ProviderError(401, "구글 사용자 조회 실패");
  // 이메일이 없으면 합성 계정을 만들지 않는다(같은 사람이 유령 계정으로 갈라지는 것을 막음).
  if (!me.email) throw new ProviderError(401, "구글 계정에서 이메일 정보를 가져오지 못했습니다 — 이메일 동의가 필요합니다");
  return { id: String(me.sub), email: me.email, nickname: me.name || null, avatar: me.picture || null, gender: null, birth: null };
}

export function createPassAuthRouter({ io, createSelfConversation }) {
  const router = Router();
  // 자동 테스트는 한 주소에서 많은 계정을 만들므로 한도를 넉넉히 둔다.
  const scale = process.env.NODE_ENV === "test" ? 100 : 1;
  const limit = (name, max, windowMs = 60_000) => rateLimit({ max: max * scale, windowMs, key: (request) => `${name}:${request.ip}` });

  // 소셜 프로필 → 기존 연결 계정 → 같은 이메일 계정에 연결 → 새 계정 순서로 찾는다.
  function socialLogin(request, response, provider, profile, deviceId) {
    let user = statements.userByProvider.get(provider, profile.id);
    if (!user && profile.email) {
      const byEmail = statements.userByEmail.get(profile.email.toLowerCase());
      if (byEmail) {
        database.prepare("UPDATE users SET provider = ?, provider_id = ?, avatar = COALESCE(avatar, ?) WHERE id = ?")
          .run(provider, profile.id, profile.avatar, byEmail.id);
        user = statements.userById.get(byEmail.id);
      }
    }
    let isNew = false;
    if (!user) {
      const id = randomUUID();
      const email = profile.email?.toLowerCase() || `${provider}_${profile.id}@${provider}.local`;
      database.transaction(() => {
        database.prepare(`INSERT INTO users(id, email, display_name, password_hash, created_at, provider, provider_id, avatar, gender, birth, phone_verified)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`)
          .run(id, email, (profile.nickname || `${provider} 사용자`).slice(0, 32), dummyHash, nowIso(), provider, profile.id, profile.avatar, profile.gender ?? null, profile.birth ?? null);
        createSelfConversation({ id });
      })();
      user = statements.userById.get(id);
      isNew = true;
      graph.syncUser(id);
    }
    if (user.status !== "active") return fail(response, 403, "account_inactive", "계정 비활성");
    if (provider === "kakao" && profile.accessToken) {
      database.prepare("UPDATE users SET kakao_access_token = ?, kakao_refresh_token = COALESCE(?, kakao_refresh_token), kakao_token_expires_at = ? WHERE id = ?")
        .run(profile.accessToken, profile.refreshToken, profile.expiresIn ? new Date(Date.now() + profile.expiresIn * 1000).toISOString() : null, user.id);
    }
    loginResult(request, response, user, deviceId, { isNew });
  }

  // ---------- 인증번호 ----------
  router.post("/auth/otp/request", limit("otp", 5), async (request, response) => {
    const channel = request.body?.channel;
    const purpose = request.body?.purpose ?? "register";
    const rawTarget = text(request.body?.target);
    if (!["email", "sms"].includes(channel) || !PURPOSES.has(purpose) || !rawTarget) return invalid(response, "요청 형식이 올바르지 않습니다");
    const target = normalizeTarget(channel, rawTarget);
    if (MEMBER_ONLY_PURPOSES.has(purpose) && !(channel === "email" ? statements.userByEmail.get(target) : statements.userByPhone.get(target)))
      return response.json({ ok: true, expiresInSec: OTP_TTL_SECONDS });
    if (process.env.NODE_ENV !== "test" && statements.recentCode.get(target, purpose, new Date(Date.now() - 30_000).toISOString()))
      return invalid(response, "잠시 후 다시 요청해 주세요");
    const code = generateCode();
    const now = Date.now();
    statements.addCode.run(randomUUID(), channel, target, hash(code), purpose, OTP_MAX_ATTEMPTS,
      new Date(now + OTP_TTL_SECONDS * 1000).toISOString(), new Date(now).toISOString(), request.ip ?? null);
    const sent = channel === "email" ? await sendMailOtp(target, code, purpose, OTP_TTL_SECONDS) : await sendSmsOtp(target, code, purpose, OTP_TTL_SECONDS);
    // 운영본과 같은 동작: 실제 발송에 실패하면 운영에서도 인증번호를 응답에 담는다.
    // (발송 공급자가 없으면 누구나 가입할 수 있다는 뜻이므로 SMTP/SMS 설정을 권장한다. docs/ops/REPLACEMENT_PLAN.md)
    if (production && !sent) process.stderr.write(`[인증번호] 발송 실패로 응답에 코드를 포함합니다 (${channel}, ${purpose})\n`);
    response.json({ ok: true, expiresInSec: OTP_TTL_SECONDS, sent, ...(!production || !sent ? { demoCode: code } : {}) });
  });

  router.post("/auth/otp/verify", limit("otp-verify", 10), (request, response) => {
    const { channel, code } = request.body ?? {};
    const purpose = request.body?.purpose ?? "login";
    const target = text(request.body?.target);
    if (!["email", "sms"].includes(channel) || !PURPOSES.has(purpose) || !target || !SIX_DIGITS.test(text(code)))
      return invalid(response, "6자리 숫자 인증 코드를 입력해 주세요");
    const failure = checkOtp(channel, target, code, purpose, { consume: false });
    if (failure) return fail(response, ...failure);
    response.json({ ok: true });
  });

  // ---------- 가입: 휴대폰 문자 인증 + 비밀번호(이메일 선택) ----------
  router.post("/auth/signup", limit("signup", 10), async (request, response, next) => {
    try {
      const rawPhone = text(request.body?.phone);
      const emailInput = text(request.body?.email).trim().toLowerCase();
      const password = text(request.body?.password);
      const otp = text(request.body?.otp);
      const name = text(request.body?.name).trim();
      const { gender, birth } = request.body ?? {};
      if (emailInput && (emailInput.length > 254 || !EMAIL.test(emailInput))) return invalid(response, "올바른 이메일이 아닙니다");
      if (!PHONE.test(rawPhone)) return invalid(response, "올바른 전화번호가 아닙니다");
      if (password.length < 8 || password.length > 64) return invalid(response, "비밀번호는 8~64자입니다");
      if (!SIX_DIGITS.test(otp)) return invalid(response, "인증번호는 6자리입니다");
      if (gender !== undefined && !["male", "female"].includes(gender)) return invalid(response, "성별은 male/female 입니다");
      if (birth !== undefined && !SIX_DIGITS.test(text(birth))) return invalid(response, "생일은 YYMMDD 6자리입니다");
      if (name.length > 32) return invalid(response, "이름은 32자 이하로 입력해 주세요");
      // 가입 화면에서 받은 동의. 보내면 필수 항목이 모두 true여야 한다(소셜 로그인 · 예전 앱은 로그인 뒤 동의 화면에서 받는다).
      const consents = request.body?.consents;
      if (consents !== undefined && (typeof consents !== "object" || REQUIRED_CONSENTS.some((kind) => consents?.[kind] !== true))) {
        return invalid(response, "필수 약관에 모두 동의해 주세요");
      }
      const phone = normalizePhone(rawPhone);
      const email = emailInput || `phone_${phone.replace(/[^0-9]/gu, "")}@g-pass.local`;
      // 무엇이 겹쳤는지 구분하지 않는다(계정 유무 노출 방지).
      if (statements.userByEmail.get(email) || statements.userByPhone.get(phone)) return fail(response, 409, "account_exists", "이미 가입된 휴대폰 또는 이메일입니다");
      const failure = checkOtp("sms", phone, otp, "register");
      if (failure) return fail(response, ...failure);
      if (isWeakPassword(password)) return invalid(response, "비밀번호가 너무 약합니다 (숫자/문자 조합 8자 이상)");
      const id = randomUUID();
      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      database.transaction(() => {
        database.prepare(`INSERT INTO users(id, email, phone, phone_verified, display_name, password_hash, created_at, gender, birth)
          VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`)
          .run(id, email, phone, (name || email.split("@")[0]).slice(0, 32), passwordHash, nowIso(), gender ?? null, birth ?? null);
        createSelfConversation({ id });
        if (consents !== undefined) saveConsents(id, consents);
      })();
      await graph.syncUser(id);
      response.status(201).json({ ok: true, userId: id, email, phone });
    } catch (error) {
      if (error?.code === "SQLITE_CONSTRAINT_UNIQUE") return fail(response, 409, "account_exists", "이미 가입된 휴대폰 또는 이메일입니다");
      next(error);
    }
  });

  // ---------- 로그인 ----------
  router.post("/auth/login/password", limit("login", 10), async (request, response, next) => {
    try {
      const identifier = text(request.body?.email).trim();
      const password = text(request.body?.password);
      const deviceId = request.body?.deviceId;
      if (deviceId !== undefined && !DEVICE.test(text(deviceId))) return invalid(response, "기기 식별값 형식이 올바르지 않습니다");
      const user = identifier ? userByIdentifier(identifier) : null;
      if (user && user.status !== "active") return fail(response, 403, "account_inactive", "계정 비활성");
      if (user?.password_locked_until && user.password_locked_until > nowIso())
        return fail(response, 403, "password_locked", "비밀번호 잠금 상태 — 잠시 후 다시 시도해 주세요");
      const matches = await bcrypt.compare(password, user?.password_hash ?? dummyHash);
      if (!user || !matches) {
        const locked = user ? recordFailure("users", user.id, user.password_failed_tries, "password_failed_tries", "password_locked_until") : false;
        return fail(response, 401, "invalid_credentials", locked ? "비밀번호 5회 실패 — 10분 잠금" : "아이디 또는 비밀번호가 일치하지 않습니다");
      }
      loginResult(request, response, user, deviceId);
    } catch (error) { next(error); }
  });

  // 비밀번호 없이 인증번호로 로그인(코드는 /auth/otp/request purpose=login)
  router.post("/auth/login/otp", limit("login-otp", 10), (request, response) => {
    const identifier = text(request.body?.email).trim();
    const code = text(request.body?.code);
    const deviceId = request.body?.deviceId;
    if (!identifier || !SIX_DIGITS.test(code)) return invalid(response, "아이디와 6자리 인증번호를 입력해 주세요");
    const channel = identifier.includes("@") ? "email" : "sms";
    const failure = checkOtp(channel, identifier, code, "login");
    if (failure) return fail(response, ...failure);
    const user = userByIdentifier(identifier);
    if (!user) return fail(response, 401, "invalid_credentials", "로그인할 수 없습니다");
    if (user.status !== "active") return fail(response, 403, "account_inactive", "계정 비활성");
    loginResult(request, response, user, deviceId);
  });

  router.post("/auth/login/pin", limit("pin", 10), async (request, response, next) => {
    try {
      const deviceId = text(request.body?.deviceId);
      const pin = text(request.body?.pin);
      if (!DEVICE.test(deviceId) || !SIX_DIGITS.test(pin)) return invalid(response, "간편번호는 6자리입니다");
      const record = statements.pinForDevice.get(deviceId);
      if (!record) return fail(response, 404, "device_not_registered", "이 디바이스는 등록되지 않았습니다");
      if (record.user_status !== "active") return fail(response, 403, "account_inactive", "계정 비활성");
      if (record.locked_until && record.locked_until > nowIso()) return fail(response, 403, "pin_locked", "간편번호 잠금 상태 — 잠시 후 다시 시도해 주세요");
      if (!await bcrypt.compare(pin, record.pin_hash)) {
        const locked = recordFailure("device_pins", record.id, record.failed_tries, "failed_tries", "locked_until");
        return fail(response, 401, "invalid_pin", locked ? "간편번호 5회 실패 — 10분 잠금" : "간편번호가 일치하지 않습니다");
      }
      database.prepare("UPDATE device_pins SET failed_tries = 0 WHERE id = ?").run(record.id);
      loginResult(request, response, statements.userById.get(record.user_id), deviceId);
    } catch (error) { next(error); }
  });

  router.post("/auth/password/reset", limit("reset", 10), async (request, response, next) => {
    try {
      const email = text(request.body?.email).trim().toLowerCase();
      const otp = text(request.body?.otp);
      const password = text(request.body?.password);
      if (!EMAIL.test(email) || !SIX_DIGITS.test(otp)) return invalid(response, "이메일과 6자리 인증번호를 입력해 주세요");
      if (password.length < 8 || password.length > 64) return invalid(response, "비밀번호는 8~64자입니다");
      const failure = checkOtp("email", email, otp, "reset_password");
      if (failure) return fail(response, ...failure);
      const user = statements.userByEmail.get(email);
      if (!user) return fail(response, 404, "user_not_found", "사용자 없음");
      if (isWeakPassword(password)) return invalid(response, "비밀번호가 너무 약합니다 (숫자/문자 조합 8자 이상)");
      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      const now = nowIso();
      database.transaction(() => {
        database.prepare("UPDATE users SET password_hash = ?, password_failed_tries = 0, password_locked_until = NULL WHERE id = ?").run(passwordHash, user.id);
        statements.revokeAll.run(now, user.id);
        statements.deleteUserSessions.run(user.id);
      })();
      (await io.in(`user:${user.id}`).fetchSockets()).forEach((socket) => socket.disconnect(true));
      response.json({ ok: true });
    } catch (error) { next(error); }
  });

  // ---------- 카카오 ----------
  router.get("/auth/kakao/url", (request, response) => {
    const key = process.env.KAKAO_REST_API_KEY;
    const jsKey = process.env.KAKAO_JS_KEY || null;
    if (!key) return response.json({ configured: false, jsKey });
    const configured = (process.env.KAKAO_SCOPE || "").trim();
    const scope = configured === "none" ? "" : configured || "friends";
    let url = `https://kauth.kakao.com/oauth/authorize?response_type=code&client_id=${encodeURIComponent(key)}`
      + `&redirect_uri=${encodeURIComponent(normalizeRedirectUri(text(request.query.redirectUri), process.env.KAKAO_REDIRECT_URI))}&state=kakao`;
    if (scope) url += `&scope=${encodeURIComponent(scope)}`;
    response.json({ configured: true, url, jsKey });
  });
  router.post("/auth/kakao", limit("kakao", 10), async (request, response, next) => {
    try {
      const code = text(request.body?.code);
      if (!code) return invalid(response, "카카오 인가 코드가 필요합니다");
      let profile;
      if (!process.env.KAKAO_REST_API_KEY) {
        if (production) return invalid(response, "카카오 로그인이 설정되지 않았습니다");
        profile = { id: "demo-kakao-1", email: "kakao_demo@my.ai", nickname: "카카오 데모", avatar: null };
      } else {
        profile = await fetchKakaoProfile(code, text(request.body?.redirectUri));
      }
      socialLogin(request, response, "kakao", profile, request.body?.deviceId);
    } catch (error) {
      if (error instanceof ProviderError) return fail(response, error.status, "kakao_failed", error.message);
      next(error);
    }
  });
  router.post("/auth/kakao/link", auth, async (request, response, next) => {
    try {
      if (!process.env.KAKAO_REST_API_KEY) return invalid(response, "카카오 로그인이 설정되지 않았습니다");
      const profile = await fetchKakaoProfile(text(request.body?.code), text(request.body?.redirectUri));
      if (!profile.accessToken) return invalid(response, "카카오 토큰을 받지 못했습니다");
      database.prepare("UPDATE users SET kakao_access_token = ?, kakao_refresh_token = COALESCE(?, kakao_refresh_token), kakao_token_expires_at = ? WHERE id = ?")
        .run(profile.accessToken, profile.refreshToken, profile.expiresIn ? new Date(Date.now() + profile.expiresIn * 1000).toISOString() : null, request.user.id);
      response.json({ ok: true, linked: true });
    } catch (error) {
      if (error instanceof ProviderError) return fail(response, error.status, "kakao_failed", error.message);
      next(error);
    }
  });

  // ---------- 구글 ----------
  router.get("/auth/google/url", (request, response) => {
    const key = process.env.GOOGLE_CLIENT_ID;
    if (!key) return response.json({ configured: false });
    const url = `https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=${encodeURIComponent(key)}`
      + `&redirect_uri=${encodeURIComponent(normalizeRedirectUri(text(request.query.redirectUri), process.env.GOOGLE_REDIRECT_URI))}`
      + `&scope=${encodeURIComponent("openid email profile")}&state=google`;
    response.json({ configured: true, url });
  });
  router.post("/auth/google", limit("google", 10), async (request, response, next) => {
    try {
      const code = text(request.body?.code);
      if (!code) return invalid(response, "구글 인가 코드가 필요합니다");
      let profile;
      if (!process.env.GOOGLE_CLIENT_ID) {
        if (production) return invalid(response, "구글 로그인이 설정되지 않았습니다");
        profile = { id: "demo-google-1", email: "google_demo@my.ai", nickname: "구글 데모", avatar: null };
      } else {
        profile = await fetchGoogleProfile(code, text(request.body?.redirectUri));
      }
      socialLogin(request, response, "google", profile, request.body?.deviceId);
    } catch (error) {
      if (error instanceof ProviderError) return fail(response, error.status, "google_failed", error.message);
      next(error);
    }
  });
  router.post("/auth/google/link", auth, async (request, response, next) => {
    try {
      if (!process.env.GOOGLE_CLIENT_ID) return invalid(response, "구글 로그인이 설정되지 않았습니다");
      await fetchGoogleProfile(text(request.body?.code), text(request.body?.redirectUri));
      response.json({ ok: true, linked: true });
    } catch (error) {
      if (error instanceof ProviderError) return fail(response, error.status, "google_failed", error.message);
      next(error);
    }
  });

  // ---------- 휴대폰 연결(소셜 가입자 등): 문자 인증 후 현재 계정에 붙인다 ----------
  router.post("/auth/phone/link", auth, limit("phone-link", 10), async (request, response) => {
    const rawPhone = text(request.body?.phone);
    const otp = text(request.body?.otp);
    if (!PHONE.test(rawPhone)) return invalid(response, "올바른 전화번호가 아닙니다");
    if (!SIX_DIGITS.test(otp)) return invalid(response, "인증번호는 6자리입니다");
    const phone = normalizePhone(rawPhone);
    const owner = statements.userByPhone.get(phone);
    if (owner && owner.id !== request.user.id) return fail(response, 409, "phone_in_use", "이미 다른 계정에 등록된 휴대폰 번호입니다");
    const failure = checkOtp("sms", phone, otp, "link_phone");
    if (failure) return fail(response, ...failure);
    database.prepare("UPDATE users SET phone = ?, phone_verified = 1 WHERE id = ?").run(phone, request.user.id);
    response.json({ ok: true, user: publicUser(statements.userById.get(request.user.id)) });
  });

  router.post("/auth/pin/setup", auth, async (request, response, next) => {
    try {
      const deviceId = text(request.body?.deviceId);
      const pin = text(request.body?.pin);
      if (!DEVICE.test(deviceId)) return invalid(response, "기기 식별값 형식이 올바르지 않습니다");
      if (!SIX_DIGITS.test(pin)) return invalid(response, "간편번호는 6자리입니다");
      if (isTrivialPin(pin)) return invalid(response, "추측하기 쉬운 간편번호는 쓸 수 없습니다");
      const pinHash = await bcrypt.hash(pin, BCRYPT_ROUNDS);
      const now = nowIso();
      database.prepare(`INSERT INTO device_pins(id, user_id, device_id, pin_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, device_id) DO UPDATE SET pin_hash = excluded.pin_hash, failed_tries = 0, locked_until = NULL, updated_at = excluded.updated_at`)
        .run(randomUUID(), request.user.id, deviceId, pinHash, now, now);
      response.json({ ok: true });
    } catch (error) { next(error); }
  });

  // ---------- 토큰·세션 ----------
  router.post("/auth/refresh", limit("refresh", 60), (request, response) => {
    const token = text(request.body?.refreshToken);
    const deviceId = request.body?.deviceId;
    const record = token && verifyRefreshToken(token) ? statements.refresh.get(hash(token)) : null;
    if (!record || record.revoked_at) return fail(response, 401, "invalid_refresh", "유효하지 않은 갱신 토큰");
    if (record.expires_at < nowIso()) return fail(response, 401, "refresh_expired", "갱신 토큰 만료");
    const user = statements.userById.get(record.user_id);
    if (!user || user.status !== "active") return fail(response, 403, "account_inactive", "계정 비활성");
    if (deviceId && record.device_id && record.device_id !== deviceId) {
      // 다른 기기에서 쓰인 토큰은 도난으로 보고 모두 폐기한다.
      statements.revokeAll.run(nowIso(), record.user_id);
      return fail(response, 401, "device_mismatch", "디바이스 불일치 — 세션 전체 폐기");
    }
    statements.revokeRefresh.run(nowIso(), nowIso(), record.id);
    // 브라우저(Origin 있음)에서 온 갱신이면 세션 쿠키도 준다 — 예전 화면에 저장된 토큰으로 로그인을 이어받는다.
    if (request.get("origin")) createSession(response, user, request.secure);
    response.json({ ok: true, ...issueTokens(user, record.device_id ?? undefined) });
  });

  router.post("/auth/logout", auth, async (request, response, next) => {
    try {
      const { deviceId, all } = request.body ?? {};
      const now = nowIso();
      if (all === true || !deviceId) statements.revokeAll.run(now, request.user.id);
      else statements.revokeDevice.run(now, request.user.id, text(deviceId));
      const sockets = await io.in(`user:${request.user.id}`).fetchSockets();
      if (all === true) {
        statements.deleteUserSessions.run(request.user.id);
        sockets.forEach((socket) => socket.disconnect(true));
      } else if (request.user.token_hash) {
        // 이 세션으로 인증된 실시간 소켓도 함께 끊는다.
        statements.deleteSession.run(request.user.token_hash);
        sockets.filter((socket) => socket.data.tokenHash === request.user.token_hash).forEach((socket) => socket.disconnect(true));
      }
      clearCookie(response, request.secure);
      response.json({ ok: true });
    } catch (error) { next(error); }
  });

  router.get("/auth/me", auth, (request, response) => {
    response.json({ ok: true, user: publicUser(request.user) });
  });

  router.get("/auth/sessions", auth, (request, response) => {
    const rows = database.prepare(`SELECT id, device_id, created_at, last_used_at FROM refresh_tokens
      WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_used_at DESC, created_at DESC`).all(request.user.id, nowIso());
    response.json({
      sessions: rows.map((row) => ({
        id: row.id, deviceId: row.device_id, createdAt: row.created_at, lastUsedAt: row.last_used_at,
        current: Boolean(request.user.device_id) && row.device_id === request.user.device_id,
      })),
    });
  });
  router.post("/auth/sessions/revoke", auth, (request, response) => {
    const id = text(request.body?.id);
    if (!id) return invalid(response, "세션 id가 필요합니다");
    const result = database.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL").run(nowIso(), id, request.user.id);
    response.json({ ok: true, revoked: result.changes });
  });

  return router;
}
