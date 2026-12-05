#!/bin/bash
set -euo pipefail
: "${TT_LAB_ROOT:?Set the dedicated lab directory}"
source "$TT_LAB_ROOT/harness/docker.sh"
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
n="${1:-600}"
prefix="tt-pg-personal-$n"
key=$(openssl rand -hex 32)
cookie=$(openssl rand -hex 32)
password=$(openssl rand -hex 20)
dsname="postgresql://lab:$password@$prefix-db:5432/notes"
export TT_LAB_COOKIE=$cookie TT_LAB_KEY=$key

cleanup() {
    d stop -t 2 "$prefix-web" "$prefix-api" "$prefix-db" >/dev/null 2>&1 || true
    d volume rm "$prefix-db" "$prefix-sqlite" "$prefix-pg-metrics" >/dev/null 2>&1 || true
    d network rm "$prefix" >/dev/null 2>&1 || true
}
if d network inspect "$prefix" >/dev/null 2>&1; then
    echo "A lab with this name already exists" >&2
    exit 1
fi
d network create "$prefix" >/dev/null
trap cleanup EXIT
d run --rm -d --name "$prefix-db" --network "$prefix" --cpus=2 --memory=784m \
    -e POSTGRES_PASSWORD="$password" -e POSTGRES_USER=lab -e POSTGRES_DB=notes \
    -v "$prefix-db:/var/lib/postgresql/data" postgres:17-alpine >/dev/null
for _ in $(seq 1 25); do
    if d exec "$prefix-db" pg_isready -h 127.0.0.1 -U lab -d notes >/dev/null 2>&1; then break; fi
    sleep 1
done
d exec "$prefix-db" pg_isready -h 127.0.0.1 -U lab -d notes
d run --rm --network "$prefix" \
    -e DB_PATH=/lab/notes.db -e TT_COMPARE_DSN="$dsname" \
    -v "$prefix-sqlite:/lab" tt-pg-personal-api:lab python seed.py "$n"

one() {
    local engine=$1
    local volume=$prefix-sqlite
    if [[ $engine == postgres ]]; then volume=$prefix-pg-metrics; fi
    d run --rm -d --name "$prefix-api" --network "$prefix" --network-alias api \
        --cpus=2.5 --memory=680m --pids-limit=160 -p 127.0.0.1::6000 \
        -e DB_PATH=/lab/notes.db -e INTERNAL_API_KEY="$key" -e TT_COMPARE_ENGINE="$engine" \
        -e TT_COMPARE_DSN="$dsname" -v "$volume:/lab" tt-pg-personal-api:lab \
        gunicorn -c wsgi.conf.py -b 0.0.0.0:6000 -w 4 --threads 4 --preload app_lab:app >/dev/null
    d run --rm -d --name "$prefix-web" --network "$prefix" --cpus=1 --memory=420m -p 127.0.0.1::3004 \
        -e PORT=3004 -e API_URL=http://api:6000 -e COOKIE_SECRET="$cookie" \
        -e INTERNAL_API_KEY="$key" tt-speed-lab-web:baseline >/dev/null
    export TT_COMPARE_API="http://$(d port "$prefix-api" 6000/tcp)"
    export TT_COMPARE_WEB="http://$(d port "$prefix-web" 3004/tcp)"
    for _ in $(seq 1 30); do
        if curl -fsS --max-time 2 "$TT_COMPARE_WEB/login" >/dev/null 2>&1 &&
            curl -fsS --max-time 2 -H "X-Internal-Key: $key" -H "X-Think-Tank-User: demo1" \
            "$TT_COMPARE_API/ideas/search?q=moon" >/dev/null 2>&1; then break; fi
        sleep 1
    done
    if ! node "$here/measure.mjs" "$engine" "$n" "$2"; then
        d logs --tail 35 "$prefix-api" >&2
        exit 1
    fi
    d stop -t 2 "$prefix-web" "$prefix-api" >/dev/null
}

one sqlite 1
one postgres 1
one postgres 2
one sqlite 2
