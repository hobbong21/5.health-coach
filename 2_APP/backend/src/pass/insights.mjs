// AI 인사이트(/api/insights/*) — 공개 · 검증된 기준만 쓴다(사용자 결정 2026-12-10).
// 1) 건강 점수: 미국심장협회 Life's Essential 8(LE8, Lloyd-Jones 2022). 8개 항목 0~100점의 평균.
//    식사 항목만 한국형: 한국 성인 영양지수(NQ-2021)를 한국 성인 백분위로 바꿔 LE8 점수로 매긴다.
//    BMI는 아시아·태평양 기준 밴드를 쓴다. 8개가 다 있어야 종합 점수를 낸다(빠진 항목은 무엇을 넣으면 되는지 안내).
// 2) 심혈관 위험 참고: 2013 ACC/AHA Pooled Cohort Equations(10년 동맥경화성 심혈관질환 위험). 40~79세만.
//    한국인 전용 식이 없어 '백인/기타' 식을 쓰며, 동아시아인에게는 실제보다 높게 나올 수 있다고 함께 적는다.
// 3) 약물유전체 참고: CPIC 지침의 유전자-약물 쌍만. 사용자가 검사 결과지를 보고 넣은 표현형과 복용약을 대조한다.
// 모두 '참고 · 진단 아님'. 계수 · 밴드는 2차 출처(공개 코드)에서 옮겼으며 원문과 대조가 필요하다(기획서 11장).
import { Router } from "express";
import { database } from "../db/database.mjs";
import { auth, invalid, nowIso, rateLimit } from "../auth/core.mjs";
import { activityDays } from "./coach.mjs";
import { ageOf, sexOf, todayKst } from "./care.mjs";

const scale = process.env.NODE_ENV === "test" ? 100 : 1;
const limit = (name, max, windowMs = 60_000) => rateLimit({ max: max * scale, windowMs, key: (request) => `${name}:${request.user?.id ?? request.ip}` });
const band = (value, lowers, points) => { let index = 0; lowers.forEach((lower, i) => { if (value >= lower) index = i; }); return points[index]; };
const parse = (value, fallback) => { try { return JSON.parse(value) ?? fallback; } catch { return fallback; } };

// ---------- 입력(설문 · 약물유전체) ----------
// 한국 성인 영양지수 NQ-2021(한국영양학회, 19~64세): 18문항. 문항 · 보기는 논문 부록 1, 가중치는 표 4, 등급은 표 5.
// (이 · 한 외, 대한영양학회지 2022;55(2):278-295, doi 10.4163/jnh.2022.55.2.278)
// 점수 = 문항 점수(0~100) × NQ 안 문항 가중치의 합. 영역 점수 = 문항 점수 × 영역 안 경로계수의 합.
// ⚠️ 보기별 0~100 점수표는 논문에 없어 '보기 간격을 같게' 가정했다(좋은 쪽 끝 100, 나쁜 쪽 끝 0). 공식 도구와 다를 수 있다.
const FREQ_A = ["거의 먹지 않는다", "2주일에 1번", "일주일에 1–3번", "일주일에 4–6번", "하루에 1번 이상"];
const FREQ_B = ["2주일에 1번 이하", "일주일에 1–3번", "일주일에 4–6번", "하루에 1번", "하루에 2번 이상"];
export const NQ_ITEMS = [
  { no: 1, domain: "balance", inGroup: 0.126, weight: 0.038, good: "high", text: "한 번 식사할 때 김치를 제외한 채소류를 몇 가지나 드십니까?", options: ["거의 먹지 않는다", "1가지", "2가지", "3가지", "4가지 이상"] },
  { no: 2, domain: "balance", inGroup: 0.148, weight: 0.044, good: "high", text: "과일을 얼마나 자주 드십니까?", options: FREQ_B },
  { no: 3, domain: "balance", inGroup: 0.068, weight: 0.020, good: "high", text: "우유 또는 유제품을 얼마나 자주 드십니까?", options: FREQ_B },
  { no: 4, domain: "balance", inGroup: 0.089, weight: 0.027, good: "high", text: "생선류를 얼마나 자주 드십니까?", options: FREQ_A },
  { no: 5, domain: "balance", inGroup: 0.097, weight: 0.029, good: "high", text: "콩이나 두부를 얼마나 자주 드십니까?", options: FREQ_B },
  { no: 6, domain: "balance", inGroup: 0.146, weight: 0.044, good: "high", text: "견과류를 얼마나 자주 드십니까?", options: FREQ_A },
  { no: 7, domain: "balance", inGroup: 0.160, weight: 0.048, good: "high", text: "전곡이나 잡곡류(현미밥, 잡곡밥, 통밀빵 등)를 얼마나 자주 드십니까?", options: ["거의 먹지 않는다", "일주일에 1–3번", "일주일에 4–6번", "하루에 1번", "하루에 2번 이상"] },
  { no: 8, domain: "moderation", inGroup: 0.142, weight: 0.043, good: "low", text: "기름진 빵(꽈배기, 생크림빵 등)이나 스낵 과자류(감자칩, 고구마칩 등)를 얼마나 자주 드십니까?", options: FREQ_A },
  { no: 9, domain: "moderation", inGroup: 0.189, weight: 0.057, good: "low", text: "피자, 햄버거, 프라이드치킨 등의 패스트푸드를 얼마나 자주 드십니까?", options: FREQ_A },
  { no: 10, domain: "moderation", inGroup: 0.076, weight: 0.023, good: "low", text: "맵고 짠 국물음식(라면, 찌개류, 탕류, 국물떡볶이 등)을 얼마나 자주 드십니까?", options: FREQ_B },
  { no: 11, domain: "moderation", inGroup: 0.148, weight: 0.044, good: "low", text: "쇠고기, 돼지고기 같은 붉은색 고기를 얼마나 자주 드십니까?", options: FREQ_A },
  { no: 12, domain: "moderation", inGroup: 0.222, weight: 0.067, good: "low", text: "평소에 햄, 소시지, 베이컨 등의 가공육을 얼마나 자주 드십니까?", options: FREQ_A },
  { no: 13, domain: "balance", inGroup: 0.166, weight: 0.050, good: "high", text: "일주일 동안 아침 식사를 얼마나 자주 하십니까?", options: ["거의 먹지 않는다", "일주일에 1–2번", "일주일에 3–4번", "일주일에 5–6번", "매일"] },
  { no: 14, domain: "moderation", inGroup: 0.223, weight: 0.067, good: "low", text: "과식이나 폭식을 얼마나 자주 하십니까?", options: ["거의 하지 않는다", "한달에 1번", "2주일에 1번", "일주일에 1번", "일주일에 3–4번", "하루에 1번 이상"] },
  { no: 15, domain: "practice", inGroup: 0.411, weight: 0.164, good: "high", text: "평소에 건강에 좋은 식생활을 하려고 얼마나 노력하십니까?", options: ["전혀 노력하지 않는다", "노력하지 않는 편이다", "보통이다", "노력하는 편이다", "매우 노력한다"] },
  { no: 16, domain: "practice", inGroup: 0.203, weight: 0.081, good: "high", text: "외식 시 또는 가공식품을 구입할 때 영양표시를 확인하십니까?", options: ["전혀 확인하지 않는다", "확인하지 않는 편이다", "보통이다", "확인하는 편이다", "항상 확인한다"] },
  { no: 17, domain: "practice", inGroup: 0.179, weight: 0.072, good: "high", text: "음식을 먹기 전에 손을 씻으십니까?", options: ["전혀 씻지 않는다", "씻지 않는 편이다", "보통이다", "씻는 편이다", "항상 씻는다"] },
  { no: 18, domain: "practice", inGroup: 0.207, weight: 0.083, good: "low", text: "남자는 7잔(맥주 5캔 정도), 여자는 5잔(맥주 3캔 정도) 이상의 술을 얼마나 자주 드십니까?", options: ["최근 1년간 전혀 마시지 않았다", "한달에 1번 미만", "한달에 1번 정도", "한달에 2–4번", "일주일에 2–3번 정도", "일주일에 4번 이상"] },
];
// 표 5: 전국 조사(성인 1,000명) 백분위 기준. 상 = 상위 25%(≥75퍼센타일), 하 = 하위 25%.
const NQ_GRADES = { total: [52.7, 68.5], balance: [30.9, 55.8], moderation: [66.1, 85.3], practice: [51.8, 74.5] };
const NQ_DOMAINS = { balance: "균형", moderation: "절제", practice: "실천" };
const gradeOf = (value, [low, high]) => (value >= high ? "상" : value >= low ? "중" : "하");
const itemScore = (item, choice) => { const step = 100 * choice / (item.options.length - 1); return item.good === "high" ? step : 100 - step; };

/** NQ-2021 점수 · 등급. answers: 문항 순서대로 보기 번호(0부터). */
export function nutritionQuotient(answers) {
  if (!Array.isArray(answers) || answers.length !== NQ_ITEMS.length) return null;
  const scores = NQ_ITEMS.map((item, index) => itemScore(item, answers[index]));
  const round = (value) => Math.round(value * 10) / 10;
  // 표 4의 문항 가중치 합은 반올림 때문에 1.001이라 100을 넘지 않게 자른다.
  const total = Math.min(100, round(scores.reduce((sum, score, index) => sum + score * NQ_ITEMS[index].weight, 0)));
  const domains = Object.fromEntries(Object.keys(NQ_DOMAINS).map((key) => {
    const value = round(scores.reduce((sum, score, index) => sum + (NQ_ITEMS[index].domain === key ? score * NQ_ITEMS[index].inGroup : 0), 0));
    return [key, { label: NQ_DOMAINS[key], score: value, grade: gradeOf(value, NQ_GRADES[key]), cuts: NQ_GRADES[key] }];
  }));
  return { total, grade: gradeOf(total, NQ_GRADES.total), cuts: NQ_GRADES.total, domains };
}
// LE8 식사 점수는 '한국 성인 중 백분위'로 매긴다(LE8: 95↑ 100, 75~94 80, 50~74 50, 25~49 25, 25 미만 0).
// 25 · 75퍼센타일은 논문 표 5(52.7 · 68.5). 50퍼센타일은 논문 평균 60.8로, 95퍼센타일은 평균 + 1.645 × 표준편차 11.4 = 79.6으로 근사했다.
const NQ_PERCENTILE_CUTS = [-Infinity, 52.7, 60.8, 68.5, 79.6];
export const PGX_GENES = {
  CYP2C19: ["ultrarapid", "rapid", "normal", "intermediate", "poor"],
  CYP2C9: ["normal", "intermediate", "poor"],
  VKORC1: ["GG", "GA", "AA"],
  SLCO1B1: ["normal", "decreased", "poor"],
  CYP2D6: ["ultrarapid", "normal", "intermediate", "poor"],
  TPMT: ["normal", "intermediate", "poor"],
  NUDT15: ["normal", "intermediate", "poor"],
  DPYD: ["normal", "intermediate", "poor"],
  "HLA-B*58:01": ["positive", "negative"],
  "HLA-B*15:02": ["positive", "negative"],
  "HLA-B*57:01": ["positive", "negative"],
};
const PHENOTYPE_LABELS = {
  ultrarapid: "초고속 대사", rapid: "고속 대사", normal: "정상", intermediate: "중간 대사", poor: "저대사",
  decreased: "기능 감소", GG: "GG", GA: "GA", AA: "AA", positive: "양성(보유)", negative: "음성",
};

// CPIC 유전자-약물 요약(참고). match: 약 이름(한글 · 성분 · 상표). when: 유전자 → 해당 표현형.
const PGX_RULES = [
  { drug: "클로피도그렐", match: /클로피도그렐|플라빅스|clopidogrel/iu, gene: "CYP2C19", when: ["intermediate", "poor"], advice: "약효가 줄어들 수 있어, 심혈관 시술 등에서는 다른 항혈소판제를 고려하도록 권고합니다." },
  { drug: "에스시탈로프람 · 시탈로프람", match: /시탈로프람|렉사프로|citalopram/iu, gene: "CYP2C19", when: ["poor"], advice: "혈중 농도가 높아질 수 있어 낮은 용량을 고려하도록 권고합니다." },
  { drug: "에스시탈로프람 · 시탈로프람", match: /시탈로프람|렉사프로|citalopram/iu, gene: "CYP2C19", when: ["ultrarapid"], advice: "약효가 떨어질 수 있어 다른 약을 고려하도록 권고합니다." },
  { drug: "서트랄린", match: /서트랄린|졸로푸트|sertraline/iu, gene: "CYP2C19", when: ["poor"], advice: "혈중 농도가 높아질 수 있어 낮은 시작 용량을 고려하도록 권고합니다." },
  { drug: "와파린", match: /와파린|쿠마딘|warfarin/iu, gene: "CYP2C9", when: ["intermediate", "poor"], advice: "필요한 용량이 낮을 수 있어 유전형을 반영해 용량을 정하도록 권고합니다." },
  { drug: "와파린", match: /와파린|쿠마딘|warfarin/iu, gene: "VKORC1", when: ["GA", "AA"], advice: "필요한 용량이 낮을 수 있어 유전형을 반영해 용량을 정하도록 권고합니다." },
  { drug: "심바스타틴", match: /심바스타틴|조코|simvastatin/iu, gene: "SLCO1B1", when: ["decreased", "poor"], advice: "근육병증 위험이 높아질 수 있어 다른 스타틴이나 낮은 용량을 고려하도록 권고합니다." },
  { drug: "스타틴(아토르바 · 로수바 등)", match: /아토르바스타틴|로수바스타틴|피타바스타틴|리피토|크레스토|atorvastatin|rosuvastatin/iu, gene: "SLCO1B1", when: ["poor"], advice: "근육병증 위험이 높아질 수 있어 용량 제한이나 다른 스타틴을 고려하도록 권고합니다." },
  { drug: "코데인 · 트라마돌", match: /코데인|트라마돌|울트라셋|codeine|tramadol/iu, gene: "CYP2D6", when: ["ultrarapid"], advice: "독성 위험이 있어 피하도록 권고합니다." },
  { drug: "코데인 · 트라마돌", match: /코데인|트라마돌|울트라셋|codeine|tramadol/iu, gene: "CYP2D6", when: ["poor"], advice: "진통 효과가 없을 수 있어 피하도록 권고합니다." },
  { drug: "아자티오프린 · 머캅토퓨린", match: /아자티오프린|머캅토퓨린|이뮤란|azathioprine|mercaptopurine|thioguanine/iu, gene: "TPMT", when: ["intermediate", "poor"], advice: "골수 억제 위험이 있어 용량을 줄이거나(저대사는 크게) 다른 약을 고려하도록 권고합니다." },
  { drug: "아자티오프린 · 머캅토퓨린", match: /아자티오프린|머캅토퓨린|이뮤란|azathioprine|mercaptopurine|thioguanine/iu, gene: "NUDT15", when: ["intermediate", "poor"], advice: "골수 억제 위험이 있어 용량을 줄이거나(저대사는 크게) 다른 약을 고려하도록 권고합니다." },
  { drug: "플루오로우라실 · 카페시타빈", match: /플루오로우라실|카페시타빈|젤로다|fluorouracil|capecitabine|5-?FU/iu, gene: "DPYD", when: ["intermediate"], advice: "심한 부작용 위험이 있어 용량을 줄이도록 권고합니다." },
  { drug: "플루오로우라실 · 카페시타빈", match: /플루오로우라실|카페시타빈|젤로다|fluorouracil|capecitabine|5-?FU/iu, gene: "DPYD", when: ["poor"], advice: "심한 부작용 위험이 있어 피하도록 권고합니다." },
  { drug: "알로퓨리놀", match: /알로퓨리놀|자이로릭|allopurinol/iu, gene: "HLA-B*58:01", when: ["positive"], advice: "중증 피부 이상반응 위험이 있어 피하도록 권고합니다." },
  { drug: "카바마제핀 · 옥스카바제핀", match: /카바마제핀|테그레톨|옥스카바제핀|트리렙탈|carbamazepine|oxcarbazepine/iu, gene: "HLA-B*15:02", when: ["positive"], advice: "중증 피부 이상반응(스티븐스-존슨 증후군 등) 위험이 있어 피하도록 권고합니다." },
  { drug: "아바카비르", match: /아바카비르|지아겐|abacavir/iu, gene: "HLA-B*57:01", when: ["positive"], advice: "과민반응 위험이 있어 피하도록 권고합니다." },
];

function profileOf(userId) {
  const row = database.prepare("SELECT * FROM insight_profile WHERE user_id = ?").get(userId);
  const bool = (value) => (value == null ? null : Boolean(value));
  return {
    smoking: row?.smoking ?? null, quitYear: row?.quit_year ?? null, ndsCurrent: bool(row?.nds_current), homeSmoker: bool(row?.home_smoker),
    diabetes: bool(row?.diabetes), hba1c: row?.hba1c ?? null, bpTreated: bool(row?.bp_treated), lipidTreated: bool(row?.lipid_treated),
    nq: parse(row?.nq, null), pgx: parse(row?.pgx, {}), updatedAt: row?.updated_at ?? null,
  };
}

// ---------- 근거 데이터(가장 최근 값) ----------
function latestCheckupValue(userId, code) {
  return database.prepare(`SELECT i.value_num AS value, c.exam_date AS date FROM checkup_items i JOIN checkups c ON c.id = i.checkup_id
    WHERE c.user_id = ? AND i.code = ? AND i.value_num IS NOT NULL ORDER BY c.exam_date DESC LIMIT 1`).get(userId, code) ?? null;
}
function latestBp(userId) {
  const vital = database.prepare("SELECT systolic, diastolic, measured_at FROM vitals WHERE user_id = ? AND type = 'bp' ORDER BY measured_at DESC LIMIT 1").get(userId);
  const sys = latestCheckupValue(userId, "bp_sys");
  const dia = latestCheckupValue(userId, "bp_dia");
  const checkup = sys && dia && sys.date === dia.date ? { systolic: sys.value, diastolic: dia.value, date: sys.date, from: "건강검진" } : null;
  const fromVital = vital ? { systolic: vital.systolic, diastolic: vital.diastolic, date: vital.measured_at.slice(0, 10), from: "바이탈 기록" } : null;
  if (fromVital && checkup) return fromVital.date >= checkup.date ? fromVital : checkup;
  return fromVital ?? checkup;
}
function latestFastingGlucose(userId) {
  const vital = database.prepare("SELECT value, measured_at FROM vitals WHERE user_id = ? AND type = 'glucose' AND context = 'fasting' ORDER BY measured_at DESC LIMIT 1").get(userId);
  const checkup = latestCheckupValue(userId, "fbs");
  const fromVital = vital ? { value: vital.value, date: vital.measured_at.slice(0, 10), from: "바이탈 기록(공복)" } : null;
  const fromCheckup = checkup ? { ...checkup, from: "건강검진" } : null;
  if (fromVital && fromCheckup) return fromVital.date >= fromCheckup.date ? fromVital : fromCheckup;
  return fromVital ?? fromCheckup;
}
function bmiOf(userId) {
  const health = database.prepare("SELECT height, weight, updated_at FROM health_info WHERE user_id = ?").get(userId);
  const height = Number.parseFloat(health?.height) || latestCheckupValue(userId, "height")?.value || null;
  const vital = database.prepare("SELECT value, measured_at FROM vitals WHERE user_id = ? AND type = 'weight' ORDER BY measured_at DESC LIMIT 1").get(userId);
  const weight = vital?.value ?? (Number.parseFloat(health?.weight) || latestCheckupValue(userId, "weight")?.value || null);
  if (height && weight && height > 80 && height < 250) return { value: Math.round((weight / (height / 100) ** 2) * 10) / 10, from: `키 ${height}cm · 몸무게 ${weight}kg` };
  const checkup = latestCheckupValue(userId, "bmi");
  return checkup ? { value: checkup.value, from: `건강검진 ${checkup.date}` } : null;
}
function lipidsOf(userId) {
  const tc = latestCheckupValue(userId, "tc");
  const hdl = latestCheckupValue(userId, "hdl");
  return tc && hdl && tc.date === hdl.date ? { tc: tc.value, hdl: hdl.value, date: tc.date } : null;
}

// ---------- Life's Essential 8 ----------
export function lifesEssential8(userId) {
  const profile = profileOf(userId);
  const today = todayKst();
  const components = [];
  const add = (key, label, score, basis, missing = null) => components.push({ key, label, score: score == null ? null : Math.max(0, Math.round(score)), basis, missing });

  // 1 식사: 한국 성인 영양지수(NQ-2021) → 한국 성인 중 백분위 → LE8 점수
  const nq = nutritionQuotient(profile.nq);
  if (nq) add("diet", "식사", band(nq.total, NQ_PERCENTILE_CUTS, [0, 25, 50, 80, 100]), `한국 성인 영양지수 ${nq.total}점(${nq.grade})`);
  else add("diet", "식사", null, null, "식사 설문(한국 성인 영양지수 18문항)을 해 주세요");

  // 2 신체활동(최근 7일 활동 시간 합, 분/주)
  const week = activityDays(userId, 7, today).filter((day) => day.activeMinutes != null);
  if (week.length) {
    const minutes = week.reduce((sum, day) => sum + day.activeMinutes, 0);
    add("activity", "신체활동", minutes === 0 ? 0 : band(minutes, [-Infinity, 30, 60, 90, 120, 150], [20, 40, 60, 80, 90, 100]), `최근 7일 활동 ${minutes}분(기록한 ${week.length}일)`);
  } else add("activity", "신체활동", null, null, "헬스케어 › 활동에 활동 시간을 기록해 주세요");

  // 3 니코틴
  if (profile.smoking) {
    let score = profile.smoking === "never" ? 100 : profile.smoking === "current" ? 0
      : profile.quitYear ? band(Number(today.slice(0, 4)) - profile.quitYear, [-Infinity, 1, 5], [25, 50, 75]) : null;
    if (score != null && profile.ndsCurrent && score > 25) score = 25;
    if (score != null && profile.homeSmoker && score > 0) score -= 20;
    add("nicotine", "니코틴", score, { never: "흡연한 적 없음", former: `금연${profile.quitYear ? `(${profile.quitYear}년)` : ""}`, current: "현재 흡연" }[profile.smoking]
      + (profile.ndsCurrent ? " · 전자담배 사용" : "") + (profile.homeSmoker ? " · 집 안 간접흡연" : ""), score == null ? "금연한 해를 넣어 주세요" : null);
  } else add("nicotine", "니코틴", null, null, "흡연 설문을 해 주세요");

  // 4 수면(최근 7일 평균, 3일 이상 기록)
  const sleeps = activityDays(userId, 7, today).map((day) => day.sleepMinutes).filter((value) => value != null);
  if (sleeps.length >= 3) {
    const hours = sleeps.reduce((a, b) => a + b, 0) / sleeps.length / 60;
    add("sleep", "수면", band(hours, [-Infinity, 4, 5, 6, 7, 9, 10], [0, 20, 40, 70, 100, 90, 40]), `최근 평균 ${hours.toFixed(1)}시간(${sleeps.length}일)`);
  } else add("sleep", "수면", null, null, "수면을 3일 이상 기록해 주세요");

  // 5 체질량지수(아시아·태평양 밴드)
  const bmi = bmiOf(userId);
  if (bmi && bmi.value >= 18.5) add("bmi", "체질량지수", band(bmi.value, [-Infinity, 23, 25, 30, 35], [100, 75, 50, 25, 0]), `BMI ${bmi.value} (${bmi.from}, 아시아 기준)`);
  else add("bmi", "체질량지수", null, bmi ? `BMI ${bmi.value}` : null, bmi ? "BMI 18.5 미만은 이 지표로 점수를 내지 않습니다" : "건강정보에 키 · 몸무게를 넣어 주세요");

  // 6 혈중 지질(비HDL = 총콜레스테롤 − HDL)
  const lipids = lipidsOf(userId);
  if (lipids) {
    const nonHdl = lipids.tc - lipids.hdl;
    let score = band(nonHdl, [-Infinity, 130, 160, 190, 220], [100, 60, 40, 20, 0]);
    if (profile.lipidTreated) score -= 20;
    add("lipids", "혈중 지질", score, `비HDL ${Math.round(nonHdl)}mg/dL (건강검진 ${lipids.date})${profile.lipidTreated ? " · 약 복용 −20" : ""}`);
  } else add("lipids", "혈중 지질", null, null, "건강검진 기록에 총콜레스테롤 · HDL을 넣어 주세요");

  // 7 혈당
  if (profile.diabetes) {
    if (profile.hba1c != null) add("glucose", "혈당", band(profile.hba1c, [-Infinity, 7, 8, 9, 10], [40, 30, 20, 10, 0]), `당뇨 · 당화혈색소 ${profile.hba1c}%`);
    else add("glucose", "혈당", null, "당뇨", "당뇨가 있으면 당화혈색소(HbA1c)가 필요합니다");
  } else if (profile.hba1c != null) {
    add("glucose", "혈당", profile.hba1c < 5.7 ? 100 : 60, `당화혈색소 ${profile.hba1c}%`);
  } else {
    const glucose = latestFastingGlucose(userId);
    if (glucose) add("glucose", "혈당", glucose.value < 100 ? 100 : 60, `공복혈당 ${glucose.value}mg/dL (${glucose.from} ${glucose.date})`);
    else add("glucose", "혈당", null, null, "공복혈당(건강검진 또는 공복 혈당 기록)이 필요합니다");
  }

  // 8 혈압(수축기 · 이완기 중 낮은 점수, 치료 중 −20)
  const bp = latestBp(userId);
  if (bp?.systolic && bp?.diastolic) {
    let score = Math.min(band(bp.systolic, [-Infinity, 120, 130, 140, 160], [100, 75, 50, 25, 0]), band(bp.diastolic, [-Infinity, 80, 90, 100], [100, 50, 25, 0]));
    if (profile.bpTreated) score -= 20;
    add("bp", "혈압", score, `${bp.systolic}/${bp.diastolic}mmHg (${bp.from} ${bp.date})${profile.bpTreated ? " · 약 복용 −20" : ""}`);
  } else add("bp", "혈압", null, null, "혈압을 기록해 주세요(바이탈 또는 건강검진)");

  const scored = components.filter((component) => component.score != null);
  const total = scored.length === 8 ? Math.round(scored.reduce((sum, component) => sum + component.score, 0) / 8) : null;
  return {
    total, level: total == null ? null : total >= 80 ? "high" : total >= 50 ? "moderate" : "low",
    levelLabel: total == null ? null : total >= 80 ? "높음(좋음)" : total >= 50 ? "보통" : "낮음",
    available: scored.length, components,
    basis: "미국심장협회 Life's Essential 8(2022). 8개 항목 0~100점의 평균. BMI는 아시아·태평양 기준. 참고용이며 진단이 아닙니다.",
  };
}

// ---------- 10년 심혈관 위험(Pooled Cohort Equations, 참고) ----------
const PCE = {
  female: { lnAge: -29.799, lnAge2: 4.884, lnTc: 13.54, lnAgeTc: -3.114, lnHdl: -13.578, lnAgeHdl: 3.149, lnTreated: 2.019, lnUntreated: 1.957, smoker: 7.574, lnAgeSmoker: -1.665, diabetes: 0.661, mean: -29.1817, s10: 0.96652 },
  male: { lnAge: 12.344, lnAge2: 0, lnTc: 11.853, lnAgeTc: -2.664, lnHdl: -7.99, lnAgeHdl: 1.769, lnTreated: 1.797, lnUntreated: 1.764, smoker: 7.837, lnAgeSmoker: -1.795, diabetes: 0.658, mean: 61.1816, s10: 0.91436 },
};
export function pooledCohortRisk(userId) {
  const age = ageOf(userId);
  const sex = sexOf(userId);
  const profile = profileOf(userId);
  const lipids = lipidsOf(userId);
  const bp = latestBp(userId);
  const glucose = latestFastingGlucose(userId);
  const diabetes = profile.diabetes ?? (glucose ? glucose.value >= 126 : null);
  const missing = [
    age == null ? "생년월일" : null, sex == null ? "성별" : null, lipids ? null : "총콜레스테롤 · HDL(건강검진)", bp?.systolic ? null : "수축기 혈압",
    profile.smoking ? null : "흡연 설문", profile.bpTreated == null ? "혈압약 복용 여부" : null, diabetes == null ? "당뇨 여부" : null,
  ].filter(Boolean);
  const base = {
    model: "2013 ACC/AHA Pooled Cohort Equations(10년 동맥경화성 심혈관질환 위험)",
    caveats: [
      "한국인 전용 식이 아니라 '백인/기타' 식을 씁니다. 동아시아인에게는 실제보다 높게 나올 수 있습니다.",
      "참고용이며 진단이 아닙니다. 치료 여부는 의료진과 상의하세요. 국민건강보험공단 건강검진 결과의 '건강위험평가'도 함께 보세요.",
    ],
  };
  if (missing.length) return { ...base, risk: null, missing };
  if (age < 40 || age > 79) return { ...base, risk: null, missing: [], note: "이 모델은 40~79세에만 씁니다." };
  const c = PCE[sex];
  const lnAge = Math.log(age);
  const lnTc = Math.log(lipids.tc);
  const lnHdl = Math.log(lipids.hdl);
  const lnSbp = Math.log(bp.systolic);
  const smoker = profile.smoking === "current" ? 1 : 0;
  const sum = c.lnAge * lnAge + c.lnAge2 * lnAge ** 2 + c.lnTc * lnTc + c.lnAgeTc * lnAge * lnTc + c.lnHdl * lnHdl + c.lnAgeHdl * lnAge * lnHdl
    + (profile.bpTreated ? c.lnTreated : c.lnUntreated) * lnSbp + c.smoker * smoker + c.lnAgeSmoker * lnAge * smoker + c.diabetes * (diabetes ? 1 : 0);
  const risk = Math.round((1 - c.s10 ** Math.exp(sum - c.mean)) * 1000) / 10;
  const category = risk < 5 ? "낮음(5% 미만)" : risk < 7.5 ? "경계(5~7.4%)" : risk < 20 ? "중간(7.5~19.9%)" : "높음(20% 이상)";
  return {
    ...base, risk, category, missing: [],
    inputs: { age, sex, tc: lipids.tc, hdl: lipids.hdl, systolic: bp.systolic, bpTreated: Boolean(profile.bpTreated), smoker: Boolean(smoker), diabetes: Boolean(diabetes) },
  };
}

// ---------- 약물유전체(CPIC, 참고) ----------
export function pharmacogenomics(userId) {
  const { pgx } = profileOf(userId);
  const meds = [
    ...database.prepare("SELECT name FROM medications WHERE user_id = ?").all(userId).map((row) => row.name),
    ...`${database.prepare("SELECT meds FROM health_info WHERE user_id = ?").get(userId)?.meds ?? ""}`.split(/[,·\n/]/u).map((name) => name.trim()).filter(Boolean),
  ];
  const results = [];
  for (const rule of PGX_RULES) {
    if (!rule.when.includes(pgx[rule.gene])) continue;
    const taking = meds.filter((name) => rule.match.test(name));
    results.push({ gene: rule.gene, phenotype: pgx[rule.gene], phenotypeLabel: PHENOTYPE_LABELS[pgx[rule.gene]], drug: rule.drug, advice: rule.advice, taking });
  }
  results.sort((a, b) => b.taking.length - a.taking.length);
  return {
    genes: Object.fromEntries(Object.entries(PGX_GENES).map(([gene, values]) => [gene, values.map((value) => ({ value, label: PHENOTYPE_LABELS[value] }))])),
    entered: pgx, results, medsChecked: meds.length,
    basis: "CPIC(Clinical Pharmacogenetics Implementation Consortium) 지침 요약. 검사 결과지를 보고 직접 넣은 값입니다. 약을 스스로 바꾸거나 끊지 말고 의사 · 약사와 상의하세요.",
  };
}

/** 화면용 영양지수 결과 + 대상 연령 안내. */
function nqView(userId) {
  const result = nutritionQuotient(profileOf(userId).nq);
  const age = ageOf(userId);
  return {
    result,
    ageNote: age != null && (age < 19 || age > 64) ? "한국 성인 영양지수는 19~64세용입니다. 다른 나이에는 참고로만 보세요." : null,
    basis: "한국영양학회 성인 영양지수(NQ-2021). 등급은 한국 성인 1,000명 조사의 백분위(상 = 상위 25%, 하 = 하위 25%). 보기별 점수는 논문에 없어 간격을 같게 계산했습니다.",
  };
}

/** AI 문맥용 한 줄. */
export function insightsContext(userId) {
  const le8 = lifesEssential8(userId);
  return le8.total != null ? `Life's Essential 8 ${le8.total}점(${le8.levelLabel})` : `Life's Essential 8 항목 ${le8.available}/8 계산됨(${le8.components.filter((c) => c.score != null).map((c) => `${c.label} ${c.score}`).join(", ") || "없음"})`;
}

export function createInsightsRouter() {
  const router = Router();
  router.use("/insights", auth);
  router.get("/insights", (request, response) => {
    response.json({
      ok: true, profile: profileOf(request.user.id),
      nqItems: NQ_ITEMS.map(({ no, domain, text, options }) => ({ no, domain, domainLabel: NQ_DOMAINS[domain], text, options })),
      nq: nqView(request.user.id),
      le8: lifesEssential8(request.user.id), cvdRisk: pooledCohortRisk(request.user.id), pgx: pharmacogenomics(request.user.id),
    });
  });
  router.put("/insights/profile", limit("insights", 30), (request, response) => {
    const body = request.body ?? {};
    const current = profileOf(request.user.id);
    const flag = (key) => (body[key] === undefined ? current[key] : body[key]);
    if (body.smoking !== undefined && body.smoking !== null && !["never", "former", "current"].includes(body.smoking)) return invalid(response, "흡연 값이 올바르지 않습니다");
    if (body.quitYear !== undefined && body.quitYear !== null && !(Number.isInteger(body.quitYear) && body.quitYear >= 1940 && body.quitYear <= Number(todayKst().slice(0, 4)))) return invalid(response, "금연한 해가 올바르지 않습니다");
    for (const key of ["ndsCurrent", "homeSmoker", "diabetes", "bpTreated", "lipidTreated"])
      if (body[key] !== undefined && body[key] !== null && typeof body[key] !== "boolean") return invalid(response, `${key}는 true · false · null입니다`);
    if (body.hba1c !== undefined && body.hba1c !== null && !(typeof body.hba1c === "number" && body.hba1c >= 3 && body.hba1c <= 20)) return invalid(response, "당화혈색소는 3~20%입니다");
    if (body.nq !== undefined && body.nq !== null && !(Array.isArray(body.nq) && body.nq.length === NQ_ITEMS.length
      && body.nq.every((value, index) => Number.isInteger(value) && value >= 0 && value < NQ_ITEMS[index].options.length))) return invalid(response, `식사 설문은 ${NQ_ITEMS.length}문항 모두 답해 주세요`);
    if (body.pgx !== undefined) {
      if (typeof body.pgx !== "object" || body.pgx === null || Array.isArray(body.pgx)) return invalid(response, "약물유전체 값 형식이 올바르지 않습니다");
      for (const [gene, value] of Object.entries(body.pgx)) if (!PGX_GENES[gene] || (value !== null && !PGX_GENES[gene].includes(value))) return invalid(response, `알 수 없는 유전자 · 표현형입니다: ${gene}`);
    }
    const pgx = body.pgx === undefined ? current.pgx : Object.fromEntries(Object.entries(body.pgx).filter(([, value]) => value));
    const toInt = (value) => (value == null ? null : value ? 1 : 0);
    database.prepare(`INSERT INTO insight_profile(user_id, smoking, quit_year, nds_current, home_smoker, diabetes, hba1c, bp_treated, lipid_treated, nq, pgx, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET smoking = excluded.smoking, quit_year = excluded.quit_year,
      nds_current = excluded.nds_current, home_smoker = excluded.home_smoker, diabetes = excluded.diabetes, hba1c = excluded.hba1c,
      bp_treated = excluded.bp_treated, lipid_treated = excluded.lipid_treated, nq = excluded.nq, pgx = excluded.pgx, updated_at = excluded.updated_at`)
      .run(request.user.id, flag("smoking"), flag("quitYear"), toInt(flag("ndsCurrent")), toInt(flag("homeSmoker")), toInt(flag("diabetes")), flag("hba1c"),
        toInt(flag("bpTreated")), toInt(flag("lipidTreated")), JSON.stringify(flag("nq")), JSON.stringify(pgx), nowIso());
    response.json({ ok: true, profile: profileOf(request.user.id) });
  });
  return router;
}
