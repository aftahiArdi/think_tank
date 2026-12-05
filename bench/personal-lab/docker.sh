#!/bin/bash
set -euo pipefail
lab_root=${TT_LAB_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
export DOCKER_CONFIG="$lab_root/docker-config"
socket="$HOME/.colima/think-tank-lab/docker.sock"
test -S "$socket"
d() { docker --host "unix://$socket" "$@"; }
d info --format '{{.Name}}' | grep -q 'colima.*think-tank-lab'
