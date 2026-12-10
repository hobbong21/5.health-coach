# Connect-pass 기능 분석 (Gpass_NEW 통합 기준 자료)

- 분석 대상: `rea-main/1.Connect-pass-main` (git `c70d1ee Initial commit`)
- 분석 방법: 소스 정적 분석(백엔드 컨트롤러·서비스·Prisma 스키마 전부, 프런트 페이지·공용 lib의 API 호출과 저장소 키).
  서버를 실행하거나 실제 계정으로 동작을 관찰하지는 않았다.
- 표기: **[관찰]** 코드에서 직접 확인 / **[도출]** 관찰에서 논리적으로 따라 나옴 / **[미확인]** 근거 없음 또는 문서 주장만 있음

## 1. 구성

| 영역 | 기술 | 근거 |
| --- | --- | --- |
| 백엔드 | NestJS 10, Prisma 5, SQLite(개발)/MariaDB(운영), Socket.IO(`/chat` 네임스페이스), JWT(passport-jwt), bcrypt, throttler(1초 5회·1분 100회) | [관찰] `backend/package.json`, `app.module.ts` |
| 프런트 | 멀티 페이지 정적 HTML(13개) + 공용 lib 7개, Cytoscape(CDN), jsQR(스캐너) | [관찰] `frontend/` |
| 배포 | Dockerfile → GHCR(`ghcr.io/hobbong21/pass`) → EC2(docker compose: app + MariaDB 11 + Caddy 자동 HTTPS), GitHub Actions `deploy.yml` | [관찰] `deploy/`, `.github/workflows/` |

**[미확인]** README/TECH.md가 설명하는 Flutter 앱, Spring Boot Main Backend, VP API(App Attest·PRECALL·LIVENESS·trust_state),
FCM/APNs 푸시는 이 저장소에 코드가 없다. 문서 주장으로만 존재하므로 기능 목록에서 제외했다.

## 2. 백엔드 API (전부 `/api` 접두사)

### 2.1 Auth — [관찰] `auth.controller.ts`, `auth.service.ts`

| Method | Path | 동작 |
| --- | --- | --- |
| POST | `/auth/otp/request` | `{channel: email\|sms, target, purpose: login\|register\|reset_pin}`. 코드 sha256 저장, TTL 180초, 30초 재발급 쿨다운, 최대 5회 시도. 비운영 환경이면 응답에 `demoCode` 포함 |
| POST | `/auth/otp/verify` | 최신 미사용 코드 검증 후 consumed 처리, 실패 시 attempts+1 |
| POST | `/auth/signup` | `{email, phone, password(8~64, 문자+숫자), otp, name?}`. 이메일 OTP(purpose=register) 검증, 전화번호는 E.164 정규화해 **검증 없이** 저장 |
| POST | `/auth/login/password` | `{email, password, deviceId?}`. 5회 실패 시 10분 잠금. `{ok, user, accessToken, refreshToken, expiresIn}` |
| POST | `/auth/login/pin` | `{deviceId, pin}`. 디바이스별 PIN(bcrypt), 5회 실패 시 10분 잠금 |
| POST | `/auth/pin/setup` | JWT 필요. 6자리 PIN, 111111·123456·654321·000000 거부 |
| POST | `/auth/refresh` | refresh 토큰 1회용 회전. deviceId 불일치 시 해당 사용자 세션 전체 폐기 |
| POST | `/auth/logout` | `{deviceId?, all?}` refresh 토큰 폐기 |
| GET | `/auth/me` | `{ok, user}` |

- JWT: access 15분 / refresh 14일, payload `{sub, email, deviceId, jti}`. 가드는 사용자 `status=active`만 통과.
- **[관찰]** README의 `login/email-otp` 엔드포인트는 코드에 없다(실제는 `login/password`).

### 2.2 Users · Contacts

| Method | Path | 동작 |
| --- | --- | --- |
| GET/PATCH/DELETE | `/users/me` | 프로필 조회 / `{name, avatar}` 수정 / 소프트 삭제(status=deleted + 토큰 폐기) |
| GET | `/users/:id` | 임의 사용자 공개 프로필 |
| POST | `/contacts/sync` | `{contacts:[{phone, displayName}]}` → sha256(E.164)로 가입자 매칭, 평문 번호 미저장 |
| GET | `/contacts` | 동기화된 연락처(가입 여부·대상 사용자) |
| POST | `/contacts/:hashedPhone/invite` | 초대 시각 기록(실제 발송 없음) |
| DELETE | `/contacts/:id` | 연락처 삭제 |

### 2.3 Relations · 그래프

| Method | Path | 동작 |
| --- | --- | --- |
| POST | `/relations` | `{toUserId, kind: family\|friend\|class, subtype?, meta?, birthOrder?}` → pending |
| PATCH | `/relations/:id/respond` | 대상자만 `{action: confirm\|reject}`. confirm 시 역방향 edge를 confirmed로 생성하고 subtype 대칭 변환(parents↔children, teacher↔student 등) |
| PATCH | `/relations/:id/revoke` | 양방향 revoked |
| GET | `/relations/me?kind&status` · `/relations/incoming` | 내 관계 / 받은 요청 |
| GET | `/relations/friends-of-friends` | 2-hop(경유자 목록 포함) |
| GET | `/relations/family-tree` · `/relations/class-roster` | tier별 / role별 그룹 |
| GET/PUT | `/graphs/:kind` (family\|group\|class) | 그래프 전체를 JSON 문서로 저장·조회(비가입 placeholder 허용) |
| GET | `/graph/neighbors` · `/graph/expand?depth` · `/graph/path?to` | 1-hop, BFS N-hop(최대 5), 최단 경로(최대 6) |

### 2.4 Posts(피드)

`POST /posts`, `GET /posts/feed?filter=all|friends|extended|self&cursor&limit`, `GET|PATCH|DELETE /posts/:id`,
`POST /posts/:id/like`(토글), `GET|POST /posts/:id/comments`, `DELETE /posts/comments/:commentId`.
- 공개 범위: friends(1-hop) / extended(2-hop) / public. 2-hop 작성자 글은 audience가 extended·public일 때만 피드에 노출.

### 2.5 Chat

REST `/chat/conversations`(목록·안 읽음 수), `/chat/conversations/open`, `/chat/conversations/:id`, `/:id/messages`(cursor), `/:id/read`, `DELETE /chat/messages/:id`(소프트 삭제).
Socket.IO `/chat`: 핸드셰이크 JWT, `conversation:join|leave`, `message:send` → `message:new`·`message:notify`, `message:read`, `typing`.
- **[관찰]** 1:1 전용(userA/userB). 그룹 대화·통화 없음.

## 3. 프런트 기능과 실제 데이터 출처

| 화면 | 기능 | 데이터 출처 |
| --- | --- | --- |
| `auth/login.html` | 이메일+비밀번호 로그인, 회원가입(이메일 OTP·약관·비밀번호 강도), 디바이스 PIN 등록/로그인, 비밀번호 찾기 화면 | **API** (`auth.*`) + localStorage `pass_device_trust` |
| `auth/tutorial.html` | 시작 안내(초록=가족, 노랑=모르는 번호, 빨강=위험) | 정적 |
| `auth/self-id.html` | Self ID(신분증 촬영 또는 수동 입력 → 검토 → ID 카드) | localStorage `passSelfId` 전용 |
| `main/home.html` | 메인 히어로 카드, 신뢰 단계, 증명서 목록, 메시지 목록, 안심콜 배너, 고객센터 문의(첨부) | `users.me`만 API, 나머지 localStorage |
| `main/cert.html` | MY DID 트로피: 신분증·가족증·동호회증·학급증 슬라이드, QR 패턴 | localStorage |
| `main/contact.html` | 연락처 검색, 직접 입력, SMS/카카오 초대 시트, 채팅 열기 | `contacts.list` API(초대는 표시만) |
| `main/all.html` | 전체 메뉴: 보이스피싱 방지(안심콜 단계·의심 번호 신고·차단 목록), 헬스케어, 출입카드, MY ID, 상점, 환경설정, 로그아웃 | localStorage `pass_voice_phishing`; 다수 항목은 "준비 중" 토스트 |
| `main/trust.html` | 포인트·신뢰 정원 7단계(씨앗→숲)·뱃지 | `point-system.js` localStorage 파생 |
| `main/profile-edit.html` | 이름·사진 편집 | localStorage `passUser`만 (API 미호출) |
| `views/family-tree.html` | 가계도 작성(세대·배우자·관점 전환), 구성원 인증, 가족증 발급 | localStorage `pass_family_tree`, `pass_family_certificates` |
| `views/friends.html` | 동호회/모임 방사형 네트워크, 추천, 동호회증 발급 | localStorage `pass_club_network`, `pass_club_certificates` |
| `views/class-id.html` | 학급증(학급증/추가하기/인증현황 3-way), 출석번호 | `graphs.get/save('class')` API + localStorage |
| `lib/chat-popup.js` | 1:1 채팅 팝업 | **시뮬레이션**(보낸 메시지 휘발) |
| `lib/scanner.js` | 카메라 QR 스캐너(jsQR) | 브라우저 카메라 |

**[도출]** 화면에 보이는 기능의 대부분(증명서, 가계도, 동호회, 포인트, 보이스피싱 신고, Self ID)은 서버에 저장되지 않는 브라우저 데모다.
백엔드에는 관계·그래프·피드·채팅 API가 있지만 프런트가 쓰는 것은 auth, users.me, contacts.list, graphs(class)뿐이다.

## 4. 원본의 문제점 (그대로 옮기면 안 되는 것)

1. **[관찰]** `lib/auth-guard.js`의 `DISABLE_AUTH_GUARD = true` — 모든 보호 페이지가 로그인 없이 열리고 가짜 세션 "홍길순(demo@my.ai)"이 주입된다.
2. **[관찰]** `GET /users/:id`가 임의 사용자의 이메일·전화번호를 반환한다(열거 가능한 개인정보 노출).
3. **[관찰]** `GET /posts/:id`, `GET /posts/:id/comments`에 공개 범위 검사가 없다. id만 알면 누구의 글이든 읽는다.
4. **[관찰]** `/graph/path`, `/graph/expand`가 경로상 타인의 이메일을 반환한다.
5. **[관찰]** 토큰을 localStorage에 저장(XSS 시 탈취), CORS 기본값 `*` + `credentials: true`, 소켓 CORS `*`.
6. **[관찰]** 전체 메뉴의 "하드웨어 인증: TRUSTED", "단말 관리: 1대"는 고정 문자열이다(실제 상태가 아님).
7. **[관찰]** 연락처 동기화가 매 요청마다 전체 사용자를 읽어 해시한다(규모 제한 없음). 요청 배열 크기 제한도 없다.
8. **[관찰]** 좋아요/댓글 카운트를 트랜잭션 없이 증감한다(동시 요청 시 어긋날 수 있음).

## 5. Gpass_NEW와 겹치거나 충돌하는 부분

| 항목 | Gpass_NEW | Connect-pass | 충돌 |
| --- | --- | --- | --- |
| 인증 | 이메일+비밀번호, HttpOnly 쿠키 세션 | 이메일 OTP 가입(+전화번호), 비밀번호/PIN 로그인, JWT Bearer | `/api/auth/me`, `/api/auth/logout` 경로와 응답 형식이 다름 |
| 사용자 | email, display_name | email, **phone(필수·유일)**, name, avatar, status | 기존 Gpass 계정에는 전화번호가 없음 |
| 채팅 | 1:1·그룹·나에게, `/api/conversations`, 쿠키 소켓 | 1:1 전용, `/api/chat/...`, JWT 소켓 `/chat` | 동일 개념이 두 API로 중복 |
| 통화 | WebRTC 1:1 음성 | 없음 | — |
| DB | better-sqlite3 직접 SQL | Prisma(SQLite/MariaDB) | 스키마·ID 형식(UUID vs cuid) 다름 |

## 6. 이식 결과 (Gpass_NEW)

확정한 선택: 배포 방식 동일, API 계약 동일(Express+SQLite에 구현), Connect-pass 인증으로 통일, 데이터는 서버 저장,
구성원 인증은 상대 수락 필요, Self ID는 촬영 화면 포함(OCR 없음·사진 미전송).

| Connect-pass | Gpass_NEW 위치 | 비고 |
| --- | --- | --- |
| `/api/auth/*` 9개 | `backend/src/auth/routes.mjs` | 경로·본문·응답 동일. 운영 OTP는 공급자 없음 → 501. `/auth/password/reset` 추가 |
| `/api/users`, `/api/contacts` | `backend/src/pass/social.mjs` | `/users/:id`는 공개 카드만(전화·이메일 노출 제거) |
| `/api/relations`, `/api/graphs`, `/api/graph` | `backend/src/pass/social.mjs` | 2촌 이상은 이메일 없이 표시 |
| `/api/posts` | `backend/src/pass/social.mjs` | 단건·댓글 조회에도 공개 범위 검사, 댓글 작성자 정보 최소화, 카운트 트랜잭션 |
| `/api/chat` + `/chat` 소켓 | `backend/src/pass/chat.mjs` | Gpass 대화 데이터 공유. 소켓 query 토큰은 로그 노출 때문에 미지원(auth.token·헤더·쿠키) |
| 증명서·Self ID·포인트·보이스피싱·문의 (localStorage) | `backend/src/pass/extras.mjs` (신규 API) | 원본 레코드 모양 유지. 포인트는 서버 사실에서만 계산 |
| 화면 13개 | `frontend/src/js/pass-features.js` + 메뉴 | Gpass 기존 컴포넌트로 구성. 튜토리얼(통화 색 안내)은 모바일 통화 기능 전제라 제외 |
| 배포(GHCR→EC2, Caddy) | `.github/workflows/`, `deploy/` | MariaDB 대신 SQLite 볼륨 |

검증: `npm test` 9개 통과(계약·보안 수정 포함), 브라우저에서 가입→관계 수락→가계도→Self ID→증명서→포인트→
피드→보이스피싱→PIN 로그인→연락처 찾기→문의→메시지 삭제 흐름을 직접 확인.
