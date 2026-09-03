import logging

from tools.memory_tool import ENTRY_DELIMITER, MemoryStore

from hermes_bridge.encoding import ENTRY_PREFIX, decode_payload, encode_entry, split_entry
from hermes_bridge.store import read_value, write_entry


def test_first_write_uses_add_and_persists(build_store, memory_dir):
    store = build_store()
    result = write_entry(store, "pref:theme", {"mode": "dark"})
    assert result["success"] is True

    raw = (memory_dir / "MEMORY.md").read_text(encoding="utf-8")
    assert ENTRY_PREFIX in raw
    assert read_value(build_store(), "pref:theme") == {"mode": "dark"}


def test_same_key_rewrite_replaces_without_duplicate(build_store, memory_dir):
    assert write_entry(build_store(), "k", "v1")["success"]
    assert write_entry(build_store(), "k", "v2")["success"]

    raw = (memory_dir / "MEMORY.md").read_text(encoding="utf-8")
    entries = [e for e in raw.split(ENTRY_DELIMITER) if e.strip()]
    bridge_entries = [e for e in entries if e.startswith(ENTRY_PREFIX)]
    assert len(bridge_entries) == 1
    assert read_value(build_store(), "k") == "v2"


def test_replace_failure_falls_back_to_add(memory_dir):
    class ReplaceAlwaysFails(MemoryStore):
        def replace(self, target, old_text, new_content):
            return {"success": False, "error": "simulated replace failure"}

    store = ReplaceAlwaysFails()
    store.load_from_disk()
    assert write_entry(store, "k", "v1")["success"]
    assert write_entry(store, "k", "v2")["success"]

    values = []
    for text in store.memory_entries:
        payload = split_entry(text)
        if payload is None:
            continue
        values.append(decode_payload(payload)["v"])
    assert values == ["v1", "v2"]
    assert read_value(store, "k") == "v1"


def test_read_miss_returns_none(build_store):
    assert read_value(build_store(), "nope") is None


def test_non_bridge_entries_are_preserved(build_store, memory_dir):
    store = build_store()
    assert store.add("memory", "plain human note")["success"]

    assert write_entry(build_store(), "k", {"a": 1})["success"]

    raw = (memory_dir / "MEMORY.md").read_text(encoding="utf-8")
    assert "plain human note" in raw
    assert ENTRY_PREFIX in raw
    assert read_value(build_store(), "k") == {"a": 1}


def test_corrupt_bridge_entry_is_skipped(memory_dir, build_store, caplog):
    memory_dir.mkdir(parents=True, exist_ok=True)
    good = encode_entry("good", "ok")
    (memory_dir / "MEMORY.md").write_text(
        ENTRY_DELIMITER.join(["[[hermesclaw]]not-json", good, "plain note"]),
        encoding="utf-8",
    )

    with caplog.at_level(logging.WARNING, logger="hermes_bridge.store"):
        store = build_store()

    assert read_value(store, "good") == "ok"
    assert read_value(store, "missing") is None
    assert "skipping corrupt bridge entry" in caplog.text


def test_upstream_business_rejection_is_honest(memory_dir):
    store = MemoryStore(memory_char_limit=120)
    store.load_from_disk()
    result = write_entry(store, "k", "x" * 200)
    assert result["success"] is False
    assert "error" in result


def test_unicode_and_special_keys_roundtrip_via_real_store(build_store):
    store = build_store()
    assert write_entry(store, "偏好/主题", {"语言": "中文"})["success"]
    assert write_entry(store, 'k"ey\n§§]', [1, {"nested": True}])["success"]

    assert read_value(build_store(), "偏好/主题") == {"语言": "中文"}
    assert read_value(build_store(), 'k"ey\n§§]') == [1, {"nested": True}]
