"""How the issue workflows post comments, and how regenerations are counted."""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

import pytest
import yaml

_WORKFLOWS = Path(__file__).resolve().parents[2] / ".github/workflows"


def _steps(filename):
    jobs = yaml.safe_load((_WORKFLOWS / filename).read_text("utf-8"))["jobs"]
    return [step for job in jobs.values() for step in job.get("steps", [])]


_COMMENT_STEPS = [
    pytest.param(step, id=f"{name}:{step['name']}")
    for name in (
        "issue-generate-hunts.yml",
        "process-hunt-submission.yml",
        "pr-from-approval.yml",
    )
    for step in _steps(name)
    if "gh issue comment" in step.get("run", "")
]


def test_other_peoples_actions_are_pinned_to_a_commit():
    movable = [
        f"{path.name}: {step['uses']}"
        for path in sorted(_WORKFLOWS.glob("*.y*ml"))
        for step in _steps(path.name)
        if "uses" in step
        and not step["uses"].startswith(("actions/", "./"))
        and not re.search(r"@[0-9a-f]{40}$", step["uses"])
    ]
    assert movable == []


def test_every_comment_step_is_covered():
    assert len(_COMMENT_STEPS) == 5


@pytest.mark.parametrize("step", _COMMENT_STEPS)
def test_comment_is_posted_verbatim_with_the_job_token(step, tmp_path):
    assert step["env"]["GH_TOKEN"] == "${{ github.token }}"
    assert "${{" not in step["run"]
    gh = tmp_path / "gh"
    gh.write_text('#!/bin/sh\necho "$@" > args\ncat > body\n')
    gh.chmod(0o755)
    body = "**Hi** `id` $(touch pwned) \"quoted\" 100% \\n\nline two"
    subprocess.run(
        ["bash", "-eo", "pipefail", "-c", step["run"]],
        cwd=tmp_path,
        env={
            "PATH": f"{tmp_path}:{os.environ['PATH']}",
            "ISSUE_NUMBER": "7",
            "COMMENT_BODY": body,
        },
        check=True,
    )
    assert (tmp_path / "args").read_text() == "issue comment 7 --body-file -\n"
    assert (tmp_path / "body").read_text() == body
    assert not (tmp_path / "pwned").exists()


@pytest.mark.parametrize(
    ("comments", "expected"),
    [
        ([], 0),
        ([("hearth-account", "drafted! (Attempt 2/5)")], 2),
        ([("github-actions[bot]", "drafted! (Attempt 3/5)")], 3),
        (
            [
                ("hearth-account", "drafted! (Attempt 1/5)"),
                ("github-actions[bot]", "drafted! (Attempt 2/5)"),
                ("someone", "Attempt 0/5"),
            ],
            2,
        ),
    ],
)
def test_regeneration_count_spans_both_comment_accounts(comments, expected):
    (step,) = (
        s for s in _steps("issue-generate-hunts.yml") if s.get("id") == "check_regen"
    )
    data = [{"user": {"login": u}, "body": b} for u, b in comments]
    runner = f"""
const github = {{rest: {{
  users: {{getAuthenticated: async () => ({{data: {{login: 'hearth-account'}}}})}},
  issues: {{listComments: async () => ({{data: {json.dumps(data)}}})}},
}}}};
const context = {{repo: {{}}, issue: {{}}}};
const core = {{setOutput: (k, v) => process.stdout.write(`\\nOUT ${{k}}=${{v}}`)}};
(async () => {{ {step["with"]["script"]} }})();
"""
    out = subprocess.run(
        ["node", "-e", runner], check=True, capture_output=True, text=True
    ).stdout
    assert out.split("\nOUT ")[-1].strip() == f"attempt_count={expected}"
