"""Tests for how the draft workflow handles the untrusted text of a CTI issue.

Anyone can open a CTI issue, and the job that reads it holds the project's API
keys. These tests run the shipped "Parse Issue Body" and "Prepare CTI file"
scripts, taken from issue-generate-hunts.yml, with curl and python replaced by
stubs that only record their arguments. They check that issue text can choose
neither where a file is written, nor which host curl contacts, nor the value of
another step output.
"""

from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

import pytest
import yaml

_WORKFLOW = (
    Path(__file__).resolve().parents[2]
    / ".github"
    / "workflows"
    / "issue-generate-hunts.yml"
)
_STEPS = {
    step["name"]: step
    for step in yaml.safe_load(_WORKFLOW.read_text(encoding="utf-8"))["jobs"][
        "generate_draft"
    ]["steps"]
}

_PLACEHOLDER = (
    "*(This will be processed automatically by our system. "
    "Please leave this section as is.)*"
)
_CTI_FILE = ".hearth/intel-drops/issue-7-cti.txt"
_GENERATOR = "scripts/generate_from_cti.py"


def _body(content=_PLACEHOLDER, source="", name="", profile=""):
    return (
        f"### CTI Content\n\n{content}\n\n"
        f"### Link to Original Source\n\n{source}\n\n"
        f"### Your Name / Handle\n\n{name}\n\n"
        f"### Link to Profile (Optional)\n\n{profile}\n"
    )


def _read_outputs(text):
    """Read a $GITHUB_OUTPUT file as the runner does: the last value wins."""
    outputs = {}
    lines = iter(text.split("\n"))
    for line in lines:
        if not line:
            continue
        match = re.match(r"([^=]*?)(<<|=)(.*)", line, re.DOTALL)
        assert match, f"the runner would reject this line: {line!r}"
        key, operator, value = match.groups()
        if operator == "<<":
            value = "\n".join(iter(lambda: next(lines), value))
        outputs[key] = value
    return outputs


class _Job:
    """Runs workflow steps in a scratch directory with curl and python stubbed."""

    def __init__(self, root: Path):
        self.root = root
        self.cwd = root / "repo"
        (self.cwd / "scripts").mkdir(parents=True)
        (self.cwd / _GENERATOR).write_text("original")
        self.calls_file = root / "calls.txt"
        self.calls_file.touch()
        stubs = root / "bin"
        stubs.mkdir()
        for tool in ("curl", "python"):
            stub = stubs / tool
            stub.write_text(
                "#!/bin/sh\n"
                f"{{ echo {tool}; printf '%s\\n' \"$@\"; echo; }} >> '{self.calls_file}'\n"
            )
            stub.chmod(0o755)
        self.path = f"{stubs}{os.pathsep}{os.environ['PATH']}"

    def run(self, step_name, body, outputs=None):
        step = _STEPS[step_name]
        contexts = {
            "github.event.issue.body": body,
            "github.event.issue.number": "7",
            "secrets.GITHUB_TOKEN": "made-up-token",
        }
        for key, value in (outputs or {}).items():
            contexts[f"steps.parse_issue.outputs.{key}"] = value
        env = {
            key: re.sub(r"\$\{\{\s*(.+?)\s*\}\}", lambda m: contexts[m[1]], value)
            for key, value in step["env"].items()
        }
        script = self.root / "step.sh"
        script.write_text(
            step["run"].replace("/tmp/issue_body.txt", str(self.root / "body.txt")),
            encoding="utf-8",
        )
        output_file = self.root / "output.txt"
        output_file.write_text("")
        result = subprocess.run(
            ["bash", "-e", str(script)],
            cwd=self.cwd,
            env={**env, "PATH": self.path, "GITHUB_OUTPUT": str(output_file)},
            capture_output=True,
            timeout=30,
        )
        text = output_file.read_bytes().decode("utf-8")
        return result.returncode, _read_outputs(text)

    def parse(self, body):
        code, outputs = self.run("Parse Issue Body", body)
        assert code == 0
        return outputs

    def prepare(self, body, outputs):
        return self.run("Prepare CTI file", body, outputs)[0]

    @property
    def calls(self):
        blocks = self.calls_file.read_text(encoding="utf-8").split("\n\n")
        return [block.split("\n") for block in blocks if block]


@pytest.fixture
def job(tmp_path):
    return _Job(tmp_path)


@pytest.mark.parametrize(
    "link,saved_as",
    [
        ("https://github.com/user-attachments/files/123/report.txt", "source_upload.txt"),
        ("https://github.com/user-attachments/files/123/report.pdf", "source_upload.pdf"),
        ("https://github.com/owner/repo/files/123/Report.PDF", "source_upload.pdf"),
        # The ")" that closes a Markdown link is part of what the grep returns.
        ("https://github.com/user-attachments/files/123/report.txt)", "source_upload.txt"),
        ("https://github.com/user-attachments/files/123/#1", "source_upload.txt"),
    ],
)
def test_file_link_is_downloaded_to_a_fixed_name(job, link, saved_as):
    body = _body(content=f"{_PLACEHOLDER}\n\n{link}")

    assert job.prepare(body, job.parse(body)) == 0

    [call] = job.calls
    assert call[0] == "curl"
    assert "--globoff" in call
    assert link in call
    assert call[call.index("-o") + 1] == f".hearth/intel-drops/{saved_as}"
    assert not any("made-up-token" in arg for arg in call)


@pytest.mark.parametrize(
    "link",
    [
        # Glob text that curl would copy into an "-o '#1'" name.
        "https://github.com/a/b/raw/main/files/1/p.py?{../../scripts/generate_from_cti.py}/#1",
        # Glob text that turns the host into another one.
        "https://github{com/a,.attacker.example/b}/files/1/x",
        "https://github.com/a/b/files/1/[1-3].txt",
        "https://github-com/a/files/1/x",
        # curl already refused these two, which failed the step.
        "https://github.com/user-attachments/files/123/report.txt and more text",
        "https://github.com/user-attachments/files/123/report.txt\r",
    ],
)
def test_other_file_links_fail_the_step_before_any_request(job, link):
    # A source URL is present too: a refused link must not fall through to it.
    body = _body(
        content=f"{_PLACEHOLDER}\n\n{link}", source="https://192.0.2.1/report"
    )
    outputs = job.parse(body)
    assert outputs["file_url"] == link

    assert job.prepare(body, outputs) == 1
    assert job.calls == []


@pytest.mark.parametrize("field", ["source", "name", "profile"])
@pytest.mark.parametrize(
    "content,has_manual_content", [("pasted text", "true"), (_PLACEHOLDER, "false")]
)
def test_issue_fields_cannot_set_other_step_outputs(
    job, field, content, has_manual_content
):
    # The heredoc opener would swallow the real cti_file line that follows.
    forged = "false" if has_manual_content == "true" else "true"
    payload = (
        rf'-e "x\ncti_file={_GENERATOR}\nhas_manual_content={forged}'
        rf'\nfile_url=https://192.0.2.1/x\nname<<has_manual_content={has_manual_content}"'
    )
    body = _body(content=content, **{field: payload})

    outputs = job.parse(body)

    assert set(outputs) == {
        "file_url",
        "source_url",
        "submitter_name",
        "profile_link",
        "cti_file",
        "has_manual_content",
    }
    assert outputs["cti_file"] == _CTI_FILE
    assert outputs["has_manual_content"] == has_manual_content
    assert outputs["file_url"] == ""


def test_pasted_content_is_written_only_to_the_issue_file(job):
    body = _body(content="pasted text")
    outputs = {**job.parse(body), "cti_file": _GENERATOR}

    assert job.prepare(body, outputs) == 0

    assert (job.cwd / _GENERATOR).read_text() == "original"
    assert (job.cwd / _CTI_FILE).read_text().strip() == "pasted text"
    assert job.calls == []


@pytest.mark.parametrize(
    "typed,parsed",
    [
        ("  Jane   Doe  ", "Jane Doe"),
        ('"Jane  Doe"', "Jane  Doe"),
        (r"O\'Brien", "O'Brien"),
        ('""', "A Helpful Contributor"),
    ],
)
def test_ordinary_names_are_still_trimmed_by_xargs(job, typed, parsed):
    assert job.parse(_body(name=typed))["submitter_name"] == parsed
