// Shared identity layer: browser sessions (HttpOnly cookie) and Connect-pass
// style Bearer JWTs both resolve to the same users row here, once per request.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { database } from "../db/database.mjs";

export const COOKIE = "gpass_session";
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const production = process.env.NODE_ENV === "production";

export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const nowIso = () => new Date().toISOString();

function readSecret(name) {
  const value = process.env[name];
  if (value && value.length >= 32) return value;
  if (production) throw new Error(`${name} must be set to at least 32 characters in production.`);
  // Development fallback: tokens stop validating when the process restarts.
  return randomBytes(48).toString("base64url");
}
const ACCESS_SECRET = readSecret("JWT_ACCESS_SECRET");
const REFRESH_SECRET = readSecret("JWT_REFRESH_SECRET");
const ACCESS_EXPIRES = process.env.JWT_ACCESS_EXPIRES ?? "15m";
const REFRESH_EXPIRES = process.env.JWT_REFRESH_EXPIRES ?? "14d";

export function durationMs(value) {
  const match = /^(\d+)(s|m|h|d)$/u.exec(value);
  if (!match) throw new Error(`Invalid duration: ${value}`);
  return Number(match[1]) * { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2]];
}
const ACCESS_MS = durationMs(ACCESS_EXPIRES);
const REFRESH_MS = durationMs(REFRESH_EXPIRES);

const statements = {
  userById: database.prepare("SELECT * FROM users WHERE id = ?"),
  session: database.prepare(`SELECT users.*, sessions.token_hash AS token_hash
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?`),
  addSession: database.prepare("INSERT INTO sessions(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)"),
  addRefresh: database.prepare(`INSERT INTO refresh_tokens(id, user_id, token_hash, device_id, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`),
};

// The account's own view. Other people's records never include phone numbers.
export const publicUser = (user) => ({
  id: user.id,
  email: user.email,
  phone: user.phone ?? null,
  phoneVerified: Boolean(user.phone_verified),
  name: user.display_name,
  displayName: user.display_name,
  avatar: user.avatar ?? null,
  gender: user.gender ?? null,
  birth: user.birth ?? null,
  provider: user.provider ?? "local",
  createdAt: user.created_at,
  lastLoginAt: user.last_login_at ?? null,
});
export const peerUser = (user) => user ? ({
  id: user.id,
  email: user.email,
  name: user.display_name,
  displayName: user.display_name,
  avatar: user.avatar ?? null,
}) : null;

export function cookie(header, name) {
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return ""; }
  }
  return "";
}

function setCookie(response, token, secure) {
  const values = [`${COOKIE}=${encodeURIComponent(token)}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${SESSION_MS / 1000}`];
  if (secure) values.push("Secure");
  response.setHeader("Set-Cookie", values.join("; "));
}

export function clearCookie(response, secure) {
  const values = [`${COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) values.push("Secure");
  response.setHeader("Set-Cookie", values.join("; "));
}

export function createSession(response, user, secure) {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  statements.addSession.run(hash(token), user.id, new Date(now.getTime() + SESSION_MS).toISOString(), now.toISOString());
  setCookie(response, token, secure);
}

// Connect-pass token contract: { accessToken, refreshToken, expiresIn(seconds) }.
// Refresh tokens are stored only as sha256 and rotate on every use.
export function issueTokens(user, deviceId) {
  const claims = { sub: user.id, email: user.email, ...(deviceId ? { deviceId } : {}) };
  const accessToken = jwt.sign({ ...claims, jti: randomUUID() }, ACCESS_SECRET, { algorithm: "HS256", expiresIn: ACCESS_EXPIRES });
  const refreshToken = jwt.sign({ ...claims, jti: randomUUID() }, REFRESH_SECRET, { algorithm: "HS256", expiresIn: REFRESH_EXPIRES });
  const now = Date.now();
  statements.addRefresh.run(randomUUID(), user.id, hash(refreshToken), deviceId ?? null,
    new Date(now + REFRESH_MS).toISOString(), new Date(now).toISOString());
  return { accessToken, refreshToken, expiresIn: ACCESS_MS / 1000 };
}

export function verifyRefreshToken(token) {
  try { return jwt.verify(token, REFRESH_SECRET, { algorithms: ["HS256"] }); } catch { return null; }
}

function bearerUser(header) {
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== "string" || !value.startsWith("Bearer ")) return null;
  return userFromAccessToken(value.slice(7));
}

export function userFromAccessToken(token) {
  let payload;
  try { payload = jwt.verify(token, ACCESS_SECRET, { algorithms: ["HS256"] }); } catch { return null; }
  const user = typeof payload.sub === "string" ? statements.userById.get(payload.sub) : null;
  if (!user || user.status !== "active") return null;
  return { ...user, auth_via: "bearer", device_id: payload.deviceId ?? null };
}

export function sessionUser(cookieHeader) {
  const token = cookie(cookieHeader, COOKIE);
  if (!token) return null;
  const user = statements.session.get(hash(token), nowIso());
  return user && user.status === "active" ? { ...user, auth_via: "cookie" } : null;
}

// A Bearer header wins over the cookie so API clients act as the token's user.
export function authenticate(request) {
  return bearerUser(request.headers.authorization) ?? sessionUser(request.headers.cookie);
}

export function auth(request, response, next) {
  const user = authenticate(request);
  if (!user) return fail(response, 401, "unauthorized", "로그인이 필요합니다.");
  request.user = user;
  next();
}

// Errors carry both the 헬스케어커넥트 shape (error.code/message) and the NestJS shape
// (statusCode/message) so either client reads them.
export function fail(response, status, code, message) {
  response.status(status).json({ statusCode: status, message, error: { code, message } });
}
export const invalid = (response, message) => fail(response, 400, "invalid_request", message);

// An absent Origin is allowed (same-origin navigations and non-browser clients);
// a present Origin must match this host and scheme exactly.
export function originAllowed(origin, host, secure) {
  if (!origin) return true;
  let parsed;
  try { parsed = new URL(origin); } catch { return false; }
  return parsed.host === host && parsed.protocol === (secure ? "https:" : "http:");
}

export function sameOrigin(request, response, next) {
  if (!originAllowed(request.get("origin"), request.get("host"), request.secure))
    return fail(response, 403, "origin_forbidden", "허용되지 않은 요청 출처입니다.");
  next();
}

// Fixed-window limiter keyed per request; windows are swept so the map stays bounded.
export function rateLimit({ max, windowMs, key }) {
  const windows = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [name, record] of windows) if (record.until <= now) windows.delete(name);
  }, windowMs).unref();
  return (request, response, next) => {
    const now = Date.now();
    const name = key(request);
    let record = windows.get(name);
    if (!record || record.until <= now) {
      record = { count: 0, until: now + windowMs };
      windows.set(name, record);
    }
    record.count += 1;
    if (record.count > max) {
      response.setHeader("Retry-After", String(Math.ceil((record.until - now) / 1000)));
      return fail(response, 429, "rate_limited", "잠시 후 다시 시도해 주세요.");
    }
    next();
  };
}

// E.164 normalisation for Korean numbers, identical to Connect-pass hash.util.
export function normalizePhone(raw) {
  const value = String(raw).replace(/[\s-]/gu, "");
  if (value.startsWith("+82")) return value;
  if (value.startsWith("82")) return `+${value}`;
  if (value.startsWith("0")) return `+82${value.slice(1)}`;
  return value;
}
export const hashPhone = (raw) => hash(normalizePhone(raw));
