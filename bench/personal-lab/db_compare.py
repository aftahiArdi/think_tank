"""DB-only comparison. Synthetic data, equivalently indexed personal workloads."""
import concurrent.futures
import json
import os
import sqlite3
import time

import psycopg

SQLITE = os.environ.get("TT_LAB_SQLITE_FILE", "/tmp/personal-lab.sqlite3")
PG = os.environ["TT_LAB_PG_DSN"]

NOTES = [
    (u, n, f"{'moonlight walk' if n % 7 == 0 else 'private reflection'} {n} synthetic note")
    for u in range(1, 11) for n in range(600)
]


def seed():
    with sqlite3.connect(SQLITE) as db:
        db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE note(id INTEGER PRIMARY KEY, user_id INTEGER, stamp INTEGER, content TEXT, client TEXT);
            CREATE INDEX recent_user ON note(user_id, stamp DESC);
            CREATE UNIQUE INDEX client_user ON note(user_id, client);
            CREATE VIRTUAL TABLE fts USING fts5(content);
            CREATE TRIGGER fts_insert AFTER INSERT ON note BEGIN
              INSERT INTO fts(rowid, content) VALUES (new.id, new.content);
            END;
        """)
        db.executemany("INSERT INTO note(user_id, stamp, content) VALUES (?,?,?)", NOTES)
    with psycopg.connect(PG) as db:
        db.execute("""
            CREATE TABLE note(id BIGSERIAL PRIMARY KEY, user_id INTEGER, stamp INTEGER, content TEXT, client TEXT);
            CREATE INDEX recent_user ON note(user_id, stamp DESC);
            CREATE UNIQUE INDEX client_user ON note(user_id, client);
            CREATE INDEX content_search ON note USING gin(to_tsvector('simple',content));
        """)
        db.cursor().executemany("INSERT INTO note(user_id, stamp, content) VALUES (%s,%s,%s)", NOTES)
        db.execute("ANALYZE note")


def worker(args):
    name, concurrency, index = args
    user = index % 10 + 1
    if name == "sqlite":
        db = sqlite3.connect(SQLITE, isolation_level=None, timeout=5)
        db.execute("PRAGMA synchronous=NORMAL")
        param = "?"
        search = "SELECT note.id FROM note JOIN fts ON fts.rowid=note.id WHERE user_id=? AND fts MATCH 'moonlight' ORDER BY stamp DESC LIMIT 25"
    else:
        db = psycopg.connect(PG, autocommit=True)
        param = "%s"
        search = "SELECT id FROM note WHERE user_id=%s AND to_tsvector('simple',content) @@ plainto_tsquery('simple','moonlight') ORDER BY stamp DESC LIMIT 25"
    read = f"SELECT id, content FROM note WHERE user_id={param} ORDER BY stamp DESC LIMIT 25"
    write = "INSERT INTO note(user_id, stamp, content, client) VALUES ({}) ON CONFLICT(user_id, client) DO NOTHING".format(",".join([param] * 4))
    out = []
    try:
        for step in range(100):
            start = time.perf_counter()
            if step % 10 < 6:
                db.execute(read, (user,)).fetchall()
                label = "recent"
            elif step % 10 < 8:
                db.execute(search, (user,)).fetchall()
                label = "search"
            else:
                db.execute(write, (user, 700 + step, "synthetic new note", f"{concurrency}-{index}-{step}"))
                label = "save"
            out.append((label, (time.perf_counter() - start) * 1000))
    finally:
        db.close()
    return out


seed()
for concurrency in (1, 10, 25):
    for name in ("sqlite", "postgres"):
        start = time.perf_counter()
        with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as executor:
            observations = [row for rows in executor.map(worker, [(name, concurrency, i) for i in range(concurrency)]) for row in rows]
        values = {}
        for label in ("recent", "search", "save"):
            sample = sorted(ms for key, ms in observations if key == label)
            values[label] = round(sample[(len(sample) * 95 + 99) // 100 - 1], 2)
        print(json.dumps({"engine": name, "concurrency": concurrency,
                          "opsPerSec": round(len(observations) / (time.perf_counter() - start)),
                          "p95ms": values}), flush=True)
