import json
from typing import Any

ENTRY_PREFIX = "[[hermesclaw]]"


class EntryDecodeError(ValueError):
    pass


def encode_entry(key: str, value: Any) -> str:
    payload = json.dumps(
        {"k": key, "v": value},
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    )
    return ENTRY_PREFIX + payload


def split_entry(text: str) -> str | None:
    if not text.startswith(ENTRY_PREFIX):
        return None
    return text[len(ENTRY_PREFIX):]


def decode_payload(payload: str) -> dict:
    try:
        parsed = json.loads(payload)
    except json.JSONDecodeError as exc:
        raise EntryDecodeError from exc
    if not isinstance(parsed, dict):
        raise EntryDecodeError
    if not isinstance(parsed.get("k"), str):
        raise EntryDecodeError
    if "v" not in parsed:
        raise EntryDecodeError
    return parsed
