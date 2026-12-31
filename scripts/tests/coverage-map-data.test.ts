import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Hunt } from "../../src/types/Hunt";
import type { MitreMatrix } from "../../src/types/Mitre";
import {
  buildCoverageMapData,
  clusterRadius,
  hasOverlap,
  packCircles,
  wrapLabel,
  type PackItem,
} from "../../src/lib/coverage-map";
import { computeSiteStats } from "../../src/lib/site-stats";

/**
 * The Coverage Map against the data the site publishes. The page once showed
 * 114 of 784 hunts for months without anything failing; these fail instead.
 */
const root = join(__dirname, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const HUNTS = JSON.parse(read("public/hunts-data.json")) as Hunt[];
const MATRIX = JSON.parse(read("public/mitre-matrix.json")) as MitreMatrix;

describe("the published data", () => {
  const data = buildCoverageMapData(HUNTS, MATRIX);
  const stats = computeSiteStats(HUNTS, MATRIX);

  it("accounts for every hunt in the library", () => {
    const seen = new Set(data.unplaced.map((h) => h.id));
    for (const t of data.techniques.values()) for (const h of t.hunts) seen.add(h.id);
    expect(seen.size).toBe(HUNTS.length);
    expect(data.hunts).toBe(stats.hunts);
    expect(data.placed + data.unplaced.length).toBe(stats.hunts);
  });

  it("agrees with the technique count the other pages show", () => {
    expect(data.coveredWithSubs).toBe(stats.techniques);
  });

  it("counts a hunt that lands tomorrow", () => {
    const next = buildCoverageMapData([...HUNTS, { ...HUNTS[0], id: "H9999", techniques: ["T1059.001"] }], MATRIX);
    expect(next.placed).toBe(data.placed + 1);
    expect(next.techniques.get("T1059")?.hunts.length).toBe(
      (data.techniques.get("T1059")?.hunts.length ?? 0) + 1,
    );
  });

  it("fits every technique and label in every tactic without an overlap", () => {
    const measure = (s: string) => s.length * 7.2;
    for (const width of [165, 230, 358, 980]) {
      for (const tactic of data.tactics) {
        const items: PackItem[] = tactic.techniques.map((t) => {
          const lines = wrapLabel(t.name, 120, measure);
          return {
            id: t.id,
            r: clusterRadius(t.hunts.length, 4, 12),
            label: { w: Math.max(...lines.map(measure)), h: lines.length * 16 },
          };
        });
        const packed = packCircles(items, width);
        expect(packed.spots.size).toBe(items.length);
        expect(hasOverlap(items, packed)).toBe(false);
      }
    }
  });
});

describe("graph.html", () => {
  it("carries no hunts of its own", () => {
    expect(read("graph.html")).not.toMatch(/\b[HBM]\d{3}\b/);
    expect(read("src/coverage-map.ts")).toContain('"/hunts-data.json"');
  });
});
