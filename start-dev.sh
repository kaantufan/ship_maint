#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

SEED=false
KILL_PORTS=true
PREPARE_ONLY=false

for arg in "$@"; do
  case "$arg" in
    --seed) SEED=true ;;
    --no-kill) KILL_PORTS=false ;;
    --prepare-only) PREPARE_ONLY=true ;;
    *) echo "Unknown option: $arg"; echo "Usage: ./start-dev.sh [--seed] [--no-kill] [--prepare-only]"; exit 1 ;;
  esac
done

log() {
  printf "\n[%s] %s\n" "$1" "$2"
}

ensure_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1"
    exit 1
  fi
}

ensure_command node
ensure_command npm

if [ ! -f "backend/.env" ]; then
  log INFO "backend/.env yok, .env.example kopyalanıyor"
  cp backend/.env.example backend/.env
  sed -i.bak 's/postgres:password@localhost:5432/postgres:postgres@localhost:5432/' backend/.env || true
  rm -f backend/.env.bak
fi

if [ "$KILL_PORTS" = true ]; then
  for port in 3001 5173; do
    pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
    if [ -n "$pids" ]; then
      log INFO "Port $port kullanan süreç(ler) durduruluyor: $pids"
      kill $pids || true
    fi
  done
fi

log INFO "Bağımlılıklar kontrol ediliyor"
[ -d node_modules ] || npm install
[ -d backend/node_modules ] || npm install --prefix backend
[ -d frontend/node_modules ] || npm install --prefix frontend

log INFO "Frontend esbuild binary eşleniyor"
npm rebuild esbuild --prefix frontend >/dev/null 2>&1 || npm install --prefix frontend

if command -v createdb >/dev/null 2>&1; then
  DB_URL_LINE="$(grep -E '^DATABASE_URL=' backend/.env | head -n1 || true)"
  DB_URL="${DB_URL_LINE#DATABASE_URL=}"
  DB_URL="${DB_URL%\"}"
  DB_URL="${DB_URL#\"}"
  if [ -n "$DB_URL" ]; then
    DB_JSON="$(node -e "const u=new URL(process.argv[1]); const db=(u.pathname||'/').replace(/^\//,'')||'postgres'; console.log(JSON.stringify({h:u.hostname||'localhost',p:u.port||'5432',u:decodeURIComponent(u.username||'postgres'),pw:decodeURIComponent(u.password||''),db}));" "$DB_URL")"
    DB_HOST="$(echo "$DB_JSON" | node -e "const o=JSON.parse(require('fs').readFileSync(0,'utf8')); process.stdout.write(o.h)")"
    DB_PORT="$(echo "$DB_JSON" | node -e "const o=JSON.parse(require('fs').readFileSync(0,'utf8')); process.stdout.write(o.p)")"
    DB_USER="$(echo "$DB_JSON" | node -e "const o=JSON.parse(require('fs').readFileSync(0,'utf8')); process.stdout.write(o.u)")"
    DB_PASS="$(echo "$DB_JSON" | node -e "const o=JSON.parse(require('fs').readFileSync(0,'utf8')); process.stdout.write(o.pw)")"
    DB_NAME="$(echo "$DB_JSON" | node -e "const o=JSON.parse(require('fs').readFileSync(0,'utf8')); process.stdout.write(o.db)")"

    log INFO "Veritabanı kontrol ediliyor: $DB_NAME@$DB_HOST:$DB_PORT"
    PGPASSWORD="$DB_PASS" createdb -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" "$DB_NAME" 2>/dev/null || true
  fi
fi

log INFO "Prisma şeması senkronlanıyor"
(
  cd backend
  npx prisma generate >/dev/null
  npx prisma db push --accept-data-loss >/dev/null
)

if [ "$SEED" = true ]; then
  log INFO "Seed çalıştırılıyor"
  (cd backend && npx prisma db seed)
fi

if [ "$PREPARE_ONLY" = true ]; then
  log OK "Hazırlık tamamlandı (--prepare-only)"
  exit 0
fi

log OK "API + WEB başlatılıyor (Ctrl+C ile durdur)"
exec npm run dev
