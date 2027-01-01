# HEARTH Scripts

The automation behind HEARTH: the CTI-to-hunt pipeline, the site data builders, and the hunt-ID integrity checks. Almost everything here runs from a GitHub Actions workflow rather than by hand — the "Run by" column tells you which one.

Markdown files in `Flames/`, `Embers/`, and `Alchemy/` are the source of truth. Every artifact these scripts produce (`database/hunts.db`, everything in `public/`) is derived and safe to regenerate.

## Layout

| Path               | What lives there                                                   |
| :----------------- | :----------------------------------------------------------------- |
| `scripts/`         | The pipeline, builders, and shared library modules documented here |
| `scripts/tests/`   | Pytest suite — see [Testing](#testing)                             |
| `.github/scripts/` | Workflow-only helpers                                              |

## Hunt generation pipeline

Turns a CTI link or a manual submission into a drafted hunt and a pull request.

| Script                       | Purpose                                                                                            | Run by                           |
| :--------------------------- | :------------------------------------------------------------------------------------------------- | :------------------------------- |
| `cti_extract.py`             | Extracts clean article text from raw HTML. Library module — no CLI.                                | imported                         |
| `generate_from_cti.py`       | The core drafting step. Sends extracted CTI to Claude (or OpenAI) and writes a complete hunt file. | `issue-generate-hunts.yml`       |
| `process_hunt_submission.py` | Parses a submission issue body and drafts a hunt from it.                                          | `process-hunt-submission.yml`    |
| `duplicate_detection.py`     | AI similarity check against every existing hunt; flags likely duplicates before merge.             | called by the drafting workflows |
| `drafts.py`                  | Renders generator output as an ID-less draft for `Incoming/`. Library module.                      | imported                         |
| `claude_text.py`             | Shared helper for text-in, text-out Claude calls. Library module.                                  | imported                         |
| `url_safety.py`              | Blocks fetches of submitted URLs that resolve to non-public addresses. Library module.             | imported                         |
| `reassign_hunt_id.py`        | Reassigns a draft's hunt ID when it collides with one already taken.                               | `pr-from-approval.yml`           |

**Environment:** `generate_from_cti.py` reads `AI_PROVIDER`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, and `CLAUDE_MODEL`, plus per-run inputs `CTI_SOURCE_URL`, `SUBMITTER_NAME`, `PROFILE_LINK`, `FEEDBACK`, and `REGENERATE` (`true` when regenerating). `process_hunt_submission.py` reads the same provider variables plus `ISSUE_BODY`. `duplicate_detection.py` reads `ANTHROPIC_API_KEY` and `CLAUDE_MODEL`.

See the Configuration section in the [root README](../README.md) for defaults.

## Hunt ID integrity

Hunt IDs get allocated across concurrent PRs, so collisions are caught rather than prevented.

| Script                        | Purpose                                                                              | Run by                     |
| :---------------------------- | :----------------------------------------------------------------------------------- | :------------------------- |
| `hunt_ids.py`                 | Shared parsing, allocation, and rewriting helpers. Library module.                   | imported                   |
| `assign_hunt_ids.py`          | Assigns IDs to drafts in `Incoming/` after merge and moves them into place.          | `assign-hunt-ids.yml`      |
| `hunt_policy.py`              | Submission-format policy used by the collision check. Library module.                | imported                   |
| `check_hunt_id_collisions.py` | Fails a PR that introduces a colliding hunt ID.                                      | `validate-hunt-schema.yml` |
| `recheck_open_prs.py`         | Re-runs the collision check against every open PR after a merge shifts the ID space. | `recheck-open-prs.yml`     |

## Parsing, schema, and validation

| Script                      | Purpose                                                                           | Run by                                             |
| :-------------------------- | :-------------------------------------------------------------------------------- | :------------------------------------------------- |
| `hunt_parser.py`            | Parses hunt markdown into structured records. Library module.                     | imported                                           |
| `hunt_schema.py`            | Defines and validates the YAML frontmatter schema. Library module.                | imported                                           |
| `attack_vocab.py`           | Checks tactics and techniques against `public/mitre-matrix.json`. Library module. | imported                                           |
| `backfill_data_sources.py`  | Labels hunts with `data_source_categories`; `--check` fails on unlabelled hunts.  | drafting workflows, `validate-hunt-schema.yml`     |
| `validate_hunts.py`         | Replays the Sigma rules in `validation/` against recorded attack data.            | `validate-hunt-schema.yml`                         |
| `auto_validate.py`          | Drafts and replays validation rules for hunts that have none.                     | `auto-validate-hunts.yml`                          |
| `check_hunt_injection.py`   | Flags hidden or prompt-injection-like text in changed hunt files.                  | `hunt-injection-check.yml`                         |
| `migrate_to_frontmatter.py` | One-off migration from the legacy 6-cell table format to frontmatter. Idempotent. | manual (other scripts import its `SKIP_FILENAMES`) |

`migrate_to_frontmatter.py` takes flags:

```bash
python scripts/migrate_to_frontmatter.py --dry-run          # preview
python scripts/migrate_to_frontmatter.py --path Flames      # limit scope
```

The parser still accepts the legacy format and emits a `DeprecationWarning` for it.

## Site data builders

These regenerate the JSON the GitHub Pages site reads. `build_hunt_database.py` accepts `--rebuild`, `--quiet`, and `--db-path`.

| Script                      | Writes                                                    | Run by                     |
| :-------------------------- | :-------------------------------------------------------- | :------------------------- |
| `rebuild_hunts_data.py`     | `public/hunts-data.json`, actor mentions                  | `update-hunts.yml`         |
| `build_hunt_database.py`    | `database/hunts.db`                                       | `update-hunt-database.yml` |
| `generate_leaderboard.py`   | `Keepers/Contributors.md`                                 | `update_leaderboard.yml`   |
| `build_mitre_matrix.py`     | `public/mitre-matrix.json`                                | `refresh-actor-graph.yml`  |
| `build_actor_mentions.py`   | `public/actor-mentions.json`                              | `rebuild_hunts_data.py`    |
| `build_datasource_map.py`   | `public/datasource-mapping.json`                          | manual                     |
| `enrich-phase2a.cjs`        | `public/context-graph-data.json`: actors and campaigns    | `refresh-actor-graph.yml`  |
| `fetch_activity.cjs`        | `public/activity.json`                                    | `static.yml`               |

The Context Graph page reads `/context-graph.json`, which no script writes: `vite build` makes it from `hunts-data.json`, `mitre-matrix.json`, `datasource-mapping.json` and `context-graph-data.json` (`src/lib/context-graph.ts`), so it always holds the whole library.

`build_mitre_matrix.py` and `enrich-phase2a.cjs` consume `data/enterprise-attack.json` (ATT&CK STIX). `fetch_activity.cjs` reads `GITHUB_TOKEN` and `HEARTH_REPO`, and runs at build time so visitors never hit the GitHub API directly.

`rebuild_hunts_data.py` and `generate_leaderboard.py` are pure stdlib — no dependency install needed.

## Testing

The suite lives in `scripts/tests/` and covers the parsing, schema, and hunt-ID logic, the drafting and validation scripts, and checks on the workflows.

```bash
pip install -r requirements.txt
python -m pytest scripts/tests -q
```

The workflows install `requirements.lock` or `requirements-data.lock` instead. After
changing `requirements.txt` or `requirements-data.in`, run `scripts/lock_requirements.sh`.

`pythonpath = ["."]` in `pyproject.toml` makes `scripts.*` importable from the repo root, so run pytest from there. The `fixtures_dir` fixture in `conftest.py` points at `scripts/tests/fixtures/`.

CI runs this suite on every pull request. `validate-hunt-schema.yml` deliberately carries no path filter — so it can serve as a required status check — and runs the collision check, draft and per-file schema validation, the data source label check, `pytest scripts/tests/ -v`, and the detection rule replay.

`ci.yml` is a separate guard covering the Node side: build, type-check, vitest, and the MCP server build, plus a flake8 pass over `scripts/` and `.github/scripts/` limited to syntax errors and undefined names (`--select=E9,F63,F7,F82`).

## Regenerating derived data

Safe to re-run at any time; all outputs are derived from the markdown.

```bash
python scripts/rebuild_hunts_data.py            # site hunt data
python scripts/build_hunt_database.py           # local SQLite index
python scripts/generate_leaderboard.py          # contributor leaderboard
```

Duplicate detection reads the hunt files directly, not the database. See [database/README.md](../database/README.md).
