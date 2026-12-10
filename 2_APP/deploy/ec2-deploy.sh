#!/usr/bin/env bash
# g-pass.site EC2 배포(GitHub Actions의 SSH 단계에서 실행). 저장소는 ~/repo/1.Connect-pass에 이미 main으로 맞춰져 있다.
#
# 1) Node 22(nvm) 준비, 의존성 설치, 화면 빌드
# 2) 처음 한 번: 예전 pass-backend를 멈추고 운영 Prisma SQLite를 백업한 뒤 Gpass DB로 이전(원본은 그대로 둠)
# 3) gpass 서비스 설치·재시작, pass-backend는 중지·비활성(삭제하지 않음)
# 4) 헬스 체크 실패 시 이전 커밋·예전 빌드로 되돌리고 pass-backend를 다시 켠다(자동 되돌리기)
#
# 인자: $1 = 이번 배포 직전의 커밋(되돌리기용, 워크플로가 넘김)
# nvm.sh는 정의되지 않은 변수를 참조하므로 -u는 쓰지 않는다.
set -eo pipefail

REPO="$HOME/repo/1.Connect-pass"
ENVF="$REPO/backend/.env"
DATA_DIR="$HOME/gpass-data"
GPASS_DB="$DATA_DIR/gpass.sqlite"
LEGACY="$DATA_DIR/legacy-backend"
PREV_SHA="${1:-}"
mkdir -p "$DATA_DIR/backup"

# 예전 NestJS 앱의 빌드 산출물(backend/dist)과 의존성(backend/node_modules)은 git이 추적하지 않아 남아 있다.
# 그대로 두면 Gpass가 backend/node_modules의 예전 패키지(express 4 등)를 먼저 읽으므로, 처음 전환할 때 옆으로 옮겨 둔다.
if [ -f "$REPO/backend/dist/main.js" ] && [ ! -d "$LEGACY" ]; then
  mkdir -p "$LEGACY"
  mv "$REPO/backend/dist" "$LEGACY/dist"
  [ -d "$REPO/backend/node_modules" ] && mv "$REPO/backend/node_modules" "$LEGACY/node_modules"
  echo "[배포] 예전 앱 빌드를 $LEGACY 로 옮겼습니다(되돌리기용)"
fi

# 첫 전환인지(아직 gpass 서비스가 없는지)에 따라 되돌리는 방법이 다르다.
FIRST_SWITCH=no
[ -f /etc/systemd/system/gpass.service ] || FIRST_SWITCH=yes

rollback() {
  if [ "$FIRST_SWITCH" = yes ]; then
    echo "[배포] 되돌리기: gpass 중지 → 이전 커밋·예전 빌드 복원 → pass-backend 시작"
    sudo systemctl disable --now gpass 2>/dev/null || true
    sudo rm -f /etc/systemd/system/gpass.service
    sudo systemctl daemon-reload
    # 예전 서비스가 다시 쓰기 시작하므로, 이번에 옮긴 DB는 치워 두고 다음 배포에서 새로 이전한다.
    for suffix in "" "-wal" "-shm"; do
      [ -f "$GPASS_DB$suffix" ] && mv "$GPASS_DB$suffix" "$DATA_DIR/backup/gpass-rolled-back-$(date -u +%Y%m%dT%H%M%SZ).sqlite$suffix"
    done
    if [ -n "$PREV_SHA" ]; then git -C "$REPO" reset --hard "$PREV_SHA" || true; fi
    if [ -d "$LEGACY/dist" ]; then
      rm -rf "$REPO/backend/dist" "$REPO/backend/node_modules"
      cp -a "$LEGACY/dist" "$REPO/backend/dist"
      [ -d "$LEGACY/node_modules" ] && cp -a "$LEGACY/node_modules" "$REPO/backend/node_modules"
    fi
    sudo systemctl enable --now pass-backend 2>/dev/null || true
  elif [ -n "$PREV_SHA" ]; then
    echo "[배포] 되돌리기: 이전 Gpass 커밋($PREV_SHA)으로 다시 빌드해 재시작"
    git -C "$REPO" reset --hard "$PREV_SHA"
    (cd "$REPO" && npm ci --no-audit --no-fund && npm run build) || true
    sudo systemctl restart gpass || true
  fi
}

export NVM_DIR="$HOME/.nvm"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"
nvm install 22 >/dev/null
nvm use 22 >/dev/null
NODE_BIN="$(nvm which 22)"
echo "[배포] node $("$NODE_BIN" -v) ($NODE_BIN)"

cd "$REPO"
if ! npm ci --no-audit --no-fund || ! npm run build; then
  echo "[배포] 설치·빌드 실패"
  rollback
  exit 1
fi

# ---------- 운영 데이터 이전(한 번만) ----------
already_migrated() {
  [ -f "$GPASS_DB" ] || return 1
  # backend 폴더에서 실행해 작업공간의 better-sqlite3를 쓴다.
  "$NODE_BIN" --input-type=module -e "
    import Database from 'better-sqlite3';
    const db = new Database(process.argv[1], { readonly: true });
    const done = db.prepare(\"SELECT 1 FROM sqlite_master WHERE name = 'data_migrations'\").get()
      && db.prepare(\"SELECT 1 FROM data_migrations WHERE name = 'connect-pass'\").get();
    process.exit(done ? 0 : 1);
  " "$GPASS_DB"
}

SOURCE_DB=""
if [ -f "$ENVF" ]; then
  url="$(grep -E '^DATABASE_URL=' "$ENVF" | tail -1 | cut -d= -f2- | tr -d '"'"'" | sed 's/[[:space:]]*#.*$//')"
  path="${url#file:}"
  if [ -n "$path" ]; then
    case "$path" in
      /*) SOURCE_DB="$path" ;;
      *) SOURCE_DB="$REPO/backend/prisma/${path#./}" ;;
    esac
  fi
fi

cd "$REPO/backend"
if already_migrated; then
  echo "[배포] 데이터 이전은 이미 끝났습니다 ($GPASS_DB)"
elif [ -n "$SOURCE_DB" ] && [ -f "$SOURCE_DB" ]; then
  echo "[배포] 운영 DB 이전 시작: $SOURCE_DB → $GPASS_DB"
  # 이전 중 새 쓰기가 생기지 않게 예전 서비스를 먼저 멈춘다.
  sudo systemctl stop pass-backend 2>/dev/null || true
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  for suffix in "" "-journal" "-wal" "-shm"; do
    [ -f "$SOURCE_DB$suffix" ] && cp -p "$SOURCE_DB$suffix" "$DATA_DIR/backup/connect-pass-$stamp.db$suffix"
  done
  echo "[배포] 원본 백업: $DATA_DIR/backup/connect-pass-$stamp.db"
  if ! GPASS_DB_PATH="$GPASS_DB" NODE_ENV=migration "$NODE_BIN" scripts/migrate-connect-pass.mjs --source "$SOURCE_DB"; then
    echo "[배포] 이전 실패 — 대상 DB는 바뀌지 않았습니다"
    rm -f "$GPASS_DB" "$GPASS_DB-wal" "$GPASS_DB-shm"
    rollback
    exit 1
  fi
else
  echo "[배포] 이전할 운영 DB를 찾지 못했습니다(DATABASE_URL=${SOURCE_DB:-없음}) — 빈 DB로 시작합니다"
fi

# ---------- 서비스 전환 ----------
sed "s#@NODE_BIN@#$NODE_BIN#" "$REPO/deploy/gpass.service" | sudo tee /etc/systemd/system/gpass.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl disable --now pass-backend 2>/dev/null || true
sudo systemctl enable gpass >/dev/null 2>&1 || true
sudo systemctl restart gpass

healthy=no
for _ in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3000/healthz | grep -q '"status":"ok"'; then healthy=yes; break; fi
  sleep 1
done
if [ "$healthy" != yes ]; then
  echo "[배포] 헬스 체크 실패"
  sudo journalctl -u gpass -n 80 --no-pager || true
  rollback
  exit 1
fi

curl -fsS -o /dev/null -w "[배포] 앱(:3000) / HTTP %{http_code}\n" http://127.0.0.1:3000/
curl -fsS -o /dev/null -w "[배포] 앱(:3000) /login.html HTTP %{http_code}\n" http://127.0.0.1:3000/login.html
curl -fsS -o /dev/null -w "[배포] nginx(:80) HTTP %{http_code}\n" http://127.0.0.1:80/ || echo "[배포] nginx 응답 없음"
echo "[배포] 완료 — 수동 되돌리기 절차는 docs/ops/REPLACEMENT_PLAN.md '되돌리기' 참고"
