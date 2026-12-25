from types import SimpleNamespace as NS

import pytest

from scripts.claude_text import ClaudeTextError, create_text


class FakeClient:
    """Records which endpoint was called, and with what."""

    def __init__(self, content, stop_reason="end_turn"):
        self.calls = []
        reply = NS(content=content, stop_reason=stop_reason)

        def endpoint(name):
            def create(**kwargs):
                self.calls.append((name, kwargs))
                return reply

            return NS(create=create)

        self.messages = endpoint("standard")
        self.beta = NS(messages=endpoint("beta"))


THINKING = NS(type="thinking", thinking="")
ANSWER = NS(type="text", text=" the answer \n")


@pytest.mark.parametrize("model", ["claude-sonnet-5", "claude-sonnet-5-6"])
def test_returns_the_text_after_a_thinking_block(model):
    assert create_text(FakeClient([THINKING, ANSWER]), model, "hi") == "the answer"


@pytest.mark.parametrize("model", ["claude-sonnet-5", "claude-sonnet-5-6"])
def test_never_sends_settings_newer_models_reject(model):
    client = FakeClient([ANSWER])
    create_text(client, model, "hi", effort="low")
    _, kwargs = client.calls[0]
    assert not {"thinking", "temperature", "top_p", "top_k"} & kwargs.keys()
    assert kwargs["output_config"] == {"effort": "low"}
    assert "system" not in kwargs


def test_fallback_is_only_requested_where_supported():
    new, old = FakeClient([ANSWER]), FakeClient([ANSWER])
    create_text(new, "claude-sonnet-5-6", "hi", system="rules")
    create_text(old, "claude-sonnet-5", "hi")
    assert new.calls[0][0] == "beta"
    assert new.calls[0][1]["fallbacks"] == "default"
    assert new.calls[0][1]["system"] == "rules"
    assert old.calls[0][0] == "standard"
    assert "fallbacks" not in old.calls[0][1]


@pytest.mark.parametrize(
    "content, stop_reason",
    [([], "refusal"), ([ANSWER], "max_tokens"), ([THINKING], "end_turn")],
)
def test_incomplete_replies_raise(content, stop_reason):
    with pytest.raises(ClaudeTextError):
        create_text(FakeClient(content, stop_reason), "claude-sonnet-5-6", "hi")
