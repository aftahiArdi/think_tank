#!/bin/bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
name=tt-consolidation-lab
api=$name-api
web=$name-web
key=$(openssl rand -hex 32)
cookie=$(openssl rand -hex 32)
d network create "$name" >/dev/null
cleanup() {
  d stop -t 2 "$web" "$api" >/dev/null 2>&1 || true
  d network rm "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT
d create --rm --name "$api" --network "$name" --network-alias flask \
  -e INTERNAL_API_KEY="$key" -e MUSIC_USERS=collector -e THINK_TANK_ADMINS=collector "${TT_LAB_API_IMAGE:-tt-speed-lab-api:baseline}" \
  gunicorn -b 0.0.0.0:6000 -w 2 --threads 2 --preload merged_music_lab:application >/dev/null
d cp "$here/mock-music.py" "$api":/app/merged_music_lab.py
d start "$api" >/dev/null
d run --rm -d --name "$web" --network "$name" -p 127.0.0.1::3004 \
  -e PORT=3004 -e HOSTNAME=0.0.0.0 -e API_URL=http://flask:6000 \
  -e INTERNAL_API_KEY="$key" -e COOKIE_SECRET="$cookie" -e THINK_TANK_ADMINS=collector "${TT_LAB_WEB_IMAGE:-tt-speed-lab-web:baseline}" >/dev/null
export TT_SECURITY_ORIGIN="http://$(d port "$web" 3004/tcp)"
export TT_LAB_PLAYWRIGHT="$lab_root/tools/node_modules/playwright"
for _ in $(seq 1 20); do
  if curl -fsS --max-time 2 "$TT_SECURITY_ORIGIN/login" >/dev/null 2>&1; then break; fi
  sleep 1
done
if [[ -n $(d port "$api") ]]; then
  echo "Flask has a published port" >&2
  exit 1
fi
TT_SECURITY_TOKEN=$(d exec -i "$api" python - <<'PY'
import sqlite3
import bcrypt
import capture_credentials
with sqlite3.connect("notes.db") as db:
    password = bcrypt.hashpw(b"synthetic-local-lab", bcrypt.gensalt()).decode()
    db.executemany("INSERT INTO users (username,password_hash,created_at) VALUES (?,?,?)",
                   [(user,password,"2026-12-01") for user in ("collector","reader")])
    _, token = capture_credentials.issue(db, "collector", "Lab capture")
print(token)
PY
)
export TT_SECURITY_TOKEN
if ! node "$here/download-smoke.mjs"; then
  d logs --tail 16 "$api" >&2
  d logs --tail 16 "$web" >&2
  exit 1
fi
