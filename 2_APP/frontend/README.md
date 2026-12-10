# Gpass frontend

브라우저에서 그대로 실행되는 바닐라 HTML/CSS/JS 웹 화면입니다. 프레임워크·번들러·트랜스파일러가 없습니다.
`backend`가 이 폴더를 정적 파일로 제공하고, 모든 데이터는 `/api`와 Socket.IO로 백엔드에서 가져옵니다.
전체 구조는 [docs/dev/ARCHITECTURE.md](../docs/dev/ARCHITECTURE.md), 화면 사용법은 [docs/guide/USER_GUIDE.md](../docs/guide/USER_GUIDE.md)에 있습니다.

## 개발 취지와 규칙

1. **기본 디자인은 건드리지 않는다.** 텔레그램 웹 스타일의 로그인, 대화 목록, 스레드, 말풍선, 통화 화면, 설정 레이아웃이 기준이다.
   새 기능은 기존 컴포넌트(`workspace-header`, `monitor-section`, `setting-row`, `contact-card`, `inbox-tab`, `metric-card` 등)를 재사용해 **추가**한다.
   새 클래스가 꼭 필요하면 `css/app.css` 아래쪽 PASS 구역에만 기존 색 토큰(`var(--primary)` 등)으로 쓴다.
   예외: 소유자가 디자인을 직접 준 관계 성운(`.nb-*`)과 실제 증명서 모양을 따른 증명서 문서(`.cert-*`).
2. **데이터는 서버에만 저장한다.** `localStorage`는 테마, 표시 설정, 기기 ID, 연락처 자동 동기화 여부처럼 이 브라우저 전용 값에만 쓴다.
3. **사실만 표시한다.** 읽음(✓✓)은 서버 읽음 커서, 인증(✓)은 상대가 수락한 관계, 포인트는 서버 계산 값만 쓴다.
   웹에서 할 수 없는 일(전화 차단, 문자 발송)은 화면 안내문에 그렇다고 적는다. 증명서에는 "법적 효력 없음"을 표시한다.
4. **글자와 아이콘도 기존 단계만 쓴다.** 글꼴은 Noto Sans KR 하나, 크기·굵기는 기존 화면이 쓰는 값만 쓴다.
   컬러 이모지 대신 선 SVG 아이콘을 `js/pass/features.js`의 `ICONS`·`STAGE_ICONS`에 추가해 쓴다.
5. **사용자 입력은 항상 이스케이프**(`safeText()` 또는 모듈의 `escape`)한 뒤 `innerHTML`에 넣는다. 외부 스크립트는 쓰지 않는다
   (CSP `script-src 'self' 'wasm-unsafe-eval'`). 라이브러리(d3, tesseract.js, qrcode-generator)는 빌드가 `node_modules`에서 `dist/vendor/`로 복사한다.

## 파일

```
frontend/
├─ build.mjs                 src → dist 복사, vendor 복사(d3·tesseract), index.html 자산 주소에 ?v=<내용 해시>
├─ check.mjs                 src/js 아래 모든 .js 구문 검사
└─ src/
   ├─ index.html             메신저 앱 골격(로그인, 대화 목록·스레드·작업 영역·정보 패널, 대화 상자, 통화 오버레이)
   ├─ login.html             카카오·구글 로그인 콜백(주소 고정)
   ├─ privacy-policy.html, terms-of-service.html   약관(주소 고정)
   ├─ css/app.css            전체 스타일(위: Gpass 기본, 아래: PASS 추가 구역·관계 성운·증명서)
   └─ js/
      ├─ messenger/app.js    메신저 본체: API 도우미, 로그인 모드, 대화 목록·스레드, 실시간, 통화(WebRTC), 설정·연락처
      ├─ device/id-ocr.js    신분증 글자 인식(window.GpassIdOcr): 기기 안 tesseract.js, 이름·생년월일·성별 해석
      ├─ device/contacts.js  휴대폰 연락처(window.GpassDeviceContacts): 네이티브 브리지 → Capacitor → Contact Picker
      ├─ pass/certificate-views.js  증명서 카드·문서·고유 QR·한 장 인쇄·QR 검증 창(window.GpassCertificates, vendor/qrcode.js)
      ├─ pass/features.js    PASS 화면 대부분: 소식, MY ID(본인 카드·증명서·QR), 포인트, 고객센터, 설정›보안, 연락처›번호로 찾기 + 공용 도구 PassKit
      ├─ pass/relation-nebula.js    관계 성운 그림(window.GpassNebula, d3). 소유자 디자인 관계그래프UI.html을 역설계
      ├─ pass/relations.js   관계 네트워크 화면: 네트워크(성운, 2단계 고정)·가족·친구·관계·그룹·관계 종류 탭
      ├─ pass/services.js    헬스케어(건강정보·유전 상담)·공지·결제 화면(각각 독립 메뉴), 연락처›카카오 친구
      └─ pages/              단독 페이지용: oauth-callback.js(login.html), legal.js·i18n.js(약관)
```

`index.html`의 스크립트 순서와 각 파일이 내보내는 전역 객체는 [ARCHITECTURE.md](../docs/dev/ARCHITECTURE.md#프런트엔드-실행-순서)에 있습니다.
`js/pass/*.js`는 `app.js`의 전역 함수(`api`, `showToast`, `safeText`, `avatarMarkup`, `resizeImageToDataUrl`, `deviceId`,
`setActiveView`, `selectChat`, `refreshConversations`)와 전역 상태(`currentUser`, `activeView`)를 사용합니다.
인식 엔진(`vendor/tesseract/`, 약 5.5MB)은 신분증 촬영 단계에서만 불러옵니다.

### 휴대폰 연락처 (모바일 앱 포팅용 계약)

웹 화면을 앱(WebView)에 넣을 때 아래 둘 중 하나를 제공하면 연락처 화면에 "휴대폰 연락처 불러오기"가 나타나고,
사용자가 한 번 불러온 뒤에는 화면을 열 때 6시간마다 자동으로 다시 맞춥니다.

1. 직접 만든 브리지 — 페이지가 뜨기 전에 주입:
   ```js
   window.GpassNative = { contacts: {
     requestPermission: async () => true | false,          // 선택. false면 "권한 거부"
     getAll: async () => [{ name: "홍길동", phones: ["010-1234-5678"] }],
   } };
   ```
2. Capacitor 앱 — `@capacitor-community/contacts` 플러그인을 설치하면 그대로 인식(`getContacts({ projection: { name, phones } })`).

둘 다 없고 Android 크롬이면 Contact Picker(사용자가 고른 연락처만)로, 그 밖에는 직접 입력으로 동작합니다.
읽은 번호는 `/contacts/sync`로 1000명씩 보내며, 서버는 가입자 확인에만 쓰고 해시로만 저장합니다.

## 화면 지도

| 진입 | 화면 | 파일 | 사용하는 API |
| --- | --- | --- | --- |
| 로그인 | 비밀번호·새 계정·인증번호·간편번호·비밀번호 찾기·카카오/구글 | `messenger/app.js`, `pages/oauth-callback.js` | `/auth/*` |
| 대화 목록·스레드 | 메시지, 읽음, 입력 중, 오른쪽 클릭 삭제, 1:1 통화 | `messenger/app.js` | `/conversations*`, `DELETE /chat/messages/:id`, 소켓 |
| 메뉴 › 연락처 | 1:1 상대, 전화번호·휴대폰 연락처로 찾기, 카카오 친구 | `messenger/app.js`, `pass/features.js`, `device/contacts.js`, `pass/services.js` | `/contacts*`, `/contacts/kakao-friends` |
| 메뉴 › 소식 | 글쓰기(공개 범위·사진), 필터, 좋아요, 댓글 | `pass/features.js` | `/posts*` |
| 메뉴 › 관계 네트워크 | 받은 요청, 관계 성운(2단계), 가계도, 친구·관계, 그룹, 관계 종류 | `pass/relations.js`, `pass/relation-nebula.js` | `/relations*`, `/graph/network?depth=2&pending=1`, `/graph/path`, `/graph/kinship`, `/groups*`, `/relation-types` |
| 메뉴 › 내 신분 카드 · 증명서 | 본인 카드(직접 입력·신분증 촬영 자동 인식), 증명서 발급·카드(고유 QR)·상세(문서·인원·그룹 채팅)·인쇄·삭제, QR 읽기 | `pass/features.js`, `device/id-ocr.js`, `pass/certificate-views.js` | `/self-id`, `/certificates*` |
| 메뉴 › 포인트 · 신뢰 정원 | 단계, 레벨, 뱃지, 적립 내역 | `pass/features.js` | `GET /points` |
| 메뉴 › 헬스케어 | 건강정보, 유전 상담(탭) | `pass/services.js` | `/health`, `/genetics/*` |
| 메뉴 › 공지 | 공지 목록, 관리자 공지 작성·삭제 | `pass/services.js` | `/notices` |
| 메뉴 › 결제 | 결제 시험, 결제 내역 | `pass/services.js` | `/payments*` |
| 메뉴 › 고객센터 | 문의 작성, 내역 | `pass/features.js` | `/support` |
| 메뉴 › 설정 | 프로필, 화면, 알림·개인정보(표시용), 보안 | `messenger/app.js`, `pass/features.js` | `/users/me`, `/auth/pin/setup`, `/auth/sessions*`, `/trust/me` |

## 새 화면을 붙이는 법

1. `index.html`의 `#main-menu`에 `<button class="menu-item rail-button" data-view="이름">`을 추가한다(기존 항목과 같은 SVG 스타일).
2. `js/pass/features.js` 맨 아래 `window.PassViews`에 `이름: { title, subtitle, mount(container) }`를 등록한다
   (화면이 크면 `js/pass/새파일.js`를 만들고 `relations.js`처럼 `PassViews`에 자신을 등록).
   `app.js`의 `renderWorkspaceView()`가 공통 머리글을 그리고 `mount()`에 본문 컨테이너를 넘긴다.
3. 새 파일은 `index.html`의 `<script defer>`와 `build.mjs`의 `assets`(캐시 해시) 두 곳에 더한다. 구문 검사는 자동으로 포함된다.
4. `css/app.css` 추가 구역에 `.messenger-view[data-view="이름"]` 규칙을 두 곳(데스크톱 표시, 760px 이하 모바일에서 목록 숨김)에 더한다.
5. 카메라·그래프처럼 해제가 필요한 자원은 `setCleanup(fn)`으로 등록한다. 화면이 바뀌면(`data-view` 변경) 자동으로 해제된다.

## 실행과 확인

```powershell
npm run build -w frontend   # src → dist
npm run check -w frontend   # 구문 검사
```

브라우저 모듈의 순수 함수(신분증 해석, 연락처 정리, 관계 성운 모델)는 `backend/tests/device-features.test.mjs`가 검사합니다.
화면 자체의 자동 테스트는 없습니다. 화면을 고쳤다면 루트에서 `npm start` 후 [docs/dev/QA.md](../docs/dev/QA.md)의 체크리스트로 확인하세요.
화면을 확인할 데이터가 필요하면 `npm run seed:demo`로 가짜 인물 50명을 넣습니다.

## 알려진 한계

- 760px 이하 폭에서는 기존 디자인 규칙(`.call-action { display: none }`)으로 통화 버튼이 숨겨진다(디자인 불변 원칙으로 유지 중).
- QR 읽기는 `BarcodeDetector`를 지원하는 브라우저(Chrome·Edge)에서만 동작한다.
- 신분증 자동 인식은 사진 품질(반사·기울기)에 따라 틀리거나 비울 수 있다. 그래서 항상 확인·수정 단계를 거친다. 실물 신분증 인식률은 아직 측정하지 않았다.
- 휴대폰 연락처 자동 동기화는 앱(네이티브 브리지·Capacitor)에서만 동작한다. 앱은 아직 없고 계약만 준비돼 있다.
- 관계 성운은 사람 수천 명 규모에서 성능을 확인하지 않았다(원본 디자인은 1,400명 기준).
- 대화 고정·알림 끔은 탭 메모리에만 있고, 알림·개인정보 설정은 표시용 값이다.
