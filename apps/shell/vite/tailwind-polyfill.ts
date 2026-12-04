/**
 * Removes the `@property` fallback Tailwind CSS 4 adds to every build: an `@layer properties`
 * block whose `@supports` query matches only browsers without `@property` (Safari before
 * 16.4, Firefox before 128), with a `*, ::before, ::after, ::backdrop` rule. Those browsers are
 * below Tailwind 4's own support baseline. The rule is global, so products may not ship it
 * (docs/contract.md §4), and the shell keeps everything it ships inside the `od` layer, which
 * a top-level `properties` layer would escape. `@tailwindcss/vite` has no option to turn the
 * fallback off; this plugin strips it from the compiled CSS.
 */
import type { Plugin } from "vite";

const CSS_ID = /\.css(?:$|\?)/;
const STATEMENT = /@layer\s+properties\s*;/g;
const BLOCK_START = /@layer\s+properties\s*\{/g;

export function stripTailwindPropertiesFallback(css: string): string {
  let out = css.replace(STATEMENT, "");
  for (let match = BLOCK_START.exec(out); match; match = BLOCK_START.exec(out)) {
    const end = closingBrace(out, match.index + match[0].length);
    out = `${out.slice(0, match.index)}${out.slice(end + 1)}`;
    BLOCK_START.lastIndex = match.index;
  }
  return out;
}

export function tailwindPropertiesFallback(): Plugin {
  return {
    name: "od:strip-tailwind-properties-fallback",
    transform(code, id) {
      if (!CSS_ID.test(id) || !code.includes("properties")) return null;
      const stripped = stripTailwindPropertiesFallback(code);
      return stripped === code ? null : { code: stripped, map: null };
    },
  };
}

function closingBrace(css: string, from: number): number {
  let depth = 1;
  for (let index = from; index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    else if (css[index] === "}" && --depth === 0) return index;
  }
  return css.length - 1;
}
