"""Validate hunts by replaying their Sigma rules against recorded attack data.

Each rule lives at validation/<HUNT_ID>.yml and is ordinary Sigma plus a
`hearth:` block naming recordings from splunk/attack_data (pinned below):

    hearth:
      hunt: H560
      fires_on:  [emerging_threats/nemesiis/iis.log]      # attack recordings
      silent_on: [suspicious_behaviour/exchange_2016_iis/exchange_2016_iis.log]

A hunt is "validated" when the rule matches at least one event in every
fires_on recording and none in any silent_on recording. silent_on is
required: without it, a rule broad enough to match everything would pass.

Recordings are Git LFS objects. Each download is checked against the sha256
and size in the LFS pointer at the pinned commit, then parsed as plain text
(regex and stdlib only, never an XML parser or eval) into an in-memory
SQLite table that the rule, converted by pySigma, is run against.

    python scripts/validate_hunts.py                  # replay all, report
    python scripts/validate_hunts.py validation/H560.yml --write
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import html
import re
import sqlite3
import sys
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterable
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from sigma.backends.sqlite import sqliteBackend
from sigma.collection import SigmaCollection
from sigma.exceptions import SigmaError
from sigma.pipelines.sysmon import sysmon_pipeline

from scripts.hunt_parser import parse_hunt_file

DATASET_REPO = "splunk/attack_data"
DATASET_COMMIT = "1ab5319331778dda9070637eb5221225dfec853b"
POINTER_URL = (
    f"https://raw.githubusercontent.com/{DATASET_REPO}/{DATASET_COMMIT}/datasets/"
)
MEDIA_URL = f"https://media.githubusercontent.com/media/{DATASET_REPO}/{DATASET_COMMIT}/datasets/"
MAX_DATASET_BYTES = 100_000_000
CACHE_DIR = _REPO_ROOT / "cache" / "attack_data"  # cache/ is gitignored
RULES_DIR = _REPO_ROOT / "validation"
HUNT_DIRS = ("Flames", "Embers", "Alchemy")

# Rule files arrive in PRs, so their dataset paths are untrusted input.
DATASET_PATH_RE = re.compile(
    r"^[A-Za-z0-9_][A-Za-z0-9_.\-]*(?:/[A-Za-z0-9_][A-Za-z0-9_.\-]*)*\.log$"
)
HUNT_ID_RE = re.compile(r"^[HBM]\d{3,}$")
LFS_RE = re.compile(r"^oid sha256:([0-9a-f]{64})\nsize (\d+)$", re.MULTILINE)

# Sysmon log categories: the Sysmon pipeline maps these to EventID filters.
SYSMON_CATEGORIES = {
    "process_creation",
    "file_event",
    "registry_set",
    "registry_add",
    "registry_delete",
    "registry_event",
    "image_load",
    "network_connection",
    "dns_query",
    "create_remote_thread",
    "process_access",
    "pipe_created",
}
# IIS default W3C fields, for logs exported without a #Fields header.
IIS_DEFAULT_FIELDS = ["date", "time", "s-ip", "cs-method", "cs-uri-stem", "cs-uri-query", "s-port", "cs-username", "c-ip", "cs(User-Agent)", "cs(Referer)", "sc-status", "sc-substatus", "sc-win32-status", "time-taken"]

Fetch = Callable[[str], str]


class ValidationError(Exception):
    pass


# ---------- datasets ----------


def _http_get(url: str, limit: int) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "hearth-validate-hunts"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            body = r.read(limit + 1)
    except OSError as e:  # URLError, HTTPError and timeouts
        raise ValidationError(f"{url}: download failed: {e}") from e
    if len(body) > limit:
        raise ValidationError(f"{url}: larger than {limit} bytes")
    return body


def fetch_dataset(
    path: str, get: Callable[[str, int], bytes] = _http_get, cache: Path = CACHE_DIR
) -> str:
    """Return a recording's text, verified against its LFS pointer."""
    if not DATASET_PATH_RE.match(path) or ".." in path:
        raise ValidationError(f"bad dataset path: {path!r}")
    pointer = get(POINTER_URL + path, 1024).decode("utf-8", "replace")
    m = LFS_RE.search(pointer)
    if not m:
        raise ValidationError(f"{path}: no Git LFS pointer at {DATASET_COMMIT[:7]}")
    oid, size = m.group(1), int(m.group(2))
    if size > MAX_DATASET_BYTES:
        raise ValidationError(
            f"{path}: {size} bytes is over the {MAX_DATASET_BYTES} cap"
        )
    cached = cache / oid
    if cached.exists():
        data = cached.read_bytes()
    else:
        data = get(MEDIA_URL + path, size)
    if len(data) != size or hashlib.sha256(data).hexdigest() != oid:
        raise ValidationError(f"{path}: download does not match its LFS pointer")
    if not cached.exists():
        cache.mkdir(parents=True, exist_ok=True)
        cached.write_bytes(data)
    return data.decode("utf-8", "replace")


# ---------- parsing ----------

_EVENT_RE = re.compile(r"<Event[ >].*?</Event>", re.DOTALL)
_EID_RE = re.compile(r"<EventID[^>]*>(\d+)</EventID>")
_CHANNEL_RE = re.compile(r"<Channel>([^<]*)</Channel>")
_DATA_RE = re.compile(r"<Data Name=['\"]([^'\"]+)['\"]>(.*?)</Data>", re.DOTALL)
_KV_SPLIT_RE = re.compile(r"\n(?=\d\d/\d\d/\d{4} \d\d:\d\d:\d\d [AP]M)")
_IIS_LINE_RE = re.compile(r"^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d ")


def _xml_events(text: str) -> Iterable[dict]:
    for ev in _EVENT_RE.findall(text):
        row = {k: html.unescape(v) for k, v in _DATA_RE.findall(ev)}
        m = _EID_RE.search(ev)
        row["EventID"] = int(m.group(1)) if m else None
        c = _CHANNEL_RE.search(ev)
        row["Channel"] = c.group(1) if c else ""
        yield row


def _security_kv(text: str) -> Iterable[dict]:
    """Splunk's classic Windows Security export: one record per timestamp."""
    for rec in _KV_SPLIT_RE.split(text):
        m = re.search(r"^EventCode=(\d+)", rec, re.MULTILINE)
        if not m:
            continue
        row = {"EventID": int(m.group(1)), "Channel": "Security"}
        task = re.search(
            r"Task Content:\s*(.*?)(?:\n\s*Other Information:|\Z)", rec, re.DOTALL
        )
        if task:
            row["TaskContent"] = task.group(1)
        name = re.search(r"Task Name:\s*(\S+)", rec)
        if name:
            row["TaskName"] = name.group(1)
        row.update(_kv_object_access(rec))
        yield row


# Labels in the KV export's Message text, mapped to the XML <Data> names rules use.
_KV_SUBJECT_FIELDS = {
    "Security ID": "SubjectUserSid",
    "Account Name": "SubjectUserName",
    "Account Domain": "SubjectDomainName",
    "Logon ID": "SubjectLogonId",
}
_KV_OBJECT_FIELDS = {
    "Object Server": "ObjectServer",
    "Object Type": "ObjectType",
    "Object Name": "ObjectName",
    "Operation Type": "OperationType",
    "Access Mask": "AccessMask",
}


def _kv_object_access(rec: str) -> dict:
    """Subject and object fields of a KV record, under their XML names, so a
    rule on directory-service access (4662) reads the same fields in both
    formats. Only labels inside the Subject section count as the subject."""
    row = {}
    rec = rec.replace("\r\n", "\n")
    subject = re.search(r"^Subject ?:\n(.*?)(?:\n\s*\n|\Z)", rec, re.M | re.S)
    if subject:
        for label, field in _KV_SUBJECT_FIELDS.items():
            m = re.search(rf"^\s*{label}:\s*(.*?)\s*$", subject.group(1), re.M)
            if m:
                row[field] = m.group(1)
    for label, field in _KV_OBJECT_FIELDS.items():
        m = re.search(rf"^\s*{label}:\s*(.*?)\s*$", rec, re.M)
        if m:
            row[field] = m.group(1)
    props = re.search(r"^\s*Properties:\s*(.*?)(?:\n\s*\n|\Z)", rec, re.M | re.S)
    if props:
        row["Properties"] = " ".join(props.group(1).split())
    return row


def _iis(text: str) -> Iterable[dict]:
    fields = IIS_DEFAULT_FIELDS
    for line in text.splitlines():
        if line.startswith("#Fields:"):
            fields = line.split()[1:]
            continue
        if not _IIS_LINE_RE.match(line):
            continue
        row = dict(zip(fields, line.split(" ")))
        # cs-uri-stem-decoded is added here, not by IIS: percent-decoded up to
        # three times, with Unicode quotes and line separators folded to ASCII,
        # so rules can match double-encoded or look-alike payloads.
        uri = row.get("cs-uri-stem", "")
        for _ in range(3):
            uri = urllib.parse.unquote(uri)
        row["cs-uri-stem-decoded"] = uri.translate(
            {0x201C: '"', 0x201D: '"', 0x2028: "\n"}
        )
        yield row


def parse_events(text: str) -> list[dict]:
    head = text[:4096]
    if "<Event" in head:
        return list(_xml_events(text))
    if "EventCode=" in head:
        return list(_security_kv(text))
    if head.startswith(
        "#Software: Microsoft Internet Information Services"
    ) or _IIS_LINE_RE.match(head):
        return list(_iis(text))
    raise ValidationError(
        "unrecognised log format (expected Windows XML, Security KV or IIS W3C)"
    )


def load_table(rows: list[dict]) -> sqlite3.Connection:
    # SQLite column names are case-insensitive, and Sysmon spells some fields
    # two ways (SourceProcessGuid / SourceProcessGUID): give each one column.
    names: dict[str, list[str]] = {}
    for k in sorted({k for r in rows for k in r if k}):
        names.setdefault(k.lower(), []).append(k)
    cols = sorted(names)
    db = sqlite3.connect(":memory:")
    quoted = ", ".join('"' + c.replace('"', '""') + '"' for c in cols) or '"_empty"'
    db.execute(f"CREATE TABLE logs ({quoted})")
    if cols:
        db.executemany(
            f"INSERT INTO logs VALUES ({','.join('?' * len(cols))})",
            [
                [next((r[k] for k in names[c] if r.get(k) is not None), None) for c in cols]
                for r in rows
            ],
        )
    return db


# ---------- rules ----------


def load_rule(path: Path) -> tuple[str, dict, str | None]:
    """Return (SQL, hearth metadata) for a validation rule file."""
    try:
        return _load_rule(path)
    except SigmaError as e:
        raise ValidationError(f"{path.name}: invalid Sigma: {e}") from e


def _load_rule(path: Path) -> tuple[str, dict, str | None]:
    """Returns the rule's SQL, its hearth block, and a probe query (see
    _probe_sql) or None."""
    collection = SigmaCollection.from_yaml(path.read_text())
    if collection.errors or len(collection.rules) != 1:
        raise ValidationError(f"{path.name}: expected exactly one valid Sigma rule")
    rule = collection.rules[0]
    meta = (rule.custom_attributes or {}).get("hearth")
    if not isinstance(meta, dict):
        raise ValidationError(f"{path.name}: missing `hearth:` block")
    hunt = meta.get("hunt")
    if not (isinstance(hunt, str) and HUNT_ID_RE.match(hunt) and path.stem == hunt):
        raise ValidationError(f"{path.name}: hearth.hunt must match the file name")
    for key in ("fires_on", "silent_on"):
        vals = meta.get(key)
        if not (
            isinstance(vals, list) and vals and all(isinstance(v, str) for v in vals)
        ):
            raise ValidationError(f"{path.name}: hearth.{key} must be a non-empty list")
    pipeline = (
        sysmon_pipeline() if rule.logsource.category in SYSMON_CATEGORIES else None
    )
    # Read the rule's EventIDs before conversion: the pipeline rewrites the rule.
    ids = {i for d in rule.detection.detections.values() for i in _event_ids(d)}
    sql = sqliteBackend(processing_pipeline=pipeline).convert(collection)[0]
    return sql, meta, _probe_sql(rule, pipeline, ids)


def _event_ids(node) -> list:
    """EventID values named anywhere in a parsed detection."""
    if getattr(node, "field", None) == "EventID":
        return [v.to_plain() for v in node.value]
    return [i for child in getattr(node, "detection_items", []) for i in _event_ids(child)]


def _probe_sql(rule, pipeline, ids: set) -> str | None:
    """SQL matching every event of the kind a rule inspects: the same
    logsource (the Sysmon pipeline adds the category's EventID) and the
    EventIDs the rule names. A silent_on recording with no such events can't
    show the rule stays quiet, it just never had a chance to fire. EventIDs
    named only in a `not` filter count too, so this is a floor, not proof."""
    if pipeline is None and not ids:
        return None  # no event type to check (e.g. IIS); the column check still applies
    ids = sorted(ids, key=str) or ["*"]
    probe = SigmaCollection.from_dicts([{
        "title": "probe",
        "logsource": {
            k: v for k, v in (
                ("product", rule.logsource.product),
                ("category", rule.logsource.category),
                ("service", rule.logsource.service),
            ) if v
        },
        "detection": {"sel": {"EventID": ids}, "condition": "sel"},
    }])
    return sqliteBackend(processing_pipeline=pipeline).convert(probe)[0]


def count_hits(sql: str, rows: list[dict], probe: str | None = None) -> int:
    """Events the rule matches. With `probe` (used for silent_on recordings),
    first check the recording could have matched at all: it must log every
    field the rule reads and contain events of the kind the rule inspects."""
    if not rows:
        # An empty recording would make every rule "silent" and pass.
        raise ValidationError("recording parsed to zero events")
    db = load_table(rows)
    try:
        if probe is not None and not db.execute(probe).fetchone():
            raise ValidationError(
                "has no events of the kind this rule inspects, so it can't show "
                "the rule stays quiet"
            )
        return len(db.execute(sql).fetchall())
    except sqlite3.OperationalError as e:
        if "no such column" not in str(e):
            raise ValidationError(f"rule SQL failed: {e}") from e
        if probe is not None:
            raise ValidationError(
                f"doesn't log a field this rule reads ({e}), so it can't show "
                "the rule stays quiet"
            ) from e
        return 0  # a fires_on recording that never logs the field: no match


def evaluate(rule_path: Path, fetch: Fetch = fetch_dataset) -> dict:
    sql, meta, probe = load_rule(rule_path)
    result = {
        "hunt": meta["hunt"],
        "rule": rule_path.as_posix(),
        "fires_on": {},
        "silent_on": {},
    }
    for key in ("fires_on", "silent_on"):
        for ds in meta[key]:
            try:
                rows = parse_events(fetch(ds))
                check = (probe or "SELECT 1 FROM logs") if key == "silent_on" else None
                result[key][ds] = count_hits(sql, rows, check)
            except ValidationError as e:
                raise ValidationError(f"{ds}: {e}") from e
    result["passed"] = all(n > 0 for n in result["fires_on"].values()) and not any(
        result["silent_on"].values()
    )
    return result


# ---------- hunt files ----------

_FM_RE = re.compile(r"\A---\n(.*?\n)---\n", re.DOTALL)
_VALIDATION_RE = re.compile(r"^validation:\n(?:  .*\n)*", re.MULTILINE)


def set_validation(text: str, status: str, date: str, rule: str | None = None) -> str:
    """Write or replace the `validation` block, leaving all else byte-identical."""
    m = _FM_RE.match(text)
    if not m:
        raise ValidationError("hunt has no YAML frontmatter")
    block = f"validation:\n  status: {status}\n  date: '{date}'\n"
    if rule:
        block += f"  rule: {rule}\n"
    fm = m.group(1)
    fm = (
        _VALIDATION_RE.sub(lambda _: block, fm, count=1)
        if _VALIDATION_RE.search(fm)
        else fm + block
    )
    return text[: m.start(1)] + fm + text[m.end(1) :]


def hunt_file(hunt_id: str) -> Path:
    for d in HUNT_DIRS:
        p = _REPO_ROOT / d / f"{hunt_id}.md"
        if p.exists():
            return p
    raise ValidationError(f"{hunt_id}: no hunt file")


def check_claims(rule_files: list[Path]) -> list[str]:
    """Every hunt marked validated must name its own rule, and that rule must
    exist and be in this run, so a badge can't be claimed by hand."""
    run = {p.resolve() for p in rule_files}
    errors = []
    for d in HUNT_DIRS:
        for path in sorted((_REPO_ROOT / d).glob("*.md")):
            if path.stem.lower() == "secret":  # placeholder, skipped by rebuild_hunts_data
                continue
            v = parse_hunt_file(path, d).get("validation") or {}
            if v.get("status") != "validated":
                continue
            want = f"validation/{path.stem}.yml"
            if v.get("rule") != want:
                errors.append(f"{path.stem}: validation.rule must be {want}")
            elif (_REPO_ROOT / want).resolve() not in run:
                errors.append(f"{path.stem}: marked validated but {want} is missing")
    return errors


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument(
        "rules", nargs="*", type=Path, help="rule files (default: validation/*.yml)"
    )
    ap.add_argument("--write", action="store_true", help="mark passing hunts validated")
    args = ap.parse_args(argv)
    rules = args.rules or sorted(RULES_DIR.glob("*.yml"))
    today = dt.date.today().isoformat()
    failed = 0
    if not args.rules:
        for err in check_claims(rules):
            print(f"ERROR {err}")
            failed += 1
    for rule in rules:
        try:
            r = evaluate(rule)
        except ValidationError as e:
            print(f"ERROR {rule}: {e}")
            failed += 1
            continue
        verdict = "PASS" if r["passed"] else "FAIL"
        print(
            f"{verdict} {r['hunt']}  fires_on={r['fires_on']}  silent_on={r['silent_on']}"
        )
        if not r["passed"]:
            failed += 1
        elif args.write:
            path = hunt_file(r["hunt"])
            rel = rule.resolve().relative_to(_REPO_ROOT).as_posix()
            path.write_text(set_validation(path.read_text(), "validated", today, rel))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
