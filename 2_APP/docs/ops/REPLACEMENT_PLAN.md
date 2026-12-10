# g-pass.site 교체 계획 (Connect-pass → Gpass)

- 결정(2026-10-18, 소유자): **C. Gpass로 교체**, **B. 완료되면 바로 main 병합·자동 배포**
- 대상: GitHub `hobbong21/1.Connect-pass` (`main` 푸시 → g-pass.site 자동 배포), 기준 커밋 `06898d1`
- 주의: 로컬 `1.Connect-pass-main` 폴더는 첫 커밋(`c70d1ee`) 스냅샷이라 낡았다. 기준은 항상 GitHub 최신본이다.

## 운영 환경 (관찰)

| 항목 | 값 |
| --- | --- |
| 서버 | EC2 `43.201.231.211`, Ubuntu, 사용자 `ubuntu` |
| 도메인 | `g-pass.site` (nginx → `127.0.0.1:3000`, WebSocket 전달, `X-Forwarded-Proto`) |
| 앱 | systemd `pass-backend`, Node 20(nvm), `node dist/main.js`, `EnvironmentFile=backend/.env` |
| DB | Prisma **SQLite 파일** (`backend/.env`의 `DATABASE_URL`, 마이그레이션 10개) |
| 배포 | GitHub Actions: SSH → `git reset --hard origin/main` → npm 빌드 → `prisma migrate deploy` → `systemctl restart pass-backend` |
| 비밀 | 서버 `backend/.env`(JWT·SMTP·SMS·Kakao·Google·PortOne·Bedrock·ADMIN_KEY), GitHub 시크릿(EC2 키·SSL·Kakao) |
| 운영 부팅 조건 | JWT 시크릿 32자 이상, `CORS_ORIGIN` 도메인 제한, `OTP_DEMO_CODE` 금지 |

## 교체 원칙

1. **API 계약 동일**: 운영 77개 엔드포인트의 경로·요청·응답을 그대로 제공한다. Gpass 고유 기능(그룹 대화·통화·그래프 DB·그룹·관계 종류)은 추가 엔드포인트로 둔다.
2. **데이터 비파괴 이전**: 운영 Prisma SQLite 파일은 읽기만 하고 Gpass DB로 복사한다. 원본은 그대로 남는다.
3. **같은 비밀 재사용**: 서버의 `backend/.env`를 그대로 읽는다. 같은 JWT 시크릿이면 기존 로그인 토큰·refresh 토큰이 계속 유효하다.
4. **경로 유지**: `/login.html`(카카오·구글 OAuth 콜백 — 각 개발자 콘솔에 등록된 값), `/privacy-policy.html`, `/terms-of-service.html` 등 외부에 등록된 주소는 그대로 둔다.
5. **롤백 가능**: 기존 `pass-backend`는 중지·비활성만 하고 지우지 않는다. 문제가 생기면 이전 커밋으로 되돌려 재배포하면 원래 서비스와 원래 DB로 돌아간다.

## 운영 동작과 다르게 하는 점 (보안 결함 — 계약 모양은 유지)

| 운영 동작 | Gpass |
| --- | --- |
| 발송 공급자가 없으면 운영에서도 인증번호를 응답(`demoCode`)으로 돌려줌 → 누구나 아무 번호로 가입 가능 | **유지**(바꾸면 운영 가입이 막힘). 서버 로그에 경고를 남긴다. SMS·SMTP 설정 유지를 권고 |
| 공지 관리자 키 기본값 `1234` | 운영에서는 `ADMIN_KEY` 설정 필수(없으면 관리자 기능 거부). 비교는 시간 차 없는 방식 |
| 카카오 친구 조회 실패 시 가짜 친구 8명(김민수 등)을 돌려줌 | 개발 환경에서만. 운영은 빈 목록 + 실패 사유(`diagnostic`) |
| 증명서 구성원 `confirmed`를 클라이언트가 보냄, 구성원을 전체 가입자 **이름**으로 매칭 | 요청 모양은 같고, `confirmed`는 서버가 **상호 수락된 관계**로 판정, 매칭은 내 관계 안에서만. (이전된 기존 증명서 값은 그대로 보존) |
| VC 서명 비밀이 없으면 공개된 기본 문자열로 서명, 발급자 DID가 재시작마다 바뀜 | `VC_SIGNING_SECRET`이 없으면 JWT 비밀에서 파생한 값으로 서명(`demo: true`는 그대로), 발급자 DID 고정 |
| 포트원 키가 없으면 운영에서도 결제를 "승인" 처리 | 개발 환경에서만 시험 승인. 운영은 거부 |
| `/users/:id` | 운영도 이미 PII 제외 — 동일(`{id, name, avatar}` + `displayName`) |
| 예전 화면 주소(`/trust.html` 등) | `/`(Gpass 앱)로 302. `/login.html`(OAuth 콜백)·`/privacy-policy.html`·`/terms-of-service.html`은 같은 주소 |

## 단계

| 단계 | 내용 | 상태 |
| --- | --- | --- |
| P1 | 백엔드 동등성: 인증 21개(문자 가입·OTP 로그인·카카오/구글·휴대폰 연결·세션), 사용자 필드, 연락처(카카오 친구·메시지), 증명서(`/api/certs`, DID/VC), 그래프 네트워크(vis+Gpass 형식, root, 증명서 구성원), 결제, 신뢰 점수, 유전 상담, 건강정보, 공지, 메일·문자 발송 — `tests/pass-api`, `tests/live-api` | 완료 |
| P2 | 데이터 이전 `backend/scripts/migrate-connect-pass.mjs` — 원본 읽기 전용, 한 트랜잭션, 한 번만. 운영 마이그레이션 SQL로 만든 시험 DB로 검증(`tests/migrate`: 기존 비밀번호·간편번호·refresh 토큰 로그인, 관계·게시글·대화·증명서·결제·건강·공지) | 완료 |
| P3 | 화면: 문자 가입(이메일 선택)·인증번호 로그인·카카오/구글 버튼, `/login.html` 콜백, 약관 페이지, 설정›보안(신뢰 점수·휴대폰 연결·카카오 연결·로그인 기기), 새 메뉴 "건강 · 공지 · 결제", 연락처›카카오 친구, 예전 화면의 `pass_tokens`·`pass_device_id` 이어받기 | 완료 |
| P4 | 배포: `.github/workflows/deploy.yml` → `deploy/ec2-deploy.sh` (Node 22, 처음 한 번 이전, systemd `gpass`, 헬스 체크, 자동 되돌리기) | 완료 |
| P5 | `hobbong21/1.Connect-pass` `main`에 병합 → g-pass.site 자동 배포 → 배포 후 확인 | 진행 |

## 서버 배치

| 항목 | 값 |
| --- | --- |
| 서비스 | `gpass` (`deploy/gpass.service`), `node backend/src/server.mjs`, `127.0.0.1:3000`, `TRUST_PROXY=1` |
| 비밀 | 예전과 같은 `~/repo/1.Connect-pass/backend/.env` |
| DB | `~/gpass-data/gpass.sqlite` (저장소 밖) |
| 원본 백업 | `~/gpass-data/backup/connect-pass-<시각>.db` (원본 파일 자체도 그대로 남음) |
| 예전 앱 빌드 | `~/gpass-data/legacy-backend/{dist,node_modules}` (되돌리기용) |
| 그래프 엔진 | 운영은 SQLite 대체 저장소로 시작(Memgraph는 `GPASS_GRAPH_URL` 설정 시) |

## 되돌리기

- **자동**: 배포 중 설치·빌드·이전·헬스 체크가 실패하면 `ec2-deploy.sh`가 되돌린다. 첫 전환이면 gpass를 지우고 이전 커밋·예전 빌드·`pass-backend`로, 그 뒤 배포면 이전 Gpass 커밋으로 다시 빌드한다.
- **수동(첫 전환 이후 예전 서비스로)**: 서버에서
  `sudo systemctl disable --now gpass && cd ~/repo/1.Connect-pass && git reset --hard <예전 커밋> && rm -rf backend/dist backend/node_modules && cp -a ~/gpass-data/legacy-backend/. backend/ && sudo systemctl enable --now pass-backend`
  예전 서비스는 원본 DB를 그대로 쓴다. 전환 뒤 Gpass에서 생긴 데이터는 예전 DB에 없다.
- `main`을 되돌리는(revert) 것만으로는 부족하다: 예전 워크플로는 `gpass` 서비스를 끄지 않아 3000번 포트가 겹친다. 위 수동 절차를 먼저 한다.
