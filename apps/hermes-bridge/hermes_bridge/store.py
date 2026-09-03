import logging
from typing import Any

from tools.memory_tool import load_on_disk_store

from hermes_bridge.encoding import EntryDecodeError, decode_payload, encode_entry, split_entry

logger = logging.getLogger("hermes_bridge.store")

BRIDGE_TARGET = "memory"


def build_store():
    return load_on_disk_store()


def find_entry(store, key: str) -> tuple[str, dict] | None:
    for text in store.memory_entries:
        payload = split_entry(text)
        if payload is None:
            continue
        try:
            decoded = decode_payload(payload)
        except EntryDecodeError:
            logger.warning("skipping corrupt bridge entry")
            continue
        if decoded["k"] == key:
            return text, decoded
    return None


def write_entry(store, key: str, value: Any) -> dict:
    entry = encode_entry(key, value)
    found = find_entry(store, key)
    if found is None:
        return store.add(BRIDGE_TARGET, entry)
    old_text = found[0]
    result = store.replace(BRIDGE_TARGET, old_text, entry)
    if result.get("success"):
        return result
    return store.add(BRIDGE_TARGET, entry)


def read_value(store, key: str) -> Any:
    found = find_entry(store, key)
    if found is None:
        return None
    return found[1]["v"]
