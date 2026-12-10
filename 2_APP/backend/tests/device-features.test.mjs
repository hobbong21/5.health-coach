// 브라우저 전용 모듈의 순수 함수 검사: 신분증 글자 해석(id-ocr.js), 휴대폰 연락처 정리(device-contacts.js).
// 두 파일은 일반 스크립트라 vm에서 실행하고 전역에 붙은 객체를 꺼내 쓴다.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

async function loadScript(name) {
  const context = vm.createContext({ URL });
  vm.runInContext(await readFile(new URL(`../../frontend/src/js/${name}`, import.meta.url), "utf8"), context);
  return context;
}
const { GpassIdOcr } = await loadScript("device/id-ocr.js");
const { GpassDeviceContacts } = await loadScript("device/contacts.js");
const plain = (value) => JSON.parse(JSON.stringify(value));

test("주민등록증: 한자 이름·주민번호 앞 7자리에서 이름·생년월일·성별", () => {
  const text = "주민등록증\n홍길동 (洪吉東)\n900315-1234567\n서울특별시 종로구 세종대로 209\n2020.1.2.\n서울특별시 종로구청장";
  assert.deepEqual(plain(GpassIdOcr.parseIdText(text, "idcard")), { name: "홍길동", birth: "900315", gender: "male" });
});

test("주민등록증: 띄어 읽힌 이름, 숫자에 섞인 O·l, 2000년대 여성(4)", () => {
  const text = "주 민 등 록 증\n김 영 희\nO5O7l2 - 4******\n부산광역시 해운대구";
  assert.deepEqual(plain(GpassIdOcr.parseIdText(text, "idcard")), { name: "김영희", birth: "050712", gender: "female" });
});

test("운전면허증: 제목·지명을 이름으로 오인하지 않음", () => {
  const text = "자동차운전면허증\n11-20-123456-78\n이순신\n850228-2000000\n경기도 수원시\n서울경찰청장";
  assert.deepEqual(plain(GpassIdOcr.parseIdText(text, "driver")), { name: "이순신", birth: "850228", gender: "female" });
});

test("여권: 기계판독줄에서 생년월일·성별, 한글 이름이 없으면 로마자 이름", () => {
  const text = "REPUBLIC OF KOREA\nPMKORHONG<<GILDONG<<<<<<<<<<<<<<<<<<<<<<<<<\nM123456784KOR9003151M3001012<<<<<<<<<<<<<<04";
  assert.deepEqual(plain(GpassIdOcr.parseIdText(text, "passport")), { name: "HONG GILDONG", birth: "900315", gender: "male" });
});

test("실제 인식 결과(한자 오인식, 구청장→구정장)에서도 이름을 고름", () => {
  // 헤드리스 크롬에서 가짜 주민등록증 그림을 인식한 원문 그대로
  const text = "주민등록증\n홍길동 (※좀로)\n900315-1234567\n서울특별시 종로구 세종대로 209\n2020. 1. 2.\n서울특별시 종로구정장\n";
  assert.deepEqual(plain(GpassIdOcr.parseIdText(text, "idcard")), { name: "홍길동", birth: "900315", gender: "male" });
  // 한자 없이 지명 줄만 따로 읽혀도 주민번호 바로 위의 이름이 이긴다
  assert.equal(GpassIdOcr.parseIdText("주민등록증\n김민구\n010203-3000000\n종로구\n", "idcard").name, "김민구");
});

test("없는 날짜(13월·2월 30일)는 생년월일로 쓰지 않음", () => {
  assert.equal(GpassIdOcr.parseIdText("901315-1234567").birth, null);
  assert.equal(GpassIdOcr.parseIdText("900230-1234567").birth, null);
  assert.deepEqual(plain(GpassIdOcr.parseIdText("")), { name: null, birth: null, gender: null });
});

test("결과에는 주민번호 뒷자리가 남지 않음", () => {
  const result = GpassIdOcr.parseIdText("홍길동\n900315-1234567");
  assert.ok(!JSON.stringify(result).includes("234567"));
});

test("연락처 정리: 서버 형식 맞춤, 번호 기준 중복 제거, 짧은 번호 제외", () => {
  assert.equal(GpassDeviceContacts.cleanPhone("(010) 1234.5678"), "010 1234 5678");
  assert.equal(GpassDeviceContacts.cleanPhone("+82 10-1234-5678"), "+82 10-1234-5678");
  assert.equal(GpassDeviceContacts.cleanPhone("112"), null);
  const entries = GpassDeviceContacts.toEntries([
    { name: "홍길동", phones: ["010-1234-5678", "+82 10-1234-5678", "02-123-4567"] },
    { name: "", phones: ["010 9999 0000", "abc"] },
  ]);
  assert.deepEqual(plain(entries), [
    { displayName: "홍길동", phone: "010-1234-5678" },
    { displayName: "홍길동", phone: "02-123-4567" },
    { phone: "010 9999 0000" },
  ]);
});

const { GpassNebula } = await loadScript("pass/relation-nebula.js");
test("관계 성운 모델: 분류·소속 그룹·대표 분류·점선(대기)", () => {
  const data = {
    nodes: [
      { id: "me", type: "person", hop: 0, isMe: true, name: "본인" },
      { id: "mom", type: "person", hop: 1, name: "엄마" },
      { id: "boss", type: "person", hop: 1, name: "팀장" },
      { id: "climb", type: "person", hop: 2, name: "산악회원" },
      { id: "wait", type: "person", hop: null, pendingOnly: true, name: "대기" },
      { id: "g1", type: "group", hop: 1, name: "주말 등산회", kind: "동호회", members: 3 },
    ],
    edges: [
      { type: "relation", source: "me", target: "mom", category: "family", label: "부모", verified: true },
      { type: "relation", source: "me", target: "boss", category: "work", label: "팀장", verified: true },
      { type: "relation", source: "me", target: "wait", category: "friend", label: "친구", verified: false, outgoing: true },
      { type: "member", source: "me", target: "g1" },
      { type: "member", source: "climb", target: "g1" },
      { type: "member", source: "boss", target: "g1" },
    ],
  };
  const model = GpassNebula.buildModel(data, "me");
  const by = (id) => model.people.find((p) => p.id === id);
  assert.equal(model.me.name, "나");
  assert.equal(by("mom").primary, "family");
  assert.equal(by("boss").primary, "work", "관계 분류(직장)가 그룹(동호회)과 같은 점수면 순서상 먼저인 직장");
  assert.equal(by("climb").primary, "friend");
  assert.equal(by("climb").home.name, "주말 등산회", "소속 그룹이 배치 기준");
  assert.equal(by("mom").home.synthetic, true, "그룹 없는 사람은 분류별 묶음");
  assert.equal(by("wait").hop, null);
  assert.equal(model.links.find((l) => by("wait").idx === l.target).verified, false);
  assert.equal(GpassNebula.groupCategory("회사 동기"), "work");
  assert.equal(GpassNebula.groupCategory("3학년 2반"), "class");
  assert.equal(GpassNebula.groupCategory("우리 집안"), "family");
  assert.equal(GpassNebula.groupCategory("아무거나"), "other");
});
