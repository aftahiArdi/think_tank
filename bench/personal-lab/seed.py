import sqlite3
import sys
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

now = datetime.now(ZoneInfo("America/Vancouver"))
with sqlite3.connect(sys.argv[1]) as db:
    db.executemany(
        "INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)",
        [(u, f"demo{u}", "unused", now.date().isoformat()) for u in range(1, 11)],
    )
    for user in range(1, 11):
        db.executemany(
            "INSERT INTO ideas (id, user_id, content, timestamp) VALUES (?, ?, ?, ?)",
            [
                (user * 1000 + i, user,
                 f"{'Moonlight walk' if i % 7 == 0 else 'Private reflection'} {i}. Synthetic notebook for speed testing.",
                 (now - timedelta(minutes=71 * i)).strftime("%Y-%m-%d %H:%M:%S"))
                for i in range(600)
            ],
        )
print("Seeded 10 synthetic accounts and 6,000 synthetic notes.")
