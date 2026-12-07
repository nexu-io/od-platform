/**
 * Marks the shell's own stylesheets with `data-od-host` (docs/contract.md §4): the contract
 * tests attribute every other stylesheet in the document to a product. B2a spike for risk 5
 * of the B2 decision memo; the findings are in docs/shell.md.
 *
 * - Development: Vite injects each imported CSS file as `<style data-vite-dev-id="<id>">` from a
 *   JS module. For CSS under the shell's source directory, the plugin appends one statement to
 *   that module which sets `data-od-host` on its `<style>`; hot updates keep the element.
 * - Production: the shell's CSS must ship in the entry, as `<link rel="stylesheet">` tags in
 *   `index.html`, which get the attribute here. Vite injects CSS of lazily loaded chunks at
 *   runtime without a hook for attributes, so the build fails if the shell's CSS lands in a lazy
 *   chunk, and also if one CSS file mixes the shell's and a product's styles, since it could not
 *   be attributed at all.
 */
import { sep } from "node:path";
import type { Plugin } from "vite";

export const HOST_ATTRIBUTE = "data-od-host";

const CSS_ID = /\.css(?:$|\?)/;

interface Ownership {
  shell: boolean;
  product: boolean;
  lazy: boolean;
}

export function hostStyles(shellSourceDir: string): Plugin[] {
  const root = shellSourceDir.endsWith(sep) ? shellSourceDir : `${shellSourceDir}${sep}`;
  const isShellCss = (id: string): boolean => CSS_ID.test(id) && id.startsWith(root);
  let base = "/";
  return [
    {
      name: "od:host-styles:serve",
      apply: "serve",
      enforce: "post",
      transform(code, id) {
        if (!isShellCss(id) || !code.includes("__vite__updateStyle(")) return null;
        const selector = `style[data-vite-dev-id=${JSON.stringify(id)}]`;
        const mark = `document.querySelector(${JSON.stringify(selector)})?.setAttribute(${JSON.stringify(HOST_ATTRIBUTE)}, "");`;
        return { code: `${code}\n${mark}\n`, map: null };
      },
    },
    {
      name: "od:host-styles:build",
      apply: "build",
      configResolved(config) {
        base = config.base;
      },
      transformIndexHtml: {
        order: "post",
        handler(html, context) {
          const owners = new Map<string, Ownership>();
          for (const chunk of Object.values(context.bundle ?? {})) {
            if (chunk.type !== "chunk") continue;
            const css = chunk.moduleIds.filter((id) => CSS_ID.test(id));
            if (css.length === 0) continue;
            const shell = css.some(isShellCss);
            const product = css.some((id) => !isShellCss(id));
            for (const file of chunk.viteMetadata?.importedCss ?? []) {
              const seen = owners.get(file) ?? { shell: false, product: false, lazy: false };
              seen.shell ||= shell;
              seen.product ||= product;
              seen.lazy ||= shell && !chunk.isEntry;
              owners.set(file, seen);
            }
          }
          for (const [file, owner] of owners) {
            if (owner.shell && owner.product) {
              throw new Error(
                `${file} mixes the shell's and a product's styles (${HOST_ATTRIBUTE})`,
              );
            }
            if (owner.lazy) {
              throw new Error(
                `${file} holds shell styles in a lazily loaded chunk, which cannot carry ${HOST_ATTRIBUTE}; import the CSS from the shell's entry`,
              );
            }
          }
          return html.replace(/<link\b[^>]*\brel="stylesheet"[^>]*>/g, (tag) => {
            const href = /\bhref="([^"]+)"/.exec(tag)?.[1] ?? "";
            const file = href.startsWith(base) ? href.slice(base.length) : href;
            return owners.get(file)?.shell
              ? tag.replace(/^<link\b/, `<link ${HOST_ATTRIBUTE}`)
              : tag;
          });
        },
      },
    },
  ];
}
