# 헬스케어커넥트 app (Flutter)

웹과 앱(Android·iOS)을 한 코드로 만드는 헬스케어커넥트 화면입니다. 기존 `frontend/`(바닐라 웹)를 옮기는 중이며,
서버(`backend/`)와 API는 그대로 씁니다. 다 옮길 때까지 예전 웹 화면도 `npm start`로 계속 쓸 수 있습니다.

## 실행

```powershell
# 웹: Flutter 웹을 빌드해 기존 서버가 같은 주소로 제공(같은 출처라 서버의 sameOrigin 검사를 통과)
npm run app:build:web     # 루트에서. app/build/web 생성(CanvasKit을 CDN 대신 함께 넣음 — 서버 CSP 때문)
npm run start:app         # → http://127.0.0.1:4173 (예전 화면은 npm start)

# 앱: 서버를 띄운 뒤 app 폴더에서
flutter run                                   # Android 에뮬레이터는 http://10.0.2.2:4173, iOS 시뮬레이터는 127.0.0.1:4173
flutter run --dart-define=GPASS_API=https://g-pass.site   # 다른 서버
```

- 앱의 인증은 `Authorization: Bearer`(15분) + 1회용 `refreshToken`(14일)입니다. 토큰은 기기 안 보안 저장소에 둡니다.
- 개발 빌드만 평문 HTTP를 허용합니다(Android `src/debug` 매니페스트, iOS `NSAllowsLocalNetworking`). 출시 빌드는 HTTPS 서버를 써야 합니다.
- `flutter run -d chrome`은 포트가 달라 서버가 다른 출처로 보고 막습니다. 웹은 위의 빌드 방식으로 확인하세요.

## 건강 관리 기록(2026-12-10)

참고 프로젝트 khub personal-healthdata에서 쓸 만한 기능을 옮겼습니다. 서버는 `backend/src/pass/care.mjs`(`/api/care/*`), 화면은 `screens/views/care_views.dart`입니다.
- 헬스케어 탭: 건강정보 · 바이탈(혈압·맥박·체온·혈당·체중, 참고 판정·변화 그래프) · 건강 일지(컨디션·수면·통증·피로 1~5, 운동, 영양제) · 복약(복용 시각 체크, 7일 복용률, 같은 이름 중복 경고) · 진료·검사(검사지 참고치로 낮음/정상/높음) · 예약 · 가족력(질환별 1·2·3차 가족 묶음) · 검진(나이·성별 국가검진) · 유전 상담
- 건강 홈 '오늘의 건강': 복약 체크 · 혈압 · 혈당 · 다음 예약 또는 오늘 일지
- 닥터: 바이탈이 범위를 크게 벗어나면 자동 상태 확인 메시지(종류마다 하루 한 번), 상태 확인에 바이탈·복약·3일 안 예약·가족력·검진·일지 항목 추가
- 옮기지 않은 것: 임의 건강 점수·가족 위험 %, 웨어러블·OCR·원격진료·연구 참여·보상·23andMe 연동

## 구조

2026-12-10부터 배치를 예전 웹(Connect-pass, `frontend/`)과 같게 바꿨습니다(하단 탭 없음). 같은 날 건강 앱 목적에 맞춰 휴대폰 배치를 바꿨습니다. 첫 화면은 건강 홈(`screens/views/home_view.dart`: 내 건강정보 · 우리 가족 · 가족력 상담 · 비상 연락처 · 연동 예정 데이터)이고, 하단 메뉴는 홈 · 대화 · 관계 · 신분·증명서 · 헬스케어이고, 공지 · 설정 · 결제는 상단 메뉴바(휴대폰 상단바 오른쪽, 넓은 화면은 대화 목록 머리글)에 있습니다. 고객센터 · 야간 모드 · 로그아웃은 설정 안의 하부 메뉴입니다. 건강 홈에서 가족 건강정보 공유(내가 고른 수락된 가족에게만, 혈액형·성별·키·몸무게·알레르기·복용약·기저질환; 서버 `/api/health/shares`, `/api/health/family`)를 켜고 끌 수 있습니다. 건강 홈 맨 위에는 AI 컨설턴트 닥터 카드가 있고, 누르면 닥터 화면(`screens/views/consultant_view.dart`)이 열립니다: 상태 확인(서버 사실 기반 규칙), 닥터 메시지(`consultant_messages`, 지금은 관리자 키로 `POST /api/consultant/messages`, 보내면 Socket.IO `consultant:message`로 바로 알림 · 하단 '홈' 배지), 닥터에게 물어보기(유전 상담 AI가 설정된 경우만), 유전체 연동 후 제공할 KDGSR·FDRM·PGDR 안내(자료: CHON 바이오뱅크 팸플릿)(대화방을 연 동안은 숨김, 넓은 화면은 대화 목록 아래). 휴대폰 상단바는 제목 한 줄이고 왼쪽에 ☰ 메뉴가 있습니다. 유전체 분석·생활 데이터는 서버에 없어 '연동 예정'으로만 표시합니다. 색·컴포넌트는 Flutter 쪽 디자인을 그대로 씁니다.

- 왼쪽: ☰ 메뉴(프로필 · 화면 11개 · 야간/주간 모드 · 로그아웃) + 검색 + 대화 목록 탭(전체 · 읽지 않음 · 저장됨) + 새 대화 버튼
- 오른쪽: 대화방 또는 고른 메뉴 화면. 대화방 ⋮ → 정보 패널(오른쪽에 겹침), 📞 → 1:1 음성 통화
- 폭 760px 이하(휴대폰)는 한 화면씩: 목록 → 대화방/메뉴 화면(← 로 돌아감)
- 단축키: Ctrl/⌘+K 검색, Esc 닫기

| 메뉴 | 파일 |
| --- | --- |
| 저장 항목 · 연락처(주소록·카카오 친구) · 소식 · 포인트 | `screens/views/saved_view.dart` · `contacts_view.dart` · `feed_view.dart` · `points_view.dart` |
| 관계 네트워크(받은 요청 · 관계 성운 · 가족 가계도 · 친구·관계 · 그룹 · 관계 종류) | `screens/views/relations_view.dart`, 성운은 `screens/relations/relation_nebula.dart`(그림·조작) · `nebula_model.dart`(배치·힘 시뮬레이션), 가족 노드는 `screens/relations/family/`(NODE-DESIGN에서 옮김: 규칙 · 배치 · 호칭 · 자리 배정 · 저장) |
| 내 신분 카드 · 증명서(본인 카드 만들기 · 신분증 촬영 인식 · QR 읽기 · 발급 · 문서 · 인쇄) | `screens/views/myid_view.dart`, `certificates.dart`, 인식은 `core/id_ocr.dart` |
| 헬스케어(건강정보 · 유전 상담) · 공지 · 결제 | `screens/views/services_view.dart` |
| 고객센터 · 설정(프로필 · 알림 · 개인정보 · 화면 · 보안 · 데이터) | `support_view.dart` · `settings_view.dart` |

```
lib/
├─ main.dart            앱 시작, 테마, 로그인 여부로 첫 화면 결정
├─ core/                config · api · realtime · session · theme · format · images · device_contacts · id_ocr(+ocr/ 엔진: 웹 tesseract.js, 앱 ML Kit)
├─ widgets/             common(Avatar, Section, Loader …) · kit(웹 화면 부품: WorkspaceHeader, PillTabs, ContactRow …)
└─ screens/             login · shell(목록·대화·정보 패널·레이아웃) · call(음성 통화) · views(메뉴 화면) · relations(관계 성운)
```

- 웹 빌드(`npm run app:build:web`)는 신분증 인식 엔진(tesseract.js·한국어 데이터)을 `build/web/vendor/tesseract/`로 함께 복사합니다(`scripts/copy-flutter-vendor.mjs`).
- 웹의 QR 읽기는 기존 웹처럼 브라우저 내장 인식기(BarcodeDetector)만 씁니다.
- 카메라·마이크는 브라우저에서 https(또는 localhost) 주소일 때만 열립니다.
- 앱 권한: Android는 `android/app/src/main/AndroidManifest.xml`(마이크·카메라·연락처 읽기·블루투스), iOS는 `ios/Runner/Info.plist`의 사용 목적 문구(마이크·카메라·사진·연락처). 실기기에서 권한 창은 아직 확인하지 않았습니다.

## 아직 옮기지 않은 것

- 로그인 화면의 테스트 계정 안내 상자(임시, `login_screen.dart`의 `_demoAccountBox`)는 로그인 정리 때 지움

## 확인

```powershell
flutter analyze
flutter test
```

## AI 건강 컨설턴트(2026-12-10)
- 닥터 화면 탭: 브리핑 · 상담 · 리듬 · 알림 설정 (`lib/screens/views/consultant_view.dart`)
- 헬스케어 › 활동 탭(`lib/screens/views/activity_tab.dart`): 걸음·활동·수면 직접 입력과 휴대폰 건강 데이터 가져오기
- 휴대폰 건강 데이터: `lib/core/health_sync.dart`(웹은 `health_sync_stub.dart`, 앱은 `health_sync_io.dart`, health 패키지)
  - 안드로이드: Health Connect 읽기 권한 3개, `MainActivity`는 `FlutterFragmentActivity`, compileSdk 37 · minSdk 26
  - iOS: `NSHealthShareUsageDescription` · `Runner/Runner.entitlements`(HealthKit). 실기기에서는 Xcode Signing & Capabilities에 HealthKit이 켜져 있는지 확인
- 서버: `backend/src/pass/coach.mjs`(브리핑 · 스케줄러 · 날씨 · 리듬 · AI 상담), AI는 공식 Anthropic SDK와 `claude-opus-5-5`
  - 키: `ANTHROPIC_API_KEY`(또는 `ant auth login` 후 `GPASS_AI=on`), 날씨 끄기: `GPASS_WEATHER=off`
- 건강 홈 맨 위의 닥터 대화창: `lib/screens/views/home_chat.dart`(닥터 › 상담과 같은 대화 기록)
- 유전 상담(`/api/genetics/advise`)도 Bedrock 대신 같은 Anthropic 연결과 AI 동의를 쓴다
- 홈 대화창 다섯 가지(닥터 온 캐릭터 · 브리핑 첫 말풍선 · 답 아래 바로 하기 · 음성 입력 speech_to_text · 가족에 대해 묻기 aboutUserId)

## 건강검진 기록 · 스마트워치 기록(2026-12-10)
- 서버: `backend/src/pass/records.mjs` — 검진(checkups · checkup_items, 공단 판정 기준 참고), 결과지 파일(checkup_files + `backend/data/files/`, `GPASS_FILES_DIR`), 스마트워치 원자료(wearable_samples)
- 공단 자동 연동: `POST /api/care/checkups/sync/nhis` 어댑터 자리만 있음(중계 서비스·마이헬스웨이 계약 필요). `GPASS_NHIS_PROVIDER=mock`은 시험용 견본
- 앱: 헬스케어 › 검진 맨 위 `checkups_view.dart`, 활동 탭 아래 '스마트워치 기록', 휴대폰 원자료 읽기 `DeviceHealth.readSamples`

## 건강 점수 · 위험 참고 · 약물유전체(2026-12-11)
- 헬스케어 › 건강 점수(`insights_view.dart`) ← 서버 `backend/src/pass/insights.mjs`(`/api/insights`, 표 `insight_profile`)
- Life's Essential 8(8개 다 있어야 종합, 식사는 한국 성인 영양지수 NQ-2021 18문항), 2013 PCE 10년 위험(40~79세, 참고), CPIC 약물유전체(결과지 표현형 직접 입력, 참고)

## 그래프 (2026-12-11)

- 공통 위젯 `lib/widgets/charts.dart`: `TimeChart`(선 · 점 · 막대 · 쌓은 막대 · 범위 막대, 기준선 · 띠, 눌러서 값 보기), `BulletBar`, `movingAverage`.
- 적용: 바이탈(혈압 두 선, 혈당 측정 상황별 점, 30일 · 90일 · 1년), 활동(걸음 + 7일 평균, 주간 활동 vs 150분, 수면 vs 7~9시간), 스마트워치(심박 범위, 수면 단계, 산소포화도), 검진 상세(항목별 추이, 점 색 = 판정), 영양지수(하 · 중 · 상 눈금 막대).
- 샘플 데이터: `backend/scripts/seed-health-sample.mjs` (데모 계정, `--clear`로 지움). QA 결과는 `1_기획서/04_QA결과.md`.

## 헬스케어 카드 구조 (2026-12-11)

- 1단계 `CareHub`(care_cards.dart): 항목 11개를 결과 카드로(서버 `/api/care/overview` 한 번 호출). 누르면 그 항목 화면.
- 2단계 항목 화면: 결과 카드 · 그래프 · 목록. 위 '← 헬스케어'로 돌아감.
- 3단계 입력: 결과 카드를 누르면 입력. 건강정보 · 건강 일지 · 활동은 `openEntryPage`로 전체 화면 양식(`entry: true`), 바이탈은 측정 카드를 누르면 그 항목 기록 창, 복약 · 진료 · 예약 · 가족력 · 검진은 기존 추가 창.
- 건강 홈 · 닥터에서 특정 항목으로 열면 그 항목 화면이 바로 열리고, 하단 메뉴로 열면 카드 목록부터.

## 안심 케어 (2026-12-11)

- 월 5,500원 정액(30일, 자동 재결제 없음). 화면: ☰ › 안심 케어(`guardian_view.dart`), 건강 홈 카드.
- 서버 `backend/src/pass/guardian.mjs`: 구독 · 대상자 동의 연결 · 위치(최근 1곳) · 위험 신호 알림(바이탈 · 워치 · SOS · 신호 없음 · 배터리).
- 대상자 위치 보고 `core/location_report.dart`(geolocator): 앱을 켜 둔 동안 5분마다. 백그라운드 위치 · 푸시는 아직 없음.
- 기준표와 QA는 `1_기획서/01_서비스_기획서.md` 8.1장.

## 이름 · 메뉴 개편 (2026-12-11)

- 앱 이름 `core/brand.dart`(kAppName · kAppSubtitle).
- 하단 메뉴 홈 · 헬스케어 · ＋ 기록(`shell/quick_record.dart`) · 가족(`views/family_view.dart`) · 대화. 상단 🔔 알림(`views/alerts_view.dart`) · 설정.
- `setView('guardian' | 'relations')`는 '가족' 탭의 해당 구역으로 연다.

## 오늘의 움직임 · 사진 복약 · 오늘의 공지 (2026-12-11)

- `views/today_move_card.dart`: 헬스케어 맨 위 걸음 · 화면 사용 시간(문구는 서버 `/care/today-move`).
- `core/screen_time.dart` + `MainActivity.kt`(채널 `hc/screen_time`): 안드로이드 사용 기록(`PACKAGE_USAGE_STATS`, 설정에서 허용).
- `views/med_photo.dart`: 복약 사진 저장 → 고른 복용 시각 체크(`/care/med-photos`).
- 홈 `_TodayNotice`: 오늘의 공지 칸.

## 유전체 결과 · 회원 탈퇴 · 내 데이터 내려받기 (2026-12-11)

- `views/genome_view.dart`: 헬스케어 › 유전체 결과(보고서 · 원본 파일 · 가족 공유, 서버 `/care/genome…`). 앱은 해석하지 않는다.
- `views/settings_view.dart`: 보안 › 회원 탈퇴(`/account/delete`, 확인 문구 '탈퇴합니다'), 데이터 › 내 데이터 내려받기(`/account/export` → JSON 저장).
- 기획서는 `1_기획서/01_서비스_기획서.md`(메뉴 순서 통합본), DB는 `05_DB_설계서.md`.
