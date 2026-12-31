/**
 * The top bar. This module is the ONE copy of its links and markup; vite.config.ts
 * writes it into every page where the page says <!-- site-header -->.
 * Styles: src/styles/site-header.css. Menu and search keys: src/site-header.ts.
 */

/** Where each page puts the bar. */
export const HEADER_SLOT = "<!-- site-header -->";

const PAGES = [
  { href: "home.html", label: "Home" },
  { href: "index.html", label: "Library" },
  { href: "coverage.html", label: "Coverage" },
  { href: "actors.html", label: "Actors" },
  { href: "context-graph.html", label: "Context" },
] as const;

const ELSEWHERE = [
  { href: "https://dispatch.thorcollective.com/", label: "Dispatch" },
  { href: "https://github.com/THORCollective/HEARTH", label: "GitHub" },
] as const;

/** Pages with no link of their own light up the one they belong to. */
const PARENT: Record<string, string> = {
  "graph.html": "coverage.html",
  "coverage-heatmap.html": "coverage.html",
  "digest.html": "index.html",
};

const LIBRARY = "index.html";
const SUBMIT = "submit.html";

/** Every page the bar knows. Building any other page fails, so a new one has to pick its place here. */
export const HEADER_PAGES: readonly string[] = [
  ...PAGES.map((p) => p.href),
  ...Object.keys(PARENT),
  SUBMIT,
];

const icon = (paths: string) =>
  `<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="${paths}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;

// Runs as the bar arrives, so the key is right from the start and nothing shifts.
const KEY_NAME = `if(!/Mac|iPhone|iPad/.test(navigator.platform))document.querySelector("#site-search kbd").textContent="Ctrl K"`;

/** The bar for one page, e.g. renderSiteHeader("actors.html"). */
export function renderSiteHeader(page: string): string {
  if (!HEADER_PAGES.includes(page)) {
    throw new Error(`${page} has no place in the top bar: add it to PAGES or PARENT in src/lib/site-header.ts`);
  }
  const current = (href: string) => {
    if (href === page) return ' aria-current="page"';
    return href === PARENT[page] ? ' aria-current="true"' : "";
  };
  const links = [
    ...PAGES.map((p) => `<a href="${p.href}"${current(p.href)}>${p.label}</a>`),
    // Only shows where the Submit button doesn't fit.
    `<a class="site-bar-narrow" href="${SUBMIT}"${current(SUBMIT)}>Submit a hunt</a>`,
    ...ELSEWHERE.map((p) => `<a href="${p.href}" target="_blank" rel="noopener">${p.label}</a>`),
  ];
  // On its own page a button goes to the box or the form, so it can't reload away what someone typed.
  const search = page === LIBRARY ? "#q" : `${LIBRARY}#q`;
  const submit = page === SUBMIT ? "#ctiForm" : SUBMIT;

  return `<header class="site-bar" id="site-bar"><div class="site-bar-row">
  <a class="site-bar-mark" href="home.html"><span></span>HEARTH</a>
  <button class="site-bar-button" id="site-menu" type="button" aria-label="Menu" aria-expanded="false" aria-controls="site-nav">${icon("M3 5.500h14M3 10h14M3 14.500h14")}</button>
  <nav class="site-bar-nav" id="site-nav" aria-label="HEARTH pages">
    ${links.join("\n    ")}
  </nav>
  <a class="site-bar-button" id="site-search" href="${search}" aria-label="Search hunts" aria-keyshortcuts="Meta+K Control+K">${icon("M13 13l4 4M14.500 8.750a5.750 5.750 0 1 1-11.500 0a5.750 5.750 0 0 1 11.500 0Z")}<span>Search</span><kbd>⌘K</kbd></a>
  <a class="site-bar-button" id="site-submit" href="${submit}"${current(SUBMIT)}>Submit<span>&nbsp;a hunt</span></a>
</div><script>${KEY_NAME}</script></header>`;
}
