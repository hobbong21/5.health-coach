# 데이터베이스 설명서

> 2026-12-11부터 최신 설계서는 `1_기획서/05_DB_설계서.md`(표 58개, 실제 스키마에서 자동 생성)입니다. 스키마 변경은 `backend/src/db/migrations.mjs`에 새 번호로만 더합니다. 아래는 초기(표 25개) 설명으로 남겨 둡니다.

원본 데이터는 SQLite 파일 하나입니다(기본 `backend/data/gpass.sqlite`, `GPASS_DB_PATH`로 변경, WAL 모드).
스키마는 `backend/src/db/database.mjs`에 있고, 서버가 시작할 때 **없는 표·열만 덧붙입니다**(`CREATE TABLE IF NOT EXISTS`,
"열이 없으면 `ALTER TABLE … ADD COLUMN`"). 기존 데이터를 지우거나 바꾸는 이전은 하지 않습니다.

Memgraph를 쓰면 관계·그룹이 그래프로 복사되지만, 사본이라 서버가 시작할 때 SQLite에서 다시 만듭니다.

## 표 목록 (25개)

### 계정·로그인

| 표 | 내용 | 주요 열 |
| --- | --- | --- |
| `users` | 사용자 | `id`, `email`(대소문자 무시·유일), `display_name`, `password_hash`(bcrypt), `phone`(E.164), `phone_verified`, `avatar`, `gender`, `birth`(YYMMDD), `status`(active·deleted), 비밀번호 잠금 열, `provider`(local·kakao·google), `provider_id`, 카카오 토큰, `created_at`·`updated_at` |
| `sessions` | 브라우저 세션 | `token_hash`(sha256), `user_id`, `expires_at` |
| `refresh_tokens` | 앱 갱신 토큰(1회용) | `token_hash`, `device_id`, `expires_at`, `revoked_at`, `last_used_at` |
| `auth_codes` | 인증번호 | `channel`(email·sms), `target`, `code_hash`, `purpose`, `attempts`/`max_attempts`, `expires_at`, `consumed_at`, `ip_address` |
| `device_pins` | 기기별 간편번호 | `user_id`+`device_id` 유일, `pin_hash`, `failed_tries`, `locked_until` |

### 메신저

| 표 | 내용 | 주요 열 |
| --- | --- | --- |
| `conversations` | 대화방 | `kind`(direct·group·self), `title`, `created_by` |
| `conversation_members` | 참여자와 읽음 커서 | `conversation_id`+`user_id`, `last_read_message_id` |
| `messages` | 메시지(소프트 삭제) | `conversation_id`, `sender_id`, `body`(1~4000자), `deleted_at` |

### 관계·그룹·연락처·소식

| 표 | 내용 | 주요 열 |
| --- | --- | --- |
| `relations` | 관계(한 방향 한 행) | `from_user_id`→`to_user_id`, `kind`(family·friend·class·work·other), `subtype`(parents·siblings·student·teacher·1·`type:<id>` …), `meta`(JSON: 사용자 정의 이름 등), `status`(pending·confirmed·rejected·revoked), `birth_order`, `confirmed_at`. 같은 쌍+종류는 하나. 수락하면 반대 방향 행이 생김 |
| `relation_types` | 사용자 정의 관계 종류 | `owner_user_id`, `category`, `name`, `reverse_name`, `degree`(촌수 0~20) |
| `groups` | 그룹(개수 제한 없음) | `owner_user_id`, `name`, `kind`(자유 입력: 가족·학교·회사·동호회 …), `description` |
| `group_members` | 그룹 구성원 | `group_id`, `user_id` **또는** `placeholder_name`(미가입자), `role`, `status`(invited·confirmed·declined·placeholder) |
| `contact_links` | 전화번호로 찾은 연락처 | `owner_user_id`, `hashed_phone`(sha256만), `target_user_id`(가입자면), `display_name`, `invited_at` |
| `user_graphs` | 화면용 그래프 문서 | `user_id`+`kind`(family·group·class·company), `data`(JSON) |
| `posts` · `post_likes` · `post_comments` | 소식·좋아요·댓글 | `audience`(friends·extended·public), `like_count`·`comment_count`, 소프트 삭제 |

### 증명서·본인 카드·포인트

| 표 | 내용 | 주요 열 |
| --- | --- | --- |
| `certificates` | 증명서 | `kind`(family·club·class·company), `title`, `custom_title`, `custom_image`, `members`(JSON: `id·name·relation·confirmed·confirmedAt`), `issued_at`, `did`, `vc_jwt`, `chat_conversation_id`(구성원 그룹 대화) |
| `self_ids` | 본인 카드(본인 입력) | `user_id`, `data`(JSON: `name·birth·gender·type·method·source:"self_declared"`). 사진은 저장하지 않음 |
| `point_ledger` | 포인트 적립 | `user_id`+`key` 유일(같은 일로 두 번 적립 불가), `rule_id`, `points` |
| `point_spent` | 포인트 사용 | `amount`, `reason` |

### 고객센터·운영본 서비스

| 표 | 내용 |
| --- | --- |
| `support_tickets` | 문의(`category`, `title`, `body`, `status`) |
| `payments` | 결제(포트원 `payment_id`, `amount`, `status`, 원본 응답) |
| `health_info` | 건강정보(혈액형·키·몸무게·알레르기·복용약·지병·비상 연락처) |
| `notices` | 공지 |

## 삭제한 기능의 표

보이스피싱 방지(2026-10-19 삭제)의 `safety_settings`·`safety_reports`·`blocked_numbers`는 새 DB에는 만들지 않습니다.
예전 DB에 이미 있는 표와 데이터는 지우지 않고 그대로 둡니다(덧붙이기만 하는 이전 원칙). 그 기능으로 쌓인 포인트(`safeCall`·`vpReport`·`vpBlocked`)도
`point_ledger`에 남지만 포인트 화면과 합계에서는 빠집니다.

## 지우기 규칙

- 사용자를 지우면(`DELETE /users/me`) `status='deleted'`로 표시하고 세션·토큰을 폐기합니다(행은 남김).
- 실제로 행을 지우면 대부분의 표가 `ON DELETE CASCADE`로 함께 지워집니다. `messages.sender_id`와 `conversations.created_by`는
  CASCADE가 아니므로 먼저 지워야 합니다(`scripts/seed-demo.mjs`의 `reset()`이 이 순서를 따름).

## 테스트용 데이터

`npm run seed:demo`가 가짜 인물 50명(`dummy-NN@gpass.test`)과 관계·그룹 4개·증명서 3장·소식 5개를 넣습니다.
자세한 내용은 [backend/README.md](../../backend/README.md#테스트용-더미-데이터)를 보세요.
