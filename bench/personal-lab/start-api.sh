#!/bin/bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"
source "$lab_root/endpoints.env"
workers="${1:?worker count}"
threads="${2:?thread count}"
if d container inspect tt-speed-lab-api >/dev/null 2>&1; then
  d stop -t 3 tt-speed-lab-api >/dev/null
fi
d run --rm -d --name tt-speed-lab-api --network "$TT_LAB_NETWORK" --network-alias api \
    --cpus=2.5 --memory=680m --pids-limit=140 -p 127.0.0.1::6000 \
    -e DB_PATH=/app/data/notes.db -e INTERNAL_API_KEY="$TT_LAB_KEY" -e THINK_TANK_ADMINS=demo1 \
    -v tt-speed-lab-data:/app/data -v tt-speed-lab-uploads:/app/uploads \
    tt-speed-lab-api:baseline gunicorn -b 0.0.0.0:6000 -w "$workers" --threads "$threads" --timeout 300 --preload app:app >/dev/null
api_base="http://$(d port tt-speed-lab-api 6000/tcp)"
for n in $(seq 1 30); do
    if curl -s --max-time 2 -o /dev/null "$api_base/"; then break; fi
    sleep 1
done
curl -sS --max-time 3 -o /dev/null "$api_base/"
