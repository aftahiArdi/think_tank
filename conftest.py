"""Shared pytest setup: every test client sends the internal API key, the way
the Next.js proxy does in production (see "Internal key gate" in app.py)."""
import os
import tempfile

import pytest
from flask.testing import FlaskClient

# Importing app runs init_db() on notes.db in the working directory, so import it
# from an empty one: tests must never open or create a database in the project.
_cwd = os.getcwd()
with tempfile.TemporaryDirectory() as _scratch:
    os.chdir(_scratch)
    try:
        import app as flask_app
    finally:
        os.chdir(_cwd)

TEST_KEY = "test-internal-key"


class KeyedClient(FlaskClient):
    def open(self, *args, **kwargs):
        headers = dict(kwargs.pop("headers", None) or {})
        headers.setdefault("X-Internal-Key", TEST_KEY)
        return super().open(*args, headers=headers, **kwargs)


@pytest.fixture(autouse=True)
def _internal_key(monkeypatch):
    monkeypatch.setattr(flask_app, "INTERNAL_API_KEY", TEST_KEY)
    monkeypatch.setattr(flask_app.app, "test_client_class", KeyedClient)
