# send_daily_email.py
import os
import sqlite3
from datetime import datetime
import pytz
import smtplib
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
from dotenv import load_dotenv

# -------------------- CONFIG --------------------
load_dotenv()

DB_PATH = "/home/ardi/Projects/think_tank/data/notes.db"
VANCOUVER_TZ = pytz.timezone("America/Vancouver")

SENDER_EMAIL = os.environ.get("MAIL_USERNAME")
SENDER_PASSWORD = os.environ.get("MAIL_PASSWORD")
RECIPIENT_EMAIL = os.environ.get("MAIL_USERNAME")
SMTP_SERVER = os.environ.get("MAIL_SERVER", "smtp.gmail.com")
SMTP_PORT = int(os.environ.get("MAIL_PORT", 587))


MOOD_LABELS = {
    1: "Very Unpleasant",
    2: "Unpleasant",
    3: "Slightly Unpleasant",
    4: "Neutral",
    5: "Slightly Pleasant",
    6: "Pleasant",
    7: "Very Pleasant",
}

MOOD_COLORS = {
    1: "#7c3aed",
    2: "#6366f1",
    3: "#818cf8",
    4: "#3b82f6",
    5: "#60a5fa",
    6: "#f59e0b",
    7: "#f97316",
}


# -------------------- DB HELPERS --------------------

def get_moods_for_date(target_date):
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    date_str = target_date.strftime("%Y-%m-%d")
    cursor.execute("""
        SELECT mood_value, timestamp, label
        FROM moods
        WHERE DATE(timestamp) = ?
        ORDER BY timestamp
    """, (date_str,))
    rows = cursor.fetchall()
    conn.close()
    return [dict(row) for row in rows]


def get_ideas_for_date(target_date):
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()
    date_str = target_date.strftime("%Y-%m-%d")
    cursor.execute("""
        SELECT i.content, i.timestamp, c.name as category_name, c.color as category_color
        FROM ideas i
        LEFT JOIN categories c ON i.category_id = c.id
        WHERE DATE(i.timestamp) = ?
        ORDER BY i.timestamp
    """, (date_str,))
    rows = cursor.fetchall()
    conn.close()
    return [dict(row) for row in rows]


# -------------------- EMAIL --------------------

def send_daily_ideas_email():
    now = datetime.now(VANCOUVER_TZ)
    today = now.date()

    ideas = get_ideas_for_date(today)
    moods = get_moods_for_date(today)

    if not ideas and not moods:
        print(f"No ideas or moods to email for {today}")
        return

    idea_count = len(ideas)
    subject = f"💡 Think Tank — {today.strftime('%B %d, %Y')} ({idea_count} idea{'s' if idea_count != 1 else ''})"

    html_content = f"""
    <html>
        <body style="font-family: sans-serif; color: #111; max-width: 600px; margin: 0 auto; padding: 24px;">
    """

    # Mood section
    if moods:
        avg = sum(m['mood_value'] for m in moods) / len(moods)
        avg_label = MOOD_LABELS[round(avg)]
        avg_color = MOOD_COLORS[round(avg)]

        html_content += f"""
            <h3 style="margin-top: 0; margin-bottom: 12px; font-size: 1em; color: #555;">
                Mood today &mdash; <span style="color:{avg_color};">{avg_label}</span>
                <span style="font-weight: normal; color: #999;">({avg:.1f} avg, {len(moods)} check-in{'s' if len(moods) != 1 else ''})</span>
            </h3>
            <ul style="list-style: none; padding: 0; margin: 0 0 24px 0;">
        """
        for m in moods:
            ts = datetime.strptime(m['timestamp'], "%Y-%m-%d %H:%M:%S").strftime('%I:%M %p').lstrip('0')
            color = MOOD_COLORS[m['mood_value']]
            level = MOOD_LABELS[m['mood_value']]
            descriptor = f" &middot; <strong>{m['label']}</strong>" if m['label'] else ""
            html_content += f"""
                <li style="padding: 6px 0; border-bottom: 1px solid #f0f0f0; font-size: 0.9em;">
                    <span style="color: #999; min-width: 60px; display: inline-block;">{ts}</span>
                    <span style="color:{color}; font-weight: 600;">{level}</span>{descriptor}
                </li>
            """
        html_content += "</ul>"

    # Ideas section
    if ideas:
        html_content += f"""
            <h3 style="margin-top: 0; margin-bottom: 12px; font-size: 1em; color: #555;">
                Ideas captured
            </h3>
            <ul style="padding-left: 20px; margin: 0 0 24px 0;">
        """
        for row in ideas:
            timestamp = datetime.strptime(row['timestamp'], "%Y-%m-%d %H:%M:%S").strftime('%I:%M %p').lstrip('0')
            category = f" <span style='background:{row['category_color']}22;color:{row['category_color']};padding:1px 6px;border-radius:99px;font-size:0.8em;'>{row['category_name']}</span>" if row['category_name'] else ""
            html_content += f"<li style='margin-bottom:6px;font-size:0.9em;'><strong>{timestamp}:</strong>{category} {row['content']}</li>\n"
        html_content += "</ul>"

    html_content += """
            <p style="color: #bbb; font-size: 0.8em; margin-top: 24px;">
                Think Tank daily summary
            </p>
        </body>
    </html>
    """

    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = SENDER_EMAIL
    msg["To"] = RECIPIENT_EMAIL
    msg.attach(MIMEText(html_content, "html"))

    with smtplib.SMTP(SMTP_SERVER, SMTP_PORT) as server:
        server.starttls()
        server.login(SENDER_EMAIL, SENDER_PASSWORD)
        server.send_message(msg)

    print(f"✅ Email sent successfully at {now.strftime('%Y-%m-%d %H:%M:%S %Z')}")


if __name__ == "__main__":
    send_daily_ideas_email()
