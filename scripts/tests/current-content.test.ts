import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { build, type Rollup } from "vite";
import { beforeAll, describe, expect, it } from "vitest";
import { pickFeaturedHunt } from "../../src/lib/featured-hunt";
import { fillFacts } from "../../src/lib/page-facts";
import type { Hunt } from "../../src/types/Hunt";

/**
 * The pages' numbers and the Hunt of the week against the library itself. They
 * were once typed in by hand and went months out of date.
 */
const root = join(__dirname, "../..");
const data = (name: string) => JSON.parse(readFileSync(join(root, "public", name), "utf8"));
const hunts: Hunt[] = data("hunts-data.json");

describe("the built pages", () => {
  const built = new Map<string, string>();

  beforeAll(async () => {
    const output = (await build({ root, logLevel: "silent", build: { write: false } })) as Rollup.RollupOutput;
    for (const file of output.output) {
      if (file.type === "asset" && file.fileName.endsWith(".html")) built.set(file.fileName, String(file.source));
    }
  }, 60_000);

  it("quotes the library's and ATT&CK's real numbers", () => {
    expect(built.get("home.html")).toContain(`checking ${hunts.length} hunts`);
    expect(built.get("coverage.html")).toContain(`>${data("mitre-matrix.json").techniques.length} techniques<`);
  });

  it("leaves nothing unfilled and no old year behind", () => {
    const year = new Date().getUTCFullYear();
    for (const [page, html] of built) {
      expect(html, page).not.toMatch(/\{\{|<!-- hunt-of-the-week -->/);
      for (const [, y] of html.matchAll(/(?:©|&#169;) (\d{4})/g)) expect(Number(y), page).toBe(year);
    }
  });

  it("features a real hunt, with a link that opens it", () => {
    const id = built.get("home.html")?.match(/class="btn primary" href="index\.html\?hunt=(\w+)"/)?.[1];
    expect(hunts.map((h) => h.id)).toContain(id);
  });
});

it("has the rule file for every hunt that can be featured in the next year", () => {
  const monday = Date.UTC(2026, 11, 28);
  for (let w = 0; w < 52; w++) {
    const rule = pickFeaturedHunt(hunts, new Date(monday + w * 7 * 86_400_000))?.hunt.validation?.rule ?? "";
    expect(existsSync(join(root, rule)), rule).toBe(true);
  }
});

it("fails the build on a fact that doesn't exist", () => {
  expect(fillFacts("{{ hunts }} hunts", { hunts: 3 }, "x.html")).toBe("3 hunts");
  expect(() => fillFacts("{{ hutns }}", { hunts: 3 }, "x.html")).toThrow(/hutns/);
});

it("keeps typed-in counts off the pages", () => {
  for (const page of readdirSync(root).filter((f) => f.endsWith(".html"))) {
    const text = readFileSync(join(root, page), "utf8");
    expect(text.match(/(?:>|\s)\d{2,}\+? (?:hunts|techniques|hypotheses)\b/g), page).toBeNull();
  }
});
