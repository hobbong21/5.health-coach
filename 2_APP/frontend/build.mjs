// src/를 dist/로 복사한다(번들러·트랜스파일러 없음: 브라우저가 src 파일을 그대로 실행).
// 두 가지만 덧붙인다:
// 1. 관계 성운 그림 라이브러리 d3와 신분증 글자 인식(tesseract.js·LSTM 엔진·한국어 데이터)을 node_modules에서
//    dist/vendor/로 복사(CSP 'self'로 같은 출처에서 제공).
// 2. index.html의 CSS/JS 주소에 ?v=<내용 해시>를 붙여, 배포 직후 캐시된 옛 파일과 섞이지 않게 한다(운영에서 1시간 캐시).
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const source = fileURLToPath(new URL("./src/", import.meta.url));
const output = fileURLToPath(new URL("./dist/", import.meta.url));
const assets = ["css/app.css", "vendor/d3.min.js", "js/messenger/app.js", "js/device/id-ocr.js", "js/device/contacts.js", "vendor/qrcode.js", "js/pass/certificate-views.js", "js/pass/features.js", "js/pass/relation-nebula.js", "js/pass/relations.js", "js/pass/services.js"];

await rm(output, { recursive: true, force: true });
await cp(source, output, { recursive: true });
await mkdir(`${output}vendor`, { recursive: true });
// d3는 exports에 dist 경로를 열어 두지 않아 패키지 위치에서 찾는다(UMD 판).
await cp(fileURLToPath(new URL("../dist/d3.min.js", pathToFileURL(require.resolve("d3")))), `${output}vendor/d3.min.js`);
// 증명서 고유 QR(qrcode-generator, MIT): 전역 qrcode
await cp(require.resolve("qrcode-generator/qrcode.js"), `${output}vendor/qrcode.js`);
// 인식 엔진: 브라우저가 지원 수준에 맞는 LSTM 엔진 하나만 받는다(각 약 4MB). 한국어 데이터는 best_int(약 1.5MB).
const tesseract = `${output}vendor/tesseract/`;
await mkdir(`${tesseract}core`, { recursive: true });
await mkdir(`${tesseract}lang`, { recursive: true });
await cp(require.resolve("tesseract.js/dist/tesseract.min.js"), `${tesseract}tesseract.min.js`);
await cp(require.resolve("tesseract.js/dist/worker.min.js"), `${tesseract}worker.min.js`);
for (const core of ["tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js", "tesseract-core-relaxedsimd-lstm.wasm.js"])
  await cp(require.resolve(`tesseract.js-core/${core}`), `${tesseract}core/${core}`);
await cp(require.resolve("@tesseract.js-data/kor/4.0.0_best_int/kor.traineddata.gz"), `${tesseract}lang/kor.traineddata.gz`);

let html = await readFile(`${output}index.html`, "utf8");
for (const asset of assets) {
  const version = createHash("sha256").update(await readFile(`${output}${asset}`)).digest("hex").slice(0, 10);
  const reference = `"${asset}"`;
  if (!html.includes(reference)) throw new Error(`index.html이 ${asset}를 참조하지 않습니다`);
  html = html.replace(reference, `"${asset}?v=${version}"`);
}
await writeFile(`${output}index.html`, html);
process.stdout.write(`정적 프런트엔드를 준비했습니다: ${output}\n`);
