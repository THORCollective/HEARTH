import type { Hunt } from "../types/Hunt";
import type { MitreMatrix } from "../types/Mitre";
import {
  buildActorIndex,
  buildTechniqueTactics,
  computeCoverage,
  matchHuntsForActor,
  type ActorMentionsData,
  type ContextGraphData,
} from "./actor-matching";
import { buildTechniqueIndex, canRunHunt, huntDataSources, type DatasourceMapping } from "./datasources";

/**
 * Numbers the pages quote in their own text. A page writes {{ hunts }} and
 * vite.config.ts puts the number in when the site builds, so nobody has to
 * remember to update it. An unknown name fails the build.
 */

export interface PageFactsInput {
  hunts: Hunt[];
  matrix: MitreMatrix;
  actorGraph: ContextGraphData;
  mentions: ActorMentionsData;
  sources: DatasourceMapping;
}

/** The actor and logs in the home page's MCP example. */
const EXAMPLE_ACTOR = "actor:G1017"; // Volt Typhoon
const EXAMPLE_LOGS = new Set(["network", "appliance"] as const);

export function pageFacts(input: PageFactsInput, now = new Date()) {
  const { hunts, matrix, actorGraph, mentions, sources } = input;
  // The same steps as hunts_for_actor in mcp/src/server.ts.
  const actors = buildActorIndex(actorGraph, buildTechniqueTactics(matrix));
  const index = buildTechniqueIndex(sources);
  const matches = matchHuntsForActor(
    EXAMPLE_ACTOR,
    hunts.filter((h) => h.status !== "retired"),
    mentions,
    actors,
  );
  const coverage = computeCoverage(EXAMPLE_ACTOR, matches, actors);
  const canRun = matches.filter((m) => canRunHunt(m.hunt, EXAMPLE_LOGS, index));
  const full = canRun.filter((m) =>
    huntDataSources(m.hunt, index).categories.every((c) => (EXAMPLE_LOGS as Set<string>).has(c)),
  );

  return {
    year: now.getUTCFullYear(),
    hunts: hunts.length,
    attackTactics: matrix.tactics.length,
    attackTechniques: matrix.techniques.length,
    exampleFull: full.length,
    examplePartial: canRun.length - full.length,
    exampleCovered: coverage.techniquesCovered,
    exampleTechniques: coverage.actorTechniqueCount,
  };
}

const FACT_RE = /\{\{\s*(\w+)\s*\}\}/g;

export const hasFacts = (html: string) => html.search(FACT_RE) !== -1;

export function fillFacts(html: string, facts: Record<string, number>, page: string): string {
  return html.replace(FACT_RE, (_, name: string) => {
    if (!(name in facts)) throw new Error(`${page} asks for {{ ${name} }}, which page-facts.ts doesn't have`);
    return String(facts[name]);
  });
}
