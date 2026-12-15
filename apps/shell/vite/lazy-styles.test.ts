import type { Rolldown } from "vite";
import { expect, it } from "vitest";
import { lazyStyleTags } from "./lazy-styles.ts";

const products = new Map([
  ["alpha", "/alpha"],
  ["beta", "/beta"],
]);
function chunk(fileName: string, imports: string[], dynamicImports: string[], ...styles: string[]) {
  return {
    type: "chunk",
    fileName,
    facadeModuleId: "/" + fileName,
    isEntry: fileName === "host",
    imports,
    dynamicImports,
    viteMetadata: { importedCss: new Set(styles) },
  };
}
function graph(source: string | Uint8Array) {
  return {
    alpha: chunk("alpha", ["base", "host"], ["panel", "beta"], "alpha.css"),
    base: chunk("base", ["alpha"], ["panel"], "base.css"),
    panel: chunk("panel", ["nested", "base", "beta"], ["host", "shared"], "view.css", "alpha.css"),
    nested: chunk("nested", [], ["panel"], "view.css", "beta.css"),
    beta: chunk("beta", [], ["shared"], "beta.css"),
    shared: chunk("shared", [], [], "shared.css"),
    host: chunk("host", [], ["beta", "alpha", "shellChild"], "shell.css"),
    shellChild: chunk("shellChild", [], [], "child.css"),
    "view.css": { type: "asset", source },
    "shared.css": { type: "asset", source: "@layer utilities;" },
  } as unknown as Rolldown.OutputBundle;
}

it("stops at shell and sibling entries and retains both owners of a shared lazy asset", () => {
  const tags = lazyStyleTags(
    graph(Buffer.from("[data-od-product=alpha] .item{color:red}")),
    products,
  );
  expect(tags.map(({ attrs }) => [attrs["data-product"], attrs.content])).toEqual([
    ["alpha", "view.css"],
    ["alpha", "shared.css"],
    ["beta", "shared.css"],
  ]);
});

it.each([
  [".global {color:red}", "anchored"],
  ["@keyframes beta-pulse {to{opacity:1}}", "@keyframes"],
  ['@property --beta-color {syntax:"*";inherits:false}', "@property"],
])("applies onboarding checks to lazy styles %s", (css, error) => {
  expect(() => lazyStyleTags(graph(css), products)).toThrow(error);
});
