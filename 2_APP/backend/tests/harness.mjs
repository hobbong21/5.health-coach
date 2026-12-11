// Shared test harness: each test file starts its own app-server process on a
// free port with a throwaway SQLite file, and talks to it over HTTP/Socket.IO.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { io as createSocket } from "socket.io-client";
import { after, before } from "node:test";

const backendRoot = fileURLToPath(new URL("..", import.meta.url));
export const PASSWORD = "gpass-test-password-123";
export const sockets = [];
export let baseUrl;
let temporaryDirectory;
let serverProcess;
let serverOutput = "";
let phoneCounter = 0;

async function availablePort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

// options.beforeStart(dbPath): 서버를 띄우기 전에 DB를 준비한다(이전 스크립트 시험 등).
// options.env: 서버에 더할 환경 변수.
export function useTestServer(options = {}) {
  before(async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), "gpass-test-"));
    await options.beforeStart?.(join(temporaryDirectory, "test.sqlite"), temporaryDirectory);
    const port = await availablePort();
    baseUrl = `http://127.0.0.1:${port}`;
    serverProcess = spawn(process.execPath, ["src/server.mjs"], {
      cwd: backendRoot,
      env: {
        ...process.env,
        GPASS_DB_PATH: join(temporaryDirectory, "test.sqlite"),
        GPASS_FILES_DIR: join(temporaryDirectory, "files"),
        GPASS_BCRYPT_ROUNDS: "4",
        GPASS_BACKUP_DAILY: "off",
        HOST: "127.0.0.1",
        NODE_ENV: "test",
        PORT: String(port),
        ...options.env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    serverProcess.stdout.setEncoding("utf8").on("data", (chunk) => { serverOutput += chunk; });
    serverProcess.stderr.setEncoding("utf8").on("data", (chunk) => { serverOutput += chunk; });

    let healthy = false;
    for (let attempt = 0; attempt < 60 && serverProcess.exitCode === null; attempt += 1) {
      try {
        if ((await fetch(`${baseUrl}/healthz`)).ok) { healthy = true; break; }
      } catch { /* The test server may still be starting. */ }
      await delay(100);
    }
    assert.equal(healthy, true, `Server did not become healthy. Output: ${serverOutput}`);
  });

  after(async () => {
    for (const socket of sockets) socket.disconnect();
    if (serverProcess && serverProcess.exitCode === null) {
      serverProcess.kill("SIGTERM");
      await Promise.race([once(serverProcess, "exit"), delay(5000)]);
      if (serverProcess.exitCode === null) serverProcess.kill("SIGKILL");
    }
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
  });
}

export async function request(path, { method = "GET", body, cookie, token, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(cookie === undefined ? {} : { Cookie: cookie }),
      ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = response.status === 204 ? null : await response.json();
  return { response, payload };
}

export const uniqueSuffix = () => `${Date.now()}-${Math.random().toString(16).slice(2)}`;

// g-pass.site 가입: 휴대폰 문자 인증번호(테스트에서는 demoCode로 돌려받음) → 가입(이메일 선택)
// → 비밀번호 로그인(세션 쿠키 발급).
export async function register(displayName, email) {
  phoneCounter += 1;
  const phone = `010-${String(Date.now() % 10000).padStart(4, "0")}-${String(phoneCounter).padStart(4, "0")}`;
  const otp = await request("/api/auth/otp/request", { method: "POST", body: { channel: "sms", target: phone, purpose: "register" } });
  assert.equal(otp.response.status, 200, JSON.stringify(otp.payload));
  const signup = await request("/api/auth/signup", {
    method: "POST",
    body: { email, phone, password: PASSWORD, otp: otp.payload.demoCode, name: displayName },
  });
  assert.equal(signup.response.status, 201, JSON.stringify(signup.payload));
  const deviceId = `device-${phoneCounter}-${Date.now()}`;
  const login = await request("/api/auth/login/password", { method: "POST", body: { email, password: PASSWORD, deviceId } });
  assert.equal(login.response.status, 200, JSON.stringify(login.payload));
  const setCookie = login.response.headers.get("set-cookie");
  assert.match(setCookie ?? "", /HttpOnly/iu);
  assert.match(setCookie ?? "", /SameSite=Lax/iu);
  return { user: login.payload.user, cookie: setCookie.split(";")[0], phone, tokens: login.payload, deviceId };
}

export async function connectSocket(cookie, { namespace = "", token } = {}) {
  const socket = createSocket(`${baseUrl}${namespace}`, {
    extraHeaders: cookie ? { Cookie: cookie } : {},
    ...(token ? { auth: { token } } : {}),
    // Each test socket gets its own engine so cookies/tokens never leak between them.
    forceNew: true,
    reconnection: false,
    transports: ["websocket"],
  });
  sockets.push(socket);
  await Promise.race([
    once(socket, "connect"),
    once(socket, "connect_error").then(([error]) => Promise.reject(error)),
    delay(5000).then(() => Promise.reject(new Error("Socket.IO connect timed out"))),
  ]);
  return socket;
}

export function nextEvent(socket, event, label = event) {
  return Promise.race([
    once(socket, event).then(([payload]) => payload),
    delay(5000).then(() => Promise.reject(new Error(`${label} timed out`))),
  ]);
}
