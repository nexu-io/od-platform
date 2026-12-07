import type { Dispatch, ReactNode, SetStateAction } from "react";

type ProductHeader = {
  product: string;
  owner: string;
  brand: HTMLElement;
  actions: HTMLElement;
  main: HTMLElement;
  variant: string | undefined;
  fallback: boolean;
};

export type SetProductHeader = Dispatch<SetStateAction<ProductHeader | null>>;

export type ProductHeaderContext = {
  header: ProductHeader | null;
  setHeader: SetProductHeader;
  setPresentedOwner(owner: string): void;
  scrollPositions: Map<string, number>;
  brand: ReactNode;
  actions: ReactNode;
};

const slotMarker = "[data-od-header-slot]";
const mainMarker = 'main:not([role]), [role="main"]';
const contentMarker = "[data-od-content]";
const inaccessible = '[inert], [aria-hidden="true"]';

function includesMarker(node: Node, selector: string) {
  return node instanceof Element && (node.matches(selector) || node.querySelector(selector));
}

function hasContent(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) return Boolean(node.textContent?.trim());
  if (!(node instanceof Element) || node.matches("[hidden], style, link, script, template")) {
    return false;
  }
  return !node.matches("div, span") || [...node.childNodes].some(hasContent);
}

export function connectProductHeader(
  root: HTMLElement,
  product: string,
  owner: string,
  setHeader: SetProductHeader,
  callbacks?: {
    requireHeader?: boolean;
    onReady(): void;
    onMainChange(main: HTMLElement | null): void;
  },
) {
  let current: ProductHeader | null = null;
  let shellLandmark: HTMLElement | undefined;
  let coveredHeader: HTMLElement | undefined;
  let hasSlots = false;
  let pending = Boolean(callbacks);
  function reportReady() {
    if (!pending) return;
    if (callbacks?.requireHeader && !current) return;
    if (![...root.childNodes].some(hasContent)) return;
    pending = false;
    callbacks?.onReady();
  }
  function setLandmark(target: HTMLElement | undefined) {
    if (shellLandmark === target) return;
    shellLandmark?.removeAttribute("role");
    shellLandmark = target;
    shellLandmark?.setAttribute("role", "main");
  }

  function setCoveredHeader(target: HTMLElement | undefined) {
    if (coveredHeader === target) return;
    coveredHeader?.removeAttribute("data-od-header-fallback");
    coveredHeader = target;
    coveredHeader?.setAttribute("data-od-header-fallback", "");
  }

  function clear() {
    const previous = current;
    current = null;
    setLandmark(undefined);
    setCoveredHeader(undefined);
    if (previous) {
      setHeader((header) => (header === previous ? null : header));
      callbacks?.onMainChange(null);
    }
  }

  function read() {
    const brand = root.querySelector<HTMLElement>('[data-od-header-slot="brand"]');
    const actions = root.querySelector<HTMLElement>('[data-od-header-slot="actions"]');
    hasSlots = Boolean(brand || actions);
    const header = brand?.closest("header");
    if (
      !brand ||
      !actions ||
      !header ||
      !root.contains(header) ||
      actions.closest("header") !== header ||
      brand.closest("[hidden]") ||
      actions.closest("[hidden]")
    ) {
      clear();
      reportReady();
      return;
    }
    const covering =
      header.closest("[inert]") ?? brand.closest(inaccessible) ?? actions.closest(inaccessible);
    const owned = current?.brand === brand && current.actions === actions ? current.main : null;
    const available = (element: HTMLElement) => {
      if (element.closest("[hidden]")) return false;
      const cover = element.closest(inaccessible);
      return !cover || cover === covering;
    };
    const fallback = root.querySelector<HTMLElement>(contentMarker);
    const landmark = Array.from(root.querySelectorAll<HTMLElement>(mainMarker)).find(
      (element) => element !== fallback && available(element),
    );
    const main =
      covering && owned && root.contains(owned) && available(owned)
        ? owned
        : (landmark ?? fallback);
    if (!main || !available(main)) {
      if (
        current?.brand === brand &&
        current.actions === actions &&
        root.contains(current.main) &&
        current.main.closest(inaccessible) &&
        !current.main.closest("[hidden]")
      ) {
        return;
      }
      clear();
      reportReady();
      return;
    }
    setLandmark(main === fallback ? main : undefined);
    const fallbackChrome = Boolean(covering && !covering.contains(main));
    setCoveredHeader(fallbackChrome ? header : undefined);
    const variant = header.dataset.odHeaderVariant;
    if (
      current?.brand === brand &&
      current.actions === actions &&
      current.main === main &&
      current.variant === variant &&
      current.fallback === fallbackChrome
    )
      return;
    const previousMain = current?.main;
    current = { product, owner, brand, actions, main, variant, fallback: fallbackChrome };
    setHeader(current);
    if (previousMain !== main) callbacks?.onMainChange(main);
    reportReady();
  }

  const observer = new MutationObserver((changes) => {
    const selector = hasSlots ? `${slotMarker}, ${mainMarker}, ${contentMarker}` : slotMarker;
    if (
      pending ||
      changes.some((change) =>
        change.type === "attributes"
          ? change.attributeName === "data-od-header-slot" ||
            change.target === current?.main ||
            includesMarker(change.target, selector)
          : [...change.addedNodes, ...change.removedNodes].some((node) =>
              includesMarker(node, selector),
            ),
      )
    )
      read();
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributeFilter: [
      "data-od-header-slot",
      "data-od-header-variant",
      "data-od-content",
      "hidden",
      "inert",
      "aria-hidden",
      "role",
    ],
  });
  read();
  return () => {
    observer.disconnect();
    clear();
  };
}
