# Personal experience lab

These scripts use synthetic accounts and notes in a dedicated local Colima profile. The Docker helper checks the daemon name, and the user-facing test listeners bind to loopback. The scripts do not use the root deployment Compose file. The recorded runs used a disposable December 5 app snapshot. Build the revision you want to measure for any new comparison, and record its SHA with the new results.

## Setup

From a Think Tank checkout with Docker, Colima, Node.js and Python available:

```bash
export TT_LAB_ROOT=$(mktemp -d /tmp/think-tank-personal.XXXXXXXX)
ln -s "$PWD/bench/personal-lab" "$TT_LAB_ROOT/harness"
mkdir -p "$TT_LAB_ROOT/docker-config"
colima start think-tank-lab --activate=false --runtime docker --cpus 4 --memory 6 --disk 30 --mount none
source "$TT_LAB_ROOT/harness/docker.sh"

d build -f Dockerfile.api -t tt-speed-lab-api:baseline .
d build -t tt-speed-lab-web:baseline frontend
bash "$TT_LAB_ROOT/harness/start.sh"
source "$TT_LAB_ROOT/endpoints.env"
```

The original lab used a Docker Buildx CLI plugin visible through the scratch Docker configuration. Make the host's installed plugin available in `$TT_LAB_ROOT/docker-config/cli-plugins` if your Docker CLI requires it. Choose a fresh lab environment for a fresh seed. The named `tt-speed-lab-*` volumes contain the synthetic database, attachments and transfer fixtures.

## Experiments

| Experiment | Command or reference |
| --- | --- |
| PWA startup, capture and search | Install Playwright in the scratch directory as shown below, then run `node "$TT_LAB_ROOT/harness/personal-pwa.mjs" "$TT_LAB_DIRECT" offline` |
| One or two frontends and frontend failover | `bash "$TT_LAB_ROOT/harness/proxy-test.sh"` |
| Personal requests during slow attachment uploads | `bash "$TT_LAB_ROOT/harness/media-worker-test.sh"` |
| SQL-only SQLite and PostgreSQL comparison | `bash "$TT_LAB_ROOT/harness/database-test.sh"` |
| Real personal HTTP comparison | [PostgreSQL lab](../postgres-personal/README.md) |
| Resumable transport across a container restart | `bash "$TT_LAB_ROOT/harness/tus-test.sh"` |
| Download progress, audio resume and private media | `bash "$TT_LAB_ROOT/harness/download-smoke.sh"` after installing Playwright |

```bash
npm --prefix "$TT_LAB_ROOT/tools" install playwright@1.57.0
"$TT_LAB_ROOT/tools/node_modules/.bin/playwright" install chromium
export TT_LAB_PLAYWRIGHT="$TT_LAB_ROOT/tools/node_modules/playwright"
node "$TT_LAB_ROOT/harness/personal-pwa.mjs" "$TT_LAB_DIRECT" offline
```

Set `TT_LAB_BROWSER` to a Chromium executable path to use an existing browser installation.

[Recorded results](results/summary.json) include the direct, one-replica and two-replica timings, frontend and shared API failure outcomes, and the browser and database comparisons. [Browser candidate patch](browser-candidate.patch) archives the shorter debounce and deferred Shared Feed request experiment so it can be applied in a disposable checkout if needed. The measured variant remains an experiment.

Use `colima stop think-tank-lab` when the lab is idle. See the [follow-up plan](../../docs/superpowers/plans/2026-12-05-personal-reliability-handoff.md) for the implementation order and acceptance checks.
