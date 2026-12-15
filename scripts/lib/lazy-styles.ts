import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { MOTION_PRODUCT } from "../../registry/motion-delivery.ts";

export interface Chunk {
  file: string;
  isEntry?: boolean;
  imports?: string[];
  dynamicImports?: string[];
  css?: string[];
}

export async function lazyStyles(
  build: string,
  app: string,
  files: Record<string, string>,
  chunks: Record<string, Chunk>,
  entry: Chunk,
  initial: string[],
) {
  const generated = new Map<string, string>();
  const checked = new Set(initial);
  const reachable = new Set([entry]);
  for (const chunk of reachable) {
    for (const key of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])]) {
      if (!Object.hasOwn(chunks, key)) throw new Error(`Missing product chunk: ${key}`);
      reachable.add(chunks[key]!);
    }
    const imports = new Set<string>();
    for (const style of chunk.css ?? []) {
      if (initial.includes(style)) continue;
      if (!Object.hasOwn(files, style) || !style.endsWith(".css"))
        throw new Error(`Missing lazy stylesheet: ${style}`);
      const helper = style + ".js";
      if (!checked.has(style)) {
        const { assertProductCss } =
          await import("../../packages/contracts/src/testing/product-css.ts");
        assertProductCss(style, await readFile(join(build, style)), app);
        checked.add(style);
      }
      // Motion's Vite preload helper already loads CSS and its symbol receipts pin the JS bytes.
      if (app === MOTION_PRODUCT) continue;
      if (!generated.has(helper)) {
        if (Object.hasOwn(files, helper)) throw new Error(`Duplicate release file: ${helper}`);
        generated.set(helper, stylesheetModule(posix.basename(style)));
      }
      imports.add(
        `import ${JSON.stringify("./" + posix.relative(posix.dirname(chunk.file), helper))};`,
      );
    }
    if (!imports.size) continue;
    if (
      !Object.hasOwn(files, chunk.file) ||
      !chunk.file.endsWith(".js") ||
      generated.has(chunk.file)
    )
      throw new Error(`Invalid lazy module: ${chunk.file}`);
    const code = await readFile(join(build, chunk.file), "utf8");
    generated.set(chunk.file, code + "\n" + [...imports].join("\n") + "\n");
  }
  return generated;
}

function stylesheetModule(file: string) {
  return `const href = new URL(${JSON.stringify(file)}, import.meta.url).href;
if (![...document.querySelectorAll('link[rel="stylesheet"]')].some(link => link.href === href)) {
  await new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.onload = resolve;
    link.onerror = () => reject(new Error("Could not load stylesheet"));
    document.head.append(link);
  });
}
`;
}
