import type {
  ActorGraph,
  ActorNode,
  CampaignNode,
  ContextGraph,
  GraphLink,
  GraphNode,
  HuntNode,
  NodeType,
  SourceNode,
  TechniqueNode,
} from "../types/ContextGraph";
import type { Hunt } from "../types/Hunt";
import type { MitreMatrix } from "../types/Mitre";
import { cleanTitle } from "./library";
import { canonicalTactics, contributorName } from "./site-stats";

/**
 * Data behind the Context Graph (context-graph.html). DOM/Vite-free;
 * vite.config.ts serves the result as /context-graph.json and
 * src/context-graph.ts draws it.
 *
 * The hunts come from hunts-data.json each time the site is built. They used to
 * sit in a saved copy that a script refreshed by hand, and the page stayed at
 * 121 hunts while the library grew to 784.
 */

export interface ContextGraphInput {
  hunts: readonly Hunt[];
  matrix: MitreMatrix;
  /** public/context-graph-data.json */
  actorGraph: ActorGraph;
  /** `mentions` in public/actor-mentions.json: actor id to the hunts that name it. */
  mentions?: Readonly<Record<string, readonly string[]>>;
  /** The categories in public/datasource-mapping.json. */
  sources: readonly { id: string; name: string }[];
  /** Newer campaigns count for more in the prevalence score. */
  now?: Date;
}

const TECHNIQUE_TAG = /^T\d{4}/;
const MONTH_MS = 1000 * 60 * 60 * 24 * 30;

/** ATT&CK prose without its Markdown links and citation marks. */
export function plainText(s: string | undefined): string {
  return (s ?? "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s*\(Citation:[^)]*\)/g, "")
    .trim();
}

/** Extra weight for a technique seen in a recent campaign: 5 within six months, down to 0. */
function recencyBonus(lastSeen: string | null | undefined, now: Date): number {
  if (!lastSeen) return 0;
  const months = (now.getTime() - new Date(lastSeen).getTime()) / MONTH_MS;
  if (months < 6) return 5;
  if (months < 12) return 3;
  if (months < 24) return 2;
  return months < 48 ? 1 : 0;
}

export function buildContextGraph(input: ContextGraphInput): ContextGraph {
  const { hunts, matrix, actorGraph, sources, mentions = {}, now = new Date() } = input;
  const huntIds = new Set(hunts.map((h) => h.id));
  const tacticNames = matrix.tactics.map((t) => t.name);
  const nameOfTactic = new Map(matrix.tactics.map((t) => [t.shortname, t.name]));
  const inMatrix = new Map(matrix.techniques.map((t) => [t.id, t]));

  const huntNodes: HuntNode[] = [];
  const links: GraphLink[] = [];
  const withoutTechnique: string[] = [];
  const huntsPerTechnique = new Map<string, number>();
  const huntsPerSource = new Map<string, number>();
  const people = new Map<string, { label: string; hunts: number }>();
  const activeTactics = new Set<string>();
  const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);

  for (const h of hunts) {
    const techniques = [...new Set(h.techniques ?? [])].filter((id) => inMatrix.has(id));
    const tactics = canonicalTactics(h.tactic, tacticNames);
    const huntSources = [...new Set(h.data_source_categories ?? [])];
    huntNodes.push({
      id: h.id,
      type: "hunt",
      label: h.id,
      category: h.category,
      title: cleanTitle(h.title),
      tactics,
      techniques,
      sources: huntSources,
      tags: h.tags.filter((t) => !TECHNIQUE_TAG.test(t)),
      submitter: h.submitter?.name ?? "",
      created: h.created ?? null,
      path: h.file_path,
    });
    for (const id of techniques) {
      bump(huntsPerTechnique, id);
      links.push([h.id, id, "TARGETS"]);
    }
    if (techniques.length === 0) {
      withoutTechnique.push(h.id);
      for (const name of tactics) {
        activeTactics.add(name);
        links.push([h.id, `tactic:${name}`, "BELONGS_TO"]);
      }
    }
    for (const id of huntSources) {
      bump(huntsPerSource, id);
      links.push([h.id, `source:${id}`, "REQUIRES"]);
    }
    // Same rule as the contributor count on the home page.
    const person = contributorName(h.submitter?.name);
    if (person) {
      const key = person.toLowerCase();
      const entry = people.get(key) ?? { label: person, hunts: 0 };
      entry.hunts += 1;
      people.set(key, entry);
      links.push([h.id, `contributor:${key}`, "AUTHORED_BY"]);
    }
  }

  const covered = (ids: string[] | undefined) =>
    [...new Set(ids ?? [])].filter((id) => huntsPerTechnique.has(id));
  const actors: ActorNode[] = [];
  const campaigns: CampaignNode[] = [];
  const actorsPer = new Map<string, number>();
  const campaignsPer = new Map<string, number>();
  const bonus = new Map<string, number>();
  for (const n of actorGraph.nodes) {
    const shared = {
      id: n.id,
      label: n.label ?? n.id,
      description: plainText(n.description),
      techniques: covered(n.mitre_techniques),
      profile: new Set(n.mitre_techniques ?? []).size,
    };
    if (n.type === "threat_actor") {
      actors.push({
        ...shared,
        type: "actor",
        aliases: n.aliases ?? [],
        named: (mentions[n.id] ?? []).filter((id) => huntIds.has(id)),
        references: n.external_references ?? [],
      });
      for (const id of shared.techniques) bump(actorsPer, id);
    } else if (n.type === "campaign") {
      campaigns.push({
        ...shared,
        type: "campaign",
        first_seen: n.first_seen ?? null,
        last_seen: n.last_seen ?? null,
      });
      for (const id of shared.techniques) {
        bump(campaignsPer, id);
        bonus.set(id, Math.max(bonus.get(id) ?? 0, recencyBonus(n.last_seen, now)));
      }
    } else {
      continue;
    }
    for (const id of shared.techniques) links.push([n.id, id, "EMPLOYS"]);
  }
  const known = new Set([...actors, ...campaigns].map((n) => n.id));
  for (const e of actorGraph.edges) {
    if (e.type === "ATTRIBUTED_TO" && known.has(e.source) && known.has(e.target)) {
      links.push([e.source, e.target, "ATTRIBUTED_TO"]);
    }
  }

  const weight = (id: string) =>
    (actorsPer.get(id) ?? 0) + 2 * (campaignsPer.get(id) ?? 0) + (bonus.get(id) ?? 0);
  const heaviest = Math.max(1, ...[...huntsPerTechnique.keys()].map(weight));
  const techniquesPerTactic = new Map<string, number>();
  const techniques: TechniqueNode[] = [...huntsPerTechnique].map(([id, count]) => {
    const t = inMatrix.get(id)!;
    const tactics = t.tactic_shortnames
      .map((s) => nameOfTactic.get(s))
      .filter((n): n is string => Boolean(n));
    for (const name of tactics) {
      activeTactics.add(name);
      bump(techniquesPerTactic, name);
      links.push([id, `tactic:${name}`, "BELONGS_TO"]);
    }
    return {
      id,
      type: "technique",
      label: id,
      name: t.name,
      tactics,
      hunts: count,
      actors: actorsPer.get(id) ?? 0,
      campaigns: campaignsPer.get(id) ?? 0,
      prevalence: Math.round((weight(id) / heaviest) * 1000) / 1000,
    };
  });
  const hottest = techniques.reduce<TechniqueNode | null>(
    (best, t) => (t.prevalence > (best?.prevalence ?? 0) ? t : best),
    null,
  );

  const nodes: GraphNode[] = [
    ...tacticNames
      .filter((name) => activeTactics.has(name))
      .map((name): GraphNode => ({
        id: `tactic:${name}`,
        type: "tactic",
        label: name,
        techniques: techniquesPerTactic.get(name) ?? 0,
      })),
    ...techniques,
    ...huntNodes,
    ...[...huntsPerSource].map(([id, count]): GraphNode => ({
      id: `source:${id}`,
      type: "source",
      label: sources.find((s) => s.id === id)?.name ?? id,
      hunts: count,
    })),
    ...actors,
    ...campaigns,
    ...[...people].map(([key, p]): GraphNode => ({
      id: `contributor:${key}`,
      type: "contributor",
      label: p.label,
      hunts: p.hunts,
    })),
  ];

  return {
    stats: {
      nodes: nodes.length,
      links: links.length,
      hunts: huntNodes.length,
      techniques: techniques.length,
      actors: actors.length,
      campaigns: campaigns.length,
      hottest: hottest?.id ?? null,
    },
    nodes,
    links,
    withoutTechnique,
  };
}

/* ── What the page asks of the graph ──────────────────────────────────── */

export interface GraphIndex {
  byId: Map<string, GraphNode>;
  /** Every node each node is linked to, either way round. */
  neighbours: Map<string, Set<string>>;
}

/** Well under today's counts, and far above what a broken or cut-off file gives. */
const LEAST = { hunts: 500, techniques: 200, actors: 100, campaigns: 30 } as const;

/** Stop the build on a graph with most of its data missing, so the last good site stays up. */
export function assertWhole(graph: ContextGraph): ContextGraph {
  for (const [what, least] of Object.entries(LEAST) as [keyof typeof LEAST, number][]) {
    if (graph.stats[what] < least) {
      throw new Error(`The Context Graph has ${graph.stats[what]} ${what}, and expects at least ${least}. Check the files in public/.`);
    }
  }
  return graph;
}

export function indexGraph(graph: ContextGraph): GraphIndex {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const neighbours = new Map<string, Set<string>>(graph.nodes.map((n) => [n.id, new Set()]));
  for (const [a, b] of graph.links) {
    neighbours.get(a)?.add(b);
    neighbours.get(b)?.add(a);
  }
  return { byId, neighbours };
}

/** A node's neighbours of one type. */
export function linkedTo<T extends NodeType>(
  index: GraphIndex,
  id: string,
  type: T,
): Extract<GraphNode, { type: T }>[] {
  return [...(index.neighbours.get(id) ?? [])]
    .map((n) => index.byId.get(n))
    .filter((n): n is Extract<GraphNode, { type: T }> => n?.type === type);
}

/* ── Picks: everything on the page narrows to what they have in common ── */

export interface Picks {
  /** Data source ids without their prefix. A hunt needs any one of them. */
  logs: string[];
  hunt: string | null;
  technique: string | null;
  /** An actor or campaign. */
  adversary: string | null;
  tactic: string | null;
  contributor: string | null;
}
export type Slot = Exclude<keyof Picks, "logs">;
export const SLOTS: readonly Slot[] = ["hunt", "technique", "adversary", "tactic", "contributor"];
export const NO_PICKS: Picks = {
  logs: [],
  hunt: null,
  technique: null,
  adversary: null,
  tactic: null,
  contributor: null,
};
export const hasPicks = (p: Picks) => p.logs.length > 0 || SLOTS.some((s) => p[s]);

/** Which pick a node is, when someone clicks it. */
export function slotOf(type: NodeType): Slot | "logs" {
  if (type === "source") return "logs";
  return type === "actor" || type === "campaign" ? "adversary" : type;
}

/** Picks with this node added, or taken off if it was already there. */
export function togglePick(picks: Picks, node: GraphNode): Picks {
  const slot = slotOf(node.type);
  if (slot === "logs") {
    const id = node.id.slice("source:".length);
    const logs = picks.logs.includes(id) ? picks.logs.filter((l) => l !== id) : [...picks.logs, id];
    return { ...picks, logs };
  }
  return { ...picks, [slot]: picks[slot] === node.id ? null : node.id };
}

export interface HuntHit {
  hunt: HuntNode;
  /** Its techniques that fit the picks. */
  techniques: string[];
  /** Actors known to use one of those. */
  reach: number;
  /** The hunt's own text names the picked actor. */
  named: boolean;
}
export interface Hit<T> {
  node: T;
  /** Hunts left standing that lead here; for one picked hunt, its techniques that do. */
  count: number;
}
export interface Trace {
  hunts: HuntHit[];
  sources: Hit<SourceNode>[];
  techniques: Hit<TechniqueNode>[];
  actors: Hit<ActorNode>[];
  campaigns: Hit<CampaignNode>[];
}

const byCount = <T extends GraphNode>(a: Hit<T>, b: Hit<T>) =>
  b.count - a.count || a.node.label.localeCompare(b.node.label);

/**
 * What fits the picks, best first.
 *
 * With an actor or campaign picked, hunts that name it lead. The rest are
 * ordered by how telling the shared techniques are: one that few adversaries
 * use says more than PowerShell, which nearly all of them do. With none picked,
 * hunts that reach the most actors lead.
 */
export function trace(graph: ContextGraph, index: GraphIndex, picks: Picks): Trace {
  const adversary = picks.adversary ? index.byId.get(picks.adversary) : undefined;
  const isAdversary = adversary?.type === "actor" || adversary?.type === "campaign";
  const uses = isAdversary ? new Set(adversary.techniques) : null;
  const names = new Set(adversary?.type === "actor" ? adversary.named : []);
  const tactic = picks.tactic?.slice("tactic:".length) ?? null;
  const contributor = picks.contributor;

  const fits = (id: string): boolean => {
    if (picks.technique && id !== picks.technique) return false;
    if (uses && !uses.has(id)) return false;
    if (!tactic) return true;
    const t = index.byId.get(id);
    return t?.type === "technique" && t.tactics.includes(tactic);
  };
  const reachOf = (ids: string[]) => {
    const seen = new Set<string>();
    for (const id of ids) for (const a of linkedTo(index, id, "actor")) seen.add(a.id);
    return seen.size;
  };
  const adversaries = Math.max(1, graph.stats.actors + graph.stats.campaigns);
  const telling = (ids: string[]) =>
    ids.reduce((sum, id) => {
      const t = index.byId.get(id);
      const users = t?.type === "technique" ? t.actors + t.campaigns : 0;
      return sum + Math.log((adversaries + 1) / (users + 1));
    }, 0);

  /** Hunts that fit everything but the logs, so each log source can show its own count. */
  const open: HuntHit[] = [];
  for (const hunt of graph.nodes) {
    if (hunt.type !== "hunt" || (picks.hunt && hunt.id !== picks.hunt)) continue;
    if (contributor && !index.neighbours.get(hunt.id)?.has(contributor)) continue;
    const techniques = hunt.techniques.filter(fits);
    const named = names.has(hunt.id);
    if (!techniques.length) {
      // No shared technique: it still fits if it names the actor, or if nothing
      // about techniques was asked. A hunt with none of its own goes by its tactic.
      const inTactic = !tactic || (hunt.techniques.length ? hunt.techniques.some(
        (id) => (index.byId.get(id) as TechniqueNode).tactics.includes(tactic)) : hunt.tactics.includes(tactic));
      if (picks.technique || (isAdversary && !named) || !inTactic) continue;
    }
    open.push({ hunt, techniques, reach: reachOf(techniques), named });
  }
  const hits = open.filter((h) => !picks.logs.length || h.hunt.sources.some((s) => picks.logs.includes(s)));
  const weight = new Map(hits.map((h) => [h, isAdversary ? telling(h.techniques) : h.reach]));
  hits.sort(
    (a, b) =>
      Number(b.named) - Number(a.named) ||
      weight.get(b)! - weight.get(a)! ||
      b.hunt.id.localeCompare(a.hunt.id),
  );

  const perTechnique = new Map<string, number>();
  for (const h of hits) {
    for (const id of h.techniques) perTechnique.set(id, (perTechnique.get(id) ?? 0) + 1);
  }
  const techniques = [...perTechnique]
    .map(([id, count]) => ({ node: index.byId.get(id) as TechniqueNode, count }))
    .sort((a, b) => b.count - a.count || b.node.prevalence - a.node.prevalence);

  // One picked hunt: how many of its techniques each adversary uses. Otherwise
  // how many of the hunts lead to them.
  const reached = <T extends ActorNode | CampaignNode>(node: T): Hit<T> => {
    const own = new Set(node.techniques);
    const named = new Set(node.type === "actor" ? node.named : []);
    const count = picks.hunt
      ? (hits[0]?.techniques.filter((id) => own.has(id)).length ?? 0) || Number(named.has(picks.hunt) && hits.length)
      : hits.filter((h) => named.has(h.hunt.id) || h.techniques.some((id) => own.has(id))).length;
    return { node, count };
  };
  const keep = (n: ActorNode | CampaignNode) =>
    !isAdversary || n.id === adversary.id || Boolean(index.neighbours.get(adversary.id)?.has(n.id));
  const actors: Hit<ActorNode>[] = [];
  const campaigns: Hit<CampaignNode>[] = [];
  for (const n of graph.nodes) {
    if (n.type === "actor" && keep(n)) actors.push(reached(n));
    if (n.type === "campaign" && keep(n)) campaigns.push(reached(n));
  }

  return {
    hunts: hits,
    sources: graph.nodes
      .filter((n): n is SourceNode => n.type === "source")
      .map((node) => {
        const id = node.id.slice("source:".length);
        return { node, count: open.filter((h) => h.hunt.sources.includes(id)).length };
      })
      .sort(byCount),
    techniques,
    actors: actors.filter((h) => h.count > 0 || h.node.id === adversary?.id).sort(byCount),
    campaigns: campaigns
      .filter((h) => h.count > 0 || h.node.id === adversary?.id)
      .sort((a, b) => (b.node.last_seen ?? "").localeCompare(a.node.last_seen ?? "") || byCount(a, b)),
  };
}

const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;
const either = (names: string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;

/** The answer in one sentence. */
export function describe(index: GraphIndex, picks: Picks, found: Trace): string {
  const label = (id: string | null) => (id ? (index.byId.get(id)?.label ?? id) : "");
  const n = found.hunts.length;
  const logs = either(picks.logs.map((l) => label(`source:${l}`)));
  if (!hasPicks(picks)) {
    return `${many(n, "hunt")} look for ${many(found.techniques.length, "technique")}, used by ${many(found.actors.length, "actor")} and ${many(found.campaigns.length, "campaign")}.`;
  }
  if (picks.hunt && n === 1 && !picks.adversary) {
    const t = found.techniques.length;
    if (!t) return `${picks.hunt} names no ATT&CK technique${picks.tactic || picks.technique ? " that fits" : ", so nothing links it to an actor"}.`;
    return `${picks.hunt} looks for ${many(t, "technique")} that ${many(found.actors.length, "actor")} and ${many(found.campaigns.length, "campaign")} are known to use.`;
  }
  const one = n === 1;
  const look = one ? "looks for" : "look for";
  const who = label(picks.adversary);
  const inCampaign = picks.adversary?.startsWith("campaign:");
  const clauses = [
    logs && `can use ${logs}`,
    picks.technique && !who && `${look} ${label(picks.technique)}`,
    picks.tactic && `${one ? "covers" : "cover"} ${label(picks.tactic)}`,
    picks.contributor && `${one ? "was" : "were"} submitted by ${label(picks.contributor)}`,
    who && picks.technique && `${look} ${label(picks.technique)}, ${inCampaign ? `seen in ${who}` : `which ${who} uses`}`,
    who && !picks.technique && `${look} something ${inCampaign ? `seen in ${who}` : `${who} does`}`,
  ].filter((c): c is string => Boolean(c));
  const subject = picks.hunt ? picks.hunt : `${many(n, "hunt")}`;
  if (n === 0) {
    return picks.hunt
      ? `${picks.hunt} doesn\u2019t fit the rest of what you picked.`
      : "No hunt fits all of that yet.";
  }
  const list = clauses.length < 2 ? clauses.join("") : `${clauses.slice(0, -1).join(", ")} and ${clauses[clauses.length - 1]}`;
  return `${subject} ${list || "fits"}.`;
}

/* Picks in the address, so a view can be shared or reloaded. */

export function picksToQuery(picks: Picks): URLSearchParams {
  const q = new URLSearchParams();
  const bare = (id: string) => id.slice(id.indexOf(":") + 1);
  if (picks.logs.length) q.set("logs", picks.logs.join(","));
  if (picks.hunt) q.set("hunt", picks.hunt);
  if (picks.technique) q.set("technique", picks.technique);
  if (picks.adversary) q.set(picks.adversary.startsWith("actor:") ? "actor" : "campaign", bare(picks.adversary));
  if (picks.tactic) q.set("tactic", bare(picks.tactic));
  if (picks.contributor) q.set("by", bare(picks.contributor));
  return q;
}

/** Anything the graph doesn't hold is dropped. */
export function picksFromQuery(index: GraphIndex, q: URLSearchParams): Picks {
  const find = (type: NodeType, id: string | null | undefined) =>
    id && index.byId.get(id)?.type === type ? id : null;
  const given = (key: string, prefix = "") => (q.get(key) ? `${prefix}${q.get(key)}` : null);
  return {
    logs: [...new Set((q.get("logs") ?? "").split(","))].filter((l) => find("source", `source:${l}`)),
    hunt: find("hunt", given("hunt")?.toUpperCase()),
    technique: find("technique", given("technique")?.toUpperCase()),
    adversary:
      find("actor", given("actor", "actor:")) ?? find("campaign", given("campaign", "campaign:")),
    tactic: find("tactic", given("tactic", "tactic:")),
    contributor: find("contributor", given("by", "contributor:")?.toLowerCase()),
  };
}

/** The switches above the graph, and the node type each one shows. */
export type Layer = "source" | "actor" | "campaign" | "contributor";

/** Ids to draw for a tactic ("" for all of them) with these layers on. */
export function visibleIds(
  graph: ContextGraph,
  index: GraphIndex,
  tactic: string,
  layers: Readonly<Record<Layer, boolean>>,
): Set<string> {
  const isOn = (type: NodeType) => !(type in layers) || layers[type as Layer];
  if (!tactic) return new Set(graph.nodes.filter((n) => isOn(n.type)).map((n) => n.id));

  const root = `tactic:${tactic}`;
  const techniques = linkedTo(index, root, "technique");
  const hunts = new Set(linkedTo(index, root, "hunt").map((h) => h.id));
  for (const t of techniques) for (const h of linkedTo(index, t.id, "hunt")) hunts.add(h.id);
  const shown = new Set([root, ...techniques.map((t) => t.id), ...hunts]);
  for (const t of techniques) {
    for (const type of ["actor", "campaign"] as const) {
      if (layers[type]) for (const n of linkedTo(index, t.id, type)) shown.add(n.id);
    }
  }
  for (const h of hunts) {
    for (const type of ["source", "contributor"] as const) {
      if (layers[type]) for (const n of linkedTo(index, h, type)) shown.add(n.id);
    }
  }
  return shown;
}

/** Nodes matching what someone typed: ids first, then names, then hunt titles. */
export function findNodes(graph: ContextGraph, query: string, limit: number): GraphNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const rank = (n: GraphNode): number => {
    const label = n.label.toLowerCase();
    if (label === q) return 0;
    const names =
      n.type === "technique" ? [n.name] : n.type === "actor" ? n.aliases : [];
    const all = [label, ...names.map((s) => s.toLowerCase())];
    if (all.includes(q)) return 1;
    if (all.some((s) => s.startsWith(q))) return 2;
    if (all.some((s) => s.includes(q))) return 3;
    return n.type === "hunt" && n.title.toLowerCase().includes(q) ? 4 : Infinity;
  };
  return graph.nodes
    .map((n, i) => ({ n, i, r: rank(n) }))
    .filter((x) => x.r < Infinity)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.n);
}

/* ── Layout ───────────────────────────────────────────────────────────── */

export interface Point {
  x: number;
  y: number;
}

/** How far a shape of this width and height stretches sideways from a circle. */
const stretchFor = (aspect: number) => Math.sqrt(Math.min(2, Math.max(0.5, aspect)));

/**
 * Where each tactic sits: round an ellipse in ATT&CK order, clockwise from the
 * top, so the attack reads like a clock face and the ring suits a wide screen
 * and a tall phone alike.
 */
export function tacticRing(names: readonly string[], radius: number, aspect: number): Map<string, Point> {
  const stretch = stretchFor(aspect);
  return new Map(
    names.map((name, i) => {
      const a = (i / names.length) * 2 * Math.PI - Math.PI / 2;
      return [name, { x: Math.cos(a) * radius * stretch, y: (Math.sin(a) * radius) / stretch }];
    }),
  );
}

/**
 * Where the data sources sit: a column beside the ring on a wide screen, two
 * columns under it on a tall one. Every source reaches hunts in every tactic,
 * so left to the layout they pile up in the middle.
 */
export function sourceSpots(ids: readonly string[], radius: number, aspect: number): Map<string, Point> {
  const stretch = stretchFor(aspect);
  return new Map(
    ids.map((id, i) => [
      id,
      aspect >= 1
        ? { x: radius * stretch + 400, y: (i - (ids.length - 1) / 2) * 100 }
        : { x: (i % 2 ? 1 : -1) * radius * 0.5, y: radius / stretch + 330 + Math.floor(i / 2) * 100 },
    ]),
  );
}
