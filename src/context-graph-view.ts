import {
  sourceSpots,
  tacticRing,
  visibleIds,
  type GraphIndex,
  type Layer,
  type Point,
} from "./lib/context-graph";
import type { ContextGraph, GraphNode, LinkType, NodeType } from "./types/ContextGraph";

/**
 * The Graph view of the Context page: everything at once, on a canvas.
 * src/context-graph.ts owns what is picked and hands it over as a set of ids.
 */

/* ── The parts of d3 used here ────────────────────────────────────────────
   d3 is loaded by context-graph.html, pinned and hash-checked, so there are no
   package types for it. */

interface Transform {
  k: number;
  x: number;
  y: number;
  invert(p: [number, number]): [number, number];
  translate(x: number, y: number): Transform;
  scale(k: number): Transform;
}
/** d3's chained setters, loosely: each call gives back something to chain on. */
interface Chain {
  (...args: unknown[]): Chain;
  [method: string]: Chain;
}
interface Simulation {
  nodes(nodes: Spot[]): Simulation;
  force(name: string, force: unknown): Simulation;
  alpha(a: number): Simulation;
  alphaDecay(a: number): Simulation;
  alphaTarget(a: number): Simulation;
  velocityDecay(a: number): Simulation;
  restart(): Simulation;
  stop(): Simulation;
  tick(n?: number): Simulation;
  on(event: string, fn: () => void): Simulation;
}
declare const d3: {
  select(el: Element): Chain;
  zoom(): Chain;
  drag(): Chain;
  zoomIdentity: Transform;
  forceSimulation(): Simulation;
  forceLink(links: Edge[]): Chain;
  forceManyBody(): Chain;
  forceCollide(): Chain;
  forceX(): Chain;
  forceY(): Chain;
};

/** A node as drawn: where it is, and how big. */
interface Spot extends Point {
  node: GraphNode;
  r: number;
  /** Where its tactic pulls it, if anything does. */
  home: Point | null;
  vx?: number;
  vy?: number;
  fx?: number | null;
  fy?: number | null;
}
interface Edge {
  source: Spot;
  target: Spot;
  type: LinkType;
}

/* ── State ────────────────────────────────────────────────────────────── */

const NARROW = window.matchMedia("(max-width: 680px)");
const STILL = window.matchMedia("(prefers-reduced-motion: reduce)");
const RING = 560;
const ZOOM: [number, number] = [0.08, 6];

let graph: ContextGraph;
let index: GraphIndex;
let wrap: HTMLElement;
let canvas: HTMLCanvasElement;
let ctx: CanvasRenderingContext2D;
let onPick: (node: GraphNode | null) => void;
let onHover: (node: GraphNode | null, x: number, y: number) => void;

let tactic = "";
let layers: Record<Layer, boolean>;
let heat = false;
/** What fits the picks, or null when nothing is picked and all of it does. */
let fitting: ReadonlySet<string> | null = null;
/** The picked nodes themselves, ringed. */
let picked: ReadonlySet<string> = new Set();

let spots: Spot[] = [];
let edges: Edge[] = [];
let spotById = new Map<string, Spot>();
let hovered: Spot | null = null;
/** Once someone has moved the view, resizing and settling leave it where it is. */
let moved = false;
let view: Transform;
let width = 0;
let height = 0;
let simulation: Simulation;
let zoom: Chain;

let C: Record<string, string>;
let HALO: string;
const MONO = '"JetBrains Mono", ui-monospace, monospace';

/* ── Layout ───────────────────────────────────────────────────────────── */

function radiusOf(n: GraphNode): number {
  switch (n.type) {
    case "tactic": return 34;
    case "technique": return 7 + 2.1 * Math.sqrt(n.hunts);
    case "hunt": return 4.5;
    case "source": return 16;
    case "contributor": return 9 + Math.min(14, Math.sqrt(n.hunts));
    case "actor": return 6 + Math.min(6, 0.9 * Math.sqrt(n.techniques.length));
    case "campaign": return 7;
  }
}

/** A repeatable spread, so the graph opens the same way every time. */
function scatter(i: number, reach: number): Point {
  const r = reach * Math.sqrt((i * 0.618034) % 1);
  const a = i * 2.399963;
  return { x: r * Math.cos(a), y: r * Math.sin(a) };
}

function middle(points: Point[]): Point | null {
  if (!points.length) return null;
  const sum = points.reduce((a, p) => ({ x: a.x + p.x, y: a.y + p.y }), { x: 0, y: 0 });
  return { x: sum.x / points.length, y: sum.y / points.length };
}

/** Lay out what the filters let through, and settle it. */
function rebuild(): void {
  const shown = visibleIds(graph, index, tactic, layers);
  const nodes = graph.nodes.filter((n) => shown.has(n.id));
  const names = nodes.flatMap((n) => (n.type === "tactic" ? [n.label] : []));
  const aspect = width / Math.max(1, height);
  const ring = tactic ? new Map([[tactic, { x: 0, y: 0 }]]) : tacticRing(names, RING, aspect);
  const sources = sourceSpots(
    nodes.flatMap((n) => (n.type === "source" ? [n.id] : [])),
    tactic ? RING * 0.8 : RING,
    aspect,
  );

  // Each technique starts beside its first tactic and each hunt among its
  // techniques, so the shape is there from the first frame.
  const homes = new Map<string, Point>();
  const old = spotById;
  spots = nodes.map((node, i) => {
    let home: Point | null = null;
    let at: Point;
    if (node.type === "tactic") {
      home = ring.get(node.label)!;
      at = home;
    } else if (node.type === "technique") {
      home = tactic ? null : (ring.get(node.tactics[0]) ?? null);
      const d = scatter(i, tactic ? 320 : 120);
      const out = tactic ? 1 : 1.12;
      at = { x: (home?.x ?? 0) * out + d.x, y: (home?.y ?? 0) * out + d.y };
      homes.set(node.id, at);
    } else if (node.type === "hunt") {
      const near = node.techniques.flatMap((t) => homes.get(t) ?? []);
      const fallback = node.tactics.flatMap((t) => ring.get(t) ?? []);
      const d = scatter(i, tactic ? 120 : 60);
      const m = middle(near.length ? near : fallback) ?? { x: 0, y: 0 };
      at = { x: m.x + d.x, y: m.y + d.y };
    } else if (node.type === "source") {
      home = sources.get(node.id)!;
      at = home;
    } else {
      at = scatter(i, tactic ? 260 : 220);
    }
    const kept = tactic ? undefined : old.get(node.id);
    return { node, r: radiusOf(node), home, x: kept?.x ?? at.x, y: kept?.y ?? at.y };
  });
  spotById = new Map(spots.map((s) => [s.node.id, s]));
  edges = graph.links.flatMap(([a, b, type]) => {
    const source = spotById.get(a);
    const target = spotById.get(b);
    return source && target ? [{ source, target, type }] : [];
  });
  hovered = null;
  settle();
}

function settle(): void {
  const degree = (s: Spot) => index.neighbours.get(s.node.id)?.size ?? 1;
  // Data sources, actors and campaigns touch every corner of the graph. Pulling
  // on them would drag the tactics into one ball, so they only lean.
  const pull: Record<LinkType, number> = {
    BELONGS_TO: 0.5,
    TARGETS: 0.35,
    ATTRIBUTED_TO: 0.15,
    EMPLOYS: 0.02,
    AUTHORED_BY: 0.01,
    REQUIRES: 0,
  };
  const length: Record<LinkType, number> = {
    BELONGS_TO: 70,
    TARGETS: 26,
    ATTRIBUTED_TO: 40,
    EMPLOYS: 160,
    AUTHORED_BY: 160,
    REQUIRES: 160,
  };
  const push: Record<NodeType, number> = {
    tactic: -500,
    technique: -60,
    hunt: -9,
    source: -40,
    contributor: -40,
    actor: -34,
    campaign: -34,
  };
  simulation
    .nodes(spots)
    .force(
      "link",
      d3
        .forceLink(edges.filter((e) => pull[e.type] > 0))
        .distance((e: Edge) => length[e.type])
        .strength((e: Edge) => pull[e.type] / Math.sqrt(Math.min(degree(e.source), degree(e.target)))),
    )
    .force("charge", d3.forceManyBody().strength((s: Spot) => push[s.node.type]).distanceMax(420))
    .force("collide", d3.forceCollide().radius((s: Spot) => s.r + 2))
    .force(
      "x",
      d3.forceX().x((s: Spot) => s.home?.x ?? 0).strength((s: Spot) => lean(s)),
    )
    .force(
      "y",
      d3.forceY().y((s: Spot) => s.home?.y ?? 0).strength((s: Spot) => lean(s)),
    )
    .alpha(1)
    .alphaDecay(0.035)
    .alphaTarget(0);
  if (STILL.matches) {
    void settleUnseen();
  } else {
    simulation.restart();
    fit(false);
  }
}

/** Settle without showing it, a few ticks at a time so the page still answers. */
let run = 0;
async function settleUnseen(): Promise<void> {
  const mine = ++run;
  simulation.stop();
  for (let left = 130; left > 0; ) {
    const until = performance.now() + 12;
    while (left > 0 && performance.now() < until) {
      simulation.tick();
      left -= 1;
    }
    await new Promise((next) => setTimeout(next));
    if (mine !== run) return;
  }
  if (!moved) fit(false);
  draw();
}

function lean(s: Spot): number {
  if (s.node.type === "tactic" || s.node.type === "source") return 0.8;
  if (s.node.type === "technique") return s.home ? 0.06 : 0.02;
  if (s.node.type === "hunt") return s.node.techniques.length ? 0 : 0.02;
  return 0.035;
}

/* ── Drawing ──────────────────────────────────────────────────────────── */

let queued = 0;
function redraw(): void {
  if (queued) return;
  queued = requestAnimationFrame(() => {
    queued = 0;
    draw();
  });
}

const LINK_HUE: Record<LinkType, number> = {
  TARGETS: 320,
  REQUIRES: 225,
  BELONGS_TO: 290,
  AUTHORED_BY: 150,
  EMPLOYS: 350,
  ATTRIBUTED_TO: 105,
};
/** Links drawn with nothing picked. The rest would be a fog of 7,000 lines, so they wait. */
const ALWAYS: readonly LinkType[] = ["BELONGS_TO", "TARGETS", "ATTRIBUTED_TO"];

function strokeLinks(list: Edge[], alpha: number, w: number): void {
  for (const type of Object.keys(LINK_HUE) as LinkType[]) {
    ctx.beginPath();
    let any = false;
    for (const e of list) {
      if (e.type !== type) continue;
      any = true;
      ctx.moveTo(e.source.x, e.source.y);
      ctx.lineTo(e.target.x, e.target.y);
    }
    if (!any) continue;
    ctx.strokeStyle = `oklch(0.68 0.13 ${LINK_HUE[type]} / ${alpha})`;
    ctx.lineWidth = w / view.k;
    ctx.stroke();
  }
}

/** For a set of picks: what ties the fitting hunts to the pick. A log source's own
    fan of hundreds of lines is drawn only when it is the one thing picked. */
function worthDrawing(e: Edge): boolean {
  if (e.type === "TARGETS") return true;
  if (e.type === "REQUIRES" && picked.size > 1) return false;
  return picked.has(e.source.node.id) || picked.has(e.target.node.id);
}

function draw(): void {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.translate(view.x, view.y);
  ctx.scale(view.k, view.k);

  // Pointing at something lights what it touches. Otherwise the picks decide.
  const near = hovered && index.neighbours.get(hovered.node.id);
  const quiet = !hovered && !fitting;
  const lit = (s: Spot) =>
    hovered ? s === hovered || near!.has(s.node.id) : !fitting || fitting.has(s.node.id);
  const ringed = (s: Spot) => s === hovered || picked.has(s.node.id);

  strokeLinks(edges.filter((e) => ALWAYS.includes(e.type)), quiet ? 0.24 : 0.05, 0.7);
  if (!quiet) {
    const shown = hovered
      ? edges.filter((e) => e.source === hovered || e.target === hovered)
      : edges.filter((e) => lit(e.source) && lit(e.target) && worthDrawing(e));
    strokeLinks(shown, shown.length > 600 ? 0.16 : 0.5, 1.2);
  }

  const order: NodeType[] = ["contributor", "hunt", "campaign", "actor", "technique"];
  for (const pass of quiet ? [true] : [false, true]) {
    ctx.globalAlpha = pass ? 1 : 0.16;
    for (const type of order) {
      for (const s of spots) if (s.node.type === type && lit(s) === pass) drawShape(s, ringed(s));
    }
  }
  ctx.globalAlpha = 1;
  drawText(ringed, lit, quiet);
}

function shapeStyle(n: GraphNode): { stroke: string; fill: string } {
  switch (n.type) {
    case "hunt": return { stroke: C[n.category], fill: C[n.category] };
    case "actor": return { stroke: C.actor, fill: "oklch(0.36 0.12 350 / 0.9)" };
    case "campaign": return { stroke: C.campaign, fill: "oklch(0.38 0.07 105 / 0.9)" };
    case "contributor": return { stroke: C.contributor, fill: "oklch(0.32 0.06 150 / 0.85)" };
    case "source": return { stroke: C.source, fill: "oklch(0.25 0.05 225 / 0.94)" };
    case "tactic": return { stroke: C.tactic, fill: "oklch(0.27 0.06 290 / 0.94)" };
    case "technique": {
      if (!heat) return { stroke: C.technique, fill: "oklch(0.33 0.05 300 / 0.92)" };
      // Cool and dark for rarely used, hot for what nearly everyone does.
      const p = n.prevalence;
      const hue = 300 + p * 110;
      return {
        stroke: `oklch(${0.62 + p * 0.2} ${0.07 + p * 0.11} ${hue})`,
        fill: `oklch(${0.27 + p * 0.45} ${0.04 + p * 0.14} ${hue} / 0.95)`,
      };
    }
  }
}

function drawShape(s: Spot, on: boolean): void {
  const { type } = s.node;
  const { x, y, r } = s;
  ctx.beginPath();
  if (type === "actor") {
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i - Math.PI / 2;
      ctx.lineTo(x + r * Math.cos(a), y + r * Math.sin(a));
    }
    ctx.closePath();
  } else if (type === "campaign") {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  } else {
    ctx.arc(x, y, r, 0, 2 * Math.PI);
  }
  const { stroke, fill } = shapeStyle(s.node);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = on ? C.fg : stroke;
  ctx.lineWidth = (on ? 2.4 : 1) / view.k;
  ctx.stroke();
}

/* Text is drawn last and in screen pixels: the same size at any zoom, and never
   one label on another. What doesn't fit is left out until someone zooms in. */

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const touching = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) * 2 < a.w + b.w && Math.abs(a.y - b.y) * 2 < a.h + b.h;

/** Where each pill was last drawn, so a pointer hits what is on screen. */
let pills: { spot: Spot; box: Box }[] = [];

/** Tactics and data sources: always named, nudged apart, kept inside the frame. */
function placePills(px: number): void {
  pills = spots
    .filter((s) => s.node.type === "tactic" || s.node.type === "source")
    .map((spot) => {
      const w = ctx.measureText(spot.node.label).width + px * 1.6;
      const x = spot.x * view.k + view.x;
      // Only hold a pill at the edge while its place is still about on screen.
      const held = x > -w && x < width + w ? Math.min(width - w / 2 - 4, Math.max(w / 2 + 4, x)) : x;
      return { spot, box: { x: held, y: spot.y * view.k + view.y, w, h: px * 2.1 } };
    })
    .sort((a, b) => a.box.y - b.box.y);
  for (let round = 0; round < 6; round++) {
    for (const [i, a] of pills.entries()) {
      for (const b of pills.slice(i + 1)) {
        if (!touching(a.box, b.box)) continue;
        const apart = ((a.box.h + b.box.h) / 2 + 1 - Math.abs(b.box.y - a.box.y)) / 2;
        a.box.y -= apart;
        b.box.y += apart;
      }
    }
  }
}

function drawText(ringed: (s: Spot) => boolean, lit: (s: Spot) => boolean, quiet: boolean): void {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const px = NARROW.matches ? 9 : 10.5;
  ctx.font = `600 ${px}px ${MONO}`;
  placePills(px);
  for (const { spot, box } of pills) {
    const { stroke, fill } = shapeStyle(spot.node);
    ctx.globalAlpha = lit(spot) ? 1 : 0.35;
    ctx.beginPath();
    ctx.roundRect(box.x - box.w / 2, box.y - box.h / 2, box.w, box.h, spot.node.type === "source" ? box.h / 2 : 5);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = ringed(spot) ? C.fg : stroke;
    ctx.lineWidth = ringed(spot) ? 2.4 : 1.2;
    ctx.stroke();
    ctx.fillStyle = spot.node.type === "source" ? C.source : C.fg;
    ctx.fillText(spot.node.label, box.x, box.y);
  }
  ctx.globalAlpha = 1;

  const taken = pills.map((p) => p.box);
  // Names show up as their shapes grow, sooner for what the pointer has lit up.
  const least: Partial<Record<NodeType, number>> = !quiet
    ? { technique: 5, hunt: 5, actor: 6, campaign: 6, contributor: 6 }
    : { technique: 11, hunt: 8, actor: 11, campaign: 11, contributor: 8 };
  const named = spots
    .filter((s) => ringed(s) || (lit(s) && s.r * view.k >= (least[s.node.type] ?? Infinity)))
    .filter((s) => !pills.some((p) => p.spot === s))
    .sort((a, b) => Number(ringed(b)) - Number(ringed(a)) || b.r - a.r);
  ctx.lineJoin = "round";
  ctx.strokeStyle = HALO;
  for (const s of named) {
    const size = ringed(s) ? 12 : px;
    const x = s.x * view.k + view.x;
    const y = s.y * view.k + view.y;
    const r = s.r * view.k;
    if (x < -60 || x > width + 60 || y < -60 || y > height + 60) continue;
    const text = s.node.type === "technique" && r > 20 ? `${s.node.label} ${s.node.name}` : s.node.label;
    ctx.font = `600 ${size}px ${MONO}`;
    const box = { x, y: y + r + size * 0.9, w: ctx.measureText(text).width + 6, h: size + 3 };
    if (!ringed(s) && taken.some((t) => touching(t, box))) continue;
    taken.push(box);
    ctx.lineWidth = 3;
    ctx.strokeText(text, box.x, box.y);
    ctx.fillStyle = ringed(s) ? C.fg : shapeStyle(s.node).stroke;
    ctx.fillText(text, box.x, box.y);
  }
}

/* ── Moving around ────────────────────────────────────────────────────── */

function resize(): void {
  const before = { width, height };
  // Hidden behind the lists: keep the last size, so a new layout still fits it.
  if (!wrap.clientWidth) return;
  width = wrap.clientWidth;
  height = wrap.clientHeight;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  // Setting a canvas's size empties it, so draw now and not a frame later.
  draw();
  if (!moved && (before.width !== width || before.height !== height)) fit(false);
}

/** Room the view must leave round the edges for pills and floating controls. */
function fitTo(list: Spot[], animate: boolean, most: number): void {
  if (!list.length || !width) return;
  const xs = list.map((s) => s.x);
  const ys = list.map((s) => s.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const padX = NARROW.matches ? 14 : 80;
  const padY = NARROW.matches ? 26 : 40;
  const k = Math.min(
    most,
    Math.max(40, width - 2 * padX) / Math.max(1, x1 - x0),
    Math.max(40, height - 2 * padY) / Math.max(1, y1 - y0),
  );
  const to = d3.zoomIdentity
    .translate(width / 2 - ((x0 + x1) / 2) * k, height / 2 - ((y0 + y1) / 2) * k)
    .scale(k);
  move(to, animate);
}
function fit(animate: boolean): void {
  fitTo(spots, animate, 1.8);
}
function move(to: Transform, animate: boolean): void {
  const target = animate && !STILL.matches ? d3.select(canvas).transition().duration(450) : d3.select(canvas);
  target.call(zoom.transform, to);
}

/** The node under a point on the canvas, or the nearest within `slack` pixels. */
function spotAt(x: number, y: number, slack: number): Spot | null {
  const pill = pills.find(
    ({ box: b }) => Math.abs(x - b.x) * 2 <= b.w && Math.abs(y - b.y) * 2 <= b.h,
  );
  if (pill) return pill.spot;
  const [wx, wy] = view.invert([x, y]);
  let best: Spot | null = null;
  let bestD = Infinity;
  for (const s of spots) {
    if (s.node.type === "tactic" || s.node.type === "source") continue;
    const d = Math.hypot(wx - s.x, wy - s.y) - s.r;
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return bestD <= slack / view.k ? best : null;
}

function wireCanvas(): void {
  const at = (e: { x: number; y: number }) => spotAt(e.x, e.y, NARROW.matches ? 14 : 5);
  zoom = d3
    .zoom()
    .scaleExtent(ZOOM)
    .on("zoom", (e: { transform: Transform; sourceEvent: Event | null }) => {
      view = e.transform;
      if (e.sourceEvent) moved = true;
      redraw();
    });
  const drag = d3
    .drag()
    .container(canvas)
    .subject((e: { x: number; y: number }) => {
      const s = at(e);
      return s && { spot: s, x: view.k * s.x + view.x, y: view.k * s.y + view.y };
    })
    .on("drag", (e: { x: number; y: number; subject: { spot: Spot } }) => {
      const s = e.subject.spot;
      [s.fx, s.fy] = view.invert([e.x, e.y]);
      moved = true;
      simulation.alphaTarget(0.12).restart();
      onHover(null, 0, 0);
    })
    .on("end", (e: { subject: { spot: Spot } }) => {
      e.subject.spot.fx = null;
      e.subject.spot.fy = null;
      simulation.alphaTarget(0);
    });
  d3.select(canvas).call(drag).call(zoom);

  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || e.buttons) return;
    const s = at({ x: e.offsetX, y: e.offsetY });
    canvas.style.cursor = s ? "pointer" : "";
    onHover(s?.node ?? null, e.offsetX, e.offsetY);
    if (s !== hovered) {
      hovered = s;
      redraw();
    }
  });
  canvas.addEventListener("pointerleave", () => {
    hovered = null;
    onHover(null, 0, 0);
    redraw();
  });
  canvas.addEventListener("click", (e) => {
    const s = at({ x: e.offsetX, y: e.offsetY });
    onHover(null, 0, 0);
    hovered = null;
    onPick(s?.node ?? null);
  });
}

/* ── What the page can ask for ────────────────────────────────────────── */

export interface GraphOptions {
  graph: ContextGraph;
  index: GraphIndex;
  wrap: HTMLElement;
  canvas: HTMLCanvasElement;
  layers: Record<Layer, boolean>;
  /** The one tactic to open on, or "" for everything. */
  tactic: string;
  /** A click on a node, or on nothing. */
  onPick: typeof onPick;
  /** The pointer over a node, at this place on the canvas. */
  onHover: typeof onHover;
}

/** Call once, with the canvas on screen and d3 loaded. */
export function mountGraph(options: GraphOptions): void {
  ({ graph, index, wrap, canvas, onPick, onHover } = options);
  layers = { ...options.layers };
  tactic = options.tactic;
  ctx = canvas.getContext("2d")!;
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(name).trim();
  HALO = color("--bg");
  C = Object.fromEntries(
    ["fg", "Flames", "Embers", "Alchemy", "tactic", "technique", "source", "actor", "campaign", "contributor"].map(
      (name) => [name, color(`--${name}`)],
    ),
  );
  view = d3.zoomIdentity;
  simulation = d3.forceSimulation().stop().velocityDecay(0.45);
  let frame = 0;
  simulation.on("tick", () => {
    // Follow the graph while it opens out, then leave the view alone.
    if (!moved && ++frame % 4 === 0) fit(false);
    redraw();
  });
  wireCanvas();
  resize();
  rebuild();
  new ResizeObserver(resize).observe(wrap);
  // Canvas text drawn before the fonts arrive keeps the fallback face.
  void document.fonts?.ready.then(redraw);
}

/** Light up what fits, and ring what is picked. */
export function showFit(ids: ReadonlySet<string> | null, picks: ReadonlySet<string>): void {
  fitting = ids;
  picked = picks;
  redraw();
}

/** Draw one tactic and what it touches, or "" for everything. */
export function showTactic(name: string): void {
  if (name === tactic) return;
  tactic = name;
  moved = false;
  spotById = new Map();
  rebuild();
}

export function showLayer(layer: Layer, on: boolean): void {
  if (layers[layer] === on) return;
  layers[layer] = on;
  rebuild();
}

export function showHeat(on: boolean): void {
  heat = on;
  redraw();
}

/** Bring a node into view, if it is drawn. */
export function goTo(id: string): void {
  const s = spotById.get(id);
  if (!s) return;
  moved = true;
  const k = Math.max(view.k, NARROW.matches ? 0.8 : 1);
  move(d3.zoomIdentity.translate(width / 2 - s.x * k, height / 2 - s.y * k).scale(k), true);
}

export function zoomBy(factor: number): void {
  moved = true;
  const at = STILL.matches ? d3.select(canvas) : d3.select(canvas).transition().duration(220);
  at.call(zoom.scaleBy, factor);
}

export function fitAll(): void {
  moved = false;
  fit(true);
}
