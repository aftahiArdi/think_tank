#!/bin/bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"
source "$lab_root/endpoints.env"
d pull tusproject/tusd:v2.10.4
d volume create tt-speed-lab-tus >/dev/null
start() {
  d run --rm -d --name tt-speed-lab-tus --network "$TT_LAB_NETWORK" --user 0:0 \
    --cpus=0.75 --memory=130m -p 127.0.0.1::8080 \
    -v tt-speed-lab-tus:/data tusproject/tusd:v2.10.4 \
    -host=0.0.0.0 -port=8080 -upload-dir=/data -base-path=/files/ >/dev/null
  base="http://$(d port tt-speed-lab-tus 8080/tcp)"
  for attempt in $(seq 1 15); do
    if curl -s --max-time 2 -o /dev/null "$base/files/"; then return; fi
    sleep 1
  done
  return 1
}
offset() {
  curl -fsSI --max-time 5 -H 'Tus-Resumable: 1.0.0' "$1" |
    tr -d '\r' | awk 'tolower($1) == "upload-offset:" {print $2}'
}
chunk() {
  curl -fsS --max-time 10 -X PATCH -o /dev/null "$1" -H 'Tus-Resumable: 1.0.0' \
      -H 'Content-Type: application/offset+octet-stream' -H "Upload-Offset: $2" --data-binary "@$3"
}
trap 'd stop -t 2 tt-speed-lab-tus >/dev/null 2>&1 || true' EXIT
start
headers="$lab_root/tus-headers.txt"
python3 -c 'from pathlib import Path; import sys; p=Path(sys.argv[1]); (p/"tus-a.bin").write_bytes(b"a"*(2**20)); (p/"tus-b.bin").write_bytes(b"b"*(2**20))' "$lab_root"
curl -fsS --max-time 5 -X POST -d '' -D "$headers" -o /dev/null \
    -H 'Tus-Resumable: 1.0.0' -H 'Upload-Length: 2097152' "$base/files/"
slug=$(tr -d '\r' < "$headers" | awk 'tolower($1) == "location:" {print $2}' | awk -F/ '{print $NF}')
case "$slug" in ""|*[!a-f0-9-]*) exit 1;; esac
chunk "$base/files/$slug" 0 "$lab_root/tus-a.bin"
test "$(offset "$base/files/$slug")" = 1048576
d stop -t 2 tt-speed-lab-tus >/dev/null
start
test "$(offset "$base/files/$slug")" = 1048576
chunk "$base/files/$slug" 1048576 "$lab_root/tus-b.bin"
test "$(offset "$base/files/$slug")" = 2097152
expected=$(cat "$lab_root/tus-a.bin" "$lab_root/tus-b.bin" | shasum -a 256 | awk '{print $1}')
actual=$(curl -fsS --max-time 7 "$base/files/$slug" | shasum -a 256 | awk '{print $1}')
test "$expected" = "$actual"
echo 'tusd recovered its 1 MiB offset after recreating the container, then completed a byte-identical 2 MiB synthetic file.' | tee "$lab_root/resumable-result.txt"
