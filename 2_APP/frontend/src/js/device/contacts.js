// 휴대폰에 저장된 연락처를 읽는 곳(모바일 포팅 대비). 읽은 목록은 /contacts/sync로만 보낸다.
// 공급자 순서:
//   1. native    — 앱 껍데기가 주입하는 window.GpassNative.contacts (계약은 frontend/README.md "휴대폰 연락처")
//   2. capacitor — Capacitor 앱의 @capacitor-community/contacts 플러그인
//   3. picker    — 브라우저 Contact Picker API(Android 크롬). 사용자가 직접 고른 연락처만, 버튼을 눌렀을 때만
// native·capacitor는 처음 한 번 허용하면 연락처 화면을 열 때 자동으로 다시 동기화할 수 있다.
(function (root) {
  "use strict";

  const MAX_CONTACTS = 5000;

  // 서버 형식(/^[0-9+\-\s]{7,20}$/)에 맞게 다듬는다. 숫자가 7개 미만이면 버린다.
  function cleanPhone(raw) {
    const value = String(raw ?? "").replace(/[().]/gu, " ").replace(/[^\d+\-\s]/gu, "").replace(/\s+/gu, " ").trim();
    if (value.replace(/\D/gu, "").length < 7 || !/^[0-9+\-\s]{7,20}$/u.test(value)) return null;
    return value;
  }

  // [{ name, phones: [..] }] → [{ displayName, phone }] (번호 기준 중복 제거)
  function toEntries(people) {
    const seen = new Set();
    const entries = [];
    for (const person of people ?? []) {
      const name = String(person?.name ?? "").trim().slice(0, 64);
      for (const raw of person?.phones ?? []) {
        const phone = cleanPhone(raw);
        const key = phone?.replace(/\D/gu, "").replace(/^82/u, "0");
        if (!phone || seen.has(key)) continue;
        seen.add(key);
        entries.push(name ? { displayName: name, phone } : { phone });
        if (entries.length >= MAX_CONTACTS) return entries;
      }
    }
    return entries;
  }

  const capacitorPlugin = () => root.Capacitor?.isNativePlatform?.() ? root.Capacitor.Plugins?.Contacts ?? null : null;

  function provider() {
    if (typeof root.GpassNative?.contacts?.getAll === "function") return "native";
    if (capacitorPlugin()?.getContacts) return "capacitor";
    if (typeof root.navigator?.contacts?.select === "function") return "picker";
    return null;
  }

  // 권한을 묻고(필요하면) 연락처를 읽는다. 거부되면 오류.
  async function read() {
    const kind = provider();
    if (kind === "native") {
      const native = root.GpassNative.contacts;
      if (typeof native.requestPermission === "function" && !(await native.requestPermission())) throw new Error("연락처 권한이 거부되었습니다.");
      return toEntries(await native.getAll());
    }
    if (kind === "capacitor") {
      const plugin = capacitorPlugin();
      const permission = await plugin.requestPermissions?.();
      if (permission && permission.contacts && permission.contacts !== "granted") throw new Error("연락처 권한이 거부되었습니다.");
      const { contacts = [] } = await plugin.getContacts({ projection: { name: true, phones: true } });
      return toEntries(contacts.map((contact) => ({
        name: contact.name?.display ?? [contact.name?.family, contact.name?.given].filter(Boolean).join(""),
        phones: (contact.phones ?? []).map((phone) => phone.number),
      })));
    }
    if (kind === "picker") {
      const picked = await root.navigator.contacts.select(["name", "tel"], { multiple: true });
      return toEntries(picked.map((contact) => ({ name: contact.name?.[0], phones: contact.tel ?? [] })));
    }
    throw new Error("이 기기에서는 휴대폰 연락처를 읽을 수 없습니다.");
  }

  root.GpassDeviceContacts = { provider, canAutoSync: () => ["native", "capacitor"].includes(provider()), read, cleanPhone, toEntries };
})(typeof window !== "undefined" ? window : globalThis);
