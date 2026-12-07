import { describe, expect, it } from "vitest";
import type { IndexHtmlTransformContext, Plugin, ResolvedConfig } from "vite";
import { HOST_ATTRIBUTE, hostStyles } from "./host-styles.ts";

const SHELL = "/repo/apps/shell/src";
const [serve] = hostStyles(SHELL) as [Plugin, Plugin];

function transform(code: string, id: string): string | null {
  const hook = serve.transform as (code: string, id: string) => { code: string } | null;
  return hook.call({} as never, code, id)?.code ?? null;
}

function html(
  chunks: { css: string[]; files: string[]; entry: boolean }[],
  page: string,
  base = "/",
): string {
  const [, build] = hostStyles(SHELL) as [Plugin, Plugin];
  (build.configResolved as (config: ResolvedConfig) => void)({ base } as ResolvedConfig);
  const bundle = Object.fromEntries(
    chunks.map((chunk, index) => [
      `chunk-${index}.js`,
      {
        type: "chunk",
        isEntry: chunk.entry,
        moduleIds: [...chunk.css, "/repo/apps/shell/src/main.tsx"],
        viteMetadata: { importedCss: new Set(chunk.files), importedAssets: new Set() },
      },
    ]),
  );
  const hook = build.transformIndexHtml as {
    handler: (html: string, ctx: IndexHtmlTransformContext) => string;
  };
  return hook.handler(page, { bundle } as unknown as IndexHtmlTransformContext);
}

const PAGE = `<head><link rel="stylesheet" crossorigin href="/assets/index-a.css"><link rel="stylesheet" href="/assets/app-b.css"></head>`;

describe("hostStyles, development", () => {
  const injected = `const __vite__id = "x"\n__vite__updateStyle(__vite__id, __vite__css)`;

  it("marks the <style> of the shell's CSS", () => {
    const out = transform(injected, `${SHELL}/styles/shell.css`);
    expect(out).toContain(`style[data-vite-dev-id=\\"${SHELL}/styles/shell.css\\"]`);
    expect(out).toContain(`setAttribute("${HOST_ATTRIBUTE}", "")`);
  });

  it("leaves product CSS, inline CSS and other modules alone", () => {
    expect(transform(injected, "/repo/fixtures/product-alpha/dist/app.css")).toBeNull();
    expect(transform("export default '.a{}'", `${SHELL}/styles/shell.css?inline`)).toBeNull();
    expect(transform(injected, `${SHELL}/main.tsx`)).toBeNull();
  });
});

describe("hostStyles, production", () => {
  it.each(["/", "/__od/shell/", "./"])("marks only the shell's styles under base %s", (base) => {
    const out = html(
      [
        { css: [`${SHELL}/styles/shell.css`], files: ["assets/index-a.css"], entry: true },
        {
          css: ["/repo/fixtures/product-alpha/dist/app.css"],
          files: ["assets/app-b.css"],
          entry: false,
        },
      ],
      PAGE.replaceAll('href="/', `href="${base}`),
      base,
    );
    expect(out).toContain(
      `<link ${HOST_ATTRIBUTE} rel="stylesheet" crossorigin href="${base}assets/index-a.css">`,
    );
    expect(out).toContain(`<link rel="stylesheet" href="${base}assets/app-b.css">`);
  });

  it("fails when one CSS file mixes the shell's and a product's styles", () => {
    expect(() =>
      html(
        [
          {
            css: [`${SHELL}/styles/shell.css`, "/repo/fixtures/product-alpha/dist/app.css"],
            files: ["assets/index-a.css"],
            entry: true,
          },
        ],
        PAGE,
      ),
    ).toThrow(/mixes the shell's and a product's styles/);
  });

  it("fails when the shell's CSS lands in a lazily loaded chunk", () => {
    expect(() =>
      html(
        [{ css: [`${SHELL}/ui/settings.css`], files: ["assets/settings-c.css"], entry: false }],
        PAGE,
      ),
    ).toThrow(/lazily loaded chunk/);
  });
});
