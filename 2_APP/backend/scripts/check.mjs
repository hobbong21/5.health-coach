// 구문 검사: src·tests·scripts 아래 모든 .mjs를 `node --check`로 확인한다(파일을 더해도 목록을 고칠 필요 없음).
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const files = ["src", "tests", "scripts"].flatMap((folder) => readdirSync(`${root}${folder}`, { recursive: true })
  .filter((name) => String(name).endsWith(".mjs")).map((name) => `${root}${folder}/${name}`)).sort();
for (const file of files) execFileSync(process.execPath, ["--check", file], { stdio: "inherit" });
process.stdout.write(`구문 검사 통과: ${files.length}개 파일\n`);
