import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { build, type Rollup } from "vite";
import { beforeAll, describe, expect, it } from "vitest";
import { HEADER_PAGES, renderSiteHeader } from "../../src/lib/site-header";

/**
 * The bar against the pages the site publishes. Each page once had its own
 * copy, and they drifted apart; these fail instead.
 */
const root = join(__dirname, "../..");
const htmlIn = (dir: string) => readdirSync(join(root, dir)).filter((f) => f.endsWith(".html"));
const PAGES = htmlIn(".");

describe("the built site", () => {
  const built = new Map<string, string>();

  beforeAll(async () => {
    const output = (await build({ root, logLevel: "silent", build: { write: false } })) as Rollup.RollupOutput;
    for (const file of output.output) {
      if (file.type === "asset" && file.fileName.endsWith(".html")) built.set(file.fileName, String(file.source));
    }
  }, 60_000);

  it("has every page, each with a place in the bar", () => {
    expect([...built.keys()].sort()).toEqual([...PAGES].sort());
    expect([...HEADER_PAGES].sort()).toEqual([...PAGES].sort());
    // Files in public/ are copied as they are, so a page there would miss the bar.
    expect(htmlIn("public")).toEqual([]);
  });

  it.each(PAGES)("gives %s the shared bar and no other", (page) => {
    const html = built.get(page) ?? "";
    expect(html).toContain(renderSiteHeader(page));
    expect(html.match(/<header\b/g)).toHaveLength(1);
  });

  it.each(PAGES)("loads the bar's styles before %s shows, and its script", (page) => {
    const head = (built.get(page) ?? "").split("</head>")[0];
    expect(head).toMatch(/<link rel="stylesheet"[^>]+href="\/assets\/site-header-[^"]+\.css"/);
    // On its own, or preloaded for the page's script, which imports it.
    expect(head).toMatch(/(src|rel="modulepreload"[^>]+href)="\/assets\/site-header-[^"]+\.js"/);
  });

  it("links only to pages that exist", () => {
    for (const [, href] of renderSiteHeader("home.html").matchAll(/href="([\w-]+\.html)/g)) {
      expect(existsSync(join(root, href)), href).toBe(true);
    }
  });
});
