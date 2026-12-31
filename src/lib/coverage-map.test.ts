import { describe, expect, it } from "vitest";
import type { Hunt } from "../types/Hunt";
import type { MitreMatrix } from "../types/Mitre";
import {
  buildCoverageMapData,
  clusterRadius,
  dotPositions,
  hasOverlap,
  packCircles,
  partnersOf,
  wrapLabel,
} from "./coverage-map";

const technique = (id: string, tactic_shortnames: string[]) => ({
  id,
  name: `Name of ${id}`,
  parent: id.includes(".") ? id.split(".")[0] : null,
  tactic_shortnames,
  description: "",
  url: "",
  is_subtechnique: id.includes("."),
});

const MATRIX: MitreMatrix = {
  tactics: [
    { id: "TA0002", shortname: "execution", name: "Execution" },
    { id: "TA0003", shortname: "persistence", name: "Persistence" },
  ],
  techniques: [
    technique("T1059", ["execution"]),
    technique("T1059.001", ["execution"]),
    technique("T1059.003", ["execution"]),
    technique("T1053", ["persistence", "execution"]),
    technique("T1547", ["persistence"]),
  ],
};

const hunt = (id: string, techniques?: string[], over: Partial<Hunt> = {}): Hunt => ({
  id,
  category: "Flames",
  title: id,
  tactic: "Execution",
  notes: "",
  tags: [],
  techniques,
  submitter: { name: "A", link: "" },
  why: "",
  references: "",
  file_path: `Flames/${id}.md`,
  ...over,
});

describe("buildCoverageMapData", () => {
  it("puts a hunt on the parent technique once, however many sub-techniques it names", () => {
    const d = buildCoverageMapData([hunt("H1", ["T1059.001", "T1059.003", "T1059"])], MATRIX);
    expect(d.techniques.get("T1059")?.hunts.map((h) => h.id)).toEqual(["H1"]);
    expect(d.techniques.get("T1059")?.subs.map((s) => s.count)).toEqual([1, 1]);
    expect(d.covered).toBe(1);
    expect(d.gaps.map((t) => t.id)).toEqual(["T1053", "T1547"]);
    expect([d.coveredWithSubs, d.totalWithSubs]).toEqual([3, 5]);
  });

  it("lists hunts it can't place instead of dropping them", () => {
    const d = buildCoverageMapData(
      [hunt("H1", ["T1547"]), hunt("H2", []), hunt("H3"), hunt("H4", ["T9999"])],
      MATRIX,
    );
    expect(d.unplaced.map((h) => h.id)).toEqual(["H2", "H3", "H4"]);
    expect(d.placed + d.unplaced.length).toBe(d.hunts);
  });

  it("shows a technique under each of its tactics, in ATT&CK order", () => {
    const d = buildCoverageMapData([hunt("H1", ["T1053"])], MATRIX);
    expect(d.techniques.get("T1053")?.tactics).toEqual(["execution", "persistence"]);
    expect(d.tactics.map((t) => [t.name, t.covered, t.techniques.length])).toEqual([
      ["Execution", 1, 2],
      ["Persistence", 1, 2],
    ]);
  });

  it("orders a technique's hunts by category", () => {
    const d = buildCoverageMapData(
      [
        hunt("M1", ["T1547"], { category: "Alchemy" }),
        hunt("B1", ["T1547"], { category: "Embers" }),
        hunt("H1", ["T1547"]),
      ],
      MATRIX,
    );
    expect(d.techniques.get("T1547")?.hunts.map((h) => h.id)).toEqual(["H1", "B1", "M1"]);
  });
});

describe("partnersOf", () => {
  it("ranks the techniques that the same hunts name, leaving out one-offs", () => {
    const d = buildCoverageMapData(
      [
        hunt("H1", ["T1059.001", "T1053"]),
        hunt("H2", ["T1059", "T1053", "T1547"]),
        hunt("H3", ["T1059", "T1053", "T1547"]),
        hunt("H4", ["T1547"]),
        hunt("H5", ["T1053", "T1547"]),
      ],
      MATRIX,
    );
    const partners = partnersOf(d.techniques.get("T1059")!, d, 5);
    expect(partners.map((p) => [p.technique.id, p.shared])).toEqual([
      ["T1053", 3],
      ["T1547", 2],
    ]);
    expect(partnersOf(d.techniques.get("T1059")!, d, 1)).toHaveLength(1);
    const one = buildCoverageMapData([hunt("H1", ["T1059", "T1053"])], MATRIX);
    expect(partnersOf(one.techniques.get("T1059")!, one, 5)).toEqual([]);
  });
});

describe("layout helpers", () => {
  it("keeps circles and labels inside the column", () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      id: String(i),
      r: 12 + i,
      label: { w: 90, h: 32 },
    }));
    const { spots, height } = packCircles(items, 200);
    for (const i of items) {
      const p = spots.get(i.id)!;
      expect(p.x - 45).toBeGreaterThanOrEqual(0);
      expect(p.x + 45).toBeLessThanOrEqual(200);
      expect(p.y - i.r).toBeGreaterThanOrEqual(0);
      expect(p.y + i.r + 35).toBeLessThanOrEqual(height + 0.001);
    }
  });

  it("notices an overlap", () => {
    const items = [
      { id: "a", r: 10 },
      { id: "b", r: 10 },
    ];
    const spots = new Map([
      ["a", { x: 0, y: 0 }],
      ["b", { x: 15, y: 0 }],
    ]);
    expect(hasOverlap(items, { spots, height: 20 })).toBe(true);
  });

  it("keeps every dot inside its cluster", () => {
    for (const n of [1, 2, 7, 114]) {
      const far = Math.max(...dotPositions(n, 4).map((p) => Math.hypot(p.x, p.y)));
      expect(far).toBeLessThanOrEqual(clusterRadius(n, 4, 0) - 3);
    }
  });

  it("wraps at spaces and slashes and never drops a word", () => {
    const measure = (s: string) => s.length;
    expect(wrapLabel("Command and Scripting Interpreter", 12, measure)).toEqual([
      "Command and",
      "Scripting",
      "Interpreter",
    ]);
    expect(wrapLabel("Scheduled Task/Job", 10, measure)).toEqual(["Scheduled", "Task/Job"]);
  });
});
