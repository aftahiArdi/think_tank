# Personal search database comparison

This lab exercises the snapshot's Flask search, personal list and note-save handlers directly and through the existing Next.js proxy. The adapter is restricted to these three handlers. The SQLite case runs the existing SQL. The PostgreSQL case changes bind parameters, translates the link predicate and supplies indexed PostgreSQL full-text matching and cover-density ranking. It reuses the owner filter, tag and media hydration, exact count, serialization and idempotent note save. Flask still writes operational metrics to a separate local SQLite database in both cases.

The fixtures use ten synthetic accounts with either 600 or 2,000 notes each. Both engines get the same content, categories, attachment metadata, tags and replies. Verification covers totals and result shape, private-account isolation, filtering, immediate indexing and exactly-once note saves. Relevance order and text tokenization can differ between engines. This experiment does not port or test the rest of the application on PostgreSQL.

The runner requires the dedicated local Colima Docker daemon and the baseline app images from the [personal performance lab](../personal-lab/README.md). Set `TT_LAB_ROOT` to that lab directory with its existing `harness/docker.sh` and `docker-config`. From the checkout root, build and run:

```bash
source "$TT_LAB_ROOT/harness/docker.sh"
d build -t tt-pg-personal-api:lab bench/postgres-personal
bash bench/postgres-personal/run.sh 600
bash bench/postgres-personal/run.sh 2000
```

Run one dataset at a time. Each run alternates engine order over two rounds, samples one and ten concurrent clients, and emits p95 HTTP and database phase times in milliseconds. Requests run back to back per client, without simulated user think time. The experiment uses localhost listeners and disposable synthetic volumes. The 150 ms browser debounce, internet latency, rendering and cross-host traffic are outside these HTTP timings.
