// 안심 케어(월 5,500원 정액): 구독자(보호자)가 관계 네트워크의 대상자(부모님 · 자녀 · 위험 질환이 있는 사람)를
// 대상자의 동의를 받아 모니터링한다. 대상자의 위치 · 움직임 · 건강 기록 · 기기 신호에서 위험이 보이면 구독자에게 바로 알린다.
//
// 원칙
// - 대상자가 수락해야만 연결된다. 대상자는 위치 · 건강 · 알림 공유를 따로 켜고 끌 수 있고 언제든 끊을 수 있다.
// - 구독이 끝나면 위치 · 건강 조회와 알림 생성이 멈춘다(연결 동의는 남아 다시 구독하면 이어짐).
// - 위치는 최근 1곳만 보관한다(이동 경로를 쌓지 않음).
// - 위험 판단 기준은 공개된 임상 기준의 '즉시 확인' 수준으로 보수적으로 잡고, 알림은 진단이 아니다.
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { database } from "../db/database.mjs";
import { auth, fail, invalid, nowIso, rateLimit } from "../auth/core.mjs";
import { latestVitals } from "./care.mjs";

export const PLAN = {
  id: "monitor_monthly",
  name: "안심 케어",
  price: 5500,
  periodDays: 30,
  maxMembers: 5,
  features: [
    "대상자의 최근 위치와 움직임 확인",
    "건강 기록 · 스마트워치 수치의 위험 신호 즉시 알림",
    "긴급 도움 요청(SOS) · 낙상 신호 알림",
    "정한 시간 동안 움직임 · 신호가 없으면 알림",
    "기기 배터리 부족 알림",
  ],
};
const REASONS = { parent: "부모님", child: "자녀", condition: "위험 질환", other: "기타" };
const DAY = 86_400_000;

let io = null;
/** server.mjs가 Socket.IO를 넘겨준다(알림을 user:<id> 방으로 바로 보냄). */
export function setGuardianIo(server) {
  io = server;
}

// ---------- 구독 ----------
const subscriptionRow = (userId) => database.prepare("SELECT * FROM subscriptions WHERE user_id = ?").get(userId);
export function subscriptionOf(userId) {
  const row = subscriptionRow(userId);
  if (!row) return { active: false, plan: PLAN.id };
  const active = Date.parse(row.current_period_end) > Date.now();
  return {
    active, plan: row.plan, status: row.status, startedAt: row.started_at, currentPeriodEnd: row.current_period_end,
    cancelAtPeriodEnd: row.cancel_at_period_end === 1, lastPaymentId: row.last_payment_id,
  };
}
const isActive = (userId) => subscriptionOf(userId).active;

/** 결제 확인 후 호출: 남은 기간이 있으면 그 끝에서 30일, 없으면 지금부터 30일. */
export function activateSubscription(userId, paymentId) {
  const row = subscriptionRow(userId);
  const now = Date.now();
  const base = row && Date.parse(row.current_period_end) > now ? Date.parse(row.current_period_end) : now;
  const end = new Date(base + PLAN.periodDays * DAY).toISOString();
  database.prepare(`INSERT INTO subscriptions(user_id, plan, status, started_at, current_period_end, cancel_at_period_end, last_payment_id, updated_at)
    VALUES (?, ?, 'active', ?, ?, 0, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET status = 'active', current_period_end = excluded.current_period_end, cancel_at_period_end = 0,
      last_payment_id = excluded.last_payment_id, updated_at = excluded.updated_at`)
    .run(userId, PLAN.id, nowIso(), end, paymentId, nowIso());
  return subscriptionOf(userId);
}

// ---------- 연결 ----------
const related = database.prepare(`SELECT 1 FROM relations WHERE status = 'confirmed'
  AND ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?)) LIMIT 1`);
const isRelated = (a, b) => Boolean(related.get(a, b, b, a));
const userName = (id) => database.prepare("SELECT display_name FROM users WHERE id = ?").get(id)?.display_name ?? "알 수 없음";
const linkOut = (row) => ({
  id: row.id, watcherId: row.watcher_id, memberId: row.member_id, status: row.status, reason: row.reason, reasonLabel: REASONS[row.reason],
  condition: row.condition, share: { location: row.share_location === 1, health: row.share_health === 1, alerts: row.share_alerts === 1 },
  inactivityHours: row.inactivity_hours, createdAt: row.created_at, respondedAt: row.responded_at,
});
const activeLinksOfMember = (memberId) => database.prepare("SELECT * FROM monitor_links WHERE member_id = ? AND status = 'active'").all(memberId);

function shareOf(input, fallback) {
  if (input === undefined) return fallback;
  if (!input || typeof input !== "object") return null;
  const out = { ...fallback };
  for (const key of ["location", "health", "alerts"]) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "boolean") return null;
    out[key] = input[key];
  }
  return out;
}

// ---------- 알림 ----------
const recentAlert = database.prepare("SELECT 1 FROM monitor_alerts WHERE watcher_id = ? AND member_id = ? AND kind = ? AND created_at >= ? LIMIT 1");
const alertOut = (row) => ({
  id: row.id, memberId: row.member_id, memberName: userName(row.member_id), kind: row.kind, level: row.level,
  title: row.title, body: row.body, data: row.data ? JSON.parse(row.data) : null, createdAt: row.created_at, readAt: row.read_at,
});

/**
 * 대상자에게서 생긴 위험 신호를, 알림 공유를 켠 활성 연결 중 구독이 살아 있는 보호자에게 보낸다.
 * 같은 종류는 dedupeHours 안에 다시 보내지 않는다(SOS는 매번).
 */
export function raiseAlert(memberId, { kind, level, title, body, data = null, dedupeHours = 6 }) {
  const sent = [];
  for (const link of activeLinksOfMember(memberId)) {
    if (link.share_alerts !== 1 || !isActive(link.watcher_id)) continue;
    if (dedupeHours > 0 && recentAlert.get(link.watcher_id, memberId, kind, new Date(Date.now() - dedupeHours * 3_600_000).toISOString())) continue;
    const row = database.prepare(`INSERT INTO monitor_alerts(id, watcher_id, member_id, kind, level, title, body, data, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`)
      .get(randomUUID(), link.watcher_id, memberId, kind, level, title, body, data ? JSON.stringify(data) : null, nowIso());
    const alert = alertOut(row);
    io?.to(`user:${link.watcher_id}`).emit("monitor:alert", alert);
    sent.push(alert);
  }
  return sent;
}

/** 마지막 신호 갱신(움직임 없음 알림 기준). 신호가 다시 오면 움직임 없음 알림 상태를 푼다. */
export function touchSignal(memberId, source) {
  if (!activeLinksOfMember(memberId).length) return;
  database.prepare(`INSERT INTO member_signals(user_id, last_seen_at, source) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at, source = excluded.source`).run(memberId, nowIso(), source);
  database.prepare("UPDATE monitor_links SET inactivity_alerted_at = NULL WHERE member_id = ? AND inactivity_alerted_at IS NOT NULL").run(memberId);
}

// ---------- 건강 위험 기준(즉시 확인 수준) ----------
// 혈압: 대한고혈압학회 · ACC/AHA 고혈압 위기(수축기 180 이상 또는 이완기 120 이상)
// 혈당: 대한당뇨병학회 저혈당(70 미만), 심한 고혈당(300 이상)
// 산소포화도: 90% 미만 저산소
// 심박: 안정 시 40 미만 또는 130 이상(운동 중 값은 제외하기 어려워 경고 수준)
// 체온: 39℃ 이상 고열
const RULES = {
  bp: (v) => (v.systolic >= 180 || v.diastolic >= 120 ? ["critical", `혈압 ${v.systolic}/${v.diastolic}mmHg — 고혈압 위기 수준입니다`] : null),
  glucose: (v) => (v.value < 70 ? ["critical", `혈당 ${v.value}mg/dL — 저혈당 수준입니다`] : v.value >= 300 ? ["warning", `혈당 ${v.value}mg/dL — 매우 높습니다`] : null),
  spo2: (v) => (v.value < 90 ? ["critical", `산소포화도 ${v.value}% — 90% 미만입니다`] : null),
  pulse: (v) => (v.value < 40 || v.value >= 130 ? ["warning", `심박 ${v.value}회/분 — 범위를 크게 벗어났습니다`] : null),
  temp: (v) => (v.value >= 39 ? ["warning", `체온 ${v.value}℃ — 고열입니다`] : null),
};

/** 건강 기록 · 기기 수치가 저장될 때 호출. readings: [{type: bp|glucose|spo2|pulse|temp, value?, systolic?, diastolic?}] */
export function checkHealthSignals(memberId, readings, source) {
  touchSignal(memberId, source);
  const name = userName(memberId);
  const out = [];
  for (const reading of readings) {
    const result = RULES[reading.type]?.(reading);
    if (!result) continue;
    const [level, text] = result;
    out.push(...raiseAlert(memberId, {
      kind: `health_${reading.type}`, level, title: `${name}님 건강 위험 신호`,
      body: `${text}. 연락해 상태를 확인하고, 의식 저하 · 호흡곤란 · 가슴 통증이 있으면 119에 신고하세요.`,
      data: { ...reading, source },
    }));
  }
  return out;
}

// ---------- 움직임 없음 점검(주기) ----------
export function checkInactivity(now = Date.now()) {
  const links = database.prepare(`SELECT l.*, s.last_seen_at FROM monitor_links l LEFT JOIN member_signals s ON s.user_id = l.member_id
    WHERE l.status = 'active' AND l.share_alerts = 1 AND l.inactivity_alerted_at IS NULL`).all();
  let raised = 0;
  for (const link of links) {
    if (!link.last_seen_at || !isActive(link.watcher_id)) continue;
    const hours = (now - Date.parse(link.last_seen_at)) / 3_600_000;
    if (hours < link.inactivity_hours) continue;
    const name = userName(link.member_id);
    const row = database.prepare(`INSERT INTO monitor_alerts(id, watcher_id, member_id, kind, level, title, body, data, created_at)
      VALUES (?, ?, ?, 'inactivity', 'warning', ?, ?, ?, ?) RETURNING *`).get(
      randomUUID(), link.watcher_id, link.member_id, `${name}님 신호 없음`,
      `${Math.floor(hours)}시간 동안 위치 · 움직임 · 기기 신호가 없습니다(기준 ${link.inactivity_hours}시간). 연락해 안부를 확인하세요.`,
      JSON.stringify({ lastSeenAt: link.last_seen_at }), nowIso());
    database.prepare("UPDATE monitor_links SET inactivity_alerted_at = ? WHERE id = ?").run(nowIso(), link.id);
    io?.to(`user:${link.watcher_id}`).emit("monitor:alert", alertOut(row));
    raised += 1;
  }
  return raised;
}
export function startInactivityChecker() {
  const timer = setInterval(() => {
    try { checkInactivity(); } catch (error) { process.stderr.write(`[안심 케어] 점검 실패: ${error.message}\n`); }
  }, 10 * 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}

// ---------- 대상자 요약(보호자 화면) ----------
const VITAL_LABEL = { bp: "혈압", pulse: "맥박", temp: "체온", glucose: "혈당", weight: "체중" };
function memberSummary(link) {
  const memberId = link.member_id;
  const summary = { ...linkOut(link), name: userName(memberId), location: null, health: null, lastSeenAt: null, unreadAlerts: 0 };
  summary.lastSeenAt = database.prepare("SELECT last_seen_at FROM member_signals WHERE user_id = ?").get(memberId)?.last_seen_at ?? null;
  summary.unreadAlerts = database.prepare("SELECT COUNT(*) AS n FROM monitor_alerts WHERE watcher_id = ? AND member_id = ? AND read_at IS NULL")
    .get(link.watcher_id, memberId).n;
  if (link.share_location === 1) {
    const loc = database.prepare("SELECT * FROM member_locations WHERE user_id = ?").get(memberId);
    if (loc) summary.location = { lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy, battery: loc.battery, moving: loc.moving == null ? null : loc.moving === 1, recordedAt: loc.recorded_at };
  }
  if (link.share_health === 1) {
    summary.health = latestVitals(memberId).map((vital) => ({
      type: vital.type, label: VITAL_LABEL[vital.type], value: vital.type === "bp" ? `${vital.systolic}/${vital.diastolic}` : `${vital.value}`,
      unit: vital.unit, level: vital.assessment.level, measuredAt: vital.measuredAt,
    }));
    const hr = database.prepare(`SELECT value, end_at FROM wearable_samples WHERE user_id = ? AND type = 'heart_rate' ORDER BY end_at DESC LIMIT 1`).get(memberId);
    if (hr) summary.health.push({ type: "heart_rate", label: "심박(워치)", value: `${hr.value}`, unit: "bpm", level: null, measuredAt: hr.end_at });
    const spo2 = database.prepare(`SELECT value, end_at FROM wearable_samples WHERE user_id = ? AND type = 'spo2' ORDER BY end_at DESC LIMIT 1`).get(memberId);
    if (spo2) summary.health.push({ type: "spo2", label: "산소포화도(워치)", value: `${spo2.value}`, unit: "%", level: spo2.value < 90 ? "high" : null, measuredAt: spo2.end_at });
  }
  return summary;
}

// ---------- 라우터 ----------
export function createGuardianRouter() {
  const router = Router();
  const scale = process.env.NODE_ENV === "test" ? 50 : 1;
  const limit = (name, max) => rateLimit({ max: max * scale, windowMs: 60_000, key: (request) => `monitor-${name}:${request.user?.id ?? request.ip}` });
  router.use("/monitor", auth);

  router.get("/monitor/plan", (request, response) => response.json({ ok: true, plan: PLAN, subscription: subscriptionOf(request.user.id) }));

  router.post("/monitor/cancel", (request, response) => {
    const sub = subscriptionOf(request.user.id);
    if (!sub.active) return invalid(response, "구독 중이 아닙니다");
    database.prepare("UPDATE subscriptions SET status = 'cancelled', cancel_at_period_end = 1, updated_at = ? WHERE user_id = ?").run(nowIso(), request.user.id);
    response.json({ ok: true, subscription: subscriptionOf(request.user.id) });
  });

  // 보호자: 내가 모니터링하는 사람
  router.get("/monitor/members", (request, response) => {
    const sub = subscriptionOf(request.user.id);
    const links = database.prepare("SELECT * FROM monitor_links WHERE watcher_id = ? AND status IN ('pending', 'active', 'declined') ORDER BY created_at").all(request.user.id);
    response.json({
      ok: true, subscription: sub,
      members: links.map((link) => (link.status === "active" && sub.active ? memberSummary(link) : { ...linkOut(link), name: userName(link.member_id) })),
      candidates: database.prepare(`SELECT DISTINCT u.id, u.display_name AS name FROM relations r
        JOIN users u ON u.id = CASE WHEN r.from_user_id = ? THEN r.to_user_id ELSE r.from_user_id END
        WHERE r.status = 'confirmed' AND (r.from_user_id = ? OR r.to_user_id = ?) ORDER BY u.display_name LIMIT 200`)
        .all(request.user.id, request.user.id, request.user.id),
    });
  });

  router.post("/monitor/invites", limit("invite", 20), (request, response) => {
    const { memberId, reason, condition } = request.body ?? {};
    if (!isActive(request.user.id)) return fail(response, 402, "subscription_required", "안심 케어 구독이 필요합니다");
    if (typeof memberId !== "string" || memberId === request.user.id) return invalid(response, "대상자가 필요합니다");
    if (!(reason in REASONS)) return invalid(response, "관계 이유는 parent · child · condition · other 중 하나입니다");
    if (condition !== undefined && condition !== null && (typeof condition !== "string" || condition.length > 60)) return invalid(response, "질환명은 60자 이하입니다");
    if (!isRelated(request.user.id, memberId)) return fail(response, 403, "not_related", "관계 네트워크에서 서로 수락한 사람만 요청할 수 있습니다");
    const count = database.prepare("SELECT COUNT(*) AS n FROM monitor_links WHERE watcher_id = ? AND status IN ('pending', 'active')").get(request.user.id).n;
    const existing = database.prepare("SELECT * FROM monitor_links WHERE watcher_id = ? AND member_id = ?").get(request.user.id, memberId);
    if (existing?.status === "active" || existing?.status === "pending") return invalid(response, "이미 요청했거나 연결된 사람입니다");
    if (count >= PLAN.maxMembers) return invalid(response, `한 구독에 ${PLAN.maxMembers}명까지 모니터링할 수 있습니다`);
    const now = nowIso();
    const row = existing
      ? database.prepare(`UPDATE monitor_links SET status = 'pending', reason = ?, condition = ?, created_at = ?, responded_at = NULL WHERE id = ? RETURNING *`)
        .get(reason, condition?.trim() || null, now, existing.id)
      : database.prepare(`INSERT INTO monitor_links(id, watcher_id, member_id, status, reason, condition, created_at) VALUES (?, ?, ?, 'pending', ?, ?, ?) RETURNING *`)
        .get(randomUUID(), request.user.id, memberId, reason, condition?.trim() || null, now);
    io?.to(`user:${memberId}`).emit("monitor:invite", { ...linkOut(row), watcherName: userName(request.user.id) });
    response.status(201).json({ ok: true, link: linkOut(row) });
  });

  // 대상자: 나를 모니터링하는(하려는) 사람
  router.get("/monitor/watchers", (request, response) => {
    const rows = database.prepare("SELECT * FROM monitor_links WHERE member_id = ? AND status IN ('pending', 'active') ORDER BY created_at").all(request.user.id);
    response.json({ ok: true, watchers: rows.map((row) => ({ ...linkOut(row), watcherName: userName(row.watcher_id), watcherSubscribed: isActive(row.watcher_id) })) });
  });

  router.put("/monitor/links/:id", (request, response) => {
    const row = database.prepare("SELECT * FROM monitor_links WHERE id = ?").get(request.params.id);
    if (!row || (row.member_id !== request.user.id && row.watcher_id !== request.user.id)) return fail(response, 404, "not_found", "연결을 찾을 수 없습니다");
    const body = request.body ?? {};
    const now = nowIso();
    if (row.member_id === request.user.id) {
      // 대상자: 수락 · 거절 · 공유 항목 · 끊기
      const share = shareOf(body.share, { location: row.share_location === 1, health: row.share_health === 1, alerts: row.share_alerts === 1 });
      if (!share) return invalid(response, "공유 항목은 location · health · alerts 의 true/false 입니다");
      let status = row.status;
      if (body.accept === true) {
        if (row.status !== "pending" && row.status !== "active") return invalid(response, "수락할 수 없는 상태입니다");
        if (body.locationConsent !== true && share.location) return invalid(response, "위치 공유에는 위치정보 제공 동의가 필요합니다");
        status = "active";
      } else if (body.accept === false) status = row.status === "pending" ? "declined" : "revoked";
      if (body.revoke === true) status = "revoked";
      const updated = database.prepare(`UPDATE monitor_links SET status = ?, share_location = ?, share_health = ?, share_alerts = ?, responded_at = ? WHERE id = ? RETURNING *`)
        .get(status, share.location ? 1 : 0, share.health ? 1 : 0, share.alerts ? 1 : 0, now, row.id);
      if (status === "active") touchSignal(request.user.id, "accept");
      if (!activeLinksOfMember(request.user.id).some((link) => link.share_location === 1)) database.prepare("DELETE FROM member_locations WHERE user_id = ?").run(request.user.id);
      io?.to(`user:${row.watcher_id}`).emit("monitor:link", linkOut(updated));
      return response.json({ ok: true, link: linkOut(updated) });
    }
    // 보호자: 움직임 없음 기준 시간 · 끊기
    if (body.revoke === true) {
      const updated = database.prepare("UPDATE monitor_links SET status = 'revoked', responded_at = ? WHERE id = ? RETURNING *").get(now, row.id);
      return response.json({ ok: true, link: linkOut(updated) });
    }
    if (body.inactivityHours !== undefined) {
      if (!Number.isInteger(body.inactivityHours) || body.inactivityHours < 2 || body.inactivityHours > 72) return invalid(response, "움직임 없음 기준은 2~72시간입니다");
      const updated = database.prepare("UPDATE monitor_links SET inactivity_hours = ?, inactivity_alerted_at = NULL WHERE id = ? RETURNING *").get(body.inactivityHours, row.id);
      return response.json({ ok: true, link: linkOut(updated) });
    }
    return invalid(response, "바꿀 내용이 없습니다");
  });

  // 대상자 기기 → 위치 · 움직임 보고
  router.post("/monitor/location", limit("location", 30), (request, response) => {
    const { lat, lng, accuracy, battery, moving } = request.body ?? {};
    const num = (value, min, max) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
    if (!num(lat, -90, 90) || !num(lng, -180, 180)) return invalid(response, "위도 · 경도가 필요합니다");
    if (accuracy !== undefined && accuracy !== null && !num(accuracy, 0, 100_000)) return invalid(response, "정확도가 올바르지 않습니다");
    if (battery !== undefined && battery !== null && !(Number.isInteger(battery) && battery >= 0 && battery <= 100)) return invalid(response, "배터리는 0~100입니다");
    if (moving !== undefined && moving !== null && typeof moving !== "boolean") return invalid(response, "moving은 true/false 입니다");
    const links = activeLinksOfMember(request.user.id);
    if (!links.some((link) => link.share_location === 1)) return response.json({ ok: true, stored: false });
    const now = nowIso();
    database.prepare(`INSERT INTO member_locations(user_id, lat, lng, accuracy, battery, moving, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, accuracy = excluded.accuracy, battery = excluded.battery,
        moving = excluded.moving, recorded_at = excluded.recorded_at`)
      .run(request.user.id, lat, lng, accuracy ?? null, battery ?? null, moving == null ? null : moving ? 1 : 0, now);
    touchSignal(request.user.id, "location");
    for (const link of links) {
      if (link.share_location === 1 && isActive(link.watcher_id)) {
        io?.to(`user:${link.watcher_id}`).emit("monitor:location", { memberId: request.user.id, lat, lng, accuracy: accuracy ?? null, battery: battery ?? null, moving: moving ?? null, recordedAt: now });
      }
    }
    if (typeof battery === "number" && battery <= 15) {
      raiseAlert(request.user.id, { kind: "battery", level: "info", title: `${userName(request.user.id)}님 휴대폰 배터리 부족`, body: `배터리가 ${battery}% 남았습니다. 꺼지면 위치 · 신호를 받을 수 없습니다.`, dedupeHours: 12 });
    }
    response.json({ ok: true, stored: true });
  });

  // 대상자 → 긴급 도움 요청 / 기기의 낙상 신호
  router.post("/monitor/sos", limit("sos", 5), (request, response) => {
    const { lat, lng, kind } = request.body ?? {};
    const fall = kind === "fall";
    touchSignal(request.user.id, fall ? "fall" : "sos");
    const name = userName(request.user.id);
    const where = typeof lat === "number" && typeof lng === "number" ? { lat, lng } : null;
    const sent = raiseAlert(request.user.id, {
      kind: fall ? "fall" : "sos", level: "critical",
      title: fall ? `${name}님 낙상 감지` : `${name}님 긴급 도움 요청`,
      body: `${fall ? "기기에서 낙상이 감지됐습니다" : "긴급 도움 요청 버튼을 눌렀습니다"}. 즉시 연락하고, 연락이 닿지 않으면 119에 신고하세요.`,
      data: where, dedupeHours: 0,
    });
    response.json({ ok: true, notified: sent.length });
  });

  // 보호자: 알림
  router.get("/monitor/alerts", (request, response) => {
    const rows = database.prepare("SELECT * FROM monitor_alerts WHERE watcher_id = ? ORDER BY created_at DESC LIMIT 100").all(request.user.id);
    response.json({ ok: true, alerts: rows.map(alertOut), unread: rows.filter((row) => !row.read_at).length });
  });
  router.put("/monitor/alerts/read", (request, response) => {
    const ids = request.body?.ids;
    if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => typeof id !== "string"))) return invalid(response, "ids는 문자열 목록입니다");
    const now = nowIso();
    if (ids) for (const id of ids) database.prepare("UPDATE monitor_alerts SET read_at = ? WHERE id = ? AND watcher_id = ? AND read_at IS NULL").run(now, id, request.user.id);
    else database.prepare("UPDATE monitor_alerts SET read_at = ? WHERE watcher_id = ? AND read_at IS NULL").run(now, request.user.id);
    response.json({ ok: true });
  });

  return router;
}
