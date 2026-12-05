#!/bin/bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"
source "$lab_root/endpoints.env"
results="$lab_root/proxy-results.jsonl"
: > "$results"
for count in 10 25 50; do
  for round in 1 2 3; do
    if test "$round" = 2; then order="double single"; else order="single double"; fi
    for tier in $order; do
      if test "$tier" = single; then url="$TT_LAB_SINGLE"; else url="$TT_LAB_DOUBLE"; fi
      params=$(node "$lab_root/harness/burst.mjs" "$url" personal "$count")
      printf '%s\n' "$params" | python3 -c 'import json,sys; r=json.load(sys.stdin); r["replicas"]=sys.argv[1]; r["round"]=int(sys.argv[2]); print(json.dumps(r))' "$tier" "$round"
    done
  done
done | tee "$results"

node "$lab_root/harness/burst.mjs" "$TT_LAB_DOUBLE" failover > "$lab_root/failover.jsonl" &
burst=$!
sleep 1
d stop -t 2 tt-speed-lab-web-b >/dev/null
wait "$burst"
cat "$lab_root/failover.jsonl"
d run --rm -d --name tt-speed-lab-web-b --network "$TT_LAB_NETWORK" --network-alias web-b \
      --cpus=1 --memory=420m --pids-limit=100 -p 127.0.0.1::3004 \
      -e PORT=3004 -e API_URL=http://api:6000 -e COOKIE_SECRET="$TT_LAB_COOKIE" \
      -e INTERNAL_API_KEY="$TT_LAB_KEY" -e THINK_TANK_ADMINS=demo1 tt-speed-lab-web:baseline >/dev/null
