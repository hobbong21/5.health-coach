// 구문 검사: src/js 아래 모든 .js와 build.mjs를 `node --check`로 확인한다(파일을 옮기거나 더해도 목록을 고칠 필요 없음).
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("./src/js/", import.meta.url));
const files = readdirSync(source, { recursive: true }).filter((name) => String(name).endsWith(".js")).map((name) => `${source}${name}`).sort();
files.push(fileURLToPath(new URL("./build.mjs", import.meta.url)));
for (const file of files) execFileSync(process.execPath, ["--check", file], { stdio: "inherit" });
process.stdout.write(`구문 검사 통과: ${files.length}개 파일\n`);
