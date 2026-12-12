import { createRecordsRouter } from "./pass/records.mjs";
import { createInsightsRouter } from "./pass/insights.mjs";
import { createLegalRouter } from "./pass/legal.mjs";
import { createOverviewRouter } from "./pass/overview.mjs";
import { createAccountRouter, startMaintenance } from "./pass/account.mjs";
import { createGenomeRouter } from "./pass/genome.mjs";
import { access, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import helmet from "helmet";
import { Server as SocketServer } from "socket.io";

import { sameOrigin } from "./auth/core.mjs";
import { allowSocketRequest, attachRealtime, createApiRouter, createSelfConversation } from "./messenger/messenger.mjs";
import { database, databasePath } from "./db/database.mjs";
import { createPassAuthRouter } from "./auth/routes.mjs";
import { attachPassChatNamespace, createPassChatRouter } from "./pass/chat.mjs";
import { createPassExtrasRouter } from "./pass/extras.mjs";
import { createPassSocialRouter } from "./pass/social.mjs";
import { createGroupsRouter } from "./pass/groups.mjs";
import { createPassServicesRouter } from "./pass/services.mjs";
import { createCareRouter } from "./pass/care.mjs";
import { createCoachRouter, startBriefingScheduler } from "./pass/coach.mjs";
import { createGuardianRouter, setGuardianIo, startInactivityChecker } from "./pass/guardian.mjs";
import { createDailyRouter, setDailyIo, startDailyScheduler } from "./pass/guardian-daily.mjs";
import { graph } from "./graph/index.mjs";

// The UI lives in ../../frontend: dist/ after `npm run build`, otherwise src/ as-is.
// GPASS_STATIC_DIR overrides this (the Docker image sets it).
const frontendRoot = fileURLToPath(new URL("../../frontend/", import.meta.url));
async function resolveStaticRoot() {
  if (process.env.GPASS_STATIC_DIR) return realpath(process.env.GPASS_STATIC_DIR);
  try {
    await access(join(frontendRoot, "dist", "index.html"));
    return realpath(join(frontendRoot, "dist"));
  } catch {
    return realpath(join(frontendRoot, "src"));
  }
}
const staticRoot = await resolveStaticRoot();

const port = Number.parseInt(process.env.PORT ?? "4173", 10);
const host = process.env.HOST ?? "127.0.0.1";
const production = process.env.NODE_ENV === "production";
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", process.env.TRUST_PROXY === "1");

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      // fonts.gstatic.com: Flutter 웹이 번들에 없는 글자(이모지 등)의 대체 글꼴을 fetch로 받는다.
      connectSrc: ["'self'", "ws:", "wss:", "https://fonts.gstatic.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      imgSrc: ["'self'", "data:", "blob:"],
      objectSrc: ["'none'"],
      // wasm-unsafe-eval: 신분증 글자 인식 엔진(WebAssembly)만을 위해. 문자열 eval은 계속 금지.
      scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      upgradeInsecureRequests: production ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
  hsts: production ? undefined : false,
}));
app.use((_request, response, next) => {
  response.setHeader("Permissions-Policy", "camera=(self), geolocation=(), microphone=(self)");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});
// Small JSON bodies by default; only routes that carry images or graph documents get more.
const smallJson = express.json({ limit: "32kb", strict: true });
const largeJson = express.json({ limit: "600kb", strict: true });
const largeBodyPaths = /^\/api\/(users\/me|posts(\/[^/]+)?|graphs\/[a-z]+|certificates|certs(\/[^/]+)?|self-id|support|care\/wearable\/sync|care\/checkups(\/[^/]+)?)$/u;
app.use((request, response, next) => (largeBodyPaths.test(request.path) ? largeJson : smallJson)(request, response, next));

const httpServer = createServer(app);
const io = new SocketServer(httpServer, {
  allowRequest: allowSocketRequest(process.env.TRUST_PROXY === "1"),
  maxHttpBufferSize: 64 * 1024,
  serveClient: true,
  transports: ["websocket", "polling"],
});
attachRealtime(io);
attachPassChatNamespace(io);
app.use("/api", sameOrigin);
app.use("/api", createPassAuthRouter({ io, createSelfConversation }));
app.use("/api", createPassServicesRouter({ io }));
app.use("/api", createCareRouter({ io }));
app.use("/api", createRecordsRouter());
app.use("/api", createInsightsRouter());
app.use("/api", createLegalRouter());
app.use("/api", createOverviewRouter());
app.use("/api", createCoachRouter({ io }));
// AI 컨설턴트 아침 브리핑: 사용자가 정한 시각(KST)에 닥터 메시지로 보낸다.
const stopBriefings = startBriefingScheduler(io);
// 안심 케어(월 정액): 대상자 위험 신호 → 보호자 실시간 알림, 10분마다 움직임 없음 점검.
setGuardianIo(io);
app.use("/api", createGuardianRouter());
const stopInactivity = startInactivityChecker();
// 안심 케어 매일 기능: 안부 체크(정한 시각 · 답 없음 알림), 오늘의 가족 요약, 연장 안내(1분마다 점검)
setDailyIo(io);
app.use("/api", createDailyRouter());
const stopDaily = startDailyScheduler();
// 유전체 결과 저장 · 가족 공유, 회원 탈퇴 · 내 데이터 내려받기 · DB 상태(운영)
app.use("/api", createGenomeRouter());
app.use("/api", createAccountRouter({ io }));
// 하루 한 번 DB 백업, 보관 기간이 지난 백업 · 법정 보존 기록 정리(1시간마다 점검)
const stopMaintenance = startMaintenance();
app.use("/api", createPassSocialRouter({ io }));
app.use("/api", createPassChatRouter({ io }));
app.use("/api", createPassExtrasRouter({ io }));
app.use("/api", createGroupsRouter({ io }));
app.use("/api", createApiRouter(io));

// 상태 확인: DB가 살아 있으면 200. graph는 실제로 쓰는 그래프 엔진(memgraph·sqlite)이며,
// Memgraph가 설정됐는데 멈춰 SQLite로 대체 중이면 "degraded"다(서비스는 계속 동작하므로 200 유지).
app.get("/healthz", async (_request, response) => {
  response.setHeader("Cache-Control", "no-store");
  try {
    database.prepare("SELECT 1").get();
  } catch {
    response.status(503).json({ status: "degraded", database: "unavailable" });
    return;
  }
  const graphStatus = await graph.status().catch(() => null);
  response.json({ status: "ok", database: "ok", graph: graphStatus?.degraded ? "degraded" : graphStatus?.engine ?? "unknown" });
});

// 예전 g-pass.site 화면 주소(북마크·공유 링크)는 헬스케어커넥트 앱으로 보낸다. /login.html과 약관 페이지는 같은 주소로 남긴다.
const legacyPages = /^\/(?:admin|all|cert|contact|dev|health-view|health|notice|profile-edit|qr|self-id|services|trust|tutorial|verify)\.html$|^\/views\/[\w-]+\.html$/u;
app.get(legacyPages, (_request, response) => response.redirect(302, "/"));

// The static root holds only frontend files, so it is served directly.
app.use(express.static(staticRoot, {
  dotfiles: "deny",
  fallthrough: true,
  index: false,
  maxAge: production ? "1h" : 0,
  setHeaders(res, filePath) {
    if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
  },
}));
app.get("/", (_request, response) => response.sendFile(join(staticRoot, "index.html"), { cacheControl: false, headers: { "Cache-Control": "no-cache" } }));
app.use("/api", (_request, response) => {
  response.status(404).json({ error: { code: "not_found", message: "요청한 경로를 찾을 수 없습니다." } });
});
app.use((error, _request, response, _next) => {
  if (response.headersSent) return;
  if (error?.type === "entity.parse.failed") {
    response.status(400).json({ error: { code: "invalid_json", message: "요청 본문 형식이 올바르지 않습니다." } });
    return;
  }
  if (error?.type === "entity.too.large") {
    response.status(413).json({ error: { code: "payload_too_large", message: "요청 크기가 제한을 넘었습니다." } });
    return;
  }
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  response.status(500).json({ error: { code: "internal_error", message: "서버 오류가 발생했습니다." } });
});

if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("PORT must be an integer between 1 and 65535.");

// 그래프 엔진 준비(Memgraph 연결·전체 재구성). 실패해도 SQLite 대체 저장소로 계속 동작한다.
await graph.start();

httpServer.listen(port, host, () => {
  process.stdout.write(`헬스케어커넥트 API + static server: http://${host}:${port}\n`);
  process.stdout.write(`Static frontend: ${staticRoot}\n`);
  process.stdout.write(`SQLite database: ${databasePath}\n`);
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  stopBriefings();
  stopInactivity();
  stopDaily();
  stopMaintenance();
  io.close();
  httpServer.close(async () => {
    await graph.close().catch(() => {});
    database.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, shutdown);
