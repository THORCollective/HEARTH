#!/usr/bin/env bash
# Move the draft another job made into Incoming/ and stage it.
# Usage: accept_draft.sh <downloaded artifact directory>
# Accepts exactly one plain markdown file, so that job can't change anything else.
set -euo pipefail
shopt -s nullglob dotglob
files=("$1"/*)
if [ "${#files[@]}" -ne 1 ]; then
  echo "::error::Expected one draft file, got ${#files[@]}."
  exit 1
fi
name=$(basename "${files[0]}")
if [ -L "${files[0]}" ] || [ ! -f "${files[0]}" ] || [[ ! "$name" =~ ^[a-z0-9][a-z0-9-]*\.md$ ]]; then
  echo "::error::The draft is not a plain markdown file."
  exit 1
fi
mkdir -p Incoming
install -m 644 "${files[0]}" "Incoming/$name"
git add "Incoming/$name"
echo "hunt_file=Incoming/$name" >> "$GITHUB_OUTPUT"
