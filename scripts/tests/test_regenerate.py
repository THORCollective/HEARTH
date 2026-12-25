"""The regenerate label must rebuild a draft the way a new submission does."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

_ROOT = Path(__file__).resolve().parents[2]
_STEPS = {
    step["name"]: step
    for step in yaml.safe_load(
        (_ROOT / ".github/workflows/issue-generate-hunts.yml").read_text("utf-8")
    )["jobs"]["generate_draft"]["steps"]
}
_REPLY = """Threat actors are creating app passwords on phished accounts.

| Hunt # | Idea / Hypothesis | Tactic | Notes | Tags | Submitter |
|--------|-------------------|--------|-------|------|-----------|
| [Leave blank] | Threat actors create app passwords. | Persistence | ATT&CK T1098.001. | #persistence | tester |

## Why
- It lasts.

## References
- https://example.com
"""
# Runs the generator as the workflow does, with only the Claude call replaced.
_RUNNER = """
import pathlib, runpy, sys
root, reply = pathlib.Path(sys.argv[1]), sys.argv[2]
sys.path[:0] = [str(root), str(root / "scripts")]
import scripts.claude_text as claude_text
def fake(client, model, prompt, **kwargs):
    pathlib.Path("prompt.txt").open("a").write(prompt)
    return reply
claude_text.create_text = fake
import duplicate_detection
duplicate_detection.check_duplicates_for_new_submission = lambda *a: "none"
runpy.run_path(str(root / "scripts/generate_from_cti.py"), run_name="__main__")
"""


@pytest.mark.parametrize("regenerate", ["true", "false"])
def test_generator_writes_an_id_less_draft_to_incoming(tmp_path, regenerate):
    drops = tmp_path / ".hearth/intel-drops"
    drops.mkdir(parents=True)
    (drops / "issue-7-cti.txt").write_text("A report.")
    env = {
        **os.environ,
        "AI_PROVIDER": "claude",
        "ANTHROPIC_API_KEY": "dummy",
        "REGENERATE": regenerate,
        "FEEDBACK": "focus on sign-in logs",
        "GITHUB_OUTPUT": str(tmp_path / "output"),
    }
    subprocess.run(
        [sys.executable, "-c", _RUNNER, str(_ROOT), _REPLY],
        cwd=tmp_path, env=env, check=True, capture_output=True, text=True,
    )

    (draft,) = (tmp_path / "Incoming").iterdir()
    front = yaml.safe_load(draft.read_text("utf-8").split("---")[1])
    assert front["category"] == "Flames"
    assert "id" not in front
    assert f"HUNT_FILE_PATH=Incoming/{draft.name}\n" in (
        tmp_path / "output"
    ).read_text("utf-8")
    prompt = (tmp_path / "prompt.txt").read_text("utf-8")
    assert ("focus on sign-in logs" in prompt) == (regenerate == "true")


def test_regeneration_starts_from_main_and_replaces_the_old_draft(tmp_path):
    def git(*args, cwd):
        return subprocess.run(
            ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
            cwd=cwd, check=True, capture_output=True, text=True,
        ).stdout

    origin, seed, work = (tmp_path / n for n in ("origin.git", "seed", "work"))
    git("init", "-q", "--bare", "-b", "main", str(origin), cwd=tmp_path)
    git("clone", "-q", str(origin), str(seed), cwd=tmp_path)
    (seed / "script").write_text("old")
    git("add", ".", cwd=seed)
    git("commit", "-qm", "old", cwd=seed)
    git("push", "-q", "origin", "HEAD:main", cwd=seed)
    (seed / "Incoming").mkdir()
    (seed / "Incoming/first.md").write_text("first")
    git("add", ".", cwd=seed)
    git("commit", "-qm", "draft", cwd=seed)
    git("push", "-q", "origin", "HEAD:draft/issue-7", cwd=seed)
    git("reset", "-q", "--hard", "HEAD~1", cwd=seed)
    (seed / "script").write_text("new")
    git("commit", "-qam", "new", cwd=seed)
    git("push", "-q", "origin", "HEAD:main", cwd=seed)

    git("clone", "-q", str(origin), str(work), cwd=tmp_path)
    env = {**os.environ, "ISSUE_NUMBER": "7", "LABEL_NAME": "regenerate"}
    setup = _STEPS["Setup Git Branch"]["run"]
    subprocess.run(["bash", "-e", "-c", setup], cwd=work, env=env, check=True)
    assert (work / "script").read_text() == "new"
    (work / "Incoming").mkdir()
    (work / "Incoming/second.md").write_text("second")
    git("add", ".", cwd=work)
    git("commit", "-qm", "draft 2", cwd=work)
    push = _STEPS["Commit and push generated hunt"]["run"].splitlines()[-1]
    subprocess.run(["bash", "-e", "-c", push], cwd=work, env=env, check=True)

    files = git("ls-tree", "-r", "--name-only", "draft/issue-7", cwd=origin).split()
    assert files == ["Incoming/second.md", "script"]
