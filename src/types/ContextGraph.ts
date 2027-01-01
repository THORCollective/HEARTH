import type { HuntCategory } from "./Hunt";

/** public/context-graph-data.json: threat actors and campaigns from MITRE ATT&CK. */
export interface ActorGraphNode {
  id: string;
  type: string;
  label?: string;
  aliases?: string[];
  description?: string;
  first_seen?: string | null;
  last_seen?: string | null;
  mitre_techniques?: string[];
  external_references?: { source: string; url: string }[];
}

export interface ActorGraph {
  nodes: ActorGraphNode[];
  edges: { source: string; target: string; type: string }[];
}

interface NodeBase {
  /** Unique across every type: "H001", "T1059.001", "tactic:Execution", "actor:G0016". */
  id: string;
  label: string;
}

export interface HuntNode extends NodeBase {
  type: "hunt";
  category: HuntCategory;
  title: string;
  tactics: string[];
  techniques: string[];
  sources: string[];
  tags: string[];
  submitter: string;
  created: string | null;
  path: string;
}

export interface TechniqueNode extends NodeBase {
  type: "technique";
  name: string;
  tactics: string[];
  hunts: number;
  /** Threat actors and campaigns known to use it. */
  actors: number;
  campaigns: number;
  /** 0 to 1, against the technique most used by actors and campaigns. */
  prevalence: number;
}

export interface TacticNode extends NodeBase {
  type: "tactic";
  techniques: number;
}

export interface SourceNode extends NodeBase {
  type: "source";
  hunts: number;
}

export interface ContributorNode extends NodeBase {
  type: "contributor";
  hunts: number;
}

/** `techniques` holds the ones a hunt covers; `profile` counts all that ATT&CK lists. */
export interface ActorNode extends NodeBase {
  type: "actor";
  aliases: string[];
  description: string;
  techniques: string[];
  profile: number;
  /** Hunts whose text names this actor or one of its aliases. */
  named: string[];
  references: { source: string; url: string }[];
}

export interface CampaignNode extends NodeBase {
  type: "campaign";
  description: string;
  techniques: string[];
  profile: number;
  first_seen: string | null;
  last_seen: string | null;
}

export type GraphNode =
  | HuntNode
  | TechniqueNode
  | TacticNode
  | SourceNode
  | ContributorNode
  | ActorNode
  | CampaignNode;

export type NodeType = GraphNode["type"];

export type LinkType =
  /** hunt to technique */
  | "TARGETS"
  /** technique to tactic, or a hunt with no technique to its tactic */
  | "BELONGS_TO"
  /** hunt to data source */
  | "REQUIRES"
  /** actor or campaign to technique */
  | "EMPLOYS"
  /** campaign to actor */
  | "ATTRIBUTED_TO"
  /** hunt to contributor */
  | "AUTHORED_BY";

export type GraphLink = [source: string, target: string, type: LinkType];

/** /context-graph.json, written when the site is built. */
export interface ContextGraph {
  stats: {
    nodes: number;
    links: number;
    hunts: number;
    techniques: number;
    actors: number;
    campaigns: number;
    /** Technique most used by actors and campaigns, among those with a hunt. */
    hottest: string | null;
  };
  nodes: GraphNode[];
  links: GraphLink[];
  /** Hunts that name no technique in the current ATT&CK matrix. */
  withoutTechnique: string[];
}
