"""A lock that holds across gunicorn worker processes as well as threads."""
import fcntl
import os
from contextlib import contextmanager


@contextmanager
def file_lock(name: str):
    import app  # DB_PATH is read at call time so tests can point it elsewhere

    path = os.path.join(os.path.dirname(os.path.abspath(app.DB_PATH)), f'.{name}.lock')
    with open(path, 'a') as handle:  # each open() is its own lock owner, threads included
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)
