"""Jobs that can push take only checked files from the jobs that install packages."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest
import yaml

_ROOT = Path(__file__).resolve().parents[2]
_WORKFLOWS = _ROOT / ".github/workflows"
_ACCEPT = _ROOT / ".github/scripts/accept_draft.sh"
_PUSH_SECRETS = ("secrets.HEARTH_TOKEN", "secrets.HEARTH_BOT_PRIVATE_KEY")
_SPLIT = [
    "issue-generate-hunts.yml",
    "process-hunt-submission.yml",
    "update-hunts.yml",
    "update-hunt-database.yml",
    "assign-hunt-ids.yml",
    "auto-validate-hunts.yml",
]


def _jobs(name):
    return yaml.safe_load((_WORKFLOWS / name).read_text("utf-8"))["jobs"]


def _step(workflow, job, name):
    (step,) = (s for s in _jobs(workflow)[job]["steps"] if s.get("name") == name)
    return step


@pytest.mark.parametrize("name", _SPLIT)
def test_no_job_both_installs_packages_and_can_push(name):
    for job_name, job in _jobs(name).items():
        installs = [s["run"] for s in job["steps"] if "pip install" in s.get("run", "")]
        if not installs:
            continue
        assert all("--require-hashes" in run for run in installs), job_name
        assert not any(secret in json.dumps(job) for secret in _PUSH_SECRETS), job_name
        assert job.get("permissions", {}).get("contents", "read") == "read", job_name
        for step in job["steps"]:
            if step.get("uses", "").startswith("actions/checkout@"):
                assert step["with"]["persist-credentials"] is False, job_name


class _Repo:
    """A bare origin, and a checkout of its main branch."""

    def __init__(self, root: Path):
        self.root, self.origin, self.work = root, root / "origin.git", root / "work"
        self.runner_temp = root / "tmp"
        (self.runner_temp / "in").mkdir(parents=True)
        self.git("init", "-q", "--bare", "-b", "main", str(self.origin), cwd=root)
        self.git("clone", "-q", str(self.origin), str(self.work), cwd=root)
        self.commit({"Flames/H001.md": "one\n", "Incoming/new-hunt.md": "draft\n"})

    def git(self, *args, cwd=None):
        return subprocess.run(
            ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
            cwd=cwd or self.work, check=True, capture_output=True, text=True,
        ).stdout.strip()

    def commit(self, files):
        for name, text in files.items():
            path = self.work / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        self.git("add", "-A")
        self.git("commit", "-qm", "change")
        self.git("push", "-q", "origin", "HEAD:main")
        return self.git("rev-parse", "HEAD")

    def run(self, script, **env):
        output = self.root / "output"
        output.write_text("")
        result = subprocess.run(
            ["bash", "-e", "-c", script], cwd=self.work, capture_output=True, text=True,
            env={
                **os.environ, "HOME": str(self.root), "RUNNER_TEMP": str(self.runner_temp),
                "GITHUB_OUTPUT": str(output), **env,
            },
        )
        return result.returncode, output.read_text()

    def main_file(self, name):
        return self.git("show", f"main:{name}", cwd=self.origin)


@pytest.fixture
def repo(tmp_path):
    return _Repo(tmp_path)


# --- drafts -----------------------------------------------------------------


def test_accept_draft_stages_the_one_file(repo):
    drop = repo.root / "draft"
    drop.mkdir()
    (drop / "app-passwords.md").write_text("text")
    code, output = repo.run(f"{_ACCEPT} {drop}")
    assert code == 0
    assert output == "hunt_file=Incoming/app-passwords.md\n"
    assert repo.git("diff", "--cached", "--name-only") == "Incoming/app-passwords.md"


@pytest.mark.parametrize(
    "names", [[], ["a.md", "b.md"], ["a.yml"], [".md"], ["a.md\nx=y.md"], ["$(id).md"]]
)
def test_accept_draft_refuses_anything_else(repo, names):
    drop = repo.root / "draft"
    drop.mkdir()
    for name in names:
        (drop / name).write_text("text")
    code, output = repo.run(f"{_ACCEPT} {drop}")
    assert (code, output) == (1, "")
    assert repo.git("diff", "--cached", "--name-only") == ""


def test_accept_draft_refuses_a_symlink(repo):
    drop = repo.root / "draft"
    drop.mkdir()
    (drop / "a.md").symlink_to("/etc/hostname")
    assert repo.run(f"{_ACCEPT} {drop}")[0] == 1


# --- hunt data --------------------------------------------------------------

_DATA_PUSH = _step("update-hunts.yml", "push", "Commit and push")["run"]


def _data(repo, hunts='[\n  {\n    "id": "H001"\n  }\n]', mentions="{}"):
    (repo.runner_temp / "in/hunts-data.json").write_text(hunts)
    (repo.runner_temp / "in/actor-mentions.json").write_text(mentions)
    (repo.work / "public").mkdir(exist_ok=True)


def test_hunt_data_lands_on_a_main_that_moved_elsewhere(repo):
    built = repo.git("rev-parse", "HEAD")
    repo.commit({"README.md": "x", "public/keep": ""})
    repo.git("reset", "-q", "--hard", built)
    _data(repo)
    assert repo.run(_DATA_PUSH, BUILT_FROM=built)[0] == 0
    assert '"H001"' in repo.main_file("public/hunts-data.json")
    assert repo.main_file("README.md") == "x"


def test_hunts_data_js_matches_what_the_rebuild_script_writes(repo):
    _data(repo, (_ROOT / "public/hunts-data.json").read_text("utf-8"))
    repo.commit({"public/keep": ""})
    assert repo.run(_DATA_PUSH, BUILT_FROM=repo.git("rev-parse", "HEAD"))[0] == 0
    assert (repo.work / "hunts-data.js").read_bytes() == (
        _ROOT / "hunts-data.js"
    ).read_bytes()


def test_stale_hunt_data_is_left_to_the_newer_run(repo):
    built = repo.git("rev-parse", "HEAD")
    tip = repo.commit({"Flames/H002.md": "two\n"})
    _data(repo)
    assert repo.run(_DATA_PUSH, BUILT_FROM=built)[0] == 0
    assert repo.git("rev-parse", "main", cwd=repo.origin) == tip


@pytest.mark.parametrize("hunts", ["[]; alert(1)", "{}", "[]\n[]", ""])
def test_hunt_data_must_be_one_json_list(repo, hunts):
    _data(repo, hunts)
    tip = repo.git("rev-parse", "HEAD")
    assert repo.run(_DATA_PUSH, BUILT_FROM=tip)[0] != 0
    assert repo.git("rev-parse", "main", cwd=repo.origin) == tip


# --- hunt IDs ---------------------------------------------------------------

_CHECK = _step(
    "assign-hunt-ids.yml", "push", "Check the patch only moves drafts into place"
)["run"]
_ID_PUSH = _step("assign-hunt-ids.yml", "push", "Commit and push")["run"]


def _patch(repo, change):
    """Write the patch for a shell command, made as the assign job makes it."""
    subprocess.run(["bash", "-e", "-c", change], cwd=repo.work, check=True)
    repo.git("add", "-A")
    patch = repo.git("diff", "--cached", "--binary", "--no-renames")
    (repo.runner_temp / "in/assign.patch").write_text(patch + "\n")
    repo.git("reset", "-q", "--hard")
    return repo.git("rev-parse", "HEAD")


_ASSIGN = "mv Incoming/new-hunt.md Flames/H002.md"


def test_assigned_ids_are_pushed(repo):
    swept = _patch(repo, _ASSIGN)
    repo.commit({"README.md": "x"})
    assert repo.run(_CHECK)[0] == 0
    code, output = repo.run(_ID_PUSH, SWEPT_FROM=swept)
    assert (code, output) == (0, "pushed=true\n")
    assert repo.main_file("Flames/H002.md") == "draft"
    assert "new-hunt" not in repo.git("ls-tree", "-r", "main", cwd=repo.origin)


def test_a_new_sweep_starts_when_hunts_changed(repo):
    stubs = repo.root / "bin"
    stubs.mkdir()
    (stubs / "gh").write_text(f'#!/bin/sh\necho "$@" > {repo.root}/gh-args\n')
    (stubs / "gh").chmod(0o755)
    swept = _patch(repo, _ASSIGN)
    tip = repo.commit({"Flames/H002.md": "taken\n"})
    path = f"{stubs}{os.pathsep}{os.environ['PATH']}"
    assert repo.run(_ID_PUSH, SWEPT_FROM=swept, PATH=path) == (0, "")
    args = (repo.root / "gh-args").read_text()
    assert args == "workflow run assign-hunt-ids.yml --ref main\n"
    assert repo.git("rev-parse", "main", cwd=repo.origin) == tip


@pytest.mark.parametrize(
    "change",
    [
        "echo x >> Flames/H001.md",
        "rm Flames/H001.md",
        "echo x >> Incoming/new-hunt.md",
        "echo x > Flames/B002.md",
        "echo x > Incoming/other.md",
        "mkdir -p .github/workflows; echo x > .github/workflows/x.yml",
        "ln -s /etc/passwd Flames/H002.md",
        "echo x > Flames/H002.md; chmod +x Flames/H002.md",
    ],
)
def test_other_changes_are_refused(repo, change):
    _patch(repo, change)
    assert repo.run(_CHECK)[0] == 1
