import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build, type Rollup } from "vite";
import { beforeAll, describe, expect, it } from "vitest";
import {
  buildActorIndex,
  KILL_CHAIN_TACTICS,
  matchHuntsForActor,
  type ActorMentionsData,
  type ContextGraphData,
} from "../../src/lib/actor-matching";
import { buildContextGraph, indexGraph, NO_PICKS, trace } from "../../src/lib/context-graph";
import { computeSiteStats } from "../../src/lib/site-stats";
import type { ActorGraph, ContextGraph } from "../../src/types/ContextGraph";
import type { Hunt } from "../../src/types/Hunt";
import type { MitreMatrix } from "../../src/types/Mitre";

/**
 * The Context Graph against the library. The page once showed 121 of 784 hunts
 * and no threat actors for months without anything failing; these fail instead.
 */
const root = join(__dirname, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const HUNTS = JSON.parse(read("public/hunts-data.json")) as Hunt[];
const MATRIX = JSON.parse(read("public/mitre-matrix.json")) as MitreMatrix;
const ACTORS = JSON.parse(read("public/context-graph-data.json")) as ActorGraph;
const SOURCES = JSON.parse(read("public/datasource-mapping.json")).categories as { id: string; name: string }[];
const MENTIONS = JSON.parse(read("public/actor-mentions.json")) as ActorMentionsData;
const input = { matrix: MATRIX, actorGraph: ACTORS, mentions: MENTIONS.mentions, sources: SOURCES };
const ofType = (g: { nodes: { type: string }[] }, type: string) => g.nodes.filter((n) => n.type === type).length;

describe("/context-graph.json, as the site publishes it", () => {
  let graph: ContextGraph;
  beforeAll(async () => {
    const { output } = (await build({ root, logLevel: "silent", build: { write: false } })) as Rollup.RollupOutput;
    const file = output.find((f) => f.fileName === "context-graph.json");
    graph = JSON.parse(String((file as Rollup.OutputAsset).source));
  }, 60_000);

  it("holds every hunt in the library", () => {
    const ids = graph.nodes.filter((n) => n.type === "hunt").map((n) => n.id);
    expect(ids.sort()).toEqual(HUNTS.map((h) => h.id).sort());
  });

  it("agrees with the counts on the other pages", () => {
    const stats = computeSiteStats(HUNTS, MATRIX);
    expect(graph.stats.hunts).toBe(stats.hunts);
    expect(graph.stats.techniques).toBe(stats.techniques);
    expect(ofType(graph, "contributor")).toBe(stats.contributors);
  });

  it("counts every threat actor and campaign it draws", () => {
    expect(graph.stats.actors).toBe(ofType(ACTORS, "threat_actor"));
    expect(graph.stats.campaigns).toBe(ofType(ACTORS, "campaign"));
    expect(graph.stats.actors).toBe(ofType(graph, "actor"));
    expect(graph.stats.campaigns).toBe(ofType(graph, "campaign"));
    expect(graph.stats.actors).toBeGreaterThan(100);
  });

  it("accounts for the hunts it can't put on a technique", () => {
    const placed = new Set(graph.links.filter(([, , type]) => type === "TARGETS").map(([id]) => id));
    expect(placed.size + graph.withoutTechnique.length).toBe(HUNTS.length);
  });
});

describe("a hunt that lands tomorrow", () => {
  it("is in the next build", () => {
    const before = buildContextGraph({ ...input, hunts: HUNTS });
    const after = buildContextGraph({ ...input, hunts: [...HUNTS, { ...HUNTS[0], id: "H9999" }] });
    expect(after.stats.hunts).toBe(before.stats.hunts + 1);
    expect(after.nodes.some((n) => n.id === "H9999")).toBe(true);
  });
});

describe("the files behind it", () => {
  it("keep hunts out of context-graph-data.json, where nothing would update them", () => {
    expect(new Set(ACTORS.nodes.map((n) => n.type))).toEqual(new Set(["threat_actor", "campaign"]));
    expect(new Set(ACTORS.edges.map((e) => e.type))).toEqual(new Set(["ATTRIBUTED_TO"]));
  });

  it("keep hunts out of the page too", () => {
    expect(read("context-graph.html")).not.toMatch(/\b[HBM]\d{3}\b/);
    expect(read("src/context-graph.ts")).toContain('"/context-graph.json"');
  });
});

describe("the Actors page on this data", () => {
  const index = buildActorIndex(ACTORS as ContextGraphData);

  it("has a profile for every actor that ATT&CK gives one", () => {
    expect(index.actors.length).toBe(ofType(ACTORS, "threat_actor"));
    for (const n of ACTORS.nodes) {
      if (n.type !== "threat_actor") continue;
      expect(index.actorTechniques.get(n.id)?.size ?? 0, n.id).toBe(n.mitre_techniques?.length);
    }
  });

  it("matches the same hunts to an actor as the Context page", () => {
    const graph = buildContextGraph({ ...input, hunts: HUNTS });
    const ix = indexGraph(graph);
    for (const id of ["actor:G0016", "actor:G0082", "actor:G0088"]) {
      const here = trace(graph, ix, { ...NO_PICKS, adversary: id }).hunts.map((h) => h.hunt.id);
      const there = matchHuntsForActor(id, HUNTS, MENTIONS, index).map((m) => m.hunt.id);
      expect(here.sort(), id).toEqual(there.sort());
    }
  });

  it("covers every current tactic", () => {
    expect([...KILL_CHAIN_TACTICS]).toEqual(MATRIX.tactics.map((t) => t.name));
  });
});

describe("enrich-phase2a.cjs", () => {
  const { assertNotTruncated, buildActorGraph } = createRequire(import.meta.url)("../enrich-phase2a.cjs");
  const ref = (id: string) => [{ source_name: "mitre-attack", external_id: id, url: `https://x.test/${id}` }];
  const obj = (type: string, id: string, over = {}) => ({ id, type, name: id, external_references: ref(id), ...over });
  const rel = (source_ref: string, relationship_type: string, target_ref: string, over = {}) => ({
    id: `${source_ref}-${target_ref}`, type: "relationship", source_ref, relationship_type, target_ref, ...over,
  });
  const STIX = {
    objects: [
      obj("intrusion-set", "G2"),
      obj("intrusion-set", "G1"),
      obj("intrusion-set", "G3"), // only a campaign points to it
      obj("intrusion-set", "G4"), // nothing does
      obj("intrusion-set", "G5", { revoked: true }),
      obj("campaign", "C1"),
      obj("attack-pattern", "T2"),
      obj("attack-pattern", "T1"),
      obj("attack-pattern", "T3", { x_mitre_deprecated: true }),
      rel("G1", "uses", "T2"),
      rel("G1", "uses", "T1"),
      rel("G1", "uses", "T3"),
      rel("G2", "uses", "T1"),
      rel("G2", "uses", "T2", { revoked: true }),
      rel("G5", "uses", "T1"),
      rel("C1", "uses", "T1"),
      rel("C1", "attributed-to", "G3"),
    ],
  };

  it("keeps live actors and campaigns, with their live techniques", () => {
    const g = buildActorGraph(STIX);
    expect(g.nodes.map((n: { id: string }) => n.id)).toEqual(["actor:G1", "actor:G2", "actor:G3", "campaign:C1"]);
    expect(g.nodes.map((n: { mitre_techniques: string[] }) => n.mitre_techniques)).toEqual([["T1", "T2"], ["T1"], [], ["T1"]]);
    expect(g.edges).toEqual([{ source: "campaign:C1", target: "actor:G3", type: "ATTRIBUTED_TO" }]);
  });

  it("gives the same file for the same data, in any order", () => {
    const shuffled = { objects: [...STIX.objects].reverse() };
    expect(JSON.stringify(buildActorGraph(shuffled))).toBe(JSON.stringify(buildActorGraph(STIX)));
  });

  it("won't replace a full file with a broken download", () => {
    const full = { nodes: Array.from({ length: 10 }, () => ({ type: "threat_actor" })).concat([{ type: "campaign" }]) };
    expect(() => assertNotTruncated(buildActorGraph(STIX), full)).toThrow(/Not writing/);
    expect(() => assertNotTruncated(buildActorGraph({ objects: [] }), null)).toThrow(/Not writing/);
    expect(() => assertNotTruncated(buildActorGraph(STIX), buildActorGraph(STIX))).not.toThrow();
  });
});
