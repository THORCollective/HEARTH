import { describe, expect, it } from "vitest";
import { HEADER_PAGES, renderSiteHeader } from "./site-header";

/** href of whatever the bar marks as current. */
const current = (page: string) =>
  [...renderSiteHeader(page).matchAll(/href="([^"]+)" aria-current="(\w+)"/g)].map((m) => `${m[1]} ${m[2]}`);

describe("renderSiteHeader", () => {
  it("marks the page you're on", () => {
    expect(current("home.html")).toEqual(["home.html page"]);
    expect(current("actors.html")).toEqual(["actors.html page"]);
    expect(current("context-graph.html")).toEqual(["context-graph.html page"]);
  });

  it("marks the parent of a page that has no link of its own", () => {
    expect(current("graph.html")).toEqual(["coverage.html true"]);
    expect(current("coverage-heatmap.html")).toEqual(["coverage.html true"]);
    expect(current("digest.html")).toEqual(["index.html true"]);
  });

  it("marks Submit in the menu and on the button, which goes to the form", () => {
    expect(current("submit.html")).toEqual(["submit.html page", "#ctiForm page"]);
  });

  it("is the same bar on every page, apart from what's current", () => {
    const plain = (page: string) =>
      renderSiteHeader(page)
        .replace(/ aria-current="\w+"/g, "")
        .replace('href="#q"', 'href="index.html#q"')
        .replace('href="#ctiForm"', 'href="submit.html"');
    expect(new Set(HEADER_PAGES.map(plain)).size).toBe(1);
  });

  it("refuses a page it doesn't know", () => {
    expect(() => renderSiteHeader("new.html")).toThrow(/new\.html/);
  });
});
