// 관계 네트워크 화면: 그래프 DB(Memgraph, 없으면 SQLite 대체 저장소)를 쓰는 관계 기능.
// 탭: 네트워크(관계 성운) · 가족(세대별 가계도) · 친구·관계 · 그룹(개수 제한 없음) · 관계 종류(직접 정의).
// js/pass/features.js가 내보낸 PassKit 도구와 js/messenger/app.js의 전역 함수(api, showToast, avatarMarkup …)를 쓴다.
(() => {
  const { esc, section, empty, tabsMarkup, load, setCleanup, openChatWith, fmtDate } = window.PassKit;

  const FAMILY_TIERS = [
    ["grandparents", "조부모", -2], ["parents", "부모", -1], ["parents-in-law", "배우자의 부모", -1], ["aunts-uncles", "삼촌·고모·이모", -1],
    ["spouse", "배우자", 0], ["siblings", "형제자매", 0], ["siblings-in-law", "형제자매의 배우자", 0], ["cousins", "사촌", 0],
    ["children", "자녀", 1], ["children-in-law", "자녀의 배우자", 1], ["nieces-nephews", "조카", 1], ["grandchildren", "손주", 2],
  ];
  const CLASS_ROLES = [["teacher", "선생님"], ["student", "학생"], ["parent", "학부모"]];
  const CATEGORIES = { family: "가족", friend: "친구·모임", class: "학급", work: "직장", other: "기타" };
  const PEOPLE_KINDS = ["friend", "class", "work", "other"];
  const STATUS_LABELS = { confirmed: "인증됨", pending: "수락 대기", rejected: "거절됨", revoked: "해제됨", invited: "초대 중", placeholder: "미가입", declined: "거절함" };
  const TABS = [["network", "네트워크"], ["family", "가족"], ["people", "친구·관계"], ["groups", "그룹"], ["types", "관계 종류"]];
  // 아바타 색(app.css의 avatar-c0~6 원 색과 같은 값).
  const PALETTE = ["#ff6a64", "#ffb963", "#7388ff", "#78d273", "#3ddbc6", "#4eb8f8", "#db85f0"];

  // 네트워크 깊이는 2단계(나 → 1단계 → 친구의 친구)로 고정한다(소유자 결정 2026-10-19).
  const NETWORK_DEPTH = 2;
  const state = { tab: "network", viaGroups: true, groupId: null, peopleKind: "friend" };
  let container = null;
  let nebula = null;

  const label = (relation, kind = relation.kind) => relation.meta?.rel
    ?? (kind === "family" ? FAMILY_TIERS.find(([key]) => key === relation.subtype)?.[1]
      : kind === "class" ? CLASS_ROLES.find(([key]) => key === relation.subtype)?.[1] : null)
    ?? CATEGORIES[kind] ?? "";
  const chip = (status) => `<span class="count-chip is-${esc(status)}">${esc(STATUS_LABELS[status] ?? status)}</span>`;
  const personRow = (person, note, actions = "") => `<div class="contact-card">${avatarMarkup(person.name, person.id, { extraClass: "avatar-sm" })}<span><strong>${esc(person.name)}</strong><small>${note}</small></span>${actions}</div>`;

  // ---------- 받은 요청: 관계 요청 + 그룹 초대 (모든 탭 맨 위) ----------
  async function requestsMarkup() {
    const [incoming, { groups }] = await Promise.all([api("/relations/incoming"), api("/groups")]);
    const invites = groups.filter((group) => group.myStatus === "invited");
    if (!incoming.length && !invites.length) return "";
    return section("받은 요청", `<div class="saved-list pass-flat">
      ${incoming.map((request) => personRow(request.from, `${esc(CATEGORIES[request.kind] ?? "")} · ${esc(label(request))} 관계를 요청했습니다`,
        `<button class="quiet-button" type="button" data-action="respond" data-relation="${esc(request.id)}" data-answer="confirm">수락</button><button class="quiet-button danger-text" type="button" data-action="respond" data-relation="${esc(request.id)}" data-answer="reject">거절</button>`)).join("")}
      ${invites.map((group) => `<div class="contact-card"><span class="avatar avatar-sm pass-cert-icon" aria-hidden="true">${esc([...group.name][0] ?? "그")}</span><span><strong>${esc(group.name)}</strong><small>${esc(group.kind)} 그룹 초대</small></span><button class="quiet-button" type="button" data-action="group-invite" data-group="${esc(group.id)}" data-answer="accept">참여</button><button class="quiet-button danger-text" type="button" data-action="group-invite" data-group="${esc(group.id)}" data-answer="decline">거절</button></div>`).join("")}
    </div>`, `<span class="count-chip">${incoming.length + invites.length}</span>`);
  }

  // =====================================================================
  // 네트워크 뷰: 관계 성운(relation-nebula.js, d3)
  // =====================================================================
  async function renderNetworkTab(body) {
    const query = new URLSearchParams({ depth: String(NETWORK_DEPTH), groups: state.viaGroups ? "1" : "0", certs: "0", pending: "1" });
    const data = await api(`/graph/network?${query}`);
    // 데이터를 받는 사이 다른 화면으로 넘어갔으면 그리지 않는다(떨어진 상자에 그림·관찰자를 남기지 않게).
    if (!body.isConnected) return;
    const persons = data.nodes.filter((node) => node.type === "person" && !node.isMe).length;
    body.innerHTML = section("관계 네트워크", `
      <div class="pass-network"></div>
      <p class="settings-footnote"><span>i</span>상대가 수락한 관계(실선)와 내가 보냈거나 받은 수락 대기 관계(점선), 내가 속한 그룹을 그립니다. 나에게서 2단계(친구의 친구)까지만 그리며, 2단계 사람은 이메일 없이 이름만 보입니다.</p>`,
      `<span class="count-chip">${data.engine === "memgraph" ? "그래프 엔진: Memgraph" : "그래프 엔진: 기본 저장소(대체)"} · 사람 ${persons}명</span>`);
    const host = body.querySelector(".pass-network");
    if (!window.GpassNebula || !window.d3) {
      host.innerHTML = empty("네트워크 그림 도구를 불러오지 못했습니다. 루트에서 npm start(빌드 포함)로 실행했는지 확인하세요.");
      return;
    }
    nebula = window.GpassNebula.mount(host, data, currentUser.id, {
      viaGroups: state.viaGroups, truncated: data.truncated,
      onControl: (name, value) => {
        if (name === "groups") state.viaGroups = value;
        refresh();
      },
    });
    const instance = nebula;
    setCleanup(() => instance.destroy());
  }

  // =====================================================================
  // 가족: 세대별 가계도 + 구성원 + 요청 + 미가입자
  // =====================================================================
  function familyTreeSvg(people) {
    const width = Math.max(300, Math.min(880, (container?.clientWidth ?? 744) - 64));
    const rows = [-2, -1, 0, 1, 2].map((generation) => people.filter((person) => person.generation === generation)).filter((row) => row.length);
    const height = rows.length * 110 + 40;
    const placed = rows.flatMap((row, rowIndex) => row.map((person, index) => [person, ((index + 1) * width) / (row.length + 1), 50 + rowIndex * 110]));
    const me = placed.find(([person]) => person.self);
    const node = (person, x, y) => `<g class="pass-node is-${person.self ? "self" : person.placeholder ? "placeholder" : person.status}" transform="translate(${x} ${y})"><circle r="21" class="avatar-c${avatarColor(person.id)}"></circle><text class="pass-node-initials" dy="5">${esc(avatarInitials(person.name))}</text><text class="pass-node-name" dy="40">${esc(person.name)}</text><text class="pass-node-note" dy="57">${esc(person.self ? "나" : person.note)}${person.status === "confirmed" && !person.self ? " ✓" : ""}</text></g>`;
    return `<svg class="pass-graph" viewBox="0 0 ${width} ${height}" role="img" aria-label="세대별 가계도">${placed.filter(([person]) => !person.self).map(([person, x, y]) => `<line class="pass-edge is-${person.placeholder ? "placeholder" : person.status}" x1="${me[1]}" y1="${me[2]}" x2="${x}" y2="${y}"></line>`).join("")}${placed.map(([person, x, y]) => node(person, x, y)).join("")}</svg>`;
  }

  async function renderFamilyTab(body) {
    const [relations, graphDoc, types, eligibility] = await Promise.all([
      api("/relations/me?kind=family"), api("/graphs/family"), api("/relation-types"), api("/certificates/eligibility"),
    ]);
    const familyTypes = types.filter((type) => type.category === "family");
    const placeholders = Array.isArray(graphDoc.data?.placeholders) ? graphDoc.data.placeholders : [];
    state.placeholders = placeholders;
    state.familyDoc = graphDoc.data ?? {}; // 앱이 저장한 가계도 노드(tree)를 지우지 않도록 함께 돌려보낸다
    const active = relations.filter((relation) => !["revoked", "rejected"].includes(relation.status));
    const generationOf = (subtype, meta) => FAMILY_TIERS.find(([key]) => key === subtype)?.[2] ?? (Number.isInteger(meta?.generation) ? meta.generation : 0);
    const people = [
      { id: currentUser.id, name: currentUser.displayName, self: true, status: "confirmed", generation: 0 },
      ...active.map((relation) => ({ id: relation.to.id, name: relation.to.name, status: relation.status, note: label(relation, "family"), generation: generationOf(relation.subtype, relation.meta) })),
      ...placeholders.map((person) => ({ ...person, placeholder: true, status: "placeholder", note: FAMILY_TIERS.find(([key]) => key === person.subtype)?.[1] ?? "가족", generation: generationOf(person.subtype) })),
    ];
    const rule = eligibility.family;
    body.innerHTML = `
      ${section("가계도", familyTreeSvg(people) + `<p class="settings-footnote"><span>i</span>✓ 표시는 상대가 수락한 가족입니다. 점선은 수락 대기 중이거나 가입하지 않은 사람입니다. 사람별 촌수는 네트워크 탭에서 볼 수 있습니다.</p>`,
        `<span class="count-chip">인증 ${active.filter((relation) => relation.status === "confirmed").length}명</span>`)}
      ${section("가족 구성원", active.length || placeholders.length ? `<div class="saved-list pass-flat">
          ${active.map((relation) => personRow(relation.to, esc(label(relation, "family")), `${chip(relation.status)}${relation.status === "confirmed" ? `<button class="quiet-button" type="button" data-action="chat" data-user="${esc(relation.to.id)}">대화</button>` : ""}<button class="quiet-button danger-text" type="button" data-action="revoke" data-relation="${esc(relation.id)}">${relation.status === "pending" ? "취소" : "해제"}</button>`)).join("")}
          ${placeholders.map((person) => personRow(person, esc(FAMILY_TIERS.find(([key]) => key === person.subtype)?.[1] ?? "가족"), `${chip("placeholder")}<button class="quiet-button danger-text" type="button" data-action="remove-placeholder" data-id="${esc(person.id)}">빼기</button>`)).join("")}
        </div>` : empty("아직 가족 구성원이 없습니다."),
        `<button class="quiet-button" type="button" data-action="go-cert">${esc(rule.eligible ? "가족증 발급 가능 →" : `가족증까지 ${rule.minimum - rule.confirmed}명`)}</button>`)}
      ${requestForm("family", familyTypes)}
      ${section("아직 가입하지 않은 가족 추가", `<form class="pass-form" data-form="placeholder">
        <label class="field-label" for="placeholder-name">이름</label><input class="settings-input" id="placeholder-name" name="name" maxlength="32" required />
        <label class="field-label">관계</label><select class="settings-select pass-wide" name="subtype">${FAMILY_TIERS.map(([key, name]) => `<option value="${key}">${esc(name)}</option>`).join("")}</select>
        <div class="form-footer"><small>가계도에만 표시되고 인증·증명서·네트워크에는 포함되지 않습니다.</small><button class="save-button" type="submit">추가</button></div>
      </form>`)}`;
  }

  // 관계 요청 양식. 기본 세부 종류와 내가 만든 관계 종류를 함께 고른다.
  function requestForm(kind, types, { kindSelect = false } = {}) {
    const builtIn = kind === "family" ? FAMILY_TIERS : kind === "class" ? CLASS_ROLES : [];
    return section(kind === "family" ? "가입한 가족에게 관계 요청" : "가입한 사람에게 관계 요청", `<form class="pass-form" data-form="request" data-kind="${kind}">
      <label class="field-label" for="relation-search">이름 또는 이메일로 찾기</label>
      <input class="settings-input" id="relation-search" name="query" minlength="2" maxlength="80" placeholder="2글자 이상 입력" autocomplete="off" />
      <div class="pass-search-results"></div>
      <input type="hidden" name="toUserId" />
      ${kindSelect ? `<label class="field-label">분류</label><select class="settings-select pass-wide" data-input="people-kind">${PEOPLE_KINDS.map((key) => `<option value="${key}" ${key === kind ? "selected" : ""}>${CATEGORIES[key]}</option>`).join("")}</select>` : ""}
      <label class="field-label">관계</label>
      <select class="settings-select pass-wide" name="subtype">
        ${builtIn.length ? "" : `<option value="">${esc(CATEGORIES[kind])} (기본)</option>`}
        ${builtIn.map(([key, name]) => `<option value="${key}">${esc(name)}</option>`).join("")}
        ${types.filter((type) => type.category === kind).map((type) => `<option value="${esc(type.subtype)}">${esc(type.name)}${type.reverseName ? ` ↔ ${esc(type.reverseName)}` : ""}${type.degree === null ? "" : ` · ${type.degree}촌`}</option>`).join("")}
      </select>
      ${kind === "family" ? `<label class="field-label" for="relation-rel">부르는 호칭 (선택)</label><input class="settings-input" id="relation-rel" name="rel" maxlength="16" placeholder="예: 아버지, 큰형" />` : ""}
      ${kind === "class" ? `<label class="field-label" for="relation-no">출석번호 (선택)</label><input class="settings-input" id="relation-no" name="attendanceNo" inputmode="numeric" maxlength="3" />` : ""}
      <div class="form-footer"><small>상대가 수락해야 인증된 관계가 됩니다. 원하는 관계가 없으면 '관계 종류' 탭에서 만드세요.</small><button class="save-button" type="submit">요청 보내기</button></div>
    </form>`);
  }

  // =====================================================================
  // 친구·관계 (친구·모임, 학급, 직장, 기타)
  // =====================================================================
  async function renderPeopleTab(body) {
    const [relations, types, suggestions] = await Promise.all([api("/relations/me"), api("/relation-types"), api("/relations/friends-of-friends")]);
    const active = relations.filter((relation) => relation.kind !== "family" && !["revoked", "rejected"].includes(relation.status));
    body.innerHTML = `
      ${section("친구·관계", active.length ? `<div class="saved-list pass-flat">${active.map((relation) => personRow(relation.to,
        `${esc(CATEGORIES[relation.kind])} · ${esc(label(relation))}${relation.meta?.attendanceNo ? ` · ${esc(relation.meta.attendanceNo)}번` : ""}`,
        `${chip(relation.status)}${relation.status === "confirmed" ? `<button class="quiet-button" type="button" data-action="chat" data-user="${esc(relation.to.id)}">대화</button>` : ""}<button class="quiet-button danger-text" type="button" data-action="revoke" data-relation="${esc(relation.id)}">${relation.status === "pending" ? "취소" : "해제"}</button>`)).join("")}</div>`
        : empty("아직 친구·학급·직장 관계가 없습니다."), `<span class="count-chip">${active.length}</span>`)}
      ${requestForm(state.peopleKind, types, { kindSelect: true })}
      ${section("친구의 친구", suggestions.length ? `<div class="saved-list pass-flat">${suggestions.map((entry) => personRow(entry.user, `함께 아는 친구 ${entry.viaUserIds.length}명`, `<button class="quiet-button" type="button" data-action="request-fof" data-user="${esc(entry.user.id)}">요청</button>`)).join("")}</div>`
        : empty("인증된 친구가 늘면 추천이 표시됩니다."))}`;
  }

  // =====================================================================
  // 그룹 (개수 제한 없음)
  // =====================================================================
  async function renderGroupsTab(body) {
    const { groups, kindSuggestions } = await api("/groups");
    const joined = groups.filter((group) => group.myStatus === "confirmed" || group.isOwner);
    if (state.groupId && !joined.some((group) => group.id === state.groupId)) state.groupId = null;
    const detail = state.groupId ? await api(`/groups/${encodeURIComponent(state.groupId)}`) : null;
    body.innerHTML = `
      ${section("내 그룹", joined.length ? `<div class="saved-list pass-flat">${joined.map((group) => `<button class="contact-card${group.id === state.groupId ? " is-selected" : ""}" type="button" data-action="select-group" data-group="${esc(group.id)}"><span class="avatar avatar-sm pass-cert-icon" aria-hidden="true">${esc([...group.name][0] ?? "그")}</span><span><strong>${esc(group.name)}</strong><small>${esc(group.kind)} · 구성원 ${group.counts.confirmed}명${group.counts.invited ? ` · 초대 중 ${group.counts.invited}명` : ""}${group.counts.placeholders ? ` · 미가입 ${group.counts.placeholders}명` : ""}</small></span><b>${group.isOwner ? "만든 그룹" : "참여 중"}</b></button>`).join("")}</div>`
        : empty("아직 그룹이 없습니다. 아래에서 만들어 보세요."), `<span class="count-chip">${joined.length}개</span>`)}
      ${detail ? groupDetailMarkup(detail) : ""}
      ${section("새 그룹 만들기", `<form class="pass-form" data-form="create-group">
        <label class="field-label" for="group-name">그룹 이름</label><input class="settings-input" id="group-name" name="name" maxlength="40" required placeholder="예: 주말 등산회" />
        <label class="field-label" for="group-kind">종류 (자유 입력)</label><input class="settings-input" id="group-kind" name="kind" maxlength="20" list="group-kind-list" placeholder="예: 동호회" />
        <datalist id="group-kind-list">${kindSuggestions.map((kind) => `<option value="${esc(kind)}"></option>`).join("")}</datalist>
        <label class="field-label" for="group-description">설명 (선택)</label><input class="settings-input" id="group-description" name="description" maxlength="200" />
        <div class="form-footer"><small>그룹은 개수 제한 없이 만들 수 있습니다. 초대받은 사람이 참여해야 구성원이 됩니다.</small><button class="save-button" type="submit">만들기</button></div>
      </form>`)}`;
  }

  function groupDetailMarkup(group) {
    const canInvite = group.isOwner || group.myStatus === "confirmed";
    const me = group.members.find((member) => member.user?.id === currentUser.id);
    return section(esc(group.name), `
      <p class="settings-footnote pass-group-meta">${esc(group.kind)}${group.description ? ` · ${esc(group.description)}` : ""} · ${esc(fmtDate(group.createdAt))} 만듦</p>
      <div class="saved-list pass-flat">${group.members.map((member) => personRow(member.user ?? { id: member.id, name: member.name },
        `${esc(member.role ?? (member.user ? "구성원" : "미가입자"))}`,
        `${chip(member.status)}${group.isOwner && member.user?.id !== currentUser.id ? `<button class="quiet-button danger-text" type="button" data-action="remove-member" data-member="${esc(member.id)}">빼기</button>` : ""}`)).join("")}</div>
      ${canInvite ? `<form class="pass-form" data-form="invite">
        <label class="field-label" for="invite-search">가입자 초대 (이름 또는 이메일)</label>
        <input class="settings-input" id="invite-search" name="query" minlength="2" maxlength="80" autocomplete="off" />
        <div class="pass-search-results"></div><input type="hidden" name="toUserId" />
        <label class="field-label" for="invite-role">역할 (선택)</label><input class="settings-input" id="invite-role" name="role" maxlength="20" placeholder="예: 총무" />
        <div class="form-footer"><small>미가입자는 이름만 올릴 수 있습니다(인증 아님).</small><span class="pass-row"><button class="quiet-button" type="button" data-action="add-placeholder">이름만 추가</button><button class="save-button" type="submit">초대</button></span></div>
      </form>` : ""}
      <div class="form-footer">${group.isOwner ? `<button class="quiet-button danger-text" type="button" data-action="delete-group">그룹 삭제</button>` : me ? `<button class="quiet-button danger-text" type="button" data-action="leave-group" data-member="${esc(me.id)}">그룹 나가기</button>` : "<span></span>"}<span></span></div>`,
      `<button class="quiet-button" type="button" data-action="close-group">닫기</button>`);
  }

  // =====================================================================
  // 관계 종류 (직접 정의)
  // =====================================================================
  async function renderTypesTab(body) {
    const types = await api("/relation-types");
    body.innerHTML = `
      ${section("내가 만든 관계 종류", types.length ? `<div class="saved-list pass-flat">${types.map((type) => `<div class="contact-card"><span><strong>${esc(type.name)}${type.reverseName ? ` ↔ ${esc(type.reverseName)}` : ""}</strong><small>${esc(CATEGORIES[type.category])}${type.degree === null ? "" : ` · ${type.degree}촌`}</small></span><button class="quiet-button danger-text" type="button" data-action="delete-type" data-type="${esc(type.id)}">삭제</button></div>`).join("")}</div>`
        : empty("아직 만든 관계 종류가 없습니다."), `<span class="count-chip">${types.length}</span>`)}
      ${section("새 관계 종류", `<form class="pass-form" data-form="create-type">
        <label class="field-label">분류</label><select class="settings-select pass-wide" name="category">${Object.entries(CATEGORIES).map(([key, name]) => `<option value="${key}">${name}</option>`).join("")}</select>
        <label class="field-label" for="type-name">상대가 나에게 어떤 사람인가요?</label><input class="settings-input" id="type-name" name="name" maxlength="20" required placeholder="예: 부사수, 멘티, 대부" />
        <label class="field-label" for="type-reverse">상대 쪽에서 본 나 (선택)</label><input class="settings-input" id="type-reverse" name="reverseName" maxlength="20" placeholder="예: 사수, 멘토" />
        <label class="field-label" for="type-degree">촌수 (가족 분류만, 선택)</label><input class="settings-input" id="type-degree" name="degree" inputmode="numeric" maxlength="2" placeholder="예: 5" />
        <div class="form-footer"><small>요청을 수락한 상대에게는 반대쪽 이름으로 보입니다. 촌수는 네트워크의 촌수 계산에 쓰입니다.</small><button class="save-button" type="submit">만들기</button></div>
      </form>`)}`;
  }

  // =====================================================================
  // 화면 조립과 이벤트
  // =====================================================================
  const RENDERERS = { network: renderNetworkTab, family: renderFamilyTab, people: renderPeopleTab, groups: renderGroupsTab, types: renderTypesTab };

  async function render() {
    setCleanup(null);
    nebula = null;
    const requests = await requestsMarkup();
    container.innerHTML = `${tabsMarkup(TABS, state.tab)}${requests}<div class="pass-tab-body"></div>`;
    await RENDERERS[state.tab](container.querySelector(".pass-tab-body"));
  }
  const refresh = () => load(container, render);

  async function searchUsers(input) {
    const form = input.form;
    form.elements.toUserId.value = "";
    const box = form.querySelector(".pass-search-results");
    const term = input.value.trim();
    if (term.length < 2) { box.innerHTML = ""; return; }
    const { users } = await api(`/users?q=${encodeURIComponent(term)}`);
    box.innerHTML = users.length
      ? users.map((user) => `<button class="contact-card" type="button" data-action="pick-user" data-user="${esc(user.id)}" data-name="${esc(user.name)}">${avatarMarkup(user.name, user.id, { extraClass: "avatar-sm" })}<span><strong>${esc(user.name)}</strong><small>${esc(user.email)}</small></span></button>`).join("")
      : empty("일치하는 가입자가 없습니다.");
  }

  async function onClick(event) {
    const target = event.target.closest("[data-action], [data-tab]");
    if (!target || !container.contains(target)) return;
    const { action } = target.dataset;
    try {
      if (target.dataset.tab) { state.tab = target.dataset.tab; return refresh(); }
      if (action === "pick-user") {
        const form = target.closest("form");
        form.elements.toUserId.value = target.dataset.user;
        form.elements.query.value = target.dataset.name;
        form.querySelector(".pass-search-results").innerHTML = "";
        return;
      }
      if (action === "chat") return openChatWith(target.dataset.user);
      if (action === "go-cert") return setActiveView("myid");
      if (action === "show-path" || action === "kinship") {
        const note = target.closest(".nb-profile")?.querySelector(".pass-path-note");
        if (!note || !nebula) return;
        if (action === "show-path") {
          const path = await api(`/graph/path?to=${encodeURIComponent(target.dataset.user)}`);
          if (!path) { note.textContent = "연결 경로가 없습니다."; note.classList.remove("hidden"); return; }
          const shown = nebula.highlightPath([currentUser.id, ...path.map((step) => step.to)]);
          note.innerHTML = `<span>i</span>${esc(["나", ...path.map((step) => `${step.toUser?.name ?? "?"}(${step.label})`)].join(" → "))} · ${path.length}단계${shown ? "" : " · 일부는 지금 깊이 밖이라 그림에 없습니다"}`;
        } else {
          const result = await api(`/graph/kinship?to=${encodeURIComponent(target.dataset.user)}`);
          if (result.degree === null) { note.textContent = "가족 관계로 이어져 있지 않아 촌수를 셀 수 없습니다."; note.classList.remove("hidden"); return; }
          nebula.highlightPath([currentUser.id, ...result.path.map((step) => step.to)]);
          note.innerHTML = `<span>i</span>${result.degree === 0 ? "무촌(배우자)" : `${result.degree}촌`} · ${esc(["나", ...result.path.map((step) => `${step.toUser?.name ?? "?"}(${step.label})`)].join(" → "))}`;
        }
        note.classList.remove("hidden");
        return;
      }
      if (action === "open-group") { state.tab = "groups"; state.groupId = target.dataset.group; return refresh(); }
      if (action === "select-group") { state.groupId = target.dataset.group; return refresh(); }
      if (action === "close-group") { state.groupId = null; return refresh(); }
      if (action === "respond") {
        await api(`/relations/${encodeURIComponent(target.dataset.relation)}/respond`, { method: "PATCH", body: { action: target.dataset.answer } });
        showToast(target.dataset.answer === "confirm" ? "관계를 수락했습니다." : "요청을 거절했습니다.");
      } else if (action === "group-invite") {
        const detail = await api(`/groups/${encodeURIComponent(target.dataset.group)}`);
        const mine = detail.members.find((member) => member.user?.id === currentUser.id);
        await api(`/groups/${encodeURIComponent(target.dataset.group)}/members/${encodeURIComponent(mine.id)}/respond`, { method: "PATCH", body: { action: target.dataset.answer } });
        showToast(target.dataset.answer === "accept" ? "그룹에 참여했습니다." : "초대를 거절했습니다.");
      } else if (action === "revoke") {
        await api(`/relations/${encodeURIComponent(target.dataset.relation)}/revoke`, { method: "PATCH" });
        showToast("관계를 해제했습니다.");
      } else if (action === "remove-placeholder") {
        await api("/graphs/family", { method: "PUT", body: { data: { ...state.familyDoc, placeholders: state.placeholders.filter((person) => person.id !== target.dataset.id) } } });
      } else if (action === "request-fof") {
        await api("/relations", { method: "POST", body: { toUserId: target.dataset.user, kind: "friend", subtype: "1" } });
        showToast("친구 관계를 요청했습니다.");
      } else if (action === "remove-member" || action === "leave-group") {
        await api(`/groups/${encodeURIComponent(state.groupId)}/members/${encodeURIComponent(target.dataset.member)}`, { method: "DELETE" });
        if (action === "leave-group") state.groupId = null;
        showToast(action === "leave-group" ? "그룹에서 나왔습니다." : "구성원을 뺐습니다.");
      } else if (action === "delete-group") {
        if (target.dataset.armed !== "true") {
          target.dataset.armed = "true";
          target.textContent = "한 번 더 누르면 그룹을 지웁니다";
          return;
        }
        await api(`/groups/${encodeURIComponent(state.groupId)}`, { method: "DELETE" });
        state.groupId = null;
        showToast("그룹을 지웠습니다.");
      } else if (action === "add-placeholder") {
        const form = target.closest("form");
        const name = form.elements.query.value.trim();
        if (!name) { showToast("이름을 입력하세요."); return; }
        await api(`/groups/${encodeURIComponent(state.groupId)}/members`, { method: "POST", body: { name, role: form.elements.role.value.trim() || undefined } });
        showToast("미가입자를 이름으로 올렸습니다.");
      } else if (action === "delete-type") {
        await api(`/relation-types/${encodeURIComponent(target.dataset.type)}`, { method: "DELETE" });
        showToast("관계 종류를 지웠습니다.");
      } else {
        return;
      }
      await refresh();
    } catch (error) {
      showToast(error.message);
    }
  }

  let searchTimer;
  function onInput(event) {
    if (event.target.name !== "query") return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => searchUsers(event.target).catch((error) => showToast(error.message)), 250);
  }

  async function onChange(event) {
    const input = event.target;
    if (input.dataset.input === "people-kind") { state.peopleKind = input.value; return refresh(); }
  }

  async function onSubmit(event) {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    const value = (name) => String(data.get(name) ?? "").trim();
    try {
      if (form.dataset.form === "request") {
        const kind = form.dataset.kind;
        if (!value("toUserId")) { showToast("검색 결과에서 사람을 선택해 주세요."); return; }
        const subtype = value("subtype") || (kind === "friend" ? "1" : undefined);
        const meta = {};
        if (value("rel")) meta.rel = value("rel");
        if (value("attendanceNo")) meta.attendanceNo = Number.parseInt(value("attendanceNo"), 10) || null;
        await api("/relations", { method: "POST", body: { toUserId: value("toUserId"), kind, ...(subtype ? { subtype } : {}), ...(Object.keys(meta).length ? { meta } : {}) } });
        showToast("관계를 요청했습니다. 상대가 수락하면 인증됩니다.");
      } else if (form.dataset.form === "placeholder") {
        const placeholders = [...state.placeholders, { id: `p-${crypto.randomUUID()}`, name: value("name"), subtype: value("subtype") }];
        if (placeholders.length > 500) { showToast("미가입 가족은 500명까지 추가할 수 있습니다."); return; }
        await api("/graphs/family", { method: "PUT", body: { data: { ...state.familyDoc, placeholders } } });
      } else if (form.dataset.form === "create-group") {
        const group = await api("/groups", { method: "POST", body: { name: value("name"), kind: value("kind") || "기타", description: value("description") } });
        state.groupId = group.id;
        showToast("그룹을 만들었습니다.");
      } else if (form.dataset.form === "invite") {
        if (!value("toUserId")) { showToast("검색 결과에서 사람을 선택하거나 '이름만 추가'를 누르세요."); return; }
        await api(`/groups/${encodeURIComponent(state.groupId)}/members`, { method: "POST", body: { userId: value("toUserId"), role: value("role") || undefined } });
        showToast("초대를 보냈습니다. 상대가 참여하면 구성원이 됩니다.");
      } else if (form.dataset.form === "create-type") {
        const degree = value("degree");
        await api("/relation-types", { method: "POST", body: { category: value("category"), name: value("name"), reverseName: value("reverseName") || null, ...(degree ? { degree: Number.parseInt(degree, 10) } : {}) } });
        showToast("관계 종류를 만들었습니다. 관계 요청 양식에서 고를 수 있습니다.");
      } else {
        return;
      }
      await refresh();
    } catch (error) {
      showToast(error.message);
    }
  }

  window.PassViews.relations = {
    title: "관계 네트워크",
    subtitle: "가족·친구·학급·직장·그룹을 그래프로 연결하고, 촌수와 연결 경로를 확인합니다.",
    async mount(element) {
      container = element;
      element.addEventListener("click", onClick);
      element.addEventListener("input", onInput);
      element.addEventListener("change", onChange);
      element.addEventListener("submit", onSubmit);
      await refresh();
    },
  };
  // 실시간 이벤트: 관계·그룹이 바뀌면 열려 있는 화면을 새로 그린다.
  const reloadIfOpen = () => { if (activeView === "relations" && container?.isConnected) refresh(); };
  window.PassViews.onRelationUpdated = (relation) => {
    if (relation.toUserId === currentUser?.id && relation.status === "pending") showToast("새 관계 요청이 도착했습니다.");
    reloadIfOpen();
  };
  window.PassViews.onGroupUpdated = (payload) => {
    if (payload.invited) showToast("새 그룹 초대가 도착했습니다.");
    reloadIfOpen();
  };
})();
