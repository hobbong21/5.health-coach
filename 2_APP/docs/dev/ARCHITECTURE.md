# 전체 구조 설명서

Gpass가 어떤 부품으로 이루어져 있고, 요청 하나가 어디를 거쳐 처리되는지 설명합니다.
폴더 하나하나의 역할은 [폴더 지도](#폴더-지도)에, 실행 방법은 [루트 README](../../README.md)에 있습니다.

## 한눈에 보기

```
브라우저(또는 앱 WebView)
  │  HTML·CSS·JS ── frontend/dist (빌드 결과, 서버가 정적 파일로 제공)
  │  REST  /api/*      ── 쿠키 세션 또는 Bearer JWT
  │  Socket.IO  /  , /chat ── 실시간 메시지·입력 중·통화 신호
  ▼
backend/src/server.mjs  (Node.js 22, Express 5, 프로세스 하나)
  ├─ auth/       계정·로그인·토큰·요청 제한
  ├─ messenger/  Gpass 메신저(대화·메시지·읽음)와 1:1 음성 통화 신호
  ├─ pass/       Connect-pass 기능(관계·그룹·소식·증명서·포인트·고객센터·운영본 전용 서비스)
  ├─ graph/      관계 그래프 탐색(Memgraph, 없으면 SQLite 대체 저장소)
  ├─ delivery/   인증번호 메일·문자 발송
  └─ db/         SQLite 연결과 스키마(원본 데이터)
        │
        ├─ backend/data/gpass.sqlite   (원본 데이터, WAL)
        └─ Memgraph(선택)              (관계 그래프 사본, Cypher 탐색)
```

- **서버는 하나입니다.** API·실시간·정적 파일을 같은 프로세스가 제공합니다. 다중 인스턴스는 아직 지원하지 않습니다
  (요청 제한·통화 상태·Socket.IO 방이 메모리에 있음).
- **원본 데이터는 SQLite입니다.** Memgraph는 관계를 빠르게 탐색하려는 사본이며, 서버가 시작할 때 SQLite에서 다시 만듭니다.
  Memgraph가 없거나 멈추면 같은 인터페이스의 SQLite 대체 저장소로 계속 동작합니다(`/healthz`의 `graph` 값으로 확인).
- **프런트엔드는 번들러가 없습니다.** `frontend/src`의 파일을 `build.mjs`가 `dist`로 복사하고, 캐시를 피하려고 주소에 `?v=<해시>`를 붙입니다.

## 요청 하나가 처리되는 순서

1. `server.mjs`의 보안 헤더(helmet·CSP·Permissions-Policy) → 본문 크기 제한(기본 32KB, 사진·그래프 문서 경로만 600KB).
2. `/api`는 `auth/core.mjs`의 `sameOrigin`으로 **다른 출처의 브라우저 요청을 막습니다**(Origin 없는 앱 요청은 허용).
3. 라우터 순서: `auth/routes` → `pass/services` → `pass/social` → `pass/chat` → `pass/extras` → `pass/groups` → `messenger/messenger`.
4. 로그인이 필요한 경로는 `auth` 미들웨어가 쿠키(`gpass_session`) 또는 `Authorization: Bearer`를 `users` 행으로 바꿉니다.
5. 오류는 `{ statusCode, message, error: { code, message } }` 한 형식으로 돌려줍니다(두 클라이언트가 모두 읽음).
6. `/api`가 아닌 주소는 정적 파일. 옛 g-pass.site 화면 주소(`/self-id.html` 등)는 `/`로 보냅니다. `/login.html`과 약관 페이지는 같은 주소로 남습니다.

## 실시간

| 네임스페이스 | 쓰는 곳 | 하는 일 |
| --- | --- | --- |
| `/` | Gpass 웹 | 대화 방 참가, 새 메시지·삭제·읽음, 입력 중, 관계 변경 알림, 1:1 음성 통화 신호(WebRTC) |
| `/chat` | Connect-pass 클라이언트 | 같은 대화 데이터를 Connect-pass 이벤트 이름으로 |

메시지 쓰기·읽음·삭제는 `messenger.mjs`의 공용 함수 한 곳을 거치므로, 어느 API로 보내도 두 네임스페이스에 같은 이벤트가 나갑니다.
이벤트 목록은 [API.md](API.md#실시간-이벤트)에 있습니다.

## 관계 그래프

- 관계(`relations`)는 **상대가 수락해야** `confirmed`가 되고, 수락하면 반대 방향 행이 생깁니다. 탐색·증명서·포인트는 수락된 관계만 셉니다.
- 탐색은 `graph/index.mjs`가 담당합니다: 이웃, 확장, 최단 경로, 촌수(가족 관계 가중 최단 경로), 네트워크(사람+내 그룹).
- 깊이에는 서버 안전 상한(`graph/model.mjs`의 `GRAPH_LIMITS`)이 있습니다. 화면의 관계 성운은 **2단계로 고정**해 요청합니다.
- 1단계까지만 이메일을 보이고, 그 너머는 이름·사진만 담습니다(개인정보 규칙).

## 프런트엔드 실행 순서

`index.html`이 아래 순서로 스크립트를 불러옵니다(모두 `defer`, 전역 객체로 서로 연결).

| 순서 | 파일 | 내보내는 것 |
| --- | --- | --- |
| 1 | `/socket.io/socket.io.js` | `io` |
| 2 | `js/messenger/app.js` | 전역 함수 `api`, `showToast`, `safeText`, `avatarMarkup`, `setActiveView` …, 상태 `currentUser` |
| 3 | `vendor/d3.min.js` | `d3` (관계 성운 그림) |
| 4 | `js/device/id-ocr.js` | `GpassIdOcr` (신분증 글자 인식, 촬영 단계에서만 엔진을 불러옴) |
| 5 | `js/device/contacts.js` | `GpassDeviceContacts` (휴대폰 연락처) |
| 6 | `vendor/qrcode.js` → `js/pass/certificate-views.js` | `qrcode`(QR 생성) → `GpassCertificates` (증명서 카드·문서·고유 QR·인쇄, `/?verify=` 검증 창) |
| 7 | `js/pass/features.js` | `PassKit`(공용 도구), `PassViews`(화면 등록) |
| 8 | `js/pass/relation-nebula.js` | `GpassNebula` (관계 성운) |
| 9 | `js/pass/relations.js` | 관계 네트워크 화면 |
| 10 | `js/pass/services.js` | 헬스케어·공지·결제 화면(각각 독립 메뉴), 카카오 친구 |

화면은 `app.js`의 `renderWorkspaceView()`가 공통 머리글을 그리고 `PassViews[이름].mount(container)`에 본문을 맡깁니다.
카메라·그래프처럼 정리해야 하는 자원은 `PassKit.setCleanup(fn)`으로 등록하면 화면이 바뀔 때 해제됩니다.

## 개인정보와 보안 원칙(코드 전체 공통)

- 확인되지 않은 것을 사실처럼 보여 주지 않습니다(가짜 읽음·통계·인증 금지). 하지 못하는 일은 화면에 그렇게 적습니다.
- 전화번호는 가입자 확인에만 쓰고 연락처에는 해시만 저장합니다. 신분증 사진·주민번호 뒷자리는 서버로 보내지 않습니다.
- 사용자 입력은 `safeText()`(또는 각 모듈의 `escape`)로 이스케이프한 뒤 화면에 넣습니다. 외부 스크립트는 쓰지 않습니다(CSP `script-src 'self' 'wasm-unsafe-eval'`).
- 증명서는 Gpass 안의 관계 확인서이며 "법적 효력 없음"을 문서마다 표시합니다.

## 폴더 지도

```
Gpass_NEW/
├─ README.md                    시작 안내(취지·실행·문서 순서)
├─ package.json                 npm workspaces(frontend, backend)와 공용 명령
├─ Dockerfile, docker-compose.yml   이미지 빌드, 로컬 컨테이너 실행
├─ .github/workflows/           ci.yml(검사·테스트), deploy.yml(이미지·EC2 배포)
├─ deploy/                      운영 파일: ec2-deploy.sh, gpass.service(systemd), Caddyfile, docker-compose.yml, .env.example
├─ docs/                        설명서(색인: docs/README.md)
│  ├─ guide/                    사용자용: 화면별 사용 설명서
│  ├─ dev/                      개발자용: 구조(이 문서)·API·DB·QA
│  ├─ ops/                      운영자용: 배포·출시·g-pass.site 교체 계획
│  └─ history/                  기록: 결정, Connect-pass 분석, 초기 관찰
├─ frontend/                    웹 화면                                   → frontend/README.md
│  ├─ build.mjs, check.mjs      빌드(src→dist, vendor 복사, 해시), 구문 검사
│  └─ src/
│     ├─ index.html             메신저 앱 골격
│     ├─ login.html             카카오·구글 로그인 콜백(주소 고정)
│     ├─ privacy-policy.html, terms-of-service.html   약관(주소 고정)
│     ├─ css/app.css            전체 스타일(위: Gpass 기본, 아래: PASS 추가 구역)
│     └─ js/
│        ├─ messenger/app.js    메신저 본체
│        ├─ pass/               PASS 화면: features, relations, relation-nebula, certificate-views, services
│        ├─ device/             기기 기능: id-ocr(신분증 인식), contacts(휴대폰 연락처)
│        └─ pages/              단독 페이지용: oauth-callback, legal, i18n
└─ backend/                     API·실시간 서버                            → backend/README.md
   ├─ src/server.mjs            진입점
   ├─ src/{auth,messenger,pass,graph,delivery,db}/
   ├─ scripts/                  check(구문 검사), seed-demo(더미 50명), migrate-connect-pass(운영 데이터 이전)
   ├─ tests/                    실제 서버를 띄우는 계약 테스트 + 브라우저 모듈 순수 함수 테스트
   └─ data/                     로컬 SQLite(git 제외)
```
