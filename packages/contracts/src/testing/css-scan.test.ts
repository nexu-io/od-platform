import { describe, expect, it } from "vitest";
import { findGlobalSelectors, isGlobalSelector, scanCss } from "./css-scan.ts";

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
    ":is(*)",
    ":is(.motion, *)",
    ":has(> .motion)",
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
    ".motion:has(> .child)",
    ":is(.motion, #motion)",
  ])("%s is scoped", (selector) => {
    expect(isGlobalSelector(selector)).toBe(false);
  });
});

describe("findGlobalSelectors", () => {
  it("walks grouping at-rules and reports document-wide at-rules", () => {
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
    expect(findGlobalSelectors(css)).toEqual([
      "@import",
      "@font-face",
      "@keyframes spin",
      "@property --x",
      "*",
      "::after",
      "body",
      "@scope (:root)",
      "p",
    ]);
  });

  it("ignores comments", () => {
    expect(findGlobalSelectors("/* body { margin: 0 } */ .x { color: red }")).toEqual([]);
  });

  it("walks nested selectors and accounts for their parent", () => {
    expect(
      findGlobalSelectors(`
        .motion {
          @media (width > 1px) { h1 { color: red } }
          &:has(.child) { color: red }
          body & { color: red }
        }
        .motion, p { & > h1 { color: red } }
      `),
    ).toEqual(["body &", "p", "& > h1"]);
  });

  it("checks scope roots and traverses the scoped rules", () => {
    expect(
      findGlobalSelectors(`
        @scope (:is(.motion, *)) { h1 { color: red } }
        @scope (.motion) to (.limit) { * { color: red } body { color: red } }
        @scope { h2 { color: red } }
      `),
    ).toEqual(["@scope (:is(.motion, *))", "h1", "body", "@scope", "h2"]);
  });

  it("preserves comment delimiters inside strings", () => {
    expect(
      findGlobalSelectors(`.motion::before { content: "/*"; } body { margin: 0 }
        .motion::after { content: "*/"; }`),
    ).toEqual(["body"]);
  });

  it("finds global registrations in grouping rules and the shell's layer", () => {
    expect(
      findGlobalSelectors(`
        @layer od, utilities;
        @layer od.base { .motion { color: red } }
        @media (width > 1px) { @view-transition { navigation: auto } }
      `),
    ).toEqual(["@layer od", "@layer od.base", "@view-transition"]);
  });
});

describe("scanCss keyframes", () => {
  it.each(["@keyframes motion-spin", '@keyframes "motion-spin"', "@-webkit-keyframes motion-spin"])(
    "allows %s in the product namespace",
    (rule) => {
      expect(scanCss(`${rule} { to { opacity: 0 } }`, "motion")).toMatchObject({
        findings: [],
        warnings: [],
      });
    },
  );

  it.each([
    ["@keyframes spin", "motion", "spin"],
    ["@keyframes od-spin", "od", "od-spin"],
    ["@keyframes motion-", "motion", "motion-"],
    ['@keyframes "game-spin"', "motion", "game-spin"],
    ["@keyframes motion-spin", undefined, "motion-spin"],
    ["@-webkit-keyframes spin", "motion", "spin"],
  ])("reports %s for product %s", (rule, product, name) => {
    expect(scanCss(`${rule} { to { opacity: 0 } }`, product)).toMatchObject({
      findings: [`@keyframes ${name}`],
      warnings: [],
    });
  });

  it.each(["@media (width > 1px)", "@layer animations", "@scope (.motion)"])(
    "checks the product namespace inside %s",
    (group) => {
      const css = `${group} {
        @keyframes motion-spin { to { opacity: 0 } }
        @keyframes spin { to { opacity: 0 } }
      }`;
      expect(scanCss(css, "motion")).toMatchObject({
        findings: ["@keyframes spin"],
        warnings: [],
      });
    },
  );
});
