// 관계 성운: 관계 › 네트워크 탭의 그림. 소유자가 준 디자인(관계그래프UI.html)을 역설계해 실제 데이터에 연결했다.
// 구조: 큰 원(나의 관계망) ⊃ 분류별 원(가족·학급·직장·친구·모임·기타) ⊃ 소속 그룹 원(내가 속한 실제 그룹)
//       실선 = 서로 수락한 관계, 점선 = 내가 보냈거나 받은 수락 대기 관계(/graph/network?pending=1).
// 원본과 다른 점(사실만 표시): 나이·주소·소개·접속 중 표시는 없는 데이터라 그리지 않고,
//       가짜 자동 응답 채팅 대신 실제 Gpass 대화(data-action="chat")로 넘긴다.
// 화면 버튼(data-action)은 js/pass/relations.js의 위임 처리기가 받는다.
(function (root) {
  "use strict";

  // ---------- 온톨로지: 분류 ----------
  const CATS = {
    family: { label: "가족", color: "#e26d85" },
    class: { label: "학급·학교", color: "#4c7fe8" },
    work: { label: "직장", color: "#2ba57a" },
    friend: { label: "친구·모임", color: "#e89a2e" },
    other: { label: "기타", color: "#8b7fd1" },
  };
  const CAT_KEYS = Object.keys(CATS);
  // 그룹 종류(자유 입력) → 분류. 추천 종류: 가족·학교·학급·회사·동호회·팬클럽·기타
  function groupCategory(kind) {
    const text = String(kind ?? "");
    if (/가족|친척|집안|문중/u.test(text)) return "family";
    // 직장을 먼저 본다: "회사 동기"의 '동기'가 학교로 잡히지 않게
    if (/회사|직장|팀|부서|동료|사무|프로젝트/u.test(text)) return "work";
    if (/학교|학급|학과|반$|동창|동기|기수|대학|고교|중학|초등|유치원|학원/u.test(text)) return "class";
    if (/동호회|모임|클럽|팬|크루|동아리|친구|스터디|교회|성당|절/u.test(text)) return "friend";
    return "other";
  }

  // ---------- 데이터 모델 (순수 함수, 테스트 대상) ----------
  // /graph/network 응답 → { people, links, groups, me }. 사람 번호는 배열 위치.
  function buildModel(data, meId) {
    const people = [];
    const index = new Map();
    for (const node of data?.nodes ?? []) {
      if (node.type !== "person" || index.has(node.id)) continue;
      index.set(node.id, people.length);
      people.push({
        id: node.id, idx: people.length, name: node.name ?? node.label ?? "사용자", email: node.email ?? null,
        hop: node.isMe || node.id === meId ? 0 : Number.isFinite(node.hop) ? node.hop : null,
        isMe: Boolean(node.isMe || node.id === meId), pendingOnly: Boolean(node.pendingOnly),
        deg: Object.fromEntries(CAT_KEYS.map((key) => [key, 0])), rels: 0, groups: [],
      });
    }
    if (!index.has(meId)) { index.set(meId, people.length); people.push({ id: meId, idx: people.length, name: "나", email: null, hop: 0, isMe: true, pendingOnly: false, deg: Object.fromEntries(CAT_KEYS.map((key) => [key, 0])), rels: 0, groups: [] }); }
    const me = people[index.get(meId)];
    me.name = "나";

    const groups = [];
    const groupIndex = new Map();
    for (const node of data?.nodes ?? []) {
      if (node.type !== "group" || groupIndex.has(node.id)) continue;
      groupIndex.set(node.id, groups.length);
      groups.push({ id: node.id, name: node.name ?? node.label ?? "그룹", kind: node.kind ?? "", type: groupCategory(node.kind), size: node.members ?? null, members: [], synthetic: false });
    }

    const links = [];
    const seen = new Set();
    for (const edge of data?.edges ?? []) {
      if (edge.type === "member") {
        const person = people[index.get(edge.source)];
        const group = groups[groupIndex.get(edge.target)];
        if (!person || !group || person.groups.includes(group)) continue;
        group.members.push(person);
        person.groups.push(group);
        continue;
      }
      if (edge.type !== "relation") continue;
      const s = index.get(edge.source);
      const t = index.get(edge.target);
      if (s === undefined || t === undefined || s === t) continue;
      const type = CATS[edge.category] ? edge.category : "other";
      const key = `${Math.min(s, t)}-${Math.max(s, t)}-${type}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({ source: s, target: t, type, label: edge.label || CATS[type].label, verified: edge.verified !== false, outgoing: edge.outgoing ?? null, id: edge.id });
      for (const p of [people[s], people[t]]) { p.deg[type] += 1; p.rels += 1; }
    }

    // 대표 분류: 관계 수 + 소속 그룹 수가 가장 많은 분류(같으면 CAT_KEYS 순서)
    for (const p of people) {
      const score = { ...p.deg };
      for (const g of p.groups) score[g.type] += 1;
      p.primary = CAT_KEYS.reduce((best, key) => (score[key] > score[best] ? key : best), CAT_KEYS.find((key) => score[key] > 0) ?? "other");
      p.total = p.rels;
    }
    // 배치 기준 그룹(home): 대표 분류와 같은 그룹 중 큰 것 → 아무 그룹 → 분류별 '그룹 없음' 묶음
    const loose = {};
    for (const p of people) {
      if (p.isMe) { p.home = null; continue; }
      const same = p.groups.filter((g) => g.type === p.primary).sort((a, b) => b.members.length - a.members.length);
      p.home = same[0] ?? p.groups[0] ?? (loose[p.primary] ??= { id: `loose:${p.primary}`, name: CATS[p.primary].label, kind: "", type: p.primary, size: null, members: [], synthetic: true });
      if (p.home.synthetic && !p.home.members.includes(p)) p.home.members.push(p);
    }
    groups.push(...Object.values(loose));
    for (const g of groups) g.count = people.filter((p) => p.home === g).length;
    return { people, links, groups, me };
  }

  // ---------- 화면 ----------
  const ICON = {
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
    focus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>',
    path: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="18" r="2.2"/><circle cx="19" cy="6" r="2.2"/><path d="M7 16.5 17 7.5"/></svg>',
    arrow: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 12h14"/></svg>',
    reset: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
    fit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/></svg>',
    full: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5"/></svg>',
  };
  const escape = (value) => String(value ?? "").replace(/[&<>"']/gu, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function hexA(hex, a) {
    const n = Number.parseInt(hex.slice(1), 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
  }
  const rgbOf = (hex) => { const n = Number.parseInt(hex.slice(1), 16); return `${n >> 16},${(n >> 8) & 255},${n & 255}`; };

  // options: { viaGroups, truncated, onControl(name, value) } — 깊이는 화면 쪽에서 2단계로 고정해 받아 온다.
  function mount(host, data, meId, options = {}) {
    const d3 = root.d3;
    if (!d3) throw new Error("그림 도구(d3)를 불러오지 못했습니다.");
    const model = buildModel(data, meId);
    const { people, links, groups, me } = model;
    const presentCats = CAT_KEYS.filter((key) => groups.some((g) => g.type === key && g.count));

    host.classList.add("nb");
    host.tabIndex = 0;
    host.innerHTML = `
      <canvas class="nb-graph" aria-label="관계 성운: 끌어서 옮기고 휠·두 손가락으로 확대·축소, 점을 누르면 프로필"></canvas>
      <header class="nb-topbar nb-glass">
        <div class="nb-brand"><div class="nb-brand-mark"><i></i><i></i><i></i><i></i></div><span>관계 성운</span></div>
        <div class="nb-stat"></div>
        <div class="nb-search">${ICON.search}<input type="search" placeholder="이름, 그룹 검색" autocomplete="off" aria-label="관계망에서 찾기" /><div class="nb-results nb-glass"></div></div>
        <span class="nb-depth" title="나에게서 2단계(친구의 친구)까지 표시">2단계까지</span>
        <button class="nb-icon-btn" type="button" data-nb="full" title="전체 화면">${ICON.full}</button>
      </header>
      <nav class="nb-legend nb-glass" aria-label="관계 종류 보이기"></nav>
      <div class="nb-dock">
        <div class="nb-minimap nb-glass"><canvas></canvas><span class="nb-cap">전체 지도</span></div>
        <div class="nb-zoombar nb-glass">
          <button type="button" data-nb="zin" title="확대 (+)">${ICON.plus}</button>
          <input type="range" min="0" max="1000" title="확대 배율" aria-label="확대 배율" />
          <div class="nb-zoom-level">100%</div>
          <button type="button" data-nb="zout" title="축소 (−)">${ICON.minus}</button>
          <button type="button" data-nb="reset" title="배치 초기화 (R)">${ICON.reset}</button>
          <button type="button" data-nb="fit" title="전체 보기 (0)">${ICON.fit}</button>
        </div>
      </div>
      <div class="nb-tip nb-glass"></div>
      <div class="nb-hint nb-glass">가운데가 나 · 실선은 상호 인증, 점선은 수락 대기 · 점이나 그룹 이름을 끌어 옮기기 · <kbd>R</kbd> 배치 초기화 · <kbd>+</kbd> <kbd>−</kbd> <kbd>0</kbd></div>
      ${people.length <= 1 ? `<div class="nb-empty nb-glass">아직 연결된 사람이 없습니다. '친구·관계' 탭에서 관계를 요청하거나 그룹을 만들어 보세요.</div>` : ""}
      ${options.truncated ? `<div class="nb-empty nb-glass nb-warn">표시 상한에 닿아 일부만 그렸습니다. '내 그룹'을 꺼 보세요.</div>` : ""}
      <aside class="nb-panel nb-profile nb-glass" aria-label="프로필"></aside>`;
    const $ = (selector) => host.querySelector(selector);
    const canvas = $(".nb-graph");
    const ctx = canvas.getContext("2d");
    const mini = $(".nb-minimap canvas");
    const mctx = mini.getContext("2d");
    const MW = 184;
    const MH = 128;
    const profile = $(".nb-profile");
    const tip = $(".nb-tip");
    let W = 0;
    let H = 0;
    let dpr = 1;
    let destroyed = false;

    // 테마 색: Gpass 다크 모드를 따른다(CSS 변수 --nb-*).
    let theme = {};
    // 화면에서 떨어진 상자는 CSS 변수가 비어 있으므로 라이트 테마 값으로 채운다(빈 색으로 그리면 캔버스 오류).
    const LIGHT = { ink: "#1d2230", ink2: "#4a5263", muted: "#8a92a3", halo: "rgba(255,255,255,.9)", meFill: "#1d2230", meText: "#ffffff", base: "29,34,48", font: "sans-serif" };
    const readTheme = () => {
      const css = getComputedStyle(host);
      const v = (name, key) => css.getPropertyValue(name).trim() || LIGHT[key];
      theme = { ink: v("--nb-ink", "ink"), ink2: v("--nb-ink-2", "ink2"), muted: v("--nb-muted", "muted"), halo: v("--nb-halo", "halo"), meFill: v("--nb-me", "meFill"), meText: v("--nb-me-text", "meText"), base: v("--nb-base-rgb", "base"), font: v("--nb-font", "font") };
    };
    readTheme();
    const font = (weight, size) => `${weight} ${size}px ${theme.font}`;

    // ---------- 배치: 나를 중심으로 한 원 포장 ----------
    let seed = 20261019;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const ANGLE = {};
    presentCats.forEach((key, i) => { ANGLE[key] = -Math.PI * 3 / 4 + (i * Math.PI * 2) / Math.max(1, presentCats.length); });
    const CORE = 110; // 가운데 '나'를 위한 여백(원본 80: 사람이 적을 때 분류 제목이 '나'에 붙어 넓힘)
    const regions = {};
    for (const type of presentCats) {
      const gs = groups.filter((g) => g.type === type && g.count).sort((a, b) => b.count - a.count);
      const circles = gs.map((g) => ({ g, r: 9 + Math.sqrt(g.count) * 11 }));
      d3.packSiblings(circles);
      const enc = d3.packEnclose(circles);
      circles.forEach((c) => { c.g.ox = c.x - enc.x; c.g.oy = c.y - enc.y; c.g.rad = c.r; });
      // 나와 직접 이어진 사람이 가장 많은 그룹이 가운데(나) 쪽을 향하도록 회전
      const direct = new Set(links.filter((l) => l.source === me.idx || l.target === me.idx).map((l) => (l.source === me.idx ? l.target : l.source)));
      const mine = [...gs].sort((a, b) => b.members.filter((p) => direct.has(p.idx)).length - a.members.filter((p) => direct.has(p.idx)).length)[0];
      if (mine && Math.hypot(mine.ox, mine.oy) > 1) {
        const rot = ANGLE[type] + Math.PI - Math.atan2(mine.oy, mine.ox);
        const c = Math.cos(rot);
        const s = Math.sin(rot);
        gs.forEach((g) => { [g.ox, g.oy] = [g.ox * c - g.oy * s, g.ox * s + g.oy * c]; });
      }
      regions[type] = { type, r: enc.r + 22, groups: gs, count: gs.reduce((sum, g) => sum + g.count, 0), d: CORE + enc.r + 22 };
    }
    // 분류별 원끼리 겹치지 않을 때까지 바깥으로 민다(분류가 1~5개 모두)
    for (let it = 0, ok = false; !ok && it < 400; it += 1) {
      ok = true;
      for (let i = 0; i < presentCats.length; i += 1) for (let j = i + 1; j < presentCats.length; j += 1) {
        const A = regions[presentCats[i]];
        const B = regions[presentCats[j]];
        const dx = Math.cos(ANGLE[A.type]) * A.d - Math.cos(ANGLE[B.type]) * B.d;
        const dy = Math.sin(ANGLE[A.type]) * A.d - Math.sin(ANGLE[B.type]) * B.d;
        if (Math.hypot(dx, dy) < A.r + B.r + 40) { A.d += 3; B.d += 3; ok = false; }
      }
    }
    const BIG_R = Math.max(CORE + 60, ...presentCats.map((key) => regions[key].d + regions[key].r)) + 40;
    for (const type of presentCats) {
      const RG = regions[type];
      RG.d = BIG_R - 40 - RG.r;
      RG.x = RG.x0 = Math.cos(ANGLE[type]) * RG.d;
      RG.y = RG.y0 = Math.sin(ANGLE[type]) * RG.d;
      RG.groups.forEach((g) => { g.cx = g.cx0 = RG.x + g.ox; g.cy = g.cy0 = RG.y + g.oy; });
    }
    const BIG = { r: BIG_R };
    const WORLD = { x0: -BIG.r, x1: BIG.r, y0: -BIG.r - 36, y1: BIG.r };
    for (const p of people) {
      if (p.isMe) { p.x = p.fx = 0; p.y = p.fy = 0; continue; }
      const a = rnd() * Math.PI * 2;
      const dist = Math.sqrt(rnd()) * p.home.rad * 0.6;
      p.x = p.home.cx + Math.cos(a) * dist;
      p.y = p.home.cy + Math.sin(a) * dist;
      // 그룹 인원이 적으면 크게, 많으면 작게(관계 수에 따라 약간 가감)
      const c = p.home.count;
      p.r = Math.min(8.5, Math.max(2.6, ((9 + Math.sqrt(c) * 11) * 0.4) / Math.sqrt(c))) + Math.sqrt(p.total) * 0.22;
    }
    me.r = 8;
    const adj = people.map(() => []);
    for (const l of links) {
      adj[l.source].push({ idx: l.target, type: l.type, label: l.label, verified: l.verified, outgoing: l.outgoing });
      adj[l.target].push({ idx: l.source, type: l.type, label: l.label, verified: l.verified, outgoing: l.outgoing === null ? null : !l.outgoing });
    }
    const byDegree = [...people].sort((a, b) => b.total - a.total);
    const meRel = (p) => adj[me.idx].find((n) => n.idx === p.idx);
    const mutualCount = (p) => { const mine = new Set(adj[me.idx].map((n) => n.idx)); return adj[p.idx].filter((n) => mine.has(n.idx)).length; };
    const verifiedRatio = links.length ? links.filter((l) => l.verified).length / links.length : 0;

    const sameHome = (l) => l.source.home && l.source.home === l.target.home;
    const sim = d3.forceSimulation(people)
      .force("link", d3.forceLink(links).id((d) => d.idx)
        .distance((l) => (sameHome(l) ? (l.type === "family" ? 8 : 14) : 60))
        .strength((l) => (sameHome(l) ? (l.type === "family" ? 0.7 : 0.22) : 0.002)))
      .force("charge", d3.forceManyBody().strength(-9).distanceMax(70).theta(0.9))
      .force("x", d3.forceX((d) => (d.home ? d.home.cx : 0)).strength(0.12))
      .force("y", d3.forceY((d) => (d.home ? d.home.cy : 0)).strength(0.12))
      .force("collide", d3.forceCollide((d) => d.r + 1).iterations(2))
      .alphaDecay(0.03)
      .on("tick", requestDraw);
    links.forEach((l) => { l.intra = sameHome(l); l.mine = l.source.isMe || l.target.isMe; });
    const linkBuckets = {};
    links.forEach((l) => { if (!l.mine) (linkBuckets[`${l.verified}|${l.intra}|${l.type}`] ||= []).push(l); });
    sim.stop();
    sim.tick(220); // 첫 화면부터 정돈된 모습
    sim.alpha(0.06).restart();

    // ---------- 줌·끌기 ----------
    let t = d3.zoomIdentity;
    const K_MIN = 0.08;
    const K_MAX = 12;
    let dragNode = null;
    let hovered = null;
    let selected = null;
    let pathNodes = null; // 경로·촌수 강조: 사람 idx 집합
    let pathPairs = null;
    let density = 1;
    let meScreenR = 8;
    const anim = new Set();
    const enabled = Object.fromEntries(CAT_KEYS.map((key) => [key, true]));
    const showV = { true: true, false: true };
    const isActive = (p) => p.isMe || CAT_KEYS.some((key) => enabled[key] && (p.deg[key] > 0 || p.home?.type === key));
    let labelHits = [];
    const labelAt = (x, y) => labelHits.find((h) => x >= h.box[0] && x <= h.box[2] && y >= h.box[1] && y <= h.box[3]);
    function nodeAt(mx, my) {
      const [x, y] = t.invert([mx, my]);
      const p = sim.find(x, y, Math.max(8, 12 / t.k));
      return p && isActive(p) ? p : null;
    }
    const zoom = d3.zoom().scaleExtent([K_MIN, K_MAX])
      // 점 위에서 누르면 화면 이동 대신 점 끌기, 점 위 더블클릭은 그 사람에게 이동
      .filter((e) => e.type === "wheel" || (!e.button && !((e.type === "mousedown" || e.type === "dblclick") && nodeAt(e.offsetX, e.offsetY))))
      .wheelDelta((e) => -e.deltaY * (e.deltaMode === 1 ? 0.05 : e.deltaMode ? 1 : 0.0025) * (e.ctrlKey ? 8 : 1))
      .on("start", (e) => { if (e.sourceEvent?.type === "mousedown") canvas.classList.add("is-dragging"); })
      .on("zoom", (e) => { t = e.transform; syncZoomUI(); hideTip(); requestDraw(); })
      .on("end", () => canvas.classList.remove("is-dragging"));
    function shiftGroup(g, dx, dy) {
      g.cx += dx; g.cy += dy;
      for (const p of people) if (p.home === g) {
        p.x += dx; p.y += dy;
        if (p.fx != null) { p.fx += dx; p.fy += dy; }
      }
    }
    function retarget() {
      sim.force("x").x((d) => (d.home ? d.home.cx : 0));
      sim.force("y").y((d) => (d.home ? d.home.cy : 0));
    }
    const drag = d3.drag().container(canvas)
      .subject((e) => {
        const p = nodeAt(e.x, e.y);
        if (p) return { x: e.x, y: e.y, node: p };
        const lab = labelAt(e.x, e.y);
        return lab && lab.move ? { x: e.x, y: e.y, lab } : null;
      })
      .on("start", (e) => {
        const sub = e.subject;
        sub.last = t.invert([e.x, e.y]);
        if (sub.node) { dragNode = sub.node; dragNode.fx = dragNode.x; dragNode.fy = dragNode.y; }
        sim.alphaTarget(0.3).restart();
        canvas.classList.add("is-dragging");
        hideTip();
      })
      .on("drag", (e) => {
        const sub = e.subject;
        const [x, y] = t.invert([e.x, e.y]);
        if (sub.node) { sub.node.fx = x; sub.node.fy = y; } else { sub.lab.move(x - sub.last[0], y - sub.last[1]); retarget(); requestDraw(); }
        sub.last = [x, y];
      })
      .on("end", () => {
        sim.alphaTarget(0);
        if (dragNode?.isMe) { dragNode.fx = 0; dragNode.fy = 0; } // 나는 가운데로 돌아감
        if (dragNode && dragNode === selected) renderProfile(selected);
        dragNode = null;
        canvas.classList.remove("is-dragging");
      });
    function resetLayout() {
      for (const type of presentCats) {
        const RG = regions[type];
        RG.x = RG.x0; RG.y = RG.y0;
        RG.groups.forEach((g) => { g.cx = g.cx0; g.cy = g.cy0; });
      }
      people.forEach((p) => { if (!p.isMe) p.fx = p.fy = null; });
      retarget();
      sim.alpha(0.6).restart();
    }
    const sel = d3.select(canvas).call(drag).call(zoom);
    canvas.addEventListener("dblclick", (e) => { const p = nodeAt(e.offsetX, e.offsetY); if (p) selectPerson(p, true, 4); });

    const slider = $(".nb-zoombar input");
    const toK = (v) => K_MIN * (K_MAX / K_MIN) ** (v / 1000);
    const fromK = (k) => Math.round((Math.log(k / K_MIN) / Math.log(K_MAX / K_MIN)) * 1000);
    slider.addEventListener("input", () => sel.call(zoom.scaleTo, toK(Number(slider.value)), [(W - panelOffset()) / 2, H / 2]));
    function syncZoomUI() {
      $(".nb-zoom-level").textContent = `${Math.round(t.k * 100)}%`;
      if (document.activeElement !== slider) slider.value = String(fromK(t.k));
    }
    const panelOffset = () => (host.classList.contains("nb-mid") ? 0 : profile.classList.contains("is-open") ? 356 : 0);
    function fitBox(x0, y0, x1, y1, ms, maxK = 4) {
      const vw = W - panelOffset();
      const pad = 70;
      const k = Math.max(K_MIN, Math.min((vw - pad * 2) / (x1 - x0), (H - pad * 2) / (y1 - y0), maxK));
      const T = d3.zoomIdentity.translate(vw / 2, H / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
      if (ms) sel.transition().duration(ms).ease(d3.easeCubicInOut).call(zoom.transform, T); else sel.call(zoom.transform, T);
    }
    const fit = (ms) => fitBox(WORLD.x0, WORLD.y0, WORLD.x1, WORLD.y1, ms);
    const zoomToCircle = (x, y, r) => fitBox(x - r, y - r, x + r, y + r, 700, 6);
    function zoomTo(p, k = Math.max(t.k, 2.6)) {
      const vw = W - panelOffset();
      sel.transition().duration(750).ease(d3.easeCubicInOut).call(zoom.transform, d3.zoomIdentity.translate(vw / 2, H / 2).scale(k).translate(-p.x, -p.y));
    }

    // ---------- 미니맵 ----------
    function miniScale() {
      const m = Math.min((MW - 14) / (WORLD.x1 - WORLD.x0), (MH - 14) / (WORLD.y1 - WORLD.y0));
      return { m, ox: MW / 2 - ((WORLD.x0 + WORLD.x1) / 2) * m, oy: MH / 2 - ((WORLD.y0 + WORLD.y1) / 2) * m };
    }
    function drawMini() {
      const { m, ox, oy } = miniScale();
      mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      mctx.clearRect(0, 0, MW, MH);
      mctx.fillStyle = `rgba(${theme.base},.03)`;
      mctx.beginPath(); mctx.arc(ox, oy, BIG.r * m, 0, Math.PI * 2); mctx.fill();
      for (const type of presentCats) {
        const RG = regions[type];
        mctx.fillStyle = hexA(CATS[type].color, 0.07);
        mctx.beginPath(); mctx.arc(RG.x * m + ox, RG.y * m + oy, RG.r * m, 0, Math.PI * 2); mctx.fill();
        mctx.fillStyle = hexA(CATS[type].color, enabled[type] ? 0.85 : 0.2);
        for (const p of people) if (!p.isMe && p.primary === type) mctx.fillRect(p.x * m + ox - 0.9, p.y * m + oy - 0.9, 1.8, 1.8);
      }
      mctx.fillStyle = theme.meFill;
      mctx.beginPath(); mctx.arc(me.x * m + ox, me.y * m + oy, 2.4, 0, Math.PI * 2); mctx.fill();
      const x0 = (-t.x / t.k) * m + ox;
      const y0 = (-t.y / t.k) * m + oy;
      mctx.fillStyle = `rgba(${theme.base},.06)`;
      mctx.fillRect(x0, y0, (W / t.k) * m, (H / t.k) * m);
      mctx.strokeStyle = `rgba(${theme.base},.7)`;
      mctx.lineWidth = 1.2;
      mctx.strokeRect(x0, y0, (W / t.k) * m, (H / t.k) * m);
    }
    function miniJump(e) {
      const r = mini.getBoundingClientRect();
      const { m, ox, oy } = miniScale();
      sel.call(zoom.translateTo, (e.clientX - r.left - ox) / m, (e.clientY - r.top - oy) / m, [(W - panelOffset()) / 2, H / 2]);
    }
    mini.addEventListener("pointerdown", (e) => { mini.setPointerCapture(e.pointerId); miniJump(e); });
    mini.addEventListener("pointermove", (e) => { if (e.buttons) miniJump(e); });

    // ---------- 포인터·키보드 ----------
    canvas.addEventListener("pointermove", (e) => {
      if (e.buttons) return;
      const p = nodeAt(e.offsetX, e.offsetY);
      if (p !== hovered) { hovered = p; requestDraw(); }
      canvas.classList.toggle("is-pointing", Boolean(p) || Boolean(labelAt(e.offsetX, e.offsetY)));
      if (p) showTip(p, e.offsetX, e.offsetY); else hideTip();
    });
    canvas.addEventListener("pointerleave", () => { hovered = null; hideTip(); requestDraw(); });
    canvas.addEventListener("click", (e) => {
      host.focus({ preventScroll: true });
      const p = nodeAt(e.offsetX, e.offsetY);
      const lab = !p && labelAt(e.offsetX, e.offsetY);
      if (p) selectPerson(p);
      else if (lab) zoomToCircle(lab.x, lab.y, lab.r);
      else { clearPath(); if (selected) { selected = null; closeProfile(); } requestDraw(); }
    });
    host.addEventListener("keydown", (e) => {
      if (/INPUT|TEXTAREA|SELECT/u.test(e.target.tagName)) return;
      const pan = 90 / t.k;
      const keys = {
        "+": () => sel.transition().duration(250).call(zoom.scaleBy, 1.5), "=": () => sel.transition().duration(250).call(zoom.scaleBy, 1.5),
        "-": () => sel.transition().duration(250).call(zoom.scaleBy, 1 / 1.5), _: () => sel.transition().duration(250).call(zoom.scaleBy, 1 / 1.5),
        0: () => fit(600), r: resetLayout, R: resetLayout,
        ArrowLeft: () => sel.transition().duration(200).call(zoom.translateBy, pan, 0), ArrowRight: () => sel.transition().duration(200).call(zoom.translateBy, -pan, 0),
        ArrowUp: () => sel.transition().duration(200).call(zoom.translateBy, 0, pan), ArrowDown: () => sel.transition().duration(200).call(zoom.translateBy, 0, -pan),
        Escape: () => { clearPath(); if (selected) { selected = null; closeProfile(); requestDraw(); } },
      };
      if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
    });
    $(".nb-zoombar").addEventListener("click", (e) => {
      const action = e.target.closest("[data-nb]")?.dataset.nb;
      if (action === "zin") sel.transition().duration(300).call(zoom.scaleBy, 1.6);
      if (action === "zout") sel.transition().duration(300).call(zoom.scaleBy, 1 / 1.6);
      if (action === "fit") fit(600);
      if (action === "reset") resetLayout();
    });
    $("[data-nb=full]").addEventListener("click", () => {
      if (document.fullscreenElement) document.exitFullscreen?.(); else host.requestFullscreen?.().catch(() => {});
    });

    function showTip(p, x, y) {
      const r = !p.isMe && meRel(p);
      const hop = p.hop === null ? "인증 대기" : `${p.hop}단계`;
      tip.innerHTML = p.isMe ? `<b>나</b><span>직접 연결 ${adj[me.idx].length}명</span>`
        : `<b>${escape(p.name)}</b><span>${CATS[p.primary].label} · ${hop}${r ? (r.verified ? " · ✓ 상호 인증" : " · 수락 대기") : ""}</span>`;
      tip.style.left = `${Math.min(x + 14, W - tip.offsetWidth - 8)}px`;
      tip.style.top = `${y + 16}px`;
      tip.classList.add("is-shown");
    }
    function hideTip() { tip.classList.remove("is-shown"); }

    // ---------- 그리기 ----------
    let pending = false;
    let frame = 0;
    function requestDraw() { if (!pending && !destroyed) { pending = true; frame = requestAnimationFrame(draw); } }
    function draw() {
      pending = false;
      if (destroyed || !W) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const focus = hovered || selected;
      const near = pathNodes ?? (focus ? new Set([focus.idx, ...adj[focus.idx].map((n) => n.idx)]) : null);
      const k = t.k;
      const vx0 = -t.x / k - 20;
      const vy0 = -t.y / k - 20;
      const vx1 = (W - t.x) / k + 20;
      const vy1 = (H - t.y) / k + 20;
      const inView = (p) => p.x > vx0 && p.x < vx1 && p.y > vy0 && p.y < vy1;

      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.scale(k, k);
      // 0) 배경 영역: 테두리 없이 가장자리로 갈수록 옅어지는 색
      const soft = (x, y, r, rgb, a) => {
        const g = ctx.createRadialGradient(x, y, r * 0.35, x, y, r);
        g.addColorStop(0, `rgba(${rgb},${a})`); g.addColorStop(1, `rgba(${rgb},0)`);
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      };
      soft(0, 0, BIG.r, theme.base, 0.025);
      for (const type of presentCats) soft(regions[type].x, regions[type].y, regions[type].r * 1.08, rgbOf(CATS[type].color), enabled[type] ? 0.07 : 0.02);

      // 1) 관계선: 같은 그룹 안은 또렷하게, 그룹을 넘는 선은 옅게
      const dimmed = Boolean(focus || pathNodes);
      const baseA = dimmed ? 0.05 : Math.min(0.42, 0.22 + k * 0.06);
      const crossA = dimmed ? 0.012 : Math.min(0.06, 0.018 + k * 0.01);
      ctx.lineWidth = 0.75 / k;
      for (const v of [true, false]) {
        if (!showV[v]) continue;
        ctx.setLineDash(v ? [] : [3.2 / k, 3 / k]);
        for (const intra of [false, true]) for (const type of CAT_KEYS) {
          if (!enabled[type]) continue;
          ctx.strokeStyle = hexA(CATS[type].color, (intra ? baseA : crossA) * (v ? 1 : 0.85));
          ctx.beginPath();
          for (const l of linkBuckets[`${v}|${intra}|${type}`] || []) {
            if (!inView(l.source) && !inView(l.target)) continue;
            ctx.moveTo(l.source.x, l.source.y); ctx.lineTo(l.target.x, l.target.y);
          }
          ctx.stroke();
        }
      }
      // 2) 나의 관계선(항상) + 포커스한 사람의 관계선(진하게)
      const strokeFrom = (p, alpha, width) => {
        ctx.lineWidth = width / k;
        for (const v of [true, false]) {
          if (!showV[v]) continue;
          ctx.setLineDash(v ? [] : [4.5 / k, 3.5 / k]);
          for (const type of CAT_KEYS) {
            if (!enabled[type]) continue;
            ctx.strokeStyle = hexA(CATS[type].color, alpha);
            ctx.beginPath();
            for (const n of adj[p.idx]) {
              if (n.type !== type || n.verified !== v) continue;
              ctx.moveTo(p.x, p.y); ctx.lineTo(people[n.idx].x, people[n.idx].y);
            }
            ctx.stroke();
          }
        }
        ctx.setLineDash([]);
      };
      if (focus !== me) strokeFrom(me, dimmed ? 0.14 : 0.5, 1.1);
      if (focus && !pathNodes) strokeFrom(focus, 0.9, 1.5);
      // 2-1) 경로·촌수 강조
      if (pathPairs) {
        ctx.setLineDash([]);
        ctx.lineWidth = 3 / k;
        ctx.strokeStyle = theme.ink;
        ctx.beginPath();
        for (const [a, b] of pathPairs) { ctx.moveTo(people[a].x, people[a].y); ctx.lineTo(people[b].x, people[b].y); }
        ctx.stroke();
      }

      // 3) 점: 화면 속 인원에 따라 크기 조절, 확대해도 과하게 커지지 않게
      const zr = k ** -0.45;
      let nView = 0;
      for (const p of people) if (inView(p) && isActive(p)) nView += 1;
      const dTarget = Math.min(1.9, Math.max(0.75, (900 / Math.max(1, nView)) ** 0.22));
      density += (dTarget - density) * 0.18;
      let animating = Math.abs(dTarget - density) > 0.004;
      for (const p of [hovered, selected]) if (p) anim.add(p);
      for (const p of anim) {
        const goal = p === hovered ? 1.8 : p === selected ? 1.5 : 1;
        p.hs = (p.hs || 1) + (goal - (p.hs || 1)) * 0.25;
        if (Math.abs(goal - p.hs) < 0.01) { p.hs = goal; if (goal === 1) anim.delete(p); } else animating = true;
      }
      const R = (p) => (Math.max(1.3, Math.min(p.r * k ** 0.55 * density, (p.r + 1.2) * k * 1.15)) * (p.hs || 1)) / k;
      for (const type of CAT_KEYS) {
        const bright = new Path2D();
        const dim = new Path2D();
        const hollow = new Path2D(); // 대기 관계로만 이어진 사람: 속이 빈 점
        for (const p of people) {
          if (p.isMe || p.primary !== type || !inView(p)) continue;
          const r = R(p);
          const target = !isActive(p) || (near && !near.has(p.idx)) ? dim : p.pendingOnly ? hollow : bright;
          target.moveTo(p.x + r, p.y); target.arc(p.x, p.y, r, 0, Math.PI * 2);
        }
        ctx.fillStyle = hexA(CATS[type].color, 0.14); ctx.fill(dim);
        ctx.fillStyle = CATS[type].color; ctx.fill(bright);
        ctx.fillStyle = hexA(CATS[type].color, 0.18); ctx.fill(hollow);
        ctx.strokeStyle = CATS[type].color; ctx.lineWidth = 1.4 / k; ctx.setLineDash([2 / k, 1.6 / k]); ctx.stroke(hollow); ctx.setLineDash([]);
      }
      ctx.fillStyle = theme.halo;
      for (const p of people) if (p.fx != null && !p.isMe && inView(p)) { ctx.beginPath(); ctx.arc(p.x, p.y, R(p) * 0.38, 0, Math.PI * 2); ctx.fill(); }
      {
        const r = Math.max(8.5 * zr, 5 / k) * (me.hs || 1);
        const g = ctx.createRadialGradient(me.x, me.y, r, me.x, me.y, r + 30 / k);
        g.addColorStop(0, `rgba(${theme.base},.16)`); g.addColorStop(1, `rgba(${theme.base},0)`);
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(me.x, me.y, r + 30 / k, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = theme.meFill; ctx.beginPath(); ctx.arc(me.x, me.y, r, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = theme.halo; ctx.lineWidth = 2.2 / k; ctx.stroke();
        meScreenR = r * k;
      }
      for (const p of [selected, hovered]) {
        if (!p || p.isMe) continue;
        const r = R(p);
        const color = CATS[p.primary].color;
        const g = ctx.createRadialGradient(p.x, p.y, r, p.x, p.y, r + 26 / k);
        g.addColorStop(0, hexA(color, 0.28)); g.addColorStop(1, hexA(color, 0));
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, r + 26 / k, 0, Math.PI * 2); ctx.fill();
        ctx.lineWidth = 2 / k;
        ctx.strokeStyle = theme.halo; ctx.beginPath(); ctx.arc(p.x, p.y, r + 1 / k, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = color; ctx.beginPath(); ctx.arc(p.x, p.y, r + 3.2 / k, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();

      // 4) 글자(시맨틱 줌): 큰 원 제목 → 분류 제목 → 그룹 이름 → 사람 이름
      ctx.lineJoin = "round";
      const placed = [];
      const overlaps = (box) => placed.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]);
      labelHits = [];
      { // '나' 점과 글자 자리를 먼저 잡아 분류 제목이 덮지 않게
        const sx = me.x * k + t.x;
        const sy = me.y * k + t.y;
        placed.push([sx - Math.max(12, meScreenR), sy - meScreenR - 2, sx + Math.max(12, meScreenR), sy + meScreenR + 18]);
      }
      const titlePair =(sx, sy, text, sub, color, f1, f2) => {
        ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
        ctx.font = f1; const w1 = ctx.measureText(text).width;
        ctx.font = f2; const w = w1 + 8 + ctx.measureText(sub).width;
        ctx.font = f1; ctx.fillStyle = color; ctx.fillText(text, sx - w / 2, sy);
        ctx.font = f2; ctx.fillStyle = theme.muted; ctx.fillText(sub, sx - w / 2 + w1 + 8, sy);
        return w;
      };
      {
        const sx = t.x;
        const sy = -BIG.r * k + t.y - 12;
        const w = titlePair(sx, sy, "나의 관계망", `${(people.length - 1).toLocaleString()}명 · 상호 인증 ${Math.round(verifiedRatio * 100)}%`, theme.ink, font(700, 15), font(500, 11.5));
        const box = [sx - w / 2 - 6, sy - 17, sx + w / 2 + 6, sy + 6];
        placed.push(box); labelHits.push({ box, x: 0, y: 0, r: BIG.r });
      }
      for (const type of presentCats) {
        const RG = regions[type];
        const alpha = k < 1.2 ? 1 : Math.max(0, 1 - (k - 1.2) / 1.3);
        if (alpha <= 0) continue;
        const sx = RG.x * k + t.x;
        const sy = (RG.y - RG.r) * k + t.y - 10;
        const realGroups = RG.groups.filter((g) => !g.synthetic).length;
        // 좁은 화면에서 제목끼리 겹치면 인원 수를 빼고, 그래도 겹치면 생략한다(원본은 겹침 검사 없음).
        let sub = `${RG.count.toLocaleString()}명${realGroups ? ` · ${realGroups}개 그룹` : ""}`;
        const widthOf = (text) => { ctx.font = font(700, 16); const w1 = ctx.measureText(CATS[type].label).width; ctx.font = font(500, 11.5); return text ? w1 + 8 + ctx.measureText(text).width : w1; };
        let w = widthOf(sub);
        let box = [sx - w / 2 - 6, sy - 18, sx + w / 2 + 6, sy + 6];
        if (overlaps(box)) { sub = ""; w = widthOf(sub); box = [sx - w / 2 - 6, sy - 18, sx + w / 2 + 6, sy + 6]; }
        if (overlaps(box)) continue;
        ctx.globalAlpha = alpha;
        titlePair(sx, sy, CATS[type].label, sub, enabled[type] ? CATS[type].color : theme.muted, font(700, 16), font(500, 11.5));
        ctx.globalAlpha = 1;
        placed.push(box);
        labelHits.push({ box, x: RG.x, y: RG.y, r: RG.r, move: (dx, dy) => { RG.x += dx; RG.y += dy; RG.groups.forEach((g) => shiftGroup(g, dx, dy)); } });
      }
      if (k > 0.55) {
        ctx.textAlign = "center"; ctx.textBaseline = "bottom";
        ctx.font = font(600, 11);
        const gs = groups.filter((g) => g.count && !g.synthetic && g.rad * k > 30 && enabled[g.type]).sort((a, b) => b.count - a.count);
        for (const g of gs) {
          const sx = g.cx * k + t.x;
          const sy = (g.cy - g.rad) * k + t.y - 2;
          if (sx < -80 || sx > W + 80 || sy < -20 || sy > H + 20) continue;
          const w = ctx.measureText(g.name).width + 8;
          const box = [sx - w / 2, sy - 14, sx + w / 2, sy];
          if (overlaps(box)) continue;
          ctx.lineWidth = 3.5; ctx.strokeStyle = theme.halo; ctx.strokeText(g.name, sx, sy);
          ctx.fillStyle = hexA(CATS[g.type].color, Math.min(1, (k - 0.55) * 2.5)); ctx.fillText(g.name, sx, sy);
          placed.push(box);
          labelHits.push({ box, x: g.cx, y: g.cy, r: g.rad, move: (dx, dy) => shiftGroup(g, dx, dy) });
        }
      }
      ctx.textAlign = "center";
      {
        const sx = me.x * k + t.x;
        const sy = me.y * k + t.y;
        const inside = meScreenR >= 8;
        ctx.font = font(700, inside ? Math.min(16, meScreenR * 0.95) : 12);
        ctx.textBaseline = inside ? "middle" : "top";
        if (inside) { ctx.fillStyle = theme.meText; ctx.fillText("나", sx, sy + 0.5); } else {
          ctx.lineWidth = 3.5; ctx.strokeStyle = theme.halo; ctx.strokeText("나", sx, sy + meScreenR + 3);
          ctx.fillStyle = theme.ink; ctx.fillText("나", sx, sy + meScreenR + 3);
        }
        placed.push(inside ? [sx - meScreenR, sy - meScreenR, sx + meScreenR, sy + meScreenR] : [sx - 10, sy + meScreenR + 3, sx + 10, sy + meScreenR + 18]);
      }
      ctx.textBaseline = "top";
      let count = 0;
      const order = focus ? [focus, ...adj[focus.idx].map((n) => people[n.idx]), ...byDegree] : byDegree;
      const done = new Set([me.idx]);
      for (const p of order) {
        if (done.has(p.idx)) continue;
        done.add(p.idx);
        const isNear = near && near.has(p.idx);
        const sr = R(p) * k;
        if (!(isNear || sr > 4.2 || k > 2.2)) continue;
        if (!inView(p) || (!isActive(p) && !isNear)) continue;
        if (near && !isNear && k < 3) continue;
        if (count > 450) break;
        const sx = p.x * k + t.x;
        const sy = p.y * k + t.y + sr + 3;
        const strong = p === focus;
        ctx.font = strong ? font(700, 12.5) : font(500, 11);
        const w = ctx.measureText(p.name).width + 6;
        const box = [sx - w / 2, sy, sx + w / 2, sy + (strong ? 16 : 14)];
        if (!strong && overlaps(box)) continue;
        placed.push(box); count += 1;
        ctx.lineWidth = 3.5; ctx.strokeStyle = theme.halo; ctx.strokeText(p.name, sx, sy);
        ctx.fillStyle = strong ? theme.ink : near && !isNear ? hexA(theme.ink2.startsWith("#") ? theme.ink2 : "#4a5263", 0.35) : theme.ink2;
        ctx.fillText(p.name, sx, sy);
      }
      drawMini();
      if (animating) requestDraw();
    }

    // ---------- 범례·필터 ----------
    const legend = $(".nb-legend");
    for (const type of CAT_KEYS) {
      const n = links.filter((l) => l.type === type).length;
      const members = people.filter((p) => !p.isMe && p.primary === type).length;
      if (!n && !members) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "nb-chip";
      b.title = `${CATS[type].label} 관계 보이기/숨기기`;
      b.innerHTML = `<span class="nb-dot" style="background:${CATS[type].color}"></span><b>${CATS[type].label}</b><span class="nb-n">${n.toLocaleString()}</span>`;
      b.addEventListener("click", () => { enabled[type] = !enabled[type]; b.classList.toggle("is-off", !enabled[type]); requestDraw(); });
      legend.append(b);
    }
    legend.insertAdjacentHTML("beforeend", '<span class="nb-sep"></span>');
    for (const v of [true, false]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "nb-chip";
      b.title = v ? "양쪽 모두 수락한 관계 (실선)" : "내가 보냈거나 받은, 아직 수락되지 않은 관계 (점선)";
      b.innerHTML = `<svg width="20" height="6" aria-hidden="true"><line x1="0" y1="3" x2="20" y2="3" stroke="currentColor" stroke-width="1.8" ${v ? "" : 'stroke-dasharray="3.5 3"'}/></svg><b>${v ? "상호 인증" : "수락 대기"}</b><span class="nb-n">${links.filter((l) => l.verified === v).length.toLocaleString()}</span>`;
      b.addEventListener("click", () => { showV[v] = !showV[v]; b.classList.toggle("is-off", !showV[v]); requestDraw(); });
      legend.append(b);
    }
    if (options.viaGroups !== undefined) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `nb-chip${options.viaGroups ? "" : " is-off"}`;
      b.title = "내가 속한 그룹을 거친 사람도 보기";
      b.innerHTML = `<span class="nb-dot nb-dot-ring"></span><b>내 그룹</b><span class="nb-n">${groups.filter((g) => !g.synthetic).length}</span>`;
      b.addEventListener("click", () => options.onControl?.("groups", !options.viaGroups));
      legend.append(b);
    }
    $(".nb-stat").textContent = `${(people.length - 1).toLocaleString()}명 · ${links.length.toLocaleString()}개 관계`;

    // ---------- 검색 ----------
    const q = $(".nb-search input");
    const results = $(".nb-results");
    let hits = [];
    let activeHit = 0;
    const whereOf = (p) => p.groups[0]?.name ?? CATS[p.primary].label;
    q.addEventListener("input", () => {
      const s = q.value.trim();
      if (!s) { results.classList.remove("is-shown"); return; }
      hits = people.filter((p) => !p.isMe && (p.name.includes(s) || p.groups.some((g) => g.name.includes(s)))).slice(0, 8);
      activeHit = 0;
      renderHits();
    });
    q.addEventListener("keydown", (e) => {
      if (!hits.length) return;
      if (e.key === "ArrowDown") { activeHit = (activeHit + 1) % hits.length; renderHits(); e.preventDefault(); }
      if (e.key === "ArrowUp") { activeHit = (activeHit - 1 + hits.length) % hits.length; renderHits(); e.preventDefault(); }
      if (e.key === "Enter") { e.preventDefault(); choose(hits[activeHit]); }
    });
    q.addEventListener("blur", () => setTimeout(() => results.classList.remove("is-shown"), 150));
    function renderHits() {
      results.innerHTML = hits.length ? hits.map((p, i) => `<div class="nb-result${i === activeHit ? " is-active" : ""}" data-idx="${p.idx}">${avatar(p, "sm")}<div>${escape(p.name)}</div><small>${escape(whereOf(p))}</small></div>`).join("")
        : '<div class="nb-result is-empty">검색 결과가 없어요</div>';
      results.classList.add("is-shown");
      results.querySelectorAll("[data-idx]").forEach((el) => { el.onmousedown = () => choose(people[Number(el.dataset.idx)]); });
    }
    function choose(p) { results.classList.remove("is-shown"); q.value = ""; q.blur(); selectPerson(p, true); }

    // ---------- 프로필 패널 ----------
    function avatar(p, size) {
      if (p.isMe) return `<div class="nb-avatar nb-${size}" style="background:linear-gradient(135deg, #4a5263, #1d2230)">나</div>`;
      const c = CATS[p.primary].color;
      const initials = [...p.name].length > 2 ? [...p.name].slice(1, 3).join("") : p.name;
      return `<div class="nb-avatar nb-${size}" style="background:linear-gradient(135deg, ${hexA(c, 0.75)}, ${c})">${escape(initials)}</div>`;
    }
    function selectPerson(p, fly = false, k) {
      clearPath();
      selected = p;
      renderProfile(p);
      profile.classList.add("is-open");
      layout();
      if (fly) zoomTo(p, k);
      requestDraw();
    }
    function closeProfile() { profile.classList.remove("is-open"); layout(); }
    function layout() {
      $(".nb-dock").style.right = `${16 + (!host.classList.contains("nb-mid") && profile.classList.contains("is-open") ? 356 : 0)}px`;
    }
    function renderProfile(p) {
      const c = p.isMe ? theme.meFill : CATS[p.primary].color;
      const mr = !p.isMe && meRel(p);
      const relState = (n) => (n.verified ? "✓ 상호 인증" : n.outgoing === false ? "받은 요청" : "수락 대기");
      const meBox = p.isMe ? "" : mr
        ? `<div class="nb-me-rel">나와 <b>${escape(mr.label)}</b> · ${CATS[mr.type].label}<span class="nb-badge${mr.verified ? " is-ok" : ""}">${relState(mr)}</span></div>`
        : `<div class="nb-me-rel">나와 <b>${p.hop === null ? "연결 없음" : `${p.hop}단계`}</b> · 함께 아는 사람 ${mutualCount(p)}명<span class="nb-badge">직접 연결 아님</span></div>`;
      const grouped = {};
      adj[p.idx].forEach((n) => (grouped[n.type] ||= []).push(n));
      const bars = CAT_KEYS.filter((key) => p.deg[key]).map((key) => `<i style="width:${(p.deg[key] / Math.max(1, p.total)) * 100}%;background:${CATS[key].color}"></i>`).join("");
      const tags = CAT_KEYS.filter((key) => p.deg[key]).map((key) => `<span class="nb-tag" style="color:${CATS[key].color};background:${hexA(CATS[key].color, 0.12)}">${CATS[key].label} ${p.deg[key]}</span>`).join("");
      const relHtml = CAT_KEYS.filter((key) => grouped[key]).map((key) => {
        const list = grouped[key];
        return `<div class="nb-rel-group"><h5><span class="nb-dot" style="background:${CATS[key].color}"></span>${CATS[key].label}<small>${list.length}명</small></h5>
          ${list.map((n, i) => { const o = people[n.idx]; return `<div class="nb-rel" data-idx="${o.idx}" ${i >= 5 ? "hidden" : ""}>${avatar(o, "sm")}<div><div class="nb-who">${escape(o.name)}</div><div class="nb-what">${escape(n.label)}</div></div><span class="nb-badge${n.verified ? " is-ok" : ""}">${n.verified ? "✓ 인증" : relState(n)}</span><span class="nb-go">${ICON.arrow}</span></div>`; }).join("")}
          ${list.length > 5 ? `<button class="nb-more" type="button">${list.length - 5}명 더 보기</button>` : ""}</div>`;
      }).join("");
      const groupHtml = p.groups.length ? `<div class="nb-section"><h4>소속 그룹</h4>${p.groups.map((g) => `<div class="nb-rel" data-action="open-group" data-group="${escape(g.id)}"><span class="nb-avatar nb-sm" style="background:${CATS[g.type].color}">${escape([...g.name][0] ?? "그")}</span><div><div class="nb-who">${escape(g.name)}</div><div class="nb-what">${escape(g.kind || CATS[g.type].label)}${g.size ? ` · ${g.size}명` : ""}</div></div><span class="nb-go">${ICON.arrow}</span></div>`).join("")}</div>` : "";
      const sub = p.isMe ? `내 프로필 · 직접 연결 ${adj[me.idx].length}명` : [p.hop === null ? "수락 대기 중인 사람" : `${p.hop}단계 연결`, p.email].filter(Boolean).map(escape).join(" · ");
      profile.innerHTML = `
        <div class="nb-p-head"><div class="nb-p-cover" style="background:linear-gradient(120deg, ${c}, ${c}00)"></div>
          <button class="nb-icon-btn" type="button" data-nb="pclose" title="닫기">${ICON.close}</button>
          <div class="nb-p-avatar">${avatar(p, "lg")}</div>
          <div class="nb-p-name">${escape(p.isMe ? "나" : p.name)}</div><div class="nb-p-sub">${sub}</div><div class="nb-tags">${tags}</div></div>
        ${meBox}
        <div class="nb-p-actions">
          ${p.isMe ? "" : `<button class="nb-btn is-primary" type="button" data-action="chat" data-user="${escape(p.id)}">${ICON.chat}채팅하기</button>`}
          <button class="nb-btn" type="button" data-nb="pfocus">${ICON.focus}관계 보기</button>
          ${p.fx != null && !p.isMe ? '<button class="nb-btn" type="button" data-nb="punpin" title="끌어다 놓은 위치 고정을 풀고 그룹으로 돌려보냄">고정 해제</button>' : ""}
        </div>
        ${p.isMe || p.pendingOnly ? "" : `<div class="nb-p-actions"><button class="nb-btn" type="button" data-action="show-path" data-user="${escape(p.id)}">${ICON.path}경로 보기</button><button class="nb-btn" type="button" data-action="kinship" data-user="${escape(p.id)}">촌수</button></div>`}
        <p class="nb-note pass-path-note hidden"></p>
        <div class="nb-p-body">${groupHtml}
          <div class="nb-section"><h4>관계 ${p.total}</h4>${p.total ? `<div class="nb-bars">${bars}</div>${relHtml}` : '<p class="nb-empty-line">보이는 범위 안의 관계가 없습니다.</p>'}</div>
        </div>`;
      profile.querySelector("[data-nb=pclose]").onclick = () => { clearPath(); selected = null; closeProfile(); requestDraw(); };
      profile.querySelector("[data-nb=pfocus]").onclick = () => zoomTo(p, 3.2);
      const unpin = profile.querySelector("[data-nb=punpin]");
      if (unpin) unpin.onclick = () => { p.fx = p.fy = null; sim.alpha(0.3).restart(); renderProfile(p); requestDraw(); };
      profile.querySelectorAll(".nb-rel[data-idx]").forEach((el) => {
        const o = people[Number(el.dataset.idx)];
        el.onclick = () => selectPerson(o, true);
        el.onmouseenter = () => { hovered = o; requestDraw(); };
        el.onmouseleave = () => { hovered = null; requestDraw(); };
      });
      profile.querySelectorAll(".nb-more").forEach((b) => { b.onclick = () => { b.parentElement.querySelectorAll(".nb-rel[hidden]").forEach((r) => { r.hidden = false; }); b.remove(); }; });
    }

    // ---------- 경로 강조(바깥에서 호출) ----------
    const byId = new Map(people.map((p) => [p.id, p]));
    function highlightPath(ids) {
      const chain = ids.map((id) => byId.get(id)).filter(Boolean);
      pathNodes = new Set(chain.map((p) => p.idx));
      pathPairs = chain.slice(1).map((p, i) => [chain[i].idx, p.idx]);
      requestDraw();
      return chain.length === ids.length; // 일부가 보이는 범위 밖이면 false
    }
    function clearPath() { if (pathNodes) { pathNodes = null; pathPairs = null; host.querySelector(".pass-path-note")?.classList.add("hidden"); } }

    // ---------- 크기·테마·정리 ----------
    function resize() {
      const rect = host.getBoundingClientRect();
      dpr = Math.min(root.devicePixelRatio || 1, 2);
      W = Math.max(1, rect.width); H = Math.max(1, rect.height);
      canvas.width = W * dpr; canvas.height = H * dpr;
      mini.width = MW * dpr; mini.height = MH * dpr;
      host.classList.toggle("nb-mid", W <= 820);
      host.classList.toggle("nb-narrow", W <= 560);
      layout();
      requestDraw();
    }
    const resizeObserver = new ResizeObserver(() => resize());
    resizeObserver.observe(host);
    const themeObserver = new MutationObserver(() => { readTheme(); if (selected) renderProfile(selected); requestDraw(); });
    themeObserver.observe(document.body, { attributeFilter: ["data-theme"] });
    const hintTimer = setTimeout(() => { const hint = host.querySelector(".nb-hint"); if (hint) hint.style.opacity = "0"; }, 6000);
    resize();
    fit(0);
    sel.call(zoom.scaleBy, 0.55);
    canvas.style.opacity = "0";
    requestAnimationFrame(() => {
      canvas.style.transition = "opacity .9s ease";
      canvas.style.opacity = "1";
      fit(1300);
    });

    return {
      highlightPath,
      clearPath,
      model,
      destroy() {
        destroyed = true;
        cancelAnimationFrame(frame);
        clearTimeout(hintTimer);
        sim.stop();
        sel.interrupt();
        sel.on(".zoom", null).on(".drag", null);
        resizeObserver.disconnect();
        themeObserver.disconnect();
        if (document.fullscreenElement === host) document.exitFullscreen?.();
      },
    };
  }

  root.GpassNebula = { CATS, groupCategory, buildModel, mount };
})(typeof window !== "undefined" ? window : globalThis);
