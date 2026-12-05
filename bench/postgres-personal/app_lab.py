"""Run the existing personal search, list and save handlers on a synthetic DB."""
import os
import re
import sqlite3
from time import perf_counter

from flask import abort, g, request

import app as product

engine = os.environ["TT_COMPARE_ENGINE"]
connect_sqlite = product.get_conn
links_filter = product._links.link_sql("i")
pg_links_filter = "(i.content LIKE '%http://_%' OR i.content LIKE '%https://_%')"

if engine == "postgres":
    import psycopg
    from psycopg_pool import ConnectionPool

    pool = None


def postgres_pool():
    global pool
    if pool is None:
        # Called before the first request in each Gunicorn worker, after fork.
        pool = ConnectionPool(os.environ["TT_COMPARE_DSN"], min_size=1, max_size=4)
    return pool


def label_for(sql):
    if "ideas_fts" in sql:
        return "search_count" if "COUNT(*)" in sql else "search_rank"
    if "FROM idea_media" in sql:
        return "media"
    if "JOIN tags" in sql:
        return "tags"
    if "SELECT id FROM users WHERE username" in sql:
        return "auth_db"
    return "other_db"


def pg_query(sql, params):
    if "ideas_fts MATCH" in sql:
        count = "COUNT(*)" in sql
        match_index = 1 if count else 0
        params = list(params)
        terms = re.findall(r'"(\w+)"', params[match_index])
        params[match_index] = " & ".join([*(f"'{t}'" for t in terms[:-1]), f"'{terms[-1]}':*"])
        predicate = "i.search_doc @@ to_tsquery('simple', ?)"
        if count:
            sql = sql.replace(
                "i.id IN (SELECT rowid FROM ideas_fts WHERE ideas_fts MATCH ?)",
                predicate,
            )
        else:
            sql = sql.replace("FROM ideas_fts\n            JOIN ideas i ON i.id = ideas_fts.rowid", "FROM ideas i")
            sql = sql.replace("ideas_fts MATCH ?", predicate)
            # The same query already lives in params for the matching predicate.
            # Pass it to ranking too so PostgreSQL uses bind parameters throughout.
            sql = sql.replace(
                "ORDER BY bm25(ideas_fts)",
                "ORDER BY ts_rank_cd(i.search_doc, to_tsquery('simple', ?), 2) DESC, i.id",
            )
            params.insert(-1, params[match_index])
    sql = sql.replace(links_filter, "LAB_LINK_FILTER").replace("?", "%s")
    return sql.replace("LAB_LINK_FILTER", pg_links_filter.replace("%", "%%")), params


class Row:
    def __init__(self, columns, values):
        self.values = values
        self.fields = dict(zip(columns, values))

    def __getitem__(self, key):
        return self.fields[key] if isinstance(key, str) else self.values[key]

    def keys(self):
        return self.fields.keys()


def trace(label, started):
    metrics = g.setdefault("db_timing", {})
    metrics[label] = metrics.get(label, 0) + (perf_counter() - started) * 1000


class Cursor:
    def __init__(self, cursor):
        self.cursor = cursor
        self.lastrowid = None

    def execute(self, sql, params=()):
        self.label = label_for(sql)
        started = perf_counter()
        try:
            if engine == "sqlite":
                self.cursor.execute(sql, params)
                self.lastrowid = self.cursor.lastrowid
                return self
            sql, params = pg_query(sql, params)
            insert = sql.lstrip().startswith("INSERT INTO ideas ")
            try:
                self.cursor.execute(sql + (" RETURNING id" if insert else ""), params)
            except psycopg.IntegrityError as exc:
                # Existing create handler retries its unique outbox key conflict.
                raise sqlite3.IntegrityError(str(exc)) from exc
            if insert:
                self.lastrowid = self.cursor.fetchone()[0]
            return self
        finally:
            trace(self.label, started)

    def executemany(self, sql, params):
        started = perf_counter()
        try:
            if engine == "postgres":
                sql, _ = pg_query(sql, ())
            self.cursor.executemany(sql, params)
        finally:
            trace("other_db", started)

    def fetchone(self):
        started = perf_counter()
        try:
            row = self.cursor.fetchone()
            if engine == "postgres" and row is not None:
                return Row([c.name for c in self.cursor.description], row)
            return row
        finally:
            trace(self.label, started)

    def fetchall(self):
        started = perf_counter()
        try:
            rows = self.cursor.fetchall()
            if engine == "postgres":
                columns = [c.name for c in self.cursor.description]
                return [Row(columns, row) for row in rows]
            return rows
        finally:
            trace(self.label, started)


class Connection:
    def __init__(self):
        started = perf_counter()
        if engine == "postgres":
            self.connection = postgres_pool().getconn()
        else:
            self.connection = connect_sqlite()
        self.closed = False
        g.setdefault("db_handles", []).append(self)
        trace("db_connect", started)

    def cursor(self):
        return Cursor(self.connection.cursor())

    def execute(self, sql, params=()):
        return self.cursor().execute(sql, params)

    def commit(self):
        started = perf_counter()
        try:
            self.connection.commit()
        finally:
            trace("db_commit", started)

    def rollback(self):
        self.connection.rollback()

    def close(self):
        if self.closed:
            return
        self.closed = True
        if engine == "postgres":
            if self.connection.info.transaction_status != psycopg.pq.TransactionStatus.IDLE:
                self.connection.rollback()
            postgres_pool().putconn(self.connection)
        else:
            self.connection.close()


product.get_conn = Connection
app = product.app


@app.before_request
def only_personal_lab_endpoints():
    if request.endpoint not in {"search_ideas_text", "list_ideas", "create_idea"}:
        abort(404)


@app.after_request
def timing(response):
    response.headers["Server-Timing"] = ", ".join(
        f"{label};dur={ms:.3f}" for label, ms in g.get("db_timing", {}).items()
    )
    return response


@app.teardown_request
def close_on_error(_error):
    for handle in g.get("db_handles", []):
        handle.close()
