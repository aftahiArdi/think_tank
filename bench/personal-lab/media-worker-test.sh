#!/bin/bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"
source "$lab_root/endpoints.env"
for pair in 44 24 44; do
  if test "$pair" = 44; then workers=4; else workers=2; fi
  bash "$lab_root/harness/start-api.sh" "$workers" 4
  for mode in personal unbounded bounded; do
    node "$lab_root/harness/burst.mjs" "$TT_LAB_DIRECT" "$mode" 10 |
      python3 -c 'import json,sys
for line in sys.stdin:
    row=json.loads(line)
    row["workers"]=int(sys.argv[1])
    print(json.dumps(row))' "$workers"
  done
done | tee "$lab_root/media-worker-results.jsonl"
