import json
import logging

import pytest
from fastapi.testclient import TestClient

from hermes_bridge.app import app

VERSION = "0.21.0"
WRITE_URL = f"/v{VERSION}/memory/write"
READ_URL = f"/v{VERSION}/memory/read"


@pytest.fixture
def client(memory_dir):
    with TestClient(app) as test_client:
        yield test_client


def auth():
    return {"X-Hermes-Version": VERSION}


def test_healthz_no_headers(client):
    resp = client.get("/healthz")
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    assert body["version"] == VERSION
    assert body["upstream"] == "reachable"


def test_versioned_health_no_headers_d6(client):
    resp = client.get(f"/v{VERSION}/health")
    assert resp.status_code == 200
    assert resp.json()["ok"] is True


def test_write_then_read_roundtrip(client):
    resp = client.post(
        WRITE_URL,
        json={"level": "short", "key": "pref:theme", "value": {"mode": "dark"}},
        headers=auth(),
    )
    assert resp.status_code == 200
    assert resp.json() == {"success": True}

    resp = client.post(READ_URL, json={"level": "short", "key": "pref:theme"}, headers=auth())
    assert resp.status_code == 200
    assert resp.json() == {"key": "pref:theme", "value": {"mode": "dark"}, "level": "short"}


@pytest.mark.parametrize("headers", [None, {"X-Hermes-Version": "0.20.0"}])
def test_write_requires_version_header(client, headers):
    resp = client.post(
        WRITE_URL,
        json={"level": "short", "key": "k", "value": 1},
        headers=headers,
    )
    assert resp.status_code == 400
    assert resp.json()["error"] == "X-Hermes-Version header mismatch"


def test_read_requires_version_header(client):
    resp = client.post(READ_URL, json={"level": "mid", "key": "k"})
    assert resp.status_code == 400


def test_read_miss_returns_null_value(client):
    resp = client.post(READ_URL, json={"level": "long", "key": "absent"}, headers=auth())
    assert resp.status_code == 200
    assert resp.json() == {"key": "absent", "value": None, "level": "long"}


@pytest.mark.parametrize(
    "payload",
    [
        {"level": "bogus", "key": "k", "value": 1},
        {"level": "short", "key": 5, "value": 1},
        {"level": "short", "key": "k"},
        {"level": "short", "key": "k", "value": 1, "projectId": 7},
        {"level": "short", "key": "k", "value": 1, "ttl": "soon"},
        {"key": "k", "value": 1},
    ],
)
def test_write_rejects_bad_payload(client, payload):
    resp = client.post(WRITE_URL, json=payload, headers=auth())
    assert resp.status_code == 400


def test_read_rejects_bad_level(client):
    resp = client.post(READ_URL, json={"level": "huge", "key": "k"}, headers=auth())
    assert resp.status_code == 400


def test_write_rejects_non_json_content_type(client):
    resp = client.post(
        WRITE_URL,
        content=b"level=short",
        headers={**auth(), "Content-Type": "text/plain"},
    )
    assert resp.status_code == 400


def test_write_rejects_invalid_json(client):
    resp = client.post(
        WRITE_URL,
        content=b"{oops",
        headers={**auth(), "Content-Type": "application/json"},
    )
    assert resp.status_code == 400


def test_write_rejects_nan_constant(client):
    body = '{"level":"short","key":"k","value":NaN}'
    resp = client.post(
        WRITE_URL,
        content=body.encode("utf-8"),
        headers={**auth(), "Content-Type": "application/json"},
    )
    assert resp.status_code == 400


def test_unknown_route_is_honest_404(client):
    resp = client.get("/v1/anything")
    assert resp.status_code == 404
    assert resp.json() == {"error": "route not proxied by memory bridge"}


def test_write_503_when_upstream_broken(client, monkeypatch):
    from hermes_bridge import app as app_module

    def boom():
        raise RuntimeError("disk gone")

    monkeypatch.setattr(app_module, "build_store", boom)
    resp = client.post(
        WRITE_URL,
        json={"level": "short", "key": "k", "value": 1},
        headers=auth(),
    )
    assert resp.status_code == 503
    assert resp.json()["error"] == "upstream memory store unavailable"


def test_health_503_when_upstream_broken(client, monkeypatch):
    from hermes_bridge import app as app_module

    def boom():
        raise RuntimeError("disk gone")

    monkeypatch.setattr(app_module, "build_store", boom)
    resp = client.get("/healthz")
    assert resp.status_code == 503
    body = resp.json()
    assert body["ok"] is False
    assert body["upstream"] == "unreachable"


def test_write_log_never_contains_value(client, caplog):
    long_key = "k" * 100
    secret_value = "SECRET-VALUE-CONTENT"
    with caplog.at_level(logging.INFO, logger="hermes_bridge.app"):
        client.post(
            WRITE_URL,
            json={"level": "short", "key": long_key, "value": secret_value},
            headers=auth(),
        )
    text = caplog.text
    assert secret_value not in text
    assert long_key not in text
    assert ("k" * 64) in text


def test_rewrite_keeps_single_entry(client, memory_dir):
    from tools.memory_tool import ENTRY_DELIMITER

    for i in range(3):
        resp = client.post(
            WRITE_URL,
            json={"level": "short", "key": "dup", "value": i},
            headers=auth(),
        )
        assert resp.json() == {"success": True}

    resp = client.post(READ_URL, json={"level": "short", "key": "dup"}, headers=auth())
    assert resp.json()["value"] == 2

    raw = (memory_dir / "MEMORY.md").read_text(encoding="utf-8")
    entries = [e for e in raw.split(ENTRY_DELIMITER) if e.strip()]
    assert sum(1 for e in entries if e.startswith("[[hermesclaw]]")) == 1


def test_level_is_envelope_only(client):
    client.post(WRITE_URL, json={"level": "short", "key": "lvl", "value": "v"}, headers=auth())
    resp = client.post(READ_URL, json={"level": "long", "key": "lvl"}, headers=auth())
    assert resp.status_code == 200
    assert resp.json()["value"] == "v"


def test_write_accepts_project_id_and_ttl(client):
    resp = client.post(
        WRITE_URL,
        json={
            "projectId": "p1",
            "level": "mid",
            "key": "withmeta",
            "value": {"ok": True},
            "ttl": 3600,
        },
        headers=auth(),
    )
    assert resp.status_code == 200
    assert resp.json() == {"success": True}


def test_provenance_accepts_full_ci_sha_prefix(tmp_path, monkeypatch):
    from hermes_bridge import app as app_module

    provenance = tmp_path / "image-provenance.json"
    provenance.write_text(
        json.dumps(
            {
                "schema": 1,
                "image": "nousresearch/hermes-agent:v2026.8.31",
                "revision": "29112be" + "a" * 33,
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(app_module, "PROVENANCE_PATH", provenance)
    app_module.check_image_provenance()


def test_provenance_rejects_mismatched_revision(tmp_path, monkeypatch):
    from hermes_bridge import app as app_module

    provenance = tmp_path / "image-provenance.json"
    provenance.write_text(
        json.dumps({"schema": 1, "image": "x", "revision": "deadbeef" + "a" * 32}),
        encoding="utf-8",
    )
    monkeypatch.setattr(app_module, "PROVENANCE_PATH", provenance)
    with pytest.raises(RuntimeError, match="lineage mismatch"):
        app_module.check_image_provenance()


def test_provenance_rejects_null_revision(tmp_path, monkeypatch):
    from hermes_bridge import app as app_module

    provenance = tmp_path / "image-provenance.json"
    provenance.write_text(
        json.dumps({"schema": 1, "image": "x", "revision": None}),
        encoding="utf-8",
    )
    monkeypatch.setattr(app_module, "PROVENANCE_PATH", provenance)
    with pytest.raises(RuntimeError, match="lineage mismatch"):
        app_module.check_image_provenance()
