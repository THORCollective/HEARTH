"""Who can start a paid draft, and how much one draft can cost."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest
import yaml

_ROOT = Path(__file__).resolve().parents[2]
_WORKFLOWS = _ROOT / ".github/workflows"

# --- who --------------------------------------------------------------------

_GATE = """
const [gate, payload, role] = JSON.parse(process.argv[1]);
const calls = [], fail = (status) => Object.assign(new Error(`http ${status}`), { status });
const log = (name, result) => async (args) => { calls.push([name, args]); if (result) throw result; return {}; };
const github = { rest: {
  repos: { getCollaboratorPermissionLevel: async () => {
    if (typeof role === 'number') throw fail(role);
    return { data: role };
  } },
  issues: { removeLabel: log('removeLabel'), createLabel: log('createLabel', fail(422)),
            createComment: log('createComment') },
} };
const outputs = {};
require(gate)({ github, context: { repo: { owner: 'o', repo: 'r' }, payload },
  core: { setOutput: (k, v) => { outputs[k] = v; } } })
  .then(() => console.log(JSON.stringify([outputs, calls])));
"""


def _gate(role, label="intel-submission", sender="visitor", association="NONE"):
    payload = {
        "issue": {"number": 7, "user": {"login": "visitor"}, "author_association": association},
        "label": {"name": label},
        "sender": {"login": sender},
    }
    args = json.dumps([str(_ROOT / ".github/scripts/draft_gate.cjs"), payload, role])
    result = subprocess.run(["node", "-e", _GATE, args], capture_output=True, text=True)
    if result.returncode:
        return None, result.stderr
    outputs, calls = json.loads(result.stdout)
    return outputs.get("run"), [name for name, _ in calls]


_NOBODY = {"permission": "read", "role_name": "read"}


@pytest.mark.parametrize("role", [_NOBODY, {"permission": "none", "role_name": ""}, 404])
def test_a_visitors_submission_waits_for_a_maintainer(role):
    assert _gate(role) == ("false", ["createLabel", "createComment"])


@pytest.mark.parametrize("association", ["OWNER", "MEMBER", "COLLABORATOR"])
def test_a_members_submission_runs_at_once(association):
    assert _gate(_NOBODY, association=association) == ("true", [])


@pytest.mark.parametrize("role", ["triage", "write", "maintain", "admin"])
@pytest.mark.parametrize("label", ["intel-submission", "regenerate"])
def test_a_maintainer_can_start_a_visitors_draft(role, label):
    level = {"permission": "read" if role == "triage" else "write", "role_name": role}
    assert _gate(level, label=label, sender="keeper") == ("true", [])


def test_run_draft_comes_off_so_it_can_be_added_again():
    level = {"permission": "write", "role_name": "write"}
    assert _gate(level, label="run-draft", sender="keeper") == ("true", ["removeLabel"])


def test_membership_of_the_author_does_not_cover_someone_else():
    assert _gate(_NOBODY, sender="other", association="MEMBER")[0] == "false"


def test_gate_stops_if_the_permission_check_fails():
    run, error = _gate(500)
    assert run is None
    assert "http 500" in error


def _jobs(name):
    return yaml.safe_load((_WORKFLOWS / name).read_text("utf-8"))["jobs"]


@pytest.mark.parametrize("name", ["issue-generate-hunts.yml", "process-hunt-submission.yml"])
def test_paid_jobs_need_the_gate_and_a_time_limit(name):
    paid = {k: j for k, j in _jobs(name).items() if "ANTHROPIC_API_KEY" in json.dumps(j)}
    assert paid
    for job in paid.values():
        assert job["if"] == f"needs.{job['needs']}.outputs.run == 'true'"
        assert job["timeout-minutes"] <= 30
        assert "github.event.issue.number" in job["concurrency"]["group"]


# --- how much ---------------------------------------------------------------


def test_a_huge_report_makes_a_bounded_number_of_calls(tmp_path):
    code = """
import scripts.claude_text as claude_text
calls = []
claude_text.create_text = lambda client, model, prompt, **k: calls.append(len(prompt)) or "summary"
from scripts.generate_from_cti import summarize_cti_with_map_reduce
summarize_cti_with_map_reduce("x" * 50_000_000)
print(len(calls), max(calls))
"""
    env = {
        **os.environ, "AI_PROVIDER": "claude", "ANTHROPIC_API_KEY": "dummy",
        "PYTHONPATH": f"{_ROOT}{os.pathsep}{_ROOT / 'scripts'}",
    }
    out = subprocess.run(
        [sys.executable, "-c", code], cwd=tmp_path, env=env,
        check=True, capture_output=True, text=True,
    ).stdout
    calls, longest = map(int, out.splitlines()[-1].split())
    assert calls <= 9  # 8 chunks and the final summary
    assert longest < 80_000


@pytest.fixture
def process_issue(monkeypatch):
    path = _ROOT / ".github/scripts/process_issue.py"
    spec = importlib.util.spec_from_file_location("process_issue", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr("scripts.url_safety.is_public_ip", lambda ip: True)
    return module


@pytest.fixture
def server(monkeypatch):
    monkeypatch.setenv("NO_PROXY", "*")

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/moved":
                self.send_response(302)
                self.send_header("Location", "/small")
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            try:
                if self.path == "/small":
                    self.wfile.write("café".encode())
                while self.path == "/endless":
                    self.wfile.write(b"x" * 65536)
            except OSError:
                pass

        def log_message(self, *args):
            pass

    httpd = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{httpd.server_port}"
    httpd.shutdown()


@pytest.mark.parametrize("path", ["/small", "/moved"])
def test_normal_pages_still_load(process_issue, server, path):
    response = process_issue.safe_get(server + path, timeout=5)
    assert response.text == "café"
    assert response.content == "café".encode()


def test_an_oversized_page_is_dropped(process_issue, server, monkeypatch):
    monkeypatch.setattr(process_issue, "MAX_DOWNLOAD_BYTES", 1024 * 1024)
    text = process_issue.get_cti_content(server + "/endless")
    assert text == "Error fetching URL: the page is larger than 1 MB"


def test_a_slow_page_is_dropped(process_issue, server, monkeypatch):
    monkeypatch.setattr(process_issue, "MAX_DOWNLOAD_SECONDS", -1)
    with pytest.raises(process_issue.requests.exceptions.Timeout):
        process_issue.safe_get(server + "/endless", timeout=5)
