"""One place for plain text-in, text-out Claude calls made by the pipeline."""

# Room for the model's thinking as well as its answer: both count towards
# max_tokens, and too small a limit cuts the answer off.
MAX_TOKENS = 16000

# Hunts describe attacker tradecraft, which newer models' safety classifiers
# can decline. On these models the API can retry a declined request on another
# model. Older models don't take the option, so it is only sent for these.
_FALLBACK_MODEL_PREFIXES = (
    "claude-sonnet-5-",
    "claude-opus-5",
    "claude-fable-5",
)


class ClaudeTextError(RuntimeError):
    """The API answered, but not with a complete text reply."""


def create_text(client, model, prompt, *, effort="medium", system=None):
    """Send one prompt and return the reply text.

    Thinking is left at the model's default, because newer models reject
    requests that turn it off. Use effort to control how much is spent on it.
    """
    kwargs = {
        "model": model,
        "max_tokens": MAX_TOKENS,
        "output_config": {"effort": effort},
        "messages": [{"role": "user", "content": prompt}],
    }
    if system is not None:
        kwargs["system"] = system

    if model.startswith(_FALLBACK_MODEL_PREFIXES):
        response = client.beta.messages.create(
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            **kwargs,
        )
    else:
        response = client.messages.create(**kwargs)

    if response.stop_reason == "refusal":
        raise ClaudeTextError("model declined the request")
    if response.stop_reason == "max_tokens":
        raise ClaudeTextError("reply was cut off at max_tokens")

    # Thinking blocks can come before the answer, so select by type.
    text = "".join(b.text for b in response.content if b.type == "text").strip()
    if not text:
        raise ClaudeTextError(f"reply had no text (stop_reason: {response.stop_reason})")
    return text
