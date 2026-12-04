import { describe, expect, it } from "vitest";
import { findGlobalSelectors, isGlobalSelector } from "./css-scan.ts";

describe("isGlobalSelector", () => {
  it.each([
    "*",
    "::before",
    "::selection",
    "h1",
    "a:hover",
    "html",
    "body",
    ":root",
    "html.dark",
    ".theme body",
    ":where(html) .x",
    "*:not(.motion)",
    ":is(h1, h2)",
    "[data-od-product] ~ body",
  ])("%s is global", (selector) => {
    expect(isGlobalSelector(selector)).toBe(true);
  });

  it.each([
    ".motion-button",
    "#motion-root",
    '[data-od-product="motion"] *',
    '[data-od-product="motion"] h1',
    ".tw\\:flex",
    ":where(.motion) p",
    "& > p",
    ".body",
    ".html-preview",
    "[data-kind=body] p",
  ])("%s is scoped", (selector) => {
    expect(isGlobalSelector(selector)).toBe(false);
  });
});

describe("findGlobalSelectors", () => {
  it("walks grouping at-rules and skips the rest", () => {
    const css = `
      @import url("x.css");
      @charset "utf-8";
      @font-face { font-family: X; src: url(x.woff2) }
      @keyframes spin { from { transform: rotate(0) } to { transform: rotate(1turn) } }
      @property --x { syntax: "*"; inherits: false; initial-value: 0 }
      @layer base, components;
      @layer base { *, ::after { margin: 0 } .ok { color: red } }
      @media (min-width: 10px) { @supports (display: grid) { body { display: grid } } }
      @scope ([data-od-product="motion"]) { h1 { margin: 0 } }
      @scope (:root) { p { margin: 0 } }
      .a { content: "}{ body {"; }
      .b { & h1 { margin: 0 } }
    `;
    expect(findGlobalSelectors(css)).toEqual(["*", "::after", "body", "@scope (:root)"]);
  });

  it("ignores comments", () => {
    expect(findGlobalSelectors("/* body { margin: 0 } */ .x { color: red }")).toEqual([]);
  });
});
