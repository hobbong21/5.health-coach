// Flutter 웹 빌드(app/build/web)에 신분증 글자 인식 엔진(tesseract.js·LSTM 엔진·한국어 데이터)을 넣는다.
// 기존 웹(frontend/build.mjs)과 같은 파일을 같은 경로(vendor/tesseract/)로 복사한다. CSP 'self'로 같은 출처에서 제공.
import { cp, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../frontend/package.json", import.meta.url));
const target = fileURLToPath(new URL("../app/build/web/vendor/tesseract/", import.meta.url));
await mkdir(`${target}core`, { recursive: true });
await mkdir(`${target}lang`, { recursive: true });
await cp(require.resolve("tesseract.js/dist/tesseract.min.js"), `${target}tesseract.min.js`);
await cp(require.resolve("tesseract.js/dist/worker.min.js"), `${target}worker.min.js`);
for (const core of ["tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js", "tesseract-core-relaxedsimd-lstm.wasm.js"])
  await cp(require.resolve(`tesseract.js-core/${core}`), `${target}core/${core}`);
await cp(require.resolve("@tesseract.js-data/kor/4.0.0_best_int/kor.traineddata.gz"), `${target}lang/kor.traineddata.gz`);
console.log("vendor/tesseract → app/build/web 복사 완료");
