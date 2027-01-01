import {
  describe,
  findNodes,
  hasPicks,
  indexGraph,
  linkedTo,
  NO_PICKS,
  picksFromQuery,
  picksToQuery,
  SLOTS,
  togglePick,
  trace,
  type GraphIndex,
  type Hit,
  type HuntHit,
  type Layer,
  type Picks,
  type Trace,
} from "./lib/context-graph";
import { fetchJson } from "./lib/actor-matching";
import { escapeHtml, titleHtml } from "./lib/library";
import type { ContextGraph, GraphNode, HuntNode, LinkType, NodeType } from "./types/ContextGraph";
import * as view from "./context-graph-view";

/**
 * The Context page. Picks narrow five linked lists to what they have in common;
 * the same picks light up the graph in the other view.
 */

/** Used only by the graph, so it loads when that is first opened. */
const D3 = {
  src: "https://cdn.jsdelivr.net/npm/d3@7.9.2/dist/d3.min.js",
  integrity: "sha384-LxfWGZyh6PaLjBRPf7NWiEYs9Mn0UQ6ZmqbLLZhxlOBBNWF2a2K0Pfc5efkrNnhQ",
};

const TABBED = window.matchMedia("(max-width: 1000px)");
const MATCHES = 8;
/** Rows shown before "Show all". */
const SHORT: Record<ListName, number> = { logs: 20, hunts: 10, techniques: 11, actors: 8, campaigns: 6 };
/** Rows added each time, so 784 hunts don't land on the page at once. */
const MORE = 60;

type ListName = "logs" | "hunts" | "techniques" | "actors" | "campaigns";

let graph: ContextGraph;
let index: GraphIndex;
let picks: Picks = NO_PICKS;
/** The pick the card describes: the newest one that has something to say. */
let subject: GraphNode | null = null;
let found: Trace;
let inGraph = false;
let mounted = false;
const shown: Record<ListName, number> = { ...SHORT };
const layers: Record<Layer, boolean> = { source: true, actor: true, campaign: true, contributor: false };
let heat = false;

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`context-graph.html is missing #${id}`);
  return el as T;
}
const fmt = (n: number) => n.toLocaleString("en-US");
const count = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
const CROSS =
  '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="m5 5 8 8M13 5l-8 8" stroke="currentColor" stroke-width="1.600" fill="none"/></svg>';

const KIND: Record<NodeType, string> = {
  hunt: "Hunt",
  technique: "Technique",
  tactic: "Tactic",
  source: "Log source",
  contributor: "Contributor",
  actor: "Actor",
  campaign: "Campaign",
};
const HUNT_KIND = { Flames: "Flame", Embers: "Ember", Alchemy: "Alchemy" } as const;
const colorOf = (n: GraphNode) => (n.type === "hunt" ? n.category : n.type);
const dot = (n: GraphNode) => `<span class="dot ${n.type}" style="--c:var(--${colorOf(n)})"></span>`;

/** One line on what a node is, for the search results and the graph's hover card. */
function summary(n: GraphNode): string {
  switch (n.type) {
    case "hunt": return n.title.replace(/`/g, "");
    case "technique": return `${n.name}, ${count(n.hunts, "hunt")}`;
    case "tactic": return `Tactic, ${count(n.techniques, "technique")} with a hunt`;
    case "source": return `Log source, ${count(n.hunts, "hunt")}`;
    case "contributor": return `Contributor, ${count(n.hunts, "hunt")}`;
    case "actor":
    case "campaign":
      return `${KIND[n.type]}, ${fmt(n.techniques.length)} of ${count(n.profile, "known technique")} with a hunt`;
  }
}

/** "Nov 2026" */
function month(iso: string | null): string {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })
    : "";
}

/* ── Lists ────────────────────────────────────────────────────────────── */

const isPicked = (id: string) =>
  id.startsWith("source:") ? picks.logs.includes(id.slice(7)) : SLOTS.some((s) => picks[s] === id);

function row(n: GraphNode, cls: string, inner: string): string {
  return `<li><button type="button" class="row ${cls}" data-node="${escapeHtml(n.id)}" aria-pressed="${isPicked(n.id)}">${inner}</button></li>`;
}

function huntRow({ hunt, techniques, reach, named }: HuntHit): string {
  const why = picks.adversary
    ? [
        named ? `<span class="names">names ${escapeHtml(index.byId.get(picks.adversary)!.label)}</span>` : "",
        ...techniques.slice(0, 3).map((t) => `<code>${escapeHtml(t)}</code>`),
        techniques.length > 3 ? `<span>${techniques.length - 3} more</span>` : "",
      ].join("")
    : `<span>${techniques.length ? count(reach, "actor") : "no technique"}</span>`;
  return row(
    hunt,
    "hunt",
    `<span class="name">${titleHtml(hunt.title)}</span>
     <span class="sub">${dot(hunt)}<code>${hunt.id}</code>${why}</span>`,
  );
}

const named = (h: Hit<GraphNode>, cls = "", extra = "") =>
  row(h.node, `${cls}${h.count ? "" : " zero"}`, `<span class="name">${escapeHtml(h.node.label)}</span><span class="n">${extra}${fmt(h.count)}</span>`);

const ROWS: { [K in ListName]: () => string[] } = {
  logs: () =>
    found.sources.map((h) =>
      row(
        h.node,
        `log${h.count ? "" : " zero"}`,
        `<span class="box"></span><span class="name">${escapeHtml(h.node.label.replace(/ Logs$/, ""))}</span><span class="n">${fmt(h.count)}</span>`,
      ),
    ),
  hunts: () => found.hunts.map(huntRow),
  techniques: () =>
    found.techniques.map(({ node, count: n }) =>
      row(
        node,
        "",
        `<span class="name">${escapeHtml(node.name)}</span><span class="n">${fmt(n)}</span><span class="sub"><code>${node.id}</code></span>`,
      ),
    ),
  actors: () => found.actors.map((h) => named(h)),
  campaigns: () =>
    found.campaigns.map((h) => {
      const when = month(h.node.last_seen);
      return row(
        h.node,
        h.count ? "" : "zero",
        `<span class="name">${escapeHtml(h.node.label)}</span><span class="n">${fmt(h.count)}</span>${when ? `<span class="sub">${when}</span>` : ""}`,
      );
    }),
};
const NOTHING: Record<ListName, string> = {
  logs: "",
  hunts: "No hunt fits all of your picks. Take one off to widen it.",
  techniques: "No technique to look for here.",
  actors: "No actor is known to use these.",
  campaigns: "No campaign is known to use these.",
};

function fillList(name: ListName): void {
  const rows = ROWS[name]();
  const rest = rows.length - shown[name];
  $(name).innerHTML = rows.length
    ? `<ul class="rows">${rows.slice(0, shown[name]).join("")}</ul>${
        rest > 0
          ? `<button type="button" class="all" data-more="${name}">${rest > MORE ? `Show ${MORE} more of ${fmt(rest)}` : `Show the other ${fmt(rest)}`}</button>`
          : ""
      }`
    : `<p class="empty">${NOTHING[name]}</p>`;
}

const TABS: [tab: string, col: string, label: string, n: () => number][] = [
  ["logs", "logs", "Logs", () => picks.logs.length || found.sources.length],
  ["hunts", "hunts", "Hunts", () => found.hunts.length],
  ["techniques", "techniques", "Techniques", () => found.techniques.length],
  ["actors", "who", "Actors", () => found.actors.length],
  ["campaigns", "who", "Campaigns", () => found.campaigns.length],
];
let tab = "hunts";

function fillTabs(): void {
  $("tabs").innerHTML = TABS.map(
    ([id, , label, n]) =>
      `<button type="button" data-tab="${id}" aria-pressed="${id === tab}">${label}<small>${fmt(n())}</small></button>`,
  ).join("");
  const col = TABS.find(([id]) => id === tab)![1];
  for (const el of document.querySelectorAll<HTMLElement>(".col")) {
    el.classList.toggle("here", el.dataset.col === col);
    el.dataset.tab = tab;
  }
}

/* ── Ties between the lists ───────────────────────────────────────────── */

/** The links worth a line, as [left list, right list, link type]. */
const TIES: [ListName, ListName, LinkType][] = [
  ["logs", "hunts", "REQUIRES"],
  ["hunts", "techniques", "TARGETS"],
  ["techniques", "actors", "EMPLOYS"],
  ["techniques", "campaigns", "EMPLOYS"],
];

function drawTies(): void {
  const svg = $("ties") as unknown as SVGSVGElement;
  if (TABBED.matches || inGraph) {
    svg.innerHTML = "";
    return;
  }
  const origin = $("chain").getBoundingClientRect();
  const rows = (name: ListName) =>
    [...$(name).querySelectorAll<HTMLElement>(".row")].map((el) => {
      const r = el.getBoundingClientRect();
      const head = el.querySelector(".name")!.getBoundingClientRect();
      return { id: el.dataset.node!, l: r.left - origin.left, r: r.right - origin.left, y: head.top + head.height / 2 - origin.top };
    });
  const at = { logs: rows("logs"), hunts: rows("hunts"), techniques: rows("techniques"), actors: rows("actors"), campaigns: rows("campaigns") };
  const paths: string[] = [];
  for (const [from, to] of TIES) {
    // Long lists would bury the rest in lines.
    for (const a of at[from].slice(0, 40)) {
      const near = index.neighbours.get(a.id);
      for (const b of at[to].slice(0, 40)) {
        if (!near?.has(b.id)) continue;
        const bend = (b.l - a.r) / 2;
        paths.push(
          `<path data-a="${escapeHtml(a.id)}" data-b="${escapeHtml(b.id)}" d="M${a.r.toFixed(1)} ${a.y.toFixed(1)}C${(a.r + bend).toFixed(1)} ${a.y.toFixed(1)} ${(b.l - bend).toFixed(1)} ${b.y.toFixed(1)} ${b.l.toFixed(1)} ${b.y.toFixed(1)}"/>`,
        );
      }
    }
  }
  svg.innerHTML = paths.join("");
}

/** Light one row's lines, and the rows at their other ends. */
function lightTies(id: string | null): void {
  const svg = $("ties");
  const near = id ? index.neighbours.get(id) : null;
  svg.classList.toggle("on", Boolean(id));
  for (const p of svg.querySelectorAll<SVGPathElement>("path")) {
    p.classList.toggle("lit", Boolean(id) && (p.dataset.a === id || p.dataset.b === id));
  }
  for (const el of $("chain").querySelectorAll<HTMLElement>(".row")) {
    el.classList.toggle("lit", Boolean(near?.has(el.dataset.node!)));
  }
}

/* ── The card about a pick ────────────────────────────────────────────── */

const out = (url: string, text: string) =>
  /^https?:\/\//.test(url) ? `<a class="btn" href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(text)}</a>` : "";
const go = (href: string, text: string) => `<a class="btn" href="${escapeHtml(href)}">${text}</a>`;
const fact = (name: string, value: string) => (value ? `<dt>${name}</dt><dd>${value}</dd>` : "");
const jump = (n: GraphNode) =>
  `<button type="button" class="plain" data-node="${escapeHtml(n.id)}">${escapeHtml(n.label)}</button>`;

function about(n: GraphNode): string | null {
  const bare = n.id.slice(n.id.indexOf(":") + 1);
  const card = (kind: string, title: string, text: string, facts: string, acts: string) =>
    `<div class="kind">${dot(n)}${kind}</div>
     <div><h2${title.length > 90 ? ' class="long"' : ""}>${titleHtml(title)}</h2>${text ? `<p class="text">${escapeHtml(text)}</p>` : ""}<div class="acts">${acts}</div></div>
     <details${TABBED.matches ? "" : " open"}><summary>More about it</summary><dl>${facts}</dl></details>
     <button type="button" class="btn shut" data-shut aria-label="Hide this card">${CROSS}</button>`;
  const known = (p: { techniques: string[]; profile: number }) =>
    `${fmt(p.techniques.length)} of ${fmt(p.profile)} have a hunt`;
  switch (n.type) {
    case "hunt":
      return card(
        `${HUNT_KIND[n.category]} <code>${n.id}</code>`,
        n.title,
        "",
        fact("Tactic", escapeHtml(n.tactics.join(", "))) +
          fact("By", escapeHtml(n.submitter)) +
          fact("Added", month(n.created)) +
          fact("Tags", escapeHtml(n.tags.slice(0, 8).join(", "))),
        go(`index.html?hunt=${encodeURIComponent(n.id)}`, "Read it in the library") +
          out(`https://github.com/THORCollective/HEARTH/blob/main/${encodeURI(n.path)}`, "View on GitHub"),
      );
    case "technique":
      return card(
        `Technique <code>${n.id}</code>`,
        n.name,
        "",
        fact("Tactic", escapeHtml(n.tactics.join(", "))) +
          fact("Used by", `${count(n.actors, "actor")}, ${count(n.campaigns, "campaign")}`) +
          fact("Hunts", fmt(n.hunts)),
        go(`graph.html?t=${encodeURIComponent(n.id)}`, "See it on the Coverage Map") +
          out(`https://attack.mitre.org/techniques/${n.id.replace(".", "/")}/`, "ATT&CK page"),
      );
    case "actor": {
      const camps = linkedTo(index, n.id, "campaign");
      return card(
        "Actor",
        n.label,
        n.description,
        fact("Also known as", escapeHtml(n.aliases.slice(0, 6).join(", "))) +
          fact("Techniques", known(n)) +
          fact("Campaigns", camps.map(jump).join(", ")) +
          fact(
            "Reports",
            n.references
              .slice(1)
              .filter((r) => /^https?:\/\//.test(r.url))
              .map((r) => `<a href="${escapeHtml(r.url)}" target="_blank" rel="noopener">${escapeHtml(r.source)}</a>`)
              .join(", "),
          ),
        go(`actors.html?actor=${encodeURIComponent(bare)}`, "See the gaps on Actors") +
          out(`https://attack.mitre.org/groups/${encodeURIComponent(bare)}/`, "ATT&CK page"),
      );
    }
    case "campaign":
      return card(
        "Campaign",
        n.label,
        n.description,
        fact("Seen", [...new Set([month(n.first_seen), month(n.last_seen)])].filter(Boolean).join(" to ")) +
          fact("Attributed to", linkedTo(index, n.id, "actor").map(jump).join(", ")) +
          fact("Techniques", known(n)),
        out(`https://attack.mitre.org/campaigns/${encodeURIComponent(bare)}/`, "ATT&CK page"),
      );
    default:
      return null;
  }
}

function fillAbout(): void {
  const html = subject && about(subject);
  const card = $("about");
  card.hidden = !html;
  card.innerHTML = html || "";
  card.scrollTop = 0;
}

/* ── Picking ──────────────────────────────────────────────────────────── */

function pickChips(): string {
  const ids = [...picks.logs.map((l) => `source:${l}`), ...SLOTS.flatMap((s) => picks[s] ?? [])];
  return ids
    .map((id) => {
      const n = index.byId.get(id)!;
      const text = n.type === "technique" ? `${n.id} ${n.name}` : n.label;
      return `<button type="button" class="chip" data-node="${escapeHtml(id)}" aria-label="Remove ${escapeHtml(text)}">${escapeHtml(text)}${CROSS}</button>`;
    })
    .join("");
}

/** What the graph lights up: everything that fits, or null with nothing picked. */
function fitting(): Set<string> | null {
  if (!hasPicks(picks)) return null;
  const ids = new Set<string>(picks.logs.map((l) => `source:${l}`));
  for (const s of SLOTS) if (picks[s]) ids.add(picks[s]!);
  for (const h of found.hunts) ids.add(h.hunt.id);
  for (const list of [found.techniques, found.actors, found.campaigns]) {
    for (const h of list) if (h.count) ids.add(h.node.id);
  }
  for (const h of found.techniques) for (const t of h.node.tactics) ids.add(`tactic:${t}`);
  return ids;
}

const pickedTactic = () => picks.tactic?.slice("tactic:".length) ?? "";

function render(): void {
  found = trace(graph, index, picks);
  $("said").textContent = describe(index, picks, found);
  const any = hasPicks(picks);
  $("picks").hidden = !any;
  $("picks").innerHTML = any ? `${pickChips()}<button type="button" class="plain" data-clear>Clear all</button>` : "";
  $<HTMLSelectElement>("tactic").value = picks.tactic ?? "";
  $("nHunts").textContent = any ? `${fmt(found.hunts.length)} of ${fmt(graph.stats.hunts)}` : fmt(graph.stats.hunts);
  $("nTechniques").textContent = count(found.techniques.length, "technique");
  $("nActors").textContent = `${fmt(found.actors.length)} of ${fmt(graph.stats.actors)}`;
  $("nCampaigns").textContent = `${fmt(found.campaigns.length)} of ${fmt(graph.stats.campaigns)}`;
  for (const name of Object.keys(SHORT) as ListName[]) fillList(name);
  $("loose").hidden = any || !graph.withoutTechnique.length;
  fillTabs();
  fillAbout();
  drawTies();
  if (mounted) {
    view.showTactic(pickedTactic());
    const rings = new Set([...picks.logs.map((l) => `source:${l}`), ...SLOTS.flatMap((s) => picks[s] ?? [])]);
    view.showFit(fitting(), rings);
  }
}

function setPicks(next: Picks, newest: GraphNode | null): void {
  picks = next;
  // A log source, tactic or contributor has no card, so it leaves the last one up.
  const still = (n: GraphNode | null) => (n && isPicked(n.id) && about(n) ? n : null);
  subject = still(newest) ?? still(subject) ?? newestSubject();
  Object.assign(shown, SHORT);
  const q = picksToQuery(picks);
  if (inGraph) q.set("view", "graph");
  const query = q.toString();
  history.replaceState(history.state, "", query ? `?${query}` : location.pathname);
  render();
}
const newestSubject = () => {
  const id = picks.hunt ?? picks.adversary ?? picks.technique;
  return id ? (index.byId.get(id) ?? null) : null;
};

/** Pick a node, or take the pick off. */
function toggle(id: string): void {
  const node = index.byId.get(id);
  if (!node) return;
  const on = !isPicked(id);
  // On one list at a time, go where the answer is. Logs stay, as people tick several.
  if (on && TABBED.matches && node.type !== "source") tab = node.type === "hunt" ? "actors" : "hunts";
  setPicks(togglePick(picks, node), on ? node : null);
}

/* ── Graph view ───────────────────────────────────────────────────────── */

let loading: Promise<void> | null = null;
function loadD3(): Promise<void> {
  if ("d3" in window) return Promise.resolve();
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = D3.src;
    s.integrity = D3.integrity;
    s.crossOrigin = "anonymous";
    s.onload = () => resolve();
    s.onerror = () => {
      s.remove();
      loading = null;
      reject(new Error("the drawing library was blocked"));
    };
    document.head.append(s);
  });
  return loading;
}

async function setView(graphView: boolean): Promise<void> {
  inGraph = graphView;
  for (const b of $("views").querySelectorAll<HTMLElement>("button")) {
    b.setAttribute("aria-pressed", String((b.dataset.view === "graph") === graphView));
  }
  $("lists").hidden = graphView;
  $("stage").hidden = !graphView;
  document.body.classList.toggle("show-graph", graphView);
  // One card, in whichever view is open.
  if (graphView) $("graphWrap").append($("about"));
  else $("lists").prepend($("about"));
  setPicks(picks, subject);
  if (!graphView || mounted) return;
  $("graphFail").hidden = true;
  try {
    await loadD3();
    // Back on Lists by now: the graph needs its size on screen to lay out.
    if (mounted || !inGraph) return;
    view.mountGraph({
      graph,
      index,
      wrap: $("graphWrap"),
      canvas: $<HTMLCanvasElement>("graph"),
      layers,
      tactic: pickedTactic(),
      onPick: (node) => {
        if (node) toggle(node.id);
        else {
          subject = null;
          fillAbout();
        }
      },
      onHover: showTip,
    });
    mounted = true;
    view.showHeat(heat);
    render();
  } catch (err) {
    $("graphFail").textContent = `The graph didn’t load (${err instanceof Error ? err.message : String(err)}). Press Graph to try again. Lists still works.`;
    $("graphFail").hidden = false;
  }
}

function showTip(n: GraphNode | null, x: number, y: number): void {
  const tip = $("tip");
  tip.hidden = !n;
  if (!n) return;
  const text = summary(n);
  tip.innerHTML = `<b>${escapeHtml(n.label)}</b>${escapeHtml(text.length > 150 ? `${text.slice(0, 148)}…` : text)}`;
  const box = $("graphWrap");
  tip.style.left = `${Math.max(8, Math.min(x + 14, box.clientWidth - tip.offsetWidth - 8))}px`;
  tip.style.top = `${Math.max(8, Math.min(y + 14, box.clientHeight - tip.offsetHeight - 8))}px`;
}

function fillKey(): void {
  const mark = (cls: string, c: string) => `<span class="dot ${cls}" style="--c:var(--${c});padding:0"></span>`;
  const sw = (key: string, text: string, on: boolean, cls = key) =>
    `<button type="button" data-layer="${key}" aria-pressed="${on}">${mark(cls, key === "heat" ? "Embers" : key)}${text}</button>`;
  $("key").innerHTML =
    `<span>${mark("", "Flames")}Flames</span><span>${mark("", "Embers")}Embers</span><span>${mark("", "Alchemy")}Alchemy</span>
     <span>${mark("", "technique")}Techniques, bigger with more hunts</span>` +
    sw("actor", "Actors", layers.actor) +
    sw("campaign", "Campaigns", layers.campaign) +
    sw("source", "Log sources", layers.source) +
    sw("contributor", "Contributors", layers.contributor) +
    sw("heat", "Color techniques by use", heat, "");
}

/* ── Find ─────────────────────────────────────────────────────────────── */

function wireFind(): void {
  const input = $<HTMLInputElement>("find");
  const list = $("findList");
  let matches: GraphNode[] = [];
  let at = -1;
  const mark = () => {
    [...list.children].forEach((li, i) => li.setAttribute("aria-selected", String(i === at)));
    if (at >= 0) {
      input.setAttribute("aria-activedescendant", `find-${at}`);
      list.children[at].scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  };
  const show = () => {
    matches = findNodes(graph, input.value, MATCHES);
    at = -1;
    const open = input.value.trim() !== "";
    list.hidden = !open;
    input.setAttribute("aria-expanded", String(open));
    list.innerHTML = matches.length
      ? matches
          .map(
            (n, i) =>
              `<li role="option" id="find-${i}" data-i="${i}"><b>${escapeHtml(n.label)}</b><span>${escapeHtml(summary(n))}</span></li>`,
          )
          .join("")
      : `<li class="none" role="option" aria-disabled="true">Nothing matches. Try an actor’s name, a technique ID or a word from a hunt.</li>`;
    mark();
  };
  const hide = () => {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };
  const choose = (n: GraphNode | undefined) => {
    if (!n) return;
    input.value = "";
    hide();
    if (!isPicked(n.id)) toggle(n.id);
    if (inGraph && mounted) {
      // Turn on a layer that hides it, then bring it into view.
      if (n.type in layers && !layers[n.type as Layer]) setLayer(n.type as Layer, true);
      view.goTo(n.id);
    }
  };
  input.addEventListener("input", show);
  input.addEventListener("focus", () => input.value.trim() && show());
  input.addEventListener("blur", hide);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!matches.length || list.hidden) return;
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      at = at < 0 && step < 0 ? matches.length - 1 : (at + step + matches.length) % matches.length;
      mark();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!list.hidden) choose(matches[Math.max(0, at)]);
    } else if (e.key === "Escape") {
      hide();
    }
  });
  // Before blur closes the list.
  list.addEventListener("pointerdown", (e) => e.preventDefault());
  list.addEventListener("click", (e) => {
    const li = (e.target as Element).closest<HTMLElement>("[data-i]");
    if (li) choose(matches[Number(li.dataset.i)]);
  });
}

function press(key: string, on: boolean): void {
  $("key").querySelector(`[data-layer="${key}"]`)!.setAttribute("aria-pressed", String(on));
}
function setLayer(layer: Layer, on: boolean): void {
  layers[layer] = on;
  if (mounted) view.showLayer(layer, on);
  press(layer, on);
}

/* ── Start ────────────────────────────────────────────────────────────── */

function wire(): void {
  document.querySelector("main")!.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("button");
    if (!b) return;
    const d = b.dataset;
    if (d.node) {
      const inList = b.classList.contains("row");
      toggle(d.node);
      // The row was redrawn; keep the keyboard where it was.
      if (inList) {
        const again = [...document.querySelectorAll<HTMLElement>(".row")].find((r) => r.dataset.node === d.node && r.offsetParent);
        (again ?? $("said")).focus({ preventScroll: true });
      } else $("said").focus({ preventScroll: true });
    } else if ("clear" in d) {
      setPicks(NO_PICKS, null);
      $("said").focus({ preventScroll: true });
    } else if (d.more) {
      const name = d.more as ListName;
      const from = shown[name];
      shown[name] += MORE;
      fillList(name);
      drawTies();
      $(name).querySelectorAll<HTMLElement>(".row")[from]?.focus({ preventScroll: true });
    } else if (d.tab) {
      tab = d.tab;
      fillTabs();
      $("tabs").querySelector<HTMLElement>(`[data-tab="${tab}"]`)?.focus({ preventScroll: true });
    } else if (d.view) {
      void setView(d.view === "graph");
    } else if ("shut" in d) {
      subject = null;
      fillAbout();
      drawTies();
      $("said").focus({ preventScroll: true });
    } else if (d.layer === "heat") {
      heat = !heat;
      if (mounted) view.showHeat(heat);
      press("heat", heat);
    } else if (d.layer) {
      setLayer(d.layer as Layer, !layers[d.layer as Layer]);
    }
  });
  $<HTMLSelectElement>("tactic").addEventListener("change", (e) => {
    setPicks({ ...picks, tactic: (e.target as HTMLSelectElement).value || null }, null);
  });

  const chain = $("chain");
  const rowAt = (e: Event) => (e.target as Element).closest<HTMLElement>(".row")?.dataset.node ?? null;
  chain.addEventListener("pointerover", (e) => e.pointerType === "mouse" && lightTies(rowAt(e)));
  chain.addEventListener("pointerleave", () => lightTies(null));
  chain.addEventListener("focusin", (e) => (e.target as Element).matches(":focus-visible") && lightTies(rowAt(e)));
  chain.addEventListener("focusout", () => lightTies(null));

  $("zoomIn").addEventListener("click", () => mounted && view.zoomBy(1.5));
  $("zoomOut").addEventListener("click", () => mounted && view.zoomBy(1 / 1.5));
  $("zoomFit").addEventListener("click", () => mounted && view.fitAll());
  new ResizeObserver(drawTies).observe(chain);
  TABBED.addEventListener("change", fillAbout);
  void document.fonts?.ready.then(drawTies);
}

async function init(): Promise<void> {
  try {
    graph = await fetchJson<ContextGraph>("/context-graph.json");
  } catch (err) {
    $("said").textContent = `The library didn’t load (${err instanceof Error ? err.message : String(err)}). Reload the page to try again.`;
    return;
  }
  index = indexGraph(graph);
  const query = new URLSearchParams(location.search);
  picks = picksFromQuery(index, query);

  for (const n of graph.nodes) {
    if (n.type === "tactic") $("tactic").append(new Option(n.label, n.id));
  }
  const loose = graph.withoutTechnique.map((id) => index.byId.get(id) as HuntNode);
  $("looseSaid").textContent = `${count(loose.length, "hunt")} ${loose.length === 1 ? "names" : "name"} no ATT&CK technique, so nothing links ${loose.length === 1 ? "it" : "them"} to an actor`;
  $("looseHunts").innerHTML = `<ul class="rows">${loose.map((hunt) => huntRow({ hunt, techniques: [], reach: 0, named: false })).join("")}</ul>`;
  fillKey();
  wire();
  wireFind();
  if (picks.hunt && TABBED.matches) tab = "actors";
  subject = newestSubject();
  if (query.get("view") === "graph") await setView(true);
  else render();
}

void init();
