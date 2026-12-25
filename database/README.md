# HEARTH Hunt Database

`scripts/build_hunt_database.py` builds `hunts.db` here: a SQLite index of the hunt files for reporting and ad-hoc queries.

The markdown files in `Flames/`, `Embers/`, and `Alchemy/` are the **source of truth**. `hunts.db` is gitignored, so build it locally when you need it. Duplicate detection does not use it; `scripts/duplicate_detection.py` reads the hunt files directly.

## Database Schema

```sql
CREATE TABLE hunts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT UNIQUE NOT NULL,        -- e.g., "H001.md"
    hunt_id TEXT NOT NULL,                -- e.g., "H001"
    hypothesis TEXT NOT NULL,             -- The hunt hypothesis
    tactic TEXT,                          -- MITRE ATT&CK tactics, comma-separated
    technique TEXT,                       -- First MITRE technique ID (e.g., "T1071.001")
    tags TEXT,                            -- JSON array of hashtags
    submitter TEXT,                       -- Contributor name
    file_path TEXT NOT NULL,              -- Full path to .md file
    file_hash TEXT NOT NULL,              -- MD5 hash for change detection
    created_date TEXT,                    -- ISO timestamp from git
    last_modified TEXT                    -- ISO timestamp from git
);
```

The builder also keeps a `metadata` table (`key`, `value`) that records when it last ran.

## Build and Update

```bash
python scripts/build_hunt_database.py            # add new and changed hunts, drop deleted ones
python scripts/build_hunt_database.py --rebuild  # start from scratch
```

The script also accepts `--quiet` and `--db-path`.

## Query Examples

```bash
# Count all hunts
sqlite3 database/hunts.db "SELECT COUNT(*) FROM hunts"

# List hunts for a tactic
sqlite3 database/hunts.db "SELECT hunt_id, hypothesis FROM hunts WHERE tactic LIKE '%Persistence%'"

# Count hunts by tactic combination
sqlite3 database/hunts.db "SELECT tactic, COUNT(*) AS count FROM hunts GROUP BY tactic ORDER BY count DESC"

# Find hunts by technique
sqlite3 database/hunts.db "SELECT * FROM hunts WHERE technique LIKE 'T1071%'"
```

## Continuous Integration

[update-hunt-database.yml](../.github/workflows/update-hunt-database.yml) builds the database when hunt files change on `main`, to check that the build still works. It does not commit the result.
