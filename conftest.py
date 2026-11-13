"""Shared pytest setup: every test client sends the internal API key, the way
the Next.js proxy does in production (see "Internal key gate" in app.py)."""
import pytest
from flask.testing import FlaskClient

import app as flask_app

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
