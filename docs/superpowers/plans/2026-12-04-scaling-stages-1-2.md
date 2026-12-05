# Scaling stages 1–2: measure, test the upload route, safe multiple workers

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record a baseline, prove the `/files` upload route works, and run the API safely on 4 workers.

**Architecture:** State that lives in one Python process moves into SQLite or a file lock, then gunicorn goes to `-w 4 --threads 4`. A throwaway tusd answers the routing question before stage 4 is planned.

**Tech Stack:** Flask, gunicorn, SQLite, pytest, tusd (spike only), Tailscale Serve.

**Spec:** `docs/superpowers/specs/2026-12-04-upload-scaling-design.md`. Stages 3–5 get their own plan after Task 2.

## Global Constraints

- gunicorn `-w 4 --threads 4`; no Redis, Postgres or second server.
- Max file 500 MB; guests 100 MB per file, 500 MB total, 1000 writes per day (unchanged).
- Login limit stays 8 failures per 600 s per username.
- `POST /upload` keeps working for the iOS Shortcut.
- Tests run with `.venv/bin/pytest`; load tests only against a copy of the database.
- Never delete or commit `data/` or `uploads/`.
- Work on branch `premium-pass`. The tree already holds other sessions' uncommitted work: stage only the files a task names, and commit only once the user has agreed to commits.
- Before editing, check `ListAgents` for another session working in Think Tank.

## Review Focus

- Several workers writing at once: requests wait for the lock; none fails with "database is locked".
- A worker killed mid guest upload: its reserved space frees itself within 1 hour.
- An account removed in one worker: no other worker keeps serving its old user ID.
- Two workers making the same thumbnail: both succeed and the file is never half written.
- A spray of made-up usernames: the failure table stays bounded (10000 rows).

---

### Task 1: Baseline benchmark

**Files:** Create `bench/run.sh`, `bench/load.py`, `bench/baseline.md`. Modify `.dockerignore` (add `bench/`).

**Interfaces:** Produces `bench/run.sh WORKERS THREADS` (starts container `tt_bench` on 127.0.0.1:6999 from the running API's image, with a `.backup` copy of the database in a `mktemp -d` folder, `uploads/` read-only, key `benchkey`) and `python3 bench/load.py each|mix`.

- [ ] **Step 1:** Write both scripts. `each`: median of 15 calls for every GET route. `mix`: 600 requests at concurrency 1, 5, 10, 25, 50, fixed random seed, printing req/s, p50, p95, p99, errors. The username is picked at run time (most ideas), never hard-coded. `run.sh` removes the container and database copy on exit via a `stop` subcommand.
- [ ] **Step 2:** Run `bench/run.sh 1 8 && python3 bench/load.py each && python3 bench/load.py mix`. Expected: `errors=0` on every line.
- [ ] **Step 3:** Save the output and date in `bench/baseline.md`; run `bench/run.sh stop`.
- [ ] **Step 4:** Commit `bench/` and `.dockerignore`.

### Task 2: Spike the `/files` route (throwaway)

**Files:** Create `docs/superpowers/specs/2026-12-04-files-route-spike.md` (findings only; no product code).

- [ ] **Step 1:** Look up the current tusd v2 release tag. Run it as container `tt_tusd_spike`, bound to `127.0.0.1:8760`, upload dir in a `mktemp -d` folder, `-behind-proxy -base-path /files/ -disable-download -max-size 524288000`.
- [ ] **Step 2:** Expose it **tailnet only**: `tailscale serve --bg --https=8443 --set-path /files http://127.0.0.1:8760/files/`. Check `tailscale funnel status` shows 443 unchanged and 8443 without Funnel. If it needs sudo, ask the user to run it.
- [ ] **Step 3:** With a 500 MB random file, upload with tus-js-client, kill the client halfway, resume. Expected: matching `sha256sum`, `Location` header under `/files/`, and request cookies visible to a logging hook.
- [ ] **Step 4:** Ask the user before any public Funnel test (it would briefly expose an upload endpoint without authentication).
- [ ] **Step 5:** Record the target URL form that worked, whether `chunkSize` was needed, and speed. Remove the container, temp folder and `tailscale serve --https=8443 off`.

### Task 3: Shared login limit and guest counters

**Files:** Create `shared_state.py`, `test_shared_state.py`. Modify `app.py` (auth and guest sections; `init_db`), `test_open_signup.py:16-17`, `Dockerfile.api` only if it does not copy `*.py` already.

**Interfaces (all take an open `sqlite3.Connection` and commit):**
- `ensure_schema(conn) -> None`: tables `login_failures(username, at)`, `guest_writes(username, day, count)`, `guest_reservations(id, username, bytes, at)`.
- `login_blocked(conn, username: str, now: float) -> bool`
- `record_login_failure(conn, username: str, now: float) -> None`
- `clear_login_failures(conn, username: str) -> None`
- `count_guest_write(conn, username: str, day: str, cap: int) -> bool`: False when over the cap.
- `reserve(conn, username: str, length: int, used: int, cap: int, now: float) -> int | None`: id, or None when `used + live reservations + length > cap`.
- `release(conn, reservation_id: int) -> None`

`now` is `time.time()` (monotonic clocks are not comparable across restarts). Check-then-write runs inside `BEGIN IMMEDIATE`; connections use `timeout=15`.

- [ ] **Step 1:** Write failing tests:

```python
def test_blocks_after_8_failures_then_expires(conn):
    for _ in range(8):
        record_login_failure(conn, "a", 1000.0)
    assert login_blocked(conn, "a", 1001.0)
    assert not login_blocked(conn, "a", 1000.0 + 601)

def test_guest_write_cap(conn):
    assert [count_guest_write(conn, "g", "2026-12-04", 2) for _ in range(3)] == [True, True, False]
    assert count_guest_write(conn, "g", "2026-12-05", 2)

def test_dead_reservation_expires(conn):
    assert reserve(conn, "g", 400, 0, 500, 1000.0)
    assert reserve(conn, "g", 400, 0, 500, 1001.0) is None
    assert reserve(conn, "g", 400, 0, 500, 1000.0 + 3601)

def test_failure_table_is_bounded(conn):
    for i in range(10050):
        record_login_failure(conn, f"u{i}", 1000.0)
    assert conn.execute("SELECT COUNT(*) FROM login_failures").fetchone()[0] <= 10000
```

Plus `test_parallel_reservations_never_exceed_cap`: 8 processes (`multiprocessing`) each reserve 100 with cap 500 against one file database; exactly 5 get an id and none raises.

- [ ] **Step 2:** Run `.venv/bin/pytest test_shared_state.py -q`. Expected: FAIL, no module `shared_state`.
- [ ] **Step 3:** Implement the module and replace `_login_failures`, `_login_lock`, `_guest_writes`, `_guest_reserved`, `_guest_lock` uses in `app.py`. `g.reserved` holds the reservation id. Responses and status codes stay as they are.
- [ ] **Step 4:** Run `.venv/bin/pytest -q`. Expected: all pass.
- [ ] **Step 5:** Commit the named files.

### Task 4: Cross-process locks, user ID cache, thumbnails

**Files:** Create `locks.py`, `test_multiworker.py`. Modify `app.py` (`get_user_id`, `_drop_empty_guest`, Google routes, `_make_thumb`), `test_google_auth.py:21`.

**Interfaces:** Produces `locks.file_lock(name: str)`, a context manager using `fcntl.flock` on a file beside `DB_PATH`; it serialises threads and processes.

- [ ] **Step 1:** Write failing tests:
  - `test_file_lock_serialises_processes`: 4 processes each do 50 unlocked-unsafe read-increment-write cycles on a text file inside `file_lock("t")`; result is `200`.
  - `test_deleted_user_is_not_cached`: call `get_user_id()` for a user, delete the row directly in SQLite, call again; result is `None`.
  - `test_concurrent_thumbnails`: 4 processes call `_make_thumb(name, 240)` for one JPEG; all return the same path, `Image.open(path).verify()` passes, no `*.tmp` remains.
- [ ] **Step 2:** Run `.venv/bin/pytest test_multiworker.py -q`. Expected: FAIL.
- [ ] **Step 3:** Replace `_google_lock` with `file_lock("google")`; delete `_user_id_cache` (the lookup is a unique-index read); make the thumbnail temp name unique per call (`tempfile.mkstemp` in the destination folder) and keep `_thumb_lock` as the per-process limit.
- [ ] **Step 4:** Run `.venv/bin/pytest -q`. Expected: all pass.
- [ ] **Step 5:** Commit the named files.

### Task 5: Faster `/stats/overview`

**Files:** Modify `app.py` (`stats_overview`). Test: `test_reflection.py`.

- [ ] **Step 1:** Add `test_overview_accepts_date_only_timestamp`: ideas stamped `'2026-12-01'` and `'2026-12-01 09:30:00'` give `total == 2`, `active_days == 1`, `hours[9] == 1`, `hours[0] == 1`. Run it; expected PASS (it pins current behaviour).
- [ ] **Step 2:** Profile with `cProfile` on a database copy and record the top three costs.
- [ ] **Step 3:** Replace `strptime` with `datetime.fromisoformat` (stamps in the same loop and in `active`); change anything else only if the profile names it.
- [ ] **Step 4:** Run `.venv/bin/pytest -q` (all pass). Compare the route's JSON for one user before and after on the same copy: identical. Record both timings.
- [ ] **Step 5:** Commit the named files.

### Task 6: Run 4 workers and deploy

**Files:** Modify `docker-compose.yml` (flask `command`), `Dockerfile.api` (`CMD`), `CLAUDE.md` (stack line), `bench/baseline.md`.

- [ ] **Step 1:** Set `-w 4 --threads 4 --timeout 300 --preload` in both places.
- [ ] **Step 2:** Tell the user the build downloads dependencies (50 GB daily limit) and restarts the API; get a go-ahead.
- [ ] **Step 3:** `docker tag think_tank-flask:latest think_tank-flask:pre-workers-20261204`, back up the database with `sqlite3 ... ".backup"`, then `docker compose build flask`.
- [ ] **Step 4:** Run `bench/run.sh 4 4` against the new image, then `load.py mix`. Expected: `errors=0`, p95 under 150 ms at concurrency 10. If it misses, report the number and stop.
- [ ] **Step 5:** `docker compose up -d flask`. Check: `docker top think_tank_api` shows 5 gunicorn processes, `https://ardi.tail351339.ts.net/login` returns 200, `docker logs think_tank_api --since 5m` has no `Traceback` or `database is locked`.
- [ ] **Step 6:** Record results, commit. Rollback: retag the `pre-workers` image as `latest`, restore the old command, `docker compose up -d flask`.
