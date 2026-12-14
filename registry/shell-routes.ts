/**
 * Redirects for old URLs (B2 decision 5): the table is data, `registry/redirects.json`, and
 * this generic matcher runs it. Rules match by specificity, segment by segment (a static
 * segment beats a `:param`, which beats `*`), so the file's order does not matter and
 * `/studios/game` wins over `/studios/:studioId`. The query string and the hash are kept as
 * they are.
 */
import { GAME_PRODUCT, gamePageTarget, gameQueryTarget } from "./game-routing.ts";

export const SETTINGS_PATH = "/settings";

const SETTINGS_PAGE = new RegExp(`^${SETTINGS_PATH}(?:/[^/]+)?/*$`, "i");

export function isShellPage(pathname: string): boolean {
  let decoded = pathname;
  try {
    decoded = decodeURI(pathname);
  } catch {
    // fail-open: React Router matches the original path when decoding fails.
  }
  return /^\/+$/u.test(decoded) || SETTINGS_PAGE.test(decoded);
}

/** @internal Exported for its tests; knip --production ignores it. */
export interface RedirectRule {
  from: string;
  to: string;
  /** `query-or-hash`: only for URLs with a query string or a hash (old links on `/`). */
  when?: "query-or-hash" | "motion-bookmark";
}

export interface RedirectTable {
  sections: {
    product: string;
    unlessEnabled?: string;
    whenEnabled?: string;
    productBookmarks?: Record<string, string>;
    rules: RedirectRule[];
  }[];
}

export interface Redirect {
  /** The new URL: an in-app path with the original query string and hash. */
  to: string;
  /** The product that owns the new URL; the rule applies only while it is enabled. */
  product: string;
  /** The rule's `from` pattern. */
  rule: string;
}

type ShellLocation = { pathname: string; search: string; hash: string };

type Segment =
  | { kind: "static"; value: string }
  | { kind: "param"; name: string }
  | { kind: "splat" };

interface CompiledRule {
  product: string;
  rule: RedirectRule;
  pattern: Segment[];
  target: Segment[];
  /** `to` ends with a slash (`/motion/`): kept, so the product sees its base path as is. */
  trailingSlash: boolean;
}

const KIND_RANK = { static: 2, param: 1, splat: 0 } as const;
const PARAM = /^:([A-Za-z_][A-Za-z0-9_]*)$/;
const STATIC = /^[A-Za-z0-9._~-]+$/;

/** @internal Exported for its tests; knip --production ignores it. */
export class RedirectTableError extends Error {}

export function compileRedirects(
  table: RedirectTable,
  enabled: (product: string) => boolean,
  productBasePath: (product: string) => string,
) {
  const sections = table.sections.filter(
    ({ product, unlessEnabled, whenEnabled }) =>
      enabled(product) &&
      (unlessEnabled === undefined || !enabled(unlessEnabled)) &&
      (whenEnabled === undefined || enabled(whenEnabled)),
  );
  const productBookmarks = sections.flatMap((section) =>
    Object.entries(section.productBookmarks ?? {}),
  );
  const rules = sections.flatMap(({ product, rules: sectionRules }) => {
    const base = productBasePath(product);
    const prefix = splitPath(base);
    return sectionRules.map((rule) => {
      const pattern = parsePattern(rule.from, rule);
      const target = parsePattern(rule.to, rule);
      const params = new Set(pattern.flatMap((s) => (s.kind === "param" ? [s.name] : [])));
      for (const segment of target) {
        if (segment.kind === "param" && !params.has(segment.name)) {
          throw new RedirectTableError(
            `${rule.from} → ${rule.to}: :${segment.name} is not in from`,
          );
        }
        if (segment.kind === "splat" && pattern.at(-1)?.kind !== "splat") {
          throw new RedirectTableError(`${rule.from} → ${rule.to}: * is not in from`);
        }
      }
      if (
        !prefix?.length ||
        !prefix.every((part, index) => {
          const segment = target[index];
          return segment?.kind === "static" && segment.value === part;
        })
      )
        throw new RedirectTableError(`${rule.from} → ${rule.to}: must lead into ${base}`);
      return { product, rule, pattern, target, trailingSlash: rule.to.endsWith("/") };
    });
  });
  return {
    rules,
    productBookmarks,
    gameEnabled: enabled(GAME_PRODUCT),
    gameBase: productBasePath(GAME_PRODUCT),
  };
}

export function matchShellRedirect(
  redirects: ReturnType<typeof compileRedirects>,
  location: ShellLocation,
  isInAppPath: (path: string) => boolean,
  productRoute: boolean,
): Redirect | null {
  const { pathname } = location;
  const search = location.search.startsWith("?") ? location.search : "";
  const hash = location.hash.startsWith("#") ? location.hash : "";
  const bookmark = redirects.productBookmarks.find(
    ([from]) => pathname === from || pathname.startsWith(`${from}/`),
  );
  let target = pathname;
  const { gameEnabled, gameBase } = redirects;
  if (bookmark) target = `${bookmark[1]}${pathname.slice(bookmark[0].length)}`;
  else if (gameEnabled && pathname !== "/") {
    const destination = gamePageTarget(pathname, gameBase);
    if (destination) {
      if (destination === pathname) return null;
      return { product: GAME_PRODUCT, rule: pathname, to: destination + search + hash };
    }
    if (pathname.startsWith(gameBase + "/")) target = "/game" + pathname.slice(gameBase.length);
    else if (productRoute) return null;
  } else if (productRoute) return null;
  else if (pathname === "/") {
    const destination = gameEnabled && gameQueryTarget(search, hash, gameBase);
    if (destination) return { product: GAME_PRODUCT, rule: "/", to: destination };
    const checkout = new URLSearchParams(search).get("checkout");
    if (
      (!redirects.gameEnabled ||
        ((checkout === "success" || checkout === "cancel") && !isMotionBookmark(search, hash))) &&
      isAttributedHome(search, hash)
    )
      target = "/explore";
  }
  return matchRedirect(redirects.rules, { pathname: target, search, hash }, isInAppPath);
}

function isMotionBookmark(search: string, hash: string): boolean {
  const query = new URLSearchParams(search);
  return (
    ["project", "session", "editor", "template"].some((key) => query.has(key)) ||
    ["templates", "hostChrome", "embed"].some((key) => query.getAll(key).includes("1")) ||
    hash.startsWith("#project/") ||
    /^(?:brand-kit|mcp|model|model-hub|skills|assets|audio|cinema|create|design|scenarios|scenario|sound|shorts|marketing|explainer|3d|game|explore|motion|settings|editor|api)$/.test(
      query.get("page") ?? "",
    )
  );
}

function isAttributedHome(search: string, hash: string): boolean {
  const query = new URLSearchParams(search);
  const checkout = query.get("checkout");
  return (
    (checkout === "success" ||
      checkout === "cancel" ||
      [...query.keys()].some((key) => key.startsWith("utm_") || key.startsWith("od_entry_"))) &&
    !["page", "project", "session"].some((key) => query.has(key)) &&
    query.get("templates") !== "1" &&
    query.get("hostChrome") !== "1" &&
    !hash.startsWith("#project/")
  );
}

/** The redirect for a location, or null when no rule matches it. */
export function matchRedirect(
  rules: readonly CompiledRule[],
  location: ShellLocation,
  isInAppPath: (path: string) => boolean,
): Redirect | null {
  const segments = splitPath(location.pathname);
  if (!segments) return null;
  const hasQueryOrHash = location.search.length > 1 || location.hash.length > 1;
  let best: { rule: CompiledRule; values: Map<string, string> } | null = null;
  for (const rule of rules) {
    if (rule.rule.when === "query-or-hash" && !hasQueryOrHash) continue;
    if (rule.rule.when === "motion-bookmark" && !isMotionBookmark(location.search, location.hash))
      continue;
    const values = matchPattern(rule.pattern, segments);
    if (values && (!best || compareSpecificity(rule.pattern, best.rule.pattern) > 0)) {
      best = { rule, values };
    }
  }
  if (!best) return null;
  const path = buildPath(best.rule, best.values);
  // Every segment comes from the URL being redirected; never send it outside the app. The
  // query and the hash cannot change where the path leads, so they are not checked: an old link
  // with a backslash there still redirects. Only a real query (`?…`) and hash (`#…`) follow.
  if (!isInAppPath(path)) return null;
  const search = location.search.startsWith("?") ? location.search : "";
  const hash = location.hash.startsWith("#") ? location.hash : "";
  return { to: `${path}${search}${hash}`, product: best.rule.product, rule: best.rule.rule.from };
}

function parsePattern(path: string, rule: RedirectRule): Segment[] {
  if (!path.startsWith("/")) throw new RedirectTableError(`${rule.from} → ${rule.to}: not a path`);
  const parts = path.split("/").slice(1);
  if (parts.at(-1) === "") parts.pop();
  return parts.map((part, index) => {
    if (part === "*" && index === parts.length - 1) return { kind: "splat" };
    const param = PARAM.exec(part);
    if (param?.[1]) return { kind: "param", name: param[1] };
    if (part !== "." && part !== ".." && STATIC.test(part)) return { kind: "static", value: part };
    throw new RedirectTableError(`${rule.from} → ${rule.to}: bad segment ${JSON.stringify(part)}`);
  });
}

/** Path segments, ignoring one trailing slash; null for empty segments (`//`). */
function splitPath(pathname: string): string[] | null {
  const parts = pathname.split("/");
  if (parts[0] !== "") return null;
  parts.shift();
  if (parts.at(-1) === "") parts.pop();
  return parts.every((part) => part !== "") ? parts : null;
}

function matchPattern(pattern: Segment[], segments: string[]): Map<string, string> | null {
  const values = new Map<string, string>();
  for (const [index, segment] of pattern.entries()) {
    if (segment.kind === "splat") {
      values.set("*", segments.slice(index).join("/"));
      return values;
    }
    const value = segments[index];
    if (value === undefined) return null;
    if (segment.kind === "static" && segment.value.toLowerCase() !== value.toLowerCase()) {
      return null;
    }
    if (segment.kind === "param") values.set(segment.name, value);
  }
  return segments.length === pattern.length ? values : null;
}

/** Positive when `a` is more specific than `b`. */
function compareSpecificity(a: Segment[], b: Segment[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index];
    const right = b[index];
    if (!left || !right) return left ? 1 : -1;
    const diff = KIND_RANK[left.kind] - KIND_RANK[right.kind];
    if (diff !== 0) return diff;
  }
  return 0;
}

function buildPath(rule: CompiledRule, values: Map<string, string>): string {
  const parts = rule.target.flatMap((segment) => {
    if (segment.kind === "static") return [segment.value];
    if (segment.kind === "param") return [values.get(segment.name) ?? ""];
    const rest = values.get("*") ?? "";
    return rest === "" ? [] : [rest];
  });
  return `/${parts.join("/")}${rule.trailingSlash ? "/" : ""}`;
}
