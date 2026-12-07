import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { publishRegistry } from "./registry.ts";

export type ShellRenderer = (request: Request) => Promise<ReadableStream<Uint8Array> | undefined>;
export type ShellRendererFactory = (registry: ReturnType<typeof publishRegistry>) => ShellRenderer;

type ProductOptions = {
  services: ReadonlyMap<string, string>;
  fetchPublic: (request: Request) => Promise<Response>;
  alphaRemote?: { server: string; client: string };
};

export async function loadShellSsr(
  root: string,
  options?: ProductOptions,
): Promise<ShellRendererFactory | undefined> {
  const moduleUrl = pathToFileURL(join(`${resolve(root)}-ssr`, "entry.mjs"));
  try {
    const { createShellRenderer } = (await import(moduleUrl.href)) as {
      createShellRenderer(
        html: string,
        registry: unknown,
        hydrate: boolean,
        options?: ProductOptions,
      ): ShellRenderer;
    };
    const html = await readFile(join(root, "index.html"), "utf8");
    return (registry) => {
      try {
        const render = createShellRenderer(html, registry, true, options);
        return async (request) => {
          try {
            return await render(request);
          } catch {
            if (!request.signal.aborted) console.warn("od-platform gateway: shell SSR failed");
          }
        };
      } catch {
        console.warn("od-platform gateway: invalid shell SSR build");
        return () => Promise.resolve(undefined);
      }
    };
  } catch {
    console.warn("od-platform gateway: shell SSR artifact unavailable");
    return undefined;
  }
}
