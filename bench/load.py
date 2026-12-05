#!/usr/bin/env python3
"""Time the read routes of the benchmark container (see run.sh).
  load.py each   median of 15 calls per route
  load.py mix    600 requests at concurrency 1, 5, 10, 25, 50
"""
import os
import random
import sqlite3
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = 'http://127.0.0.1:6999'
state = os.path.join(os.environ.get('TMPDIR', '/tmp'), 'tt_bench_state')
db = sqlite3.connect(os.path.join(open(state).read().strip(), 'data', 'notes.db'))
USER = db.execute('SELECT u.username FROM users u JOIN ideas i ON i.user_id = u.id '
                  'GROUP BY u.id ORDER BY COUNT(*) DESC LIMIT 1').fetchone()[0]
MINE = 'FROM ideas i JOIN users u ON u.id = i.user_id'
IDEA, DAY = db.execute(f'SELECT i.id, substr(i.timestamp, 1, 10) {MINE} WHERE u.username = ? '
                       'ORDER BY i.timestamp DESC LIMIT 1', (USER,)).fetchone()
IMAGE = urllib.parse.quote(db.execute(
    f'SELECT m.filename {MINE} JOIN idea_media m ON m.idea_id = i.id '
    "WHERE u.username = ? AND m.filename LIKE '%.jp%g' LIMIT 1", (USER,)).fetchone()[0])
THUMB = '/uploads/thumb/240/' + IMAGE
ROUTES = {name: name for name in (
    '/ideas', '/ideas?limit=200', '/feed', '/feed/starred', '/ideas/search?q=the',
    '/ideas/day-counts', '/ideas/random', '/ideas/rewind', '/ideas/on-this-day',
    '/ideas/starred', '/ideas/stats-data', '/stats/overview', '/stats/wrapped',
    '/leaderboard', '/categories', '/tags', '/moods', '/profile', '/capsules',
    '/notify/settings')}
ROUTES.update({
    '/ideas/by-date': f'/ideas/by-date?date={DAY}',
    '/ideas/<id>': f'/ideas/{IDEA}',
    '/ideas/<id>/thread': f'/ideas/{IDEA}/thread',
    '/ideas/<id>/music': f'/ideas/{IDEA}/music',
    '/uploads/thumb': THUMB,
    '/uploads': '/uploads/' + IMAGE,
})


def get(path):
    request = urllib.request.Request(BASE + path, headers={
        'X-Internal-Key': 'benchkey', 'X-Think-Tank-User': USER})
    start = time.perf_counter()
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            size, status = len(response.read()), response.status
    except urllib.error.HTTPError as error:
        size, status = 0, error.code
    return (time.perf_counter() - start) * 1000, status, size


def each():
    errors = 0
    for name, path in ROUTES.items():
        results = [get(path) for _ in range(15)]
        bad = sum(r[1] != 200 for r in results)
        errors += bad
        print(f'{statistics.median(r[0] for r in results):8.1f}ms {results[-1][2] / 1024:8.1f}KB '
              f'errors={bad} {name}')
    print(f'errors={errors}')


def mix():
    paths = [p for n, p in ROUTES.items() if n != '/uploads']
    paths += [THUMB] * 15 + ['/ideas'] * 5 + ['/feed'] * 3
    for concurrency in (1, 5, 10, 25, 50):
        random.seed(1)
        sequence = [random.choice(paths) for _ in range(600)]
        start = time.perf_counter()
        with ThreadPoolExecutor(concurrency) as pool:
            results = list(pool.map(get, sequence))
        elapsed = time.perf_counter() - start
        times = sorted(r[0] for r in results)
        print(f'c={concurrency:3} {600 / elapsed:6.0f} req/s p50={times[300]:7.1f} '
              f'p95={times[570]:7.1f} p99={times[594]:7.1f}ms errors={sum(r[1] != 200 for r in results)}')


{'each': each, 'mix': mix}[sys.argv[1]]()
