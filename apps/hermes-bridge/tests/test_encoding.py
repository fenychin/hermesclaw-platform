import pytest

from hermes_bridge.encoding import (
    ENTRY_PREFIX,
    EntryDecodeError,
    decode_payload,
    encode_entry,
    split_entry,
)


@pytest.mark.parametrize(
    "key,value",
    [
        ("simple", "text"),
        ("proj:1", {"nested": {"list": [1, 2, 3]}}),
        ('k"quote', 'he said "hi"'),
        ("newline\nkey", "line1\nline2"),
        ("delim§inside", "§"),
        ("]]", "[[hermesclaw]] inside value"),
        ("prefs/语言", "中文值"),
        ("empty-str", ""),
        ("null", None),
        ("bools", [True, False]),
        ("nums", 3.14),
    ],
)
def test_roundtrip(key, value):
    entry = encode_entry(key, value)
    assert entry.startswith(ENTRY_PREFIX)
    payload = split_entry(entry)
    decoded = decode_payload(payload)
    assert decoded["k"] == key
    assert decoded["v"] == value


def test_entry_has_no_literal_newline():
    entry = encode_entry("k", "line1\nline2")
    assert "\n" not in entry


def test_split_ignores_plain_entries():
    assert split_entry("plain note") is None
    assert split_entry("") is None


def test_decode_rejects_bad_json():
    with pytest.raises(EntryDecodeError):
        decode_payload("{not json")


def test_decode_rejects_non_object():
    with pytest.raises(EntryDecodeError):
        decode_payload("[1,2,3]")


def test_decode_rejects_missing_or_bad_key():
    with pytest.raises(EntryDecodeError):
        decode_payload('{"v":1}')
    with pytest.raises(EntryDecodeError):
        decode_payload('{"k":1,"v":2}')


def test_decode_rejects_missing_value():
    with pytest.raises(EntryDecodeError):
        decode_payload('{"k":"k"}')


def test_decode_accepts_null_value():
    decoded = decode_payload('{"k":"k","v":null}')
    assert decoded["v"] is None


def test_encode_rejects_nan():
    with pytest.raises(ValueError):
        encode_entry("k", float("nan"))
