import type { Hunt } from "./types/Hunt";
import type { MitreMatrix } from "./types/Mitre";
import { gapSubmitUrl } from "./lib/coverage";
import {
  buildCoverageMapData,
  CATEGORY_ORDER,
  clusterRadius,
  dotPositions,
  LABEL_GAP,
  packCircles,
  partnersOf,
  wrapLabel,
  type CoverageMapData,
  type MapTactic,
  type MapTechnique,
  type PackItem,
  type Point,
} from "./lib/coverage-map";
import { cleanTitle, escapeHtml, splitTitle, titleHtml } from "./lib/library";

/** Below this the details open in the dialog, not beside the map. Matches graph.html. */
const NARROW = window.matchMedia("(max-width: 1180px)");
const SVG_NS = "http://www.w3.org/2000/svg";

/** Distance between neighbouring dots, before scaling. */
const DOT_GAP = 4;
/** Smallest circle: 24px across, so each one can be tapped. */
const MIN_RADIUS = 12;
const LABEL_LINE = 16;
/** Room for a tactic's heading above its circles. Matches .region in graph.html. */
const HEADING = 68;
const PARTNERS = 6;
const HUNTS_SHOWN = 8;

/** One drawing of a technique. A technique in three tactics is drawn three times. */
interface Coal {
  technique: MapTechnique;
  tactic: string;
  el: SVGGElement;
  at: Point;
  visible: boolean;
}

let data: CoverageMapData;
let coals: Coal[] = [];
/** Tactic shortname, or "" for all of them. */
let tactic = "";
let picked: Coal | null = null;
let drawnWidth = 0;
/** The panel is on the list of gaps, its resting state. */
let gapsShown = false;

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`graph.html is missing #${id}`);
  return el as T;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const tacticName = (shortname: string) =>
  data.tactics.find((t) => t.shortname === shortname)?.name ?? "";
/** "90 Flames, 14 Embers, 10 Alchemy": the dot colors in words. */
const split = (t: MapTechnique) =>
  CATEGORY_ORDER.map((c) => [t.hunts.filter((h) => h.category === c).length, c] as const)
    .filter(([n]) => n > 0)
    .map(([n, c]) => `${n} ${c}`)
    .join(", ");
const dialog = () => $<HTMLDialogElement>("dialog");
const baseRadius = (t: MapTechnique) =>
  clusterRadius(t.hunts.length, DOT_GAP, t.hunts.length ? 10 : 8);

/* ── Drawing ──────────────────────────────────────────────────────────── */

function coalHtml(t: MapTechnique): string {
  const dots = dotPositions(t.hunts.length, DOT_GAP);
  const r = baseRadius(t);
  // A tiny line with round ends is a dot, so each category is one path.
  const paths = CATEGORY_ORDER.map((category) => {
    const d = t.hunts
      .map((h, i) =>
        h.category === category ? `M${dots[i].x.toFixed(1)} ${dots[i].y.toFixed(1)}h.01` : "",
      )
      .join("");
    return d && `<path class="${category}" d="${d}"/>`;
  }).join("");
  return `<g class="body"><circle class="hit"/><circle class="bed" r="${r}"/>${paths}<circle class="halo" r="${r + 2}"/></g><text aria-hidden="true"></text>`;
}

function buildCoals(): void {
  const map = $("map");
  map.innerHTML = `<div id="regions"></div><svg role="group" aria-label="Techniques. Use the arrow keys to move between them."><g id="ties"></g><g id="coals"></g></svg><div class="tip" id="tip" hidden></div>`;
  const layer = map.querySelector("#coals")!;
  coals = data.tactics.flatMap((t) =>
    t.techniques.map((technique) => {
      const el = document.createElementNS(SVG_NS, "g");
      el.setAttribute("class", technique.hunts.length ? "coal" : "coal gap");
      el.setAttribute("role", "button");
      el.setAttribute("tabindex", "-1");
      el.setAttribute("aria-pressed", "false");
      el.setAttribute(
        "aria-label",
        `${technique.name}, ${technique.id}, ${split(technique) || "no hunt yet"}, in ${t.name}`,
      );
      el.innerHTML = coalHtml(technique);
      layer.appendChild(el);
      return { technique, tactic: t.shortname, el, at: { x: 0, y: 0 }, visible: false };
    }),
  );
}

/** The page's own label font, so the boxes that keep labels apart are the right size. */
function textMeasure(): (s: string) => number {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return (s) => s.length * 7.4;
  ctx.font = '500 13px Geist, ui-sans-serif, system-ui, sans-serif';
  return (s) => ctx.measureText(s).width;
}

/** Place every circle for the current tactic and width. */
function layout(): void {
  const map = $("map");
  const width = map.clientWidth;
  drawnWidth = width;
  const shown = tactic ? data.tactics.filter((t) => t.shortname === tactic) : data.tactics;
  const phone = width < 560;
  const between = phone ? 16 : 26;
  const columns = tactic ? 1 : Math.max(width < 300 ? 1 : 2, Math.floor(width / 236));
  const column = (width - between * (columns - 1)) / columns;
  const scale = tactic ? (phone ? 1.2 : 1.6) : 1;
  const measure = textMeasure();
  const labelMax = Math.min(column, tactic && !phone ? 128 : 104);

  for (const c of coals) c.visible = false;
  const headings: string[] = [];
  let y = 0;
  for (let i = 0; i < shown.length; i += columns) {
    let rowHeight = 0;
    shown.slice(i, i + columns).forEach((t, col) => {
      const x = col * (column + between);
      const top = y + (tactic ? 0 : HEADING);
      rowHeight = Math.max(rowHeight, placeTactic(t, x, top, column));
      if (!tactic) headings.push(headingHtml(t, x, y, column));
    });
    y += rowHeight + (tactic ? 0 : HEADING + 28);
  }

  const focused = document.activeElement?.closest<HTMLElement>(".region")?.dataset.tactic;
  $("regions").innerHTML = headings.join("");
  if (focused) $("regions").querySelector<HTMLElement>(`[data-tactic="${focused}"]`)?.focus();
  const svg = map.querySelector("svg")!;
  svg.setAttribute("height", String(Math.ceil(y)));
  for (const c of coals) c.el.style.display = c.visible ? "" : "none";
  setTabStops();
  drawPicked();

  function placeTactic(t: MapTactic, x: number, top: number, w: number): number {
    const lines = new Map<string, string[]>();
    const items: PackItem[] = t.techniques.map((technique, rank) => {
      const r = Math.max(MIN_RADIUS, baseRadius(technique) * scale);
      // With one tactic open every name fits. On the full map, name the busiest few.
      const named = tactic || (rank < (phone ? 3 : 4) && technique.hunts.length > 2);
      if (!named) return { id: technique.id, r };
      const label = wrapLabel(technique.name, labelMax, measure);
      lines.set(technique.id, label);
      const size = { w: Math.max(...label.map(measure)) + 2, h: label.length * LABEL_LINE };
      return { id: technique.id, r, label: size };
    });
    const packed = packCircles(items, w);
    for (const item of items) {
      const c = coals.find((k) => k.tactic === t.shortname && k.technique.id === item.id);
      const spot = packed.spots.get(item.id);
      if (!c || !spot) continue;
      c.visible = true;
      c.at = { x: x + spot.x, y: top + spot.y };
      c.el.style.transform = `translate(${c.at.x}px,${c.at.y}px)`;
      c.el.querySelector<SVGGElement>(".body")!.setAttribute("transform", `scale(${scale})`);
      c.el.querySelector(".hit")!.setAttribute("r", String(item.r / scale));
      c.el.querySelector("text")!.innerHTML = (lines.get(item.id) ?? [])
        .map(
          (s, i) =>
            `<tspan x="0" y="${item.r + LABEL_GAP + 12 + i * LABEL_LINE}">${escapeHtml(s)}</tspan>`,
        )
        .join("");
    }
    return packed.height;
  }
}

function headingHtml(t: MapTactic, x: number, y: number, w: number): string {
  return `<button type="button" class="region" data-tactic="${escapeHtml(t.shortname)}" style="left:${x}px;top:${y}px;width:${w}px"><b>${escapeHtml(t.name)}</b><span>${t.covered} of ${t.techniques.length} hunted</span><span class="sr">. Open this tactic</span></button>`;
}

/** Light the picked technique and tie it to the ones the same hunts also name. */
function drawPicked(): void {
  const ties = $("map").querySelector("#ties")!;
  $("map").classList.toggle("picked", !!picked);
  for (const c of coals) {
    const on = c.technique === picked?.technique;
    c.el.classList.toggle("on", on);
    c.el.classList.remove("with");
    c.el.setAttribute("aria-pressed", String(on));
  }
  ties.innerHTML = "";
  if (!picked) return;
  const from = picked.at;
  const far = (c: Coal) => Math.hypot(c.at.x - from.x, c.at.y - from.y);
  ties.innerHTML = partnersOf(picked.technique, data, PARTNERS)
    .map(({ technique, shared }) => {
      // Drawn in several tactics: tie to the nearest one.
      const to = coals
        .filter((c) => c.visible && c.technique === technique)
        .sort((a, b) => far(a) - far(b))[0];
      if (!to) return "";
      to.el.classList.add("with");
      const mid = { x: (from.x + to.at.x) / 2, y: (from.y + to.at.y) / 2 };
      const bend = 0.16;
      const cx = mid.x + (to.at.y - from.y) * bend;
      const cy = mid.y - (to.at.x - from.x) * bend;
      const width = Math.min(7, 1.5 + Math.sqrt(shared));
      return `<path class="tie" stroke-width="${width.toFixed(1)}" d="M${from.x} ${from.y}Q${cx} ${cy} ${to.at.x} ${to.at.y}"/>`;
    })
    .join("");
}

function drawIntro(): void {
  const rest = data.unplaced.length;
  $("summary").innerHTML =
    `Each dot is a hunt, and a hunt sits on every ATT&amp;CK technique it names. <b>${data.placed} of ${data.hunts} hunts</b> are here` +
    (rest
      ? ` (<button type="button" class="textlink" id="unplaced">${rest} ${rest === 1 ? "names" : "name"} no technique</button>)`
      : "") +
    `, reaching <b>${data.covered} of ${data.techniques.size} techniques</b>, or ${data.coveredWithSubs} of ${data.totalWithSubs} with sub-techniques.`;
  $("key").innerHTML =
    CATEGORY_ORDER.map((c) => `<li><i class="${c}"></i>${c}</li>`).join("") +
    `<li><i class="ring"></i>No hunt yet <b>${data.gaps.length}</b></li>`;
}

function drawCrumb(): void {
  const t = data.tactics.find((x) => x.shortname === tactic);
  $("crumb").hidden = !t;
  $("crumb").innerHTML = t
    ? `<button type="button" class="btn" id="all">All tactics</button><h2 tabindex="-1">${escapeHtml(t.name)}</h2><p>${t.covered} of ${t.techniques.length} techniques hunted</p>`
    : "";
}

/* ── Details ──────────────────────────────────────────────────────────── */

const techniqueButton = (t: MapTechnique, note: string) =>
  `<li><button type="button" data-technique="${escapeHtml(t.id)}">${escapeHtml(t.name)}<small>${escapeHtml(note)}</small></button></li>`;

function huntRow(h: Hunt): string {
  const [lead] = splitTitle(cleanTitle(h.title));
  return `<li><a href="index.html?hunt=${encodeURIComponent(h.id)}"><svg class="i ${h.category}" aria-hidden="true"><use href="#${h.category}"/></svg><span>${titleHtml(lead.replace(/:$/, ""))}</span><small>${escapeHtml(h.id)}</small></a></li>`;
}

function gapsHtml(): string {
  const open = data.tactics.filter((t) => !tactic || t.shortname === tactic);
  const gaps = (t: MapTactic) => t.techniques.filter((x) => x.hunts.length === 0);
  const total = new Set(open.flatMap(gaps)).size;
  if (total === 0) {
    return `<h2 class="title">Every technique here has a hunt</h2><p class="more">Pick one to see its hunts and which sub-techniques are still open.</p>`;
  }
  return `<h2 class="title">${count(total, "technique")} with no hunt yet</h2><p class="more">Submit the first hunt for one of these, or pick any circle on the map to see its hunts.</p>${open
    .filter((t) => gaps(t).length > 0)
    .map(
      (t) =>
        `${tactic ? "" : `<h3>${escapeHtml(t.name)}</h3>`}<ul class="list">${gaps(t)
          .map((x) => techniqueButton(x, x.id))
          .join("")}</ul>`,
    )
    .join("")}`;
}

function unplacedHtml(): string {
  return `<h2 class="title">${count(data.unplaced.length, "hunt")} not on the map</h2><p class="more">They name no technique from the current ATT&amp;CK matrix, so there is no circle to put them in.</p><ul class="list hunts">${data.unplaced.map(huntRow).join("")}</ul>`;
}

function techniqueHtml(t: MapTechnique, allHunts = false): string {
  const attack = `<a href="https://attack.mitre.org/techniques/${t.id}/" target="_blank" rel="noopener">${t.id}</a>`;
  const head = `<h2 class="title">${escapeHtml(t.name)}</h2><p class="more">${attack} in ${escapeHtml(t.tactics.map(tacticName).join(", "))}</p>`;
  const subs = t.subs.length
    ? `<h3>${t.subs.filter((s) => s.count > 0).length} of ${count(t.subs.length, "sub-technique")} hunted</h3><ul class="list">${[...t.subs]
        .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
        .map(
          (s) =>
            `<li><span class="plain">${escapeHtml(s.name)}<small>${s.count ? count(s.count, "hunt") : "No hunt yet"}</small></span></li>`,
        )
        .join("")}</ul>`
    : "";
  if (t.hunts.length === 0) {
    return `${head}<p class="more">No hunt looks for this yet.</p><div class="acts"><a class="btn go" href="${escapeHtml(gapSubmitUrl(t.id))}">Submit a hunt</a></div>${subs}`;
  }
  const newest = [...t.hunts].sort(
    (a, b) => (Date.parse(b.created ?? "") || 0) - (Date.parse(a.created ?? "") || 0),
  );
  const rows = allHunts ? newest : newest.slice(0, HUNTS_SHOWN);
  const more =
    rows.length < newest.length
      ? `<div class="acts"><button type="button" class="btn" data-all="${escapeHtml(t.id)}">Show all ${newest.length} hunts</button></div>`
      : "";
  const partners = partnersOf(t, data, PARTNERS);
  return `${head}<h3>${count(t.hunts.length, "hunt")}${rows.length < newest.length ? ", newest first" : ""}</h3><ul class="list hunts">${rows.map(huntRow).join("")}</ul>${more}${
    partners.length
      ? `<h3>Often hunted together with</h3><ul class="list">${partners
          .map((p) => techniqueButton(p.technique, count(p.shared, "hunt")))
          .join("")}</ul>`
      : ""
  }${subs}`;
}

/** Beside the map on a wide screen, in the dialog on a narrow one. */
function showDetails(html: string): void {
  if (NARROW.matches) {
    $("sheet").innerHTML = html;
    const title = $("sheet").querySelector("h2");
    title?.setAttribute("id", "sheet-title");
    title?.setAttribute("tabindex", "-1");
    // When one technique replaces another here, the button that was pressed is gone.
    if (dialog().open) title?.focus();
    else dialog().showModal();
    dialog().scrollTop = 0;
  } else {
    $("panel").innerHTML = html;
    $("panel").scrollTop = 0;
    gapsShown = false;
  }
}

/** What the panel holds when nothing is picked. On a narrow screen it sits under the map. */
function showGaps(): void {
  $("panel").innerHTML = gapsHtml();
  $("panel").scrollTop = 0;
  gapsShown = true;
}

/* ── Picking and moving ───────────────────────────────────────────────── */

function writeUrl(push = false): void {
  const url = new URL(window.location.href);
  if (tactic) url.searchParams.set("tactic", tactic);
  else url.searchParams.delete("tactic");
  if (picked) url.searchParams.set("t", picked.technique.id);
  else url.searchParams.delete("t");
  if (url.href === window.location.href) return;
  if (push) history.pushState({}, "", url);
  else history.replaceState({}, "", url);
}

function pick(c: Coal): void {
  picked = c;
  $("tip").hidden = true;
  setTabStops();
  drawPicked();
  showDetails(techniqueHtml(c.technique));
  const n = c.technique.hunts.length;
  $("live").textContent = `${c.technique.name}, ${n ? count(n, "hunt") : "no hunt yet"}`;
  writeUrl();
}

function unpick(): void {
  if (!picked && gapsShown) return;
  picked = null;
  drawPicked();
  showGaps();
  writeUrl();
}

/** Pick by ID, from a list or a link. Opens the full map when this tactic lacks it. */
function pickById(id: string, push: boolean): void {
  const find = () => coals.find((c) => c.visible && c.technique.id === id);
  if (!data.techniques.has(id)) return;
  if (!find()) {
    setTactic("");
    // Followed from an open tactic: let Back return there.
    if (push) writeUrl(true);
  }
  const c = find();
  if (!c) return;
  pick(c);
  if (!NARROW.matches) c.el.scrollIntoView({ block: "nearest" });
}

function setTactic(next: string): void {
  tactic = next;
  picked = null;
  $("tip").hidden = true;
  drawCrumb();
  layout();
  showGaps();
}

function openTactic(next: string): void {
  const from = tactic;
  setTactic(next);
  writeUrl(true);
  const top = $("crumb").hidden ? $("map") : $("crumb");
  if (top.getBoundingClientRect().top < 0) top.scrollIntoView({ block: "start" });
  // The button that was pressed is gone, so take the keyboard to what replaced it.
  const target = next
    ? $("crumb").querySelector<HTMLElement>("h2")
    : $("regions").querySelector<HTMLElement>(`[data-tactic="${from}"]`);
  target?.focus({ preventScroll: !!next });
}

/** One Tab stop per tactic; the arrow keys reach the rest. */
function setTabStops(): void {
  const seen = new Set<string>();
  for (const c of [...coals].sort((a, b) => Number(b === picked) - Number(a === picked))) {
    const first = c.visible && !seen.has(c.tactic);
    if (first) seen.add(c.tactic);
    c.el.setAttribute("tabindex", first ? "0" : "-1");
  }
}

function neighbour(from: Coal, key: string): Coal | undefined {
  const [ux, uy] =
    { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[key] ?? [0, 0];
  let best: Coal | undefined;
  let bestCost = Infinity;
  for (const c of coals) {
    if (!c.visible || c === from) continue;
    const dx = c.at.x - from.at.x;
    const dy = c.at.y - from.at.y;
    const ahead = dx * ux + dy * uy;
    const aside = Math.abs(dx * uy) + Math.abs(dy * ux);
    if (ahead <= 0 || ahead < aside * 0.6) continue;
    const cost = ahead + aside * 2;
    if (cost < bestCost) {
      best = c;
      bestCost = cost;
    }
  }
  return best;
}

function showTip(c: Coal): void {
  const tip = $("tip");
  const n = c.technique.hunts.length;
  tip.innerHTML = `<b>${escapeHtml(c.technique.name)}</b><span>${c.technique.id}, ${n ? count(n, "hunt") : "no hunt yet"}${n ? `<br>${split(c.technique)}` : ""}</span>`;
  tip.hidden = false;
  const box = c.el.querySelector(".body")!.getBoundingClientRect();
  const map = $("map").getBoundingClientRect();
  const left = box.left + box.width / 2 - map.left - tip.offsetWidth / 2;
  const above = box.top - map.top - tip.offsetHeight - 8;
  tip.style.left = `${Math.max(0, Math.min(left, map.width - tip.offsetWidth))}px`;
  tip.style.top = `${above + map.top < 0 ? box.bottom - map.top + 8 : above}px`;
}

function setupMap(): void {
  const map = $("map");
  const coalAt = (e: Event) => {
    const el = (e.target as Element).closest?.(".coal");
    return el ? coals.find((c) => c.el === el) : undefined;
  };
  map.addEventListener("click", (e) => {
    const heading = (e.target as Element).closest<HTMLElement>("[data-tactic]");
    if (heading) return openTactic(heading.dataset.tactic ?? "");
    const c = coalAt(e);
    if (!c || c === picked) unpick();
    else pick(c);
  });
  map.addEventListener("keydown", (e) => {
    const c = coalAt(e);
    if (!c) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (c === picked) return unpick();
      pick(c);
      if (!NARROW.matches) $("panel").focus();
      return;
    }
    if (!e.key.startsWith("Arrow")) return;
    e.preventDefault();
    neighbour(c, e.key)?.el.focus();
  });
  map.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const c = coalAt(e);
    if (c) showTip(c);
    else $("tip").hidden = true;
  });
  map.addEventListener("pointerleave", () => ($("tip").hidden = true));
  map.addEventListener("focusin", (e) => {
    const c = coalAt(e);
    if (c?.el.matches(":focus-visible")) showTip(c);
  });
  map.addEventListener("focusout", () => ($("tip").hidden = true));

  let settle = 0;
  new ResizeObserver(() => {
    window.clearTimeout(settle);
    settle = window.setTimeout(() => {
      // Opening a tactic changes only the height; just a new width needs a new layout.
      if (map.clientWidth !== drawnWidth) layout();
    }, 120);
  }).observe(map);
  // Closing the dialog lets go of the technique, so the whole map is lit again.
  dialog().addEventListener("close", () => {
    if (NARROW.matches && !dialog().open) unpick();
  });
  setPanelStop();
  NARROW.addEventListener("change", () => {
    dialog().close();
    setPanelStop();
    if (picked && !NARROW.matches) showDetails(techniqueHtml(picked.technique));
    // A pick has no panel to show in here, and resizing shouldn't open the dialog.
    else unpick();
  });
}

/** The panel scrolls, and so needs a Tab stop, only beside the map. */
function setPanelStop(): void {
  $("panel").setAttribute("tabindex", NARROW.matches ? "-1" : "0");
}

function setupPage(): void {
  const nav = $("nav");
  const menu = $("menu");
  const toggleNav = (open: boolean) => {
    nav.classList.toggle("open", open);
    menu.setAttribute("aria-expanded", String(open));
  };
  menu.addEventListener("click", () => toggleNav(!nav.classList.contains("open")));
  $("back").addEventListener("click", () => dialog().close());

  document.addEventListener("click", (e) => {
    const target = e.target as Element;
    const technique = target.closest<HTMLElement>("[data-technique]")?.dataset.technique;
    const all = target.closest<HTMLElement>("[data-all]")?.dataset.all;
    if (technique) {
      pickById(technique, true);
      if (!NARROW.matches) $("panel").focus({ preventScroll: true });
    } else if (all) {
      const t = data.techniques.get(all);
      if (!t) return;
      const inside = dialog().open ? $("sheet") : $("panel");
      inside.innerHTML = techniqueHtml(t, true);
      inside.querySelector("h2")?.setAttribute("id", "sheet-title");
      // The button is gone; carry on from the first hunt it added.
      inside.querySelectorAll<HTMLElement>(".hunts a")[HUNTS_SHOWN]?.focus();
    } else if (target.closest("#all")) {
      openTactic("");
    } else if (target.closest("#unplaced")) {
      unpick();
      showDetails(unplacedHtml());
      if (!NARROW.matches) $("panel").focus();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || dialog().open) return;
    if (document.getElementById("tip")) $("tip").hidden = true;
    if (nav.classList.contains("open")) {
      toggleNav(false);
      menu.focus();
    } else if (data) {
      const from = picked?.el ?? document.getElementById("unplaced");
      const fromPanel = !gapsShown && $("panel").contains(document.activeElement);
      unpick();
      if (fromPanel) from?.focus();
    }
  });
}

/* ── Start ────────────────────────────────────────────────────────────── */

async function fetchJson<T>(url: string): Promise<T> {
  // no-cache: data files live at fixed paths, so revalidate to avoid stale data after a deploy.
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return (await res.json()) as T;
}

/** ?tactic=execution opens a tactic and ?t=T1059 picks a technique, as on the heatmap. */
function applyLink(): void {
  const params = new URLSearchParams(window.location.search);
  const wanted = params.get("tactic") ?? "";
  if (dialog().open) dialog().close();
  setTactic(data.tactics.some((t) => t.shortname === wanted) ? wanted : "");
  const technique = params.get("t")?.split(".")[0];
  if (technique) pickById(technique, false);
}

async function init(): Promise<void> {
  setupPage();
  let hunts: Hunt[];
  let matrix: MitreMatrix;
  try {
    [hunts, matrix] = await Promise.all([
      fetchJson<Hunt[]>("/hunts-data.json"),
      fetchJson<MitreMatrix>("/mitre-matrix.json"),
    ]);
  } catch (err) {
    console.error("[coverage-map] load failed", err);
    $("map").innerHTML = `<p class="note"><b>The hunts didn\u2019t load</b>Reload the page to try again.</p>`;
    return;
  }
  data = buildCoverageMapData(hunts, matrix);
  drawIntro();
  buildCoals();
  $("panel").hidden = false;
  applyLink();
  setupMap();
  // Circles glide when a tactic opens, but not into place on arrival. Reading a
  // position first makes the browser settle them where they are.
  void $("map").getBoundingClientRect();
  $("map").classList.add("moves");
  window.addEventListener("popstate", applyLink);
  // Labels are measured in the page's font, so measure again once it has arrived.
  void document.fonts?.ready.then(() => layout());
}

void init();
