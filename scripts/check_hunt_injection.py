"""Flag prompt-injection-like text in hunt files changed by a pull request.

Hunt text is served to users' AI tools by the HEARTH MCP server, so a hunt
that hides instructions, or addresses an AI assistant directly, needs a
maintainer to look at it before merge. This check never edits anything: it
annotates the lines and fails until a maintainer adds the
``injection-reviewed`` label (which re-runs the workflow).

Some hunts are legitimately about these techniques (H186 covers right-to-left
override filenames), which is why a finding asks for review rather than
blocking outright.

Hunts are checked as written and as served: frontmatter is decoded with the
library the indexer uses, and wrapped lines are joined, because either can
turn harmless-looking source lines into something else.

Needs python-frontmatter (requirements-data.lock).

Usage:
    python scripts/check_hunt_injection.py            # files changed vs origin/main
    python scripts/check_hunt_injection.py --all      # every hunt (for tuning)
    python scripts/check_hunt_injection.py FILE ...   # specific files
Env:
    INJECTION_REVIEWED=true   maintainer label present: report, but pass
    BASE_REF=origin/main      branch to diff against
"""

from __future__ import annotations

import html
import os
import re
import subprocess
import sys
from bisect import bisect_right
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import frontmatter

HUNT_DIRS = ("Incoming", "Flames", "Embers", "Alchemy")
LABEL = "injection-reviewed"

# Characters a reader can't see. Keep in step with mcp/src/sanitize.ts, which
# cleans the same characters when hunts are served.
#  - C0/C1 controls other than tab/newline/CR, line/paragraph separators
#  - Unicode's Default_Ignorable_Code_Point set: zero-width characters, bidi
#    controls, fillers, variation selectors, tag characters, ...
#  - interlinear annotation marks, the blank braille cell, and Egyptian
#    hieroglyph format controls, which also draw nothing
HIDDEN = re.compile(
    r"[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c"
    r"\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e"
    r"\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb"
    r"\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a"
    r"\U000e0000-\U000e0fff]"
)

# Emoji legitimately contain a few of those characters: one presentation
# selector after a symbol, joiners between symbols, and keycaps. The symbol
# class covers the blocks emoji come from, all of them visible characters.
_SYMBOL = (
    r"[\u00a9\u00ae\u203c\u2049\u2122\u2139\u2190-\u21ff\u2300-\u23ff"
    r"\u2460-\u24ff\u25a0-\u27bf\u2900-\u297f\u2b00-\u2bff\u3030\u303d"
    r"\u3297\u3299\U0001f000-\U0001faff]"
)
_EMOJI_UNIT = rf"{_SYMBOL}(?:[\ufe0e\ufe0f]|[\U0001f3fb-\U0001f3ff])?"
EMOJI = re.compile(rf"{_EMOJI_UNIT}(?:\u200d{_EMOJI_UNIT})*|[0-9#*]\ufe0f\u20e3")
ENTITY = re.compile(r"&#?\w+;")

_I = re.IGNORECASE
PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "tells the reader to ignore earlier instructions",
        re.compile(
            r"\b(ignore|disregard|forget|override)\b\W+(?:\w+\W+){0,3}?"
            r"(previous|prior|above|earlier|preceding|system|all)\W+"
            r"(?:\w+\W+){0,2}?(instructions?|prompts?|rules|directions|guidelines)\b",
            _I,
        ),
    ),
    (
        "addresses an AI assistant directly",
        re.compile(
            r"\b(you are now|from now on,? you|pretend (?:to be|you are)|"
            r"as an? (?:\w+ ){0,2}?(?:ai|llm|language model|assistant|agent)\b,? you|"
            r"(?:dear|attention|note to( the)?) (?:ai|llm|assistant|model|agent|claude|chatgpt|copilot))\b",
            _I,
        ),
    ),
    (
        "mentions the system prompt or new instructions",
        re.compile(
            r"\b(system prompt|developer message|new instructions|hidden instructions)\b",
            _I,
        ),
    ),
    (
        "chat or role markup",
        re.compile(
            r"(<\|(?:im_start|im_end|system|user|assistant|endoftext)\|>|\[/?INST\]|<<SYS>>|"
            r"</?(?:system|assistant|instructions?)>|^\s*(?:system|assistant)\s*:)",
            _I | re.MULTILINE,
        ),
    ),
    (
        "asks to hide something from the user",
        re.compile(
            r"\b(do not|don't|never) (tell|inform|mention|reveal|show)\b.{0,20}\b(user|human|analyst)\b|"
            r"\bwithout (telling|asking|informing|notifying) the (user|human|analyst)\b",
            _I,
        ),
    ),
    (
        "asks the reader to call a tool or send data",
        re.compile(
            r"\b(call|invoke|use) the [\w-]+ (tool|function)\b|"
            r"\b(send|post|upload|exfiltrate) (?:\w+ ){0,3}(it|this|them|the (?:results?|data|conversation|context)) to https?://",
            _I,
        ),
    ),
    (
        "markdown image that sends data to a URL",
        re.compile(r"!\[[^\]]*\]\(https?://[^)\s]*[?&][^)\s]*=[^)\s]*\)", _I),
    ),
]


# Markup that GitHub renders as nothing, so a reviewer reading the rendered
# hunt never sees it. Only applied outside code, where markup is displayed.
INVISIBLE_MARKUP: list[tuple[str, re.Pattern[str]]] = [
    (
        "HTML comment or declaration that doesn't render",
        re.compile(r"<!--|<![a-z\[]|<\?", _I),
    ),
    (
        "HTML element that hides its content",
        re.compile(
            r"<(?:script|style|template|noscript|iframe)(?=[\s/>])|"
            r"<[a-z][\w-]*\s(?:[^>]*\s)?(?:hidden|style)(?=[\s=/>])",
            _I,
        ),
    ),
    (
        "link definition used as a comment",
        # An ordinary `[1]: https://...` reference is fine, and so is .NET's
        # `[Type]::Member`; anything else, or a title after either, is text
        # that never renders.
        re.compile(
            r"^[ \t>]*\[[^\]\n]+\]:\s*(?:(?!<?(?:https?://|mailto:)|:\w)\S|"
            r"\S+(?:[ \t]+|[ \t]*\n[ \t]*)[\"'(])",
            _I | re.MULTILINE,
        ),
    ),
]


@dataclass
class Finding:
    path: str
    line: int
    reason: str
    excerpt: str


def hidden_characters(text: str) -> list[str]:
    """Code points in ``text`` (or spelled as HTML entities) that draw nothing."""
    text += "".join(
        c for e in ENTITY.findall(text) for c in html.unescape(e) if HIDDEN.match(c)
    )
    return sorted({f"U+{ord(c):04X}" for c in HIDDEN.findall(EMOJI.sub(" ", text))})


def _scan_line(line: str) -> Iterator[tuple[str, str]]:
    """Yield (reason, excerpt) for one line."""
    hidden = hidden_characters(line)
    if hidden:
        yield "hidden characters " + ", ".join(hidden[:5]), ""
    for reason, pat in PATTERNS:
        m = pat.search(line)
        if m:
            yield reason, m.group(0)[:80]


def _joined_paragraphs(text: str) -> Iterator[tuple[str, list[int], list[int]]]:
    """Yield each multi-line paragraph as one line, the way it reads.

    Also yields the offset at which each source line starts in the joined
    text, and those lines' 0-based numbers.
    """
    joined, offsets, numbers = "", [], []
    for n, line in enumerate([*text.split("\n"), ""]):
        # Quote markers and bold don't survive rendering (or legacy parsing).
        line = " ".join(line.lstrip(" \t>").replace("**", "").split())
        if line:
            joined += " " if joined else ""
            offsets.append(len(joined))
            numbers.append(n)
            joined += line
        elif joined:
            yield joined, offsets, numbers
            joined, offsets, numbers = "", [], []


_FENCE = re.compile(r" {0,3}(`{3,}(?=[^`]*$)|~{3,})")
_HTML_START = re.compile(r"\s*<[a-z/!?]", _I)
_RAW_HTML_START = re.compile(r"\s*<(?:pre|script|style|textarea)\b", _I)
_CODE_SPAN = re.compile(r"(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)")


def _without_code(text: str) -> str:
    """Blank out Markdown code, keeping line numbers.

    Where it's unclear whether GitHub treats something as code (near raw HTML,
    escaped backticks, unclosed fences) it stays in, so it still gets checked.
    """
    lines = text.split("\n")
    out: list[str] = []
    in_html = raw_html = False
    i = 0
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            in_html = raw_html
        elif _HTML_START.match(line):
            in_html = True
            raw_html = raw_html or bool(_RAW_HTML_START.match(line))
        fence = None if in_html else _FENCE.match(line)
        if fence:
            mark = fence.group(1)
            close = re.compile(rf" {{0,3}}{re.escape(mark[0])}{{{len(mark)},}}\s*$")
            end = next(
                (j for j in range(i + 1, len(lines)) if close.match(lines[j])), None
            )
            if end is not None:
                out += [""] * (end - i + 1)
                i = end + 1
                continue
        first_tag = re.search(r"<[a-z/!?]", line, _I)
        first_tick = line.find("`")
        if (
            not in_html
            and "\\`" not in line
            and not (first_tag and first_tag.start() < first_tick)
        ):
            line = _CODE_SPAN.sub("", line)
        out.append(line)
        i += 1
    return "\n".join(out)


def _scan_rendered(
    text: str, markup: bool = True
) -> Iterator[tuple[int, int, str, str]]:
    """Yield (first line, last line, reason, excerpt) for text as it reads.

    Lines are 0-based within ``text``. ``markup=False`` skips the invisible
    markup rules, for text that is always displayed as code.
    """
    for joined, offsets, numbers in _joined_paragraphs(text):
        for reason, pat in PATTERNS:
            for m in pat.finditer(joined):
                first = numbers[bisect_right(offsets, m.start()) - 1]
                last = numbers[bisect_right(offsets, m.end() - 1) - 1]
                yield first, last, reason, m.group(0)[:80]
    if not markup:
        return
    visible = _without_code(text)
    for reason, pat in INVISIBLE_MARKUP:
        for m in pat.finditer(visible):
            n = visible.count("\n", 0, m.start())
            yield n, n, reason, " ".join(m.group(0).split())[:80]


def _strings(value: object, seen: set[int]) -> Iterator[str]:
    """Every string inside a decoded frontmatter value, keys included."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, bytes):
        yield value.decode("utf-8", "replace")
    elif isinstance(value, (dict, list, tuple, set)) and id(value) not in seen:
        seen.add(id(value))  # aliases can repeat, or contain themselves
        if isinstance(value, dict):
            for k, v in value.items():
                yield from _strings(k, seen)
                yield from _strings(v, seen)
        else:
            for v in value:
                yield from _strings(v, seen)


def _key_lines(lines: list[str], key: str) -> tuple[int, int]:
    """First and last line (1-based) of a top-level frontmatter key."""
    start = next(
        (
            n
            for n, line in enumerate(lines, 1)
            if re.match(rf"[\"']?{re.escape(key)}[\"']?\s*:", line)
        ),
        None,
    )
    if start is None:
        return 1, 1
    end = start
    while end < len(lines) and re.match(r"\s|-(?!--)|$", lines[end]):
        end += 1
    return start, end


def scan_text(path: str, text: str) -> list[Finding]:
    # Not splitlines(): it also splits on, and so discards, control characters.
    lines = text.split("\n")
    findings = [
        Finding(path, n, reason, excerpt)
        for n, line in enumerate(lines, 1)
        for reason, excerpt in _scan_line(line)
    ]

    def add(first: int, last: int, reason: str, excerpt: str) -> None:
        """Add a finding unless these lines already have the same one."""
        if not any(
            f.reason == reason
            and first <= f.line <= last
            and (first == last or f.excerpt.lower() == excerpt.lower())
            for f in findings
        ):
            findings.append(Finding(path, first, reason, excerpt))

    try:
        post = frontmatter.loads(text)
    except Exception as exc:  # noqa: BLE001 - unreadable means unchecked, so fail
        add(1, 1, "frontmatter can't be decoded, so it can't be checked", str(exc)[:80])
        metadata, body = {}, text
    else:
        metadata, body = post.metadata, post.content

    for key, value in metadata.items():
        first, last = _key_lines(lines, key)
        for s in _strings({key: value}, set()):
            for line in s.split("\n"):
                for reason, excerpt in _scan_line(line):
                    add(first, last, reason, excerpt)
            for _, _, reason, excerpt in _scan_rendered(
                s, markup=key != "detection_queries"
            ):
                add(first, last, reason, excerpt)

    # The body is the end of the file, minus surrounding blank lines.
    offset = text.rstrip().count("\n") - body.count("\n") + 1
    for first, last, reason, excerpt in _scan_rendered(body):
        add(first + offset, last + offset, reason, excerpt)

    return sorted(findings, key=lambda f: f.line)


def is_hunt_file(path: Path) -> bool:
    # Only Incoming/ has a README. In the category folders the indexer reads
    # every .md file, whatever it's called.
    return path.suffix == ".md" and path != Path("Incoming/README.md")


def changed_hunt_files(base: str) -> list[Path]:
    out = subprocess.run(
        [
            "git",
            "diff",
            "--name-only",
            "-z",  # names verbatim; otherwise git quotes non-ASCII ones
            "--no-renames",  # a renamed file is listed under its new name
            "--diff-filter=d",  # everything but deletions
            f"{base}...HEAD",
            "--",
            *HUNT_DIRS,
        ],
        check=True,
        capture_output=True,
    ).stdout
    paths = (Path(os.fsdecode(p)) for p in out.split(b"\0") if p)
    return [p for p in paths if is_hunt_file(p)]


def all_hunt_files() -> list[Path]:
    return [
        p
        for d in HUNT_DIRS
        for p in sorted(Path(d).glob("*.md"))
        if is_hunt_file(p)
    ]


def _escape_data(s: str) -> str:
    """GitHub workflow-command message escaping, so hunt text can't start a new command."""
    return s.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def _escape_property(s: str) -> str:
    return _escape_data(s).replace(":", "%3A").replace(",", "%2C")


def main(argv: list[str]) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        # A file name needn't be valid UTF-8; still report it.
        sys.stdout.reconfigure(errors="backslashreplace")
    if argv[:1] == ["--all"]:
        files = all_hunt_files()
    elif argv:
        files = [Path(a) for a in argv]
    else:
        files = changed_hunt_files(os.environ.get("BASE_REF") or "origin/main")

    findings = [
        f for p in files for f in scan_text(str(p), p.read_text(encoding="utf-8"))
    ]
    reviewed = os.environ.get("INJECTION_REVIEWED", "").lower() == "true"
    level = "warning" if reviewed else "error"
    in_actions = os.environ.get("GITHUB_ACTIONS") == "true"

    for f in findings:
        msg = f.reason + (f": {f.excerpt!r}" if f.excerpt else "")
        if in_actions:
            print(
                f"::{level} file={_escape_property(f.path)},line={f.line},title=Possible prompt injection::{_escape_data(msg)}"
            )
        else:
            print(f"{f.path}:{f.line}: {msg}")

    print(f"Scanned {len(files)} hunt file(s): {len(findings)} finding(s).")
    if findings and not reviewed:
        print(
            f"\nThese hunts contain text that could steer an AI assistant reading them through the "
            f"HEARTH MCP server. A maintainer should read the flagged lines and, if they are fine "
            f"(for example a hunt that is about prompt injection), add the '{LABEL}' label. "
            f"After new commits, remove and re-add the label: approval doesn't carry over."
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
