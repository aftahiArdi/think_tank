"""Issue and revoke account-bound write credentials for capture clients."""
import argparse
from contextlib import closing
import hashlib
import os
from pathlib import Path
import re
import secrets
import sqlite3


def ensure_schema(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS capture_credentials (
            id TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            label TEXT NOT NULL,
            digest TEXT NOT NULL UNIQUE
        )
    """)


def _digest(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def capture_identity(conn, authorization):
    match = re.fullmatch(r"Bearer ([a-f0-9]{64})", authorization, flags=re.IGNORECASE | re.ASCII)
    if not match:
        return None
    row = conn.execute(
        """SELECT u.id, u.username FROM capture_credentials c
           JOIN users u ON u.id = c.user_id WHERE c.digest = ?""",
        (_digest(match[1]),),
    ).fetchone()
    return (row[0], row[1]) if row else None


def issue(conn, username, label):
    row = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
    if not row:
        raise ValueError("Account not found.")
    credential_id = secrets.token_hex(12)
    token = secrets.token_hex(32)
    conn.execute(
        "INSERT INTO capture_credentials (id, user_id, label, digest) VALUES (?, ?, ?, ?)",
        (credential_id, row[0], label, _digest(token)),
    )
    return credential_id, token


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    create = commands.add_parser("issue")
    create.add_argument("username")
    create.add_argument("label")
    remove = commands.add_parser("revoke")
    remove.add_argument("id")
    args = parser.parse_args()

    db = Path(os.environ.get("DB_PATH", "notes.db")).resolve()
    try:
        with closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True, timeout=15)) as conn, conn:
            ensure_schema(conn)
            if args.command == "issue":
                credential_id, token = issue(conn, args.username.strip().lower(), args.label)
            else:
                result = conn.execute("DELETE FROM capture_credentials WHERE id = ?", (args.id,))
                if result.rowcount != 1:
                    raise ValueError("Credential not found.")
    except (sqlite3.Error, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    if args.command == "issue":
        print(f"Credential ID: {credential_id}")
        print(f"Authorization: Bearer {token}")


if __name__ == "__main__":
    main()
