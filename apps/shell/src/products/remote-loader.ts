import {
  MOTION_PRODUCT,
  isRecord,
  isReleaseFile,
  isReleaseVersion,
  motionReleaseBase,
  releaseScriptId,
  releaseEntry,
} from "../../../../registry/motion-delivery.ts";
import type { ProductLoader } from "./sources.ts";

export function remoteLoader(doc: Document, prefix = ""): ProductLoader {
  const styles = new Map<string, Promise<void>>();
  function stylesheet(href: string) {
    const pending = styles.get(href);
    if (pending) return pending;
    const link = doc.createElement("link");
    const loading = new Promise<void>((resolve, reject) => {
      link.rel = "stylesheet";
      link.href = href;
      link.addEventListener("load", () => resolve(), { once: true });
      link.addEventListener(
        "error",
        () => reject(new Error("The Motion stylesheet could not be loaded.")),
        { once: true },
      );
      doc.head.append(link);
    });
    styles.set(href, loading);
    void loading.catch(() => {
      styles.delete(href);
      link.remove();
    });
    return loading;
  }
  return {
    sourceFor: ({ name }) => {
      const node = doc.getElementById(releaseScriptId(name));
      if (!node) return;
      const release = readRelease(doc, node, name, prefix);
      if (!release) {
        if (name === MOTION_PRODUCT && node.textContent?.trim() !== "null") return;
        return {
          kind: "remote",
          manifest: null,
          load: () => Promise.reject(new Error("App release unavailable")),
        };
      }
      const specifier = releaseEntry(name);
      return {
        kind: "remote",
        manifest: release.manifest,
        version: release.version,
        ownsLazyStyle: (url) =>
          url.origin === doc.location.origin &&
          url.pathname.startsWith(release.base) &&
          url.pathname.endsWith(".css") &&
          isReleaseFile(url.pathname.slice(release.base.length)) &&
          !release.styles.includes(url.pathname),
        async load(expose) {
          if (expose !== "./App") throw new Error("Unsupported product mount entry.");
          const [module] = await Promise.all([
            import(/* @vite-ignore */ specifier),
            ...release.styles.map(stylesheet),
          ]);
          return module;
        },
      };
    },
  };
}

function readRelease(doc: Document, node: HTMLElement, name: string, prefix: string) {
  if (!doc.defaultView?.HTMLScriptElement.supports?.("importmap")) return;
  if (!node.textContent) return;
  try {
    const value: unknown = JSON.parse(node.textContent);
    if (!isRecord(value) || !isReleaseVersion(value.version) || !Array.isArray(value.styles))
      return;
    const base = prefix + motionReleaseBase(value.version, name);
    const styles = value.styles as unknown[];
    if (
      !styles.every(
        (href): href is string =>
          typeof href === "string" &&
          href.startsWith(base) &&
          href.endsWith(".css") &&
          isReleaseFile(href.slice(base.length)),
      )
    )
      return;
    return { base, version: value.version, manifest: value.manifest, styles };
  } catch {
    // fail-open: A bad document binding leaves the packaged product available.
    return undefined;
  }
}
