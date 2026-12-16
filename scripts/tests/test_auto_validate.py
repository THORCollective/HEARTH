"""Offline contract of scripts.auto_validate (no network, no model: both faked)."""

import json
from pathlib import Path

import pytest
import yaml

from scripts import auto_validate as av
from scripts import validate_hunts as vh
from scripts.hunt_parser import parse_hunt_file

FIXTURES = Path(__file__).parent / "fixtures" / "attack_data"
COM = "attack_techniques/T1546.015/atomic_red_team/windows-sysmon.log"
FAKE = {
    COM: "sysmon_com_hijack.log",
    **{p: "sysmon_t1082_sample.log" for p in av.CONTROLS["sysmon"]},
}
INDEX = [
    COM,
    "attack_techniques/T1546.015/atomic_red_team/cisco_evm_com.log",  # unparseable
    "attack_techniques/T1546.001/atomic_red_team/windows-sysmon.log",  # same parent
    "attack_techniques/T1546.015/other/windows-security-xml.log",
    "attack_techniques/T1059.001/atomic_red_team/windows-sysmon.log",  # unrelated
]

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

GOOD_SIGMA = """\
title: Per-user COM server registered
logsource:
  product: windows
  category: registry_set
detection:
  sel:
    TargetObject|contains: '_Classes\\CLSID\\'
    TargetObject|endswith: '\\InprocServer32\\(Default)'
  condition: sel
level: medium
"""


def fake_fetch(path):
    return (FIXTURES / FAKE[path]).read_text()


@pytest.fixture
def repo(tmp_path, monkeypatch):
    (tmp_path / "Flames").mkdir()
    (tmp_path / "Flames" / "H990.md").write_text(HUNT)
    monkeypatch.setattr(vh, "_REPO_ROOT", tmp_path)
    monkeypatch.setattr(vh, "RULES_DIR", tmp_path / "validation")
    return tmp_path


def writer(reply):
    calls = []

    def write(hunt, candidates):
        calls.append(candidates)
        if isinstance(reply, Exception):
            raise reply
        return reply

    write.calls = calls
    return write


def reply(sigma=GOOD_SIGMA, fires_on=(COM,), decision="rule"):
    return {
        "decision": decision,
        "reason": "r",
        "sigma": sigma,
        "fires_on": list(fires_on),
    }


def hunt_validation(repo):
    return parse_hunt_file(repo / "Flames" / "H990.md", "Flames").get("validation")


# ---------- recordings ----------


@pytest.mark.parametrize(
    "path, family",
    [
        ("attack_techniques/T1/x/windows-sysmon.log", "sysmon"),
        ("attack_techniques/T1/x/windows-security-xml.log", "security"),
        ("attack_techniques/T1/x/xml-windows-security.log", "security"),
        ("attack_techniques/T1/x/windows-security.log", None),  # KV export, not XML
        ("emerging_threats/nemesiis/iis.log", "iis"),
        ("attack_techniques/T1190/pswa/iis_pswaaccess.log", "iis"),
        ("attack_techniques/T1505.004/IIS-Configuration-Operational.log", None),
        ("attack_techniques/T1/x/cisco_evm_sysmon.log", None),
        ("attack_techniques/T1/x/windows-powershell.log", None),
    ],
)
def test_family_of(path, family):
    assert av.family_of(path) == family


def test_candidates_are_parseable_same_parent_exact_first():
    got = av.candidates_for(["T1546.015"], INDEX)
    assert got == {
        "sysmon": [
            COM,
            "attack_techniques/T1546.001/atomic_red_team/windows-sysmon.log",
        ],
        "security": ["attack_techniques/T1546.015/other/windows-security-xml.log"],
    }


def test_controls_skip_the_hunts_own_techniques():
    controls = av.controls_for("sysmon", ["T1082"], [])
    assert controls and not any("/T1082/" in c for c in controls)


def test_load_index_keeps_safe_logs_and_rejects_truncation():
    tree = {
        "tree": [
            {"type": "blob", "path": "datasets/a/b.log"},
            {"type": "blob", "path": "datasets/a/b.yml"},
            {"type": "blob", "path": "datasets/../x.log"},
            {"type": "tree", "path": "datasets/a"},
            {"type": "blob", "path": "README.log"},
        ]
    }
    assert av.load_index(lambda u, n: json.dumps(tree).encode()) == ["a/b.log"]
    with pytest.raises(vh.ValidationError, match="truncated"):
        av.load_index(lambda u, n: json.dumps({**tree, "truncated": True}).encode())


# ---------- model reply is untrusted ----------

CANDS = {"sysmon": [COM], "iis": ["emerging_threats/nemesiis/iis.log"]}
H = {"id": "H990", "techniques": ["T1546.015"], "file_path": "Flames/H990.md"}


def test_build_rule_writes_its_own_hearth_block():
    sigma = (
        GOOD_SIGMA
        + "hearth:\n  hunt: H001\n  fires_on: [x.log]\n  silent_on: []\nid: abc\n"
    )
    doc = yaml.safe_load(av.build_rule(reply(sigma), H, CANDS))
    assert doc["hearth"] == {
        "hunt": "H990",
        "fires_on": [COM],
        "silent_on": av.CONTROLS["sysmon"],  # attempt() keeps the usable ones
    }
    assert "id" not in doc
    assert doc["references"] == [
        "https://github.com/THORCollective/HEARTH/blob/main/Flames/H990.md"
    ]


@pytest.mark.parametrize(
    "bad, msg",
    [
        (
            reply(fires_on=["attack_techniques/T9999/x/windows-sysmon.log"]),
            "not offered",
        ),
        (
            reply(fires_on=["emerging_threats/nemesiis/iis.log"]),
            "not offered",
        ),  # wrong type
        (reply(fires_on=[]), "bad fires_on"),
        (reply(fires_on=[COM] * 4), "bad fires_on"),
        (reply(sigma="title: [unclosed"), "not YAML"),
        (reply(sigma="title: x\n"), "no logsource"),
        (reply(sigma=GOOD_SIGMA.replace("windows", "macos")), "unsupported logsource"),
        (reply(sigma=GOOD_SIGMA + "#" * av.MAX_RULE_CHARS), "too long"),
        (reply(sigma=""), "no rule"),
    ],
)
def test_build_rule_rejects_bad_replies(bad, msg):
    with pytest.raises(vh.ValidationError, match=msg):
        av.build_rule(bad, H, CANDS)


# ---------- one hunt, end to end ----------


def test_passing_rule_validates_the_hunt(repo):
    r = av.attempt("H990", INDEX, writer(reply()), fake_fetch, today="2026-12-16")
    assert r["outcome"] == "validated", r["detail"]
    assert (repo / "validation" / "H990.yml").exists()
    assert hunt_validation(repo) == {
        "status": "validated",
        "date": "2026-12-16",
        "rule": "validation/H990.yml",
    }
    # the written rule is one validate_hunts.py and check_claims accept as-is
    assert vh.evaluate(repo / "validation" / "H990.yml", fake_fetch)["passed"]
    assert vh.check_claims([repo / "validation" / "H990.yml"]) == []


def test_overbroad_rule_is_untested_and_not_kept(repo):
    broad = GOOD_SIGMA.replace(
        "    TargetObject|contains: '_Classes\\CLSID\\'\n"
        "    TargetObject|endswith: '\\InprocServer32\\(Default)'\n",
        "    TargetObject|startswith: 'HK'\n",
    )
    r = av.attempt("H990", INDEX, writer(reply(broad)), fake_fetch, today="2026-12-16")
    assert r["outcome"] == "untested"
    assert "did not pass" in r["detail"]
    assert not (repo / "validation" / "H990.yml").exists()
    assert hunt_validation(repo) == {"status": "untested", "date": "2026-12-16"}


def test_model_declining_marks_untested(repo):
    r = av.attempt(
        "H990", INDEX, writer(reply(decision="no_rule")), fake_fetch, today="2026-12-16"
    )
    assert r["outcome"] == "untested"
    assert hunt_validation(repo)["status"] == "untested"


def test_no_recordings_marks_untested_without_calling_model(repo):
    w = writer(reply())
    r = av.attempt("H990", [], w, fake_fetch, today="2026-12-16")
    assert r["outcome"] == "untested" and not w.calls
    assert hunt_validation(repo)["status"] == "untested"


@pytest.mark.parametrize(
    "w",
    [
        writer(vh.ValidationError("model refused (after fallback)")),
        writer(reply(fires_on=["attack_techniques/T9999/x/windows-sysmon.log"])),
    ],
)
def test_errors_leave_the_hunt_untouched_for_a_retry(repo, w):
    r = av.attempt("H990", INDEX, w, fake_fetch)
    assert r["outcome"] == "error"
    assert (repo / "Flames" / "H990.md").read_text() == HUNT
    assert not (repo / "validation" / "H990.yml").exists()


def test_hunt_with_a_status_is_skipped(repo):
    f = repo / "Flames" / "H990.md"
    f.write_text(vh.set_validation(HUNT, "untested", "2026-12-01"))
    w = writer(reply())
    assert av.attempt("H990", INDEX, w, fake_fetch)["outcome"] == "skipped"
    assert not w.calls


# ---------- report ----------


def test_report_escapes_cells_and_fences():
    out = av.render_report(
        [
            {
                "hunt": "H990",
                "outcome": "validated",
                "detail": "a | b\nc",
                "rule_text": "title: x\n```\n",
            },
        ]
    )
    assert "| H990 | validated | `a \\| b c` |" in out
    assert out.count("```") == 2


def test_candidates_take_turns_across_techniques():
    many = [f"attack_techniques/T1003.001/run{i:02d}/windows-sysmon.log" for i in range(20)]
    one = "attack_techniques/T1112/atomic_red_team/windows-sysmon.log"
    got = av.candidates_for(["T1003.001", "T1112"], many + [one])["sysmon"]
    assert one in got and len(got) == av.MAX_CANDIDATES


@pytest.mark.parametrize(
    "sigma",
    [
        GOOD_SIGMA.replace("condition: sel", "condition: sel and nothere"),
        GOOD_SIGMA.replace("TargetObject|endswith", "TargetObject|nosuchmod"),
    ],
)
def test_invalid_sigma_is_an_error_and_leaves_nothing(repo, sigma):
    r = av.attempt("H990", INDEX, writer(reply(sigma)), fake_fetch)
    assert r["outcome"] == "error" and "invalid Sigma" in r["detail"]
    assert not (repo / "validation" / "H990.yml").exists()
    assert (repo / "Flames" / "H990.md").read_text() == HUNT


def test_api_errors_fail_one_hunt_but_auth_errors_stop_the_run(monkeypatch):
    import anthropic
    import httpx2

    req = httpx2.Request("POST", "https://api.anthropic.com/v1/messages")

    def client_raising(exc):
        class Messages:
            def create(self, **kw):
                raise exc

        class Client:
            def __init__(self, **kw):
                self.beta = type("B", (), {"messages": Messages()})()

        monkeypatch.setattr(anthropic, "Anthropic", Client)
        return av.make_rule_writer()

    overloaded = anthropic.InternalServerError(
        "overloaded", response=httpx2.Response(529, request=req), body=None
    )
    with pytest.raises(vh.ValidationError, match="API error"):
        client_raising(overloaded)(H, CANDS)
    denied = anthropic.AuthenticationError(
        "bad key", response=httpx2.Response(401, request=req), body=None
    )
    with pytest.raises(av.RunAborted):
        client_raising(denied)(H, CANDS)



# ---------- review findings ----------


def test_existing_rule_file_is_never_replaced(repo):
    (repo / "validation").mkdir()
    rule = repo / "validation" / "H990.yml"
    rule.write_text("hand-written\n")
    r = av.attempt("H990", INDEX, writer(reply()), fake_fetch)
    assert r["outcome"] == "error" and "already exists" in r["detail"]
    assert rule.read_text() == "hand-written\n"
    assert (repo / "Flames" / "H990.md").read_text() == HUNT


def test_download_failure_leaves_nothing_behind(repo):
    def fetch(p):
        if p == COM:
            raise vh.ValidationError("download failed")
        return fake_fetch(p)

    r = av.attempt("H990", INDEX, writer(reply()), fetch)
    assert r["outcome"] == "error"
    assert not (repo / "validation").exists()
    assert (repo / "Flames" / "H990.md").read_text() == HUNT


@pytest.mark.parametrize("bad_reply", [["not", "a", "dict"], "text", None])
def test_non_object_reply_is_an_error(repo, bad_reply):
    r = av.attempt("H990", INDEX, writer(bad_reply), fake_fetch)
    assert r["outcome"] == "error"
    assert (repo / "Flames" / "H990.md").read_text() == HUNT


def test_unexpected_crash_is_one_error_not_a_dead_run(repo, monkeypatch):
    def boom(*a, **k):
        raise KeyError("surprise")

    monkeypatch.setattr(av, "candidates_for", boom)
    r = av.attempt("H990", INDEX, writer(reply()), fake_fetch)
    assert r["outcome"] == "error" and "KeyError" in r["detail"]


def test_controls_that_cant_fire_are_skipped(repo, monkeypatch):
    # First control has only process events: it can't show a registry rule
    # stays quiet, so the next one is used instead.
    proc_only = "\n".join(
        e for e in vh._EVENT_RE.findall(fake_fetch(av.CONTROLS["sysmon"][0]))
        if "<EventID>1</EventID>" in e
    )
    first = av.CONTROLS["sysmon"][0]
    fetch = lambda p: proc_only if p == first else fake_fetch(p)  # noqa: E731
    r = av.attempt("H990", INDEX, writer(reply()), fetch, today="2026-12-16")
    assert r["outcome"] == "validated", r["detail"]
    doc = yaml.safe_load((repo / "validation" / "H990.yml").read_text())
    assert first not in doc["hearth"]["silent_on"]
    assert len(doc["hearth"]["silent_on"]) == av.CONTROLS_PER_RULE


def test_no_usable_control_is_untested(repo):
    proc_only = "\n".join(
        e for e in vh._EVENT_RE.findall(fake_fetch(av.CONTROLS["sysmon"][0]))
        if "<EventID>1</EventID>" in e
    )
    fetch = lambda p: proc_only if p in av.CONTROLS["sysmon"] else fake_fetch(p)  # noqa: E731
    r = av.attempt("H990", INDEX, writer(reply()), fetch)
    assert r["outcome"] == "untested" and "no control" in r["detail"]


@pytest.mark.parametrize(
    "sigma, msg",
    [
        (GOOD_SIGMA.replace("TargetObject|contains", "TargetObject|re"), r"\|re"),
        ("a: &x [1]\nb: *x\n" + GOOD_SIGMA, "aliases"),
    ],
)
def test_rejected_rule_constructs(sigma, msg):
    with pytest.raises(vh.ValidationError, match=msg):
        av.build_rule(reply(sigma), H, CANDS)


def test_hearth_block_uses_the_requested_id_not_frontmatter(repo):
    (repo / "Flames" / "H990.md").write_text(HUNT.replace("id: H990", "id: H123"))
    r = av.attempt("H990", INDEX, writer(reply()), fake_fetch)
    assert r["outcome"] == "validated", r["detail"]
    assert yaml.safe_load(r["rule_text"])["hearth"]["hunt"] == "H990"


def test_report_cells_cannot_mention_or_close():
    out = av.render_report([{"hunt": "H990", "outcome": "untested",
                             "detail": "no rule: Closes #1 cc @someone `x`", "rule_text": ""}])
    assert "| `no rule: Closes #1 cc @someone 'x'` |" in out


def test_report_is_capped():
    big = [{"hunt": "H990", "outcome": "validated", "detail": "d",
            "rule_text": "x" * av.MAX_RULE_CHARS} for _ in range(20)]
    assert len(av.render_report(big)) < 65_536


def test_main_survives_a_crashing_hunt_and_writes_the_report(repo, monkeypatch, tmp_path):
    (repo / "Flames" / "H991.md").write_text(HUNT.replace("H990", "H991"))
    calls = []

    def fake_attempt(h, *a, **k):
        calls.append(h)
        if h == "H990":
            return {"hunt": h, "outcome": "error", "detail": "boom", "rule_text": ""}
        return {"hunt": h, "outcome": "untested", "detail": "ok", "rule_text": ""}

    monkeypatch.setattr(av, "attempt", fake_attempt)
    monkeypatch.setattr(av, "load_index", lambda: INDEX)
    monkeypatch.setattr(av, "make_rule_writer", lambda: None)
    report = tmp_path / "r.md"
    assert av.main(["H990", "H991", "--report", str(report)]) == 1
    assert calls == ["H990", "H991"]
    assert "H991" in report.read_text()


def test_main_aborts_on_bad_credentials_but_keeps_the_report(repo, monkeypatch, tmp_path):
    def fake_attempt(h, *a, **k):
        raise av.RunAborted("API credentials rejected")

    monkeypatch.setattr(av, "attempt", fake_attempt)
    monkeypatch.setattr(av, "load_index", lambda: INDEX)
    monkeypatch.setattr(av, "make_rule_writer", lambda: None)
    report = tmp_path / "r.md"
    assert av.main(["H990", "--report", str(report)]) == 1
    assert "aborted" in report.read_text()


# ---------- backfill ----------


def test_all_hunts_in_id_order_skipping_non_hunts(repo):
    for d, name in [("Flames", "H1000.md"), ("Flames", "H002.md"), ("Flames", "secret.md"),
                    ("Embers", "B001.md"), ("Alchemy", "M001.md")]:
        (repo / d).mkdir(exist_ok=True)
        (repo / d / name).write_text(HUNT)
    assert av.all_hunts() == ["H002", "H990", "H1000", "B001", "M001"]


def run_main(repo, monkeypatch, tmp_path, argv, attempt=None):
    seen = []

    def fake_attempt(h, *a, **k):
        seen.append(h)
        return {"hunt": h, "outcome": "untested", "detail": "ok", "rule_text": ""}

    monkeypatch.setattr(av, "attempt", attempt or fake_attempt)
    monkeypatch.setattr(av, "load_index", lambda: INDEX)
    monkeypatch.setattr(av, "make_rule_writer", lambda: None)
    report = tmp_path / "r.md"
    code = av.main([*argv, "--report", str(report)])
    return code, seen, report.read_text()


def test_backfill_skips_hunts_with_a_status_and_respects_limit(repo, monkeypatch, tmp_path):
    for i in (991, 992, 993):
        text = HUNT.replace("H990", f"H{i}")
        if i == 991:
            text = vh.set_validation(text, "untested", "2026-12-01")
        (repo / "Flames" / f"H{i}.md").write_text(text)
    code, seen, _ = run_main(repo, monkeypatch, tmp_path, ["--backfill", "--limit", "2"])
    assert code == 0 and seen == ["H990", "H992"]


def test_backfill_with_ids_is_an_error(repo, monkeypatch, tmp_path):
    with pytest.raises(SystemExit):
        run_main(repo, monkeypatch, tmp_path, ["--backfill", "H990"])


def test_report_puts_validated_first_and_shows_only_their_rules():
    out = av.render_report([
        {"hunt": "H1", "outcome": "untested", "detail": "d", "rule_text": "failed: rule\n"},
        {"hunt": "H2", "outcome": "validated", "detail": "d", "rule_text": "good: rule\n"},
    ])
    assert out.index("| H2 |") < out.index("| H1 |")
    assert "good: rule" in out and "failed: rule" not in out
    assert "**1 validated, 1 untested.**" in out


def test_export_then_replies_round_trip(repo, monkeypatch, tmp_path):
    monkeypatch.setattr(av, "load_index", lambda: INDEX)
    out = tmp_path / "p.json"
    assert av.main(["H990", "--export-prompts", str(out)]) == 0
    data = json.loads(out.read_text())
    assert data["system"] == av.SYSTEM_PROMPT
    assert [h["id"] for h in data["hunts"]] == ["H990"]
    assert COM in data["hunts"][0]["prompt"]
    assert hunt_validation(repo) is None  # export writes nothing to the repo

    replies = tmp_path / "r.json"
    replies.write_text(json.dumps({"H990": reply()}))
    real = av.attempt
    monkeypatch.setattr(av, "attempt", lambda h, i, w: real(h, i, w, fake_fetch))
    report = tmp_path / "report.md"
    assert av.main(["H990", "--replies", str(replies), "--report", str(report)]) == 0
    assert hunt_validation(repo)["status"] == "validated"
    assert "Claude Code session" in report.read_text()


def test_replies_missing_a_hunt_is_an_error_not_a_write(repo):
    r = av.attempt("H990", INDEX, av.replies_writer({}), fake_fetch)
    assert r["outcome"] == "error" and "no reply" in r["detail"]
    assert (repo / "Flames" / "H990.md").read_text() == HUNT


def test_export_and_replies_are_exclusive(repo):
    with pytest.raises(SystemExit):
        av.main(["H990", "--export-prompts", "a", "--replies", "b"])


def test_linux_sysmon_logsource_is_accepted():
    assert av.rule_family({"product": "linux", "category": "process_creation"}) == "sysmon"
    assert av.rule_family({"product": "linux", "service": "auditd"}) is None


def test_linux_rules_get_linux_controls():
    sigma = GOOD_SIGMA.replace("product: windows", "product: linux")
    doc = yaml.safe_load(av.build_rule(reply(sigma), H, CANDS))
    assert doc["hearth"]["silent_on"] == av.CONTROLS["linux"]
