import type {
  DataSourceCategoryId,
  Hunt,
  HuntCategory,
  HuntValidation,
} from "../types/Hunt";
import { huntDataSources, type TechniqueIndex } from "./datasources";
import { canonicalTactics } from "./site-stats";

/** Data behind the library page (index.html). DOM/Vite-free; see src/library.ts for the page. */

export const CATEGORIES: HuntCategory[] = ["Flames", "Embers", "Alchemy"];

export type SortKey = "newest" | "oldest" | "az" | "za";

export interface LibraryHunt {
  id: string;
  category: HuntCategory;
  title: string;
  /** The title's front half, shown as the headline, and the remainder. */
  lead: string;
  rest: string;
  tactics: string[];
  techniques: string[];
  sources: DataSourceCategoryId[];
  /** Sources came from the hunt's ATT&CK techniques, not its own frontmatter. */
  sourcesFromAttack: boolean;
  contributor: string;
  contributorUrl: string;
  created: string;
  filePath: string;
  why: string[];
  validation?: HuntValidation;
  /** Lowercased text the search box matches against. */
  haystack: string;
}

export interface LibraryFilters {
  query: string;
  category: HuntCategory | "";
  tactic: string;
  /** Show hunts that use ANY of these. */
  sources: DataSourceCategoryId[];
}

export type FilterName = "category" | "tactic" | "sources";

const TECHNIQUE_RE = /^T\d{4}([._]\d{3})?$/;
const LEAD_MIN = 14;
const LEAD_MAX = 120;

/** Drop the few markdown marks titles carry. Backticks stay; they render as code. */
export function cleanTitle(title: string): string {
  return title
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\*\*/g, "")
    .replace(/_"([^"]*)"_/g, '"$1"');
}

/**
 * Split a long title at its first colon, dash or sentence end, so the front
 * half can be the headline. Nothing is reworded: a colon or full stop stays
 * with the lead, and only a separating dash is dropped.
 */
export function splitTitle(title: string): [lead: string, rest: string] {
  const breaks = /(:|\.| [-\u2013\u2014]) /g;
  let m: RegExpExecArray | null;
  while ((m = breaks.exec(title))) {
    if (m.index > LEAD_MAX) break;
    if (m.index < LEAD_MIN) continue;
    if (/\b(e\.g|i\.e|vs|etc)$/.test(title.slice(0, m.index))) continue;
    const mark = m[1] === ":" || m[1] === "." ? m[1] : "";
    return [title.slice(0, m.index) + mark, title.slice(breaks.lastIndex)];
  }
  return [title, ""];
}

/** A hunt's markdown "why" list as one string per bullet. */
export function whyBullets(why: string): string[] {
  const out: string[] = [];
  for (const line of why.split("\n")) {
    if (!line.trim()) continue;
    const bullet = line.match(/^\s*[-*]\s+(.*)/);
    if (bullet) out.push(bullet[1].trim());
    else if (out.length === 0) out.push(line.trim());
    else out[out.length - 1] += ` ${line.trim()}`;
  }
  return out;
}

export function toLibraryHunt(
  hunt: Hunt,
  index: TechniqueIndex,
  tacticNames: string[],
  sourceLabel: (id: DataSourceCategoryId) => string,
): LibraryHunt {
  const title = cleanTitle(hunt.title);
  const [lead, rest] = splitTitle(title);
  const tactics = canonicalTactics(hunt.tactic, tacticNames);
  const techniques = (
    hunt.techniques?.length
      ? hunt.techniques
      : hunt.tags.filter((t) => TECHNIQUE_RE.test(t))
  ).map((t) => t.replace("_", "."));
  const { categories: sources, origin } = huntDataSources(hunt, index);
  const contributor = hunt.submitter?.name || "Unknown";
  const contributorUrl = hunt.submitter?.link ?? "";
  // The last path segment is the contributor's handle on X, GitHub or LinkedIn.
  const handle = contributorUrl.replace(/\/+$/, "").split("/").pop() ?? "";
  return {
    id: hunt.id,
    category: hunt.category,
    title,
    lead,
    rest,
    tactics,
    techniques,
    sources,
    sourcesFromAttack: origin === "attack",
    contributor,
    contributorUrl: /^https:\/\//.test(contributorUrl) ? contributorUrl : "",
    created: hunt.created ?? "",
    filePath: hunt.file_path,
    why: whyBullets(hunt.why || hunt.notes || ""),
    validation: hunt.validation,
    haystack: [
      hunt.id,
      hunt.category,
      title.replace(/`/g, ""),
      contributor,
      handle && `@${handle}`,
      ...tactics,
      ...techniques,
      ...sources.map(sourceLabel),
      ...hunt.tags,
    ]
      .join(" ")
      .toLowerCase(),
  };
}

export function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * Hunts passing every filter. Pass `except` to leave one filter out, which
 * gives a control the counts for the choices it offers.
 *
 * Every search word must appear. This is narrower than searchHunts() in
 * hunt-search.ts, which ranks partial matches for the MCP server; here the
 * list keeps the order the reader picked.
 */
export function filterLibrary(
  hunts: readonly LibraryHunt[],
  f: LibraryFilters,
  except?: FilterName,
): LibraryHunt[] {
  const words = queryWords(f.query);
  return hunts.filter(
    (h) =>
      (except === "category" || !f.category || h.category === f.category) &&
      (except === "tactic" || !f.tactic || h.tactics.includes(f.tactic)) &&
      (except === "sources" ||
        f.sources.length === 0 ||
        h.sources.some((s) => f.sources.includes(s))) &&
      words.every((w) => h.haystack.includes(w)),
  );
}

function idNumber(id: string): number {
  return parseInt(id.replace(/\D/g, ""), 10) || 0;
}

/**
 * Newest and oldest go by the date a hunt landed. IDs count up separately per
 * category (H616 and B088 landed together), so they only break ties.
 */
export function sortLibrary(
  hunts: readonly LibraryHunt[],
  sort: SortKey,
): LibraryHunt[] {
  const time = (h: LibraryHunt) => Date.parse(h.created) || 0;
  const newest = (a: LibraryHunt, b: LibraryHunt) =>
    time(b) - time(a) || idNumber(b.id) - idNumber(a.id);
  const compare: Record<SortKey, (a: LibraryHunt, b: LibraryHunt) => number> = {
    newest,
    oldest: (a, b) => newest(b, a),
    az: (a, b) => a.title.localeCompare(b.title),
    za: (a, b) => b.title.localeCompare(a.title),
  };
  return [...hunts].sort(compare[sort]);
}

export type CategoryCounts = Record<HuntCategory, number>;

/** Hunts per tactic, split by category: the heights of the flames. */
export function tacticCounts(
  hunts: readonly LibraryHunt[],
  tacticNames: string[],
): Map<string, CategoryCounts> {
  const counts = new Map<string, CategoryCounts>(
    tacticNames.map((t) => [t, { Flames: 0, Embers: 0, Alchemy: 0 }]),
  );
  for (const h of hunts) {
    for (const t of h.tactics) {
      const c = counts.get(t);
      if (c) c[h.category] += 1;
    }
  }
  return counts;
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Escaped text with `code` kept as code and the search words marked. */
export function titleHtml(text: string, words: string[] = []): string {
  const find = words.length
    ? new RegExp(
        `(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
        "gi",
      )
    : null;
  const mark = (s: string) =>
    find
      ? s
          .split(find)
          .map((p, i) => (i % 2 ? `<mark>${escapeHtml(p)}</mark>` : escapeHtml(p)))
          .join("")
      : escapeHtml(s);
  return text
    .split("`")
    .map((p, i, parts) => {
      if (i % 2 === 0) return mark(p);
      // An odd backtick out has no partner, so it is just a character.
      return i < parts.length - 1 ? `<code>${mark(p)}</code>` : "`" + mark(p);
    })
    .join("");
}

/** titleHtml plus the bold, emphasis and links that "why" bullets use. */
export function whyHtml(text: string, words: string[] = []): string {
  // Set code aside first: a regex or glob in it can look like a link or bold.
  // Bold still runs over the whole line, since it often wraps code.
  const code: string[] = [];
  return text
    .replace(/`[^`]*`/g, (span) => `\uE000${code.push(span) - 1}\uE001`)
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .split(/(\uE000\d+\uE001)/)
    .map((part, i) => (i % 2 ? part : titleHtml(part, words)))
    .join("")
    .replace(
      /(^|[\s(\u201c])\*([^*\s](?:[^*]*[^*\s])?)\*(?!\*)/g,
      "$1<em>$2</em>",
    )
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\uE000(\d+)\uE001/g, (_, n: string) => titleHtml(code[Number(n)], words));
}
