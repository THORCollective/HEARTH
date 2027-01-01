import { describe, expect, it } from "vitest";
import type { ActorGraph } from "../types/ContextGraph";
import type { Hunt } from "../types/Hunt";
import type { MitreMatrix } from "../types/Mitre";
import {
  assertWhole,
  buildContextGraph,
  describe as say,
  findNodes,
  indexGraph,
  linkedTo,
  NO_PICKS,
  picksFromQuery,
  picksToQuery,
  plainText,
  sourceSpots,
  tacticRing,
  togglePick,
  trace,
  visibleIds,
  type Picks,
} from "./context-graph";

const hunt = (id: string, over: Partial<Hunt> = {}): Hunt => ({
  id,
  category: "Flames",
  title: `Title of ${id}`,
  tactic: "Execution",
  notes: "",
  tags: [],
  techniques: ["T1059"],
  data_source_categories: ["endpoint"],
  submitter: { name: "Ada", link: "" },
  why: "",
  references: "",
  file_path: `Flames/${id}.md`,
  ...over,
});

const technique = (id: string, name: string, ...tactic_shortnames: string[]) => ({
  id,
  name,
  parent: null,
  tactic_shortnames,
  description: "",
  url: "",
  is_subtechnique: false,
});
const MATRIX: MitreMatrix = {
  tactics: [
    { id: "TA1", shortname: "execution", name: "Execution" },
    { id: "TA2", shortname: "persistence", name: "Persistence" },
    { id: "TA3", shortname: "impact", name: "Impact" },
  ],
  techniques: [
    technique("T1059", "Interpreter", "execution"),
    technique("T1053", "Scheduled Task", "execution", "persistence"),
    technique("T1486", "Encryption", "impact"),
  ],
};
const ACTORS: ActorGraph = {
  nodes: [
    { id: "actor:G1", type: "threat_actor", label: "Bear", aliases: ["Cozy"], mitre_techniques: ["T1059", "T1486"] },
    { id: "actor:G2", type: "threat_actor", label: "Quiet", mitre_techniques: ["T1486"] },
    { id: "campaign:C1", type: "campaign", label: "Op", mitre_techniques: ["T1053"], last_seen: "2026-11-01T00:00:00Z" },
  ],
  edges: [
    { source: "campaign:C1", target: "actor:G1", type: "ATTRIBUTED_TO" },
    { source: "campaign:C1", target: "actor:gone", type: "ATTRIBUTED_TO" },
  ],
};
const HUNTS = [
  hunt("H001", { techniques: ["T1059", "T1059", "T9999"], tags: ["T1059", "powershell"] }),
  hunt("H002", { techniques: ["T1053"], submitter: { name: "ada", link: "" } }),
  hunt("H003", { techniques: [], tactic: "Impact" }),
  hunt("H004", { techniques: undefined, tactic: "Multiple", submitter: { name: "HEARTH Bot", link: "" } }),
];
const build = (hunts = HUNTS) =>
  buildContextGraph({
    hunts,
    matrix: MATRIX,
    actorGraph: ACTORS,
    mentions: { "actor:G1": ["H004", "H999"] },
    sources: [{ id: "endpoint", name: "Endpoint Logs" }],
    now: new Date("2027-01-01T00:00:00Z"),
  });
const graph = build();
const index = indexGraph(graph);
const node = <T extends string>(id: string, type: T) => {
  const n = index.byId.get(id);
  if (n?.type !== type) throw new Error(`${id} is not a ${type}`);
  return n as Extract<NonNullable<typeof n>, { type: T }>;
};

describe("buildContextGraph", () => {
  it("counts what it draws", () => {
    expect(graph.stats).toEqual({
      nodes: graph.nodes.length,
      links: graph.links.length,
      hunts: 4,
      techniques: 2,
      actors: 2,
      campaigns: 1,
      hottest: "T1053",
    });
  });

  it("links only nodes that exist, each pair once", () => {
    const seen = new Set<string>();
    for (const [a, b, type] of graph.links) {
      expect(index.byId.has(a), a).toBe(true);
      expect(index.byId.has(b), b).toBe(true);
      const key = `${a} ${b} ${type}`;
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
    }
    expect(index.byId.size).toBe(graph.nodes.length);
  });

  it("names hunts with no technique and puts them on their tactic", () => {
    expect(graph.withoutTechnique).toEqual(["H003", "H004"]);
    expect(linkedTo(index, "tactic:Impact", "hunt").map((h) => h.id)).toEqual(["H003"]);
    expect(linkedTo(index, "H004", "tactic")).toEqual([]);
  });

  it("drops techniques outside the matrix and technique IDs among the tags", () => {
    expect(node("H001", "hunt")).toMatchObject({ techniques: ["T1059"], tags: ["powershell"] });
  });

  it("keeps an actor no hunt covers, with its full profile", () => {
    expect(node("actor:G2", "actor")).toMatchObject({ techniques: [], profile: 1 });
    expect(node("actor:G1", "actor")).toMatchObject({ techniques: ["T1059"], profile: 2, named: ["H004"] });
  });

  it("scores techniques by actors, campaigns and how recent the campaigns are", () => {
    // One actor is 1. One campaign is 2, plus 5 for being under six months old.
    expect(node("T1053", "technique").prevalence).toBe(1);
    expect(node("T1059", "technique").prevalence).toBeCloseTo(1 / 7, 3);
  });

  it("credits people the way the home page does", () => {
    const people = graph.nodes.filter((n) => n.type === "contributor");
    expect(people).toEqual([{ id: "contributor:ada", type: "contributor", label: "Ada", hunts: 3 }]);
  });

  it("works with no hunts", () => {
    expect(build([]).stats).toMatchObject({ hunts: 0, techniques: 0, actors: 2, hottest: null });
  });
});

describe("plainText", () => {
  it("drops links and citations", () => {
    expect(plainText("[WIRTE](https://x.test/G1) is a group.(Citation: A 2019)")).toBe("WIRTE is a group.");
  });
});

describe("assertWhole", () => {
  it("stops a build that lost its data", () => {
    const whole = { ...graph, stats: { ...graph.stats, hunts: 784, techniques: 373, actors: 177, campaigns: 58 } };
    expect(assertWhole(whole)).toBe(whole);
    expect(() => assertWhole({ ...whole, stats: { ...whole.stats, hunts: 0 } })).toThrow(/0 hunts/);
    expect(() => assertWhole({ ...whole, stats: { ...whole.stats, actors: 0 } })).toThrow(/0 actors/);
  });
});

describe("trace", () => {
  const find = (over: Partial<Picks>, g = graph, i = index) => trace(g, i, { ...NO_PICKS, ...over });
  const ids = (hits: { node: { id: string } }[]) => hits.map((h) => h.node.id);
  const hunts = (t: ReturnType<typeof trace>) => t.hunts.map((h) => h.hunt.id);

  it("holds everything with nothing picked", () => {
    const t = find({});
    expect(hunts(t).sort()).toEqual(["H001", "H002", "H003", "H004"]);
    expect(t.techniques).toHaveLength(2);
    expect(t.sources).toEqual([{ node: node("source:endpoint", "source"), count: 4 }]);
  });

  it("narrows each list to what the picks have in common", () => {
    const t = find({ adversary: "actor:G1" });
    // H001 shares T1059. H004 names the actor in its text.
    expect(hunts(t)).toEqual(["H004", "H001"]);
    expect(t.hunts.map((h) => h.named)).toEqual([true, false]);
    expect(ids(t.techniques)).toEqual(["T1059"]);
    expect(ids(t.actors)).toEqual(["actor:G1"]);
    expect(hunts(find({ adversary: "actor:G1", technique: "T1059" }))).toEqual(["H001"]);
    expect(hunts(find({ adversary: "actor:G1", tactic: "tactic:Persistence" }))).toEqual([]);
  });

  it("keeps a picked campaign's own actor beside it", () => {
    const t = find({ adversary: "campaign:C1" });
    expect(hunts(t)).toEqual(["H002"]);
    expect(ids(t.campaigns)).toEqual(["campaign:C1"]);
  });

  it("shows a picked actor no hunt covers, at zero", () => {
    const t = find({ adversary: "actor:G2" });
    expect(t.hunts).toEqual([]);
    expect(t.actors).toEqual([{ node: node("actor:G2", "actor"), count: 0 }]);
  });

  it("counts one picked hunt's own techniques for each adversary", () => {
    const t = find({ hunt: "H001" });
    expect(ids(t.techniques)).toEqual(["T1059"]);
    expect(t.actors).toEqual([{ node: node("actor:G1", "actor"), count: 1 }]);
    expect(t.campaigns).toEqual([]);
  });

  it("finds hunts with no technique by their tactic", () => {
    expect(hunts(find({ tactic: "tactic:Impact" }))).toEqual(["H003"]);
    expect(hunts(find({ tactic: "tactic:Execution" })).sort()).toEqual(["H001", "H002"]);
  });

  it("takes any one of several logs, and still counts the others", () => {
    const g = buildContextGraph({
      hunts: [
        hunt("H001", { data_source_categories: ["endpoint", "cloud"] }),
        hunt("H002", { data_source_categories: ["cloud"] }),
        hunt("H003", { data_source_categories: ["email"] }),
      ],
      matrix: MATRIX,
      actorGraph: ACTORS,
      sources: [],
    });
    const i = indexGraph(g);
    const t = find({ logs: ["endpoint", "email"] }, g, i);
    expect(hunts(t).sort()).toEqual(["H001", "H003"]);
    expect(Object.fromEntries(t.sources.map((s) => [s.node.id, s.count]))).toEqual({
      "source:cloud": 2,
      "source:endpoint": 1,
      "source:email": 1,
    });
  });

  it("puts the technique fewer adversaries use first", () => {
    const actorGraph: ActorGraph = {
      nodes: [
        { id: "actor:G1", type: "threat_actor", label: "One", mitre_techniques: ["T1059", "T1486"] },
        { id: "actor:G2", type: "threat_actor", label: "Two", mitre_techniques: ["T1059"] },
        { id: "actor:G3", type: "threat_actor", label: "Three", mitre_techniques: ["T1059"] },
      ],
      edges: [],
    };
    const g = buildContextGraph({
      hunts: [hunt("H009", { techniques: ["T1059"] }), hunt("H001", { techniques: ["T1486"] })],
      matrix: MATRIX,
      actorGraph,
      sources: [],
    });
    expect(hunts(find({ adversary: "actor:G1" }, g, indexGraph(g)))).toEqual(["H001", "H009"]);
    // With no actor picked, the one that reaches most actors leads.
    expect(hunts(find({}, g, indexGraph(g)))).toEqual(["H009", "H001"]);
  });
});

describe("say", () => {
  const line = (over: Partial<Picks>) => {
    const picks = { ...NO_PICKS, ...over };
    return say(index, picks, trace(graph, index, picks));
  };
  it("gives the answer as a sentence", () => {
    expect(line({})).toBe("4 hunts look for 2 techniques, used by 1 actor and 1 campaign.");
    expect(line({ adversary: "actor:G1" })).toBe("2 hunts look for something Bear does.");
    expect(line({ adversary: "campaign:C1" })).toBe("1 hunt looks for something seen in Op.");
    expect(line({ adversary: "actor:G1", technique: "T1059" })).toBe("1 hunt looks for T1059, which Bear uses.");
    expect(line({ logs: ["endpoint"], technique: "T1053" })).toBe("1 hunt can use Endpoint Logs and looks for T1053.");
    expect(line({ hunt: "H001" })).toBe("H001 looks for 1 technique that 1 actor and 0 campaigns are known to use.");
    expect(line({ hunt: "H003" })).toBe("H003 names no ATT&CK technique, so nothing links it to an actor.");
    expect(line({ adversary: "actor:G2" })).toBe("No hunt fits all of that yet.");
    expect(line({ hunt: "H002", adversary: "actor:G1" })).toBe("H002 doesn\u2019t fit the rest of what you picked.");
  });
});

describe("picks", () => {
  it("go on and come off", () => {
    const on = togglePick(NO_PICKS, node("actor:G1", "actor"));
    expect(on.adversary).toBe("actor:G1");
    expect(togglePick(on, node("actor:G1", "actor"))).toEqual(NO_PICKS);
    expect(togglePick(on, node("campaign:C1", "campaign")).adversary).toBe("campaign:C1");
    const logs = togglePick(NO_PICKS, node("source:endpoint", "source"));
    expect(logs.logs).toEqual(["endpoint"]);
    expect(togglePick(logs, node("source:endpoint", "source")).logs).toEqual([]);
  });

  it("survive a trip through the address", () => {
    for (const adversary of ["actor:G1", "campaign:C1"]) {
      const picks: Picks = {
        logs: ["endpoint"],
        hunt: "H001",
        technique: "T1059",
        adversary,
        tactic: "tactic:Execution",
        contributor: "contributor:ada",
      };
      expect(picksFromQuery(index, picksToQuery(picks))).toEqual(picks);
    }
    expect(picksFromQuery(index, picksToQuery(NO_PICKS))).toEqual(NO_PICKS);
  });

  it("drop what the graph doesn't hold", () => {
    const q = new URLSearchParams("logs=endpoint,nope&hunt=H999&actor=../x&technique=t1059&tactic=Nope");
    expect(picksFromQuery(index, q)).toEqual({ ...NO_PICKS, logs: ["endpoint"], technique: "T1059" });
  });
});

describe("visibleIds", () => {
  const on = { source: true, actor: true, campaign: true, contributor: true };
  it("shows everything, less the layers that are off", () => {
    expect(visibleIds(graph, index, "", on).size).toBe(graph.nodes.length);
    const ids = visibleIds(graph, index, "", { ...on, actor: false });
    expect(ids.has("actor:G1")).toBe(false);
    expect(ids.has("campaign:C1")).toBe(true);
  });
  it("narrows to one tactic and what it touches", () => {
    const ids = visibleIds(graph, index, "Persistence", on);
    expect([...ids].sort()).toEqual(
      ["tactic:Persistence", "T1053", "H002", "source:endpoint", "campaign:C1", "contributor:ada"].sort(),
    );
    expect(visibleIds(graph, index, "Impact", on).has("H003")).toBe(true);
  });
});

describe("findNodes", () => {
  const ids = (q: string) => findNodes(graph, q, 5).map((n) => n.id);
  it("puts an exact id first, and knows names and aliases", () => {
    expect(ids("h001")[0]).toBe("H001");
    expect(ids("cozy")).toEqual(["actor:G1"]);
    expect(ids("scheduled")).toEqual(["T1053"]);
    expect(ids("title of h002")).toEqual(["H002"]);
    expect(ids("  ")).toEqual([]);
  });
});

describe("layout", () => {
  it("starts at the top and goes clockwise", () => {
    const ring = tacticRing(["a", "b", "c", "d"], 100, 1);
    expect(ring.get("a")!.y).toBeCloseTo(-100);
    expect(ring.get("b")!.x).toBeCloseTo(100);
    expect(ring.get("d")!.x).toBeCloseTo(-100);
  });
  it("keeps the sources clear of the ring, whatever the shape", () => {
    for (const aspect of [0.4, 0.7, 1, 1.8, 3]) {
      const ring = [...tacticRing(["a", "b", "c", "d"], 100, aspect).values()];
      for (const s of sourceSpots(["1", "2", "3"], 100, aspect).values()) {
        const right = Math.max(...ring.map((p) => p.x));
        const bottom = Math.max(...ring.map((p) => p.y));
        expect(s.x > right + 50 || s.y > bottom + 50).toBe(true);
      }
    }
  });
});
