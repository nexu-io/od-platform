import { isInAppPath, productBasePath } from "@opendesignai/contracts";
import {
  MOTION_ENTRY,
  MOTION_PRODUCT,
  MOTION_RELEASE_SCRIPT,
  motionReleaseBase,
  type MotionDocumentRelease,
  type SharedSpecifier,
} from "../../../registry/motion-delivery.ts";
import { matchShellRedirect, type compileRedirects } from "../../../registry/shell-routes.ts";
import { legacySettingsLocation } from "../../../registry/sections.ts";
import { activeMotion, resolveMotion } from "./motion-store.ts";
import type { CurrentPointerReader } from "./pointers/dynamo.ts";
import { refreshingPointer } from "./pointers/refresh.ts";
import type { PublishedRegistry } from "./registry.ts";

const EXPLORE_SHARED_HINTS: readonly SharedSpecifier[] = [
  "react-router",
  "@opendesignai/shell-sdk/react",
  "react-dom",
];

export function motionStartupReader(
  store: string,
  shell: string,
  registry: PublishedRegistry,
  pointer?: CurrentPointerReader,
) {
  const service = registry.services?.product;
  const read =
    pointer &&
    refreshingPointer(pointer, (current) => resolveMotion(store, shell, service, current));
  return read ?? (() => activeMotion(store, shell, service));
}

export type MotionStartupReader = ReturnType<typeof motionStartupReader>;

export function motionDocumentHead(
  snapshot: Awaited<ReturnType<MotionStartupReader>>,
  registry: PublishedRegistry,
  location: URL,
  redirects: ReturnType<typeof compileRedirects>,
) {
  if (!snapshot) return;
  if ("mismatch" in snapshot) {
    return "mismatch" as const;
  }
  const { release, host } = snapshot;
  const base = motionReleaseBase(release.version);
  const url = (file: string) => base + file;
  const map = {
    imports: { [MOTION_ENTRY]: url(release.entry) },
    scopes: {
      [base]: Object.fromEntries(
        Object.entries(host.imports).map(([name, asset]) => [name, asset.url]),
      ),
    },
  };
  const config: MotionDocumentRelease = {
    version: release.version,
    manifest: release.manifest,
    styles: release.entryStyles.map(url),
  };
  const direct = location.pathname.split("/")[1];
  const redirect = matchShellRedirect(
    redirects,
    location,
    isInAppPath,
    registry.products.some(({ name }) => name === direct),
  );
  const atHome = /^\/+$/u.test(location.pathname) && !legacySettingsLocation(location);
  const basePath = productBasePath(MOTION_PRODUCT);
  const home = registry.home ?? (registry.products[0]?.name === MOTION_PRODUCT ? basePath : "/");
  const path = new URL(redirect?.to ?? (atHome ? home : location.pathname), location).pathname;
  const inMotion = path === basePath || path.startsWith(`${basePath}/`);
  const route = path.split("/")[2] || "explore";
  const graph = release.routes[route === "explore" || route === "editor" ? route : "default"];

  const preload = inMotion ? graph.preload.map(url) : [];
  if (inMotion && route === "explore") {
    for (const name of EXPLORE_SHARED_HINTS) {
      const { url: href } = host.imports[name];
      if (Object.hasOwn(release.shared, name) && !preload.includes(href)) preload.push(href);
    }
  }

  return {
    map: JSON.stringify(map),
    configId: MOTION_RELEASE_SCRIPT,
    config,
    preload,
    styles: inMotion ? graph.styles.slice(0, 2).map(url) : [],
    loading: inMotion ? release.manifest.od.app?.loading : undefined,
  };
}

export function withImportMapHash(name: string, policy: string, hash?: string): string {
  if (!hash || !/^content-security-policy(?:-report-only)?$/i.test(name)) return policy;
  return policy
    .split(",")
    .map((item) => authorizeImportMap(item.trim(), hash))
    .join(", ");
}

function authorizeImportMap(policy: string, hash: string) {
  const directives = policy
    .split(";")
    .map((directive) => directive.trim())
    .filter(Boolean);
  const index = ["script-src-elem", "script-src", "default-src"]
    .map((key) =>
      directives.findIndex((directive) => directive.split(/\s+/, 1)[0]?.toLowerCase() === key),
    )
    .find((i) => i !== -1);
  if (index === undefined) return policy;
  const [nameOfDirective, ...sources] = (directives[index] ?? "").split(/\s+/);
  const needsScriptSrc = nameOfDirective?.toLowerCase() === "default-src";
  const hasNonceOrHash = sources.some((source) => /^'(?:nonce-|sha(?:256|384|512)-)/i.test(source));
  if (
    sources.includes("'unsafe-inline'") &&
    !hasNonceOrHash &&
    !sources.includes("'strict-dynamic'")
  ) {
    return policy;
  }
  const updated = [
    needsScriptSrc ? "script-src" : nameOfDirective,
    ...sources.filter((source) => source !== "'none'"),
    `'sha256-${hash}'`,
  ].join(" ");
  if (needsScriptSrc) directives.push(updated);
  else directives[index] = updated;
  return directives.join("; ");
}
