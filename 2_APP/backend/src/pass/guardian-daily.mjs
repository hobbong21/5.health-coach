// 안심 케어의 '매일' 기능(2026-12-12, 경쟁력 향상 제안 07의 P2 · P4)
//
// 1) 안부 체크: 보호자가 정한 시각(하루 4번까지, 한국 시각)에 대상자에게 "괜찮으세요?"를 보낸다.
//    대상자가 '괜찮아요'를 누르면 신호로 남고, '도움이 필요해요'면 보호자에게 긴급 알림,
//    정한 시간(15~240분, 기본 60분) 안에 답이 없으면 보호자에게 주의 알림을 보낸다.
//    대상자는 '안부 체크 받기'를 언제든 끌 수 있다(share_checkin).
//    전달 길: 지금은 앱(실시간). 카카오 알림톡 · 음성 전화는 비즈채널 · 템플릿 심사 뒤 어댑터로 붙인다(⏳).
// 2) 오늘의 가족: 매일 정한 시각(기본 20:00)에 보호자에게 대상자별 하루 요약(복약 · 혈압 · 혈당 · 걸음 · 안부 · 알림 수)을 보낸다.
//    대상자가 건강 공유를 껐으면 건강 항목은 빼고, 안부 체크를 껐으면 안부 항목을 뺀다.
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { database } from "../db/database.mjs";
import { auth, fail, invalid, nowIso, rateLimit } from "../auth/core.mjs";
import { latestVitals, medicationsToday } from "./care.mjs";
import { activityDays } from "./coach.mjs";
import {
  activeLinksOfMember, checkInactivity, checkinsTodayOf, checkRenewals, isActive, raiseAlert, touchSignal, userName,
} from "./guardian.mjs";
import { adminAllowed } from "./services.mjs";

const production = process.env.NODE_ENV === "production";
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;
const kst = (time) => new Date(time + 9 * 3_600_000).toISOString();
const dateOf = (time) => kst(time).slice(0, 10);
const hmOf = (time) => kst(time).slice(11, 16);
const minutesOf = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const parseTimes = (value) => { try { return JSON.parse(value ?? "[]"); } catch { return []; } };
const CREATE_WINDOW_MIN = 30; // 정한 시각에서 30분이 지나도록 서버가 못 보냈으면 그 회차는 건너뛴다(밀린 체크를 몰아 보내지 않음).

let io = null;
export const setDailyIo = (server) => { io = server; };

/** 안부 체크 전달 길. 지금은 앱만 있다. */
export function checkinChannel() {
  return { app: true, kakao: process.env.GPASS_CHECKIN_KAKAO === "on" ? "설정됨(발송 어댑터 준비 중)" : "준비 중", voice: "준비 중" };
}

const checkinOut = (row) => ({
  id: row.id, memberId: row.member_id, date: row.date, slot: row.slot, channel: row.channel, createdAt: row.created_at,
  answer: row.answer, answeredAt: row.answered_at, missedAt: row.missed_at, status: row.answer ?? (row.missed_at ? "missed" : "waiting"),
  watchers: activeLinksOfMember(row.member_id).filter((link) => link.share_checkin === 1 && isActive(link.watcher_id)).map((link) => userName(link.watcher_id)),
});

/** 대상자별 안부 체크 설정(활성 연결 중 안부 체크를 켠 것들을 합친다). */
function checkinPlans() {
  const plans = new Map();
  const links = database.prepare("SELECT * FROM monitor_links WHERE status = 'active' AND share_checkin = 1 AND checkin_times IS NOT NULL").all();
  for (const link of links) {
    const times = parseTimes(link.checkin_times);
    if (!times.length || !isActive(link.watcher_id)) continue;
    const plan = plans.get(link.member_id) ?? { times: new Set(), timeout: 240 };
    for (const time of times) plan.times.add(time);
    plan.timeout = Math.min(plan.timeout, link.checkin_timeout_min);
    plans.set(link.member_id, plan);
  }
  return plans;
}

/** 시각이 된 안부 체크를 만들어 보내고, 기한이 지난 체크는 '답 없음' 알림을 보낸다. */
export function runCheckins(now = Date.now()) {
  const date = dateOf(now);
  const nowMin = minutesOf(hmOf(now));
  const plans = checkinPlans();
  let created = 0;
  let missed = 0;
  const insert = database.prepare("INSERT OR IGNORE INTO monitor_checkins(id, member_id, date, slot, channel, created_at) VALUES (?, ?, ?, ?, 'app', ?)");
  for (const [memberId, plan] of plans) {
    for (const slot of plan.times) {
      const late = nowMin - minutesOf(slot);
      if (late < 0 || late > CREATE_WINDOW_MIN) continue;
      const id = randomUUID();
      if (!insert.run(id, memberId, date, slot, new Date(now).toISOString()).changes) continue;
      created += 1;
      io?.to(`user:${memberId}`).emit("monitor:checkin", checkinOut(database.prepare("SELECT * FROM monitor_checkins WHERE id = ?").get(id)));
    }
  }
  const open = database.prepare("SELECT * FROM monitor_checkins WHERE answered_at IS NULL AND missed_at IS NULL").all();
  for (const row of open) {
    const plan = plans.get(row.member_id);
    const timeout = plan?.timeout ?? 60;
    if (now - Date.parse(row.created_at) < timeout * 60_000) continue;
    database.prepare("UPDATE monitor_checkins SET missed_at = ? WHERE id = ?").run(new Date(now).toISOString(), row.id);
    if (!plan) continue; // 그사이 안부 체크를 끈 경우: 알림 없이 닫는다.
    missed += 1;
    const name = userName(row.member_id);
    raiseAlert(row.member_id, {
      kind: "checkin_missed", level: "warning", title: `${name}님 안부 체크에 답이 없습니다`,
      body: `${row.slot} 안부 체크에 ${timeout}분 동안 답이 없습니다. 전화로 안부를 확인하고, 연락이 닿지 않으면 가까운 가족 · 119에 도움을 요청하세요.`,
      data: { checkinId: row.id, slot: row.slot }, dedupeHours: 0,
    });
  }
  return { created, missed };
}

// ---------- 오늘의 가족 ----------
const settingsOf = (userId) => {
  const row = database.prepare("SELECT * FROM guardian_settings WHERE user_id = ?").get(userId);
  return { digestEnabled: row ? row.digest_enabled === 1 : true, digestTime: row?.digest_time ?? "20:00", lastDigestDate: row?.last_digest_date ?? null };
};

/** 보호자 1명의 오늘 요약. 대상자가 공유한 항목만 쓴다. 숫자는 저장된 기록 그대로(지어내지 않음). */
export function buildDigest(watcherId, now = Date.now()) {
  const date = dateOf(now);
  const dayStart = new Date(Date.parse(`${date}T00:00:00+09:00`)).toISOString();
  const links = isActive(watcherId)
    ? database.prepare("SELECT * FROM monitor_links WHERE watcher_id = ? AND status = 'active' ORDER BY created_at").all(watcherId) : [];
  const members = links.map((link) => {
    const memberId = link.member_id;
    const item = {
      memberId, name: userName(memberId),
      lastSeenAt: database.prepare("SELECT last_seen_at FROM member_signals WHERE user_id = ?").get(memberId)?.last_seen_at ?? null,
      alertsToday: database.prepare("SELECT COUNT(*) AS n FROM monitor_alerts WHERE watcher_id = ? AND member_id = ? AND created_at >= ? AND kind <> 'renewal'")
        .get(watcherId, memberId, dayStart).n,
      checkins: link.share_checkin === 1 ? checkinsTodayOf(memberId, date) : null,
      health: null,
    };
    if (link.share_health === 1) {
      const meds = medicationsToday(memberId);
      const today = latestVitals(memberId).filter((vital) => vital.measuredAt >= dayStart && (vital.type === "bp" || vital.type === "glucose"))
        .map((vital) => ({ type: vital.type, label: vital.type === "bp" ? "혈압" : "혈당", value: vital.type === "bp" ? `${vital.systolic}/${vital.diastolic}` : `${vital.value}`, unit: vital.unit, level: vital.assessment.level }));
      const steps = activityDays(memberId, 1, date)[0]?.steps ?? null;
      item.health = { meds: meds.total ? { taken: meds.taken, total: meds.total, missed: meds.missed } : null, vitals: today, steps };
    }
    return item;
  });
  const lines = members.map((member) => {
    const parts = [];
    if (member.health) {
      parts.push(member.health.meds ? `약 ${member.health.meds.taken}/${member.health.meds.total}` : "약 기록 없음");
      for (const vital of member.health.vitals) parts.push(`${vital.label} ${vital.value}`);
      parts.push(member.health.steps == null ? "걸음 기록 없음" : `${member.health.steps.toLocaleString("ko-KR")}보`);
    }
    if (member.checkins?.length) {
      const ok = member.checkins.filter((checkin) => checkin.status === "ok").length;
      parts.push(`안부 ${ok}/${member.checkins.length}`);
    }
    parts.push(member.alertsToday ? `알림 ${member.alertsToday}건` : "알림 없음");
    return `${member.name}: ${parts.join(" · ")}`;
  });
  return { date, members, title: `오늘의 가족 (${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일)`, text: lines.join("\n") };
}

/** 정한 시각이 지났고 오늘 아직 안 보낸 보호자에게 요약을 보낸다(하루 한 번, 먼저 날짜를 적어 두 번 보내지 않음). */
export function runDigests(now = Date.now()) {
  const date = dateOf(now);
  const hm = hmOf(now);
  let sent = 0;
  const watchers = database.prepare("SELECT DISTINCT watcher_id FROM monitor_links WHERE status = 'active'").all().map(({ watcher_id: id }) => id);
  for (const watcherId of watchers) {
    const settings = settingsOf(watcherId);
    if (!settings.digestEnabled || settings.digestTime > hm || (settings.lastDigestDate && settings.lastDigestDate >= date) || !isActive(watcherId)) continue;
    const claimed = database.prepare(`INSERT INTO guardian_settings(user_id, last_digest_date) VALUES (?, ?)
      ON CONFLICT(user_id) DO UPDATE SET last_digest_date = excluded.last_digest_date
      WHERE guardian_settings.last_digest_date IS NULL OR guardian_settings.last_digest_date < excluded.last_digest_date`).run(watcherId, date);
    if (!claimed.changes) continue;
    const digest = buildDigest(watcherId, now);
    if (!digest.members.length) continue;
    database.prepare("INSERT OR IGNORE INTO guardian_digests(id, user_id, date, body, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(randomUUID(), watcherId, date, JSON.stringify(digest), new Date(now).toISOString());
    io?.to(`user:${watcherId}`).emit("monitor:digest", { date: digest.date, title: digest.title, text: digest.text });
    sent += 1;
  }
  return sent;
}

export function runMonitorTick(now = Date.now()) {
  return {
    inactivity: checkInactivity(now),
    checkins: runCheckins(now),
    digests: runDigests(now),
    renewals: checkRenewals(now),
  };
}

export function startDailyScheduler() {
  const tick = Number.parseInt(process.env.GPASS_MONITOR_TICK_MS ?? (process.env.NODE_ENV === "test" ? "0" : "60000"), 10);
  if (!tick) return () => {};
  const timer = setInterval(() => {
    try { runCheckins(); runDigests(); checkRenewals(); } catch (error) { process.stderr.write(`[안심 케어] 매일 점검 실패: ${error.message}\n`); }
  }, tick);
  timer.unref?.();
  return () => clearInterval(timer);
}

export function createDailyRouter() {
  const router = Router();
  const scale = process.env.NODE_ENV === "test" ? 50 : 1;
  const limit = (name, max) => rateLimit({ max: max * scale, windowMs: 60_000, key: (request) => `monitor-${name}:${request.user?.id ?? request.ip}` });

  // 운영 점검 · 시험: 정해진 시각을 기다리지 않고 한 번 돌린다(시각 지정은 개발 서버에서만).
  router.post("/admin/monitor/tick", (request, response) => {
    if (!adminAllowed(request.get("x-admin-key"))) return fail(response, 403, "forbidden", "관리자 키가 필요합니다");
    const at = request.body?.now;
    if (at !== undefined && (production || !Number.isFinite(Date.parse(at)))) return invalid(response, "now는 개발 서버에서만, ISO 시각으로 줄 수 있습니다");
    response.json({ ok: true, ...runMonitorTick(at === undefined ? Date.now() : Date.parse(at)) });
  });

  router.use("/monitor", auth);

  // 대상자: 오늘 받은 안부 체크(답할 것 먼저)
  router.get("/monitor/checkins", (request, response) => {
    const rows = database.prepare("SELECT * FROM monitor_checkins WHERE member_id = ? AND date >= ? ORDER BY date DESC, slot DESC LIMIT 20")
      .all(request.user.id, dateOf(Date.now() - 86_400_000));
    response.json({ ok: true, checkins: rows.map(checkinOut), channel: checkinChannel() });
  });

  router.post("/monitor/checkins/:id", limit("checkin", 20), (request, response) => {
    const { answer } = request.body ?? {};
    if (answer !== "ok" && answer !== "help") return invalid(response, "answer는 ok · help 중 하나입니다");
    const row = database.prepare("SELECT * FROM monitor_checkins WHERE id = ? AND member_id = ?").get(request.params.id, request.user.id);
    if (!row) return fail(response, 404, "not_found", "안부 체크를 찾을 수 없습니다");
    if (row.answered_at) return invalid(response, "이미 답했습니다");
    const updated = database.prepare("UPDATE monitor_checkins SET answer = ?, answered_at = ? WHERE id = ? RETURNING *").get(answer, nowIso(), row.id);
    touchSignal(request.user.id, "checkin");
    const name = userName(request.user.id);
    let notified = 0;
    if (answer === "help") {
      notified = raiseAlert(request.user.id, {
        kind: "checkin_help", level: "critical", title: `${name}님이 도움이 필요하다고 답했습니다`,
        body: `${row.slot} 안부 체크에 '도움이 필요해요'라고 답했습니다. 바로 연락하고, 연락이 닿지 않으면 119에 신고하세요.`,
        data: { checkinId: row.id, slot: row.slot }, dedupeHours: 0,
      }).length;
    } else if (row.missed_at) {
      // 답 없음 알림을 받은 가족이 안심하도록 늦은 답도 알린다.
      notified = raiseAlert(request.user.id, {
        kind: "checkin_late", level: "info", title: `${name}님이 안부 체크에 답했습니다`,
        body: `${row.slot} 안부 체크에 늦게 '괜찮아요'라고 답했습니다.`, data: { checkinId: row.id, slot: row.slot }, dedupeHours: 0,
      }).length;
    }
    for (const link of activeLinksOfMember(request.user.id)) io?.to(`user:${link.watcher_id}`).emit("monitor:checkin-answer", { memberId: request.user.id, slot: updated.slot, answer: updated.answer });
    response.json({ ok: true, checkin: checkinOut(updated), notified });
  });

  // 보호자: 오늘의 가족 요약(지금 기준으로 다시 계산) · 최근 보낸 요약 · 설정
  router.get("/monitor/digest", (request, response) => {
    const sent = database.prepare("SELECT * FROM guardian_digests WHERE user_id = ? ORDER BY date DESC LIMIT 7").all(request.user.id)
      .map((row) => ({ date: row.date, createdAt: row.created_at, ...JSON.parse(row.body) }));
    response.json({ ok: true, digest: buildDigest(request.user.id), sent, settings: settingsOf(request.user.id) });
  });
  router.get("/monitor/settings", (request, response) => response.json({ ok: true, settings: settingsOf(request.user.id), channel: checkinChannel() }));
  router.put("/monitor/settings", (request, response) => {
    const { digestEnabled, digestTime } = request.body ?? {};
    if (digestEnabled !== undefined && typeof digestEnabled !== "boolean") return invalid(response, "digestEnabled는 true/false 입니다");
    if (digestTime !== undefined && (typeof digestTime !== "string" || !TIME.test(digestTime))) return invalid(response, "요약 시각은 HH:MM 입니다");
    const current = settingsOf(request.user.id);
    database.prepare(`INSERT INTO guardian_settings(user_id, digest_enabled, digest_time) VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET digest_enabled = excluded.digest_enabled, digest_time = excluded.digest_time`)
      .run(request.user.id, (digestEnabled ?? current.digestEnabled) ? 1 : 0, digestTime ?? current.digestTime);
    response.json({ ok: true, settings: settingsOf(request.user.id) });
  });

  return router;
}

