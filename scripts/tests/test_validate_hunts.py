"""Offline contract of scripts.validate_hunts (no network: fetch is faked)."""

import hashlib
from pathlib import Path

import pytest
from scripts import validate_hunts as vh
from scripts.hunt_parser import parse_hunt_file
from scripts.hunt_schema import validate_hunt

FIXTURES = Path(__file__).parent / "fixtures" / "attack_data"
REPO = Path(__file__).resolve().parents[2]

FAKE = {
    "emerging_threats/nemesiis/iis.log": "nemesiis_iis.log",
    "emerging_threats/iis2bleed/iis.log": "iis2bleed_iis.log",
    "attack_techniques/T1546.015/atomic_red_team/windows-sysmon.log": "sysmon_com_hijack.log",
    "attack_techniques/T1082/atomic_red_team/windows-sysmon.log": "sysmon_t1082_sample.log",
}


def fake_fetch(path):
    return (FIXTURES / FAKE[path]).read_text()


def write_rule(tmp_path, hunt, detection, logsource, fires_on, silent_on):
    p = tmp_path / f"{hunt}.yml"
    p.write_text(
        "title: t\n"
        f"logsource: {logsource}\n"
        f"detection:\n{detection}\n"
        "hearth:\n"
        f"  hunt: {hunt}\n"
        f"  fires_on: {fires_on}\n"
        f"  silent_on: {silent_on}\n"
    )
    return p


# ---------- parsing ----------


def test_parses_iis_and_adds_decoded_uri():
    rows = vh.parse_events(fake_fetch("emerging_threats/nemesiis/iis.log"))
    assert len(rows) == 2
    assert "#If" in rows[0]["cs-uri-stem-decoded"]
    assert "%23If" in rows[0]["cs-uri-stem"]


def test_parses_sysmon_xml():
    rows = vh.parse_events(
        fake_fetch("attack_techniques/T1546.015/atomic_red_team/windows-sysmon.log")
    )
    reg = [r for r in rows if r["EventID"] == 13]
    assert reg and reg[0]["TargetObject"].startswith("HKU\\")


KV_4662 = """07/21/2022 05:59:00 AM
LogName=Security
EventCode=4662
TaskCategory=Directory Service Access
Message=An operation was performed on an object.

Subject :
\tSecurity ID:\t\tS-1-5-21-1-500
\tAccount Name:\t\tAdministrator
\tAccount Domain:\t\tATTACKRANGE
\tLogon ID:\t\t0x1E3D77

Object:
\tObject Server:\t\tDS
\tObject Type:\t\t%{bf967a86-0de6-11d0-a285-00aa003049e2}
\tObject Name:\t\t%{ddc44d0e-0265-4df5-9b05-5b7e1f2629f1}
\tHandle ID:\t\t0x0

Operation:
\tOperation Type:\t\tObject Access
\tAccesses:\t\tWrite Property
\t\t\t\t
\tAccess Mask:\t\t0x20
\tProperties:\t\tWrite Property
\t\t{e48d0154-bcf8-11d1-8702-00c04fb96050}
\t\t\t{f3a64788-5306-11d1-a9c5-0000f80367c1}
\t{bf967a86-0de6-11d0-a285-00aa003049e2}


Additional Information:
\tParameter 1:\t\t-
07/21/2022 05:59:01 AM
LogName=Security
EventCode=4624
Message=An account was successfully logged on.

Subject:
\tAccount Name:\t\tDC01$

New Logon:
\tAccount Name:\t\tbob
"""


def test_parses_security_kv_object_access_under_xml_names():
    a, b = vh.parse_events(KV_4662)
    assert a["EventID"] == 4662
    assert a["SubjectUserName"] == "Administrator"
    assert a["SubjectDomainName"] == "ATTACKRANGE"
    assert a["ObjectServer"] == "DS"
    assert a["AccessMask"] == "0x20"
    assert a["Properties"] == (
        "Write Property {e48d0154-bcf8-11d1-8702-00c04fb96050} "
        "{f3a64788-5306-11d1-a9c5-0000f80367c1} "
        "{bf967a86-0de6-11d0-a285-00aa003049e2}"
    )
    # Only the Subject section's account counts, not the new logon's.
    assert b["SubjectUserName"] == "DC01$"
    assert "Properties" not in b


def test_parses_security_kv_with_crlf_line_endings():
    (a, b) = vh.parse_events(KV_4662.replace("\n", "\r\n"))
    assert a["SubjectUserName"] == "Administrator"
    assert a["Properties"].endswith("{bf967a86-0de6-11d0-a285-00aa003049e2}")
    assert b["SubjectUserName"] == "DC01$"


def test_unknown_format_is_rejected():
    with pytest.raises(vh.ValidationError, match="unrecognised"):
        vh.parse_events("just some text\n")


# ---------- evaluate ----------


def test_shipped_h560_rule_passes():
    r = vh.evaluate(
        REPO / "validation" / "H560.yml",
        fetch=lambda p: (
            fake_fetch(p)
            if p in FAKE
            else fake_fetch("emerging_threats/iis2bleed/iis.log")
        ),
    )
    assert r["passed"]
    assert r["fires_on"]["emerging_threats/nemesiis/iis.log"] == 2


def test_rule_that_never_fires_fails(tmp_path):
    rule = write_rule(
        tmp_path,
        "H560",
        "  sel: {cs-uri-stem-decoded|contains: 'not-in-any-log'}\n  condition: sel",
        "{category: webserver}",
        "[emerging_threats/nemesiis/iis.log]",
        "[emerging_threats/iis2bleed/iis.log]",
    )
    assert not vh.evaluate(rule, fetch=fake_fetch)["passed"]


def test_overbroad_rule_fails_on_benign_data(tmp_path):
    rule = write_rule(
        tmp_path,
        "H560",
        "  sel: {cs-uri-stem-decoded|contains: '/'}\n  condition: sel",
        "{category: webserver}",
        "[emerging_threats/nemesiis/iis.log]",
        "[emerging_threats/iis2bleed/iis.log]",
    )
    r = vh.evaluate(rule, fetch=fake_fetch)
    assert r["fires_on"]["emerging_threats/nemesiis/iis.log"] > 0
    assert not r["passed"]


def test_sysmon_rule_gets_event_id_from_pipeline(tmp_path):
    # The H177 fix: the per-user key is logged as HKU\<SID>_Classes\CLSID.
    rule = write_rule(
        tmp_path,
        "H177",
        "  sel:\n    TargetObject|contains: '_Classes\\CLSID\\'\n"
        "    TargetObject|endswith: '\\InprocServer32\\(Default)'\n  condition: sel",
        "{category: registry_set, product: windows}",
        "[attack_techniques/T1546.015/atomic_red_team/windows-sysmon.log]",
        "[attack_techniques/T1082/atomic_red_team/windows-sysmon.log]",
    )
    r = vh.evaluate(rule, fetch=fake_fetch)
    assert (
        r["fires_on"]["attack_techniques/T1546.015/atomic_red_team/windows-sysmon.log"]
        == 1
    )
    assert r["passed"]


def test_empty_recording_cannot_count_as_silent(tmp_path):
    rule = write_rule(
        tmp_path,
        "H560",
        "  sel: {cs-uri-stem-decoded|contains: '#If'}\n  condition: sel",
        "{category: webserver}",
        "[emerging_threats/nemesiis/iis.log]",
        "[emerging_threats/iis2bleed/iis.log]",
    )
    empty = "#Software: Microsoft Internet Information Services 10.0\n"
    with pytest.raises(vh.ValidationError, match="zero events"):
        vh.evaluate(rule, fetch=lambda p: empty if "iis2bleed" in p else fake_fetch(p))


@pytest.mark.parametrize(
    "meta, msg",
    [
        ("  hunt: H999\n  fires_on: [a.log]\n  silent_on: [b.log]\n", "file name"),
        ("  hunt: H560\n  fires_on: [a.log]\n", "silent_on"),
        ("  hunt: H560\n  fires_on: []\n  silent_on: [b.log]\n", "fires_on"),
    ],
)
def test_rule_metadata_is_enforced(tmp_path, meta, msg):
    p = tmp_path / "H560.yml"
    p.write_text(
        "title: t\nlogsource: {category: webserver}\n"
        "detection:\n  sel: {cs-method: GET}\n  condition: sel\nhearth:\n" + meta
    )
    with pytest.raises(vh.ValidationError, match=msg):
        vh.load_rule(p)


# ---------- fetch ----------


def lfs_get(data):
    pointer = (
        f"version https://git-lfs.github.com/spec/v1\n"
        f"oid sha256:{hashlib.sha256(data).hexdigest()}\nsize {len(data)}\n"
    ).encode()

    def get(url, limit):
        return pointer if url.startswith(vh.POINTER_URL) else data

    return get


def test_fetch_verifies_and_caches(tmp_path):
    data = b"2026-01-01 00:00:00 x GET / - 80\n"
    assert (
        vh.fetch_dataset("a/b.log", get=lfs_get(data), cache=tmp_path) == data.decode()
    )
    assert len(list(tmp_path.iterdir())) == 1


def test_fetch_rejects_tampered_download(tmp_path):
    get = lfs_get(b"real")

    def tampered(url, limit):
        return get(url, limit) if url.startswith(vh.POINTER_URL) else b"evil"

    with pytest.raises(vh.ValidationError, match="does not match"):
        vh.fetch_dataset("a/b.log", get=tampered, cache=tmp_path)
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize(
    "path",
    [
        "../etc/passwd.log",
        "/abs/x.log",
        "a/../b.log",
        "a/b.txt",
        "a/b.log?x=1",
        "https://evil/x.log",
    ],
)
def test_fetch_rejects_unsafe_paths(tmp_path, path):
    with pytest.raises(vh.ValidationError, match="bad dataset path"):
        vh.fetch_dataset(path, get=lambda u, n: b"", cache=tmp_path)


# ---------- hunt frontmatter ----------

HUNT = (
    "---\n"
    "id: H990\n"
    "category: Flames\n"
    "hypothesis: Adversaries hijack per-user COM objects for persistence.\n"
    "tactics:\n  - Persistence\n"
    "techniques:\n  - T1546.015\n"
    "tags:\n  - com\n"
    "submitter:\n  name: Test\n  link: ''\n"
    "---\n\n"
    "## Why\n- because\n\n"
    "## References\n- example\n"
)


def test_set_validation_round_trips_and_replaces(tmp_path):
    once = vh.set_validation(HUNT, "untested", "2026-12-16")
    twice = vh.set_validation(once, "validated", "2026-12-17", "validation/H990.yml")
    assert twice.count("validation:") == 1
    assert twice.endswith("## References\n- example\n")
    f = tmp_path / "H990.md"
    f.write_text(twice)
    hunt = parse_hunt_file(f, "Flames")
    assert hunt["validation"] == {
        "status": "validated",
        "date": "2026-12-17",
        "rule": "validation/H990.yml",
    }


BASE = {
    "id": "H990",
    "category": "Flames",
    "hypothesis": "A hypothesis long enough.",
    "tactics": ["Persistence"],
    "tags": ["x"],
    "submitter": {"name": "T"},
}


@pytest.mark.parametrize(
    "validation, ok",
    [
        (
            {
                "status": "validated",
                "date": "2026-12-16",
                "rule": "validation/H990.yml",
            },
            True,
        ),
        ({"status": "untested", "date": "2026-12-16"}, True),
        (
            {"status": "validated", "date": "2026-12-16"},
            False,
        ),  # validated needs its rule
        ({"status": "passed", "date": "2026-12-16"}, False),
        ({"status": "untested", "date": "2026-12-16", "rule": "../x.yml"}, False),
    ],
)
def test_schema_validation_field(validation, ok):
    assert (validate_hunt({**BASE, "validation": validation}) == []) is ok


def test_validated_claims_need_a_matching_rule_file(tmp_path, monkeypatch):
    flames = tmp_path / "Flames"
    flames.mkdir()
    (tmp_path / "validation").mkdir()
    rule = tmp_path / "validation" / "H990.yml"
    rule.write_text("x")
    claims = {"H990": "validation/H990.yml",  # ok
              "H991": "validation/H990.yml",  # borrows another hunt's rule
              "H992": "validation/H992.yml"}  # rule file does not exist
    for hid, ref in claims.items():
        text = vh.set_validation(HUNT.replace("H990", hid), "validated", "2026-12-16", ref)
        (flames / f"{hid}.md").write_text(text)
    monkeypatch.setattr(vh, "_REPO_ROOT", tmp_path)
    assert vh.check_claims([rule]) == [
        "H991: validation.rule must be validation/H991.yml",
        "H992: marked validated but validation/H992.yml is missing",
    ]


def test_field_names_differing_only_in_case_share_a_column():
    # Sysmon logs SourceProcessGuid in some events and SourceProcessGUID in
    # others; SQLite column names are case-insensitive, so they must merge.
    rows = [{"EventID": "10", "SourceProcessGuid": "a"},
            {"EventID": "10", "SourceProcessGUID": "b"}]
    sql = 'SELECT * FROM logs WHERE SourceProcessGUID IN (\'a\', \'b\')'
    assert vh.count_hits(sql, rows) == 2


def test_sql_errors_are_validation_errors():
    with pytest.raises(vh.ValidationError):
        vh.count_hits("SELECT * FROM nowhere WHERE", [{"EventID": "1"}])


def test_download_failures_are_validation_errors(monkeypatch):
    import urllib.error

    def boom(*a, **k):
        raise urllib.error.URLError("no route")

    monkeypatch.setattr(vh.urllib.request, "urlopen", boom)
    with pytest.raises(vh.ValidationError, match="download failed"):
        vh._http_get("https://example.invalid/x", 10)


@pytest.mark.parametrize(
    "control, msg",
    [
        # an IIS log can't show a registry rule stays quiet: no such fields
        ("emerging_threats/iis2bleed/iis.log", "doesn't log a field"),
        # Sysmon, but only process events: the rule inspects EventID 13
        ("only_process_events", "no events of the kind"),
    ],
)
def test_silent_on_recording_must_be_able_to_fire(tmp_path, control, msg):
    proc_only = "\n".join(
        e for e in vh._EVENT_RE.findall(fake_fetch("attack_techniques/T1082/atomic_red_team/windows-sysmon.log"))
        if "<EventID>1</EventID>" in e
    )
    rule = write_rule(
        tmp_path, "H177",
        "  sel:\n    TargetObject|contains: '\\'\n  condition: sel",
        "{category: registry_set, product: windows}",
        "[attack_techniques/T1546.015/atomic_red_team/windows-sysmon.log]",
        f"[{control}]",
    )
    fetch = lambda p: proc_only if p == "only_process_events" else fake_fetch(p)  # noqa: E731
    with pytest.raises(vh.ValidationError, match=msg):
        vh.evaluate(rule, fetch=fetch)
