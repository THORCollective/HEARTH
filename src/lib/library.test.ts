import { describe, expect, it } from "vitest";
import type { Hunt } from "../types/Hunt";
import {
  filterLibrary,
  queryWords,
  sortLibrary,
  splitTitle,
  tacticCounts,
  titleHtml,
  toLibraryHunt,
  whyBullets,
  whyHtml,
  type LibraryFilters,
} from "./library";

const TACTICS = ["Execution", "Stealth", "Discovery"];

function hunt(over: Partial<Hunt> = {}) {
  return toLibraryHunt(
    {
      id: "H001",
      category: "Flames",
      title: "A plain title",
      tactic: "Execution",
      notes: "",
      tags: [],
      techniques: ["T1059.001"],
      data_source_categories: ["endpoint"],
      submitter: { name: "Alice", link: "https://x.com/alicehunts" },
      why: "",
      references: "",
      file_path: "Flames/H001.md",
      created: "2026-01-01T00:00:00Z",
      ...over,
    },
    new Map([["T1190", new Set(["network" as const])]]),
    TACTICS,
    (id) => (id === "web_proxy" ? "Web proxy" : id),
  );
}

const none: LibraryFilters = { query: "", category: "", tactic: "", sources: [] };

describe("splitTitle", () => {
  it("splits at the first colon, dash or sentence", () => {
    expect(splitTitle("A backdoor that ships no payload: C# arrives later")).toEqual([
      "A backdoor that ships no payload:",
      "C# arrives later",
    ]);
    expect(splitTitle("The firmware upgrade that reinstalls - a trojanized tar")).toEqual([
      "The firmware upgrade that reinstalls",
      "a trojanized tar",
    ]);
    expect(splitTitle("Baseline VPC peering in AWS. Then look for changes")).toEqual([
      "Baseline VPC peering in AWS.",
      "Then look for changes",
    ]);
  });

  it("leaves titles whole when the break is too early, too late or an abbreviation", () => {
    for (const title of [
      "Note: short lead",
      `${"long words ".repeat(12)}: too late to be a headline`,
      "Deviations from normal, e.g. unauthorized peering",
      "Looking in HKCU\\Console for C:\\Users paths",
    ]) {
      expect(splitTitle(title)).toEqual([title, ""]);
    }
  });
});

describe("toLibraryHunt", () => {
  it("keeps only real tactics", () => {
    expect(hunt({ tactic: "Stealth, Multiple, Execution (TA0002)" }).tactics).toEqual([
      "Stealth",
      "Execution",
    ]);
  });

  it("falls back to ATT&CK for data sources and says so", () => {
    const h = hunt({ data_source_categories: [], techniques: ["T1190"] });
    expect(h.sources).toEqual(["network"]);
    expect(h.sourcesFromAttack).toBe(true);
    expect(hunt().sourcesFromAttack).toBe(false);
  });

  it("only links contributors over https", () => {
    expect(hunt().contributorUrl).toBe("https://x.com/alicehunts");
    for (const link of ["", "www.example.com/a", "javascript:alert(1)"]) {
      expect(hunt({ submitter: { name: "Bob", link } }).contributorUrl).toBe("");
    }
  });
});

describe("filterLibrary", () => {
  const hunts = [
    hunt({ id: "H001", title: "Kerberos tickets", tactic: "Stealth" }),
    hunt({ id: "B001", category: "Embers", title: "Kerberos baseline", data_source_categories: ["web_proxy"] }),
    hunt({ id: "M001", category: "Alchemy", title: "Beacon scoring", techniques: ["T1071.004"], tags: ["Sysmon"] }),
  ];
  const ids = (f: Partial<LibraryFilters>, except?: "category" | "tactic" | "sources") =>
    filterLibrary(hunts, { ...none, ...f }, except).map((h) => h.id);

  it("needs every search word, in any field", () => {
    expect(ids({ query: "kerberos" })).toEqual(["H001", "B001"]);
    expect(ids({ query: "KERBEROS embers" })).toEqual(["B001"]);
    expect(ids({ query: "T1071" })).toEqual(["M001"]);
    expect(ids({ query: "@alicehunts beacon" })).toEqual(["M001"]);
    expect(ids({ query: "sysmon" })).toEqual(["M001"]);
    expect(ids({ query: "web proxy" })).toEqual(["B001"]);
    expect(ids({ query: "kerberos beacon" })).toEqual([]);
  });

  it("matches any chosen data source", () => {
    expect(ids({ sources: ["web_proxy"] })).toEqual(["B001"]);
    expect(ids({ sources: ["web_proxy", "endpoint"] })).toEqual(["H001", "B001", "M001"]);
  });

  it("can leave one filter out, for that control's own counts", () => {
    expect(ids({ category: "Embers", tactic: "Stealth" })).toEqual([]);
    expect(ids({ category: "Embers", tactic: "Stealth" }, "category")).toEqual(["H001"]);
    expect(ids({ category: "Embers", tactic: "Stealth" }, "tactic")).toEqual(["B001"]);
  });

  it("counts each tactic by category", () => {
    const counts = tacticCounts(hunts, TACTICS);
    expect(counts.get("Execution")).toEqual({ Flames: 0, Embers: 1, Alchemy: 1 });
    expect(counts.get("Stealth")).toEqual({ Flames: 1, Embers: 0, Alchemy: 0 });
    expect(counts.get("Discovery")).toEqual({ Flames: 0, Embers: 0, Alchemy: 0 });
  });
});

describe("sortLibrary", () => {
  it("sorts by date, not by ID number, across categories", () => {
    const hunts = [
      hunt({ id: "H500", created: "2026-10-01T00:00:00Z" }),
      hunt({ id: "B088", category: "Embers", created: "2026-12-28T00:00:00Z" }),
      hunt({ id: "H616", created: "2026-12-28T00:00:00Z" }),
    ];
    expect(sortLibrary(hunts, "newest").map((h) => h.id)).toEqual(["H616", "B088", "H500"]);
    expect(sortLibrary(hunts, "oldest").map((h) => h.id)).toEqual(["H500", "B088", "H616"]);
  });
});

describe("whyBullets", () => {
  it("returns one string per bullet and joins wrapped lines", () => {
    expect(whyBullets("- First\n  continues\n\n* Second")).toEqual(["First continues", "Second"]);
    expect(whyBullets("Just a paragraph")).toEqual(["Just a paragraph"]);
    expect(whyBullets("")).toEqual([]);
  });
});

describe("titleHtml and whyHtml", () => {
  it("escapes hunt text, inside and outside code", () => {
    expect(titleHtml('/proc/<pid> & "x"')).toBe("/proc/&lt;pid&gt; &amp; &quot;x&quot;");
    expect(titleHtml("run `<img src=x>`")).toBe("run <code>&lt;img src=x&gt;</code>");
    expect(whyHtml("**<script>** and *<b>*")).toBe(
      "<strong>&lt;script&gt;</strong> and <em>&lt;b&gt;</em>",
    );
  });

  it("marks search words literally, never as a pattern or markup", () => {
    expect(titleHtml("a.b axb", queryWords("a.b"))).toBe("<mark>a.b</mark> axb");
    expect(titleHtml("R&D amp", queryWords("amp"))).toBe("R&amp;D <mark>amp</mark>");
    expect(titleHtml("x<y", queryWords("<"))).toBe("x<mark>&lt;</mark>y");
  });

  it("keeps an unpaired backtick and drops link syntax", () => {
    expect(titleHtml("a ` b")).toBe("a ` b");
    expect(whyHtml("see [[H266]] and [docs](https://example.com)")).toBe("see H266 and docs");
  });

  it("leaves markdown-looking text inside code alone, and still bolds around code", () => {
    expect(whyHtml("Match `[a-z](foo)`")).toBe("Match <code>[a-z](foo)</code>");
    expect(whyHtml("Use `**/*.dll` and **important**")).toBe(
      "Use <code>**/*.dll</code> and <strong>important</strong>",
    );
    expect(whyHtml("As in `[[H166]]`")).toBe("As in <code>[[H166]]</code>");
    expect(whyHtml("**`x` is bold**")).toBe("<strong><code>x</code> is bold</strong>");
  });
});
