import type { Hunt } from "../types/Hunt";
import { isoWeekKey, weekRange } from "./digest";
import { cleanTitle, escapeHtml, splitTitle, titleHtml, whyBullets, whyHtml } from "./library";

/**
 * The home page's Hunt of the week. Nobody picks it by hand: vite.config.ts
 * writes it into home.html when the site builds, which is on every push to main
 * and once a day.
 */

/** Where the hunt goes in home.html. */
export const FEATURED_SLOT = "<!-- hunt-of-the-week -->";

const REPO = "https://github.com/THORCollective/HEARTH/blob/main/";
const DAY_MS = 86_400_000;
/** The Monday the rotation starts from. Earlier picks were typed in by hand. */
const FIRST_WEEK = Date.UTC(2026, 11, 28);
/** About three short reasons, so the card doesn't outgrow its rule. */
const WHY_MAX = 420;

export interface FeaturedPick {
  hunt: Hunt;
  /** Monday of the week it is shown, 00:00 UTC. */
  week: Date;
}

/** A hunt with a detection rule that fired on a recorded attack. See validation/README.md. */
const isTested = (h: Hunt) =>
  h.validation?.status === "validated" && !!h.validation.rule && (h.status ?? "current") === "current";

/**
 * This week's hunt: the newest tested hunt that hasn't had a week yet, or once
 * all have, the one shown longest ago.
 *
 * There is no stored history. It replays every week since FIRST_WEEK, each with
 * only the hunts that were tested before that Monday, so a hunt merged midweek
 * waits its turn instead of replacing the one on show.
 */
export function pickFeaturedHunt(hunts: readonly Hunt[], now = new Date()): FeaturedPick | null {
  const landed = (h: Hunt) => Date.parse(h.created ?? "") || 0;
  const tested = hunts
    .filter(isTested)
    .sort((a, b) => landed(b) - landed(a) || b.id.localeCompare(a.id));
  const testedBefore = (week: number) =>
    tested.filter((h) => landed(h) < week && Date.parse(h.validation?.date ?? "") < week);

  const thisWeek = Math.max(FIRST_WEEK, weekRange(isoWeekKey(now)).start.getTime());
  const lastShown = new Map<string, number>();
  let pick: Hunt | undefined;
  for (let week = FIRST_WEEK; week <= thisWeek; week += 7 * DAY_MS) {
    // Re-testing a rule moves its date. If that leaves a week with none, use them all.
    const ready = testedBefore(week);
    pick = (ready.length ? ready : tested).reduce<Hunt | undefined>(
      (best, h) =>
        !best || (lastShown.get(h.id) ?? 0) < (lastShown.get(best.id) ?? 0) ? h : best,
      undefined,
    );
    if (pick) lastShown.set(pick.id, week);
  }
  return pick ? { hunt: pick, week: new Date(thisWeek) } : null;
}

/** The parts of a Sigma rule that say what it looks for, as written in the file. */
export function sigmaCore(rule: string): string {
  const blocks = rule.split(/^(?=\S)/m);
  return ["logsource", "detection"]
    .map((key) => blocks.find((b) => b.startsWith(`${key}:`)) ?? "")
    .join("")
    .trimEnd();
}

/** Escaped Sigma with its field names marked for color. */
function sigmaHtml(rule: string): string {
  return rule
    .split("\n")
    .map((line) => {
      const m = line.match(/^(\s*(?:- )?)([\w|.-]+:)(.*)$/);
      return m
        ? `${m[1]}<span class="k">${escapeHtml(m[2])}</span>${escapeHtml(m[3])}`
        : escapeHtml(line);
    })
    .join("\n");
}

const tag = (text: string, className = "mute") => `<span class="tag ${className}">${escapeHtml(text)}</span>`;

/** The whole card. `rule` is the hunt's Sigma file; `sourceNames` are its logs, spelled out. */
export function renderFeaturedHunt({ hunt, week }: FeaturedPick, rule: string, sourceNames: string[]): string {
  const [lead, rest] = splitTitle(cleanTitle(hunt.title));
  const size = lead.length > 150 ? "longest" : lead.length > 60 ? "long" : "";
  const why: string[] = [];
  for (const bullet of whyBullets(hunt.why)) {
    if (why.length && why.join("").length + bullet.length > WHY_MAX) break;
    why.push(bullet);
  }
  const day = (d: Date) => d.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
  const dates = `${day(week)} to ${day(new Date(week.getTime() + 6 * DAY_MS))}`;
  // The rest of a title stands alone here, so start it like a sentence, unless it starts with a name.
  const more = rest.replace(/^[a-z](?=[a-z]* )/, (c) => c.toUpperCase());
  return `<div class="feature">
          <div class="left">
            <span class="stamp">Hunt of the week · ${dates}</span>
            <h3${size && ` class="${size}"`}>${titleHtml(lead)}</h3>
            <div class="by">${escapeHtml(hunt.id)} by <b>${escapeHtml(hunt.submitter?.name || "Unknown")}</b></div>
            ${more && `<p>${titleHtml(more)}</p>`}
            <ul>${why.map((w) => `<li>${whyHtml(w)}</li>`).join("")}</ul>
            <div class="tags">${tag(hunt.category, "flame")}${(hunt.techniques ?? []).slice(0, 4).map((t) => tag(t)).join("")}</div>
            <a class="btn primary" href="index.html?hunt=${encodeURIComponent(hunt.id)}">Open full hunt →</a>
          </div>
          <div class="right">
            <h5>Detection rule · Sigma</h5>
            <pre tabindex="0">${sigmaHtml(sigmaCore(rule))}</pre>
            <p class="tested">This rule fired on a recorded attack. Every hunt of the week has one that did. <a href="${REPO}${escapeHtml(hunt.validation?.rule ?? "")}" target="_blank" rel="noopener">See the full rule</a></p>
            <h5>Logs that help</h5>
            <div class="tags">${sourceNames.map((s) => tag(s)).join("")}</div>
          </div>
        </div>`;
}
