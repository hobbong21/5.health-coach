// 신분증 사진에서 이름·생년월일·성별을 이 기기 안에서 읽는다(Gpass 본인 카드).
// - 인식 엔진(tesseract.js)과 한국어 데이터는 같은 서버의 vendor/tesseract/에서 받는다. 사진은 서버로 보내지 않는다.
// - 인식한 전체 글자(주민번호 뒷자리·주소 포함)는 이 함수 안에서만 쓰고 버린다. 밖으로 내보내는 값은 이름·YYMMDD·성별뿐이다.
// - 엔진은 인식 한 번마다 만들고 끝나면 종료한다(메모리 약 30MB를 화면에 붙잡아 두지 않음).
(function (root) {
  "use strict";

  // 주민등록번호(주민등록증·운전면허증): YYMMDD-G ... 뒷자리는 첫 숫자(성별)만 본다.
  const RRN = /(\d{2})(\d{2})(\d{2})[-–—~=]([1-8])/u;
  // 여권 기계판독줄 2번째 줄: 여권번호(9) 검증(1) 국가(3) 생년월일(6) 검증(1) 성별(1)
  const MRZ_LINE2 = /[A-Z0-9<]{9}[0-9<]([A-Z<]{3})(\d{6})[0-9<]([MF<])/u;
  const MRZ_LINE1 = /^P[A-Z<][A-Z<]{3}([A-Z<]+)$/u;

  // 이름이 아닌 한글 낱말(카드 제목·항목명·발급 기관)
  const NOT_NAMES = new Set([
    "주민등록증", "운전면허증", "자동차운전면허증", "대한민국", "여권", "여권번호", "성명", "이름", "한글성명", "주소", "발급일",
    "발급기관", "기간", "갱신기간", "적성검사", "조건", "면허번호", "종류", "국적", "성별", "생년월일", "기간만료일", "외교부",
    "외교부장관", "경찰청장", "시장", "군수", "구청장", "도지사", "특별시", "광역시", "재외국민", "암호일련번호", "보통", "대형",
  ]);
  // 기관명은 빼고, 지명 끝말(동·구·도…)은 이름 끝 글자와 겹치므로(홍길동·김민구) 점수만 깎는다.
  const AGENCY_SUFFIX = /(특별시|광역시|자치시|자치도|청장|구청|시청|경찰청|장관)$/u;
  const PLACE_SUFFIX = /(시|도|군|구|동|읍|면|리|로|길)$/u;

  function daysInMonth(yy, mm) {
    return [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mm - 1] ?? 0;
  }
  function validBirth(yymmdd) {
    if (!/^\d{6}$/u.test(yymmdd)) return false;
    const mm = Number(yymmdd.slice(2, 4));
    const dd = Number(yymmdd.slice(4, 6));
    return mm >= 1 && mm <= 12 && dd >= 1 && dd <= daysInMonth(Number(yymmdd.slice(0, 2)), mm);
  }

  // 숫자 자리에 자주 섞이는 글자를 숫자로 고친 사본(이름 찾기에는 원문을 쓴다)
  const digitize = (line) => line.replace(/[Oo]/gu, "0").replace(/[Il|!]/gu, "1").replace(/S/gu, "5").replace(/B/gu, "8").replace(/\s+/gu, "");

  function nameCandidates(lines, rrnIndex) {
    const found = [];
    lines.forEach((raw, index) => {
      // "홍 길 동 (洪吉東)"처럼 띄어 인식된 이름을 붙이고 괄호 안은 버린다. 괄호가 있으면 한자 병기로 본다(한자는 자주 잘못 읽힘).
      const [head, ...rest] = raw.split(/[(（[]/u);
      if (/\d/u.test(head)) return; // 주소·번호 줄
      const hasHanja = rest.length > 0 || /[一-鿿]/u.test(raw);
      const compact = head.replace(/\s+/gu, "").replace(/^(한글성명|성명|이름)[:：]?/u, "");
      const match = compact.match(/^[가-힣]{2,5}$/u);
      if (!match) return;
      const name = match[0];
      if (NOT_NAMES.has(name) || AGENCY_SUFFIX.test(name)) return;
      let score = 0;
      if (hasHanja) score += 3;
      if (PLACE_SUFFIX.test(name) && !hasHanja) score -= 2;
      if (/(성명|이름)/u.test(raw) || /(성명|이름)\s*$/u.test(lines[index - 1] ?? "")) score += 2;
      if (rrnIndex >= 0 && index < rrnIndex && rrnIndex - index <= 2) score += 2;
      if (name.length >= 2 && name.length <= 4) score += 1;
      found.push({ name, score, index });
    });
    return found.sort((a, b) => b.score - a.score || a.index - b.index);
  }

  function fromMrz(lines) {
    const compact = lines.map((line) => line.replace(/\s+/gu, "").toUpperCase().replace(/[«‹]/gu, "<"));
    for (let index = 0; index < compact.length; index += 1) {
      const line2 = compact[index].match(MRZ_LINE2);
      if (!line2) continue;
      const birth = line2[2];
      const gender = line2[3] === "M" ? "male" : line2[3] === "F" ? "female" : null;
      const line1 = (compact[index - 1] ?? "").match(MRZ_LINE1);
      const romanName = line1 ? line1[1].split("<<").map((part) => part.replace(/</gu, " ").trim()).filter(Boolean).join(" ") : null;
      return { birth: validBirth(birth) ? birth : null, gender, romanName: romanName || null };
    }
    return null;
  }

  // 인식한 글자 전체 → { name, birth, gender }. 찾지 못한 항목은 null.
  function parseIdText(text, type = "idcard") {
    const lines = String(text ?? "").split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
    let birth = null;
    let gender = null;
    let rrnIndex = -1;
    for (let index = 0; index < lines.length && rrnIndex < 0; index += 1) {
      const match = digitize(lines[index]).match(RRN);
      if (!match) continue;
      const candidate = `${match[1]}${match[2]}${match[3]}`;
      if (!validBirth(candidate)) continue;
      birth = candidate;
      gender = "1357".includes(match[4]) ? "male" : "female";
      rrnIndex = index;
    }
    let romanName = null;
    if (!birth || type === "passport") {
      const mrz = fromMrz(lines);
      if (mrz) {
        birth = birth ?? mrz.birth;
        gender = gender ?? mrz.gender;
        romanName = mrz.romanName;
      }
    }
    const name = nameCandidates(lines, rrnIndex)[0]?.name ?? romanName ?? null;
    return { name, birth, gender };
  }

  // ---------- 브라우저 쪽: 엔진 불러오기·사진 다듬기·인식 ----------
  const asset = (path) => new URL(`vendor/tesseract/${path}`, document.baseURI).href;
  let enginePromise = null;
  function loadEngine() {
    if (root.Tesseract) return Promise.resolve(root.Tesseract);
    enginePromise ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = asset("tesseract.min.js");
      script.onload = () => (root.Tesseract ? resolve(root.Tesseract) : reject(new Error("글자 인식 엔진을 불러오지 못했습니다.")));
      script.onerror = () => { enginePromise = null; script.remove(); reject(new Error("글자 인식 엔진을 불러오지 못했습니다.")); };
      document.head.append(script);
    });
    return enginePromise;
  }

  // 흑백·대비 늘리기, 긴 변 1600px. 원본 사진(source canvas)은 바꾸지 않는다.
  function prepare(source) {
    const scale = Math.min(1, 1600 / Math.max(source.width, source.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(source.width * scale);
    canvas.height = Math.round(source.height * scale);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    const pixels = image.data;
    let low = 255;
    let high = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      const gray = Math.round(pixels[index] * 0.299 + pixels[index + 1] * 0.587 + pixels[index + 2] * 0.114);
      pixels[index] = gray;
      if (gray < low) low = gray;
      if (gray > high) high = gray;
    }
    const range = Math.max(1, high - low);
    for (let index = 0; index < pixels.length; index += 4) {
      const value = Math.round(((pixels[index] - low) * 255) / range);
      pixels[index] = pixels[index + 1] = pixels[index + 2] = value;
    }
    context.putImageData(image, 0, 0);
    return canvas;
  }

  // 인식 한 번. 돌려받은 cancel()을 부르면 엔진을 바로 종료한다.
  // 엔진 파일이 막히면(CSP·네트워크) 작업자가 오류 없이 멈추므로 시간 제한으로 끝낸다.
  const TIME_LIMIT_MS = 120000;
  function recognize(sourceCanvas, type, onProgress) {
    let worker = null;
    let cancelled = false;
    let timer = null;
    const run = (async () => {
      const Tesseract = await loadEngine();
      if (cancelled) throw new Error("cancelled");
      worker = await Tesseract.createWorker("kor", Tesseract.OEM.LSTM_ONLY, {
        workerPath: asset("worker.min.js"),
        corePath: asset("core"),
        langPath: asset("lang"),
        workerBlobURL: false, // CSP: blob: 작업자 금지, 같은 출처 파일만
        logger: (message) => {
          if (message.status === "recognizing text") onProgress?.({ stage: "recognize", progress: message.progress });
          else onProgress?.({ stage: "load", progress: message.progress ?? 0 });
        },
      });
      if (cancelled) throw new Error("cancelled");
      try {
        const { data } = await worker.recognize(prepare(sourceCanvas));
        return parseIdText(data.text, type);
      } finally {
        await worker.terminate().catch(() => {});
        worker = null;
      }
    })();
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        cancelled = true;
        worker?.terminate().catch(() => {});
        worker = null;
        reject(new Error("timeout"));
      }, TIME_LIMIT_MS);
    });
    const promise = Promise.race([run, timeout]).finally(() => clearTimeout(timer));
    run.catch(() => {}); // 시간 초과 뒤 늦게 오는 실패는 무시
    return {
      promise,
      cancel() {
        clearTimeout(timer);
        cancelled = true;
        worker?.terminate().catch(() => {});
        worker = null;
      },
    };
  }

  root.GpassIdOcr = { parseIdText, recognize };
})(typeof window !== "undefined" ? window : globalThis);
