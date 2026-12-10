// g-pass.site 운영본 기능 화면: 헬스케어(건강정보·유전 상담)·공지·결제(각각 독립 메뉴), 계정 보안 보강(로그인 기기·휴대폰 연결·신뢰 점수·카카오 연결),
// 연락처의 카카오 친구 불러오기. 기존 Gpass 화면 부품(js/pass/features.js의 PassKit)만 쓴다.
(() => {
  const { esc, section, empty, tabsMarkup, load, openChatWith, fmtDate, fmtDateTime } = window.PassKit;

  // =====================================================================
  // 헬스케어 · 공지 · 결제 (2026-10-19: 한 화면의 탭이던 것을 독립 페이지 3개로 나눔)
  // =====================================================================
  const HEALTH_FIELDS = [
    ["blood", "혈액형", 20, "예: A+, O-"], ["sex", "성별", 10, ""], ["height", "키 (cm)", 10, ""], ["weight", "몸무게 (kg)", 10, ""],
    ["birth", "생년월일", 10, "예: 900315"], ["allergy", "알레르기", 500, ""], ["meds", "복용 중인 약", 500, ""], ["cond", "기저질환", 500, ""],
    ["emgName", "비상 연락처 이름", 60, ""], ["emgRel", "관계", 30, ""], ["emgPhone", "비상 연락처 번호", 30, ""],
  ];
  const STATUS_LABELS = { pending: "결제 대기", paid: "결제 완료", failed: "검증 실패", cancelled: "취소" };
  const servicesState = { tab: "health", geneticsMembers: [{ relation: "", gender: "", conditions: "" }] };

  function healthMarkup(health) {
    return section("건강정보", `<form class="settings-form pass-form" data-form="health">
      ${HEALTH_FIELDS.map(([key, label, max, placeholder]) => `<label class="field-label" for="health-${key}">${label}</label>
        <input class="settings-input" id="health-${key}" name="${key}" maxlength="${max}" placeholder="${esc(placeholder)}" value="${esc(health?.[key] ?? "")}" />`).join("")}
      <div class="form-footer"><small>${health?.updatedAt ? `마지막 저장 ${esc(fmtDateTime(health.updatedAt))}` : "아직 저장하지 않았습니다."}</small><button class="save-button" type="submit">저장</button></div>
    </form><p class="settings-footnote"><span>i</span>응급 상황에 보여 줄 내 건강정보입니다. 내 계정에만 저장되고 다른 사람에게 공개되지 않습니다.</p>`);
  }

  function geneticsMarkup(status, health) {
    if (!status.configured) return section("혈연 기반 유전 상담", empty("유전 상담은 아직 준비 중입니다(클로즈 베타)."));
    const members = servicesState.geneticsMembers;
    return section("혈연 기반 유전 상담", `<nav class="pass-tabs" aria-label="상담 방식">
        <button class="inbox-tab${servicesState.geneticsMode !== "self" ? " active" : ""}" type="button" data-genetics-mode="family">가족력으로</button>
        <button class="inbox-tab${servicesState.geneticsMode === "self" ? " active" : ""}" type="button" data-genetics-mode="self">내 건강정보로</button></nav>
      <form class="settings-form pass-form" data-form="genetics">
        ${servicesState.geneticsMode === "self"
          ? `<label class="field-label" for="genetics-self">내 건강정보 요약</label><textarea class="settings-input settings-textarea" id="genetics-self" name="self" maxlength="500">${esc(health ? [health.blood && `혈액형 ${health.blood}`, health.allergy && `알레르기 ${health.allergy}`, health.meds && `복용약 ${health.meds}`, health.cond && `기저질환 ${health.cond}`].filter(Boolean).join(", ") : "")}</textarea>`
          : members.map((member, index) => `<div class="pass-row">
              <input class="settings-input" name="relation-${index}" maxlength="40" placeholder="관계 (예: 아버지)" value="${esc(member.relation)}" />
              <select class="settings-select" name="gender-${index}" aria-label="성별"><option value="">성별</option><option value="남성" ${member.gender === "남성" ? "selected" : ""}>남성</option><option value="여성" ${member.gender === "여성" ? "selected" : ""}>여성</option></select>
            </div><input class="settings-input" name="conditions-${index}" maxlength="300" placeholder="병력·질환 (예: 고혈압, 당뇨)" value="${esc(member.conditions)}" />`).join("")
            + `<div class="form-footer"><span></span><button class="quiet-button" type="button" data-action="genetics-add">가족 추가</button></div>`}
        <label class="field-label" for="genetics-concern">궁금한 점 (선택)</label><input class="settings-input" id="genetics-concern" name="concern" maxlength="300" />
        <div class="form-footer"><small>입력한 내용은 상담 응답을 만드는 데만 쓰고 저장하지 않습니다.</small><button class="save-button" type="submit">상담 받기</button></div>
      </form><div data-genetics-result></div>`);
  }

  async function noticesMarkup() {
    const { notices } = await api("/notices");
    return section("공지사항", notices.length
      ? notices.map((notice) => `<div class="contact-card"><span><strong>${esc(notice.title ?? "공지")}</strong><small>${esc(fmtDate(notice.createdAt))}</small><small>${esc(notice.body)}</small></span>
          <button class="quiet-button danger-text hidden" type="button" data-action="notice-delete" data-id="${esc(notice.id)}">삭제</button></div>`).join("")
      : empty("공지가 없습니다."), `<span class="count-chip">${notices.length}</span>`)
      + section("관리자 공지 작성", `<form class="settings-form pass-form" data-form="notice">
        <label class="field-label" for="notice-key">관리자 키</label><input class="settings-input" id="notice-key" name="key" type="password" autocomplete="off" required />
        <label class="field-label" for="notice-title">제목 (선택)</label><input class="settings-input" id="notice-title" name="title" maxlength="60" />
        <label class="field-label" for="notice-body">내용</label><textarea class="settings-input settings-textarea" id="notice-body" name="body" maxlength="1000" required></textarea>
        <div class="form-footer"><small>관리자 키는 저장하지 않고 이 요청에만 씁니다. 키를 입력하면 목록에서 삭제도 할 수 있습니다.</small><button class="save-button" type="submit">공지 올리기</button></div>
      </form>`);
  }

  async function paymentsMarkup() {
    const [config, payments] = await Promise.all([api("/payments/config"), api("/payments")]);
    return section("결제 시험", `<div class="device-facts"><div><dt>결제 연동</dt><dd>${config.configured ? "포트원 연결됨" : "미설정(개발 서버는 시험 승인)"}</dd></div><div><dt>시험 품목</dt><dd>결제 테스트 (1,000원)</dd></div></div>
        <div class="form-footer"><small>금액은 서버가 정합니다. 결제창은 포트원 연동이 설정된 서버에서만 열립니다.</small><button class="save-button" type="button" data-action="pay-test">1,000원 결제 시험</button></div>`)
      + section("결제 내역", payments.length
        ? payments.map((payment) => `<div class="contact-card"><span><strong>${esc(payment.orderName)}</strong><small>${esc(fmtDateTime(payment.createdAt))} · ${payment.amount.toLocaleString("ko-KR")}원 · ${esc(STATUS_LABELS[payment.status] ?? payment.status)}</small></span></div>`).join("")
        : empty("결제 내역이 없습니다."), `<span class="count-chip">${payments.length}</span>`);
  }

  // 포트원 결제창(SDK)은 연동 키가 있을 때만 불러온다(CSP 'self' 밖이라 운영 설정이 필요, docs/ops/REPLACEMENT_PLAN.md).
  async function payTest(rerender) {
    const prepared = await api("/payments/prepare", { method: "POST", body: { itemType: "test_charge" } });
    if (prepared.configured) {
      showToast("포트원 결제창 연동은 운영 설정 후 열립니다. 결제 대기 건이 만들어졌습니다.");
    } else {
      const verified = await api("/payments/verify", { method: "POST", body: { paymentId: prepared.paymentId } });
      showToast(`시험 결제: ${STATUS_LABELS[verified.status] ?? verified.status}`);
    }
    await rerender();
  }

  // page: healthcare(건강정보·유전 상담 탭) | notices | payments
  async function renderPage(container, page) {
    if (page === "notices") { container.innerHTML = await noticesMarkup(); return; }
    if (page === "payments") { container.innerHTML = await paymentsMarkup(); return; }
    const tabs = tabsMarkup([["health", "건강정보"], ["genetics", "유전 상담"]], servicesState.tab);
    let body;
    if (servicesState.tab === "genetics") {
      const [status, health] = await Promise.all([api("/genetics/status"), api("/health").then((result) => result.health)]);
      body = geneticsMarkup(status, health);
    } else body = healthMarkup((await api("/health")).health);
    container.innerHTML = tabs + body;
  }

  function readGeneticsMembers(form) {
    const data = new FormData(form);
    return servicesState.geneticsMembers.map((_, index) => ({
      relation: String(data.get(`relation-${index}`) ?? "").trim(),
      gender: String(data.get(`gender-${index}`) ?? ""),
      conditions: String(data.get(`conditions-${index}`) ?? "").trim(),
    }));
  }

  const mountPage = (page) => async (container) => {
    const renderServices = () => renderPage(container, page);
    container.addEventListener("click", async (event) => {
      const tab = event.target.closest("[data-tab]");
      const mode = event.target.closest("[data-genetics-mode]");
      const action = event.target.closest("[data-action]");
      try {
        if (tab) { servicesState.tab = tab.dataset.tab; await load(container, renderServices); }
        else if (mode) { servicesState.geneticsMode = mode.dataset.geneticsMode; await renderServices(); }
        else if (action?.dataset.action === "genetics-add") {
          servicesState.geneticsMembers = [...readGeneticsMembers(action.closest("form")), { relation: "", gender: "", conditions: "" }].slice(0, 20);
          await renderServices();
        } else if (action?.dataset.action === "pay-test") { action.disabled = true; await payTest(renderServices); }
        else if (action?.dataset.action === "notice-delete") {
          const key = container.querySelector("#notice-key")?.value;
          await api(`/notices/${encodeURIComponent(action.dataset.id)}`, { method: "DELETE", headers: { "x-admin-key": key } });
          showToast("공지를 삭제했습니다.");
          await renderServices();
        }
      } catch (error) {
        showToast(error.message);
        if (action) action.disabled = false;
      }
    });
    container.addEventListener("input", (event) => {
      // 관리자 키를 입력하면 공지 삭제 버튼을 보인다(삭제 권한은 서버가 키로 확인).
      if (event.target.id === "notice-key") container.querySelectorAll("[data-action='notice-delete']").forEach((button) => button.classList.toggle("hidden", !event.target.value));
    });
    container.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.target;
      const data = new FormData(form);
      const submit = form.querySelector("[type='submit']");
      submit.disabled = true;
      try {
        if (form.dataset.form === "health") {
          const body = Object.fromEntries(HEALTH_FIELDS.map(([key]) => [key, String(data.get(key) ?? "").trim()]));
          await api("/health", { method: "PUT", body });
          showToast("건강정보를 저장했습니다.");
          await renderServices();
        } else if (form.dataset.form === "genetics") {
          const concern = String(data.get("concern") ?? "").trim();
          const body = servicesState.geneticsMode === "self"
            ? { mode: "self", self: String(data.get("self") ?? "").trim(), ...(concern ? { concern } : {}) }
            : (() => {
              servicesState.geneticsMembers = readGeneticsMembers(form);
              const members = servicesState.geneticsMembers.filter((member) => member.relation || member.conditions)
                .map((member) => ({ ...(member.relation ? { relation: member.relation } : {}), ...(member.gender ? { gender: member.gender } : {}), ...(member.conditions ? { conditions: member.conditions } : {}) }));
              return { mode: "family", members, ...(concern ? { concern } : {}) };
            })();
          const result = container.querySelector("[data-genetics-result]");
          result.innerHTML = empty("상담 내용을 만드는 중…");
          const advice = await api("/genetics/advise", { method: "POST", body });
          result.innerHTML = `<div class="pass-advice"><p>${esc(advice.advice).replace(/\n/gu, "<br />")}</p><p class="settings-footnote"><span>i</span>${esc(advice.disclaimer)}</p></div>`;
        } else if (form.dataset.form === "notice") {
          const title = String(data.get("title") ?? "").trim();
          await api("/notices", { method: "POST", headers: { "x-admin-key": String(data.get("key")) }, body: { ...(title ? { title } : {}), body: String(data.get("body")).trim() } });
          showToast("공지를 올렸습니다.");
          await renderServices();
        }
      } catch (error) {
        showToast(error.message);
      } finally {
        submit.disabled = false;
      }
    });
    await load(container, renderServices);
  };

  // =====================================================================
  // 설정 › 보안 보강: 신뢰 점수 · 휴대폰 연결 · 카카오 연결 · 로그인 기기
  // =====================================================================
  const originalSecurity = window.PassViews.mountSecurity;
  async function mountSecurity(container) {
    await originalSecurity(container);
    const extra = document.createElement("div");
    container.prepend(extra);
    const render = async () => {
      const [me, trust, sessions, kakao] = await Promise.all([
        api("/users/me"), api("/trust/me"), api("/auth/sessions"),
        api(`/auth/kakao/url?redirectUri=${encodeURIComponent(`${location.origin}/login.html`)}`).catch(() => ({ configured: false })),
      ]);
      const providerLabel = { local: "휴대폰·이메일", kakao: "카카오", google: "구글" }[me.provider] ?? me.provider;
      extra.innerHTML = `${section("신뢰 점수", `<div class="device-facts">
          <div><dt>신뢰 점수</dt><dd>${trust.trustScore}점</dd></div><div><dt>기본 점수</dt><dd>${trust.baseline}점</dd></div>
          <div><dt>관계망 평판</dt><dd>${trust.networkReputation}</dd></div><div><dt>나를 인증한 사람</dt><dd>${trust.endorserCount}명</dd></div></div>
          <p class="settings-footnote"><span>i</span>기본 점수(휴대폰 인증·증명서)와 나를 인증한 관계(가족·학급·친구, 오래될수록 약해짐)를 합쳐 계산합니다.</p>`)}
        ${section("가입 방식", `<div class="device-facts"><div><dt>가입</dt><dd>${esc(providerLabel)}</dd></div><div><dt>휴대폰 인증</dt><dd>${me.phoneVerified ? "완료" : "안 됨"}</dd></div></div>
          ${me.phoneVerified ? "" : `<form class="settings-form pass-form" data-form="phone-link">
            <label class="field-label" for="link-phone">휴대폰 번호</label><input class="settings-input" id="link-phone" name="phone" type="tel" maxlength="20" required />
            <div class="form-footer"><span></span><button class="quiet-button" type="button" data-extra="phone-code">인증번호 받기</button></div>
            <label class="field-label" for="link-otp">문자 인증번호 6자리</label><input class="settings-input" id="link-otp" name="otp" inputmode="numeric" pattern="\\d{6}" maxlength="6" required autocomplete="one-time-code" />
            <div class="form-footer"><small>휴대폰을 연결하면 연락처로 나를 찾을 수 있고 신뢰 점수가 올라갑니다.</small><button class="save-button" type="submit">휴대폰 연결</button></div></form>`}
          ${kakao.configured ? `<div class="settings-options"><button class="outline-action" type="button" data-extra="kakao-link">카카오 계정 연결 (친구 불러오기용) <span>→</span></button></div>` : ""}`)}
        ${section("로그인한 기기", sessions.sessions.length
          ? sessions.sessions.map((session) => `<div class="contact-card"><span><strong>${esc(session.deviceId ?? "기기 정보 없음")}${session.current ? " · 지금 이 기기" : ""}</strong><small>로그인 ${esc(fmtDateTime(session.createdAt))}${session.lastUsedAt ? ` · 최근 사용 ${esc(fmtDateTime(session.lastUsedAt))}` : ""}</small></span>
              ${session.current ? "" : `<button class="quiet-button danger-text" type="button" data-extra="revoke" data-id="${esc(session.id)}">로그아웃</button>`}</div>`).join("")
          : empty("앱·API로 로그인한 기기가 없습니다."), `<span class="count-chip">${sessions.sessions.length}</span>`)}`;
    };
    extra.addEventListener("click", async (event) => {
      const target = event.target.closest("[data-extra]");
      if (!target) return;
      event.stopPropagation();
      try {
        if (target.dataset.extra === "phone-code") {
          const phone = extra.querySelector("#link-phone").value.trim();
          const result = await api("/auth/otp/request", { method: "POST", body: { channel: "sms", target: phone, purpose: "link_phone" } });
          showToast(result.demoCode ? `인증번호: ${result.demoCode} (발송 공급자 미연결)` : "인증번호를 보냈습니다.");
        } else if (target.dataset.extra === "kakao-link") {
          const result = await api(`/auth/kakao/url?redirectUri=${encodeURIComponent(`${location.origin}/login.html`)}`);
          if (result.url) location.href = result.url;
        } else if (target.dataset.extra === "revoke") {
          await api("/auth/sessions/revoke", { method: "POST", body: { id: target.dataset.id } });
          showToast("그 기기를 로그아웃했습니다.");
          await render();
        }
      } catch (error) {
        showToast(error.message);
      }
    });
    extra.addEventListener("submit", async (event) => {
      // 바깥(간편번호) 제출 처리기로 넘기지 않는다.
      event.preventDefault();
      event.stopPropagation();
      const data = new FormData(event.target);
      try {
        await api("/auth/phone/link", { method: "POST", body: { phone: String(data.get("phone")).trim(), otp: String(data.get("otp")).trim() } });
        showToast("휴대폰을 연결했습니다.");
        await render();
      } catch (error) {
        showToast(error.message);
      }
    });
    await render().catch((error) => { extra.innerHTML = empty(error.message); });
  }

  // =====================================================================
  // 연락처 › 카카오 친구 불러오기
  // =====================================================================
  async function mountKakaoFriends(container) {
    container.innerHTML = section("카카오 친구", `<div class="form-footer"><small>카카오로 로그인(연결)한 계정은 카카오톡 친구 중 Gpass 가입자를 찾을 수 있습니다.</small><button class="save-button" type="button" data-kakao="load">카카오 친구 불러오기</button></div><div data-kakao-list></div>`);
    container.addEventListener("click", async (event) => {
      const target = event.target.closest("[data-kakao]");
      if (!target) return;
      const list = container.querySelector("[data-kakao-list]");
      try {
        if (target.dataset.kakao === "chat") return await openChatWith(target.dataset.user);
        if (target.dataset.kakao === "invite") {
          await api(`/contacts/${encodeURIComponent(target.dataset.hash)}/invite`, { method: "POST", body: { channel: "kakao" } });
          showToast("초대 시각을 기록했습니다.");
          return;
        }
        list.innerHTML = empty("불러오는 중…");
        const result = await api("/contacts/kakao-friends");
        list.innerHTML = (result.diagnostic ? `<p class="settings-footnote"><span>i</span>${esc(result.diagnostic.hint)}</p>` : "")
          + (result.source === "kakao-demo" ? `<p class="settings-footnote"><span>i</span>개발 서버 예시 친구 목록입니다.</p>` : "")
          + (result.friends.length ? result.friends.map((friend) => `<div class="contact-card">${avatarMarkup(friend.name, friend.userId ?? friend.id, { extraClass: "avatar-sm" })}<span><strong>${esc(friend.name)}</strong><small>${friend.registered ? (friend.relationConfirmed ? "Gpass 가입자 · 관계 인증됨" : "Gpass 가입자") : "미가입"}</small></span>
              ${friend.registered ? `<button class="quiet-button" type="button" data-kakao="chat" data-user="${esc(friend.userId)}">대화</button>` : `<button class="quiet-button" type="button" data-kakao="invite" data-hash="${esc(friend.hashedPhone)}">초대 기록</button>`}</div>`).join("") : empty("불러온 친구가 없습니다."));
      } catch (error) {
        list.innerHTML = empty(error.message);
      }
    });
  }

  Object.assign(window.PassViews, {
    healthcare: { title: "헬스케어", subtitle: "응급 상황에 보여 줄 건강정보와 혈연 기반 유전 상담입니다.", mount: mountPage("healthcare") },
    notices: { title: "공지", subtitle: "Gpass 공지사항입니다.", mount: mountPage("notices") },
    payments: { title: "결제", subtitle: "결제 시험과 결제 내역을 봅니다.", mount: mountPage("payments") },
    mountSecurity,
    mountKakaoFriends,
  });
})();
