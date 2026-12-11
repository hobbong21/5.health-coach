// AI 건강 컨설턴트(2026-12-10)
// - 능동 브리핑: 사용자가 정한 시각(KST)에 날씨 · 움직임 · 생체 리듬 · 가족력 · 오늘 할 일을 모아 닥터 메시지로 보낸다.
// - 수동 상담: 사용자가 물으면 내 기록을 바탕으로 Claude가 답한다(동의한 사람만, 응급 신호는 규칙으로 바로 119 안내).
// 원칙: 화면과 브리핑에는 서버가 가진 사실과 공개 기준만 쓴다. 전통 바이오리듬은 '재미용'으로만 따로 보여 준다.
import { randomUUID } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { Router } from "express";
import { database } from "../db/database.mjs";
import { auth, fail, invalid, nowIso, rateLimit } from "../auth/core.mjs";
import { pushConsultantMessage } from "./services.mjs";
import { latestCheckupSummary, wearableContext } from "./records.mjs";
import { insightsContext } from "./insights.mjs";
import { touchSignal } from "./guardian.mjs";
import { VITAL_TYPES, familyRisk, latestVitals, medicationsToday, todayKst, upcomingAppointments } from "./care.mjs";

const test = process.env.NODE_ENV === "test";
const scale = test ? 100 : 1;
const limit = (name, max, windowMs = 60_000) => rateLimit({ max: max * scale, windowMs, key: (request) => `${name}:${request.user?.id ?? request.ip}` });
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;
const kst = (date = new Date()) => new Date(date.getTime() + 9 * 3_600_000).toISOString();
const nowHmKst = () => kst().slice(11, 16);
const addDays = (day, delta) => new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);
const average = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

// ---------- AI 연결(Anthropic API) ----------
// 키: ANTHROPIC_API_KEY(또는 ANTHROPIC_AUTH_TOKEN). `ant auth login`으로 로그인한 서버라면 GPASS_AI=on으로 켠다.
export const AI_MODEL = (process.env.GPASS_AI_MODEL || "claude-opus-5-5").trim();
export const aiConfigured = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.GPASS_AI === "on");
let client;
const anthropic = () => (client ??= new Anthropic({ timeout: 90_000, maxRetries: 2 }));

const SYSTEM = `당신은 가족 헬스케어 앱 헬스케어커넥트의 'AI 컨설턴트 닥터'입니다. 한국어로, 따뜻하지만 간결하게 답합니다.

역할
- 사용자의 건강 기록(건강정보·바이탈·복약·움직임·수면·컨디션·가족 병력)과 오늘의 날씨를 보고, 예방과 생활 관리에 도움이 되는 조언을 합니다.
- 기록에 있는 사실을 근거로 말하고, 어떤 기록을 보고 판단했는지 짧게 밝힙니다. 기록에 없는 것은 추측하지 말고 필요하면 물어봅니다.

지켜야 할 것
- 진단하거나 병명을 확정하지 않습니다. 약을 새로 시작·중단·변경하라고 지시하지 않습니다(복약 변경은 담당 의사·약사와 상의하도록 안내).
- 가슴 통증, 숨이 참, 한쪽 마비, 말이 어눌함, 의식 저하, 심한 출혈 같은 응급 신호가 보이면 가장 먼저 119에 연락하라고 안내합니다.
- 자해·자살 생각이 보이면 자살예방상담전화 109(24시간)와 119를 먼저 안내하고 공감하며 답합니다.
- 유전·가족력 위험은 확률이나 점수를 지어내지 말고, 검진 시기와 유전 상담을 의료진과 상의하도록 권합니다.
- 숫자 기준을 말할 때는 널리 쓰이는 공개 기준(대한고혈압학회, 대한당뇨병학회, WHO 신체활동 권고, 환경부 미세먼지 등급 등)만 씁니다.

형식
- 모바일 채팅 화면에 맞게 3~8문장 또는 짧은 목록으로 답합니다. 마크다운 표나 제목은 쓰지 않습니다.
- 필요하면 마지막에 '오늘 해 볼 것' 한두 가지를 제안합니다.`;

/** Claude에 한 번 묻는다. 거절(refusal)이나 오류면 null과 이유를 돌려준다. */
export async function askClaude({ system, messages, effort }) {
  try {
    // fallbacks: 안전 분류기가 거절하면 서버가 같은 요청을 대체 모델로 다시 돌린다.
    const response = await anthropic().beta.messages.create({
      model: AI_MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort },
      system,
      messages,
    });
    if (response.stop_reason === "refusal") return { text: null, reason: "refusal" };
    const text = response.content.filter((block) => block.type === "text").map((block) => block.text).join("\n").trim();
    return text ? { text, reason: null } : { text: null, reason: "empty" };
  } catch (error) {
    let reason = "error";
    if (error instanceof Anthropic.AuthenticationError) reason = "auth";
    else if (error instanceof Anthropic.RateLimitError) reason = "rate_limit";
    else if (error instanceof Anthropic.APIConnectionError) reason = "connection";
    else if (error instanceof Anthropic.APIError) reason = `api_${error.status}`;
    process.stderr.write(`[AI 컨설턴트] ${reason}: ${error?.message ?? error}\n`);
    return { text: null, reason };
  }
}

// ---------- 설정 ----------
// 날씨 지역: 시·도 대표 지점(도청·시청 소재지). 사용자 위치는 외부로 보내지 않는다.
export const REGIONS = {
  seoul: ["서울", 37.5665, 126.978], busan: ["부산", 35.1796, 129.0756], daegu: ["대구", 35.8714, 128.6014],
  incheon: ["인천", 37.4563, 126.7052], gwangju: ["광주", 35.1595, 126.8526], daejeon: ["대전", 36.3504, 127.3845],
  ulsan: ["울산", 35.5384, 129.3114], sejong: ["세종", 36.48, 127.289], gyeonggi: ["경기(수원)", 37.2636, 127.0286],
  gangwon: ["강원(춘천)", 37.8813, 127.7298], chungbuk: ["충북(청주)", 36.6424, 127.489], chungnam: ["충남(홍성)", 36.6012, 126.6608],
  jeonbuk: ["전북(전주)", 35.8242, 127.148], jeonnam: ["전남(무안)", 34.9906, 126.4817], gyeongbuk: ["경북(안동)", 36.5684, 128.7294],
  gyeongnam: ["경남(창원)", 35.228, 128.6811], jeju: ["제주", 33.4996, 126.5312],
};
const settingsOf = (userId) => {
  const row = database.prepare("SELECT * FROM consultant_settings WHERE user_id = ?").get(userId);
  return {
    briefingEnabled: Boolean(row?.briefing_enabled),
    briefingTime: row?.briefing_time ?? "07:30",
    region: row?.region ?? null,
    funBiorhythm: Boolean(row?.fun_biorhythm),
    aiConsentAt: row?.ai_consent_at ?? null,
    lastBriefingDate: row?.last_briefing_date ?? null,
  };
};
const settingsOut = (settings) => ({
  ...settings,
  aiConsent: Boolean(settings.aiConsentAt),
  regions: Object.entries(REGIONS).map(([code, [label]]) => ({ code, label })),
  ai: { configured: aiConfigured(), model: AI_MODEL },
});

// ---------- 날씨(Open-Meteo, 키 없음) ----------
// 기준: 환경부 미세먼지 예보 등급, 기상청 폭염·한파 특보 기준, WHO 자외선 지수 구간.
const weatherCache = new Map();
async function weatherFor(region) {
  if (!region || !REGIONS[region]) return { weather: null, reason: "지역을 고르지 않았습니다" };
  if (process.env.GPASS_WEATHER === "off" || (test && process.env.GPASS_WEATHER !== "on")) return { weather: null, reason: "날씨 연결이 꺼져 있습니다" };
  const cached = weatherCache.get(region);
  if (cached && Date.now() - cached.at < 3_600_000) return { weather: cached.weather, reason: null };
  const [label, latitude, longitude] = REGIONS[region];
  const query = `latitude=${latitude}&longitude=${longitude}&timezone=Asia%2FSeoul`;
  try {
    const [forecast, air] = await Promise.all([
      fetch(`https://api.open-meteo.com/v1/forecast?${query}&current=temperature_2m,relative_humidity_2m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max&forecast_days=1`, { signal: AbortSignal.timeout(8000) }).then((response) => (response.ok ? response.json() : null)),
      fetch(`https://air-quality-api.open-meteo.com/v1/air-quality?${query}&current=pm10,pm2_5`, { signal: AbortSignal.timeout(8000) }).then((response) => (response.ok ? response.json() : null)).catch(() => null),
    ]);
    if (!forecast?.daily) return { weather: null, reason: "날씨를 받아 오지 못했습니다" };
    const round = (value) => (typeof value === "number" ? Math.round(value * 10) / 10 : null);
    const weather = {
      region, label, source: "Open-Meteo", fetchedAt: nowIso(),
      tempNow: round(forecast.current?.temperature_2m), humidity: round(forecast.current?.relative_humidity_2m),
      tempMax: round(forecast.daily.temperature_2m_max?.[0]), tempMin: round(forecast.daily.temperature_2m_min?.[0]),
      precipProb: round(forecast.daily.precipitation_probability_max?.[0]), uvMax: round(forecast.daily.uv_index_max?.[0]),
      pm10: round(air?.current?.pm10), pm25: round(air?.current?.pm2_5),
    };
    weatherCache.set(region, { at: Date.now(), weather });
    return { weather, reason: null };
  } catch (error) {
    process.stderr.write(`[날씨] ${region}: ${error.message}\n`);
    return { weather: null, reason: "날씨를 받아 오지 못했습니다" };
  }
}
const grade = (value, cuts) => (value == null ? null : value <= cuts[0] ? "좋음" : value <= cuts[1] ? "보통" : value <= cuts[2] ? "나쁨" : "매우 나쁨");
export function weatherAdvice(weather, conditions = "") {
  if (!weather) return [];
  const lines = [];
  const lungs = /천식|폐|COPD|기관지|호흡/u.test(conditions);
  const heart = /고혈압|심장|협심|심근|부정맥|뇌졸중|중풍/u.test(conditions);
  const dust = [grade(weather.pm25, [15, 35, 75]), grade(weather.pm10, [30, 80, 150])];
  const worst = dust.includes("매우 나쁨") ? "매우 나쁨" : dust.includes("나쁨") ? "나쁨" : null;
  if (worst) lines.push(`미세먼지 ${worst}(PM2.5 ${weather.pm25 ?? "-"}·PM10 ${weather.pm10 ?? "-"}㎍/㎥): 야외 운동은 실내로 바꾸고, 외출할 때는 KF80 이상 마스크를 쓰세요.${lungs ? " 호흡기 질환이 있으니 특히 조심하세요." : ""}`);
  if (weather.tempMax != null && weather.tempMax >= 33) lines.push(`낮 최고 ${weather.tempMax}℃ 폭염 수준: 12~17시 야외 활동을 피하고 물을 자주 드세요.${heart ? " 심혈관 질환이 있으면 무리하지 마세요." : ""}`);
  else if (weather.tempMax != null && weather.tempMax >= 31) lines.push(`낮 최고 ${weather.tempMax}℃: 더위에 대비해 물을 챙기세요.`);
  if (weather.tempMin != null && weather.tempMin <= -12) lines.push(`아침 최저 ${weather.tempMin}℃ 한파 수준: 외출을 줄이고 목·손을 따뜻하게 하세요.${heart ? " 추위에는 혈압이 오르기 쉬우니 아침 혈압을 재 보세요." : ""}`);
  else if (weather.tempMin != null && weather.tempMin <= -5) lines.push(`아침 최저 ${weather.tempMin}℃: 보온에 신경 쓰세요.${heart ? " 추위에는 혈압이 오르기 쉽습니다." : ""}`);
  if (weather.tempMax != null && weather.tempMin != null && weather.tempMax - weather.tempMin >= 10) lines.push(`일교차 ${Math.round(weather.tempMax - weather.tempMin)}℃: 겉옷을 챙기세요.`);
  if (weather.precipProb != null && weather.precipProb >= 60) lines.push(`강수 확률 ${weather.precipProb}%: 걷기는 실내(계단·실내 걷기)로 바꿔 보세요.`);
  if (weather.uvMax != null && weather.uvMax >= 8) lines.push(`자외선 매우 높음(${weather.uvMax}): 한낮 햇볕을 피하고 자외선 차단제를 바르세요.`);
  else if (weather.uvMax != null && weather.uvMax >= 6) lines.push(`자외선 높음(${weather.uvMax}): 외출 시 자외선 차단제를 바르세요.`);
  if (!lines.length) lines.push("날씨로 특별히 조심할 것은 없습니다. 가벼운 야외 걷기에 좋은 날입니다.");
  return lines;
}

// ---------- 움직임 ----------
const SOURCE_ORDER = { healthkit: 0, health_connect: 0, manual: 1 }; // 같은 날은 기기 기록을 먼저 쓴다.
export function activityDays(userId, days = 14, until = todayKst()) {
  const from = addDays(until, -(days - 1));
  const rows = database.prepare("SELECT * FROM activity_logs WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date").all(userId, from, until);
  const byDay = new Map();
  for (const row of rows.sort((a, b) => SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source])) {
    const day = byDay.get(row.date) ?? { date: row.date, steps: null, activeMinutes: null, sleepMinutes: null, sources: [] };
    day.steps ??= row.steps; day.activeMinutes ??= row.active_minutes; day.sleepMinutes ??= row.sleep_minutes;
    day.sources.push(row.source);
    byDay.set(row.date, day);
  }
  return [...byDay.values()];
}
// ---------- 오늘의 움직임: 걸음 수 · 스마트 디바이스 사용 시간과 단계별 문구 ----------
// 걸음 단계(2천 · 5천 · 1만 보)를 넘을 때마다 격려 문구가 바뀐다. 사용 시간 문구는 생활 습관 주의 환기용(진단 아님).
export const STEP_TIERS = [
  { min: 0, next: 2000, level: "start", title: "오늘의 첫걸음을 떼 볼까요?", body: "가볍게 10분만 걸어도 1,000보쯤이에요. 지금 일어나 한 바퀴 돌아봐요." },
  { min: 2000, next: 5000, level: "good", title: "2천 보 돌파! 몸이 깨어나고 있어요", body: "좋은 출발이에요. 5천 보까지 조금만 더 가 볼까요?" },
  { min: 5000, next: 10000, level: "great", title: "5천 보 달성! 절반을 넘었어요", body: "꾸준히 움직이는 당신, 멋져요. 1만 보가 눈앞이에요!" },
  { min: 10000, next: null, level: "best", title: "1만 보 달성! 오늘 정말 대단해요 🎉", body: "심장과 다리가 기뻐하고 있어요. 충분히 쉬고 물도 챙겨 드세요." },
];
export const SCREEN_TIERS = [
  { min: 0, level: "normal", title: "화면 사용이 적당해요", body: "눈과 뇌가 편안한 하루예요. 이대로 유지해요." },
  { min: 60, level: "normal", title: "1시간 넘게 화면을 봤어요", body: "20분마다 20초씩 6m 먼 곳을 바라보면 눈이 덜 피로해요." },
  { min: 120, level: "caution", title: "2시간 넘었어요, 집중력이 흐려지고 있어요", body: "잠깐 일어나 스트레칭하거나 5분 산책을 다녀와요." },
  { min: 240, level: "high", title: "4시간 경고! 뇌가 지쳐 가고 있어요", body: "화면을 내려놓고 눈을 감거나 가족과 이야기를 나눠 보세요." },
  { min: 360, level: "high", title: "6시간 위험! 뇌가 줄어들고 있어요 😵", body: "지금 바로 화면을 끄고 몸을 움직이세요. 잠들기 1시간 전엔 휴대폰을 멀리 두세요." },
];
const tierOf = (tiers, value) => [...tiers].reverse().find((tier) => value >= tier.min) ?? tiers[0];
export function todayMove(userId) {
  const today = todayKst();
  const rows = database.prepare("SELECT source, steps, updated_at FROM activity_logs WHERE user_id = ? AND date = ? AND steps IS NOT NULL").all(userId, today)
    .sort((a, b) => SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source]);
  const stepRow = rows[0] ?? null;
  const screenRow = database.prepare("SELECT * FROM screen_time WHERE user_id = ? AND date = ?").get(userId, today);
  const steps = stepRow ? stepRow.steps : null;
  const stepTier = tierOf(STEP_TIERS, steps ?? 0);
  const screenTier = screenRow ? tierOf(SCREEN_TIERS, screenRow.minutes) : null;
  return {
    date: today,
    steps: {
      value: steps, source: stepRow?.source ?? null, updatedAt: stepRow?.updated_at ?? null,
      tier: { ...stepTier, toNext: stepTier.next == null ? 0 : stepTier.next - (steps ?? 0) },
      milestones: STEP_TIERS.slice(1).map((tier) => tier.min),
    },
    screen: {
      minutes: screenRow?.minutes ?? null, source: screenRow?.source ?? null, updatedAt: screenRow?.updated_at ?? null,
      tier: screenTier,
    },
  };
}

function movement(userId, today) {
  const days = activityDays(userId, 8, today);
  const yesterday = days.find((day) => day.date === addDays(today, -1));
  const before = days.filter((day) => day.date < addDays(today, -1) && day.steps != null).map((day) => day.steps);
  const week = days.filter((day) => day.date >= addDays(today, -7) && day.date < today);
  const activeWeek = week.reduce((sum, day) => sum + (day.activeMinutes ?? 0), 0);
  const lines = [];
  if (!days.length) return { lines: ["움직임 기록이 아직 없습니다. 휴대폰 건강 데이터를 연결하거나 헬스케어 › 활동에서 걸음 수를 적어 주세요."], yesterday: null, average: null, activeWeek: null };
  const avg = average(before);
  if (yesterday?.steps != null) {
    const compare = avg ? ` (지난 평균 ${Math.round(avg).toLocaleString("ko-KR")}보)` : "";
    lines.push(`어제 ${yesterday.steps.toLocaleString("ko-KR")}보 걸었습니다${compare}.`);
    if (yesterday.steps < 5000) lines.push("오늘은 식사 후 10~15분 걷기를 두 번 넣어 보세요.");
    else if (avg && yesterday.steps >= avg * 1.2) lines.push("평소보다 많이 움직였어요. 이 흐름을 이어가 보세요.");
  } else lines.push("어제 걸음 기록이 없습니다.");
  if (week.some((day) => day.activeMinutes != null)) {
    lines.push(`지난 7일 활동 ${activeWeek}분 / WHO 권고 주 150분${activeWeek >= 150 ? " 달성" : ` (${150 - activeWeek}분 남음)`}.`);
  }
  return { lines, yesterday: yesterday ?? null, average: avg == null ? null : Math.round(avg), activeWeek: week.some((day) => day.activeMinutes != null) ? activeWeek : null };
}

// ---------- 생체 리듬(측정 기반) + 전통 바이오리듬(재미용) ----------
function measuredRhythm(userId, today) {
  const days = activityDays(userId, 14, today);
  const sleeps = days.filter((day) => day.sleepMinutes != null);
  const lastNight = sleeps.find((day) => day.date === today) ?? sleeps.find((day) => day.date === addDays(today, -1));
  const recentSleep = average(sleeps.filter((day) => day.date > addDays(today, -7)).map((day) => day.sleepMinutes));
  const earlierSleep = average(sleeps.filter((day) => day.date <= addDays(today, -7)).map((day) => day.sleepMinutes));
  const journals = database.prepare("SELECT date, condition, fatigue, sleep FROM journals WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date")
    .all(userId, addDays(today, -13), today);
  const recent = journals.filter((row) => row.date > addDays(today, -3));
  const earlier = journals.filter((row) => row.date <= addDays(today, -3));
  const value = (rows, key) => average(rows.map((row) => row[key]).filter((item) => item != null));
  const lines = [];
  const hours = (minutes) => `${Math.floor(minutes / 60)}시간 ${Math.round(minutes % 60)}분`;
  if (lastNight) {
    lines.push(`지난밤 수면 ${hours(lastNight.sleepMinutes)}${lastNight.sleepMinutes < 360 ? " — 부족한 편이에요. 오늘은 카페인을 오후 2시 전까지만 드세요." : "."}`);
  }
  if (recentSleep != null && earlierSleep != null && recentSleep < earlierSleep - 45) lines.push(`최근 7일 평균 수면이 그 전보다 ${Math.round(earlierSleep - recentSleep)}분 줄었습니다. 잠드는 시각을 일정하게 맞춰 보세요.`);
  const conditionNow = value(recent, "condition");
  const conditionBefore = value(earlier, "condition");
  const fatigueNow = value(recent, "fatigue");
  if (conditionNow != null && conditionBefore != null && conditionNow <= conditionBefore - 1) lines.push("최근 3일 컨디션 점수가 그 전보다 떨어지는 흐름입니다. 무리한 일정은 줄여 보세요.");
  if (fatigueNow != null && fatigueNow >= 4) lines.push("최근 피로 점수가 높습니다. 휴식 시간을 먼저 확보하세요.");
  if (!lines.length) lines.push(sleeps.length || journals.length ? "수면과 컨디션 흐름에 큰 변화는 없습니다." : "수면·컨디션 기록이 쌓이면 리듬 변화를 알려 드립니다(건강 일지 또는 휴대폰 수면 기록).");
  return {
    lines,
    lastNightSleepMinutes: lastNight?.sleepMinutes ?? null,
    sleepAverage7: recentSleep == null ? null : Math.round(recentSleep),
    series: Array.from({ length: 14 }, (_, index) => {
      const date = addDays(today, index - 13);
      const day = days.find((item) => item.date === date);
      const journal = journals.find((item) => item.date === date);
      return { date, sleepMinutes: day?.sleepMinutes ?? null, steps: day?.steps ?? null, condition: journal?.condition ?? null, fatigue: journal?.fatigue ?? null };
    }),
  };
}
/** 전통 바이오리듬(신체 23 · 감성 28 · 지성 33일). 의학적 근거가 없으므로 재미용으로만 보여 준다. */
export function classicBiorhythm(birth, today, span = 15) {
  if (!DAY.test(birth ?? "")) return null;
  const born = Date.parse(`${birth}T00:00:00Z`);
  if (!Number.isFinite(born)) return null;
  const at = (date, period) => Math.round(Math.sin((2 * Math.PI * Math.round((Date.parse(`${date}T00:00:00Z`) - born) / 86_400_000)) / period) * 100);
  const days = Array.from({ length: span }, (_, index) => {
    const date = addDays(today, index - 7);
    return { date, physical: at(date, 23), emotional: at(date, 28), intellectual: at(date, 33) };
  });
  return { today: days[7], days, note: "전통 바이오리듬은 생년월일로 계산한 주기 곡선이며 의학적 근거가 없습니다. 재미로만 보세요." };
}

// ---------- 가족력 오늘의 팁 ----------
// 일반 생활 수칙만(공개 진료지침·국가검진 안내 수준). 위험도 수치는 만들지 않는다.
const FAMILY_TIPS = [
  [/고혈압/u, "가족력 고혈압: 국·찌개 국물을 줄여 소금을 하루 5g 아래로, 아침 혈압을 주 2~3회 재 보세요."],
  [/당뇨/u, "가족력 당뇨: 식후 10~15분 걷기가 혈당을 낮추는 데 도움이 됩니다. 공복혈당 검사 시기를 확인해 두세요."],
  [/대장암/u, "가족력 대장암: 가족 중 진단받은 나이를 알아 두고, 대장내시경 시작 시기를 의료진과 상의하세요."],
  [/위암/u, "가족력 위암: 짜고 탄 음식을 줄이고, 40세 이상은 2년마다 위내시경 국가검진을 챙기세요."],
  [/유방암/u, "가족력 유방암: 매달 자가 검진을 하고, 유전 상담(BRCA 등)이 필요한지 의료진과 상의하세요."],
  [/간암|간경화|간염/u, "가족력 간질환: B·C형 간염 검사 결과를 확인하고 음주를 줄이세요."],
  [/폐암/u, "가족력 폐암: 흡연·간접흡연을 피하고, 해당되면 저선량 폐 CT 검진을 상의하세요."],
  [/뇌졸중|중풍|심근경색|협심증|심장/u, "가족력 심뇌혈관 질환: 혈압·콜레스테롤·혈당을 함께 관리하고, 한쪽 마비·말 어눌함은 바로 119입니다."],
  [/고지혈증|이상지질|콜레스테롤/u, "가족력 이상지질혈증: 포화지방을 줄이고 정기 혈액검사로 LDL 콜레스테롤을 확인하세요."],
  [/치매|알츠하이머/u, "가족력 치매: 꾸준한 유산소 운동·수면·사회 활동이 뇌 건강에 도움이 됩니다."],
  [/골다공증/u, "가족력 골다공증: 칼슘·비타민 D와 근력 운동을 챙기고, 골밀도 검사 시기를 확인하세요."],
  [/갑상선/u, "가족력 갑상선 질환: 피로·체중 변화가 계속되면 갑상선 기능 검사를 받아 보세요."],
];
function familyTip(userId, today) {
  const items = familyRisk(userId).filter((item) => item.level === "consult" || item.level === "watch");
  if (!items.length) return { lines: [], conditions: [] };
  const pick = items[Number(today.replaceAll("-", "")) % items.length]; // 날마다 돌아가며 하나씩
  const tip = FAMILY_TIPS.find(([pattern]) => pattern.test(pick.condition))?.[1]
    ?? `가족력 ${pick.condition}: 정기 검진 시기와 생활 수칙을 의료진과 확인해 두세요.`;
  return { lines: [tip], conditions: items.map((item) => item.condition) };
}

// ---------- 브리핑 ----------
function todayTodo(userId) {
  const lines = [];
  const meds = medicationsToday(userId);
  if (meds.total) lines.push(`복약 ${meds.total}회 예정${meds.taken ? ` (${meds.taken}회 체크)` : ""}: ${[...new Set(meds.doses.map((dose) => `${dose.slot} ${dose.name}`))].slice(0, 4).join(", ")}`);
  const soon = upcomingAppointments(userId, 2)[0];
  if (soon) lines.push(`진료 예약 ${soon.at.slice(5, 10).replace("-", "/")} ${soon.at.slice(11, 16)} ${soon.hospital}${soon.department ? ` ${soon.department}` : ""}`);
  for (const vital of latestVitals(userId))
    if (["high", "low"].includes(vital.assessment.level) && vital.type !== "weight")
      lines.push(`최근 ${VITAL_TYPES[vital.type].label} ${vital.assessment.label}: 오늘 다시 재 보세요.`);
  return lines;
}
export async function buildBriefing(userId, today = todayKst()) {
  const settings = settingsOf(userId);
  const health = database.prepare("SELECT birth, cond FROM health_info WHERE user_id = ?").get(userId);
  const conditions = [health?.cond ?? "", ...familyRisk(userId).map((item) => item.condition)].join(" ");
  const { weather, reason: weatherReason } = await weatherFor(settings.region);
  const move = movement(userId, today);
  const rhythm = measuredRhythm(userId, today);
  const family = familyTip(userId, today);
  const todo = todayTodo(userId);
  const sections = [
    { key: "weather", title: weather ? `날씨 · ${weather.label}` : "날씨", lines: weather ? [`${weather.tempMin}~${weather.tempMax}℃${weather.precipProb != null ? ` · 강수 ${weather.precipProb}%` : ""}${weather.pm25 != null ? ` · 초미세먼지 ${grade(weather.pm25, [15, 35, 75])}` : ""}`, ...weatherAdvice(weather, health?.cond ?? "")] : [`${weatherReason}. 브리핑 설정에서 지역을 고르면 날씨에 맞춘 안내를 드립니다.`] },
    { key: "movement", title: "움직임", lines: move.lines },
    { key: "rhythm", title: "생체 리듬", lines: rhythm.lines },
    ...(family.lines.length ? [{ key: "family", title: "가족력 관리", lines: family.lines }] : []),
    ...(todo.length ? [{ key: "todo", title: "오늘 할 일", lines: todo }] : []),
  ];
  const fun = settings.funBiorhythm ? classicBiorhythm(health?.birth, today) : null;
  if (fun) sections.push({ key: "fun", title: "바이오리듬(재미용)", lines: [`신체 ${fun.today.physical} · 감성 ${fun.today.emotional} · 지성 ${fun.today.intellectual} — 의학적 근거는 없어요.`] });
  const [, month, day] = today.split("-");
  const title = `오늘의 건강 브리핑 (${Number(month)}월 ${Number(day)}일)`;
  const text = sections.map((section) => `[${section.title}]\n${section.lines.map((line) => `· ${line}`).join("\n")}`).join("\n\n");
  return { date: today, title, sections, text, weather, weatherReason, movement: move, rhythm, biorhythm: fun, familyConditions: family.conditions, settings: settingsOut(settings) };
}
/** AI가 켜져 있고 사용자가 동의했으면 규칙 브리핑을 자연스러운 문장으로 다듬는다(사실은 그대로). */
async function polishBriefing(userId, briefing) {
  if (!aiConfigured() || !settingsOf(userId).aiConsentAt) return { body: briefing.text, ai: false };
  const { text } = await askClaude({
    effort: "low",
    system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: `아래는 오늘 아침 사용자에게 보낼 건강 브리핑의 사실 목록입니다. 사실과 숫자는 바꾸거나 더하지 말고, 휴대폰 알림으로 읽기 좋게 6~10줄의 다정한 아침 인사 겸 브리핑으로 다시 써 주세요. '[제목]' 묶음은 유지해도 됩니다. 재미용 바이오리듬이 있으면 재미용이라고 밝혀 주세요.\n\n${briefing.text}` }],
  });
  return text ? { body: text.slice(0, 2000), ai: true } : { body: briefing.text, ai: false };
}
export async function sendBriefing(io, userId, today = todayKst()) {
  const briefing = await buildBriefing(userId, today);
  const { body, ai } = await polishBriefing(userId, briefing);
  return { message: pushConsultantMessage(io, userId, "briefing", briefing.title, body), ai };
}

// 1분마다 '정한 시각이 지났고 오늘 아직 안 보낸' 사람에게 보낸다. 먼저 날짜를 적어 두 번 보내지 않는다.
export async function runDueBriefings(io) {
  const today = todayKst();
  const due = database.prepare(`SELECT user_id FROM consultant_settings WHERE briefing_enabled = 1 AND briefing_time <= ?
    AND (last_briefing_date IS NULL OR last_briefing_date < ?)`).all(nowHmKst(), today);
  for (const { user_id: userId } of due) {
    const claimed = database.prepare("UPDATE consultant_settings SET last_briefing_date = ? WHERE user_id = ? AND (last_briefing_date IS NULL OR last_briefing_date < ?)").run(today, userId, today);
    if (!claimed.changes) continue;
    try { await sendBriefing(io, userId, today); } catch (error) { process.stderr.write(`[브리핑] ${userId}: ${error.message}\n`); }
  }
  return due.length;
}
export function startBriefingScheduler(io) {
  const tick = Number.parseInt(process.env.GPASS_BRIEFING_TICK_MS ?? (test ? "0" : "60000"), 10);
  if (!tick) return () => {};
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await runDueBriefings(io); } finally { running = false; }
  }, tick);
  timer.unref();
  return () => clearInterval(timer);
}

// ---------- 상담 ----------
// 응급 신호는 AI를 거치지 않고 바로 안내한다(AI가 꺼져 있어도 동작).
const EMERGENCY = [
  [/자살|죽고\s*싶|극단적\s*선택|스스로\s*목숨|자해/u, "지금 많이 힘드신 것 같아요. 혼자 견디지 마시고 지금 바로 자살예방상담전화 109(24시간)에 전화해 이야기해 주세요. 위험이 급하면 119에 연락하세요. 닥터도 여기서 계속 이야기를 들을게요."],
  [/가슴.{0,6}(통증|아파|아프|조여|짓눌|답답)|흉통|숨.{0,4}(못\s*쉬|막혀|가빠|차서)|호흡\s*곤란|한쪽.{0,6}(마비|힘이\s*없)|말이.{0,4}어눌|얼굴.{0,4}(마비|비뚤)|의식.{0,4}(없|잃)|쓰러졌|피를.{0,4}토|심한\s*출혈|경련/u, "말씀하신 증상은 응급일 수 있습니다. 지금 바로 119에 전화하세요. 가슴 통증·숨참·한쪽 마비·말 어눌함은 시간이 중요합니다. 혼자 계시면 문을 열어 두고 가족에게도 알리세요."],
];
const chatOut = (row) => ({ id: row.id, role: row.role, content: row.content, source: row.source, createdAt: row.created_at });
const ageOf = (birth) => {
  if (!DAY.test(birth ?? "")) return null;
  const [year, month, day] = birth.split("-").map(Number);
  const [nowYear, nowMonth, nowDay] = todayKst().split("-").map(Number);
  return nowYear - year - (nowMonth < month || (nowMonth === month && nowDay < day) ? 1 : 0);
};
/** 상담에 함께 보낼 내 기록 요약(이름·연락처·생년월일 원문은 보내지 않는다). */
async function chatContext(userId) {
  const health = database.prepare("SELECT * FROM health_info WHERE user_id = ?").get(userId);
  const briefing = await buildBriefing(userId);
  const fields = [
    ["나이", ageOf(health?.birth)], ["성별", health?.sex], ["혈액형", health?.blood], ["키(cm)", health?.height], ["몸무게(kg)", health?.weight],
    ["알레르기", health?.allergy], ["복용약", health?.meds], ["기저질환", health?.cond],
  ].filter(([, value]) => value != null && String(value).trim()).map(([label, value]) => `${label}: ${value}`);
  const vitals = latestVitals(userId).map((vital) => `${VITAL_TYPES[vital.type].label} ${vital.type === "bp" ? `${vital.systolic}/${vital.diastolic}` : vital.value}${vital.unit} (${vital.measuredAt.slice(0, 10)}, ${vital.assessment.label})`);
  const family = familyRisk(userId).map((item) => `${item.condition}: 1차 가족 ${item.counts.first}명${item.counts.second ? `, 2차 ${item.counts.second}명` : ""}`);
  return [
    `오늘(KST): ${todayKst()}`,
    `건강정보: ${fields.join(" / ") || "입력 없음"}`,
    `최근 바이탈: ${vitals.join(" / ") || "기록 없음"}`,
    `가족 병력: ${family.join(" / ") || "기록 없음"}`,
    `최근 건강검진: ${latestCheckupSummary(userId) ?? "기록 없음"}`,
    `스마트워치(최근 7일 평균): ${wearableContext(userId) ?? "기록 없음"}`,
    `건강 점수: ${insightsContext(userId)}`,
    `오늘의 브리핑 사실:\n${briefing.text}`,
  ].join("\n");
}

// 가족이 나에게 공유를 켠 건강정보(수락된 가족일 때만). 이름은 넣지 않고 호칭만 쓴다.
const SHARED_FIELDS = [["성별", "sex"], ["혈액형", "blood"], ["키(cm)", "height"], ["몸무게(kg)", "weight"], ["알레르기", "allergy"], ["복용약", "meds"], ["기저질환", "cond"]];
function sharedFamilyHealth(viewerId, ownerId) {
  const shared = database.prepare("SELECT 1 FROM health_shares WHERE owner_user_id = ? AND viewer_user_id = ?").get(ownerId, viewerId);
  const family = database.prepare(`SELECT 1 FROM relations WHERE kind = 'family' AND status = 'confirmed'
    AND ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?)) LIMIT 1`).get(viewerId, ownerId, ownerId, viewerId);
  if (!shared || !family) return null;
  const health = database.prepare("SELECT * FROM health_info WHERE user_id = ?").get(ownerId);
  return SHARED_FIELDS.filter(([, key]) => health?.[key] != null && String(health[key]).trim()).map(([label, key]) => `${label}: ${health[key]}`);
}

export function createCoachRouter({ io } = {}) {
  const router = Router();

  // 설정
  router.get("/consultant/settings", auth, (request, response) => response.json({ ok: true, settings: settingsOut(settingsOf(request.user.id)) }));
  router.put("/consultant/settings", auth, limit("coach-settings", 30), (request, response) => {
    const body = request.body ?? {};
    const current = settingsOf(request.user.id);
    if (body.briefingEnabled !== undefined && typeof body.briefingEnabled !== "boolean") return invalid(response, "briefingEnabled는 true 또는 false입니다");
    if (body.briefingTime !== undefined && (typeof body.briefingTime !== "string" || !TIME.test(body.briefingTime))) return invalid(response, "briefingTime은 HH:MM입니다");
    if (body.region !== undefined && body.region !== null && !REGIONS[body.region]) return invalid(response, "알 수 없는 지역입니다");
    if (body.funBiorhythm !== undefined && typeof body.funBiorhythm !== "boolean") return invalid(response, "funBiorhythm은 true 또는 false입니다");
    if (body.aiConsent !== undefined && typeof body.aiConsent !== "boolean") return invalid(response, "aiConsent는 true 또는 false입니다");
    const next = {
      briefing_enabled: body.briefingEnabled ?? current.briefingEnabled ? 1 : 0,
      briefing_time: body.briefingTime ?? current.briefingTime,
      region: body.region !== undefined ? body.region : current.region,
      fun_biorhythm: body.funBiorhythm ?? current.funBiorhythm ? 1 : 0,
      ai_consent_at: body.aiConsent === undefined ? current.aiConsentAt : body.aiConsent ? current.aiConsentAt ?? nowIso() : null,
    };
    // 시각을 오늘 이미 지난 시각으로 바꿔도 오늘 몫을 바로 보내지는 않는다(설정한 날은 내일부터).
    const lastDate = current.lastBriefingDate ?? (next.briefing_enabled && !current.briefingEnabled && next.briefing_time <= nowHmKst() ? todayKst() : null);
    database.prepare(`INSERT INTO consultant_settings(user_id, briefing_enabled, briefing_time, region, fun_biorhythm, ai_consent_at, last_briefing_date, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET briefing_enabled = excluded.briefing_enabled, briefing_time = excluded.briefing_time,
      region = excluded.region, fun_biorhythm = excluded.fun_biorhythm, ai_consent_at = excluded.ai_consent_at, last_briefing_date = excluded.last_briefing_date, updated_at = excluded.updated_at`)
      .run(request.user.id, next.briefing_enabled, next.briefing_time, next.region, next.fun_biorhythm, next.ai_consent_at, lastDate, nowIso());
    response.json({ ok: true, settings: settingsOut(settingsOf(request.user.id)) });
  });

  // 브리핑: 미리 보기(보내지 않음)와 지금 받기
  router.get("/consultant/briefing", auth, limit("coach-briefing-read", 30), async (request, response, next) => {
    try { response.json({ ok: true, briefing: await buildBriefing(request.user.id) }); } catch (error) { next(error); }
  });
  router.post("/consultant/briefing", auth, limit("coach-briefing", 5, 600_000), async (request, response, next) => {
    try { response.status(201).json({ ok: true, ...(await sendBriefing(io, request.user.id)) }); } catch (error) { next(error); }
  });
  // 리듬 그래프용(측정 14일 + 재미용 바이오리듬)
  router.get("/consultant/rhythm", auth, (request, response) => {
    const today = todayKst();
    const birth = database.prepare("SELECT birth FROM health_info WHERE user_id = ?").get(request.user.id)?.birth;
    response.json({ ok: true, measured: measuredRhythm(request.user.id, today), biorhythm: classicBiorhythm(birth, today), birthMissing: !DAY.test(birth ?? ""), funBiorhythm: settingsOf(request.user.id).funBiorhythm });
  });

  // 상담 대화
  router.get("/consultant/chat", auth, (request, response) => {
    const rows = database.prepare("SELECT * FROM consultant_chats WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 60").all(request.user.id).reverse();
    const settings = settingsOf(request.user.id);
    response.json({ ok: true, messages: rows.map(chatOut), ai: { configured: aiConfigured(), model: AI_MODEL }, aiConsent: Boolean(settings.aiConsentAt) });
  });
  router.delete("/consultant/chat", auth, (request, response) => {
    database.prepare("DELETE FROM consultant_chats WHERE user_id = ?").run(request.user.id);
    response.json({ ok: true });
  });
  router.post("/consultant/chat", auth, limit("coach-chat", 12), async (request, response, next) => {
    try {
      const me = request.user.id;
      const message = typeof request.body?.message === "string" ? request.body.message.trim() : "";
      if (!message || message.length > 1000) return invalid(response, "질문은 1~1000자입니다");
      // 가족에 대해 묻기: 그 가족이 나에게 건강정보 공유를 켰을 때만 그 공유 항목을 함께 보낸다.
      const { aboutUserId, aboutLabel } = request.body ?? {};
      if (aboutUserId !== undefined && typeof aboutUserId !== "string") return invalid(response, "aboutUserId가 올바르지 않습니다");
      if (aboutLabel !== undefined && (typeof aboutLabel !== "string" || aboutLabel.length > 20)) return invalid(response, "aboutLabel은 20자 이하입니다");
      const about = aboutUserId ? sharedFamilyHealth(me, aboutUserId) : null;
      if (aboutUserId && !about) return fail(response, 403, "not_shared", "이 가족은 건강정보를 공유하지 않았습니다.");
      const insert = database.prepare("INSERT INTO consultant_chats(id, user_id, role, content, source, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *");
      const emergency = EMERGENCY.find(([pattern]) => pattern.test(message));
      if (emergency) {
        const asked = insert.get(randomUUID(), me, "user", message, "user", nowIso());
        const reply = insert.get(randomUUID(), me, "assistant", emergency[1], "safety", nowIso());
        return response.status(201).json({ ok: true, messages: [chatOut(asked), chatOut(reply)] });
      }
      if (!aiConfigured()) return fail(response, 503, "service_unavailable", "AI 상담이 아직 연결되지 않았습니다.");
      if (!settingsOf(me).aiConsentAt) return fail(response, 409, "consent_required", "AI 상담에 내 건강 기록을 쓰는 데 먼저 동의해 주세요.");
      const history = database.prepare("SELECT role, content FROM consultant_chats WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20").all(me).reverse();
      while (history.length && history[0].role !== "user") history.shift(); // 첫 메시지는 user여야 한다
      const { text, reason } = await askClaude({
        effort: "medium",
        system: [
          { type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } },
          { type: "text", text: `아래는 이 사용자의 기록 요약입니다(앱 서버가 만든 사실).\n${await chatContext(me)}`
            + (about ? `\n\n이번 질문은 사용자의 가족(${aboutLabel?.trim() || "가족"})에 관한 것입니다. 그 가족이 공유한 건강정보: ${about.join(" / ") || "입력 없음"}\n가족 본인이 아니라 사용자에게 말하듯 답하고, 가족이 직접 의료진과 상의하도록 권하세요.` : "") },
        ],
        messages: [...history.map((row) => ({ role: row.role, content: row.content })), { role: "user", content: message }],
      });
      if (!text) {
        if (reason === "refusal") {
          const asked = insert.get(randomUUID(), me, "user", message, "user", nowIso());
          const reply = insert.get(randomUUID(), me, "assistant", "이 질문에는 답을 드리기 어렵습니다. 건강과 생활 관리에 관한 질문으로 다시 물어봐 주세요. 급한 증상이면 119, 마음이 힘들면 109에 연락하세요.", "ai", nowIso());
          return response.status(201).json({ ok: true, messages: [chatOut(asked), chatOut(reply)] });
        }
        return fail(response, reason === "rate_limit" ? 429 : 503, "service_unavailable", "AI 상담에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
      }
      const asked = insert.get(randomUUID(), me, "user", message, "user", nowIso());
      const reply = insert.get(randomUUID(), me, "assistant", text.slice(0, 6000), "ai", nowIso());
      response.status(201).json({ ok: true, messages: [chatOut(asked), chatOut(reply)] });
    } catch (error) { next(error); }
  });

  // 움직임 기록(직접 입력 · 휴대폰 건강 데이터 동기화)
  const count = (value, max) => (value === undefined || value === null ? null : Number.isInteger(value) && value >= 0 && value <= max ? value : NaN);
  const upsert = database.prepare(`INSERT INTO activity_logs(user_id, date, source, steps, active_minutes, sleep_minutes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, date, source) DO UPDATE SET steps = excluded.steps, active_minutes = excluded.active_minutes, sleep_minutes = excluded.sleep_minutes, updated_at = excluded.updated_at`);
  const checkEntry = (entry) => {
    if (!DAY.test(entry?.date ?? "") || entry.date > todayKst() || entry.date < addDays(todayKst(), -365)) return "날짜가 올바르지 않습니다";
    const values = [count(entry.steps, 200_000), count(entry.activeMinutes, 1440), count(entry.sleepMinutes, 1440)];
    if (values.some(Number.isNaN)) return "걸음 수는 0~200000, 활동·수면 분은 0~1440 정수입니다";
    if (values.every((value) => value === null)) return "걸음 수·활동 시간·수면 중 하나는 있어야 합니다";
    return null;
  };
  router.get("/care/today-move", auth, (request, response) => response.json({ ok: true, ...todayMove(request.user.id) }));
  router.put("/care/screen-time/:date", auth, limit("screen-time", 60), (request, response) => {
    const { date } = request.params;
    const { minutes, source = "manual" } = request.body ?? {};
    if (!DAY.test(date) || date > todayKst() || date < addDays(todayKst(), -30)) return invalid(response, "날짜가 올바르지 않습니다(최근 30일)");
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) return invalid(response, "사용 시간은 0~1440분 정수입니다");
    if (!["device", "manual"].includes(source)) return invalid(response, "source는 device 또는 manual입니다");
    database.prepare(`INSERT INTO screen_time(user_id, date, minutes, source, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, date) DO UPDATE SET minutes = excluded.minutes, source = excluded.source, updated_at = excluded.updated_at`)
      .run(request.user.id, date, minutes, source, nowIso());
    if (source === "device") touchSignal(request.user.id, "device");
    response.json({ ok: true, ...todayMove(request.user.id) });
  });
  router.get("/care/activity", auth, (request, response) => {
    const days = Math.min(Math.max(Number.parseInt(request.query.days ?? "14", 10) || 14, 1), 90);
    response.json({ ok: true, days: activityDays(request.user.id, days).reverse() });
  });
  router.put("/care/activity/:date", auth, limit("activity", 60), (request, response) => {
    const entry = { ...request.body, date: request.params.date };
    const problem = checkEntry(entry);
    if (problem) return invalid(response, problem);
    upsert.run(request.user.id, entry.date, "manual", count(entry.steps, 200_000), count(entry.activeMinutes, 1440), count(entry.sleepMinutes, 1440), nowIso());
    touchSignal(request.user.id, "activity");
    response.json({ ok: true, day: activityDays(request.user.id, 1, entry.date)[0] });
  });
  router.delete("/care/activity/:date", auth, (request, response) => {
    database.prepare("DELETE FROM activity_logs WHERE user_id = ? AND date = ? AND source = 'manual'").run(request.user.id, request.params.date);
    response.json({ ok: true });
  });
  router.post("/care/activity/sync", auth, limit("activity-sync", 20), (request, response) => {
    const { source, entries } = request.body ?? {};
    if (!["health_connect", "healthkit"].includes(source)) return invalid(response, "source는 health_connect 또는 healthkit입니다");
    if (!Array.isArray(entries) || entries.length > 31) return invalid(response, "entries는 31개 이하 배열입니다");
    for (const entry of entries) { const problem = checkEntry(entry); if (problem) return invalid(response, `${entry?.date ?? "?"}: ${problem}`); }
    database.transaction(() => {
      for (const entry of entries) upsert.run(request.user.id, entry.date, source, count(entry.steps, 200_000), count(entry.activeMinutes, 1440), count(entry.sleepMinutes, 1440), nowIso());
    })();
    touchSignal(request.user.id, "activity");
    response.json({ ok: true, saved: entries.length });
  });

  return router;
}
