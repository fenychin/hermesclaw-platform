import json
import logging
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException

from hermes_bridge.encoding import encode_entry
from hermes_bridge.store import build_store, read_value, write_entry

logger = logging.getLogger("hermes_bridge.app")

BRIDGE_VERSION = "0.21.0"
EXPECTED_IMAGE_REVISION = "29112be"
PROVENANCE_PATH = Path("/etc/hermes/image-provenance.json")
LEVELS = ("short", "mid", "long")
KEY_TRUNCATE = 64


class PayloadError(ValueError):
    pass


def _reject_constant(name: str) -> Any:
    raise PayloadError(f"non-standard JSON constant: {name}")


def parse_json_body(raw: bytes) -> Any:
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise PayloadError("body is not valid UTF-8") from exc
    try:
        return json.loads(text, parse_constant=_reject_constant)
    except json.JSONDecodeError as exc:
        raise PayloadError("body is not valid JSON") from exc


def _validate_common(body: Any) -> None:
    if not isinstance(body, dict):
        raise PayloadError("body must be a JSON object")
    if body.get("level") not in LEVELS:
        raise PayloadError("level must be one of short/mid/long")
    if not isinstance(body.get("key"), str):
        raise PayloadError("key must be a string")
    project_id = body.get("projectId")
    if project_id is not None and not isinstance(project_id, str):
        raise PayloadError("projectId must be a string")


def validate_write(body: Any) -> tuple[str, str, Any]:
    _validate_common(body)
    if "value" not in body:
        raise PayloadError("value is required")
    ttl = body.get("ttl")
    if ttl is not None and not isinstance(ttl, (int, float)):
        raise PayloadError("ttl must be a number")
    return body["level"], body["key"], body["value"]


def validate_read(body: Any) -> tuple[str, str]:
    _validate_common(body)
    return body["level"], body["key"]


def check_image_provenance() -> None:
    if not PROVENANCE_PATH.exists():
        logger.warning("image provenance file missing; allowing (local/test environment)")
        return
    try:
        data = json.loads(PROVENANCE_PATH.read_text(encoding="utf-8"))
        revision = data["revision"]
    except (OSError, json.JSONDecodeError, KeyError, TypeError) as exc:
        raise RuntimeError("image provenance file unreadable; refusing service") from exc
    if not (isinstance(revision, str) and revision.startswith(EXPECTED_IMAGE_REVISION)):
        raise RuntimeError(
            f"lineage mismatch: image revision {revision!r} does not start with "
            f"{EXPECTED_IMAGE_REVISION!r}"
        )


async def require_version(
    x_hermes_version: str | None = Header(default=None),
) -> None:
    if x_hermes_version != BRIDGE_VERSION:
        raise HTTPException(status_code=400, detail="X-Hermes-Version header mismatch")


def _log(action: str, key: str | None, status: str, started: float) -> None:
    elapsed_ms = int((time.perf_counter() - started) * 1000)
    truncated = (key or "")[:KEY_TRUNCATE]
    logger.info("action=%s key=%r status=%s latencyMs=%d", action, truncated, status, elapsed_ms)


async def _parse_request(request: Request, validator) -> Any:
    content_type = request.headers.get("content-type", "").split(";")[0].strip()
    if content_type != "application/json":
        raise PayloadError("Content-Type must be application/json")
    body = parse_json_body(await request.body())
    return validator(body)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    check_image_provenance()
    yield


app = FastAPI(title="HermesClaw Memory Bridge", version=BRIDGE_VERSION, lifespan=lifespan)


@app.post(f"/v{BRIDGE_VERSION}/memory/write", dependencies=[Depends(require_version)])
async def write_memory(request: Request) -> JSONResponse:
    started = time.perf_counter()
    level, key, value = await _parse_request(request, validate_write)
    try:
        encode_entry(key, value)
    except (TypeError, ValueError) as exc:
        raise PayloadError("value is not JSON-encodable") from exc
    try:
        store = await run_in_threadpool(build_store)
        result = await run_in_threadpool(write_entry, store, key, value)
    except Exception:
        _log("write", key, "upstream_error", started)
        raise HTTPException(status_code=503, detail="upstream memory store unavailable")
    success = bool(result.get("success"))
    _log("write", key, "success" if success else "rejected", started)
    return JSONResponse(status_code=200, content={"success": success})


@app.post(f"/v{BRIDGE_VERSION}/memory/read", dependencies=[Depends(require_version)])
async def read_memory(request: Request) -> JSONResponse:
    started = time.perf_counter()
    level, key = await _parse_request(request, validate_read)
    try:
        store = await run_in_threadpool(build_store)
        value = await run_in_threadpool(read_value, store, key)
    except Exception:
        _log("read", key, "upstream_error", started)
        raise HTTPException(status_code=503, detail="upstream memory store unavailable")
    _log("read", key, "hit" if value is not None else "miss", started)
    return JSONResponse(status_code=200, content={"key": key, "value": value, "level": level})


@app.get(f"/v{BRIDGE_VERSION}/health")
@app.get("/healthz")
async def health() -> JSONResponse:
    started = time.perf_counter()
    try:
        await run_in_threadpool(build_store)
    except Exception:
        return JSONResponse(
            status_code=503,
            content={"ok": False, "version": BRIDGE_VERSION, "upstream": "unreachable"},
        )
    elapsed_ms = int((time.perf_counter() - started) * 1000)
    return JSONResponse(
        status_code=200,
        content={
            "ok": True,
            "version": BRIDGE_VERSION,
            "upstream": "reachable",
            "latencyMs": elapsed_ms,
        },
    )


@app.exception_handler(PayloadError)
async def payload_error_handler(request: Request, exc: PayloadError) -> JSONResponse:
    return JSONResponse(status_code=400, content={"error": str(exc)})


@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
    if exc.status_code == 404:
        return JSONResponse(
            status_code=404, content={"error": "route not proxied by memory bridge"}
        )
    return JSONResponse(status_code=exc.status_code, content={"error": str(exc.detail)})


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.exception("unhandled error")
    return JSONResponse(status_code=500, content={"error": "internal error"})
