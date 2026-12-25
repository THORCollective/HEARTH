#!/usr/bin/env bash
# Rebuild the hash-locked requirements that the workflows install.
# Run after changing requirements.txt or requirements-data.in, or to take
# updates (pass --upgrade). Needs uv: https://docs.astral.sh/uv/
# Releases under two weeks old are skipped, so a bad one has time to be pulled.
set -euo pipefail
cd "$(dirname "$0")/.."
cutoff=$(date -u -d '14 days ago' +%Y-%m-%dT00:00:00Z 2>/dev/null || date -u -v-14d +%Y-%m-%dT00:00:00Z)
lock() {
  uv pip compile --quiet --universal --python-version 3.11 --generate-hashes \
    --only-binary :all: --emit-build-options --exclude-newer "$cutoff" --no-header "${@:3}" "$1" -o "$2"
}
lock requirements.txt requirements.lock "$@"
lock requirements-data.in requirements-data.lock "$@"
