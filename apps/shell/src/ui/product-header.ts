import { CHROME_HEADER_SLOTS } from "@opendesignai/contracts";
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

type ProductMain = { product: string; owner: string; element: HTMLElement };

export type ProductHeaderContext = {
  header: ProductHeader | null;
  setHeader: SetProductHeader;
  main: ProductMain | null;
  setMain: Dispatch<SetStateAction<ProductMain | null>>;
  setPresentedOwner(owner: string): void;
  scrollPositions: Map<string, number>;
  presentedEntries: Set<string>;
  brand: ReactNode;
  actions: ReactNode;
};

const slotMarker = `[${CHROME_HEADER_SLOTS.attribute}]`;
const mainMarker = 'main:not([role]), [role="main"]';
const contentMarker = "[data-od-content]";
const inaccessible = '[inert], [aria-hidden="true"]';
const overlayIsolation = "[data-base-ui-inert]";
const visibleContent =
  "img, svg, audio, video, canvas, iframe, input, select, textarea, meter, progress";

function includesMarker(node: Node, selector: string) {
  return node instanceof Element && (node.matches(selector) || node.querySelector(selector));
}

function hasContent(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) return Boolean(node.textContent?.trim());
  if (!(node instanceof Element) || node.matches("[hidden], style, link, script, template")) {
    return false;
  }
  return node.matches(visibleContent) || [...node.childNodes].some(hasContent);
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
  let currentMain: HTMLElement | null = null;
  let shellLandmark: HTMLElement | undefined;
  let coveredHeader: HTMLElement | undefined;
  let pending = Boolean(callbacks);
  function reportReady() {
    if (!pending) return;
    if (callbacks?.requireHeader && !current) return;
    if (![...(currentMain ?? root).childNodes].some(hasContent)) return;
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

  function updateMain(main: HTMLElement | null) {
    if (currentMain === main) return;
    currentMain = main;
    callbacks?.onMainChange(main);
  }

  function clear(main: HTMLElement | null = null) {
    const previous = current;
    current = null;
    setLandmark(undefined);
    setCoveredHeader(undefined);
    if (previous) {
      setHeader((header) => (header === previous ? null : header));
    }
    updateMain(main);
  }

  function read() {
    const brand = root.querySelector<HTMLElement>(
      `[${CHROME_HEADER_SLOTS.attribute}="${CHROME_HEADER_SLOTS.brand}"]`,
    );
    const actions = root.querySelector<HTMLElement>(
      `[${CHROME_HEADER_SLOTS.attribute}="${CHROME_HEADER_SLOTS.actions}"]`,
    );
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
      const main = Array.from(root.querySelectorAll<HTMLElement>(mainMarker)).find(
        (element) => element !== shellLandmark && !element.closest(`[hidden], ${inaccessible}`),
      );
      clear(main ?? null);
      reportReady();
      return;
    }
    const covering =
      header.closest("[inert]") ?? brand.closest(inaccessible) ?? actions.closest(inaccessible);
    // A portaled overlay can hide the header separately from the workspace it belongs to.
    const coveredByOverlay = Boolean(covering?.closest(overlayIsolation));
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
    const keepOwned =
      covering &&
      owned &&
      root.contains(owned) &&
      !owned.closest("[hidden]") &&
      (coveredByOverlay || available(owned));
    const main = keepOwned ? owned : (landmark ?? fallback);
    if (!main || (!keepOwned && !available(main))) {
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
    const fallbackChrome = Boolean(covering && !coveredByOverlay && !covering.contains(main));
    setCoveredHeader(fallbackChrome ? header : undefined);
    const variant = header.getAttribute(CHROME_HEADER_SLOTS.variantAttribute) ?? undefined;
    if (
      current?.brand === brand &&
      current.actions === actions &&
      current.main === main &&
      current.variant === variant &&
      current.fallback === fallbackChrome
    ) {
      reportReady();
      return;
    }
    current = { product, owner, brand, actions, main, variant, fallback: fallbackChrome };
    setHeader(current);
    updateMain(main);
    reportReady();
  }

  const selector = `${slotMarker}, ${mainMarker}, ${contentMarker}`;
  const observer = new MutationObserver((changes) => {
    if (
      pending ||
      changes.some((change) =>
        change.type === "attributes"
          ? change.attributeName === CHROME_HEADER_SLOTS.attribute ||
            change.target === currentMain ||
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
      CHROME_HEADER_SLOTS.attribute,
      CHROME_HEADER_SLOTS.variantAttribute,
      "data-od-content",
      "hidden",
      "inert",
      "data-base-ui-inert",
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
