# API 설명서

모든 경로 앞에 `/api`가 붙습니다(`/healthz` 제외). 목록은 `backend/src`의 라우터에서 그대로 옮겼습니다(경로 110개 + 상태 확인).
Connect-pass(g-pass.site 운영본)와 같은 계약을 따르므로, 운영본 클라이언트가 이 서버를 그대로 호출할 수 있습니다.

## 공통 규칙

| 항목 | 내용 |
| --- | --- |
| 인증 | 브라우저는 로그인 응답의 `gpass_session` 쿠키(HttpOnly, SameSite=Lax, 30일). 앱은 `Authorization: Bearer <accessToken>`(15분) + `/auth/refresh`(1회용 refreshToken, 14일) |
| 출처 검사 | `Origin` 헤더가 있으면 같은 호스트·스킴이어야 함(다른 사이트의 브라우저 요청 차단). Origin 없는 앱 요청은 허용 |
| 본문 | JSON. 기본 32KB, 사진·그래프 문서를 받는 경로(`/users/me`, `/posts`, `/graphs/:kind`, `/certificates`, `/certs`, `/self-id`, `/support`)만 600KB |
| 상태 코드 | 만들기(POST)는 201(NestJS 기본값과 같음), 형식 오류 400, 로그인 필요 401, 권한 없음 403, 없음 404, 충돌 409, 요청 과다 429 |
| 오류 형식 | `{ "statusCode": 400, "message": "…", "error": { "code": "invalid_request", "message": "…" } }` |
| 요청 제한 | 인증번호·가입·로그인 등은 IP별 1분 창 제한(`auth/routes.mjs`의 `limit`) |

표의 "인증" 열: ● 로그인 필요, ○ 필요 없음, 🔑 `x-admin-key` 헤더 필요.

## 계정 — `auth/routes.mjs`

| 메서드 | 경로 | 인증 | 설명 |
| --- | --- | --- | --- |
| POST | `/auth/otp/request` | ○ | 인증번호 요청 `{channel: email\|sms, target, purpose}`. 개발 환경과 **운영에서 발송 실패 시** 응답에 `demoCode`가 담깁니다(운영본과 같은 동작, 보안 위험 — [ops/REPLACEMENT_PLAN.md](../ops/REPLACEMENT_PLAN.md)) |
| POST | `/auth/otp/verify` | ○ | 인증번호 확인 |
| POST | `/auth/signup` | ○ | 가입: 휴대폰 문자 인증 + 비밀번호(이메일 선택) |
| POST | `/auth/login/password` | ○ | 이메일(또는 휴대폰)+비밀번호 로그인. 쿠키와 토큰을 함께 줌 |
| POST | `/auth/login/otp` | ○ | 인증번호로 로그인 |
| POST | `/auth/login/pin` | ○ | 기기에 등록한 6자리 간편번호 로그인 |
| POST | `/auth/password/reset` | ○ | 인증번호 확인 후 비밀번호 변경, 모든 세션 종료 |
| GET | `/auth/kakao/url` · `/auth/google/url` | ○ | 소셜 로그인 시작 주소 |
| POST | `/auth/kakao` · `/auth/google` | ○ | 소셜 로그인 콜백 처리(`/login.html`이 호출) |
| POST | `/auth/kakao/link` · `/auth/google/link` | ● | 지금 계정에 소셜 계정 연결 |
| POST | `/auth/phone/link` | ● | 문자 인증 후 휴대폰 번호 연결(소셜 가입자 등) |
| POST | `/auth/pin/setup` | ● | 이 기기의 간편번호 등록 |
| POST | `/auth/refresh` | ○ | 토큰 갱신(회전). 다른 기기에서 쓰인 토큰이면 도난으로 보고 모두 폐기 |
| POST | `/auth/logout` | ● | 로그아웃(이 세션의 소켓도 끊음) |
| GET | `/auth/me` | ● | 내 계정 |
| GET | `/auth/sessions` · POST `/auth/sessions/revoke` | ● | 로그인 기기 목록, 기기 로그아웃 |

## Gpass 메신저 — `messenger/messenger.mjs`

| 메서드 | 경로 | 인증 | 설명 |
| --- | --- | --- | --- |
| PATCH | `/auth/profile` | ● | 표시 이름 바꾸기 |
| GET | `/users?q=` | ● | 사용자 검색(2자 이상) |
| GET | `/rtc-config` | ● | 통화용 ICE 서버(`GPASS_ICE_SERVERS`) |
| GET · POST | `/conversations` | ● | 대화 목록, 새 대화(1:1·그룹) |
| GET · POST | `/conversations/:conversationId/messages` | ● | 메시지 목록, 보내기 |
| POST | `/conversations/:conversationId/read` | ● | 읽음 표시 |

## Connect-pass 채팅 — `pass/chat.mjs` (같은 대화 데이터)

| 메서드 | 경로 | 인증 | 설명 |
| --- | --- | --- | --- |
| GET | `/chat/conversations` | ● | 대화 목록 |
| POST | `/chat/conversations/open` | ● | 상대와의 1:1 대화 열기(없으면 만듦) |
| GET | `/chat/conversations/:id` | ● | 대화 정보 |
| GET · POST | `/chat/conversations/:id/messages` | ● | 메시지 목록, 보내기 |
| POST | `/chat/conversations/:id/read` | ● | 읽음 |
| DELETE | `/chat/messages/:messageId` | ● | 내 메시지 삭제(소프트 삭제) |

## 사용자·연락처·관계·그래프·소식 — `pass/social.mjs`

| 메서드 | 경로 | 인증 | 설명 |
| --- | --- | --- | --- |
| GET · PATCH · DELETE | `/users/me` | ● | 내 정보, 고치기(이름·사진·성별·생일), 계정 삭제 |
| GET | `/users/:id` | ● | 다른 사람: 이름·사진만 |
| POST | `/contacts/sync` | ● | 전화번호로 가입자 찾기 `{contacts:[{phone, displayName}]}` 한 번에 1000개. 번호는 해시로만 저장 |
| GET | `/contacts` | ● | 동기화한 연락처(가입 여부·상호 관계 여부) |
| POST | `/contacts/:hashedPhone/invite` | ● | 초대 시각 기록(실제 문자는 보내지 않음) |
| DELETE | `/contacts/:id` | ● | 연락처 지우기 |
| POST | `/relations` | ● | 관계 요청 `{toUserId, kind: family\|friend\|class\|work\|other, subtype?, meta?}` |
| PATCH | `/relations/:id/respond` | ● | 받은 요청 수락·거절 `{action: confirm\|reject}`. 수락하면 반대 방향 관계 생성 |
| PATCH | `/relations/:id/revoke` | ● | 관계 해제(양방향) |
| GET | `/relations/me` · `/relations/incoming` | ● | 내 관계, 받은 요청 |
| GET | `/relations/friends-of-friends` | ● | 친구의 친구 추천 |
| GET | `/relations/family-tree` · `/relations/class-roster` | ● | 가계도, 학급 명단 |
| GET · PUT | `/graphs/:kind` | ● | 그래프 문서(family·group·class·company): 미가입자 등 화면용 보조 데이터. family는 `{placeholders, tree}`이고 `tree`는 가족 노드(people · marriages · centerIds). 인증 상태는 저장하지 않고 `/relations/me`에서 읽음. PUT에 `baseUpdatedAt`(읽어 온 `updatedAt`, 없으면 null)을 보내면 그 사이 바뀐 문서는 409 |
| GET · POST · DELETE | `/relation-types`(`/:id`) | ● | 사용자 정의 관계 종류(이름·반대쪽 이름·촌수) |
| GET | `/graph/neighbors` · `/graph/expand` | ● | 이웃, 한 단계 확장 |
| GET | `/graph/path?to=` | ● | 나와 상대의 최단 연결 경로 |
| GET | `/graph/kinship?to=` | ● | 촌수(가족 관계만, 배우자 0촌·부모 1촌·형제 2촌 …) |
| GET | `/graph/network?depth=&groups=&kinds=&root=&certs=&pending=` | ● | 네트워크 그림 데이터. `pending=1`이면 **내** 수락 대기 관계를 `verified:false`로 추가. 화면은 `depth=2` 고정 |
| GET | `/graph/status` | ● | 그래프 엔진 상태(memgraph·sqlite·degraded) |
| POST | `/posts` | ● | 글쓰기 `{content, imageUrl?, audience: friends\|extended\|public}` |
| GET | `/posts/feed?filter=` | ● | 소식(all·friends·extended·self) |
| GET · PATCH · DELETE | `/posts/:id` | ● | 글 보기(공개 범위 검사), 고치기, 지우기 |
| POST | `/posts/:id/like` | ● | 좋아요 토글 |
| GET · POST | `/posts/:id/comments` | ● | 댓글 |
| DELETE | `/posts/comments/:commentId` | ● | 댓글 지우기 |

## 증명서·본인 카드·포인트·고객센터 — `pass/extras.mjs`

| 메서드 | 경로 | 인증 | 설명 |
| --- | --- | --- | --- |
| GET | `/certificates?kind=` | ● | 내가 발급한 증명서. `members[]`에 `name·relation·confirmedAt`, `serial`(발행번호), `chatConversationId` |
| GET | `/certificates/eligibility` | ● | 종류별 발급 가능 여부(가족·학급 2명, 동호회 3명 이상 상호 수락) |
| POST | `/certificates` | ● | 발급 `{kind: family\|club\|class, customTitle?, customImage?}`. 발급 즉시 DID·VC-JWT를 붙임. 가족증은 1개만 |
| DELETE | `/certificates/:id` | ● | 지우기 |
| POST | `/certificates/:id/chat` | ● | 증명서 구성원 전원 그룹 대화를 만들거나(201) 다시 연다(200). 빠진 구성원은 다시 넣음. 주인만(아니면 404) |
| GET | `/certificates/:id/verify` | ○ | QR 검증: `{valid, kind, title, serial, issuedAt, memberCount, hasVc}`만(이름 없음). 없으면 404 `{valid:false}`. IP당 분당 60회 |
| GET · PUT · DELETE | `/self-id` | ● | 본인 카드(이름·생년월일 6자리·성별·종류·입력 방법). 사진은 받지 않음 |
| GET | `/points` | ● | 포인트·신뢰 정원 단계·레벨·뱃지·내역(서버 사실로만 계산) |
| GET · POST | `/support` | ● | 문의 내역, 문의 남기기 |

보이스피싱 방지 API(`/safety*` 6개)는 2026-10-19 소유자 결정으로 삭제했습니다(404).

## 그룹 — `pass/groups.mjs`

| 메서드 | 경로 | 인증 | 설명 |
| --- | --- | --- | --- |
| GET · POST | `/groups` | ● | 내 그룹(초대 포함), 만들기 `{name, kind, description?}`(개수 제한 없음) |
| GET · PATCH · DELETE | `/groups/:id` | ● | 그룹 정보(구성원·초대받은 사람만), 고치기·지우기(만든 사람) |
| POST | `/groups/:id/members` | ● | `userId`면 초대(수락 필요), `name`이면 미가입자 이름 올리기 |
| PATCH | `/groups/:id/members/:memberId/respond` | ● | 초대 수락·거절 |
| DELETE | `/groups/:id/members/:memberId` | ● | 구성원 빼기(만든 사람) 또는 나가기(본인) |

## 운영본 전용 서비스 — `pass/services.mjs`

| 메서드 | 경로 | 인증 | 설명 |
| --- | --- | --- | --- |
| POST · GET | `/certs` | ● | 운영본 증명서(DID·VC) |
| GET | `/certs/:id/vc` | ● | VC-JWT 원문 |
| PATCH · DELETE | `/certs/:id` | ● | 고치기, 지우기 |
| GET | `/contacts/kakao-friends` | ● | 카카오 친구 중 가입자(카카오 로그인 계정만) |
| POST | `/contacts/kakao/memo` | ● | 카카오 "나에게 보내기" 메시지 |
| GET | `/payments/config` · `/payments` | ● | 결제 설정(포트원), 결제 내역 |
| POST | `/payments/prepare` · `/payments/verify` | ● | 결제 준비, 검증(키가 없으면 개발 환경에서만 승인) |
| GET | `/trust/me` | ● | 신뢰 점수 |
| GET · PUT | `/health` | ● | 건강정보(혈액형·키·몸무게·알레르기·복용약·비상 연락처) |
| GET | `/notices` | ○ | 공지 |
| POST · DELETE | `/notices`(`/:id`) | 🔑 | 공지 쓰기·지우기(`ADMIN_KEY`) |
| GET | `/genetics/status` | ○ | 유전 상담 사용 가능 여부 |
| POST | `/genetics/advise` | ● | 유전 상담(Amazon Bedrock, 키가 있을 때만) |

## 기타

| 경로 | 설명 |
| --- | --- |
| `GET /healthz` | 상태 확인: `{status, database, graph}`. DB가 죽으면 503, Memgraph 대체 중이면 `graph: "degraded"`(200 유지) |
| `GET /socket.io/socket.io.js` | Socket.IO 클라이언트 스크립트 |
| 옛 화면 주소 `/*.html`, `/views/*.html` | `/`로 302(북마크 보호). `/login.html`·약관 페이지는 그대로 |

## 실시간 이벤트

| 네임스페이스 | 클라이언트 → 서버 | 서버 → 클라이언트 |
| --- | --- | --- |
| `/` (Gpass) | `conversation:join`, `typing`, `call:start`, `call:accept`, `call:signal`, `call:end` | `message:new`, `message:deleted`, `message:notify`, `message:read`, `conversation:new`, `conversation:read`, `typing`, `relation:updated`, `group:updated`, `call:incoming`, `call:accepted`, `call:signal`, `call:ended` |
| `/chat` (Connect-pass) | `conversation:join`, `conversation:leave`, `message:send`, `message:read`, `typing` | `connected`, `conversation:new`, `message:new`, `message:notify`, `message:read`, `typing` |

소켓 인증은 HTTP와 같습니다: `auth.token`(JWT) 또는 세션 쿠키.
