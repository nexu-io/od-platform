import { shellAssetBase } from "../registry.ts";
import type { ShellProduct } from "./catalog.ts";

const scopes = new WeakMap<ShellProduct, ReturnType<typeof styleScope>>();

export function watchLazyStyles(product: ShellProduct, failed: () => void) {
  let scope = scopes.get(product);
  if (!scope) {
    scope = styleScope(product);
    scopes.set(product, scope);
  }
  return scope(failed);
}

function styleScope(product: ShellProduct) {
  const files = new Set(
    [...document.querySelectorAll<HTMLMetaElement>('meta[name="od-lazy-style"]')]
      .filter((meta) => meta.dataset.product === product.name)
      .map((meta) => shellAssetBase + "/" + meta.content),
  );
  const owns =
    product.source?.ownsLazyStyle ??
    ((url: URL) => url.origin === location.origin && files.has(url.pathname));
  if (!files.size && !product.source?.ownsLazyStyle) return () => () => {};
  const links = new Map<string, HTMLLinkElement>();
  let failure: (() => void) | undefined;
  let broken = false;
  function accept(node: Node) {
    if (
      !(node instanceof HTMLLinkElement) ||
      node.rel !== "stylesheet" ||
      !node.href ||
      !owns(new URL(node.href))
    )
      return;
    if (links.get(node.href) !== node) {
      links.set(node.href, node);
      node.addEventListener(
        "error",
        () => {
          if (broken) return;
          broken = true;
          failure?.();
        },
        { once: true },
      );
    }
    if (!failure) node.remove();
  }
  // Cached modules can append links even after their product has left.
  function collect(records: MutationRecord[]) {
    for (const record of records) for (const node of record.addedNodes) accept(node);
  }
  const observer = new MutationObserver(collect);
  observer.observe(document.head, { childList: true });
  for (const link of document.head.querySelectorAll("link")) accept(link);
  return (failed: () => void) => {
    failure = failed;
    if (broken) failed();
    else for (const link of links.values()) document.head.append(link);
    return () => {
      failure = undefined;
      collect(observer.takeRecords());
      for (const link of links.values()) link.remove();
    };
  };
}
