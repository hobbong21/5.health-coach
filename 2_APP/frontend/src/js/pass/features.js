// Connect-pass features in the Gpass workspace: feed, relation network,
// MY ID (Self ID + certificates + QR), points, support,
// account security and contact sync. Loaded after js/messenger/app.js and uses its helpers
// (api, showToast, safeText, avatarMarkup, currentUser, ...). All data lives on
// the server; nothing here is a browser-only demo.
(() => {
  const esc = safeText;
  // Line icons in the same stroke style as the Gpass menu (global svg rule), instead of color emoji.
  const svg = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  const ICONS = {
    heart: svg('<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z"/>'),
    "first-cert": svg('<path d="M7 3h8l4 4v14H7Z"/><path d="M15 3v4h4M10 12h6M10 16h6"/>'),
    "five-members": svg('<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.2A5 5 0 0 1 21 19"/>'),
    "self-id": svg('<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="9" cy="11" r="2.2"/><path d="M5.8 16a3.4 3.4 0 0 1 6.4 0M14.5 10h4M14.5 13.5h3"/>'),
    reporter: svg('<path d="M12 3 5 6v5.5c0 4.3 2.9 8 7 9.5 4.1-1.5 7-5.2 7-9.5V6Z"/><path d="M12 8v4.5M12 15.8h.01"/>'),
    master: svg('<path d="M8 4h8v5a4 4 0 0 1-8 0Z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M10 17h4"/>'),
  };
  // Trust Garden stages 1..7 (씨앗 → 숲), drawn as growing plants.
  const STAGE_ICONS = [
    svg('<ellipse cx="12" cy="14" rx="4" ry="5"/><path d="M12 9c0-2 1-4 3-5"/>'),
    svg('<path d="M12 20v-8"/><path d="M12 12c0-3-2-5-6-5 0 3 2 5 6 5ZM12 12c0-3 2-5 6-5 0 3-2 5-6 5Z"/>'),
    svg('<path d="M12 20v-7M12 13c0-4 3-6 7-6 0 4-3 6-7 6ZM12 15c0-3-2.3-5-5.5-5C6.5 13 8.8 15 12 15Z"/><path d="M8 20h8"/>'),
    svg('<circle cx="12" cy="9" r="5"/><path d="M12 14v6M9 20h6"/>'),
    svg('<path d="M12 3a6 6 0 0 0-5 9.5A4 4 0 0 0 10 18h4a4 4 0 0 0 3-5.5A6 6 0 0 0 12 3Z"/><path d="M12 12v9"/>'),
    svg('<path d="M12 2 6 10h3l-4 6h14l-4-6h3Z"/><path d="M12 16v6"/>'),
    svg('<path d="M7 4 3 11h2l-3 5h10l-3-5h2Z"/><path d="M7 16v4M17 6l-4 6h2l-3 5h10l-3-5h2Z"/><path d="M17 17v3"/>'),
  ];
  const likeLabel = (count) => `${ICONS.heart}<span>좋아요 ${count}</span>`;
  const fmtDate = (value) => new Date(value).toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" });
  const fmtDateTime = (value) => new Date(value).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const section = (title, body, aside = "") => `<section class="monitor-section pass-section"><header class="section-heading"><h2>${title}</h2>${aside}</header>${body}</section>`;
  const empty = (message) => `<p class="empty-state">${esc(message)}</p>`;
  const tabsMarkup = (items, active) => `<nav class="pass-tabs" aria-label="분류">${items.map(([key, label]) => `<button class="inbox-tab${key === active ? " active" : ""}" type="button" data-tab="${key}" aria-pressed="${key === active}">${esc(label)}</button>`).join("")}</nav>`;

  // ---------- Lifecycle: camera streams belong to the screen that opened them ----------
  let cleanup = null;
  function setCleanup(fn) {
    cleanup?.();
    cleanup = fn;
  }
  new MutationObserver(() => setCleanup(null)).observe(document.querySelector("#messenger-view"), { attributeFilter: ["data-view"] });

  async function load(container, render) {
    container.innerHTML = empty("불러오는 중…");
    try {
      await render();
    } catch (error) {
      container.innerHTML = empty(error.message);
    }
  }

  async function openChatWith(userId) {
    const conversation = await api("/chat/conversations/open", { method: "POST", body: { userId } });
    await refreshConversations();
    setActiveView("chats");
    await selectChat(conversation.id);
  }

  // =====================================================================
  // 소식 (Posts feed)
  // =====================================================================
  const AUDIENCE_LABELS = { friends: "1촌 공개", extended: "2촌까지 공개", public: "공개" };
  const HOP_LABELS = ["나", "1촌", "2촌"];
  const feedState = { filter: "all", image: null };

  function postMarkup(post) {
    const name = post.author?.name ?? "알 수 없음";
    return `<article class="monitor-section pass-post" data-post="${esc(post.id)}">
      <header class="pass-post-head">${avatarMarkup(name, post.authorId, { extraClass: "avatar-sm" })}<span><strong>${esc(name)}</strong><small>${esc(fmtDateTime(post.createdAt))} · ${esc(AUDIENCE_LABELS[post.audience] ?? "")}</small></span><span class="count-chip">${HOP_LABELS[post.hop] ?? ""}</span></header>
      <p class="pass-post-body">${esc(post.content)}</p>
      ${post.imageUrl ? `<img class="pass-post-image" src="${esc(post.imageUrl)}" alt="첨부 사진" />` : ""}
      <footer class="pass-post-actions">
        <button class="quiet-button${post.liked ? " is-active" : ""}" type="button" data-action="like">${likeLabel(post.likeCount)}</button>
        <button class="quiet-button" type="button" data-action="comments">댓글 ${post.commentCount}</button>
        ${post.isMine ? `<button class="quiet-button danger-text" type="button" data-action="delete-post">삭제</button>` : ""}
      </footer>
      <div class="pass-comments hidden"></div>
    </article>`;
  }

  async function renderComments(article) {
    const box = article.querySelector(".pass-comments");
    const comments = await api(`/posts/${encodeURIComponent(article.dataset.post)}/comments`);
    box.innerHTML = `${comments.map((comment) => `<div class="activity-event pass-comment"><span class="event-marker"></span><div><strong>${esc(comment.user.name)}</strong><p>${esc(comment.content)}</p></div><time>${esc(fmtDateTime(comment.createdAt))}</time></div>`).join("") || empty("첫 댓글을 남겨 보세요.")}
      <form class="pass-inline-form" data-form="comment"><input class="settings-input" name="content" maxlength="500" placeholder="댓글 쓰기" required /><button class="save-button" type="submit">등록</button></form>`;
    box.classList.remove("hidden");
  }

  async function mountFeed(container) {
    container.innerHTML = `
      ${section("새 소식", `<form class="pass-composer" data-form="post">
        <textarea class="settings-input settings-textarea" name="content" maxlength="2000" placeholder="무슨 소식을 나눌까요?" required></textarea>
        <div class="pass-composer-preview hidden"><img alt="첨부할 사진 미리보기" /><button class="quiet-button" type="button" data-action="remove-image">사진 빼기</button></div>
        <div class="form-footer"><span class="pass-row"><select class="settings-select" name="audience" aria-label="공개 범위"><option value="friends">1촌 공개</option><option value="extended">2촌까지 공개</option><option value="public">공개</option></select><button class="quiet-button" type="button" data-action="pick-image">사진</button><input type="file" accept="image/*" hidden data-input="image" /></span><button class="save-button" type="submit">올리기</button></div>
        <p class="settings-footnote"><span>i</span>소식은 관계 네트워크에서 인증된 1촌(필요하면 2촌)에게만 보입니다. '공개'도 현재는 2촌까지만 보입니다.</p>
      </form>`)}
      ${tabsMarkup([["all", "전체"], ["friends", "1촌"], ["extended", "2촌"], ["self", "내 글"]], feedState.filter)}
      <div class="pass-feed-list"></div>`;
    const list = container.querySelector(".pass-feed-list");
    let nextCursor = null;

    async function loadPage(reset) {
      const query = new URLSearchParams({ filter: feedState.filter, limit: "20" });
      if (!reset && nextCursor) query.set("cursor", nextCursor);
      const page = await api(`/posts/feed?${query}`);
      nextCursor = page.nextCursor;
      if (reset) list.innerHTML = "";
      list.querySelector(".pass-more")?.remove();
      list.insertAdjacentHTML("beforeend", page.posts.map(postMarkup).join(""));
      if (!list.querySelector(".pass-post")) list.innerHTML = empty("아직 소식이 없습니다. 관계 네트워크에서 친구를 인증하면 서로의 소식을 볼 수 있어요.");
      if (nextCursor) list.insertAdjacentHTML("beforeend", `<button class="outline-action pass-more" type="button" data-action="more">더 보기</button>`);
    }

    container.addEventListener("click", async (event) => {
      const target = event.target.closest("[data-action], [data-tab]");
      if (!target) return;
      const article = target.closest(".pass-post");
      try {
        if (target.dataset.tab) {
          feedState.filter = target.dataset.tab;
          container.querySelectorAll("[data-tab]").forEach((tab) => {
            tab.classList.toggle("active", tab === target);
            tab.setAttribute("aria-pressed", String(tab === target));
          });
          await loadPage(true);
        } else if (target.dataset.action === "pick-image") {
          container.querySelector("[data-input=image]").click();
        } else if (target.dataset.action === "remove-image") {
          feedState.image = null;
          container.querySelector(".pass-composer-preview").classList.add("hidden");
        } else if (target.dataset.action === "more") {
          await loadPage(false);
        } else if (target.dataset.action === "like") {
          await api(`/posts/${encodeURIComponent(article.dataset.post)}/like`, { method: "POST" });
          const post = await api(`/posts/${encodeURIComponent(article.dataset.post)}`);
          target.classList.toggle("is-active", post.liked);
          target.innerHTML = likeLabel(post.likeCount);
        } else if (target.dataset.action === "comments") {
          const box = article.querySelector(".pass-comments");
          if (box.classList.contains("hidden")) await renderComments(article);
          else box.classList.add("hidden");
        } else if (target.dataset.action === "delete-post") {
          await api(`/posts/${encodeURIComponent(article.dataset.post)}`, { method: "DELETE" });
          article.remove();
          showToast("소식을 삭제했습니다.");
        }
      } catch (error) {
        showToast(error.message);
      }
    });
    container.querySelector("[data-input=image]").addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      try {
        feedState.image = await resizeImageToDataUrl(file, 1024);
        const preview = container.querySelector(".pass-composer-preview");
        preview.querySelector("img").src = feedState.image;
        preview.classList.remove("hidden");
      } catch (error) {
        showToast(error.message);
      }
    });
    container.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.target;
      try {
        if (form.dataset.form === "post") {
          const data = new FormData(form);
          await api("/posts", { method: "POST", body: { content: String(data.get("content")), audience: data.get("audience"), ...(feedState.image ? { imageUrl: feedState.image } : {}) } });
          form.reset();
          feedState.image = null;
          container.querySelector(".pass-composer-preview").classList.add("hidden");
          showToast("소식을 올렸습니다.");
          await loadPage(true);
        } else if (form.dataset.form === "comment") {
          const article = form.closest(".pass-post");
          await api(`/posts/${encodeURIComponent(article.dataset.post)}/comments`, { method: "POST", body: { content: String(new FormData(form).get("content")) } });
          await renderComments(article);
          const post = await api(`/posts/${encodeURIComponent(article.dataset.post)}`);
          article.querySelector("[data-action=comments]").textContent = `댓글 ${post.commentCount}`;
        }
      } catch (error) {
        showToast(error.message);
      }
    });
    await load(list, () => loadPage(true));
  }

  // =====================================================================
  // MY ID: Self ID, certificates, QR scanner
  // =====================================================================
  const CERT_LABELS = { family: "가족증", club: "동호회증", class: "학급증" };
  const ID_TYPES = [["idcard", "주민등록증"], ["driver", "운전면허증"], ["passport", "여권"], ["other", "기타 신분증"]];
  const formatBirth = (birth) => `${birth.slice(0, 2)}.${birth.slice(2, 4)}.${birth.slice(4, 6)}`;
  let myIdContainer = null;
  const certDraft = { image: null };

  // stale(): 권한 응답을 기다리는 사이 화면이 바뀌었으면 true → 늦게 열린 카메라는 바로 끄고 null을 돌려준다.
  async function startCamera(video, stale = () => !video.isConnected) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("이 환경에서는 카메라를 쓸 수 없습니다. 보안 연결(https) 주소로 열어 주세요.");
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    } catch (error) {
      throw new Error(error?.name === "NotAllowedError" ? "카메라 권한이 거부되었습니다." : "카메라를 열지 못했습니다.");
    }
    if (stale()) {
      stream.getTracks().forEach((track) => track.stop());
      return null;
    }
    video.srcObject = stream;
    await video.play().catch(() => {});
    const stop = () => {
      stream.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
    };
    setCleanup(stop);
    return stop;
  }

  async function renderMyId() {
    const container = myIdContainer;
    const [{ selfId }, certificates, eligibility] = await Promise.all([api("/self-id"), api("/certificates"), api("/certificates/eligibility")]);
    container.innerHTML = `
      ${section("본인 카드", selfId ? `<div class="pass-id-card">
          ${avatarMarkup(selfId.name, currentUser.id, { extraClass: "avatar-lg" })}
          <dl><div><dt>이름</dt><dd>${esc(selfId.name)}</dd></div><div><dt>생년월일</dt><dd>${esc(formatBirth(selfId.birth))}</dd></div><div><dt>성별</dt><dd>${selfId.gender === "male" ? "남성" : "여성"}</dd></div><div><dt>입력 방법</dt><dd>${selfId.method === "scan" ? esc(ID_TYPES.find(([key]) => key === selfId.type)?.[1] ?? "기타 신분증") + " 촬영 후 확인" : "직접 입력"}</dd></div></dl>
        </div>
        <p class="settings-footnote"><span>i</span>본인이 입력한 정보입니다(${selfId.method === "scan" ? "신분증 사진에서 읽은 뒤 본인이 확인" : "직접 입력"}). 기관 확인을 거친 신원 정보가 아닙니다. 등록일 ${esc(fmtDate(selfId.issuedAt))}</p>
        <div class="form-footer"><button class="quiet-button danger-text" type="button" data-action="delete-self-id">삭제</button><button class="save-button" type="button" data-action="self-id">다시 만들기</button></div>`
        : `<p class="settings-footnote"><span>i</span>이름·생년월일·성별로 나를 소개하는 카드를 만듭니다. 신분증 사진은 서버로 보내지 않습니다.</p><div class="form-footer"><span></span><button class="save-button" type="button" data-action="self-id">본인 카드 만들기</button></div>`,
        `<button class="quiet-button" type="button" data-action="qr">QR 코드 읽기</button>`)}
      <div class="pass-wizard"></div>
      ${section("증명서 발급", `<div class="saved-list pass-flat">${Object.entries(CERT_LABELS).map(([kind, label]) => {
        const rule = eligibility[kind];
        return `<div class="contact-card"><span class="avatar avatar-sm pass-cert-icon" aria-hidden="true">${kind === "family" ? "가" : kind === "club" ? "동" : "학"}</span><span><strong>${label}</strong><small>상대가 수락한 구성원 ${rule.confirmed}명 / 필요 ${rule.minimum}명</small></span><button class="quiet-button" type="button" data-action="issue" data-kind="${kind}" ${rule.eligible ? "" : "disabled"}>${rule.eligible ? "발급" : "구성원 부족"}</button></div>`;
      }).join("")}</div>
      <form class="pass-form hidden" data-form="issue"><input type="hidden" name="kind" />
        <label class="field-label" for="cert-title">증명서 이름 (선택)</label><input class="settings-input" id="cert-title" name="customTitle" maxlength="40" placeholder="예: 우리 가족" />
        <div class="pass-composer-preview hidden"><img alt="증명서 이미지 미리보기" /></div>
        <div class="form-footer"><span class="pass-row"><button class="quiet-button" type="button" data-action="cert-image">대표 사진</button><input type="file" accept="image/*" hidden data-input="cert-image" /></span><button class="save-button" type="submit">발급하기</button></div>
      </form>`)}
      ${section("발급한 증명서", certificates.length ? `<div class="cert-wallet-grid">${certificates.map((cert) => window.GpassCertificates?.card(cert, selfId) ?? `<button type="button" data-action="open-cert" data-id="${esc(cert.id)}">${esc(cert.customTitle || cert.title)}</button>`).join("")}</div>
        <p class="settings-footnote"><span>i</span>증명서를 누르면 문서와 인증한 구성원을 보고, 구성원 모두와 그룹 채팅을 열 수 있습니다. QR을 찍으면 누구나 진위만 확인할 수 있습니다(이름은 보이지 않음).</p>`
        : empty("아직 발급한 증명서가 없습니다."), `<span class="count-chip">${certificates.length}</span>`)}
      <div class="pass-cert-detail"></div>`;
    myIdCerts = { certificates, selfId };
    if (openCertId) showCertDetail(openCertId);
  }

  // ---------- 증명서 상세: 문서 · 인증한 인원 · 그룹 채팅 ----------
  let myIdCerts = { certificates: [], selfId: null };
  let openCertId = null;
  function showCertDetail(id) {
    const host = myIdContainer?.querySelector(".pass-cert-detail");
    const cert = myIdCerts.certificates.find((item) => item.id === id);
    if (!host || !cert) { openCertId = null; return; }
    openCertId = id;
    myIdContainer.querySelectorAll(".cert-wallet").forEach((button) => button.classList.toggle("is-open", button.dataset.id === id));
    const people = cert.members.filter((member) => member.relation !== "본인");
    host.innerHTML = section(`${esc(cert.customTitle || cert.title)} · 상세`, `
      <div class="pass-cert-item">${window.GpassCertificates?.render(cert, myIdCerts.selfId) ?? ""}</div>
      <h3 class="pass-subheading">인증한 구성원 ${people.length}명</h3>
      <div class="saved-list pass-flat">${people.map((member) => `<div class="contact-card">${avatarMarkup(member.name, member.id, { extraClass: "avatar-sm" })}<span><strong>${esc(member.name)}</strong><small>${esc(member.relation || "구성원")} · ${member.confirmedAt ? `${esc(fmtDate(member.confirmedAt))} 상호 인증` : "상호 인증"}</small></span><button class="quiet-button" type="button" data-action="cert-member-chat" data-user="${esc(member.id)}">1:1 대화</button></div>`).join("")}</div>
      <div class="form-footer"><small>${cert.chatConversationId ? "이 증명서의 그룹 채팅이 있습니다. 누르면 이어서 대화합니다." : "누르면 구성원 모두가 들어간 그룹 채팅을 만듭니다."}</small>
        <span class="pass-row"><button class="quiet-button" type="button" data-action="print-cert" data-id="${esc(cert.id)}">인쇄·PDF 저장</button><button class="quiet-button danger-text" type="button" data-action="delete-cert" data-id="${esc(cert.id)}">삭제</button><button class="save-button" type="button" data-action="cert-chat" data-id="${esc(cert.id)}">그룹 채팅 (${people.length + 1}명)</button></span></div>`,
      `<button class="quiet-button" type="button" data-action="close-cert">닫기</button>`);
    host.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function wizardMarkup(step, draft) {
    if (step === "method") return section("본인 카드 만들기 · 방법", `<div class="saved-list pass-flat">
      <button class="contact-card" type="button" data-action="wizard-method" data-method="manual"><span class="avatar avatar-sm pass-cert-icon">입</span><span><strong>직접 입력</strong><small>이름·생년월일·성별을 바로 입력합니다</small></span><b>→</b></button>
      <button class="contact-card" type="button" data-action="wizard-method" data-method="scan"><span class="avatar avatar-sm pass-cert-icon">촬</span><span><strong>신분증 촬영</strong><small>신분증을 찍으면 이 기기 안에서 글자를 읽어 채웁니다</small></span><b>→</b></button>
    </div>`, `<button class="quiet-button" type="button" data-action="wizard-cancel">닫기</button>`);
    if (step === "scan") return section("신분증 촬영", `
      <label class="field-label">신분증 종류</label><select class="settings-select pass-wide" data-input="id-type">${ID_TYPES.map(([key, label]) => `<option value="${key}" ${draft.type === key ? "selected" : ""}>${label}</option>`).join("")}</select>
      <div class="pass-camera"><video playsinline muted></video><canvas class="hidden"></canvas><span class="pass-camera-guide" aria-hidden="true"></span></div>
      <p class="settings-footnote" data-scan-status><span>i</span>신분증을 틀 안에 가득 맞추고 빛 반사 없이 찍어 주세요(여권은 사진면 아래 두 줄이 보이게). 사진과 주민번호 뒷자리는 이 기기에서만 쓰고 서버로 보내지 않습니다.</p>
      <div class="form-footer"><span class="pass-row"><button class="quiet-button" type="button" data-action="wizard-file">사진 선택</button><input type="file" accept="image/*" capture="environment" hidden data-input="id-photo" /></span><span class="pass-row"><button class="quiet-button" type="button" data-action="wizard-capture">촬영</button><button class="save-button" type="button" data-action="wizard-next">직접 입력</button></span></div>`,
      `<button class="quiet-button" type="button" data-action="wizard-cancel">닫기</button>`);
    const ocr = draft.ocr;
    const missing = ocr ? [["name", "이름"], ["birth", "생년월일"], ["gender", "성별"]].filter(([key]) => !ocr[key]).map(([, label]) => label) : [];
    return section(ocr ? "본인 카드 만들기 · 인식 결과 확인" : "본인 카드 만들기 · 정보 입력", `<form class="pass-form" data-form="self-id">
      ${draft.photo ? `<img class="pass-id-photo" src="${draft.photo}" alt="촬영한 신분증 (이 기기에서만 표시)" />` : ""}
      ${ocr ? `<p class="settings-footnote"><span>i</span>사진에서 읽은 값입니다. 신분증과 같은지 확인하고 틀린 곳은 고쳐 주세요.${missing.length ? ` 읽지 못한 항목: ${missing.join(", ")}` : ""}</p>` : ""}
      <label class="field-label" for="self-name">이름</label><input class="settings-input" id="self-name" name="name" maxlength="32" required value="${esc(ocr?.name ?? draft.name ?? currentUser.displayName ?? "")}" />
      <label class="field-label" for="self-birth">생년월일 6자리 (예: 900315)</label><input class="settings-input" id="self-birth" name="birth" inputmode="numeric" pattern="\\d{6}" maxlength="6" required value="${esc(ocr?.birth ?? "")}" />
      <label class="field-label">성별</label><select class="settings-select pass-wide" name="gender"><option value="male">남성</option><option value="female" ${ocr?.gender === "female" ? "selected" : ""}>여성</option></select>
      <div class="form-footer"><small>${ocr ? "확인한 값이 본인이 입력한 정보로 저장됩니다." : "본인이 입력한 정보로 표시됩니다."}</small><button class="save-button" type="submit">저장</button></div>
    </form>`, `<button class="quiet-button" type="button" data-action="wizard-cancel">닫기</button>`);
  }

  async function mountMyId(container) {
    myIdContainer = container;
    const draft = {};
    const wizard = () => container.querySelector(".pass-wizard");
    let recognition = null;
    const stopRecognition = () => { recognition?.cancel(); recognition = null; };
    const closeWizard = () => {
      stopRecognition();
      setCleanup(null);
      wizard().innerHTML = "";
      Object.keys(draft).forEach((key) => delete draft[key]);
    };
    const scanStatus = (message) => {
      const status = wizard().querySelector("[data-scan-status]");
      if (status) status.innerHTML = `<span>i</span>${esc(message)}`;
    };
    // 카메라가 없거나 https가 아니면 미리보기를 숨기고 '사진 선택'(휴대폰은 카메라 앱이 열림)으로 안내한다.
    async function openScanCamera() {
      const video = wizard().querySelector("video");
      // 권한을 묻는 사이 '사진 선택'으로 사진을 골랐으면 늦게 온 카메라 결과(성공·실패)는 버린다.
      const stale = () => !video.isConnected || Boolean(draft.photo);
      try {
        await startCamera(video, stale);
      } catch (error) {
        if (stale()) return;
        wizard().querySelector(".pass-camera")?.classList.add("hidden");
        scanStatus(`${error.message} '사진 선택'으로 신분증을 찍거나 사진을 고를 수 있습니다.`);
      }
    }
    // 찍은(고른) 사진을 화면에 고정하고 이 기기 안에서 글자를 읽는다. 사진은 이 화면의 메모리에만 둔다.
    function useScanPhoto(source, sx, sy, sw, sh) {
      const host = wizard();
      const canvas = host.querySelector("canvas");
      const scale = Math.min(1, 1600 / Math.max(sw, sh));
      canvas.width = Math.round(sw * scale);
      canvas.height = Math.round(sh * scale);
      canvas.getContext("2d").drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      draft.photo = canvas.toDataURL("image/jpeg", 0.85);
      draft.type = host.querySelector("[data-input=id-type]").value;
      delete draft.ocr;
      setCleanup(null);
      host.querySelector(".pass-camera").classList.remove("hidden");
      host.querySelector("video").classList.add("hidden");
      host.querySelector(".pass-camera-guide")?.remove();
      canvas.classList.remove("hidden");
      const capture = host.querySelector("[data-action=wizard-capture]");
      capture.textContent = "다시 찍기";
      capture.dataset.action = "wizard-retake";
      host.querySelector("[data-action=wizard-next]").textContent = "확인하기";
      stopRecognition();
      if (!window.GpassIdOcr) { scanStatus("글자 인식을 쓸 수 없습니다. '확인하기'에서 직접 입력해 주세요."); return; }
      scanStatus("글자 인식 준비 중… 처음 한 번은 인식 데이터를 받느라 오래 걸릴 수 있습니다.");
      const job = window.GpassIdOcr.recognize(canvas, draft.type, ({ stage, progress }) => {
        if (recognition === job && stage === "recognize") scanStatus(`글자 인식 중 ${Math.round(progress * 100)}%`);
      });
      recognition = job;
      setCleanup(stopRecognition); // 다른 화면으로 가면 인식 엔진도 종료
      job.promise.then((result) => {
        if (recognition !== job) return;
        recognition = null;
        draft.ocr = result;
        const found = [result.name && "이름", result.birth && "생년월일", result.gender && "성별"].filter(Boolean);
        scanStatus(found.length ? `${found.join("·")}을(를) 읽었습니다. '확인하기'를 눌러 값을 확인하세요.` : "글자를 읽지 못했습니다. 다시 찍거나 '확인하기'에서 직접 입력하세요.");
      }).catch((error) => {
        if (recognition !== job) return;
        recognition = null;
        scanStatus(error.message === "cancelled" ? "인식을 멈췄습니다." : "글자 인식에 실패했습니다. 다시 찍거나 '확인하기'에서 직접 입력하세요.");
      });
    }
    container.addEventListener("click", async (event) => {
      const target = event.target.closest("[data-action]");
      if (!target) return;
      try {
        const action = target.dataset.action;
        if (action === "self-id") {
          wizard().innerHTML = wizardMarkup("method", draft);
        } else if (action === "wizard-cancel") {
          closeWizard();
        } else if (action === "wizard-method") {
          draft.method = target.dataset.method;
          draft.type = draft.method === "scan" ? "idcard" : "other";
          wizard().innerHTML = wizardMarkup(draft.method === "scan" ? "scan" : "form", draft);
          if (draft.method === "scan") await openScanCamera();
        } else if (action === "wizard-file") {
          wizard().querySelector("[data-input=id-photo]").click();
        } else if (action === "wizard-capture") {
          const video = wizard().querySelector("video");
          if (!video.videoWidth) { showToast("카메라 화면이 준비되지 않았습니다. '사진 선택'으로 찍거나 고를 수 있습니다."); return; }
          // 안내 틀(가로 92%, 신분증 비율 1.586:1)만큼 잘라 인식한다.
          const width = Math.round(video.videoWidth * 0.92);
          const height = Math.min(video.videoHeight, Math.round(width / 1.586));
          useScanPhoto(video, (video.videoWidth - width) / 2, (video.videoHeight - height) / 2, width, height);
        } else if (action === "wizard-retake") {
          stopRecognition();
          draft.photo = null;
          delete draft.ocr;
          wizard().innerHTML = wizardMarkup("scan", draft);
          await openScanCamera();
        } else if (action === "wizard-next") {
          draft.type = wizard().querySelector("[data-input=id-type]").value;
          stopRecognition();
          setCleanup(null);
          wizard().innerHTML = wizardMarkup("form", draft);
        } else if (action === "delete-self-id") {
          await api("/self-id", { method: "DELETE" });
          await renderMyId();
        } else if (action === "issue") {
          const form = container.querySelector("[data-form=issue]");
          form.elements.kind.value = target.dataset.kind;
          form.classList.remove("hidden");
          form.querySelector("input[name=customTitle]").focus();
        } else if (action === "cert-image") {
          container.querySelector("[data-input=cert-image]").click();
        } else if (action === "open-cert") {
          showCertDetail(target.dataset.id);
        } else if (action === "close-cert") {
          openCertId = null;
          container.querySelector(".pass-cert-detail").innerHTML = "";
          container.querySelectorAll(".cert-wallet.is-open").forEach((button) => button.classList.remove("is-open"));
        } else if (action === "cert-chat") {
          target.disabled = true;
          const { conversation } = await api(`/certificates/${encodeURIComponent(target.dataset.id)}/chat`, { method: "POST" });
          openCertId = null;
          await refreshConversations();
          await selectChat(conversation.id);
          return;
        } else if (action === "cert-member-chat") {
          return await openChatWith(target.dataset.user);
        } else if (action === "print-cert") {
          window.GpassCertificates?.print(target.dataset.id);
        } else if (action === "delete-cert") {
          // 두 번 눌러 확인(브라우저 확인 창 대신)
          if (target.dataset.armed !== "true") {
            target.dataset.armed = "true";
            target.textContent = "한 번 더 누르면 삭제";
            setTimeout(() => { if (target.isConnected) { target.dataset.armed = "false"; target.textContent = "삭제"; } }, 4000);
            return;
          }
          if (openCertId === target.dataset.id) openCertId = null;
          await api(`/certificates/${encodeURIComponent(target.dataset.id)}`, { method: "DELETE" });
          await renderMyId();
        } else if (action === "qr") {
          openQrScanner(wizard());
        }
      } catch (error) {
        showToast(error.message);
      }
    });
    container.addEventListener("change", async (event) => {
      if (event.target.dataset.input === "id-photo") {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        try {
          const bitmap = await createImageBitmap(file);
          useScanPhoto(bitmap, 0, 0, bitmap.width, bitmap.height);
          bitmap.close();
        } catch {
          showToast("사진을 열지 못했습니다.");
        }
        return;
      }
      if (event.target.dataset.input !== "cert-image") return;
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      try {
        certDraft.image = await resizeImageToDataUrl(file, 720);
        const preview = container.querySelector("[data-form=issue] .pass-composer-preview");
        preview.querySelector("img").src = certDraft.image;
        preview.classList.remove("hidden");
      } catch (error) {
        showToast(error.message);
      }
    });
    container.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.target;
      const data = new FormData(form);
      try {
        if (form.dataset.form === "self-id") {
          await api("/self-id", { method: "PUT", body: { name: String(data.get("name")), birth: String(data.get("birth")), gender: data.get("gender"), type: draft.type ?? "other", method: draft.method ?? "manual" } });
          closeWizard();
          showToast("본인 카드를 저장했습니다.");
        } else if (form.dataset.form === "issue") {
          const cert = await api("/certificates", { method: "POST", body: { kind: data.get("kind"), customTitle: String(data.get("customTitle") ?? ""), ...(certDraft.image ? { customImage: certDraft.image } : {}) } });
          certDraft.image = null;
          showToast(`${cert.customTitle || cert.title}을 발급했습니다.`);
        }
        await renderMyId();
      } catch (error) {
        showToast(error.message);
      }
    });
    await load(container, renderMyId);
  }

  // QR scanner (Connect-pass lib/scanner.js shows the decoded text only).
  async function openQrScanner(host) {
    host.innerHTML = section("QR 코드 읽기", `<div class="pass-camera"><video playsinline muted></video></div><p class="settings-footnote" data-qr-result><span>i</span>QR 코드를 화면 가운데에 맞춰 주세요.</p>`,
      `<button class="quiet-button" type="button" data-action="wizard-cancel">닫기</button>`);
    if (typeof window.BarcodeDetector !== "function") {
      host.querySelector("[data-qr-result]").innerHTML = "<span>i</span>이 브라우저는 QR 코드 인식을 지원하지 않습니다. 크롬 또는 엣지 브라우저에서 열어 주세요.";
      return;
    }
    const video = host.querySelector("video");
    const stopCamera = await startCamera(video);
    if (!stopCamera) return; // 권한을 기다리는 사이 화면이 닫힘
    const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
    let active = true;
    setCleanup(() => { active = false; stopCamera(); });
    const tick = async () => {
      if (!active) return;
      try {
        const [code] = video.readyState >= 2 ? await detector.detect(video) : [];
        if (code?.rawValue) {
          setCleanup(null);
          host.querySelector("[data-qr-result]").innerHTML = `<span>✓</span>인식한 내용: <strong>${esc(code.rawValue)}</strong>`;
          return;
        }
      } catch { /* Keep scanning on transient decode errors. */ }
      setTimeout(tick, 250);
    };
    tick();
  }

  // =====================================================================
  // 포인트 · 신뢰 정원
  // =====================================================================
  async function mountPoints(container) {
    await load(container, async () => {
      const summary = await api("/points");
      const total = summary.granted.reduce((sum, entry) => sum + entry.points, 0);
      if (total > 0) showToast(`새 활동 포인트 +${total}점`);
      const stage = summary.stage;
      container.innerHTML = `
        ${section("신뢰 정원", `<div class="pass-stage"><span class="data-summary-icon pass-stage-icon">${STAGE_ICONS[stage.index] ?? STAGE_ICONS[0]}</span><div><strong>${esc(stage.name)}</strong><small>${stage.total}단계 중 ${stage.index + 1}단계</small></div></div>
          <div class="storage-meter"><div><span>${summary.earned}점</span><strong>${stage.max === null ? "최고 단계" : `다음 단계까지 ${stage.max - summary.earned}점`}</strong></div><i><b style="width:${Math.round(stage.progress * 100)}%"></b></i><small>레벨 ${summary.level.lv} ${esc(summary.level.name)} — ${esc(summary.level.desc)}${summary.nextLevel ? ` (레벨 ${summary.nextLevel.lv}까지 ${summary.nextLevel.threshold - summary.earned}점)` : ""}</small></div>`)}
        <div class="metric-grid pass-metrics"><article class="metric-card metric-primary"><span>잔액</span><strong>${summary.balance}</strong><small>사용 가능 포인트</small></article><article class="metric-card"><span>누적 적립</span><strong>${summary.earned}</strong><small>서버 활동 기록 기준</small></article><article class="metric-card"><span>사용</span><strong>${summary.spent}</strong><small>상점은 준비 중</small></article><article class="metric-card"><span>뱃지</span><strong>${summary.badges.filter((badge) => badge.earned).length} / ${summary.badges.length}</strong><small>획득한 뱃지</small></article></div>
        ${section("뱃지", `<div class="pass-badges">${summary.badges.map((badge) => `<div class="pass-badge${badge.earned ? " is-earned" : ""}${badge.gold ? " is-gold" : ""}"><span class="pass-badge-icon">${ICONS[badge.id] ?? ICONS["first-cert"]}</span><strong>${esc(badge.name)}</strong><small>${esc(badge.desc)}</small></div>`).join("")}</div>`)}
        ${section("적립 내역", summary.ledger.length ? `<div class="activity-list">${summary.ledger.map((entry) => `<article class="activity-event"><span class="event-marker"></span><div><strong>${esc(entry.label)}</strong><p>+${entry.points}점</p></div><time>${esc(fmtDateTime(entry.at))}</time></article>`).join("")}</div>` : empty("아직 적립 내역이 없습니다."))}
        ${section("포인트 받는 방법", `<div class="device-facts">${Object.values(summary.rules).map((rule) => `<div><dt>${esc(rule.label)}</dt><dd>+${rule.points}점</dd></div>`).join("")}</div><p class="settings-footnote"><span>i</span>포인트는 서버에 기록된 실제 활동(증명서 발급, 수락된 관계, 신고 등)에서 자동으로 계산되며 같은 활동은 한 번만 적립됩니다.</p>`)}`;
    });
  }

  // =====================================================================
  // 고객센터
  // =====================================================================
  const SUPPORT_CATEGORIES = { general: "일반 문의", bug: "오류 신고", account: "계정", report: "신고" };
  async function mountSupport(container) {
    const render = (tickets) => {
      container.innerHTML = `
        ${section("문의하기", `<form class="pass-form" data-form="support">
          <label class="field-label" for="support-category">유형</label><select class="settings-select pass-wide" id="support-category" name="category">${Object.entries(SUPPORT_CATEGORIES).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}</select>
          <label class="field-label" for="support-title">제목</label><input class="settings-input" id="support-title" name="title" maxlength="100" required />
          <label class="field-label" for="support-body">내용</label><textarea class="settings-input settings-textarea" id="support-body" name="body" maxlength="4000" required></textarea>
          <div class="form-footer"><small>${esc(currentUser.email)} 계정으로 접수됩니다. 파일 첨부와 답변 알림은 아직 지원하지 않습니다.</small><button class="save-button" type="submit">보내기</button></div>
        </form>`)}
        ${section("내 문의 내역", tickets.length ? `<div class="activity-list">${tickets.map((ticket) => `<article class="activity-event"><span class="event-marker"></span><div><strong>${esc(ticket.title)}</strong><p>${esc(SUPPORT_CATEGORIES[ticket.category] ?? ticket.category)} · ${ticket.status === "received" ? "접수됨" : esc(ticket.status)}</p></div><time>${esc(fmtDateTime(ticket.createdAt))}</time></article>`).join("")}</div>` : empty("문의 내역이 없습니다."), `<span class="count-chip">${tickets.length}</span>`)}`;
    };
    container.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(event.target);
      try {
        await api("/support", { method: "POST", body: { category: data.get("category"), title: String(data.get("title")), body: String(data.get("body")) } });
        showToast("문의를 접수했습니다.");
        render(await api("/support"));
      } catch (error) {
        showToast(error.message);
      }
    });
    await load(container, async () => render(await api("/support")));
  }

  // =====================================================================
  // 설정 › 보안
  // =====================================================================
  async function mountSecurity(container) {
    const me = await api("/users/me").catch(() => null);
    const masked = me?.phone ? me.phone.replace(/^(\+82)(\d{2})\d+(\d{4})$/u, "$1 $2-****-$3") : "등록 안 됨";
    container.innerHTML = `
      <div class="data-summary"><div class="data-summary-icon">⛨</div><div><strong>${esc(me?.email ?? currentUser.email)}</strong><small>휴대폰 ${esc(masked)} · 가입 ${me ? esc(fmtDate(me.createdAt)) : ""}</small></div><span class="local-chip">서버측</span></div>
      <form class="settings-form pass-form" data-form="pin">
        <label class="field-label" for="pin-new">간편번호 6자리</label><input class="settings-input" id="pin-new" name="pin" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" required autocomplete="off" />
        <label class="field-label" for="pin-confirm">한 번 더 입력</label><input class="settings-input" id="pin-confirm" name="confirm" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" required autocomplete="off" />
        <div class="form-footer"><small>이 브라우저에서만 쓰는 번호입니다. 5번 틀리면 10분 동안 잠깁니다. 111111·123456 같은 번호는 쓸 수 없습니다.</small><button class="save-button" type="submit">간편번호 저장</button></div>
      </form>
      <div class="settings-options">
        <button class="outline-action" type="button" data-action="logout-all">모든 기기에서 로그아웃 <span>→</span></button>
      </div>
      <button class="danger-action" type="button" data-action="delete-account">계정 삭제</button>`;
    container.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(event.target);
      if (data.get("pin") !== data.get("confirm")) { showToast("두 번 입력한 간편번호가 다릅니다."); return; }
      try {
        await api("/auth/pin/setup", { method: "POST", body: { deviceId: deviceId(), pin: String(data.get("pin")) } });
        event.target.reset();
        showToast("간편번호를 저장했습니다. 로그인 화면에서 간편번호로 로그인할 수 있습니다.");
      } catch (error) {
        showToast(error.message);
      }
    });
    container.addEventListener("click", async (event) => {
      const target = event.target.closest("[data-action]");
      if (!target) return;
      try {
        if (target.dataset.action === "logout-all") {
          await api("/auth/logout", { method: "POST", body: { all: true } });
          document.querySelector("#logout-button").click();
        } else if (target.dataset.action === "delete-account") {
          // Two-step confirmation without a blocking browser dialog.
          if (target.dataset.armed !== "true") {
            target.dataset.armed = "true";
            target.textContent = "한 번 더 누르면 계정을 삭제합니다";
            setTimeout(() => { target.dataset.armed = "false"; target.textContent = "계정 삭제"; }, 5000);
            return;
          }
          await api("/users/me", { method: "DELETE" });
          showToast("계정을 삭제했습니다.");
          document.querySelector("#logout-button").click();
        }
      } catch (error) {
        showToast(error.message);
      }
    });
  }

  // =====================================================================
  // 연락처 › 전화번호로 친구 찾기
  // =====================================================================
  // 휴대폰 연락처 자동 동기화(앱에서만): 사용자가 한 번 불러오면 켜지고, 화면을 열 때 6시간마다 다시 맞춘다.
  const AUTO_SYNC_KEY = "gpass_contacts_autosync";
  const AUTO_SYNC_INTERVAL = 6 * 60 * 60 * 1000;
  const readAutoSync = () => { try { return JSON.parse(localStorage.getItem(AUTO_SYNC_KEY) ?? "null"); } catch { return null; } };
  const writeAutoSync = (value) => { try { value ? localStorage.setItem(AUTO_SYNC_KEY, JSON.stringify(value)) : localStorage.removeItem(AUTO_SYNC_KEY); } catch {} };

  async function mountContactSync(container) {
    const device = window.GpassDeviceContacts;
    const provider = device?.provider() ?? null;
    const deviceMarkup = () => {
      if (!provider) return `<p class="settings-footnote"><span>i</span>이 기기에서는 휴대폰 연락처를 읽을 수 없어 아래에 직접 입력합니다. Gpass 앱과 Android 크롬에서는 휴대폰 연락처를 불러올 수 있습니다.</p>`;
      const auto = device.canAutoSync() && readAutoSync();
      return `<div class="form-footer"><small>${provider === "picker" ? "휴대폰 주소록에서 고른 연락처만 읽습니다." : auto ? `자동 동기화 켜짐 · 마지막 ${esc(fmtDateTime(auto.at))}` : "허용하면 휴대폰 연락처를 읽고, 이후 이 화면을 열 때 자동으로 맞춥니다."}</small>
        <span class="pass-row">${auto ? `<button class="quiet-button" type="button" data-action="auto-off">자동 동기화 끄기</button>` : ""}<button class="save-button" type="button" data-action="device-sync">${provider === "picker" ? "연락처 고르기" : "휴대폰 연락처 불러오기"}</button></span></div>`;
    };
    const render = (contacts) => {
      container.innerHTML = `<div class="contacts-grid pass-sync">
        <header class="section-heading"><h2>전화번호로 친구 찾기</h2><span class="count-chip">${contacts.filter((entry) => entry.registered).length} / ${contacts.length}</span></header>
        ${deviceMarkup()}
        <form class="pass-form" data-form="sync">
          <label class="field-label" for="sync-lines">한 줄에 한 명씩 "이름, 전화번호"</label>
          <textarea class="settings-input settings-textarea" id="sync-lines" name="lines" placeholder="홍길동, 010-1234-5678" required></textarea>
          <div class="form-footer"><small>번호는 가입자 확인에만 쓰고 해시로만 저장합니다. 휴대폰 연락처는 위 버튼을 눌러 허용했을 때만 읽습니다.</small><button class="save-button" type="submit">찾기</button></div>
        </form>
        ${contacts.map((entry) => `<div class="contact-card">${avatarMarkup(entry.displayName ?? entry.target?.name ?? "?", entry.target?.id ?? entry.id, { extraClass: "avatar-sm" })}<span><strong>${esc(entry.displayName ?? entry.target?.name ?? "이름 없음")}</strong><small>${entry.registered ? `Gpass 가입자 · ${esc(entry.target.name)}` : entry.invitedAt ? `미가입 · ${esc(fmtDate(entry.invitedAt))} 초대 기록` : "미가입"}</small></span>
          ${entry.registered ? `<button class="quiet-button" type="button" data-action="chat" data-user="${esc(entry.target.id)}">대화</button>` : `<button class="quiet-button" type="button" data-action="invite" data-hash="${esc(entry.hashedPhone)}">초대 기록</button>`}
          <button class="quiet-button danger-text" type="button" data-action="remove" data-id="${esc(entry.id)}">삭제</button></div>`).join("")}
        <p class="workspace-disclaimer">'초대 기록'은 초대한 시각만 남깁니다. 실제 문자나 카카오톡은 보내지 않습니다.</p>
      </div>`;
    };
    const refresh = async () => render(await api("/contacts"));
    // 서버 한도(한 번에 1000명)에 맞춰 나눠 보낸다.
    async function syncEntries(contacts) {
      let total = 0;
      let matched = 0;
      for (let start = 0; start < contacts.length; start += 1000) {
        const result = await api("/contacts/sync", { method: "POST", body: { contacts: contacts.slice(start, start + 1000) } });
        total += result.total;
        matched += result.matched;
      }
      return { total, matched };
    }
    async function syncDevice({ quiet = false } = {}) {
      const contacts = await device.read();
      if (!contacts.length) { if (!quiet) showToast("불러올 전화번호가 없습니다."); return; }
      const { total, matched } = await syncEntries(contacts);
      if (device.canAutoSync()) writeAutoSync({ at: new Date().toISOString() });
      if (!quiet || matched) showToast(`휴대폰 연락처 ${total}명 중 ${matched}명이 가입자입니다.`);
    }
    container.addEventListener("submit", async (event) => {
      event.preventDefault();
      const contacts = String(new FormData(event.target).get("lines")).split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).map((line) => {
        const [first, second] = line.split(",").map((part) => part.trim());
        return second ? { displayName: first, phone: second } : { phone: first };
      });
      try {
        const result = await api("/contacts/sync", { method: "POST", body: { contacts } });
        showToast(`${result.total}명 중 ${result.matched}명이 가입자입니다.`);
        await refresh();
      } catch (error) {
        showToast(error.message);
      }
    });
    container.addEventListener("click", async (event) => {
      const target = event.target.closest("[data-action]");
      if (!target) return;
      try {
        if (target.dataset.action === "chat") return await openChatWith(target.dataset.user);
        if (target.dataset.action === "device-sync") {
          target.disabled = true;
          await syncDevice().finally(() => { target.disabled = false; });
        }
        if (target.dataset.action === "auto-off") writeAutoSync(null);
        if (target.dataset.action === "invite") await api(`/contacts/${encodeURIComponent(target.dataset.hash)}/invite`, { method: "POST" });
        if (target.dataset.action === "remove") await api(`/contacts/${encodeURIComponent(target.dataset.id)}`, { method: "DELETE" });
        await refresh();
      } catch (error) {
        showToast(error.message);
      }
    });
    await load(container, refresh);
    // 앱에서 자동 동기화를 켰다면 화면을 열 때 조용히 다시 맞춘다(권한이 사라졌으면 자동 동기화를 끈다).
    const auto = device?.canAutoSync() ? readAutoSync() : null;
    if (auto && Date.now() - Date.parse(auto.at) > AUTO_SYNC_INTERVAL) {
      try {
        await syncDevice({ quiet: true });
        if (container.isConnected) await refresh();
      } catch {
        writeAutoSync(null);
      }
    }
  }

  // pass-relations.js 등 다른 화면 모듈이 같은 도구를 쓰도록 내보낸다.
  window.PassKit = { esc, section, empty, tabsMarkup, load, setCleanup, openChatWith, fmtDate, fmtDateTime, ICONS };

  window.PassViews = {
    feed: { title: "소식", subtitle: "인증된 관계의 소식을 모아 봅니다.", mount: mountFeed },
    myid: { title: "내 신분 카드 · 증명서", subtitle: "본인 카드와 수락된 관계로 발급한 증명서를 관리합니다.", mount: mountMyId },
    points: { title: "포인트 · 신뢰 정원", subtitle: "실제 활동 기록으로 쌓이는 포인트입니다.", mount: mountPoints },
    support: { title: "고객센터", subtitle: "문의를 남기고 접수 내역을 확인합니다.", mount: mountSupport },
    mountSecurity,
    mountContactSync,
    // relations 화면과 실시간 처리기는 js/pass/relations.js가 채운다.
  };
})();
