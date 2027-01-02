import { describe, expect, it } from "vitest";
import type { Hunt } from "../types/Hunt";
import { pickFeaturedHunt, renderFeaturedHunt, sigmaCore } from "./featured-hunt";

const hunt = (id: string, created: string, extra: Partial<Hunt> = {}): Hunt => ({
  id,
  category: "Flames",
  title: `Hunt ${id}`,
  tactic: "Execution",
  notes: "",
  tags: [],
  techniques: ["T1059"],
  submitter: { name: "Ada", link: "" },
  why: "- Because.",
  references: "",
  file_path: `Flames/${id}.md`,
  created,
  validation: { status: "validated", date: created.slice(0, 10), rule: `validation/${id}.yml` },
  ...extra,
});

const A = hunt("H001", "2026-10-01T00:00:00Z");
const B = hunt("H002", "2026-11-01T00:00:00Z");
const C = hunt("H003", "2026-12-01T00:00:00Z");
const on = (day: string) => new Date(`${day}T12:00:00Z`);
const picks = (hunts: Hunt[], days: string[]) => days.map((d) => pickFeaturedHunt(hunts, on(d))?.hunt.id);

describe("pickFeaturedHunt", () => {
  it("gives each tested hunt a week, newest first, then starts again", () => {
    expect(picks([A, B, C], ["2026-12-28", "2027-01-04", "2027-01-11", "2027-01-18"])).toEqual([
      "H003", "H002", "H001", "H003",
    ]);
  });

  it("holds one hunt from Monday to Sunday and dates it to the Monday", () => {
    expect(picks([A, B, C], ["2027-01-04", "2027-01-07", "2027-01-10"])).toEqual(["H002", "H002", "H002"]);
    expect(pickFeaturedHunt([A], on("2027-01-10"))?.week.toISOString()).toBe("2027-01-04T00:00:00.000Z");
  });

  it("makes a hunt merged midweek wait, then shows it ahead of older ones", () => {
    const midweek = hunt("H004", "2027-01-06T09:00:00Z");
    expect(picks([A, B, C, midweek], ["2027-01-04", "2027-01-08", "2027-01-11", "2027-01-18"])).toEqual([
      "H002", "H002", "H004", "H001",
    ]);
  });

  it("skips hunts without a tested rule, and retired ones", () => {
    const untested = hunt("H005", "2026-12-20T00:00:00Z", { validation: { status: "untested", date: "2026-12-20" } });
    const retired = hunt("H006", "2026-12-20T00:00:00Z", { status: "retired" });
    expect(picks([A, untested, retired], ["2026-12-28"])).toEqual(["H001"]);
    expect(pickFeaturedHunt([untested, retired], on("2026-12-28"))).toBeNull();
  });

  it("still has a hunt after every rule is re-tested in one go", () => {
    const retested = [A, B].map((h) => ({
      ...h,
      validation: { ...h.validation!, date: "2027-02-03" },
    }));
    expect(pickFeaturedHunt(retested, on("2027-02-03"))).not.toBeNull();
  });
});

const RULE = `title: A rule
logsource:
  product: windows
detection:
  selection:
  - Image|endswith: \\x.exe
  condition: selection
level: high
hearth:
  hunt: H001
`;

describe("renderFeaturedHunt", () => {
  it("shows only what the rule looks for", () => {
    expect(sigmaCore(RULE)).toBe(
      "logsource:\n  product: windows\ndetection:\n  selection:\n  - Image|endswith: \\x.exe\n  condition: selection",
    );
  });

  it("links to the hunt itself and to its rule", () => {
    const html = renderFeaturedHunt({ hunt: A, week: on("2027-01-04") }, RULE, ["Endpoint Logs"]);
    expect(html).toContain('href="index.html?hunt=H001"');
    expect(html).toContain("/blob/main/validation/H001.yml");
    expect(html).toContain("Hunt of the week · Jan 4 to Jan 10");
  });

  it("escapes what contributors wrote", () => {
    const bad = hunt("H001", "2026-10-01T00:00:00Z", {
      title: "<img src=x onerror=alert(1)>",
      why: "- <script>alert(1)</script>",
      submitter: { name: "<b>x", link: "" },
    });
    const html = renderFeaturedHunt({ hunt: bad, week: on("2027-01-04") }, "detection:\n  a: <svg onload=x>", ["<i>"]);
    for (const raw of ["<img src=x", "<script>alert", "<svg onload", "<i>", "<b>x"]) expect(html).not.toContain(raw);
    expect(html).toContain("&lt;script&gt;alert");
  });
});
