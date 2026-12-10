// 증명서 문서 모양(MY ID › 발급한 증명서). 실제 증명서의 구성 요소를 따른다:
//   가족증 = 가족관계증명서 형식(발행번호 · 구분/성명/출생연월일/성별 표 · 증명 문구 · 발급일 · 진위 확인 정보)
//   학급증 = 재학·학급 확인서 형식(학급명 · 역할/성명 표 · 확인 문구)
//   동호회증 = 회원증 카드(사진 · 회원번호 · 발급일) + 회원 명부
// 정부 서식·직인·기관명은 흉내 내지 않는다. 모든 문서에 "Gpass 발급 · 법적 효력 없음"을 표시한다(소유자 결정 2026-10-19).
// 다른 구성원의 생년월일·성별은 개인정보라 싣지 않고, 본인 칸만 본인 카드(Self ID)에서 채운다.
// 증명서마다 고유 QR(검증 링크 /?verify=<증명서 id>)을 넣는다. 검증 창은 진위·종류·발급일·인원 수만 보여 준다(이름 없음).
// card(): 발급한 증명서 목록의 카드, render(): 문서, verifyFromUrl(): QR로 들어왔을 때 검증 창.
(function (root) {
  "use strict";

  const KIND_CODE = { family: "F", class: "S", club: "C", company: "W" };
  const escape = (value) => String(value ?? "").replace(/[&<>"']/gu, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (iso) => { const d = new Date(iso); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; };
  const longDate = (iso) => { const d = new Date(iso); return `${d.getFullYear()}년 ${pad(d.getMonth() + 1)}월 ${pad(d.getDate())}일`; };
  const dotDate = (iso) => (iso ? (() => { const d = new Date(iso); return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}.`; })() : "—");
  const birthText = (yymmdd) => (yymmdd ? `${yymmdd.slice(0, 2)}년 ${yymmdd.slice(2, 4)}월 ${yymmdd.slice(4, 6)}일` : "—");

  // 발행번호: 서버가 준 값(GP-<종류>-<발급일 한국 시간>-<id 앞 8자>), 없으면 같은 규칙으로 만든다.
  const serialOf = (cert) => cert.serial ?? `GP-${KIND_CODE[cert.kind] ?? "X"}-${ymd(cert.issuedAt)}-${String(cert.id).replace(/-/gu, "").slice(0, 8).toUpperCase()}`;
  const shortDid = (did) => (did ? `${did.slice(0, 18)}…${did.slice(-6)}` : null);

  const mark = '<span class="cert-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';
  const seal = (label) => `<span class="cert-seal" aria-hidden="true"><b>GPASS</b><small>${escape(label)}</small></span>`;
  // ---------- 고유 QR: 검증 링크 ----------
  const verifyUrl = (cert) => `${root.location?.origin ?? ""}/?verify=${encodeURIComponent(cert.id)}`;
  function qr(text, label) {
    if (typeof root.qrcode !== "function") return "";
    const code = root.qrcode(0, "M");
    code.addData(text);
    code.make();
    return `<span class="cert-qr" role="img" aria-label="${escape(label)}">${code.createSvgTag({ cellSize: 4, margin: 2, scalable: true })}</span>`;
  }
  const certQr = (cert) => qr(verifyUrl(cert), `${cert.customTitle || cert.title} 검증 QR 코드`);
  const qrBlock = (cert) => `<div class="cert-qr-block">${certQr(cert)}<small>QR로 진위 확인<br />${escape(serialOf(cert))}</small></div>`;

  const notice = (cert) => `<p class="cert-legal">진위 확인: 발행번호${cert.did ? ` · DID ${escape(shortDid(cert.did))}` : ""} · 이 문서는 Gpass 서비스 안에서 서로 수락한 관계를 보여 주는 확인서이며, 법적 효력이 있는 공문서가 아닙니다.</p>`;

  function selfRow(cert, selfId) {
    const me = cert.members.find((m) => m.relation === "본인") ?? { name: selfId?.name ?? "본인" };
    return { name: selfId?.name ?? me.name, birth: selfId?.birth ?? null, gender: selfId ? (selfId.gender === "female" ? "여" : "남") : "—" };
  }
  const others = (cert) => cert.members.filter((m) => m.relation !== "본인");

  function familyDoc(cert, selfId) {
    const me = selfRow(cert, selfId);
    return `<article class="cert-doc cert-paper" data-cert="${escape(cert.id)}">
      <header class="cert-head">${mark}<span class="cert-serial">발행번호 ${escape(serialOf(cert))}</span></header>
      <h3 class="cert-title">가족관계 확인서</h3>
      <p class="cert-subtitle">Gpass 상호 인증 기반${cert.customTitle ? ` · ${escape(cert.customTitle)}` : ""}</p>
      <table class="cert-table">
        <caption>본인</caption>
        <thead><tr><th>구분</th><th>성명</th><th>출생연월일</th><th>성별</th><th>확인 근거</th></tr></thead>
        <tbody><tr><td>본인</td><td>${escape(me.name)}</td><td>${escape(birthText(me.birth))}</td><td>${escape(me.gender)}</td><td>${selfId ? "본인 카드(본인 입력)" : "—"}</td></tr></tbody>
      </table>
      <table class="cert-table">
        <caption>가족</caption>
        <thead><tr><th>구분</th><th>성명</th><th>출생연월일</th><th>성별</th><th>상호 인증일</th></tr></thead>
        <tbody>${others(cert).map((m) => `<tr><td>${escape(m.relation || "가족")}</td><td>${escape(m.name)}</td><td class="cert-muted">비공개</td><td class="cert-muted">비공개</td><td>${escape(dotDate(m.confirmedAt))}</td></tr>`).join("")}</tbody>
      </table>
      <p class="cert-statement">위 사람들은 Gpass에서 서로 가족 관계를 수락하였음을 확인합니다.</p>
      <footer class="cert-foot"><span class="cert-date">${escape(longDate(cert.issuedAt))}</span><span class="cert-issuer">Gpass 관계 인증${seal("관계 인증")}</span>${qrBlock(cert)}</footer>
      <p class="cert-note">다른 구성원의 생년월일·성별은 개인정보 보호를 위해 싣지 않습니다. 본인 칸은 본인 카드에 입력한 값입니다.</p>
      ${notice(cert)}
    </article>`;
  }

  function classDoc(cert, selfId) {
    const me = selfRow(cert, selfId);
    const name = cert.customTitle || "학급";
    return `<article class="cert-doc cert-paper" data-cert="${escape(cert.id)}">
      <header class="cert-head">${mark}<span class="cert-serial">발행번호 ${escape(serialOf(cert))}</span></header>
      <h3 class="cert-title">학급 구성원 확인서</h3>
      <p class="cert-subtitle">Gpass 상호 인증 기반</p>
      <dl class="cert-fields"><div><dt>학급(모임)명</dt><dd>${escape(name)}</dd></div><div><dt>신청인</dt><dd>${escape(me.name)}</dd></div><div><dt>확인 인원</dt><dd>${cert.members.length}명</dd></div><div><dt>발급일</dt><dd>${escape(dotDate(cert.issuedAt))}</dd></div></dl>
      <table class="cert-table">
        <thead><tr><th>번호</th><th>역할</th><th>성명</th><th>상호 인증일</th></tr></thead>
        <tbody>${cert.members.map((m, i) => `<tr><td>${i + 1}</td><td>${escape(m.relation === "본인" ? "신청인" : m.relation || "구성원")}</td><td>${escape(m.relation === "본인" ? me.name : m.name)}</td><td>${m.relation === "본인" ? "—" : escape(dotDate(m.confirmedAt))}</td></tr>`).join("")}</tbody>
      </table>
      <p class="cert-statement">위 사람들은 「${escape(name)}」의 구성원으로서 Gpass에서 서로 관계를 수락하였음을 확인합니다.</p>
      <footer class="cert-foot"><span class="cert-date">${escape(longDate(cert.issuedAt))}</span><span class="cert-issuer">Gpass 관계 인증${seal("학급 확인")}</span>${qrBlock(cert)}</footer>
      ${notice(cert)}
    </article>`;
  }

  function clubDoc(cert, selfId) {
    const me = selfRow(cert, selfId);
    const club = cert.customTitle || "동호회";
    const photo = cert.customImage ? `<img src="${escape(cert.customImage)}" alt="" />` : `<span>${escape([...me.name].slice(-2).join(""))}</span>`;
    return `<article class="cert-doc cert-club" data-cert="${escape(cert.id)}">
      <div class="cert-card">
        <div class="cert-card-band">${mark}<b>${escape(club)}</b><small>MEMBER CARD</small></div>
        <div class="cert-card-body">
          <div class="cert-card-photo">${photo}</div>
          <dl><div><dt>성명</dt><dd>${escape(me.name)}</dd></div><div><dt>회원번호</dt><dd>${escape(serialOf(cert))}</dd></div>
            <div><dt>인증 회원</dt><dd>${cert.members.length}명</dd></div><div><dt>발급일</dt><dd>${escape(dotDate(cert.issuedAt))}</dd></div></dl>
        </div>
        <div class="cert-card-foot"><span>Gpass 상호 인증 회원증 · 법적 효력 없음</span><span class="cert-card-qr">${certQr(cert)}</span></div>
      </div>
      <table class="cert-table">
        <caption>회원 명부</caption>
        <thead><tr><th>번호</th><th>성명</th><th>관계</th><th>상호 인증일</th></tr></thead>
        <tbody>${cert.members.map((m, i) => `<tr><td>${i + 1}</td><td>${escape(m.relation === "본인" ? me.name : m.name)}</td><td>${escape(m.relation === "본인" ? "본인" : m.relation || "회원")}</td><td>${m.relation === "본인" ? "—" : escape(dotDate(m.confirmedAt))}</td></tr>`).join("")}</tbody>
      </table>
      ${notice(cert)}
    </article>`;
  }

  // 증명서 한 장의 HTML. selfId: GET /self-id의 selfId(없으면 null)
  function render(cert, selfId) {
    if (cert.kind === "family") return familyDoc(cert, selfId);
    if (cert.kind === "class") return classDoc(cert, selfId);
    return clubDoc(cert, selfId);
  }

  // ---------- 목록 카드 ----------
  const KIND_STYLE = {
    family: { doc: "가족관계 확인서", label: "가족증", color: "#e26d85", deep: "#b8445f" },
    class: { doc: "학급 구성원 확인서", label: "학급증", color: "#4c7fe8", deep: "#2f57b8" },
    club: { doc: "회원증", label: "동호회증", color: "#e89a2e", deep: "#c4651d" },
    company: { doc: "재직 확인서", label: "사원증", color: "#2ba57a", deep: "#1c7a59" },
  };
  const initials = (name) => { const chars = [...String(name ?? "?")]; return chars.length > 2 ? chars.slice(1, 3).join("") : chars.join(""); };
  function card(cert, selfId) {
    const style = KIND_STYLE[cert.kind] ?? KIND_STYLE.club;
    const me = selfRow(cert, selfId);
    const people = cert.members.map((m) => (m.relation === "본인" ? me.name : m.name));
    const faces = people.slice(0, 5).map((name, i) => `<i style="z-index:${10 - i}">${escape(initials(name))}</i>`).join("") + (people.length > 5 ? `<i class="is-more">+${people.length - 5}</i>` : "");
    return `<button class="cert-wallet" type="button" data-action="open-cert" data-id="${escape(cert.id)}" style="--cert-c:${style.color};--cert-d:${style.deep}" aria-label="${escape(`${cert.customTitle || style.label} 열기`)}">
      <span class="cert-wallet-band">${mark}<b>${escape(style.label)}</b><small>${escape(style.doc)}</small></span>
      <span class="cert-wallet-body">
        <span class="cert-wallet-main"><strong>${escape(cert.customTitle || style.label)}</strong>
          <span class="cert-wallet-faces" aria-hidden="true">${faces}</span>
          <small>구성원 ${cert.members.length}명 · 모두 상호 수락</small>
          <small>${escape(dotDate(cert.issuedAt))} 발급 · ${escape(serialOf(cert))}</small></span>
        ${certQr(cert)}
      </span>
      <span class="cert-wallet-foot"><span>Gpass 상호 인증 · 법적 효력 없음</span><b>열기 →</b></span>
    </button>`;
  }

  // ---------- QR로 들어왔을 때: 진위 확인 창 ----------
  const KIND_NAME = { family: "가족증", class: "학급증", club: "동호회증", company: "사원증" };
  async function verifyFromUrl() {
    const params = new URLSearchParams(root.location.search);
    const id = params.get("verify");
    if (!id) return;
    params.delete("verify");
    try { root.history.replaceState({}, document.title, `${root.location.pathname}${params.size ? `?${params}` : ""}`); } catch { /* 무시 */ }
    let result = { valid: false };
    try {
      const response = await fetch(`/api/certificates/${encodeURIComponent(id)}/verify`, { credentials: "same-origin" });
      result = await response.json();
    } catch { result = { valid: false, offline: true }; }
    const dialog = document.createElement("dialog");
    dialog.className = "cert-verify";
    dialog.innerHTML = result.valid
      ? `<div class="cert-verify-head is-valid"><span>✓</span><div><strong>Gpass가 발급한 증명서입니다</strong><small>서로 수락한 관계로 발급된 확인서가 실제로 있습니다.</small></div></div>
        <dl><div><dt>종류</dt><dd>${escape(KIND_NAME[result.kind] ?? result.title)}</dd></div><div><dt>발행번호</dt><dd>${escape(result.serial)}</dd></div>
          <div><dt>발급일</dt><dd>${escape(longDate(result.issuedAt))}</dd></div><div><dt>구성원</dt><dd>${Number(result.memberCount) || 0}명(이름은 표시하지 않음)</dd></div>
          <div><dt>전자 서명</dt><dd>${result.hasVc ? "VC 서명 있음" : "없음"}</dd></div></dl>
        <p>법적 효력이 있는 공문서가 아니라 Gpass 안의 관계 확인서입니다.</p>`
      : `<div class="cert-verify-head"><span>!</span><div><strong>${result.offline ? "검증 서버에 연결하지 못했습니다" : "확인되지 않는 증명서입니다"}</strong><small>${result.offline ? "잠시 후 다시 QR을 찍어 주세요." : "삭제됐거나 Gpass가 발급하지 않은 증명서입니다."}</small></div></div>`;
    dialog.insertAdjacentHTML("beforeend", '<form method="dialog"><button class="save-button" type="submit">닫기</button></form>');
    dialog.addEventListener("close", () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
  }
  if (root.document) root.addEventListener("DOMContentLoaded", () => { verifyFromUrl().catch(() => {}); });

  // 한 장만 인쇄(브라우저 인쇄 창 → PDF 저장 가능). 인쇄용 CSS가 나머지 화면을 숨긴다.
  function print(id) {
    const doc = document.querySelector(`.cert-doc[data-cert="${CSS.escape(id)}"]`);
    if (!doc) return;
    doc.classList.add("is-printing");
    document.body.classList.add("is-printing-cert");
    const done = () => { doc.classList.remove("is-printing"); document.body.classList.remove("is-printing-cert"); root.removeEventListener("afterprint", done); };
    root.addEventListener("afterprint", done);
    root.print();
    setTimeout(done, 1000); // afterprint가 없는 브라우저 대비
  }

  root.GpassCertificates = { render, card, print, serialOf, verifyUrl, qr };
})(typeof window !== "undefined" ? window : globalThis);
