# Gpass backend

Gpass 메신저와 Connect-pass(PASS) 기능을 함께 제공하는 단일 Node.js 서버입니다.
Express 5(REST), Socket.IO(실시간·통화 신호), better-sqlite3(SQLite, WAL)를 쓰고, `frontend/`의 정적 파일도 서빙합니다.

## 개발 취지

- **Connect-pass와 같은 API 계약.** 원본 NestJS 백엔드(`1.Connect-pass-main/backend`)의 경로·요청 본문·응답 모양·상태 코드
  (NestJS 기본값: POST는 201)를 따른다. Connect-pass 클라이언트가 Bearer JWT로 이 서버를 그대로 호출할 수 있다.
- **서버 하나, DB 하나.** NestJS·Prisma·MariaDB를 들이지 않고 기존 Gpass 서버에 구현했다. Gpass 메신저와 Connect-pass 채팅은
  같은 대화 테이블을 공유한다.
- **원본 결함은 옮기지 않는다.** 아래 "Connect-pass와 다른 점"에 고친 내용을 모두 적었다. 계약을 바꾸는 수정은 개인정보·권한 문제에 한정했다.
- **보관하는 상태에는 상한과 수명이 있다.** 요청 제한 창, 만료 세션·OTP·refresh 토큰, 통화 상태는 주기적으로 정리되거나
  소켓 종료와 함께 사라진다.

## 구조

| 위치 | 역할 |
| --- | --- |
| `src/server.mjs` | 진입점. 보안 헤더(helmet, CSP, Permissions-Policy), 본문 크기 제한, 라우터·소켓 연결, 정적 서빙, 옛 주소 이동, 상태 확인, 종료 처리 |
| `src/db/database.mjs` | SQLite 연결과 기준 스키마(마이그레이션 1번) |
| `src/db/migrations.mjs` | 번호 붙은 마이그레이션(`schema_migrations`), 적용 전 자동 사본(`VACUUM INTO`) |
| `src/pass/account.mjs` | 내 데이터 내려받기 · 회원 탈퇴(법정 보존 기록 분리) · 일일 백업 · 보존 기한 정리 · `/admin/db/*` |
| `src/pass/genome.mjs` | 유전체 결과 저장(보고서 · 항목 · 원본 파일 · 가족 공유, 해석 없음) |
| `src/auth/core.mjs` | 신원 계층: 쿠키 세션 + Bearer JWT 해석, 토큰 발급, `auth` 미들웨어, Origin 검사, 요청 제한, 오류 형식, 전화번호 정규화 |
| `src/auth/routes.mjs` | `/api/auth/*`(운영본과 같은 계약): 인증번호, 가입, 비밀번호·인증번호·간편번호 로그인, 카카오·구글, 휴대폰 연결, 토큰 회전, 세션, 비밀번호 재설정 |
| `src/delivery/index.mjs` | 인증번호 발송: 메일(SMTP)·문자(CoolSMS). 설정이 없으면 보내지 않고 `false` |
| `src/messenger/messenger.mjs` | Gpass 메신저: 대화·메시지·읽음·사용자 검색, 기본 소켓, 메시지 쓰기 공용 함수 |
| `src/messenger/calls.mjs` | 1:1 음성 통화 신호 중계와 통화 상태(메모리), ICE 서버 설정 |
| `src/pass/social.mjs` | 사용자·연락처·관계·관계 종류·그래프 문서·그래프 질의(네트워크·경로·촌수)·소식 |
| `src/pass/groups.mjs` | 그룹(개수 제한 없음): 만들기, 초대·수락, 미가입자 이름, 나가기 |
| `src/pass/chat.mjs` | Connect-pass `/api/chat/*`와 `/chat` 소켓 네임스페이스(Gpass 대화 데이터 사용) |
| `src/pass/extras.mjs` | 원본에서 브라우저 전용이던 기능의 서버 저장소: 증명서, 본인 카드, 포인트, 문의 |
| `src/pass/services.mjs` | 운영본 전용 API: `/certs`(DID·VC-JWT), 카카오 친구·메시지, 결제(포트원), 신뢰 점수, 건강정보, 공지, 유전 상담(Bedrock) |
| `src/graph/` | 관계 그래프: `index.mjs`(엔진 선택·대체·동기화), `model.mjs`(분류·촌수·상한), `memgraph-store.mjs`, `sqlite-store.mjs` |
| `scripts/check.mjs` | 구문 검사: `src`·`tests`·`scripts`의 모든 `.mjs` |
| `scripts/seed-demo.mjs` | 테스트용 더미 데이터(아래) |
| `scripts/migrate-connect-pass.mjs` | 운영 Prisma SQLite → Gpass DB 이전(원본 읽기 전용, 한 트랜잭션, 한 번만) |
| `tests/harness.mjs` | 테스트용 서버 기동(빈 포트, 임시 SQLite), 가입·소켓 도우미 |
| `tests/*.test.mjs` | `account-genome`(유전체 · 탈퇴 · 내보내기), `db-maintenance`(마이그레이션 · 보존 · 백업), `messenger`(메신저·통화·출처), `pass-api`(Connect-pass 계약·보안 수정), `graph`(그래프·대기 관계), `live-api`(운영본 전용 API), `migrate`(데이터 이전), `device-features`(신분증 해석·연락처 정리·관계 성운 모델), `seed-demo`(더미 데이터) |

## 인증 모델

- **브라우저**: 로그인하면 `gpass_session` HttpOnly·SameSite=Lax 쿠키(30일, DB `sessions`에 sha256만 저장).
- **API 클라이언트**: 같은 로그인 응답의 `accessToken`(HS256, 15분)을 `Authorization: Bearer`로 보낸다.
  `refreshToken`(14일)은 1회용이며 `/auth/refresh` 때마다 회전한다. 다른 `deviceId`로 쓰이면 그 사용자의 토큰을 모두 폐기한다.
- 두 방식 모두 `auth/core.mjs`의 `authenticate()` 한 곳에서 `users` 행으로 해석된다(Bearer 우선). `status`가 `active`가 아니면 거부.
- 소켓: 기본 네임스페이스와 `/chat` 모두 쿠키 또는 `auth.token`(JWT)으로 인증. 로그아웃하면 그 세션의 소켓을 끊는다.
- 모든 `/api`와 소켓 핸드셰이크는 **Origin이 있으면 같은 호스트·스킴이어야** 한다(Origin 없는 앱 클라이언트는 허용).
- 오류 응답은 두 클라이언트가 모두 읽도록 `{ statusCode, message, error: { code, message } }` 형식이다.

## API

경로 110개와 실시간 이벤트 전체 목록은 [docs/dev/API.md](../docs/dev/API.md)에 있습니다.
메시지 쓰기·읽음·삭제는 `messenger.mjs`의 `postMessage`, `markConversationRead`, `deleteMessage` 한 곳을 거치므로
어느 API로 보내도 두 소켓 네임스페이스에 같은 이벤트가 나갑니다.

## 데이터 모델

표 58개 명세 · 관계도 · 탈퇴 · 백업 · 보존 정책은 `1_기획서/05_DB_설계서.md`에 있습니다.
**스키마 변경은 `src/db/migrations.mjs`의 `MIGRATIONS` 끝에 새 번호로만 더합니다. 이미 나간 번호와 `database.mjs`의 기준 스키마는 고치지 않습니다.** 이미 쓰던 DB에 새 번호를 적용하기 전에 `data/backups/`에 사본을 만듭니다(`GPASS_BACKUP=off`로 끔).

## Connect-pass와 다른 점 (의도한 수정)

| 원본 동작 | 이 서버 |
| --- | --- |
| `GET /users/:id`가 임의 사용자의 이메일·전화번호 반환 | 공개 카드(id, 이름, 이메일, 사진)만. 전화번호는 본인 `/users/me`에서만 |
| `GET /posts/:id`, 댓글 조회에 공개 범위 검사 없음 | 피드와 같은 규칙(본인·1촌, 2촌은 extended/public 글만)으로 검사, 아니면 404 |
| 댓글 응답에 작성자 전체 행(비밀번호 해시 포함) | `{id, name, avatar}`만 |
| 2촌 이상(친구의 친구, 경로, 확장)에 이메일 노출 | 2촌 이상은 이름·사진만 |
| 좋아요·댓글 수를 트랜잭션 없이 증감 | 트랜잭션, 좋아요 수는 실제 행 수로 재계산 |
| 연락처 동기화 시 전체 사용자 해시 비교, 개수 제한 없음 | 정규화한 번호로 색인 조회, 한 번에 1000개 |
| "비밀번호 찾기"가 OTP 확인 후 서버 변경 없음 | `/auth/password/reset`로 실제 변경 + 모든 세션 종료 |
| (같음) 발송에 실패하면 운영에서도 응답에 인증번호를 담음 | **같은 동작을 유지**(소유자 결정: 운영본과 동일). 보안 위험이므로 공개 전 SMTP·SMS 연결 필요 |
| CORS `*` + credentials, 소켓 query 토큰 | 같은 출처만, 소켓은 `auth.token`·헤더·쿠키 |
| 증명서·포인트 등 브라우저 저장, "인증" 버튼으로 자기 표시 | 서버 저장, 인증은 상대 수락, 포인트는 서버 사실에서만 계산 |

## 실행·테스트

```powershell
npm start -w backend    # 빌드 없이 서버만(frontend/dist 없으면 frontend/src 서빙)
npm run check -w backend
npm test -w backend     # tests/*.test.mjs 전체(임시 SQLite로 서버를 띄움)
```

환경 변수는 [.env.example](.env.example)과 [../docs/ops/DEPLOYMENT.md](../docs/ops/DEPLOYMENT.md)를 참고하세요.
기본 DB 경로는 `backend/data/gpass.sqlite`이며 `GPASS_DB_PATH`로 바꿀 수 있습니다.

## 테스트용 더미 데이터

```powershell
npm run seed:demo                        # 데모 계정 중심으로 가짜 인물 50명
npm run seed:demo -- --email me@x.com    # 이미 가입한 내 계정 중심으로
npm run seed:demo -- --reset             # 더미만 지우기
npm run seed:demo -- --email me@x.com --count 30 --all-confirmed   # 내 계정에 30명, 모든 관계를 수락 상태로
```

- `--count N`(20~200명): 아래 구성 비율로 나누고, 증명서 발급 조건을 채우는 최소 인원은 지킵니다.
- `--all-confirmed`: 수락 대기를 만들지 않고, 친구의 친구를 뺀 모두를 중심 계정과 수락된 관계로 잇습니다(30명이면 직접 관계 25명).
- 계정마다 더미 이메일이 다릅니다(데모 `dummy-NN@gpass.test`, 다른 계정 `dummy-u<계정 id 8자>-NNN@gpass.test`). 다시 실행하거나 `--reset`하면 그 계정의 더미만 지웁니다.

- 가족 6, 학교 동창 10(선생님 1), 직장 10, 동호회 12(그룹 2개), 친구의 친구 8, 수락 대기 4(보낸 2·받은 2) = 50명.
  그룹 4개, 소식 5개, 중심 계정의 증명서 3장(가족증·학급증·동호회증)을 함께 만듭니다.
- 다시 실행하면 그 계정의 이전 더미를 지우고 새로 만들어 결과가 늘 같습니다.
- 데모 계정 로그인 정보는 스크립트의 `DEMO_ACCOUNT`에 있습니다(로컬 개발 DB 전용).
- `NODE_ENV=production`이면 실행하지 않습니다. Memgraph를 쓰는 서버는 다시 시작해야 그래프에 반영됩니다.

## 다음 담당자가 할 일

1. 인증번호 발송 공급자 연결(SMTP·CoolSMS 환경 변수). 연결 전에는 운영에서도 발송 실패 시 응답에 인증번호가 담깁니다.
2. 다중 인스턴스가 필요하면 요청 제한·통화 상태·Socket.IO 방을 공유 저장소(Redis 등)로 옮기기. 지금은 단일 프로세스 전제.
3. 통화용 TURN 서버(`GPASS_ICE_SERVERS`) 준비.
4. 큰 관계망에서는 `friendCircle()`·그래프 탐색이 요청마다 계산되므로 캐시 또는 색인 검토.
