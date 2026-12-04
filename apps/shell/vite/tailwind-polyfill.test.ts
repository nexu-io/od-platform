import { describe, expect, it } from "vitest";
import { stripTailwindPropertiesFallback } from "./tailwind-polyfill.ts";

describe("stripTailwindPropertiesFallback", () => {
  it("removes the @layer properties statement and block, and nothing else", () => {
    const css = `@layer properties;
@layer od.theme { :root { --od-spacing: .25rem } }
@layer od.utilities { .od\\:shadow { box-shadow: var(--tw-shadow) } }
@property --tw-shadow { syntax: "*"; inherits: false; initial-value: 0 0 #0000 }
@layer properties {
  @supports ((-webkit-hyphens: none) and (not (margin-trim: block))) {
    *, ::before, ::after, ::backdrop { --tw-shadow: 0 0 #0000 }
  }
}`;
    const out = stripTailwindPropertiesFallback(css);
    expect(out).not.toContain("properties");
    expect(out).not.toContain("::backdrop");
    expect(out).toContain("@layer od.theme { :root { --od-spacing: .25rem } }");
    expect(out).toContain("@property --tw-shadow");
  });

  it("leaves CSS without the fallback as it is", () => {
    const css = "@layer utilities { .flex { display: flex } }";
    expect(stripTailwindPropertiesFallback(css)).toBe(css);
  });
});
