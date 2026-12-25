"""The lock files the workflows install must match the requirements people edit."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from packaging.markers import default_environment
from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

_ROOT = Path(__file__).resolve().parents[2]


def _requirements(name):
    lines = (_ROOT / name).read_text("utf-8").replace("\\\n", " ").splitlines()
    specs = (re.split(r"\s--hash|\s#|^#", line)[0].strip() for line in lines)
    return [Requirement(s) for s in specs if s and not s.startswith("-")]


@pytest.mark.parametrize(
    ("source", "lock"),
    [
        ("requirements.txt", "requirements.lock"),
        ("requirements-data.in", "requirements-data.lock"),
    ],
)
def test_lock_satisfies_its_source(source, lock):
    env = default_environment()
    locked = {
        canonicalize_name(r.name): next(iter(r.specifier)).version
        for r in _requirements(lock)
        if r.marker is None or r.marker.evaluate(env)
    }
    for wanted in _requirements(source):
        version = locked.get(canonicalize_name(wanted.name))
        assert version and wanted.specifier.contains(version), (
            f"{lock} is out of date for {wanted}: run scripts/lock_requirements.sh"
        )


def test_data_pins_match_the_main_requirements():
    main = {r.name: r.specifier for r in _requirements("requirements.txt")}
    for r in _requirements("requirements-data.in"):
        assert main[r.name] == r.specifier
