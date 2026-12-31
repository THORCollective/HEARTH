import type { Hunt, HuntCategory } from "../types/Hunt";
import type { MitreMatrix } from "../types/Mitre";

/**
 * Data and layout behind the Coverage Map (graph.html). DOM/Vite-free; see
 * src/coverage-map.ts for the page.
 *
 * Everything here is worked out from hunts-data.json and mitre-matrix.json when
 * the page loads. The map used to carry its own pasted copy of the hunts, which
 * nothing updated, so it stayed at 114 while the library grew to 784.
 */

/** Hunts are drawn from the middle of a technique outwards in this order. */
export const CATEGORY_ORDER: readonly HuntCategory[] = ["Flames", "Embers", "Alchemy"];

export interface SubTechnique {
  id: string;
  name: string;
  count: number;
}

/** A parent technique. Hunts that name one of its sub-techniques count here too. */
export interface MapTechnique {
  id: string;
  name: string;
  /** Tactic shortnames, in ATT&CK order. */
  tactics: string[];
  /** Each hunt once, however many of the sub-techniques it names. */
  hunts: Hunt[];
  subs: SubTechnique[];
}

export interface MapTactic {
  shortname: string;
  name: string;
  techniques: MapTechnique[];
  covered: number;
}

export interface CoverageMapData {
  techniques: Map<string, MapTechnique>;
  tactics: MapTactic[];
  hunts: number;
  /** Hunts that sit on at least one technique. */
  placed: number;
  /** The rest: they name no technique that is in the current ATT&CK matrix. */
  unplaced: Hunt[];
  covered: number;
  gaps: MapTechnique[];
  /** The same coverage counted with sub-techniques, as the heatmap and home page do. */
  coveredWithSubs: number;
  totalWithSubs: number;
}

const parentOf = (id: string) => id.split(".")[0];

export function buildCoverageMapData(
  hunts: readonly Hunt[],
  matrix: MitreMatrix,
): CoverageMapData {
  const known = new Set(matrix.techniques.map((t) => t.id));
  const tacticOrder = matrix.tactics.map((t) => t.shortname);
  const techniques = new Map<string, MapTechnique>();
  for (const t of matrix.techniques) {
    if (t.is_subtechnique) continue;
    techniques.set(t.id, {
      id: t.id,
      name: t.name,
      tactics: tacticOrder.filter((s) => t.tactic_shortnames.includes(s)),
      hunts: [],
      subs: [],
    });
  }

  const exactCount = new Map<string, number>();
  const unplaced: Hunt[] = [];
  for (const hunt of hunts) {
    const ids = [...new Set(hunt.techniques ?? [])].filter((id) => known.has(id));
    for (const id of ids) exactCount.set(id, (exactCount.get(id) ?? 0) + 1);
    const spots = [...new Set(ids.map(parentOf))].filter((id) => techniques.has(id));
    for (const id of spots) techniques.get(id)?.hunts.push(hunt);
    if (spots.length === 0) unplaced.push(hunt);
  }

  for (const t of matrix.techniques) {
    if (!t.is_subtechnique) continue;
    techniques
      .get(parentOf(t.id))
      ?.subs.push({ id: t.id, name: t.name, count: exactCount.get(t.id) ?? 0 });
  }

  const order = (h: Hunt) => CATEGORY_ORDER.indexOf(h.category);
  const all = [...techniques.values()];
  for (const t of all) t.hunts.sort((a, b) => order(a) - order(b));

  return {
    techniques,
    tactics: matrix.tactics.map(({ shortname, name }) => {
      const inTactic = all
        .filter((t) => t.tactics.includes(shortname))
        .sort((a, b) => b.hunts.length - a.hunts.length || a.id.localeCompare(b.id));
      return {
        shortname,
        name,
        techniques: inTactic,
        covered: inTactic.filter((t) => t.hunts.length > 0).length,
      };
    }),
    hunts: hunts.length,
    placed: hunts.length - unplaced.length,
    unplaced,
    covered: all.filter((t) => t.hunts.length > 0).length,
    gaps: all.filter((t) => t.hunts.length === 0),
    coveredWithSubs: exactCount.size,
    totalWithSubs: matrix.techniques.length,
  };
}

export interface Partner {
  technique: MapTechnique;
  shared: number;
}

/** The techniques that two or more of the same hunts also name, most often first. */
export function partnersOf(
  technique: MapTechnique,
  data: CoverageMapData,
  limit: number,
): Partner[] {
  const shared = new Map<string, number>();
  for (const hunt of technique.hunts) {
    for (const id of new Set((hunt.techniques ?? []).map(parentOf))) {
      if (id !== technique.id && data.techniques.has(id))
        shared.set(id, (shared.get(id) ?? 0) + 1);
    }
  }
  return [...shared]
    .filter(([, n]) => n > 1)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([id, n]) => ({ technique: data.techniques.get(id)!, shared: n }));
}

/* ── Layout ───────────────────────────────────────────────────────────── */

export interface Point {
  x: number;
  y: number;
}

/** Dots in a sunflower spiral, so any number of hunts makes a round, even cluster. */
export function dotPositions(count: number, gap: number): Point[] {
  return Array.from({ length: count }, (_, i) => {
    const r = gap * Math.sqrt(i + (count > 1 ? 0.5 : 0));
    const a = i * Math.PI * (3 - Math.sqrt(5));
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  });
}

export function clusterRadius(count: number, gap: number, min: number): number {
  return Math.max(min, gap * Math.sqrt(count) + gap);
}

export interface PackItem {
  id: string;
  r: number;
  /** Text box centred under the circle. */
  label?: { w: number; h: number };
}

export interface Packed {
  spots: Map<string, Point>;
  height: number;
}

/** Space between a circle and its own label. */
export const LABEL_GAP = 3;

interface Box {
  l: number;
  r: number;
  t: number;
  b: number;
}
interface Shape {
  x: number;
  y: number;
  r: number;
  label?: Box;
}

function shapeAt(item: PackItem, x: number, y: number): Shape {
  const { r, label } = item;
  return {
    x,
    y,
    r,
    label: label && {
      l: x - label.w / 2,
      r: x + label.w / 2,
      t: y + r + LABEL_GAP,
      b: y + r + LABEL_GAP + label.h,
    },
  };
}

function boxesTouch(a: Box, b: Box, pad: number): boolean {
  return a.l < b.r + pad && b.l < a.r + pad && a.t < b.b + pad && b.t < a.b + pad;
}

function circleTouchesBox(c: Shape, b: Box, pad: number): boolean {
  const dx = c.x - Math.max(b.l, Math.min(c.x, b.r));
  const dy = c.y - Math.max(b.t, Math.min(c.y, b.b));
  return dx * dx + dy * dy < (c.r + pad) ** 2;
}

function shapesTouch(a: Shape, b: Shape, pad: number): boolean {
  const reach = a.r + b.r + pad;
  return (
    (a.x - b.x) ** 2 + (a.y - b.y) ** 2 < reach * reach ||
    (!!a.label && circleTouchesBox(b, a.label, pad)) ||
    (!!b.label && circleTouchesBox(a, b.label, pad)) ||
    (!!a.label && !!b.label && boxesTouch(a.label, b.label, pad))
  );
}

/** True when any circle or label in the layout runs into another. For the tests. */
export function hasOverlap(items: readonly PackItem[], packed: Packed): boolean {
  const shapes = items.map((i) => {
    const p = packed.spots.get(i.id)!;
    return shapeAt(i, p.x, p.y);
  });
  return shapes.some((a, i) => shapes.slice(i + 1).some((b) => shapesTouch(a, b, 0)));
}

const STEP = 4;
const PAD = 4;

/**
 * Place circles, with their labels, as close to the middle of a column as they
 * fit, biggest first. A label is part of the shape being placed, so labels
 * can't land on each other or on a circle.
 */
export function packCircles(items: readonly PackItem[], width: number): Packed {
  const extent = (i: PackItem) => Math.max(i.r, (i.label?.w ?? 0) / 2);
  const area = (i: PackItem) =>
    Math.PI * i.r * i.r + (i.label ? i.label.w * i.label.h : 0);
  const queue = [...items].sort((a, b) => area(b) - area(a));
  const placed: Shape[] = [];
  const raw = new Map<string, Point>();
  // Wide columns spread sideways and narrow ones downwards.
  const squash = Math.max(1, Math.min(2.4, width / 260));

  for (const item of queue) {
    const maxX = Math.max(0, width / 2 - extent(item));
    let best: Shape | null = null;
    let bestCost = Infinity;
    // Each ring of rows further out can only cost more, so stop once it does.
    for (let row = 0; (row * STEP) ** 2 < bestCost; row++) {
      for (const y of row ? [row * STEP, -row * STEP] : [0]) {
        for (let dx = 0; dx <= maxX; dx += STEP) {
          const cost = (dx / squash) ** 2 + y * y;
          if (cost >= bestCost) break;
          const free = [dx, -dx]
            .map((x) => shapeAt(item, x, y))
            .find((s) => !placed.some((p) => shapesTouch(p, s, PAD)));
          if (free) {
            best = free;
            bestCost = cost;
            break;
          }
        }
      }
    }
    // The search only ends once it has found a place, so `best` is always set.
    placed.push(best!);
    raw.set(item.id, { x: best!.x, y: best!.y });
  }

  const top = Math.min(0, ...placed.map((s) => s.y - s.r));
  const bottom = Math.max(0, ...placed.map((s) => s.label?.b ?? s.y + s.r));
  const spots = new Map<string, Point>();
  for (const [id, p] of raw) spots.set(id, { x: p.x + width / 2, y: p.y - top });
  return { spots, height: bottom - top };
}

/** Break a name into lines no wider than `max`, using the page's own text measure. */
export function wrapLabel(
  text: string,
  max: number,
  measure: (s: string) => number,
): string[] {
  const lines: string[] = [];
  for (const word of text.replace(/\//g, "/\u200b").split(/[ \u200b]/)) {
    const last = lines[lines.length - 1];
    const joined = last?.endsWith("/") ? last + word : `${last} ${word}`;
    if (last !== undefined && measure(joined) <= max) lines[lines.length - 1] = joined;
    else lines.push(word);
  }
  return lines;
}
