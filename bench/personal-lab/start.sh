#!/bin/bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"
umask 077
cookie=$(openssl rand -hex 32)
key=$(openssl rand -hex 32)
network=tt-speed-lab
d network create "$network" >/dev/null
d volume create tt-speed-lab-data >/dev/null
d volume create tt-speed-lab-uploads >/dev/null
cat > "$lab_root/endpoints.env" <<EOF
export TT_LAB_COOKIE=$cookie
export TT_LAB_KEY=$key
export TT_LAB_NETWORK=$network
EOF
source "$lab_root/endpoints.env"
bash "$lab_root/harness/start-api.sh" 4 4
d exec -i tt-speed-lab-api python - /app/data/notes.db < "$lab_root/harness/seed.py"
for alias in web-a web-b; do
  d run --rm -d --name "tt-speed-lab-$alias" --network "$network" --network-alias "$alias" \
      --cpus=1 --memory=420m --pids-limit=100 -p 127.0.0.1::3004 \
      -e PORT=3004 -e API_URL=http://api:6000 -e COOKIE_SECRET="$cookie" \
      -e INTERNAL_API_KEY="$key" -e THINK_TANK_ADMINS=demo1 tt-speed-lab-web:baseline >/dev/null
done
d create --rm --name tt-speed-lab-nginx --network "$network" -p 127.0.0.1::8080 -p 127.0.0.1::8081 nginx:stable-alpine >/dev/null
d cp "$lab_root/harness/nginx.conf" tt-speed-lab-nginx:/etc/nginx/nginx.conf
d start tt-speed-lab-nginx >/dev/null
for alias in web-a web-b; do
  endpoint="http://$(d port "tt-speed-lab-$alias" 3004/tcp)"
  for n in $(seq 1 30); do
    if curl -fsS --max-time 2 "$endpoint/login" >/dev/null 2>&1; then break; fi
    sleep 1
  done
  curl -fsS --max-time 3 "$endpoint/login" >/dev/null
done
{
  printf 'export TT_LAB_DIRECT=http://%s\n' "$(d port tt-speed-lab-web-a 3004/tcp)"
  printf 'export TT_LAB_SINGLE=http://%s\n' "$(d port tt-speed-lab-nginx 8080/tcp)"
  printf 'export TT_LAB_DOUBLE=http://%s\n' "$(d port tt-speed-lab-nginx 8081/tcp)"
  printf 'export TT_LAB_PLAYWRIGHT=%q\n' "$lab_root/tools/node_modules/playwright"
} >> "$lab_root/endpoints.env"
source "$lab_root/endpoints.env"
curl -fsS --max-time 4 "$TT_LAB_SINGLE/login" >/dev/null
curl -fsS --max-time 4 "$TT_LAB_DOUBLE/login" >/dev/null
d ps --format '{{.Names}} {{.Ports}}'
