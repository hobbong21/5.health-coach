# 문서 안내

Gpass 문서는 읽는 사람에 따라 네 폴더로 나뉩니다. 처음이라면 위에서부터 차례로 보세요.

| 폴더 | 누구를 위한 문서 | 문서 |
| --- | --- | --- |
| `guide/` | 앱을 쓰는 사람, 기획·운영 담당 | [USER_GUIDE.md](guide/USER_GUIDE.md) — 화면별 사용 설명서(가입·대화·연락처·소식·관계 네트워크·증명서·포인트·설정) |
| `dev/` | 코드를 고치는 개발자 | [ARCHITECTURE.md](dev/ARCHITECTURE.md) — 전체 구조·요청 흐름·폴더 지도 |
| | | [API.md](dev/API.md) — API 110개와 실시간 이벤트 전체 목록 |
| | | [DATABASE.md](dev/DATABASE.md) — SQLite 표 25개와 지우기 규칙 |
| | | [QA.md](dev/QA.md) — 자동 검사·브라우저 체크리스트와 실행 기록 |
| `ops/` | 배포·운영 담당 | [DEPLOYMENT.md](ops/DEPLOYMENT.md) — 환경 변수, Docker·EC2 배포 |
| | | [RELEASE.md](ops/RELEASE.md) — 출시 체크리스트, 되돌리기 |
| | | [REPLACEMENT_PLAN.md](ops/REPLACEMENT_PLAN.md) — g-pass.site를 Gpass로 교체하는 계획과 진행 상태 |
| `history/` | 왜 이렇게 만들었는지 알고 싶은 사람 | [DECISIONS.md](history/DECISIONS.md) — 소유자와 확정한 결정(날짜·이유) |
| | | [CONNECT_PASS_ANALYSIS.md](history/CONNECT_PASS_ANALYSIS.md) — Connect-pass 원본 분석과 이식 대응표 |
| | | [REVERSE_ENGINEERING.md](history/REVERSE_ENGINEERING.md) — 초기 Telegram 공개 화면 관찰 기록 |

패키지별 안내는 각 폴더의 README에 있습니다: [frontend/README.md](../frontend/README.md), [backend/README.md](../backend/README.md).

## 문서를 고칠 때

- 코드가 바뀌면 같은 커밋에서 해당 설명서를 고칩니다(API 추가 → `dev/API.md`, 표 추가 → `dev/DATABASE.md`, 화면 변경 → `guide/USER_GUIDE.md`).
- 소유자와 정한 것은 `history/DECISIONS.md`에 날짜와 함께, 검증한 것은 `dev/QA.md` "실행 기록"에 남깁니다.
- 확인하지 않은 것은 "미확인"으로 적습니다.
