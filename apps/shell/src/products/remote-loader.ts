import {
  MOTION_PRODUCT,
  isRecord,
  isReleaseFile,
  isReleaseVersion,
  MOTION_ENTRY,
  MOTION_RELEASE_SCRIPT,
  motionReleaseBase,
} from "../../../../registry/motion-delivery.ts";
import type { ProductLoader } from "./sources.ts";

export function remoteLoader(doc: Document): ProductLoader {
  const release = readRelease(doc);
  const specifier = MOTION_ENTRY;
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
    sourceFor: ({ name }) =>
      name === MOTION_PRODUCT && release
        ? {
            kind: "remote",
            manifest: release.manifest,
            version: release.version,
            async load(expose) {
              if (expose !== "./App") throw new Error("Unsupported Motion mount entry.");
              const [module] = await Promise.all([
                import(/* @vite-ignore */ specifier),
                ...release.styles.map(stylesheet),
              ]);
              return module;
            },
          }
        : undefined,
  };
}

function readRelease(doc: Document) {
  if (!doc.defaultView?.HTMLScriptElement.supports?.("importmap")) return;
  const node = doc.getElementById(MOTION_RELEASE_SCRIPT);
  if (!node?.textContent) return;
  try {
    const value: unknown = JSON.parse(node.textContent);
    if (!isRecord(value) || !isReleaseVersion(value.version) || !Array.isArray(value.styles))
      return;
    const base = motionReleaseBase(value.version);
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
    return { version: value.version, manifest: value.manifest, styles };
  } catch {
    // fail-open: A bad document binding leaves the packaged product available.
    return undefined;
  }
}
