#!/bin/bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"
source "$lab_root/endpoints.env"
pg_secret=$(openssl rand -hex 20)
d volume create tt-speed-lab-pg-compare >/dev/null
d volume create tt-speed-lab-sqlite-compare >/dev/null
d run --rm -d --name tt-speed-lab-postgres --network "$TT_LAB_NETWORK" --network-alias pg-lab \
    --cpus=2.5 --memory=520m --pids-limit=100 \
    -e POSTGRES_PASSWORD="$pg_secret" -e POSTGRES_USER=lab -e POSTGRES_DB=personal \
    -v tt-speed-lab-pg-compare:/var/lib/postgresql/data postgres:17-alpine >/dev/null
trap 'd stop -t 2 tt-speed-lab-postgres >/dev/null 2>&1 || true' EXIT
for n in $(seq 1 24); do
  if d exec tt-speed-lab-postgres pg_isready -h 127.0.0.1 -U lab -d personal >/dev/null 2>&1; then break; fi
  sleep 1
done
d exec tt-speed-lab-postgres pg_isready -h 127.0.0.1 -U lab -d personal
d run --rm -i --network "$TT_LAB_NETWORK" --cpus=2.5 --memory=420m \
    -v tt-speed-lab-sqlite-compare:/lab-db -e TT_LAB_SQLITE_FILE=/lab-db/notes.sqlite3 \
    -e TT_LAB_PG_DSN="postgresql://lab:$pg_secret@pg-lab:5432/personal" \
    tt-speed-lab-api:baseline sh -ec 'python -m pip install --disable-pip-version-check -q "psycopg[binary]==3.2.13" >&2; python -u -' \
    < "$lab_root/harness/db_compare.py" | tee "$lab_root/database-results.jsonl"
