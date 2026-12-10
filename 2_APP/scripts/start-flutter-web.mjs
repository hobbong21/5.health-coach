// Flutter 웹 빌드(app/build/web)를 기존 서버로 띄운다. API·실시간·정적 파일이 같은 출처라 sameOrigin 검사를 그대로 통과한다.
// 먼저 `npm run app:build:web`으로 빌드해야 한다. 예전 웹 화면은 `npm start` 그대로.
import { access } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const webRoot = fileURLToPath(new URL("../app/build/web/", import.meta.url));
try {
  await access(new URL("index.html", `file://${webRoot}`));
} catch {
  console.error("app/build/web 이 없습니다. 먼저 `npm run app:build:web`을 실행하세요.");
  process.exit(1);
}
process.env.GPASS_STATIC_DIR = webRoot;
await import("../backend/src/server.mjs");
