# 퍼블리싱 체크리스트

배포 방식은 Connect-pass와 같습니다: GitHub `main` 푸시 → CI(검사·테스트) → Docker 이미지 GHCR 푸시 → EC2에서 compose 갱신.
자세한 환경 변수와 호스트 준비는 [DEPLOYMENT.md](DEPLOYMENT.md)를 보세요.

## 현재 준비 상태 (2026-10-18, 첫 게시 후)

| 항목 | 상태 |
| --- | --- |
| 깨끗한 설치 → 검사 → 빌드 → 테스트 | 통과(로컬에서 CI 순서 그대로 재현, 9/9) |
| 의존성 보안 감사 | 취약점 0 |
| 운영 모드 실행(헤더·캐시·인증) | 통과 |
| 정적 자산 캐시 무효화 | 빌드 시 `?v=<해시>` 자동 부착 |
| Docker 이미지 | **완료** — GitHub Actions에서 빌드, 운영 모드로 실행해 `/healthz`·정적 파일·OTP 501 확인 후 `ghcr.io/hobbong21/gpass:latest`·`:<SHA>`로 푸시 |
| Git 저장소 | **완료** — https://github.com/hobbong21/gpass (비공개), `main`. CI 통과 |
| 서버 배포(EC2) | **대기** — `EC2_HOST` 등 시크릿이 없어 Deploy 워크플로가 서버 단계를 건너뜀(이미지까지만 게시) |
| 인증번호 메일·SMS 발송 | **미연결** — 공급자가 없으면 운영에서도 OTP 응답에 인증번호가 담김(보안 위험, [DEPLOYMENT.md](DEPLOYMENT.md) 참고) |
| TURN 서버 | 미설정 — 다른 네트워크 간 음성 통화 불가 |

## 공개 전에 할 일 (순서대로)

1. **인증번호 발송 공급자 연결** — `backend/src/auth/routes.mjs`의 `/auth/otp/request`. 이것 없이 공개하면 아무도 가입할 수 없습니다.
2. ~~Git 저장소 만들기~~ — 완료: `hobbong21/gpass`(비공개). 공개로 바꾸려면 저장소 Settings › General › Danger Zone.
3. **GitHub 시크릿** — `EC2_HOST`, `EC2_USER`, `EC2_SSH_KEY`, `GHCR_USER`, `GHCR_TOKEN`.
4. **EC2 준비** — Docker 설치, `git clone https://github.com/hobbong21/gpass.git ~/gpass`(비공개라 PAT 필요), `deploy/.env` 작성
   (`DOMAIN`, `ACME_EMAIL`, `JWT_ACCESS_SECRET`/`JWT_REFRESH_SECRET`은 `openssl rand -base64 48`).
5. **DNS** — 도메인 A 레코드 → EC2 Elastic IP (Caddy가 HTTPS 인증서를 자동 발급).
6. **첫 배포** — `main` 푸시 또는 Actions › Deploy › Run workflow. 끝나면 아래 확인.
7. (선택) **TURN 서버** — `GPASS_ICE_SERVERS`.

## 배포 직후 확인

```bash
curl -s https://<도메인>/healthz                 # {"status":"ok","database":"ok"}
curl -sI https://<도메인>/ | grep -i strict-transport
```

- 브라우저에서 가입(공급자 연결 후) → 로그인 → 메시지 → 메뉴 화면 10개 열기 ([QA.md](../dev/QA.md) 3절)
- 서버 로그: `docker compose -f ~/gpass/deploy/docker-compose.yml logs app --tail 100`

## 되돌리기

이미지는 `latest`와 커밋 SHA 두 태그로 올라갑니다. 문제가 생기면 `deploy/.env`에
`GPASS_IMAGE=ghcr.io/<owner>/<repo>:<이전 SHA>`를 넣고 `docker compose up -d`.
DB는 `gpass-data` 볼륨에 남으며, 스키마 변경은 열·표 추가만 하므로 이전 이미지로 되돌려도 읽을 수 있습니다.
