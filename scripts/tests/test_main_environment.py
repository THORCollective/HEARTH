"""Repository secrets are only for jobs that run main's code."""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

import yaml

_ROOT = Path(__file__).resolve().parents[2]
_WORKFLOWS = {
    path.name: yaml.safe_load(path.read_text("utf-8"))
    for path in sorted((_ROOT / ".github/workflows").glob("*.y*ml"))
}


def test_jobs_with_secrets_use_the_main_environment():
    users = 0
    for name, workflow in _WORKFLOWS.items():
        for job_name, job in workflow["jobs"].items():
            secrets = set(re.findall(r"secrets\.(\w+)", json.dumps(job))) - {"GITHUB_TOKEN"}
            if secrets:
                users += 1
                assert job.get("environment") == "hearth-main", f"{name}: {job_name}"
        assert not re.search(r"secrets\.(?!GITHUB_TOKEN\b)", json.dumps(workflow.get("env", {})))
    assert users == 12


def test_approval_runs_mains_script_on_the_draft(tmp_path):
    def git(*args, cwd):
        return subprocess.run(
            ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
            cwd=cwd, check=True, capture_output=True, text=True,
        ).stdout

    origin, work = tmp_path / "origin.git", tmp_path / "work"
    git("init", "-q", "--bare", "-b", "main", str(origin), cwd=tmp_path)
    git("clone", "-q", str(origin), str(work), cwd=tmp_path)
    (work / "Flames").mkdir()
    (work / "Flames/H001.md").write_text("---\nid: H001\n---\n\n# H001\n")
    git("add", ".", cwd=work)
    git("commit", "-qm", "base", cwd=work)
    git("checkout", "-qb", "draft/issue-7", cwd=work)
    (work / "Flames/H002.md").write_text("---\nid: H002\n---\n\n# H002\n")
    (work / "scripts").mkdir()
    for name in ("reassign_hunt_id.py", "hunt_ids.py", "__init__.py"):
        (work / "scripts" / name).write_text("raise SystemExit('ran the draft copy')\n")
    git("add", ".", cwd=work)
    git("commit", "-qm", "draft", cwd=work)

    git("checkout", "-q", "main", cwd=work)
    (work / "scripts").mkdir()
    for path in (_ROOT / "scripts").glob("*.py"):
        (work / "scripts" / path.name).write_bytes(path.read_bytes())
    (work / "Flames/H002.md").write_text("---\nid: H002\n---\n\n# H002\n")
    git("add", ".", cwd=work)
    git("commit", "-qm", "taken", cwd=work)
    git("push", "-q", "origin", "main", "draft/issue-7", cwd=work)
    git("checkout", "-q", "draft/issue-7", cwd=work)

    (step,) = (
        s for s in _WORKFLOWS["pr-from-approval.yml"]["jobs"]["create_pr"]["steps"]
        if s.get("id") == "reassign"
    )
    output = tmp_path / "output"
    subprocess.run(
        ["bash", "-e", "-c", step["run"]], cwd=work, check=True,
        env={
            **os.environ, "ISSUE_NUMBER": "7", "RUNNER_TEMP": str(tmp_path / "tmp"),
            "GITHUB_OUTPUT": str(output),
        },
    )
    assert output.read_text() == "changed=true\nhunt_id=H003\n"
    assert (work / "Flames/H003.md").exists()
