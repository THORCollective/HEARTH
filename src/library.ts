import type { DataSourceCategoryId, Hunt, HuntCategory } from "./types/Hunt";
import {
  buildTechniqueIndex,
  type DatasourceMapping,
  type TechniqueIndex,
} from "./lib/datasources";
import {
  CATEGORIES,
  escapeHtml,
  filterLibrary,
  queryWords,
  sortLibrary,
  tacticCounts,
  titleHtml,
  toLibraryHunt,
  whyHtml,
  type LibraryFilters,
  type LibraryHunt,
  type SortKey,
} from "./lib/library";
import type { SiteStats } from "./lib/site-stats";

const REPO = "https://github.com/THORCollective/HEARTH/blob/main/";
const PAGE_SIZE = 80;
/** Below this the reading panel is hidden and a hunt opens in the dialog. Matches index.html. */
const NARROW = window.matchMedia("(max-width: 1180px)");

const CATEGORY_NOTE: Record<HuntCategory, string> = {
  Flames: "hypothesis-driven",
  Embers: "baseline and explore",
  Alchemy: "model-assisted",
};

const SOURCE_LABELS: Record<DataSourceCategoryId, string> = {
  endpoint: "Endpoint",
  windows: "Windows",
  network: "Network",
  cloud: "Cloud",
  identity: "Identity",
  email: "Email",
  web_proxy: "Web proxy",
  application: "Application",
  macos: "macOS",
  appliance: "Appliance",
};
const sourceLabel = (id: DataSourceCategoryId) => SOURCE_LABELS[id] ?? id;

/** Tactic names too long for a flame's column. */
const SHORT_TACTIC: Record<string, string> = {
  Reconnaissance: "Recon",
  "Resource Development": "Resource dev.",
  "Privilege Escalation": "Privilege esc.",
  "Command and Control": "Command & control",
};

/** Flame outlines, drawn upward from y=0 to about y=-108 and scaled by count. */
const FLAME_SHAPES = {
  Flames:
    "M-23 0C-29 -26 -15 -42 -12 -62 -6 -56 -5 -50 -4 -42 4 -58 -2 -84 7 -108 9 -84 27 -62 24 -24 23 -12 21 -5 18 0Z",
  core: "M-11 0C-14 -16 -5 -26 -3 -42 6 -30 11 -18 9 0Z",
  Embers:
    "M-14 0C-16 -40 -13 -72 -9 -90 -5 -100 -2 -92 0 -86 3 -102 8 -108 11 -88 14 -68 16 -36 14 0Z",
  Alchemy: "M-10 0C-15 -34 -4 -58 2 -108 6 -70 16 -36 10 0Z",
} as const;
type FlamePart = keyof typeof FLAME_SHAPES;

const filters: LibraryFilters = { query: "", category: "", tactic: "", sources: [] };
let sort: SortKey = "newest";
let selected = "";
let hunts: LibraryHunt[] = [];
let tacticNames: string[] = [];
let rows: LibraryHunt[] = [];
let rowsShown = 0;
/** False until the hunts load, so nothing redraws over the loading or error message. */
let ready = false;

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`index.html is missing #${id}`);
  return el as T;
}

const icon = (c: HuntCategory) =>
  `<svg class="i ${c}" aria-hidden="true"><use href="#${c}"/></svg>`;
const plural = (n: number, category: string) =>
  `${n} ${category ? `${category} ` : ""}${n === 1 ? "hunt" : "hunts"}`;
const buttons = (id: string) =>
  $(id).querySelectorAll<HTMLButtonElement>("button");
const longClass = (h: LibraryHunt) => (h.lead.length > 110 ? " long" : "");

/* ── Controls ─────────────────────────────────────────────────────────── */

function buildControls(sources: DataSourceCategoryId[]): void {
  const fire = $("fire");
  fire.style.setProperty("--tactics", String(tacticNames.length));
  fire.innerHTML = tacticNames
    .map((t) => {
      const paths = (Object.keys(FLAME_SHAPES) as FlamePart[])
        .map(
          (part) =>
            `<path data-part="${part}" d="${FLAME_SHAPES[part]}" fill="url(#g${part})" style="transform:scale(1,0)"/>`,
        )
        .join("");
      return `<button type="button" data-tactic="${escapeHtml(t)}" aria-pressed="false" title="${escapeHtml(t)}"><svg viewBox="-42 -112 84 112" preserveAspectRatio="xMidYMax meet" aria-hidden="true">${paths}</svg><span class="n"></span><span class="sr"> hunts in </span><span class="l">${escapeHtml(SHORT_TACTIC[t] ?? t)}</span></button>`;
    })
    .join("");

  $("types").innerHTML =
    `<button type="button" data-category="" aria-pressed="true">All <small></small></button>` +
    CATEGORIES.map(
      (c) =>
        `<button type="button" data-category="${c}" aria-pressed="false" style="--c:var(--${c})" title="${c}: ${CATEGORY_NOTE[c]} hunts">${icon(c)}${c} <small></small></button>`,
    ).join("");

  $("sources").insertAdjacentHTML(
    "beforeend",
    sources
      .map(
        (s) =>
          `<button type="button" class="chip" data-source="${escapeHtml(s)}" aria-pressed="false">${escapeHtml(sourceLabel(s))} <small></small></button>`,
      )
      .join(""),
  );
}

function drawFire(): void {
  const counts = tacticCounts(filterLibrary(hunts, filters, "tactic"), tacticNames);
  const tallest = Math.max(1, ...[...counts.values()].flatMap((c) => Object.values(c)));
  $("fire").classList.toggle("has", filters.tactic !== "");
  for (const button of buttons("fire")) {
    const tactic = button.dataset.tactic ?? "";
    const c = counts.get(tactic);
    if (!c) continue;
    button.setAttribute("aria-pressed", String(filters.tactic === tactic));
    const n = button.querySelector(".n");
    if (n) n.textContent = String(c.Flames + c.Embers + c.Alchemy);
    for (const path of button.querySelectorAll<SVGPathElement>("path")) {
      path.style.transform = flameTransform(path.dataset.part as FlamePart, c, tallest);
    }
  }
}

/** Height is the count on one shared scale; width only eases with it, so small fires stay visible. */
function flameTransform(
  part: FlamePart,
  counts: Record<HuntCategory, number>,
  tallest: number,
): string {
  const orange = part === "core" || part === "Flames";
  const count = part === "core" ? counts.Flames : counts[part];
  if (count === 0) return "scale(0,0)";
  const height = count / tallest;
  const alone = filters.category === part;
  const shift = alone || orange ? 0 : part === "Embers" ? -17 : 20;
  const width = orange ? 0.62 + 0.38 * Math.sqrt(height) : alone ? 1.5 : 0.8;
  return `translate(${shift}px,0) scale(${width},${Math.max(height, 0.05)})`;
}

function drawCounts(): void {
  const byCategory = filterLibrary(hunts, filters, "category");
  for (const button of buttons("types")) {
    const c = button.dataset.category ?? "";
    button.setAttribute("aria-pressed", String(filters.category === c));
    setCount(button, c ? byCategory.filter((h) => h.category === c).length : byCategory.length);
  }
  const bySource = filterLibrary(hunts, filters, "sources");
  for (const button of buttons("sources")) {
    const s = button.dataset.source as DataSourceCategoryId;
    button.setAttribute("aria-pressed", String(filters.sources.includes(s)));
    setCount(button, bySource.filter((h) => h.sources.includes(s)).length);
  }
}

function setCount(button: HTMLElement, n: number): void {
  const small = button.querySelector("small");
  if (small) small.textContent = String(n);
}

function drawSummary(): void {
  const parts = [
    filters.query.trim() && `matching \u201c${filters.query.trim()}\u201d`,
    filters.tactic && `in ${filters.tactic}`,
    filters.sources.length > 0 && `using ${filters.sources.map(sourceLabel).join(" or ")} logs`,
  ].filter(Boolean);
  const count = plural(rows.length, filters.category);
  $("summary").hidden = parts.length === 0 && !filters.category;
  $("summary-text").innerHTML = `<b>${count}</b> ${escapeHtml(parts.join(", "))}`;
  $("live").textContent = count;
}

/* ── List and reading panel ───────────────────────────────────────────── */

function rowHtml(h: LibraryHunt): string {
  const words = queryWords(filters.query);
  const extra = h.techniques.length - 1;
  // When a tactic is picked, show that one, not whichever the hunt lists first.
  const tactic = h.tactics.includes(filters.tactic) ? filters.tactic : h.tactics[0];
  const valid =
    h.validation?.status === "validated"
      ? ` <span class="valid" title="Its detection rule fired on a recorded attack">Validated</span>`
      : "";
  return `<li><button type="button" class="row" data-id="${escapeHtml(h.id)}" aria-current="${h.id === selected}">
<span class="id">${icon(h.category)}<span>${escapeHtml(h.id)}</span><span class="sr">${h.category}</span></span>
<span class="tt"><span class="lead${longClass(h)}">${titleHtml(h.lead, words)}${valid}</span>${h.rest ? `<span class="rest">${titleHtml(h.rest, words)}</span>` : ""}</span>
<span class="meta"><b>${escapeHtml(tactic ?? "Several tactics")}</b><span class="t">${escapeHtml(h.techniques[0] ?? "No technique")}${extra > 0 ? ` +${extra}` : ""}</span><span class="by">${escapeHtml(h.contributor)}</span></span>
</button></li>`;
}

/** Add the next page of rows. All of them at once is slow to lay out on a phone. */
function showMoreRows(): void {
  if (rowsShown >= rows.length) return;
  const next = rows.slice(rowsShown, rowsShown + PAGE_SIZE);
  $("list").insertAdjacentHTML("beforeend", next.map(rowHtml).join(""));
  rowsShown += next.length;
}

function link(url: string, label: string, className = ""): string {
  return `<a${className ? ` class="${className}"` : ""} href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(label)}</a>`;
}

function detailHtml(h: LibraryHunt | undefined): string {
  if (!h) return `<p class="more">Pick a hunt to read it here.</p>`;
  const words = queryWords(filters.query);
  const added = h.created
    ? `, ${new Date(h.created).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`
    : "";
  const facts: [string, string][] = [
    ["Tactic", escapeHtml(h.tactics.join(", ")) || "Several"],
    [
      "Technique",
      h.techniques
        .map((t) => link(`https://attack.mitre.org/techniques/${t.replace(".", "/")}/`, t, "t"))
        .join(""),
    ],
    [
      "Logs",
      escapeHtml(h.sources.map(sourceLabel).join(", ")) +
        (h.sourcesFromAttack ? " (from ATT&amp;CK)" : ""),
    ],
    [
      "By",
      (h.contributorUrl ? link(h.contributorUrl, h.contributor) : escapeHtml(h.contributor)) + added,
    ],
    ["Tested", validationHtml(h)],
  ];
  return `<div class="kind ${h.category}">${icon(h.category)}${h.category}, ${CATEGORY_NOTE[h.category]}<span>${escapeHtml(h.id)}</span></div>
<h2 class="title${longClass(h)}">${titleHtml(h.lead, words)}</h2>${h.rest ? `<p class="more">${titleHtml(h.rest, words)}</p>` : ""}
<div class="acts">${link(REPO + h.filePath, "Open full hunt", "btn go")}<button type="button" class="btn" data-copy="${escapeHtml(h.id)}">Copy ID</button></div>
<dl>${facts.filter(([, html]) => html).map(([k, html]) => `<dt>${k}</dt><dd>${html}</dd>`).join("")}</dl>
${h.why.length ? `<h3>Why this hunt</h3><ul class="why" style="--c:var(--${h.category})">${h.why.map((w) => `<li>${whyHtml(w, words)}</li>`).join("")}</ul>` : ""}`;
}

function validationHtml(h: LibraryHunt): string {
  const v = h.validation;
  if (!v) return "";
  if (v.status !== "validated") return "Not yet, against public attack recordings";
  const rule = v.rule ? link(REPO + v.rule, "Its Sigma rule") : "Its Sigma rule";
  return `${rule} fired on a recorded attack`;
}

const dialog = () => $<HTMLDialogElement>("dialog");

function select(id: string): void {
  selected = id;
  for (const row of $("list").querySelectorAll<HTMLElement>(".row")) {
    row.setAttribute("aria-current", String(row.dataset.id === id));
  }
  const panel = $("panel");
  panel.innerHTML = detailHtml(hunts.find((h) => h.id === id));
  panel.scrollTop = 0;
}

function openDialog(): void {
  $("sheet").innerHTML = detailHtml(hunts.find((h) => h.id === selected));
  $("sheet").querySelector("h2")?.setAttribute("id", "sheet-title");
  dialog().showModal();
  dialog().scrollTop = 0;
}

/* ── Drawing and events ───────────────────────────────────────────────── */

function draw(): void {
  rows = sortLibrary(filterLibrary(hunts, filters), sort);
  drawFire();
  drawCounts();
  drawSummary();
  rowsShown = 0;
  $("list").innerHTML = rows.length
    ? ""
    : `<li class="none"><b>No hunts match</b>Remove a filter or try a shorter search.</li>`;
  if (!rows.some((h) => h.id === selected)) selected = rows[0]?.id ?? "";
  showMoreRows();
  select(selected);
}

/** Redraw, then bring the top of the new list back into view if it was scrolled past. */
function refilter(): void {
  draw();
  const top = $("results").offsetTop - $("bar").offsetHeight;
  if (window.scrollY > top) window.scrollTo(0, top);
}

function setQuery(q: string): void {
  filters.query = q;
  if (ready) refilter();
}

function onButton(id: string, handle: (button: HTMLButtonElement) => void): void {
  $(id).addEventListener("click", (e) => {
    const button = (e.target as Element).closest("button");
    if (button) handle(button);
  });
}

function setupFilters(): void {
  const search = $<HTMLInputElement>("q");
  // Browsers refill both on reload and Back, and people type before the data lands.
  filters.query = search.value;
  sort = $<HTMLSelectElement>("sort").value as SortKey;

  onButton("fire", (b) => {
    const t = b.dataset.tactic ?? "";
    filters.tactic = filters.tactic === t ? "" : t;
    refilter();
  });
  onButton("types", (b) => {
    const c = (b.dataset.category ?? "") as HuntCategory | "";
    filters.category = filters.category === c ? "" : c;
    refilter();
  });
  onButton("sources", (b) => {
    const s = b.dataset.source as DataSourceCategoryId;
    filters.sources = filters.sources.includes(s)
      ? filters.sources.filter((x) => x !== s)
      : [...filters.sources, s];
    refilter();
  });
  search.addEventListener("input", () => setQuery(search.value));
  $("sort").addEventListener("change", (e) => {
    sort = (e.target as HTMLSelectElement).value as SortKey;
    refilter();
  });
  $("clear").addEventListener("click", () => {
    Object.assign(filters, { query: "", category: "", tactic: "", sources: [] });
    search.value = "";
    refilter();
    // On touch screens focusing would pop the keyboard over the list.
    if (window.matchMedia("(hover: hover)").matches) search.focus();
  });
}

function setupList(): void {
  $("list").addEventListener("click", (e) => {
    const row = (e.target as Element).closest<HTMLElement>(".row");
    if (!row) return;
    select(row.dataset.id ?? "");
    if (NARROW.matches) openDialog();
    // detail 0 is the keyboard or a screen reader. The panel comes after the
    // whole list in tab order, so take them there.
    else if (e.detail === 0) $("panel").focus();
  });
  $("list").addEventListener("keydown", (e) => {
    const row = (e.target as Element).closest<HTMLElement>(".row");
    if (!row) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const item = row.parentElement;
    const next = (e.key === "ArrowDown" ? item?.nextElementSibling : item?.previousElementSibling)
      ?.querySelector<HTMLElement>(".row");
    if (!next) return;
    e.preventDefault();
    next.focus();
    select(next.dataset.id ?? "");
  });
  $("panel").addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    const list = $("list");
    // A linked hunt can be further down than the rows drawn so far.
    (
      list.querySelector<HTMLElement>('.row[aria-current="true"]') ??
      list.querySelector<HTMLElement>(".row")
    )?.focus();
  });
  $("back").addEventListener("click", () => dialog().close());
  new IntersectionObserver(
    ([entry]) => {
      if (entry.isIntersecting) showMoreRows();
    },
    { rootMargin: "900px" },
  ).observe($("list-end"));
}

function setupPage(): void {
  const nav = $("nav");
  const menu = $("menu");
  const search = $<HTMLInputElement>("q");
  const toggleNav = (open: boolean) => {
    nav.classList.toggle("open", open);
    menu.setAttribute("aria-expanded", String(open));
  };
  menu.addEventListener("click", () => toggleNav(!nav.classList.contains("open")));

  document.addEventListener("click", (e) => {
    const button = (e.target as Element).closest<HTMLElement>("[data-copy]");
    const id = button?.dataset.copy;
    if (!button || !id) return;
    navigator.clipboard.writeText(id).then(
      () => (button.textContent = `Copied ${id}`),
      () => (button.textContent = `Copy it by hand: ${id}`),
    );
  });

  // "/" and Cmd/Ctrl+K go to search. Escape closes the menu or clears the search.
  document.addEventListener("keydown", (e) => {
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName ?? "");
    const shortcut = (e.metaKey || e.ctrlKey) && e.key === "k";
    if (shortcut || (e.key === "/" && !typing)) {
      e.preventDefault();
      if (!dialog().open) search.focus();
    }
    if (e.key !== "Escape") return;
    if (nav.classList.contains("open")) {
      toggleNav(false);
      menu.focus();
    } else if (search.value && !dialog().open) {
      search.value = "";
      setQuery("");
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

/** For the extras: the library still works without them. */
async function fetchOptional<T>(url: string): Promise<T | null> {
  try {
    return await fetchJson<T>(url);
  } catch (err) {
    console.error("[library] optional data failed", err);
    return null;
  }
}

/** ?hunt=<id> opens one hunt (Actors and Digest link here); ?category=Flames filters (Home does). */
function applyLink(): void {
  const params = new URLSearchParams(window.location.search);
  const category = CATEGORIES.find((c) => c === params.get("category"));
  if (category) filters.category = category;
  const hunt = hunts.find((h) => h.id === params.get("hunt"));
  if (!hunt) return;
  selected = hunt.id;
  // The linked hunt wins over a search the browser refilled.
  filters.query = "";
  $<HTMLInputElement>("q").value = "";
  if (filters.category && filters.category !== hunt.category) filters.category = "";
}

async function init(): Promise<void> {
  setupPage();
  let raw: Hunt[];
  let mapping: DatasourceMapping | null;
  let stats: SiteStats | null;
  try {
    [raw, mapping, stats] = await Promise.all([
      fetchJson<Hunt[]>("/hunts-data.json"),
      fetchOptional<DatasourceMapping>("/datasource-mapping.json"),
      fetchOptional<SiteStats>("/site-stats.json"),
    ]);
  } catch (err) {
    console.error("[library] load failed", err);
    $("list").innerHTML = `<li class="none"><b>The hunts didn\u2019t load</b>Reload the page to try again.</li>`;
    return;
  }

  // site-stats.json has the real tactics in ATT&CK order. Without it, use the hunts' own.
  tacticNames =
    stats?.tacticNames ??
    [...new Set(raw.flatMap((h) => h.tactic.split(",").map((t) => t.trim())))]
      .filter((t) => t && t !== "Multiple")
      .sort();
  const index: TechniqueIndex = mapping ? buildTechniqueIndex(mapping) : new Map();
  hunts = raw.map((h) => toLibraryHunt(h, index, tacticNames, sourceLabel));
  $("count").textContent = stats
    ? `${stats.hunts} hunts from ${stats.contributors} contributors. `
    : `${plural(hunts.length, "")}. `;

  buildControls(
    mapping?.categories.map((c) => c.id) ??
      (Object.keys(SOURCE_LABELS) as DataSourceCategoryId[]),
  );
  setupFilters();
  applyLink();
  // Reading a size makes the browser lay out the zero-height flames, so the first draw animates.
  void $("fire").offsetWidth;
  ready = true;
  draw();
  setupList();
  centerFire();
  if (new URLSearchParams(window.location.search).get("hunt") === selected && NARROW.matches) {
    openDialog();
  }
}

/** On narrow screens the flames scroll sideways; start where the fire is tallest. */
function centerFire(): void {
  const fire = $("fire");
  const tallest = [...buttons("fire")].sort(
    (a, b) => Number(b.querySelector(".n")?.textContent) - Number(a.querySelector(".n")?.textContent),
  )[0];
  if (!tallest) return;
  fire.scrollLeft =
    tallest.offsetLeft - fire.offsetLeft - (fire.clientWidth - tallest.offsetWidth) / 2;
}

void init();
