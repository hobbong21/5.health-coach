# 서버와 배포

Gpass는 Node.js API 서버(Express + Socket.IO)와 SQLite 파일 DB가 필요한
애플리케이션입니다. **Cloudflare Pages나 Netlify 같은 정적 호스팅만으로는 동작하지 않습니다.**
`frontend/`는 `backend/src/server.mjs`가 서빙하는 정적 파일입니다.

## 로컬

Node.js 22 이상이 필요합니다. 루트 `.npmrc`(`ignore-scripts=true`)는 better-sqlite3의 동봉 사전 빌드를 쓰게 해
C++ 빌드 도구 없이 설치되게 합니다(새 네이티브 의존성을 추가하면 다시 확인).

```powershell
npm ci      # 루트에서: frontend·backend 워크스페이스 설치
npm start   # frontend/dist를 다시 빌드한 뒤 서버 실행
```

| 환경 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `PORT` | `4173` | 수신 포트 |
| `HOST` | `127.0.0.1` | 외부에 노출할 때만 `0.0.0.0` |
| `GPASS_DB_PATH` | `backend/data/gpass.sqlite` | SQLite 파일 경로(WAL 파일이 옆에 생성됨) |
| `GPASS_STATIC_DIR` | `frontend/dist`, 없으면 `frontend/src` | 서빙할 정적 UI 폴더 |
| `GPASS_BCRYPT_ROUNDS` | `12` | 비밀번호·PIN 해시 비용 |
| `TRUST_PROXY` | `0` | 신뢰하는 TLS 리버스 프록시 뒤에 있을 때만 `1` |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | 개발: 실행마다 임의 생성 | 32자 이상. **운영에서 없으면 서버가 시작하지 않음** |
| `JWT_ACCESS_EXPIRES`, `JWT_REFRESH_EXPIRES` | `15m`, `14d` | Connect-pass와 같은 토큰 수명 |
| `OTP_TTL_SECONDS`, `OTP_MAX_ATTEMPTS` | `180`, `5` | 인증번호 유효 시간, 시도 횟수 |
| `OTP_DEMO_CODE` | (없음) | 개발용 고정 인증번호. 운영에서는 무시됨 |
| `GPASS_ICE_SERVERS` | (없음) | WebRTC ICE 서버 JSON 배열. 예: `[{"urls":"turn:turn.example.com:3478","username":"u","credential":"p"}]`. 형식이 틀리면 서버가 시작하지 않음 |
| `NODE_ENV` | — | `production`이면 HSTS, upgrade-insecure-requests, 정적 캐시 활성화, 인증번호 응답 노출 중지 |

`/healthz`는 DB 연결을 확인하고 `{"status":"ok","database":"ok"}`를 반환합니다.
기존 `backend/data/gpass.sqlite`는 서버 시작 시 필요한 열과 표가 덧붙여지며, 기존 계정(휴대폰 번호 없음)도 그대로 로그인됩니다.

## 운영 배포 — g-pass.site (예전 Connect-pass 자리)

```
GitHub hobbong21/1.Connect-pass (main push)
  ├─ CI: npm ci → check → test (SQLite + Memgraph)        (.github/workflows/ci.yml)
  └─ 배포: 테스트·운영 모드 기동 확인 → EC2 SSH            (.github/workflows/deploy.yml)
           └─ git reset --hard origin/main → deploy/setup-https.sh → deploy/ec2-deploy.sh
EC2 43.201.231.211
  nginx(:80/:443, deploy/ssl 인증서) ─▶ gpass(systemd, 127.0.0.1:3000) ─▶ ~/gpass-data/gpass.sqlite
```

- 비밀은 예전 그대로 `~/repo/1.Connect-pass/backend/.env`(JWT·SMTP·SMS·카카오·구글·포트원·Bedrock·`ADMIN_KEY`). 같은 JWT 비밀이라 기존 로그인 토큰이 이어진다.
- `deploy/ec2-deploy.sh`: Node 22(nvm) → `npm ci`·화면 빌드 → (처음 한 번) `pass-backend` 중지·원본 백업·데이터 이전 →
  `gpass` 서비스 설치·재시작, `pass-backend` 비활성 → 헬스 체크(실패하면 자동 되돌리기).
- GitHub 시크릿: `EC2_SSH_KEY`(필수), `EC2_HOST`·`EC2_USER`(선택), `SSL_KEY_B64_1~3`, `KAKAO_*` — 예전 저장소에 이미 있는 값.
- 자세한 배치·되돌리기: [REPLACEMENT_PLAN.md](REPLACEMENT_PLAN.md)

Docker 이미지(`Dockerfile`, `deploy/docker-compose.yml`, Caddy)는 다른 서버에 새로 올릴 때 쓰는 대안으로 남겨 둔다.

## 공개 전 확인 사항

순서가 있는 체크리스트와 현재 준비 상태는 [RELEASE.md](RELEASE.md)를 보세요.

- **인증번호 발송 공급자를 연결해야 합니다.** 메일(`SMTP_HOST`·`SMTP_PORT`·`SMTP_USER`·`SMTP_PASS`·`MAIL_FROM`) 또는
  문자(`SMS_PROVIDER=coolsms`·`COOLSMS_API_KEY`·`COOLSMS_API_SECRET`·`SMS_SENDER`)가 없으면, g-pass.site 운영본과 같이
  **운영에서도 `/api/auth/otp/request` 응답에 인증번호(`demoCode`)가 담깁니다** — 누구나 남의 번호로 가입할 수 있는 보안 위험입니다.
  (2026-10-19 문서 정정: 예전 문서의 "운영에서 501"은 교체 작업(P1)에서 운영본 동작으로 바뀐 뒤의 코드와 맞지 않았습니다.)
- HTTPS가 없으면 세션 쿠키에 `Secure` 속성이 붙지 않습니다.
- Google Fonts(Noto Sans KR)는 외부 호스트에서 불러옵니다. CSP가 `fonts.googleapis.com`과 `fonts.gstatic.com`만 추가로 허용합니다.
- `Permissions-Policy`는 같은 출처의 마이크(통화)와 카메라(Self ID 촬영, QR 스캔)만 허용합니다.
- 음성 통화: `GPASS_ICE_SERVERS`가 비어 있으면 같은 PC나 같은 LAN처럼 브라우저끼리 직접 닿는 경우에만 연결됩니다.
  공개 서비스라면 TURN 서버(coturn 등)를 준비하세요. 통화 상태도 단일 프로세스 메모리에 있습니다.
- API는 같은 출처(또는 Origin 헤더 없는 앱 클라이언트)만 허용합니다. Connect-pass의 `CORS_ORIGIN=*`은 옮기지 않았습니다.
- Telegram의 이름, 로고, QR 로그인 페이로드를 사용하거나 호환을 암시하지 마세요.
- 요청 제한(로그인·인증번호·PIN)은 프로세스 메모리에 저장됩니다. 여러 인스턴스로 확장하려면 공유 저장소가 필요합니다.
  Socket.IO 룸도 단일 프로세스를 전제로 합니다.
- SQLite 백업은 서버를 멈춘 상태에서 하거나 `VACUUM INTO`처럼 일관된 스냅샷을 만드는 방법을 사용하세요.
