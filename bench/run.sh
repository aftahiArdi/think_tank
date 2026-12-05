#!/bin/bash
# Benchmark container on a COPY of the database; never touches the live app.
#   bench/run.sh WORKERS THREADS    (BENCH_IMAGE=... to test another image)
#   BENCH_SOURCE=1 mounts the working tree's *.py over the image (no rebuild)
#   bench/run.sh stop
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
STATE=${TMPDIR:-/tmp}/tt_bench_state    # remembers the temp folder between calls

cleanup() {
  docker rm -f tt_bench >/dev/null 2>&1 || true
  if [ -f "$STATE" ]; then rm -rf "$(cat "$STATE")"; rm -f "$STATE"; fi
}
cleanup
[ "${1:-}" = stop ] && exit 0
[ $# -eq 2 ] || { echo "usage: $0 WORKERS THREADS | stop" >&2; exit 1; }

DIR=$(mktemp -d); echo "$DIR" > "$STATE"; mkdir "$DIR/data"
sqlite3 "$ROOT/data/notes.db" ".backup $DIR/data/notes.db"
IMAGE=${BENCH_IMAGE:-$(docker inspect think_tank_api --format '{{.Image}}')}
EXTRA=()
if [ -n "${BENCH_SOURCE:-}" ]; then
  for f in "$ROOT"/*.py; do EXTRA+=(-v "$f:/app/$(basename "$f"):ro"); done
fi
docker run -d --name tt_bench "${EXTRA[@]}" -p 127.0.0.1:6999:6000 \
  -v "$DIR/data:/app/data" -v "$ROOT/uploads:/app/uploads:ro" \
  -e DB_PATH=/app/data/notes.db -e INTERNAL_API_KEY=benchkey "$IMAGE" \
  gunicorn -b 0.0.0.0:6000 -w "$1" --threads "$2" --timeout 300 --preload app:app >/dev/null
for _ in $(seq 100); do
  curl -s -o /dev/null localhost:6999/ && exit 0
  python3 -c 'import time; time.sleep(0.2)'
done
docker logs tt_bench; exit 1
