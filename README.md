# 헬스케어커넥트

텔레그램 웹과 비슷한 화면의 **독립 메신저**에 **Connect-pass(PASS)의 신뢰 관계 기능**을 더한 웹 앱입니다.
Telegram과는 관계가 없고 Telegram 계정·프로토콜과 호환되지 않습니다.

이 문서는 인수인계의 시작점입니다. 전체 문서 목록은 [docs/README.md](docs/README.md)에 있습니다.

## 개발 취지

1. **메신저 화면은 헬스케어커넥트 디자인을 유지한다.** 새 기능은 기존 디자인을 바꾸지 않고 같은 컴포넌트로 화면을 "추가"한다.
   예외는 소유자가 디자인을 직접 준 화면(관계 네트워크의 "관계 성운")뿐이다.
2. **기능은 Connect-pass와 같은 API로 제공한다.** g-pass.site 운영본의 경로·요청·응답 계약을 이 서버(Express + SQLite)에 구현했다.
3. **확인되지 않은 것을 사실처럼 보여 주지 않는다.** 가짜 읽음·통계·"인증"을 만들지 않고, 할 수 없는 일은 화면에 그렇게 적는다.
4. **원본의 보안 결함은 옮기지 않는다.** 개인정보 노출, 공개 범위 미검사 등은 고친 상태로 이식했다.

결정의 근거와 날짜는 [docs/history/DECISIONS.md](docs/history/DECISIONS.md)에 있습니다.

## 폴더 구조

```
Gpass_NEW/
├─ frontend/        웹 화면(바닐라 HTML/CSS/JS, 번들러 없음)                    → frontend/README.md
│  └─ src/js/       messenger/(메신저 본체) · pass/(PASS 화면) · device/(신분증 인식·휴대폰 연락처) · pages/(로그인 콜백·약관)
├─ backend/         API·실시간 서버(Express 5, Socket.IO, SQLite, Memgraph 선택)   → backend/README.md
│  ├─ src/          auth · messenger · pass · graph · delivery · db
│  ├─ scripts/      구문 검사, 더미 데이터, 운영 데이터 이전
│  └─ tests/        계약 테스트(실제 서버를 임시 DB로 띄움)
├─ docs/            설명서: guide(사용) · dev(개발) · ops(운영) · history(기록)  → docs/README.md
├─ deploy/          운영 배포 파일(EC2 스크립트, systemd, Caddy, compose)
├─ .github/workflows/  CI(검사·테스트), 배포
└─ Dockerfile, docker-compose.yml, package.json(npm workspaces)
```

폴더마다의 자세한 역할은 [docs/dev/ARCHITECTURE.md](docs/dev/ARCHITECTURE.md#폴더-지도)에 있습니다.

## 빠른 시작

Node.js 22 이상이 필요합니다.

```powershell
npm ci              # 루트에서 한 번: 두 워크스페이스 의존성 설치
npm start           # 프런트엔드 빌드 후 서버 실행 → http://127.0.0.1:4173
npm run check       # 구문 검사(frontend + backend 전체 파일)
npm test            # 백엔드 계약 테스트(임시 SQLite로 실제 서버를 띄움)
npm run seed:demo   # 테스트용 가짜 인물 50명·관계·그룹·증명서 넣기(운영에서는 실행 안 됨)
```

- 개발 서버에는 메일·문자 발송이 없어서, 가입 인증번호가 화면 안내로 바로 보입니다.
- `npm run dev`는 빌드 없이 서버만 띄웁니다. 화면을 고쳤다면 `npm start`(빌드 포함)로 실행하세요. `dist`가 남아 있으면 옛 파일이 보입니다.
- 데모 계정 로그인 정보는 `backend/scripts/seed-demo.mjs`의 `DEMO_ACCOUNT`에 있습니다. 내 계정에 붙이려면 `npm run seed:demo -- --email 내이메일`.

### Flutter 화면 (웹 + 앱, 전환 중)

`app/`에 웹과 Android·iOS를 한 코드로 만드는 Flutter 화면이 있습니다(하단 탭 5개: 대화·연락처·소식·관계·메뉴).
서버와 API는 그대로이고, 다 옮길 때까지 예전 웹 화면도 그대로 둡니다. 자세한 내용은 [app/README.md](app/README.md).

```powershell
npm run app:build:web   # Flutter 웹 빌드(Flutter SDK 필요)
npm run start:app       # 같은 서버가 Flutter 웹을 제공 → http://127.0.0.1:4173
```

## 무엇을 읽어야 하나

| 하려는 일 | 문서 |
| --- | --- |
| 앱 기능을 알고 싶다 | [docs/guide/USER_GUIDE.md](docs/guide/USER_GUIDE.md) |
| 코드 구조를 알고 싶다 | [docs/dev/ARCHITECTURE.md](docs/dev/ARCHITECTURE.md) |
| 화면을 고친다 | [frontend/README.md](frontend/README.md) |
| API·서버를 고친다 | [backend/README.md](backend/README.md), [docs/dev/API.md](docs/dev/API.md), [docs/dev/DATABASE.md](docs/dev/DATABASE.md) |
| 확인·테스트한다 | [docs/dev/QA.md](docs/dev/QA.md) |
| 배포한다 | [docs/ops/DEPLOYMENT.md](docs/ops/DEPLOYMENT.md), [docs/ops/RELEASE.md](docs/ops/RELEASE.md) |
| 왜 이렇게 만들었나 | [docs/history/DECISIONS.md](docs/history/DECISIONS.md) |

## 현재 상태 (2026-10-19)

- **동작**: 가입(휴대폰 인증)·비밀번호/인증번호/간편번호/카카오·구글 로그인, 1:1·그룹 메시지, 읽음, 입력 중, 메시지 삭제, 1:1 음성 통화,
  소식, 관계 네트워크(관계 성운, 2단계), 가계도·그룹·관계 종류, 본인 카드(직접 입력·신분증 촬영 자동 인식), 증명서(가족·학급·동호회, 인쇄),
  포인트, 고객센터, 연락처 찾기(전화번호·휴대폰 연락처·카카오 친구), 헬스케어(건강정보·유전 상담)·공지·결제
- **검증**: `npm run check`, `npm test` 통과. 브라우저 확인 기록은 [docs/dev/QA.md](docs/dev/QA.md)
- **운영 교체**: g-pass.site 서버(EC2)가 응답하지 않아 배포 대기 중 — [docs/ops/REPLACEMENT_PLAN.md](docs/ops/REPLACEMENT_PLAN.md)
- **공개 전 필수**: 인증번호 메일·문자 공급자 연결(지금은 발송 실패 시 운영에서도 응답에 인증번호가 담김 — 보안 위험), 통화용 TURN 서버
- **미지원**: 파일 메시지, 그룹·영상 통화, 실제 초대 문자, 문의 답변, 상점, 모바일 앱(연락처 연결 방식만 준비)
