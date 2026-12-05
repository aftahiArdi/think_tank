#!/usr/bin/env python3
"""List, block or unblock people who signed themselves up with Google.

    docker exec think_tank_api python manage_guests.py list
    docker exec think_tank_api python manage_guests.py block <username>
    docker exec think_tank_api python manage_guests.py unblock <username>

Blocking takes effect on their next request; their data is kept.
"""
import os
import sqlite3
import sys


def main(argv):
    conn = sqlite3.connect(os.environ.get('DB_PATH', 'notes.db'))
    if argv == ['list']:
        rows = conn.execute(
            'SELECT u.username, g.email, g.linked_at, g.blocked, '
            '(SELECT COUNT(*) FROM ideas i WHERE i.user_id = u.id) '
            'FROM google_accounts g JOIN users u ON u.id = g.user_id WHERE g.guest = 1 ORDER BY u.id').fetchall()
        for name, email, joined, blocked, notes in rows:
            print(f"{name:20} {email:35} joined {joined}  notes {notes}{'  BLOCKED' if blocked else ''}")
        print(f'{len(rows)} guest(s)')
    elif len(argv) == 2 and argv[0] in ('block', 'unblock'):
        cur = conn.execute(
            'UPDATE google_accounts SET blocked = ? WHERE guest = 1 AND user_id = '
            '(SELECT id FROM users WHERE username = ?)', (int(argv[0] == 'block'), argv[1]))
        conn.commit()
        if not cur.rowcount:
            sys.exit(f'No guest called {argv[1]}')
        print(f'{argv[0]}ed {argv[1]}')
    else:
        sys.exit(__doc__)


if __name__ == '__main__':
    main(sys.argv[1:])
