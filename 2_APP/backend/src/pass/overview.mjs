// 헬스케어 카드 요약(/api/care/overview): 헬스케어 첫 화면의 카드마다 대표 결과 한 줄.
// 모든 값은 저장된 기록 · 서버 계산값이며, 기록이 없으면 empty로 돌려 앱이 '입력하기'를 보여 준다.
import { Router } from "express";
import { database } from "../db/database.mjs";
import { auth } from "../auth/core.mjs";
import { familyRisk, latestVitals, medicationsToday, screenings, todayKst, upcomingAppointments } from "./care.mjs";
import { activityDays } from "./coach.mjs";
import { lifesEssential8 } from "./insights.mjs";
import { genomeSummary } from "./genome.mjs";

const VITAL_LABELS = { bp: "혈압", pulse: "맥박", temp: "체온", glucose: "혈당", weight: "체중" };
const vitalText = (vital) => (vital.type === "bp" ? `${vital.systolic}/${vital.diastolic}` : `${vital.value}`);
const card = (key, fields) => ({ key, empty: false, status: null, ...fields });
const empty = (key, hint) => ({ key, empty: true, value: null, detail: hint, status: null });

export function careOverview(userId) {
  const today = todayKst();
  const cards = [];

  // 건강정보
  const info = database.prepare("SELECT * FROM health_info WHERE user_id = ?").get(userId);
  const filled = info ? ["blood", "sex", "height", "weight", "birth", "allergy", "meds", "cond", "emg_phone"].filter((key) => `${info[key] ?? ""}`.trim()).length : 0;
  cards.push(filled === 0 ? empty("health", "혈액형 · 키 · 몸무게 · 알레르기 등을 입력하세요")
    : card("health", {
      value: [info.blood && `${info.blood}형`, info.height && `${info.height}cm`, info.weight && `${info.weight}kg`].filter(Boolean).join(" · ") || `${filled}/9 항목`,
      detail: `입력 ${filled}/9 항목${info.emg_phone ? " · 비상 연락처 있음" : " · 비상 연락처 없음"}`,
      status: filled >= 7 ? { label: "충분", level: "normal" } : { label: "보충 필요", level: "caution" },
    }));

  // 건강 점수(LE8)
  const le8 = lifesEssential8(userId);
  cards.push(le8.available === 0 ? empty("insights", "기록과 설문이 쌓이면 심혈관 건강 점수를 계산합니다")
    : card("insights", {
      value: le8.total == null ? `${le8.available}/8 항목` : `${le8.total}점`,
      detail: le8.total == null ? "8개 항목이 모두 있으면 종합 점수를 냅니다" : "미국심장협회 Life's Essential 8",
      status: le8.total == null ? null : { label: le8.levelLabel, level: le8.level === "high" ? "normal" : le8.level === "moderate" ? "caution" : "high" },
    }));

  // 바이탈: 가장 최근 측정 하나 + 범위 밖 개수
  const vitals = latestVitals(userId);
  if (!vitals.length) cards.push(empty("vitals", "혈압 · 맥박 · 체온 · 혈당 · 체중을 기록하세요"));
  else {
    const newest = [...vitals].sort((a, b) => b.measuredAt.localeCompare(a.measuredAt))[0];
    const off = vitals.filter((vital) => ["high", "low"].includes(vital.assessment.level));
    cards.push(card("vitals", {
      value: `${VITAL_LABELS[newest.type]} ${vitalText(newest)} ${newest.unit}`,
      detail: off.length ? `범위 밖: ${off.map((vital) => VITAL_LABELS[vital.type]).join(", ")}` : `최근 측정 ${vitals.length}종 모두 참고 범위 안`,
      status: off.length ? { label: `확인 ${off.length}`, level: "high" } : { label: "정상 범위", level: "normal" },
    }));
  }

  // 건강 일지
  const journal = database.prepare("SELECT * FROM journals WHERE user_id = ? AND date = ?").get(userId, today);
  const recent = database.prepare("SELECT COUNT(*) AS n, ROUND(AVG(condition), 1) AS avg FROM journals WHERE user_id = ? AND date >= date(?, '-29 day')").get(userId, today);
  cards.push(!journal && !recent.n ? empty("journal", "오늘 컨디션 · 수면 · 운동을 적어 보세요")
    : card("journal", {
      value: journal?.condition != null ? `오늘 컨디션 ${journal.condition}/5` : "오늘 아직 안 씀",
      detail: `최근 30일 ${recent.n}일 기록${recent.avg != null ? ` · 평균 컨디션 ${recent.avg}` : ""}`,
      status: journal ? { label: "오늘 기록", level: "normal" } : { label: "오늘 미작성", level: "caution" },
    }));

  // 활동 · 수면
  const days = activityDays(userId, 7);
  if (!days.length) cards.push(empty("activity", "걸음 수 · 활동 시간 · 수면을 기록하거나 가져오세요"));
  else {
    const last = days[days.length - 1];
    const active = days.reduce((sum, day) => sum + (day.activeMinutes ?? 0), 0);
    cards.push(card("activity", {
      value: last.steps != null ? `${last.steps.toLocaleString("ko-KR")}보` : `활동 ${last.activeMinutes ?? 0}분`,
      detail: `${last.date.slice(5).replace("-", "/")} 기준 · 최근 7일 활동 ${active}분`,
      status: active >= 150 ? { label: "주 150분 달성", level: "normal" } : { label: `150분까지 ${150 - active}분`, level: "caution" },
    }));
  }

  // 복약
  const meds = medicationsToday(userId);
  const medCount = database.prepare("SELECT COUNT(*) AS n FROM medications WHERE user_id = ? AND active = 1").get(userId).n;
  cards.push(!medCount ? empty("meds", "먹는 약과 복용 시각을 등록하세요")
    : card("meds", {
      value: meds.total ? `오늘 ${meds.taken}/${meds.total}회` : `복용 중 ${medCount}개`,
      detail: `복용 중인 약 ${medCount}개`,
      status: meds.missed ? { label: `놓침 ${meds.missed}`, level: "caution" } : meds.total && meds.taken === meds.total ? { label: "모두 복용", level: "normal" } : null,
    }));

  // 진료 · 검사
  const visit = database.prepare("SELECT * FROM visits WHERE user_id = ? ORDER BY visit_date DESC LIMIT 1").get(userId);
  const visitCount = database.prepare("SELECT COUNT(*) AS n FROM visits WHERE user_id = ?").get(userId).n;
  cards.push(!visit ? empty("visits", "병원 방문과 검사 결과를 적어 두세요")
    : card("visits", { value: `${visit.visit_date} ${visit.hospital}`, detail: `진료 기록 ${visitCount}건${visit.diagnosis ? ` · 최근 진단 ${visit.diagnosis}` : ""}` }));

  // 예약
  const next = upcomingAppointments(userId)[0];
  cards.push(!next ? empty("appointments", "다가오는 병원 예약이 없습니다")
    : card("appointments", {
      value: `${next.at.slice(5, 10).replace("-", "/")} ${next.hospital}`,
      detail: next.purpose || next.department || "다가오는 예약",
      status: Date.parse(next.at) - Date.now() < 3 * 86_400_000 ? { label: "3일 안", level: "caution" } : null,
    }));

  // 가족력
  const risk = familyRisk(userId);
  cards.push(!risk.length ? empty("family", "가족의 병력을 적으면 질환별로 묶어 보여 드립니다")
    : card("family", {
      value: risk.slice(0, 2).map((entry) => entry.condition).join(" · "),
      detail: `${risk.length}개 질환 기록`,
      status: risk.some((entry) => entry.level === "consult") ? { label: "상담 권장", level: "high" } : risk.some((entry) => entry.level === "watch") ? { label: "관심", level: "caution" } : null,
    }));

  // 검진
  const checkup = database.prepare("SELECT * FROM checkups WHERE user_id = ? ORDER BY exam_date DESC LIMIT 1").get(userId);
  const flagged = checkup ? database.prepare("SELECT COUNT(*) AS n FROM checkup_items WHERE checkup_id = ? AND flag IN ('normalB', 'suspect')").get(checkup.id).n : 0;
  const plan = screenings(userId);
  cards.push(!checkup && !plan.items.length ? empty("screening", "건강검진 기록을 올리거나 생년월일 · 성별을 입력하세요")
    : card("screening", {
      value: checkup ? `${checkup.exam_date} 검진` : `대상 검진 ${plan.items.length}개`,
      detail: checkup ? `살펴볼 항목 ${flagged}개 · 대상 검진 ${plan.items.length}개` : "아직 검진 기록이 없습니다",
      status: checkup ? (flagged ? { label: `경계 ${flagged}`, level: "caution" } : { label: "이상 없음", level: "normal" }) : null,
    }));

  // 유전 상담
  cards.push(card("genetics", { value: risk.length ? "가족력으로 상담하기" : "질문으로 상담하기", detail: "AI 사용에 동의하면 가족력 기반 안내를 받습니다" }));

  // 유전체 결과(저장 · 열람만, 해석 없음)
  const genome = genomeSummary(userId);
  const sharedToMe = database.prepare(`SELECT COUNT(*) AS n FROM genome_shares s JOIN users u ON u.id = s.owner_user_id AND u.status = 'active'
    WHERE s.viewer_user_id = ?`).get(userId).n;
  cards.push(!genome.reports && !genome.files ? empty("genome", sharedToMe ? `가족 ${sharedToMe}명이 유전체 결과를 공유했습니다` : "검사 기관 결과지 · 원시 데이터를 보관하세요")
    : card("genome", {
      value: `보고서 ${genome.reports}건 · 항목 ${genome.variants}개`,
      detail: `원본 파일 ${genome.files}개${sharedToMe ? ` · 가족 공유 ${sharedToMe}명` : ""}`,
    }));

  return { date: today, cards };
}

export function createOverviewRouter() {
  const router = Router();
  router.get("/care/overview", auth, (request, response) => response.json({ ok: true, ...careOverview(request.user.id) }));
  return router;
}
