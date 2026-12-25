import { existsSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const { HUNT_FILE, getGitCreatedDate, getGitUpdatedDate, getGitAuthors } =
  createRequire(import.meta.url)('../enrich-context-graph.cjs');

const marker = join(tmpdir(), `hearth-graph-test-${process.pid}`);
afterEach(() => rmSync(marker, { force: true }));

describe('enrich-context-graph git helpers', () => {
  it('read dates and authors for a hunt', () => {
    const iso = /^\d{4}-\d\d-\d\dT/;
    expect(getGitCreatedDate('Flames/H001.md')).toMatch(iso);
    expect(getGitUpdatedDate('Flames/H001.md')).toMatch(iso);
    expect(getGitAuthors('Flames/H001.md')[0]).toMatch(/^.+ <.+>$/);
  });

  it('treat a file name as text', () => {
    for (const name of [`Flames/$(touch ${marker}).md`, `Flames/"; touch ${marker}; ".md`]) {
      expect(getGitCreatedDate(name)).toBeNull();
      expect(getGitUpdatedDate(name)).toBeNull();
      expect(getGitAuthors(name)).toEqual([]);
    }
    expect(existsSync(marker)).toBe(false);
  });

  it('accept only hunt file names', () => {
    for (const ok of ['H001.md', 'B086.md', 'M1234.md']) expect(ok).toMatch(HUNT_FILE);
    for (const bad of ['secret.md', 'H01.md', 'H001$(id).md', 'H001.md\n', 'xH001.md']) {
      expect(bad).not.toMatch(HUNT_FILE);
    }
  });
});
