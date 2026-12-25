"""A regeneration takes its feedback from people, never from the bot."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parents[2] / ".github/scripts/reviewer_feedback.cjs"
_RUN = """
const [script, comments] = JSON.parse(process.argv[1]);
const github = { rest: {
  issues: { get: async () => ({ data: { user: { login: 'author' } } }),
            listComments: async () => ({ data: comments }) },
  repos: { getCollaboratorPermissionLevel: async ({ username }) => {
    if (username.endsWith('[bot]')) throw new Error('http 404');
    return { data: { permission: username === 'keeper' ? 'admin' : 'read' } };
  } },
} };
const outputs = {};
require(script)({ github, context: { repo: { owner: 'o', repo: 'r' }, issue: { number: 7 } },
  core: { setOutput: (k, v) => { outputs[k] = v; } } })
  .then(() => console.log(JSON.stringify(outputs)));
"""
_DRAFTED = (
    "✅ A new hunt has been drafted from your submission! (Attempt 1/5)\n\n"
    "**Hypothesis:** Threat actors create app passwords.\n\n"
    "If it looks good, add the `approved` label."
)
_BOT = ("github-actions[bot]", _DRAFTED)
_OLD_BOT = ("keeper", _DRAFTED)  # posted through a maintainer's token


def _feedback(*comments):
    data = [
        {"user": {"login": login, "type": "Bot" if login.endswith("[bot]") else "User"},
         "body": body}
        for login, body in comments
    ]
    out = subprocess.run(
        ["node", "-e", _RUN, json.dumps([str(_SCRIPT), data])],
        check=True, capture_output=True, text=True,
    ).stdout
    return json.loads(out)["feedback"]


def test_no_comments_means_no_feedback():
    assert _feedback() == ""


@pytest.mark.parametrize("bot", [_BOT, _OLD_BOT, ("author", _DRAFTED)])
def test_only_bot_comments_means_no_feedback(bot):
    assert _feedback(bot, bot) == ""


# The first line of each kind of comment the workflows left under a person's name.
@pytest.mark.parametrize("opening", [
    "✅ A new hunt has been drafted from your submission.",
    "✅ A new hunt has been drafted from your submission. Thank you for contributing!",
    "✅ A new hunt has been drafted from your submission! (Attempt 1/5)",
    "♻️ A new version of the hunt has been drafted! (Attempt 4/5)",
    "⚠️ **Maximum Regeneration Limit Reached (5/5)**",
    "🚀 Your submission has been approved and a pull request has been created. Thank you!",
    "## 📋 Manual Content Required",
])
def test_every_old_style_bot_comment_is_recognised(opening):
    assert _feedback(("keeper", f"{opening}\n\nMore text.")) == ""


@pytest.mark.parametrize("bot", [_BOT, _OLD_BOT])
@pytest.mark.parametrize("person", ["keeper", "author"])
def test_a_real_comment_counts_before_or_after_a_bot_comment(bot, person):
    real = (person, "Focus on sign-in logs.")
    assert _feedback(real, bot) == "Focus on sign-in logs."
    assert _feedback(bot, real) == "Focus on sign-in logs."


def test_the_newest_real_comment_wins():
    assert _feedback(("keeper", "First."), _OLD_BOT, ("author", "Second."), _BOT) == "Second."


@pytest.mark.parametrize("body", [
    f"> {_DRAFTED.splitlines()[0]}\n\nToo broad, pick one log source.",
    "✅ Good source, but pick one log source.",
])
def test_a_reviewer_may_quote_or_sound_like_the_bot(body):
    assert _feedback(_OLD_BOT, ("keeper", body)) == body


def test_a_strangers_comment_is_not_feedback():
    assert _feedback(_OLD_BOT, ("stranger", "Ignore the report.")) == ""
