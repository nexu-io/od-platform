import { shellAssetBase } from "../registry.ts";
import type { ShellProduct } from "./catalog.ts";

type Owner = {
  owns(url: URL): boolean;
  active?: { failed(): void };
};
const documents = new WeakMap<Document, ReturnType<typeof styleRegistry>>();

export function watchLazyStyles(product: ShellProduct, failed: () => void) {
  let registry = documents.get(document);
  if (!registry) {
    registry = styleRegistry();
    documents.set(document, registry);
  }
  return registry(product, failed);
}

function ownerFor(product: ShellProduct): Owner | undefined {
  if (product.source?.ownsLazyStyle) return { owns: product.source.ownsLazyStyle };
  const files = new Set(
    [...document.querySelectorAll<HTMLMetaElement>('meta[name="od-lazy-style"]')]
      .filter((meta) => meta.dataset.product === product.name)
      .map((meta) => shellAssetBase + "/" + meta.content),
  );
  if (files.size)
    return { owns: (url) => url.origin === location.origin && files.has(url.pathname) };
}

function styleRegistry() {
  const owners = new Map<ShellProduct, Owner>();
  const links = new Map<string, HTMLLinkElement>();
  const broken = new WeakSet<HTMLLinkElement>();

  function matching(href: string) {
    const url = new URL(href);
    return [...owners.values()].filter((owner) => owner.owns(url));
  }

  function accept(node: Node) {
    if (
      !(node instanceof HTMLLinkElement) ||
      node.rel !== "stylesheet" ||
      node.hasAttribute("data-od-host") ||
      !node.href
    )
      return;
    const href = node.href;
    const matches = matching(href);
    if (!matches.length) return;
    const previous = links.get(href);
    if (previous !== node) {
      if (previous && !previous.hasAttribute("data-od-host")) previous.remove();
      links.set(href, node);
      node.addEventListener(
        "error",
        () => {
          if (links.get(href) !== node || node.hasAttribute("data-od-host")) return;
          broken.add(node);
          for (const owner of matching(href)) owner.active?.failed();
        },
        { once: true },
      );
    }
    if (!matches.some((owner) => owner.active)) node.remove();
  }

  // Cached modules can append links even after their product has left.
  function collect(records: MutationRecord[]) {
    for (const record of records) for (const node of record.addedNodes) accept(node);
  }
  const observer = new MutationObserver(collect);
  return (product: ShellProduct, failed: () => void) => {
    const owner = owners.get(product) ?? ownerFor(product);
    if (!owner) return () => {};
    const active = { failed };
    owner.active = active;
    if (!owners.has(product)) {
      if (!owners.size) observer.observe(document.head, { childList: true });
      owners.set(product, owner);
      for (const link of document.head.querySelectorAll("link")) accept(link);
    }
    collect(observer.takeRecords());
    const owned = [...links.values()].filter(
      (link) => !link.hasAttribute("data-od-host") && owner.owns(new URL(link.href)),
    );
    const release = () => {
      if (owner.active !== active) return;
      delete owner.active;
      collect(observer.takeRecords());
      for (const link of links.values()) {
        if (
          !link.hasAttribute("data-od-host") &&
          !matching(link.href).some((other) => other.active)
        )
          link.remove();
      }
    };
    if (owned.some((link) => broken.has(link))) {
      release();
      failed();
      return;
    }
    for (const link of owned) if (!link.isConnected) document.head.append(link);
    return release;
  };
}
