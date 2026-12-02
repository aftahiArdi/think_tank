"""Push notifications via ntfy. Run every 10 minutes by cron on the host:

    docker exec think_tank_api python notify.py

1. Opens time capsules whose day has come and tells their owner.
2. Once a day, at their remind_hour if set (else the hour they usually write), nudges them if they
   haven't written anything yet today. Off per person in Settings.

Notifications never contain note text: only "a capsule opened" / "nothing yet".
"""
from collections import Counter
from datetime import datetime, timedelta

from app import APP_URL, VANCOUVER_TZ, _pretty_date, get_conn, ntfy_send, open_due_capsules

DEFAULT_HOUR = 17
WEEKLY_GOAL_DAYS = 3


def capsules(conn):
    open_due_capsules(conn)
    rows = conn.execute(
        'SELECT c.id, c.created_at, n.topic FROM capsules c '
        'JOIN notify_settings n ON n.user_id = c.user_id '
        'WHERE c.idea_id IS NOT NULL AND c.notified = 0 AND n.topic IS NOT NULL'
    ).fetchall()
    for r in rows:
        if ntfy_send(r['topic'], '📬 A time capsule just opened',
                     f"You sealed it on {_pretty_date(r['created_at'])}. Tap to read what past you wrote.",
                     click=f'{APP_URL}/?rewind=1', tags=['envelope']):
            conn.execute('UPDATE capsules SET notified = 1 WHERE id = ?', (r['id'],))
            conn.commit()


def usual_hour(conn, user_id, now):
    since = (now - timedelta(days=90)).strftime('%Y-%m-%d')
    hours = Counter(
        int(r[0]) for r in conn.execute(
            "SELECT substr(timestamp, 12, 2) FROM ideas WHERE user_id = ? AND timestamp >= ?",
            (user_id, since)) if r[0] and r[0].isdigit()
    )
    return hours.most_common(1)[0][0] if hours else DEFAULT_HOUR


def reminders(conn, now):
    today = now.strftime('%Y-%m-%d')
    for r in conn.execute(
        'SELECT user_id, topic, last_reminded, remind_hour FROM notify_settings '
        'WHERE topic IS NOT NULL AND remind = 1'
    ).fetchall():
        hour = r['remind_hour'] if r['remind_hour'] is not None else usual_hour(conn, r['user_id'], now)
        if r['last_reminded'] == today or now.hour != hour:
            continue
        conn.execute('UPDATE notify_settings SET last_reminded = ? WHERE user_id = ?', (today, r['user_id']))
        conn.commit()
        wrote = conn.execute(
            'SELECT 1 FROM ideas WHERE user_id = ? AND timestamp >= ? LIMIT 1', (r['user_id'], today)
        ).fetchone()
        if wrote:
            continue
        monday = (now - timedelta(days=now.weekday())).strftime('%Y-%m-%d')
        days = conn.execute(
            'SELECT COUNT(DISTINCT substr(timestamp, 1, 10)) FROM ideas WHERE user_id = ? AND timestamp >= ?',
            (r['user_id'], monday)).fetchone()[0]
        need = WEEKLY_GOAL_DAYS - days
        left = 7 - now.weekday()
        if need > 0 and need >= left:
            msg = "Write today or this week's streak slips. One line counts."
        elif need > 0:
            msg = f"{need} more day{'s' if need > 1 else ''} this week to hit your goal. One line counts."
        else:
            msg = "Today's still blank. One line is enough ✍️"
        ntfy_send(r['topic'], 'Think Tank', msg, click=f'{APP_URL}/?capture=text&prompt=today', tags=['pencil2'])


if __name__ == '__main__':
    conn = get_conn()
    now = datetime.now(VANCOUVER_TZ).replace(tzinfo=None)
    capsules(conn)
    reminders(conn, now)
    conn.close()
