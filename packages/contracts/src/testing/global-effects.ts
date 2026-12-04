/**
 * Watches the document for the three global side effects a product must not cause:
 * changing the host's global styles, `document.title`, or `<html lang>`.
 */
import { findGlobalSelectors } from "./css-scan.ts";

/** Stylesheets with this attribute belong to the host and are not inspected. */
export const HOST_OWNED_ATTRIBUTE = "data-od-host";

const PROBED_PROPERTIES = [
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding-top",
  "padding-left",
  "box-sizing",
  "font-family",
  "font-size",
  "line-height",
  "color",
  "background-color",
  "overflow",
] as const;

interface Snapshot {
  title: string;
  lang: string | null;
  dir: string | null;
  rootStyle: string | null;
  rootClass: string | null;
  bodyStyle: string | null;
  bodyClass: string | null;
  computed: Record<string, string>;
}

export interface GlobalEffects {
  title: string[];
  lang: string[];
  styles: string[];
  /** Stylesheets that could not be read (for example cross-origin `<link>`). */
  unreadableStyles: string[];
}

export interface GlobalEffectsWatcher {
  /** Call while the product is mounted, after it has rendered. */
  captureMounted(): void;
  /** Stops watching, restores what the product changed, and reports what it found. */
  finish(): GlobalEffects;
}

export function watchGlobalEffects(doc: Document): GlobalEffectsWatcher {
  const before = snapshot(doc);
  const snapshots: { label: string; value: Snapshot }[] = [];
  const records: MutationRecord[] = [];
  const view = doc.defaultView;
  const observer = view ? new view.MutationObserver((list) => records.push(...list)) : null;
  observer?.observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ["lang", "dir", "style", "class"],
    attributeOldValue: true,
  });
  if (doc.body) {
    observer?.observe(doc.body, { attributes: true, attributeFilter: ["style", "class"] });
  }
  if (doc.head) {
    observer?.observe(doc.head, { childList: true, subtree: true, characterData: true });
  }
  let mountedStyles: { selectors: string[]; unreadable: string[] } = {
    selectors: [],
    unreadable: [],
  };

  return {
    captureMounted() {
      snapshots.push({ label: "while mounted", value: snapshot(doc) });
      mountedStyles = scanStyleSheets(doc);
    },
    finish() {
      snapshots.push({ label: "after unmount", value: snapshot(doc) });
      records.push(...(observer?.takeRecords() ?? []));
      observer?.disconnect();
      const effects = evaluate(before, snapshots, records, mountedStyles.selectors);
      effects.unreadableStyles = mountedStyles.unreadable;
      restore(doc, before);
      return effects;
    },
  };
}

function evaluate(
  before: Snapshot,
  snapshots: { label: string; value: Snapshot }[],
  records: MutationRecord[],
  selectors: string[],
): GlobalEffects {
  const effects: GlobalEffects = { title: [], lang: [], styles: [], unreadableStyles: [] };
  const titleMutated = records.some(
    (record) =>
      isInsideTitle(record.target) ||
      [...record.addedNodes, ...record.removedNodes].some((node) => node.nodeName === "TITLE"),
  );
  for (const { label, value } of snapshots) {
    if (value.title !== before.title) {
      effects.title.push(`document.title ${label}: ${quote(before.title)} → ${quote(value.title)}`);
    }
    for (const key of ["lang", "dir"] as const) {
      if (value[key] !== before[key]) {
        effects.lang.push(`<html ${key}> ${label}: ${quote(before[key])} → ${quote(value[key])}`);
      }
    }
    for (const key of ["rootStyle", "rootClass", "bodyStyle", "bodyClass"] as const) {
      if (value[key] !== before[key]) {
        effects.styles.push(
          `${describeKey(key)} ${label}: ${quote(before[key])} → ${quote(value[key])}`,
        );
      }
    }
    for (const [property, initial] of Object.entries(before.computed)) {
      const current = value.computed[property];
      if (current !== initial) {
        effects.styles.push(
          `computed ${property} ${label}: ${quote(initial)} → ${quote(current ?? null)}`,
        );
      }
    }
  }
  if (titleMutated && effects.title.length === 0) {
    effects.title.push("the <title> element was changed (and later restored)");
  }
  for (const record of records) {
    if (record.type !== "attributes" || record.target.nodeName !== "HTML") continue;
    const name = record.attributeName ?? "";
    if ((name === "lang" || name === "dir") && effects.lang.length === 0) {
      effects.lang.push(`<html ${name}> was changed (and later restored)`);
    }
  }
  effects.styles.push(...selectors.map((selector) => `global selector: ${selector}`));
  effects.styles = [...new Set(effects.styles)];
  return effects;
}

function snapshot(doc: Document): Snapshot {
  const root = doc.documentElement;
  const body = doc.body;
  const computed: Record<string, string> = {};
  const view = doc.defaultView;
  for (const [label, element] of [
    ["html", root],
    ["body", body],
  ] as const) {
    if (!element || !view) continue;
    const style = view.getComputedStyle(element);
    for (const property of PROBED_PROPERTIES) {
      computed[`${label} ${property}`] = style.getPropertyValue(property);
    }
  }
  return {
    title: doc.title,
    lang: root.getAttribute("lang"),
    dir: root.getAttribute("dir"),
    rootStyle: root.getAttribute("style"),
    rootClass: root.getAttribute("class"),
    bodyStyle: body?.getAttribute("style") ?? null,
    bodyClass: body?.getAttribute("class") ?? null,
    computed,
  };
}

function scanStyleSheets(doc: Document): { selectors: string[]; unreadable: string[] } {
  const selectors: string[] = [];
  const unreadable: string[] = [];
  for (const element of doc.querySelectorAll("style, link[rel~='stylesheet']")) {
    if (element.hasAttribute(HOST_OWNED_ATTRIBUTE)) continue;
    if (element.tagName === "STYLE") {
      selectors.push(...findGlobalSelectors(element.textContent ?? ""));
      continue;
    }
    const text = readRules((element as HTMLLinkElement).sheet);
    if (text === null) unreadable.push(element.getAttribute("href") ?? "<link>");
    else selectors.push(...findGlobalSelectors(text));
  }
  for (const sheet of doc.adoptedStyleSheets ?? []) {
    const text = readRules(sheet);
    if (text === null) unreadable.push("adopted stylesheet");
    else selectors.push(...findGlobalSelectors(text));
  }
  return { selectors, unreadable };
}

function readRules(sheet: CSSStyleSheet | null | undefined): string | null {
  if (!sheet) return null;
  try {
    return Array.from(sheet.cssRules, (rule) => rule.cssText).join("\n");
  } catch {
    return null;
  }
}

function restore(doc: Document, before: Snapshot): void {
  const root = doc.documentElement;
  if (doc.title !== before.title) doc.title = before.title;
  setOrRemove(root, "lang", before.lang);
  setOrRemove(root, "dir", before.dir);
  setOrRemove(root, "style", before.rootStyle);
  setOrRemove(root, "class", before.rootClass);
  if (doc.body) {
    setOrRemove(doc.body, "style", before.bodyStyle);
    setOrRemove(doc.body, "class", before.bodyClass);
  }
}

function setOrRemove(element: Element, name: string, value: string | null): void {
  if (element.getAttribute(name) === value) return;
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

function isInsideTitle(node: Node): boolean {
  let current: Node | null = node;
  while (current) {
    if (current.nodeName === "TITLE") return true;
    current = current.parentNode;
  }
  return false;
}

function describeKey(key: "rootStyle" | "rootClass" | "bodyStyle" | "bodyClass"): string {
  return {
    rootStyle: "<html style>",
    rootClass: "<html class>",
    bodyStyle: "<body style>",
    bodyClass: "<body class>",
  }[key];
}

function quote(value: string | null): string {
  return value === null ? "(none)" : JSON.stringify(value);
}
